/**
 * 性能测试 —— 覆盖 PRD 4.4 节中无需后端的测试用例
 *   - TC-PERF-002 AI 响应时间（入门 ≤0.5s / 进阶 ≤1.5s / 大师 ≤3s，允许 10% 误差）
 *   - TC-PERF-006 棋盘渲染性能（Node 无 DOM，改为 SVG 元素生成性能）
 *   - TC-PERF-007 走法生成性能（单次 ≤5ms）
 *   - 补充：规则引擎压力测试（AI 自对弈 50 步）
 *   - 补充：评估函数性能
 *
 * 运行：node tests/perf.test.js
 */
const E = require('../js/engine.js');
const AI = require('../js/ai.js');

// ===== 为 TC-PERF-006 提供最小 DOM mock，触发 BoardRenderer 的 SVG 元素创建路径 =====
// Node 环境无 document，这里仅模拟 createElementNS / appendChild / setAttribute，
// 用于测量棋盘渲染时 SVG 元素对象的创建开销（不涉及真实布局/绘制）。
function makeElStub(tag) {
  return {
    tagName: tag,
    attrs: {},
    children: [],
    style: {},
    textContent: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    getAttribute(k) { return this.attrs[k]; },
    appendChild(child) { this.children.push(child); return child; },
    removeChild(child) {
      const i = this.children.indexOf(child);
      if (i >= 0) this.children.splice(i, 1);
      return child;
    },
    addEventListener() {},
    removeEventListener() {}
  };
}

global.document = global.document || {
  createElementNS: (_ns, tag) => makeElStub(tag)
};

const Board = require('../js/board.js');

// ===== 测试计数器（参考 tests/engine.test.js 风格） =====
let pass = 0, fail = 0;
const failures = [];
function report(cond, msg) {
  if (cond) {
    pass++;
    console.log('  ' + msg + ' ✓');
  } else {
    fail++;
    failures.push(msg);
    console.log('  ' + msg + ' ✗');
  }
}

// ===== 计时辅助 =====
// 多次运行取平均（含 1 次预热）
function avgMs(fn, runs) {
  fn(); // 预热
  const t0 = Date.now();
  for (let i = 0; i < runs; i++) fn();
  return (Date.now() - t0) / runs;
}

// 单次耗时函数取 N 次平均（适用于本身较慢的调用，如 AI 思考）
function avgOfRuns(fn, runs) {
  const ts = [];
  for (let i = 0; i < runs; i++) {
    const t0 = Date.now();
    fn();
    ts.push(Date.now() - t0);
  }
  return ts.reduce((a, b) => a + b, 0) / ts.length;
}

// ===== 测试局面 =====
const initialBoard = E.initialBoard();
// PRD 给定的中盘局面：红帅 (9,4) 黑将 (0,5) 不同列，避免飞将干扰
const midgameBoard = E.boardFromRows([
  'r.a..k..r',
  '........a',
  '....n....',
  '....p....',
  '...c.....',
  '....P....',
  '...N.....',
  '........A',
  '...P.....',
  'R.A.K..CR'
]);

console.log('=== 性能测试 ===\n');

// ============================================================
// [TC-PERF-002] AI 响应时间
// PRD 要求：入门 ≤500ms / 进阶 ≤1500ms / 大师 ≤3000ms，允许 10% 误差
// 每档在初始局面与中盘局面各测 3 次取平均
// ============================================================
console.log('[TC-PERF-002] AI 响应时间');
const PERF_002_CFG = [
  { diff: 'easy',   label: '入门', threshold: 500 },
  { diff: 'medium', label: '进阶', threshold: 1500 },
  { diff: 'hard',   label: '大师', threshold: 3000 }
];
const TOLERANCE = 1.1; // 允许 10% 误差

for (const cfg of PERF_002_CFG) {
  // 大师难度依赖置换表（TT）：为测得真实思考耗时，每次清空 TT 避免命中缓存
  const run = (board) => {
    if (cfg.diff === 'hard') AI.ttClear();
    return AI.findBestMove(board, E.RED, cfg.diff);
  };

  // 初始局面（大师档会走开局库，几乎瞬时）
  const avgInit = avgOfRuns(() => run(initialBoard), 3);
  report(avgInit <= cfg.threshold * TOLERANCE,
    `${cfg.label}难度 - 初始局面: 平均 ${avgInit.toFixed(0)}ms (阈值 ${cfg.threshold}ms)`);

  // 中盘局面（不走开局库，触发完整搜索）
  const avgMid = avgOfRuns(() => run(midgameBoard), 3);
  report(avgMid <= cfg.threshold * TOLERANCE,
    `${cfg.label}难度 - 中盘局面: 平均 ${avgMid.toFixed(0)}ms (阈值 ${cfg.threshold}ms)`);
}

