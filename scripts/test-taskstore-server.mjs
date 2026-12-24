import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import sharp from 'sharp';
import { TASK_RECOVERED_ERROR } from '../lib/taskstore.mjs';

const REPO = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

async function waitFor(fn, label, timeout = 8000) {
  const end = Date.now() + timeout;
  let lastErr;
  while (Date.now() < end) {
    try {
      const value = await fn();
      if (value) return value;
    } catch (err) {
      lastErr = err;
    }
    await sleep(100);
  }
  throw new Error(`等待超时：${label}${lastErr ? ' / ' + lastErr.message : ''}`);
}

const png = await sharp({
  create: { width: 64, height: 64, channels: 3, background: { r: 200, g: 100, b: 50 } },
})
  .png()
  .toBuffer();

let upstreamDelay = 0;
const upstreamHits = [];
const upstream = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  upstreamHits.push({ url: req.url, body: Buffer.concat(chunks).toString('utf8') });
  if (upstreamDelay) await sleep(upstreamDelay);
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ created: Math.floor(Date.now() / 1000), data: [{ b64_json: png.toString('base64') }] }));
});
await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
const upstreamPort = upstream.address().port;

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-task-persist-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
const indexFile = path.join(root, 'data', 'tasks', 'index.json');
let child = null;
let logs = '';
let cookieHeader = '';

function startServer() {
  logs = '';
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: REPO,
    env: {
      ...process.env,
      TATUM_ROOT: root,
      PORT: String(port),
      TATUM_NO_OPEN: '1',
      IMAGE_PROVIDER: 'openai',
      OPENAI_API_KEY: 'sk-test-key',
      OPENAI_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
      OPENAI_IMAGE_MODEL: 'gpt-image-1',
      OPENAI_IMAGE_QUALITY: 'high',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => (logs += d));
  child.stderr.on('data', (d) => (logs += d));
}

async function stopServer() {
  if (!child) return;
  const c = child;
  child = null;
  await new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    c.once('exit', finish);
    c.kill();
    setTimeout(() => {
      try {
        c.kill('SIGKILL');
      } catch {}
      finish();
    }, 2500);
  });
}

async function waitServer() {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    try {
      const res = await fetch(`${base}/api/auth/me`);
      if (res.status === 200) return await res.json();
    } catch {}
    await sleep(120);
  }
  throw new Error('服务未就绪：\n' + logs);
}

async function api(method, p, body, { local = true, auth = true } = {}) {
  const headers = {};
  if (local) headers['X-Tatum-Local'] = '1';
  if (auth) headers.Cookie = cookieHeader;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + p, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  let data = null;
  try {
    data = await res.json();
  } catch {}
  return { status: res.status, data };
}

async function pollTask(id, pred, timeout = 15000) {
  const end = Date.now() + timeout;
  let last = null;
  while (Date.now() < end) {
    const r = await api('GET', `/api/task/${id}`);
    last = r.data;
    if (r.status === 200 && (!pred || pred(r.data))) return r.data;
    await sleep(120);
  }
  throw new Error('任务轮询超时：' + JSON.stringify(last) + '\n' + logs);
}

const readIndex = async () => JSON.parse(await readFile(indexFile, 'utf8'));

