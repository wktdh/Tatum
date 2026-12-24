// 提示词 Skill：从 skills/<id>/SKILL.md 加载本地 Skill 包（兼容 Agent Skills 的 frontmatter 格式）。
// 这里的 Skill 只提供「提示词写法/风格锁定」能力，不执行 Skill 里的任何脚本。
// 生成图片时由服务端统一把用户描述套进 Skill 的提示词结构，批量/多张共用同一段风格锁定，
// 这样不同图片之间画风更一致；未选择 Skill 时回退到原来的 applyStyle()。

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { STYLES, STYLE_IDS, applyStyle, findStyle } from './styles.mjs';

// 本地 Skill 的展示信息（SKILL.md 里的 name/description 保留原文，这里只补界面用的中文标签与来源）
const SKILL_META = {
  'gpt-images': {
    label: 'GPT Images · 七段式提示词',
    hint: '固定 LIGHT & STYLE 风格块会套用到每次生成；同一组参数批量出图时画风更统一',
    source: 'https://github.com/lukasersil/gpt-images',
    kind: 'seven-block',
  },
};

let skillsDir = '';
const registry = new Map();

function unquote(value) {
  const raw = String(value || '').trim();
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    return raw.slice(1, -1);
  }
  return raw;
}

/** 解析 SKILL.md 顶部的简单 YAML frontmatter（支持单行值与 >- / | 折叠块） */
export function parseFrontmatter(text) {
  if (!text.startsWith('---')) return {};
  const end = text.indexOf('\n---', 3);
  if (end < 0) return {};
  const lines = text.slice(3, end).split(/\r?\n/);
  const out = {};
  let key = null;
  let block = null;
  let blockStyle = '';
  const flush = () => {
    if (!key || block === null) return;
    const joined = blockStyle === '|' ? block.join('\n') : block.join(' ').replace(/\s+/g, ' ').trim();
    out[key] = joined;
    key = null;
    block = null;
    blockStyle = '';
  };
  for (const line of lines) {
    if (key && block !== null) {
      if (/^\s+/.test(line) || !line.trim()) {
        block.push(line.trim());
        continue;
      }
      flush();
    }
    const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
    if (!m) continue;
    const k = m[1];
    const v = m[2].trim();
    if (['>', '>-', '|', '|-', '>+', '|+'].includes(v)) {
      key = k;
      block = [];
      blockStyle = v.startsWith('|') ? '|' : '>';
    } else {
      out[k] = unquote(v);
    }
  }
  flush();
  return out;
}

function listFiles(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('.')) continue;
    const full = path.join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    let info;
    try {
      info = statSync(full);
    } catch {
      continue;
    }
    if (info.isDirectory()) out.push(...listFiles(full, rel));
    else if (info.isFile()) out.push(rel);
  }
  return out;
}

/** 启动时扫描 skills/ 下的 Skill 包；目录不存在时为空列表，不影响生成 */
export function initSkills(root) {
  skillsDir = path.join(root, 'skills');
  registry.clear();
  if (!existsSync(skillsDir)) return;
  for (const entry of readdirSync(skillsDir).sort()) {
    const dir = path.join(skillsDir, entry);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const skillFile = ['SKILL.md', 'skill.md'].map((n) => path.join(dir, n)).find((p) => existsSync(p));
    if (!skillFile) continue;
    const text = readFileSync(skillFile, 'utf8');
    const fm = parseFrontmatter(text);
    const id = String(fm.name || entry).trim().toLowerCase() || entry.toLowerCase();
    const meta = SKILL_META[id] || {};
    // 自定义 Skill：由创作页「存为 Skill」生成，frontmatter 带 custom: true 与整套风格配方
    const custom = fm.custom === 'true' || fm.custom === '1';
    const preset = custom
      ? {
          prompt: String(fm.prompt || ''),
          negativePrompt: String(fm.negative || ''),
          style: STYLE_IDS.includes(fm.style) ? fm.style : 'none',
          stylePrompt: String(fm.style_prompt || ''),
          skillStyle: String(fm.skill_style || ''),
          ratio: String(fm.ratio || ''),
          baseSkill: String(fm.base_skill || '')
            .trim()
            .toLowerCase(),
        }
      : null;
    registry.set(id, {
      id,
      name: String(fm.name || entry).trim(),
      label: meta.label || String(fm.title || fm.name || entry).trim(),
      description: String(fm.description || '').trim(),
      hint:
        meta.hint ||
        (custom ? '自定义 Skill：选中后自动带入保存的描述、风格与负向词；改描述即可复用同一套画风' : ''),
      license: String(fm.license || '').trim(),
      source: meta.source || '',
      kind: custom ? 'custom' : meta.kind || 'plain',
      custom,
      preset,
      dir,
      files: listFiles(dir),
    });
  }
}

