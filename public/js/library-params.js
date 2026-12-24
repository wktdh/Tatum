// 素材库生成参数快照（meta.params）的前端规则：构造、展示标签与参数分面。
// 归一化与长度上限由服务端 lib/library.mjs 执行；这里只生成结构并忽略空值。

export const LIBRARY_MODE_LABELS = {
  text2image: '文生图',
  image2image: '图生图',
  text2video: '文生视频',
  image2video: '图生视频',
  inpaint: '局部重绘',
  edit: '图片编辑',
};

export const LIBRARY_SOURCE_LABELS = {
  create: '创作页',
  refine: '继续修改',
  inpaint: '局部重绘',
  batch: '批量处理',
  edit: '图片编辑',
};

export function libraryModeLabel(mode) {
  return LIBRARY_MODE_LABELS[String(mode || '')] || '';
}

export function librarySourceLabel(source) {
  return LIBRARY_SOURCE_LABELS[String(source || '')] || LIBRARY_SOURCE_LABELS.create;
}

/** 生成结果入库时附带的参数快照：只取可复用配置，不保存参考图/首帧图/蒙版等大字段 */
export function libraryParamsFromItem(item) {
  const p = item?.params && typeof item.params === 'object' ? item.params : {};
  const mode = ['text2image', 'image2image', 'text2video', 'image2video'].includes(item?.mode)
    ? item.mode
    : item?.kind === 'video'
      ? 'text2video'
      : 'text2image';
  const refine = Boolean(p.refine);
  const snap = p.template && typeof p.template === 'object' && p.template.id ? p.template : null;
  const out = {
    version: 1,
    source: refine ? 'refine' : 'create',
    mode,
    style: typeof p.style === 'string' && p.style ? p.style : 'none',
    skill: typeof p.skill === 'string' ? p.skill : '',
    skillStyle: typeof p.skillStyle === 'string' ? p.skillStyle : '',
    ratio: typeof p.ratio === 'string' && p.ratio ? p.ratio : mode === 'image2image' ? 'source' : '1:1',
    count: Math.max(1, Math.min(10, Math.round(Number(p.count) || 1))),
    perRef: Boolean(p.perRef),
    providerId: item?.providerId || '',
    provider: item?.provider || '',
    taskId: item?.taskId || '',
  };
  if (p.seed !== undefined && p.seed !== null && String(p.seed).trim() !== '') out.seed = String(p.seed).trim();
  if (Number.isFinite(Number(p.strength))) out.strength = Number(p.strength);
  if (typeof p.quality === 'string' && p.quality) out.quality = p.quality;
  if (typeof p.resolution === 'string' && p.resolution) out.resolution = p.resolution;
  if (Number.isFinite(Number(p.duration)) && Number(p.duration) > 0) out.duration = Math.round(Number(p.duration));
  if (p.ratio === 'custom' && p.size) {
    const width = Math.round(Number(p.size.width));
    const height = Math.round(Number(p.size.height));
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) out.size = { width, height };
  }
  if (snap) {
    const values =
      p.templateValues && typeof p.templateValues === 'object'
        ? p.templateValues
        : snap.values && typeof snap.values === 'object'
          ? snap.values
          : null;
    out.prompt = typeof snap.extraPrompt === 'string' ? snap.extraPrompt : '';
    out.promptFinal =
      typeof p.prompt === 'string' && p.prompt ? p.prompt : typeof item?.prompt === 'string' ? item.prompt : '';
    out.negativePrompt = typeof p.negativePrompt === 'string' ? p.negativePrompt : '';
    out.template = {
      id: snap.id,
      name: snap.name || snap.id,
      version: Math.max(1, Math.round(Number(snap.version) || 1)),
    };
    if (values) out.templateValues = { ...values };
  } else {
    out.prompt =
      typeof p.prompt === 'string' && p.prompt ? p.prompt : typeof item?.prompt === 'string' ? item.prompt : '';
    out.negativePrompt =
      typeof p.negativePrompt === 'string' && p.negativePrompt
        ? p.negativePrompt
        : typeof item?.negativePrompt === 'string'
          ? item.negativePrompt
          : '';
  }
  if (mode === 'image2image') {
    const refs = Array.isArray(p.refImages) ? p.refImages.length : 0;
    out.refCount = Math.max(0, Math.min(10, refs || Number(p.refCount) || (refine ? 1 : 0)));
  }
  return out;
}

/** 局部重绘变体入库时的参数快照（不保存底图与蒙版） */
export function libraryParamsFromInpaint({ prompt, count = 1, feather = 8, preserveOutside = true } = {}) {
  const n = Math.max(1, Math.min(4, Math.round(Number(count) || 1)));
  const f = Math.max(0, Math.min(32, Math.round(Number(feather) || 0)));
  return {
    version: 1,
    source: 'inpaint',
    mode: 'inpaint',
    prompt: String(prompt || '').trim(),
    ratio: 'source',
    count: n,
    refCount: 1,
    inpaint: { feather: f, preserveOutside: preserveOutside !== false },
  };
}

/** 卡片与选择器上的参数标签（模式 · 模板/来源） */
export function libraryParamsBadge(params) {
  if (!params || typeof params !== 'object') return '';
  const parts = [];
  const modeLabel = libraryModeLabel(params.mode);
  if (modeLabel) parts.push(modeLabel);
  if (params.template?.name) parts.push(`模板·${params.template.name}`);
  else if (params.source === 'batch') parts.push('批量');
  else if (params.source === 'inpaint' && params.mode !== 'inpaint') parts.push('局部重绘');
  else if (params.source === 'refine') parts.push('继续修改');
  return parts.join(' · ');
}

/** 可展示/复用的主提示词（优先用户输入，模板模式回退最终组装提示词） */
export function libraryParamsPrompt(params) {
  if (!params || typeof params !== 'object') return '';
  return String(params.prompt || params.promptFinal || '').trim();
}

/**
 * 按当前分类汇总参数分面（与 lib/library.mjs 的 paramFacets 同语义）：
 * 只统计带 params 的素材；样式不含 none；模板按 id 合并并记录名称。
 */
export function collectParamFacets(items) {
  const modes = new Map();
  const styles = new Map();
  const templates = new Map();
  let withParams = 0;
  for (const it of Array.isArray(items) ? items : []) {
    const p = it?.params;
    if (!p || typeof p !== 'object') continue;
    withParams += 1;
    if (p.mode) modes.set(p.mode, (modes.get(p.mode) || 0) + 1);
    if (p.style && p.style !== 'none') styles.set(p.style, (styles.get(p.style) || 0) + 1);
    if (p.template?.id) {
      const key = String(p.template.id);
      let entry = templates.get(key);
      if (!entry) {
        entry = { id: key, name: p.template.name || key, count: 0 };
        templates.set(key, entry);
      }
      entry.count += 1;
    }
  }
  const sortCount = (a, b) => b.count - a.count || a.value.localeCompare(b.value);
  return {
    withParams,
    modes: [...modes.entries()].map(([value, count]) => ({ value, count })).sort(sortCount),
    styles: [...styles.entries()].map(([value, count]) => ({ value, count })).sort(sortCount),
    templates: [...templates.values()].sort(
      (a, b) => b.count - a.count || a.name.localeCompare(b.name, 'zh-Hans-CN')
    ),
  };
}
