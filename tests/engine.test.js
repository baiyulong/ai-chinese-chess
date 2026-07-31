/**
 * 规则引擎单元测试 —— 覆盖 PRD 4.1 节 TC-RULE-001 ~ TC-RULE-012
 * 运行：node tests/engine.test.js
 *
 * 注意：为避免飞将干扰，所有局面将红帅/黑将放在不同列上（红 (9,3) 黑 (0,5)）
 */
const E = require('../js/engine.js');
const {
  RED, BLACK, KING, ADVISOR, BISHOP, KNIGHT, ROOK, CANNON, PAWN,
  boardFromRows, isLegalMove, applyMove, inCheck, generateLegalMoves,
  isCheckmate, isStalemate, moveToNotation
} = E;

let pass = 0, fail = 0;
const failures = [];
function ok(cond, msg) {
  if (cond) { pass++; }
  else { fail++; failures.push(msg); console.log('  ✗ FAIL: ' + msg); }
}

function empty() {
  return Array.from({ length: 10 }, () => Array(9).fill(null));
}
function set(board, r, c, type, color) {
  board[r][c] = { type, color };
  return board;
}
function legal(b, fr, fc, tr, tc, color) {
  return isLegalMove(b, [fr, fc], [tr, tc], color);
}
// 标配局面：红帅 (9,3) 黑将 (0,5) 在不同列，避免飞将干扰基础走法测试
function stdBoard() {
  const b = empty();
  set(b, 9, 3, KING, RED);
  set(b, 0, 5, KING, BLACK);
  return b;
}

// ============ TC-RULE-001 车直线移动无阻挡 ============
(function () {
  const b = stdBoard();
  set(b, 9, 0, ROOK, RED);
  ok(legal(b, 9, 0, 5, 0, RED), 'TC001 车 (9,0)->(5,0) 竖直合法');
  ok(legal(b, 9, 0, 9, 1, RED), 'TC001 车 (9,0)->(9,1) 横移合法');
  ok(!legal(b, 9, 0, 9, 3, RED), 'TC001 车 (9,0)->(9,3) 吃己方帅应非法');
  set(b, 7, 0, PAWN, BLACK); // 中间阻挡
  ok(!legal(b, 9, 0, 5, 0, RED), 'TC001 有阻挡车不能跨子');
})();

// ============ TC-RULE-002 马走日字与蹩马腿 ============
(function () {
  const b = stdBoard();
  set(b, 9, 1, KNIGHT, RED);
  ok(legal(b, 9, 1, 7, 0, RED), 'TC002 马 (9,1)->(7,0) 合法');
  ok(legal(b, 9, 1, 7, 2, RED), 'TC002 马 (9,1)->(7,2) 合法');
  set(b, 8, 1, PAWN, BLACK); // 蹩马腿在 (8,1)，挡住 (9,1)->(7,0) 与 (9,1)->(7,2)
  ok(!legal(b, 9, 1, 7, 0, RED), 'TC002 蹩马腿后 (9,1)->(7,0) 非法');
  ok(!legal(b, 9, 1, 7, 2, RED), 'TC002 蹩马腿后 (9,1)->(7,2) 也非法（共享同一条腿）');
  // 移除蹩马腿后恢复
  b[8][1] = null;
  ok(legal(b, 9, 1, 7, 0, RED), 'TC002 解除蹩马腿后 (9,1)->(7,0) 合法');
})();

// ============ TC-RULE-003 象走田字与塞象眼 ============
(function () {
  const b = stdBoard();
  set(b, 9, 2, BISHOP, RED);
  ok(legal(b, 9, 2, 7, 0, RED), 'TC003 相 (9,2)->(7,0) 合法');
  ok(legal(b, 9, 2, 7, 4, RED), 'TC003 相 (9,2)->(7,4) 合法');
  ok(!legal(b, 9, 2, 3, 2, RED), 'TC003 相过河 (9,2)->(3,2) 非法');
  set(b, 8, 1, PAWN, BLACK); // 塞象眼
  ok(!legal(b, 9, 2, 7, 0, RED), 'TC003 塞象眼后 (9,2)->(7,0) 非法');
})();

