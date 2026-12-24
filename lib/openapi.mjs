// 对外开放 API（v1）：独立的版本化接口层，仅接受 Bearer Token。
// 与对界面使用的 /api/* 完全分开：/api/* 仍要求回环地址 + X-Tatum-Local 请求头，
// 这里不暴露保存目录、系统选择框、Skill 写入、模型设置等本机能力。
//
// 约定：
// - 鉴权：Authorization: Bearer tt_xxx（在设置弹窗「对外 API」生成，可限定权限范围）；
// - 异步：生成类接口返回 202 + 任务 ID，随后轮询 GET /api/v1/tasks/:id；
// - 结果：任务完成后结果字节落盘到 data/api/results/<taskId>/，任务元数据存 data/api/tasks.json；
// - 限流：每个 Token 同时最多 3 个进行中任务、每天最多 200 个任务（本机本地日）；
// - 幂等：可选 Idempotency-Key 请求头，24 小时内同 Token 同键返回同一任务。

import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';
import { runAs, ownerId } from './identity.mjs';

import { initApiTokens, createApiToken, listApiTokens, revokeApiToken, verifyApiToken, API_SCOPES } from './apitokens.mjs';

const API_VERSION = 'v1';
const MAX_ACTIVE_PER_TOKEN = 3;
const DAILY_LIMIT_PER_TOKEN = 200;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const TASK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_API_BODY = 64 * 1024 * 1024;
const MAX_LIBRARY_LIMIT = 200;
const UUID_RE = /^[a-f0-9-]{36}$/;
const FILE_RE = /^[a-z0-9._-]{1,64}$/i;

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
};

function apiError(statusCode, code, message) {
  return Object.assign(new Error(message), { statusCode, code });
}

function extFromMime(mime, kind) {
  const key = String(mime || '').split(';')[0].trim().toLowerCase();
  if (EXT_BY_MIME[key]) return EXT_BY_MIME[key];
  if (key === 'image/jpg') return 'jpg';
  return kind === 'video' ? 'mp4' : 'png';
}

/** 解码 data URL（base64 或 UTF-8 百分号编码）；非 data URL 返回 null */
function decodeDataUrl(value) {
  const text = String(value || '');
  const match = /^data:([^;,]+)?((?:;[^,]*)?),([\s\S]*)$/.exec(text);
  if (!match) return null;
  const mime = (match[1] || 'application/octet-stream').trim().toLowerCase();
  const isBase64 = /;base64/i.test(match[2] || '');
  try {
    const buffer = isBase64 ? Buffer.from(match[3], 'base64') : Buffer.from(decodeURIComponent(match[3]), 'utf8');
    return { mime, buffer };
  } catch {
    return null;
  }
}

function summarizeParams(params = {}) {
  return {
    prompt: params.prompt || '',
    negativePrompt: params.negativePrompt || '',
    ratio: params.ratio || '',
    size: params.size || null,
    count: params.count || 1,
    seed: params.seed || '',
    style: params.style || 'none',
    skill: params.skill || '',
    skillStyle: params.skillStyle || '',
    perRef: Boolean(params.perRef),
    strength: params.strength,
    resolution: params.resolution || '',
    duration: params.duration || 0,
    refCount: Array.isArray(params.refImages) ? params.refImages.length : 0,
    hasFirstFrame: Boolean(params.firstFrame),
  };
}

function normalizeItemMeta(raw = {}) {
  const kind = raw.kind === 'video' ? 'video' : 'image';
  const mime = typeof raw.mime === 'string' ? raw.mime : '';
  const file = typeof raw.file === 'string' && FILE_RE.test(raw.file) ? raw.file : '';
  return {
    kind,
    mime,
    file,
    size: Number(raw.size) || 0,
    width: Number(raw.width) || 0,
    height: Number(raw.height) || 0,
    duration: Number(raw.duration) || 0,
    seed: raw.seed === undefined || raw.seed === null || raw.seed === '' ? null : raw.seed,
  };
}

