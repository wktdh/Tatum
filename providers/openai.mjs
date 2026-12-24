// OpenAI 兼容图像适配器（/images/generations 与 /images/edits）。

import {
  RATIOS_OPENAI,
  ratioSize,
  dataUrlToBlob,
  splitDataUrl,
  nearestOpenAISize,
} from '../lib/media.mjs';
import { getSetting, isUsableKey, getImageQuality } from '../lib/settings.mjs';
import { prepareReferenceEdit, restoreReferenceEdit, removeBackgroundItem } from '../lib/image-edit.mjs';
import { prepareInpaintEdit, restoreInpaintResult } from '../lib/inpaint.mjs';

export const id = 'openai';
export const label = 'OpenAI 兼容图像接口';
export const short = 'OpenAI 兼容图片';
export const defaultBaseUrl = 'https://api.openai.com/v1';
export const supports = { image: true, video: false, imageEdit: true, inpaint: true, seed: false };
export const maxRefImages = 10; // 界面统一上限 10 张参考图（gpt-image 系列多图编辑上限更高）

const BASE = () => getSetting('OPENAI_BASE_URL') || 'https://api.openai.com/v1';
const MODEL = () => getSetting('OPENAI_IMAGE_MODEL');

export function live() {
  return isUsableKey(getSetting('OPENAI_API_KEY')) && Boolean(MODEL());
}

function authHeader() {
  const apiKey = getSetting('OPENAI_API_KEY');
  if (!isUsableKey(apiKey)) throw new Error('请先在设置中填写图片 API Key');
  return { Authorization: `Bearer ${apiKey}` };
}

async function parse(res, tag) {
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    throw new Error(`${tag} 接口错误 ${res.status}：${data?.error?.message || text.slice(0, 300)}`);
  }
  return data;
}

function toItems(data, size) {
  const [w, h] = String(size || '').split('x').map(Number);
  const rows = Array.isArray(data?.data) ? data.data : [];
  const items = rows
    .map((row) => {
      if (row.b64_json) {
        return { kind: 'image', mime: 'image/png', dataUrl: `data:image/png;base64,${row.b64_json}`, width: w, height: h };
      }
      if (row.url) return { kind: 'image', mime: 'image/png', dataUrl: row.url, remote: true, width: w, height: h };
      return null;
    })
    .filter(Boolean);
  if (!items.length) throw new Error('OpenAI 未返回图片数据');
  return items;
}

