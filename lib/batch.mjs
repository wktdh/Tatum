// 本地批量队列：用户选定输入来源（本地文件夹 / 素材库）与输出位置（文件夹 / 素材库），
// 由本地 Node 服务读取图片、以多路并发调用图片模型逐张处理，结果写入输出文件夹或回存素材库。
// 每个文件的状态持久化在 data/batch.json，服务重启后可继续跑未完成的部分。
//
// 约定：
// - 每张图片独立调用一次模型（等价于界面里的「逐张处理 + 原图尺寸」）；
// - 只接受本地页面调用（校验由 server.mjs 负责），不暴露到公网；
// - 进度与状态每次变更都会落盘，已完成文件默认跳过，避免重复计费；
// - 素材库只处理图片类素材（视频素材不会被选中）。

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { readFile, writeFile, mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { readImageSize, splitDataUrl } from './media.mjs';
import { resizeItemToExact, thumbnailBuffer, loadSharp } from './resize.mjs';
import { STYLE_IDS } from './styles.mjs';
import { normalizeSkillId, buildImagePrompt } from './skills.mjs';
import { getTemplate, resolveTemplate, applyTemplateExtraPrompt } from './templates.mjs';
import { ownerId } from './identity.mjs';
import { wantsTransparentBackground } from './image-edit.mjs';

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp']);
const MIME_BY_EXT = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
};
const OUT_EXT = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp' };
const MAX_FILE_BYTES = 40 * 1024 * 1024; // 单张参考图上限
const MAX_ATTEMPTS = 4; // 单张最多尝试次数（含首次）
const RETRY_DELAYS = [1500, 4000, 9000];
const CONCURRENCY_MIN = 1;
const CONCURRENCY_MAX = 10;
const CONCURRENCY_DEFAULT = 6;
const SEED_MAX = 2147483647;
const DEFAULT_OUT_SUBDIR = 'tatum-batch-out';
const LIB_ID_PATTERN = /^[a-f0-9-]{36}$/;

let rootDir = '';
let stateFile = '';
let providerFactory = null;
let library = null;
let state = defaultState();
let saveTimer = null;

const activeSet = new Map(); // rel -> startedAt
let usedOuts = new Set(); // 本轮已占用的输出相对路径（含已完成结果与输入相对路径），同步防重名
let runToken = 0;
let runLimit = null; // 本次运行最多处理多少张；null = 不限
let runDone = 0;
let poolRunning = false;

function defaultState() {
  return {
    version: 1,
    inSource: 'folder', // folder | library
    outMode: 'folder', // folder | library
    libIds: [], // 素材库输入：选中的图片素材 ID（保持选择顺序）
    dirIn: '',
    dirOut: '',
    prompt: '',
    negativePrompt: '',
    strength: 0.65,
    style: 'none',
    skill: '',
    skillStyle: '',
    // 作图模板：选中后整批共用同一份组装提示词与模板快照
    templateId: '',
    templateValues: {},
    templateSnapshot: null,
    resolvedPrompt: '',
    resolvedNegativePrompt: '',
    templateQuality: '',
    concurrency: CONCURRENCY_DEFAULT,
    status: 'idle', // idle | running | paused | done
    files: [], // [{ rel, state: 'pending'|'done'|'failed', out, error, ms, attempts, seed, updatedAt }]
    createdAt: 0,
    startedAt: 0,
    finishedAt: 0,
    lastRunAt: 0,
    note: '',
  };
}

function normalizeLoaded(raw) {
  const base = defaultState();
  if (!raw || typeof raw !== 'object') return base;
  const files = Array.isArray(raw.files)
    ? raw.files
        .filter((f) => f && typeof f.rel === 'string')
        .map((f) => ({
          rel: f.rel,
          libId: typeof f.libId === 'string' ? f.libId : '',
          state: f.state === 'done' || f.state === 'failed' ? f.state : 'pending',
          out: typeof f.out === 'string' ? f.out : '',
          outTarget: f.outTarget === 'library' ? 'library' : 'folder',
          outDir: typeof f.outDir === 'string' && f.outDir ? f.outDir : raw.dirOut || path.join(raw.dirIn || '', DEFAULT_OUT_SUBDIR),
          error: typeof f.error === 'string' ? f.error : '',
          ms: Number(f.ms) || 0,
          attempts: Number(f.attempts) || 0,
          seed: Number(f.seed) || 0,
          template: f.template && typeof f.template === 'object' && !Array.isArray(f.template) ? f.template : null,
          updatedAt: Number(f.updatedAt) || 0,
        }))
    : [];
  const status = raw.status === 'running' ? 'paused' : ['idle', 'paused', 'done'].includes(raw.status) ? raw.status : 'idle';
  const libIds = Array.isArray(raw.libIds)
    ? [...new Set(raw.libIds.filter((id) => typeof id === 'string' && LIB_ID_PATTERN.test(id)))]
    : [];
  return {
    ...base,
    ...raw,
    inSource: raw.inSource === 'library' ? 'library' : 'folder',
    outMode: raw.outMode === 'library' ? 'library' : 'folder',
    libIds,
    files,
    status,
    strength: clampStrength(raw.strength),
    style: STYLE_IDS.includes(raw.style) ? raw.style : 'none',
    skill: normalizeSkillId(raw.skill),
    skillStyle: typeof raw.skillStyle === 'string' ? raw.skillStyle.trim().slice(0, 500) : '',
    templateId: typeof raw.templateId === 'string' ? raw.templateId.trim().slice(0, 64) : '',
    templateValues: normalizeTemplateValues(raw.templateValues),
    templateSnapshot:
      raw.templateSnapshot && typeof raw.templateSnapshot === 'object' && !Array.isArray(raw.templateSnapshot)
        ? raw.templateSnapshot
        : null,
    resolvedPrompt: typeof raw.resolvedPrompt === 'string' ? raw.resolvedPrompt : '',
    resolvedNegativePrompt: typeof raw.resolvedNegativePrompt === 'string' ? raw.resolvedNegativePrompt : '',
    templateQuality: ['auto', 'low', 'medium', 'high'].includes(raw.templateQuality) ? raw.templateQuality : '',
    concurrency: clampConcurrency(raw.concurrency),
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    negativePrompt: typeof raw.negativePrompt === 'string' ? raw.negativePrompt : '',
    dirIn: typeof raw.dirIn === 'string' ? raw.dirIn : '',
    dirOut: typeof raw.dirOut === 'string' ? raw.dirOut : '',
  };
}

