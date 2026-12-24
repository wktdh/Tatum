// 设置接口的服务逻辑：配置快照与写入校验（白名单字段，地址必须是 http(s)）。
import { saveSetting, settingsView, getSetting, PROVIDER_FIELDS, IMAGE_QUALITIES } from '../lib/settings.mjs';
import { getImageProvider, getVideoProvider, findProvider, providerStatus } from '../providers/index.mjs';
import { videoResolutionsList } from './params.mjs';

/** 设置接口返回的完整配置快照：含当前图片/视频模型选用的服务商 */
export function settingsPayload() {
  const image = getImageProvider();
  const video = getVideoProvider();
  return {
    ...settingsView(),
    imageProvider: image.id,
    videoProvider: video.id,
    providers: providerStatus(),
  };
}

/**
 * 设置接口的写入校验：只动白名单字段，地址必须是 http(s)。
 * payload: { image:{provider,model,quality}, video:{provider,model,resolution}, providers:{ark:{apiKey,baseUrl}}, clearKeys:[id] }
 * 同一服务商的密钥与接口地址在图片、视频之间共用，只保存一份。
 */
export function persistSettings(payload = {}) {
  const patch = {};

  const takeMode = (block, mode) => {
    if (!block || typeof block !== 'object') return;
    const pid = String(block.provider || '').trim().toLowerCase();
    const provider = findProvider(pid);
    if (!provider) throw new Error(`未知服务商：${pid || '空'}`);
    if (!provider.supports?.[mode]) {
      throw new Error(`${provider.label} 不支持${mode === 'image' ? '图片' : '视频'}生成`);
    }
    patch[mode === 'image' ? 'IMAGE_PROVIDER' : 'VIDEO_PROVIDER'] = pid;
    const fields = PROVIDER_FIELDS[pid];
    const modelField = fields?.[mode === 'image' ? 'imageModel' : 'videoModel'];
    if (!modelField) throw new Error(`${provider.label} 暂不支持配置${mode === 'image' ? '图片' : '视频'}模型 ID`);
    const model = typeof block.model === 'string' ? block.model.trim() : '';
    if (model) patch[modelField] = model;
    if (mode === 'image' && block.quality !== undefined) {
      const quality = String(block.quality).trim().toLowerCase();
      if (!IMAGE_QUALITIES.includes(quality)) throw new Error('图片质量需选择自动、低、中或高');
      if (!fields.imageQuality) throw new Error('当前服务商不支持配置图片质量');
      patch[fields.imageQuality] = quality;
    }
    if (mode === 'video' && block.resolution !== undefined) {
      const resolution = String(block.resolution).trim().toLowerCase();
      const supported = videoResolutionsList(provider, model || getSetting(fields.videoModel));
      if (!supported.includes(resolution)) throw new Error('当前视频模型不支持所选分辨率');
      if (!fields.videoResolution) throw new Error('当前服务商不支持配置视频分辨率');
      patch[fields.videoResolution] = resolution;
    }
  };

  takeMode(payload.image, 'image');
  takeMode(payload.video, 'video');

  const providers = payload.providers && typeof payload.providers === 'object' ? payload.providers : {};
  for (const [pid, block] of Object.entries(providers)) {
    const fields = PROVIDER_FIELDS[pid];
    if (!fields || !block || typeof block !== 'object') continue;
    if (typeof block.apiKey === 'string' && block.apiKey.trim()) patch[fields.key] = block.apiKey.trim();
    if (typeof block.baseUrl === 'string') {
      const baseUrl = block.baseUrl.trim();
      if (baseUrl && !/^https?:\/\//i.test(baseUrl)) throw new Error('接口地址需以 http:// 或 https:// 开头');
      patch[fields.baseUrl] = baseUrl;
    }
  }

  for (const pid of Array.isArray(payload.clearKeys) ? payload.clearKeys : []) {
    const fields = PROVIDER_FIELDS[pid];
    if (fields) patch[fields.key] = '';
  }

  if (!Object.keys(patch).length) throw new Error('没有可保存的配置');
  saveSetting(patch);
  return settingsPayload();
}
