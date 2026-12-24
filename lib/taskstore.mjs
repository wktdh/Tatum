// 界面生成任务（/api/generate，source === 'ui'）的落盘存储。
//
// 目录：data/tasks/
//   index.json                 任务元数据索引（不含图片 dataURL 等大字段）
//   results/<taskId>/<n>.json  每个结果项的完整内容（含 dataUrl / frames 等）
//
// 语义：
// - 任务创建 / 开始、完成或失败时由 server.mjs 调用 recordTask() / completeTask()；
// - 启动时 initTaskStore() 读取索引，将上次进程遗留的 queued / running 标记为 failed
//   （「服务重启，任务已中断，请重新提交」），已完成 / 已失败记录保留，结果文件可继续读取；
// - 记录保留 TASK_STORE_TTL_MS（默认 24 小时），启动时与每小时清理过期记录与结果目录；
// - 对外 API 任务（source === 'api'）由 lib/openapi.mjs 单独落盘到 data/api/，本模块忽略。
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const TASK_STORE_TTL_MS = 24 * 60 * 60 * 1000;
export const TASK_RECOVERED_ERROR = '服务重启，任务已中断，请重新提交';
const TASK_RECOVERED_STAGE = '任务已中断';
const INDEX_VERSION = 1;
const UUID_RE = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ITEM_FILE_RE = /^\d+\.json$/;
const STATUSES = ['queued', 'running', 'succeeded', 'failed'];
const KINDS = ['text2image', 'image2image', 'text2video', 'image2video'];
const PERSIST_DEBOUNCE_MS = 300;
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

let storeRoot = '';
let resultsDir = '';
let indexFile = '';
let ttlMs = TASK_STORE_TTL_MS;
let inited = false;
let dirty = false;
let persistTimer = null;
let pruneTimer = null;

/** @type {Map<string, ReturnType<typeof normalizeMeta>>} */
const entries = new Map();

/* ============================================================
   参数摘要（/api/task/:id 的 resolved 与落盘共用）
   ============================================================ */

/** 从任务参数中提炼前端历史/模板展示需要的解析结果；不含参考图、蒙版等大字段 */
export function resolvedFromParams(params = {}) {
  const p = params && typeof params === 'object' ? params : {};
  const out = {
    prompt: typeof p.prompt === 'string' ? p.prompt : '',
    negativePrompt: typeof p.negativePrompt === 'string' ? p.negativePrompt : '',
    ratio: typeof p.ratio === 'string' ? p.ratio : '',
    count: Number.isFinite(Number(p.count)) ? Number(p.count) : 0,
    quality: typeof p.quality === 'string' ? p.quality : '',
    style: typeof p.style === 'string' && p.style ? p.style : 'none',
    skillStyle: typeof p.skillStyle === 'string' ? p.skillStyle : '',
    template: p.template && typeof p.template === 'object' ? p.template : null,
    templateValues: p.templateValues && typeof p.templateValues === 'object' ? p.templateValues : null,
  };
  // strength 可能缺省：缺省时不要写入 null（前端 Number(null) === 0 会误判为显式数值）
  if (p.strength !== undefined && p.strength !== null && Number.isFinite(Number(p.strength))) {
    out.strength = Number(p.strength);
  }
  return out;
}

/* ============================================================
   归一化
   ============================================================ */

function normalizeResolved(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const out = {
    prompt: typeof raw.prompt === 'string' ? raw.prompt : '',
    negativePrompt: typeof raw.negativePrompt === 'string' ? raw.negativePrompt : '',
    ratio: typeof raw.ratio === 'string' ? raw.ratio : '',
    count: Number.isFinite(Number(raw.count)) ? Number(raw.count) : 0,
    quality: typeof raw.quality === 'string' ? raw.quality : '',
    style: typeof raw.style === 'string' && raw.style ? raw.style : 'none',
    skillStyle: typeof raw.skillStyle === 'string' ? raw.skillStyle : '',
    template: raw.template && typeof raw.template === 'object' ? raw.template : null,
    templateValues: raw.templateValues && typeof raw.templateValues === 'object' ? raw.templateValues : null,
  };
  if (raw.strength !== undefined && raw.strength !== null && Number.isFinite(Number(raw.strength))) {
    out.strength = Number(raw.strength);
  }
  return out;
}

