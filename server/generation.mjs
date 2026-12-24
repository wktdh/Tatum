// 生成任务服务：参数组装后的图片/视频执行、任务创建与终态落盘。
// 界面 /api/generate 与对外 /api/v1 共用 submitGenerationTask 的校验与执行链路。
import { randomInt, randomUUID } from 'node:crypto';
import { getImageProvider, getVideoProvider } from '../providers/index.mjs';
import {
  getTemplate,
  resolveTemplate,
  applyTemplateExtraPrompt,
} from '../lib/templates.mjs';
import { buildImagePrompt } from '../lib/skills.mjs';
import { dimsFromDataUrl } from '../lib/media.mjs';
import { wantsTransparentBackground } from '../lib/image-edit.mjs';
import { resizeItemToExact } from '../lib/resize.mjs';
import { buildInpaintPrompt, EMPTY_MASK_MESSAGE } from '../lib/inpaint.mjs';
import { recordTask, completeTask } from '../lib/taskstore.mjs';
import { MAX_IMAGE_COUNT, RATIO_IDS, SEED_MAX, SEED_SPAN } from './http.mjs';
import { videoDurationRange, videoResolutionsList } from './params.mjs';

/**
 * @param {Map<string, any>} tasks 内存任务表（server.mjs 持有，用于轮询与过期清理）
 */
