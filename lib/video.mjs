import path from 'node:path';
import { ownerId, assertOwns } from './identity.mjs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';

const PACKAGED = typeof __TATUM_PACKAGED__ !== 'undefined' && __TATUM_PACKAGED__;
const require = createRequire(PACKAGED ? path.join(path.dirname(process.execPath), 'package.json') : import.meta.url);
export function videoBinaries() {
  if (PACKAGED) return { ffmpeg: path.join(path.dirname(process.execPath), 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'), ffprobe: path.join(path.dirname(process.execPath), 'bin', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe') };
  return { ffmpeg: require('ffmpeg-static'), ffprobe: require('@ffprobe-installer/ffprobe').path };
}
function execute(binary, args, onProgress, onChild) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { windowsHide: true });
    onChild?.(child);
    let output = '', errors = '';
    child.stdout.on('data', b => { output = (output + b).slice(-2_000_000); onProgress?.(String(b)); });
    child.stderr.on('data', b => { errors = (errors + b).slice(-6000); });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(output) : reject(new Error(`视频处理失败：${errors.slice(-1800) || '进程已停止'}`)));
  });
}
function number(value, min, max, fallback) {
  const n = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(n) || n < min || n > max) throw new Error(`参数超出范围：${min}～${max}`);
  return n;
}
const idPattern = /^[a-f0-9-]{36}$/;
// Exclude playlists/concat/image sequences and network protocols in imported files.
const inputSafety = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm,avi,mpeg,mpegvideo,mpegts,mp3,wav,flac,ogg,aac,aiff'];
const xml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));