// ============ TC-RULE-004 炮移动与隔山打牛 ============
(function () {
  const b = stdBoard();
  set(b, 7, 1, CANNON, RED);
  ok(legal(b, 7, 1, 7, 5, RED) === false ? false : true, 'TC004 炮 (7,1)->(7,5) 平移前检查');
  // 实际：col 5 有黑将，炮平移到 (7,5) 是吃黑将吗？黑将在 (0,5) 不在 (7,5)
  ok(legal(b, 7, 1, 7, 5, RED), 'TC004 炮无炮架平移 (7,1)->(7,5) 合法');
  set(b, 7, 3, PAWN, BLACK); // 炮架
  set(b, 7, 5, PAWN, BLACK); // 目标黑棋
  ok(legal(b, 7, 1, 7, 5, RED), 'TC004 炮隔一炮架吃 (7,1)->(7,5) 合法');
  set(b, 7, 2, PAWN, BLACK); // 多一个棋子，两个炮架
  ok(!legal(b, 7, 1, 7, 5, RED), 'TC004 炮隔两个棋子吃应非法');
})();

// ============ TC-RULE-005 兵卒过河前后走法 ============
(function () {
  const b = stdBoard();
  set(b, 6, 4, PAWN, RED);
  ok(legal(b, 6, 4, 5, 4, RED), 'TC005 兵未过河向前 (6,4)->(5,4) 合法');
  ok(!legal(b, 6, 4, 6, 3, RED), 'TC005 兵未过河横走 (6,4)->(6,3) 非法');
  // 过河后
  const b2 = stdBoard();
  set(b2, 4, 4, PAWN, RED);
  ok(legal(b2, 4, 4, 3, 4, RED), 'TC005 兵过河向前 (4,4)->(3,4) 合法');
  ok(legal(b2, 4, 4, 4, 3, RED), 'TC005 兵过河横走 (4,4)->(4,3) 合法');
  ok(!legal(b2, 4, 4, 5, 4, RED), 'TC005 兵过河后退 (4,4)->(5,4) 非法');
  // 黑卒测试：未过河指 row 0-4（黑方视角）
  const b3 = stdBoard();
  set(b3, 4, 4, PAWN, BLACK);  // 黑卒在 row 4 未过河
  ok(legal(b3, 4, 4, 5, 4, BLACK), 'TC005 黑卒未过河向前 (4,4)->(5,4) 合法');
  ok(!legal(b3, 4, 4, 4, 3, BLACK), 'TC005 黑卒未过河横走 (4,4)->(4,3) 非法');
  // 黑卒过河后（row 5-9）
  const b4 = stdBoard();
  set(b4, 6, 4, PAWN, BLACK);
  ok(legal(b4, 6, 4, 7, 4, BLACK), 'TC005 黑卒过河向前 (6,4)->(7,4) 合法');
  ok(legal(b4, 6, 4, 6, 3, BLACK), 'TC005 黑卒过河横走 (6,4)->(6,3) 合法');
})();

// ============ TC-RULE-006 帅将不出九宫 ============
(function () {
  // 红帅放在 (9,4) 不与黑将同列：黑将放 (0,0)
  const b = empty();
  set(b, 9, 4, KING, RED);
  set(b, 0, 0, KING, BLACK);
  ok(legal(b, 9, 4, 8, 4, RED), 'TC006 帅 (9,4)->(8,4) 宫内合法');
  ok(legal(b, 9, 4, 9, 3, RED), 'TC006 帅 (9,4)->(9,3) 宫内合法');
  ok(legal(b, 9, 4, 9, 5, RED), 'TC006 帅 (9,4)->(9,5) 宫内合法');
  ok(!legal(b, 9, 4, 9, 2, RED), 'TC006 帅 (9,4)->(9,2) 出宫非法');
  ok(!legal(b, 9, 4, 7, 4, RED), 'TC006 帅 (9,4)->(7,4) 出宫非法');
})();

// ============ TC-RULE-007 飞将（照面）检测 ============
(function () {
  // 红帅 (9,4)、黑将 (0,4) 同列，中间无棋 -> 任何让两王同列无阻挡的走法都非法
  const b = empty();
  set(b, 9, 4, KING, RED);
  set(b, 0, 4, KING, BLACK);
  // 红帅走 (9,4)->(8,4) 后两王仍同列无棋 -> 飞将，非法
  ok(!legal(b, 9, 4, 8, 4, RED), 'TC007 红帅走 (9,4)->(8,4) 形成飞将非法');
  // 红帅走 (9,4)->(9,3) 离开 col 4 -> 合法
  ok(legal(b, 9, 4, 9, 3, RED), 'TC007 红帅走 (9,4)->(9,3) 离开中线合法');
  // 在 (5,4) 放棋子阻挡，飞将解除，(9,4)->(8,4) 应合法
  set(b, 5, 4, PAWN, RED);
  ok(legal(b, 9, 4, 8, 4, RED), 'TC007 有棋子阻挡后飞将解除');
})();

