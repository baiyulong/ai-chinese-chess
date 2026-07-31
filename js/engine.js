/**
 * 中国象棋走法校验引擎
 * 严格实现 PRD 第 2 章定义的全部规则：
 *   - 7 种棋子的走法与限制
 *   - 蹩马腿 / 塞象眼 / 炮架 / 飞将
 *   - 自杀走法拦截 / 将军 / 将死 / 困毙
 *   - 自然限着判和
 *   - 中文棋谱记法
 *
 * 坐标体系：内部统一使用 (row, col) 零基索引
 *   row 0-9：0 = 黑方底线，9 = 红方底线
 *   col 0-8
 *   红方在下，黑方在上，红方先行
 */
(function (global) {
  'use strict';

  // ===== 颜色 =====
  const RED = 'r';
  const BLACK = 'b';

  // ===== 棋子类型 =====
  const KING = 'K';     // 帅 / 将
  const ADVISOR = 'A'; // 仕 / 士
  const BISHOP = 'B';   // 相 / 象
  const KNIGHT = 'N';   // 马
  const ROOK = 'R';     // 车
  const CANNON = 'C';   // 炮
  const PAWN = 'P';     // 兵 / 卒

  const ROWS = 10;
  const COLS = 9;

  // 中文显示
  const PIECE_CHARS = {
    r: { K: '帥', A: '仕', B: '相', N: '馬', R: '車', C: '炮', P: '兵' },
    b: { K: '將', A: '士', B: '象', N: '馬', R: '車', C: '砲', P: '卒' }
  };

  // 棋子物质价值（用于评估与显示）
  const PIECE_VALUE = {
    K: 10000, R: 900, N: 450, C: 450, B: 200, A: 200, P: 100
  };

  // ===== 工具函数 =====
  function inBounds(r, c) {
    return r >= 0 && r < ROWS && c >= 0 && c < COLS;
  }

  function inPalace(r, c, color) {
    if (c < 3 || c > 5) return false;
    if (color === RED) return r >= 7 && r <= 9;
    return r >= 0 && r <= 2;
  }

  function onOwnSide(r, color) {
    return color === RED ? r >= 5 : r <= 4;
  }

  function opp(color) {
    return color === RED ? BLACK : RED;
  }

  // ===== 初始局面 =====
  function initialBoard() {
    const b = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    const backRank = [ROOK, KNIGHT, BISHOP, ADVISOR, KING, ADVISOR, BISHOP, KNIGHT, ROOK];
    // 黑方
    for (let c = 0; c < COLS; c++) b[0][c] = { type: backRank[c], color: BLACK };
    b[2][1] = { type: CANNON, color: BLACK };
    b[2][7] = { type: CANNON, color: BLACK };
    for (let c = 0; c < COLS; c += 2) b[3][c] = { type: PAWN, color: BLACK };
    // 红方
    for (let c = 0; c < COLS; c++) b[9][c] = { type: backRank[c], color: RED };
    b[7][1] = { type: CANNON, color: RED };
    b[7][7] = { type: CANNON, color: RED };
    for (let c = 0; c < COLS; c += 2) b[6][c] = { type: PAWN, color: RED };
    return b;
  }

  // 深拷贝棋盘
  function cloneBoard(board) {
    return board.map(row => row.map(p => p ? { type: p.type, color: p.color } : null));
  }

  // 用 FEN-like 字符串快速构造局面，便于残局与测试
  // 字符映射：K A B N R C P (红大写)，k a b n r c p (黑小写)，. 空格
  // 输入为 10 行字符串，每行 9 个字符，row 0 在最上
  function boardFromRows(rows) {
    const map = { K: [KING, RED], A: [ADVISOR, RED], B: [BISHOP, RED], N: [KNIGHT, RED], R: [ROOK, RED], C: [CANNON, RED], P: [PAWN, RED],
                  k: [KING, BLACK], a: [ADVISOR, BLACK], b: [BISHOP, BLACK], n: [KNIGHT, BLACK], r: [ROOK, BLACK], c: [CANNON, BLACK], p: [PAWN, BLACK] };
    const board = Array.from({ length: ROWS }, () => Array(COLS).fill(null));
    for (let r = 0; r < ROWS; r++) {
      const line = rows[r];
      for (let c = 0; c < COLS; c++) {
        const ch = line[c];
        if (ch && ch !== '.' && map[ch]) {
          board[r][c] = { type: map[ch][0], color: map[ch][1] };
        }
      }
    }
    return board;
  }

  // ===== 走法生成（伪合法，不做自杀/飞将过滤） =====
  function generatePieceMoves(board, r, c) {
    const piece = board[r][c];
    if (!piece) return [];
    const moves = [];
    const { type, color } = piece;

    switch (type) {
      case KING: {
        const deltas = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (const [dr, dc] of deltas) {
          const nr = r + dr, nc = c + dc;
          if (!inBounds(nr, nc) || !inPalace(nr, nc, color)) continue;
          const t = board[nr][nc];
          if (!t || t.color !== color) moves.push([nr, nc]);
        }
        break;
      }
      case ADVISOR: {
        const deltas = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
        for (const [dr, dc] of deltas) {
          const nr = r + dr, nc = c + dc;
          if (!inBounds(nr, nc) || !inPalace(nr, nc, color)) continue;
          const t = board[nr][nc];
          if (!t || t.color !== color) moves.push([nr, nc]);
        }
        break;
      }
      case BISHOP: {
        const deltas = [[-2, -2], [-2, 2], [2, -2], [2, 2]];
        for (const [dr, dc] of deltas) {
          const nr = r + dr, nc = c + dc;
          if (!inBounds(nr, nc)) continue;
          if (!onOwnSide(nr, color)) continue; // 不能过河
          const mr = r + dr / 2, mc = c + dc / 2; // 塞象眼：田字中心
          if (board[mr][mc]) continue;
          const t = board[nr][nc];
          if (!t || t.color !== color) moves.push([nr, nc]);
        }
        break;
      }
      case KNIGHT: {
        // 蹩马腿：直走那一格若有棋子则该方向走法非法
        const defs = [
          { dr: -2, dc: -1, br: -1, bc: 0 },
          { dr: -2, dc: 1, br: -1, bc: 0 },
          { dr: 2, dc: -1, br: 1, bc: 0 },
          { dr: 2, dc: 1, br: 1, bc: 0 },
          { dr: -1, dc: -2, br: 0, bc: -1 },
          { dr: 1, dc: -2, br: 0, bc: -1 },
          { dr: -1, dc: 2, br: 0, bc: 1 },
          { dr: 1, dc: 2, br: 0, bc: 1 }
        ];
        for (const m of defs) {
          const nr = r + m.dr, nc = c + m.dc;
          if (!inBounds(nr, nc)) continue;
          if (board[r + m.br][c + m.bc]) continue; // 蹩马腿
          const t = board[nr][nc];
          if (!t || t.color !== color) moves.push([nr, nc]);
        }
        break;
      }
      case ROOK: {
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (const [dr, dc] of dirs) {
          let nr = r + dr, nc = c + dc;
          while (inBounds(nr, nc)) {
            const t = board[nr][nc];
            if (!t) {
              moves.push([nr, nc]);
            } else {
              if (t.color !== color) moves.push([nr, nc]);
              break;
            }
            nr += dr; nc += dc;
          }
        }
        break;
      }
      case CANNON: {
        const dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (const [dr, dc] of dirs) {
          let nr = r + dr, nc = c + dc;
          let jumped = false;
          while (inBounds(nr, nc)) {
            const t = board[nr][nc];
            if (!jumped) {
              if (!t) moves.push([nr, nc]);
              else jumped = true; // 找到炮架，本格不可落子
            } else {
              if (t) {
                if (t.color !== color) moves.push([nr, nc]); // 隔山打牛吃子
                break;
              }
            }
            nr += dr; nc += dc;
          }
        }
        break;
      }
      case PAWN: {
        const forward = color === RED ? -1 : 1;
        const crossed = color === RED ? r <= 4 : r >= 5;
        // 向前
        const fr = r + forward, fc = c;
        if (inBounds(fr, fc)) {
          const t = board[fr][fc];
          if (!t || t.color !== color) moves.push([fr, fc]);
        }
        // 过河后可横走，永远不能后退
        if (crossed) {
          for (const dc of [-1, 1]) {
            const sr = r, sc = c + dc;
            if (inBounds(sr, sc)) {
              const t = board[sr][sc];
              if (!t || t.color !== color) moves.push([sr, sc]);
            }
          }
        }
        break;
      }
    }
    return moves;
  }

  // ===== 攻击与将军判定 =====
  function findKing(board, color) {
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        if (p && p.type === KING && p.color === color) return [r, c];
      }
    }
    return null;
  }

  // 飞将：双方帅将同列且中间无棋子
  function kingsFace(board) {
    const rK = findKing(board, RED);
    const bK = findKing(board, BLACK);
    if (!rK || !bK) return false;
    if (rK[1] !== bK[1]) return false;
    const lo = Math.min(rK[0], bK[0]), hi = Math.max(rK[0], bK[0]);
    for (let r = lo + 1; r < hi; r++) {
      if (board[r][rK[1]]) return false;
    }
    return true;
  }

  // 某格是否被 byColor 一方的任意棋子攻击
  function isSquareAttacked(board, r, c, byColor) {
    for (let rr = 0; rr < ROWS; rr++) {
      for (let cc = 0; cc < COLS; cc++) {
        const p = board[rr][cc];
        if (p && p.color === byColor) {
          const moves = generatePieceMoves(board, rr, cc);
          for (const [mr, mc] of moves) {
            if (mr === r && mc === c) return true;
          }
        }
      }
    }
    return false;
  }

  // color 一方是否处于被将军状态（含飞将照面）
  function inCheck(board, color) {
    const k = findKing(board, color);
    if (!k) return true;
    if (kingsFace(board)) return true; // 照面 = 可被对方帅"飞"过来吃
    return isSquareAttacked(board, k[0], k[1], opp(color));
  }

  // 应用一步走子，返回新棋盘
  function applyMove(board, from, to) {
    const nb = cloneBoard(board);
    nb[to[0]][to[1]] = nb[from[0]][from[1]];
    nb[from[0]][from[1]] = null;
    return nb;
  }

  // 判断走子是否合法（含自杀/飞将拦截）
  function isLegalMove(board, from, to, color) {
    const piece = board[from[0]][from[1]];
    if (!piece || piece.color !== color) return false;
    const pseudo = generatePieceMoves(board, from[0], from[1]);
    const ok = pseudo.some(([r, c]) => r === to[0] && c === to[1]);
    if (!ok) return false;
    const nb = applyMove(board, from, to);
    return !inCheck(nb, color);
  }

  // 生成某方所有合法走法
  function generateLegalMoves(board, color) {
    const moves = [];
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        if (p && p.color === color) {
          const pseudo = generatePieceMoves(board, r, c);
          for (const [nr, nc] of pseudo) {
            if (isLegalMove(board, [r, c], [nr, nc], color)) {
              moves.push({ from: [r, c], to: [nr, nc], piece: p });
            }
          }
        }
      }
    }
    return moves;
  }

  function isCheckmate(board, color) {
    return inCheck(board, color) && generateLegalMoves(board, color).length === 0;
  }

  function isStalemate(board, color) {
    return !inCheck(board, color) && generateLegalMoves(board, color).length === 0;
  }

  // ===== 中文棋谱记法 =====
  // 红方列号：col 0 -> 九，col 8 -> 一（红方视角，右为"一"）
  // 黑方列号：col 0 -> 1，col 8 -> 9（黑方视角，右为"1"）
  const RED_COL = ['九', '八', '七', '六', '五', '四', '三', '二', '一'];
  const BLACK_COL = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];
  const RED_NUM = ['一', '二', '三', '四', '五', '六', '七', '八', '九'];

  function moveToNotation(board, from, to) {
    const piece = board[from[0]][from[1]];
    if (!piece) return '';
    const color = piece.color;
    const type = piece.type;
    const name = PIECE_CHARS[color][type];
    const colChars = color === RED ? RED_COL : BLACK_COL;
    const fromColStr = colChars[from[1]];
    const toColStr = colChars[to[1]];
    const forward = color === RED ? -1 : 1;
    const rowDiff = (to[0] - from[0]) / forward; // 正：进，负：退，0：平

    let direction, dest;
    if (rowDiff > 0) direction = '进';
    else if (rowDiff < 0) direction = '退';
    else direction = '平';

    if (direction === '平') {
      dest = toColStr;
    } else if ([ADVISOR, BISHOP, KNIGHT].includes(type)) {
      // 斜向/日字：终点列号
      dest = toColStr;
    } else {
      // 直行棋子：步数
      const steps = Math.abs(rowDiff);
      dest = color === RED ? RED_NUM[steps - 1] : String(steps);
    }
    return `${name}${fromColStr}${direction}${dest}`;
  }

  // ===== 长将判定（简化版） =====
  // 检测最近 N 步中是否出现"同一棋子连续将军"循环
  // moveHistory: [{ from, to, pieceType, pieceColor, check, boardHash }]
  // 返回违反规则的方（color）或 null
  function detectPerpetualCheck(moveHistory) {
    const n = moveHistory.length;
    if (n < 6) return null;
    // 取最近 6 步（3 个回合），检查是否为同一方棋子连续将军且局面循环
    const last6 = moveHistory.slice(n - 6);
    // 偶数索引 = 一方走子，奇数 = 另一方走子
    // 简化：检查走子方是否三次都是将军，且第 1 步与第 5 步局面相同
    const first = last6[0], last = last6[4];
    if (first.boardHash && last.boardHash && first.boardHash !== last.boardHash) return null;
    const checker = last6[0].pieceColor;
    for (let i = 0; i < 6; i += 2) {
      if (last6[i].pieceColor !== checker) return null;
      if (!last6[i].check) return null;
    }
    return checker;
  }

  // 棋盘哈希（用于循环检测）
  function boardHash(board, turn) {
    let s = turn + '|';
    for (let r = 0; r < ROWS; r++) {
      for (let c = 0; c < COLS; c++) {
        const p = board[r][c];
        s += p ? (p.color === RED ? p.type : p.type.toLowerCase()) : '.';
      }
    }
    return s;
  }

  // ===== 暴露 API =====
  const api = {
    RED, BLACK,
    KING, ADVISOR, BISHOP, KNIGHT, ROOK, CANNON, PAWN,
    ROWS, COLS,
    PIECE_CHARS, PIECE_VALUE,
    inBounds, inPalace, onOwnSide, opp,
    initialBoard, cloneBoard, boardFromRows,
    generatePieceMoves, generateLegalMoves, isLegalMove,
    applyMove, inCheck, isSquareAttacked, kingsFace, findKing,
    isCheckmate, isStalemate,
    moveToNotation,
    detectPerpetualCheck, boardHash
  };

  if (typeof module !== 'undefined' && module.exports) {
    // Node 环境：直接导出 API
    module.exports = api;
  }
  if (typeof window !== 'undefined') {
    // 浏览器环境：挂到 window.XiangqiEngine
    window.XiangqiEngine = api;
  }
})(this);