function normalizeItemDescriptor(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const file = typeof raw.file === 'string' && ITEM_FILE_RE.test(raw.file) ? raw.file : '';
  if (!file) return null;
  return {
    file,
    kind: raw.kind === 'video' ? 'video' : 'image',
    mime: typeof raw.mime === 'string' ? raw.mime.slice(0, 100) : '',
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    duration: Number(raw.duration) || 0,
    seed: raw.seed === undefined || raw.seed === null || raw.seed === '' ? null : raw.seed,
    mock: Boolean(raw.mock),
  };
}

function normalizeMeta(raw = {}) {
  const status = STATUSES.includes(raw.status) ? raw.status : 'failed';
  const kind = KINDS.includes(raw.kind) ? raw.kind : 'text2image';
  return {
    id: String(raw.id || ''),
    userId: String(raw.userId || 'local-legacy').slice(0, 128),
    kind,
    status,
    stage: typeof raw.stage === 'string' ? raw.stage.slice(0, 200) : '',
    progress: Math.max(0, Math.min(100, Math.round(Number(raw.progress) || 0))),
    error: typeof raw.error === 'string' && raw.error ? raw.error.slice(0, 1000) : null,
    provider: typeof raw.provider === 'string' ? raw.provider.slice(0, 64) : '',
    createdAt: Number(raw.createdAt) || 0,
    startedAt: Number(raw.startedAt) || 0,
    finishedAt: Number(raw.finishedAt) || 0,
    resolved: normalizeResolved(raw.resolved),
    items: Array.isArray(raw.items) ? raw.items.map(normalizeItemDescriptor).filter(Boolean) : [],
  };
}

function itemDescriptor(item, file) {
  const raw = item && typeof item === 'object' ? item : {};
  return {
    file,
    kind: raw.kind === 'video' ? 'video' : 'image',
    mime: typeof raw.mime === 'string' ? raw.mime.slice(0, 100) : '',
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    duration: Number(raw.duration) || 0,
    seed: raw.seed === undefined || raw.seed === null || raw.seed === '' ? null : raw.seed,
    mock: Boolean(raw.mock),
  };
}

function metaFromTask(task, items = []) {
  return normalizeMeta({
    id: task.id,
    userId: task.userId || 'local-legacy',
    kind: task.kind,
    status: task.status,
    stage: task.stage,
    progress: task.progress,
    error: task.error,
    provider: task.provider,
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
    resolved: resolvedFromParams(task.params || {}),
    items,
  });
}

/* ============================================================
   索引读写
   ============================================================ */

function resultDir(id) {
  return path.join(resultsDir, id);
}

function removeResultDir(id) {
  if (!UUID_RE.test(String(id || ''))) return;
  try {
    rmSync(resultDir(id), { recursive: true, force: true });
  } catch {}
}

function clearPersistTimer() {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
}