// ============ TC-RULE-008 自杀走法拦截 ============
// PRD 原文：黑车 (0,4)，红帅 (9,4)，红兵 (5,4)
// 但 PRD 同时说"形成照面"——这要求两王同列，故此处补充黑将 (0,0)
// 测试目标：红兵横走离开 col 4 后会暴露红帅给黑车 -> 自杀走法非法
(function () {
  const b = empty();
  set(b, 0, 4, ROOK, BLACK);  // 黑车在 col 4
  set(b, 9, 4, KING, RED);     // 红帅在 col 4
  set(b, 0, 0, KING, BLACK);   // 黑将在 (0,0) 避免飞将
  set(b, 5, 4, PAWN, RED);     // 红兵阻挡 col 4
  // 红兵向前走 (5,4)->(4,4)：仍在 col 4，仍阻挡，合法
  ok(legal(b, 5, 4, 4, 4, RED), 'TC008 红兵向前 (5,4)->(4,4) 仍阻挡合法');
  // 红兵横走 (5,4)->(5,3)：离开 col 4，红帅暴露给黑车 -> 自杀非法
  ok(!legal(b, 5, 4, 5, 3, RED), 'TC008 红兵横走 (5,4)->(5,3) 暴露红帅应非法');
})();

// ============ TC-RULE-009 将军检测 ============
(function () {
  const b = empty();
  set(b, 0, 4, KING, BLACK);   // 黑将
  set(b, 9, 0, ROOK, RED);
  set(b, 9, 4, KING, RED);     // 红帅 (与黑将同列 col 4 但有红车在 (9,0)...)
  // 红车 (9,0) 不在 col 4，不将军黑将
  // 但红帅 (9,4) 与黑将 (0,4) 同列无棋 -> 飞将 -> 黑将已被将军
  // 改：把红帅挪到 (9,3)
  const b1 = empty();
  set(b1, 0, 4, KING, BLACK);
  set(b1, 9, 3, KING, RED);
  set(b1, 9, 0, ROOK, RED);
  ok(!inCheck(b1, BLACK), 'TC009 红车未对将时黑将不应被将军');
  // 红车走到 (1,4) 与黑将同列，将军
  const b2 = applyMove(b1, [9, 0], [1, 0]);
  // 红 (1,0) 车不在 col 4，仍不将军黑将
  ok(!inCheck(b2, BLACK), 'TC009 红车在 (1,0) 不将军黑将');
  // 把红车放到 (1,4) 模拟将军
  const b3 = empty();
  set(b3, 0, 4, KING, BLACK);
  set(b3, 9, 3, KING, RED);
  set(b3, 1, 4, ROOK, RED);
  ok(inCheck(b3, BLACK), 'TC009 红车与黑将同列无阻挡应将军');
  // 黑将吃掉将军的车 (0,4)->(1,4)：车被吃，黑将到 (1,4)
  // 红帅在 (9,3)，黑将在 (1,4)，不同列，无飞将；红方无其他攻击子 -> 解除将军
  const escaped = applyMove(b3, [0, 4], [1, 4]);
  ok(!inCheck(escaped, BLACK), 'TC009 黑将吃车 (0,4)->(1,4) 解除将军');
})();

// ============ TC-RULE-010 将死判定 ============
// 构造简单将死：黑将 (0,4) 被红车将军且无路可逃
(function () {
  const b = empty();
  set(b, 0, 4, KING, BLACK);  // 黑将
  set(b, 1, 4, ROOK, RED);    // 红车将军（同列相邻）
  set(b, 0, 3, PAWN, BLACK);   // 黑将左移受阻（己方兵）
  set(b, 0, 5, PAWN, BLACK);  // 黑将右移受阻（己方兵）
  // 黑将吃车 (0,4)->(1,4)? 吃后黑将在 (1,4)，col 4 上红帅若在 (9,4) 则飞将
  set(b, 9, 4, KING, RED);
  // 黑将 (0,4) 想前移到 (1,4) 吃车，但吃后两王同列无棋 -> 飞将，非法
  // 黑将 (0,4) 想左 (0,3)：是己方兵 -> 不能
  // 黑将 (0,4) 想右 (0,5)：是己方兵 -> 不能
  // 没法垫子阻拦（车紧贴）
  // -> 将死
  ok(isCheckmate(b, BLACK), 'TC010 构造局面应判将死');
})();

