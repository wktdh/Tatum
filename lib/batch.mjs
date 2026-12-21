// 本地批量队列：用户选定输入/输出文件夹，由本地 Node 服务读取图片、
// 以多路并发调用图片模型逐张处理，结果直接写入输出文件夹。
// 每个文件的状态持久化在 data/batch.json，服务重启后可继续跑未完成的部分。
//
// 约定：
// - 每张图片独立调用一次模型（等价于界面里的「逐张处理 + 原图尺寸」）；
// - 只接受本地页面调用（校验由 server.mjs 负责），不暴露到公网；
// - 进度与状态每次变更都会落盘，已完成文件默认跳过，避免重复计费。

import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync, renameSync } from 'node:fs';
import { readFile, writeFile, mkdir, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { randomInt } from 'node:crypto';
import { readImageSize, splitDataUrl } from './media.mjs';
import { resizeItemToExact, thumbnailBuffer } from './resize.mjs';
import { STYLE_IDS } from './styles.mjs';
import { normalizeSkillId, buildImagePrompt } from './skills.mjs';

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

let rootDir = '';
let stateFile = '';
let providerFactory = null;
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
    dirIn: '',
    dirOut: '',
    prompt: '',
    negativePrompt: '',
    strength: 0.65,
    style: 'none',
    skill: '',
    skillStyle: '',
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
          state: f.state === 'done' || f.state === 'failed' ? f.state : 'pending',
          out: typeof f.out === 'string' ? f.out : '',
          outDir: typeof f.outDir === 'string' && f.outDir ? f.outDir : raw.dirOut || path.join(raw.dirIn || '', DEFAULT_OUT_SUBDIR),
          error: typeof f.error === 'string' ? f.error : '',
          ms: Number(f.ms) || 0,
          attempts: Number(f.attempts) || 0,
          seed: Number(f.seed) || 0,
          updatedAt: Number(f.updatedAt) || 0,
        }))
    : [];
  const status = raw.status === 'running' ? 'paused' : ['idle', 'paused', 'done'].includes(raw.status) ? raw.status : 'idle';
  return {
    ...base,
    ...raw,
    files,
    status,
    strength: clampStrength(raw.strength),
    style: STYLE_IDS.includes(raw.style) ? raw.style : 'none',
    skill: normalizeSkillId(raw.skill),
    skillStyle: typeof raw.skillStyle === 'string' ? raw.skillStyle.trim().slice(0, 500) : '',
    concurrency: clampConcurrency(raw.concurrency),
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    negativePrompt: typeof raw.negativePrompt === 'string' ? raw.negativePrompt : '',
    dirIn: typeof raw.dirIn === 'string' ? raw.dirIn : '',
    dirOut: typeof raw.dirOut === 'string' ? raw.dirOut : '',
  };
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

