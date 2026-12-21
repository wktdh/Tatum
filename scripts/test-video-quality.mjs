import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { videoResolutionsForModel, normalizeVideoResolution } from '../public/js/video-models.js';
import { initSettings, getVideoResolution } from '../lib/settings.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-video-quality-test-'));
const requests = [];
let app;
let mock;
let log = '';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(fn, message) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) {
    const value = await fn();
    if (value) return value;
    await sleep(30);
  }
  throw new Error(message + '\n' + log);
}

try {
  assert.deepEqual(videoResolutionsForModel('doubao-seedance-2-0'), ['480p', '720p', '1080p', '4k']);
  assert.deepEqual(videoResolutionsForModel('doubao-seedance-2.0-aicc'), ['480p', '720p', '1080p', '4k']);
  for (const model of ['doubao-seedance-2-0-fast', 'doubao-seedance-2-0-mini', 'doubao-seedance-2.5-flash']) {
    assert.deepEqual(videoResolutionsForModel(model), ['480p', '720p']);
    assert.equal(normalizeVideoResolution('4k', model), '720p');
  }
  assert.deepEqual(videoResolutionsForModel('custom-video'), ['480p', '720p', '1080p']);
  console.log('PASS: shared model capability rules and unsupported-resolution fallback');

  mock = http.createServer(async (req, res) => {
    try {
      if (req.url === '/clip.mp4') {
        res.writeHead(200, { 'Content-Type': 'video/mp4' });
        res.end(Buffer.from('mock-video-for-request-verification'));
        return;
      }
      assert.equal(req.headers.authorization, 'Bearer test-video-key');
      res.setHeader('Content-Type', 'application/json');
      if (req.method === 'POST' && req.url === '/api/v3/contents/generations/tasks') {
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        requests.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        res.end(JSON.stringify({ id: 'video-' + requests.length }));
      } else {
        assert.match(req.url, /^\/api\/v3\/contents\/generations\/tasks\/video-\d+$/);
        res.end(JSON.stringify({ status: 'succeeded', content: { video_url: 'http://127.0.0.1:' + mock.address().port + '/clip.mp4' } }));
      }
    } catch (error) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  await mkdir(path.join(root, 'data'));
  const settingsFile = path.join(root, 'data/settings.json');
  const initialSettings = {
    ARK_API_KEY: 'test-video-key', ARK_VIDEO_MODEL: 'doubao-seedance-2-0',
    ARK_BASE_URL: 'http://127.0.0.1:' + mock.address().port + '/api/v3',
    OPENAI_API_KEY: 'test-image-key', OPENAI_IMAGE_MODEL: 'gpt-image-test', OPENAI_IMAGE_QUALITY: 'medium',
    SAVE_DIR: root,
  };
  await writeFile(settingsFile, JSON.stringify(initialSettings));
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  app = spawn(process.execPath, ['server.mjs'], {
    cwd: path.resolve('.'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), TATUM_ROOT: root, TATUM_NO_OPEN: '1' },
  });
  app.stdout.on('data', chunk => { log += chunk; });
  app.stderr.on('data', chunk => { log += chunk; });
  const base = 'http://127.0.0.1:' + port;
  const get = async route => (await fetch(base + route)).json();
  await waitFor(async () => {
    if (app.exitCode !== null) throw new Error(log);
    try { return (await fetch(base + '/api/config')).ok; } catch { return false; }
  }, 'test app failed to start');
  const save = video => fetch(base + '/api/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ video: { provider: 'ark', ...video } }),
  });
  assert.equal((await get('/api/settings')).ark.videoResolution, '720p');
  for (const resolution of ['480p', '720p', '1080p', '4k']) {
    const response = await save({ resolution });
    assert.equal(response.status, 200, await response.clone().text());
    assert.equal((await response.json()).ark.videoResolution, resolution);
    assert.equal((await get('/api/config')).video.defaultResolution, resolution);
    const persisted = JSON.parse(await readFile(settingsFile, 'utf8'));
    assert.equal(persisted.ARK_VIDEO_RESOLUTION, resolution);
    for (const name of ['ARK_API_KEY', 'ARK_VIDEO_MODEL', 'OPENAI_API_KEY', 'OPENAI_IMAGE_QUALITY', 'SAVE_DIR']) {
      assert.equal(persisted[name], initialSettings[name], 'video quality preserves ' + name);
    }
  }
  console.log('PASS: video settings persist all supported resolutions and preserve existing configuration');

  const ui = await import('../public/js/create/state.js');
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? base + input : input, options);
  try {
    await ui.loadConfig();
    assert.equal(ui.state.resolution, '4k', 'first configuration load applies the saved default');
    await ui.openSettings();
    assert.equal(ui.state.settings.form.video.resolution, '4k');
    ui.state.resolution = '480p';
    ui.state.settings.form.image.quality = 'high';
    await ui.applySettings();
    assert.equal(ui.state.resolution, '480p', 'saving other settings preserves per-task resolution');
    await ui.openSettings();
    ui.state.settings.form.video.resolution = '1080p';
    await ui.applySettings();
    assert.equal(ui.state.resolution, '1080p', 'saving a new default updates the generation page');
    await ui.openSettings();
    assert.equal(ui.state.settings.form.video.resolution, '1080p');
    ui.closeSettings();
  } finally {
    globalThis.fetch = nativeFetch;
  }
  console.log('PASS: settings form reload, default synchronization, and per-task selection retention');

  async function generate(kind, params = {}) {
    const response = await fetch(base + '/api/generate', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, params: { prompt: 'Slow camera movement', duration: 5, ...params } }),
    });
    assert.equal(response.status, 202);
    const { taskId } = await response.json();
    const task = await waitFor(async () => {
      const result = await get('/api/task/' + taskId);
      return ['succeeded', 'failed'].includes(result.status) ? result : null;
    }, 'video task did not finish');
    assert.equal(task.status, 'succeeded', task.error);
    return task;
  }
  await generate('text2video');
  assert.equal(requests.at(-1).resolution, '1080p');
  assert.ok(!('quality' in requests.at(-1)), 'video uses its actual resolution parameter');
  await save({ resolution: '480p' });
  const firstFrame = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  await generate('image2video', { firstFrame });
  assert.equal(requests.at(-1).resolution, '480p');
  assert.equal(requests.at(-1).content.find(item => item.type === 'image_url').image_url.url, firstFrame);
  await generate('text2video', { resolution: '720p' });
  assert.equal(requests.at(-1).resolution, '720p', 'an explicit task resolution overrides the saved default');
  console.log('PASS: text-to-video and image-to-video requests use the saved or explicitly selected resolution');

  await save({ resolution: '4k' });
  assert.equal((await save({ model: 'doubao-seedance-2-0-fast' })).status, 200);
  assert.equal((await get('/api/settings')).ark.videoResolution, '720p');
  assert.deepEqual((await get('/api/config')).video.resolutions, ['480p', '720p']);
  const snapshot = await readFile(settingsFile, 'utf8');
  for (const resolution of ['4k', 'ultra', '1080p']) {
    assert.equal((await save({ resolution })).status, 400);
    assert.equal(await readFile(settingsFile, 'utf8'), snapshot, 'invalid values never modify settings');
  }
  initSettings(root);
  assert.equal(getVideoResolution(), '720p', 'the effective default survives settings reload');
  console.log('PASS: model switch fallback, unsupported-resolution validation and settings reload');
  console.log('All video quality checks passed. Only a local mock video API was called.');
} finally {
  if (app && app.exitCode === null) { app.kill(); await once(app, 'close'); }
  if (mock) await new Promise(resolve => mock.close(resolve));
  const resolvedRoot = path.resolve(root);
  assert.ok(resolvedRoot.startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(resolvedRoot).startsWith('tatum-video-quality-test-'));
  await rm(resolvedRoot, { recursive: true, force: true });
}
