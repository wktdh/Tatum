// 前后端共用视频模型的分辨率档位，保持设置与生成参数一致。
export function videoResolutionsForModel(model = '') {
  const id = String(model).toLowerCase();
  if (/seedance-2-5|seedance-2\.5|seedance-2/.test(id)) {
    return /flash|fast|mini|lite/.test(id) ? ['480p', '720p'] : ['480p', '720p', '1080p', '4k'];
  }
  return ['480p', '720p', '1080p'];
}

export function normalizeVideoResolution(value, model = '') {
  const resolutions = videoResolutionsForModel(model);
  const resolution = String(value || '').toLowerCase();
  return resolutions.includes(resolution) ? resolution : '720p';
}
