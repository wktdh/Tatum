// 素材库标签与搜索 HTTP 集成测试：隔离 TATUM_ROOT + 真实启动 server.mjs
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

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

const makePng = (color) =>
  sharp({ create: { width: 36, height: 28, channels: 3, background: color } }).png().toBuffer();

const pngRed = await makePng({ r: 210, g: 60, b: 60 });
const pngBlue = await makePng({ r: 60, g: 90, b: 210 });
const pngGreen = await makePng({ r: 60, g: 160, b: 80 });

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-library-http-'));
const port = await freePort();
const base = `http://127.0.0.1:${port}`;
let child = null;
let logs = '';
let cookieHeader = '';

function startServer() {
  logs = '';
  child = spawn(process.execPath, ['server.mjs'], {
    cwd: REPO,
    env: { ...process.env, TATUM_ROOT: root, PORT: String(port), TATUM_NO_OPEN: '1' },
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

async function req(method, p, { body, headers = {}, cookie = cookieHeader, local = true } = {}) {
  const h = { ...headers };
  if (local) h['X-Tatum-Local'] = '1';
  if (cookie) h.Cookie = cookie;
  let payload = body;
  if (body !== undefined && !Buffer.isBuffer(body) && typeof body !== 'string') {
    h['Content-Type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  const res = await fetch(base + p, { method, headers: h, body: payload });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: res.status, data };
}

async function upload(name, buffer, opts = {}) {
  return req('POST', '/api/library/items', {
    body: buffer,
    headers: {
      'X-Tatum-Filename': encodeURIComponent(name),
      'X-Tatum-Filetype': 'image/png',
      ...(opts.headers || {}),
    },
    ...opts,
  });
}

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

  /* ---------- 1. 上传：默认 tags=[]，缺校验头/未登录被拒绝 ---------- */
  const upRed = await upload('红色海报.png', pngRed);
  assert.equal(upRed.status, 201, JSON.stringify(upRed.data));
  const red = upRed.data.item;
  assert.equal(red.name, '红色海报.png');
  assert.deepEqual(red.tags, []);
  const upBlue = await upload('蓝色风景.png', pngBlue);
  assert.equal(upBlue.status, 201);
  const blue = upBlue.data.item;
  assert.deepEqual(blue.tags, []);

  const noLocal = await upload('无头.png', pngRed, { local: false });
  assert.equal(noLocal.status, 403);
  const noAuth = await req('GET', '/api/library/items', { cookie: '' });
  assert.equal(noAuth.status, 401);
  const noLocalList = await req('GET', '/api/library/items', { local: false });
  assert.equal(noLocalList.status, 403);
  console.log('ok 上传返回 tags=[]；缺少校验头 403、未登录 401');

  /* ---------- 2. PATCH：标签清洗、仅改名/仅改标签与校验错误 ---------- */
  let patch = await req('PATCH', `/api/library/items/${red.id}`, { body: { tags: ['  海报 ', '#猫', '猫'] } });
  assert.equal(patch.status, 200, JSON.stringify(patch.data));
  assert.deepEqual(patch.data.item.tags, ['海报', '猫']);
  assert.equal(patch.data.item.name, '红色海报.png', '仅改标签时名称不变');

  patch = await req('PATCH', `/api/library/items/${blue.id}`, { body: { name: '蓝色风景-v2', tags: ['风景', 'Poster'] } });
  assert.equal(patch.status, 200, JSON.stringify(patch.data));
  assert.equal(patch.data.item.name, '蓝色风景-v2.png');
  assert.deepEqual(patch.data.item.tags, ['风景', 'Poster']);

  patch = await req('PATCH', `/api/library/items/${red.id}`, { body: { name: '红色海报封面' } });
  assert.equal(patch.status, 200);
  assert.equal(patch.data.item.name, '红色海报封面.png');
  assert.deepEqual(patch.data.item.tags, ['海报', '猫'], '仅改名时保留标签');

  assert.equal((await req('PATCH', `/api/library/items/${red.id}`, { body: { tags: 'x' } })).status, 400);
  const tooMany = await req('PATCH', `/api/library/items/${red.id}`, {
    body: { tags: Array.from({ length: 13 }, (_, i) => `标签${i}`) },
  });
  assert.equal(tooMany.status, 400);
  assert.match(tooMany.data.error, /最多 12 个标签/);
  const tooLong = await req('PATCH', `/api/library/items/${red.id}`, { body: { tags: ['字'.repeat(21)] } });
  assert.equal(tooLong.status, 400);
  assert.match(tooLong.data.error, /最多 20 个字符/);
  assert.equal((await req('PATCH', `/api/library/items/${red.id}`, { body: {} })).status, 400);
  assert.equal((await req('PATCH', '/api/library/items/00000000-0000-4000-8000-000000000000', { body: { tags: ['x'] } })).status, 404);
  assert.equal((await req('PATCH', `/api/library/items/${red.id}`, { body: { tags: ['x'] }, local: false })).status, 403);

  const diskMeta = JSON.parse(await readFile(path.join(root, 'data', 'library', 'meta', `${red.id}.json`), 'utf8'));
  assert.deepEqual(diskMeta.tags, ['海报', '猫'], '校验失败的请求不应改坏已落盘标签');
  console.log('ok PATCH 标签/名称持久化、校验上限与 400/404/403 错误');

  /* ---------- 3. GET 列表：搜索、标签精确筛选与分面 ---------- */
  let list = await req('GET', '/api/library/items');
  assert.equal(list.status, 200);
  assert.equal(list.data.items.length, 2);
  assert.deepEqual(Object.fromEntries(list.data.tags.map((t) => [t.name, t.count])), {
    Poster: 1,
    海报: 1,
    猫: 1,
    风景: 1,
  });

  const idsOf = (res) => res.data.items.map((it) => it.id).sort();
  assert.deepEqual(idsOf(await req('GET', '/api/library/items?q=' + encodeURIComponent('猫'))), [red.id], '仅标签命中');
  assert.deepEqual(idsOf(await req('GET', '/api/library/items?q=' + encodeURIComponent('#poster'))), [blue.id], '# 前缀只匹配标签');
  assert.deepEqual(
    idsOf(await req('GET', '/api/library/items?q=' + encodeURIComponent('封面 海报'))),
    [red.id],
    '名称 + 标签多词命中'
  );
  assert.deepEqual(
    idsOf(await req('GET', '/api/library/items?q=' + encodeURIComponent('封面 冷色'))),
    [],
    '多词需全部命中'
  );
  assert.deepEqual(idsOf(await req('GET', '/api/library/items?tag=' + encodeURIComponent('海报'))), [red.id]);
  assert.deepEqual(idsOf(await req('GET', '/api/library/items?tag=poster')), [blue.id], '标签精确筛选忽略大小写');
  assert.deepEqual(idsOf(await req('GET', '/api/library/items?kind=image')), [red.id, blue.id].sort());
  const videoList = await req('GET', '/api/library/items?kind=video');
  assert.equal(videoList.data.items.length, 0);
  assert.deepEqual(videoList.data.tags, [], '视频分类下没有标签分面');
  const noHit = await req('GET', '/api/library/items?q=' + encodeURIComponent('不存在'));
  assert.equal(noHit.data.items.length, 0);
  assert.equal(noHit.data.tags.length, 4, '搜索无结果不影响分面');
  console.log('ok GET 列表支持名称/标签搜索、# 前缀、多词、tag 精确筛选与分面');

  /* ---------- 3.5 生成参数：单条读取、PATCH 写入/清除、提示词反查与参数分面 ---------- */
  let single = await req('GET', `/api/library/items/${red.id}`);
  assert.equal(single.status, 200, JSON.stringify(single.data));
  assert.equal(single.data.item.id, red.id);
  assert.equal(single.data.item.params, null);
  assert.equal((await req('GET', '/api/library/items/00000000-0000-4000-8000-000000000000')).status, 404);
  assert.equal((await req('GET', `/api/library/items/${red.id}`, { local: false })).status, 403);
  assert.equal((await req('GET', `/api/library/items/${red.id}`, { cookie: '' })).status, 401);

  const redParams = {
    source: 'create',
    mode: 'text2image',
    prompt: '一只猫在窗台晒太阳',
    negativePrompt: '模糊',
    style: 'watercolor',
    skill: 'gpt-images',
    skillStyle: '统一暖色',
    ratio: 'custom',
    size: { width: 800, height: 600 },
    count: 2,
    seed: '42',
    strength: 0.5,
    quality: 'high',
    template: { id: 'tpl-x', name: '窗台模板', version: 2 },
    templateValues: { scene: '窗台' },
    refImages: ['data:image/png;base64,AAAA'],
    unknownField: 'ignored',
  };
  let patched = await req('PATCH', `/api/library/items/${red.id}`, { body: { params: redParams } });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));
  assert.equal(patched.data.item.params.version, 1);
  assert.equal(patched.data.item.params.prompt, '一只猫在窗台晒太阳');
  assert.equal(patched.data.item.params.style, 'watercolor');
  assert.deepEqual(patched.data.item.params.size, { width: 800, height: 600 });
  assert.deepEqual(patched.data.item.params.template, { id: 'tpl-x', name: '窗台模板', version: 2 });
  assert.deepEqual(patched.data.item.params.templateValues, { scene: '窗台' });
  assert.equal(patched.data.item.params.refImages, undefined, '大字段不落盘');
  assert.equal(patched.data.item.params.unknownField, undefined);
  assert.equal(patched.data.item.name, '红色海报封面.png', '仅改参数不改名称');
  assert.deepEqual(patched.data.item.tags, ['海报', '猫'], '仅改参数保留标签');

  patched = await req('PATCH', `/api/library/items/${blue.id}`, {
    body: {
      params: { mode: 'image2image', prompt: '蓝色夜景', style: 'anime', template: { id: 'tpl-x', name: '窗台模板', version: 1 } },
    },
  });
  assert.equal(patched.status, 200, JSON.stringify(patched.data));
  assert.equal(patched.data.item.params.mode, 'image2image');
  assert.deepEqual(patched.data.item.tags, ['风景', 'Poster'], '仅改参数保留原标签');

  // 仅改名称/标签时保留参数；校验失败不破坏已保存参数
  patched = await req('PATCH', `/api/library/items/${red.id}`, { body: { name: '红色海报封面' } });
  assert.equal(patched.data.item.params.prompt, '一只猫在窗台晒太阳');
  const badParams = await req('PATCH', `/api/library/items/${red.id}`, { body: { params: '不是对象' } });
  assert.equal(badParams.status, 400);
  assert.match(badParams.data.error, /生成参数格式错误/);
  const emptyPatch = await req('PATCH', `/api/library/items/${red.id}`, { body: {} });
  assert.equal(emptyPatch.status, 400);
  assert.match(emptyPatch.data.error, /请提供要修改的名称、标签或生成参数/);
  const diskAfterBad = JSON.parse(await readFile(path.join(root, 'data', 'library', 'meta', `${red.id}.json`), 'utf8'));
  assert.equal(diskAfterBad.params.prompt, '一只猫在窗台晒太阳', '校验失败不落盘');
  assert.equal(diskAfterBad.params.refImages, undefined, '落盘元数据不含参考图字段');

  // params: null 清除后再写回（供后续搜索/分面与 v1 验证）
  const cleared = await req('PATCH', `/api/library/items/${red.id}`, { body: { params: null } });
  assert.equal(cleared.status, 200, JSON.stringify(cleared.data));
  assert.equal(cleared.data.item.params, null);
  assert.deepEqual(cleared.data.item.tags, ['海报', '猫']);
  single = await req('GET', `/api/library/items/${red.id}`);
  assert.equal(single.data.item.params, null, '清除后的 params 持久化');
  patched = await req('PATCH', `/api/library/items/${red.id}`, { body: { params: redParams } });
  assert.equal(patched.status, 200);

  // 参数反查（q 命中提示词/负向词/模板与字段值）与参数精确筛选
  const listBy = async (query) => {
    const res = await req('GET', `/api/library/items${query}`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    return res;
  };
  assert.deepEqual(idsOf(await listBy('?q=' + encodeURIComponent('晒太阳'))), [red.id]);
  assert.deepEqual(idsOf(await listBy('?q=' + encodeURIComponent('猫 晒太阳'))), [red.id], '标签 + 提示词多词命中');
  assert.deepEqual(idsOf(await listBy('?q=' + encodeURIComponent('#晒太阳'))), [], '# 前缀不匹配参数');
  assert.deepEqual(idsOf(await listBy('?q=' + encodeURIComponent('窗台'))), [red.id, blue.id].sort(), '模板名与字段值也可命中');
  assert.deepEqual(idsOf(await listBy('?q=' + encodeURIComponent('夜景'))), [blue.id], '提示词反查');
  assert.deepEqual(idsOf(await listBy('?mode=text2image')), [red.id]);
  assert.deepEqual(idsOf(await listBy('?mode=image2image')), [blue.id]);
  assert.deepEqual(idsOf(await listBy('?style=watercolor')), [red.id]);
  assert.deepEqual(idsOf(await listBy('?template=tpl-x')), [red.id, blue.id].sort());
  assert.deepEqual(idsOf(await listBy('?hasParams=1')), [red.id, blue.id].sort());
  assert.deepEqual(idsOf(await listBy('?mode=image2image&q=' + encodeURIComponent('夜景'))), [blue.id]);
  assert.deepEqual(idsOf(await listBy('?mode=image2image&tag=' + encodeURIComponent('海报'))), [], '参数与标签交集为空');
  const facetRes = await listBy('?q=' + encodeURIComponent('不存在'));
  assert.equal(facetRes.data.items.length, 0);
  assert.equal(facetRes.data.paramFacets.withParams, 2, '筛选无结果不影响参数分面');
  assert.deepEqual(Object.fromEntries(facetRes.data.paramFacets.modes.map((m) => [m.value, m.count])), {
    text2image: 1,
    image2image: 1,
  });
  assert.deepEqual(Object.fromEntries(facetRes.data.paramFacets.styles.map((s) => [s.value, s.count])), {
    watercolor: 1,
    anime: 1,
  });
  assert.deepEqual(
    facetRes.data.paramFacets.templates.map((t) => [t.id, t.name, t.count]),
    [['tpl-x', '窗台模板', 2]]
  );
  console.log('ok GET 单条素材、PATCH 生成参数/清除、提示词反查、参数筛选与 paramFacets');

  /* ---------- 4. 对外 API v1：tags 字段、tag 过滤与分面 ---------- */
  const tokenRes = await req('POST', '/api/tokens', { body: { name: 'library-tags', scopes: ['library:read', 'library:write'] } });
  assert.equal(tokenRes.status, 201, JSON.stringify(tokenRes.data));
  const token = tokenRes.data.token;
  const v1 = (method, p, opts = {}) => req(method, `/api/v1${p}`, { ...opts, headers: { Authorization: `Bearer ${token}`, ...(opts.headers || {}) } });

  let v1List = await v1('GET', '/library/items?tag=' + encodeURIComponent('海报'));
  assert.equal(v1List.status, 200, JSON.stringify(v1List.data));
  assert.equal(v1List.data.items.length, 1);
  assert.equal(v1List.data.items[0].id, red.id);
  assert.deepEqual(v1List.data.items[0].tags, ['海报', '猫']);
  assert.equal(v1List.data.items[0].params.prompt, '一只猫在窗台晒太阳', 'v1 条目返回生成参数');
  assert.equal(Array.isArray(v1List.data.tags), true);
  assert.equal(v1List.data.tags.length, 4);
  assert.equal(v1List.data.paramFacets.withParams, 2);
  assert.deepEqual(idsOf(await v1('GET', '/library/items?mode=image2image')), [blue.id]);
  assert.deepEqual(idsOf(await v1('GET', '/library/items?q=' + encodeURIComponent('夜景'))), [blue.id]);
  assert.deepEqual(idsOf(await v1('GET', '/library/items?hasParams=1')), [red.id, blue.id].sort());

  const v1Upload = await v1('POST', '/library/items?name=' + encodeURIComponent('绿色.png'), {
    body: pngGreen,
    headers: { 'X-Tatum-Filetype': 'image/png' },
  });
  assert.equal(v1Upload.status, 201, JSON.stringify(v1Upload.data));
  assert.deepEqual(v1Upload.data.item.tags, []);
  assert.equal(v1Upload.data.item.params, null, 'v1 上传素材默认无生成参数');
  v1List = await v1('GET', '/library/items?q=' + encodeURIComponent('绿色'));
  assert.equal(v1List.data.total, 1);
  assert.equal(v1List.data.items[0].name, '绿色.png');

  assert.equal((await req('GET', '/api/v1/library/items')).status, 401);
  console.log('ok /api/v1 素材条目包含 tags、支持 tag 搜索并返回分面');

  console.log('\n素材库标签与搜索 HTTP 集成测试全部通过');
} catch (err) {
  console.error('测试失败：', err?.stack || err);
  console.error('服务日志：\n' + logs.slice(-1500));
  process.exitCode = 1;
} finally {
  await stopServer();
  await rm(root, { recursive: true, force: true });
}
