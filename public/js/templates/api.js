// 作图模板客户端：列表、CRUD、封面/示例图上传、导入导出与组装预览（仅本机页面 + 登录态）。
import { markLoggedOut } from '../auth.js';

const LOCAL = { 'X-Tatum-Local': '1' };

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

/** 模板素材地址：封面/示例图仅允许登录用户读取，<img> 直接引用时依赖同源 Cookie */
export function templateAssetUrl(id, file, version = '') {
  const query = version ? `?v=${encodeURIComponent(version)}` : '';
  return `/api/templates/${encodeURIComponent(id)}/asset/${encodeURIComponent(file)}${query}`;
}

export async function fetchTemplates({ kind = '', q = '' } = {}) {
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (q) params.set('q', q);
  const query = params.toString();
  const res = await fetch(`/api/templates${query ? `?${query}` : ''}`, { headers: LOCAL });
  return parse(res);
}

export async function fetchTemplate(id) {
  const res = await fetch(`/api/templates/${encodeURIComponent(id)}`, { headers: LOCAL });
  return parse(res);
}

export async function createTemplate(payload) {
  const res = await fetch('/api/templates', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...LOCAL },
    body: JSON.stringify(payload),
  });
  return parse(res);
}

export async function updateTemplate(id, payload) {
  const res = await fetch(`/api/templates/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...LOCAL },
    body: JSON.stringify(payload),
  });
  return parse(res);
}

export async function deleteTemplate(id) {
  const res = await fetch(`/api/templates/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: LOCAL,
  });
  return parse(res);
}

/** 上传封面（slot='cover'）或示例图（slot='sample-1'..'sample-4'），服务端校验格式与 5MB 上限 */
export async function uploadTemplateAsset(id, slot, file) {
  const res = await fetch(
    `/api/templates/${encodeURIComponent(id)}/assets/${encodeURIComponent(slot)}`,
    {
      method: 'POST',
      headers: { ...LOCAL, 'Content-Type': file.type || 'application/octet-stream' },
      body: file,
    }
  );
  return parse(res);
}

export async function exportTemplate(id) {
  const res = await fetch(`/api/templates/${encodeURIComponent(id)}/export`, { headers: LOCAL });
  return parse(res);
}

export async function importTemplate(payload) {
  const res = await fetch('/api/templates/import', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...LOCAL },
    body: JSON.stringify(payload),
  });
  return parse(res);
}

/** 未保存草稿也可预览：服务端按与保存相同的规则校验字段并组装最终提示词 */
export async function previewTemplate(payload) {
  const res = await fetch('/api/templates/preview', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...LOCAL },
    body: JSON.stringify(payload),
  });
  return parse(res);
}
