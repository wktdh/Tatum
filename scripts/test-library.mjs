// 素材库标签与搜索单元测试：直接调用 lib/library.mjs（临时数据目录，不启动服务）
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { createLibrary } from '../lib/library.mjs';
import { LEGACY_OWNER, runAs } from '../lib/identity.mjs';
import * as libParams from '../public/js/library-params.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const png = await sharp({
  create: { width: 40, height: 30, channels: 3, background: { r: 80, g: 120, b: 200 } },
})
  .png()
  .toBuffer();

const root1 = await mkdtemp(path.join(os.tmpdir(), 'tatum-library-test-'));
const root2 = await mkdtemp(path.join(os.tmpdir(), 'tatum-library-search-'));

try {
  /* ---------- 1. 入库默认标签与上传路径 ---------- */
  const lib = createLibrary(root1);
  const first = await lib.ingest(png, '旧名.png', 'image/png');
  assert.equal(first.kind, 'image');
  assert.equal(first.width, 40);
  assert.equal(first.height, 30);
  assert.deepEqual(first.tags, [], '新入库素材应带空标签数组');
  assert.equal(first.params, null, '未附带生成参数的新素材 params 为 null');
  assert.equal(first.userId, LEGACY_OWNER);

  const uploaded = await lib.upload(Readable.from([png]), '上传素材.png', 'image/png');
  assert.equal(uploaded.kind, 'image');
  assert.equal(uploaded.name, '上传素材.png');
  assert.deepEqual(uploaded.tags, []);
  assert.equal(uploaded.params, null);
  assert.ok(uploaded.thumb);
  console.log('ok 入库默认 tags=[]，上传路径正常');

  /* ---------- 2. 标签规范化与名称/标签更新 ---------- */
  let updated = await lib.update(first.id, { tags: ['  海报 ', '#猫', '猫', '', '  ', 'Poster'] });
  assert.equal(updated.name, '旧名.png', '只改标签时名称不变');
  assert.deepEqual(updated.tags, ['海报', '猫', 'Poster']);
  const updatedAt1 = updated.updatedAt;

  updated = await lib.update(first.id, { name: '新名字' });
  assert.equal(updated.name, '新名字.png', '名称缺扩展名时补原扩展名');
  assert.deepEqual(updated.tags, ['海报', '猫', 'Poster'], '只改名称时保留标签');
  assert.ok(updated.updatedAt >= updatedAt1);

  updated = await lib.update(first.id, { name: '海报A', tags: ['海报', 'poster'] });
  assert.equal(updated.name, '海报A.png');
  assert.deepEqual(updated.tags, ['海报', 'poster'], '标签去重忽略大小写并保留首次写法');

  await assert.rejects(() => lib.update(first.id, {}), /请提供要修改的名称、标签或生成参数/);
  await assert.rejects(() => lib.update(first.id, { tags: '海报' }), /标签格式错误/);
  await assert.rejects(() => lib.update(first.id, { tags: ['海报', 123] }), /标签格式错误/);
  await assert.rejects(() => lib.update(first.id, { tags: ['字'.repeat(21)] }), /单个标签最多 20 个字符/);
  await assert.rejects(() => lib.update(first.id, { tags: Array.from({ length: 13 }, (_, i) => `标签${i}`) }), /每个素材最多 12 个标签/);
  const afterBad = await lib.update(first.id, { tags: ['海报', 'poster'] });
  assert.deepEqual(afterBad.tags, ['海报', 'poster'], '校验失败不破坏原标签');

  const atLimit = await lib.update(first.id, { tags: Array.from({ length: 12 }, (_, i) => `T${i}`) });
  assert.equal(atLimit.tags.length, 12);
  // 13 个输入但按忽略大小写去重后为 12 个：允许
  const deduped = await lib.update(first.id, { tags: ['A', 'a', ...Array.from({ length: 11 }, (_, i) => `B${i}`)] });
  assert.equal(deduped.tags.length, 12);
  assert.equal(deduped.tags[0], 'A');
  // 20 个 emoji 在码点限制内，21 个超限
  const emojiOk = await lib.update(first.id, { tags: ['😀'.repeat(20)] });
  assert.deepEqual(emojiOk.tags, ['😀'.repeat(20)]);
  await assert.rejects(() => lib.update(first.id, { tags: ['😀'.repeat(21)] }), /单个标签最多 20 个字符/);
  console.log('ok 标签清洗/去重/长度与数量上限、仅改名或仅改标签');

  /* ---------- 3. 旧元数据（无 tags 字段）兼容 ---------- */
  const legacyMetaFile = path.join(root1, 'data', 'library', 'meta', `${uploaded.id}.json`);
  const legacyMeta = JSON.parse(await readFile(legacyMetaFile, 'utf8'));
  delete legacyMeta.tags;
  delete legacyMeta.params;
  await writeFile(legacyMetaFile, JSON.stringify(legacyMeta));
  const legacyList = await lib.list();
  const legacyItem = legacyList.items.find((it) => it.id === uploaded.id);
  assert.deepEqual(legacyItem.tags, [], '缺 tags 的旧元数据读取时补空数组');
  assert.equal(legacyItem.params, null, '缺 params 的旧元数据读取时补 null');
  const legacyGot = await lib.getItems([uploaded.id]);
  assert.deepEqual(legacyGot[0].tags, []);
  assert.equal(legacyGot[0].params, null);
  const tagged = await lib.update(uploaded.id, { tags: ['旧数据'] });
  assert.deepEqual(tagged.tags, ['旧数据']);
  console.log('ok 旧元数据无 tags 字段时兼容读取并可补写标签');

  /* ---------- 4. 搜索、标签筛选、分面与统计 ---------- */
  const lib2 = createLibrary(root2);
  const A = await lib2.ingest(png, '红色海报.png', 'image/png');
  await lib2.update(A.id, { tags: ['海报', '暖色', '猫'] });
  await sleep(6);
  const B = await lib2.ingest(png, '蓝色风景.png', 'image/png');
  await lib2.update(B.id, { tags: ['风景', '冷色', 'Poster'] });
  await sleep(6);
  const C = await lib2.ingest(png, '无题.png', 'image/png');
  await lib2.update(C.id, { tags: ['速写'] });
  await sleep(6);
  const D = await lib2.ingest(png, '海报草稿.png', 'image/png');
  await sleep(6);
  // 直接写入一条视频元数据用于验证 kind 过滤与混合分面（无需 ffprobe）
  const videoId = randomUUID();
  const videoMeta = {
    id: videoId,
    userId: LEGACY_OWNER,
    name: '宣传片.mp4',
    kind: 'video',
    mime: 'video/mp4',
    ext: '.mp4',
    size: 1234,
    width: 1920,
    height: 1080,
    duration: 5,
    thumb: '',
    tags: ['海报', '视频'],
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  await writeFile(path.join(root2, 'data', 'library', 'meta', `${videoId}.json`), JSON.stringify(videoMeta));

  const all = await lib2.list();
  assert.equal(all.items.length, 5);
  assert.deepEqual(
    all.items.map((it) => it.name),
    ['宣传片.mp4', '海报草稿.png', '无题.png', '蓝色风景.png', '红色海报.png'],
    '默认按创建时间倒序'
  );
  assert.equal(all.stats.total.count, 5);
  assert.equal(all.stats.image.count, 4);
  assert.equal(all.stats.video.count, 1);
  assert.equal(all.stats.video.bytes, 1234);

  const names = (res) => res.items.map((it) => it.name).sort();
  // 搜索：名称或标签；空格多词全部命中
  assert.deepEqual(names(await lib2.list({ q: '海报' })), ['宣传片.mp4', '海报草稿.png', '红色海报.png']);
  assert.deepEqual(names(await lib2.list({ q: '#海报' })), ['宣传片.mp4', '红色海报.png'], '# 前缀只匹配标签');
  assert.deepEqual(names(await lib2.list({ q: '速写' })), ['无题.png'], '仅标签命中');
  assert.deepEqual(names(await lib2.list({ q: 'poster' })), ['蓝色风景.png'], '标签忽略大小写');
  assert.deepEqual(names(await lib2.list({ q: '红色 暖色' })), ['红色海报.png']);
  assert.deepEqual(names(await lib2.list({ q: '红色 冷色' })), []);
  assert.deepEqual(names(await lib2.list({ q: '宣传 海报' })), ['宣传片.mp4']);
  assert.equal((await lib2.list({ q: '  ' })).items.length, 5, '空白关键词等于不过滤');

  // 标签精确筛选（忽略大小写，支持带 # 输入）、可与关键词/分类叠加
  assert.deepEqual(names(await lib2.list({ tag: '海报' })), ['宣传片.mp4', '红色海报.png']);
  assert.deepEqual(names(await lib2.list({ tag: '#海报' })), ['宣传片.mp4', '红色海报.png']);
  assert.deepEqual(names(await lib2.list({ tag: 'POSTER' })), ['蓝色风景.png']);
  assert.deepEqual(names(await lib2.list({ tag: '海' })), [], 'tag 为精确匹配而非子串');
  assert.deepEqual(names(await lib2.list({ kind: 'video' })), ['宣传片.mp4']);
  assert.deepEqual(names(await lib2.list({ kind: 'image' })), ['无题.png', '海报草稿.png', '红色海报.png', '蓝色风景.png']);
  assert.deepEqual(names(await lib2.list({ kind: 'image', tag: '海报' })), ['红色海报.png']);
  assert.deepEqual(names(await lib2.list({ kind: 'video', tag: '海报' })), ['宣传片.mp4']);
  assert.deepEqual(names(await lib2.list({ q: '红色', tag: '海报' })), ['红色海报.png']);
  assert.deepEqual(names(await lib2.list({ q: '红色', tag: '风景' })), []);

  // 标签分面：当前分类内计数，按次数倒序；不受 q / tag 影响
  const facet = all.tags;
  assert.equal(facet.length, 8);
  assert.equal(facet[0].name, '海报');
  assert.equal(facet[0].count, 2);
  const facetMap = Object.fromEntries(facet.map((t) => [t.name, t.count]));
  assert.deepEqual(facetMap, { 海报: 2, 暖色: 1, 猫: 1, 风景: 1, 冷色: 1, Poster: 1, 速写: 1, 视频: 1 });
  const videoFacet = (await lib2.list({ kind: 'video' })).tags;
  assert.deepEqual(videoFacet.map((t) => t.name).sort(), ['海报', '视频']);
  const noHit = await lib2.list({ q: '不存在的关键词' });
  assert.equal(noHit.items.length, 0);
  assert.equal(noHit.tags.length, 8, '关键词无结果时分面仍保留');
  const taggedOnly = await lib2.list({ tag: '速写' });
  assert.equal(taggedOnly.items.length, 1);
  assert.equal(taggedOnly.tags.length, 8, '已选标签不影响分面列表');
  assert.equal((await lib2.list({ kind: 'video' })).stats.total.count, 5, 'stats 统计全库而非筛选结果');
  console.log('ok 关键词（名称/标签/#前缀/多词）、标签精确筛选、分类与分面统计');

  /* ---------- 5. 生成参数快照：归一化、更新/清除、入库附带与反查/筛选 ---------- */
  const E = await lib2.ingest(png, '参数测试图.png', 'image/png', {
    params: {
      version: 99,
      source: 'batch',
      mode: 'image2image',
      prompt: '把背景换成海边日落',
      promptFinal: '把背景换成海边日落，保留主体',
      negativePrompt: '模糊',
      negativeFinal: '模糊, watermark',
      style: 'watercolor',
      skill: 'gpt-images',
      skillStyle: '统一暖色调',
      ratio: 'custom',
      size: { width: 1024, height: 768 },
      count: 2,
      seed: '00123456',
      strength: 0.42,
      quality: 'high',
      resolution: '1080p',
      duration: 6,
      perRef: true,
      refCount: 1,
      template: { id: 'builtin-gpt-images', name: '七段式提示词', version: 3 },
      templateValues: { scene: '海边日落', detail: '保留人物' },
      providerId: 'openai',
      provider: 'OpenAI 兼容图片',
      taskId: '11111111-1111-4111-8111-111111111111',
      inpaint: { feather: 12, preserveOutside: false },
      refImages: ['data:image/png;base64,AAAA'],
      mask: 'data:image/png;base64,BBBB',
      evil: 'ignored',
    },
  });
  assert.equal(E.params.version, 1, '版本固定归一化为 1');
  assert.equal(E.params.source, 'batch');
  assert.equal(E.params.mode, 'image2image');
  assert.equal(E.params.prompt, '把背景换成海边日落');
  assert.equal(E.params.promptFinal, '把背景换成海边日落，保留主体');
  assert.equal(E.params.negativeFinal, '模糊, watermark');
  assert.equal(E.params.style, 'watercolor');
  assert.equal(E.params.skill, 'gpt-images');
  assert.equal(E.params.skillStyle, '统一暖色调');
  assert.deepEqual(E.params.size, { width: 1024, height: 768 });
  assert.equal(E.params.seed, '00123456');
  assert.equal(E.params.strength, 0.42);
  assert.equal(E.params.quality, 'high');
  assert.equal(E.params.resolution, '1080p');
  assert.equal(E.params.duration, 6);
  assert.equal(E.params.perRef, true);
  assert.equal(E.params.refCount, 1);
  assert.deepEqual(E.params.template, { id: 'builtin-gpt-images', name: '七段式提示词', version: 3 });
  assert.deepEqual(E.params.templateValues, { scene: '海边日落', detail: '保留人物' });
  assert.equal(E.params.taskId, '11111111-1111-4111-8111-111111111111');
  assert.deepEqual(E.params.inpaint, { feather: 12, preserveOutside: false });
  assert.equal(E.params.refImages, undefined, '参考图 dataURL 不写入元数据');
  assert.equal(E.params.mask, undefined, '蒙版不写入元数据');
  assert.equal(E.params.evil, undefined, '未知字段被丢弃');
  assert.equal((await lib2.get(E.id)).params.prompt, '把背景换成海边日落', 'get() 返回单条含参数');

  // PATCH 部分更新：仅改参数时保留名称与标签
  let updA = await lib2.update(A.id, {
    params: { mode: 'text2image', prompt: '一只橘猫在窗台晒太阳', style: 'watercolor', ratio: '1:1', count: 1 },
  });
  assert.equal(updA.params.prompt, '一只橘猫在窗台晒太阳');
  assert.equal(updA.params.version, 1);
  assert.equal(updA.name, '红色海报.png');
  assert.deepEqual(updA.tags, ['海报', '暖色', '猫']);

  const updB = await lib2.update(B.id, {
    params: {
      mode: 'image2image',
      prompt: '蓝色风景变夜景',
      negativePrompt: '人物',
      style: 'anime',
      template: { id: 'builtin-gpt-images', name: '七段式提示词', version: 2 },
      templateValues: { scene: '夜景' },
    },
  });
  assert.equal(updB.params.style, 'anime');
  assert.deepEqual(updB.params.templateValues, { scene: '夜景' });
  assert.deepEqual(updB.tags, ['风景', '冷色', 'Poster'], '仅改参数时保留原标签');

  // 仅改标签/名称时保留参数
  const retag = await lib2.update(A.id, { tags: ['海报', '暖色', '猫'] });
  assert.equal(retag.params.prompt, '一只橘猫在窗台晒太阳');

  // 校验：非对象/数组拒绝且不破坏原参数；空对象等同于清除
  await assert.rejects(() => lib2.update(C.id, { params: '海报' }), /生成参数格式错误/);
  await assert.rejects(() => lib2.update(C.id, { params: ['海报'] }), /生成参数格式错误/);
  await assert.rejects(() => lib2.update(C.id, {}), /请提供要修改的名称、标签或生成参数/);
  const cParams = await lib2.update(C.id, { params: { mode: 'text2video', prompt: '镜头缓慢推进', resolution: '1080p', duration: 5 } });
  assert.equal(cParams.params.mode, 'text2video');
  await assert.rejects(() => lib2.update(C.id, { params: 123 }), /生成参数格式错误/);
  assert.equal((await lib2.get(C.id)).params.mode, 'text2video', '校验失败不破坏已保存参数');
  const clearedParams = await lib2.update(C.id, { params: null });
  assert.equal(clearedParams.params, null, 'params: null 清除参数');
  assert.deepEqual(clearedParams.tags, ['速写'], '清除参数保留标签');
  assert.equal((await lib2.update(C.id, { params: { version: 1 } })).params, null, '无有效字段的空参数归一化为 null');

  // 提示词/参数反查：q 匹配提示词、最终提示词、负向词、模板名/字段值；# 前缀仍只匹配标签
  assert.deepEqual(names(await lib2.list({ q: '橘猫' })), ['红色海报.png'], '命中 prompt');
  assert.deepEqual(names(await lib2.list({ q: '海边日落' })), ['参数测试图.png'], '命中 prompt 与模板字段值');
  assert.deepEqual(names(await lib2.list({ q: '夜景' })), ['蓝色风景.png'], '命中模板字段值');
  assert.deepEqual(names(await lib2.list({ q: '保留主体' })), ['参数测试图.png'], '命中最终提示词');
  assert.deepEqual(names(await lib2.list({ q: '模糊 watermark' })), ['参数测试图.png'], '命中负向词，多词全部命中');
  assert.deepEqual(names(await lib2.list({ q: '七段式' })), ['参数测试图.png', '蓝色风景.png'], '命中模板名');
  assert.deepEqual(names(await lib2.list({ q: '#橘猫' })), [], '# 前缀不搜索参数');
  assert.deepEqual(names(await lib2.list({ q: '红色 橘猫' })), ['红色海报.png'], '名称与提示词可组合命中');

  // 参数精确筛选与叠加
  assert.deepEqual(names(await lib2.list({ mode: 'image2image' })), ['参数测试图.png', '蓝色风景.png']);
  assert.deepEqual(names(await lib2.list({ mode: 'text2image' })), ['红色海报.png']);
  assert.deepEqual(names(await lib2.list({ template: 'builtin-gpt-images' })), ['参数测试图.png', '蓝色风景.png']);
  assert.deepEqual(names(await lib2.list({ style: 'watercolor' })), ['参数测试图.png', '红色海报.png']);
  assert.deepEqual(names(await lib2.list({ style: 'anime' })), ['蓝色风景.png']);
  assert.deepEqual(names(await lib2.list({ hasParams: true })), ['参数测试图.png', '蓝色风景.png', '红色海报.png'].sort());
  assert.deepEqual(names(await lib2.list({ hasParams: 1, style: 'anime' })), ['蓝色风景.png']);
  assert.deepEqual(names(await lib2.list({ kind: 'image', mode: 'image2image', style: 'watercolor' })), ['参数测试图.png']);
  assert.deepEqual(names(await lib2.list({ template: 'builtin-gpt-images', q: '保留' })), ['参数测试图.png']);
  assert.deepEqual(names(await lib2.list({ mode: 'image2image', tag: 'Poster' })), ['蓝色风景.png'], '参数筛选与标签筛选叠加');
  assert.deepEqual(names(await lib2.list({ mode: 'image2video' })), [], '非法/无匹配模式返回空');

  // 参数分面：按分类统计带参数素材，不受 q/tag/参数筛选影响
  const facetAll = await lib2.list();
  assert.equal(facetAll.paramFacets.withParams, 3);
  assert.deepEqual(Object.fromEntries(facetAll.paramFacets.modes.map((m) => [m.value, m.count])), {
    image2image: 2,
    text2image: 1,
  });
  assert.deepEqual(Object.fromEntries(facetAll.paramFacets.styles.map((s) => [s.value, s.count])), {
    watercolor: 2,
    anime: 1,
  });
  assert.deepEqual(
    facetAll.paramFacets.templates.map((t) => [t.id, t.name, t.count]),
    [['builtin-gpt-images', '七段式提示词', 2]]
  );
  const facetFiltered = await lib2.list({ q: '不存在', tag: '海报', mode: 'image2video' });
  assert.equal(facetFiltered.items.length, 0);
  assert.equal(facetFiltered.paramFacets.withParams, 3, '筛选无结果时分面仍按分类统计');
  const facetVideo = await lib2.list({ kind: 'video' });
  assert.equal(facetVideo.paramFacets.withParams, 0);
  assert.deepEqual(facetVideo.paramFacets.modes, []);
  console.log('ok 生成参数归一化/更新/清除、提示词反查、参数筛选与 paramFacets 分面');

  /* ---------- 5.5 前端参数规则模块：快照构造、局部重绘/继续修改、徽标与分面 ---------- */
  const baseItem = {
    kind: 'image',
    mode: 'text2image',
    providerId: 'openai',
    provider: 'OpenAI 兼容图片',
    taskId: '11111111-1111-4111-8111-111111111111',
    prompt: '组装后的最终提示词',
    negativePrompt: '最终负向',
    params: {
      prompt: '晨光里的猫',
      negativePrompt: '低清晰度',
      style: 'watercolor',
      ratio: '1:1',
      count: 2,
      seed: '12345',
      strength: 0.5,
      quality: 'high',
      providerId: 'openai',
      provider: 'OpenAI 兼容图片',
      taskId: '11111111-1111-4111-8111-111111111111',
      refImages: ['data:image/png;base64,xxx'],
      evil: 1,
    },
  };
  const created = libParams.libraryParamsFromItem(baseItem);
  assert.equal(created.version, 1);
  assert.equal(created.source, 'create');
  assert.equal(created.mode, 'text2image');
  assert.equal(created.prompt, '晨光里的猫');
  assert.equal(created.negativePrompt, '低清晰度');
  assert.equal(created.style, 'watercolor');
  assert.equal(created.seed, '12345');
  assert.equal(created.strength, 0.5);
  assert.equal(created.quality, 'high');
  assert.equal(created.refCount, undefined, '文生图不记录参考图数量');
  assert.equal('refImages' in created, false, '参考图数据不写入参数快照');
  assert.equal('evil' in created, false, '只构造白名单字段');

  const fromTpl = libParams.libraryParamsFromItem({
    ...baseItem,
    params: {
      ...baseItem.params,
      style: 'watercolor',
      prompt: '组装后的最终提示词',
      template: { id: 'custom-x-1', name: '晨光模板', version: 3, extraPrompt: '额外描述' },
      templateValues: { animal: '猫', place: '窗台' },
    },
  });
  assert.deepEqual(fromTpl.template, { id: 'custom-x-1', name: '晨光模板', version: 3 });
  assert.equal(fromTpl.prompt, '额外描述', '模板模式主提示词取用户补充描述');
  assert.equal(fromTpl.promptFinal, '组装后的最终提示词');
  assert.deepEqual(fromTpl.templateValues, { animal: '猫', place: '窗台' });

  const img2img = libParams.libraryParamsFromItem({
    kind: 'image',
    mode: 'image2image',
    prompt: '参考图最终',
    params: { prompt: '改背景', ratio: 'custom', size: { width: 800, height: 1200 }, refImages: ['a', 'b'], strength: 0.4 },
  });
  assert.equal(img2img.mode, 'image2image');
  assert.equal(img2img.ratio, 'custom');
  assert.deepEqual(img2img.size, { width: 800, height: 1200 });
  assert.equal(img2img.refCount, 2);
  assert.equal(img2img.negativePrompt, '');

  const refine = libParams.libraryParamsFromItem({
    kind: 'image',
    mode: 'image2image',
    params: { prompt: '更亮', ratio: 'source', refine: { baseId: 'x' } },
  });
  assert.equal(refine.source, 'refine');
  assert.equal(refine.refCount, 1);
  assert.equal(libParams.libraryParamsBadge(refine), '图生图 · 继续修改');

  const videoSnap = libParams.libraryParamsFromItem({
    kind: 'video',
    mode: 'text2video',
    providerId: 'ark',
    provider: '火山方舟 · Seedance',
    prompt: '海边',
    params: { prompt: '海边', ratio: '16:9', resolution: '720p', duration: 5 },
  });
  assert.equal(videoSnap.mode, 'text2video');
  assert.equal(videoSnap.resolution, '720p');
  assert.equal(videoSnap.duration, 5);
  assert.equal(videoSnap.refCount, undefined);

  const inpaint = libParams.libraryParamsFromInpaint({
    prompt: '把天空换成晚霞',
    count: 9,
    feather: 40,
    preserveOutside: false,
  });
  assert.deepEqual(inpaint, {
    version: 1,
    source: 'inpaint',
    mode: 'inpaint',
    prompt: '把天空换成晚霞',
    ratio: 'source',
    count: 4,
    refCount: 1,
    inpaint: { feather: 32, preserveOutside: false },
  });
  assert.equal(libParams.libraryParamsBadge(inpaint), '局部重绘');
  assert.equal(libParams.libraryParamsBadge({ mode: 'image2image', source: 'batch' }), '图生图 · 批量');
  assert.equal(libParams.libraryParamsBadge({ mode: 'text2image', template: { name: '晨光模板' } }), '文生图 · 模板·晨光模板');
  assert.equal(libParams.libraryParamsBadge(null), '');
  assert.equal(libParams.libraryParamsPrompt(inpaint), '把天空换成晚霞');
  assert.equal(libParams.libraryParamsPrompt({ promptFinal: '仅最终提示词' }), '仅最终提示词');
  assert.equal(libParams.libraryModeLabel('inpaint'), '局部重绘');
  assert.equal(libParams.librarySourceLabel('batch'), '批量处理');

  const facets = libParams.collectParamFacets([{ params: fromTpl }, { params: img2img }, { params: inpaint }, { params: null }, {}]);
  assert.equal(facets.withParams, 3);
  assert.deepEqual(facets.modes.map((x) => x.value).sort(), ['image2image', 'inpaint', 'text2image']);
  assert.deepEqual(facets.styles, [{ value: 'watercolor', count: 1 }], 'none/空风格不进样式分面');
  assert.deepEqual(facets.templates, [{ id: 'custom-x-1', name: '晨光模板', count: 1 }]);
  console.log('ok 前端参数规则：快照构造、局部重绘/继续修改、徽标与分面');

  /* ---------- 6. 归属隔离：用户只能看到/修改自己的素材 ---------- */
  const userA = { id: 'user-a', role: 'user' };
  const userB = { id: 'user-b', role: 'user' };
  const owned = await runAs(userA, () => lib2.ingest(png, 'A的图.png', 'image/png'));
  assert.equal(owned.userId, 'user-a');
  const seenByB = await runAs(userB, () => lib2.list());
  assert.equal(seenByB.items.length, 0, 'user-b 看不到 legacy 与 user-a 的素材');
  assert.equal(seenByB.tags.length, 0);
  assert.deepEqual(await runAs(userB, () => lib2.getItems([owned.id])), []);
  await assert.rejects(() => runAs(userB, () => lib2.update(owned.id, { tags: ['越权'] })), /素材不存在或已被删除/);
  await assert.rejects(() => runAs(userB, () => lib2.update(owned.id, { params: { prompt: '越权' } })), /素材不存在或已被删除/);
  await assert.rejects(() => runAs(userB, () => lib2.get(owned.id)), /素材不存在或已被删除/);
  const seenByA = await runAs(userA, () => lib2.list());
  assert.equal(seenByA.items.length, 1);
  assert.equal(seenByA.items[0].id, owned.id);
  assert.equal((await runAs(userA, () => lib2.update(owned.id, { tags: ['A标签'] }))).tags[0], 'A标签');
  const ownedParams = await runAs(userA, () => lib2.update(owned.id, { params: { prompt: 'A 的参数' } }));
  assert.equal(ownedParams.params.prompt, 'A 的参数');
  const seenByAFiltered = await runAs(userA, () => lib2.list({ q: 'A 的参数' }));
  assert.equal(seenByAFiltered.items.length, 1);
  assert.equal((await lib2.list()).items.some((it) => it.id === owned.id), false, '默认身份看不到 user-a 的素材');
  console.log('ok 归属隔离：列表/搜索/分面与更新参数均按账号过滤');

  console.log('\n素材库标签与搜索单元测试全部通过');
} finally {
  await rm(root1, { recursive: true, force: true });
  await rm(root2, { recursive: true, force: true });
}