/** 供 /api/config 返回给前端：只暴露描述信息，不包含大段正文 */
export function listSkills() {
  return [...registry.values()].map((s) => ({
    id: s.id,
    name: s.name,
    label: s.label,
    description: s.description,
    hint: s.hint,
    license: s.license,
    source: s.source,
    files: s.files,
    ...(s.custom ? { custom: true, preset: s.preset } : {}),
  }));
}

/** 把请求里的 skill 规范化为已加载的 Skill id；无效/未选返回空串 */
export function normalizeSkillId(value) {
  const id = String(value || '')
    .trim()
    .toLowerCase();
  if (!id || id === 'none') return '';
  return registry.has(id) ? id : '';
}

function ratioText(params) {
  if (params.ratio === 'source') return 'match the source image aspect ratio';
  if (params.ratio === 'custom' && params.size?.width && params.size?.height) {
    return `${params.size.width}x${params.size.height}`;
  }
  if (params.ratio && params.ratio !== 'custom') return `${params.ratio} aspect ratio`;
  return '';
}

/** GPT Images 七段式结构：只输出有内容的块；所有图片共用 LIGHT & STYLE 与 AVOID，保证系列风格统一 */
function composeSevenBlock(prompt, params) {
  const lines = [];
  const use = ratioText(params);
  lines.push(`USE: Image generation${use ? `, ${use}` : ''}.`);
  lines.push(`SUBJECT: ${prompt}`);

  const stylePrompt = findStyle(params.style).prompt;
  const styleLock = String(params.skillStyle || '').trim();
  const styleBlock = [stylePrompt, styleLock].filter(Boolean).join('; ');
  if (styleBlock) lines.push(`LIGHT & STYLE: ${styleBlock}`);

  const avoid = [String(params.negativePrompt || '').trim(), 'watermark, third-party logos']
    .filter(Boolean)
    .join(', ');
  if (avoid) lines.push(`AVOID: ${avoid}.`);

  return lines.join('\n').slice(0, 4000);
}

/** 自定义 Skill：沿用七段式结构，但风格块与负向词可由 Skill 自带配方兜底 */
function composeCustomBlock(prompt, params, skill) {
  const preset = skill.preset || {};
  const lines = [];
  const use = ratioText(params);
  lines.push(`USE: Image generation${use ? `, ${use}` : ''}.`);
  lines.push(`SUBJECT: ${prompt}`);

  // 画面风格：优先用请求里的当前风格；保持原样时回落到 Skill 保存的风格
  const currentStyle = findStyle(params.style);
  const stylePrompt = currentStyle.prompt || preset.stylePrompt || '';
  const skillStyle = String(params.skillStyle || '').trim() || preset.skillStyle || '';
  const styleBlock = [stylePrompt, skillStyle].filter(Boolean).join('; ');
  if (styleBlock) lines.push(`LIGHT & STYLE: ${styleBlock}`);

  const rawAvoid = [
    String(params.negativePrompt || '').trim(),
    String(preset.negativePrompt || '').trim(),
    'watermark, third-party logos',
  ]
    .filter(Boolean)
    .join(', ');
  const avoid = [...new Set(rawAvoid.split(',').map((item) => item.trim()).filter(Boolean))].join(', ');
  if (avoid) lines.push(`AVOID: ${avoid}.`);

  return lines.join('\n').slice(0, 4000);
}

// 逐张处理时，每次模型调用只带 1 张参考图；但用户描述往往是按「整套素材」写的
// （例如“现在有3个男人和3个女人头像”“共6张头像”），模型会把这些数量画进同一张图，
// 输出多宫格/角色设定表。这里给单张调用加前后约束，只改这一张、只出一张。
const SINGLE_REF_HEAD =
  '【逐张处理·单张出图】本次调用只提供 1 张参考图，只输出 1 张完整独立的图片：只以这张参考图中的主体为基础，画面构图与主体数量与参考图保持一致，画面中只有这一个人物。';
