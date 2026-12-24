import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createTemplate,
  deleteTemplate,
  exportTemplate,
  getTemplate,
  importTemplate,
  initTemplates,
  listTemplates,
  readTemplateAsset,
  resolveTemplate,
  resolveTemplateById,
  saveTemplateAsset,
  updateTemplate,
} from '../lib/templates.mjs';
import { findStyle } from '../lib/styles.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'tatum-templates-test-'));
const templatesRoot = path.join(root, 'templates');
const ALICE = 'user-alice';
const BOB = 'user-bob';

function expectFail(fn, pattern, statusCode) {
  let error = null;
  try {
    fn();
  } catch (err) {
    error = err;
  }
  assert.ok(error, '应当抛出错误');
  if (pattern) assert.match(error.message, pattern);
  if (statusCode !== undefined) assert.equal(error.statusCode, statusCode);
  return error;
}

const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
function tinyJpg(marker = 1) {
  return Buffer.from([0xff, 0xd8, 0xff, 0xe0, marker, 0x02, 0x03]);
}

try {
  await initTemplates(root);
  assert.deepEqual(listTemplates({ userId: ALICE }), []);

  // ---------- 创建与校验 ----------
  const sampleBody = {
    name: '角色卡 · 厚涂头像',
    summary: '按职业与色调生成统一的游戏角色头像',
    category: '角色/头像',
    style: 'oil',
    negativePrompt: '低清晰度, 水印, 色调偏{{tone}}',
    skillStyle: '统一厚涂质感，主色调{{tone}}',
    prompt: [
      'USE: Image generation.',
      'SUBJECT: {{job}}，主色调为{{tone}}。',
      'SCENE: {{scene}}',
      'DETAIL: 是否带水印：{{logo}}',
    ].join('\n'),
    fields: [
      {
        key: 'job',
        label: '职业',
        type: 'select',
        required: true,
        options: ['剑士', '法师', '游侠'],
        default: '剑士',
      },
      { key: 'tone', label: '色调', type: 'text', required: true, default: '金色', placeholder: '如 金色' },
      { key: 'scene', label: '场景', type: 'textarea', default: '', help: '可留空' },
      { key: 'glow', label: '光效强度', type: 'slider', min: 0, max: 1, step: 0.05, default: 0.6 },
      { key: 'logo', label: '加入水印', type: 'toggle', default: false },
    ],
    defaults: { ratio: '1:1', count: 2, quality: 'high', strength: 0.75 },
    tags: ['头像', '游戏', '头像'],
  };

  expectFail(() => createTemplate({ ...sampleBody, name: '' }, ALICE), /请填写模板名称/, 400);
  expectFail(
    () => createTemplate({ ...sampleBody, name: '名'.repeat(41) }, ALICE),
    /名称不能超过 40 个字符/,
    400,
  );
  expectFail(() => createTemplate({ ...sampleBody, style: 'not-a-style' }, ALICE), /未知的画面风格/, 400);
  expectFail(
    () => createTemplate({ ...sampleBody, fields: Array.from({ length: 21 }, (_, i) => ({ key: `f_${i}`, label: `字段${i}` })) }, ALICE),
    /模板字段最多 20 个/,
    400,
  );
  expectFail(
    () => createTemplate({ ...sampleBody, fields: [{ key: 'BadKey', label: '错误' }] }, ALICE),
    /小写字母开头/,
    400,
  );
  expectFail(
    () =>
      createTemplate(
        { ...sampleBody, fields: [{ key: 'same', label: 'A' }, { key: 'same', label: 'B' }] },
        ALICE,
      ),
    /标识「same」重复/,
    400,
  );
  expectFail(
    () => createTemplate({ ...sampleBody, fields: [{ key: 'pick', label: '单选', type: 'select', options: ['只有一个'] }] }, ALICE),
    /2–12 个/,
    400,
  );
  expectFail(
    () =>
      createTemplate(
        { ...sampleBody, fields: [{ key: 'pick', label: '单选', type: 'select', options: ['A', 'B'], default: 'C' }] },
        ALICE,
      ),
    /默认值需在下拉选项内/,
    400,
  );
  expectFail(
    () => createTemplate({ ...sampleBody, fields: [{ key: 'lv', label: '等级', type: 'slider', min: 5, max: 5, step: 1 }] }, ALICE),
    /min < max/,
    400,
  );
  expectFail(
    () => createTemplate({ ...sampleBody, fields: [{ key: 'lv', label: '等级', type: 'slider', min: 0, max: 1, step: 0, default: 0 }] }, ALICE),
    /步长需大于 0/,
    400,
  );
  expectFail(
    () => createTemplate({ ...sampleBody, fields: [{ key: 'lv', label: '等级', type: 'slider', min: 0, max: 1, step: 0.1, default: 2 }] }, ALICE),
    /默认值需在 0–1 之间/,
    400,
  );
  expectFail(
    () => createTemplate({ ...sampleBody, defaults: { ratio: 'abc' } }, ALICE),
    /默认画幅格式不正确/,
    400,
  );
  expectFail(() => createTemplate({ ...sampleBody, defaults: { count: 0 } }, ALICE), /1–10 的整数/, 400);
  expectFail(() => createTemplate({ ...sampleBody, defaults: { count: 1.5 } }, ALICE), /1–10 的整数/, 400);
  expectFail(() => createTemplate({ ...sampleBody, defaults: { quality: 'ultra' } }, ALICE), /图片质量/, 400);
  expectFail(() => createTemplate({ ...sampleBody, defaults: { strength: 1.2 } }, ALICE), /0–1 之间/, 400);
  expectFail(
    () => createTemplate({ ...sampleBody, tags: Array.from({ length: 9 }, (_, i) => `标签${i}`) }, ALICE),
    /标签最多 8 个/,
    400,
  );
  expectFail(() => createTemplate({ ...sampleBody, tags: ['标签'.repeat(9)] }, ALICE), /标签不能超过 16 个字符/, 400);
  expectFail(() => createTemplate(sampleBody, ''), /缺少当前用户身份/, 401);

  const role = createTemplate(sampleBody, ALICE);
  assert.match(role.id, /^custom-/);
  assert.equal(role.builtin, false);
  assert.equal(role.mine, true);
  assert.equal(role.ownerId, undefined);
  assert.equal(role.version, 1);
  assert.equal(role.cover, '');
  assert.deepEqual(role.samples, []);
  assert.deepEqual(role.tags, ['头像', '游戏']);
  assert.ok(role.createdAt > 0 && role.updatedAt > 0);
  const roleFile = path.join(templatesRoot, role.id, 'template.json');
  assert.ok((await stat(roleFile)).isFile());
  const storedJson = JSON.parse(await readFile(roleFile, 'utf8'));
  assert.equal(storedJson.ownerId, ALICE);

  // 重名（不区分大小写）、其他用户可同名但互相不可见
  expectFail(() => createTemplate(sampleBody, ALICE), /已有同名模板/, 409);
  const bobSameName = createTemplate({ ...sampleBody, name: sampleBody.name.toUpperCase() }, BOB);
  assert.notEqual(bobSameName.id, role.id);
  assert.equal(bobSameName.mine, true);
  expectFail(() => getTemplate(role.id, BOB), /不存在或无权访问/, 404);
  expectFail(() => getTemplate(bobSameName.id, ALICE), /不存在或无权访问/, 404);
  assert.equal(listTemplates({ userId: ALICE }).length, 1);
  assert.equal(listTemplates({ userId: BOB }).length, 1);
  assert.equal(listTemplates({ userId: ALICE, all: true }).length, 2);
  assert.equal(listTemplates({ userId: ALICE, q: '游戏' }).length, 1);
  assert.equal(listTemplates({ userId: ALICE, q: '不存在关键词' }).length, 0);
  assert.equal(listTemplates({ userId: ALICE, kind: 'video' }).length, 0);

  // ---------- 默认参数缺省与字段默认 ----------
  const bare = createTemplate({ name: '纯参数模板', style: 'none', defaults: {} }, ALICE);
  assert.deepEqual(bare.defaults, {});
  assert.deepEqual(bare.fields, []);
  assert.equal(bare.category, '通用');

  // ---------- resolveTemplate ----------
  const resolved = resolveTemplate(role, { job: '法师', tone: '紫色', glow: 0.8 });
  const oilPrompt = findStyle('oil').prompt;
  assert.ok(resolved.prompt.includes('SUBJECT: 法师，主色调为紫色。'));
  assert.ok(!resolved.prompt.includes('{{job}}'));
  assert.ok(resolved.prompt.includes(`，${oilPrompt}`));
  assert.ok(resolved.prompt.endsWith('；统一厚涂质感，主色调紫色'));
  assert.ok(resolved.prompt.includes('是否带水印：否'));
  assert.ok(!resolved.prompt.includes('SCENE:'), '可选空字段清理掉多余冒号');
  assert.equal(resolved.negativePrompt, '低清晰度, 水印, 色调偏紫色');
  assert.equal(resolved.skillStyle, '统一厚涂质感，主色调紫色');
  assert.equal(resolved.style, 'oil');
  assert.equal(resolved.templateId, role.id);
  assert.deepEqual(resolved.defaults, { ratio: '1:1', count: 2, quality: 'high', strength: 0.75 });
  assert.deepEqual(resolved.snapshot, {
    id: role.id,
    name: role.name,
    version: 1,
    values: { job: '法师', tone: '紫色', scene: '', glow: 0.8, logo: false },
  });

  // 缺省回退到默认值；未知字段忽略
  const fallback = resolveTemplate(role, { unknownField: 'x', logo: true });
  assert.equal(fallback.snapshot.values.job, '剑士');
  assert.equal(fallback.snapshot.values.tone, '金色');
  assert.equal(fallback.snapshot.values.glow, 0.6);
  assert.equal(fallback.snapshot.values.logo, true);
  assert.ok(fallback.prompt.includes('是否带水印：是'));

  // 必填 / 范围 / 选项校验
  expectFail(() => resolveTemplate(role, { job: '' }), /请选择「职业」/);
  expectFail(() => resolveTemplate(role, { job: '法师', tone: '   ' }), /请填写「色调」/);
  assert.equal(resolveTemplate(role, { job: '法师', tone: '紫色', unknown: 'x', scene: '森林' }).snapshot.values.scene, '森林');
  expectFail(() => resolveTemplate(role, { job: '牧师', tone: '紫色' }), /「职业」的取值不在可选项中/);
  expectFail(() => resolveTemplate(role, { job: '法师', tone: '紫'.repeat(201) }), /「色调」不能超过 200 个字符/);
  expectFail(() => resolveTemplate(role, { job: '法师', tone: '紫色', glow: 1.5 }), /「光效强度」需在 0–1 之间/);
  expectFail(() => resolveTemplate(role, { job: '法师', tone: '紫色', glow: 'abc' }), /「光效强度」需在 0–1 之间/);
  // 数值字符串可接受；toggle 接受常见真值
  const coerced = resolveTemplate(role, { job: '法师', tone: '紫色', glow: '0.25', logo: 'true' });
  assert.equal(coerced.snapshot.values.glow, 0.25);
  assert.equal(coerced.snapshot.values.logo, true);

  // 未知占位符保留原样，便于发现拼写错误
  const typo = createTemplate({ name: '占位符测试', prompt: '主体 {{unknownKey}} 与 {{title}}', fields: [{ key: 'title', label: '标题', default: '默认' }] }, ALICE);
  const typoResolved = resolveTemplate(typo, { title: '测试' });
  assert.equal(typoResolved.prompt, '主体 {{unknownKey}} 与 测试');

  // 空正文 + 仅风格：只输出风格描述
  const styleOnly = createTemplate({ name: '仅风格', style: 'watercolor', prompt: '' }, ALICE);
  assert.equal(resolveTemplate(styleOnly, {}).prompt, findStyle('watercolor').prompt);

  // resolveTemplateById 归属
  assert.equal(resolveTemplateById(role.id, { job: '游侠', tone: '青色' }, ALICE).snapshot.values.job, '游侠');
  expectFail(() => resolveTemplateById(role.id, {}, BOB), /不存在或无权访问/, 404);
  expectFail(() => resolveTemplateById('../role', {}, ALICE), /不存在或无权访问/, 404);

  // ---------- 素材：封面 / 示例图 ----------
  const noAsset = expectFail(() => readTemplateAsset(role.id, 'cover.png', ALICE), /模板图片不存在/, 404);
  assert.equal(noAsset.code, 'NOT_FOUND');
  expectFail(() => saveTemplateAsset(role.id, 'cover', Buffer.from('not-image'), ALICE), /仅支持 PNG、JPEG 或 WebP/);
  expectFail(() => saveTemplateAsset(role.id, 'cover', Buffer.alloc(5 * 1024 * 1024 + 1), ALICE), /不能超过 5 MB/);
  expectFail(() => saveTemplateAsset(role.id, 'banner', tinyPng, ALICE), /仅支持 cover 或 sample-1\.\.4/);
  expectFail(() => saveTemplateAsset(role.id, 'cover', tinyPng, BOB), /不存在或无权访问/, 404);

  const cover1 = saveTemplateAsset(role.id, 'cover', tinyPng, ALICE);
  assert.equal(cover1.file, 'cover.png');
  assert.equal(cover1.template.cover, 'cover.png');
  assert.ok((await stat(path.join(templatesRoot, role.id, 'cover.png'))).isFile());
  const sample1 = saveTemplateAsset(role.id, 'sample-1', tinyPng, ALICE);
  assert.equal(sample1.file, 'samples/1.png');
  assert.deepEqual(sample1.template.samples, ['samples/1.png']);
  // 换成 jpg 后旧 cover.png 被清理
  const cover2 = saveTemplateAsset(role.id, 'cover', tinyJpg(), ALICE);
  assert.equal(cover2.file, 'cover.jpg');
  assert.equal(cover2.template.cover, 'cover.jpg');
  await assert.rejects(stat(path.join(templatesRoot, role.id, 'cover.png')));

  const readCover = readTemplateAsset(role.id, 'cover.jpg', ALICE);
  assert.equal(readCover.mime, 'image/jpeg');
  assert.deepEqual(readCover.buffer, tinyJpg());
  assert.deepEqual(readTemplateAsset(role.id, 'samples/1.png', ALICE).buffer, tinyPng);
  expectFail(() => readTemplateAsset(role.id, 'samples/2.png', ALICE), /模板图片不存在/, 404);
  expectFail(() => readTemplateAsset(role.id, '../template.json', ALICE), /模板图片不存在/, 404);
  expectFail(() => readTemplateAsset(role.id, 'cover.jpg', BOB), /不存在或无权访问/, 404);

  // ---------- 更新与版本 ----------
  expectFail(() => updateTemplate(role.id, { ...sampleBody, name: '新名字' }, BOB), /不存在或无权访问/, 404);
  expectFail(() => updateTemplate(role.id, { ...sampleBody, name: '纯参数模板' }, ALICE), /已有同名模板/, 409);
  const updated = updateTemplate(role.id, { ...sampleBody, name: '角色卡 · 厚涂头像 v2', summary: '新简介' }, ALICE);
  assert.equal(updated.version, 2);
  assert.equal(updated.name, '角色卡 · 厚涂头像 v2');
  assert.equal(updated.summary, '新简介');
  assert.equal(updated.cover, 'cover.jpg', '更新内容不会清空封面');
  assert.deepEqual(updated.samples, ['samples/1.png']);
  assert.equal(updated.createdAt, role.createdAt);
  const updatedSnapshot = resolveTemplateById(role.id, { job: '游侠', tone: '翠绿' }, ALICE).snapshot;
  assert.equal(updatedSnapshot.version, 2);
  assert.equal(updatedSnapshot.name, '角色卡 · 厚涂头像 v2');

  // ---------- 导出 / 导入 ----------
  const exported = exportTemplate(role.id, ALICE);
  assert.equal(exported.schema, 1);
  assert.equal(exported.template.ownerId, undefined);
  assert.equal(exported.template.builtin, undefined);
  assert.ok(exported.assets['cover.jpg']?.data);
  assert.ok(exported.assets['samples/1.png']?.data);
  expectFail(() => exportTemplate(role.id, BOB), /不存在或无权访问/, 404);

  const imported = importTemplate(exported, BOB);
  assert.notEqual(imported.id, role.id);
  assert.equal(imported.name, updated.name, '不同用户可保留原名');
  assert.equal(imported.version, 1);
  assert.equal(imported.builtin, false);
  assert.equal(imported.mine, true);
  assert.equal(imported.cover, 'cover.jpg');
  assert.deepEqual(imported.samples, ['samples/1.png']);
  assert.deepEqual(imported.fields, updated.fields);
  assert.deepEqual(imported.defaults, updated.defaults);
  assert.deepEqual(
    await readFile(path.join(templatesRoot, imported.id, 'cover.jpg')),
    tinyJpg(),
  );
  assert.deepEqual(
    await readFile(path.join(templatesRoot, imported.id, 'samples/1.png')),
    tinyPng,
  );
  assert.equal(resolveTemplateById(imported.id, { job: '剑士', tone: '银色' }, BOB).snapshot.name, updated.name);

  // 同账号重复导入：重名自动追加「副本」，编号不冲突
  const copy = importTemplate(exported, BOB);
  assert.notEqual(copy.id, imported.id);
  assert.match(copy.name, /副本$/);
  // 导入非法数据
  expectFail(() => importTemplate({ template: null }, BOB), /不是有效的模板数据/);
  expectFail(() => importTemplate(exported, ''), /缺少当前用户身份/, 401);

  // ---------- 内置模板：加载、只读 ----------
  const builtinDir = path.join(templatesRoot, 'builtin-demo');
  await mkdir(builtinDir, { recursive: true });
  await writeFile(
    path.join(builtinDir, 'template.json'),
    JSON.stringify({ name: '内置示例', summary: '只读', prompt: '内置 {{opt}}', fields: [{ key: 'opt', label: '选项', default: '值' }], builtin: true, ownerId: 'someone' }),
  );
  // 损坏的模板目录应被跳过
  const brokenDir = path.join(templatesRoot, 'custom-broken');
  await mkdir(brokenDir, { recursive: true });
  await writeFile(path.join(brokenDir, 'template.json'), '{ break');
  await initTemplates(root);

  const builtin = getTemplate('builtin-demo', BOB);
  assert.equal(builtin.builtin, true);
  assert.equal(builtin.mine, false);
  assert.equal(builtin.version, 1);
  const visibleToAlice = listTemplates({ userId: ALICE });
  assert.equal(visibleToAlice[0].id, 'builtin-demo', '内置模板排在列表最前');
  assert.ok(visibleToAlice.some((t) => t.id === role.id));
  assert.ok(!visibleToAlice.some((t) => t.id === imported.id));
  expectFail(() => getTemplate('custom-broken', ALICE), /不存在或无权访问/, 404);
  expectFail(() => updateTemplate('builtin-demo', { name: '改名', prompt: 'x' }, ALICE), /内置模板不能修改/, 403);
  expectFail(() => deleteTemplate('builtin-demo', ALICE), /内置模板不能修改或删除/, 403);
  expectFail(() => saveTemplateAsset('builtin-demo', 'cover', tinyPng, ALICE), /内置模板不能修改或删除/, 403);
  expectFail(() => createTemplate({ name: '内置示例', prompt: '' }, ALICE), /已有同名模板/, 409);
  assert.equal(resolveTemplateById('builtin-demo', { opt: '覆盖' }, BOB).prompt, '内置 覆盖');

  // ---------- 持久化：重新加载后内容一致 ----------
  await initTemplates(root);
  const reloaded = getTemplate(role.id, ALICE);
  assert.equal(reloaded.version, 2);
  assert.equal(reloaded.cover, 'cover.jpg');
  assert.deepEqual(reloaded.fields.length, 5);
  assert.equal(getTemplate(imported.id, BOB).name, updated.name);
  assert.equal(resolveTemplateById(role.id, {}, ALICE).snapshot.values.job, '剑士');

  // ---------- 删除：归属校验与目录清理 ----------
  expectFail(() => deleteTemplate(role.id, BOB), /不存在或无权访问/, 404);
  expectFail(() => deleteTemplate('../templates', ALICE), /不存在或无权访问/, 404);
  const removed = deleteTemplate(role.id, ALICE);
  assert.equal(removed.id, role.id);
  expectFail(() => getTemplate(role.id, ALICE), /不存在或无权访问/, 404);
  await assert.rejects(stat(path.join(templatesRoot, role.id)));
  assert.equal(listTemplates({ userId: ALICE }).some((t) => t.id === role.id), false);

  // 删除后同名可重新创建
  const recreated = createTemplate(sampleBody, ALICE);
  assert.match(recreated.id, /^custom-/);
  assert.equal(recreated.version, 1);

  // ---------- 内置 gpt-images 包装与旧自定义 Skill 迁移（幂等） ----------
  const migrateRoot = await mkdtemp(path.join(os.tmpdir(), 'tatum-templates-test-'));
  try {
    await mkdir(path.join(migrateRoot, 'skills', 'gpt-images'), { recursive: true });
    await writeFile(path.join(migrateRoot, 'skills', 'gpt-images', 'SKILL.md'), '---\nname: gpt-images\n---\n# GPT Images\n');
    const customDir = path.join(migrateRoot, 'skills', 'custom-demo');
    await mkdir(customDir, { recursive: true });
    const skillMd = [
      '---',
      'name: custom-demo',
      'title: 示例迁移 Skill',
      'description: 用于验证 Skill 迁移为模板',
      'custom: true',
      'style: oil',
      'ratio: 3:4',
      'skill_style: 统一质感与光线',
      'negative: 水印, 畸形',
      'prompt: 一只戴帽子的橘猫',
      '---',
      '',
      '# 示例迁移 Skill',
    ].join('\n');
    await writeFile(path.join(customDir, 'SKILL.md'), skillMd, 'utf8');
    const adminId = 'user-admin';
    await mkdir(path.join(migrateRoot, 'data'), { recursive: true });
    await writeFile(
      path.join(migrateRoot, 'data', 'auth.json'),
      JSON.stringify({ users: [{ id: adminId, username: 'admin', role: 'admin' }] }),
      'utf8',
    );

    await initTemplates(migrateRoot);
    const builtinGpt = getTemplate('builtin-gpt-images', 'anyone');
    assert.equal(builtinGpt.builtin, true);
    assert.equal(builtinGpt.name, 'GPT Images · 七段式提示词');
    assert.deepEqual(builtinGpt.fields, []);
    assert.match(builtinGpt.prompt, /SUBJECT: \{\{prompt\}\}/);
    expectFail(() => deleteTemplate('builtin-gpt-images', adminId), /内置模板不能修改或删除/, 403);

    const migrated = listTemplates({ userId: adminId }).find((t) => t.name === '示例迁移 Skill');
    assert.ok(migrated, '旧自定义 Skill 应迁移为模板');
    assert.equal(migrated.builtin, false);
    assert.equal(migrated.mine, true);
    assert.deepEqual(migrated.fields, []);
    assert.equal(migrated.prompt, '一只戴帽子的橘猫');
    assert.equal(migrated.style, 'oil');
    assert.equal(migrated.negativePrompt, '水印, 畸形');
    assert.equal(migrated.skillStyle, '统一质感与光线');
    assert.equal(migrated.defaults.ratio, '3:4');
    assert.equal(migrated.category, '迁移 Skill');
    const marked = await readFile(path.join(customDir, 'SKILL.md'), 'utf8');
    assert.match(marked, new RegExp(`migrated_to: ${migrated.id}`));
    // 原 Skill 其他内容保持不变
    assert.match(marked, /^prompt: 一只戴帽子的橘猫$/m);

    // 再次初始化：不重复创建模板，标记保留
    await initTemplates(migrateRoot);
    const migratedAgain = listTemplates({ userId: adminId }).filter((t) => t.name === '示例迁移 Skill');
    assert.equal(migratedAgain.length, 1);
    assert.equal(migratedAgain[0].id, migrated.id);
    assert.match(await readFile(path.join(customDir, 'SKILL.md'), 'utf8'), /migrated_to: /);
  } finally {
    await rm(migrateRoot, { recursive: true, force: true });
  }

  console.log('模板核心测试通过 ✅');
} finally {
  if (root.startsWith(path.join(os.tmpdir(), 'tatum-templates-test-'))) {
    await rm(root, { recursive: true, force: true });
  }
}
