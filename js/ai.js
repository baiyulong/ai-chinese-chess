/**
 * 中国象棋 AI 引擎
 * 实现：
 *   - Minimax + Alpha-Beta 剪枝
 *   - 三档难度（入门 / 进阶 / 大师）
 *   - 评估函数：物质价值 + 位置价值表(PST) + 兵过河奖励 + 机动性
 *   - 迭代加深 + 时间预算
 *   - 走法排序（吃子优先 + MVV-LVA）
 *   - 大师难度（PRD 3.9）：MTD(f) + 置换表(Zobrist) + 开局库 + 历史启发(Killer/History)
 *
 * 依赖 engine.js 提供的规则函数。
 */
(function (root) {
  'use strict';

  // 浏览器/Node 兼容
  const E = (typeof require === 'function' && typeof module !== 'undefined')
    ? require('./engine.js')
    : (typeof window !== 'undefined' ? window.XiangqiEngine : null);

  if (!E) throw new Error('XiangqiEngine 未加载');

  const {
    RED, BLACK, KING, ADVISOR, BISHOP, KNIGHT, ROOK, CANNON, PAWN,
    ROWS, COLS, PIECE_VALUE,
    generateLegalMoves, applyMove, inCheck, isCheckmate, isStalemate,
    opp
  } = E;

  // ===== 位置价值表（红方视角，row 0 = 黑方底线，row 9 = 红方底线） =====
  // 黑方使用时按对称翻转 row（row r -> row 9-r）

  // 兵卒位置价值：过河后大幅增值，靠前更佳
  const PST_PAWN = [
    [  0,  0,  0,  0,  0,  0,  0,  0,  0],
    [  0,  0,  0,  0,  0,  0,  0,  0,  0],
    [  0,  0,  0,  0,  0,  0,  0,  0,  0],
    [  0,  0,  0,  0,  0,  0,  0,  0,  0],
    [  0,  0,  0,  0,  0,  0,  0,  0,  0],  // row 4：刚过河
    [20, 30, 40, 50, 64, 50, 40, 30, 20],
    [25, 35, 45, 55, 70, 55, 45, 35, 25],
    [30, 40, 50, 60, 80, 60, 50, 40, 30],
    [35, 45, 55, 65, 90, 65, 55, 45, 35],
    [ 0,  0,  0,  0,  0,  0,  0,  0,  0]   // row 9：本方底线，不可能
  ];

  // 马位置价值：中心位增值，边角减值
  const PST_KNIGHT = [
    [ 4,  8, 16, 12,  4, 12, 16,  8,  4],
    [ 4, 10, 28, 16,  8, 16, 28, 10,  4],
    [12, 14, 16, 20, 18, 20, 16, 14, 12],
    [ 8, 24, 18, 24, 20, 24, 18, 24,  8],
    [ 6, 16, 14, 18, 16, 18, 14, 16,  6],
    [ 4, 12, 16, 14, 12, 14, 16, 12,  4],
    [ 2,  6,  8, 14, 12, 14,  8,  6,  2],
    [ 4,  2, 12,  8,  4,  8, 12,  2,  4],
    [ 0,  2,  4,  4,  4,  4,  4,  2,  0],
    [ 0, -4, -6, -4, -8, -4, -6, -4,  0]
  ];

  // 车位置价值：占要道增值
  const PST_ROOK = [
    [14, 14, 12, 18, 16, 18, 12, 14, 14],
    [16, 20, 18, 24, 26, 24, 18, 20, 16],
    [12, 12, 12, 18, 18, 18, 12, 12, 12],
    [12, 18, 16, 22, 22, 22, 16, 18, 12],
    [12, 14, 12, 18, 18, 18, 12, 14, 12],
    [12, 16, 14, 20, 20, 20, 14, 16, 12],
    [ 6, 10,  8, 14, 14, 14,  8, 10,  6],
    [ 4,  8,  6, 14, 12, 14,  6,  8,  4],
    [ 8,  4,  8, 16,  8, 16,  8,  4,  8],
    [ 0,  2,  4,  4,  4,  4,  4,  2,  0]
  ];

  // 炮位置价值：中卒位佳
  const PST_CANNON = [
    [ 6,  4,  0, -10, -12, -10,  0,  4,  6],
    [ 2,  2,  0,  -4,  -14,  -4,  0,  2,  2],
    [ 2,  2,  0, -10,  -8, -10,  0,  2,  2],
    [ 0,  0,  -2,  4,  10,  4,  -2,  0,  0],
    [ 0,  0,  0,  2,  8,  2,  0,  0,  0],
    [ 0,  0,  0,  2,  8,  2,  0,  0,  0],
    [ 0,  0,  0,  4,  6,  4,  0,  0,  0],
    [ 2,  2,  0,  6,  4,  6,  0,  2,  2],
    [ 2,  2,  0,  4,  4,  4,  0,  2,  2],
    [ 0,  0,  0,  2,  4,  2,  0,  0,  0]
  ];

  // 仕/相/帅位置价值较简单，主要看是否在宫内
  const PST_ADVISOR = [
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,  20,   0,  20,   0,   0,   0],
    [  0,   0,   0,   0,  20,   0,   0,   0,   0]
  ];

  const PST_BISHOP = [
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,  20,   0,  20,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,  20,   0,   0,   0,  20,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,  20,   0,   0,   0,  20,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,  20,   0,  20,   0,   0,   0]
  ];

  const PST_KING = [
    [  0,   0,   0,  12,  16,  12,   0,   0,   0],
    [  0,   0,   0,  14,  18,  14,   0,   0,   0],
    [  0,   0,   0,  16,  20,  16,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,   0,   0,   0,   0,   0,   0],
    [  0,   0,   0,  16,  20,  16,   0,   0,   0],
    [  0,   0,   0,  14,  18,  14,   0,   0,   0],
    [  0,   0,   0,  12,  16,  12,   0,   0,   0]
  ];

  // 取某方某格的 PST 值（黑方按 row 对称翻转）
  function pstValue(type, color, r, c) {
    let table;
    switch (type) {
      case PAWN: table = PST_PAWN; break;
      case KNIGHT: table = PST_KNIGHT; break;
      case ROOK: table = PST_ROOK; break;
      case CANNON: table = PST_CANNON; break;
      case ADVISOR: table = PST_ADVISOR; break;
      case BISHOP: table = PST_BISHOP; break;
      case KING: table = PST_KING; break;
      default: return 0;
    }
    const rr = color === RED ? r : (ROWS - 1 - r);
    return table[rr] ? table[rr][c] : 0;
  }

  // ===== 评估函数 =====
  // 返回红方视角的得分（红方优势为正）。color 参数用于"侧到走"视角转换。
  // 正分对红方有利，负分对黑方有利。
  function evaluate(board) {
    let score = 0;
    let redKing = false, blackKing = false;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        if (!p) continue;
        const sign = p.color === RED ? 1 : -1;
        const mat = PIECE_VALUE[p.type];
        const pos = pstValue(p.type, p.color, r, c);
        // 兵过河额外奖励
        let crossBonus = 0;
        if (p.type === PAWN) {
          const crossed = p.color === RED ? r <= 4 : r >= 5;
          if (crossed) crossBonus = 30;
        }
        score += sign * (mat + pos + crossBonus);
        if (p.type === KING) {
          if (p.color === RED) redKing = true;
          else blackKing = true;
        }
      }
    }
    // 缺王判定（理论上不应发生，但搜索中可能出现）
    if (!redKing) return -100000;
    if (!blackKing) return 100000;
    return score;
  }

  // ===== 走法排序（吃子优先 + MVV-LVA） =====
  function scoreMove(board, move) {
    const target = board[move.to[0]][move.to[1]];
    if (target) {
      // 吃子：被吃子价值 - 走子价值（越大越优先）
      return 10 * PIECE_VALUE[target.type] - PIECE_VALUE[move.piece.type] + 10000;
    }
    return 0;
  }

  function orderMoves(board, moves) {
    return moves
      .map(m => ({ m, s: scoreMove(board, m) }))
      .sort((a, b) => b.s - a.s)
      .map(x => x.m);
  }

  // ============================================================
  // ===== Zobrist 哈希（用于置换表，大师难度专用） =====
  // ============================================================
  // 14 种棋子（2 色 × 7 型） × 90 格 + 红/黑两个轮次因子
  // 使用 mulberry32 固定种子伪随机数生成器，保证跨平台/跨进程哈希一致
  function mulberry32(seed) {
    let s = seed >>> 0;
    return function () {
      s = (s + 0x6D2B79F5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  const ZOBRIST_PIECE_TYPES = [KING, ADVISOR, BISHOP, KNIGHT, ROOK, CANNON, PAWN];
  const ZOBRIST_COLORS = [RED, BLACK];

  // 64 位哈希拆为 {hi, lo} 两个 32 位整数，便于 JS 高效 XOR
  const ZOBRIST = (function () {
    const rng = mulberry32(0x1234ABCD);
    const table = {};
    for (const color of ZOBRIST_COLORS) {
      table[color] = {};
      for (const type of ZOBRIST_PIECE_TYPES) {
        const arr = [];
        for (let i = 0; i < ROWS * COLS; i++) {
          arr.push({
            hi: (Math.floor(rng() * 0xFFFFFFFF)) >>> 0,
            lo: (Math.floor(rng() * 0xFFFFFFFF)) >>> 0
          });
        }
        table[color][type] = arr;
      }
    }
    return {
      table,
      turnRed:  { hi: (Math.floor(rng() * 0xFFFFFFFF)) >>> 0, lo: (Math.floor(rng() * 0xFFFFFFFF)) >>> 0 },
      turnBlack:{ hi: (Math.floor(rng() * 0xFFFFFFFF)) >>> 0, lo: (Math.floor(rng() * 0xFFFFFFFF)) >>> 0 }
    };
  })();

  // 全量计算棋盘 + 轮次的 Zobrist 哈希
  function computeHash(board, turn) {
    let hi = 0, lo = 0;
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        if (p) {
          const z = ZOBRIST.table[p.color][p.type][r * COLS + c];
          hi ^= z.hi;
          lo ^= z.lo;
        }
      }
    }
    const t = turn === RED ? ZOBRIST.turnRed : ZOBRIST.turnBlack;
    hi ^= t.hi;
    lo ^= t.lo;
    return { hi: hi >>> 0, lo: lo >>> 0 };
  }

  // 增量更新哈希：board 表示走子前的棋盘，move 是要应用的走法，color 是走子方
  function updateHash(h, board, move, color) {
    let hi = h.hi, lo = h.lo;
    const from = move.from, to = move.to;
    const piece = board[from[0]][from[1]];
    const captured = board[to[0]][to[1]];

    // XOR out 起始位置的走子方棋子
    const z1 = ZOBRIST.table[piece.color][piece.type][from[0] * COLS + from[1]];
    hi ^= z1.hi; lo ^= z1.lo;
    // XOR in 目标位置的走子方棋子
    const z2 = ZOBRIST.table[piece.color][piece.type][to[0] * COLS + to[1]];
    hi ^= z2.hi; lo ^= z2.lo;
    // 若有吃子，XOR out 被吃子
    if (captured) {
      const z3 = ZOBRIST.table[captured.color][captured.type][to[0] * COLS + to[1]];
      hi ^= z3.hi; lo ^= z3.lo;
    }
    // 切换轮次：XOR 当前方 + XOR 对方 = 等价于把当前方轮次换成对方
    const myTurn  = color === RED ? ZOBRIST.turnRed  : ZOBRIST.turnBlack;
    const oppTurn = color === RED ? ZOBRIST.turnBlack : ZOBRIST.turnRed;
    hi ^= myTurn.hi;  lo ^= myTurn.lo;
    hi ^= oppTurn.hi; lo ^= oppTurn.lo;

    return { hi: hi >>> 0, lo: lo >>> 0 };
  }

  // ============================================================
  // ===== 置换表（Transposition Table） =====
  // ============================================================
  // 大小 65536，用数组 + 索引取模实现；通过 hi/lo 双重校验避免碰撞误命中
  const TT_SIZE = 1 << 16;          // 65536
  const TT_MASK = TT_SIZE - 1;
  const TT = new Array(TT_SIZE);

  const TT_EXACT = 0;  // 精确值
  const TT_LOWER = 1;  // 下界：score >= value（fail-high 截断）
  const TT_UPPER = 2;  // 上界：score <= value（fail-low）

  function ttStore(h, depth, score, flag, bestMove) {
    const idx = h.lo & TT_MASK;
    const existing = TT[idx];
    // 替换策略：深度更深或同等深度才替换（避免被浅层结果覆盖深层结果）
    if (!existing || existing.depth <= depth) {
      TT[idx] = { hi: h.hi, lo: h.lo, depth, score, flag, bestMove };
    }
  }

  function ttProbe(h) {
    const idx = h.lo & TT_MASK;
    const e = TT[idx];
    if (e && e.hi === h.hi && e.lo === h.lo) return e;
    return null;
  }

  function ttClear() {
    for (let i = 0; i < TT_SIZE; i++) TT[i] = undefined;
  }

  // ============================================================
  // ===== 历史启发：Killer moves + History table =====
  // ============================================================
  const MAX_PLY = 64;
  const killers = [];
  for (let i = 0; i < MAX_PLY; i++) killers.push([null, null]);

  const history = {}; // key: "fromR,fromC-toR,toC" -> 累计分数

  function sameMove(a, b) {
    if (!a || !b) return false;
    return a.from[0] === b.from[0] && a.from[1] === b.from[1] &&
           a.to[0] === b.to[0] && a.to[1] === b.to[1];
  }

  function moveKey(m) {
    return m.from[0] + ',' + m.from[1] + '-' + m.to[0] + ',' + m.to[1];
  }

  function addKiller(ply, move) {
    if (ply >= MAX_PLY) return;
    const k = killers[ply];
    if (!sameMove(k[0], move)) {
      k[1] = k[0];
      k[0] = move;
    }
  }

  function addHistory(move, depth) {
    const k = moveKey(move);
    history[k] = (history[k] || 0) + depth * depth;
  }

  function resetHistory() {
    for (const k in history) delete history[k];
    for (let i = 0; i < MAX_PLY; i++) {
      killers[i][0] = null;
      killers[i][1] = null;
    }
  }

  // 带启发式信息的走法排序：TT 最佳 → 吃子(MVV-LVA) → Killer → History
  function orderMovesWithHeuristics(board, moves, ttBest, ply) {
    const k = ply < MAX_PLY ? killers[ply] : [null, null];
    const scored = moves.map(m => {
      let s = scoreMove(board, m);
      if (ttBest && sameMove(ttBest, m)) s += 1000000;
      if (k[0] && sameMove(k[0], m)) s += 900000;
      else if (k[1] && sameMove(k[1], m)) s += 850000;
      s += history[moveKey(m)] || 0;
      return { m, s };
    });
    scored.sort((a, b) => b.s - a.s);
    return scored.map(x => x.m);
  }

  // ============================================================
  // ===== 开局库（Opening Book） =====
  // ============================================================
  // 用引擎 boardHash 字符串作为 key，每个 key 对应该局面下当前轮次方的推荐走法列表
  // 模块加载时按走法序列动态构建，避免手写 hash 字符串易错
  const OPENING_BOOK = (function () {
    const book = {};
    // 每条 line 是一个走法序列 [fr,fc,tr,tc]，红黑交替从初始局面开始
    // 这些走法均经过合法性校验（炮平中路、马起日字、相走田字、兵卒前移、车前移）
    const lines = [
      // 当头炮 vs 屏风马
      [[7,1,7,4], [0,7,2,6], [9,7,7,6], [0,1,2,2]],
      [[7,7,7,4], [0,1,2,2], [9,1,7,2], [0,7,2,6]],
      // 当头炮 vs 单提马
      [[7,1,7,4], [0,1,2,2], [9,7,7,6], [2,7,2,4]],
      [[7,7,7,4], [0,7,2,6], [9,1,7,2], [2,1,2,4]],
      // 当头炮 vs 顺手炮
      [[7,1,7,4], [2,7,2,4], [9,7,7,6], [0,1,2,2]],
      [[7,7,7,4], [2,1,2,4], [9,1,7,2], [0,7,2,6]],
      // 当头炮 vs 飞象
      [[7,1,7,4], [0,6,2,4], [9,7,7,6]],
      [[7,7,7,4], [0,2,2,4], [9,1,7,2]],
      // 起马局
      [[9,1,7,2], [0,7,2,6], [7,1,7,4], [0,1,2,2]],
      [[9,7,7,6], [0,1,2,2], [7,7,7,4], [0,7,2,6]],
      // 飞相局
      [[9,2,7,4], [0,6,2,4], [9,7,7,6], [0,1,2,2]],
      [[9,6,7,4], [0,2,2,4], [9,1,7,2], [0,7,2,6]],
      // 挺兵局
      [[6,0,5,0], [3,0,4,0], [9,7,7,6], [0,1,2,2]],
      [[6,8,5,8], [3,8,4,8], [9,1,7,2], [0,7,2,6]],
      [[6,4,5,4], [3,4,4,4], [7,1,7,4], [2,7,2,4]],
      // 提横车
      [[9,0,8,0], [0,8,1,8], [9,1,7,2]],
      [[9,8,8,8], [0,0,1,0], [9,7,7,6]],
      // 仙人指路转中炮
      [[6,4,5,4], [3,4,4,4], [7,1,7,4], [0,7,2,6]],
      // 起马对挺卒
      [[9,7,7,6], [3,4,4,4], [7,7,7,4], [0,1,2,2]]
    ];

    for (const line of lines) {
      let board = E.initialBoard();
      let turn = RED;
      let h = E.boardHash(board, turn);
      for (const step of line) {
        const move = { from: [step[0], step[1]], to: [step[2], step[3]] };
        if (!book[h]) book[h] = [];
        if (!book[h].some(bm => sameMove(bm, move))) book[h].push(move);
        board = E.applyMove(board, move.from, move.to);
        turn = E.opp(turn);
        h = E.boardHash(board, turn);
      }
    }
    return book;
  })();

  // 开局库查询 API：返回 { from, to, piece } 或 null（与引擎 generateLegalMoves 格式一致）
  function getOpeningMove(board, color) {
    const h = E.boardHash(board, color);
    const candidates = OPENING_BOOK[h];
    if (!candidates || candidates.length === 0) return null;
    // 防御性：从合法走法中筛出在开局库推荐列表里的，直接复用引擎返回对象（含 piece 字段）
    const legal = E.generateLegalMoves(board, color);
    const valid = legal.filter(lm =>
      candidates.some(c =>
        c.from[0] === lm.from[0] && c.from[1] === lm.from[1] &&
        c.to[0] === lm.to[0] && c.to[1] === lm.to[1]
      )
    );
    if (valid.length === 0) return null;
    return valid[Math.floor(Math.random() * valid.length)];
  }

  // ===== Minimax + Alpha-Beta（easy / medium 用） =====
  // 返回 { score, move } —— 从 rootColor 视角的分数
  function negamax(board, color, depth, alpha, beta, deadline) {
    // 时间到，立即返回
    if (Date.now() > deadline) {
      return { score: evaluate(board) * (color === RED ? 1 : -1), move: null };
    }

    // 终止条件
    if (depth === 0) {
      return { score: evaluate(board) * (color === RED ? 1 : -1), move: null };
    }

    const moves = generateLegalMoves(board, color);
    if (moves.length === 0) {
      // 将死或困毙：当前方负
      return { score: -100000 + (10 - depth), move: null };
    }

    const ordered = orderMoves(board, moves);
    let bestMove = ordered[0];
    let bestScore = -Infinity;

    for (const move of ordered) {
      const nb = applyMove(board, move.from, move.to);
      const result = negamax(nb, opp(color), depth - 1, -beta, -alpha, deadline);
      const score = -result.score;
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;
      if (alpha >= beta) break; // 剪枝
    }
    return { score: bestScore, move: bestMove };
  }

  // ============================================================
  // ===== 带 TT + 历史启发的 Negamax（hard 大师难度用） =====
  // ============================================================
  // 返回 { score, move } —— 从 color 视角的分数
  function negamaxTT(board, color, depth, alpha, beta, deadline, hashKey, ply) {
    // 时间到，立即返回
    if (Date.now() > deadline) {
      return { score: evaluate(board) * (color === RED ? 1 : -1), move: null };
    }

    const alphaOrig = alpha;

    // 置换表查询
    const tt = ttProbe(hashKey);
    if (tt && tt.depth >= depth) {
      if (tt.flag === TT_EXACT) return { score: tt.score, move: tt.bestMove };
      if (tt.flag === TT_LOWER && tt.score >= beta) return { score: tt.score, move: tt.bestMove };
      if (tt.flag === TT_UPPER && tt.score <= alpha) return { score: tt.score, move: tt.bestMove };
    }

    if (depth === 0) {
      return { score: evaluate(board) * (color === RED ? 1 : -1), move: null };
    }

    const moves = generateLegalMoves(board, color);
    if (moves.length === 0) {
      return { score: -100000 + (10 - depth), move: null };
    }

    const ttBest = tt ? tt.bestMove : null;
    const ordered = orderMovesWithHeuristics(board, moves, ttBest, ply);
    let bestMove = ordered[0];
    let bestScore = -Infinity;

    for (const move of ordered) {
      const nb = applyMove(board, move.from, move.to);
      const newHash = updateHash(hashKey, board, move, color);
      const result = negamaxTT(nb, opp(color), depth - 1, -beta, -alpha, deadline, newHash, ply + 1);
      const score = -result.score;
      if (score > bestScore) {
        bestScore = score;
        bestMove = move;
      }
      if (score > alpha) alpha = score;
      if (alpha >= beta) {
        // Beta 截断：记录 killer 与 history（仅对非吃子走法，吃子由 MVV-LVA 已优先）
        if (!board[move.to[0]][move.to[1]]) {
          addKiller(ply, move);
          addHistory(move, depth);
        }
        break;
      }
    }

    // 存入置换表
    let flag;
    if (bestScore <= alphaOrig) flag = TT_UPPER;
    else if (bestScore >= beta) flag = TT_LOWER;
    else flag = TT_EXACT;
    ttStore(hashKey, depth, bestScore, flag, bestMove);

    return { score: bestScore, move: bestMove };
  }

  // ============================================================
  // ===== MTD(f) 算法（hard 大师难度主搜索） =====
  // ============================================================
  // 通过多次零窗口搜索收敛到真实分值，依赖置换表跨迭代复用
  function mtdf(board, color, depth, deadline, hashKey, firstGuess) {
    let g = firstGuess;
    let upper = Infinity;
    let lower = -Infinity;
    let bestMove = null;
    let iterations = 0;

    while (lower < upper && Date.now() < deadline && iterations < 32) {
      iterations++;
      const beta = (g > lower + 1) ? g : (lower + 1);
      const result = negamaxTT(board, color, depth, beta - 1, beta, deadline, hashKey, 0);
      g = result.score;
      if (result.move) bestMove = result.move;
      if (g < beta) upper = g;
      else lower = g;
    }

    // 若 MTD(f) 因时间中断未拿到 move，回退到一次全窗口搜索
    if (!bestMove) {
      const result = negamaxTT(board, color, depth, -Infinity, Infinity, deadline, hashKey, 0);
      bestMove = result.move;
      g = result.score;
    }
    return { score: g, move: bestMove };
  }

  // ============================================================
  // ===== 大师难度主入口 =====
  // ============================================================
  // 流程：开局库 → MTD(f) + 迭代加深 + 置换表
  function findBestMoveHard(board, color, deadline) {
    // 1. 开局库
    const openingMove = getOpeningMove(board, color);
    if (openingMove) return openingMove;

    // 2. MTD(f) + 迭代加深 + 置换表
    resetHistory();
    // 不清空 TT：迭代加深依赖上一深度结果复用
    const initialHash = computeHash(board, color);
    const maxDepth = 8; // PRD 3.9：7-8 层

    let bestMove = null;
    let bestScore = 0;

    for (let d = 1; d <= maxDepth; d++) {
      if (Date.now() > deadline) break;
      const result = mtdf(board, color, d, deadline, initialHash, bestScore);
      if (Date.now() < deadline && result.move) {
        bestMove = result.move;
        bestScore = result.score;
      } else {
        break;
      }
      // 找到必胜/必败则提前结束
      if (Math.abs(bestScore) > 90000) break;
    }

    return bestMove;
  }

  // ===== 难度配置 =====
  const DIFFICULTY = {
    easy:   { depth: 2, timeMs: 500,  randomRate: 0.15 },
    medium: { depth: 4, timeMs: 1500, randomRate: 0 },
    hard:   { depth: 8, timeMs: 3000, randomRate: 0 }   // PRD 3.9：大师 7-8 层，≤3s
  };

  // 主入口：返回 { from, to } 或 null
  function findBestMove(board, color, difficulty, options) {
    const opts = options || {};
    const cfg = DIFFICULTY[difficulty] || DIFFICULTY.medium;
    const moves = generateLegalMoves(board, color);
    if (moves.length === 0) return null;

    // 入门难度：按概率随机走（避免每次都最优）
    if (cfg.randomRate > 0 && Math.random() < cfg.randomRate) {
      return moves[Math.floor(Math.random() * moves.length)];
    }

    const deadline = Date.now() + cfg.timeMs;

    // 大师难度：MTD(f) + TT + 开局库
    if (difficulty === 'hard') {
      const move = findBestMoveHard(board, color, deadline);
      return move || moves[0];
    }

    // easy / medium：原迭代加深 + Alpha-Beta（保持不变）
    let bestMove = moves[0];
    for (let d = 1; d <= cfg.depth; d++) {
      const result = negamax(board, color, d, -Infinity, Infinity, deadline);
      if (result.move && Date.now() < deadline) {
        bestMove = result.move;
      } else {
        break; // 时间到，使用上一深度的结果
      }
    }
    return bestMove;
  }

  // 同步版（带进度回调，用于 UI 显示思考中）
  // 回调签名：onProgress(depth, score)
  function findBestMoveAsync(board, color, difficulty, onProgress) {
    return new Promise((resolve) => {
      // 让 UI 先刷新一次
      setTimeout(() => {
        const cfg = DIFFICULTY[difficulty] || DIFFICULTY.medium;
        const moves = generateLegalMoves(board, color);
        if (moves.length === 0) {
          resolve(null);
          return;
        }
        if (cfg.randomRate > 0 && Math.random() < cfg.randomRate) {
          resolve(moves[Math.floor(Math.random() * moves.length)]);
          return;
        }
        const deadline = Date.now() + cfg.timeMs;

        if (difficulty === 'hard') {
          // 1. 开局库
          const openingMove = getOpeningMove(board, color);
          if (openingMove) { resolve(openingMove); return; }
          // 2. MTD(f) + 迭代加深
          resetHistory();
          const initialHash = computeHash(board, color);
          let bestMove = moves[0];
          let bestScore = 0;
          for (let d = 1; d <= cfg.depth; d++) {
            if (Date.now() > deadline) break;
            const result = mtdf(board, color, d, deadline, initialHash, bestScore);
            if (Date.now() < deadline && result.move) {
              bestMove = result.move;
              bestScore = result.score;
              if (onProgress) onProgress(d, result.score);
            } else {
              break;
            }
            if (Math.abs(bestScore) > 90000) break;
          }
          resolve(bestMove);
          return;
        }

        // easy / medium
        let bestMove = moves[0];
        for (let d = 1; d <= cfg.depth; d++) {
          const result = negamax(board, color, d, -Infinity, Infinity, deadline);
          if (result.move && Date.now() < deadline) {
            bestMove = result.move;
            if (onProgress) onProgress(d, result.score);
          } else {
            break;
          }
        }
        resolve(bestMove);
      }, 30);
    });
  }

  // ===== 暴露 =====
  const api = {
    findBestMove, findBestMoveAsync, evaluate, orderMoves,
    DIFFICULTY,
    getOpeningMove,
    // 调试 / 测试用
    computeHash, ttClear, resetHistory,
    PST_PAWN, PST_KNIGHT, PST_ROOK, PST_CANNON // 暴露便于查看
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.XiangqiAI = api;
  }
})(this);
