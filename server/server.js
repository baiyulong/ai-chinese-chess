'use strict';

/**
 * 中国象棋 WebSocket 联网对战后端主程序（PRD 3.3 节）
 *
 * 仅使用 Node.js 内置模块（http / crypto / url），手写 WebSocket 协议帧解析，
 * 不依赖任何外部 npm 包。
 *
 * 启动：node server.js [port]   默认 8080
 */

const http = require('http');
const crypto = require('crypto');
const url = require('url');

const { Matchmaker } = require('./matchmaker');
const { RoomManager } = require('./room');
const { Game } = require('./game');
const store = require('./store');

// ===== 常量 =====
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const PORT = parseInt(process.argv[2], 10) || 8080;

// ===== 全局状态 =====
const clients = new Map();   // userId -> WebSocketConnection
const games = new Map();     // gameId -> Game
const matchmaker = new Matchmaker({
  onMatch: (redClient, blackClient) => onMatchFound(redClient, blackClient),
  onTimeout: (client) => onMatchTimeout(client)
});
const roomManager = new RoomManager();

// ====================================================================
// 一、手写 WebSocket 协议实现
// ====================================================================

/** 计算 Sec-WebSocket-Accept */
function computeAcceptKey(key) {
  return crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
}

/**
 * 单个 WebSocket 连接：负责帧解析与发送。
 * 依据 RFC 6455：
 *  - 客户端→服务器帧必须 mask；服务器→客户端帧不得 mask
 *  - 文本帧 opcode=0x1，连接帧 0x0，二进制 0x2，关闭 0x8，ping 0x9，pong 0xA
 */
class WebSocketConnection {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.alive = true;
    this.userId = null;          // 认证后设置
    this.currentGameId = null;   // 当前对局 id
    this.currentRoomId = null;   // 当前房间 id

    // 回调
    this.onMessage = null; // (text) => void
    this.onClose = null;   // () => void

    // 分片累积（continuation frames）
    this._fragments = [];
    this._fragmentOpcode = null;

    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._onClose());
    socket.on('error', () => this._onClose());
  }

  _onData(chunk) {
    if (!this.alive) return;
    this.buffer = Buffer.concat([this.buffer, chunk]);
    while (this.alive) {
      const consumed = this._tryParseFrame();
      if (consumed === 0) break;
      this.buffer = this.buffer.slice(consumed);
    }
  }

  /** 尝试解析一个完整帧，返回消耗的字节数；0 表示数据不足 */
  _tryParseFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return 0;
    const b0 = buf[0];
    const b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0F;
    const masked = (b1 & 0x80) !== 0;
    let payloadLen = b1 & 0x7F;
    let offset = 2;

    if (payloadLen === 126) {
      if (buf.length < offset + 2) return 0;
      payloadLen = buf.readUInt16BE(offset);
      offset += 2;
    } else if (payloadLen === 127) {
      if (buf.length < offset + 8) return 0;
      const high = buf.readUInt32BE(offset);
      const low = buf.readUInt32BE(offset + 4);
      payloadLen = high * 0x100000000 + low;
      offset += 8;
    }

    let maskKey = null;
    if (masked) {
      if (buf.length < offset + 4) return 0;
      maskKey = buf.slice(offset, offset + 4);
      offset += 4;
    }
    if (buf.length < offset + payloadLen) return 0;

    let payload = buf.slice(offset, offset + payloadLen);
    if (masked) {
      const unmasked = Buffer.alloc(payloadLen);
      for (let i = 0; i < payloadLen; i++) {
        unmasked[i] = payload[i] ^ maskKey[i % 4];
      }
      payload = unmasked;
    }

    this._handleFrame(fin, opcode, payload);
    return offset + payloadLen;
  }

  _handleFrame(fin, opcode, payload) {
    switch (opcode) {
      case 0x0: // continuation
        this._fragments.push(payload);
        if (fin) {
          const data = Buffer.concat(this._fragments);
          this._fragments = [];
          const op = this._fragmentOpcode || 0x1;
          this._fragmentOpcode = null;
          this._emitMessage(op, data);
        }
        break;
      case 0x1: // text
        if (fin) {
          this._emitMessage(0x1, payload);
        } else {
          this._fragments = [payload];
          this._fragmentOpcode = 0x1;
        }
        break;
      case 0x2: // binary
        if (fin) {
          this._emitMessage(0x2, payload);
        } else {
          this._fragments = [payload];
          this._fragmentOpcode = 0x2;
        }
        break;
      case 0x8: // close
        this.sendClose();
        this._onClose();
        break;
      case 0x9: // ping → 回 pong
        this._sendFrame(0xA, payload);
        break;
      case 0xA: // pong
        break;
      default:
        // 未知 opcode，忽略
        break;
    }
  }

  _emitMessage(opcode, data) {
    if (opcode === 0x1) {
      const text = data.toString('utf8');
      if (this.onMessage) this.onMessage(text);
    }
    // 二进制消息本协议不使用，忽略
  }

  /** 发送文本帧（非掩码） */
  send(text) {
    if (!this.alive) return;
    const payload = Buffer.from(text, 'utf8');
    this._sendFrame(0x1, payload);
  }

  /** 发送 JSON 对象 */
  sendJSON(obj) {
    this.send(JSON.stringify(obj));
  }

  /** 组装并发送一个非掩码帧 */
  _sendFrame(opcode, payload) {
    if (!this.alive) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.alloc(2);
      header[0] = 0x80 | opcode; // FIN=1
      header[1] = len;
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeUInt32BE(0, 2);
      header.writeUInt32BE(len, 6);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch (e) {
      this._onClose();
    }
  }

  sendPing() { this._sendFrame(0x9, Buffer.alloc(0)); }

  sendClose() { this._sendFrame(0x8, Buffer.alloc(0)); }

  _onClose() {
    if (!this.alive) return;
    this.alive = false;
    try { this.socket.destroy(); } catch (e) {}
    if (this.onClose) this.onClose();
  }
}

