'use strict';

/**
 * 简单的内存数据存储（PRD 3.3 节）
 *
 * - users: Map(userId -> {name, elo, games, wins})
 * - games: Map(gameId -> game state snapshot)
 *
 * 提供 save / load 接口，便于未来替换为持久化实现。
 */

const users = new Map();
const games = new Map();

/** 默认用户 ELO */
const DEFAULT_ELO = 1200;

/** 获取或创建用户 */
function getUser(userId) {
  if (!users.has(userId)) {
    users.set(userId, { id: userId, name: userId, elo: DEFAULT_ELO, games: 0, wins: 0 });
  }
  return users.get(userId);
}

/** 更新用户档案 */
function updateUser(userId, patch) {
  const u = getUser(userId);
  Object.assign(u, patch);
  return u;
}

/** 应用 ELO 结算结果到用户档案 */
function applyResult(redId, blackId, settled, result) {
  const red = getUser(redId);
  const black = getUser(blackId);
  red.elo = settled.red;
  black.elo = settled.black;
  red.games += 1;
  black.games += 1;
  if (result === 'red') red.wins += 1;
  else if (result === 'black') black.wins += 1;
  return { red, black };
}

/** 保存对局快照 */
function saveGame(gameId, state) {
  games.set(gameId, state);
  return state;
}

/** 读取对局快照 */
function loadGame(gameId) {
  return games.get(gameId) || null;
}

/** 列出全部对局（调试用） */
function listGames() {
  return Array.from(games.values());
}

/** 列出全部用户（调试用） */
function listUsers() {
  return Array.from(users.values());
}

/** 持久化接口（占位，当前为内存） */
async function save() { return true; }
async function load() { return true; }

module.exports = {
  DEFAULT_ELO,
  users,
  games,
  getUser,
  updateUser,
  applyResult,
  saveGame,
  loadGame,
  listGames,
  listUsers,
  save,
  load
};
