// 与本地服务通信：任务创建与轮询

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
    throw err;
  }
  return data;
}

export async function fetchConfig() {
  return parse(await fetch('/api/config'));
}

export async function createTask(kind, params) {
  const res = await fetch('/api/generate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, params }),
  });
  return parse(res);
}

export async function fetchTask(taskId) {
  return parse(await fetch(`/api/task/${taskId}`));
}

export async function fetchSettings() {
  return parse(await fetch('/api/settings'));
}

export async function saveSettings(payload) {
  return parse(
    await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
  );
}

/** 把当前描述与参数保存为本地自定义提示词 Skill（写入 skills/<id>/SKILL.md） */
export async function createSkill(payload) {
  return parse(
    await fetch('/api/skills', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Tatum-Local': '1' },
      body: JSON.stringify(payload),
    })
  );
}

/** 删除自定义提示词 Skill（仅本机页面可调用，会移除 skills/<id>/ 目录） */
export async function deleteSkill(id) {
  return parse(
    await fetch(`/api/skills/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: { 'X-Tatum-Local': '1' },
    })
  );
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
