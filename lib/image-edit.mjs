// 原图尺寸编辑：等比补齐模型画布，提交透明遮罩，并将结果映射回原图。
import { splitDataUrl } from './media.mjs';
import { loadSharp } from './resize.mjs';

export function wantsTransparentBackground(prompt = '', negativePrompt = '') {
  const text = `${prompt}\n${negativePrompt}`.toLowerCase();
  return /透明背景|背景透明|背景色透明|透明区域|透明底|边框外[\s\S]{0,12}透明|transparent\s+background|transparent\s+backgrounds|alpha\s+background/.test(text);
}

/** 从四周连通的近似背景色中生成 alpha，避免只依赖模型是否理解“透明”。 */
export async function removeConnectedBackground(buffer, { threshold = 52, edgeThreshold = 86 } = {}) {
  const sharp = await loadSharp();
  const source = await sharp(buffer).rotate().ensureAlpha().toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
  const { data, info } = source;
  const { width, height, channels } = info;
  if (width < 2 || height < 2) return buffer;

  const border = [];
  const pushBorder = (x, y) => {
    const p = (y * width + x) * channels;
    border.push([data[p], data[p + 1], data[p + 2]]);
  };
  for (let x = 0; x < width; x++) { pushBorder(x, 0); pushBorder(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { pushBorder(0, y); pushBorder(width - 1, y); }
  const channelMedian = channel => {
    const values = border.map(color => color[channel]).sort((a, b) => a - b);
    return values[Math.floor(values.length / 2)];
  };
  const background = [channelMedian(0), channelMedian(1), channelMedian(2)];
  const distance = (offset, color = background) => Math.max(
    Math.abs(data[offset] - color[0]),
    Math.abs(data[offset + 1] - color[1]),
    Math.abs(data[offset + 2] - color[2])
  );
  const visited = new Uint8Array(width * height);
  const queue = [];
  const add = (x, y) => {
    const index = y * width + x;
    if (visited[index]) return;
    const offset = index * channels;
    if (distance(offset) > threshold) return;
    visited[index] = 1;
    queue.push(index);
  };
  for (let x = 0; x < width; x++) { add(x, 0); add(x, height - 1); }
  for (let y = 1; y < height - 1; y++) { add(0, y); add(width - 1, y); }
  for (let cursor = 0; cursor < queue.length; cursor++) {
    const index = queue[cursor];
    const x = index % width;
    const y = Math.floor(index / width);
    const current = index * channels;
    const neighbors = x > 0 ? [index - 1] : [];
    if (x + 1 < width) neighbors.push(index + 1);
    if (y > 0) neighbors.push(index - width);
    if (y + 1 < height) neighbors.push(index + width);
    for (const next of neighbors) {
      if (visited[next]) continue;
      const offset = next * channels;
      const local = Math.max(
        Math.abs(data[offset] - data[current]),
        Math.abs(data[offset + 1] - data[current + 1]),
        Math.abs(data[offset + 2] - data[current + 2])
      );
      if (local > edgeThreshold || distance(offset) > threshold) continue;
      visited[next] = 1;
      queue.push(next);
    }
  }
  let removed = 0;
  for (let index = 0; index < visited.length; index++) {
    if (visited[index]) { data[index * channels + 3] = 0; removed++; }
  }
  if (!removed) return buffer;
  return sharp(data, { raw: { width, height, channels } }).png().toBuffer();
}

export async function removeBackgroundItem(item) {
  const parts = splitDataUrl(item?.dataUrl);
  if (!parts) return item;
  const input = Buffer.from(parts.base64, 'base64');
  const sharp = await loadSharp();
  const alpha = await sharp(input).ensureAlpha().extractChannel('alpha').raw().toBuffer();
  if (alpha.some(value => value < 255)) return item;
  const buffer = await removeConnectedBackground(input);
  return {
    ...item,
    mime: 'image/png',
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
  };
}

export async function prepareReferenceEdit(dataUrl, canvasSize, targetSize, options = {}) {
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
  const transparentBackground = Boolean(options.transparentBackground);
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
    transparentBackground ? 'The final image must have a real transparent alpha background outside the visible artwork. Do not paint white, gray or colored pixels into the exterior background.' : '',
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
    transparentBackground,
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
  const cropped = sharp(working).extract(edit.content);
  const rgb = await cropped
    .resize(edit.target.width, edit.target.height, { fit: 'fill' })
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer();
  let generatedAlpha = null;
  const workingMeta = await sharp(working).metadata();
  if (edit.transparentBackground && !edit.alpha && workingMeta.hasAlpha) {
    const candidate = await sharp(working)
      .extract(edit.content)
      .resize(edit.target.width, edit.target.height, { fit: 'fill' })
      .extractChannel('alpha')
      .raw()
      .toBuffer();
    if (candidate.some(value => value < 255)) generatedAlpha = candidate;
  }
  let result = sharp(rgb, { raw: { ...edit.target, channels: 3 } });
  if (edit.alpha) result = result.joinChannel(edit.alpha, { raw: { ...edit.target, channels: 1 } });
  else if (generatedAlpha) result = result.joinChannel(generatedAlpha, { raw: { ...edit.target, channels: 1 } });
  let buffer = await result.png().toBuffer();
  if (edit.transparentBackground && !edit.alpha && !generatedAlpha) buffer = await removeConnectedBackground(buffer);
  return {
    ...item,
    mime: 'image/png',
    width: edit.target.width,
    height: edit.target.height,
    dataUrl: `data:image/png;base64,${buffer.toString('base64')}`,
  };
}
