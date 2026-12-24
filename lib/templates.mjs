// 作图模板（Template）：在 skills/ 纯提示词 Skill 之上增加可视化字段、默认生成参数、示例图与归属。
// 本地文件存储：templates/<id>/template.json；内置模板目录以 builtin- 开头（只读），
// 自定义模板目录以 custom- 开头并按创建者归属（data 目录不做模板存储）。
//
// 复杂度控制：本模块只负责数据模型、校验、落盘与提示词组装，不直接处理 HTTP。

import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { STYLE_IDS, findStyle } from './styles.mjs';
import { IMAGE_QUALITIES } from './settings.mjs';
import { LEGACY_OWNER } from './identity.mjs';
import { parseFrontmatter } from './skills.mjs';

export const TEMPLATE_SCHEMA = 1;
export const TEMPLATE_FIELD_TYPES = ['text', 'textarea', 'select', 'slider', 'toggle'];
export const TEMPLATE_LIMITS = {
  name: 40,
  summary: 200,
  category: 30,
  prompt: 8000,
  negativePrompt: 1000,
  skillStyle: 500,
  fields: 20,
  text: 200,
  textarea: 1000,
  options: 12,
  optionLength: 40,
  label: 24,
  placeholder: 80,
  help: 120,
  tags: 8,
  tagLength: 16,
  samples: 4,
  assetBytes: 5 * 1024 * 1024,
  jsonBytes: 64 * 1024,
};

const FIELD_KEY = /^[a-z][a-z0-9_]{1,31}$/;
const TEMPLATE_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const COVER_FILE = /^cover\.(png|jpe?g|webp)$/i;
const SAMPLE_FILE = /^samples\/[1-4]\.(png|jpe?g|webp)$/i;
const ASSET_EXT = { png: 'png', jpg: 'jpg', jpeg: 'jpeg', webp: 'webp' };

let templatesDir = '';
const registry = new Map();

function fail(message, statusCode = 400, code = 'INVALID_TEMPLATE') {
  throw Object.assign(new Error(message), { statusCode, code });
}

function clone(value) {
  return value === undefined ? undefined : structuredClone(value);
}

function textOf(value, label, max, { required = false, trim = true } = {}) {
  const raw = value === undefined || value === null ? '' : String(value);
  const text = trim ? raw.trim() : raw;
  if (required && !text) fail(`请填写模板${label}`);
  if (text.length > max) fail(`模板${label}不能超过 ${max} 个字符`);
  return text;
}

function normalizeOptions(raw) {
  if (!Array.isArray(raw)) fail('下拉字段需要提供选项列表');
  const list = [];
  for (const item of raw) {
    const value = textOf(item, '选项', TEMPLATE_LIMITS.optionLength);
    if (!value) fail('下拉字段的选项不能为空');
    if (list.includes(value)) fail(`下拉字段的选项「${value}」重复`);
    list.push(value);
  }
  if (list.length < 2 || list.length > TEMPLATE_LIMITS.options) {
    fail(`下拉字段的选项数量需在 2–${TEMPLATE_LIMITS.options} 个之间`);
  }
  return list;
}

function normalizeField(raw, index) {
  const prefix = `第 ${index + 1} 个字段`;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail(`${prefix}格式不正确`);
  const key = String(raw.key || '').trim();
  if (!FIELD_KEY.test(key)) {
    fail(`${prefix}的标识需为小写字母开头的 2–32 位字母/数字/下划线，例如 job、tone`);
  }
  const label = textOf(raw.label, `字段标签（${prefix}）`, TEMPLATE_LIMITS.label, { required: true });
  const type = String(raw.type || 'text').trim().toLowerCase();
  if (!TEMPLATE_FIELD_TYPES.includes(type)) fail(`${prefix}的类型不支持：${type || '空'}`);
  const required = Boolean(raw.required);
  const field = { key, label, type, required };
  if (raw.placeholder !== undefined) {
    field.placeholder = String(raw.placeholder).trim().slice(0, TEMPLATE_LIMITS.placeholder);
  }
  if (raw.help !== undefined) {
    field.help = String(raw.help).trim().slice(0, TEMPLATE_LIMITS.help);
  }

  if (type === 'text' || type === 'textarea') {
    const max = type === 'text' ? TEMPLATE_LIMITS.text : TEMPLATE_LIMITS.textarea;
    const value = raw.default === undefined || raw.default === null ? '' : String(raw.default).trim();
    if (value.length > max) fail(`字段「${label}」的默认值不能超过 ${max} 个字符`);
    if (required && !value) {
      // 必填字段允许默认值为空，由填写时校验；这里只拒绝明显非法的默认值长度
    }
    field.default = value;
  } else if (type === 'select') {
    field.options = normalizeOptions(raw.options);
    const value = raw.default === undefined || raw.default === null ? '' : String(raw.default).trim();
    if (value && !field.options.includes(value)) {
      fail(`字段「${label}」的默认值需在下拉选项内`);
    }
    field.default = value || field.options[0];
  } else if (type === 'slider') {
    const min = Number(raw.min);
    const max = Number(raw.max);
    const step = Number(raw.step);
    if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max) {
      fail(`字段「${label}」的滑杆范围需满足 min < max`);
    }
    if (!Number.isFinite(step) || step <= 0) fail(`字段「${label}」的滑杆步长需大于 0`);
    const parsed = raw.default === undefined || raw.default === null ? min : Number(raw.default);
    if (!Number.isFinite(parsed) || parsed < min || parsed > max) {
      fail(`字段「${label}」的默认值需在 ${min}–${max} 之间`);
    }
    field.min = min;
    field.max = max;
    field.step = step;
    field.default = parsed;
  } else if (type === 'toggle') {
    field.default = Boolean(raw.default);
  }
  return field;
}

