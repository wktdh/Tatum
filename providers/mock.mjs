// 模拟服务商：不调用任何外部接口，用确定性算法生成构图，用于跑通全链路与界面验收。
// 走的是与真实服务商完全一致的异步任务流程，因此切换 PROVIDER 不需要改动任何界面代码。

import { RATIOS, sleep, splitDataUrl } from '../lib/media.mjs';
import { loadSharp } from '../lib/resize.mjs';

export const id = 'mock';
export const label = '模拟模式（本地构图）';
export const short = '模拟模式';
export const supports = { image: true, video: true, imageEdit: true, inpaint: true, seed: true };
export const maxRefImages = 10;
// 模拟模式不限时长，给一个宽松范围用于界面预览（真实范围见 providers/ark.mjs 的 videoDuration）
export const videoDuration = { min: 1, max: 60 };
export const videoResolutions = ['480p', '720p', '1080p', '4k'];

export function live() {
  return false;
}

const PALETTES = [
  ['#8b6bff', '#63cfe0', '#f4f1ff'],
  ['#ff85a8', '#ffbe73', '#fff3f6'],
  ['#4dc4a0', '#7fc9f2', '#eefaf6'],
  ['#f79bd2', '#a693ff', '#fcf0f9'],
  ['#f0bf46', '#ff9d6e', '#fff8e9'],
  ['#6fa0ff', '#b0a0ff', '#eff4ff'],
  ['#ef8b82', '#ffcf6b', '#fff4f2'],
  ['#3fc9bd', '#96a2ff', '#eefbf9'],
];

