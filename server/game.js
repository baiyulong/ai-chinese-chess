'use strict';

/**
 * 对局状态机（PRD 3.3 节）
 *
 * 职责：
 *  - 引用项目根 js/engine.js 进行走子校验（服务器权威）
 *  - 包干制计时：服务器为计时源，每秒推送剩余时间
 *  - 断线重连：300 秒窗口，超时判负；双方都断线时计时暂停
 *  - 自然限着：连续 120 步无吃子判和
 *  - 悔棋 / 求和 / 认输 / 重连
 */

const path = require('path');
const engine = require(path.join(__dirname, '..', 'js', 'engine.js'));
const elo = require('./elo');
const store = require('./store');

const RED = engine.RED;   // 'r'
const BLACK = engine.BLACK; // 'b'

/** 断线重连窗口（秒） */
const RECONNECT_WINDOW = 300;
/** 自然限着（无吃子步数上限，判和） */
const NO_CAPTURE_LIMIT = 120;
/** 计时器间隔（毫秒） */
const TICK_MS = 1000;

/**
 * @typedef {Object} Player
 * @property {string} id       用户 id
 * @property {string} name     显示名
 * @property {number} elo      当前 ELO
 * @property {'r'|'b'} color   红黑方
 * @property {object|null} socket 当前连接（可能为 null 表示断线）
 * @property {boolean} connected 是否在线
 */

class Game {
  /**
   * @param {Object} opts
   * @param {string} opts.gameId
   * @param {Player} opts.red
   * @param {Player} opts.black
   * @param {{base:number, increment:number}} opts.timeRule
   * @param {Function} opts.send   (playerId, message) => void  发送给指定玩家
   * @param {Function} opts.onEnd  (gameId, result, settled) => void
   */
  constructor(opts) {
    this.gameId = opts.gameId;
    this.red = Object.assign({ color: RED, connected: true }, opts.red);
    this.black = Object.assign({ color: BLACK, connected: true }, opts.black);
    this.timeRule = opts.timeRule || { base: 900, increment: 0 };
    this.send = opts.send || function () {};
    this.onEnd = opts.onEnd || function () {};

    this.board = engine.initialBoard();
    this.turn = RED; // 红方先行
    this.history = []; // [{from, to, piece, captured, boardHash, timeRed, timeBlack}]
    this.status = 'playing'; // playing | ended
    this.winner = null; // 'r' | 'b' | 'draw'
    this.endReason = null;
    this.eloDelta = null;

    // 计时（秒）
    this.timeLeft = { [RED]: this.timeRule.base, [BLACK]: this.timeRule.base };

    // 自然限着
    this.noCaptureCount = 0;

    // 断线管理
    this.disconnectAt = { [RED]: null, [BLACK]: null }; // 断线开始时间戳
    this.reconnectDeadline = { [RED]: null, [BLACK]: null };
    this.bothDisconnectedSince = null; // 双方都断线时，记录暂停开始时间

    // 悔棋/求和请求
    this.pendingUndo = null; // { requester: color }
    this.pendingDraw = null; // { requester: color }

    this._tickHandle = null;
    this._startedAt = Date.now();
  }

  /** 玩家 id → color */
  colorOf(playerId) {
    if (this.red.id === playerId) return RED;
    if (this.black.id === playerId) return BLACK;
    return null;
  }

  /** color → player 对象 */
  playerOf(color) {
    return color === RED ? this.red : this.black;
  }

  /** 对手 color */
  opp(color) {
    return color === RED ? BLACK : RED;
  }

  /** 启动计时器 */
  start() {
    if (this._tickHandle) return;
    // 通知双方对局开始（各玩家收到的 color/opponent 不同，必须用 _sendTo 分别发送）
    this._sendTo(this.red.id, {
      type: 'game_start',
      gameId: this.gameId,
      color: RED,
      opponent: this._publicPlayer(this.black),
      timeRule: this.timeRule
    });
    this._sendTo(this.black.id, {
      type: 'game_start',
      gameId: this.gameId,
      color: BLACK,
      opponent: this._publicPlayer(this.red),
      timeRule: this.timeRule
    });
    this._tickHandle = setInterval(() => this._tick(), TICK_MS);
    store.saveGame(this.gameId, this.snapshot());
  }

  _publicPlayer(p) {
    return { id: p.id, name: p.name, elo: p.elo };
  }

  /** 每秒 tick：扣时间、检查断线超时 */
  _tick() {
    if (this.status !== 'playing') return;
    const now = Date.now();

    // 断线超时判定
    for (const color of [RED, BLACK]) {
      const deadline = this.reconnectDeadline[color];
      if (deadline && now >= deadline) {
        this._end(this.opp(color), 'disconnect_timeout');
        return;
      }
    }

    // 双方都断线时暂停计时
    if (!this.red.connected && !this.black.connected) {
      if (this.bothDisconnectedSince == null) this.bothDisconnectedSince = now;
      return;
    }
    if (this.bothDisconnectedSince != null) {
      // 恢复后清空标记（不影响已记录的时间，简化处理）
      this.bothDisconnectedSince = null;
    }

    // 扣当前走子方时间
    this.timeLeft[this.turn] -= 1;
    this._broadcast({ type: 'time_update', red: this.timeLeft[RED], black: this.timeLeft[BLACK] });

    if (this.timeLeft[this.turn] <= 0) {
      this.timeLeft[this.turn] = 0;
      this._end(this.opp(this.turn), 'timeout');
    }
  }