function normalizeMeta(raw = {}) {
  const items = Array.isArray(raw.items) ? raw.items.map(normalizeItemMeta) : [];
  return {
    id: String(raw.id || ''),
    tokenId: String(raw.tokenId || ''),
    userId: String(raw.userId || 'local-legacy'),
    idemKey: typeof raw.idemKey === 'string' ? raw.idemKey : '',
    kind: String(raw.kind || 'text2image'),
    status: ['queued', 'running', 'succeeded', 'failed'].includes(raw.status) ? raw.status : 'failed',
    stage: typeof raw.stage === 'string' ? raw.stage : '',
    progress: Math.max(0, Math.min(100, Math.round(Number(raw.progress) || 0))),
    provider: typeof raw.provider === 'string' ? raw.provider : '',
    error: typeof raw.error === 'string' && raw.error ? raw.error : null,
    createdAt: Number(raw.createdAt) || 0,
    finishedAt: Number(raw.finishedAt) || 0,
    params: raw.params && typeof raw.params === 'object' ? raw.params : summarizeParams({}),
    items,
  };
}

function snapshotTask(task) {
  return normalizeMeta({
    id: task.id,
    tokenId: task.tokenId || '',
    userId: task.userId || 'local-legacy',
    idemKey: task.idemKey || '',
    kind: task.kind,
    status: task.status,
    stage: task.stage,
    progress: task.progress,
    provider: task.provider,
    error: task.error,
    createdAt: task.createdAt,
    finishedAt: task.finishedAt || 0,
    params: summarizeParams(task.params || {}),
    items: task.items || [],
  });
}

function readJson(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > limit) {
        done = true;
        reject(apiError(413, 'PAYLOAD_TOO_LARGE', `请求体超过 ${Math.round(limit / 1048576)} MB 上限`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(apiError(400, 'INVALID_REQUEST', '请求体必须是 JSON 对象'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(apiError(400, 'INVALID_REQUEST', '请求体不是合法 JSON'));
      }
    });
    req.on('error', () => {
      if (done) return;
      done = true;
      reject(apiError(400, 'INVALID_REQUEST', '读取请求体失败'));
    });
  });
}

function normalizeIdemKey(header) {
  const key = String(header || '').trim();
  if (!key) return '';
  if (key.length > 128) throw apiError(400, 'INVALID_REQUEST', 'Idempotency-Key 不能超过 128 个字符');
  return key;
}