export function createGenerationService(tasks) {
  let openapi = null;

/**
 * 解析本次请求的基准种子：用户填了就用填的，留空则现场随机生成一个具体数字。
 * 生成数量 > 1 时按基准种子顺延（seed + 偏移），每张作品各自记录实际使用的种子。
 */
function seedBase(explicit) {
  const digits = String(explicit ?? '').replace(/[^\d]/g, '');
  if (digits) return Math.min(Number(digits), SEED_MAX);
  return randomInt(1, SEED_SPAN);
}

/** 服务商声明的视频时长范围与分辨率档位见 params.mjs */

/** 把一次请求拆成若干「一次模型调用」：合并参考 or 逐张处理 */
function planImageJobs(params) {
  const refs = params.refImages || [];
  if (params.perRef && refs.length > 1) {
    return refs.map((ref, index) => ({ refImages: [ref], refIndex: index, ratio: params.ratio, count: 1 }));
  }
  return [{ refImages: refs, refIndex: 0, ratio: params.ratio, count: params.count }];
}

/**
 * 局部重绘：固定单底图 + 单蒙版，目标尺寸就是原画布尺寸；
 * 不拆分 perRef、不做统一缩放（尺寸还原与选区外合成由服务商适配层完成）。
 */
async function runInpaintImages(params, provider, report) {
  const baseSeed = seedBase(params.seed);
  const source = params.refImages[0];
  const progress = (stage, pct) => {
    report(stage, Math.max(0, Math.min(100, Number(pct) || 0)));
  };
  const rawItems = await provider.images(
    {
      prompt: buildInpaintPrompt(params.prompt, params.negativePrompt),
      negativePrompt: '',
      op: 'inpaint',
      mask: params.mask,
      feather: params.feather,
      preserveOutside: params.preserveOutside,
      count: params.count,
      seed: String(baseSeed),
      refImages: [source],
      strength: params.strength,
      ...(params.quality ? { quality: params.quality } : {}),
    },
    progress
  );
  return rawItems.map((item, k) => {
    const hasSeed = item.seed !== undefined && item.seed !== null && item.seed !== '';
    return { ...item, seed: hasSeed ? item.seed : (baseSeed + k) % SEED_SPAN };
  });
}

async function runImages(params, provider, report) {
  if (params.op === 'inpaint') return runInpaintImages(params, provider, report);
  const jobs = planImageJobs(params);
  const total = jobs.length;
  const collected = [];
  const baseSeed = seedBase(params.seed);
  const seedAt = (offset) => (baseSeed + offset) % SEED_SPAN;

  for (let i = 0; i < total; i++) {
    const job = jobs[i];
    let ratio = job.ratio;
    let sourceSize = null;
    // 用户请求的成品像素尺寸：服务商按自身规则出图后，统一收敛到这个尺寸
    let targetSize = null;

    if (ratio === 'source') {
      // 原图尺寸：优先用前端上传时的真实像素尺寸，其余情况解析参考图头部
      sourceSize = params.refSizes?.[job.refIndex] || dimsFromDataUrl(job.refImages[0]);
      if (sourceSize) targetSize = sourceSize;
      else ratio = '1:1';
    } else if (ratio === 'custom' && params.size) {
      // 自定义宽高：交给服务商做范围/档位适配（mock 精确保留、ark 对齐 512–4096、openai 取最近档）
      sourceSize = params.size;
      targetSize = params.size;
    }

    const prefix = total > 1 ? `第 ${i + 1}/${total} 张 · ` : '';
    const progress = (stage, pct) => {
      const inner = Math.max(0, Math.min(100, Number(pct) || 0));
      report(`${prefix}${stage}`, ((i + inner / 100) / total) * 100);
    };

    // 本次调用从当前已收集数量对应的种子开始，服务商内部多张按 +1 顺延
    const offset = collected.length;
    const rawItems = await provider.images(
      {
        prompt: buildImagePrompt({
          prompt: params.prompt,
          style: params.style,
          skill: params.skill,
          skillStyle: params.skillStyle,
          negativePrompt: params.negativePrompt,
          ratio: ratio === 'source' ? 'source' : ratio,
          size: sourceSize,
          // 逐张处理：本次调用只带 1 张参考图，提示词要限定为单张单主体出图
          singleRef: total > 1,
        }),
        negativePrompt: params.negativePrompt,
        transparentBackground: wantsTransparentBackground(params.prompt, params.negativePrompt),
        ratio: ratio === 'source' ? '1:1' : ratio,
        sourceSize,
        preserveSource: ratio === 'source' && job.refImages.length === 1,
        count: job.count,
        seed: String(seedAt(offset)),
        refImages: job.refImages,
        strength: params.strength,
        ...(params.quality ? { quality: params.quality } : {}),
      },
      progress
    );

    // 服务商可能受固定档位 / 最小边长限制（如 OpenAI 三档、方舟单边 512 起），
    // 生成后统一缩放裁切到用户请求的像素尺寸，保证成品与参数一致。
    const items = targetSize
      ? await Promise.all(rawItems.map((item) => resizeItemToExact(item, targetSize)))
      : rawItems;

    // 不支持种子的服务商（如 OpenAI）不会返回 seed，这里补上本次生成的记录值
    items.forEach((item, k) => {
      const hasSeed = item.seed !== undefined && item.seed !== null && item.seed !== '';
      const withSeed = { ...item, seed: hasSeed ? item.seed : seedAt(offset + k) };
      collected.push(total > 1 ? { ...withSeed, refIndex: i } : withSeed);
    });
  }

  return collected;
}

async function runTask(task, provider) {
  const params = task.params;
  const report = (stage, progress) => {
    task.stage = stage;
    task.progress = Math.max(0, Math.min(100, Math.round(progress)));
  };

  try {
    task.status = 'running';
    task.startedAt = Date.now();
    if (task.source !== 'api') recordTask(task);
    if (task.kind === 'image2video' || task.kind === 'text2video') {
      const videoSeed = seedBase(params.seed);
      // 时长按当前视频模型支持的范围归整（如 Seedance 2.0 为 4–15 秒）
      const durRange = videoDurationRange(provider);
      const duration = Math.max(durRange.min, Math.min(durRange.max, params.duration));
      const resList = videoResolutionsList(provider);
      const wantedRes = String(params.resolution || '').toLowerCase();
      const resolution = resList.includes(wantedRes) ? wantedRes : resList.includes('720p') ? '720p' : resList[0];
      const item = await provider.video(
        {
          prompt: params.prompt,
          ratio: params.ratio === 'source' || params.ratio === 'custom' ? '16:9' : params.ratio,
          resolution,
          duration,
          // 文生视频不接收首帧图，只有图生视频才透传
          firstFrame: task.kind === 'image2video' ? params.firstFrame || params.refImages[0] || '' : '',
          seed: String(videoSeed),
        },
        report
      );
      const hasSeed = item.seed !== undefined && item.seed !== null && item.seed !== '';
      task.items = [{ ...item, seed: hasSeed ? item.seed : videoSeed }];
    } else {
      task.items = await runImages(params, provider, report);
    }
    task.progress = 100;
    task.status = 'succeeded';
  } catch (err) {
    task.status = 'failed';
    task.error = err?.message || String(err);
    console.error('[task failed]', task.error);
  } finally {
    task.finishedAt = Date.now();
    if (task.source === 'api') {
      try {
        await openapi.finalizeTask(task);
      } catch (err) {
        console.error('[openapi] 任务收尾失败：', err?.message || err);
      }
    } else {
      // 界面任务：结果项写入 data/tasks/results/<id>/，元数据索引立即落盘（重启后可继续查询）
      try {
        await completeTask(task);
      } catch (err) {
        console.error('[tasks] 保存任务记录失败：', err?.message || err);
      }
    }
  }
}

/**
 * 校验参数并创建生成任务；界面 /api/generate 与对外 /api/v1 共用同一套校验与执行链路。
 * source='api' 时要求模型已配置，并把任务登记到对外任务存储（结果落盘，供 /api/v1 轮询与下载）。
 */
function submitGenerationTask({ kind, params, source = 'ui', tokenId = '', userId = 'local-legacy', idemKey = '', explicit = null }) {
  const failWith = (message, statusCode = 400, code = 'INVALID_REQUEST') => {
    throw Object.assign(new Error(message), { statusCode, code });
  };
  if (!['text2image', 'image2image', 'text2video', 'image2video'].includes(kind)) {
    failWith('无效的任务类型');
  }
  const isVideoKind = kind === 'image2video' || kind === 'text2video';
  const isInpaint = params.op === 'inpaint';

  // 作图模板：服务端校验字段、组装最终提示词，并把模板默认参数补到未显式传入的项上
  if (params.templateId) {
    if (isVideoKind) failWith('作图模板首期仅支持图片生成');
    if (isInpaint) failWith('局部重绘暂不支持作图模板');
    let template;
    try {
      template = getTemplate(params.templateId, userId);
    } catch (err) {
      failWith(err?.message || '模板不存在或无权访问', err?.statusCode || 404, err?.code || 'NOT_FOUND');
    }
    if (template.kind !== 'image') failWith('当前模板不支持图片生成');
    const explicitSet = explicit instanceof Set ? explicit : new Set();
    let templateForResolve = template;
    if (explicitSet.has('style') && params.style && params.style !== 'none') {
      // 用户显式选择画面风格时覆盖模板自带风格，再统一合入提示词
      templateForResolve = { ...template, style: params.style };
    }
    let resolved;
    try {
      resolved = resolveTemplate(templateForResolve, params.templateValues || {});
    } catch (err) {
      failWith(err?.message || '模板参数校验失败', err?.statusCode || 400, err?.code || 'INVALID_TEMPLATE');
    }
    const defaults = resolved.defaults || {};
    if (!explicitSet.has('ratio') && typeof defaults.ratio === 'string' && RATIO_IDS.includes(defaults.ratio)) {
      params.ratio = defaults.ratio;
    }
    if (!explicitSet.has('count') && Number.isInteger(defaults.count)) {
      params.count = Math.max(1, Math.min(MAX_IMAGE_COUNT, defaults.count));
    }
    if (!explicitSet.has('strength') && Number.isFinite(Number(defaults.strength))) {
      params.strength = Math.max(0.1, Math.min(1, Number(defaults.strength)));
    }
    if (!explicitSet.has('quality') && defaults.quality) {
      params.quality = defaults.quality;
    }
    if (!explicitSet.has('negativePrompt') && resolved.negativePrompt) {
      params.negativePrompt = resolved.negativePrompt;
    }
    params.prompt = applyTemplateExtraPrompt(resolved.prompt, params.prompt);
    params.style = 'none';
    params.skill = '';
    params.skillStyle = resolved.skillStyle || '';
    params.templateValues = resolved.snapshot.values;
    params.template = resolved.snapshot;
  }

  if (isInpaint) {
    if (kind !== 'image2image') failWith('局部重绘仅支持图生图任务');
    if (params.refImages.length !== 1) failWith('局部重绘只支持一张底图');
    if (!params.mask) failWith(EMPTY_MASK_MESSAGE, 400, 'EMPTY_MASK');
    const count = Number(params.count) || 1;
    if (count < 1 || count > 4) failWith('局部重绘的生成数量为 1–4');
    const baseDims = dimsFromDataUrl(params.refImages[0]);
    const maskDims = dimsFromDataUrl(params.mask);
    if (!baseDims || !maskDims) failWith('底图或蒙版无法解析', 400, 'INVALID_MASK');
    if (baseDims.width !== maskDims.width || baseDims.height !== maskDims.height) {
      failWith('蒙版尺寸必须与底图一致', 400, 'INVALID_MASK');
    }
  }

  if (kind === 'text2video') {
    if (!params.prompt) failWith('请填写视频描述');
  } else if (kind === 'image2video') {
    if (!params.prompt && !params.firstFrame) failWith('请填写运镜描述或上传首帧图');
  } else if (kind === 'image2image') {
    if (!params.refImages.length) failWith('请先上传参考图');
    if (!params.prompt) failWith('请填写修改描述');
  } else if (!params.prompt) {
    failWith('请填写提示词');
  }

  // 按任务类型取对应模型配置：图片任务用图片服务商，视频任务用视频服务商
  let provider;
  try {
    provider = isVideoKind ? getVideoProvider() : getImageProvider();
  } catch (err) {
    failWith(err?.message || '模型不可用', 400, 'MODEL_UNAVAILABLE');
  }
  if (isVideoKind && !provider.supports.video) {
    failWith(`${provider.label} 不支持视频生成，请在设置里切换视频模型`, 400, 'MODEL_UNAVAILABLE');
  }
  if (isInpaint && !provider.supports?.inpaint) {
    failWith('当前图片接口不支持局部重绘', 400, 'MODEL_UNAVAILABLE');
  }
  if (source === 'api') {
    const ready = isVideoKind
      ? provider.videoLive?.() ?? provider.live?.()
      : provider.imageLive?.() ?? provider.live?.();
    if (typeof ready === 'boolean' && !ready) {
      failWith('模型尚未配置，请先在 Tatum 设置中填写 API Key 与模型 ID', 503, 'MODEL_NOT_CONFIGURED');
    }
  }

  const task = {
    id: randomUUID(),
    userId: userId || 'local-legacy',
    kind,
    params,
    status: 'queued',
    stage: '任务已创建',
    progress: 0,
    items: [],
    error: null,
    provider: provider.id,
    createdAt: Date.now(),
    source: source === 'api' ? 'api' : 'ui',
  };
  if (source === 'api') {
    task.tokenId = tokenId;
    task.idemKey = idemKey || '';
    openapi.registerTask(task, { idemKey });
  }
  tasks.set(task.id, task);
  if (source !== 'api') recordTask(task);
  runTask(task, provider);
  return { task, provider };
}

  /** 由 server.mjs 在创建 openapi 之后注入，用于 API 任务登记与收尾 */
  function attachOpenApi(instance) {
    openapi = instance;
  }

  return { submitGenerationTask, attachOpenApi };
}
