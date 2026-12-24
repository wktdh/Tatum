// 局部重绘（inpaint）：把当前画布与蒙版适配到模型工作画布，提交后还原尺寸并按蒙版合成回原图。
//
// 约定（模块内部统一）：
//   蒙版图片中「白色 / 不透明」= 需要重绘的区域，「黑色 / 透明」= 保留区域。
//   发给 OpenAI 兼容接口的蒙版则按 /images/edits 约定：透明（alpha=0）为可编辑区，不透明为保留区。

import { splitDataUrl, nearestOpenAISize } from './media.mjs';
import { loadSharp } from './resize.mjs';

export const EMPTY_MASK_MESSAGE = '请先涂抹需要重绘的区域';
const MASK_EDITABLE_MIN = 8; // 蒙版亮度低于该值视为保留区，过滤画布抗锯齿产生的杂点
const MAX_FEATHER = 64;

/**
 * 局部重绘专用提示词：不叠加画面风格与提示词 Skill，避免整图风格模板覆盖「只改局部」的约束。
 * @param {string} prompt 用户填写的修改描述
 * @param {string} [negativePrompt] 负向提示词
 */
export function buildInpaintPrompt(prompt, negativePrompt = '') {
  const text = String(prompt || '').trim();
  const guide =
    'Only modify the area marked by the mask. Keep everything outside the mask exactly unchanged, including composition, perspective, lighting direction, shadows, color tone and texture. The edited area must blend seamlessly with its surroundings and match the original grain and sharpness. Do not add borders, frames or watermarks unless explicitly requested.';
  const avoid = String(negativePrompt || '').trim();
  return [text, guide, avoid ? `负向提示词 / Avoid: ${avoid}` : ''].filter(Boolean).join('\n\n');
}

function fail(message, code) {
  throw Object.assign(new Error(message), { code });
}

function decodeDataUrl(dataUrl, label, code) {
  const parts = splitDataUrl(dataUrl);
  if (!parts) fail(`${label}数据格式无法识别`, code);
  return Buffer.from(parts.base64, 'base64');
}

/**
 * 生成发给 OpenAI 兼容 /images/edits 的蒙版 PNG。
 * @param {Buffer} editableGray 工作画布灰度蒙版：>0 为可编辑区
 * @param {number} width
 * @param {number} height
 * @returns {Promise<Buffer>}
 */
export async function buildProviderMask(editableGray, width, height) {
  const sharp = await loadSharp();
  const rgba = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    // alpha=0 为可编辑区，alpha=255 为保留区；RGB 置黑避免颜色信息干扰
    rgba[i * 4 + 3] = editableGray[i] >= MASK_EDITABLE_MIN ? 0 : 255;
  }
  return sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/**
 * 为局部重绘准备模型输入：工作画布图、蒙版、几何映射，以及还原合成所需的原图数据。
 *
 * @param {object} input
 * @param {string} input.imageDataUrl 当前画布扁平图（PNG/JPEG/WebP dataURL）
 * @param {string} input.maskDataUrl  与图片同尺寸的蒙版 dataURL（白=重绘，黑/透明=保留）
 * @param {{width:number,height:number}} [input.sourceSize] 目标画布尺寸；缺省使用图片原始尺寸
 */