  /**
   * 走子
   * @returns {boolean} 是否合法并已应用
   */
  applyMove(playerId, from, to) {
    if (this.status !== 'playing') return false;
    const color = this.colorOf(playerId);
    if (!color) return false;
    if (color !== this.turn) {
      this._sendTo(playerId, { type: 'move_illegal', reason: '未轮到你走子' });
      return false;
    }
    if (!Array.isArray(from) || !Array.isArray(to) || from.length !== 2 || to.length !== 2) {
      this._sendTo(playerId, { type: 'move_illegal', reason: '走子格式错误' });
      return false;
    }
    const fr = from[0], fc = from[1], tr = to[0], tc = to[1];
    if (!engine.inBounds(fr, fc) || !engine.inBounds(tr, tc)) {
      this._sendTo(playerId, { type: 'move_illegal', reason: '坐标越界' });
      return false;
    }
    if (!engine.isLegalMove(this.board, [fr, fc], [tr, tc], color)) {
      this._sendTo(playerId, { type: 'move_illegal', reason: '非法走子' });
      return false;
    }

    const piece = this.board[fr][fc];
    const captured = this.board[tr][tc] || null;

    // 应用走子
    this.board = engine.applyMove(this.board, [fr, fc], [tr, tc]);

    // 记录历史
    this.history.push({
      from: [fr, fc],
      to: [tr, tc],
      piece: piece ? { type: piece.type, color: piece.color } : null,
      captured: captured ? { type: captured.type, color: captured.color } : null,
      boardHash: engine.boardHash(this.board, this.opp(color)),
      timeRed: this.timeLeft[RED],
      timeBlack: this.timeLeft[BLACK]
    });

    // 自然限着
    if (captured) this.noCaptureCount = 0;
    else this.noCaptureCount += 1;

    // 加时（包干制 increment=0 时无加时）
    if (this.timeRule.increment > 0) {
      this.timeLeft[color] += this.timeRule.increment;
    }

    // 广播走子
    this._broadcast({
      type: 'move',
      from: [fr, fc],
      to: [tr, tc],
      player: color
    });

    // 判定终局
    const nextColor = this.opp(color);
    if (engine.isCheckmate(this.board, nextColor)) {
      this.turn = nextColor;
      this._end(color, 'checkmate');
      return true;
    }
    if (engine.isStalemate(this.board, nextColor)) {
      this.turn = nextColor;
      this._end('draw', 'stalemate');
      return true;
    }
    if (this.noCaptureCount >= NO_CAPTURE_LIMIT) {
      this.turn = nextColor;
      this._end('draw', 'no_capture_limit');
      return true;
    }

    this.turn = nextColor;
    store.saveGame(this.gameId, this.snapshot());
    return true;
  }

  /** 请求悔棋 */
  requestUndo(playerId) {
    if (this.status !== 'playing') return;
    const color = this.colorOf(playerId);
    if (!color) return;
    if (this.history.length === 0) {
      this._sendTo(playerId, { type: 'move_illegal', reason: '无棋可悔' });
      return;
    }
    if (this.pendingUndo) return; // 已有挂起请求
    this.pendingUndo = { requester: color };
    const oppPlayer = this.playerOf(this.opp(color));
    this._sendTo(oppPlayer.id, { type: 'undo_request' });
  }

  /** 响应悔棋 */
  respondUndo(playerId, accept) {
    if (this.status !== 'playing' || !this.pendingUndo) return;
    const color = this.colorOf(playerId);
    if (!color || color === this.pendingUndo.requester) return;
    const requester = this.playerOf(this.pendingUndo.requester);
    if (accept) {
      // 悔一步（回退最后一步）
      if (this.history.length > 0) {
        this.history.pop();
        // 重建棋盘
        this.board = this._rebuildBoard();
        // 回退自然限着计数（简化：重置为当前历史中最后吃子之后的步数）
        this.noCaptureCount = this._computeNoCapture();
        // 回退时间（使用上一步记录的时间）
        const last = this.history[this.history.length - 1];
        if (last) {
          this.timeLeft[RED] = last.timeRed;
          this.timeLeft[BLACK] = last.timeBlack;
        } else {
          this.timeLeft[RED] = this.timeRule.base;
          this.timeLeft[BLACK] = this.timeRule.base;
        }
        // 换回走子方
        this.turn = this.pendingUndo.requester;
      }
      this._broadcast({ type: 'undo_result', accepted: true, board: this._serializeBoard() });
    } else {
      this._sendTo(requester.id, { type: 'undo_result', accepted: false, board: null });
    }
    this.pendingUndo = null;
  }

