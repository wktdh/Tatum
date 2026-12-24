// 素材库：本机持久化保存图片与视频素材，供创作页、图片编辑器、视频编辑器直接选用。
// 文件保存在 data/library/files/<uuid>，元数据在 data/library/meta/<uuid>.json，缩略图在 data/library/thumbs/。
// 素材内容先经过 sharp（图片）或 ffprobe（视频）校验，再决定分类为 image / video，不信任文件名与 MIME。

import path from 'node:path';
import { ownerId, assertOwns } from './identity.mjs';
import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile, rename, unlink, readdir, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawn } from 'node:child_process';
import { videoBinaries } from './video.mjs';
import { STYLE_IDS } from './styles.mjs';

const PACKAGED = typeof __TATUM_PACKAGED__ !== 'undefined' && __TATUM_PACKAGED__;
const require = createRequire(PACKAGED ? path.join(path.dirname(process.execPath), 'package.json') : import.meta.url);

const idPattern = /^[a-f0-9-]{36}$/;
const IMAGE_MAX = 25 * 1024 * 1024; // 与创作页参考图上限一致
const VIDEO_MAX = 1024 * 1024 * 1024; // 单个视频上限 1 GB
const IMAGE_EXT = ['.jpg', '.jpeg', '.png', '.webp'];
const VIDEO_EXT = ['.mp4', '.mov', '.m4v', '.webm', '.mkv', '.avi', '.mpg', '.mpeg', '.flv'];
// 标签规则需与前端 public/js/library-tags.js 保持一致
const MAX_TAGS = 12; // 每个素材最多标签数
const TAG_MAX_LEN = 20; // 单个标签最大字符数（按 Unicode 码点计）
// 生成参数快照（meta.params）：只保存可复用的文本/数值配置，不保存参考图、蒙版等大字段
const PARAM_SOURCES = ['create', 'refine', 'inpaint', 'batch', 'edit'];
const PARAM_MODES = ['text2image', 'image2image', 'text2video', 'image2video', 'inpaint', 'edit'];
const PARAM_RATIOS = ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9', '3:2', '2:3', 'source', 'custom'];
const PARAM_QUALITIES = ['auto', 'low', 'medium', 'high'];
const PARAM_RESOLUTIONS = ['480p', '720p', '1080p', '4k'];
const PARAM_PROMPT_MAX = 4000;
const PARAM_PROMPT_FINAL_MAX = 16000;
const PARAM_NEGATIVE_MAX = 2000;
const PARAM_NEGATIVE_FINAL_MAX = 4000;
const PARAM_SKILL_STYLE_MAX = 500;
const PARAM_SIZE_MIN = 64;
const PARAM_SIZE_MAX = 8192;
const VIDEO_MIME = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/x-m4v',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.mpg': 'video/mpeg',
  '.mpeg': 'video/mpeg',
  '.flv': 'video/x-flv',
};
// 与视频编辑器一致：限制 ffmpeg/ffprobe 可解析的封装与协议
const inputSafety = [
  '-protocol_whitelist',
  'file,pipe',
  '-format_whitelist',
  'mov,matroska,webm,avi,mpeg,mpegvideo,mpegts,flv',
];

// ZIP（Store 无压缩）工具：素材多为已压缩的图片/视频，打包只做归档，边读边写不占内存
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32Update(prev, buffer) {
  let c = ~prev >>> 0;
  for (let i = 0; i < buffer.length; i++) c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  return ~c >>> 0;
}