try {
  startServer();
  let me = await waitServer();
  assert.equal(me.requiresSetup, true);
  const setupCode = (await readFile(path.join(root, 'data', 'auth-setup-code.txt'), 'utf8')).trim();
  const setupRes = await fetch(`${base}/api/auth/setup`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Tatum-Local': '1' },
    body: JSON.stringify({ username: 'admin', password: 'secret123', setupCode }),
  });
  assert.equal(setupRes.status, 201);
  const setCookies = setupRes.headers.getSetCookie?.() || [setupRes.headers.get('set-cookie')];
  cookieHeader = setCookies.filter(Boolean).map((c) => c.split(';')[0]).join('; ');
  assert.match(cookieHeader, /^tatum_session=/);
  console.log('ok 初始化管理员并登录');

  // ---------- 1. 成功任务：内存返回、索引落盘、结果文件 ----------
  const gen = await api('POST', '/api/generate', {
    kind: 'text2image',
    params: { prompt: '一只橘猫', negativePrompt: '水印', ratio: '1:1', count: 1, strength: 0.6 },
  });
  assert.equal(gen.status, 202, JSON.stringify(gen.data));
  const taskId = gen.data.taskId;
  const done = await pollTask(taskId, (t) => t.status === 'succeeded');
  assert.equal(done.items.length, 1);
  assert.match(done.items[0].dataUrl, /^data:image\/png;base64,/);
  assert.equal(done.resolved.prompt, '一只橘猫');
  assert.equal(done.resolved.ratio, '1:1');
  assert.equal(done.resolved.strength, 0.6);
  assert.equal(done.kind, 'text2image');

  await waitFor(async () => {
    const idx = await readIndex();
    return idx.tasks.find((t) => t.id === taskId && t.status === 'succeeded' && t.items.length === 1);
  }, '索引写入 succeeded');
  const idx1 = await readIndex();
  const meta1 = idx1.tasks.find((t) => t.id === taskId);
  assert.equal(meta1.kind, 'text2image');
  assert.equal(meta1.items[0].file, '0.json');
  assert.equal(meta1.items[0].width, 1024);
  assert.equal(meta1.items[0].mime, 'image/png');
  assert.equal(meta1.resolved.prompt, '一只橘猫');
  assert.ok(meta1.startedAt > 0 && meta1.finishedAt >= meta1.startedAt);
  const rawIndex = await readFile(indexFile, 'utf8');
  assert.equal(rawIndex.includes('base64'), false, '索引不应包含 dataUrl');
  assert.equal(rawIndex.includes('refImages'), false);
  const resultFile = path.join(root, 'data', 'tasks', 'results', taskId, '0.json');
  const savedItem = JSON.parse(await readFile(resultFile, 'utf8'));
  assert.equal(savedItem.dataUrl, done.items[0].dataUrl);
  assert.equal(savedItem.width, 1024);
  console.log('ok 成功任务写入索引与结果文件（索引无 dataUrl）');

  // ---------- 2. /api/tasks 列表与访问限制 ----------
  const list = await api('GET', '/api/tasks?limit=5');
  assert.equal(list.status, 200);
  assert.equal(list.data.tasks.length, 1);
  assert.equal(list.data.tasks[0].id, taskId);
  assert.equal(list.data.tasks[0].status, 'succeeded');
  assert.equal(list.data.tasks[0].itemCount, 1);
  assert.equal(list.data.tasks[0].resolved.prompt, '一只橘猫');
  assert.equal(list.data.tasks[0].items.length, 1);
  assert.equal('dataUrl' in list.data.tasks[0].items[0], false);
  assert.equal((await api('GET', '/api/tasks', undefined, { local: false })).status, 403);
  assert.equal((await api('GET', '/api/tasks', undefined, { auth: false })).status, 401);
  const unknown = await api('GET', '/api/task/00000000-0000-4000-8000-000000000000');
  assert.equal(unknown.status, 404);
  console.log('ok /api/tasks 列表、鉴权与未知任务 404');

  // ---------- 3. 重启后查询：已完成任务来自磁盘，会话与结果保留 ----------
  await stopServer();
  startServer();
  await waitServer();
  const meAfter = await api('GET', '/api/auth/me');
  assert.ok(meAfter.data.user && meAfter.data.user.username === 'admin', '重启后会话应保留');
  const afterRestart = await api('GET', `/api/task/${taskId}`);
  assert.equal(afterRestart.status, 200, JSON.stringify(afterRestart.data));
  assert.equal(afterRestart.data.status, 'succeeded');
  assert.equal(afterRestart.data.items.length, 1);
  assert.equal(afterRestart.data.items[0].dataUrl, done.items[0].dataUrl);
  assert.equal(afterRestart.data.resolved.prompt, '一只橘猫');
  assert.equal(afterRestart.data.resolved.strength, 0.6);
  const list2 = await api('GET', '/api/tasks');
  assert.equal(list2.data.tasks.length, 1);
  assert.equal(list2.data.tasks[0].id, taskId);
  console.log('ok 重启后 /api/task/:id 回退磁盘读回完整结果');

  // ---------- 4. 进行中任务遇重启 -> failed + 明确错误 ----------
  upstreamDelay = 1800;
  const gen2 = await api('POST', '/api/generate', {
    kind: 'text2image',
    params: { prompt: '重启前进行中', ratio: '1:1', count: 1 },
  });
  assert.equal(gen2.status, 202, JSON.stringify(gen2.data));
  const runningId = gen2.data.taskId;
  const running = await pollTask(runningId, (t) => t.status === 'running');
  assert.ok(running);
  await waitFor(async () => {
    const idx = await readIndex();
    return idx.tasks.find((t) => t.id === runningId && t.status === 'running');
  }, '索引写入 running');
  await stopServer();
  upstreamDelay = 0;
  startServer();
  await waitServer();
  const recovered = await api('GET', `/api/task/${runningId}`);
  assert.equal(recovered.status, 200, JSON.stringify(recovered.data));
  assert.equal(recovered.data.status, 'failed');
  assert.equal(recovered.data.stage, '任务已中断');
  assert.equal(recovered.data.error, TASK_RECOVERED_ERROR);
  assert.deepEqual(recovered.data.items, []);
  assert.equal(recovered.data.resolved.prompt, '重启前进行中');
  const idx3 = await readIndex();
  assert.equal(idx3.tasks.find((t) => t.id === runningId).status, 'failed');
  const list3 = await api('GET', '/api/tasks?limit=10');
  assert.equal(list3.data.tasks.length, 2);
  assert.equal(list3.data.tasks[0].id, runningId, '最近任务按创建时间倒序');
  assert.equal(list3.data.tasks[0].status, 'failed');
  assert.equal(list3.data.tasks[0].error, TASK_RECOVERED_ERROR);
  // 已完成任务仍可读
  const still = await api('GET', `/api/task/${taskId}`);
  assert.equal(still.data.status, 'succeeded');
  assert.equal(still.data.items[0].dataUrl, done.items[0].dataUrl);
  console.log('ok 重启后运行中任务标记为中断，已完成任务仍可查询');

  // 上游确实收到了生成请求（确认真实走 provider 链路）
  assert.ok(upstreamHits.some((h) => h.url === '/v1/images/generations'));
  console.log('task persistence E2E passed');
} catch (err) {
  console.error('TEST FAILED:', err?.stack || err);
  console.error('--- server logs ---\n' + logs);
  process.exitCode = 1;
} finally {
  await stopServer();
  await new Promise((resolve) => upstream.close(() => resolve()));
  await rm(root, { recursive: true, force: true });
}