function normalizeFields(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail('模板字段需为数组');
  if (raw.length > TEMPLATE_LIMITS.fields) {
    fail(`模板字段最多 ${TEMPLATE_LIMITS.fields} 个`);
  }
  const list = [];
  const seen = new Set();
  raw.forEach((item, index) => {
    const field = normalizeField(item, index);
    if (seen.has(field.key)) fail(`字段标识「${field.key}」重复`);
    seen.add(field.key);
    list.push(field);
  });
  return list;
}

function normalizeDefaults(raw) {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) fail('模板默认参数格式不正确');
  const out = {};
  if (raw.ratio !== undefined && raw.ratio !== null && String(raw.ratio).trim() !== '') {
    const ratio = String(raw.ratio).trim();
    if (!['source', 'free', 'custom'].includes(ratio) && !/^\d{1,3}:\d{1,3}$/.test(ratio)) {
      fail('模板默认画幅格式不正确（示例：1:1、16:9、source）');
    }
    out.ratio = ratio;
  }
  if (raw.count !== undefined && raw.count !== null && String(raw.count).trim() !== '') {
    const count = Number(raw.count);
    if (!Number.isInteger(count) || count < 1 || count > 10) {
      fail('模板默认生成数量需为 1–10 的整数');
    }
    out.count = count;
  }
  if (raw.quality !== undefined && raw.quality !== null && String(raw.quality).trim() !== '') {
    const quality = String(raw.quality).trim().toLowerCase();
    if (!IMAGE_QUALITIES.includes(quality)) fail('模板默认图片质量需为 auto、low、medium 或 high');
    out.quality = quality;
  }
  if (raw.strength !== undefined && raw.strength !== null && String(raw.strength).trim() !== '') {
    const strength = Number(raw.strength);
    if (!Number.isFinite(strength) || strength < 0 || strength > 1) {
      fail('模板默认改写幅度需为 0–1 之间的数字');
    }
    out.strength = strength;
  }
  return out;
}

function normalizeTags(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) fail('模板标签需为数组');
  const tags = [];
  for (const item of raw) {
    const tag = String(item ?? '').trim();
    if (!tag) continue;
    if (tag.length > TEMPLATE_LIMITS.tagLength) {
      fail(`模板标签不能超过 ${TEMPLATE_LIMITS.tagLength} 个字符`);
    }
    if (!tags.includes(tag)) tags.push(tag);
  }
  if (tags.length > TEMPLATE_LIMITS.tags) fail(`模板标签最多 ${TEMPLATE_LIMITS.tags} 个`);
  return tags;
}

function normalizeAssetNames(raw) {
  const coverRaw = String(raw?.cover || '').trim();
  const cover = COVER_FILE.test(coverRaw) ? coverRaw.toLowerCase().replace(/\.jpeg$/, '.jpeg') : '';
  const samplesRaw = Array.isArray(raw?.samples) ? raw.samples : [];
  const samples = [];
  for (const item of samplesRaw) {
    const file = String(item || '').trim();
    if (!SAMPLE_FILE.test(file)) continue;
    const lower = file.toLowerCase().replace(/\.jpeg$/, '.jpeg');
    if (!samples.includes(lower) && samples.length < TEMPLATE_LIMITS.samples) samples.push(lower);
  }
  return { cover, samples };
}

function checkJsonSize(template) {
  const bytes = Buffer.byteLength(JSON.stringify(template), 'utf8');
  if (bytes > TEMPLATE_LIMITS.jsonBytes) {
    fail(`模板数据过大（${bytes} 字节，上限 ${TEMPLATE_LIMITS.jsonBytes} 字节）`);
  }
}

