'use strict';

/**
 * 匹配系统（PRD 3.3 节）
 *
 * - 维护等待队列 [{client, elo, joinTime}]
 * - 每 1 秒扫描一次，按 ELO 接近度配对
 * - 初始范围 ±100，每 10 秒扩大 50，上限 ±500
 * - 匹配成功创建对局，分配红黑方（随机）
 */

/** 初始匹配范围 */
const INITIAL_RANGE = 100;
/** 范围扩大步长 */
const RANGE_STEP = 50;
/** 扩大间隔（秒） */
const RANGE_INTERVAL = 10;
/** 范围上限 */
const MAX_RANGE = 500;
/** 匹配超时时间（秒），超时通知客户端 */
const MATCH_TIMEOUT = 120;
/** 扫描间隔（毫秒） */
const SCAN_INTERVAL = 1000;

class Matchmaker {
  /**
   * @param {Object} opts
   * @param {Function} opts.onMatch (clientA, clientB) => void  匹配成功回调
   * @param {Function} opts.onTimeout (client) => void  匹配超时回调
   */
  constructor(opts = {}) {
    this.queue = []; // [{client, elo, joinTime}]
    this.onMatch = opts.onMatch || function () {};
    this.onTimeout = opts.onTimeout || function () {};
    this._handle = setInterval(() => this._scan(), SCAN_INTERVAL);
  }

  /** 加入匹配队列 */
  add(client, elo) {
    // 同一客户端重复加入：先移除
    this.remove(client.id);
    this.queue.push({ client, elo, joinTime: Date.now() });
  }

  /** 离开匹配队列 */
  remove(clientId) {
    const idx = this.queue.findIndex(e => e.client.id === clientId);
    if (idx >= 0) {
      const [removed] = this.queue.splice(idx, 1);
      return removed;
    }
    return null;
  }

  /** 当前队列长度 */
  size() { return this.queue.length; }

  /** 是否在队列中 */
  has(clientId) { return this.queue.some(e => e.client.id === clientId); }

  /** 计算当前允许的匹配范围 */
  _currentRange(waitSeconds) {
    const expansions = Math.floor(waitSeconds / RANGE_INTERVAL);
    return Math.min(INITIAL_RANGE + expansions * RANGE_STEP, MAX_RANGE);
  }

  /** 每秒扫描 */
  _scan() {
    const now = Date.now();

    // 1. 处理超时
    const timedOut = [];
    const remaining = [];
    for (const entry of this.queue) {
      const waited = (now - entry.joinTime) / 1000;
      if (waited >= MATCH_TIMEOUT) timedOut.push(entry);
      else remaining.push(entry);
    }
    this.queue = remaining;
    for (const entry of timedOut) {
      try { this.onTimeout(entry.client); } catch (e) {}
    }

    // 2. 尝试配对（按等待时间降序，等待越久越优先）
    this.queue.sort((a, b) => a.joinTime - b.joinTime); // 先加入的在前
    const matched = new Set();
    for (let i = 0; i < this.queue.length; i++) {
      if (matched.has(i)) continue;
      const a = this.queue[i];
      const aWait = (now - a.joinTime) / 1000;
      const aRange = this._currentRange(aWait);
      let bestJ = -1;
      let bestDiff = Infinity;
      for (let j = i + 1; j < this.queue.length; j++) {
        if (matched.has(j)) continue;
        const b = this.queue[j];
        const bWait = (now - b.joinTime) / 1000;
        const bRange = this._currentRange(bWait);
        const diff = Math.abs(a.elo - b.elo);
        // 任一方范围允许即可
        if (diff <= aRange || diff <= bRange) {
          if (diff < bestDiff) {
            bestDiff = diff;
            bestJ = j;
          }
        }
      }
      if (bestJ >= 0) {
        matched.add(i);
        matched.add(bestJ);
        const b = this.queue[bestJ];
        // 随机分配红黑方
        if (Math.random() < 0.5) {
          this.onMatch(a.client, b.client);
        } else {
          this.onMatch(b.client, a.client);
        }
      }
    }
    // 移除已匹配的
    this.queue = this.queue.filter((_, idx) => !matched.has(idx));
  }

  /** 停止扫描（用于关闭服务器） */
  stop() {
    if (this._handle) {
      clearInterval(this._handle);
      this._handle = null;
    }
  }
}

module.exports = { Matchmaker, INITIAL_RANGE, RANGE_STEP, RANGE_INTERVAL, MAX_RANGE, MATCH_TIMEOUT };
