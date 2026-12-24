// 本机配置接口（/api/config）：当前模型、能力、风格、Skill、模板与服务商状态。
import { PROVIDER_FIELDS, getSetting, getVideoResolution } from '../../lib/settings.mjs';
import { STYLES } from '../../lib/styles.mjs';
import { listSkills } from '../../lib/skills.mjs';
import { listTemplates } from '../../lib/templates.mjs';
import { getImageProvider, getVideoProvider, providerStatus } from '../../providers/index.mjs';
import { json, requireLocal, MAX_REF_IMAGES } from '../http.mjs';
import { videoDurationRange, videoResolutionsList } from '../params.mjs';

export function registerConfigRoutes(router) {
  router.get('/api/config', ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机 Tatum 页面读取配置')) return;
    const image = getImageProvider();
    const video = getVideoProvider();
    const imageModel = PROVIDER_FIELDS[image.id]?.imageModel ? getSetting(PROVIDER_FIELDS[image.id].imageModel) : '';
    const videoModel = PROVIDER_FIELDS[video.id]?.videoModel ? getSetting(PROVIDER_FIELDS[video.id].videoModel) : '';
    const imageConfigured = image.id === 'mock' ? true : Boolean(image.imageLive?.() ?? image.live());
    const videoConfigured = video.id === 'mock' ? true : Boolean(video.videoLive?.() ?? video.live());
    const imageShort = image.short || image.label;
    const videoShort = video.short || video.label;
    const imageLabel = `${imageShort} · ${imageModel || '未配置模型'}`;
    const videoLabel = `${videoShort} · ${videoModel || '未配置模型'}`;
    json(res, 200, {
      // 图片模型（文生图 / 图生图）
      image: {
        provider: image.id,
        label: imageLabel,
        short: imageShort,
        configured: imageConfigured,
        supports: image.supports,
        maxRefImages: image.maxRefImages || MAX_REF_IMAGES,
      },
      // 视频模型（文生视频 / 图生视频）
      video: {
        provider: video.id,
        model: videoModel,
        defaultResolution: getVideoResolution(),
        label: videoLabel,
        short: videoShort,
        configured: videoConfigured,
        supports: { video: Boolean(video.supports?.video), seed: Boolean(video.supports?.seed) },
        // 时长范围（整数秒）随当前模型变化，前端据此限制自定义时长输入
        duration: (() => {
          const range = videoDurationRange(video);
          return { ...range, default: Math.max(range.min, Math.min(range.max, 5)) };
        })(),
        // 当前模型支持的分辨率档位（如标准版 Seedance 2.0 / 2.5 含 4k，fast/mini 仅 480p/720p）
        resolutions: videoResolutionsList(video),
      },
      // 兼容字段：以图片服务商为主
      activeProvider: image.id,
      activeLabel: imageLabel,
      configured: imageConfigured,
      supports: { ...image.supports, video: Boolean(video.supports?.video) },
      maxRefImages: Math.min(image.maxRefImages || MAX_REF_IMAGES, MAX_REF_IMAGES),
      styles: STYLES,
      skills: listSkills(),
      templates: listTemplates({ userId: req.user.id }),
      providers: providerStatus(),
    });
  });
}