/** 把请求体规范化为模板内容（不含 id/归属/时间等由服务端维护的字段） */
function normalizeTemplateInput(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) fail('模板数据格式不正确');
  const name = textOf(raw.name, '名称', TEMPLATE_LIMITS.name, { required: true });
  const summary = textOf(raw.summary, '简介', TEMPLATE_LIMITS.summary);
  const category = textOf(raw.category, '分类', TEMPLATE_LIMITS.category) || '通用';
  const kindRaw = String(raw.kind || 'image').trim().toLowerCase();
  if (!['image', 'video'].includes(kindRaw)) fail('模板类型仅支持 image 或 video');
  const styleRaw = String(raw.style || 'none').trim();
  if (styleRaw && styleRaw !== 'none' && !STYLE_IDS.includes(styleRaw)) {
    fail(`未知的画面风格：${styleRaw}`);
  }
  const negativePrompt = textOf(raw.negativePrompt, '默认负向词', TEMPLATE_LIMITS.negativePrompt, {
    trim: false,
  }).trim();
  const skillStyle = textOf(raw.skillStyle, '风格锁定', TEMPLATE_LIMITS.skillStyle, {
    trim: false,
  }).trim();
  const prompt = textOf(raw.prompt, '提示词模板', TEMPLATE_LIMITS.prompt, { trim: false }).trim();
  return {
    name,
    summary,
    category,
    kind: kindRaw,
    style: styleRaw && styleRaw !== 'none' ? styleRaw : 'none',
    negativePrompt,
    skillStyle,
    prompt,
    fields: normalizeFields(raw.fields),
    defaults: normalizeDefaults(raw.defaults),
    tags: normalizeTags(raw.tags),
  };
}

function publicView(template, userId) {
  const out = clone(template);
  const mine = !out.builtin && Boolean(userId) && out.ownerId === userId;
  delete out.ownerId;
  out.mine = mine;
  return out;
}

function findRecord(id) {
  const key = String(id || '').trim();
  if (!TEMPLATE_ID.test(key) || !registry.has(key)) {
    fail('模板不存在或无权访问', 404, 'NOT_FOUND');
  }
  return registry.get(key);
}

function assertVisible(record, userId) {
  const template = record.template;
  if (template.builtin) return;
  if (!userId || template.ownerId !== String(userId)) {
    fail('模板不存在或无权访问', 404, 'NOT_FOUND');
  }
}

function assertEditable(record, userId) {
  if (record.template.builtin) fail('内置模板不能修改或删除', 403, 'FORBIDDEN');
  assertVisible(record, userId);
}

function assertNameAvailable(name, userId, selfId = '') {
  const lower = name.trim().toLowerCase();
  for (const [id, record] of registry) {
    if (selfId && id === selfId) continue;
    const t = record.template;
    if (!t.builtin && t.ownerId !== String(userId || '')) continue;
    if (t.name.trim().toLowerCase() === lower) {
      fail(`已有同名模板「${name}」，请换个名字`, 409, 'DUPLICATE_NAME');
    }
  }
}

function slugOf(name) {
  return String(name || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
}

function uniqueTemplateId(name) {
  const base = `custom-${slugOf(name) || 'tpl'}`;
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    if (registry.has(candidate)) continue;
    if (templatesDir && existsSync(path.join(templatesDir, candidate))) continue;
    return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

function atomicWrite(file, content) {
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, content, { encoding: 'utf8' });
    renameSync(tmp, file);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {}
    throw fail(`写入模板文件失败：${err?.message || err}`, 500, 'WRITE_FAILED');
  }
}

function writeTemplateJson(dir, template) {
  checkJsonSize(template);
  atomicWrite(path.join(dir, 'template.json'), `${JSON.stringify(template, null, 2)}\n`);
}

function recordDir(record) {
  const dir = path.resolve(record.dir);
  const root = path.resolve(templatesDir);
  const rel = path.relative(root, dir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    fail('模板目录不在 templates/ 内，已拒绝操作', 403, 'FORBIDDEN');
  }
  return dir;
}

function parseStoredTemplate(dirName, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const builtin = dirName.startsWith('builtin-') || raw.builtin === true;
  const base = normalizeTemplateInput(raw);
  const { cover, samples } = normalizeAssetNames(raw);
  const version = Number.isFinite(Number(raw.version)) && Number(raw.version) >= 1
    ? Math.floor(Number(raw.version))
    : 1;
  const now = Date.now();
  const template = {
    schema: TEMPLATE_SCHEMA,
    id: dirName,
    ...base,
    builtin,
    ownerId: builtin ? '' : String(raw.ownerId || ''),
    version,
    cover,
    samples,
    createdAt: Number.isFinite(Number(raw.createdAt)) ? Number(raw.createdAt) : now,
    updatedAt: Number.isFinite(Number(raw.updatedAt)) ? Number(raw.updatedAt) : now,
  };
  checkJsonSize(template);
  return template;
}

/* ============================================================
   内置模板包装与旧 Skill 迁移（启动时执行，幂等）
   ============================================================ */

const BUILTIN_GPT_IMAGES_ID = 'builtin-gpt-images';

