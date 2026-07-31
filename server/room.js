'use strict';

/**
 * 房间系统（PRD 3.3 节）
 *
 * - 房间号 6 位随机数字
 * - 可设密码（简单字符串校验）
 * - 房主可设时间规则（默认 15 分钟包干）
 * - 支持观战位（简单实现）
 * - 空房 30 分钟自动回收
 */

/** 默认时间规则：15 分钟包干 */
const DEFAULT_TIME_RULE = { base: 900, increment: 0 };
/** 空房回收时间（毫秒） */
const EMPTY_ROOM_TTL = 30 * 60 * 1000;
/** 观战位上限 */
const MAX_OBSERVERS = 10;

function genRoomId() {
  // 6 位随机数字，首位不为 0 以避免歧义
  let id;
  do {
    id = String(Math.floor(Math.random() * 900000) + 100000);
  } while (id.length !== 6);
  return id;
}

class Room {
  constructor(roomId, hostId, hostName, password, timeRule) {
    this.roomId = roomId;
    this.hostId = hostId;
    this.password = password || null;
    this.timeRule = timeRule || DEFAULT_TIME_RULE;
    this.players = [{ id: hostId, name: hostName, ready: true, color: null }];
    this.observers = []; // [{id, name}]
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.gameStarted = false;
  }

  isFull() { return this.players.length >= 2; }

  hasPlayer(playerId) {
    return this.players.some(p => p.id === playerId);
  }

  getPlayer(playerId) {
    return this.players.find(p => p.id === playerId) || null;
  }

  touch() { this.lastActivity = Date.now(); }

  /** 房间是否可被回收：空房或所有玩家都不在 */
  isExpired(now) {
    if (this.gameStarted) return false;
    if (this.players.length === 0) return now - this.lastActivity > EMPTY_ROOM_TTL;
    return false;
  }
}

class RoomManager {
  constructor() {
    this.rooms = new Map();
    this._sweepHandle = setInterval(() => this._sweep(), 60 * 1000);
  }

  /**
   * 创建房间
   * @returns {{roomId:string, room:Room}}
   */
  create(hostId, hostName, password, timeRule) {
    // 同一玩家不能创建多个房间：先清理其旧房
    this._removePlayerFromAll(hostId);
    let roomId;
    do {
      roomId = genRoomId();
    } while (this.rooms.has(roomId));
    const room = new Room(roomId, hostId, hostName, password, timeRule);
    this.rooms.set(roomId, room);
    return { roomId, room };
  }

  /**
   * 加入房间
   * @returns {{ok:boolean, error?:string, room?:Room}}
   */
  join(roomId, playerId, playerName, password) {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: '房间不存在' };
    if (room.gameStarted) return { ok: false, error: '对局已开始' };
    if (room.password != null && room.password !== '' && room.password !== password) {
      return { ok: false, error: '房间密码错误' };
    }
    if (room.hasPlayer(playerId)) {
      // 已经在房间内：直接返回
      return { ok: true, room };
    }
    if (room.isFull()) {
      // 房间满，作为观战者加入
      if (room.observers.length >= MAX_OBSERVERS) return { ok: false, error: '观战位已满' };
      room.observers.push({ id: playerId, name: playerName });
      room.touch();
      return { ok: true, room, asObserver: true };
    }
    room.players.push({ id: playerId, name: playerName, ready: false, color: null });
    room.touch();
    return { ok: true, room };
  }

  /** 离开房间 */
  leave(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return null;
    const wasPlayer = room.hasPlayer(playerId);
    room.players = room.players.filter(p => p.id !== playerId);
    room.observers = room.observers.filter(o => o.id !== playerId);
    room.touch();

    // 若房主离开，移交房主或销毁
    if (room.hostId === playerId) {
      if (room.players.length > 0) {
        room.hostId = room.players[0].id;
      } else {
        this.rooms.delete(roomId);
        return { destroyed: true };
      }
    }
    // 若空了则销毁
    if (room.players.length === 0 && room.observers.length === 0) {
      this.rooms.delete(roomId);
      return { destroyed: true };
    }
    return { destroyed: false, wasPlayer, room };
  }

  /** 玩家准备 */
  ready(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: '房间不存在' };
    if (room.gameStarted) return { ok: false, error: '对局已开始' };
    const p = room.getPlayer(playerId);
    if (!p) return { ok: false, error: '你不在该房间' };
    if (playerId === room.hostId) return { ok: false, error: '房主无需准备' };
    p.ready = !p.ready;
    room.touch();
    return { ok: true, ready: p.ready, player: p };
  }

  /**
   * 房主开始游戏
   * @returns {{ok:boolean, error?:string, red?:object, black?:object, timeRule?:object}}
   */
  start(roomId, playerId) {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: '房间不存在' };
    if (playerId !== room.hostId) return { ok: false, error: '只有房主可以开始' };
    if (room.players.length < 2) return { ok: false, error: '玩家不足' };
    const guest = room.players.find(p => p.id !== room.hostId);
    if (!guest) return { ok: false, error: '玩家不足' };
    if (!guest.ready) return { ok: false, error: '对手未准备' };
    room.gameStarted = true;
    // 房主红方，客人黑方
    room.players[0].color = 'r';
    room.players[1].color = 'b';
    return {
      ok: true,
      red: room.players.find(p => p.color === 'r'),
      black: room.players.find(p => p.color === 'b'),
      timeRule: room.timeRule
    };
  }

  /** 获取房间 */
  get(roomId) { return this.rooms.get(roomId) || null; }

  /** 移除某玩家所在的所有房间（用于匹配成功后清理） */
  _removePlayerFromAll(playerId) {
    for (const [id, room] of this.rooms) {
      if (room.hasPlayer(playerId) || room.observers.some(o => o.id === playerId)) {
        this.leave(id, playerId);
      }
    }
  }

  /** 定期回收空房 */
  _sweep() {
    const now = Date.now();
    for (const [id, room] of this.rooms) {
      if (room.isExpired(now)) {
        this.rooms.delete(id);
      }
    }
  }

  /** 调试用：列出所有房间 */
  list() { return Array.from(this.rooms.values()); }
}

module.exports = { RoomManager, Room, DEFAULT_TIME_RULE, genRoomId };
