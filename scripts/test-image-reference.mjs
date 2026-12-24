import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import sharp from 'sharp';
import { prepareReferenceEdit, restoreReferenceEdit, removeConnectedBackground, wantsTransparentBackground } from '../lib/image-edit.mjs';
import { initSettings } from '../lib/settings.mjs';
import * as provider from '../providers/openai.mjs';
import { initBatch, setBatchDir, startBatch, getBatchStatus } from '../lib/batch.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-reference-test-'));
const requests = [];
let responseMode = 'inline';
let app;
let mock;
let appLog = '';
const dataUrl = buffer => 'data:image/png;base64,' + buffer.toString('base64');
const bytes = item => Buffer.from(item.dataUrl.split(',')[1], 'base64');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function transparentImage(width, height, format = 'png') {
  const rgba = Buffer.alloc(width * height * 4);
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const offset = (y * width + x) * 4;
      rgba.set([240, 140, 50, x === 2 ? 63 : y === 2 ? 127 : 255], offset);
    }
  }
  // 轮廓内部的透明孔洞也必须保留。
  rgba[(Math.floor(height / 2) * width + Math.floor(width / 2)) * 4 + 3] = 0;
  const image = sharp(rgba, { raw: { width, height, channels: 4 } });
  return format === 'webp' ? image.webp({ lossless: true }).toBuffer() : image.png().toBuffer();
}

async function assertOriginalAlpha(item, reference, width, height) {
  assert.equal(item.width, width);
  assert.equal(item.height, height);
  assert.equal(item.mime, 'image/png');
  const original = await sharp(reference).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  const result = await sharp(bytes(item)).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  assert.deepEqual(result, original, 'all alpha values, including holes and antialiasing, remain identical');
  const metadata = await sharp(bytes(item)).metadata();
  assert.equal(metadata.width, width);
  assert.equal(metadata.height, height);
}

async function waitFor(fn, message) {
  const end = Date.now() + 20000;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await sleep(25);
  }
  throw new Error(message + '\n' + appLog);
}

