// AI 引擎烟测：检查能返回合法走法 + 性能可接受
const E = require('../js/engine.js');
const AI = require('../js/ai.js');

const b = E.initialBoard();
console.log('初始局面，AI 执红思考...');

['easy', 'medium', 'hard'].forEach(diff => {
  const t0 = Date.now();
  const move = AI.findBestMove(b, E.RED, diff);
  const t1 = Date.now();
  console.log(`  [${diff}] 用时 ${t1 - t0}ms，走法: (${move.from}) -> (${move.to})，棋子 ${move.piece.type}`);
  // 验证合法
  const legal = E.isLegalMove(b, move.from, move.to, E.RED);
  console.log(`    合法性: ${legal ? 'OK' : 'ILLEGAL'}`);
});

// 简单杀棋测试：黑将被红车将死一步内
console.log('\n单步杀局测试...');
const b2 = E.boardFromRows([
  '....k....',
  '....R....',  // 红车将军
  '.........',
  '.........',
  '.........',
  '.........',
  '.........',
  '.........',
  '.........',
  '...K.....'
]);
const t2 = Date.now();
const m2 = AI.findBestMove(b2, E.RED, 'medium');
console.log(`  红方一步杀用时 ${Date.now() - t2}ms，走法: (${m2.from}) -> (${m2.to})`);