// ============ TC-RULE-011 困毙判定 ============
// 构造黑将 (0,4) 三向出口均被攻击但当前不在将军中
(function () {
  // 黑将 (0,4)；红帅在 (9,3) 不同列避免飞将
  // (0,3) 被红车 (2,3) 攻击（同列无阻挡）
  // (0,5) 被红车 (2,5) 攻击（同列无阻挡）
  // (1,4) 被红车 (1,0) 攻击（同行无阻挡）
  // 验证：黑将当前 (0,4) 不被任何红子攻击 -> 不在将军中
  const b = empty();
  set(b, 0, 4, KING, BLACK);
  set(b, 9, 3, KING, RED);
  set(b, 2, 3, ROOK, RED);     // 控制 col 3 -> (0,3) 被攻击
  set(b, 2, 5, ROOK, RED);     // 控制 col 5 -> (0,5) 被攻击
  set(b, 1, 0, ROOK, RED);     // 控制 row 1 -> (1,4) 被攻击
  ok(!inCheck(b, BLACK), 'TC011 黑将当前未被将军');
  ok(isStalemate(b, BLACK), 'TC011 黑将三向被堵应判困毙');
})();

// ============ TC-RULE-012 长将作负（简化检测） ============
(function () {
  const history = [
    { from: [1, 4], to: [2, 4], pieceType: ROOK, pieceColor: RED, check: true, boardHash: 'h1' },
    { from: [0, 4], to: [0, 5], pieceType: KING, pieceColor: BLACK, check: false, boardHash: 'h2' },
    { from: [2, 4], to: [1, 4], pieceType: ROOK, pieceColor: RED, check: true, boardHash: 'h3' },
    { from: [0, 5], to: [0, 4], pieceType: KING, pieceColor: BLACK, check: false, boardHash: 'h4' },
    { from: [1, 4], to: [2, 4], pieceType: ROOK, pieceColor: RED, check: true, boardHash: 'h1' },
    { from: [0, 4], to: [0, 5], pieceType: KING, pieceColor: BLACK, check: false, boardHash: 'h2' }
  ];
  const violator = E.detectPerpetualCheck(history);
  ok(violator === RED, 'TC012 检测到红方长将，应返回 RED');
})();

// ============ 额外测试 ============
(function () {
  // 初始局面每方应有 44 种合法走法
  const b = E.initialBoard();
  const rm = generateLegalMoves(b, RED);
  ok(rm.length === 44, `TC-INIT 红方初始走法数应为 44，实际 ${rm.length}`);
  const bm = generateLegalMoves(b, BLACK);
  ok(bm.length === 44, `TC-INIT 黑方初始走法数应为 44，实际 ${bm.length}`);
})();

(function () {
  // 吃己方棋子非法
  const b = stdBoard();
  set(b, 9, 0, ROOK, RED);
  set(b, 9, 1, KNIGHT, RED);
  ok(!legal(b, 9, 0, 9, 1, RED), 'TC-EDGE 车吃己方马应非法');
})();

(function () {
  // 非己方回合走子非法
  const b = stdBoard();
  set(b, 0, 0, ROOK, BLACK);
  ok(!legal(b, 0, 0, 5, 0, RED), 'TC-EDGE 红方回合走黑车应非法');
  // 修正：legal() 调用时 color=RED 但棋子是黑车，isLegalMove 内部检查 piece.color !== color 会拦截
  ok(legal(b, 0, 0, 5, 0, BLACK), 'TC-EDGE 黑方回合走黑车应合法');
})();

(function () {
  // 棋谱记法基本检查
  const b = stdBoard();
  set(b, 7, 1, CANNON, RED);
  // 红炮 (7,1) 平到 (7,4)：col 1=八，col 4=五 -> "炮八平五"
  const notation = moveToNotation(b, [7, 1], [7, 4]);
  ok(notation === '炮八平五', `TC-NOTATION 应为"炮八平五"，实际 "${notation}"`);
  // 红炮前进
  const n2 = moveToNotation(b, [7, 1], [4, 1]);
  // 前进 3 步 -> 红用汉字"三" -> "炮八进三"
  ok(n2 === '炮八进三', `TC-NOTATION 应为"炮八进三"，实际 "${n2}"`);
})();

// ============ 输出 ============
console.log('\n====================');
console.log(`通过: ${pass}  失败: ${fail}`);
if (fail > 0) {
  console.log('失败列表:');
  failures.forEach(m => console.log('  - ' + m));
  process.exit(1);
} else {
  console.log('全部测试通过 ✓');
}