try {
  // 通过实际上传入口验证 PNG/WebP 字节及大图尺寸，浏览器对象仅在本测试中替代。
  const browserGlobals = { FileReader: globalThis.FileReader, Image: globalThis.Image, createImageBitmap: globalThis.createImageBitmap };
  let bitmapCalls = 0;
  try {
    globalThis.createImageBitmap = async () => { bitmapCalls++; throw new Error('unexpected lossy upload path'); };
    globalThis.FileReader = class {
      readAsDataURL(blob) {
        blob.arrayBuffer().then(buffer => {
          this.result = 'data:' + blob.type + ';base64,' + Buffer.from(buffer).toString('base64');
          this.onload();
        }).catch(() => this.onerror());
      }
    };
    globalThis.Image = class {
      set src(value) {
        sharp(Buffer.from(value.split(',')[1], 'base64')).metadata().then(metadata => {
          this.naturalWidth = metadata.width;
          this.naturalHeight = metadata.height;
          this.onload();
        }).catch(() => this.onerror());
      }
    };
    const { state, addFiles } = await import('../public/js/create/state.js');
    const originalPng = await transparentImage(1601, 27);
    const originalWebp = await transparentImage(37, 25, 'webp');
    await addFiles('ref', [new Blob([originalPng], { type: 'image/png' }), new Blob([originalWebp], { type: 'image/webp' })]);
    assert.equal(state.refImages[0], dataUrl(originalPng));
    assert.equal(state.refImages[1], 'data:image/webp;base64,' + originalWebp.toString('base64'));
    assert.equal(state.refDims[0].width, 1601);
    assert.equal(bitmapCalls, 0, 'transparent-capable originals bypass canvas recompression');
    state.refImages.splice(0);
    state.refDims.splice(0);
  } finally {
    for (const [name, value] of Object.entries(browserGlobals)) {
      if (value === undefined) delete globalThis[name];
      else globalThis[name] = value;
    }
  }
  console.log('PASS: frontend upload retains original PNG/WebP bytes and dimensions above 1536px');

  const reference = await transparentImage(35, 67);
  const edit = await prepareReferenceEdit(dataUrl(reference), '64x96', { width: 35, height: 67 });
  const working = await sharp(edit.image).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  const mask = await sharp(edit.mask).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  for (let pixel = 0; pixel < mask.length; pixel++) {
    assert.equal(mask[pixel], working[pixel] === 0 ? 255 : 0, 'edit-mask alpha uses the OpenAI convention');
  }
  assert.equal(edit.content.height, 96);
  assert.ok(edit.content.left > 0, 'portrait keeps its proportions with side padding');
  const unexpectedResolution = await sharp({ create: { width: 128, height: 192, channels: 3, background: '#7030a0' } }).png().toBuffer();
  await assertOriginalAlpha(await restoreReferenceEdit({ dataUrl: dataUrl(unexpectedResolution) }, edit), reference, 35, 67);
  const blank = await sharp({ create: { width: 5, height: 7, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer();
  await assert.rejects(prepareReferenceEdit(dataUrl(blank), '64x96'), /完全透明/);
  const oldUpload = await prepareReferenceEdit(dataUrl(reference), '64x96', { width: 70, height: 134 });
  const restoredOldUpload = await restoreReferenceEdit({ dataUrl: dataUrl(unexpectedResolution) }, oldUpload);
  assert.equal(restoredOldUpload.width, 70, 'older compressed references retain their recorded original dimensions');
  assert.equal(restoredOldUpload.height, 134);
  assert.equal(wantsTransparentBackground('其他区域的背景色透明', ''), true);
  assert.equal(wantsTransparentBackground('keep the background opaque', ''), false);
  const flatBackground = await sharp({ create: { width: 32, height: 24, channels: 3, background: '#edf0f4' } })
    .composite([{ input: await sharp({ create: { width: 12, height: 10, channels: 4, background: '#7b31c8' } }).png().toBuffer(), left: 10, top: 7 }])
    .png().toBuffer();
  const transparentResult = await removeConnectedBackground(flatBackground);
  const transparentRaw = await sharp(transparentResult).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.equal(transparentRaw.data[3], 0, 'connected background becomes transparent');
  const centerOffset = (12 * transparentRaw.info.width + 16) * transparentRaw.info.channels;
  assert.equal(transparentRaw.data[centerOffset + 3], 255, 'foreground remains opaque');
  const opaqueReference = await sharp({ create: { width: 35, height: 27, channels: 3, background: '#edf0f4' } })
    .composite([{ input: await sharp({ create: { width: 12, height: 10, channels: 4, background: '#7b31c8' } }).png().toBuffer(), left: 10, top: 8 }])
    .png().toBuffer();
  const transparentEdit = await prepareReferenceEdit(dataUrl(opaqueReference), '64x64', { width: 35, height: 27 }, { transparentBackground: true });
  const transparentRestore = await restoreReferenceEdit({ dataUrl: dataUrl(opaqueReference) }, transparentEdit);
  const transparentMeta = await sharp(bytes(transparentRestore)).metadata();
  assert.equal(transparentMeta.hasAlpha, true, 'opaque model output still gets a real alpha channel');
  console.log('PASS: opaque model output falls back to alpha extraction without crashing');

  const generated = await sharp({ create: { width: 1254, height: 1254, channels: 3, background: '#7030a0' } }).png().toBuffer();
  mock = http.createServer(async (req, res) => {
    try {
      if (req.url === '/output.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(generated);
        return;
      }
      if (req.url === '/missing.png') { res.writeHead(404); res.end(); return; }
      assert.equal(req.headers.authorization, 'Bearer test-reference-key');
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      let captured;
      if (req.url === '/v1/images/edits') {
        const form = await new Request('http://localhost/', { method: 'POST', headers: req.headers, body }).formData();
        const images = form.getAll('image[]');
        const maskFile = form.get('mask');
        captured = { endpoint: 'edit', prompt: form.get('prompt'), n: form.get('n'), quality: form.get('quality'),
          size: form.get('size'), imageCount: images.length, mask: maskFile && Buffer.from(await maskFile.arrayBuffer()),
          image: Buffer.from(await images[0].arrayBuffer()) };
      } else {
        assert.equal(req.url, '/v1/images/generations');
        captured = { endpoint: 'generate', ...JSON.parse(body.toString('utf8')) };
      }
      requests.push(captured);
      const url = 'http://127.0.0.1:' + mock.address().port + (responseMode === 'download-error' ? '/missing.png' : '/output.png');
      const row = responseMode === 'inline' ? { b64_json: generated.toString('base64') } : { url };
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data: [row] }));
    } catch (error) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: error.message } }));
    }
  });
  mock.listen(0, '127.0.0.1');
  await once(mock, 'listening');
  await mkdir(path.join(root, 'data'));
  await writeFile(path.join(root, 'data/settings.json'), JSON.stringify({
    OPENAI_API_KEY: 'test-reference-key', OPENAI_IMAGE_MODEL: 'gpt-image-2.5-sunburst',
    OPENAI_BASE_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
  }));
  const testSession = 'reference-test-session';
  await writeFile(path.join(root, 'data/auth.json'), JSON.stringify({
    version: 1,
    users: [{ id: 'reference-test-user', username: 'tester', role: 'admin', salt: 'test', passwordHash: '', createdAt: Date.now() }],
    sessions: [{ hash: createHash('sha256').update(testSession).digest('hex'), userId: 'reference-test-user', expiresAt: Date.now() + 3600000 }],
  }));
  const reservation = http.createServer();
  reservation.listen(0, '127.0.0.1');
  await once(reservation, 'listening');
  const port = reservation.address().port;
  await new Promise(resolve => reservation.close(resolve));
  app = spawn(process.execPath, ['server.mjs'], {
    cwd: path.resolve('.'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(port), TATUM_ROOT: root, TATUM_NO_OPEN: '1' },
  });
  app.stdout.on('data', chunk => { appLog += chunk; });
  app.stderr.on('data', chunk => { appLog += chunk; });
  const base = 'http://127.0.0.1:' + port;
  const nativeAppFetch = globalThis.fetch;
  globalThis.fetch = (input, options = {}) => nativeAppFetch(input, { ...options, headers: { ...(options.headers || {}), Cookie: 'tatum_session=' + testSession, 'X-Tatum-Local': '1' } });
  await waitFor(async () => {
    if (app.exitCode !== null) throw new Error(appLog);
    try {
      const response = await fetch(base + '/api/config');
      if (!response.ok) { appLog += `\nCONFIG ${response.status}: ${await response.text()}`; }
      return response.ok;
    } catch (error) { appLog += `\nFETCH ${error.message}`; return false; }
  }, 'test app did not start');

  async function generate(params, kind = 'image2image') {
    const response = await fetch(base + '/api/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, params: { prompt: 'Repaint purple and gold', ratio: 'source', count: 1, refImages: [dataUrl(reference)], ...params } }) });
    assert.equal(response.status, 202, await response.clone().text());
    const { taskId } = await response.json();
    return waitFor(async () => {
      const task = await (await fetch(base + '/api/task/' + taskId)).json();
      return ['succeeded', 'failed'].includes(task.status) ? task : null;
    }, 'image task did not finish');
  }

  const transparentTask = await generate({ prompt: '重新设计内容，其他区域的背景色透明', refImages: [], ratio: '1:1' }, 'text2image');
  assert.equal(transparentTask.status, 'succeeded', transparentTask.error);
  assert.equal(requests.at(-1).background, 'transparent', 'transparent prompt requests a real transparent background');
  requests.length = 0;

  const first = await generate({ negativePrompt: 'no cropped frame', count: 3 });
  assert.equal(first.status, 'succeeded', first.error);
  assert.equal(first.items.length, 3);
  for (const item of first.items) await assertOriginalAlpha(item, reference, 35, 67);
  assert.equal(requests.length, 3, 'count produces separate n=1 requests');
  for (const request of requests) {
    assert.equal(request.n, '1');
    assert.equal(request.quality, 'high');
    assert.ok(request.mask);
    assert.match(request.prompt, /no cropped frame/);
    assert.match(request.prompt, /reference content rectangle/);
    const metadata = await sharp(request.image).metadata();
    const maskMetadata = await sharp(request.mask).metadata();
    assert.equal(metadata.width, maskMetadata.width);
    assert.equal(metadata.height, maskMetadata.height);
  }
  console.log('PASS: normal HTTP generation, all result slots, high quality, mask and negative prompt');

  const secondReference = await transparentImage(37, 25, 'webp');
  const thirdReference = await transparentImage(39, 63);
  const sources = [reference, secondReference, thirdReference];
  const perReference = await generate({ refImages: [dataUrl(reference), 'data:image/webp;base64,' + secondReference.toString('base64'), dataUrl(thirdReference)], perRef: true });
  assert.equal(perReference.status, 'succeeded', perReference.error);
  assert.equal(perReference.items.length, 3);
  for (let i = 0; i < sources.length; i++) {
    const metadata = await sharp(sources[i]).metadata();
    assert.equal(perReference.items[i].refIndex, i);
    await assertOriginalAlpha(perReference.items[i], sources[i], metadata.width, metadata.height);
  }
  const refine = await generate({ refImages: [first.items[0].dataUrl], refSizes: [{ width: 35, height: 67 }], count: 2 });
  assert.equal(refine.items.length, 2);
  for (const item of refine.items) await assertOriginalAlpha(item, reference, 35, 67);
  console.log('PASS: per-reference PNG/WebP masks, independent dimensions, and continued editing');

  const fusion = await generate({ refImages: [dataUrl(reference), dataUrl(thirdReference)], perRef: false });
  assert.equal(fusion.status, 'succeeded', fusion.error);
  assert.equal(requests.at(-1).imageCount, 2);
  assert.equal(requests.at(-1).mask, null, 'fusion has no single-reference alpha constraint');
  const custom = await generate({ ratio: 'custom', size: { width: 64, height: 96 } });
  assert.equal(custom.status, 'succeeded', custom.error);
  assert.equal(custom.items[0].width, 64);
  assert.equal(custom.items[0].height, 96);
  assert.equal(requests.at(-1).mask, null, 'custom canvas allows changes to its boundary');
  const opaque = await sharp({ create: { width: 31, height: 47, channels: 3, background: '#eeaa33' } }).jpeg().toBuffer();
  const opaqueTask = await generate({ refImages: ['data:image/jpeg;base64,' + opaque.toString('base64')] });
  assert.equal(opaqueTask.status, 'succeeded', opaqueTask.error);
  assert.equal(requests.at(-1).mask, null, 'fully opaque photos do not create an empty edit mask');
  assert.equal(opaqueTask.items[0].width, 31);
  const textOnly = await generate({ refImages: [], ratio: '1:1', count: 2, negativePrompt: 'no text' }, 'text2image');
  assert.equal(textOnly.items.length, 2);
  assert.equal(requests.at(-1).endpoint, 'generate');
  assert.match(requests.at(-1).prompt, /no text/);
  console.log('PASS: fusion, custom canvas, opaque JPEG and text-only generation');

  responseMode = 'url';
  const remote = await generate({});
  assert.equal(remote.status, 'succeeded', remote.error);
  await assertOriginalAlpha(remote.items[0], reference, 35, 67);
  responseMode = 'download-error';
  const downloadError = await generate({});
  assert.equal(downloadError.status, 'failed');
  assert.match(downloadError.error, /HTTP 404/);
  responseMode = 'inline';
  console.log('PASS: URL results preserve alpha and failed downloads report their HTTP status');

  const initialSettings = await (await fetch(base + '/api/settings')).json();
  assert.equal(initialSettings.openai.imageQuality, 'high', 'existing configurations default to high quality');
  for (const quality of ['auto', 'low', 'medium', 'high']) {
    const saved = await fetch(base + '/api/settings', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image: { provider: 'openai', quality } }),
    });
    assert.equal(saved.status, 200, await saved.clone().text());
    assert.equal((await saved.json()).openai.imageQuality, quality);
    const persisted = JSON.parse(await readFile(path.join(root, 'data/settings.json'), 'utf8'));
    assert.equal(persisted.OPENAI_IMAGE_QUALITY, quality);
    assert.equal(persisted.OPENAI_IMAGE_MODEL, 'gpt-image-2.5-sunburst');
    assert.equal(persisted.OPENAI_API_KEY, 'test-reference-key', 'quality updates preserve existing credentials');
    const edited = await generate({});
    assert.equal(edited.status, 'succeeded', edited.error);
    assert.equal(requests.at(-1).quality, quality, 'multipart editing uses the configured quality');
    await assertOriginalAlpha(edited.items[0], reference, 35, 67);
    const generatedWithQuality = await generate({ refImages: [], ratio: '1:1' }, 'text2image');
    assert.equal(generatedWithQuality.status, 'succeeded', generatedWithQuality.error);
    assert.equal(requests.at(-1).quality, quality, 'JSON generation uses the configured quality');
  }
  const beforeInvalidQuality = await readFile(path.join(root, 'data/settings.json'), 'utf8');
  const invalidQuality = await fetch(base + '/api/settings', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: { provider: 'openai', quality: 'ultra' } }),
  });
  assert.equal(invalidQuality.status, 400);
  assert.equal(await readFile(path.join(root, 'data/settings.json'), 'utf8'), beforeInvalidQuality);
  console.log('PASS: all four quality levels persist and reach editing/generation requests, with validation and credential retention');

  const settingsUi = await import('../public/js/create/state.js');
  const nativeFetch = globalThis.fetch;
  globalThis.fetch = (input, options) => nativeFetch(typeof input === 'string' && input.startsWith('/') ? base + input : input, options);
  try {
    await settingsUi.openSettings();
    assert.equal(settingsUi.state.settings.form.image.quality, 'high');
    settingsUi.state.settings.form.image.quality = 'medium';
    await settingsUi.applySettings();
    assert.equal(settingsUi.state.settings.open, false, 'successful settings save closes the dialog');
    await settingsUi.openSettings();
    assert.equal(settingsUi.state.settings.form.image.quality, 'medium', 'reopening the dialog reloads saved quality');
    settingsUi.state.settings.form.image.quality = 'high';
    await settingsUi.applySettings();
  } finally {
    globalThis.fetch = nativeFetch;
  }
  console.log('PASS: settings form loads, submits and reloads the selected quality');


  initSettings(root);
  initBatch(root, { getProvider: () => provider });
  const inputDir = path.join(root, 'input');
  const outputDir = path.join(root, 'output');
  await mkdir(inputDir);
  await mkdir(outputDir);
  await writeFile(path.join(inputDir, 'reference.png'), reference);
  setBatchDir('in', inputDir);
  setBatchDir('out', outputDir);
  startBatch({ prompt: 'Repaint purple and gold', negativePrompt: 'no cropped frame', concurrency: 1 });
  const batch = await waitFor(() => {
    const state = getBatchStatus();
    return state.status === 'done' ? state : null;
  }, 'batch did not finish');
  assert.equal(batch.failed, 0, JSON.stringify(batch.failedList));
  assert.equal(batch.done, 1);
  const batchBuffer = await readFile(path.join(outputDir, batch.recent[0].out));
  await assertOriginalAlpha({ dataUrl: dataUrl(batchBuffer), width: 35, height: 67, mime: 'image/png' }, reference, 35, 67);
  assert.ok(requests.at(-1).mask);
  console.log('PASS: batch processing writes an exact-size PNG with the original alpha');
  console.log('All reference image editing checks passed. No external image API was called.');
} finally {
  if (typeof nativeAppFetch === 'function') globalThis.fetch = nativeAppFetch;
  if (app && app.exitCode === null) { app.kill(); await once(app, 'close'); }
  if (mock) await new Promise(resolve => mock.close(resolve));
  const resolvedRoot = path.resolve(root);
  assert.ok(resolvedRoot.startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(resolvedRoot).startsWith('tatum-reference-test-'));
  await rm(resolvedRoot, { recursive: true, force: true });
}