const SINGLE_REF_TAIL =
  '严格禁止拼图、多宫格、角色设定表、多视角排版，或把多个头像/多个人物并排画在同一张图里；不要因为描述中提到多张图片、多个角色或人物数量就额外添加其他人物。描述里的张数、人数（例如“3男3女”“6张头像”）是在说明整批参考素材，并不属于这一张图的内容，只以本次提供的这 1 张参考图为准。' +
  '描述中明确要求修改的方面（造型、服装、发型、表情、脸型、胡须、配饰等）必须做出清晰可辨的修改，不能照搬参考图对应部分；只有描述明确要求保留的部分才沿用参考图特征。' +
  '当描述要求“更换造型/服装/表情”“重新设计头像”或类似改款时，把这张图当作一个全新角色来设计：重新设计脸型五官、年龄感、发型、胡须、头饰、服装款式与配色、表情，不要保留参考图的同一张脸、同一发型或同一套服饰，也不要把不同图都画成同一种模板长相或模板服装；只有画面风格、人物气质和题材保持一致。';

/** 给「逐张处理 / 每张单独调用一次模型」的提示词补上单张出图约束 */
export function withSingleRefGuard(prompt) {
  const text = String(prompt || '').trim();
  if (!text) return text;
  return `${SINGLE_REF_HEAD}\n${text}\n${SINGLE_REF_TAIL}`;
}

/**
 * 生成时统一的提示词组装入口。
 * - 未选 Skill：保持原有 applyStyle(prompt, style)
 * - 选了 Skill：按 Skill 的结构组织提示词，并把画面风格 + 风格锁定放进固定的 LIGHT & STYLE 块
 * - params.singleRef：逐张 / 批量处理，单次调用只有 1 张参考图，自动加单图约束
 */
export function buildImagePrompt(params = {}) {
  const raw = String(params.prompt || '').trim();
  const prompt = params.singleRef ? withSingleRefGuard(raw) : raw;
  const skillId = normalizeSkillId(params.skill);
  if (!skillId) return applyStyle(prompt, params.style);
  const skill = registry.get(skillId);
  if (skill?.kind === 'seven-block') return composeSevenBlock(prompt, params);
  if (skill?.kind === 'custom') return composeCustomBlock(prompt, params, skill);
  return applyStyle(prompt, params.style);
}

/* ============================================================
   从用户描述/参数生成新 Skill：写入 skills/<id>/SKILL.md 并热重载
   ============================================================ */