function builtinGptImagesSeed() {
  const now = Date.now();
  return {
    schema: TEMPLATE_SCHEMA,
    id: BUILTIN_GPT_IMAGES_ID,
    name: 'GPT Images · 七段式提示词',
    summary: '内置七段式出图模板：USE / SUBJECT / LIGHT & STYLE / AVOID，兼容 GPT Images 的提示词骨架。',
    category: '通用',
    builtin: true,
    ownerId: '',
    version: 1,
    kind: 'image',
    cover: '',
    samples: [],
    style: 'none',
    negativePrompt: '',
    skillStyle: '',
    prompt: [
      'USE: Image generation.',
      'SUBJECT: {{prompt}}',
      'LIGHT & STYLE: 光线方向与软硬明确，主体材质与反光真实，画面干净克制。',
      'AVOID: watermark, third-party logos.',
    ].join('\n'),
    fields: [],
    defaults: {},
    tags: ['内置', '七段式'],
    createdAt: now,
    updatedAt: now,
  };
}

/** 若存在 skills/gpt-images 但缺少内置模板目录，则生成只读的 builtin-gpt-images 模板 */
function ensureBuiltinGptImages(root) {
  if (registry.has(BUILTIN_GPT_IMAGES_ID)) return;
  if (!existsSync(path.join(root, 'skills', 'gpt-images'))) return;
  const dir = path.join(templatesDir, BUILTIN_GPT_IMAGES_ID);
  const file = path.join(dir, 'template.json');
  try {
    if (!existsSync(file)) {
      mkdirSync(dir, { recursive: true });
      atomicWrite(file, `${JSON.stringify(builtinGptImagesSeed(), null, 2)}\n`);
    }
    const template = parseStoredTemplate(BUILTIN_GPT_IMAGES_ID, JSON.parse(readFileSync(file, 'utf8')));
    if (template) registry.set(BUILTIN_GPT_IMAGES_ID, { template, dir });
  } catch (err) {
    console.warn('[templates] 初始化内置模板失败：', err?.message || err);
  }
}

function migrationOwner(root) {
  try {
    const file = path.join(root, 'data', 'auth.json');
    if (existsSync(file)) {
      const data = JSON.parse(readFileSync(file, 'utf8'));
      const admin = Array.isArray(data?.users)
        ? data.users.find((user) => user && user.id && user.role === 'admin')
        : null;
      if (admin) return String(admin.id);
    }
  } catch {
    // 账号文件不可读时回退到旧本机归属
  }
  return LEGACY_OWNER;
}

function markSkillMigrated(file, text, templateId) {
  const nl = text.includes('\r\n') ? '\r\n' : '\n';
  if (!text.startsWith('---')) return false;
  const end = text.indexOf(`${nl}---`, 3);
  if (end < 0) return false;
  const updated = `${text.slice(0, end)}${nl}migrated_to: ${templateId}${text.slice(end)}`;
  try {
    writeFileSync(file, updated, 'utf8');
    return true;
  } catch (err) {
    console.warn(`[templates] 写入 Skill 迁移标记失败：${err?.message || err}`);
    return false;
  }
}

/**
 * 把旧版自定义 Skill（skills/custom-*，frontmatter custom: true）转换为模板（无字段、保留原描述与风格配方）。
 * 在 SKILL.md frontmatter 写入 migrated_to: <模板id>，重复启动不会重复导入。
 */
function migrateLegacySkills(root) {
  const skillsDir = path.join(root, 'skills');
  if (!existsSync(skillsDir)) return;
  let entries = [];
  try {
    entries = readdirSync(skillsDir).sort();
  } catch {
    return;
  }
  const owner = migrationOwner(root);
  for (const entry of entries) {
    if (!entry.startsWith('custom-')) continue;
    const dir = path.join(skillsDir, entry);
    const skillFile = ['SKILL.md', 'skill.md'].map((n) => path.join(dir, n)).find((p) => existsSync(p));
    if (!skillFile) continue;
    let text = '';
    try {
      if (!statSync(dir).isDirectory()) continue;
      text = readFileSync(skillFile, 'utf8');
    } catch {
      continue;
    }
    const fm = parseFrontmatter(text);
    if (!(fm.custom === 'true' || fm.custom === '1')) continue;
    if (String(fm.migrated_to || '').trim()) continue;
    const prompt = String(fm.prompt || '').trim();
    if (!prompt) continue;
    const baseName = String(fm.title || fm.name || entry).trim().slice(0, TEMPLATE_LIMITS.name) || entry;
    const existing = [...registry.values()].find((record) => {
      const t = record.template;
      if (!t.builtin && t.ownerId !== owner) return false;
      if (t.name.trim().toLowerCase() !== baseName.toLowerCase()) return false;
      return t.prompt === prompt;
    });
    let templateId = existing?.template.id || '';
    if (!templateId) {
      const taken = (name) => [...registry.values()].some((record) => {
        const t = record.template;
        if (!t.builtin && t.ownerId !== owner) return false;
        return t.name.trim().toLowerCase() === name.toLowerCase();
      });
      let name = baseName;
      for (let i = 1; taken(name) && i < 100; i++) {
        const suffix = i === 1 ? '（来自 Skill）' : `（来自 Skill ${i}）`;
        name = `${baseName.slice(0, TEMPLATE_LIMITS.name - suffix.length)}${suffix}`;
      }
      const styleRaw = String(fm.style || '').trim();
      const defaults = {};
      const ratio = String(fm.ratio || '').trim();
      if (ratio && (['source', 'free', 'custom'].includes(ratio) || /^\d{1,3}:\d{1,3}$/.test(ratio))) {
        defaults.ratio = ratio;
      }
      try {
        const created = createTemplate(
          {
            name,
            summary: String(fm.description || '').trim().slice(0, TEMPLATE_LIMITS.summary),
            category: '迁移 Skill',
            kind: 'image',
            style: STYLE_IDS.includes(styleRaw) ? styleRaw : 'none',
            negativePrompt: String(fm.negative || '').trim(),
            skillStyle: String(fm.skill_style || '').trim(),
            prompt,
            fields: [],
            defaults,
            tags: ['Skill 迁移'],
          },
          owner,
        );
        templateId = created.id;
        const record = registry.get(templateId);
        if (record) record.template.category = '迁移 Skill';
      } catch (err) {
        console.warn(`[templates] Skill ${entry} 迁移为模板失败：${err?.message || err}`);
        continue;
      }
    }
    if (templateId) markSkillMigrated(skillFile, text, templateId);
  }
}

