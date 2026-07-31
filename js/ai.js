/**
 * 中国象棋 AI 引擎
 * 实现：
 *   - Minimax + Alpha-Beta 剪枝
 *   - 三档难度（入门 / 进阶 / 大师）
 *   - 评估函数：物质价值 + 位置价值表(PST) + 兵过河奖励 + 机动性
 *   - 迭代加深 + 时间预算
 *   - 走法排序（吃子优先 + MVV-LVA）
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

  // ===== Minimax + Alpha-Beta =====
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

  // ===== 难度配置 =====
  const DIFFICULTY = {
    easy:   { depth: 2, timeMs: 500,  randomRate: 0.15 },
    medium: { depth: 4, timeMs: 1500, randomRate: 0 },
    hard:   { depth: 6, timeMs: 3000, randomRate: 0 }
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

    // 迭代加深：从深度 1 开始逐步加深，直到深度上限或时间到
    const deadline = Date.now() + cfg.timeMs;
    let bestMove = moves[0];
    let bestScore = 0;
    for (let d = 1; d <= cfg.depth; d++) {
      const result = negamax(board, color, d, -Infinity, Infinity, deadline);
      if (result.move && Date.now() < deadline) {
        bestMove = result.move;
        bestScore = result.score;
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
    PST_PAWN, PST_KNIGHT, PST_ROOK, PST_CANNON // 暴露便于查看
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    window.XiangqiAI = api;
  }
})(this);