export function createOpenApi(root, { library, submitTask, getUser = () => null }) {
  initApiTokens(root);
  const apiDir = path.join(root, 'data', 'api');
  const tasksFile = path.join(apiDir, 'tasks.json');
  const resultsDir = path.join(apiDir, 'results');
  /** @type {Map<string, { task?: any, meta: any }>} */
  const entries = new Map();
  let lastPersist = 0;

  function resultDir(id) {
    return path.join(resultsDir, id);
  }

  function removeResultDir(id) {
    if (!UUID_RE.test(String(id || ''))) return;
    try {
      rmSync(resultDir(id), { recursive: true, force: true });
    } catch {}
  }

  function persistTasks(force = true) {
    const now = Date.now();
    if (!force && now - lastPersist < 300) return;
    lastPersist = now;
    try {
      mkdirSync(apiDir, { recursive: true });
      const tasks = [...entries.values()]
        .map((entry) => entry.meta)
        .filter((meta) => meta && meta.id)
        .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
      const tmp = `${tasksFile}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify({ version: 1, tasks }, null, 2)}\n`, 'utf8');
      renameSync(tmp, tasksFile);
    } catch (err) {
      console.warn('[openapi] 保存任务状态失败：', err.message);
    }
  }

  function pruneExpired() {
    const cutoff = Date.now() - TASK_TTL_MS;
    let changed = false;
    for (const [id, entry] of entries) {
      const meta = entry.meta || {};
      const finished = entry.task?.finishedAt || meta.finishedAt || 0;
      const ts = finished || meta.createdAt || 0;
      if (ts && ts < cutoff) {
        entries.delete(id);
        removeResultDir(id);
        changed = true;
      }
    }
    if (changed) persistTasks();
  }

  function loadTasks() {
    try {
      if (!existsSync(tasksFile)) return;
      const parsed = JSON.parse(readFileSync(tasksFile, 'utf8'));
      const list = Array.isArray(parsed?.tasks) ? parsed.tasks : [];
      let changed = false;
      for (const raw of list) {
        const meta = normalizeMeta(raw);
        if (!UUID_RE.test(meta.id) || !meta.tokenId) continue;
        if (meta.status === 'queued' || meta.status === 'running') {
          // 进程重启后内存中的生成任务已丢失：明确标记为中断，避免客户端无限轮询
          meta.status = 'failed';
          meta.stage = '任务已中断';
          meta.error = '服务重启，任务已中断，请重新提交';
          meta.finishedAt = meta.finishedAt || Date.now();
          meta.items = [];
          changed = true;
        }
        entries.set(meta.id, { meta });
      }
      pruneExpired();
      if (changed) persistTasks();
    } catch (err) {
      console.warn('[openapi] 读取任务状态失败：', err.message);
    }
  }

  loadTasks();
  const pruneTimer = setInterval(pruneExpired, 60 * 60 * 1000);
  pruneTimer.unref?.();

  function registerTask(task, { idemKey = '' } = {}) {
    if (idemKey) task.idemKey = idemKey;
    entries.set(task.id, { task, meta: snapshotTask(task) });
    persistTasks();
  }

  async function finalizeTask(task) {
    const entry = entries.get(task.id);
    try {
      if (task.status === 'succeeded') {
        const dir = resultDir(task.id);
        await rm(dir, { recursive: true, force: true });
        await mkdir(dir, { recursive: true });
        const descriptors = [];
        for (let i = 0; i < task.items.length; i += 1) {
          const raw = task.items[i] || {};
          const decoded = decodeDataUrl(raw.dataUrl || raw.url || '');
          if (!decoded || !decoded.buffer.length) throw new Error(`第 ${i + 1} 个结果缺少可保存的内容`);
          const kind = raw.kind === 'video' ? 'video' : 'image';
          const mime = decoded.mime || raw.mime || (kind === 'video' ? 'video/mp4' : 'image/png');
          const ext = extFromMime(mime, kind);
          const file = `${String(i).padStart(2, '0')}.${ext}`;
          await writeFile(path.join(dir, file), decoded.buffer);
          descriptors.push(
            normalizeItemMeta({
              kind,
              mime,
              file,
              size: decoded.buffer.length,
              width: raw.width,
              height: raw.height,
              duration: raw.duration,
              seed: raw.seed,
            })
          );
        }
        task.items = descriptors;
      } else {
        task.items = [];
      }
    } catch (err) {
      task.status = 'failed';
      task.error = `结果保存失败：${err?.message || err}`;
      task.items = [];
      try {
        await rm(resultDir(task.id), { recursive: true, force: true });
      } catch {}
    }
    task.finishedAt = task.finishedAt || Date.now();
    const meta = snapshotTask(task);
    // 保留原任务引用（若有）以继续响应 /api/v1 查询；meta 是落盘快照
    entries.set(task.id, { task: entry?.task || task, meta });
    persistTasks();
  }

  /* ---------------- 查询辅助 ---------------- */

  function activeTaskCount(tokenId) {
    let count = 0;
    for (const entry of entries.values()) {
      const meta = entry.meta || {};
      if (meta.tokenId !== tokenId || meta.userId !== ownerId()) continue;
      const status = entry.task?.status || meta.status;
      if (status === 'queued' || status === 'running') count += 1;
    }
    return count;
  }

  function dailyTaskCount(tokenId) {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const from = start.getTime();
    let count = 0;
    for (const entry of entries.values()) {
      const meta = entry.meta || {};
      if (meta.tokenId === tokenId && (meta.createdAt || 0) >= from) count += 1;
    }
    return count;
  }

  function findIdempotent(tokenId, key) {
    if (!key) return null;
    const now = Date.now();
    for (const [id, entry] of entries) {
      const meta = entry.meta || {};
      if (meta.tokenId === tokenId && meta.idemKey === key && now - (meta.createdAt || 0) < IDEMPOTENCY_TTL_MS) {
        return { id, entry };
      }
    }
    return null;
  }

  function itemUrl(taskId, index) {
    return `/api/v1/tasks/${taskId}/content?index=${index}`;
  }

  function taskItems(taskId, source) {
    const items = Array.isArray(source?.items) ? source.items : [];
    return items.map((it, index) => ({
      index,
      kind: it.kind || 'image',
      mime: it.mime || '',
      width: it.width || 0,
      height: it.height || 0,
      duration: it.duration || 0,
      seed: it.seed ?? null,
      size: it.size || 0,
      url: itemUrl(taskId, index),
    }));
  }

  function taskPayload(id, entry) {
    const live = entry.task;
    const meta = entry.meta || {};
    const source = live || meta;
    const status = source.status || 'failed';
    const error =
      status === 'failed'
        ? { code: 'GENERATION_FAILED', message: source.error || meta.error || '生成失败' }
        : null;
    return {
      id,
      object: 'generation.task',
      kind: source.kind || meta.kind,
      status,
      stage: source.stage || '',
      progress: source === live ? Math.round(Number(source.progress) || 0) : meta.progress || 0,
      provider: source.provider || meta.provider || '',
      createdAt: source.createdAt || meta.createdAt || 0,
      finishedAt: (source === live ? source.finishedAt : meta.finishedAt) || null,
      error,
      params: meta.params || summarizeParams(live?.params || {}),
      items: taskItems(id, source),
    };
  }

  function createdPayload(task) {
    return {
      id: task.id,
      object: 'generation.task',
      kind: task.kind,
      status: task.status,
      createdAt: task.createdAt,
      taskUrl: `/api/v1/tasks/${task.id}`,
    };
  }

  function libraryItemPayload(item) {
    const base = `/api/v1/library/items/${item.id}`;
    return {
      id: item.id,
      object: 'library.item',
      name: item.name,
      kind: item.kind,
      mime: item.mime,
      ext: item.ext,
      size: item.size,
      width: item.width || 0,
      height: item.height || 0,
      duration: item.duration ?? null,
      tags: Array.isArray(item.tags) ? item.tags : [],
      params: item.params && typeof item.params === 'object' ? item.params : null,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      contentUrl: `${base}/content`,
      thumbUrl: item.thumb ? `${base}/thumb` : null,
    };
  }

  /* ---------------- HTTP 辅助 ---------------- */

  function sendJson(res, status, payload, headers = {}) {
    const body = JSON.stringify(payload);
    if (res.headersSent) return;
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Length': Buffer.byteLength(body),
      'X-Tatum-Api-Version': API_VERSION,
      ...headers,
    });
    res.end(body);
  }

  function fail(res, status, code, message, headers = {}) {
    if (res.headersSent) {
      if (!res.destroyed) res.destroy();
      return;
    }
    sendJson(res, status, { error: { code, message } }, headers);
  }

  function requireScope(res, token, scope) {
    if (Array.isArray(token.scopes) && token.scopes.includes(scope)) return true;
    fail(res, 403, 'FORBIDDEN', `API Token 缺少权限：${scope}`);
    return false;
  }

  async function resolveLibraryImage(token, id, field) {
    const clean = String(id || '').trim();
    if (!UUID_RE.test(clean)) throw apiError(400, 'INVALID_REFERENCE', `${field} 中的素材 ID 格式无效`);
    let read;
    try {
      read = await library.readMedia(clean);
    } catch {
      throw apiError(400, 'INVALID_REFERENCE', `${field} 引用的素材不存在：${clean}`);
    }
    if (read.item.kind !== 'image') throw apiError(400, 'INVALID_REFERENCE', `${field} 仅支持图片素材：${read.item.name}`);
    return {
      dataUrl: `data:${read.item.mime || 'image/png'};base64,${read.buffer.toString('base64')}`,
      width: read.item.width || 0,
      height: read.item.height || 0,
      name: read.item.name,
    };
  }

  /**
   * 把对外接口的请求体整理成内部 params：
   * - refImages：data URL 数组 + refLibraryIds 解析后的素材；
   * - firstFrame / firstFrameLibraryId 二选一（视频）；
   * - 其余字段原样交给 normalize 白名单清洗。
   */
  async function buildParams(token, body) {
    // 首期局部重绘只在界面图片编辑器内提供，不对对外 API 暴露
    if (String(body.op || '').trim().toLowerCase() === 'inpaint' || (typeof body.mask === 'string' && body.mask.trim())) {
      throw apiError(400, 'INVALID_REQUEST', '对外 API 暂不支持局部重绘参数 op / mask');
    }
    if (body.templateId !== undefined || body.templateValues !== undefined) {
      throw apiError(400, 'INVALID_REQUEST', '对外 API 暂不支持作图模板参数 templateId / templateValues');
    }
    // refSizes 由内部 normalize 按参考图自身头部解析，避免与 refLibraryIds 合并后错位
    const { kind: _kind, refLibraryIds, firstFrameLibraryId, refSizes: _refSizes, op: _op, mask: _mask, ...rest } = body;
    const directRefs = (Array.isArray(rest.refImages) ? rest.refImages : []).filter(
      (v) => typeof v === 'string' && /^data:/i.test(v)
    );
    const libraryIds = Array.isArray(refLibraryIds) ? refLibraryIds.map((v) => String(v || '').trim()).filter(Boolean) : [];
    if (directRefs.length + libraryIds.length > 10) {
      throw apiError(400, 'INVALID_REQUEST', '参考图最多 10 张（refImages 与 refLibraryIds 合计）');
    }
    const refImages = [...directRefs];
    for (const id of libraryIds) {
      const resolved = await resolveLibraryImage(token, id, 'refLibraryIds');
      refImages.push(resolved.dataUrl);
    }
    const params = { ...rest, refImages };
    // 视频首帧：firstFrame 直接传 data URL，或通过 firstFrameLibraryId 引用素材库图片
    if (typeof rest.firstFrame === 'string' && /^data:/i.test(rest.firstFrame)) {
      params.firstFrame = rest.firstFrame;
    } else {
      delete params.firstFrame;
    }
    if (firstFrameLibraryId) {
      const resolved = await resolveLibraryImage(token, firstFrameLibraryId, 'firstFrameLibraryId');
      params.firstFrame = resolved.dataUrl;
    }
    return params;
  }

  /* ---------------- 路由处理 ---------------- */

  async function handlePostImage(req, res, token) {
    if (!requireScope(res, token, 'image:generate')) return;
    const body = await readJson(req, MAX_API_BODY);
    const kind = body.kind === undefined ? 'text2image' : String(body.kind);
    if (!['text2image', 'image2image'].includes(kind)) {
      throw apiError(400, 'INVALID_REQUEST', '图片接口的 kind 仅支持 text2image 或 image2image');
    }
    const idemKey = normalizeIdemKey(req.headers['idempotency-key']);
    const replay = findIdempotent(token.id, idemKey);
    if (replay) {
      res.setHeader('Idempotent-Replayed', '1');
      sendJson(res, 202, taskPayload(replay.id, replay.entry));
      return;
    }
    if (activeTaskCount(token.id) >= MAX_ACTIVE_PER_TOKEN) {
      throw apiError(429, 'RATE_LIMITED', `每个 Token 同时最多 ${MAX_ACTIVE_PER_TOKEN} 个进行中的任务，请等待完成后再提交`);
    }
    if (dailyTaskCount(token.id) >= DAILY_LIMIT_PER_TOKEN) {
      throw apiError(429, 'DAILY_LIMIT_EXCEEDED', `每个 Token 每天最多提交 ${DAILY_LIMIT_PER_TOKEN} 个任务，请明天再试`);
    }
    const params = await buildParams(token, body);
    const result = await submitTask({ kind, params, source: 'api', tokenId: token.id, userId: token.userId, idemKey });
    res.setHeader('Location', `/api/v1/tasks/${result.task.id}`);
    sendJson(res, 202, createdPayload(result.task));
  }

  async function handlePostVideo(req, res, token) {
    if (!requireScope(res, token, 'video:generate')) return;
    const body = await readJson(req, MAX_API_BODY);
    const kind = body.kind === undefined ? 'text2video' : String(body.kind);
    if (!['text2video', 'image2video'].includes(kind)) {
      throw apiError(400, 'INVALID_REQUEST', '视频接口的 kind 仅支持 text2video 或 image2video');
    }
    const idemKey = normalizeIdemKey(req.headers['idempotency-key']);
    const replay = findIdempotent(token.id, idemKey);
    if (replay) {
      res.setHeader('Idempotent-Replayed', '1');
      sendJson(res, 202, taskPayload(replay.id, replay.entry));
      return;
    }
    if (activeTaskCount(token.id) >= MAX_ACTIVE_PER_TOKEN) {
      throw apiError(429, 'RATE_LIMITED', `每个 Token 同时最多 ${MAX_ACTIVE_PER_TOKEN} 个进行中的任务，请等待完成后再提交`);
    }
    if (dailyTaskCount(token.id) >= DAILY_LIMIT_PER_TOKEN) {
      throw apiError(429, 'DAILY_LIMIT_EXCEEDED', `每个 Token 每天最多提交 ${DAILY_LIMIT_PER_TOKEN} 个任务，请明天再试`);
    }
    const params = await buildParams(token, body);
    const result = await submitTask({ kind, params, source: 'api', tokenId: token.id, userId: token.userId, idemKey });
    res.setHeader('Location', `/api/v1/tasks/${result.task.id}`);
    sendJson(res, 202, createdPayload(result.task));
  }

  function handleGetTask(res, token, id) {
    const entry = entries.get(id);
    if (!entry || entry.meta?.tokenId !== token.id || entry.meta?.userId !== token.userId) {
      fail(res, 404, 'NOT_FOUND', '任务不存在，或不属于当前 Token');
      return;
    }
    sendJson(res, 200, taskPayload(id, entry));
  }

  async function handleTaskContent(req, res, url, token, id) {
    const entry = entries.get(id);
    if (!entry || entry.meta?.tokenId !== token.id || entry.meta?.userId !== token.userId) {
      fail(res, 404, 'NOT_FOUND', '任务不存在，或不属于当前 Token');
      return;
    }
    const live = entry.task;
    const meta = entry.meta || {};
    const status = live?.status || meta.status;
    if (status === 'queued' || status === 'running') {
      fail(res, 409, 'TASK_NOT_READY', '任务尚未完成，请等待状态变为 succeeded');
      return;
    }
    if (status !== 'succeeded') {
      fail(res, 404, 'RESULT_NOT_FOUND', '任务失败，没有可下载的结果');
      return;
    }
    const items = (live?.items || meta.items || []).map(normalizeItemMeta);
    const indexRaw = url.searchParams.get('index');
    const index = indexRaw === null || indexRaw === '' ? 0 : Number(indexRaw);
    if (!Number.isInteger(index) || index < 0 || index >= items.length) {
      fail(res, 404, 'RESULT_NOT_FOUND', `结果索引超出范围：共有 ${items.length} 个结果`);
      return;
    }
    const item = items[index];
    if (!item.file || !FILE_RE.test(item.file)) {
      fail(res, 404, 'RESULT_NOT_FOUND', '结果文件不存在或已过期（保留 7 天）');
      return;
    }
    const target = path.join(resultDir(id), item.file);
    let info;
    try {
      info = await stat(target);
    } catch {
      fail(res, 404, 'RESULT_NOT_FOUND', '结果文件不存在或已过期（保留 7 天）');
      return;
    }
    const size = info.size;
    let start = 0;
    let end = size - 1;
    let httpStatus = 200;
    if (req.headers.range) {
      const match = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range));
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
      httpStatus = 206;
    }
    const download = url.searchParams.get('download') === '1';
    const ext = item.file.split('.').pop() || extFromMime(item.mime, item.kind);
    const filename = `tatum-${id.slice(0, 8)}-${index}.${ext}`;
    const headers = {
      'Content-Type': download ? 'application/octet-stream' : item.mime || 'application/octet-stream',
      'Content-Length': end - start + 1,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
      'X-Tatum-Api-Version': API_VERSION,
    };
    if (httpStatus === 206) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`;
    res.writeHead(httpStatus, headers);
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await pipeline(createReadStream(target, { start, end }), res);
  }

  async function handleLibraryList(res, url, token) {
    if (!requireScope(res, token, 'library:read')) return;
    const kind = url.searchParams.get('kind') || '';
    const q = url.searchParams.get('q') || '';
    const tag = url.searchParams.get('tag') || '';
    const mode = url.searchParams.get('mode') || '';
    const style = url.searchParams.get('style') || '';
    const template = url.searchParams.get('template') || '';
    const hasParams = url.searchParams.get('hasParams') === '1';
    let limit = Number(url.searchParams.get('limit'));
    if (!Number.isFinite(limit) || limit <= 0) limit = 50;
    limit = Math.min(MAX_LIBRARY_LIMIT, Math.floor(limit));
    let offset = Number(url.searchParams.get('offset'));
    if (!Number.isFinite(offset) || offset < 0) offset = 0;
    offset = Math.floor(offset);
    const data = await library.list({ kind, q, tag, mode, style, template, hasParams });
    const list = Array.isArray(data.items) ? data.items : [];
    sendJson(res, 200, {
      object: 'list',
      items: list.slice(offset, offset + limit).map(libraryItemPayload),
      total: list.length,
      limit,
      offset,
      stats: data.stats,
      tags: Array.isArray(data.tags) ? data.tags : [],
      paramFacets: data.paramFacets || { withParams: 0, modes: [], styles: [], templates: [] },
    });
  }

  async function handleLibraryUpload(req, res, url, token) {
    if (!requireScope(res, token, 'library:write')) return;
    let name = url.searchParams.get('name') || '';
    const headerName = req.headers['x-tatum-filename'];
    if (headerName) {
      try {
        name = decodeURIComponent(String(headerName));
      } catch {
        name = String(headerName);
      }
    }
    name = String(name || '').trim() || `upload-${Date.now()}`;
    const declaredType = String(req.headers['x-tatum-filetype'] || req.headers['content-type'] || '');
    let item;
    try {
      item = await library.upload(req, name, declaredType);
    } catch (err) {
      const message = err?.message || '上传失败';
      if (/超过/.test(message)) throw apiError(413, 'PAYLOAD_TOO_LARGE', message);
      if (/不存在|已被删除/.test(message)) throw apiError(404, 'NOT_FOUND', message);
      throw apiError(400, 'INVALID_UPLOAD', message);
    }
    sendJson(res, 201, { object: 'library.item', item: libraryItemPayload(item) });
  }

  async function handleLibraryContent(req, res, url, id, token, thumb) {
    if (!requireScope(res, token, 'library:read')) return;
    if (thumb) {
      let got;
      try {
        got = await library.readThumb(id);
      } catch {
        got = null;
      }
      if (!got) {
        fail(res, 404, 'NOT_FOUND', '缩略图不存在');
        return;
      }
      res.writeHead(200, {
        'Content-Type': got.mime,
        'Content-Length': got.buffer.length,
        'Cache-Control': 'no-store',
        'X-Tatum-Api-Version': API_VERSION,
      });
      res.end(got.buffer);
      return;
    }
    try {
      await library.media(req, res, id, url.searchParams.get('download') === '1');
    } catch (err) {
      const message = err?.message || '读取素材失败';
      if (/不存在|已被删除/.test(message)) throw apiError(404, 'NOT_FOUND', message);
      throw apiError(400, 'INVALID_REQUEST', message);
    }
  }

  /**
   * 处理 /api/v1 下的全部请求；返回 true 表示已处理（调用方直接 return）。
   */
  async function handle(req, res, url, pathname) {
    if (pathname !== '/api/v1' && !pathname.startsWith('/api/v1/')) return false;
    res.setHeader('X-Tatum-Api-Version', API_VERSION);

    let token = null;
    const authHeader = String(req.headers.authorization || '');
    const bearer = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (bearer) token = verifyApiToken(bearer[1]);
    const identity = token?.userId ? getUser(token.userId) : null;
    if (!token || !identity) {
      fail(res, 401, 'UNAUTHORIZED', '缺少有效 API Token 或 Token 尚未绑定有效账号，请登录后重新创建', {
        'WWW-Authenticate': 'Bearer realm="tatum"',
      });
      return true;
    }

    return runAs(identity, () => dispatch(req, res, url, pathname, token));
  }

  async function dispatch(req, res, url, pathname, token) {
    const sub = pathname.slice('/api/v1'.length) || '/';
    const method = req.method || 'GET';
    try {
      if (sub === '/images' && method === 'POST') {
        await handlePostImage(req, res, token);
        return true;
      }
      if (sub === '/videos' && method === 'POST') {
        await handlePostVideo(req, res, token);
        return true;
      }
      const taskMatch = /^\/tasks\/([a-f0-9-]{36})$/.exec(sub);
      if (taskMatch && method === 'GET') {
        handleGetTask(res, token, taskMatch[1]);
        return true;
      }
      const contentMatch = /^\/tasks\/([a-f0-9-]{36})\/content$/.exec(sub);
      if (contentMatch && (method === 'GET' || method === 'HEAD')) {
        await handleTaskContent(req, res, url, token, contentMatch[1]);
        return true;
      }
      if (sub === '/library/items' && method === 'GET') {
        await handleLibraryList(res, url, token);
        return true;
      }
      if (sub === '/library/items' && method === 'POST') {
        await handleLibraryUpload(req, res, url, token);
        return true;
      }
      const libContent = /^\/library\/items\/([a-f0-9-]{36})\/(content|thumb)$/.exec(sub);
      if (libContent && (method === 'GET' || method === 'HEAD')) {
        await handleLibraryContent(req, res, url, libContent[1], token, libContent[2] === 'thumb');
        return true;
      }
      fail(res, 404, 'NOT_FOUND', `接口不存在：${method} ${pathname}`);
    } catch (err) {
      const status = Number(err?.statusCode) || 500;
      const code =
        err?.code ||
        (status === 413
          ? 'PAYLOAD_TOO_LARGE'
          : status === 404
            ? 'NOT_FOUND'
            : status === 400
              ? 'INVALID_REQUEST'
              : 'INTERNAL_ERROR');
      const message = status >= 500 ? err?.message || '服务器内部错误' : err?.message || '请求失败';
      if (status >= 500) console.error('[openapi error]', err);
      fail(res, status, code, message);
    }
    return true;
  }

  return {
    handle,
    registerTask,
    finalizeTask,
    tokens: {
      scopes: API_SCOPES,
      list: listApiTokens,
      create: createApiToken,
      revoke: revokeApiToken,
    },
    limits: {
      maxActivePerToken: MAX_ACTIVE_PER_TOKEN,
      dailyPerToken: DAILY_LIMIT_PER_TOKEN,
      taskTtlDays: TASK_TTL_MS / (24 * 60 * 60 * 1000),
      maxBodyBytes: MAX_API_BODY,
    },
    close() {
      clearInterval(pruneTimer);
    },
  };
}
