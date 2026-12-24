// 素材库客户端：上传、列表、重命名、删除与素材文件读取（供创作页、图片编辑器、视频编辑器复用）。
import { markLoggedOut } from './auth.js';

const LOCAL_HEADER = { 'X-Tatum-Local': '1' };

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

export function libraryMediaUrl(id) {
  return `/api/library/items/${encodeURIComponent(id)}/media`;
}

export function libraryDownloadUrl(id) {
  return `/api/library/items/${encodeURIComponent(id)}/media?download=1`;
}

export function libraryThumbUrl(id, version = '') {
  const suffix = version ? `?v=${encodeURIComponent(version)}` : '';
  return `/api/library/items/${encodeURIComponent(id)}/thumb${suffix}`;
}

/** 多个素材打包为 ZIP 下载（服务端 Store 流式打包） */
export function libraryArchiveUrl(ids) {
  const list = (Array.isArray(ids) ? ids : []).map((id) => encodeURIComponent(String(id))).join(',');
  return `/api/library/archive?ids=${list}`;
}

export async function fetchLibrary({ kind = '', q = '', tag = '', mode = '', style = '', template = '', hasParams = false } = {}) {
  const params = new URLSearchParams();
  if (kind) params.set('kind', kind);
  if (q) params.set('q', q);
  if (tag) params.set('tag', tag);
  if (mode) params.set('mode', mode);
  if (style) params.set('style', style);
  if (template) params.set('template', template);
  if (hasParams) params.set('hasParams', '1');
  const query = params.toString();
  const res = await fetch(`/api/library/items${query ? `?${query}` : ''}`, { headers: LOCAL_HEADER });
  return parse(res);
}

/** 读取单个素材元数据（含 tags 与生成参数 params） */
export async function fetchLibraryItem(id) {
  const res = await fetch(`/api/library/items/${encodeURIComponent(id)}`, { headers: LOCAL_HEADER });
  const data = await parse(res);
  return data?.item || data;
}

/** 更新素材信息：{ name?, tags?, params? }；tags 传入完整标签数组（覆盖原标签），params 传 null 清除生成参数 */
export async function updateLibraryItem(id, changes) {
  const res = await fetch(`/api/library/items/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json', ...LOCAL_HEADER },
    body: JSON.stringify(changes || {}),
  });
  return parse(res);
}

export async function renameLibraryItem(id, name) {
  return updateLibraryItem(id, { name });
}

export async function deleteLibraryItem(id) {
  const res = await fetch(`/api/library/items/${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: LOCAL_HEADER,
  });
  return parse(res);
}

/**
 * 直接流式上传文件到素材库，onProgress(0-100) 用于显示上传进度。
 * params 可选：生成参数快照；上传成功后立即 PATCH 到素材元数据（失败时抛错并带 uploaded 字段）。
 */
export function uploadLibraryFile(file, onProgress, params) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/library/items');
    xhr.setRequestHeader('X-Tatum-Local', '1');
    xhr.setRequestHeader('X-Tatum-Filename', encodeURIComponent(file.name || '素材'));
    xhr.setRequestHeader('X-Tatum-Filetype', file.type || '');
    xhr.upload.onprogress = (e) => {
      if (typeof onProgress === 'function' && e.lengthComputable) {
        onProgress(Math.round((e.loaded / Math.max(1, e.total)) * 100));
      }
    };
    xhr.onload = () => {
      let data = null;
      try {
        data = JSON.parse(xhr.responseText || '{}');
      } catch {
        data = {};
      }
      if (xhr.status >= 200 && xhr.status < 300) {
        const item = data.item || data;
        if (params && item?.id) {
          const payload = params.params !== undefined ? params : { params };
          updateLibraryItem(item.id, payload)
            .then((res) => resolve(res?.item || item))
            .catch((err) => {
              const wrapped = new Error(`素材已入库，但生成参数保存失败：${err?.message || '未知原因'}`);
              wrapped.uploaded = item;
              reject(wrapped);
            });
          return;
        }
        resolve(item);
      } else {
        reject(new Error(data?.error || `上传失败（HTTP ${xhr.status}）`));
      }
    };
    xhr.onerror = () => reject(new Error('上传失败：无法连接本地服务'));
    xhr.onabort = () => reject(new Error('上传已取消'));
    xhr.send(file);
  });
}

/** 把素材库条目下载为浏览器 File，便于复用现有导入/参考图流程 */
export async function libraryItemToFile(item) {
  const res = await fetch(libraryMediaUrl(item.id), { headers: LOCAL_HEADER });
  if (!res.ok) throw new Error(`读取素材「${item.name}」失败`);
  const blob = await res.blob();
  let name = item.name || '素材';
  if (item.ext && !/\.[a-z0-9]{2,5}$/i.test(name)) name += item.ext;
  return new File([blob], name, { type: item.mime || blob.type || 'application/octet-stream' });
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const rest = s - m * 60;
  return m ? `${m}:${rest.toFixed(1).padStart(4, '0')}` : `${rest.toFixed(1)}s`;
}

export function formatWhen(ts) {
  const d = new Date(Number(ts) || 0);
  if (Number.isNaN(d.getTime()) || !ts) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