/**
 * 启动时加载模板目录：templates/builtin-*（只读共享）与 templates/custom-*（归属各自用户）。
 * 目录不存在时为空列表，不影响生成；格式不合法的目录跳过，不阻塞其他模板。
 * 同时补建 builtin-gpt-images（存在 skills/gpt-images 时）并迁移旧自定义 Skill。
 */
export function initTemplates(root) {
  templatesDir = path.join(root, 'templates');
  registry.clear();
  if (existsSync(templatesDir)) {
    for (const entry of readdirSync(templatesDir).sort()) {
      if (!TEMPLATE_ID.test(entry)) continue;
      const full = path.join(templatesDir, entry);
      try {
        if (!statSync(full).isDirectory()) continue;
      } catch {
        continue;
      }
      const file = path.join(full, 'template.json');
      if (!existsSync(file)) continue;
      try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        const template = parseStoredTemplate(entry, raw);
        if (!template) continue;
        registry.set(entry, { template, dir: full });
      } catch {
        // 单条模板损坏时跳过，避免整个模板库不可用
      }
    }
  }
  ensureBuiltinGptImages(root);
  migrateLegacySkills(root);
}

/** 列表：内置模板 + 指定用户自建模板；all=true 时不按归属过滤（由调用方确认管理员身份） */
export function listTemplates({ userId = '', kind = '', q = '', all = false } = {}) {
  const keyword = String(q || '').trim().toLowerCase();
  const wantKind = String(kind || '').trim().toLowerCase();
  return [...registry.values()]
    .map((record) => record.template)
    .filter((t) => {
      if (wantKind && t.kind !== wantKind) return false;
      if (!all && !t.builtin && (!userId || t.ownerId !== String(userId))) return false;
      if (keyword) {
        const haystack = [t.name, t.summary, t.category, ...(t.tags || [])]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(keyword)) return false;
      }
      return true;
    })
    .sort((a, b) => {
      if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    })
    .map((template) => publicView(template, userId));
}

/** 读取单个模板；其他用户的私有模板按不存在处理（不泄露存在性） */
export function getTemplate(id, userId = '') {
  const record = findRecord(id);
  assertVisible(record, userId);
  return publicView(record.template, userId);
}

/** 新建自定义模板：名称必填、不可与可见模板重名，目录名由服务端生成 */
export function createTemplate(body, userId = '') {
  const owner = String(userId || '').trim();
  if (!owner) fail('缺少当前用户身份', 401, 'UNAUTHORIZED');
  if (!templatesDir) fail('模板存储尚未初始化', 500, 'NOT_READY');
  const base = normalizeTemplateInput(body);
  assertNameAvailable(base.name, owner);
  const id = uniqueTemplateId(base.name);
  const now = Date.now();
  const template = {
    schema: TEMPLATE_SCHEMA,
    id,
    ...base,
    builtin: false,
    ownerId: owner,
    version: 1,
    cover: '',
    samples: [],
    createdAt: now,
    updatedAt: now,
  };
  const dir = path.join(templatesDir, id);
  checkJsonSize(template);
  try {
    mkdirSync(templatesDir, { recursive: true });
    mkdirSync(dir);
  } catch (err) {
    fail(`创建模板目录失败：${err?.message || err}`, 500, 'WRITE_FAILED');
  }
  try {
    writeTemplateJson(dir, template);
  } catch (err) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
    throw err;
  }
  registry.set(id, { template, dir });
  return publicView(template, owner);
}

