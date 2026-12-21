// 原图尺寸编辑：等比补齐模型画布，提交透明遮罩，并将结果映射回原图。
import { splitDataUrl } from './media.mjs';
import { loadSharp } from './resize.mjs';

export async function prepareReferenceEdit(dataUrl, canvasSize, targetSize) {
  const parts = splitDataUrl(dataUrl);
  if (!parts) throw new Error('参考图数据格式无法识别');
  const sharp = await loadSharp();
  const source = await sharp(Buffer.from(parts.base64, 'base64'))
    .rotate()
    .toColourspace('srgb')
    .ensureAlpha()
    .png()
    .toBuffer();
  const metadata = await sharp(source).metadata();
  const [canvasWidth, canvasHeight] = canvasSize.split('x').map(Number);
  const target = {
    width: Math.max(1, Math.round(targetSize?.width || metadata.width)),
    height: Math.max(1, Math.round(targetSize?.height || metadata.height)),
  };
  const sourceAlpha = await sharp(source)
    .resize(target.width, target.height, { fit: 'fill' })
    .extractChannel('alpha')
    .raw()
    .toBuffer();
  if (!sourceAlpha.some(value => value > 0)) throw new Error('参考图完全透明，请上传包含可见内容的图片');
  const alpha = sourceAlpha.some(value => value < 255) ? sourceAlpha : null;
  const scale = Math.min(canvasWidth / metadata.width, canvasHeight / metadata.height);
  const width = Math.max(1, Math.round(metadata.width * scale));
  const height = Math.max(1, Math.round(metadata.height * scale));
  const left = Math.floor((canvasWidth - width) / 2);
  const top = Math.floor((canvasHeight - height) / 2);
  const image = await sharp(source)
    .resize(width, height, { fit: 'fill' })
    .extend({
      left,
      right: canvasWidth - width - left,
      top,
      bottom: canvasHeight - height - top,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .png()
    .toBuffer();

  let mask = null;
  if (alpha) {
    const workingAlpha = await sharp(image).extractChannel('alpha').raw().toBuffer();
    const maskPixels = Buffer.alloc(canvasWidth * canvasHeight * 4, 255);
    for (let pixel = 0; pixel < workingAlpha.length; pixel++) {
      // OpenAI 编辑遮罩中 alpha=0 为可编辑，alpha=255 为保护区域。
      maskPixels[pixel * 4 + 3] = workingAlpha[pixel] === 0 ? 255 : 0;
    }
    mask = await sharp(maskPixels, { raw: { width: canvasWidth, height: canvasHeight, channels: 4 } })
      .png()
      .toBuffer();
  }

  const prompt = [
    'Reference image editing geometry:',
    `Working canvas ${canvasWidth}x${canvasHeight}. The reference was uniformly scaled from ${metadata.width}x${metadata.height} and padded for this API request.`,
    `The reference content rectangle is x=${left}, y=${top}, width=${width}, height=${height}. Keep the image at this exact position and proportion. Do not fit the subject to the padded canvas.`,
    'Apply the requested visual changes within this rectangle. Keep the complete original frame and all outer edges visible.',
    alpha ? 'Use the attached edit mask. Preserve the exact silhouette, frame position, width, height, corners and exterior transparency. Frame color, material and decoration may change inside its original geometric footprint. Do not shrink, enlarge, move or crop the frame.' : '',
  ].filter(Boolean).join('\n');
  return {
    image,
    mask,
    alpha,
    target,
    canvasWidth,
    canvasHeight,
    content: { left, top, width, height },
    prompt,
  };
}

export async function restoreReferenceEdit(item, edit) {
  const parts = splitDataUrl(item.dataUrl);
  if (!parts) throw new Error('生成结果未包含可处理的图片数据');
  const sharp = await loadSharp();
  // 中转可能返回与请求不同的分辨率，先还原到工作画布，再逆向裁回原图。
  const working = await sharp(Buffer.from(parts.base64, 'base64'))
    .resize(edit.canvasWidth, edit.canvasHeight, { fit: 'fill' })
    .png()
    .toBuffer();
  const rgb = await sharp(working)
    .extract(edit.content)
    .resize(edit.target.width, edit.target.height, { fit: 'fill' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer();
  let result = sharp(rgb, { raw: { ...edit.target, channels: 3 } });
  if (edit.alpha) result = result.joinChannel(edit.alpha, { raw: { ...edit.target, channels: 1 } });
  const buffer = await result.png().toBuffer();
  return {
    ...item,
    mime: 'image/png',
    width: edit.target.width,
    height: edit.target.height,
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
  };
}