function cleanLine(value, max) {
  return String(value ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function styleLabelOf(styleId) {
  return (STYLES.find((s) => s.id === styleId) || STYLES[0]).label;
}

function uniqueSkillId(title, dirRoot) {
  const slug = String(title || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  const base = `custom-${slug || 'style'}`;
  for (let i = 1; i < 1000; i++) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    if (registry.has(candidate)) continue;
    if (dirRoot && existsSync(path.join(dirRoot, candidate))) continue;
    return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/**
 * 把当前描述与参数保存成一个可复用的提示词 Skill。
 * 只写入 Markdown 配方文件（不执行脚本、不调用模型），下次在「提示词 Skill」下拉中直接选择。
 */
export function createSkill(root, input = {}) {
  const dirRoot = skillsDir || path.join(root, 'skills');
  const title = cleanLine(input.name, 40);
  if (!title) throw new Error('请填写 Skill 名称');
  const prompt = String(input.prompt || '').trim().slice(0, 4000);
  if (!prompt) throw new Error('请先填写描述，再存为 Skill');

  const style = STYLE_IDS.includes(input.style) ? input.style : 'none';
  const skillStyle = String(input.skillStyle || '').trim().slice(0, 500);
  const negativePrompt = String(input.negativePrompt || '').trim().slice(0, 1000);
  const ratio = String(input.ratio || '').trim();
  const baseSkillRaw = String(input.baseSkill || '').trim().toLowerCase().slice(0, 64);
  const baseSkill = baseSkillRaw && registry.has(baseSkillRaw) && !registry.get(baseSkillRaw).custom ? baseSkillRaw : '';
  if ([...registry.values()].some((s) => s.label.trim().toLowerCase() === title.toLowerCase())) {
    throw new Error(`已有同名 Skill「${title}」，请换个名字`);
  }

  const styleLabel = styleLabelOf(style);
  const autoDescription = [style !== 'none' ? styleLabel : '', skillStyle, prompt].filter(Boolean).join(' · ');
  const description = cleanLine(input.description, 120) || autoDescription.slice(0, 120);
  const id = uniqueSkillId(title, dirRoot);

  const front = [
    '---',
    `name: ${id}`,
    `title: ${cleanLine(title, 40)}`,
    `description: ${description}`,
    'custom: true',
    `style: ${style}`,
    `ratio: ${ratio === 'custom' || /^\d+:\d+$/.test(ratio) || ratio === 'source' ? ratio : '1:1'}`,
    ...(style === 'none' ? [] : [`style_prompt: ${cleanLine(findStyle(style).prompt, 200)}`]),
    ...(skillStyle ? [`skill_style: ${cleanLine(skillStyle, 500)}`] : []),
    ...(negativePrompt ? [`negative: ${cleanLine(negativePrompt, 1000)}`] : []),
    ...(baseSkill ? [`base_skill: ${baseSkill}`] : []),
    `prompt: ${cleanLine(prompt, 4000)}`,
    `created: ${new Date().toISOString()}`,
    '---',
  ];

  const body = [
    '',
    `# ${title}`,
    '',
    `> ${description}`,
    '',
    '## 使用方式',
    '',
    '在 Tatum 创作页「提示词 Skill」里选择本 Skill：会自动带入保存的描述、画面风格、风格锁定与负向词；修改描述后即可沿用同一套画风。批量处理页的「提示词 Skill」同样可选。',
    '',
    '## 风格配方',
    '',
    `- 画面风格：${styleLabel}`,
    ...(skillStyle ? [`- 风格锁定：${skillStyle}`] : []),
    ...(negativePrompt ? [`- 负向提示词：${negativePrompt}`] : []),
    ...(ratio ? [`- 画幅：${ratio}`] : []),
    ...(baseSkill ? [`- 基于 Skill：${baseSkill}`] : []),
    '',
    '## 描述原文',
    '',
    prompt,
    '',
    '> 由 Tatum 创作页根据用户当前描述与参数生成；仅作为提示词配方读取，不包含也不会执行任何脚本。',
    '',
  ].join('\n');

  const dir = path.join(dirRoot, id);
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, 'SKILL.md'), `${front.join('\n')}\n${body}`, { encoding: 'utf8', flag: 'wx' });
  } catch (err) {
    throw new Error(`写入 Skill 文件失败：${err?.message || err}`);
  }
  initSkills(root);
  const created = listSkills().find((s) => s.id === id);
  if (!created) throw new Error('Skill 已写入，但重新加载失败，请重启本地服务');
  return created;
}

/**
 * 删除一个自定义 Skill：只允许删除 skills/ 下由「存为 Skill」生成（frontmatter custom: true）的目录，
 * 内置 Skill（如 gpt-images）一律拒绝；删除后热重载注册表。
 */
export function deleteSkill(root, value) {
  const id = String(value || '').trim().toLowerCase();
  if (!id) throw new Error('缺少要删除的 Skill 标识');
  const rootDir = path.resolve(skillsDir || path.join(root, 'skills'));
  const skill = registry.get(id);
  if (!skill) throw new Error('Skill 不存在或已被删除');
  if (!skill.custom) throw new Error('内置 Skill 不能删除');
  if (!skill.dir) throw new Error('Skill 目录信息缺失，已拒绝删除');

  const target = path.resolve(skill.dir);
  // 安全校验：目标必须是 skills/ 的直接子目录，禁止越界删除其他路径
  const rel = path.relative(rootDir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel) || rel.includes(path.sep)) {
    throw new Error('Skill 目录不在 skills/ 内，已拒绝删除');
  }
  try {
    rmSync(target, { recursive: true, force: false });
  } catch (err) {
    throw new Error(`删除 Skill 文件失败：${err?.message || err}`);
  }
  initSkills(root);
  return { id, skills: listSkills() };
}