/**
 * WebSocket 服务器：监听 http server 的 'upgrade' 事件完成握手。
 */
class WebSocketServer {
  constructor(server) {
    server.on('upgrade', (req, socket, head) => this._onUpgrade(req, socket, head));
    this.onConnection = null; // (ws) => void
  }

  _onUpgrade(req, socket, head) {
    const key = req.headers['sec-websocket-key'];
    const version = req.headers['sec-websocket-version'];
    if (!key || version !== '13') {
      socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
      socket.destroy();
      return;
    }
    const accept = computeAcceptKey(key);
    const lines = [
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      'Sec-WebSocket-Accept: ' + accept
    ];
    socket.write(lines.join('\r\n') + '\r\n\r\n');
    const ws = new WebSocketConnection(socket);
    if (this.onConnection) this.onConnection(ws);
  }
}

// ====================================================================
// 二、HTTP 服务器（/health 健康检查 + WebSocket 升级）
// ====================================================================

const server = http.createServer((req, res) => {
  const parsed = url.parse(req.url, true);
  if (parsed.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (parsed.pathname === '/stats') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      users: store.users.size,
      games: games.size,
      rooms: roomManager.list().length,
      matchQueue: matchmaker.size()
    }));
    return;
  }
  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'not found' }));
});

const wss = new WebSocketServer(server);
wss.onConnection = (ws) => handleNewConnection(ws);

// ====================================================================
// 三、连接与消息路由
// ====================================================================

function handleNewConnection(ws) {
  ws.onMessage = (text) => {
    let msg;
    try { msg = JSON.parse(text); } catch (e) {
      ws.sendJSON({ type: 'error', reason: 'invalid json' });
      return;
    }
    handleMessage(ws, msg).catch((err) => {
      // 避免未捕获 promise 异常
      ws.sendJSON({ type: 'error', reason: String(err && err.message || err) });
    });
  };

  ws.onClose = () => handleDisconnect(ws);
}

async function handleMessage(ws, msg) {
  if (!msg || typeof msg.type !== 'string') {
    ws.sendJSON({ type: 'error', reason: 'missing type' });
    return;
  }

  // auth 之前只允许 auth / reconnect
  if (ws.userId == null && msg.type !== 'auth') {
    ws.sendJSON({ type: 'error', reason: 'not authenticated' });
    return;
  }

  switch (msg.type) {
    case 'auth':           return handleAuth(ws, msg);
    case 'match_join':     return handleMatchJoin(ws, msg);
    case 'match_leave':    return handleMatchLeave(ws);
    case 'room_create':    return handleRoomCreate(ws, msg);
    case 'room_join':      return handleRoomJoin(ws, msg);
    case 'room_leave':     return handleRoomLeave(ws);
    case 'room_ready':     return handleRoomReady(ws);
    case 'room_start':     return handleRoomStart(ws);
    case 'move':           return handleMove(ws, msg);
    case 'undo_request':   return handleUndoRequest(ws);
    case 'undo_respond':   return handleUndoRespond(ws, msg);
    case 'draw_request':   return handleDrawRequest(ws);
    case 'draw_respond':   return handleDrawRespond(ws, msg);
    case 'resign':         return handleResign(ws);
    case 'reconnect':      return handleReconnect(ws, msg);
    case 'ping':           return ws.sendJSON({ type: 'pong' });
    default:
      ws.sendJSON({ type: 'error', reason: 'unknown type: ' + msg.type });
  }
}

