// 与本地服务通信：任务创建与轮询
import { markLoggedOut } from './auth.js';

const LOCAL_HEADER = 'X-Tatum-Local';
const LOCAL = { [LOCAL_HEADER]: '1' };

async function parse(res) {
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok) {
    const err = new Error(data?.error || `请求失败（HTTP ${res.status}）`);
    err.status = res.status;
    if (res.status === 401) markLoggedOut();
    throw err;
  }
  return data;
}

export async function fetchConfig() {
  return parse(await fetch('/api/config', { headers: LOCAL }));
}

export async function createTask(kind, params) {
  const res = await fetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...LOCAL },
    body: JSON.stringify({ kind, params }),
  });
  return parse(res);
}

export async function fetchTask(taskId) {
  return parse(await fetch(`/api/task/${taskId}`, { headers: LOCAL }));
}

/** 当前账号最近 24 小时的界面生成任务摘要（不含结果正文） */
export async function fetchTasks(limit = 20) {
  const n = Math.max(1, Math.min(200, Math.trunc(Number(limit) || 20)));
  return parse(await fetch(`/api/tasks?limit=${n}`, { headers: LOCAL }));
}

export async function fetchSettings() {
  return parse(await fetch('/api/settings', { headers: LOCAL }));
}

export async function saveSettings(payload) {
  return parse(
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...LOCAL },
      body: JSON.stringify(payload),
    })
  );
}

/** 把当前描述与参数保存为本地自定义提示词 Skill（写入 skills/<id>/SKILL.md） */
export async function createSkill(payload) {
  return parse(
    await fetch('/api/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...LOCAL },
      body: JSON.stringify(payload),
    })
  );
}

/** 删除自定义提示词 Skill（仅本机页面可调用，会移除 skills/<id>/ 目录） */
export async function deleteSkill(id) {
  return parse(
    await fetch(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: LOCAL,
    })
  );
}

/** 对外 API Token 管理（仅本机页面；明文只在创建时返回一次） */
export async function fetchApiTokens() {
  return parse(await fetch('/api/tokens', { headers: LOCAL }));
}

export async function createApiToken(payload) {
  return parse(
    await fetch('/api/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...LOCAL },
      body: JSON.stringify(payload),
    })
  );
}

export async function revokeApiToken(id) {
  return parse(await fetch(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE', headers: LOCAL }));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 轮询直到任务终态。onTick 每次拿到最新进度。
 */
export async function pollTask(taskId, onTick, { interval = 1200, timeout = 16 * 60 * 1000 } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    const info = await fetchTask(taskId);
    if (typeof onTick === 'function') onTick(info);
    if (info.status === 'succeeded' || info.status === 'failed') return info;
    await sleep(interval);
  }
  throw new Error('任务等待超时，请稍后重试');
}