function persistNow() {
  clearPersistTimer();
  dirty = false;
  if (!inited || !storeRoot) return;
  try {
    mkdirSync(storeRoot, { recursive: true });
    const tasks = [...entries.values()].sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const body = `${JSON.stringify({ version: INDEX_VERSION, updatedAt: Date.now(), tasks }, null, 2)}\n`;
    const tmp = `${indexFile}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmp, body, 'utf8');
    renameSync(tmp, indexFile);
  } catch (err) {
    console.warn('[tasks] 写入任务索引失败：', err?.message || err);
  }
}

function schedulePersist() {
  dirty = true;
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    if (dirty) persistNow();
  }, PERSIST_DEBOUNCE_MS);
  persistTimer.unref?.();
}

/* ============================================================
   生命周期
   ============================================================ */

function pruneInternal(now = Date.now()) {
  let removed = 0;
  const cutoff = now - ttlMs;
  for (const [id, meta] of entries) {
    const ts = meta.finishedAt || meta.createdAt || 0;
    if (!ts || ts < cutoff) {
      entries.delete(id);
      removeResultDir(id);
      removed += 1;
    }
  }
  // 清理无主结果目录（写入中断或索引损坏残留）
  try {
    if (existsSync(resultsDir)) {
      for (const name of readdirSync(resultsDir)) {
        if (UUID_RE.test(name) && entries.has(name)) continue;
        rmSync(path.join(resultsDir, name), { recursive: true, force: true });
      }
    }
  } catch (err) {
    console.warn('[tasks] 清理结果目录失败：', err?.message || err);
  }
  return removed;
}

/**
 * 初始化任务存储：读取索引、将上次进程遗留的进行中任务标记为中断、清理过期记录。
 * 可重复调用（先关闭旧实例）。
 */
export function initTaskStore(root, options = {}) {
  closeTaskStore();
  entries.clear();
  storeRoot = path.join(root, 'data', 'tasks');
  resultsDir = path.join(storeRoot, 'results');
  indexFile = path.join(storeRoot, 'index.json');
  ttlMs = Number(options.ttlMs) > 0 ? Number(options.ttlMs) : TASK_STORE_TTL_MS;
  dirty = false;
  inited = true;

  const summary = { loaded: 0, recovered: 0, removed: 0 };
  try {
    if (existsSync(indexFile)) {
      const parsed = JSON.parse(readFileSync(indexFile, 'utf8'));
      const list = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
      for (const raw of list) {
        const meta = normalizeMeta(raw);
        if (!UUID_RE.test(meta.id)) continue;
        entries.set(meta.id, meta);
        summary.loaded += 1;
      }
    }
  } catch (err) {
    console.warn('[tasks] 读取任务索引失败：', err?.message || err);
  }

  const now = Number(options.now) || Date.now();
  let changed = false;
  for (const meta of entries.values()) {
    if (meta.status === 'queued' || meta.status === 'running') {
      meta.status = 'failed';
      meta.stage = TASK_RECOVERED_STAGE;
      meta.error = TASK_RECOVERED_ERROR;
      meta.finishedAt = meta.finishedAt || now;
      meta.items = [];
      removeResultDir(meta.id);
      summary.recovered += 1;
      changed = true;
    }
  }
  summary.removed = pruneInternal(now);
  if (changed || summary.removed) persistNow();

  pruneTimer = setInterval(() => pruneTaskStore(), PRUNE_INTERVAL_MS);
  pruneTimer.unref?.();
  return summary;
}

/** 关闭定时器并落盘未写入的索引 */
export function closeTaskStore() {
  if (pruneTimer) {
    clearInterval(pruneTimer);
    pruneTimer = null;
  }
  if (inited && dirty) persistNow();
  clearPersistTimer();
  dirty = false;
  inited = false;
}

/**
 * 记录任务当前状态（创建 queued、开始 running 时调用）。
 * 只更新元数据索引，不写结果文件；终态由 completeTask() 写入。
 */
export function recordTask(task) {
  if (!inited || !task || task.source === 'api' || !UUID_RE.test(String(task.id || ''))) return false;
  const prev = entries.get(task.id);
  // 已落终态的任务不被迟到/重复的中间状态覆盖
  if (prev && (prev.status === 'succeeded' || prev.status === 'failed') && task.status !== prev.status) {
    return false;
  }
  const meta = metaFromTask(task, prev && (task.status === 'queued' || task.status === 'running') ? prev.items : []);
  entries.set(meta.id, meta);
  schedulePersist();
  return true;
}

/**
 * 写入任务终态：成功时把每个结果项写入 results/<id>/<n>.json 并只把描述符写进索引；
 * 失败时清空结果。结果保存失败会把任务改判为 failed（同步更新 task 对象）。
 */
export async function completeTask(task) {
  if (!inited || !task || task.source === 'api' || !UUID_RE.test(String(task.id || ''))) return null;
  let status = task.status === 'succeeded' ? 'succeeded' : 'failed';
  let error = task.error || null;
  let descriptors = [];
  const dir = resultDir(task.id);

  if (status === 'succeeded') {
    try {
      const items = Array.isArray(task.items) ? task.items : [];
      await mkdir(dir, { recursive: true });
      for (let i = 0; i < items.length; i += 1) {
        const item = items[i] && typeof items[i] === 'object' ? items[i] : {};
        const file = `${i}.json`;
        const json = JSON.stringify(item);
        if (typeof json !== 'string') throw new Error('结果项无法序列化');
        await writeFile(path.join(dir, file), json, 'utf8');
        descriptors.push(itemDescriptor(item, file));
      }
    } catch (err) {
      status = 'failed';
      error = `结果保存失败：${err?.message || err}`;
      descriptors = [];
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  } else {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  if (status !== task.status) {
    task.status = status;
    task.error = error;
  }
  if (!task.finishedAt) task.finishedAt = Date.now();
  const meta = metaFromTask(task, descriptors);
  meta.status = status;
  meta.error = error;
  entries.set(meta.id, meta);
  persistNow();
  return meta;
}

/* ============================================================
   查询
   ============================================================ */

async function readItem(id, file) {
  if (!ITEM_FILE_RE.test(file)) return null;
  const dir = resultDir(id);
  const target = path.join(dir, file);
  const rel = path.relative(dir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
  try {
    return JSON.parse(await readFile(target, 'utf8'));
  } catch (err) {
    console.warn('[tasks] 读取结果文件失败：', id, file, err?.message || err);
    return null;
  }
}

/**
 * 从磁盘索引读取任务，并把结果文件还原为完整 items（含 dataUrl）供 /api/task/:id 返回。
 * 不属于该用户的任务返回 null（对外统一 404）。
 */
export async function readTask(id, userId) {
  if (!inited || !UUID_RE.test(String(id || ''))) return null;
  const meta = entries.get(id);
  if (!meta) return null;
  if (meta.userId !== String(userId || 'local-legacy')) return null;
  const items = [];
  for (const descriptor of meta.items) {
    const full = await readItem(meta.id, descriptor.file);
    if (full) items.push(full);
  }
  return {
    id: meta.id,
    userId: meta.userId,
    kind: meta.kind,
    status: meta.status,
    stage: meta.stage,
    progress: meta.progress,
    error: meta.error,
    provider: meta.provider,
    createdAt: meta.createdAt,
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    resolved: meta.resolved,
    items,
  };
}

/** 当前用户最近的任务摘要（按创建时间倒序，不含结果项正文） */
export function listStoredTasks(userId, { limit = 20 } = {}) {
  if (!inited) return [];
  const uid = String(userId || 'local-legacy');
  const max = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 20)));
  const list = [];
  for (const meta of entries.values()) {
    if (meta.userId === uid) list.push(meta);
  }
  list.sort((a, b) => (b.createdAt || b.finishedAt || 0) - (a.createdAt || a.finishedAt || 0));
  return list.slice(0, max).map((meta) => ({
    id: meta.id,
    kind: meta.kind,
    status: meta.status,
    stage: meta.stage,
    progress: meta.progress,
    error: meta.error,
    provider: meta.provider,
    createdAt: meta.createdAt,
    startedAt: meta.startedAt,
    finishedAt: meta.finishedAt,
    itemCount: meta.items.length,
    items: meta.items.map((item) => ({ ...item })),
    resolved: meta.resolved,
  }));
}

/** 清理过期任务与无主结果目录；返回清理条数 */
export function pruneTaskStore(now = Date.now()) {
  if (!inited) return 0;
  const removed = pruneInternal(now);
  if (removed > 0) persistNow();
  return removed;
}

/** 立即写入索引（防抖未触发时用于测试或退出前） */
export function flushTaskStore() {
  if (inited && dirty) persistNow();
}