export async function prepareInpaintEdit({ imageDataUrl, maskDataUrl, sourceSize } = {}) {
  if (typeof imageDataUrl !== 'string') fail('缺少需要重绘的图片数据', 'INVALID_IMAGE');
  if (typeof maskDataUrl !== 'string') fail(EMPTY_MASK_MESSAGE, 'EMPTY_MASK');

  const imageBuffer = decodeDataUrl(imageDataUrl, '图片', 'INVALID_IMAGE');
  const maskBuffer = decodeDataUrl(maskDataUrl, '蒙版', 'INVALID_MASK');

  const sharp = await loadSharp();

  // 统一旋转、色彩空间与透明通道，保证后续宽高与像素读取一致
  let normalized;
  try {
    normalized = await sharp(imageBuffer).rotate().toColourspace('srgb').ensureAlpha().png().toBuffer();
  } catch {
    fail('图片数据无法解析', 'INVALID_IMAGE');
  }
  const meta = await sharp(normalized).metadata();
  const reqW = Math.round(Number(sourceSize?.width) || 0);
  const reqH = Math.round(Number(sourceSize?.height) || 0);
  const target =
    reqW > 0 && reqH > 0
      ? { width: reqW, height: reqH }
      : { width: meta.width, height: meta.height };

  const originalPng =
    target.width === meta.width && target.height === meta.height
      ? normalized
      : await sharp(normalized).resize(target.width, target.height, { fit: 'fill' }).png().toBuffer();

  // 原始分辨率蒙版：用于结果合成时的逐像素权重（白=重绘）
  let maskGray;
  try {
    maskGray = await sharp(maskBuffer)
      .rotate()
      .resize(target.width, target.height, { fit: 'fill' })
      .flatten({ background: '#000000' })
      .greyscale()
      .raw()
      .toBuffer();
  } catch {
    fail('蒙版图片无法解析', 'INVALID_MASK');
  }
  let maskMax = 0;
  for (let i = 0; i < maskGray.length; i++) {
    if (maskGray[i] > maskMax) maskMax = maskGray[i];
  }
  if (maskMax < MASK_EDITABLE_MIN) fail(EMPTY_MASK_MESSAGE, 'EMPTY_MASK');

  // 拆分原图 RGB 与透明通道，供结果合成时保留选区外像素及透明信息
  const originalRgba = await sharp(originalPng).ensureAlpha().raw().toBuffer();
  let hasAlpha = false;
  const pixelCount = target.width * target.height;
  const originalRgb = Buffer.alloc(pixelCount * 3);
  let alpha = null;
  for (let i = 0, p = 0; i < originalRgba.length; i += 4, p += 3) {
    originalRgb[p] = originalRgba[i];
    originalRgb[p + 1] = originalRgba[i + 1];
    originalRgb[p + 2] = originalRgba[i + 2];
    if (originalRgba[i + 3] < 255) hasAlpha = true;
  }
  if (hasAlpha) {
    alpha = Buffer.alloc(pixelCount);
    for (let i = 0, k = 0; i < originalRgba.length; i += 4, k++) alpha[k] = originalRgba[i + 3];
  }

  // 模型工作画布：OpenAI 三档固定尺寸，按比例选最近的一档并居中 letterbox
  const [canvasWidth, canvasHeight] = nearestOpenAISize(target).split('x').map(Number);
  const scale = Math.min(canvasWidth / target.width, canvasHeight / target.height);
  const width = Math.max(1, Math.min(canvasWidth, Math.round(target.width * scale)));
  const height = Math.max(1, Math.min(canvasHeight, Math.round(target.height * scale)));
  const left = Math.floor((canvasWidth - width) / 2);
  const top = Math.floor((canvasHeight - height) / 2);
  const content = { left, top, width, height };

  const image = await sharp(originalPng)
    .resize(width, height, { fit: 'fill' })
    .extend({
      left,
      top,
      right: canvasWidth - width - left,
      bottom: canvasHeight - height - top,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  // 蒙版按同一几何映射到工作画布，内容矩形外的 padding 一律视为保留区
  const maskResized = await sharp(maskGray, {
    raw: { width: target.width, height: target.height, channels: 1 },
  })
    .resize(width, height, { fit: 'fill', kernel: 'nearest' })
    .greyscale()
    .raw()
    .toBuffer();
  const canvasMask = Buffer.alloc(canvasWidth * canvasHeight);
  for (let y = 0; y < height; y++) {
    maskResized.copy(canvasMask, (top + y) * canvasWidth + left, y * width, (y + 1) * width);
  }
  let canvasMax = 0;
  for (let i = 0; i < canvasMask.length; i++) {
    if (canvasMask[i] > canvasMax) canvasMax = canvasMask[i];
  }
  if (canvasMax < MASK_EDITABLE_MIN) fail(EMPTY_MASK_MESSAGE, 'EMPTY_MASK');

  const mask = await buildProviderMask(canvasMask, canvasWidth, canvasHeight);

  return {
    image, // Buffer PNG：工作画布原图（letterbox）
    mask, // Buffer PNG：OpenAI 约定蒙版（透明=可编辑）
    canvasWidth,
    canvasHeight,
    content,
    target,
    originalRgb, // Buffer：目标尺寸原图 RGB 原始像素
    alpha, // Buffer|null：目标尺寸原图透明通道（原图不透明时为 null）
    maskGray, // Buffer：目标尺寸灰度蒙版（0–255，白=重绘）
    canvasMask, // Buffer：工作画布灰度蒙版（0–255，白=可编辑）
  };
}

/**
 * 把模型返回图还原到原画布尺寸，并按蒙版与羽化权重与原图合成。
 * preserveOutside=true 时选区外像素严格来自原图；false 时直接采用模型返回的整张图。
 *
 * @param {{dataUrl:string,mime?:string,width?:number,height?:number}} item
 * @param {Awaited<ReturnType<typeof prepareInpaintEdit>>} edit
 * @param {{feather?:number,preserveOutside?:boolean}} [options]
 */
export async function restoreInpaintResult(item, edit, options = {}) {
  if (!item || !edit) fail('缺少重绘结果或编辑上下文', 'INVALID_RESULT');
  const parts = splitDataUrl(item.dataUrl);
  if (!parts) fail('生成结果未包含可处理的图片数据', 'INVALID_RESULT');

  const sharp = await loadSharp();
  const { target, content, canvasWidth, canvasHeight, originalRgb, alpha, maskGray } = edit;
  const resultInput = Buffer.from(parts.base64, 'base64');

  // 模型可能返回固定档位尺寸：先还原到工作画布，再裁回内容矩形并缩放到原画布尺寸
  let rgb;
  try {
    const working = await sharp(resultInput)
      .rotate()
      .resize(canvasWidth, canvasHeight, { fit: 'fill' })
      .png()
      .toBuffer();
    let cropped = sharp(working);
    // extract 与 resize 分两步执行：同一管线里 extract 会按输入原始尺寸裁切导致越界
    if (
      content.left !== 0 ||
      content.top !== 0 ||
      content.width !== canvasWidth ||
      content.height !== canvasHeight
    ) {
      cropped = cropped.extract(content);
    }
    rgb = await cropped
      .resize(target.width, target.height, { fit: 'fill' })
      .toColourspace('srgb')
      .removeAlpha()
      .raw()
      .toBuffer();
  } catch {
    fail('生成结果图片无法解析', 'INVALID_RESULT');
  }

  const rawFeather = options.feather ?? 8;
  const featherPx = Math.max(0, Math.min(MAX_FEATHER, Number(rawFeather) || 0));
  const keepOutside = options.preserveOutside ?? true;

  let weight = maskGray;
  if (featherPx > 0) {
    // 高斯模糊边缘：sigma 取羽化像素的一半；sharp 模糊后会转为 3 通道，需要再转回灰度
    weight = await sharp(maskGray, {
      raw: { width: target.width, height: target.height, channels: 1 },
    })
      .blur(featherPx / 2)
      .greyscale()
      .raw()
      .toBuffer();
  }

  const out = Buffer.alloc(rgb.length);
  if (!keepOutside) {
    rgb.copy(out);
  } else {
    for (let i = 0, p = 0; i < weight.length; i++, p += 3) {
      const w = weight[i];
      if (w === 0) {
        out[p] = originalRgb[p];
        out[p + 1] = originalRgb[p + 1];
        out[p + 2] = originalRgb[p + 2];
      } else if (w === 255) {
        out[p] = rgb[p];
        out[p + 1] = rgb[p + 1];
        out[p + 2] = rgb[p + 2];
      } else {
        const inv = 255 - w;
        out[p] = Math.round((rgb[p] * w + originalRgb[p] * inv) / 255);
        out[p + 1] = Math.round((rgb[p + 1] * w + originalRgb[p + 1] * inv) / 255);
        out[p + 2] = Math.round((rgb[p + 2] * w + originalRgb[p + 2] * inv) / 255);
      }
    }
  }

  let pipeline = sharp(out, {
    raw: { width: target.width, height: target.height, channels: 3 },
  });
  if (alpha) {
    // 选区外保留原透明通道；重绘区域按权重补为不透明
    const outAlpha = Buffer.alloc(alpha.length);
    for (let i = 0; i < alpha.length; i++) {
      const w = weight[i];
      outAlpha[i] = w > alpha[i] ? w : alpha[i];
    }
    pipeline = pipeline.joinChannel(outAlpha, {
      raw: { width: target.width, height: target.height, channels: 1 },
    });
  }
  const buffer = await pipeline.png().toBuffer();

  return {
    ...item,
    mime: 'image/png',
    width: target.width,
    height: target.height,
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
  };
}