function normalizeTemplateValues(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 32) break;
    if (!/^[a-z][a-z0-9_]{1,31}$/.test(key)) continue;
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 1000);
    else if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value;
      else continue;
    } else if (typeof value === 'boolean') out[key] = value;
    else continue;
    count++;
  }
  return out;
}

function clampStrength(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0.65;
  // 与创作页「改写幅度」滑块保持一致：0.2–0.95
  return Math.max(0.2, Math.min(0.95, n));
}

function clampConcurrency(v) {
  const n = Math.round(Number(v) || CONCURRENCY_DEFAULT);
  return Math.max(CONCURRENCY_MIN, Math.min(CONCURRENCY_MAX, n));
}

export function initBatch(root, { getProvider, library: libraryApi }) {
  rootDir = root;
  providerFactory = getProvider;
  library = libraryApi;
  stateFile = path.join(root, 'data', 'batch.json');
  try {
    if (existsSync(stateFile)) {
      const raw = JSON.parse(readFileSync(stateFile, 'utf8'));
      state = normalizeLoaded(raw);
    } else {
      state = defaultState();
    }
  } catch (err) {
    console.warn('[batch] 读取批量进度失败，已重置：', err.message);
    state = defaultState();
  }
  // 上次进程退出时若有运行中的任务，标记为已暂停，等待用户继续
  if (state.status === 'running') state.status = 'paused';
  // 模板已被删除/不可见时降级为纯提示词模式，保留当时组装的最终提示词，避免重启后无法继续
  if (state.templateId) {
    let visible = true;
    try {
      getTemplate(state.templateId, ownerId());
    } catch {
      visible = false;
    }
    if (!visible) {
      const fallbackPrompt = state.resolvedPrompt || state.prompt;
      const fallbackNegative = state.negativePrompt || state.resolvedNegativePrompt || '';
      clearResolvedTemplate();
      state.prompt = String(fallbackPrompt || '').slice(0, 4000);
      state.negativePrompt = fallbackNegative.slice(0, 2000);
    } else if (state.status === 'paused' && !state.resolvedPrompt) {
      refreshResolvedTemplate();
    }
  }
  activeSet.clear();
  persist(true);
}

function persist(force = false) {
  if (!stateFile) return;
  if (!force) {
    if (saveTimer) return;
    saveTimer = setTimeout(() => {
      saveTimer = null;
      persist(true);
    }, 700);
    saveTimer.unref?.();
    return;
  }
  if (saveTimer) {
    clearTimeout(saveTimer);
    saveTimer = null;
  }
  try {
    mkdirSync(path.dirname(stateFile), { recursive: true });
    const tmp = `${stateFile}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(state)}\n`, 'utf8');
    renameSync(tmp, stateFile);
  } catch (err) {
    console.warn('[batch] 保存批量进度失败：', err.message);
  }
}

function isImageFile(name) {
  return IMAGE_EXT.has(path.extname(name).toLowerCase());
}

/**
 * 读取图片的显示尺寸（考虑 EXIF Orientation 旋转：手机竖拍图存储像素与显示宽高相反）。
 * sharp 读取失败时回退到文件头解析；无法识别时返回 null，由服务商按默认画幅出图。
 */
async function orientedImageSize(buffer) {
  const raw = readImageSize(buffer);
  try {
    const sharp = await loadSharp();
    const meta = await sharp(buffer, { failOn: 'none' }).metadata();
    const width = Number(meta.width) || raw?.width || 0;
    const height = Number(meta.height) || raw?.height || 0;
    if (!width || !height) return raw;
    // EXIF Orientation 5–8 表示需要旋转 90°/270°，显示宽高互换
    if (meta.orientation >= 5 && meta.orientation <= 8) return { width: height, height: width };
    return { width, height };
  } catch {
    return raw;
  }
}