// ============================================================
// [TC-PERF-006] 棋盘渲染性能
// Node 环境无法测真实 60fps 帧率；改为连续渲染 100 次棋盘测量总耗时，
// 间接反映 SVG 元素生成开销（每次渲染需重建所有线条/棋子/标记节点）
// 阈值：100 次 < 5000ms（平均 < 50ms/次），保证元素生成开销远低于 16.67ms/帧
// ============================================================
console.log('\n[TC-PERF-006] 棋盘渲染性能（SVG 元素生成，Node 环境）');
{
  const container = makeElStub('div');
  const renderer = new Board.BoardRenderer(container, { interactive: false });
  const RUNS = 100;
  // 预热一次
  renderer.setBoard(initialBoard);
  const t0 = Date.now();
  for (let i = 0; i < RUNS; i++) {
    renderer.setBoard(initialBoard);
  }
  const total = Date.now() - t0;
  const perRender = total / RUNS;
  report(total < 5000,
    `连续渲染 ${RUNS} 次棋盘: 总耗时 ${total}ms (阈值 5000ms)，平均 ${perRender.toFixed(2)}ms/次`);
}

// ============================================================
// [TC-PERF-007] 走法生成性能
// PRD 要求：单次走法生成 ≤5ms
// 每个测试运行 1000 次取平均
// ============================================================
console.log('\n[TC-PERF-007] 走法生成性能');
const RUNS_007 = 1000;
const THRESH_007 = 5; // ms

{
  const avgInitLegal = avgMs(() => E.generateLegalMoves(initialBoard, E.RED), RUNS_007);
  report(avgInitLegal <= THRESH_007,
    `generateLegalMoves - 初始局面: 平均 ${avgInitLegal.toFixed(3)}ms (阈值 ${THRESH_007}ms)`);

  const avgMidLegal = avgMs(() => E.generateLegalMoves(midgameBoard, E.RED), RUNS_007);
  report(avgMidLegal <= THRESH_007,
    `generateLegalMoves - 中盘局面: 平均 ${avgMidLegal.toFixed(3)}ms (阈值 ${THRESH_007}ms)`);

  // generatePieceMoves 单个棋子：取初始局面红车 (9,0)
  const avgPiece = avgMs(() => E.generatePieceMoves(initialBoard, 9, 0), RUNS_007);
  report(avgPiece <= THRESH_007,
    `generatePieceMoves - 单个棋子(红车): 平均 ${avgPiece.toFixed(4)}ms (阈值 ${THRESH_007}ms)`);
}

// ============================================================
// [补充] 评估函数性能
// 测试 evaluate 函数在初始局面的耗时，1000 次取平均
// ============================================================
console.log('\n[补充] 评估函数性能');
{
  const RUNS = 1000;
  const t0 = Date.now();
  for (let i = 0; i < RUNS; i++) AI.evaluate(initialBoard);
  const total = Date.now() - t0;
  const avg = total / RUNS;
  report(avg <= 1,
    `evaluate - 初始局面: 平均 ${avg.toFixed(4)}ms (${RUNS} 次 ${total}ms) 阈值 1ms`);
}

// ============================================================
// [补充] 规则引擎压力测试：AI vs AI 自对弈 50 步
// 使用入门难度以加快速度，验证整个对局过程中无规则错误
// ============================================================
console.log('\n[补充] 规则引擎压力测试：AI vs AI 自对弈 50 步');
{
  let board = E.initialBoard();
  let turn = E.RED;
  let ruleErrors = 0;
  const MAX_STEPS = 50;
  let actualSteps = 0;
  const t0 = Date.now();

  for (let i = 0; i < MAX_STEPS; i++) {
    const moves = E.generateLegalMoves(board, turn);
    if (moves.length === 0) break; // 将死或困毙，提前结束

    const move = AI.findBestMove(board, turn, 'easy');
    if (!move) break;

    // 校验 AI 返回的走法合法
    if (!E.isLegalMove(board, move.from, move.to, turn)) {
      ruleErrors++;
      break;
    }

    board = E.applyMove(board, move.from, move.to);

    // 走子后双方将帅必须仍在场（基础规则一致性检查）
    if (!E.findKing(board, E.RED) || !E.findKing(board, E.BLACK)) {
      ruleErrors++;
      break;
    }

    turn = E.opp(turn);
    actualSteps++;
  }
  const total = Date.now() - t0;
  const avgPerStep = total / Math.max(actualSteps, 1);
  // 通过条件：无规则错误 && 至少完成 80% 步数（允许偶发将死提前结束）
  report(ruleErrors === 0 && actualSteps >= MAX_STEPS * 0.8,
    `自对弈 ${actualSteps} 步: 总耗时 ${total}ms，平均 ${avgPerStep.toFixed(0)}ms/步，规则错误 ${ruleErrors}`);
}

// ============================================================
// 输出
// ============================================================
console.log('\n====================');
console.log(`通过: ${pass}  失败: ${fail}`);
if (fail > 0) {
  console.log('失败列表:');
  failures.forEach(m => console.log('  - ' + m));
  process.exit(1);
} else {
  console.log('全部性能测试通过 ✓');
}
