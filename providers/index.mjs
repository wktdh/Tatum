// 图片和视频分别使用自己的兼容接口适配器，模型 ID 与服务商地址由用户配置。

import * as mock from './mock.mjs';
import * as ark from './ark.mjs';
import * as openai from './openai.mjs';
import { getSetting } from '../lib/settings.mjs';

export const REGISTRY = [mock, ark, openai];
export const IDS = REGISTRY.map((p) => p.id);

// 内部选择对应的 API 协议适配器，不会替用户预选模型 ID。
export const MODEL_PROVIDERS = {
  image: ['openai'],
  video: ['ark'],
};

export function findProvider(name) {
  const id = String(name || '').trim().toLowerCase();
  return REGISTRY.find((p) => p.id === id) || null;
}

/** 图片接口使用 OpenAI Images API 兼容协议 */
export function imageProviderName() {
  return MODEL_PROVIDERS.image[0];
}

/** 视频接口使用火山方舟视频 API 兼容协议 */
export function videoProviderName() {
  return MODEL_PROVIDERS.video[0];
}

export function getImageProvider() {
  const name = imageProviderName();
  const found = findProvider(name);
  if (!found) {
    throw new Error(`未知的图片服务商 IMAGE_PROVIDER=${name}，可选：${IDS.join(' / ')}`);
  }
  return found;
}

export function getVideoProvider() {
  const name = videoProviderName();
  const found = findProvider(name);
  if (!found) {
    throw new Error(`未知的视频服务商 VIDEO_PROVIDER=${name}，可选：${IDS.join(' / ')}`);
  }
  if (!found.supports?.video) {
    throw new Error(`${found.label} 不支持视频生成，视频模型请使用火山方舟 Seedance`);
  }
  return found;
}

export function providerStatus() {
  const imageName = imageProviderName();
  const videoName = videoProviderName();
  return REGISTRY.map((p) => ({
    id: p.id,
    label: p.label,
    short: p.short || p.label,
    supports: p.supports,
    maxRefImages: p.maxRefImages || 10,
    configured: p.live(),
    defaultBaseUrl: p.defaultBaseUrl || '',
    activeImage: p.id === imageName,
    activeVideo: p.id === videoName && Boolean(p.supports?.video),
  }));
}