export function initBatch(root, { getProvider }) {
  rootDir = root;
  providerFactory = getProvider;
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
  if (state.dirIn) return path.join(state.dirIn, DEFAULT_OUT_SUBDIR);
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

async function processItem(item, provider, token) {
  const started = Date.now();
  const src = path.join(state.dirIn, item.rel);
  if (!item.seed) item.seed = randomInt(1, SEED_MAX);

  let lastErr = null;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    if (token !== runToken) return;
    item.attempts = (item.attempts || 0) + 1;
    try {
      const input = await readFile(src);
      if (input.length > MAX_FILE_BYTES) throw new Error(`文件超过 ${Math.round(MAX_FILE_BYTES / 1048576)}MB 上限`);
      const ext = path.extname(item.rel).toLowerCase();
      const mime = MIME_BY_EXT[ext] || 'image/png';
      const dataUrl = `data:${mime};base64,${input.toString('base64')}`;
      const dims = readImageSize(input);

      const items = await provider.images(
        {
          // 批量每张共用同一个 Skill 与风格锁定，只换图/描述，尽量保持整批画风一致
          prompt: buildImagePrompt({
            prompt: state.prompt,
            style: state.style,
            skill: state.skill,
            skillStyle: state.skillStyle,
            negativePrompt: state.negativePrompt,
            ratio: 'source',
            size: dims,
            // 批量每张单独调用一次模型、只带 1 张参考图，同样加单张出图约束
            singleRef: true,
          }),
          negativePrompt: state.negativePrompt,
          ratio: '1:1',
          sourceSize: dims, // 「原图尺寸」：服务商按自身规则适配
          preserveSource: true,
          count: 1,
          seed: String(item.seed),
          refImages: [dataUrl],
          strength: state.strength,
        },
        () => {}
      );
      if (!Array.isArray(items) || !items.length) throw new Error('模型未返回任何结果');
      const out = await resizeItemToExact(items[0], dims); // 成品尺寸与输入原图保持一致
      const { buffer, mime: outMime } = await resolveOutputBuffer(out);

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

function checkDirs() {
  if (!state.dirIn) throw new Error('请先选择输入文件夹');
  if (!existsSync(state.dirIn)) throw new Error(`输入文件夹不存在：${state.dirIn}`);
  const outDir = effectiveOutDir();
  if (!outDir) throw new Error('请先选择输出文件夹');
}

/** 设置输入或输出文件夹，供系统选择框和手动路径入口使用。 */
export function setBatchDir(target, dir) {
  if (state.status === 'running' || poolRunning) throw new Error('请等待当前处理中的图片完成后再更换文件夹');
  if (target === 'in') {
    const changed = state.dirIn !== dir;
    state.dirIn = dir;
    if (changed) {
      // 更换输入目录：旧的扫描结果作废，等待重新开始
      state.files = [];
      state.status = 'idle';
      state.note = '';
    }
  } else if (target === 'out') {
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

function cleanPrompt(prompt) {
  return String(prompt || '').trim().slice(0, 4000);
}

/** 开始（或首次启动）批量任务 */
export function startBatch(opts = {}) {
  if (state.status === 'running' || poolRunning) throw new Error('批量任务已在运行中');
  checkDirs();

  const prompt = cleanPrompt(opts.prompt ?? state.prompt);
  if (!prompt) throw new Error('请填写提示词');
  state.prompt = prompt;
  state.negativePrompt = String(opts.negativePrompt ?? state.negativePrompt ?? '').trim().slice(0, 2000);
  state.strength = clampStrength(opts.strength ?? state.strength);
  state.style = STYLE_IDS.includes(opts.style) ? opts.style : STYLE_IDS.includes(state.style) ? state.style : 'none';
  if (opts.skill !== undefined) state.skill = normalizeSkillId(opts.skill);
  if (opts.skillStyle !== undefined) state.skillStyle = String(opts.skillStyle || '').trim().slice(0, 500);
  state.concurrency = clampConcurrency(opts.concurrency ?? state.concurrency);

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

  const dirIn = path.resolve(state.dirIn);
  const dirOut = path.resolve(effectiveOutDir());
  let found;
  try {
    found = scanImages(dirIn, dirOut);
  } catch (err) {
    throw new Error(err?.message || '扫描输入文件夹失败');
  }
  if (!found.length) throw new Error('输入文件夹里没有可处理的图片（支持 png / jpg / jpeg / webp）');
  if (dirIn === dirOut) throw new Error('输出文件夹不能与输入文件夹相同，请另选一个文件夹');

  // 同一输入目录重复启动：保留已完成/失败记录，仅补入新文件
  const existing = new Map(state.files.map((f) => [f.rel, f]));
  const files = found.map((rel) => {
    const old = existing.get(rel);
    if (old) return old;
    return { rel, state: 'pending', out: '', error: '', ms: 0, attempts: 0, seed: 0, updatedAt: 0 };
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
  usedOuts = new Set(state.files.filter((f) => f.state === 'done' && f.out).map((f) => f.out));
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
  if (!state.dirIn) throw new Error('请先选择输入文件夹');
  if (!state.prompt) throw new Error('请先填写提示词并点击开始');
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
    dirIn: state.dirIn,
    dirOut: state.dirOut,
    outDir,
    prompt: state.prompt,
    negativePrompt: state.negativePrompt,
    strength: state.strength,
    style: state.style,
    skill: state.skill,
    skillStyle: state.skillStyle,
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
      .map((f) => ({ rel: f.rel, state: f.state, out: f.out, ms: f.ms, error: f.error, updatedAt: f.updatedAt })),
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