/** 递归扫描文件夹（跳过输出目录、隐藏目录、符号链接），返回相对路径列表 */
function scanImages(dirIn, dirOut) {
  const result = [];
  const outAbs = dirOut ? path.resolve(dirOut) : '';
  const walk = (absDir, relDir) => {
    let entries;
    try {
      entries = readdirSync(absDir, { withFileTypes: true });
    } catch (err) {
      throw new Error(`无法读取文件夹「${absDir}」：${err.message}`);
    }
    for (const entry of entries) {
      const abs = path.join(absDir, entry.name);
      const rel = relDir ? path.join(relDir, entry.name) : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue;
        if (outAbs && path.resolve(abs) === outAbs) continue;
        walk(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue;
      if (entry.name.startsWith('.')) continue;
      if (isImageFile(entry.name)) result.push(rel);
    }
  };
  walk(dirIn, '');
  result.sort((a, b) => a.localeCompare(b, 'zh-Hans-CN'));
  return result;
}

function effectiveOutDir() {
  if (state.dirOut) return state.dirOut;
  // 默认输出到「输入文件夹 / tatum-batch-out」只适用于文件夹输入；素材库输入必须显式选择输出文件夹
  if (state.inSource === 'folder' && state.dirIn) return path.join(state.dirIn, DEFAULT_OUT_SUBDIR);
  return '';
}

function isRetryable(err) {
  const status = Number(err?.status) || 0;
  if (status === 408 || status === 409 || status === 425 || status === 429) return true;
  if (status >= 500 && status <= 599) return true;
  const msg = String(err?.message || '').toLowerCase();
  if (status >= 400 && status < 500) return false;
  return /fetch failed|network|timeout|timed out|econn|socket|terminated|aborted|rate limit|too many requests/.test(msg);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function outputRelFor(rel, mime, usedSet, outDir) {
  const ext = OUT_EXT[mime] || '.png';
  const srcExt = path.extname(rel);
  const stem = srcExt ? rel.slice(0, -srcExt.length) : rel;
  const free = (name) => !usedSet.has(name) && !existsSync(path.join(outDir, name));
  let candidate = `${stem}${ext}`;
  if (free(candidate)) return candidate;
  for (let i = 2; i < 10000; i++) {
    const next = `${stem}-${i}${ext}`;
    if (free(next)) return next;
  }
  throw new Error('同名输出文件过多，无法命名');
}

async function resolveOutputBuffer(item) {
  const { dataUrl, mime } = item;
  if (dataUrl.startsWith('data:')) {
    const parts = splitDataUrl(dataUrl);
    if (!parts) throw new Error('模型返回的数据格式无法识别');
    return { buffer: Buffer.from(parts.base64, 'base64'), mime: parts.mime };
  }
  if (/^https?:\/\//.test(dataUrl)) {
    const res = await fetch(dataUrl);
    if (!res.ok) throw new Error(`下载生成结果失败：HTTP ${res.status}`);
    const type = res.headers.get('content-type')?.split(';')[0] || 'image/png';
    return { buffer: Buffer.from(await res.arrayBuffer()), mime: type };
  }
  throw new Error('模型未返回图片数据');
}

function libraryOutputName(rel, mime) {
  const ext = OUT_EXT[mime] || '.png';
  const srcExt = path.extname(rel);
  const stem = srcExt ? rel.slice(0, -srcExt.length) : rel;
  return `${stem}${ext}`;
}

/** 批量输出的生成参数快照（随素材入库，供素材库参数反查与「复用参数」恢复） */
function libraryParamsFor(item, promptText, negativeText, provider) {
  const snapshot =
    state.templateSnapshot && typeof state.templateSnapshot === 'object' && state.templateSnapshot.id
      ? state.templateSnapshot
      : null;
  const params = {
    version: 1,
    source: 'batch',
    mode: 'image2image',
    prompt: state.prompt || '',
    promptFinal: promptText || '',
    negativePrompt: state.negativePrompt || '',
    negativeFinal: negativeText || '',
    style: state.style || 'none',
    skill: state.skill || '',
    skillStyle: state.skillStyle || '',
    ratio: 'source',
    count: 1,
    seed: String(item.seed || ''),
    strength: state.strength,
    quality: state.templateId && state.resolvedPrompt ? state.templateQuality || '' : '',
    perRef: false,
    refCount: 1,
    providerId: provider?.id || '',
    provider: provider?.short || provider?.label || '',
  };
  if (snapshot) {
    params.template = { id: snapshot.id, name: snapshot.name || '', version: snapshot.version || 1 };
    const values = snapshot.values || state.templateValues;
    if (values && typeof values === 'object' && !Array.isArray(values)) params.templateValues = values;
  }
  return params;
}

async function processItem(item, provider, token) {
  const started = Date.now();
  const fromLibrary = state.inSource === 'library';
  if (!item.seed) item.seed = randomInt(1, SEED_MAX);

  let lastErr = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (token !== runToken) return;
    item.attempts = (item.attempts || 0) + 1;
    try {
      let input;
      let mime;
      if (fromLibrary) {
        if (!library) throw new Error('素材库不可用');
        const got = await library.readMedia(item.libId);
        input = got.buffer;
        mime = got.item.mime || 'image/png';
      } else {
        input = await readFile(path.join(state.dirIn, item.rel));
        const ext = path.extname(item.rel).toLowerCase();
        mime = MIME_BY_EXT[ext] || 'image/png';
      }
      if (input.length > MAX_FILE_BYTES) throw new Error(`文件超过 ${Math.round(MAX_FILE_BYTES / 1048576)}MB 上限`);
      const dataUrl = `data:${mime};base64,${input.toString('base64')}`;
      // 按显示方向取原图尺寸（带 EXIF 旋转的手机照片宽高需互换），成品也按该尺寸还原
      const dims = await orientedImageSize(input);
      const useTemplate = Boolean(state.templateId && state.resolvedPrompt);
      if (state.templateSnapshot) item.template = state.templateSnapshot;

      const promptText = useTemplate
        ? state.resolvedPrompt
        : buildImagePrompt({
            prompt: state.prompt,
            style: state.style,
            skill: state.skill,
            skillStyle: state.skillStyle,
            negativePrompt: state.negativePrompt,
            ratio: 'source',
            size: dims,
            // 批量每张单独调用一次模型、只带 1 张参考图，同样加单张出图约束
            singleRef: true,
          });
      const negativeText = useTemplate ? state.resolvedNegativePrompt : state.negativePrompt;

      const items = await provider.images(
        {
          // 批量每张共用同一个 Skill / 模板与风格锁定，只换图/描述，尽量保持整批画风一致
          prompt: promptText,
          negativePrompt: negativeText,
          transparentBackground: wantsTransparentBackground(promptText, negativeText),
          ratio: '1:1',
          sourceSize: dims, // 「原图尺寸」：服务商按自身规则适配
          preserveSource: true,
          count: 1,
          seed: String(item.seed),
          refImages: [dataUrl],
          strength: state.strength,
          ...(useTemplate && state.templateQuality ? { quality: state.templateQuality } : {}),
        },
        () => {}
      );
      if (!Array.isArray(items) || !items.length) throw new Error('模型未返回任何结果');
      const out = await resizeItemToExact(items[0], dims); // 成品尺寸与输入原图保持一致
      const { buffer, mime: outMime } = await resolveOutputBuffer(out);

      if (state.outMode === 'library') {
        if (!library) throw new Error('素材库不可用');
        const saved = await library.ingest(buffer, libraryOutputName(item.rel, outMime), outMime, {
          params: libraryParamsFor(item, promptText, negativeText, provider),
        });
        item.state = 'done';
        item.out = saved.id;
        item.outTarget = 'library';
        item.outDir = '';
        item.error = '';
        item.ms = Date.now() - started;
        item.updatedAt = Date.now();
        persist();
        return;
      }

      // 目标文件名：保留目录结构；保留输入目录的相对路径结构，重名时自动追加序号
      const outDir = effectiveOutDir();
      const reserved = new Set(usedOuts);
      for (const f of state.files) {
        if (f !== item) reserved.add(f.rel);
      }
      const relOut = outputRelFor(item.rel, outMime, reserved, outDir);
      usedOuts.add(relOut);
      const target = path.join(outDir, relOut);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, buffer);

      item.state = 'done';
      item.out = relOut;
      item.outTarget = 'folder';
      item.outDir = outDir;
      item.error = '';
      item.ms = Date.now() - started;
      item.updatedAt = Date.now();
      persist();
      return;
    } catch (err) {
      lastErr = err;
      item.error = err?.message || String(err);
      item.updatedAt = Date.now();
      const retryable = isRetryable(err);
      const canRetry = retryable && attempt < MAX_ATTEMPTS - 1;
      if (!canRetry) break;
      if (state.status !== 'running' || token !== runToken) {
        // 暂停 / 重置：回到待处理，恢复后重新尝试
        item.state = 'pending';
        persist(true);
        return;
      }
      persist();
      await sleep(RETRY_DELAYS[Math.min(attempt, RETRY_DELAYS.length - 1)]);
    }
  }

  item.state = 'failed';
  item.ms = Date.now() - started;
  item.error = lastErr?.message || '生成失败';
  item.updatedAt = Date.now();
  persist();
}