// ---- 认证 ----
function handleAuth(ws, msg) {
  const token = msg.token;
  if (!token || typeof token !== 'string') {
    ws.sendJSON({ type: 'error', reason: 'invalid token' });
    return;
  }
  // 若同一 userId 已有旧连接，踢掉旧连接
  const old = clients.get(token);
  if (old && old !== ws && old.alive) {
    old.sendJSON({ type: 'error', reason: 'replaced by new connection' });
    old._onClose();
  }
  ws.userId = token;
  clients.set(token, ws);
  const user = store.getUser(token);
  ws.sendJSON({ type: 'auth_ok', userId: token, elo: user.elo, name: user.name });
}

// ---- 匹配 ----
function handleMatchJoin(ws, msg) {
  const user = store.getUser(ws.userId);
  const eloVal = (typeof msg.elo === 'number' && msg.elo > 0) ? msg.elo : user.elo;
  const client = { id: ws.userId, name: user.name, elo: eloVal, socket: ws };
  matchmaker.add(client, eloVal);
}

function handleMatchLeave(ws) {
  matchmaker.remove(ws.userId);
}

function onMatchFound(redClient, blackClient) {
  const gameId = genGameId();
  const game = createGame(gameId,
    { id: redClient.id, name: redClient.name, elo: redClient.elo },
    { id: blackClient.id, name: blackClient.name, elo: blackClient.elo },
    { base: 900, increment: 0 }
  );
  // 通知双方匹配成功
  sendTo(redClient.id, {
    type: 'match_found',
    gameId,
    opponent: { name: blackClient.name, elo: blackClient.elo },
    color: 'r'
  });
  sendTo(blackClient.id, {
    type: 'match_found',
    gameId,
    opponent: { name: redClient.name, elo: redClient.elo },
    color: 'b'
  });
  // 启动对局
  game.start();
}

function onMatchTimeout(client) {
  sendTo(client.id, { type: 'match_timeout' });
}

// ---- 房间 ----
function handleRoomCreate(ws, msg) {
  const user = store.getUser(ws.userId);
  const timeRule = msg.timeRule && typeof msg.timeRule.base === 'number'
    ? { base: msg.timeRule.base, increment: msg.timeRule.increment || 0 }
    : undefined;
  const { roomId } = roomManager.create(ws.userId, user.name, msg.password, timeRule);
  ws.currentRoomId = roomId;
  ws.sendJSON({ type: 'room_created', roomId });
}

function handleRoomJoin(ws, msg) {
  if (!msg.roomId) { ws.sendJSON({ type: 'error', reason: 'missing roomId' }); return; }
  const user = store.getUser(ws.userId);
  const result = roomManager.join(msg.roomId, ws.userId, user.name, msg.password);
  if (!result.ok) {
    ws.sendJSON({ type: 'error', reason: result.error });
    return;
  }
  ws.currentRoomId = msg.roomId;
  const room = result.room;
  // 通知加入者当前房间状态
  ws.sendJSON({
    type: 'room_joined',
    roomId: room.roomId,
    players: room.players.map(p => ({ id: p.id, name: p.name, ready: p.ready }))
  });
  // 通知房内其他人
  for (const p of room.players) {
    if (p.id !== ws.userId) {
      sendTo(p.id, { type: 'room_player_joined', player: { id: ws.userId, name: user.name } });
    }
  }
}

function handleRoomLeave(ws) {
  const roomId = ws.currentRoomId;
  if (!roomId) return;
  const result = roomManager.leave(roomId, ws.userId);
  ws.currentRoomId = null;
  if (result && !result.destroyed && result.room) {
    for (const p of result.room.players) {
      sendTo(p.id, { type: 'room_player_left', playerId: ws.userId });
    }
  }
}

function handleRoomReady(ws) {
  const roomId = ws.currentRoomId;
  if (!roomId) { ws.sendJSON({ type: 'error', reason: 'not in a room' }); return; }
  const result = roomManager.ready(roomId, ws.userId);
  if (!result.ok) { ws.sendJSON({ type: 'error', reason: result.error }); return; }
  const room = roomManager.get(roomId);
  if (room) {
    for (const p of room.players) {
      sendTo(p.id, { type: 'room_ready', playerId: ws.userId, ready: result.ready });
    }
  }
}

function handleRoomStart(ws) {
  const roomId = ws.currentRoomId;
  if (!roomId) { ws.sendJSON({ type: 'error', reason: 'not in a room' }); return; }
  const result = roomManager.start(roomId, ws.userId);
  if (!result.ok) { ws.sendJSON({ type: 'error', reason: result.error }); return; }
  const red = result.red, black = result.black;
  const gameId = genGameId();
  const game = createGame(gameId,
    { id: red.id, name: red.name, elo: store.getUser(red.id).elo },
    { id: black.id, name: black.name, elo: store.getUser(black.id).elo },
    result.timeRule
  );
  // 清理双方房间状态
  const redWs = clients.get(red.id);
  const blackWs = clients.get(black.id);
  if (redWs) redWs.currentRoomId = null;
  if (blackWs) blackWs.currentRoomId = null;
  game.start();
}

