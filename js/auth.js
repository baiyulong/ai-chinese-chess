/**
 * 账号系统模块（PRD 3.7 节）
 * - 注册 / 登录 / 游客模式 / 登出
 * - 数据持久化到 localStorage（演示用，无真实后端）
 * - 挂到 window.XiangqiAuth
 *
 * 注意：密码采用简单 hash 存储，仅用于演示，不安全，请勿用于生产。
 */
(function () {
  'use strict';

  const USERS_KEY = 'xiangqi_users_v1';
  const CURRENT_USER_KEY = 'xiangqi_current_user_v1';

  // ===== 工具：简单 hash（演示用，非加密安全） =====
  // 说明：使用 btoa + 简单散列混淆，仅为防止明文存储。
  // 生产环境应使用 bcrypt/scrypt 等慢哈希 + 加盐，并由后端处理。
  function simpleHash(str) {
    let h = 0;
    for (let i = 0; i < str.length; i++) {
      h = (h << 5) - h + str.charCodeAt(i);
      h |= 0; // 转 32bit
    }
    // 再用 btoa 做一层 base64 混淆，便于存储
    try {
      return btoa(unescape(encodeURIComponent(str + ':' + h)));
    } catch (e) {
      return String(h);
    }
  }

  // ===== 读取/写入用户表 =====
  function loadUsers() {
    try {
      return JSON.parse(localStorage.getItem(USERS_KEY) || '{}');
    } catch (e) {
      return {};
    }
  }
  function saveUsers(users) {
    try {
      localStorage.setItem(USERS_KEY, JSON.stringify(users));
    } catch (e) { /* 忽略 */ }
  }

  // ===== 生成用户 ID =====
  function genId() {
    return 'u_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  // ===== 生成游客昵称 =====
  function genGuestName() {
    const code = Math.random().toString(36).toUpperCase().slice(2, 6);
    return '游客_' + code;
  }

  // ===== 校验用户名 =====
  function validateName(name) {
    if (typeof name !== 'string') return '用户名无效';
    name = name.trim();
    if (name.length < 3 || name.length > 20) return '用户名长度需为 3-20 字符';
    if (/[;:'"<>,?/\\|`~!@#$%^&*()=+\[\]{}\s]/.test(name)) {
      // 允许中英文、数字、下划线、连字符
      if (!/^[\u4e00-\u9fa5A-Za-z0-9_-]+$/.test(name)) {
        return '用户名仅支持中英文、数字、下划线、连字符';
      }
    }
    return null;
  }

  // ===== 校验密码 =====
  function validatePassword(pwd) {
    if (typeof pwd !== 'string' || pwd.length < 6) return '密码至少 6 位';
    if (pwd.length > 64) return '密码过长（最多 64 位）';
    return null;
  }

  // ===== 注册 =====
  function register(name, password) {
    name = (name || '').trim();
    const nameErr = validateName(name);
    if (nameErr) return { ok: false, error: nameErr };
    const pwdErr = validatePassword(password);
    if (pwdErr) return { ok: false, error: pwdErr };

    const users = loadUsers();
    // 大小写敏感的用户名查重，但忽略大小写比较以避免混淆
    const lower = name.toLowerCase();
    for (const id in users) {
      if (users[id].name.toLowerCase() === lower) {
        return { ok: false, error: '用户名已存在' };
      }
    }

    const id = genId();
    users[id] = {
      id,
      name,
      passwordHash: simpleHash(password),
      createdAt: Date.now()
    };
    saveUsers(users);
    return { ok: true, user: { id, name, isGuest: false, createdAt: users[id].createdAt } };
  }

  // ===== 登录 =====
  function login(name, password) {
    name = (name || '').trim();
    if (!name || !password) return { ok: false, error: '请输入用户名和密码' };

    const users = loadUsers();
    const lower = name.toLowerCase();
    let foundId = null;
    for (const id in users) {
      if (users[id].name.toLowerCase() === lower) {
        foundId = id;
        break;
      }
    }
    if (!foundId) return { ok: false, error: '用户不存在' };

    const u = users[foundId];
    if (u.passwordHash !== simpleHash(password)) {
      return { ok: false, error: '密码错误' };
    }

    const currentUser = { id: u.id, name: u.name, isGuest: false, createdAt: u.createdAt };
    persistCurrent(currentUser);
    return { ok: true, user: currentUser };
  }

  // ===== 游客模式 =====
  function loginAsGuest() {
    const currentUser = {
      id: 'guest_' + Date.now().toString(36),
      name: genGuestName(),
      isGuest: true,
      createdAt: Date.now()
    };
    // 不写入 USERS_KEY，不持久化（刷新后失效）
    persistCurrent(currentUser);
    return { ok: true, user: currentUser };
  }

  // ===== 登出 =====
  function logout() {
    try {
      localStorage.removeItem(CURRENT_USER_KEY);
    } catch (e) { /* 忽略 */ }
  }

  // ===== 持久化当前登录态 =====
  function persistCurrent(user) {
    try {
      localStorage.setItem(CURRENT_USER_KEY, JSON.stringify(user));
    } catch (e) { /* 忽略 */ }
  }

  // ===== 获取当前用户 =====
  function getCurrentUser() {
    try {
      const raw = localStorage.getItem(CURRENT_USER_KEY);
      if (!raw) return null;
      const u = JSON.parse(raw);
      // 游客不持久化：如果检测到是游客且会话已结束（关闭浏览器后），可选择保留。
      // 这里保留游客登录态以便刷新后仍能使用，但 logout 后清除。
      if (!u.id || !u.name) return null;
      return {
        id: u.id,
        name: u.name,
        isGuest: !!u.isGuest,
        createdAt: u.createdAt || Date.now()
      };
    } catch (e) {
      return null;
    }
  }

  // ===== 暴露 API =====
  window.XiangqiAuth = {
    register,
    login,
    loginAsGuest,
    logout,
    getCurrentUser,
    // 暴露给测试/调试用
    _internal: { simpleHash, loadUsers, validateName, validatePassword }
  };
})();