async function worker(token) {
  while (state.status === 'running' && token === runToken) {
    if (runLimit !== null && runDone >= runLimit) break; // 本次试跑额度已用完：等待进行中的图片收尾
    const item = state.files.find((f) => f.state === 'pending' && !activeSet.has(f.rel));
    if (!item) break;
    activeSet.set(item.rel, Date.now());
    runDone++;
    try {
      const provider = providerFactory();
      await processItem(item, provider, token);
    } catch (err) {
      // 极端情况（服务商模块初始化失败等）：本张记为失败，不拖垮整批
      item.state = 'failed';
      item.error = err?.message || String(err);
      item.ms = 0;
      item.updatedAt = Date.now();
      persist();
    } finally {
      activeSet.delete(item.rel);
    }
  }
}

async function startPool() {
  if (poolRunning) return;
  poolRunning = true;
  const token = runToken;
  try {
    const workers = Array.from({ length: state.concurrency }, () => worker(token));
    await Promise.all(workers);
  } finally {
    poolRunning = false;
    if (token === runToken && state.status === 'running') {
      const pending = state.files.filter((f) => f.state === 'pending').length;
      if (runLimit !== null && runDone >= runLimit) {
        state.status = 'paused';
        state.finishedAt = Date.now();
        state.note = `试跑 ${runLimit} 张已结束，剩余 ${pending} 张待处理`;
        persist(true);
      } else if (pending === 0) {
        state.status = 'done';
        state.finishedAt = Date.now();
        state.note = '';
        persist(true);
      }
    }
  }
}

function checkTargets() {
  if (state.inSource === 'library') {
    if (!state.libIds.length) throw new Error('请先从素材库选择要处理的图片');
  } else {
    if (!state.dirIn) throw new Error('请先选择输入文件夹');
    if (!existsSync(state.dirIn)) throw new Error(`输入文件夹不存在：${state.dirIn}`);
  }
  if (state.outMode === 'library') return;
  const outDir = effectiveOutDir();
  if (!outDir) throw new Error('请先选择输出文件夹');
  if (state.inSource === 'folder' && state.dirIn && path.resolve(state.dirIn) === path.resolve(outDir)) {
    throw new Error('输出文件夹不能与输入文件夹相同，请另选一个文件夹');
  }
}

/** 清空当前队列与进度，但保留输入/输出选择与参数。调用前需确认任务未在运行。 */
function clearQueue() {
  state.files = [];
  state.status = 'idle';
  state.startedAt = 0;
  state.finishedAt = 0;
  state.createdAt = 0;
  state.note = '';
  runToken++;
  runLimit = null;
  runDone = 0;
  activeSet.clear();
  usedOuts = new Set();
}