/** 整体更新模板内容（保留编号、归属、封面/示例图与创建时间；版本号 +1） */
export function updateTemplate(id, body, userId = '') {
  const record = findRecord(id);
  assertEditable(record, userId);
  const owner = record.template.ownerId;
  const base = normalizeTemplateInput(body);
  assertNameAvailable(base.name, owner, id);
  const template = {
    ...record.template,
    ...base,
    updatedAt: Date.now(),
    version: record.template.version + 1,
  };
  writeTemplateJson(recordDir(record), template);
  record.template = template;
  return publicView(template, owner);
}

/** 删除自定义模板目录（内置模板拒绝；只允许 templates/ 的直接子目录） */
export function deleteTemplate(id, userId = '') {
  const record = findRecord(id);
  assertEditable(record, userId);
  const dir = recordDir(record);
  const root = path.resolve(templatesDir);
  const rel = path.relative(root, dir);
  if (!rel || rel.includes(path.sep) || rel.startsWith('..')) {
    fail('模板目录不在 templates/ 内，已拒绝删除', 403, 'FORBIDDEN');
  }
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    fail(`删除模板失败：${err?.message || err}`, 500, 'WRITE_FAILED');
  }
  registry.delete(id);
  return { id };
}

/* ============================================================
   提示词组装：字段校验 + 占位替换 + 风格合并
   ============================================================ */

