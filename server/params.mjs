// 生成参数归一化与模板字段清洗：服务端入参白名单、显式字段识别、视频时长/分辨率能力读取。
import { IMAGE_QUALITIES, getVideoResolution } from '../lib/settings.mjs';
import { STYLE_IDS } from '../lib/styles.mjs';
import { normalizeSkillId } from '../lib/skills.mjs';
import { dimsFromDataUrl } from '../lib/media.mjs';
import { EMPTY_MASK_MESSAGE } from '../lib/inpaint.mjs';
import { MAX_IMAGE_COUNT, MAX_REF_IMAGES, RATIO_IDS, SIZE_MIN, SIZE_MAX, SEED_MAX } from './http.mjs';

/** 模板字段值白名单清洗：仅保留合法字段 key 的字符串/数字/布尔值 */
export function normalizeTemplateValues(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (count >= 32) break;
    if (!/^[a-z][a-z0-9_]{1,31}$/.test(key)) continue;
    if (value === undefined || value === null) continue;
    if (typeof value === 'string') out[key] = value.slice(0, 1000);
    else if (typeof value === 'number') {
      if (Number.isFinite(value)) out[key] = value;
      else continue;
    } else if (typeof value === 'boolean') out[key] = value;
    else continue;
    count++;
  }
  return out;
}

export function normalize(params = {}) {
  const refImages = Array.isArray(params.refImages)
    ? params.refImages
        .filter((item) => typeof item === 'string' && item.startsWith('data:'))
        .slice(0, MAX_REF_IMAGES)
    : [];
  const ratio = String(params.ratio || '1:1');
  // 前端上传前会压缩参考图，这里保留用户原始像素尺寸（与 refImages 同序）
  const refSizes = refImages.map((ref, i) => {
    const raw = Array.isArray(params.refSizes) ? params.refSizes[i] : null;
    const width = Math.round(Number(raw?.width) || 0);
    const height = Math.round(Number(raw?.height) || 0);
    if (width > 0 && height > 0 && width <= 12000 && height <= 12000) return { width, height };
    return dimsFromDataUrl(ref);
  });
  const width = Math.round(Number(params.size?.width) || 0);
  const height = Math.round(Number(params.size?.height) || 0);
  const size =
    width >= SIZE_MIN && width <= SIZE_MAX && height >= SIZE_MIN && height <= SIZE_MAX
      ? { width, height }
      : null;
  // 局部重绘仅接受 op='inpaint'；其余情况按普通生成处理，蒙版字段忽略
  const op = params.op === 'inpaint' ? 'inpaint' : '';
  let mask = '';
  if (op === 'inpaint') {
    const rawMask = typeof params.mask === 'string' ? params.mask.trim() : '';
    if (!rawMask) {
      throw Object.assign(new Error(EMPTY_MASK_MESSAGE), { statusCode: 400, code: 'EMPTY_MASK' });
    }
    if (!rawMask.startsWith('data:image/png;base64,')) {
      throw Object.assign(new Error('蒙版仅支持 PNG 图片'), { statusCode: 400, code: 'INVALID_MASK' });
    }
    mask = rawMask;
  }
  const rawFeather = params.feather;
  const featherNum = rawFeather === undefined || rawFeather === null || rawFeather === '' ? 8 : Number(rawFeather);
  const feather = Math.max(0, Math.min(32, Math.round(Number.isFinite(featherNum) ? featherNum : 8)));
  const preserveOutside = params.preserveOutside === false ? false : true;
  const countMax = op === 'inpaint' ? 4 : MAX_IMAGE_COUNT;
  const qualityRaw = String(params.quality || '').trim().toLowerCase();
  const templateId = typeof params.templateId === 'string' ? params.templateId.trim().slice(0, 64) : '';
  return {
    prompt: String(params.prompt || '').slice(0, 4000),
    negativePrompt: String(params.negativePrompt || '').slice(0, 2000),
    ratio: RATIO_IDS.includes(ratio) ? ratio : '1:1',
    size,
    op,
    mask,
    feather,
    preserveOutside,
    count: Math.max(1, Math.min(countMax, Number(params.count) || 1)),
    seed: (() => {
      const digits = String(params.seed ?? '').replace(/[^\d]/g, '').slice(0, 12);
      return digits ? String(Math.min(Number(digits), SEED_MAX)) : '';
    })(),
    style: STYLE_IDS.includes(params.style) ? params.style : 'none',
    // 提示词 Skill：只接受 skills/ 目录里已加载的 id；skillStyle 为系列统一用的风格锁定文本
    skill: normalizeSkillId(params.skill),
    skillStyle: String(params.skillStyle || '')
      .trim()
      .slice(0, 500),
    // 作图模板：templateId + templateValues（字段值在生成链路里由 resolveTemplate 校验并组装）
    templateId,
    templateValues: normalizeTemplateValues(params.templateValues),
    quality: IMAGE_QUALITIES.includes(qualityRaw) ? qualityRaw : '',
    refImages,
    refSizes,
    // 逐张处理：每张参考图单独调用一次模型，各自出图（可各自保持原尺寸）
    perRef: Boolean(params.perRef) && refImages.length > 1,
    strength: Math.max(0.1, Math.min(1, Number(params.strength) || 0.65)),
    resolution: String(params.resolution || getVideoResolution()).toLowerCase(),
    // 视频时长：这里只做整数与宽松范围校验，具体范围由服务商按当前模型决定（见 runTask）
    duration: Math.max(1, Math.min(60, Math.round(Number(params.duration) || 5))),
    firstFrame: typeof params.firstFrame === 'string' && params.firstFrame.startsWith('data:') ? params.firstFrame : '',
  };
}

/** 记录请求体里用户显式传入的参数键；模板默认值只补未显式传入的项 */
export function explicitTemplateFields(raw) {
  const set = new Set();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return set;
  const hasValue = (key) =>
    Object.prototype.hasOwnProperty.call(raw, key) &&
    raw[key] !== undefined &&
    raw[key] !== null &&
    String(raw[key]).trim() !== '';
  if (hasValue('ratio')) set.add('ratio');
  if (hasValue('count')) set.add('count');
  if (hasValue('negativePrompt')) set.add('negativePrompt');
  if (hasValue('strength')) set.add('strength');
  if (hasValue('quality') && IMAGE_QUALITIES.includes(String(raw.quality).trim().toLowerCase())) {
    set.add('quality');
  }
  const style = String(raw.style || '').trim();
  if (STYLE_IDS.includes(style) && style !== 'none') set.add('style');
  return set;
}

/** 服务商声明的视频时长范围（可导出 videoDuration 函数或对象）；未声明时不限制，交由服务商自行校验 */
export function videoDurationRange(provider) {
  let raw = null;
  try {
    raw = typeof provider?.videoDuration === 'function' ? provider.videoDuration() : provider?.videoDuration;
  } catch {}
  const min = Math.max(1, Math.round(Number(raw?.min) || 1));
  const max = Math.max(min, Math.round(Number(raw?.max) || 60));
  return { min, max };
}

/** 服务商声明的视频分辨率档位（可导出 videoResolutions 函数或数组）；未声明时按 480p/720p/1080p */
export function videoResolutionsList(provider, model) {
  let raw = null;
  try {
    raw = typeof provider?.videoResolutions === 'function' ? provider.videoResolutions(model) : provider?.videoResolutions;
  } catch {}
  const list = Array.isArray(raw) ? raw.map((r) => String(r).toLowerCase()).filter(Boolean) : [];
  const uniq = [...new Set(list)];
  return uniq.length ? uniq : ['480p', '720p', '1080p'];
}
