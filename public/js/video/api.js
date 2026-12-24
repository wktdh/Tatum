import { markLoggedOut } from '../auth.js';

export async function videoApi(route, options = {}) {
  const response = await fetch(`/api/video/${route}`, { ...options, headers: { 'x-tatum-local': '1', ...options.headers } });
  const result = await response.json();
  if (!response.ok) {
    if (response.status === 401) markLoggedOut();
    const err = new Error(result.error || '视频请求失败');
    err.status = response.status;
    throw err;
  }
  return result;
}
export const uploadVideoAsset = (blob, name) => videoApi('assets', { method: 'POST', headers: { 'x-tatum-filename': encodeURIComponent(name || blob.name || 'video.mp4') }, body: blob });
export const mediaUrl = id => `/api/video/assets/${id}/media`;