function tidyText(text) {
  return String(text || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/([：:])\s*(?=[，。；、,.;\n]|$)/g, '')
    .replace(/[，,]\s*(?=[，,。.;；])/g, '')
    .replace(/([。；;，,])\1+/g, '$1')
    .replace(/^[，,。.;；、\s]+/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function fillPlaceholders(text, replacements) {
  return String(text || '').replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (match, key) => {
    return Object.prototype.hasOwnProperty.call(replacements, key) ? replacements[key] : match;
  });
}

function resolveFieldValue(field, raw) {
  const label = field.label || field.key;
  if (field.type === 'text' || field.type === 'textarea') {
    const max = field.type === 'text' ? TEMPLATE_LIMITS.text : TEMPLATE_LIMITS.textarea;
    const value = raw === undefined || raw === null ? '' : String(raw).trim();
    if (field.required && !value) fail(`请填写「${label}」`, 400, 'INVALID_VALUES');
    if (value.length > max) fail(`「${label}」不能超过 ${max} 个字符`, 400, 'INVALID_VALUES');
    return value;
  }
  if (field.type === 'select') {
    const value = raw === undefined || raw === null ? '' : String(raw).trim();
    if (!value) {
      if (field.required) fail(`请选择「${label}」`, 400, 'INVALID_VALUES');
      return '';
    }
    if (!field.options.includes(value)) {
      fail(`「${label}」的取值不在可选项中`, 400, 'INVALID_VALUES');
    }
    return value;
  }
  if (field.type === 'slider') {
    const value = Number(raw);
    if (!Number.isFinite(value) || value < field.min || value > field.max) {
      fail(`「${label}」需在 ${field.min}–${field.max} 之间`, 400, 'INVALID_VALUES');
    }
    return value;
  }
  if (field.type === 'toggle') {
    return raw === true || raw === 'true' || raw === 1 || raw === '1';
  }
  return '';
}

/**
 * 校验字段值并组装最终提示词。
 * - 未出现在模板里的键会被忽略；缺省字段回退到 field.default；
 * - `prompt` / `skillStyle` / `negativePrompt` 中的 `{{字段key}}` 会被替换（未知占位符保留原样便于发现拼写）；
 * - 画面风格与风格锁定已合并进 `prompt`，生成链路应直接使用并设 style='none'，避免重复叠加；
 * - 返回的 snapshot 可随生成参数落库，用于历史复现当时的模板版本与字段值。
 */
export function resolveTemplate(template, values = {}) {
  if (!template || typeof template !== 'object') fail('模板不存在或数据不完整', 400, 'INVALID_TEMPLATE');
  const input = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  const resolvedValues = {};
  const replacements = {};
  for (const field of template.fields || []) {
    const raw = Object.prototype.hasOwnProperty.call(input, field.key)
      ? input[field.key]
      : field.default;
    const value = resolveFieldValue(field, raw);
    resolvedValues[field.key] = value;
    if (field.type === 'toggle') replacements[field.key] = value ? '是' : '否';
    else replacements[field.key] = String(value ?? '');
  }

  const body = tidyText(fillPlaceholders(template.prompt || '', replacements));
  const negativePrompt = tidyText(
    fillPlaceholders(template.negativePrompt || '', replacements),
  );
  const skillStyle = tidyText(fillPlaceholders(template.skillStyle || '', replacements));

  const style = STYLE_IDS.includes(template.style) ? template.style : 'none';
  const stylePrompt = style === 'none' ? '' : findStyle(style).prompt || '';
  let prompt = body;
  if (stylePrompt) prompt = prompt ? `${prompt}，${stylePrompt}` : stylePrompt;
  if (skillStyle) prompt = prompt ? `${prompt}；${skillStyle}` : skillStyle;

  return {
    templateId: template.id || '',
    prompt,
    negativePrompt,
    style,
    skillStyle,
    defaults: clone(template.defaults || {}),
    snapshot: {
      id: template.id || '',
      name: template.name || '',
      version: template.version || 1,
      values: structuredClone(resolvedValues),
    },
  };
}

/**
 * 把用户补充描述并入模板组装结果：
 * - 模板正文含 {{prompt}} 占位时原地替换（内置七段式模板依赖它），并清理空块标签与多余空行；
 * - 否则追加在末尾；
 * - 最终长度上限 8000 字符。
 */
export function applyTemplateExtraPrompt(resolvedPrompt, extraPrompt) {
  const extra = String(extraPrompt || '').trim();
  let finalPrompt = String(resolvedPrompt || '').trim();
  if (/\{\{\s*prompt\s*\}\}/i.test(finalPrompt)) {
    // 模板正文里的 {{prompt}} 占位符用于嵌入用户补充描述（内置七段式模板依赖它）
    finalPrompt = finalPrompt
      .replace(/\{\{\s*prompt\s*\}\}/gi, extra)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/^[ \t]*([A-Z][A-Z &]{1,20}):[ \t]*$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } else if (extra) {
    finalPrompt = finalPrompt ? `${finalPrompt}\n${extra}` : extra;
  }
  return finalPrompt.slice(0, 8000);
}

/* ============================================================
   模板素材（封面 / 示例图）：保存、读取、导入导出
   ============================================================ */

function sniffImage(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}

function mimeOfAsset(file) {
  const ext = path.extname(file).toLowerCase();
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  return 'application/octet-stream';
}

function assetPath(record, file) {
  if (!COVER_FILE.test(file) && !SAMPLE_FILE.test(file)) {
    fail('模板图片文件名不合法', 400, 'INVALID_ASSET');
  }
  const dir = recordDir(record);
  const target = path.resolve(dir, ...file.split('/'));
  const rel = path.relative(dir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    fail('模板图片路径越界', 403, 'FORBIDDEN');
  }
  return target;
}

/** 保存封面（slot='cover'）或示例图（slot='sample-1'..'sample-4'），校验图片格式与大小 */
export function saveTemplateAsset(id, slot, buffer, userId = '') {
  const record = findRecord(id);
  assertEditable(record, userId);
  const key = String(slot || '').trim().toLowerCase();
  const isCover = key === 'cover';
  const sampleIndex = /^sample-([1-4])$/.exec(key)?.[1];
  if (!isCover && !sampleIndex) fail('模板图片位置仅支持 cover 或 sample-1..4');
  if (!Buffer.isBuffer(buffer) || !buffer.length) fail('缺少图片数据');
  if (buffer.length > TEMPLATE_LIMITS.assetBytes) {
    fail(`模板图片不能超过 ${Math.round(TEMPLATE_LIMITS.assetBytes / 1024 / 1024)} MB`);
  }
  const kind = sniffImage(buffer);
  if (!kind) fail('模板图片仅支持 PNG、JPEG 或 WebP');

  const template = clone(record.template);
  const file = isCover ? `cover.${kind.ext}` : `samples/${sampleIndex}.${kind.ext}`;
  const target = assetPath(record, file);
  const dir = recordDir(record);
  try {
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, buffer);
  } catch (err) {
    fail(`保存模板图片失败：${err?.message || err}`, 500, 'WRITE_FAILED');
  }

  const previous = isCover ? template.cover : (template.samples || []).find((s) => s.startsWith(`samples/${sampleIndex}.`));
  if (isCover) {
    template.cover = file;
  } else {
    const samples = (template.samples || []).filter((s) => !s.startsWith(`samples/${sampleIndex}.`));
    samples.push(file);
    samples.sort();
    template.samples = samples.slice(0, TEMPLATE_LIMITS.samples);
  }
  template.updatedAt = Date.now();
  writeTemplateJson(dir, template);
  if (previous && previous !== file) {
    try {
      unlinkSync(assetPath(record, previous));
    } catch {}
  }
  record.template = template;
  return { template: publicView(template, userId), file };
}

/** 读取模板图片（仅允许模板记录中登记的封面/示例图文件） */
export function readTemplateAsset(id, file, userId = '') {
  const record = findRecord(id);
  assertVisible(record, userId);
  const name = String(file || '').trim().toLowerCase();
  const listed = record.template.cover === name || (record.template.samples || []).includes(name);
  if (!listed) fail('模板图片不存在', 404, 'NOT_FOUND');
  const target = assetPath(record, name);
  if (!existsSync(target)) fail('模板图片不存在', 404, 'NOT_FOUND');
  const buffer = readFileSync(target);
  return { buffer, mime: mimeOfAsset(name) };
}