// ---- 对局操作 ----
function handleMove(ws, msg) {
  const game = ws.currentGameId ? games.get(ws.currentGameId) : null;
  if (!game) { ws.sendJSON({ type: 'error', reason: 'not in a game' }); return; }
  game.applyMove(ws.userId, msg.from, msg.to);
}

function handleUndoRequest(ws) {
  const game = ws.currentGameId ? games.get(ws.currentGameId) : null;
  if (game) game.requestUndo(ws.userId);
}

function handleUndoRespond(ws, msg) {
  const game = ws.currentGameId ? games.get(ws.currentGameId) : null;
  if (game) game.respondUndo(ws.userId, !!msg.accept);
}

function handleDrawRequest(ws) {
  const game = ws.currentGameId ? games.get(ws.currentGameId) : null;
  if (game) game.requestDraw(ws.userId);
}

function handleDrawRespond(ws, msg) {
  const game = ws.currentGameId ? games.get(ws.currentGameId) : null;
  if (game) game.respondDraw(ws.userId, !!msg.accept);
}

function handleResign(ws) {
  const game = ws.currentGameId ? games.get(ws.currentGameId) : null;
  if (game) game.resign(ws.userId);
}

function handleReconnect(ws, msg) {
  if (!msg.gameId) { ws.sendJSON({ type: 'error', reason: 'missing gameId' }); return; }
  const game = games.get(msg.gameId);
  if (!game) { ws.sendJSON({ type: 'error', reason: 'game not found' }); return; }
  const ok = game.handleReconnect(ws.userId, ws);
  if (!ok) { ws.sendJSON({ type: 'error', reason: 'you are not in this game' }); return; }
  ws.currentGameId = msg.gameId;
}

// ---- 断线处理 ----
function handleDisconnect(ws) {
  const userId = ws.userId;
  if (userId) {
    // 仅当当前有效连接是自己时才清理映射
    if (clients.get(userId) === ws) {
      clients.delete(userId);
    }
    // 匹配队列移除
    matchmaker.remove(userId);
    // 对局中断线
    for (const [gid, game] of games) {
      if (game.colorOf(userId)) {
        game.handleDisconnect(userId);
        break;
      }
    }
    // 离开房间
    if (ws.currentRoomId) {
      const result = roomManager.leave(ws.currentRoomId, userId);
      if (result && !result.destroyed && result.room) {
        for (const p of result.room.players) {
          sendTo(p.id, { type: 'room_player_left', playerId: userId });
        }
      }
    }
  }
}

// ====================================================================
// 四、辅助函数
// ====================================================================

function genGameId() {
  // 16 位 hex
  return crypto.randomBytes(8).toString('hex');
}

/** 创建对局并登记 */
function createGame(gameId, red, black, timeRule) {
  const game = new Game({
    gameId,
    red,
    black,
    timeRule,
    send: (playerId, message) => sendTo(playerId, message),
    onEnd: (gid) => {
      // 对局结束后保留一段时间以便客户端读取，之后清理
      setTimeout(() => {
        const g = games.get(gid);
        if (g && g.status === 'ended') {
          // 清理玩家 currentGameId
          const rw = clients.get(g.red.id);
          const bw = clients.get(g.black.id);
          if (rw && rw.currentGameId === gid) rw.currentGameId = null;
          if (bw && bw.currentGameId === gid) bw.currentGameId = null;
          games.delete(gid);
        }
      }, 60 * 1000);
    }
  });
  games.set(gameId, game);
  // 设置双方 currentGameId
  const rw = clients.get(red.id);
  const bw = clients.get(black.id);
  if (rw) rw.currentGameId = gameId;
  if (bw) bw.currentGameId = gameId;
  return game;
}

/** 发送给指定 userId（若在线） */
function sendTo(userId, message) {
  const ws = clients.get(userId);
  if (ws && ws.alive) {
    ws.sendJSON(message);
  }
}

// ====================================================================
// 五、启动
// ====================================================================

server.listen(PORT, () => {
  console.log(`[ChineseChess] WebSocket server listening on port ${PORT}`);
  console.log(`  health: http://localhost:${PORT}/health`);
  console.log(`  stats:  http://localhost:${PORT}/stats`);
});

// 优雅退出
function shutdown(signal) {
  console.log(`\n[ChineseChess] ${signal} received, shutting down...`);
  matchmaker.stop();
  for (const [gid, game] of games) {
    if (game._tickHandle) clearInterval(game._tickHandle);
  }
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 2000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
