// 火山方舟（豆包 Seedream 图像 / Seedance 视频）适配器
// 文档：https://ark.volcengine.com/docs/image-generation-api
//      https://ark.volcengine.com/docs/create-video-generation-task-api

import { RATIOS_2K, ratioSize, urlToDataUrl, sleep, fitSize } from '../lib/media.mjs';
import { getSetting, isUsableKey } from '../lib/settings.mjs';

export const id = 'ark';
export const label = '方舟兼容生成接口';
export const short = '方舟兼容接口';
export const defaultBaseUrl = 'https://ark.cn-beijing.volces.com/api/v3';
export const supports = { image: true, video: true, imageEdit: true, seed: true };
export const maxRefImages = 10; // Seedream 4.0 组图参考上限

const SEED_MAX = 2147483647; // 方舟 seed 取值范围 0 ~ 2^31-1

/** 把前端传来的种子解析成方舟可接受的整数；无效则返回 null（不传该字段） */
function parseSeed(value) {
  const digits = String(value ?? '').replace(/[^\d]/g, '');
  if (!digits) return null;
  return Math.min(Number(digits), SEED_MAX);
}

const BASE = () => getSetting('ARK_BASE_URL') || 'https://ark.cn-beijing.volces.com/api/v3';
const IMAGE_MODEL = () => getSetting('ARK_IMAGE_MODEL');
const VIDEO_MODEL = () => getSetting('ARK_VIDEO_MODEL');

/**
 * 当前视频模型支持的时长范围（整数秒）：
 * Seedance 2.0 / fast / mini 为 4–15 秒，2.5 为 4–30 秒，1.0 系列为 2–12 秒；未知模型按 4–15 秒处理。
 */
export function videoDuration() {
  const id = VIDEO_MODEL().toLowerCase();
  if (id.includes('seedance-2-5') || id.includes('seedance-2.5')) return { min: 4, max: 30 };
  if (id.includes('seedance-2')) return { min: 4, max: 15 };
  if (id.includes('seedance-1')) return { min: 2, max: 12 };
  return { min: 4, max: 15 };
}

/**
 * 当前视频模型支持的分辨率档位（小写）：
 * Seedance 2.0 标准版（doubao-seedance-2-0-260128）支持 480P/720P/1080P/4K；
 * 2.0 fast / mini 与 2.5 flash 仅 480P/720P；2.5 标准版支持 480P/720P/1080P/4K；
 * 1.0 系列与未知模型按 480P/720P/1080P 处理。
 */
export function videoResolutions() {
  const id = VIDEO_MODEL().toLowerCase();
  if (/seedance-2-5|seedance-2\.5|seedance-2/.test(id)) {
    return /flash|fast|mini|lite/.test(id) ? ['480p', '720p'] : ['480p', '720p', '1080p', '4k'];
  }
  return ['480p', '720p', '1080p'];
}

export function live() {
  return isUsableKey(getSetting('ARK_API_KEY'));
}

export function imageLive() {
  return Boolean(IMAGE_MODEL()) && live();
}

export function videoLive() {
  return Boolean(VIDEO_MODEL()) && live();
}

async function request(pathname, init = {}) {
  const apiKey = getSetting('ARK_API_KEY');
  if (!isUsableKey(apiKey)) throw new Error('未配置方舟 API Key，请点右上角齿轮填入后重试');
  const baseUrl = BASE();
  const res = await fetch(baseUrl + pathname, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    let message = data?.error?.message || data?.message || text.slice(0, 300) || `HTTP ${res.status}`;
    // 常见误配：中转站把视频接口地址填成了 OpenAI 风格的 /v1，而方舟原生接口在 /api/v3 下
    if (res.status === 404 && pathname.startsWith('/contents/generations') && /\/v1\/?$/i.test(baseUrl)) {
      let suggestion = 'https://<域名>/api/v3';
      try {
        suggestion = `${new URL(baseUrl).origin}/api/v3`;
      } catch {
        // 保持占位提示
      }
      message += `。当前视频接口地址以 /v1 结尾，方舟原生视频接口位于 ${suggestion}，请在「设置 → 视频模型 → 接口地址」改为该地址后重试`;
    }
    // 503 Task request failed：中转站/服务商侧任务创建失败，常见于模型 ID 未开通或暂不可用
    if (res.status === 503 && /task request failed/i.test(message) && pathname === '/contents/generations/tasks') {
      message += '。该视频模型可能在当前服务商处未开通或暂不可用，请在「设置 → 视频模型」中确认模型 ID 是否为其支持的 Seedance 模型（如 doubao-seedance-2-0-fast / doubao-seedance-2-0-mini-l / doubao-seedance-2.0-aicc），或联系服务商确认该模型已开通';
    }
    throw new Error(`方舟接口错误 ${res.status}：${message}`);
  }
  return data;
}

function buildPrompt(prompt, negativePrompt) {
  if (!negativePrompt) return prompt;
  return `${prompt}\n\n【需要避免的画面元素】${negativePrompt}`;
}

/**
 * Seedance / Seedream 要求显式尺寸，单边 512–4096。
 * 「原图尺寸」时按原宽高比缩放，不改比例。
 */
function sizeFromDims(dims) {
  const fitted = fitSize(dims, { minSide: 512, maxSide: 4096, step: 8 });
  if (!fitted) return null;
  return `${fitted.width}x${fitted.height}`;
}