function dosDateTime(date) {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | (Math.floor(d.getSeconds() / 2) & 0x1f),
    date: (((year - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f),
  };
}

function zipLocalHeader(nameBuf, crc, size, dos) {
  const head = Buffer.alloc(30);
  head.writeUInt32LE(0x04034b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(0x0800, 6); // 文件名 UTF-8
  head.writeUInt16LE(0, 8); // Store
  head.writeUInt16LE(dos.time, 10);
  head.writeUInt16LE(dos.date, 12);
  head.writeUInt32LE(crc >>> 0, 14);
  head.writeUInt32LE(size >>> 0, 18);
  head.writeUInt32LE(size >>> 0, 22);
  head.writeUInt16LE(nameBuf.length, 26);
  head.writeUInt16LE(0, 28);
  return Buffer.concat([head, nameBuf]);
}

function zipCentralHeader(nameBuf, crc, size, dos, offset) {
  const head = Buffer.alloc(46);
  head.writeUInt32LE(0x02014b50, 0);
  head.writeUInt16LE(20, 4);
  head.writeUInt16LE(20, 6);
  head.writeUInt16LE(0x0800, 8);
  head.writeUInt16LE(0, 10);
  head.writeUInt16LE(dos.time, 12);
  head.writeUInt16LE(dos.date, 14);
  head.writeUInt32LE(crc >>> 0, 16);
  head.writeUInt32LE(size >>> 0, 20);
  head.writeUInt32LE(size >>> 0, 24);
  head.writeUInt16LE(nameBuf.length, 28);
  head.writeUInt16LE(0, 30);
  head.writeUInt16LE(0, 32);
  head.writeUInt16LE(0, 34);
  head.writeUInt16LE(0, 36);
  head.writeUInt32LE(0, 38);
  head.writeUInt32LE(offset >>> 0, 42);
  return Buffer.concat([head, nameBuf]);
}

function zipEnd(entries, cdSize, cdOffset) {
  const tail = Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50, 0);
  tail.writeUInt16LE(0, 4);
  tail.writeUInt16LE(0, 6);
  tail.writeUInt16LE(entries, 8);
  tail.writeUInt16LE(entries, 10);
  tail.writeUInt32LE(cdSize >>> 0, 12);
  tail.writeUInt32LE(cdOffset >>> 0, 16);
  tail.writeUInt16LE(0, 20);
  return tail;
}

function uniqueZipName(name, used) {
  let base = String(name || '素材').replace(/[\u0000-\u001f]/g, '').trim() || '素材';
  if (base === '.' || base === '..') base = '素材';
  base = base.replace(/[\\/:*?"<>|]/g, '_');
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  let candidateName = base;
  let candidate = candidateName.toLowerCase();
  let n = 2;
  while (used.has(candidate)) {
    candidateName = `${stem}-${n}${ext}`;
    candidate = candidateName.toLowerCase();
    n += 1;
  }
  used.add(candidate);
  return candidateName;
}

function safeName(raw, fallback = '未命名素材') {
  const base = path.basename(String(raw || '').replace(/\\/g, '/'));
  const cleaned = base
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
  return cleaned || fallback;
}

function guessKind(name, mime) {
  const ext = path.extname(name).toLowerCase();
  const type = String(mime || '').toLowerCase();
  if (type.startsWith('image/') || IMAGE_EXT.includes(ext)) return 'image';
  if (type.startsWith('video/') || VIDEO_EXT.includes(ext)) return 'video';
  throw new Error('仅支持上传图片（JPG / PNG / WebP）或视频（MP4 / MOV / WebM 等）');
}

/** 单个标签清洗：去控制字符、合并空白、去首尾空白与开头的 #；空字符串表示丢弃 */
function cleanTag(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .trim();
}

/**
 * 校验并规范化标签数组：丢弃空标签、按忽略大小写去重（保留首次出现的写法）、
 * 校验单个标签长度与总数上限；非数组或非字符串元素直接拒绝。
 */
function normalizeTags(input) {
  if (!Array.isArray(input)) throw new Error('标签格式错误，应为字符串数组');
  const result = [];
  const seen = new Set();
  for (const raw of input) {
    if (typeof raw !== 'string') throw new Error('标签格式错误，应为字符串数组');
    const tag = cleanTag(raw);
    if (!tag) continue;
    if ([...tag].length > TAG_MAX_LEN) throw new Error(`单个标签最多 ${TAG_MAX_LEN} 个字符`);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  if (result.length > MAX_TAGS) throw new Error(`每个素材最多 ${MAX_TAGS} 个标签`);
  return result;
}

/** 生成参数中可被关键词命中的文本（提示词、负向词、模板名与字段值、风格锁定） */
function paramSearchText(item) {
  const p = item?.params;
  if (!p || typeof p !== 'object') return '';
  const parts = [p.prompt, p.promptFinal, p.negativePrompt, p.negativeFinal, p.template?.name, p.skillStyle];
  if (p.templateValues && typeof p.templateValues === 'object') {
    for (const value of Object.values(p.templateValues)) {
      if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
    }
  }
  return parts.filter(Boolean).join('\n').toLowerCase();
}

/**
 * 关键词匹配：空格分隔多个词需全部命中（忽略大小写）——
 * 每个词匹配名称、标签、或生成参数文本（提示词、负向词、模板名/字段值等）；`#xxx` 只匹配标签。
 */
function matchTerms(item, terms) {
  const name = String(item.name || '').toLowerCase();
  const tags = item.tags.map((t) => String(t).toLowerCase());
  const paramsText = paramSearchText(item);
  return terms.every((term) => {
    if (term.length > 1 && term.startsWith('#')) {
      const needle = term.slice(1);
      return tags.some((t) => t.includes(needle));
    }
    return name.includes(term) || tags.some((t) => t.includes(term)) || paramsText.includes(term);
  });
}

/** 旧版本元数据没有 tags / params 字段，读取时统一补齐默认值 */
function withDefaults(item) {
  return {
    ...item,
    tags: Array.isArray(item.tags) ? item.tags : [],
    params: item.params && typeof item.params === 'object' && !Array.isArray(item.params) ? item.params : null,
  };
}

/** 文本清洗：去控制字符（保留换行与制表），去首尾空白并截断到指定长度 */
function paramText(value, max, { keepLines = false } = {}) {
  if (typeof value !== 'string') return '';
  const clean = keepLines
    ? value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    : value.replace(/[\u0000-\u001f\u007f]/g, ' ');
  return clean.trim().slice(0, max);
}

/** 模板字段值白名单（与 server.mjs / lib/templates.mjs 的规则一致） */
function cleanParamTemplateValues(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 32) break;
    if (!/^[a-z][a-z0-9_]{1,31}$/.test(key)) continue;
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 1000);
    else if (typeof value === 'number') {
      if (!Number.isFinite(value)) continue;
      out[key] = value;
    } else if (typeof value === 'boolean') out[key] = value;
    else continue;
    count += 1;
  }
  return Object.keys(out).length ? out : null;
}

/**
 * 归一化生成参数快照（素材 meta.params）。非对象抛错；null / 空串 / 空对象返回 null（表示清除或无参数）。
 * 所有字段走白名单与长度上限，不保留参考图、首帧图、蒙版等 dataURL 大字段。
 */
function normalizeParams(input) {
  if (input === undefined || input === null || input === '') return null;
  if (typeof input !== 'object' || Array.isArray(input)) throw new Error('生成参数格式错误，应为对象');
  const out = { version: 1 };
  out.source = PARAM_SOURCES.includes(input.source) ? input.source : 'create';
  if (PARAM_MODES.includes(input.mode)) out.mode = input.mode;
  const prompt = paramText(input.prompt, PARAM_PROMPT_MAX, { keepLines: true });
  if (prompt) out.prompt = prompt;
  const promptFinal = paramText(input.promptFinal, PARAM_PROMPT_FINAL_MAX, { keepLines: true });
  if (promptFinal) out.promptFinal = promptFinal;
  const negativePrompt = paramText(input.negativePrompt, PARAM_NEGATIVE_MAX, { keepLines: true });
  if (negativePrompt) out.negativePrompt = negativePrompt;
  const negativeFinal = paramText(input.negativeFinal, PARAM_NEGATIVE_FINAL_MAX, { keepLines: true });
  if (negativeFinal) out.negativeFinal = negativeFinal;
  const style = typeof input.style === 'string' ? input.style.trim() : '';
  if (STYLE_IDS.includes(style)) out.style = style;
  const skill = typeof input.skill === 'string' ? input.skill.trim().toLowerCase() : '';
  if (/^[a-z0-9_-]{1,64}$/.test(skill)) out.skill = skill;
  const skillStyle = paramText(input.skillStyle, PARAM_SKILL_STYLE_MAX, { keepLines: true });
  if (skillStyle) out.skillStyle = skillStyle;
  const ratio = typeof input.ratio === 'string' ? input.ratio.trim() : '';
  if (PARAM_RATIOS.includes(ratio)) out.ratio = ratio;
  const width = Math.round(Number(input.size?.width));
  const height = Math.round(Number(input.size?.height));
  if (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= PARAM_SIZE_MIN &&
    width <= PARAM_SIZE_MAX &&
    height >= PARAM_SIZE_MIN &&
    height <= PARAM_SIZE_MAX
  ) {
    out.size = { width, height };
  }
  const count = Math.round(Number(input.count));
  if (Number.isFinite(count) && count >= 1 && count <= 10) out.count = count;
  const seed = String(input.seed ?? '').replace(/[^\d]/g, '').slice(0, 12);
  if (seed) out.seed = seed;
  if (input.strength !== undefined && input.strength !== null && input.strength !== '') {
    const strength = Number(input.strength);
    if (Number.isFinite(strength)) out.strength = Math.round(Math.max(0.1, Math.min(1, strength)) * 1000) / 1000;
  }
  const quality = typeof input.quality === 'string' ? input.quality.trim().toLowerCase() : '';
  if (PARAM_QUALITIES.includes(quality)) out.quality = quality;
  const resolution = typeof input.resolution === 'string' ? input.resolution.trim().toLowerCase() : '';
  if (PARAM_RESOLUTIONS.includes(resolution)) out.resolution = resolution;
  if (input.duration !== undefined && input.duration !== null && input.duration !== '') {
    const duration = Math.round(Number(input.duration));
    if (Number.isFinite(duration) && duration >= 1 && duration <= 60) out.duration = duration;
  }
  if (typeof input.perRef === 'boolean') out.perRef = input.perRef;
  if (input.refCount !== undefined && input.refCount !== null && input.refCount !== '') {
    const refCount = Math.round(Number(input.refCount));
    if (Number.isFinite(refCount) && refCount >= 0 && refCount <= 10) out.refCount = refCount;
  }
  if (input.template && typeof input.template === 'object' && !Array.isArray(input.template)) {
    const id = typeof input.template.id === 'string' ? input.template.id.trim().slice(0, 64) : '';
    if (id) {
      const name = paramText(String(input.template.name ?? ''), 120) || id;
      const version = Math.max(1, Math.round(Number(input.template.version) || 1));
      out.template = { id, name, version };
      const values = cleanParamTemplateValues(input.templateValues);
      if (values) out.templateValues = values;
    }
  }
  const providerId = typeof input.providerId === 'string' ? input.providerId.trim().toLowerCase() : '';
  if (/^[a-z0-9_-]{1,32}$/.test(providerId)) out.providerId = providerId;
  const provider = paramText(typeof input.provider === 'string' ? input.provider : '', 80);
  if (provider) out.provider = provider;
  const model = paramText(typeof input.model === 'string' ? input.model : '', 120);
  if (model) out.model = model;
  if (typeof input.taskId === 'string' && /^[a-f0-9-]{36}$/i.test(input.taskId.trim())) out.taskId = input.taskId.trim();
  if (input.inpaint && typeof input.inpaint === 'object' && !Array.isArray(input.inpaint)) {
    const feather = Math.round(Number(input.inpaint.feather));
    const inpaint = {};
    if (Number.isFinite(feather) && feather >= 0 && feather <= 32) inpaint.feather = feather;
    if (typeof input.inpaint.preserveOutside === 'boolean') inpaint.preserveOutside = input.inpaint.preserveOutside;
    if (Object.keys(inpaint).length) out.inpaint = inpaint;
  }
  const meaningful =
    out.mode !== undefined ||
    out.prompt !== undefined ||
    out.promptFinal !== undefined ||
    out.negativePrompt !== undefined ||
    out.negativeFinal !== undefined ||
    out.skill !== undefined ||
    out.skillStyle !== undefined ||
    out.ratio !== undefined ||
    out.size !== undefined ||
    out.seed !== undefined ||
    out.quality !== undefined ||
    out.resolution !== undefined ||
    out.template !== undefined ||
    (out.style !== undefined && out.style !== 'none') ||
    out.source !== 'create';
  if (!meaningful) return null;
  return out;
}

function execute(binary, args, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(binary, args, { windowsHide: true });
    } catch (err) {
      reject(err);
      return;
    }
    let out = '';
    let errors = '';
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {}
      reject(new Error('媒体解析超时'));
    }, timeoutMs);
    child.stdout.on('data', (b) => {
      out = (out + b).slice(-1_000_000);
    });
    child.stderr.on('data', (b) => {
      errors = (errors + b).slice(-4000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(errors.slice(-600) || `媒体解析失败（退出码 ${code}）`));
    });
  });
}