function hash32(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function esc(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function wrap(text, per, maxLines = 3) {
  const out = [];
  let line = '';
  for (const ch of String(text)) {
    line += ch;
    if (line.length >= per) {
      out.push(line);
      line = '';
      if (out.length === maxLines) break;
    }
  }
  if (line && out.length < maxLines) out.push(line);
  return out;
}

/**
 * 生成一张抽象构图 SVG
 * @param {object} opts
 * @param {string} opts.prompt 提示词，参与种子计算
 * @param {string} opts.ratio  画幅比例
 * @param {number} opts.seed
 * @param {number} opts.phase  0-1，用于生成视频关键帧的连续变化
 */
export function composeSvg({ prompt = '', ratio = '1:1', seed = 1, phase = 0, tone = '', size = null }) {
  const [w, h] = size || RATIOS[ratio] || RATIOS['1:1'];
  const rand = rng(hash32(`${prompt}|${seed}|${ratio}|${tone}`));
  const pal = PALETTES[Math.floor(rand() * PALETTES.length)];
  const angle = Math.round(rand() * 360);
  const unit = Math.min(w, h);
  const t = phase * Math.PI * 2;

  const blobs = Array.from({ length: 5 }, (_, i) => {
    const cx = w * (0.18 + 0.64 * rand()) + Math.sin(t + i * 1.7) * w * 0.05;
    const cy = h * (0.18 + 0.64 * rand()) + Math.cos(t + i * 2.1) * h * 0.05;
    const rx = unit * (0.16 + 0.3 * rand());
    const ry = unit * (0.16 + 0.32 * rand());
    const fill = i % 2 === 0 ? pal[0] : pal[1];
    const o = 0.16 + 0.24 * rand();
    return `<ellipse cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" rx="${rx.toFixed(1)}" ry="${ry.toFixed(
      1
    )}" fill="${fill}" opacity="${o.toFixed(2)}" transform="rotate(${(rand() * 180).toFixed(1)} ${cx.toFixed(
      1
    )} ${cy.toFixed(1)})"/>`;
  }).join('');

  const rings = Array.from({ length: 3 }, (_, i) => {
    const r = unit * (0.18 + i * 0.13) * (1 + Math.sin(t + i) * 0.03);
    const cx = w * 0.5 + Math.sin(t * 0.7 + i) * w * 0.02;
    const cy = h * 0.5 + Math.cos(t * 0.6 + i) * h * 0.02;
    return `<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r.toFixed(
      1
    )}" fill="none" stroke="rgba(24,28,40,${(0.13 - i * 0.035).toFixed(2)})" stroke-width="${Math.max(
      1,
      unit * 0.0016
    ).toFixed(1)}"/>`;
  }).join('');

  const lines = wrap(prompt || '未填写提示词', Math.round(w / (unit * 0.028)), 3);
  const labelSize = Math.max(11, unit * 0.026);
  const labelY = h - labelSize * (lines.length + 1.2);

  const textLines = lines
    .map(
      (line, i) =>
        `<text x="${unit * 0.05}" y="${(labelY + i * labelSize * 1.45).toFixed(1)}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="${labelSize.toFixed(
          1
        )}" fill="rgba(24,28,40,.72)">${esc(line)}</text>`
    )
    .join('');

  const streakAngle = (-18 + rand() * 36).toFixed(1);
  const streaks = `<g filter="url(#soft)">
    <rect x="${(-w * 0.2).toFixed(1)}" y="${(h * 0.44).toFixed(1)}" width="${(w * 1.4).toFixed(1)}" height="${(
    h * 0.05
  ).toFixed(1)}" fill="${pal[1]}" opacity="0.3" style="mix-blend-mode:multiply" transform="rotate(${streakAngle} ${
    w / 2
  } ${h / 2})"/>
    <rect x="${(-w * 0.2).toFixed(1)}" y="${(h * 0.56).toFixed(1)}" width="${(w * 1.4).toFixed(1)}" height="${(
    h * 0.014
  ).toFixed(1)}" fill="#ffffff" opacity="0.65" transform="rotate(${streakAngle} ${w / 2} ${h / 2})"/>
  </g>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1" gradientTransform="rotate(${angle} .5 .5)">
      <stop offset="0" stop-color="${pal[2]}"/>
      <stop offset="0.6" stop-color="${pal[2]}"/>
      <stop offset="1" stop-color="#ffffff"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.45" cy="0.4" r="0.78">
      <stop offset="0" stop-color="${pal[0]}" stop-opacity="0.26"/>
      <stop offset="1" stop-color="${pal[0]}" stop-opacity="0"/>
    </radialGradient>
    <filter id="soft" x="-30%" y="-30%" width="160%" height="160%">
      <feGaussianBlur stdDeviation="${(unit * 0.07).toFixed(1)}"/>
    </filter>
    <filter id="grain">
      <feTurbulence type="fractalNoise" baseFrequency="0.85" numOctaves="3" stitchTiles="stitch"/>
      <feColorMatrix type="saturate" values="0"/>
    </filter>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fff" stop-opacity="0"/>
      <stop offset="1" stop-color="#fff" stop-opacity="0.72"/>
    </linearGradient>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#bg)"/>
  <rect width="${w}" height="${h}" fill="url(#glow)"/>
  <g filter="url(#soft)" style="mix-blend-mode:multiply">${blobs}</g>
  ${streaks}
  <g>${rings}</g>
  <rect width="${w}" height="${h}" filter="url(#grain)" opacity="0.07" style="mix-blend-mode:multiply"/>
  <rect y="${(h * 0.55).toFixed(1)}" width="${w}" height="${(h * 0.45).toFixed(
    1
  )}" fill="url(#fade)"/>
  ${textLines}
</svg>`;
}

function svgToDataUrl(svg) {
  return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
}

function pickPhaseSeed() {
  return Math.floor(Math.random() * 1e6);
}

// 「原图尺寸」时的画布尺寸：只限制长边上限，保持原始比例
function sourceDims({ width, height } = {}) {
  const w = Math.max(16, Math.round(Number(width) || 0));
  const h = Math.max(16, Math.round(Number(height) || 0));
  const scale = Math.min(1, 8192 / Math.max(w, h));
  return [Math.round(w * scale), Math.round(h * scale)];
}

function hexToRgb(hex) {
  const value = String(hex || '').replace('#', '');
  return [
    parseInt(value.slice(0, 2), 16) || 0,
    parseInt(value.slice(2, 4), 16) || 0,
    parseInt(value.slice(4, 6), 16) || 0,
  ];
}

// 局部重绘模拟：保留底图原像素，仅在蒙版白色区域叠加半透明色块，输出同尺寸 PNG。
async function mockInpaint(params, onProgress) {
  const {
    prompt = '',
    negativePrompt = '',
    refImages = [],
    mask = '',
    count = 1,
    seed = '',
  } = params;
  const source = refImages[0];
  if (typeof source !== 'string' || typeof mask !== 'string') {
    throw new Error('局部重绘需要底图与蒙版');
  }
  const sourceParts = splitDataUrl(source);
  const maskParts = splitDataUrl(mask);
  if (!sourceParts || !maskParts) throw new Error('底图或蒙版数据无法识别');

  const sharp = await loadSharp();
  const imageInput = Buffer.from(sourceParts.base64, 'base64');
  const maskInput = Buffer.from(maskParts.base64, 'base64');

  const { data: rgb, info } = await sharp(imageInput)
    .rotate()
    .toColourspace('srgb')
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const width = info.width;
  const height = info.height;
  const maskGray = await sharp(maskInput)
    .rotate()
    .resize(width, height, { fit: 'fill' })
    .flatten({ background: '#000000' })
    .greyscale()
    .raw()
    .toBuffer();

  const total = Math.max(1, Math.min(4, Number(count) || 1));
  const baseSeed = seed ? Number(seed) : pickPhaseSeed();
  const results = [];
  for (let i = 0; i < total; i++) {
    onProgress(`正在模拟重绘第 ${i + 1} / ${total} 张`, 10 + Math.round((i / total) * 80));
    await sleep(500 + Math.random() * 300);
    const rand = rng(hash32(`${prompt}|${negativePrompt}|${baseSeed + i}`));
    const pal = PALETTES[Math.floor(rand() * PALETTES.length)];
    const [cr, cg, cb] = hexToRgb(pal[i % 2 === 0 ? 0 : 1]);
    const out = Buffer.alloc(rgb.length);
    for (let p = 0, m = 0; p < rgb.length; p += 3, m++) {
      const w = maskGray[m];
      if (w < 8) {
        out[p] = rgb[p];
        out[p + 1] = rgb[p + 1];
        out[p + 2] = rgb[p + 2];
      } else {
        const a = (w / 255) * 0.55;
        out[p] = Math.round(rgb[p] * (1 - a) + cr * a);
        out[p + 1] = Math.round(rgb[p + 1] * (1 - a) + cg * a);
        out[p + 2] = Math.round(rgb[p + 2] * (1 - a) + cb * a);
      }
    }
    const png = await sharp(out, { raw: { width, height, channels: 3 } }).png().toBuffer();
    results.push({
      kind: 'image',
      mime: 'image/png',
      dataUrl: `data:image/png;base64,${png.toString('base64')}`,
      width,
      height,
      seed: baseSeed + i,
      mock: true,
    });
  }
  onProgress('完成', 100);
  return results;
}

export async function images(params, onProgress = () => {}) {
  if (params.op === 'inpaint') return mockInpaint(params, onProgress);
  const {
    prompt = '',
    negativePrompt = '',
    ratio = '1:1',
    count = 1,
    seed = '',
    refImages = [],
    strength = 0.65,
    sourceSize = null,
  } = params;
  const results = [];
  const total = Math.max(1, Math.min(10, Number(count) || 1));
  const tone = refImages.length ? `ref-${refImages.length}-${strength}` : '';
  const baseSeed = seed ? Number(seed) : pickPhaseSeed();
  const dims = sourceSize ? sourceDims(sourceSize) : null;

  for (let i = 0; i < total; i++) {
    onProgress(`正在构图第 ${i + 1} / ${total} 张`, 10 + Math.round((i / total) * 80));
    await sleep(650 + Math.random() * 500);
    const svg = composeSvg({
      prompt: `${prompt}${negativePrompt ? ` (避免: ${negativePrompt})` : ''}`,
      ratio,
      seed: baseSeed + i,
      tone,
      size: dims,
    });
    const [w, h] = dims || RATIOS[ratio] || RATIOS['1:1'];
    results.push({
      kind: 'image',
      mime: 'image/svg+xml',
      dataUrl: svgToDataUrl(svg),
      width: w,
      height: h,
      seed: baseSeed + i,
      mock: true,
    });
  }
  onProgress('完成', 100);
  return results;
}

export async function video(params, onProgress = () => {}) {
  const { prompt = '', ratio = '16:9', duration = 5, firstFrame = '', seed = '' } = params;
  const baseSeed = seed ? Number(seed) : pickPhaseSeed();
  const frames = 8;
  const list = [];

  for (let i = 0; i < frames; i++) {
    onProgress(`渲染关键帧 ${i + 1} / ${frames}`, 8 + Math.round(((i + 1) / frames) * 82));
    list.push(
      svgToDataUrl(
        composeSvg({
          prompt,
          ratio,
          seed: baseSeed,
          phase: i / frames,
          tone: firstFrame ? 'i2v' : '',
        })
      )
    );
    await sleep(320);
  }

  onProgress('完成', 100);
  return {
    kind: 'video',
    mime: 'image/svg+xml',
    // 没有真实编码器，用关键帧序列模拟播放；前端会识别 frames 字段做循环播放
    frames: list,
    duration: Number(duration) || 5,
    dataUrl: list[0],
    mock: true,
  };
}
