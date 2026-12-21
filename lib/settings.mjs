// 运行时配置：界面里保存的设置写入 data/settings.json，优先级高于 .env。
// 这样切换服务商、改模型 ID 后立刻生效，不用重启进程。

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { normalizeVideoResolution } from '../public/js/video-models.js';

// 允许通过界面写入的字段，其余环境变量一律不受影响
// IMAGE_PROVIDER / VIDEO_PROVIDER 分别记录图片与视频选用的服务商；
// PROVIDER 为旧版单服务商配置，仅保留用于向后兼容读取。
export const EDITABLE = [
  'IMAGE_PROVIDER',
  'VIDEO_PROVIDER',
  'PROVIDER',
  'ARK_API_KEY',
  'ARK_BASE_URL',
  'ARK_IMAGE_MODEL',
  'ARK_VIDEO_MODEL',
  'ARK_VIDEO_RESOLUTION',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_IMAGE_MODEL',
  'OPENAI_IMAGE_QUALITY',
  'SAVE_DIR', // 本地服务代写的作品保存文件夹绝对路径
];

// 每个服务商的配置字段：密钥、接口地址、图像模型、视频模型（没有则为 undefined）
export const PROVIDER_FIELDS = {
  ark: {
    key: 'ARK_API_KEY',
    baseUrl: 'ARK_BASE_URL',
    imageModel: 'ARK_IMAGE_MODEL',
    videoModel: 'ARK_VIDEO_MODEL',
    videoResolution: 'ARK_VIDEO_RESOLUTION',
  },
  openai: {
    key: 'OPENAI_API_KEY',
    baseUrl: 'OPENAI_BASE_URL',
    imageModel: 'OPENAI_IMAGE_MODEL',
    imageQuality: 'OPENAI_IMAGE_QUALITY',
  },
};

export const IMAGE_QUALITIES = ['auto', 'low', 'medium', 'high'];

export function getImageQuality() {
  const quality = getSetting('OPENAI_IMAGE_QUALITY').toLowerCase();
  return IMAGE_QUALITIES.includes(quality) ? quality : 'high';
}

export function getVideoResolution() {
  return normalizeVideoResolution(getSetting('ARK_VIDEO_RESOLUTION'), getSetting('ARK_VIDEO_MODEL'));
}

let store = {};
let filePath = '';

export function initSettings(root) {
  filePath = path.join(root, 'data', 'settings.json');
  try {
    if (existsSync(filePath)) {
      const parsed = JSON.parse(readFileSync(filePath, 'utf8'));
      store = parsed && typeof parsed === 'object' ? parsed : {};
    }
  } catch (err) {
    console.warn('[settings] 读取失败，改用 .env：', err.message);
    store = {};
  }
  return getSettingsFile();
}

export function getSettingsFile() {
  return filePath;
}

/** 读取单个配置项：界面保存的优先，其次 .env / 进程环境变量 */
export function getSetting(key) {
  const saved = store[key];
  if (typeof saved === 'string' && saved.trim()) return saved.trim();
  const env = process.env[key];
  return typeof env === 'string' ? env.trim() : '';
}

/** 真实可用的密钥：非空且不是模板占位值 */
export function isUsableKey(value) {
  const key = String(value || '').trim();
  return Boolean(key) && !key.startsWith('your_') && key !== 'xxx';
}

export function maskKey(value) {
  const key = String(value || '').trim();
  if (!key) return '';
  if (key.length <= 8) return `••••${key.slice(-2)}`;
  return `${key.slice(0, 3)}••••${key.slice(-4)}`;
}

/** 只写入允许的字段；空值表示删除覆盖项（回落到 .env） */
export function saveSetting(patch = {}) {
  const next = { ...store };
  for (const [key, value] of Object.entries(patch)) {
    if (!EDITABLE.includes(key)) continue;
    const text = value === null || value === undefined ? '' : String(value).trim();
    if (text) next[key] = text;
    else delete next[key];
  }
  store = next;
  if (filePath) {
    mkdirSync(path.dirname(filePath), { recursive: true });
    writeFileSync(filePath, `${JSON.stringify(store, null, 2)}\n`, 'utf8');
  }
  return store;
}

/** 给界面用的配置快照：密钥只返回是否已配置与打码片段 */
export function settingsView() {
  const keyOf = (name) => {
    const value = getSetting(name);
    return { configured: isUsableKey(value), hint: maskKey(value) };
  };
  return {
    file: filePath,
    ark: {
      ...keyOf('ARK_API_KEY'),
      baseUrl: getSetting('ARK_BASE_URL'),
      imageConfigured: Boolean(getSetting('ARK_IMAGE_MODEL')),
      videoConfigured: Boolean(getSetting('ARK_VIDEO_MODEL')),
      imageModel: getSetting('ARK_IMAGE_MODEL'),
      videoModel: getSetting('ARK_VIDEO_MODEL'),
      videoResolution: getVideoResolution(),
    },
    openai: {
      ...keyOf('OPENAI_API_KEY'),
      baseUrl: getSetting('OPENAI_BASE_URL'),
      imageConfigured: Boolean(getSetting('OPENAI_IMAGE_MODEL')),
      imageModel: getSetting('OPENAI_IMAGE_MODEL'),
      imageQuality: getImageQuality(),
    },
    mock: { imageModel: '本地构图算法', videoModel: '关键帧模拟' },
  };
}