async function requestOnce(prompt, size, refImages, { edit, quality, transparentBackground = false, n = 1 }) {
  try {
    if (refImages.length) {
      // 图生图 / 图像编辑走 multipart
      const form = new FormData();
      form.append('model', MODEL());
      form.append('prompt', prompt);
      form.append('size', size);
      form.append('n', String(n));
      if (quality) form.append('quality', quality);
      if (transparentBackground) form.append('background', 'transparent');
      if (edit?.mask) form.append('mask', new Blob([edit.mask], { type: 'image/png' }), 'reference-mask.png');
      refImages.forEach((dataUrl, index) => {
        const blob = edit && index === 0
          ? new Blob([edit.image], { type: 'image/png' })
          : dataUrlToBlob(dataUrl);
        form.append('image[]', blob, `reference-${index}.png`);
      });
      const res = await fetch(`${BASE()}/images/edits`, {
        method: 'POST',
        headers: authHeader(),
        body: form,
      });
      return toItems(await parse(res, 'OpenAI'), size);
    }

    const res = await fetch(`${BASE()}/images/generations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...authHeader() },
      body: JSON.stringify({ model: MODEL(), prompt, size, n, quality, ...(transparentBackground ? { background: 'transparent' } : {}) }),
    });
    return toItems(await parse(res, 'OpenAI'), size);
  } catch (error) {
    // 某些 OpenAI 兼容中转站不识别 background 参数，自动回退到本地 alpha 后处理。
    if (transparentBackground && /background|transparent|unknown|unsupported|invalid.*param/i.test(error?.message || '')) {
      return requestOnce(prompt, size, refImages, { edit, quality, transparentBackground: false, n });
    }
    throw error;
  }
}

export async function images(params, onProgress = () => {}) {
  const {
    prompt = '',
    negativePrompt = '',
    ratio = '1:1',
    count = 1,
    refImages = [],
    sourceSize = null,
    preserveSource = false,
    transparentBackground = false,
    op = '',
    mask = '',
    feather = 8,
    preserveOutside = true,
    quality: requestedQuality = '',
  } = params;
  if (!prompt.trim()) throw new Error('提示词不能为空');
  if (!MODEL()) throw new Error('请先在设置中填写图像模型 ID');

  const inpaint = op === 'inpaint';
  const n = Math.max(1, Math.min(inpaint ? 4 : 10, Number(count) || 1));
  const refs = refImages.slice(0, inpaint ? 1 : 10);
  // gpt-image-1 只有 1024²/1536×1024/1024×1536 三档，原图尺寸只能取最接近的一档
  let size;
  let edit = null;
  let restoreEdit = null;
  if (inpaint) {
    if (!refs.length) throw new Error('局部重绘需要一张底图');
    onProgress('正在准备蒙版', 4);
    edit = await prepareInpaintEdit({ imageDataUrl: refs[0], maskDataUrl: mask });
    // 工作画布尺寸即 /images/edits 支持的档位
    size = `${edit.canvasWidth}x${edit.canvasHeight}`;
    restoreEdit = (item) =>
      restoreInpaintResult(item, edit, { feather, preserveOutside });
  } else {
    size = sourceSize ? nearestOpenAISize(sourceSize) : ratioSize(ratio, RATIOS_OPENAI);
    if (preserveSource && refs.length === 1) {
      edit = await prepareReferenceEdit(refs[0], size, sourceSize, { transparentBackground });
      restoreEdit = (item) => restoreReferenceEdit(item, edit);
    }
  }
  // 已配置质量时透传；模板可显式指定本次质量，否则沿用全局设置。
  const useQuality = Boolean(requestedQuality) || Boolean(getSetting('OPENAI_IMAGE_QUALITY')) || MODEL().startsWith('gpt-image-');
  const quality = useQuality ? requestedQuality || getImageQuality() : undefined;
  const requestPrompt = [prompt, negativePrompt.trim() ? '负向提示词 / Avoid: ' + negativePrompt.trim() : '', edit?.prompt]
    .filter(Boolean).join('\n\n');

  // 部分中转站 / gpt-image 模型会忽略 batch 请求里的 n，只返回 1 张；
  // 因此每张图单独发起一次 n=1 的调用，保证「生成数量」严格生效。
  const out = new Array(n).fill(null);
  let cursor = 0;
  let completed = 0;
  let lastErr = null;
  onProgress(`正在生成 1 / ${n} 张`, Math.round(100 / n / 2));

  async function worker() {
    while (cursor < n) {
      const index = cursor++;
      try {
        const items = await requestOnce(requestPrompt, size, refs, { edit, quality, transparentBackground });
        out[index] = items[0] || null;
        if (!out[index]) throw new Error('OpenAI 未返回图片数据');
      } catch (err) {
        lastErr = err;
      } finally {
        completed++;
        if (completed < n) {
          onProgress(`正在生成 ${Math.min(completed + 1, n)} / ${n} 张`, Math.round((completed / n) * 90));
        }
      }
    }
  }

  // 并发 3，避免一次性对中转站发起过多请求
  const workers = Math.min(n, 3);
  await Promise.all(Array.from({ length: workers }, () => worker()));

  // URL 模式需要下载落地，保证历史记录可用
  const items = out.filter(Boolean);
  if (!items.length) throw lastErr || new Error('OpenAI 未返回图片数据');
  for (const item of items) {
    if (item.remote) {
      const remote = await fetch(item.dataUrl);
      if (!remote.ok) throw new Error('下载生成结果失败：HTTP ' + remote.status);
      const buffer = Buffer.from(await remote.arrayBuffer());
      item.dataUrl = `data:${remote.headers.get('content-type') || 'image/png'};base64,${buffer.toString('base64')}`;
      item.mime = splitDataUrl(item.dataUrl)?.mime || 'image/png';
      delete item.remote;
    }
  }

  let results = restoreEdit ? await Promise.all(items.map((item) => restoreEdit(item))) : items;
  if (transparentBackground && !restoreEdit) results = await Promise.all(results.map(removeBackgroundItem));
  onProgress('完成', 100);
  return results;
}

export async function video() {
  throw new Error('OpenAI 当前不支持视频生成，请把 PROVIDER 切换为 ark');
}
