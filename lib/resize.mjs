// 把服务商返回的图片统一收敛到用户请求的精确像素尺寸。
// 部分服务商只能按固定档位 / 最小边长出图（如 OpenAI 三档固定尺寸、
// 方舟单边下限 512），这里在拿到结果后按目标尺寸做等比缩放 + 居中裁切，
// 保证成品宽高与参数面板里的尺寸完全一致。

import path from 'node:path';
import { createRequire } from 'node:module';
import { splitDataUrl } from './media.mjs';

// SEA 打包后的主脚本里 require 只能加载内置模块，第三方原生模块 sharp
// 需要通过 createRequire 显式指向 exe 所在目录（开发模式仍按当前源码解析）。
const PACKAGED = typeof __TATUM_PACKAGED__ !== 'undefined' && __TATUM_PACKAGED__;

let sharpPromise = null;
export function loadSharp() {
  if (!sharpPromise) {
    const require = createRequire(
      PACKAGED ? path.join(path.dirname(process.execPath), 'package.json') : import.meta.url
    );
    sharpPromise = Promise.resolve(require('sharp')).then((mod) => mod.default || mod);
  }
  return sharpPromise;
}

function normalizeTarget(target) {
  const width = Math.round(Number(target?.width) || 0);
  const height = Math.round(Number(target?.height) || 0);
  if (width < 1 || height < 1) return null;
  return { width, height };
}

function pickEncoder(pipeline, format) {
  if (format === 'jpeg' || format === 'jpg') {
    return { pipeline: pipeline.jpeg({ quality: 92 }), mime: 'image/jpeg' };
  }
  if (format === 'webp') {
    return { pipeline: pipeline.webp({ quality: 92 }), mime: 'image/webp' };
  }
  return { pipeline: pipeline.png(), mime: 'image/png' };
}

/** 预览缩略图保留完整画面与透明通道，不修改原始文件。 */
export async function thumbnailBuffer(input) {
  const sharp = await loadSharp();
  return sharp(input)
    .rotate()
    .resize(320, 320, { fit: 'inside', withoutEnlargement: true })
    .webp({ quality: 85 })
    .toBuffer();
}

/**
 * 将图片字节缩放到精确的目标宽高（保持完整画面，透明区域补齐画布）。
 * @param {Buffer} input
 * @param {{width:number,height:number}} target
 * @param {string} mimeHint
 */
export async function resizeBufferToExact(input, target, mimeHint = 'image/png') {
  const size = normalizeTarget(target);
  if (!size || !Buffer.isBuffer(input) || !input.length) return null;
  const sharp = await loadSharp();
  const meta = await sharp(input, { failOn: 'none' }).metadata();
  if (meta.width === size.width && meta.height === size.height) {
    // 尺寸已精确一致：保留原始图片数据，不重新编码
    const mime = mimeHint || (meta.format ? `image/${meta.format}` : 'image/png');
    return { buffer: input, mime, width: size.width, height: size.height, resized: false };
  }
  const resized = sharp(input, { failOn: 'none' }).resize(size.width, size.height, {
    fit: 'contain',
    background: { r: 255, g: 255, b: 255, alpha: 0 },
  });
  const { pipeline, mime } = pickEncoder(resized, meta.format);
  const buffer = await pipeline.toBuffer();
  return { buffer, mime, width: size.width, height: size.height, resized: true };
}

/**
 * 把生成结果项（data URL 形式）收敛到目标尺寸，返回新的结果项。
 * 非 data URL（如远程地址）或无效目标尺寸时原样返回。
 */
export async function resizeItemToExact(item, target) {
  const size = normalizeTarget(target);
  if (!size || !item || typeof item.dataUrl !== 'string') return item;
  const parts = splitDataUrl(item.dataUrl);
  if (!parts) return item;
  const input = Buffer.from(parts.base64, 'base64');
  const out = await resizeBufferToExact(input, size, parts.mime);
  if (!out) return item;
  return {
    ...item,
    mime: out.mime,
    dataUrl: `data:${out.mime};base64,${out.buffer.toString('base64')}`,
    width: out.width,
    height: out.height,
  };
}
