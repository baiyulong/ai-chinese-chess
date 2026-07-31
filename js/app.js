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
  const Auth = window.XiangqiAuth;
  const Profile = window.XiangqiProfile;
  const Online = window.XiangqiOnline;

  // 引用常用枚举（必须在使用前解构）
  const { RED, BLACK, KING, ROWS, COLS, PIECE_CHARS } = E;

  // ===== 应用状态 =====
  const state = {
    screen: 'menu',           // menu / game / settings / history
    mode: null,                // 'ai' | 'local' | 'endgame' | 'online'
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
    timerConfig: 15 * 60,     // 每方 15 分钟（从 settings.defaultTime 初始化）
    timerEnabled: true,
    movesSinceCapture: 0,     // 自然限着计数
    undoCount: { red: 0, black: 0 },  // 每方悔棋次数
    drawOfferCount: { red: 0, black: 0 },
    pendingDrawOffer: null,    // { from: color }
    aiThinking: false,
    review: { active: false, step: 0, autoPlay: false, speed: 1, timer: null, branch: [], branchBase: 0 },
    authMode: 'login',         // 'login' | 'register'
    // ===== 联网模式状态 =====
    online: {
      gameId: null,
      opponent: null,          // {name, elo}
      color: null,             // 'r' | 'b'
      connected: false,        // 是否处于在线对局中
      timeRule: null,          // {base, increment}
      pendingUndoFromOpponent: false,
      pendingDrawFromOpponent: false
    },
    room: {
      roomId: null,
      isHost: false,
      players: [],             // [{id, name, ready}]
      timeRule: null,
      myId: null,
      ready: false
    },
    matchmaking: {
      active: false,
      startTime: 0,
      timer: null,             // setInterval 句柄
      elo: 0
    }
  };

  // ===== 设置 =====
  const SETTINGS_KEY = 'xiangqi_settings_v1';
  const defaultSettings = {
    theme: 'classic',
    showHints: true,
    showLastMove: true,
    autoFlip: true,        // 己方始终在下（联网模式）
    soundEnabled: true,
    vibrationEnabled: false, // 移动端振动反馈
    pieceStyle: 'kaiti',    // 书法体 / 楷体 / 隶书
    defaultTime: 900        // 默认每方 15 分钟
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
    updateUserBar();
  }

  // ===== 账号系统：更新主菜单顶部用户信息条 =====
  function updateUserBar() {
    const user = Auth ? Auth.getCurrentUser() : null;
    const avatarEl = $('#user-avatar');
    const nameEl = $('#user-name-text');
    const rankEl = $('#user-rank-text');
    const authBtn = $('#btn-auth');
    if (!avatarEl || !nameEl) return;

    if (user) {
      const initial = (user.name || '游').slice(0, 1).toUpperCase();
      avatarEl.textContent = initial;
      nameEl.textContent = user.name + (user.isGuest ? '（游客）' : '');
      // 段位
      let rankHtml = '';
      if (Profile) {
        const stats = Profile.getStats(user.id);
        if (stats) {
          const r = stats.rank;
          rankHtml = `<span class="rank-badge rank-${r.id}">${r.name}</span>${stats.elo} 分`;
        }
      }
      rankEl.innerHTML = rankHtml;
      if (authBtn) {
        authBtn.textContent = '个人主页';
        authBtn.classList.remove('btn-primary');
        authBtn.classList.add('btn-ghost');
      }
    } else {
      avatarEl.textContent = '游';
      nameEl.textContent = '未登录';
      rankEl.textContent = '';
      if (authBtn) {
        authBtn.textContent = '登录 / 注册';
        authBtn.classList.add('btn-primary');
        authBtn.classList.remove('btn-ghost');
      }
    }
  }

  // ===== 账号系统：登录/注册屏幕 =====
  function openAuth(mode) {
    state.authMode = mode || 'login';
    syncAuthUI();
    $('#auth-error').textContent = '';
    $('#auth-username').value = '';
    $('#auth-password').value = '';
    showScreen('login');
  }

  function switchAuthTab(mode) {
    state.authMode = mode;
    syncAuthUI();
    $('#auth-error').textContent = '';
  }

  function syncAuthUI() {
    const isLogin = state.authMode === 'login';
    $('#tab-login').classList.toggle('active', isLogin);
    $('#tab-register').classList.toggle('active', !isLogin);
    $('#login-title').textContent = isLogin ? '登录' : '注册';
    $('#auth-submit').textContent = isLogin ? '登录' : '注册';
  }

  function handleAuthSubmit() {
    if (!Auth) { flashToast('账号模块未加载'); return; }
    const name = $('#auth-username').value;
    const pwd = $('#auth-password').value;
    const errEl = $('#auth-error');
    errEl.textContent = '';

    const fn = state.authMode === 'login' ? Auth.login : Auth.register;
    const result = fn(name, pwd);
    if (!result.ok) {
      errEl.textContent = result.error || '操作失败';
      return;
    }
    // 注册成功后自动登录（register 返回的 user 未写入 current_user，需显式登录）
    if (state.authMode === 'register') {
      const loginResult = Auth.login(name, pwd);
      if (!loginResult.ok) {
        errEl.textContent = loginResult.error || '注册成功但自动登录失败，请手动登录';
        return;
      }
    }
    flashToast(state.authMode === 'login' ? '登录成功' : '注册成功，已自动登录');
    renderMenu();
  }

  function handleGuestLogin() {
    if (!Auth) { flashToast('账号模块未加载'); return; }
    const result = Auth.loginAsGuest();
    if (!result.ok) {
      flashToast(result.error || '游客模式失败');
      return;
    }
    flashToast(`已进入游客模式（${result.user.name}）`);
    renderMenu();
  }

  function handleLogout() {
    if (!Auth) return;
    Auth.logout();
    flashToast('已登出');
    renderMenu();
  }

  // ===== 账号系统：个人主页渲染 =====
  function renderProfile() {
    const user = Auth ? Auth.getCurrentUser() : null;
    const container = $('#profile-content');
    if (!container) return;

    if (!user) {
      container.innerHTML = `
        <div class="profile-logged-out">
          <p>你还未登录</p>
          <p>登录后可记录对局统计、ELO 积分与段位，并收藏棋谱。</p>
          <button id="profile-goto-login" class="btn btn-primary">去登录</button>
        </div>`;
      $('#profile-goto-login').onclick = () => openAuth('login');
      return;
    }

    const stats = Profile ? Profile.getStats(user.id) : null;
    const history = Profile ? Profile.getHistory(user.id) : [];
    const favorites = Profile ? Profile.getFavorites(user.id) : [];

    const initial = (user.name || '游').slice(0, 1).toUpperCase();
    const avatarCls = user.isGuest ? 'profile-avatar guest' : 'profile-avatar';
    const guestTag = user.isGuest ? '<span class="guest-tag">游客</span>' : '';

    // 段位徽章
    let rankBadge = '<span class="rank-badge rank-novice">新手</span>';
    let eloText = '1200';
    if (stats) {
      const r = stats.rank;
      rankBadge = `<span class="rank-badge rank-${r.id}">${r.name}</span>`;
      eloText = String(stats.elo);
    }

    // 连胜/连败显示
    let streakText = '当前：—';
    if (stats) {
      if (stats.streakType === 'win') {
        streakText = `当前连胜 <strong>${stats.currentStreak}</strong>`;
      } else if (stats.streakType === 'lose') {
        streakText = `当前连败 <strong>${stats.currentStreak}</strong>`;
      } else {
        streakText = '当前：—';
      }
    }

    // 统计数字
    const games = stats ? stats.games : 0;
    const wins = stats ? stats.wins : 0;
    const losses = stats ? stats.losses : 0;
    const draws = stats ? stats.draws : 0;
    const winRate = stats ? stats.winRate : 0;
    const maxWin = stats ? stats.maxWinStreak : 0;
    const maxLose = stats ? stats.maxLoseStreak : 0;

    // 历史列表
    let historyHtml = '<li class="empty">暂无对局记录</li>';
    if (history.length > 0) {
      historyHtml = history.map(h => {
        const outcomeMap = { win: '胜', lose: '负', draw: '和' };
        const outcomeChar = outcomeMap[h.outcome] || '—';
        const modeStr = h.mode === 'ai' ? '人机' : (h.mode === 'endgame' ? '残局' : (h.mode === 'local' ? '本地双人' : h.mode));
        const d = new Date(h.date);
        const dateStr = `${d.getMonth() + 1}/${d.getDate()} ${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`;
        let eloCls = 'zero';
        let eloStr = '';
        if (typeof h.eloDelta === 'number' && h.eloDelta !== 0) {
          eloCls = h.eloDelta > 0 ? 'positive' : 'negative';
          const sign = h.eloDelta > 0 ? '+' : '';
          eloStr = `<span class="history-elo ${eloCls}">${sign}${h.eloDelta}</span>`;
        } else if (h.mode === 'endgame') {
          eloStr = '<span class="history-elo zero">不计分</span>';
        }
        return `
          <li class="history-item">
            <span class="history-outcome ${h.outcome}">${outcomeChar}</span>
            <div class="history-detail">
              <div class="history-mode">${modeStr} · ${h.moves} 步${h.reason ? ' · ' + h.reason : ''}</div>
              <div class="history-date">${dateStr}</div>
            </div>
            ${eloStr}
          </li>`;
      }).join('');
    }

    // 收藏列表
    let favHtml = '<li class="empty">暂无收藏棋谱</li>';
    if (favorites.length > 0) {
      favHtml = favorites.map(f => {
        const d = new Date(f.savedAt);
        const dateStr = `${d.getMonth() + 1}/${d.getDate()}`;
        const resultStr = f.winner === 'r' ? '红胜' : (f.winner === 'b' ? '黑胜' : '和棋');
        const modeStr = f.mode === 'ai' ? '人机' : (f.mode === 'endgame' ? '残局' : (f.mode === 'local' ? '本地双人' : f.mode));
        const label = f.label ? escapeHtml(f.label) : `${modeStr}对局 · ${resultStr}`;
        return `
          <li class="fav-item" data-id="${f.id}">
            <div class="fav-info">
              <div class="fav-label">${label}</div>
              <div class="fav-meta">${dateStr} · ${f.moves} 步${f.reason ? ' · ' + f.reason : ''}</div>
            </div>
            <button class="fav-btn" data-id="${f.id}">取消收藏</button>
          </li>`;
      }).join('');
    }

    container.innerHTML = `
      <div class="profile-header">
        <div class="${avatarCls}">${escapeHtml(initial)}</div>
        <div class="profile-meta">
          <div class="profile-name">${escapeHtml(user.name)}${guestTag}</div>
          <div class="profile-rank-row">
            ${rankBadge}
            <span class="profile-elo">${eloText} 分</span>
          </div>
        </div>
      </div>

      <div class="profile-section">
        <h3>对局统计</h3>
        <div class="stats-grid">
          <div class="stat-cell"><div class="stat-num">${games}</div><div class="stat-label">对局</div></div>
          <div class="stat-cell"><div class="stat-num win">${wins}</div><div class="stat-label">胜</div></div>
          <div class="stat-cell"><div class="stat-num lose">${losses}</div><div class="stat-label">负</div></div>
          <div class="stat-cell"><div class="stat-num draw">${draws}</div><div class="stat-label">和</div></div>
        </div>
        <div class="streak-row">
          <span>胜率 <strong>${winRate}%</strong></span>
          <span>最长连胜 <strong>${maxWin}</strong></span>
          <span>最长连败 <strong>${maxLose}</strong></span>
          <span>${streakText}</span>
        </div>
      </div>

      <div class="profile-section">
        <h3>最近对局（${history.length}）</h3>
        <ul class="history-list">${historyHtml}</ul>
      </div>

      <div class="profile-section">
        <h3>棋谱收藏（${favorites.length}）</h3>
        <ul class="favorites-list">${favHtml}</ul>
      </div>
    `;

    // 绑定取消收藏按钮
    $$('.fav-btn').forEach(btn => {
      btn.onclick = () => {
        const favId = btn.dataset.id;
        if (Profile && user) {
          Profile.removeFavorite(user.id, favId);
          flashToast('已取消收藏');
          renderProfile();
        }
      };
    });
  }

  function escapeHtml(str) {
    if (str == null) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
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
    state.review = { active: false, step: 0, autoPlay: false, speed: 1, timer: null, branch: [], branchBase: 0 };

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
    } else if (mode === 'online') {
      // 联网模式：从 options 读取 color/opponent/gameId/timeRule
      state.online.gameId = options.gameId || null;
      state.online.color = options.color || 'r';
      state.online.opponent = options.opponent || null;
      state.online.timeRule = options.timeRule || null;
      state.online.connected = true;
      state.online.pendingUndoFromOpponent = false;
      state.online.pendingDrawFromOpponent = false;
      state.board = E.initialBoard();
      state.turn = RED; // 红方先行
      $('#endgame-banner').style.display = 'none';
    }

    // 计时：本地双人用默认计时；AI 模式按用户选择；残局不计时；联网按服务器规则
    const timeConfig = options.timeConfig;
    if (mode === 'ai') {
      // 人机模式：0=无限时，>0 为包干秒数
      state.timerConfig = (typeof timeConfig === 'number') ? timeConfig : 0;
      state.timerEnabled = state.timerConfig > 0;
    } else if (mode === 'local') {
      state.timerConfig = settings.defaultTime || (15 * 60);
      state.timerEnabled = true;
    } else if (mode === 'online') {
      // 联网模式：服务器为计时源，本地只显示不计算
      const base = (state.online.timeRule && typeof state.online.timeRule.base === 'number')
        ? state.online.timeRule.base : 900;
      state.timerConfig = base;
      state.timerEnabled = true;
    } else {
      state.timerEnabled = false;
    }
    if (state.timerEnabled) {
      state.timer.red = state.timerConfig;
      state.timer.black = state.timerConfig;
      // 联网模式不本地 tick（由服务器推送 time_update）
      state.timer.active = (mode !== 'online');
      state.timer.lastTick = Date.now();
    } else {
      state.timer.active = false;
    }

    // 视角：联网模式下己方始终在下方
    let orientation;
    if (mode === 'ai' && state.aiColor === RED) orientation = BLACK;
    else if (mode === 'online') orientation = (state.online.color === 'r') ? RED : BLACK;
    else orientation = RED;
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
      pieceStyle: settings.pieceStyle,
      interactive: true,
      onSelect: (row, col) => handleSquareClick(row, col)
    });
    renderer.setBoard(state.board);
  }

  // ===== 处理棋盘点击 =====
  function handleSquareClick(row, col) {
    // 复盘模式下分发到推演处理
    if (state.review.active) {
      handleReviewClick(row, col);
      return;
    }
    if (state.gameOver || state.aiThinking) return;
    if (state.mode === 'ai' && state.turn === state.aiColor) return; // AI 回合不响应
    // 联网模式：仅在自己回合且轮到自己的颜色时允许走子
    if (state.mode === 'online') {
      if (!state.online.connected) return;
      const myColor = state.online.color === 'r' ? RED : BLACK;
      if (state.turn !== myColor) return;
    }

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
        if (state.mode === 'online') {
          // 联网模式：发给服务器，由服务器广播后再应用
          Online.sendMove(from, [row, col]);
          renderer.deselect();
          state.selected = null;
          state.legalTargets = [];
        } else {
          executeMove(from, [row, col]);
        }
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

  // ===== 联网模式：处理服务器推送的走子（己方与对方都走此路径） =====
  function handleOnlineMove(from, to) {
    if (state.mode !== 'online') return;
    const piece = state.board[from[0]][from[1]];
    const captured = state.board[to[0]][to[1]];
    const notation = E.moveToNotation(state.board, from, to);

    // 走子前快照
    const snapshot = {
      board: E.cloneBoard(state.board),
      turn: state.turn,
      movesSinceCapture: state.movesSinceCapture,
      timer: { red: state.timer.red, black: state.timer.black }
    };

    const newBoard = E.applyMove(state.board, from, to);
    renderer.deselect();
    state.selected = null;
    state.legalTargets = [];
    renderer.setBoardAnimated(newBoard, { from, to });
    state.board = newBoard;
    renderer.setLastMove(from, to);

    state.history.push({
      from, to,
      piece: piece ? { ...piece } : null,
      captured: captured ? { ...captured } : null,
      notation, snapshot, check: false
    });
    state.undone = [];

    if (captured) state.movesSinceCapture = 0;
    else state.movesSinceCapture++;

    // 切换回合（服务器权威，本地直接跟随）
    state.turn = E.opp(state.turn);

    // 仅做将军提示，终局判定由服务器 game_over 推送
    const opponentInCheck = E.inCheck(state.board, state.turn);
    state.history[state.history.length - 1].check = opponentInCheck;
    if (opponentInCheck) {
      const kingPos = E.findKing(state.board, state.turn);
      renderer.setCheck(kingPos);
      playSound('check');
    } else {
      renderer.clearCheckKing();
    }

    playSound(captured ? 'capture' : 'move');
    updateInfoBar();
    renderMoveHistory();
  }

  // ===== 联网模式：处理对局结束 =====
  function handleOnlineGameOver(winner, reason, eloDelta) {
    if (state.mode !== 'online') return;
    // winner: 'r' | 'b' | 'draw'（服务器 'draw' 表示和棋）
    let winnerColor = null;
    if (winner === 'r') winnerColor = RED;
    else if (winner === 'b') winnerColor = BLACK;
    // 'draw' 或其他：和棋
    state.online.connected = false;
    state.timer.active = false;

    // 显示结果 overlay
    const overlay = $('#game-over-overlay');
    const title = winner === 'r' ? '红方胜' : (winner === 'b' ? '黑方胜' : '和棋');
    let subtitle = reason || '';

    // 玩家视角
    const myColor = state.online.color;
    let outcome = 'draw';
    if (winner === myColor) {
      outcome = 'win';
      subtitle = `你胜了（${reason}）`;
    } else if (winner === 'r' || winner === 'b') {
      outcome = 'lose';
      subtitle = `你输了（${reason}）`;
    } else {
      subtitle = `和棋（${reason}）`;
    }

    // 追加 ELO 变化提示
    if (eloDelta && typeof eloDelta[myColor] === 'number') {
      const delta = eloDelta[myColor];
      const sign = delta > 0 ? '+' : '';
      subtitle += `  ·  ELO ${sign}${delta}`;
    }

    $('#game-over-title').textContent = title;
    $('#game-over-subtitle').textContent = subtitle;
    overlay.classList.add('show');
    state.gameOver = true;
    state.winner = winnerColor;
    state.endReason = reason;

    // 保存对局记录
    saveGameRecord(winnerColor, reason);
    // 写入个人主页（联网模式由服务器计算 ELO，本地仅记录 outcome，不再重算）
    recordOnlineGameToProfile(winner, reason, eloDelta);
  }

  // ===== 联网模式：写入个人主页（ELO 由服务器结算） =====
  function recordOnlineGameToProfile(winner, reason, eloDelta) {
    if (!Auth || !Profile) return;
    const user = Auth.getCurrentUser();
    if (!user) return;
    const playerColor = state.online.color; // 'r' | 'b'
    // 服务器使用与本应用相同的 ELO 公式（K=32，标准期望胜率）
    // 传入 opponentElo 让 Profile 用对方 ELO 计算本地 delta，结果与服务器一致
    const result = {
      mode: 'online',
      winner,                  // 'r' | 'b' | 'draw'
      playerColor,
      reason,
      moves: state.history.length,
      opponentElo: state.online.opponent ? state.online.opponent.elo : undefined,
      history: state.history.map(h => ({ from: h.from, to: h.to, notation: h.notation, check: h.check }))
    };
    try {
      const ret = Profile.recordGame(user.id, result);
      // 用服务器推送的 eloDelta 覆盖显示（更权威）
      if (eloDelta && typeof eloDelta[playerColor] === 'number' && ret) {
        const serverDelta = eloDelta[playerColor];
        const subtitleEl = $('#game-over-subtitle');
        if (subtitleEl) {
          const sign = serverDelta > 0 ? '+' : '';
          // 替换末尾的 ELO 显示
          const txt = subtitleEl.textContent.replace(/·\s*ELO.*$/, '').trim();
          subtitleEl.textContent = txt + `  ·  ELO ${sign}${serverDelta}（当前 ${ret.elo}）`;
        }
      }
    } catch (e) { /* 忽略统计错误 */ }
    // 更新主菜单用户条
    updateUserBar();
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

    // 联网模式：发送悔棋请求，等待对方确认
    if (state.mode === 'online') {
      if (!state.online.connected) return;
      if (state.history.length === 0) {
        flashToast('暂无可悔棋的步数');
        return;
      }
      if (state.online.pendingUndoFromOpponent) {
        // 对方已经发来悔棋请求，不重复发送
        flashToast('对方已请求悔棋，请先回应');
        return;
      }
      Online.requestUndo();
      flashToast('已发送悔棋请求，等待对方回应');
      return;
    }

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
      // 本地双人模式：撤销上一步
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

  // ===== 联网模式：服务器推送悔棋结果 =====
  function handleOnlineUndoResult(accepted, board) {
    if (state.mode !== 'online') return;
    if (!accepted) {
      flashToast('对方拒绝了悔棋请求');
      return;
    }
    // 服务器推送新棋盘：直接覆盖本地
    if (board && Array.isArray(board)) {
      state.board = board.map(row => row.map(p => p ? { type: p.type, color: p.color } : null));
    }
    // 弹出最后一步历史
    if (state.history.length > 0) {
      const last = state.history.pop();
      state.undone.push(last);
    }
    // 回合回退到请求悔棋方
    if (state.history.length > 0) {
      const prev = state.history[state.history.length - 1];
      state.turn = E.opp(prev.piece ? prev.piece.color : state.turn);
    } else {
      state.turn = RED;
    }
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
      if (state.mode === 'online') {
        // 联网模式：发送认输给服务器，由服务器判定终局
        Online.resign();
      } else {
        endGame(E.opp(state.turn), '认输');
      }
    });
  }

  // ===== 求和 =====
  function offerDraw() {
    if (state.gameOver) return;
    if (state.mode === 'online') {
      if (!state.online.connected) return;
      if (state.online.pendingDrawFromOpponent) {
        flashToast('对方已请求和棋，请先回应');
        return;
      }
      Online.requestDraw();
      flashToast('已发送求和请求，等待对方回应');
      return;
    }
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

  // ===== 联网模式：收到对方悔棋/求和请求，弹窗询问 =====
  function handleOnlineUndoRequest() {
    if (state.mode !== 'online' || state.gameOver) return;
    state.online.pendingUndoFromOpponent = true;
    showConfirm('对方请求悔棋，是否同意？', () => {
      Online.respondUndo(true);
      state.online.pendingUndoFromOpponent = false;
    }, () => {
      Online.respondUndo(false);
      state.online.pendingUndoFromOpponent = false;
    });
  }
  function handleOnlineDrawRequest() {
    if (state.mode !== 'online' || state.gameOver) return;
    state.online.pendingDrawFromOpponent = true;
    showConfirm('对方请求和棋，是否同意？', () => {
      Online.respondDraw(true);
      state.online.pendingDrawFromOpponent = false;
    }, () => {
      Online.respondDraw(false);
      state.online.pendingDrawFromOpponent = false;
    });
  }
  function handleOnlineDrawResult(accepted) {
    if (state.mode !== 'online') return;
    if (!accepted) {
      flashToast('对方拒绝了求和');
    }
    // 接受时服务器会推送 game_over，由 handleOnlineGameOver 处理
  }

  // ===== 结束对局 =====
  function endGame(winner, reason) {
    state.gameOver = true;
    state.winner = winner;
    state.endReason = reason;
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
    // 更新个人主页统计与 ELO
    recordGameToProfile(winner, reason);
  }

  // ===== 将本局结果写入个人主页 =====
  function recordGameToProfile(winner, reason) {
    if (!Auth || !Profile) return;
    const user = Auth.getCurrentUser();
    if (!user) return; // 未登录则不记录

    // 判断玩家执方
    let playerColor = 'r';
    if (state.mode === 'ai') {
      playerColor = E.opp(state.aiColor); // 玩家执 AI 的对立色
    } else if (state.mode === 'local') {
      playerColor = 'r'; // 本地双人：以红方视角记录
    } else if (state.mode === 'endgame') {
      playerColor = 'r'; // 残局：玩家执红
    }

    const result = {
      mode: state.mode,
      winner,                 // 'r' | 'b' | null
      playerColor,
      reason,
      moves: state.history.length,
      history: state.history.map(h => ({ from: h.from, to: h.to, notation: h.notation, check: h.check }))
    };

    try {
      const ret = Profile.recordGame(user.id, result);
      if (ret && state.mode !== 'endgame' && typeof ret.delta === 'number' && ret.delta !== 0) {
        // 在对局结束副标题中追加 ELO 变化提示
        const sign = ret.delta > 0 ? '+' : '';
        const subtitleEl = $('#game-over-subtitle');
        if (subtitleEl) {
          subtitleEl.textContent += `  ·  ELO ${sign}${ret.delta}（当前 ${ret.elo}）`;
        }
      }
    } catch (e) { /* 忽略统计错误 */ }
  }

  // ===== 收藏本局棋谱 =====
  function saveCurrentGameAsFavorite() {
    if (!Auth || !Profile) { flashToast('模块未加载'); return; }
    const user = Auth.getCurrentUser();
    if (!user) {
      flashToast('请先登录后再收藏');
      openAuth('login');
      return;
    }
    const winner = state.winner;
    const resultStr = winner === RED ? '红胜' : (winner === BLACK ? '黑胜' : '和棋');
    const modeStr = state.mode === 'ai' ? '人机' : (state.mode === 'endgame' ? '残局' : '本地双人');
    const favId = 'game_' + Date.now().toString(36);
    const favorite = {
      id: favId,
      mode: state.mode,
      winner,
      reason: state.endReason || '',
      moves: state.history.length,
      label: `${modeStr}对局 · ${resultStr}`,
      history: state.history.map(h => ({ from: h.from, to: h.to, notation: h.notation, check: h.check }))
    };
    const ret = Profile.addFavorite(user.id, favorite);
    if (ret.ok) {
      flashToast('已收藏本局棋谱');
    } else {
      flashToast(ret.error || '收藏失败');
    }
  }

  function backToMenu() {
    state.gameOver = false;
    state.winner = null;
    state.endReason = null;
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
    if (state.mode === 'online') {
      const user = Auth && Auth.getCurrentUser();
      const myName = user ? user.name : '我';
      const oppName = (state.online.opponent && state.online.opponent.name) ? state.online.opponent.name : '对手';
      const oppElo = (state.online.opponent && typeof state.online.opponent.elo === 'number')
        ? `（${state.online.opponent.elo}）` : '';
      // 根据自己执方显示昵称
      if (state.online.color === 'r') {
        $('#red-name').textContent = myName + '（我）';
        $('#black-name').textContent = oppName + oppElo;
      } else {
        $('#red-name').textContent = oppName + oppElo;
        $('#black-name').textContent = myName + '（我）';
      }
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
    } else if (state.mode === 'online') {
      // 联网模式：根据是否轮到自己给出提示
      const myColor = state.online.color === 'r' ? RED : BLACK;
      if (state.gameOver) {
        // 终局时由 overlay 显示，状态栏保持
      } else if (state.turn === myColor) {
        if (E.inCheck(state.board, state.turn)) {
          $('#status-text').textContent = '你被将军！';
          $('#status-text').classList.add('check');
        } else {
          $('#status-text').textContent = '轮到你走子';
          $('#status-text').classList.remove('check');
        }
      } else {
        if (E.inCheck(state.board, state.turn)) {
          $('#status-text').textContent = '对方被将军！';
          $('#status-text').classList.add('check');
        } else {
          $('#status-text').textContent = '等待对方走子...';
          $('#status-text').classList.remove('check');
        }
      }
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

  // ===== 联网模式：服务器推送时间更新 =====
  function handleOnlineTimeUpdate(red, black) {
    if (state.mode !== 'online') return;
    state.timer.red = red;
    state.timer.black = black;
    updateInfoBar();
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
    // 联网模式由服务器推送 time_update，本地不计算
    if (state.mode === 'online') return;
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
    state.review.autoPlay = false;
    state.review.branch = [];
    state.review.branchBase = state.history.length;
    $('#review-panel').classList.add('show');
    $('#review-branch-hint').style.display = 'none';
    applyReviewStep();
  }
  function exitReview() {
    state.review.active = false;
    stopAutoPlay();
    clearBranch();
    $('#review-panel').classList.remove('show');
    $('#review-branch-hint').style.display = 'none';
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
    stopAutoPlay();
    clearBranch();
    state.review.step = Math.max(0, Math.min(state.history.length, state.review.step + delta));
    applyReviewStep();
  }
  // 计算当前复盘步对应的棋盘
  function getReviewBoard() {
    if (state.review.step === 0) {
      return state.history.length > 0 ? state.history[0].snapshot.board : state.board;
    }
    let b = state.history[0].snapshot.board;
    for (let i = 0; i < state.review.step; i++) {
      b = E.applyMove(b, state.history[i].from, state.history[i].to);
    }
    // 应用推演分支
    for (const m of state.review.branch) {
      b = E.applyMove(b, m.from, m.to);
    }
    return b;
  }
  function applyReviewStep() {
    const b = getReviewBoard();
    renderer.setBoard(b);
    if (state.review.step === 0 && state.review.branch.length === 0) {
      renderer.clearLastMove();
    } else {
      let lastMove = null;
      if (state.review.branch.length > 0) {
        lastMove = state.review.branch[state.review.branch.length - 1];
      } else if (state.review.step > 0) {
        lastMove = state.history[state.review.step - 1];
      }
      if (lastMove) renderer.setLastMove(lastMove.from, lastMove.to);
    }
    const stepStr = state.review.branch.length > 0
      ? `${state.review.step}+${state.review.branch.length} / ${state.history.length}`
      : `${state.review.step} / ${state.history.length}`;
    $('#review-step').textContent = stepStr;
    // 推演提示
    $('#review-branch-hint').style.display = state.review.branch.length > 0 ? 'block' : 'none';
  }

  // ===== 自动播放（1x / 2x / 4x） =====
  function toggleAutoPlay() {
    if (state.review.autoPlay) stopAutoPlay();
    else startAutoPlay();
  }
  function startAutoPlay() {
    clearBranch();
    state.review.autoPlay = true;
    $('#review-play').textContent = '⏸';
    // 从头开始播放
    if (state.review.step >= state.history.length) state.review.step = 0;
    scheduleAutoPlay();
  }
  function stopAutoPlay() {
    state.review.autoPlay = false;
    if (state.review.timer) { clearTimeout(state.review.timer); state.review.timer = null; }
    const btn = $('#review-play');
    if (btn) btn.textContent = '▶▶';
  }
  function scheduleAutoPlay() {
    if (!state.review.autoPlay) return;
    const interval = 1000 / state.review.speed;
    state.review.timer = setTimeout(() => {
      if (state.review.step < state.history.length) {
        state.review.step++;
        applyReviewStep();
        scheduleAutoPlay();
      } else {
        stopAutoPlay();
      }
    }, interval);
  }
  function setReviewSpeed(speed) {
    state.review.speed = speed;
    $$('#review-speed-group .speed-btn').forEach(b => {
      b.classList.toggle('selected', parseInt(b.dataset.speed, 10) === speed);
    });
    if (state.review.autoPlay) {
      if (state.review.timer) clearTimeout(state.review.timer);
      scheduleAutoPlay();
    }
  }

  // ===== 分支推演 =====
  // 在复盘末尾允许点击棋盘推演变化（不修改原历史）
  function clearBranch() {
    state.review.branch = [];
    if (state.review.active) applyReviewStep();
  }
  function handleReviewClick(row, col) {
    // 仅在最后一步且未在自动播放时允许推演
    if (state.review.step !== state.history.length && state.review.branch.length === 0) return;
    const b = getReviewBoard();
    const turn = (state.review.step + state.review.branch.length) % 2 === 0 ? RED : BLACK;
    const piece = b[row][col];
    if (!state.review.selectedBranch) {
      state.review.selectedBranch = null;
      state.review.legalTargetsBranch = [];
    }
    // 已选推演棋子
    if (state.review.selectedBranch) {
      const from = [state.review.selectedBranch.row, state.review.selectedBranch.col];
      if (from[0] === row && from[1] === col) {
        state.review.selectedBranch = null;
        renderer.deselect();
        return;
      }
      // 切换选中
      if (piece && piece.color === turn) {
        const pseudo = E.generatePieceMoves(b, row, col);
        const targets = pseudo.filter(([r, c]) => E.isLegalMove(b, [row, col], [r, c], turn));
        state.review.selectedBranch = { row, col };
        renderer.selectPiece(row, col, targets);
        return;
      }
      // 尝试走子
      const isTarget = state.review.legalTargetsBranch.some(([r, c]) => r === row && c === col);
      if (isTarget) {
        state.review.branch.push({ from, to: [row, col] });
        state.review.selectedBranch = null;
        renderer.deselect();
        applyReviewStep();
        return;
      }
      state.review.selectedBranch = null;
      renderer.deselect();
      return;
    }
    // 未选：选己方棋子
    if (piece && piece.color === turn) {
      const pseudo = E.generatePieceMoves(b, row, col);
      const targets = pseudo.filter(([r, c]) => E.isLegalMove(b, [row, col], [r, c], turn));
      if (targets.length === 0) return;
      state.review.selectedBranch = { row, col };
      state.review.legalTargetsBranch = targets;
      renderer.selectPiece(row, col, targets);
    }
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
      else if (input.type === 'number' || (input.dataset && input.dataset.type === 'number')) {
        settings[key] = parseInt(input.value, 10);
      } else {
        settings[key] = input.value;
      }
    });
    // defaultTime 是 select 中的字符串值，转成数字
    if (typeof settings.defaultTime === 'string') {
      settings.defaultTime = parseInt(settings.defaultTime, 10) || 900;
    }
    saveSettings();
    if (renderer) {
      renderer.setTheme(settings.theme);
      renderer.setShowHints(settings.showHints);
      renderer.setShowLastMove(settings.showLastMove);
      renderer.setPieceStyle(settings.pieceStyle);
    }
    showScreen('menu');
    flashToast('设置已保存');
  }

  // ===== 振动反馈（移动端） =====
  function vibrate(pattern) {
    if (!settings.vibrationEnabled) return;
    if (typeof navigator !== 'undefined' && navigator.vibrate) {
      try { navigator.vibrate(pattern); } catch (e) { /* 忽略 */ }
    }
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
    if (settings.soundEnabled) {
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
    // 振动反馈（与音效独立的设置项）
    const vibPatterns = {
      select: 10, move: 20, capture: [20, 30, 20], check: [40, 30, 40], win: [60, 40, 60, 40, 80]
    };
    vibrate(vibPatterns[type] || 20);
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

  // ===== 联网模式：屏幕切换与状态管理 =====
  function enterOnlineMenu() {
    // 进入联网子菜单，确保已连接并认证
    showScreen('online-menu');
    renderOnlineUserCard();
    updateOnlineConnStatus();
    ensureOnlineConnected();
  }

  function ensureOnlineConnected() {
    if (!Online) { flashToast('联网模块未加载'); return; }
    if (Online.isConnected()) {
      updateOnlineConnStatus();
      return;
    }
    // 显示 connecting 状态
    updateOnlineConnStatus();
    Online.connect().then(() => {
      // 连接成功后立即用当前用户认证
      const user = Auth && Auth.getCurrentUser();
      if (user) {
        Online.authenticate(user.id);
      }
      updateOnlineConnStatus();
    }).catch((err) => {
      updateOnlineConnStatus();
      flashToast('连接服务器失败，请稍后重试');
    });
  }

  function updateOnlineConnStatus() {
    const el = $('#online-conn-status');
    if (!el) return;
    el.classList.remove('connected', 'connecting');
    if (!Online) {
      el.querySelector('.conn-text').textContent = '联网模块未加载';
      return;
    }
    const s = Online.getState();
    if (s === 'authed') {
      el.classList.add('connected');
      el.querySelector('.conn-text').textContent = '已连接并认证';
    } else if (s === 'connected') {
      el.classList.add('connected');
      el.querySelector('.conn-text').textContent = '已连接（未认证）';
    } else if (s === 'connecting') {
      el.classList.add('connecting');
      el.querySelector('.conn-text').textContent = '连接中...';
    } else {
      el.querySelector('.conn-text').textContent = '未连接';
    }
  }

  function renderOnlineUserCard() {
    const container = $('#online-user-card');
    if (!container) return;
    const user = Auth && Auth.getCurrentUser();
    if (!user) {
      container.innerHTML = '<div class="auth-error">请先登录</div>';
      return;
    }
    const stats = Profile ? Profile.getStats(user.id) : null;
    const elo = stats ? stats.elo : 1200;
    const rank = stats ? stats.rank : { id: 'novice', name: '新手' };
    const initial = (user.name || '游').slice(0, 1).toUpperCase();
    container.innerHTML = `
      <div class="ouc-avatar">${escapeHtml(initial)}</div>
      <div class="ouc-info">
        <div class="ouc-name">${escapeHtml(user.name)}</div>
        <div class="ouc-rank">
          <span class="rank-badge rank-${rank.id}">${rank.name}</span>
          <span class="ouc-elo">${elo} 分</span>
        </div>
      </div>
    `;
  }

  // ===== 快速匹配 =====
  function startMatchmaking() {
    if (!Online || !Online.isConnected()) {
      flashToast('未连接服务器');
      ensureOnlineConnected();
      return;
    }
    const user = Auth && Auth.getCurrentUser();
    if (!user) { flashToast('请先登录'); return; }
    const stats = Profile ? Profile.getStats(user.id) : null;
    const elo = stats ? stats.elo : 1200;
    state.matchmaking.active = true;
    state.matchmaking.startTime = Date.now();
    state.matchmaking.elo = elo;
    showScreen('matchmaking');
    // 更新提示
    const hintEl = $('#matchmaking-elo-hint');
    if (hintEl) hintEl.textContent = `当前 ELO ${elo}，匹配范围 ±100 起步`;
    // 启动等待计时
    updateMatchmakingWaitTime();
    state.matchmaking.timer = setInterval(updateMatchmakingWaitTime, 1000);
    Online.joinMatchmaking(elo);
  }

  function updateMatchmakingWaitTime() {
    const el = $('#matchmaking-wait-time');
    if (!el) return;
    const seconds = Math.floor((Date.now() - state.matchmaking.startTime) / 1000);
    el.textContent = `已等待 ${seconds} 秒`;
  }

  function cancelMatchmaking() {
    if (state.matchmaking.timer) {
      clearInterval(state.matchmaking.timer);
      state.matchmaking.timer = null;
    }
    state.matchmaking.active = false;
    if (Online && Online.isConnected()) {
      Online.leaveMatchmaking();
    }
    showScreen('online-menu');
  }

  // ===== 创建/加入房间 =====
  function submitCreateRoom() {
    if (!Online || !Online.isConnected()) {
      flashToast('未连接服务器');
      ensureOnlineConnected();
      return;
    }
    const pwd = $('#room-create-password').value.trim();
    const timeBase = parseInt($('#room-create-time').value, 10) || 900;
    const user = Auth && Auth.getCurrentUser();
    if (!user) { flashToast('请先登录'); return; }
    state.room.isHost = true;
    state.room.myId = user.id;
    state.room.ready = true; // 房主默认准备
    state.room.timeRule = { base: timeBase, increment: 0 };
    Online.createRoom({
      password: pwd || undefined,
      timeRule: { base: timeBase, increment: 0 }
    });
  }

  function submitJoinRoom() {
    if (!Online || !Online.isConnected()) {
      flashToast('未连接服务器');
      ensureOnlineConnected();
      return;
    }
    const roomId = $('#room-join-id').value.trim();
    const pwd = $('#room-join-password').value.trim();
    const errEl = $('#room-join-error');
    errEl.textContent = '';
    if (!/^\d{6}$/.test(roomId)) {
      errEl.textContent = '房间号需为 6 位数字';
      return;
    }
    const user = Auth && Auth.getCurrentUser();
    if (!user) { flashToast('请先登录'); return; }
    state.room.isHost = false;
    state.room.myId = user.id;
    state.room.ready = false;
    Online.joinRoom(roomId, pwd || undefined);
  }

  function enterRoomWait(roomId) {
    state.room.roomId = roomId;
    showScreen('room-wait');
    $('#room-wait-id').textContent = roomId;
    renderRoomWaitPlayers();
    updateRoomWaitActions();
  }

  function renderRoomWaitPlayers() {
    const container = $('#room-wait-players');
    if (!container) return;
    const user = Auth && Auth.getCurrentUser();
    const myName = user ? user.name : '我';
    const players = state.room.players;
    // 渲染两个槽位：房主 + 客人
    const slots = [];
    if (players.length >= 1) {
      const p = players[0];
      const isMe = p.id === state.room.myId;
      slots.push({
        name: (isMe ? myName + '（房主）' : p.name),
        isHost: true,
        ready: true, // 房主默认准备
        isMe
      });
    } else {
      slots.push({ empty: true });
    }
    if (players.length >= 2) {
      const p = players[1];
      const isMe = p.id === state.room.myId;
      slots.push({
        name: (isMe ? myName + '（我）' : p.name),
        isHost: false,
        ready: !!p.ready,
        isMe
      });
    } else {
      slots.push({ empty: true });
    }

    container.innerHTML = slots.map(s => {
      if (s.empty) {
        return `<div class="room-player-card empty">
          <div class="rpc-empty-text">等待玩家加入...</div>
        </div>`;
      }
      const cls = ['room-player-card'];
      if (s.isHost) cls.push('host');
      if (s.ready && !s.isHost) cls.push('ready');
      const avatarCls = s.isHost ? 'rpc-avatar' : 'rpc-avatar black';
      const avatarChar = s.isHost ? '帥' : '將';
      const statusCls = s.isHost ? 'rpc-status host' : (s.ready ? 'rpc-status ready' : 'rpc-status');
      const statusText = s.isHost ? '房主' : (s.ready ? '已准备' : '未准备');
      return `
        <div class="${cls.join(' ')}">
          <div class="${avatarCls}">${avatarChar}</div>
          <div class="rpc-name">${escapeHtml(s.name)}</div>
          <div class="${statusCls}">${statusText}</div>
        </div>
      `;
    }).join('');
  }

  function updateRoomWaitActions() {
    const startBtn = $('#btn-room-start');
    const readyBtn = $('#btn-room-ready');
    const hintEl = $('#room-wait-hint');
    if (!startBtn || !readyBtn) return;

    const players = state.room.players;
    const guest = players.find(p => p.id !== state.room.myId);
    const isHost = state.room.isHost;

    if (isHost) {
      startBtn.style.display = '';
      readyBtn.style.display = 'none';
      // 房主开始按钮：仅当有客人且客人已准备时可用
      const canStart = guest && guest.ready;
      startBtn.disabled = !canStart;
      if (!guest) {
        hintEl.textContent = '等待对手加入...';
      } else if (!guest.ready) {
        hintEl.textContent = '等待对手准备...';
      } else {
        hintEl.textContent = '对手已准备，可以开始游戏';
      }
    } else {
      startBtn.style.display = 'none';
      readyBtn.style.display = '';
      // 客人准备按钮：根据当前状态切换文字
      const me = players.find(p => p.id === state.room.myId);
      const isReady = me && me.ready;
      readyBtn.textContent = isReady ? '取消准备' : '准备';
      readyBtn.disabled = false;
      hintEl.textContent = isReady ? '已准备，等待房主开始游戏' : '请点击准备';
    }
  }

  function handleRoomReadyToggle() {
    if (!Online) return;
    Online.setRoomReady();
    // 乐观更新：UI 由 room_ready 事件驱动
  }

  function handleRoomStartClick() {
    if (!Online) return;
    const players = state.room.players;
    const guest = players.find(p => p.id !== state.room.myId);
    if (!guest || !guest.ready) {
      flashToast('对手未准备');
      return;
    }
    Online.startGame();
  }

  function leaveRoomWait() {
    if (Online && Online.isConnected()) {
      Online.leaveRoom();
    }
    state.room.roomId = null;
    state.room.isHost = false;
    state.room.players = [];
    state.room.ready = false;
    showScreen('online-menu');
    renderOnlineUserCard();
    updateOnlineConnStatus();
  }

  function copyRoomId() {
    const roomId = state.room.roomId;
    if (!roomId) return;
    const tmp = document.createElement('textarea');
    tmp.value = roomId;
    document.body.appendChild(tmp);
    tmp.select();
    try {
      document.execCommand('copy');
      flashToast('房间号已复制：' + roomId);
    } catch (e) {
      flashToast('复制失败，请手动选择');
    }
    document.body.removeChild(tmp);
  }

  // ===== 联网事件订阅 =====
  function subscribeOnlineEvents() {
    if (!Online) return;

    Online.on('connect', function () {
      updateOnlineConnStatus();
      // 连接后自动认证
      const user = Auth && Auth.getCurrentUser();
      if (user && Online.getState() === 'connected') {
        Online.authenticate(user.id);
      }
    });

    Online.on('auth_ok', function (msg) {
      updateOnlineConnStatus();
    });

    Online.on('disconnect', function (msg) {
      updateOnlineConnStatus();
      if (msg && msg.reason !== 'manual') {
        flashToast('与服务器的连接已断开');
      }
      // 若在匹配中，停止计时
      if (state.matchmaking.active) {
        if (state.matchmaking.timer) {
          clearInterval(state.matchmaking.timer);
          state.matchmaking.timer = null;
        }
        state.matchmaking.active = false;
      }
    });

    // 匹配成功：服务器先发 match_found，再由 game.start() 推送 game_start
    Online.on('match_found', function (msg) {
      if (state.matchmaking.timer) {
        clearInterval(state.matchmaking.timer);
        state.matchmaking.timer = null;
      }
      state.matchmaking.active = false;
      state.online.gameId = msg.gameId;
      state.online.opponent = msg.opponent;
      state.online.color = msg.color;
      flashToast('匹配成功！对手：' + (msg.opponent && msg.opponent.name));
      // 等待 game_start 消息后再调用 startGame
    });

    Online.on('match_timeout', function () {
      if (state.matchmaking.timer) {
        clearInterval(state.matchmaking.timer);
        state.matchmaking.timer = null;
      }
      state.matchmaking.active = false;
      flashToast('匹配超时，请重试');
      showScreen('online-menu');
    });

    // 房间相关
    Online.on('room_created', function (msg) {
      enterRoomWait(msg.roomId);
    });

    Online.on('room_joined', function (msg) {
      state.room.roomId = msg.roomId;
      state.room.players = msg.players || [];
      enterRoomWait(msg.roomId);
    });

    Online.on('room_player_joined', function (msg) {
      // msg.player = {id, name}
      const player = msg.player;
      if (!player) return;
      // 去重
      if (!state.room.players.some(p => p.id === player.id)) {
        state.room.players.push({ id: player.id, name: player.name, ready: false });
      }
      renderRoomWaitPlayers();
      updateRoomWaitActions();
      flashToast((player.name || '玩家') + ' 加入了房间');
    });

    Online.on('room_player_left', function (msg) {
      const playerId = msg.playerId;
      state.room.players = state.room.players.filter(p => p.id !== playerId);
      renderRoomWaitPlayers();
      updateRoomWaitActions();
    });

    Online.on('room_ready', function (msg) {
      // msg.playerId, msg.ready
      const p = state.room.players.find(x => x.id === msg.playerId);
      if (p) p.ready = !!msg.ready;
      // 同步自己 state.room.ready
      if (msg.playerId === state.room.myId) {
        state.room.ready = !!msg.ready;
      }
      renderRoomWaitPlayers();
      updateRoomWaitActions();
    });

    // 对局开始
    Online.on('game_start', function (msg) {
      // msg: {gameId, color, opponent:{name, elo}, timeRule:{base}}
      state.online.gameId = msg.gameId;
      state.online.color = msg.color;
      state.online.opponent = msg.opponent;
      state.online.timeRule = msg.timeRule;
      state.online.connected = true;
      // 离开房间等待屏（如果在）
      state.room.roomId = null;
      state.room.players = [];
      // 启动联网对局
      startGame('online', {
        gameId: msg.gameId,
        color: msg.color,
        opponent: msg.opponent,
        timeRule: msg.timeRule
      });
      flashToast('对局开始！你执' + (msg.color === 'r' ? '红' : '黑'));
    });

    // 走子广播
    Online.on('move', function (msg) {
      handleOnlineMove(msg.from, msg.to);
    });

    Online.on('move_illegal', function (msg) {
      flashToast('非法走子：' + (msg.reason || ''));
    });

    // 悔棋/求和
    Online.on('undo_request', function () {
      handleOnlineUndoRequest();
    });
    Online.on('undo_result', function (msg) {
      handleOnlineUndoResult(msg.accepted, msg.board);
    });
    Online.on('draw_request', function () {
      handleOnlineDrawRequest();
    });
    Online.on('draw_result', function (msg) {
      handleOnlineDrawResult(msg.accepted);
    });

    // 时间更新
    Online.on('time_update', function (msg) {
      handleOnlineTimeUpdate(msg.red, msg.black);
    });

    // 对局结束
    Online.on('game_over', function (msg) {
      handleOnlineGameOver(msg.winner, msg.reason, msg.eloDelta);
    });

    // 断线超时
    Online.on('disconnect_timeout', function () {
      flashToast('对手断线超时，你获胜');
    });

    // 重连成功
    Online.on('reconnect_ok', function (msg) {
      // msg: {board, history, turn, time}
      if (state.mode !== 'online') {
        // 不在对局中：自动进入对局屏
        startGame('online', {
          gameId: state.online.gameId,
          color: state.online.color,
          opponent: state.online.opponent,
          timeRule: state.online.timeRule
        });
      }
      // 用服务器推送的棋盘覆盖本地
      if (msg.board && Array.isArray(msg.board)) {
        state.board = msg.board.map(row => row.map(p => p ? { type: p.type, color: p.color } : null));
      }
      // 重放历史
      if (Array.isArray(msg.history)) {
        state.history = msg.history.map(h => {
          const notation = ''; // 简化：重连时不重算 notation
          return {
            from: h.from, to: h.to,
            piece: null, captured: null,
            notation, snapshot: null, check: false
          };
        });
      }
      if (msg.turn === 'r' || msg.turn === RED) state.turn = RED;
      else if (msg.turn === 'b' || msg.turn === BLACK) state.turn = BLACK;
      if (msg.time) {
        state.timer.red = msg.time.red;
        state.timer.black = msg.time.black;
      }
      if (renderer) {
        renderer.setBoard(state.board);
        renderer.deselect();
      }
      updateInfoBar();
      renderMoveHistory();
      flashToast('已重连到对局');
    });

    // 通用 error
    Online.on('error', function (msg) {
      if (msg && msg.reason) {
        flashToast('服务器错误：' + msg.reason);
      }
    });
  }

  // ===== 初始化与事件绑定 =====
  function init() {
    // 主菜单按钮
    $('#btn-mode-ai').onclick = () => showScreen('ai-setup');
    $('#btn-mode-local').onclick = () => startGame('local');
    $('#btn-mode-endgame').onclick = () => { renderEndgameList(); showScreen('endgame-list'); };
    $('#btn-mode-online').onclick = () => {
      // 联机对战需登录（非游客）
      const user = Auth && Auth.getCurrentUser();
      if (!user) {
        flashToast('联机对战需登录，请先登录');
        openAuth('login');
        return;
      }
      if (user.isGuest) {
        flashToast('游客模式不支持联机对战，请注册账号');
        openAuth('register');
        return;
      }
      enterOnlineMenu();
    };
    $('#btn-records').onclick = () => { renderRecordsList(); showScreen('records'); };
    $('#btn-settings').onclick = openSettings;
    $('#btn-about').onclick = () => showScreen('about');

    // 账号系统：用户信息条 / 登录入口
    $('#user-info-btn').onclick = () => {
      const user = Auth && Auth.getCurrentUser();
      if (user) { renderProfile(); showScreen('profile'); }
      else { openAuth('login'); }
    };
    $('#btn-auth').onclick = () => {
      const user = Auth && Auth.getCurrentUser();
      if (user) { renderProfile(); showScreen('profile'); }
      else { openAuth('login'); }
    };

    // 登录 / 注册屏幕
    $('#login-back').onclick = () => showScreen('menu');
    $('#tab-login').onclick = () => switchAuthTab('login');
    $('#tab-register').onclick = () => switchAuthTab('register');
    $('#auth-submit').onclick = handleAuthSubmit;
    $('#auth-password').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleAuthSubmit();
    });
    $('#auth-username').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') handleAuthSubmit();
    });
    $('#btn-guest').onclick = handleGuestLogin;

    // 个人主页屏幕
    $('#profile-back').onclick = () => showScreen('menu');
    $('#btn-logout').onclick = handleLogout;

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
      const timeConfig = parseInt($('#ai-time-select').value, 10) || 0;
      startGame('ai', { difficulty: diff, aiColor, timeConfig });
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
    $('#review-first').onclick = () => { stopAutoPlay(); clearBranch(); state.review.step = 0; applyReviewStep(); };
    $('#review-last').onclick = () => { stopAutoPlay(); clearBranch(); state.review.step = state.history.length; applyReviewStep(); };
    $('#review-play').onclick = toggleAutoPlay;
    $$('#review-speed-group .speed-btn').forEach(btn => {
      btn.onclick = () => setReviewSpeed(parseInt(btn.dataset.speed, 10));
    });
    $('#review-branch-reset').onclick = (e) => { e.preventDefault(); clearBranch(); };
    $('#review-exit').onclick = exitReview;

    // 游戏结束 overlay
    $('#game-over-menu').onclick = backToMenu;
    $('#game-over-review').onclick = () => {
      $('#game-over-overlay').classList.remove('show');
      enterReview();
    };
    $('#game-over-favorite').onclick = saveCurrentGameAsFavorite;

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

    // ===== 联网模式：屏幕按钮绑定 =====
    // 联网子菜单
    $('#online-back').onclick = () => showScreen('menu');
    $('#btn-online-match').onclick = startMatchmaking;
    $('#btn-online-create').onclick = () => showScreen('room-create');
    $('#btn-online-join').onclick = () => {
      $('#room-join-error').textContent = '';
      showScreen('room-join');
    };

    // 匹配等待
    $('#matchmaking-back').onclick = cancelMatchmaking;
    $('#btn-matchmaking-cancel').onclick = cancelMatchmaking;

    // 创建房间
    $('#room-create-back').onclick = () => showScreen('online-menu');
    $('#btn-room-create-submit').onclick = submitCreateRoom;

    // 加入房间
    $('#room-join-back').onclick = () => showScreen('online-menu');
    $('#btn-room-join-submit').onclick = submitJoinRoom;
    // 房间号只允许输入数字
    $('#room-join-id').addEventListener('input', (e) => {
      e.target.value = e.target.value.replace(/\D/g, '').slice(0, 6);
    });

    // 房间等待
    $('#room-wait-back').onclick = leaveRoomWait;
    $('#btn-room-leave').onclick = leaveRoomWait;
    $('#btn-room-ready').onclick = handleRoomReadyToggle;
    $('#btn-room-start').onclick = handleRoomStartClick;
    $('#btn-copy-room-id').onclick = copyRoomId;

    // 对局中返回菜单：联网模式下提示退出将认输
    $('#btn-back-menu').onclick = () => {
      if (state.history.length > 0 && !state.gameOver) {
        const msg = state.mode === 'online'
          ? '对局进行中，确认退出？退出将判定为认输。'
          : '对局进行中，确认退出？退出后本次对局将结束。';
        showConfirm(msg, () => {
          if (state.mode === 'online' && Online && Online.isConnected()) {
            Online.resign();
          }
          backToMenu();
        });
      } else {
        backToMenu();
      }
    };

    // 订阅联网事件
    subscribeOnlineEvents();

    renderMenu();
  }

  document.addEventListener('DOMContentLoaded', init);

  // 暴露调试入口
  window.XQApp = { state, ENDGAMES, settings, Auth, Profile };
})();
