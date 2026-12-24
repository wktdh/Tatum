// 单进程本地账号与持久化会话；不依赖浏览器存储判断权限。
import { randomBytes, randomUUID, scrypt, timingSafeEqual, createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import path from 'node:path';
const derive = promisify(scrypt);
const digest = value => createHash('sha256').update(value).digest('hex');
const error = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const COOKIE = 'tatum_session';
const TTL = 7 * 86400000;
export function createAuth(root) {
  const dir = path.join(root, 'data');
  const file = path.join(dir, 'auth.json');
  const setupFile = path.join(dir, 'auth-setup-code.txt');
  mkdirSync(dir, { recursive: true });
  let state = { version: 1, users: [], sessions: [] };
  if (existsSync(file)) {
    state = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(state.users) || !Array.isArray(state.sessions)) throw new Error('账号数据格式错误，拒绝以空账号启动');
  }
  let setupCode = '';
  if (!state.users.length) {
    setupCode = randomBytes(24).toString('base64url');
    writeFileSync(setupFile, setupCode, { mode: 0o600 });
    console.log('[auth] 首次管理员初始化需要本机文件 data/auth-setup-code.txt 中的初始化码');
  }
  const attempts = new Map();
  let hashing = 0;
  const publicUser = u => ({ id: u.id, username: u.username, role: u.role, createdAt: u.createdAt });
  function save() {
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(state), { mode: 0o600 });
    renameSync(tmp, file);
  }
  function user(id) { const u = state.users.find(u => u.id === id && !u.disabled); return u ? publicUser(u) : null; }
  function session(req) {
    const raw = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!raw || raw.length > 128) return null;
    const found = state.sessions.find(s => s.hash === digest(raw) && s.expiresAt > Date.now());
    return found ? user(found.userId) : null;
  }
  function cookie(res, value, age = TTL / 1000) {
    const secure = process.env.TATUM_COOKIE_SECURE === '1' || String(process.env.TATUM_PUBLIC_ORIGIN || '').startsWith('https://');
    res.setHeader('Set-Cookie', `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${secure ? '; Secure' : ''}`);
  }
  function issue(res, u) {
    const raw = randomBytes(32).toString('base64url');
    state.sessions = state.sessions.filter(s => s.expiresAt > Date.now());
    const mine = state.sessions.filter(s => s.userId === u.id);
    if (mine.length >= 10) state.sessions = state.sessions.filter(s => s.hash !== mine[0].hash);
    state.sessions.push({ hash: digest(raw), userId: u.id, expiresAt: Date.now() + TTL });
    save(); cookie(res, raw); return publicUser(u);
  }
  function checkOrigin(req) {
    if (req.headers['sec-fetch-site'] === 'cross-site') throw error(403, '不允许跨站请求');
    const allowed = process.env.TATUM_PUBLIC_ORIGIN || `http://${req.headers.host}`;
    if (req.headers.origin && req.headers.origin !== allowed) throw error(403, '请求来源不被允许');
  }
  function rate(req, username) {
    const now = Date.now();
    for (const [key, item] of attempts) if (item.until <= now) attempts.delete(key);
    const keys = [`ip:${req.socket.remoteAddress}`, `name:${String(username).toLowerCase().slice(0, 64)}`];
    if (attempts.size > 10000 || keys.some(k => (attempts.get(k)?.count || 0) >= 20)) throw error(429, '尝试过于频繁，请 15 分钟后再试');
    keys.forEach(k => { const item = attempts.get(k) || { count: 0, until: now + 900000 }; item.count++; attempts.set(k, item); });
  }
  async function passwordHash(password, salt) {
    if (hashing >= 4) throw error(429, '登录请求繁忙，请稍后重试');
    hashing++;
    try { return await derive(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }); }
    finally { hashing--; }
  }
  async function handle(req, res, pathname, readBody, json) {
    if (!pathname.startsWith('/api/auth/')) return false;
    checkOrigin(req);
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['x-tatum-local'] !== '1') throw error(403, '缺少请求校验头');
    if (pathname === '/api/auth/me' && req.method === 'GET') {
      json(res, 200, { user: session(req), requiresSetup: !state.users.length }); return true;
    }
    if (pathname === '/api/auth/logout' && req.method === 'POST') {
      const raw = String(req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
      if (raw) { state.sessions = state.sessions.filter(s => s.hash !== digest(raw)); save(); }
      cookie(res, '', 0); json(res, 200, { ok: true }); return true;
    }
    if (!['/api/auth/login', '/api/auth/register', '/api/auth/setup'].includes(pathname) || req.method !== 'POST') {
      json(res, 404, { error: '认证接口不存在' }); return true;
    }
    let body;
    try { body = JSON.parse(await readBody(req, 8192)); } catch { throw error(400, '请求格式错误'); }
    const username = String(body.username || '').trim().toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    rate(req, username);
    if (!/^[a-z0-9][a-z0-9_-]{2,31}$/.test(username) || password.length > 256) throw error(400, '用户名需为 3–32 位字母、数字、下划线或连字符');
    if (pathname === '/api/auth/login') {
      const u = state.users.find(u => u.username === username && !u.disabled);
      const actual = await passwordHash(password, u?.salt || 'tatum-unknown-account');
      const known = u ? Buffer.from(u.passwordHash, 'hex') : Buffer.alloc(actual.length);
      if (!u || known.length !== actual.length || !timingSafeEqual(actual, known)) throw error(401, '用户名或密码错误');
      json(res, 200, { user: issue(res, u) }); return true;
    }
    const setup = pathname.endsWith('/setup');
    if (setup) {
      if (state.users.length || !setupCode || body.setupCode !== setupCode) throw error(403, '初始化码无效或管理员已创建');
    } else if (!state.users.length) throw error(403, '请先在本机完成管理员初始化');
    if (password.length < 6) throw error(400, '密码至少 6 个字符，最多 256 个字符');
    if (state.users.length >= 10000) throw error(409, '当前实例账号数量已达上限');
    if (state.users.some(u => u.username === username)) throw error(409, '用户名已被使用');
    const salt = randomBytes(16).toString('hex');
    const hash = await passwordHash(password, salt);
    // 哈希异步执行后重新检查，避免并发重复注册或多个管理员初始化。
    if (state.users.some(u => u.username === username) || (setup && state.users.length)) throw error(409, '账号已存在或初始化已完成');
    const u = { id: randomUUID(), username, role: setup ? 'admin' : 'user', salt, passwordHash: hash.toString('hex'), createdAt: Date.now() };
    state.users.push(u);
    try { save(); } catch (e) { state.users = state.users.filter(x => x !== u); throw e; }
    if (setup) { setupCode = ''; writeFileSync(setupFile, '管理员已初始化，此文件不再包含有效初始化码。', { mode: 0o600 }); }
    json(res, 201, { user: issue(res, u) }); return true;
  }
  return { handle, session, user, checkOrigin };
}