/** 设置输入或输出文件夹，供系统选择框和手动路径入口使用。 */
export function setBatchDir(target, dir) {
  if (state.status === 'running' || poolRunning) throw new Error('请等待当前处理中的图片完成后再更换文件夹');
  if (target === 'in') {
    const changed = state.inSource !== 'folder' || state.dirIn !== dir;
    state.inSource = 'folder';
    state.dirIn = dir;
    if (changed) clearQueue();
  } else if (target === 'out') {
    state.outMode = 'folder';
    state.dirOut = dir;
    if (state.status !== 'running' && state.files.some((f) => f.state === 'done')) {
      state.note = '已更换输出文件夹，之前已完成的图片会跳过，新结果写入新文件夹';
    }
  } else {
    throw new Error('无效的文件夹类型');
  }
  persist(true);
  return publicState();
}

/** 切换输入来源（本地文件夹 / 素材库）；切换会清空当前队列，选择本身保留。 */
export function setBatchSource(source) {
  if (state.status === 'running' || poolRunning) throw new Error('请等待当前处理中的图片完成后再切换输入来源');
  if (source !== 'folder' && source !== 'library') throw new Error('无效的输入来源');
  if (state.inSource === source) return publicState();
  state.inSource = source;
  clearQueue();
  persist(true);
  return publicState();
}

/** 切换输出位置（本地文件夹 / 素材库）；已完成记录保持不变，新结果写入新位置。 */
export function setBatchOutMode(mode) {
  if (state.status === 'running' || poolRunning) throw new Error('请等待当前处理中的图片完成后再切换输出位置');
  if (mode !== 'folder' && mode !== 'library') throw new Error('无效的输出位置');
  if (state.outMode === mode) return publicState();
  state.outMode = mode;
  if (state.files.some((f) => f.state === 'done')) {
    state.note =
      mode === 'library'
        ? '已切换为输出到素材库：之前已完成的图片会跳过，新结果存入素材库'
        : '已切换为输出到文件夹：之前已完成的图片会跳过，新结果写入文件夹';
  } else {
    state.note = '';
  }
  persist(true);
  return publicState();
}

/** 设置素材库输入：选中的图片素材 ID 列表；切换选择会清空当前队列。 */
export function setBatchLibraryInput(ids) {
  if (state.status === 'running' || poolRunning) throw new Error('请等待当前处理中的图片完成后再更换输入素材');
  if (!Array.isArray(ids)) throw new Error('参数格式错误');
  const next = [];
  const seen = new Set();
  for (const raw of ids) {
    const id = String(raw || '');
    if (!LIB_ID_PATTERN.test(id) || seen.has(id)) continue;
    seen.add(id);
    next.push(id);
  }
  const changed =
    state.inSource !== 'library' || next.length !== state.libIds.length || next.some((id, i) => id !== state.libIds[i]);
  state.inSource = 'library';
  state.libIds = next;
  if (changed) clearQueue();
  persist(true);
  return publicState();
}

/** 读取当前选中的素材库输入 ID（供页面打开选择器时预选）。 */
export function getBatchLibraryInput() {
  return { ids: [...state.libIds] };
}

function cleanPrompt(prompt) {
  return String(prompt || '').trim().slice(0, 4000);
}

/**
 * 解析模板并组装批量共用的最终提示词。
 * - 显式传入的非 none 风格覆盖模板风格后重新组装；
 * - 共享描述 extraPrompt 在正文含 {{prompt}} 时原地替换，否则追加在末尾；
 * - 模板正文含 {{prompt}} 或正文为空时，共享描述必填（与创作页规则一致）。
 * 校验失败抛出中文错误。
 */
function resolveBatchTemplate({ templateId, templateValues, extraPrompt, style }) {
  const id = String(templateId || '').trim().slice(0, 64);
  if (!id) return null;
  let template;
  try {
    template = getTemplate(id, ownerId());
  } catch (err) {
    throw new Error(err?.message || '模板不存在或无权访问');
  }
  if (template.kind !== 'image') throw new Error('当前模板不支持图片生成');
  const templateForResolve = STYLE_IDS.includes(style) && style !== 'none' ? { ...template, style } : template;
  let resolved;
  try {
    resolved = resolveTemplate(templateForResolve, templateValues || {});
  } catch (err) {
    throw new Error(err?.message || '模板参数校验失败');
  }
  const extra = cleanPrompt(extraPrompt);
  const body = String(template.prompt || '');
  const needsExtra = /\{\{\s*prompt\s*\}\}/i.test(body) || !body.trim();
  if (needsExtra && !extra) throw new Error('请填写补充描述');
  const prompt = applyTemplateExtraPrompt(resolved.prompt, extra);
  if (!prompt) throw new Error('模板提示词为空，请先完善模板');
  return {
    templateId: id,
    values: resolved.snapshot.values,
    snapshot: resolved.snapshot,
    prompt,
    negativePrompt: resolved.negativePrompt || '',
    quality: resolved.defaults.quality || '',
    defaults: resolved.defaults || {},
  };
}

/** 清空模板选择与已组装的提示词（保留用户输入的描述、风格等草稿字段） */
function clearResolvedTemplate() {
  state.templateId = '';
  state.templateValues = {};
  state.templateSnapshot = null;
  state.resolvedPrompt = '';
  state.resolvedNegativePrompt = '';
  state.templateQuality = '';
}

/** 草稿阶段尽力重新组装模板提示词：字段未填完时保留草稿并清空组装结果 */
function refreshResolvedTemplate() {
  if (!state.templateId) {
    clearResolvedTemplate();
    return;
  }
  try {
    const resolved = resolveBatchTemplate({
      templateId: state.templateId,
      templateValues: state.templateValues,
      extraPrompt: state.prompt,
      style: state.style,
    });
    state.templateValues = resolved.values;
    state.templateSnapshot = resolved.snapshot;
    state.resolvedPrompt = resolved.prompt;
    state.resolvedNegativePrompt = state.negativePrompt || resolved.negativePrompt;
    state.templateQuality = resolved.quality;
  } catch {
    state.templateSnapshot = null;
    state.resolvedPrompt = '';
    state.resolvedNegativePrompt = '';
    state.templateQuality = '';
  }
}

