# 中国象棋联网对战后端

对应 PRD 3.3 节，基于 Node.js 内置模块手写 WebSocket 协议，不依赖任何外部 npm 包。

## 启动

```bash
cd server
node server.js          # 默认监听 8080 端口
# 或自定义端口
node server.js 9000
```

## 健康检查

```bash
curl http://localhost:8080/health
# {"ok":true}
```

## 设计说明

- **WebSocket 协议**：在 `server.js` 内手写实现，基于 `http` + `crypto`：
  - HTTP 升级握手（`Sec-WebSocket-Key` → `Sec-WebSocket-Accept`）
  - 帧解析（FIN/opcode/mask/7-16-64 位 payload length/masking key）
  - 帧发送（非掩码）
  - ping/pong/close 控制
- **走子校验**：复用项目根 `js/engine.js`，服务器权威，所有走子服务器校验后才广播。
- **计时**：包干制，服务器为计时源，每秒推送 `time_update`。
- **断线重连**：300 秒窗口，超时判负；双方都断线时计时暂停。
- **自然限着**：连续 120 步无吃子判和。

## 模块

| 文件 | 职责 |
| --- | --- |
| `server.js` | HTTP + WebSocket 主程序，路由消息 |
| `matchmaker.js` | 匹配队列，按 ELO 接近度配对 |
| `room.js` | 房间系统（创建/加入/准备/开始） |
| `game.js` | 对局状态机（走子、计时、断线、悔棋、求和） |
| `elo.js` | ELO 积分结算 |
| `store.js` | 内存数据存储（用户、对局记录） |

## 消息协议

详见 PRD 3.3 节。客户端 → 服务器、服务器 → 客户端均为 JSON 文本消息，包含 `type` 字段。

### 客户端 → 服务器

| type | 字段 | 说明 |
| --- | --- | --- |
| `auth` | `token` | 认证（token 即 userId） |
| `match_join` | `elo` | 加入匹配队列 |
| `match_leave` | - | 离开匹配队列 |
| `room_create` | `password?`, `timeRule?` | 创建房间，返回 6 位房间号 |
| `room_join` | `roomId`, `password?` | 加入房间 |
| `room_leave` | - | 离开房间 |
| `room_ready` | - | 房间内准备 |
| `room_start` | - | 房主开始游戏 |
| `move` | `from:[r,c]`, `to:[r,c]` | 走子 |
| `undo_request` | - | 请求悔棋 |
| `undo_respond` | `accept:bool` | 响应悔棋 |
| `draw_request` | - | 请求求和 |
| `draw_respond` | `accept:bool` | 响应求和 |
| `resign` | - | 认输 |
| `reconnect` | `gameId` | 断线重连 |

### 服务器 → 客户端

`auth_ok` / `match_found` / `match_timeout` / `room_created` / `room_joined` / `room_player_joined` / `room_player_left` / `room_ready` / `game_start` / `move` / `move_illegal` / `undo_request` / `undo_result` / `draw_request` / `draw_result` / `game_over` / `time_update` / `disconnect_timeout` / `reconnect_ok`

## 验证

```bash
# 启动
node server.js
# 健康检查
node -e "const http=require('http'); http.get('http://localhost:8080/health', r=>{let d='';r.on('data',c=>d+=c);r.on('end',()=>console.log(d));})"
```
