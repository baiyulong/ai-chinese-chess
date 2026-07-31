/**
 * 联网对战客户端（PRD 3.3 节）
 *
 * 职责：
 *  - 维护 WebSocket 长连接（自动重连 + 心跳 + 消息队列）
 *  - 封装所有客户端 → 服务器消息发送
 *  - 暴露事件订阅接口（on/off），将服务器消息分发到 app.js
 *  - 挂到 window.XiangqiOnline
 *
 * 后端协议见 server/server.js：每条消息为 JSON，含 type 字段。
 */
(function () {
  'use strict';

  // ===== 常量 =====
  var RECONNECT_DELAY = 3000;       // 重连间隔（毫秒）
  var MAX_RECONNECT = 5;            // 最大重连次数
  var HEARTBEAT_INTERVAL = 30000;   // 心跳间隔（毫秒）

  // ===== 内部状态 =====
  // 'disconnected' | 'connecting' | 'connected' | 'authed'
  var connState = 'disconnected';
  var userId = null;                // 认证后的 userId
  var ws = null;                    // WebSocket 实例
  var reconnectAttempts = 0;
  var reconnectTimer = null;
  var heartbeatTimer = null;
  var messageQueue = [];            // 未连接时缓存的消息

  // 事件监听：event -> Set<callback>
  var listeners = {};

  // ===== 工具：日志 =====
  function log() {
    var args = ['[Online]'];
    for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
    try { console.log.apply(console, args); } catch (e) {}
  }
  function warn() {
    var args = ['[Online]'];
    for (var i = 0; i < arguments.length; i++) args.push(arguments[i]);
    try { console.warn.apply(console, args); } catch (e) {}
  }

  // ===== WebSocket URL 推导 =====
  function getWsUrl() {
    var host = (typeof location !== 'undefined' && location.hostname) ? location.hostname : 'localhost';
    return 'ws://' + host + ':8080';
  }

  // ===== 事件分发 =====
  function emit(event, data) {
    var set = listeners[event];
    if (set) {
      set.forEach(function (cb) {
        try { cb(data); } catch (e) {
          warn('listener error for "' + event + '":', e);
        }
      });
    }
  }

  // ===== 消息发送（带队列） =====
  function send(msg) {
    if (ws && ws.readyState === 1 /* OPEN */ && (connState === 'connected' || connState === 'authed')) {
      try {
        ws.send(JSON.stringify(msg));
        return true;
      } catch (e) {
        warn('send failed, queuing:', e);
        messageQueue.push(msg);
        return false;
      }
    } else {
      // 未连接或未认证：缓存
      messageQueue.push(msg);
      return false;
    }
  }

  function flushQueue() {
    if (!ws || ws.readyState !== 1) return;
    while (messageQueue.length > 0) {
      var msg = messageQueue.shift();
      try {
        ws.send(JSON.stringify(msg));
      } catch (e) {
        warn('failed to flush queued message:', e);
        // 放回队列头部，等下次重试
        messageQueue.unshift(msg);
        return;
      }
    }
  }

  // ===== 心跳 =====
  function startHeartbeat() {
    stopHeartbeat();
    heartbeatTimer = setInterval(function () {
      if (ws && ws.readyState === 1) {
        try { ws.send(JSON.stringify({ type: 'ping' })); } catch (e) {}
      }
    }, HEARTBEAT_INTERVAL);
  }
  function stopHeartbeat() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
  }

  // ===== 自动重连 =====
  function scheduleReconnect() {
    if (reconnectAttempts >= MAX_RECONNECT) {
      warn('max reconnect attempts reached, giving up');
      emit('disconnect', { reason: 'max_retries' });
      connState = 'disconnected';
      return;
    }
    if (reconnectTimer) return; // 已有挂起重连
    reconnectAttempts++;
    var attempt = reconnectAttempts;
    log('reconnecting in ' + (RECONNECT_DELAY / 1000) + 's (attempt ' + attempt + '/' + MAX_RECONNECT + ')');
    reconnectTimer = setTimeout(function () {
      reconnectTimer = null;
      // 若已经手动 disconnect，则不再重连
      if (connState === 'disconnected' && !userId) return;
      connectInternal().then(
        function () {
          // 重连成功后，若之前已认证，自动重新认证
          if (userId) {
            send({ type: 'auth', token: userId });
          }
        },
        function () {
          scheduleReconnect();
        }
      );
    }, RECONNECT_DELAY);
  }

  // ===== 核心：建立连接（返回 Promise） =====
  function connectInternal() {
    return new Promise(function (resolve, reject) {
      var url = getWsUrl();
      var socket;
      try {
        socket = new WebSocket(url);
      } catch (e) {
        connState = 'disconnected';
        emit('disconnect', { reason: 'connect_error', error: e });
        reject(e);
        return;
      }
      connState = 'connecting';
      ws = socket;

      var settled = false;

      socket.addEventListener('open', function () {
        if (settled) return;
        settled = true;
        connState = 'connected';
        reconnectAttempts = 0;
        startHeartbeat();
        emit('connect', {});
        log('connected to', url);
        resolve();
      });

      socket.addEventListener('message', function (event) {
        var msg;
        try { msg = JSON.parse(event.data); } catch (e) {
          warn('invalid JSON message:', event.data);
          return;
        }
        handleMessage(msg);
      });

      socket.addEventListener('close', function (event) {
        if (!settled) {
          // 连接尚未建立就关闭
          settled = true;
          connState = 'disconnected';
          stopHeartbeat();
          emit('disconnect', { reason: 'connect_failed', code: event.code });
          reject(new Error('WebSocket closed before open'));
          return;
        }
        connState = 'disconnected';
        stopHeartbeat();
        emit('disconnect', { reason: 'closed', code: event.code, message: event.reason });
        log('connection closed', event.code, event.reason);
        // 仅当之前认证过（有 userId）时才尝试自动重连
        if (userId) {
          scheduleReconnect();
        }
      });

      socket.addEventListener('error', function (err) {
        // error 事件通常会伴随 close 事件，这里只发出 'error' 通知
        emit('error', { error: err });
      });
    });
  }

  // ===== 服务器消息处理 =====
  function handleMessage(msg) {
    if (!msg || typeof msg.type !== 'string') return;

    // auth_ok 内部处理：更新状态、刷新消息队列
    if (msg.type === 'auth_ok') {
      connState = 'authed';
      userId = msg.userId;
      log('authenticated as', userId);
      flushQueue();
    }

    // error 消息：单独 log，便于调试
    if (msg.type === 'error') {
      warn('server error:', msg.reason || msg.message || msg);
    }

    // 按消息 type 派发事件
    emit(msg.type, msg);
    // 同时派发通配事件，便于调试
    emit('message', msg);
  }

  // ===== 公共 API =====
  var api = {
    /** 连接 WebSocket，返回 Promise */
    connect: function () {
      if (connState === 'connected' || connState === 'authed') {
        return Promise.resolve();
      }
      return connectInternal();
    },

    /** 主动断开（不再自动重连） */
    disconnect: function () {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      stopHeartbeat();
      // 阻止后续自动重连：清空 userId（但保留可重新认证的能力）
      var hadUser = !!userId;
      // 临时禁用自动重连：通过将 reconnectAttempts 设到上限
      reconnectAttempts = MAX_RECONNECT;
      if (ws) {
        try { ws.close(); } catch (e) {}
        ws = null;
      }
      connState = 'disconnected';
      // 重置重连计数，以便下次手动 connect 后能正常自动重连
      reconnectAttempts = 0;
      emit('disconnect', { reason: 'manual' });
      log('disconnected (manual)');
      // 不清除 userId：允许调用方再次 connect + authenticate
      void hadUser;
    },

    /** 当前是否已连接（含已认证） */
    isConnected: function () {
      return connState === 'connected' || connState === 'authed';
    },

    /** 当前是否已认证 */
    isAuthed: function () {
      return connState === 'authed';
    },

    /** 获取当前连接状态字符串 */
    getState: function () {
      return connState;
    },

    /** 发送认证消息 */
    authenticate: function (id) {
      if (!id || typeof id !== 'string') {
        warn('authenticate: invalid userId');
        return false;
      }
      userId = id;
      return send({ type: 'auth', token: id });
    },

    /** 加入匹配队列 */
    joinMatchmaking: function (elo) {
      var msg = { type: 'match_join' };
      if (typeof elo === 'number' && elo > 0) msg.elo = elo;
      return send(msg);
    },

    /** 离开匹配队列 */
    leaveMatchmaking: function () {
      return send({ type: 'match_leave' });
    },

    /** 创建房间 {password?, timeRule?} */
    createRoom: function (options) {
      options = options || {};
      var msg = { type: 'room_create' };
      if (options.password) msg.password = String(options.password);
      if (options.timeRule && typeof options.timeRule.base === 'number') {
        msg.timeRule = {
          base: options.timeRule.base,
          increment: options.timeRule.increment || 0
        };
      }
      return send(msg);
    },

    /** 加入房间 */
    joinRoom: function (roomId, password) {
      var msg = { type: 'room_join', roomId: String(roomId) };
      if (password) msg.password = String(password);
      return send(msg);
    },

    /** 离开房间 */
    leaveRoom: function () {
      return send({ type: 'room_leave' });
    },

    /** 房间内准备 */
    setRoomReady: function () {
      return send({ type: 'room_ready' });
    },

    /** 房主开始游戏 */
    startGame: function () {
      return send({ type: 'room_start' });
    },

    /** 走子（from/to 为 [row, col]） */
    sendMove: function (from, to) {
      return send({ type: 'move', from: from, to: to });
    },

    /** 请求悔棋 */
    requestUndo: function () {
      return send({ type: 'undo_request' });
    },

    /** 响应对方悔棋请求 */
    respondUndo: function (accept) {
      return send({ type: 'undo_respond', accept: !!accept });
    },

    /** 请求和棋 */
    requestDraw: function () {
      return send({ type: 'draw_request' });
    },

    /** 响应对方和棋请求 */
    respondDraw: function (accept) {
      return send({ type: 'draw_respond', accept: !!accept });
    },

    /** 认输 */
    resign: function () {
      return send({ type: 'resign' });
    },

    /** 断线重连到指定对局 */
    reconnect: function (gameId) {
      if (!gameId) return false;
      return send({ type: 'reconnect', gameId: String(gameId) });
    },

    /** 订阅事件，返回取消订阅函数 */
    on: function (event, callback) {
      if (!event || typeof callback !== 'function') return function () {};
      if (!listeners[event]) listeners[event] = new Set();
      listeners[event].add(callback);
      return function () { api.off(event, callback); };
    },

    /** 取消订阅 */
    off: function (event, callback) {
      if (listeners[event] && callback) {
        listeners[event].delete(callback);
      }
    },

    /** 调试用：返回内部状态快照 */
    _snapshot: function () {
      return {
        connState: connState,
        userId: userId,
        reconnectAttempts: reconnectAttempts,
        queueLength: messageQueue.length,
        hasPendingReconnect: reconnectTimer !== null
      };
    }
  };

  window.XiangqiOnline = api;
})();