export async function images(params, onProgress = () => {}) {
  const {
    prompt = '',
    negativePrompt = '',
    ratio = '1:1',
    count = 1,
    refImages = [],
    sourceSize = null,
  } = params;

  if (!prompt.trim()) throw new Error('提示词不能为空');
  if (!IMAGE_MODEL()) throw new Error('请先在设置中填写图像模型 ID');

  const total = Math.max(1, Math.min(10, Number(count) || 1));
  const size = (sourceSize && sizeFromDims(sourceSize)) || ratioSize(ratio, RATIOS_2K);
  const baseSeed = parseSeed(params.seed); // 服务端留空时会生成好种子再传进来
  const out = [];

  for (let i = 0; i < total; i++) {
    const usedSeed = baseSeed === null ? null : (baseSeed + i) % (SEED_MAX + 1);
    onProgress(`方舟出图 ${i + 1} / ${total}`, 10 + Math.round((i / total) * 80));

    const body = {
      model: IMAGE_MODEL(),
      prompt: buildPrompt(prompt, negativePrompt),
      size,
      sequential_image_generation: 'disabled',
      response_format: 'b64_json',
      watermark: false,
    };
    if (usedSeed !== null) body.seed = usedSeed;
    if (refImages.length) body.image = refImages.slice(0, 10);

    const data = await request('/images/generations', { method: 'POST', body: JSON.stringify(body) });
    const item = data?.data?.[0];
    if (!item) throw new Error('方舟未返回图片数据');

    let dataUrl = null;
    if (item.b64_json) {
      dataUrl = `data:image/png;base64,${item.b64_json}`;
    } else if (item.url) {
      dataUrl = await urlToDataUrl(item.url);
    }
    if (!dataUrl) throw new Error('方舟返回结果缺少图片内容');

    const [reqW, reqH] = String(size).split('x').map(Number);
    out.push({
      kind: 'image',
      mime: dataUrl.slice(5, dataUrl.indexOf(';')),
      dataUrl,
      width: item.size ? Number(String(item.size).split('x')[0]) : reqW,
      height: item.size ? Number(String(item.size).split('x')[1]) : reqH,
      ...(usedSeed !== null ? { seed: usedSeed } : {}),
    });
  }

  onProgress('完成', 100);
  return out;
}

export async function video(params, onProgress = () => {}) {
  const {
    prompt = '',
    ratio = '16:9',
    resolution = '720p',
    duration = 5,
    firstFrame = '',
  } = params;

  if (!prompt.trim() && !firstFrame) throw new Error('请填写运镜描述或上传首帧图');
  if (!VIDEO_MODEL()) throw new Error('请先在设置中填写视频模型 ID');

  // 时长以当前模型的支持范围为准；服务端通常已按范围归整，这里再兜底校验一次
  const { min: minDuration, max: maxDuration } = videoDuration();
  const parsedDuration = Math.round(Number(duration));
  if (!Number.isFinite(parsedDuration) || parsedDuration < minDuration || parsedDuration > maxDuration) {
    throw new Error(`当前视频模型支持 ${minDuration}–${maxDuration} 秒，请调整视频时长`);
  }

  // 分辨率兜底归整：当前模型不支持的档位（如 fast/mini 选 4K）回落到 720p
  const allowedRes = videoResolutions();
  const wantedRes = String(resolution || '').toLowerCase();
  const useResolution = allowedRes.includes(wantedRes) ? wantedRes : allowedRes.includes('720p') ? '720p' : allowedRes[0];

  const content = [];
  if (prompt.trim()) content.push({ type: 'text', text: prompt });
  if (firstFrame) content.push({ type: 'image_url', image_url: { url: firstFrame } });

  const seed = parseSeed(params.seed); // 服务端留空时会生成好种子再传进来
  const body = {
    model: VIDEO_MODEL(),
    content,
    resolution: useResolution,
    ratio,
    duration: parsedDuration,
    watermark: false,
  };
  if (seed !== null) body.seed = seed;

  onProgress('已提交视频任务，等待排队', 8);
  const created = await request('/contents/generations/tasks', {
    method: 'POST',
    body: JSON.stringify(body),
  });
  const taskId = created?.id;
  if (!taskId) throw new Error('方舟未返回视频任务 ID');

  const deadline = Date.now() + 12 * 60 * 1000;
  let elapsed = 0;

  while (Date.now() < deadline) {
    await sleep(4000);
    elapsed += 4;
    const info = await request(`/contents/generations/tasks/${taskId}`);
    const status = info?.status;

    if (status === 'succeeded') {
      const url = info?.content?.video_url;
      if (!url) throw new Error('视频任务成功但未返回下载地址');
      onProgress('正在下载视频', 94);
      const dataUrl = await urlToDataUrl(url);
      onProgress('完成', 100);
      const returnedSeed = Number(info?.seed);
      const usedSeed = Number.isFinite(returnedSeed) && info?.seed !== undefined && info?.seed !== null
        ? returnedSeed
        : seed;
      return {
        kind: 'video',
        mime: 'video/mp4',
        dataUrl,
        duration: parsedDuration,
        poster: info?.content?.last_frame_url || null,
        ...(usedSeed !== null ? { seed: usedSeed } : {}),
      };
    }
    if (status === 'failed') {
      throw new Error(`视频生成失败：${info?.error?.message || '未知原因'}`);
    }
    const pseudo = Math.min(90, 10 + Math.round(elapsed * 1.6));
    onProgress(status === 'queued' ? '排队中…' : `视频渲染中（已 ${elapsed}s）`, pseudo);
  }

  throw new Error('视频生成超时（超过 12 分钟），请稍后在方舟控制台查看任务');
}
