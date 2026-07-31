/**
 * 主应用控制器
 * - 屏幕切换（主菜单 / 对局 / 设置 / 棋谱）
 * - 模式：人机对战（3 档难度）、本地双人、残局闯关
 * - 对局流程：回合管理、将军/将死/困毙检测、超时
 * - 操作：悔棋、认输、求和、查看棋谱
 * - 棋谱记录与复盘
 * - 设置持久化（localStorage）
 *
 * 联机对战需要后端，本应用暂以本地双人对战替代。
 */
(function () {
  'use strict';

  const E = window.XiangqiEngine;
  const AI = window.XiangqiAI;
  const Board = window.XiangqiBoard;

  // 引用常用枚举（必须在使用前解构）
  const { RED, BLACK, KING, ROWS, COLS, PIECE_CHARS } = E;

  // ===== 应用状态 =====
  const state = {
    screen: 'menu',           // menu / game / settings / history
    mode: null,                // 'ai' | 'local' | 'endgame'
    aiDifficulty: 'medium',   // easy | medium | hard
    aiColor: BLACK,            // AI 执黑
    endgameId: null,
    board: null,               // 当前棋盘
    turn: RED,                 // 当前回合方
    history: [],               // 走子历史 [{from, to, piece, captured, notation, boardSnapshot, check}]
    undone: [],                // 悔棋后的栈
    selected: null,            // {row, col}
    legalTargets: [],
    gameOver: false,
    winner: null,
    timer: { red: 0, black: 0, active: false, lastTick: 0 }, // 秒
    timerConfig: 15 * 60,     // 每方 15 分钟
    timerEnabled: true,
    movesSinceCapture: 0,     // 自然限着计数
    undoCount: { red: 0, black: 0 },  // 每方悔棋次数
    drawOfferCount: { red: 0, black: 0 },
    pendingDrawOffer: null,    // { from: color }
    aiThinking: false,
    review: { active: false, step: 0 }
  };

  // ===== 设置 =====
  const SETTINGS_KEY = 'xiangqi_settings_v1';
  const defaultSettings = {
    theme: 'classic',
    showHints: true,
    showLastMove: true,
    autoFlip: true,        // 己方始终在下（联网模式）
    soundEnabled: true,
    pieceStyle: 'kaiti'
  };
  let settings = loadSettings();

  function loadSettings() {
    try {
      const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
      return Object.assign({}, defaultSettings, s);
    } catch (e) {
      return Object.assign({}, defaultSettings);
    }
  }
  function saveSettings() {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    } catch (e) { /* 忽略 */ }
  }

  // ===== DOM 引用 =====
  let renderer = null;
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // ===== 残局关卡 =====
  // 红方先行，玩家执红，N 步内将死对方
  const ENDGAMES = [
    {
      id: 1,
      name: '单兵擒王',
      desc: '红兵单兵擒王，3 步内将死',
      maxMoves: 8,
      board: E.boardFromRows([
        '....k....',
        '.........',
        '.........',
        '.........',
        '....P....',
        '.........',
        '.........',
        '.........',
        '.........',
        '....K....'
      ])
    },
    {
      id: 2,
      name: '车马冷着',
      desc: '红车红马配合，5 步内将死',
      maxMoves: 10,
      board: E.boardFromRows([
        '....k....',
        '.........',
        '.........',
        '....R....',
        '.........',
        '.........',
        '......N..',
        '.........',
        '.........',
        '...K.....'
      ])
    },
    {
      id: 3,
      name: '马后炮杀',
      desc: '红马红炮配合，3 步内将死',
      maxMoves: 6,
      board: E.boardFromRows([
        '....k....',
        '.........',
        '.........',
        '....N....',
        '.........',
        '....C....',
        '.........',
        '.........',
        '.........',
        '...K.....'
      ])
    },
    {
      id: 4,
      name: '双车闹将',
      desc: '双车杀王，4 步内将死',
      maxMoves: 8,
      board: E.boardFromRows([
        '....k....',
        '.........',
        'R........',
        '.........',
        '.........',
        '.........',
        '.........',
        '........R',
        '.........',
        '...K.....'
      ])
    },
    {
      id: 5,
      name: '铁门栓',
      desc: '红炮封锁，2 步内将死',
      maxMoves: 4,
      board: E.boardFromRows([
        '....k....',
        '.........',
        '....C....',
        '....P....',
        '.........',
        '.........',
        '.........',
        '.........',
        '.........',
        '...K.....'
      ])
    },
    {
      id: 6,
      name: '大刀剜心',
      desc: '车炮配合杀王，5 步内将死',
      maxMoves: 10,
      board: E.boardFromRows([
        '....k....',
        '....R....',
        '.........',
        '.........',
        '.........',
        '.........',
        '....C....',
        '.........',
        '.........',
        '...K.....'
      ])
    }
  ];

  // ===== 屏幕切换 =====
  function showScreen(name) {
    state.screen = name;
    $$('.screen').forEach(s => s.classList.remove('active'));
    const el = $(`#screen-${name}`);
    if (el) el.classList.add('active');
  }

  // ===== 主菜单 =====
  function renderMenu() {
    showScreen('menu');
  }

  // ===== 开始一局对局 =====
  function startGame(mode, options) {
    options = options || {};
    state.mode = mode;
    state.history = [];
    state.undone = [];
    state.selected = null;
    state.legalTargets = [];
    state.gameOver = false;
    state.winner = null;
    state.movesSinceCapture = 0;
    state.undoCount = { red: 0, black: 0 };
    state.drawOfferCount = { red: 0, black: 0 };
    state.pendingDrawOffer = null;
    state.aiThinking = false;
    state.review = { active: false, step: 0 };

    // 初始化棋盘
    if (mode === 'endgame' && options.endgameId) {
      const eg = ENDGAMES.find(e => e.id === options.endgameId);
      if (!eg) return;
      state.endgameId = eg.id;
      state.board = E.cloneBoard(eg.board);
      state.turn = RED;
      state.maxMoves = eg.maxMoves;
      state.endgameName = eg.name;
      $('#endgame-banner').textContent = `残局：${eg.name}（${eg.maxMoves / 2} 回合内将死）`;
      $('#endgame-banner').style.display = 'block';
    } else if (mode === 'local') {
      state.board = E.initialBoard();
      state.turn = RED;
      $('#endgame-banner').style.display = 'none';
    } else if (mode === 'ai') {
      state.aiDifficulty = options.difficulty || 'medium';
      state.aiColor = options.aiColor || BLACK;
      state.board = E.initialBoard();
      state.turn = RED;
      $('#endgame-banner').style.display = 'none';
    }

    // 计时
    state.timerEnabled = mode !== 'ai'; // 人机模式默认无时限
    if (state.timerEnabled) {
      state.timer.red = state.timerConfig;
      state.timer.black = state.timerConfig;
      state.timer.active = true;
      state.timer.lastTick = Date.now();
    } else {
      state.timer.active = false;
    }

    // 视角
    const orientation = (mode === 'ai' && state.aiColor === RED) ? BLACK : RED;
    showScreen('game');
    initBoard(orientation);
    updateInfoBar();
    renderMoveHistory();

    // 若 AI 先手
    if (mode === 'ai' && state.aiColor === RED) {
      scheduleAI();
    }
  }

  function initBoard(orientation) {
    const container = $('#board');
    container.innerHTML = '';
    renderer = new Board.BoardRenderer(container, {
      theme: settings.theme,
      orientation,
      showHints: settings.showHints,
      showLastMove: settings.showLastMove,
      interactive: true,
      onSelect: (row, col) => handleSquareClick(row, col)
    });
    renderer.setBoard(state.board);
  }

  // ===== 处理棋盘点击 =====
  function handleSquareClick(row, col) {
    if (state.gameOver || state.aiThinking || state.review.active) return;
    if (state.mode === 'ai' && state.turn === state.aiColor) return; // AI 回合不响应

    const piece = state.board[row][col];

    // 已选中棋子时
    if (state.selected) {
      const from = [state.selected.row, state.selected.col];

      // 再次点击同一棋子：取消选中
      if (from[0] === row && from[1] === col) {
        renderer.deselect();
        state.selected = null;
        state.legalTargets = [];
        return;
      }

      // 点击另一个己方棋子：切换选中
      if (piece && piece.color === state.turn) {
        const targets = computeLegalTargets(row, col);
        renderer.selectPiece(row, col, targets);
        state.selected = { row, col };
        state.legalTargets = targets;
        playSound('select');
        return;
      }

      // 点击目标点：尝试走子
      const isTarget = state.legalTargets.some(([r, c]) => r === row && c === col);
      if (isTarget) {
        executeMove(from, [row, col]);
        return;
      }

      // 点击非法位置：取消选中
      renderer.deselect();
      state.selected = null;
      state.legalTargets = [];
      return;
    }

    // 未选中：点击己方棋子选中
    if (piece && piece.color === state.turn) {
      const targets = computeLegalTargets(row, col);
      if (targets.length === 0) {
        // 该棋子无合法走法，给个视觉反馈但不选中
        flashToast('该棋子无可走位置');
        return;
      }
      renderer.selectPiece(row, col, targets);
      state.selected = { row, col };
      state.legalTargets = targets;
      playSound('select');
    }
  }

  function computeLegalTargets(row, col) {
    const pseudo = E.generatePieceMoves(state.board, row, col);
    return pseudo.filter(([r, c]) => E.isLegalMove(state.board, [row, col], [r, c], state.turn));
  }

  // ===== 执行走子 =====
  function executeMove(from, to) {
    const piece = state.board[from[0]][from[1]];
    const captured = state.board[to[0]][to[1]];
    const notation = E.moveToNotation(state.board, from, to);

    // 走子前的棋盘快照（用于悔棋/复盘）
    const snapshot = {
      board: E.cloneBoard(state.board),
      turn: state.turn,
      movesSinceCapture: state.movesSinceCapture,
      timer: { red: state.timer.red, black: state.timer.black }
    };

    // 应用走子（带动画）
    const newBoard = E.applyMove(state.board, from, to);
    renderer.deselect();
    state.selected = null;
    state.legalTargets = [];

    renderer.setBoardAnimated(newBoard, { from, to });
    state.board = newBoard;
    renderer.setLastMove(from, to);

    // 记录历史
    state.history.push({
      from, to, piece: { ...piece }, captured: captured ? { ...captured } : null,
      notation, snapshot, check: false
    });
    state.undone = []; // 走新子后清空 redo 栈

    // 自然限着
    if (captured) state.movesSinceCapture = 0;
    else state.movesSinceCapture++;

    // 切换回合
    state.turn = E.opp(state.turn);

    // 检测将军/将死/困毙
    const opponentInCheck = E.inCheck(state.board, state.turn);
    state.history[state.history.length - 1].check = opponentInCheck;
    if (opponentInCheck) {
      const kingPos = E.findKing(state.board, state.turn);
      renderer.setCheck(kingPos);
      playSound('check');
    } else {
      renderer.clearCheckKing();
    }

    // 将死/困毙
    const checkmate = E.isCheckmate(state.board, state.turn);
    const stalemate = E.isStalemate(state.board, state.turn);
    if (checkmate) {
      endGame(E.opp(state.turn), '将死');
      playSound('win');
      return;
    } else if (stalemate) {
      endGame(E.opp(state.turn), '困毙');
      playSound('win');
      return;
    }

    // 自然限着判和
    if (state.movesSinceCapture >= 120) {
      endGame(null, '自然限着和棋');
      return;
    }

    // 残局步数检查
    if (state.mode === 'endgame') {
      const movesUsed = state.history.length;
      if (movesUsed >= state.maxMoves && state.turn === BLACK) {
        // 玩家未能在限定步数内将死
        endGame(BLACK, '步数用尽');
        return;
      }
    }

    playSound(captured ? 'capture' : 'move');
    updateInfoBar();
    renderMoveHistory();

    // AI 回合触发
    if (state.mode === 'ai' && state.turn === state.aiColor && !state.gameOver) {
      scheduleAI();
    }
  }

  // ===== AI 走子 =====
  function scheduleAI() {
    state.aiThinking = true;
    updateInfoBar();
    // 给 UI 一个刷新机会
    setTimeout(() => {
      const move = AI.findBestMove(state.board, state.aiColor, state.aiDifficulty);
      state.aiThinking = false;
      if (!move) {
        // AI 无棋可走（将死/困毙）
        if (E.inCheck(state.board, state.aiColor)) {
          endGame(E.opp(state.aiColor), '将死');
        } else {
          endGame(E.opp(state.aiColor), '困毙');
        }
        return;
      }
      executeMove(move.from, move.to);
    }, 100);
  }

  // ===== 悔棋 =====
  function undo() {
    if (state.gameOver || state.aiThinking) return;

    if (state.mode === 'ai') {
      // 人机模式：撤销己方+AI 共两步
      if (state.history.length < 2) {
        flashToast('暂无可悔棋的步数');
        return;
      }
      const stepsToUndo = (state.turn === E.opp(state.aiColor)) ? 2 : 2; // 简化：总是悔 2 步
      for (let i = 0; i < stepsToUndo; i++) {
        const last = state.history.pop();
        if (!last) break;
        state.undone.push(last);
        state.board = last.snapshot.board;
        state.turn = last.snapshot.turn;
        state.movesSinceCapture = last.snapshot.movesSinceCapture;
        state.timer.red = last.snapshot.timer.red;
        state.timer.black = last.snapshot.timer.black;
      }
    } else {
      // 联网/本地模式：撤销上一步，但需要悔棋次数限制
      const player = E.opp(state.turn); // 当前是对方回合，刚才走的是 state.turn 的对方
      // 简化：本地双人模式每方悔棋次数不限
      if (state.history.length === 0) {
        flashToast('暂无可悔棋的步数');
        return;
      }
      const last = state.history.pop();
      state.undone.push(last);
      state.board = last.snapshot.board;
      state.turn = last.snapshot.turn;
      state.movesSinceCapture = last.snapshot.movesSinceCapture;
    }

    // 重置选中状态
    renderer.deselect();
    state.selected = null;
    state.legalTargets = [];
    renderer.setBoard(state.board);
    if (state.history.length > 0) {
      const lastMove = state.history[state.history.length - 1];
      renderer.setLastMove(lastMove.from, lastMove.to);
    } else {
      renderer.clearLastMove();
    }
    // 检查将军提示
    if (E.inCheck(state.board, state.turn)) {
      const kingPos = E.findKing(state.board, state.turn);
      renderer.setCheck(kingPos);
    } else {
      renderer.clearCheckKing();
    }

    updateInfoBar();
    renderMoveHistory();
    flashToast('悔棋成功');
  }

  // ===== 认输 =====
  function resign() {
    if (state.gameOver) return;
    showConfirm('确认认输？', () => {
      endGame(E.opp(state.turn), '认输');
    });
  }

  // ===== 求和 =====
  function offerDraw() {
    if (state.gameOver) return;
    if (state.drawOfferCount[state.turn] >= 2) {
      flashToast('本局求和次数已用完');
      return;
    }
    if (state.mode === 'ai') {
      // AI 根据当前局势判断是否接受
      const score = AI.evaluate(state.board);
      const aiScore = state.aiColor === RED ? score : -score;
      // 局势接近均势时 AI 接受
      if (Math.abs(aiScore) < 200) {
        endGame(null, '和棋（AI 接受）');
      } else {
        state.drawOfferCount[state.turn]++;
        flashToast('AI 拒绝了求和');
      }
      return;
    }
    // 本地双人/残局：弹出确认
    showConfirm(`${state.turn === RED ? '红方' : '黑方'}请求和棋，是否同意？`, () => {
      endGame(null, '和棋');
    }, () => {
      state.drawOfferCount[state.turn]++;
      flashToast('求和被拒绝');
    });
  }

  // ===== 结束对局 =====
  function endGame(winner, reason) {
    state.gameOver = true;
    state.winner = winner;
    state.timer.active = false;
    const overlay = $('#game-over-overlay');
    const title = winner === RED ? '红方胜' : (winner === BLACK ? '黑方胜' : '和棋');
    let subtitle = reason || '';
    if (state.mode === 'ai') {
      if (winner === state.aiColor) subtitle = `AI 胜（${reason}）`;
      else if (winner === E.opp(state.aiColor)) subtitle = `你胜（${reason}）`;
    }
    if (state.mode === 'endgame' && winner === RED) {
      subtitle = `通关！${reason}`;
      markEndgameCleared(state.endgameId);
    } else if (state.mode === 'endgame' && winner === BLACK) {
      subtitle = `未通关：${reason}`;
    }
    $('#game-over-title').textContent = title;
    $('#game-over-subtitle').textContent = subtitle;
    overlay.classList.add('show');
    // 保存对局历史
    saveGameRecord(winner, reason);
  }

  function backToMenu() {
    state.gameOver = false;
    $('#game-over-overlay').classList.remove('show');
    renderMenu();
  }

  // ===== 信息栏更新 =====
  function updateInfoBar() {
    const redInfo = $('#info-red');
    const blackInfo = $('#info-black');
    if (!redInfo || !blackInfo) return;

    const turnIndicator = state.turn === RED ? 'red' : 'black';
    document.querySelectorAll('.player-info').forEach(el => el.classList.remove('turn'));
    $(`#info-${turnIndicator}`).classList.add('turn');

    // 头像昵称
    $('#red-name').textContent = state.mode === 'ai' && state.aiColor === RED ? 'AI 大师' : '红方';
    $('#black-name').textContent = state.mode === 'ai' && state.aiColor === BLACK ? 'AI ' + difficultyLabel(state.aiDifficulty) : '黑方';
    if (state.mode === 'local') {
      $('#red-name').textContent = '红方玩家';
      $('#black-name').textContent = '黑方玩家';
    }
    if (state.mode === 'endgame') {
      $('#red-name').textContent = '玩家';
      $('#black-name').textContent = '残局 AI';
    }

    // 计时
    if (state.timerEnabled) {
      $('#red-time').textContent = formatTime(state.timer.red);
      $('#black-time').textContent = formatTime(state.timer.black);
      if (state.timer.red <= 30) $('#red-time').classList.add('low');
      if (state.timer.black <= 30) $('#black-time').classList.add('low');
    } else {
      $('#red-time').textContent = '∞';
      $('#black-time').textContent = '∞';
    }

    // AI 思考提示
    if (state.aiThinking) {
      $('#status-text').textContent = 'AI 思考中...';
    } else if (E.inCheck(state.board, state.turn)) {
      $('#status-text').textContent = `${state.turn === RED ? '红方' : '黑方'}被将军！`;
      $('#status-text').classList.add('check');
    } else {
      $('#status-text').textContent = `轮到${state.turn === RED ? '红方' : '黑方'}走子`;
      $('#status-text').classList.remove('check');
    }

    // 步数
    $('#move-count').textContent = `第 ${Math.floor(state.history.length / 2) + 1} 回合`;
  }

  function difficultyLabel(d) {
    return { easy: '入门', medium: '进阶', hard: '大师' }[d] || d;
  }

  function formatTime(seconds) {
    if (seconds < 0) seconds = 0;
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  // ===== 计时器 =====
  function tickTimer() {
    if (!state.timer.active || state.gameOver) return;
    const now = Date.now();
    const dt = (now - state.timer.lastTick) / 1000;
    state.timer.lastTick = now;
    if (state.timerEnabled) {
      state.timer[state.turn] -= dt;
      if (state.timer[state.turn] <= 0) {
        state.timer[state.turn] = 0;
        endGame(E.opp(state.turn), '超时');
        return;
      }
      updateInfoBar();
    }
  }
  setInterval(tickTimer, 200);

  // ===== 棋谱侧栏 =====
  function renderMoveHistory() {
    const list = $('#move-list');
    if (!list) return;
    list.innerHTML = '';
    if (state.history.length === 0) {
      list.innerHTML = '<li class="empty">暂无走子记录</li>';
      return;
    }
    // 按回合分组
    for (let i = 0; i < state.history.length; i += 2) {
      const moveNo = i / 2 + 1;
      const redMove = state.history[i];
      const blackMove = state.history[i + 1];
      const li = document.createElement('li');
      li.className = 'move-row';
      li.innerHTML = `
        <span class="move-no">${moveNo}.</span>
        <span class="move-red ${redMove.check ? 'check' : ''}">${redMove.notation}</span>
        <span class="move-black ${blackMove && blackMove.check ? 'check' : ''}">${blackMove ? blackMove.notation : ''}</span>
      `;
      list.appendChild(li);
    }
    list.scrollTop = list.scrollHeight;
  }

  // ===== 复盘 =====
  function enterReview() {
    if (state.history.length === 0) {
      flashToast('暂无棋谱可复盘');
      return;
    }
    state.review.active = true;
    state.review.step = state.history.length;
    $('#review-panel').classList.add('show');
    applyReviewStep();
  }
  function exitReview() {
    state.review.active = false;
    $('#review-panel').classList.remove('show');
    // 恢复到最终局面
    if (state.history.length > 0) {
      const last = state.history[state.history.length - 1];
      renderer.setBoard(state.board);
      renderer.setLastMove(last.from, last.to);
    } else {
      renderer.setBoard(state.board);
    }
  }
  function reviewStep(delta) {
    state.review.step = Math.max(0, Math.min(state.history.length, state.review.step + delta));
    applyReviewStep();
  }
  function applyReviewStep() {
    if (state.review.step === 0) {
      // 初始局面
      const init = state.history.length > 0 ? state.history[0].snapshot.board : state.board;
      renderer.setBoard(init);
      renderer.clearLastMove();
    } else {
      const move = state.history[state.review.step - 1];
      // 重建到这一步之后的棋盘
      let b = state.history[0].snapshot.board;
      for (let i = 0; i < state.review.step; i++) {
        b = E.applyMove(b, state.history[i].from, state.history[i].to);
      }
      renderer.setBoard(b);
      renderer.setLastMove(move.from, move.to);
    }
    $('#review-step').textContent = `${state.review.step} / ${state.history.length}`;
  }

  // ===== 设置 =====
  function openSettings() {
    showScreen('settings');
    // 同步当前设置
    $$('#settings-form input, #settings-form select').forEach(input => {
      const key = input.name;
      if (input.type === 'checkbox') input.checked = settings[key];
      else input.value = settings[key];
    });
  }
  function applySettings() {
    $$('#settings-form input, #settings-form select').forEach(input => {
      const key = input.name;
      if (input.type === 'checkbox') settings[key] = input.checked;
      else settings[key] = input.value;
    });
    saveSettings();
    if (renderer) {
      renderer.setTheme(settings.theme);
      renderer.setShowHints(settings.showHints);
      renderer.setShowLastMove(settings.showLastMove);
    }
    showScreen('menu');
    flashToast('设置已保存');
  }

  // ===== Toast / Confirm =====
  function flashToast(msg) {
    const t = $('#toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(t._timer);
    t._timer = setTimeout(() => t.classList.remove('show'), 1800);
  }
  function showConfirm(msg, onOk, onCancel) {
    const c = $('#confirm');
    $('#confirm-text').textContent = msg;
    $('#confirm-ok').onclick = () => {
      c.classList.remove('show');
      onOk && onOk();
    };
    $('#confirm-cancel').onclick = () => {
      c.classList.remove('show');
      onCancel && onCancel();
    };
    c.classList.add('show');
  }

  // ===== 音效（Web Audio API，简易合成） =====
  let audioCtx = null;
  function playSound(type) {
    if (!settings.soundEnabled) return;
    try {
      if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const ctx = audioCtx;
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.connect(g); g.connect(ctx.destination);
      const presets = {
        select: { freq: 660, dur: 0.05, type: 'sine', vol: 0.06 },
        move: { freq: 440, dur: 0.08, type: 'sine', vol: 0.1 },
        capture: { freq: 220, dur: 0.15, type: 'square', vol: 0.12 },
        check: { freq: 880, dur: 0.2, type: 'triangle', vol: 0.15 },
        win: { freq: 523, dur: 0.4, type: 'triangle', vol: 0.18 }
      };
      const p = presets[type] || presets.move;
      o.type = p.type;
      o.frequency.value = p.freq;
      g.gain.value = p.vol;
      g.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + p.dur);
      o.start();
      o.stop(ctx.currentTime + p.dur);
    } catch (e) { /* 忽略音频错误 */ }
  }

  // ===== 对局记录持久化 =====
  const RECORDS_KEY = 'xiangqi_records_v1';
  function loadRecords() {
    try {
      return JSON.parse(localStorage.getItem(RECORDS_KEY) || '[]');
    } catch (e) { return []; }
  }
  function saveRecords(records) {
    try {
      localStorage.setItem(RECORDS_KEY, JSON.stringify(records.slice(-50)));
    } catch (e) {}
  }
  function saveGameRecord(winner, reason) {
    const records = loadRecords();
    records.push({
      date: new Date().toISOString(),
      mode: state.mode,
      difficulty: state.mode === 'ai' ? state.aiDifficulty : null,
      winner,
      reason,
      moves: state.history.length,
      history: state.history.map(h => ({ from: h.from, to: h.to, notation: h.notation, check: h.check }))
    });
    saveRecords(records);
  }

  // ===== 残局进度 =====
  const ENDGAME_PROGRESS_KEY = 'xiangqi_endgame_cleared_v1';
  function getClearedEndgames() {
    try {
      return JSON.parse(localStorage.getItem(ENDGAME_PROGRESS_KEY) || '[]');
    } catch (e) { return []; }
  }
  function markEndgameCleared(id) {
    const cleared = getClearedEndgames();
    if (!cleared.includes(id)) {
      cleared.push(id);
      try { localStorage.setItem(ENDGAME_PROGRESS_KEY, JSON.stringify(cleared)); } catch (e) {}
    }
  }

  // ===== 渲染残局列表 =====
  function renderEndgameList() {
    const list = $('#endgame-list');
    list.innerHTML = '';
    const cleared = getClearedEndgames();
    ENDGAMES.forEach(eg => {
      const isCleared = cleared.includes(eg.id);
      const card = document.createElement('div');
      card.className = 'endgame-card' + (isCleared ? ' cleared' : '');
      card.innerHTML = `
        <div class="endgame-header">
          <span class="endgame-id">第 ${eg.id} 关</span>
          ${isCleared ? '<span class="badge-cleared">已通关</span>' : ''}
        </div>
        <div class="endgame-name">${eg.name}</div>
        <div class="endgame-desc">${eg.desc}</div>
        <button class="btn btn-primary btn-sm" data-id="${eg.id}">${isCleared ? '重玩' : '挑战'}</button>
      `;
      card.querySelector('button').onclick = () => startGame('endgame', { endgameId: eg.id });
      list.appendChild(card);
    });
  }

  // ===== 渲染对局记录 =====
  function renderRecordsList() {
    const list = $('#records-list');
    const records = loadRecords().slice().reverse();
    list.innerHTML = '';
    if (records.length === 0) {
      list.innerHTML = '<li class="empty">暂无对局记录</li>';
      return;
    }
    records.slice(0, 50).forEach(r => {
      const li = document.createElement('li');
      const d = new Date(r.date);
      const dateStr = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
      const modeStr = r.mode === 'ai' ? `AI ${difficultyLabel(r.difficulty)}` : (r.mode === 'endgame' ? '残局' : '本地双人');
      const resultStr = r.winner === RED ? '红胜' : (r.winner === BLACK ? '黑胜' : '和棋');
      li.innerHTML = `
        <div class="record-row">
          <span class="record-date">${dateStr}</span>
          <span class="record-mode">${modeStr}</span>
          <span class="record-result">${resultStr}</span>
          <span class="record-moves">${r.moves} 步</span>
        </div>
        <div class="record-reason">${r.reason || ''}</div>
      `;
      list.appendChild(li);
    });
  }

  // ===== 初始化与事件绑定 =====
  function init() {
    // 主菜单按钮
    $('#btn-mode-ai').onclick = () => showScreen('ai-setup');
    $('#btn-mode-local').onclick = () => startGame('local');
    $('#btn-mode-endgame').onclick = () => { renderEndgameList(); showScreen('endgame-list'); };
    $('#btn-mode-online').onclick = () => {
      flashToast('联机对战需后端支持，本演示版暂以本地双人替代');
      startGame('local');
    };
    $('#btn-records').onclick = () => { renderRecordsList(); showScreen('records'); };
    $('#btn-settings').onclick = openSettings;
    $('#btn-about').onclick = () => showScreen('about');

    // AI 模式设置
    $$('#ai-setup .difficulty-btn').forEach(btn => {
      btn.onclick = () => {
        $$('#ai-setup .difficulty-btn').forEach(b => b.classList.remove('selected'));
        btn.classList.add('selected');
      };
    });
    $('#ai-start').onclick = () => {
      const sel = $('#ai-setup .difficulty-btn.selected');
      const diff = sel ? sel.dataset.diff : 'medium';
      const side = $('#ai-side-select').value; // 'red' = 玩家执红 / 'black' = 玩家执黑 / 'random'
      let aiColor = BLACK;
      if (side === 'black') aiColor = RED;
      else if (side === 'random') aiColor = Math.random() < 0.5 ? RED : BLACK;
      startGame('ai', { difficulty: diff, aiColor });
    };
    $('#ai-back').onclick = () => showScreen('menu');

    // 残局列表
    $('#endgame-back').onclick = () => showScreen('menu');

    // 记录列表
    $('#records-back').onclick = () => showScreen('menu');

    // 设置
    $('#settings-back').onclick = () => showScreen('menu');
    $('#settings-save').onclick = applySettings;
    $('#settings-reset').onclick = () => {
      settings = Object.assign({}, defaultSettings);
      saveSettings();
      openSettings();
      flashToast('设置已重置');
    };

    // 关于
    $('#about-back').onclick = () => showScreen('menu');

    // 对局内操作
    $('#btn-undo').onclick = undo;
    $('#btn-resign').onclick = resign;
    $('#btn-draw').onclick = offerDraw;
    $('#btn-history').onclick = () => {
      const panel = $('#move-history-panel');
      panel.classList.toggle('open');
    };
    $('#btn-history-close').onclick = () => {
      $('#move-history-panel').classList.remove('open');
    };
    $('#btn-review').onclick = enterReview;
    $('#btn-back-menu').onclick = () => {
      if (state.history.length > 0 && !state.gameOver) {
        showConfirm('对局进行中，确认退出？退出后本次对局将结束。', () => {
          backToMenu();
        });
      } else {
        backToMenu();
      }
    };

    // 复盘控制
    $('#review-prev').onclick = () => reviewStep(-1);
    $('#review-next').onclick = () => reviewStep(1);
    $('#review-first').onclick = () => { state.review.step = 0; applyReviewStep(); };
    $('#review-last').onclick = () => { state.review.step = state.history.length; applyReviewStep(); };
    $('#review-exit').onclick = exitReview;

    // 游戏结束 overlay
    $('#game-over-menu').onclick = backToMenu;
    $('#game-over-review').onclick = () => {
      $('#game-over-overlay').classList.remove('show');
      enterReview();
    };

    // 键盘快捷键
    document.addEventListener('keydown', (e) => {
      if (state.screen !== 'game') return;
      if (state.review.active) {
        if (e.key === 'ArrowLeft') reviewStep(-1);
        if (e.key === 'ArrowRight') reviewStep(1);
        if (e.key === 'Escape') exitReview();
        return;
      }
      if (e.key === 'Escape') {
        if (state.selected) {
          renderer.deselect();
          state.selected = null;
          state.legalTargets = [];
        }
      }
      if (e.key === 'u' || e.key === 'U') undo();
    });

    renderMenu();
  }

  document.addEventListener('DOMContentLoaded', init);

  // 暴露调试入口
  window.XQApp = { state, ENDGAMES, settings };
})();