/** 开始（或首次启动）批量任务 */
export async function startBatch(opts = {}) {
  if (state.status === 'running' || poolRunning) throw new Error('批量任务已在运行中');
  checkTargets();

  const templateId =
    opts.templateId !== undefined ? String(opts.templateId || '').trim().slice(0, 64) : state.templateId;
  const templateValues =
    opts.templateValues !== undefined ? normalizeTemplateValues(opts.templateValues) : state.templateValues;
  const extraPrompt = cleanPrompt(opts.prompt !== undefined ? opts.prompt : state.prompt);
  const nextStyle = STYLE_IDS.includes(opts.style) ? opts.style : STYLE_IDS.includes(state.style) ? state.style : 'none';
  const resolvedTemplate = templateId
    ? resolveBatchTemplate({ templateId, templateValues, extraPrompt, style: nextStyle })
    : null;
  const prompt = resolvedTemplate ? resolvedTemplate.prompt : extraPrompt;
  if (!prompt) throw new Error('请填写提示词');
  state.prompt = extraPrompt;
  state.style = nextStyle;
  state.negativePrompt = String(opts.negativePrompt ?? state.negativePrompt ?? '').trim().slice(0, 2000);
  state.strength = clampStrength(
    opts.strength ??
      (resolvedTemplate && resolvedTemplate.defaults.strength !== undefined
        ? resolvedTemplate.defaults.strength
        : state.strength),
  );
  if (!resolvedTemplate) {
    if (opts.skill !== undefined) state.skill = normalizeSkillId(opts.skill);
    if (opts.skillStyle !== undefined) state.skillStyle = String(opts.skillStyle || '').trim().slice(0, 500);
  }
  state.concurrency = clampConcurrency(opts.concurrency ?? state.concurrency);
  if (resolvedTemplate) {
    state.templateId = resolvedTemplate.templateId;
    state.templateValues = resolvedTemplate.values;
    state.templateSnapshot = resolvedTemplate.snapshot;
    state.resolvedPrompt = prompt;
    state.resolvedNegativePrompt = state.negativePrompt || resolvedTemplate.negativePrompt;
    state.templateQuality = resolvedTemplate.quality;
  } else {
    clearResolvedTemplate();
  }

  let provider;
  try {
    provider = providerFactory();
  } catch (err) {
    throw new Error(err?.message || '图片模型未就绪');
  }
  const imageReady = typeof provider.imageLive === 'function' ? provider.imageLive() : provider.live?.();
  if (typeof imageReady === 'boolean' && !imageReady) {
    throw new Error('请在主页右上角设置中配置图片 API Key 和图像模型 ID');
  }

  const fromLibrary = state.inSource === 'library';
  let found; // [{ rel, libId }]
  if (fromLibrary) {
    if (!library) throw new Error('素材库不可用');
    let items = [];
    try {
      items = await library.getItems(state.libIds);
    } catch (err) {
      throw new Error(err?.message || '读取素材库失败');
    }
    const images = items.filter((it) => it && it.kind === 'image');
    if (!images.length) throw new Error('所选素材已不在素材库中，请重新选择');
    // 清掉已删除的素材 ID，后续恢复任务时保持一致
    state.libIds = images.map((it) => it.id);
    // 显示名在同批内去重：重名素材依次追加 -2、-3
    const usedNames = new Set();
    found = images.map((it) => {
      const base = path.basename(String(it.name || '素材'));
      const dot = base.lastIndexOf('.');
      const stem = dot > 0 ? base.slice(0, dot) : base;
      const ext = dot > 0 ? base.slice(dot) : '';
      let rel = base;
      let n = 2;
      while (usedNames.has(rel)) {
        rel = `${stem}-${n}${ext}`;
        n++;
      }
      usedNames.add(rel);
      return { rel, libId: it.id };
    });
  } else {
    const dirIn = path.resolve(state.dirIn);
    const dirOut = path.resolve(effectiveOutDir());
    try {
      found = scanImages(dirIn, dirOut).map((rel) => ({ rel, libId: '' }));
    } catch (err) {
      throw new Error(err?.message || '扫描输入文件夹失败');
    }
    if (!found.length) throw new Error('输入文件夹里没有可处理的图片（支持 png / jpg / jpeg / webp）');
    if (dirIn === dirOut) throw new Error('输出文件夹不能与输入文件夹相同，请另选一个文件夹');
  }

  // 同一输入重复启动：保留已完成/失败记录，仅补入新素材
  // 文件夹输入按相对路径匹配；素材库输入按素材 ID 匹配（素材改名后继续沿用原记录）
  const existing = new Map();
  for (const f of state.files) {
    if (fromLibrary) {
      if (f.libId) existing.set(f.libId, f);
    } else {
      existing.set(f.rel, f);
    }
  }
  const files = found.map(({ rel, libId }) => {
    const old = fromLibrary ? existing.get(libId) : existing.get(rel);
    if (old) {
      if (old.rel !== rel) old.rel = rel;
      return old;
    }
    return {
      rel,
      libId,
      state: 'pending',
      out: '',
      outTarget: 'folder',
      outDir: '',
      error: '',
      ms: 0,
      attempts: 0,
      seed: 0,
      template: null,
      updatedAt: 0,
    };
  });
  state.files = files;
  if (!state.createdAt) state.createdAt = Date.now();

  const limitNum = Number(opts.limit);
  runLimit = Number.isFinite(limitNum) && limitNum > 0 ? Math.floor(limitNum) : null;

  const pending = state.files.filter((f) => f.state === 'pending').length;
  if (!pending) {
    state.status = 'done';
    state.finishedAt = Date.now();
    state.note = '所有图片都已处理完成；如需重跑可先「重置队列」或重试失败项';
    persist(true);
    return publicState();
  }

  state.status = 'running';
  state.note = '';
  state.startedAt = Date.now();
  state.finishedAt = 0;
  state.lastRunAt = Date.now();
  runDone = 0;
  activeSet.clear();
  usedOuts = new Set(
    state.files.filter((f) => f.state === 'done' && f.out && f.outTarget !== 'library').map((f) => f.out)
  );
  const token = ++runToken;
  persist(true);
  startPool();
  return publicState();
}

