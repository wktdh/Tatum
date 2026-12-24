import assert from 'node:assert/strict';
import {
  EMPTY_MASK_MESSAGE,
  prepareInpaintEdit,
  restoreInpaintResult,
  buildInpaintPrompt,
} from '../lib/inpaint.mjs';
import { loadSharp } from '../lib/resize.mjs';

const sharp = await loadSharp();

const dataUrl = (buffer, mime = 'image/png') => `data:${mime};base64,${buffer.toString('base64')}`;

function solidRgba(width, height, color) {
  const buffer = Buffer.alloc(width * height * 4);
  for (let i = 0; i < buffer.length; i += 4) {
    buffer[i] = color[0];
    buffer[i + 1] = color[1];
    buffer[i + 2] = color[2];
    buffer[i + 3] = color[3] ?? 255;
  }
  return buffer;
}

async function solidPng(width, height, color) {
  return sharp(solidRgba(width, height, color), {
    raw: { width, height, channels: 4 },
  })
    .png()
    .toBuffer();
}

/** 左半 / 右半双色图，用于验证缩放映射没有翻转。 */
async function twoTonePng(width, height, left, right) {
  const raw = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const color = x < width / 2 ? left : right;
      const offset = (y * width + x) * 4;
      raw[offset] = color[0];
      raw[offset + 1] = color[1];
      raw[offset + 2] = color[2];
      raw[offset + 3] = color[3] ?? 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

/** 生成蒙版：默认透明底 + 白色不透明矩形；opaqueBackground 为 true 时用黑底。 */
async function maskPng(width, height, rect, { opaqueBackground = false } = {}) {
  const raw = Buffer.alloc(width * height * 4);
  if (opaqueBackground) {
    for (let i = 0; i < raw.length; i += 4) raw[i + 3] = 255;
  }
  const { x, y, w, h } = rect;
  for (let py = y; py < y + h; py++) {
    for (let px = x; px < x + w; px++) {
      const offset = (py * width + px) * 4;
      raw[offset] = 255;
      raw[offset + 1] = 255;
      raw[offset + 2] = 255;
      raw[offset + 3] = 255;
    }
  }
  return sharp(raw, { raw: { width, height, channels: 4 } }).png().toBuffer();
}

function bufferOf(restored) {
  return Buffer.from(restored.dataUrl.split(',')[1], 'base64');
}

async function rgbaAt(pngBuffer, width, height, x, y) {
  const raw = await sharp(pngBuffer).ensureAlpha().raw().toBuffer();
  const offset = (y * width + x) * 4;
  return [...raw.slice(offset, offset + 4)];
}

async function rgbAt(restored, width, x, y) {
  const raw = await sharp(bufferOf(restored)).removeAlpha().raw().toBuffer();
  const offset = (y * width + x) * 3;
  return [...raw.slice(offset, offset + 3)];
}

async function alphaAt(restored, width, x, y) {
  const raw = await sharp(bufferOf(restored)).ensureAlpha().raw().toBuffer();
  return raw[(y * width + x) * 4 + 3];
}

/* ------------------------------------------------------------
   1. 3:2 图片刚好命中 1536×1024，无需 letterbox
   ------------------------------------------------------------ */
const source = await twoTonePng(1200, 800, [40, 80, 120], [200, 120, 60]);
const mask = await maskPng(1200, 800, { x: 300, y: 300, w: 200, h: 200 });
const edit = await prepareInpaintEdit({
  imageDataUrl: dataUrl(source),
  maskDataUrl: dataUrl(mask),
});

assert.equal(edit.canvasWidth, 1536, '3:2 使用 1536×1024 工作画布');
assert.equal(edit.canvasHeight, 1024);
assert.deepEqual(edit.content, { left: 0, top: 0, width: 1536, height: 1024 });
assert.deepEqual(edit.target, { width: 1200, height: 800 });
assert.equal(edit.alpha, null, '全不透明原图不携带透明通道');

// 工作画布图方向正确：左半仍是左色，右半仍是右色
const leftWork = await rgbaAt(edit.image, 1536, 1024, 100, 100);
const rightWork = await rgbaAt(edit.image, 1536, 1024, 1400, 100);
assert.deepEqual(leftWork, [40, 80, 120, 255]);
assert.deepEqual(rightWork, [200, 120, 60, 255]);

// 发给 OpenAI 的蒙版：选区 alpha=0（可编辑），其余 alpha=255（保留）
const maskCenter = await rgbaAt(edit.mask, 1536, 1024, 512, 512); // 原图 (400,400) × 1.28
assert.equal(maskCenter[3], 0, '蒙版中心为可编辑区（透明）');
const maskOutside = await rgbaAt(edit.mask, 1536, 1024, 100, 100);
assert.equal(maskOutside[3], 255, '蒙版外为保留区（不透明）');

// 还原：选区外像素逐像素等于原图，选区内来自模型结果
const resultWork = await solidPng(1536, 1024, [250, 20, 20]);
const resultItem = {
  kind: 'image',
  mime: 'image/png',
  width: 1536,
  height: 1024,
  dataUrl: dataUrl(resultWork),
  seed: 7,
};
const restored = await restoreInpaintResult(resultItem, edit, {
  feather: 0,
  preserveOutside: true,
});
assert.equal(restored.mime, 'image/png');
assert.equal(restored.width, 1200);
assert.equal(restored.height, 800);
assert.equal(restored.seed, 7, '保留结果条目上的其他字段');

assert.deepEqual(await rgbAt(restored, 1200, 50, 50), [40, 80, 120], '选区外左半保持原图');
assert.deepEqual(await rgbAt(restored, 1200, 800, 400), [200, 120, 60], '选区外右半保持原图');
assert.deepEqual(await rgbAt(restored, 1200, 299, 400), [40, 80, 120], '选区外紧邻边界保持原图');
assert.deepEqual(await rgbAt(restored, 1200, 300, 400), [250, 20, 20], '选区内边缘采用结果');
assert.deepEqual(await rgbAt(restored, 1200, 400, 400), [250, 20, 20], '选区中心采用结果');

// preserveOutside=false：整张采用模型返回
const replaced = await restoreInpaintResult(resultItem, edit, {
  feather: 0,
  preserveOutside: false,
});
assert.deepEqual(await rgbAt(replaced, 1200, 50, 50), [250, 20, 20], '关闭保留时选区外也可被替换');

// 羽化：边界外侧出现过渡混合，远离边界处仍保持原图
const feathered = await restoreInpaintResult(resultItem, edit, {
  feather: 8,
  preserveOutside: true,
});
assert.deepEqual(await rgbAt(feathered, 1200, 100, 100), [40, 80, 120], '羽化不影响远离边界的像素');
assert.deepEqual(await rgbAt(feathered, 1200, 400, 400), [250, 20, 20], '羽化不改变选区内部');
const edgeRed = (await rgbAt(feathered, 1200, 299, 400))[0];
assert.ok(edgeRed > 40 && edgeRed < 250, `羽化应在边界产生过渡，实际 R=${edgeRed}`);

/* ------------------------------------------------------------
   2. 1000×800：工作画布居中 letterbox，padding 区域不参与重绘
   ------------------------------------------------------------ */
const source2 = await solidPng(1000, 800, [10, 60, 160]);
const mask2 = await maskPng(1000, 800, { x: 400, y: 300, w: 200, h: 200 });
const edit2 = await prepareInpaintEdit({
  imageDataUrl: dataUrl(source2),
  maskDataUrl: dataUrl(mask2),
});
assert.equal(edit2.canvasWidth, 1536);
assert.equal(edit2.canvasHeight, 1024);
assert.deepEqual(edit2.content, { left: 128, top: 0, width: 1280, height: 1024 });

const paddingPixel = await rgbaAt(edit2.image, 1536, 1024, 10, 10);
assert.deepEqual(paddingPixel, [0, 0, 0, 0], 'letterbox 补边保持透明');
const contentPixel = await rgbaAt(edit2.image, 1536, 1024, 200, 100);
assert.deepEqual(contentPixel, [10, 60, 160, 255], '内容区域按比例缩放');

// 蒙版映射：padding 保持保留态，内容矩形内的选区映射到正确位置
assert.equal((await rgbaAt(edit2.mask, 1536, 1024, 20, 500))[3], 255, 'padding 区域不可编辑');
assert.equal(
  (await rgbaAt(edit2.mask, 1536, 1024, 128 + 500 * 1.28, 512))[3],
  0,
  '选区中心映射为可编辑',
);
assert.equal(
  (await rgbaAt(edit2.mask, 1536, 1024, 128 + 100 * 1.28, 128))[3],
  255,
  '选区内以外仍为保留',
);

const resultWork2 = await solidPng(1536, 1024, [0, 200, 80]);
const restored2 = await restoreInpaintResult(
  { kind: 'image', mime: 'image/png', dataUrl: dataUrl(resultWork2) },
  edit2,
  { feather: 0, preserveOutside: true },
);
assert.equal(restored2.width, 1000);
assert.equal(restored2.height, 800);
assert.deepEqual(await rgbAt(restored2, 1000, 500, 400), [0, 200, 80], 'letterbox 还原后选区内正确');
assert.deepEqual(await rgbAt(restored2, 1000, 100, 100), [10, 60, 160], 'letterbox 还原后选区外正确');

/* ------------------------------------------------------------
   3. 空蒙版 / 非法输入校验
   ------------------------------------------------------------ */
const emptyMask = await maskPng(1200, 800, { x: 0, y: 0, w: 0, h: 0 });
await assert.rejects(
  prepareInpaintEdit({ imageDataUrl: dataUrl(source), maskDataUrl: dataUrl(emptyMask) }),
  (err) => err.code === 'EMPTY_MASK' && err.message === EMPTY_MASK_MESSAGE,
  '全透/全黑蒙版应被拒绝',
);
const blackMask = await maskPng(1200, 800, { x: 0, y: 0, w: 0, h: 0 }, { opaqueBackground: true });
await assert.rejects(
  prepareInpaintEdit({ imageDataUrl: dataUrl(source), maskDataUrl: dataUrl(blackMask) }),
  (err) => err.code === 'EMPTY_MASK',
  '全黑不透明蒙版应被拒绝',
);
await assert.rejects(
  prepareInpaintEdit({ imageDataUrl: dataUrl(source), maskDataUrl: 'not-a-data-url' }),
  (err) => err.code === 'INVALID_MASK',
);
await assert.rejects(
  prepareInpaintEdit({ imageDataUrl: 'not-a-data-url', maskDataUrl: dataUrl(mask) }),
  (err) => err.code === 'INVALID_IMAGE',
);

/* ------------------------------------------------------------
   4. 黑底白块的蒙版与透明底白块等价
   ------------------------------------------------------------ */
const opaqueMask = await maskPng(
  1200,
  800,
  { x: 300, y: 300, w: 200, h: 200 },
  { opaqueBackground: true },
);
const editOpaque = await prepareInpaintEdit({
  imageDataUrl: dataUrl(source),
  maskDataUrl: dataUrl(opaqueMask),
});
assert.equal((await rgbaAt(editOpaque.mask, 1536, 1024, 512, 512))[3], 0);
assert.equal((await rgbaAt(editOpaque.mask, 1536, 1024, 100, 100))[3], 255);

/* ------------------------------------------------------------
   5. 原图带透明区域：选区外保留透明，重绘区域补为不透明
   ------------------------------------------------------------ */
const alphaRaw = Buffer.alloc(400 * 300 * 4);
for (let y = 0; y < 300; y++) {
  for (let x = 0; x < 400; x++) {
    const offset = (y * 400 + x) * 4;
    if (x < 200) {
      alphaRaw[offset] = 30;
      alphaRaw[offset + 1] = 60;
      alphaRaw[offset + 2] = 90;
      alphaRaw[offset + 3] = 255;
    } else {
      alphaRaw[offset] = 0;
      alphaRaw[offset + 1] = 0;
      alphaRaw[offset + 2] = 0;
      alphaRaw[offset + 3] = 0;
    }
  }
}
const alphaSource = await sharp(alphaRaw, { raw: { width: 400, height: 300, channels: 4 } })
  .png()
  .toBuffer();
const alphaMask = await maskPng(400, 300, { x: 50, y: 50, w: 100, h: 100 });
const editAlpha = await prepareInpaintEdit({
  imageDataUrl: dataUrl(alphaSource),
  maskDataUrl: dataUrl(alphaMask),
});
assert.ok(editAlpha.alpha, '带透明通道的原图应保留 alpha');
const restoredAlpha = await restoreInpaintResult(
  { kind: 'image', mime: 'image/png', dataUrl: dataUrl(await solidPng(1536, 1024, [220, 40, 40])) },
  editAlpha,
  { feather: 0, preserveOutside: true },
);
assert.deepEqual(await rgbAt(restoredAlpha, 400, 10, 150), [30, 60, 90]);
assert.equal(await alphaAt(restoredAlpha, 400, 350, 150), 0, '原透明区域保持透明');
assert.equal(await alphaAt(restoredAlpha, 400, 100, 100), 255, '重绘区域补为不透明');
assert.deepEqual(await rgbAt(restoredAlpha, 400, 100, 100), [220, 40, 40]);

/* ------------------------------------------------------------
   6. 局部重绘提示词：保留用户描述与蒙版约束，附加负向词
   ------------------------------------------------------------ */
const plainPrompt = buildInpaintPrompt('把花瓶换成玻璃花瓶');
assert.ok(plainPrompt.startsWith('把花瓶换成玻璃花瓶'), '提示词应保留用户描述');
assert.ok(plainPrompt.includes('Only modify the area marked by the mask'), '提示词应包含蒙版约束');
assert.ok(!plainPrompt.includes('负向提示词'), '无负向词时不应附加 Avoid 段');
const avoidPrompt = buildInpaintPrompt('  把花瓶换成玻璃花瓶  ', ' 变形, 模糊 ');
assert.ok(avoidPrompt.includes('负向提示词 / Avoid: 变形, 模糊'), '应附加负向提示词');

console.log('Inpaint tests passed.');
