// 素材库标签与搜索规则（前端）：与后端 lib/library.mjs 的清洗、校验与匹配语义保持一致。
// 素材库页与素材选择弹窗共用，确保「搜索 / 标签筛选」行为一致。

export const LIBRARY_MAX_TAGS = 12; // 每个素材最多标签数
export const LIBRARY_TAG_MAX_LEN = 20; // 单个标签最大字符数（按 Unicode 码点计）

/** 单个标签清洗：去控制字符、合并空白、去首尾空白与开头的 #；空字符串表示无效 */
export function cleanTag(raw) {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^#+/, '')
    .trim();
}

/** 把输入文本按逗号（中英文）、顿号、分号或换行拆成候选标签 */
export function parseTagInput(text) {
  return String(text || '')
    .split(/[,，、;；\n]+/)
    .map(cleanTag)
    .filter(Boolean);
}

/** 合并标签：existing + incoming，清洗、去空、按忽略大小写去重（保留首次出现的写法） */
export function mergeTags(existing, incoming) {
  const result = [];
  const seen = new Set();
  for (const raw of [...(existing || []), ...(incoming || [])]) {
    const tag = cleanTag(raw);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(tag);
  }
  return result;
}

/** 校验标签列表，返回错误文案；通过时返回空字符串 */
export function validateTags(tags) {
  const list = Array.isArray(tags) ? tags : [];
  if (list.length > LIBRARY_MAX_TAGS) return `每个素材最多 ${LIBRARY_MAX_TAGS} 个标签`;
  const long = list.find((t) => [...cleanTag(t)].length > LIBRARY_TAG_MAX_LEN);
  if (long) return `单个标签最多 ${LIBRARY_TAG_MAX_LEN} 个字符（「${long}」过长）`;
  return '';
}

/** 生成参数中可被关键词命中的文本（提示词、负向词、模板名与字段值、风格锁定） */
function paramSearchText(item) {
  const p = item?.params;
  if (!p || typeof p !== 'object') return '';
  const parts = [p.prompt, p.promptFinal, p.negativePrompt, p.negativeFinal, p.template?.name, p.skillStyle];
  if (p.templateValues && typeof p.templateValues === 'object') {
    for (const value of Object.values(p.templateValues)) {
      if (typeof value === 'string' || typeof value === 'number') parts.push(String(value));
    }
  }
  return parts.filter(Boolean).join('\n').toLowerCase();
}

/**
 * 素材是否命中搜索关键词、标签与参数筛选：
 * - tag：非空时精确匹配某个标签（忽略大小写）；
 * - mode / style / template：按生成参数快照精确筛选（template 为模板 id）；hasParams 只看带参数素材；
 * - keyword：空格分隔多个词需全部命中；每个词匹配名称、标签或生成参数文本（忽略大小写）；`#xxx` 只匹配标签。
 */
export function libraryItemMatches(
  item,
  { keyword = '', tag = '', mode = '', style = '', template = '', hasParams = false } = {}
) {
  const tags = (Array.isArray(item?.tags) ? item.tags : []).map((t) => String(t).toLowerCase());
  if (tag) {
    const key = cleanTag(tag).toLowerCase();
    if (key && !tags.includes(key)) return false;
  }
  const p = item?.params && typeof item.params === 'object' ? item.params : null;
  if (hasParams && !p) return false;
  if (mode && p?.mode !== String(mode)) return false;
  if (style && (p?.style || '') !== String(style)) return false;
  if (template && p?.template?.id !== String(template)) return false;
  const terms = String(keyword || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!terms.length) return true;
  const name = String(item?.name || '').toLowerCase();
  const paramsText = paramSearchText(item);
  return terms.every((term) => {
    if (term.length > 1 && term.startsWith('#')) {
      const needle = term.slice(1);
      return tags.some((t) => t.includes(needle));
    }
    return name.includes(term) || tags.some((t) => t.includes(term)) || paramsText.includes(term);
  });
}