export function pauseBatch() {
  if (state.status !== 'running') return publicState();
  state.status = 'paused';
  state.note = '已暂停：进行中的图片会跑完并保存，其余保持待处理';
  persist(true);
  return publicState();
}

export function resumeBatch() {
  if (state.status === 'running') throw new Error('批量任务已在运行中');
  if (state.inSource === 'library') {
    if (!state.libIds.length) throw new Error('请先从素材库选择要处理的图片');
  } else if (!state.dirIn) {
    throw new Error('请先选择输入文件夹');
  }
  if (!state.prompt && !(state.templateId && state.resolvedPrompt)) {
    throw new Error('请先填写提示词或选择模板并点击开始');
  }
  let provider;
  try {
    provider = providerFactory();
  } catch (err) {
    throw new Error(err?.message || '图片模型未就绪');
  }
  const imageReady = typeof provider.imageLive === 'function' ? provider.imageLive() : provider.live?.();
  if (typeof imageReady === 'boolean' && !imageReady) {
    throw new Error('请在主页右上角设置中配置图片 API Key 和图像模型 ID');
  }
  const pending = state.files.filter((f) => f.state === 'pending');
  if (!pending.length) {
    state.status = 'done';
    persist(true);
    return publicState();
  }
  state.status = 'running';
  state.note = '';
  if (!state.startedAt) state.startedAt = Date.now();
  state.finishedAt = 0;
  runLimit = null;
  runDone = 0;
  activeSet.clear();
  if (poolRunning) {
    // 暂停后旧的工作线程仍在收尾：直接恢复运行状态，由它们继续取任务
    persist(true);
    return publicState();
  }
  const token = ++runToken;
  persist(true);
  startPool();
  return publicState();
}

export function retryFailed() {
  const failed = state.files.filter((f) => f.state === 'failed');
  if (!failed.length) throw new Error('没有失败的图片需要重试');
  if (state.status === 'running' || poolRunning) throw new Error('请先暂停当前批量任务');
  for (const f of failed) {
    f.state = 'pending';
    f.error = '';
    f.attempts = 0;
  }
  persist();
  return resumeBatch();
}

export function resetBatch() {
  if (state.status === 'running' || poolRunning) throw new Error('请先暂停批量任务');
  state.files = [];
  state.status = 'idle';
  state.startedAt = 0;
  state.finishedAt = 0;
  state.note = '';
  state.createdAt = 0;
  runToken++;
  activeSet.clear();
  usedOuts = new Set();
  persist(true);
  return publicState();
}

/** 更新参数但不启动（暂存草稿），供界面保存选择 */
export function setBatchOptions(opts = {}) {
  if (state.status === 'running') return publicState();
  if (opts.prompt !== undefined) state.prompt = cleanPrompt(opts.prompt);
  if (opts.negativePrompt !== undefined) state.negativePrompt = String(opts.negativePrompt || '').trim().slice(0, 2000);
  if (opts.strength !== undefined) state.strength = clampStrength(opts.strength);
  if (opts.style !== undefined && STYLE_IDS.includes(opts.style)) state.style = opts.style;
  if (opts.skill !== undefined) state.skill = normalizeSkillId(opts.skill);
  if (opts.skillStyle !== undefined) state.skillStyle = String(opts.skillStyle || '').trim().slice(0, 500);
  if (opts.concurrency !== undefined) state.concurrency = clampConcurrency(opts.concurrency);
  if (opts.templateId !== undefined) {
    const templateId = String(opts.templateId || '').trim().slice(0, 64);
    if (!templateId) {
      clearResolvedTemplate();
    } else {
      // 草稿阶段校验归属；字段未填完不报错，只保留草稿值，开始批量时再严格校验
      let visible = true;
      try {
        getTemplate(templateId, ownerId());
      } catch {
        visible = false;
      }
      if (!visible) {
        // 模板已删除或无权访问：清空选择，避免草稿一直指向不存在的模板
        clearResolvedTemplate();
      } else {
        state.templateId = templateId;
        state.templateValues = normalizeTemplateValues(
          opts.templateValues !== undefined ? opts.templateValues : state.templateValues,
        );
        refreshResolvedTemplate();
      }
    }
  } else if (state.templateId) {
    if (opts.templateValues !== undefined) state.templateValues = normalizeTemplateValues(opts.templateValues);
    // 暂停后修改共享描述/风格/负向词等也会重新组装，保证「继续」使用最新参数
    refreshResolvedTemplate();
  }
  persist();
  return publicState();
}