/** 导出模板为可分享 JSON（不含归属信息，图片以 base64 内嵌） */
export function exportTemplate(id, userId = '') {
  const record = findRecord(id);
  assertVisible(record, userId);
  const template = clone(record.template);
  delete template.ownerId;
  delete template.builtin;
  const assets = {};
  const files = [template.cover, ...(template.samples || [])].filter(Boolean);
  for (const file of files) {
    const target = assetPath(record, file);
    if (!existsSync(target)) continue;
    assets[file] = {
      mime: mimeOfAsset(file),
      data: readFileSync(target).toString('base64'),
    };
  }
  return {
    schema: TEMPLATE_SCHEMA,
    exportedAt: Date.now(),
    template,
    assets,
  };
}

function importedName(base, owner) {
  const trimmed = base.slice(0, TEMPLATE_LIMITS.name);
  const taken = (name) => {
    const lower = name.toLowerCase();
    for (const record of registry.values()) {
      const t = record.template;
      if (!t.builtin && t.ownerId !== owner) continue;
      if (t.name.trim().toLowerCase() === lower) return true;
    }
    return false;
  };
  if (!taken(trimmed)) return trimmed;
  for (let i = 1; i < 100; i++) {
    const suffix = i === 1 ? ' 副本' : ` 副本 ${i}`;
    const candidate = `${trimmed.slice(0, TEMPLATE_LIMITS.name - suffix.length)}${suffix}`;
    if (!taken(candidate)) return candidate;
  }
  return `${trimmed.slice(0, 30)} ${Date.now().toString(36)}`;
}

/** 导入分享的模板 JSON：生成新编号与归属，重名自动追加「副本」，图片一并落地 */
export function importTemplate(payload, userId = '') {
  const owner = String(userId || '').trim();
  if (!owner) fail('缺少当前用户身份', 401, 'UNAUTHORIZED');
  if (!templatesDir) fail('模板存储尚未初始化', 500, 'NOT_READY');
  const source = payload?.template;
  if (!source || typeof source !== 'object' || Array.isArray(source)) {
    fail('导入文件不是有效的模板数据');
  }
  const base = normalizeTemplateInput(source);
  const name = importedName(base.name, owner);
  const { cover, samples } = normalizeAssetNames(source);
  const id = uniqueTemplateId(name);
  const now = Date.now();
  const template = {
    schema: TEMPLATE_SCHEMA,
    id,
    ...base,
    name,
    builtin: false,
    ownerId: owner,
    version: 1,
    cover,
    samples,
    createdAt: now,
    updatedAt: now,
  };
  const assets = payload?.assets && typeof payload.assets === 'object' ? payload.assets : {};
  const files = [cover, ...samples].filter(Boolean);
  const dir = path.join(templatesDir, id);
  checkJsonSize(template);
  try {
    mkdirSync(templatesDir, { recursive: true });
    mkdirSync(dir);
  } catch (err) {
    fail(`创建模板目录失败：${err?.message || err}`, 500, 'WRITE_FAILED');
  }
  const record = { template, dir };
  try {
    for (const file of files) {
      const entry = assets[file];
      if (!entry || typeof entry.data !== 'string') continue;
      const buffer = Buffer.from(entry.data, 'base64');
      if (!buffer.length || buffer.length > TEMPLATE_LIMITS.assetBytes) continue;
      const kind = sniffImage(buffer);
      if (!kind) continue;
      const actualFile = file.replace(/\.[^.]+$/, `.${kind.ext}`);
      const target = assetPath(record, actualFile);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, buffer);
      if (file === cover) template.cover = actualFile;
      else {
        const idx = samples.indexOf(file);
        if (idx >= 0) samples[idx] = actualFile;
      }
    }
    // 导入数据里缺失或损坏的图片不保留登记，避免模板引用不存在的封面/示例图
    template.samples = samples.filter((file) => existsSync(assetPath(record, file)));
    if (template.cover && !existsSync(assetPath(record, template.cover))) template.cover = '';
    writeTemplateJson(dir, template);
  } catch (err) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
    throw err;
  }
  registry.set(id, record);
  return publicView(template, owner);
}

/** 供服务端生成链路使用：按 id 解析并组装；模板不存在/无权使用按 404 处理 */
export function resolveTemplateById(id, values, userId = '') {
  const record = findRecord(id);
  assertVisible(record, userId);
  return resolveTemplate(record.template, values);
}

/** 供管理页实时预览未保存草稿：按与保存相同的规则校验字段并组装提示词 */
export function resolveTemplateDraft(raw, values = {}) {
  const base = normalizeTemplateInput(raw);
  return resolveTemplate(
    {
      ...base,
      id: '',
      version: 1,
    },
    values,
  );
}