export function createVideoEditor(root) {
  const dir = path.join(root, 'data', 'video');
  const jobs = new Map();
  let active = false;
  let stopped = false;
  const ready = mkdir(dir, { recursive: true });
  const file = id => {
    if (!idPattern.test(id || '')) throw new Error('无效素材 ID');
    return path.join(dir, id);
  };
  async function asset(id) {
    const item = JSON.parse(await readFile(file(id) + '.json', 'utf8'));
    return assertOwns(item);
  }
  async function probe(input) {
    const raw = JSON.parse(await execute(videoBinaries().ffprobe, ['-v', 'error', ...inputSafety, '-show_format', '-show_streams', '-of', 'json', input]));
    const v = raw.streams.find(s => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const audio = raw.streams.some(s => s.codec_type === 'audio');
    const duration = Number(raw.format.duration || v?.duration);
    if ((!v && !audio) || !Number.isFinite(duration) || duration <= 0 || duration > 86400) throw new Error('请选择有效的视频或音频（最长 24 小时）');
    const rotation = Number(v?.side_data_list?.find(s => s.rotation !== undefined)?.rotation || v?.tags?.rotate || 0);
    const swap = Math.abs(rotation) % 180 === 90;
    return { kind: v ? 'video' : 'audio', duration, width: swap ? v.height : v?.width, height: swap ? v.width : v?.height, audio };
  }
  async function saveMeta(item) {
    const target = file(item.id) + '.json';
    await writeFile(target + '.tmp', JSON.stringify(item));
    await rename(target + '.tmp', target);
    return item;
  }
  async function upload(req, name) {
    await ready;
    const id = randomUUID(), target = file(id);
    let bytes = 0;
    const limit = new Transform({ transform(chunk, encoding, cb) { bytes += chunk.length; cb(bytes > 2 * 1024 ** 3 ? new Error('单个素材不能超过 2 GB') : null, chunk); } });
    try {
      await pipeline(req, limit, createWriteStream(target, { flags: 'wx' }));
      const info = await probe(target);
      return await saveMeta({ id, userId: ownerId(), name: String(name || '素材').slice(0, 180), ...info, bytes, createdAt: Date.now() });
    } catch (e) { await unlink(target).catch(() => {}); throw e; }
  }
  async function list() {
    await ready;
    const items = await Promise.all((await readdir(dir)).filter(n => idPattern.test(n.replace(/\.json$/, '')) && n.endsWith('.json')).map(n => asset(n.slice(0, -5)).catch(() => null)));
    return items.filter(Boolean).sort((a, b) => b.createdAt - a.createdAt);
  }
  async function normalize(data) {
    if (!Array.isArray(data.clips) || !data.clips.length || data.clips.length > 30) throw new Error('请添加 1～30 个视频片段');
    const clips = [];
    for (const c of data.clips) {
      const a = await asset(c.id);
      if (a.kind !== 'video') throw new Error('片段必须为视频');
      const start = number(c.start, 0, a.duration, 0), end = number(c.end, 0, a.duration, a.duration);
      if (end - start < 0.1) throw new Error('每个片段至少保留 0.1 秒');
      const rotate = Number(c.rotate || 0);
      if (![0, 90, 180, 270].includes(rotate)) throw new Error('旋转角度无效');
      clips.push({ ...a, start, end, rotate, flip: !!c.flip, speed: number(c.speed, 0.25, 4, 1), volume: number(c.volume, 0, 2, 1) });
    }
    const ratios = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '4:3': 4 / 3, '3:4': 3 / 4 };
    const first = clips[0], swapped = first.rotate % 180 !== 0;
    const ratio = data.ratio === 'source' || !data.ratio ? (swapped ? first.height / first.width : first.width / first.height) : ratios[data.ratio];
    if (!ratio) throw new Error('无效的画幅');
    const resolution = number(data.resolution, 240, 1080, 720);
    const width = Math.max(2, Math.round((ratio >= 1 ? resolution * ratio : resolution) / 2) * 2);
    const height = Math.max(2, Math.round((ratio >= 1 ? resolution : resolution / ratio) / 2) * 2);
    if (width > 4096 || height > 4096) throw new Error('画幅过大');
    const duration = clips.reduce((s, c) => s + (c.end - c.start) / c.speed, 0);
    if (duration > 14400) throw new Error('成片最长支持 4 小时');
    const bgm = data.bgm ? await asset(data.bgm) : null;
    if (bgm && !bgm.audio) throw new Error('配乐素材没有音轨');
    const texts = (Array.isArray(data.texts) ? data.texts : []).slice(0, 10).filter(t => String(t.text || '').trim()).map(t => {
      const start = number(t.start, 0, duration, 0), end = number(t.end, 0, duration, duration);
      if (end <= start) throw new Error('文字结束时间必须晚于开始时间');
      return { text: String(t.text).slice(0, 300), start, end, position: ['top', 'center', 'bottom'].includes(t.position) ? t.position : 'bottom', size: number(t.size, 12, 96, 36), color: /^#[0-9a-f]{6}$/i.test(t.color) ? t.color : '#ffffff' };
    });
    return { clips, width, height, duration, bgm, musicVolume: number(data.musicVolume, 0, 2, 0.3), fit: data.fit === 'crop' ? 'crop' : 'pad', quality: ['high', 'standard', 'small'].includes(data.quality) ? data.quality : 'standard', texts };
  }
  async function render(job) {
    const p = job.params, id = randomUUID(), out = file(id), partial = out + '.partial.mp4', temporary = [];
    try {
      job.status = 'running';
      const args = ['-hide_banner', '-y', '-filter_complex_threads', '1'];
      p.clips.forEach(c => args.push(...inputSafety, '-ss', String(c.start), '-t', String(c.end - c.start), '-i', file(c.id)));
      if (p.bgm) args.push(...inputSafety, '-stream_loop', '-1', '-i', file(p.bgm.id));
      const filters = [];
      p.clips.forEach((c, i) => {
        const d = (c.end - c.start) / c.speed;
        const vf = [`setpts=(PTS-STARTPTS)/${c.speed}`];
        if (c.rotate === 90) vf.push('transpose=1');
        if (c.rotate === 180) vf.push('hflip', 'vflip');
        if (c.rotate === 270) vf.push('transpose=2');
        if (c.flip) vf.push('hflip');
        vf.push(`scale=${p.width}:${p.height}:force_original_aspect_ratio=${p.fit === 'crop' ? 'increase' : 'decrease'}:force_divisible_by=2`, p.fit === 'crop' ? `crop=${p.width}:${p.height}` : `pad=${p.width}:${p.height}:(ow-iw)/2:(oh-ih)/2:color=black`, 'setsar=1', 'fps=30', 'format=yuv420p', `tpad=stop_mode=clone:stop_duration=${d}`, `trim=duration=${d}`, 'setpts=PTS-STARTPTS');
        filters.push(`[${i}:v:0]${vf.join(',')}[v${i}]`);
        if (c.audio) {
          let speed = c.speed, tempo = [];
          while (speed < 0.5) { tempo.push('atempo=0.5'); speed /= 0.5; }
          while (speed > 2) { tempo.push('atempo=2'); speed /= 2; }
          tempo.push(`atempo=${speed}`);
          filters.push(`[${i}:a:0]asetpts=PTS-STARTPTS,${tempo.join(',')},volume=${c.volume},aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,apad,atrim=duration=${d},asetpts=PTS-STARTPTS[a${i}]`);
        } else filters.push(`anullsrc=r=48000:cl=stereo,atrim=duration=${d}[a${i}]`);
      });
      filters.push(`${p.clips.map((c, i) => `[v${i}][a${i}]`).join('')}concat=n=${p.clips.length}:v=1:a=1[base][sound]`);
      let video = 'base';
      for (const [i, t] of p.texts.entries()) {
        const fontSize = Math.round(t.size * p.height / 720), lines = t.text.split('\n').slice(0, 8);
        const lineHeight = Math.ceil(fontSize * 1.4), h = Math.min(p.height, lineHeight * lines.length + 24);
        const svg = `<svg width="${p.width}" height="${h}" xmlns="http://www.w3.org/2000/svg"><rect x="0" y="0" width="100%" height="100%" rx="8" fill="black" fill-opacity="0.45"/>${lines.map((l, n) => `<text x="50%" y="${18 + fontSize + n * lineHeight}" text-anchor="middle" font-family="Microsoft YaHei,PingFang SC,Noto Sans CJK SC,sans-serif" font-size="${fontSize}" fill="${t.color}">${xml(l)}</text>`).join('')}</svg>`;
        const png = file(job.id) + `-text-${i}.png`;
        temporary.push(png);
        await require('sharp')(Buffer.from(svg)).png().toFile(png);
        const input = p.clips.length + (p.bgm ? 1 : 0) + i;
        args.push('-loop', '1', '-i', png);
        const y = t.position === 'top' ? 'H*0.06' : t.position === 'center' ? '(H-h)/2' : 'H-h-H*0.06';
        filters.push(`[${video}][${input}:v]overlay=x=(W-w)/2:y=${y}:enable='between(t,${t.start},${t.end})'[text${i}]`);
        video = `text${i}`;
      }
      let audio = 'sound';
      if (p.bgm) {
        filters.push(`[${p.clips.length}:a:0]aresample=48000,volume=${p.musicVolume},atrim=duration=${p.duration},asetpts=PTS-STARTPTS[music]`, '[sound][music]amix=inputs=2:duration=first:normalize=0[mixed]');
        audio = 'mixed';
      }
      args.push('-filter_complex', filters.join(';'), '-map', `[${video}]`, '-map', `[${audio}]`, '-t', String(p.duration), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', String({ high: 18, standard: 23, small: 29 }[p.quality]), '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', '-progress', 'pipe:1', '-nostats', partial);
      if (job.status === 'cancelled') return;
      let progressBuffer = '';
      await execute(videoBinaries().ffmpeg, args, chunk => {
        progressBuffer += chunk;
        const lines = progressBuffer.split('\n'); progressBuffer = lines.pop();
        for (const line of lines) if (line.startsWith('out_time_us=')) job.progress = Math.min(99, Math.round(Number(line.slice(12)) / 1e6 / p.duration * 100));
      }, child => { job.child = child; if (job.status === 'cancelled') child.kill(); });
      if (job.status === 'cancelled') return;
      const info = await probe(partial);
      await rename(partial, out);
      job.result = await saveMeta({ id, userId: job.userId, name: `Tatum-${new Date().toISOString().replace(/[:.]/g, '-')}.mp4`, ...info, bytes: (await stat(out)).size, output: true, createdAt: Date.now() });
      job.status = 'done'; job.progress = 100;
    } catch (e) { if (job.status !== 'cancelled') { job.status = 'error'; job.error = e.message; } }
    finally { delete job.child; job.finishedAt = Date.now(); await Promise.all([...temporary, partial].map(f => unlink(f).catch(() => {}))); }
  }
  async function drain() {
    if (active) return;
    active = true;
    try { for (const job of jobs.values()) if (job.status === 'queued') await render(job); }
    finally { active = false; }
  }
  async function start(data) {
    if (stopped) throw new Error('视频编辑服务已停止');
    await ready;
    const params = await normalize(data);
    if ([...jobs.values()].filter(j => ['queued', 'running'].includes(j.status)).length >= 5) throw new Error('导出队列已满，请等待当前任务完成');
    for (const [id, j] of jobs) if (j.finishedAt < Date.now() - 86400000) jobs.delete(id);
    const job = { id: randomUUID(), userId: ownerId(), status: 'queued', progress: 0, params };
    jobs.set(job.id, job); void drain();
    return view(job.id);
  }
  function view(id) { const j = assertOwns(jobs.get(id), '导出任务不存在或服务已重启'); const { child, params, ...publicJob } = j; return publicJob; }
  function cancel(id) { view(id); const j = jobs.get(id); if (['running', 'queued'].includes(j.status)) { j.status = 'cancelled'; j.finishedAt = Date.now(); j.child?.kill(); } return view(id); }
  function shutdown() { stopped = true; for (const j of jobs.values()) if (['running', 'queued'].includes(j.status)) { j.status = 'cancelled'; j.finishedAt = Date.now(); j.child?.kill(); } }
  async function media(req, res, id, download) {
    const a = await asset(id), size = (await stat(file(id))).size;
    let start = 0, end = size - 1, status = 200;
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!match || (!match[1] && !match[2])) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
      if (start > end || start >= size) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
      status = 206;
    }
    const headers = { 'Content-Type': download || !a.output ? 'application/octet-stream' : 'video/mp4', 'Content-Length': end - start + 1, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' };
    // Browser players sniff imported containers; extension is never used as a filesystem path.
    if (!download && !a.output) headers['Content-Type'] = ({ '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.m4v': 'video/mp4', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg' })[path.extname(a.name).toLowerCase()] || 'application/octet-stream';
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(a.name)}`;
    res.writeHead(status, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    await pipeline(createReadStream(file(id), { start, end }), res);
  }
  function capabilities() { try { const b = videoBinaries(); return { available: existsSync(b.ffmpeg) && existsSync(b.ffprobe) }; } catch { return { available: false }; } }
  return { upload, asset, list, start, view, cancel, media, capabilities, probe, shutdown };
}