function batchSummary() {
  let done = 0;
  let failed = 0;
  let pending = 0;
  for (const f of state.files) {
    if (f.state === 'done') done++;
    else if (f.state === 'failed') failed++;
    else pending++;
  }
  const total = state.files.length;
  // 平均单张耗时：只统计已完成的，用于估算剩余时间
  const doneMs = state.files.filter((f) => f.state === 'done' && f.ms > 0).map((f) => f.ms);
  const avgMs = doneMs.length ? doneMs.reduce((a, b) => a + b, 0) / doneMs.length : 0;
  const etaMs = avgMs && pending ? (avgMs * pending) / Math.max(1, state.concurrency) : 0;
  let outDir = '';
  try {
    outDir = effectiveOutDir();
  } catch {}

  const errorCounts = new Map();
  for (const f of state.files) {
    if (f.state !== 'failed') continue;
    const key = f.error || '未知错误';
    errorCounts.set(key, (errorCounts.get(key) || 0) + 1);
  }
  const errors = [...errorCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([message, count]) => ({ message, count }));

  return {
    status: state.status,
    inSource: state.inSource,
    outMode: state.outMode,
    libCount: state.libIds.length,
    dirIn: state.dirIn,
    dirOut: state.dirOut,
    outDir,
    prompt: state.prompt,
    negativePrompt: state.negativePrompt,
    strength: state.strength,
    style: state.style,
    skill: state.skill,
    skillStyle: state.skillStyle,
    templateId: state.templateId,
    templateValues: state.templateValues,
    templateSnapshot: state.templateSnapshot,
    resolvedPrompt: state.templateId ? state.resolvedPrompt : '',
    concurrency: state.concurrency,
    total,
    done,
    failed,
    pending,
    active: activeSet.size,
    activeNames: [...activeSet.keys()].slice(0, 20),
    progress: total ? Math.round(((done + failed) / total) * 1000) / 10 : 0,
    avgMs: Math.round(avgMs),
    etaMs: Math.round(etaMs),
    elapsedMs: state.startedAt ? Math.max(0, (state.finishedAt || Date.now()) - state.startedAt) : 0,
    note: state.note || '',
    recent: state.files
      .filter((f) => f.state === 'done' || f.state === 'failed')
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .slice(0, 20)
      .map((f) => ({
        rel: f.rel,
        libId: f.libId,
        state: f.state,
        out: f.out,
        outTarget: f.outTarget,
        ms: f.ms,
        error: f.error,
        updatedAt: f.updatedAt,
      })),
    failedList: state.files
      .filter((f) => f.state === 'failed')
      .slice(0, 100)
      .map((f) => ({ rel: f.rel, error: f.error })),
    errors,
  };
}

function publicState() {
  return batchSummary();
}

export function getBatchStatus() {
  return batchSummary();
}

/** 只读取当前队列内的图片，兼容从磁盘恢复的旧任务记录。 */
export async function getBatchImage(rel, { kind = 'output', thumbnail = true, version = '' } = {}) {
  if (kind !== 'input' && kind !== 'output') {
    throw Object.assign(new Error('无效的预览类型'), { statusCode: 400 });
  }
  const item = state.files.find((f) => f.rel === rel);
  if (!item || (version && version !== String(item.updatedAt || 0)) || (kind === 'output' && (item.state !== 'done' || !item.out))) {
    throw Object.assign(new Error('图片记录不存在或已更新'), { statusCode: 404 });
  }

  // 素材库输入：直接读取素材库文件，缩略图同样由本地缩略生成
  if (kind === 'input' && state.inSource === 'library') {
    if (!library || !item.libId) throw Object.assign(new Error('素材不存在或已被删除'), { statusCode: 404 });
    let got;
    try {
      got = await library.readMedia(item.libId);
    } catch {
      throw Object.assign(new Error('素材已从素材库删除'), { statusCode: 404 });
    }
    return thumbnail
      ? { buffer: await thumbnailBuffer(got.buffer), mime: 'image/webp' }
      : { buffer: got.buffer, mime: got.item.mime || 'image/png' };
  }

  // 输出到素材库：优先复用素材库缩略图，完整图直接读素材库文件
  if (kind === 'output' && item.outTarget === 'library') {
    if (!library) throw Object.assign(new Error('素材库不可用'), { statusCode: 404 });
    if (thumbnail) {
      const thumb = await library.readThumb(item.out).catch(() => null);
      if (thumb) return thumb;
    }
    let got;
    try {
      got = await library.readMedia(item.out);
    } catch {
      throw Object.assign(new Error('结果素材已从素材库删除'), { statusCode: 404 });
    }
    return thumbnail
      ? { buffer: await thumbnailBuffer(got.buffer), mime: 'image/webp' }
      : { buffer: got.buffer, mime: got.item.mime || 'image/png' };
  }

  const base = kind === 'input' ? state.dirIn : item.outDir || effectiveOutDir();
  const relative = kind === 'input' ? item.rel : item.out;
  const target = path.resolve(base, relative);
  const within = path.relative(path.resolve(base), target);
  if (!within || within === '..' || within.startsWith(`..${path.sep}`) || path.isAbsolute(within) || !isImageFile(target)) {
    throw Object.assign(new Error('无效的图片路径'), { statusCode: 403 });
  }
  try {
    const [realBase, realTarget] = await Promise.all([realpath(base), realpath(target)]);
    const realRelative = path.relative(realBase, realTarget);
    if (!realRelative || realRelative === '..' || realRelative.startsWith(`..${path.sep}`) || path.isAbsolute(realRelative)) {
      throw Object.assign(new Error('图片路径超出所选文件夹'), { statusCode: 403 });
    }
    const info = await stat(realTarget);
    if (!info.isFile()) throw Object.assign(new Error('图片文件不存在'), { statusCode: 404 });
    const buffer = await readFile(realTarget);
    return thumbnail
      ? { buffer: await thumbnailBuffer(buffer), mime: 'image/webp' }
      : { buffer, mime: MIME_BY_EXT[path.extname(target).toLowerCase()] };
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'ENOTDIR') {
      throw Object.assign(new Error('图片文件已移动或删除'), { statusCode: 404 });
    }
    throw err;
  }
}