  /** 请求求和 */
  requestDraw(playerId) {
    if (this.status !== 'playing') return;
    const color = this.colorOf(playerId);
    if (!color) return;
    if (this.pendingDraw) return;
    this.pendingDraw = { requester: color };
    const oppPlayer = this.playerOf(this.opp(color));
    this._sendTo(oppPlayer.id, { type: 'draw_request' });
  }

  /** 响应求和 */
  respondDraw(playerId, accept) {
    if (this.status !== 'playing' || !this.pendingDraw) return;
    const color = this.colorOf(playerId);
    if (!color || color === this.pendingDraw.requester) return;
    const requester = this.playerOf(this.pendingDraw.requester);
    if (accept) {
      this._end('draw', 'agreement');
    } else {
      this._sendTo(requester.id, { type: 'draw_result', accepted: false });
    }
    this.pendingDraw = null;
  }

  /** 认输 */
  resign(playerId) {
    if (this.status !== 'playing') return;
    const color = this.colorOf(playerId);
    if (!color) return;
    this._end(this.opp(color), 'resign');
  }

  /** 玩家断开连接 */
  handleDisconnect(playerId) {
    const color = this.colorOf(playerId);
    if (!color) return;
    const p = this.playerOf(color);
    p.connected = false;
    p.socket = null;
    const now = Date.now();
    this.disconnectAt[color] = now;
    this.reconnectDeadline[color] = now + RECONNECT_WINDOW * 1000;
    // 双方都断线时，_tick 会自动暂停计时
  }

  /** 玩家重连 */
  handleReconnect(playerId, socket) {
    const color = this.colorOf(playerId);
    if (!color) return false;
    const p = this.playerOf(color);
    p.connected = true;
    p.socket = socket;
    this.disconnectAt[color] = null;
    this.reconnectDeadline[color] = null;
    // 推送重连状态
    this._sendTo(playerId, {
      type: 'reconnect_ok',
      board: this._serializeBoard(),
      history: this.history.map(h => ({ from: h.from, to: h.to, player: h.piece ? h.piece.color : null })),
      turn: this.turn,
      time: { red: this.timeLeft[RED], black: this.timeLeft[BLACK] }
    });
    return true;
  }

  /** 结束对局 */
  _end(winner, reason) {
    if (this.status === 'ended') return;
    this.status = 'ended';
    this.winner = winner;
    this.endReason = reason;
    if (this._tickHandle) {
      clearInterval(this._tickHandle);
      this._tickHandle = null;
    }
    // ELO 结算
    const settled = elo.settle(this.red.elo, this.black.elo,
      winner === RED ? 'red' : winner === BLACK ? 'black' : 'draw');
    this.eloDelta = { red: settled.redDelta, black: settled.blackDelta };
    store.applyResult(this.red.id, this.black.id, settled,
      winner === RED ? 'red' : winner === BLACK ? 'black' : 'draw');
    // 更新玩家 ELO 显示
    this.red.elo = settled.red;
    this.black.elo = settled.black;

    const msg = {
      type: 'game_over',
      winner,
      reason,
      eloDelta: this.eloDelta
    };
    this._broadcast(msg);

    // 断线超时额外提示
    if (reason === 'disconnect_timeout') {
      const loserColor = this.opp(winner);
      this._sendTo(this.playerOf(loserColor).id, { type: 'disconnect_timeout' });
    }

    store.saveGame(this.gameId, this.snapshot());
    this.onEnd(this.gameId, { winner, reason }, settled);
  }

  /** 重建棋盘（从初始局面重放历史） */
  _rebuildBoard() {
    let b = engine.initialBoard();
    for (const h of this.history) {
      b = engine.applyMove(b, h.from, h.to);
    }
    return b;
  }

  /** 根据历史重新计算无吃子步数 */
  _computeNoCapture() {
    let count = 0;
    for (const h of this.history) {
      if (h.captured) count = 0;
      else count += 1;
    }
    return count;
  }

  /** 序列化棋盘为可发送结构 */
  _serializeBoard() {
    return this.board.map(row => row.map(p => p ? { type: p.type, color: p.color } : null));
  }

  /** 广播给双方 */
  _broadcast(message, exceptPlayerId) {
    if (this.red.id !== exceptPlayerId) this._sendTo(this.red.id, message);
    if (this.black.id !== exceptPlayerId) this._sendTo(this.black.id, message);
  }

  /** 发送给指定玩家（仅当在线） */
  _sendTo(playerId, message) {
    try {
      this.send(playerId, message);
    } catch (e) {
      // 忽略发送失败（玩家可能已断线）
    }
  }

  /** 对局快照（用于持久化/调试） */
  snapshot() {
    return {
      gameId: this.gameId,
      red: this._publicPlayer(this.red),
      black: this._publicPlayer(this.black),
      timeRule: this.timeRule,
      turn: this.turn,
      status: this.status,
      winner: this.winner,
      endReason: this.endReason,
      timeLeft: this.timeLeft,
      noCaptureCount: this.noCaptureCount,
      historyLength: this.history.length,
      startedAt: this._startedAt,
      endedAt: this.status === 'ended' ? Date.now() : null
    };
  }
}

module.exports = { Game, RED, BLACK, RECONNECT_WINDOW, NO_CAPTURE_LIMIT };
