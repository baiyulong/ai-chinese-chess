/**
 * 个人主页数据模块（PRD 3.7 节）
 * - 个人统计：对局数 / 胜 / 负 / 和 / 胜率 / 连胜连败 / 最近 50 场历史
 * - ELO 积分：初始 1200，对局结算时按期望胜率公式更新
 * - 段位：6 段（新手 / 棋友 / 棋手 / 棋师 / 大师 / 宗师）
 * - 棋谱收藏夹：保存 / 取消收藏 / 列表
 * - 数据存储：localStorage `xiangqi_profile_${userId}`
 * - 挂到 window.XiangqiProfile
 *
 * ELO 计算（PRD 3.3.1）：
 *   期望胜率 Ea = 1 / (1 + 10^((Rb-Ra)/400))
 *   新积分 Ra' = Ra + K * (Sa - Ea)，K=32
 *   胜 Sa=1, 负 Sa=0, 和 Sa=0.5
 */
(function () {
  'use strict';

  const INITIAL_ELO = 1200;
  const K_FACTOR = 32;
  const HISTORY_LIMIT = 50;
  const FAVORITES_LIMIT = 100;

  // ===== 段位定义（PRD 3.7 / 排行榜段位体系） =====
  // 区间：[low, high)，最高段位为 2000+
  const RANKS = [
    { id: 'novice',    name: '新手', min: 0,    color: '#8A7560' },
    { id: 'amateur',   name: '棋友', min: 1200, color: '#4A7C4A' },
    { id: 'player',    name: '棋手', min: 1400, color: '#3B6EA5' },
    { id: 'master',    name: '棋师', min: 1600, color: '#C8862E' },
    { id: 'gmaster',   name: '大师', min: 1800, color: '#B91C1C' },
    { id: 'grandmaster', name: '宗师', min: 2000, color: '#7C2D12' }
  ];

  function getRankByElo(elo) {
    let rank = RANKS[0];
    for (let i = 0; i < RANKS.length; i++) {
      if (elo >= RANKS[i].min) rank = RANKS[i];
    }
    return rank;
  }

  // ===== 存取 =====
  function keyOf(userId) {
    return 'xiangqi_profile_' + userId;
  }

  function defaultProfile() {
    return {
      elo: INITIAL_ELO,
      games: 0,
      wins: 0,
      losses: 0,
      draws: 0,
      maxWinStreak: 0,    // 历史最长连胜
      maxLoseStreak: 0,   // 历史最长连败
      currentStreak: 0,   // 当前连续：正数连胜 / 负数连败 / 0 中断
      streakType: 'none', // 'win' | 'lose' | 'none'
      history: [],        // 最近对局（最多 50 条），最新在前
      favorites: []       // 收藏棋谱 [{id, savedAt, mode, winner, reason, moves, history}]
    };
  }

  function loadProfile(userId) {
    if (!userId) return null;
    try {
      const raw = localStorage.getItem(keyOf(userId));
      if (!raw) return defaultProfile();
      const data = JSON.parse(raw);
      // 合并默认值，避免旧数据缺字段
      return Object.assign(defaultProfile(), data);
    } catch (e) {
      return defaultProfile();
    }
  }

  function saveProfile(userId, profile) {
    if (!userId) return;
    try {
      localStorage.setItem(keyOf(userId), JSON.stringify(profile));
    } catch (e) { /* 忽略 */ }
  }

  // ===== ELO 计算 =====
  // 期望胜率 Ea = 1 / (1 + 10^((Rb-Ra)/400))
  function expectedScore(ra, rb) {
    return 1 / (1 + Math.pow(10, (rb - ra) / 400));
  }

  // 新积分 Ra' = Ra + K * (Sa - Ea)
  // 返回 { delta, newElo }
  function computeEloDelta(ra, rb, sa) {
    const ea = expectedScore(ra, rb);
    const delta = K_FACTOR * (sa - ea);
    return { delta, newElo: Math.round(ra + delta) };
  }

  // ===== 记录一局对局 =====
  // result: { mode, winner, reason, moves, history, opponentElo?, playerColor? }
  //   - winner: 'r' | 'b' | null(和棋)
  //   - playerColor: 'r' | 'b'，玩家执方，用于判断胜负
  //   - opponentElo: 对手 ELO（可选，缺省取玩家 ELO 同档，使 Δ 接近典型值）
  //   - mode: 'ai' | 'local' | 'endgame' | 'online'
  // 返回更新后的统计快照 { games, wins, losses, draws, elo, rank, delta }
  function recordGame(userId, result) {
    if (!userId || !result) return null;
    const profile = loadProfile(userId);
    result = result || {};

    const playerColor = result.playerColor || 'r';
    const winner = result.winner; // 'r' | 'b' | null
    let outcome; // 'win' | 'lose' | 'draw'
    let sa; // 1 / 0 / 0.5

    if (winner === null || winner === undefined) {
      outcome = 'draw';
      sa = 0.5;
    } else if (winner === playerColor) {
      outcome = 'win';
      sa = 1;
    } else {
      outcome = 'lose';
      sa = 0;
    }

    // ELO 更新：残局闯关不更新 ELO，只更新统计
    let eloDelta = 0;
    if (result.mode !== 'endgame') {
      const opponentElo = (typeof result.opponentElo === 'number')
        ? result.opponentElo
        : profile.elo; // 缺省假设对手同分
      const ret = computeEloDelta(profile.elo, opponentElo, sa);
      eloDelta = ret.newElo - profile.elo;
      profile.elo = ret.newElo;
    }

    // 统计
    profile.games++;
    if (outcome === 'win') profile.wins++;
    else if (outcome === 'lose') profile.losses++;
    else profile.draws++;

    // 连胜/连败
    if (outcome === 'win') {
      if (profile.streakType === 'win') {
        profile.currentStreak++;
      } else {
        profile.streakType = 'win';
        profile.currentStreak = 1;
      }
      if (profile.currentStreak > profile.maxWinStreak) {
        profile.maxWinStreak = profile.currentStreak;
      }
    } else if (outcome === 'lose') {
      if (profile.streakType === 'lose') {
        profile.currentStreak++;
      } else {
        profile.streakType = 'lose';
        profile.currentStreak = 1;
      }
      if (profile.currentStreak > profile.maxLoseStreak) {
        profile.maxLoseStreak = profile.currentStreak;
      }
    } else {
      // 和棋中断连胜/连败
      profile.streakType = 'none';
      profile.currentStreak = 0;
    }

    // 历史（最新在前）
    const record = {
      date: Date.now(),
      mode: result.mode || 'unknown',
      outcome,
      winner,
      playerColor,
      reason: result.reason || '',
      moves: result.moves || 0,
      eloDelta,
      eloAfter: profile.elo,
      history: result.history || null
    };
    profile.history.unshift(record);
    if (profile.history.length > HISTORY_LIMIT) {
      profile.history.length = HISTORY_LIMIT;
    }

    saveProfile(userId, profile);

    return {
      games: profile.games,
      wins: profile.wins,
      losses: profile.losses,
      draws: profile.draws,
      elo: profile.elo,
      rank: getRankByElo(profile.elo),
      delta: eloDelta,
      currentStreak: profile.currentStreak,
      streakType: profile.streakType
    };
  }

  // ===== 获取统计概要 =====
  // 返回 { games, wins, losses, draws, winRate, elo, rank, maxWinStreak, maxLoseStreak, currentStreak, streakType }
  function getStats(userId) {
    const p = loadProfile(userId);
    if (!p) return null;
    const winRate = p.games > 0 ? Math.round((p.wins / p.games) * 1000) / 10 : 0;
    return {
      games: p.games,
      wins: p.wins,
      losses: p.losses,
      draws: p.draws,
      winRate,
      elo: p.elo,
      rank: getRankByElo(p.elo),
      maxWinStreak: p.maxWinStreak,
      maxLoseStreak: p.maxLoseStreak,
      currentStreak: p.currentStreak,
      streakType: p.streakType
    };
  }

  // ===== 最近对局历史 =====
  function getHistory(userId) {
    const p = loadProfile(userId);
    if (!p) return [];
    return (p.history || []).slice();
  }

  // ===== 棋谱收藏夹 =====
  // favorite: { id, mode, winner, reason, moves, history, label? }
  function addFavorite(userId, favorite) {
    if (!userId || !favorite) return { ok: false, error: '参数无效' };
    const profile = loadProfile(userId);
    if (!favorite.id) favorite.id = 'fav_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
    // 去重
    if (profile.favorites.some(f => f.id === favorite.id)) {
      return { ok: false, error: '已收藏过该棋谱' };
    }
    const item = {
      id: favorite.id,
      savedAt: Date.now(),
      mode: favorite.mode || 'unknown',
      winner: favorite.winner || null,
      reason: favorite.reason || '',
      moves: favorite.moves || 0,
      label: favorite.label || '',
      history: favorite.history || null
    };
    profile.favorites.unshift(item);
    if (profile.favorites.length > FAVORITES_LIMIT) {
      profile.favorites.length = FAVORITES_LIMIT;
    }
    saveProfile(userId, profile);
    return { ok: true, favorite: item };
  }

  function removeFavorite(userId, favoriteId) {
    const profile = loadProfile(userId);
    const before = profile.favorites.length;
    profile.favorites = profile.favorites.filter(f => f.id !== favoriteId);
    if (profile.favorites.length !== before) {
      saveProfile(userId, profile);
      return { ok: true };
    }
    return { ok: false, error: '未找到该收藏' };
  }

  function isFavorite(userId, favoriteId) {
    const p = loadProfile(userId);
    return p.favorites.some(f => f.id === favoriteId);
  }

  function getFavorites(userId) {
    const p = loadProfile(userId);
    return (p.favorites || []).slice();
  }

  // ===== 重置（调试用） =====
  function resetProfile(userId) {
    if (!userId) return;
    try {
      localStorage.removeItem(keyOf(userId));
    } catch (e) { /* 忽略 */ }
  }

  // ===== 暴露 API =====
  window.XiangqiProfile = {
    RANKS,
    INITIAL_ELO,
    K_FACTOR,
    getRankByElo,
    expectedScore,
    computeEloDelta,
    recordGame,
    getStats,
    getHistory,
    addFavorite,
    removeFavorite,
    isFavorite,
    getFavorites,
    resetProfile
  };
})();