export function createLibrary(root) {
  const baseDir = path.join(root, 'data', 'library');
  const filesDir = path.join(baseDir, 'files');
  const metaDir = path.join(baseDir, 'meta');
  const thumbsDir = path.join(baseDir, 'thumbs');
  const ready = Promise.all([
    mkdir(filesDir, { recursive: true }),
    mkdir(metaDir, { recursive: true }),
    mkdir(thumbsDir, { recursive: true }),
  ]);

  const filePath = (id) => {
    if (!idPattern.test(id || '')) throw new Error('无效素材 ID');
    return path.join(filesDir, id);
  };
  const metaPath = (id) => {
    if (!idPattern.test(id || '')) throw new Error('无效素材 ID');
    return path.join(metaDir, `${id}.json`);
  };
  const thumbCandidates = (id) => [path.join(thumbsDir, `${id}.webp`), path.join(thumbsDir, `${id}.jpg`)];

  async function readMeta(id) {
    try {
      return withDefaults(assertOwns(JSON.parse(await readFile(metaPath(id), 'utf8'))));
    } catch {
      throw new Error('素材不存在或已被删除');
    }
  }
  async function writeMeta(item) {
    const target = metaPath(item.id);
    await writeFile(`${target}.tmp`, JSON.stringify(item));
    await rename(`${target}.tmp`, target);
    return item;
  }
  async function cleanup(id) {
    await Promise.all([
      unlink(filePath(id)).catch(() => {}),
      unlink(metaPath(id)).catch(() => {}),
      ...thumbCandidates(id).map((p) => unlink(p).catch(() => {})),
    ]);
  }

  async function probeVideo(input) {
    const raw = JSON.parse(
      await execute(videoBinaries().ffprobe, [
        '-v',
        'error',
        ...inputSafety,
        '-show_format',
        '-show_streams',
        '-of',
        'json',
        input,
      ])
    );
    const v = (raw.streams || []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
    const duration = Number(raw.format?.duration || v?.duration);
    if (!v || !Number.isFinite(duration) || duration <= 0 || duration > 86400) {
      throw new Error('请选择有效的视频文件（最长 24 小时）');
    }
    const rotation = Number(v?.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || v?.tags?.rotate || 0);
    const swap = Math.abs(rotation) % 180 === 90;
    return {
      width: swap ? Number(v.height) || 0 : Number(v.width) || 0,
      height: swap ? Number(v.width) || 0 : Number(v.height) || 0,
      duration: Number(duration.toFixed(2)),
    };
  }

  async function makeVideoThumb(target, id, duration) {
    const out = path.join(thumbsDir, `${id}.jpg`);
    const seek = duration > 1 ? Math.min(1, duration / 5) : 0;
    try {
      await execute(
        videoBinaries().ffmpeg,
        [
          '-hide_banner',
          '-loglevel',
          'error',
          '-y',
          ...inputSafety,
          '-ss',
          String(seek),
          '-i',
          target,
          '-frames:v',
          '1',
          '-vf',
          'scale=480:-2',
          '-q:v',
          '4',
          out,
        ],
        25000
      );
      return '.jpg';
    } catch {
      await unlink(out).catch(() => {});
      return '';
    }
  }

  /** 校验已落盘的文件并生成元数据（图片走 sharp，视频走 ffprobe + 截帧），不写 meta。 */
  async function finalizeItem(id, target, name, bytes, kindGuess, declaredType) {
    if (kindGuess === 'image') {
      const sharp = require('sharp');
      let info;
      try {
        info = await sharp(target).metadata();
      } catch {
        throw new Error('不是有效的图片文件（仅支持 JPG / PNG / WebP）');
      }
      const fmt = String(info.format || '').toLowerCase();
      if (!['jpeg', 'png', 'webp'].includes(fmt)) {
        throw new Error('仅支持 JPG / PNG / WebP 图片');
      }
      const ext = fmt === 'jpeg' ? '.jpg' : `.${fmt}`;
      const mime = fmt === 'jpeg' ? 'image/jpeg' : `image/${fmt}`;
      const width = Number(info.width) || 0;
      const height = Number(info.height) || 0;
      if (!width || !height) throw new Error('无法读取图片尺寸');
      let thumb = '';
      try {
        await sharp(target)
          .rotate()
          .resize({ width: 520, height: 520, fit: 'inside', withoutEnlargement: true })
          .webp({ quality: 82 })
          .toFile(path.join(thumbsDir, `${id}.webp`));
        thumb = '.webp';
      } catch {
        thumb = '';
      }
      return {
        id,
        userId: ownerId(),
        name: /\.(jpe?g|png|webp)$/i.test(name) ? name : `${name}${ext}`,
        kind: 'image',
        mime,
        ext,
        size: bytes,
        width,
        height,
        thumb,
        tags: [],
        params: null,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
    }
    const info = await probeVideo(target);
    const srcExt = path.extname(name).toLowerCase();
    const ext = VIDEO_EXT.includes(srcExt) ? srcExt : '.mp4';
    const mime =
      VIDEO_MIME[ext] ||
      (String(declaredType).startsWith('video/') ? String(declaredType).split(';')[0].trim() : 'video/mp4');
    const thumbExt = await makeVideoThumb(target, id, info.duration);
    return {
      id,
      userId: ownerId(),
      name: /\.[a-z0-9]{2,5}$/i.test(name) ? name : `${name}${ext}`,
      kind: 'video',
      mime,
      ext,
      size: bytes,
      width: info.width,
      height: info.height,
      duration: info.duration,
      thumb: thumbExt,
      tags: [],
      params: null,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
  }

  async function upload(req, rawName, declaredType = '') {
    await ready;
    const name = safeName(rawName);
    const kindGuess = guessKind(name, declaredType);
    const limit = kindGuess === 'image' ? IMAGE_MAX : VIDEO_MAX;
    const id = randomUUID();
    const target = filePath(id);
    let bytes = 0;
    const limiter = new Transform({
      transform(chunk, _enc, cb) {
        bytes += chunk.length;
        if (bytes > limit) {
          cb(new Error(kindGuess === 'image' ? '图片不能超过 25 MB' : '视频不能超过 1 GB'));
          return;
        }
        cb(null, chunk);
      },
    });
    try {
      await pipeline(req, limiter, createWriteStream(target, { flags: 'wx' }));
      if (!bytes) throw new Error('文件内容为空');
      const item = await finalizeItem(id, target, name, bytes, kindGuess, declaredType);
      return await writeMeta(item);
    } catch (err) {
      await cleanup(id);
      throw err;
    }
  }

  /** 把内存中的图片（例如批量处理结果）直接入库；校验、缩略图规则与上传一致；options.params 可附带生成参数快照 */
  async function ingest(buffer, rawName, declaredType = '', options = {}) {
    await ready;
    const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer || []);
    const name = safeName(rawName);
    const kindGuess = guessKind(name, declaredType);
    if (kindGuess !== 'image') throw new Error('仅支持把图片存入素材库');
    if (!buf.length) throw new Error('文件内容为空');
    if (buf.length > IMAGE_MAX) throw new Error('图片不能超过 25 MB');
    const params = options && options.params !== undefined ? normalizeParams(options.params) : null;
    const id = randomUUID();
    const target = filePath(id);
    try {
      await writeFile(target, buf, { flag: 'wx' });
      const item = await finalizeItem(id, target, name, buf.length, kindGuess, declaredType);
      if (params) item.params = params;
      return await writeMeta(item);
    } catch (err) {
      await cleanup(id);
      throw err;
    }
  }

  async function allItems() {
    await ready;
    let names = [];
    try {
      names = await readdir(metaDir);
    } catch {
      return [];
    }
    const items = await Promise.all(
      names.filter((n) => n.endsWith('.json')).map((n) => readMeta(n.slice(0, -5)).catch(() => null))
    );
    return items.filter(Boolean);
  }

  function summarize(items) {
    const stats = {
      total: { count: items.length, bytes: 0 },
      image: { count: 0, bytes: 0 },
      video: { count: 0, bytes: 0 },
    };
    for (const it of items) {
      stats.total.bytes += Number(it.size) || 0;
      const bucket = it.kind === 'video' ? stats.video : stats.image;
      bucket.count += 1;
      bucket.bytes += Number(it.size) || 0;
    }
    return stats;
  }

  /**
   * 列表按 kind / tag / q / 参数筛选（结果按创建时间倒序）：
   * - q：空格分隔多个关键词需全部命中；每个词匹配名称、标签或生成参数文本（提示词、负向词、模板名/字段值，忽略大小写）；`#xxx` 只匹配标签；
   * - tag：精确匹配单个标签（忽略大小写）；
   * - mode / style / template：按生成参数快照精确筛选（template 为模板 id）；hasParams=true 只看带生成参数的素材；
   * - 同时返回 stats（全库统计）、tags（当前分类的标签分面）与 paramFacets（当前分类的生成参数分面），均不受 q / tag 等筛选影响。
   */
  async function list({ kind = '', q = '', tag = '', mode = '', style = '', template = '', hasParams = false } = {}) {
    const items = await allItems();
    const stats = summarize(items);
    const type = kind === 'image' || kind === 'video' ? kind : '';
    const tagKey = cleanTag(tag).toLowerCase();
    const modeKey = PARAM_MODES.includes(String(mode || '').trim()) ? String(mode).trim() : '';
    const styleKey = STYLE_IDS.includes(String(style || '').trim()) ? String(style).trim() : '';
    const templateKey = String(template || '').trim().slice(0, 64);
    const onlyWithParams = hasParams === true || hasParams === 1 || hasParams === '1' || hasParams === 'true';
    const terms = String(q || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
    const inKind = items.filter((it) => !type || it.kind === type);
    const facet = new Map();
    const modeFacet = new Map();
    const styleFacet = new Map();
    const templateFacet = new Map();
    let withParams = 0;
    for (const it of inKind) {
      for (const raw of it.tags) {
        const name = String(raw);
        const key = name.toLowerCase();
        let entry = facet.get(key);
        if (!entry) {
          entry = { name, key, count: 0 };
          facet.set(key, entry);
        }
        entry.count += 1;
      }
      const p = it.params;
      if (!p || typeof p !== 'object') continue;
      withParams += 1;
      if (p.mode) modeFacet.set(p.mode, (modeFacet.get(p.mode) || 0) + 1);
      if (p.style && p.style !== 'none') styleFacet.set(p.style, (styleFacet.get(p.style) || 0) + 1);
      if (p.template?.id) {
        const key = String(p.template.id);
        let entry = templateFacet.get(key);
        if (!entry) {
          entry = { id: key, name: p.template.name || key, count: 0 };
          templateFacet.set(key, entry);
        }
        entry.count += 1;
      }
    }
    const tags = [...facet.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN'));
    const facetSort = (a, b) => b.count - a.count || a.value.localeCompare(b.value);
    const paramFacets = {
      withParams,
      modes: [...modeFacet.entries()].map(([value, count]) => ({ value, count })).sort(facetSort),
      styles: [...styleFacet.entries()].map(([value, count]) => ({ value, count })).sort(facetSort),
      templates: [...templateFacet.values()].sort(
        (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN')
      ),
    };
    const filtered = inKind
      .filter((it) => !tagKey || it.tags.some((t) => String(t).toLowerCase() === tagKey))
      .filter((it) => !modeKey || it.params?.mode === modeKey)
      .filter((it) => !styleKey || (it.params?.style || '') === styleKey)
      .filter((it) => !templateKey || it.params?.template?.id === templateKey)
      .filter((it) => !onlyWithParams || Boolean(it.params))
      .filter((it) => !terms.length || matchTerms(it, terms))
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    return { items: filtered, stats, tags, paramFacets };
  }

  /** 修改素材信息：name（显示名称）、tags（完整标签数组）与 params（生成参数快照，传 null 清除），至少传一项 */
  async function update(id, input = {}) {
    const item = await readMeta(id);
    const payload = input && typeof input === 'object' ? input : {};
    const renaming = payload.name !== undefined;
    const tagging = payload.tags !== undefined;
    const paraming = payload.params !== undefined;
    if (!renaming && !tagging && !paraming) throw new Error('请提供要修改的名称、标签或生成参数');
    if (renaming) {
      const name = safeName(payload.name, '');
      if (!name) throw new Error('素材名称不能为空');
      // 重命名时如果用户没带扩展名，保留原扩展名，避免下载和导入时类型丢失
      const hasExt = /\.[a-z0-9]{2,5}$/i.test(name);
      item.name = hasExt ? name : `${name}${item.ext || ''}`;
    }
    if (tagging) item.tags = normalizeTags(payload.tags);
    if (paraming) {
      const params = normalizeParams(payload.params);
      if (params) item.params = params;
      else delete item.params;
    }
    item.updatedAt = Date.now();
    return withDefaults(await writeMeta(item));
  }

  /** 读取单个素材元数据（归属校验由 readMeta 完成） */
  async function get(id) {
    return readMeta(id);
  }

  async function remove(id) {
    const item = await readMeta(id);
    await cleanup(id);
    return { id: item.id };
  }

  /** 按给定 ID 顺序返回仍然存在的素材元数据；不存在或无效 ID 自动跳过。 */
  async function getItems(ids = []) {
    await ready;
    const input = Array.isArray(ids) ? ids : [];
    const seen = new Set();
    const result = [];
    for (const raw of input) {
      const id = String(raw || '');
      if (!idPattern.test(id) || seen.has(id)) continue;
      seen.add(id);
      try {
        result.push(await readMeta(id));
      } catch {
        // 已删除的素材直接跳过
      }
    }
    return result;
  }

  /** 读取素材文件的完整字节（供批量处理等本地模块使用，不做 HTTP 响应）。 */
  async function readMedia(id) {
    const item = await readMeta(id);
    try {
      const buffer = await readFile(filePath(id));
      return { buffer, item };
    } catch {
      throw new Error('素材文件不存在');
    }
  }

  /** 读取缩略图字节；没有缩略图或文件缺失时返回 null。 */
  async function readThumb(id) {
    const item = await readMeta(id);
    if (!item.thumb) return null;
    const file = `${id}${item.thumb === '.jpg' ? '.jpg' : '.webp'}`;
    try {
      const buffer = await readFile(path.join(thumbsDir, file));
      return { buffer, mime: item.thumb === '.jpg' ? 'image/jpeg' : 'image/webp' };
    } catch {
      return null;
    }
  }

  /** 把多个素材打包为 ZIP（Store 无压缩，流式输出）下载 */
  async function archive(ids, res) {
    await ready;
    const list = [...new Set((Array.isArray(ids) ? ids : []).map((v) => String(v || '').trim()))].filter((id) =>
      idPattern.test(id)
    );
    if (!list.length) throw new Error('请选择要下载的素材');
    if (list.length > 500) throw new Error('一次最多打包下载 500 个素材，请分批选择');
    // 先验证全部归属再发出 ZIP 响应；混入他人 ID 时整包拒绝。
    const items = await Promise.all(list.map((id) => readMeta(id)));
    if (!items.length) throw new Error('所选素材不存在或已被删除');
    const used = new Set();
    const entries = [];
    let totalBytes = 0;
    for (const item of items) {
      const target = filePath(item.id);
      let info;
      try {
        info = await stat(target);
      } catch {
        throw new Error(`素材文件不存在：${item.name}`);
      }
      totalBytes += info.size;
      if (totalBytes > 0xf0000000) throw new Error('所选素材总大小超过 4 GB，请分批打包下载');
      let crc = 0;
      for await (const chunk of createReadStream(target)) crc = crc32Update(crc, chunk);
      const name = uniqueZipName(item.name, used);
      entries.push({
        item,
        target,
        size: info.size,
        crc,
        nameBuf: Buffer.from(name, 'utf8'),
        dos: dosDateTime(new Date(item.updatedAt || item.createdAt || Date.now())),
      });
    }
    const now = new Date();
    const p = (n) => String(n).padStart(2, '0');
    const zipName = `tatum-library-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}.zip`;
    res.writeHead(200, {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(zipName)}`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    const write = (buf) =>
      new Promise((resolve, reject) => {
        if (res.destroyed) {
          reject(new Error('下载已取消'));
          return;
        }
        if (res.write(buf)) {
          resolve();
          return;
        }
        const onDrain = () => {
          res.off('close', onClose);
          resolve();
        };
        const onClose = () => {
          res.off('drain', onDrain);
          reject(new Error('下载已取消'));
        };
        res.once('drain', onDrain);
        res.once('close', onClose);
      });
    try {
      let offset = 0;
      const centers = [];
      for (const entry of entries) {
        const head = zipLocalHeader(entry.nameBuf, entry.crc, entry.size, entry.dos);
        await write(head);
        const headOffset = offset;
        offset += head.length;
        for await (const chunk of createReadStream(entry.target)) {
          await write(chunk);
          offset += chunk.length;
        }
        centers.push({ ...entry, offset: headOffset });
      }
      const cdStart = offset;
      for (const entry of centers) {
        const central = zipCentralHeader(entry.nameBuf, entry.crc, entry.size, entry.dos, entry.offset);
        await write(central);
        offset += central.length;
      }
      await write(zipEnd(entries.length, offset - cdStart, cdStart));
      res.end();
    } catch (err) {
      if (!res.destroyed) res.destroy();
      throw err;
    }
  }

  async function media(req, res, id, download = false) {
    const item = await readMeta(id);
    const target = filePath(id);
    let size;
    try {
      size = (await stat(target)).size;
    } catch {
      throw new Error('素材文件不存在');
    }
    let start = 0;
    let end = size - 1;
    let status = 200;
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (!match || (!match[1] && !match[2])) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
      end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
      if (start > end || start >= size) {
        res.writeHead(416, { 'Content-Range': `bytes */${size}` });
        res.end();
        return;
      }
      status = 206;
    }
    const filename = /\.[a-z0-9]{2,5}$/i.test(item.name) ? item.name : `${item.name}${item.ext || ''}`;
    const headers = {
      'Content-Type': download ? 'application/octet-stream' : item.mime || 'application/octet-stream',
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    };
    if (status === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (download) {
      headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
    }
    res.writeHead(status, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await pipeline(createReadStream(target, { start, end }), res);
  }

  async function thumb(req, res, id) {
    const item = await readMeta(id);
    const ext = item.thumb;
    if (!ext) {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: '该素材没有缩略图' }));
      return;
    }
    const target = path.join(thumbsDir, `${id}${ext === '.jpg' ? '.jpg' : '.webp'}`);
    let info;
    try {
      info = await stat(target);
    } catch {
      res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify({ error: '缩略图不存在' }));
      return;
    }
    res.writeHead(200, {
      'Content-Type': ext === '.jpg' ? 'image/jpeg' : 'image/webp',
      'Content-Length': info.size,
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'same-origin',
    });
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await pipeline(createReadStream(target), res);
  }

  return { upload, ingest, getItems, readMedia, readThumb, list, update, get, remove, archive, media, thumb };
}
