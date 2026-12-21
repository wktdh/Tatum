import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import { createVideoEditor, videoBinaries } from '../lib/video.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-video-test-'));
const editor = createVideoEditor(root), { ffmpeg } = videoBinaries();
function run(args) {
  return new Promise((resolve, reject) => {
    const p = spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-y', ...args], { windowsHide: true });
    let err = ''; p.stderr.on('data', b => err += b); p.on('error', reject);
    p.on('close', code => code ? reject(new Error(err)) : resolve());
  });
}
async function waitJob(id) {
  const end = Date.now() + 120000;
  while (Date.now() < end) {
    const j = editor.view(id);
    if (['error', 'done', 'cancelled'].includes(j.status)) return j;
    await new Promise(r => setTimeout(r, 80));
  }
  throw new Error('Export timeout');
}
let server;
try {
  assert.equal(editor.capabilities().available, true);
  const landscape = path.join(root, 'landscape.mp4'), portrait = path.join(root, 'portrait.mp4'), music = path.join(root, 'music.wav');
  await run(['-f', 'lavfi', '-i', 'testsrc2=size=320x180:rate=30:duration=3', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', landscape]);
  await run(['-f', 'lavfi', '-i', 'color=c=blue:size=180x320:rate=30:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', portrait]);
  await run(['-f', 'lavfi', '-i', 'sine=frequency=220:duration=0.4', music]);
  const a = await editor.upload(Readable.from(await readFile(landscape)), '横屏.mp4');
  const b = await editor.upload(Readable.from(await readFile(portrait)), '竖屏无声.mp4');
  const m = await editor.upload(Readable.from(await readFile(music)), '配乐.wav');
  assert.equal(b.audio, false);
  const params = { clips: [{ id: a.id, start: 0.5, end: 2.5, speed: 2, volume: 0.2, rotate: 90, flip: true }, { id: b.id, end: 1, speed: 0.5 }], ratio: '1:1', fit: 'crop', resolution: 240, bgm: m.id, musicVolume: .25, texts: [{ text: '你好 Tatum & <测试>\n第二行', start: 0, end: 2, position: 'bottom', size: 36 }] };
  const job = await editor.start(params);
  const result = await waitJob(job.id);
  assert.equal(result.status, 'done', result.error);
  assert.equal(result.result.width, 240);
  assert.equal(result.result.height, 240);
  assert.equal(result.result.audio, true);
  assert.ok(Math.abs(result.result.duration - 3) < .15, `duration ${result.result.duration}`);
  assert.equal(result.progress, 100);
  console.log('PASS: trim, mixed orientation/audio, speed, mirror, rotation, crop, Chinese text, looping music, MP4 output');
  const pad = await editor.start({ clips: [{ id: a.id, end: 1, speed: .25 }, { id: b.id, end: 1, speed: 4 }], ratio: '16:9', fit: 'pad', resolution: 240 });
  const padded = await waitJob(pad.id);
  assert.equal(padded.status, 'done', padded.error);
  assert.equal(padded.result.width, 426);
  assert.equal(padded.result.height, 240);
  assert.ok(Math.abs(padded.result.duration - 4.25) < .15);
  console.log('PASS: letterbox, extreme tempo, silent audio synthesis and duration');
  await assert.rejects(editor.start({ clips: [{ id: a.id, start: 2, end: 1 }] }));
  await assert.rejects(editor.start({ clips: [{ id: m.id }] }));
  await assert.rejects(editor.start({ clips: [{ id: a.id, speed: 0 }] }));
  await assert.rejects(editor.asset('../../settings'));
  await assert.rejects(editor.upload(Readable.from('not a video'), 'invalid.mp4'));
  console.log('PASS: input validation and invalid upload cleanup');
  const long = await editor.start({ clips: Array.from({ length: 30 }, () => ({ id: a.id, speed: .25 })), resolution: 1080 });
  editor.cancel(long.id);
  assert.equal((await waitJob(long.id)).status, 'cancelled');
  await new Promise(r => setTimeout(r, 300));
  const restored = createVideoEditor(root);
  assert.ok((await restored.list()).some(v => v.id === result.result.id));
  console.log('PASS: cancellation and assets surviving service recreation');

  await symlink(path.resolve('dist'), path.join(root, 'dist'), process.platform === 'win32' ? 'junction' : 'dir');
  server = spawn(process.execPath, ['server.mjs'], { cwd: path.resolve('.'), env: { ...process.env, PORT: '5196', TATUM_ROOT: root }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', b => log += b); server.stderr.on('data', b => log += b);
  const base = 'http://127.0.0.1:5196';
  let connected = false;
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(base + '/api/video/capabilities', { headers: { 'x-tatum-local': '1' } }); if (r.ok) { connected = true; break; } } catch {}
    if (server.exitCode !== null) throw new Error(log);
    await new Promise(r => setTimeout(r, 100));
  }
  assert.ok(connected, log);
  assert.equal((await fetch(base + '/video')).status, 200);
  assert.equal((await fetch(base + '/api/video/assets')).status, 403);
  const url = base + `/api/video/assets/${result.result.id}/media`;
  const range = await fetch(url, { headers: { Range: 'bytes=0-99' } });
  assert.equal(range.status, 206); assert.equal((await range.arrayBuffer()).byteLength, 100);
  const suffix = await fetch(url, { headers: { Range: 'bytes=-12' } });
  assert.equal(suffix.status, 206); assert.equal((await suffix.arrayBuffer()).byteLength, 12);
  assert.equal((await fetch(url, { headers: { Range: 'bytes=999999999-' } })).status, 416);
  assert.equal((await fetch(url, { method: 'HEAD' })).status, 200);
  const upload = await fetch(base + '/api/video/assets', { method: 'POST', headers: { 'x-tatum-local': '1', 'x-tatum-filename': encodeURIComponent('API 测试.mp4') }, body: await readFile(landscape) });
  assert.equal(upload.status, 201, await upload.text());
  console.log('PASS: HTTP upload, local access restriction, media ranges, HEAD and editor route');
  console.log('All video integration checks passed.');
} finally {
  if (server) { server.kill(); await once(server, 'close').catch(() => {}); }
  // Only remove the exact temporary test directory created by this script.
  if (root.startsWith(path.join(os.tmpdir(), 'tatum-video-test-'))) await rm(root, { recursive: true, force: true });
}
