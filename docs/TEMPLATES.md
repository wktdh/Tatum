# 作图模板（Template）实现设计

> 目标：把提示词 Skill 升级为可视化、可复用、可分享的「作图模板」，成为视觉作图系统的底座。
> 定位：模板 = 提示词规则 + 参数表单 + 默认生成参数 + 示例图 + 归属/版本；创作页、批量页、图片编辑页共用同一套模板数据与服务端组装逻辑。
> 依赖：现有 `lib/skills.mjs`（提示词 Skill）、`lib/batch.mjs`、`server.mjs` 的 `submitGenerationTask()`、本地账号体系（`lib/identity.mjs`）。

## 1. 目标与边界

### 本期包含

- 模板数据模型与文件存储（内置模板 + 用户自定义模板，按账号隔离归属）；
- 模板 CRUD 接口（本机页面 + 登录校验），支持导入/导出单个模板；
- 服务端统一的模板参数校验与提示词组装 `resolveTemplate()`，生成链路（`/api/generate`、批量任务）直接复用；
- 创作页模板选择 + 动态参数表单 + 结果可复现（历史保存模板快照）；
- 批量页选择模板套用到整个文件夹；
- 管理入口：新建 / 编辑 / 复制 / 删除 / 设为默认 / 导入导出；
- 示例图（封面）上传与展示。

### 本期不做

- 模板市场/在线分享（无公网）；模板导入导出用本地 JSON 文件完成。
- 多步骤工作流编排（模板只作用于单次生成）。
- 视频模板（数据模型预留 `kind`，首期只做图片；视频模板 P1 接入）。
- 编辑页 AI 重绘模板化（P1，直接复用同一模板数据与 `resolveTemplate()`）。

## 2. 概念与数据模型

### 2.1 单张模板（`template.json`）

```jsonc
{
  "schema": 1,
  "id": "custom-role-card-1",           // custom-<slug>-<n> 或 builtin-<slug>
  "name": "角色卡 · 厚涂游戏头像",        // 1–40 字
  "summary": "按职业与色调生成统一的游戏角色头像", // ≤200 字
  "category": "角色/头像",               // 展示分组
  "builtin": false,
  "ownerId": "user-...",                // 内置模板为空，自定义模板等于创建者
  "version": 1,                         // 每次保存 +1，用于历史复现
  "kind": "image",                      // image | video（首期只用 image）
  "cover": "cover.png",                 // 模板目录内文件名或素材库 id（可空）
  "samples": ["samples/1.png"],         // 最多 4 张示例图（可空）
  "style": "厚涂",                       // 画面风格（对应现有 STYLE 列表，可为空）
  "negativePrompt": "低清晰度, 水印",     // 默认负向词
  "skillStyle": "统一厚涂质感，边缘利落",  // 固定风格补充（≤500 字）
  "prompt": "…{{job}}…{{tone}}…",        // 提示词模板，{{字段key}} 占位
  "fields": [                           // 表单字段（≤20 个）
    {
      "key": "job",                     // ^[a-z][a-z0-9_]{1,31}$
      "label": "职业",
      "type": "select",                 // text | textarea | select | slider | toggle
      "required": true,
      "default": "剑士",
      "options": ["剑士", "法师", "游侠"], // select 必填
      "min": 0, "max": 1, "step": 0.05, // slider 专用
      "placeholder": "",
      "help": ""
    }
  ],
  "defaults": {                         // 选中模板时自动带入的生成参数（用户仍可改）
    "ratio": "1:1",
    "count": 2,
    "quality": "high",
    "strength": 0.75
  },
  "tags": ["头像", "游戏"],
  "createdAt": 0,
  "updatedAt": 0
}
```

约定：

- 字段 `key` 仅字母数字下划线、小写开头，不可重复；`{{key}}` 在 `prompt` / `skillStyle` / `negativePrompt` 中替换；
- 模板正文沿用现有 `buildImagePrompt()` 的七段式骨架（USE / SUBJECT / SCENE / LIGHT & STYLE / COMPOSITION / DETAIL / AVOID），`prompt` 即正文；`style`、`skillStyle` 由组装器按现有规则合并，避免模板把风格写两遍；
- `defaults.ratio/count/quality/strength` 为参数默认值，字段 `type: "toggle"` 可另选 `bind`（`param` 作用域）直接映射到 `defaults` 里的枚举值，首期只读默认值不做动态联动；
- 字段类型首期五种：`text`（≤200 字）、`textarea`（≤1000 字）、`select`（选项 2–12）、`slider`（min/max/step）、`toggle`。

### 2.2 与 Skill 的关系

- 模板是 Skill 的超集：Skill 只有提示词文本，模板多了字段、默认参数、示例图和归属；
- `skills/` 目录与 `lib/skills.mjs` 继续保留，作为「纯提示词模式」与兼容入口，不删除；
- 迁移：现有自定义 Skill（`skills/custom-*`、frontmatter `custom: true`）在首次加载模板时转换为模板（`fields: []`、`prompt` 为原正文、`name` 沿用），写入 `templates/`，原 Skill 保留标记 `migratedTo` 避免重复导入；
- 内置：`skills/gpt-images` 包装为内置模板 `builtin-gpt-images`（无字段，保留七段式），后续再逐个补齐带字段的内置模板（角色头像、商品图、海报、插画等）。

### 2.3 目录与存储

```text
templates/
  builtin-gpt-images/
    template.json
    cover.png
  custom-role-card-1/
    template.json
    cover.png
    samples/1.png
```

- 内置模板随程序分发（只读，不可通过接口修改/删除）；
- 自定义模板目录名即 `id`，由服务端按 `custom-<slug>-<n>` 生成，写入前用 `path.relative` 校验路径不越界；
- 模板目录读写沿用 `lib/settings.mjs` 的原子写（tmp + rename）；封面/示例图 ≤5 MB，只接受 PNG/JPEG/WebP；
- 模板列表在内存缓存，写入后热重载；不改 `data/settings.json`。

## 3. 服务端设计

### 3.1 新增 `lib/templates.mjs`

导出：

| 函数 | 职责 |
| --- | --- |
| `initTemplates(root)` | 启动时加载内置模板、扫描 `templates/custom-*`、执行 Skill 迁移 |
| `listTemplates({ userId, kind })` | 返回内置 + 当前用户自建（Admin 可附加 `all: true` 查看全部） |
| `getTemplate(id, userId)` | 读取单个并校验归属；内置对所有人可见 |
| `createTemplate(body, userId)` / `updateTemplate(id, body, userId)` / `deleteTemplate(id, userId)` | 校验、落盘、版本递增 |
| `saveTemplateAsset(id, kind, file, userId)` | 保存封面/示例图，校验大小与类型 |
| `resolveTemplate(template, values)` | 校验字段并组装 `{ prompt, negativePrompt, style, skillStyle, defaults, snapshot }` |
| `exportTemplate(id, userId)` / `importTemplate(json, userId)` | 导出/导入（导入遇到重名追加「副本」或按 `id` 重映射） |

`resolveTemplate()` 规则：

1. 逐字段校验：未知 key 忽略、必填缺失/超长/选项不合法/滑杆越界 → 抛出含字段名的 400 文案；
2. 用值替换 `prompt`/`skillStyle`/`negativePrompt` 中的 `{{key}}`，空值替换为空串并清理多余标点与连续空格；
3. 风格合并沿用 `buildImagePrompt()` 的现有逻辑（`style` + `skillStyle` 固定在同一块），不叠加旧 Skill 的额外模板；
4. 返回 `snapshot: { id, name, version, values }`，随生成参数一起保存，保证历史复现时为当时的模板快照。

### 3.2 接口（本机页面，沿用 `isLocalAppRequest` + 登录校验）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/templates?kind=image` | 列表（内置 + 我的；Admin 可 `all=1`） |
| GET | `/api/templates/:id` | 详情 |
| POST | `/api/templates` | 新建（`name` 必填、不可与内置重名） |
| PUT | `/api/templates/:id` | 整体更新（仅归属者可改） |
| DELETE | `/api/templates/:id` | 删除（内置拒绝；仅归属者） |
| POST | `/api/templates/:id/assets/:slot` | 上传封面（`cover`）或示例图（`sample-1..4`） |
| GET | `/api/templates/:id/asset/:file` | 读取模板图片（校验属于该模板目录） |
| POST | `/api/templates/import` | 导入 JSON |
| GET | `/api/templates/:id/export` | 导出 JSON（含图片 base64 或 zip） |
| POST | `/api/templates/preview` | 组装预览（不生成图片，返回最终提示词） |

- 模板图片读取需登录，按 `ownerId`/内置校验，禁止路径穿越；
- 生成接口扩展：`POST /api/generate` 的 `image2image`/`text2image` 参数允许传 `templateId` + `templateValues`（对象）。`submitGenerationTask()` 在服务端调用 `resolveTemplate()` 得到最终提示词与默认参数（用户显式传入的 `count/ratio/style/negativePrompt` 优先），再走现有链路；
- 请求体里同时存在 `prompt` 与 `templateId` 时：以模板组装结果为主，`prompt` 作为附加修改描述拼在末尾（允许「模板 + 补充一句」用法）；`templateValues` 仅模板模式生效。

### 3.3 批量链路（`lib/batch.mjs`）

- 批量状态新增 `templateId` + `templateValues`；`startBatch()` 校验模板归属并调用 `resolveTemplate()` 得到固定提示词；每张图任务参数记录模板快照；
- 模板模式下批量页的共享描述作为「补充描述」：模板正文含 `{{prompt}}` 时原地替换，否则追加到末尾；正文含 `{{prompt}}` 或正文为空时补充描述必填（与创作页规则一致）；
- 模板与「提示词 Skill」互斥；显式选择非 `none` 的画面风格会覆盖模板风格后重新组装；负向词留空沿用模板解析后的负向词；模板 `defaults.strength/quality` 在未显式传入时生效；
- 草稿保存时尽力重新组装（必填字段未填完时保留草稿、清空组装结果），暂停后修改描述/风格/字段再「继续」会使用最新组装结果；模板被删除时重启降级为纯提示词并保留已组装的最终提示词；
- 批量页未选模板时沿用现有「共享提示词 + 风格」模式，行为不变；
- 模板默认 `ratio: "1:1"` 与批量现有“保持原图尺寸”策略的关系：批量仍固定 `sourceSize`，模板默认画幅不覆盖批量尺寸策略。

### 3.4 安全与限制

- 模板字段数量 ≤20、每个文本值 ≤1000 字、总 JSON ≤64 KB；
- 模板 `prompt` ≤8000 字、`negativePrompt` ≤1000 字、`skillStyle` ≤500 字；
- 不执行模板里的任何脚本或 Markdown 指令，只做纯文本占位替换；
- 自定义模板只对归属者可见/可改，内置模板全局只读。

## 4. 前端设计

### 4.1 新组件（`public/js/templates/`）

| 文件 | 职责 |
| --- | --- |
| `TemplatesApp.vue` + `main.js` + `templates.html` | 模板管理页：列表（内置/我的）、搜索/分组、封面、编辑/删除/复制、导入导出、示例图管理 |
| `TemplateForm.vue` | 新建/编辑弹窗：基本信息、风格与负向词、默认参数、字段编辑器（增删字段、类型切换、选项编辑）、提示词正文（插入 `{{字段}}` 按钮）、实时预览 |
| `TemplateFields.vue` | 通用动态表单：按 `fields` 渲染输入控件，输出 `values`，校验必填与范围（供创作页、批量页、编辑页复用） |

### 4.2 创作页接入

- `ParamPanel.vue` 的「提示词 Skill」升级为「作图模板」选择区：先列模板再保留「不使用模板 / 纯提示词」；
- 选中模板：展示 `summary`、封面缩略图、`TemplateFields` 动态表单；右侧「预览最终提示词」可展开；`defaults` 仅在字段为空/未手动改过时带入，避免覆盖用户已调参数；
- 状态（`public/js/create/state.js`）：`templateId`、`templateName`、`templateVersion`、`templateValues`、`templateSnapshot`；
  - 草稿结构保留 `templateId/templateValues` 字段（兼容旧草稿结构）；当前首页未启用表单草稿自动保存/恢复，刷新后回到默认状态，模板与字段值的恢复走「用同样参数再来一张」（历史 `params.template`）；
  - `resetParams()` 清空模板与字段值；
  - `reuseParams()` 按快照恢复模板与字段值（模板被删除时降级为纯提示词，并提示「模板已删除，已按原提示词恢复」）；
  - 提交时传 `templateId` + `templateValues`，成功后历史 `params.template` 保存快照（不存模板图片）；
- 灯箱/历史详情展示「模板名 v版本 + 字段值」；「继续修改」携带模板快照但不强制重新走模板。

### 4.3 批量页接入

- 批量设置区顶部新增「作图模板」选择区（内置/我的分组、管理模板链接、封面/简介/字段数），选中后渲染 `TemplateFields` 动态字段表单，整批共用同一份组装提示词，主按钮文案切换为「用此模板批量处理」；
- 可选展开「预览最终提示词」：350ms 防抖调用 `/api/templates/preview`，展示组装结果与生效负向词（输入框有值时以输入框为准）；字段必填/范围校验在开始前拦截并 toast 定位字段标签；
- 模板模式下共享提示词框变为「补充描述」（含 `{{prompt}}` 显示「必填 · 填入模板」，否则「可选 · 追加末尾」），负向词留空提示模板默认负向词，风格选择提示「选择其他风格会覆盖模板自带风格」，改写幅度在未手动拖动过时带入模板 `defaults.strength`；模板与 `style/skill/skillStyle` 的关系：选模板时隐藏 Skill 区并把显式风格重置为「无」，清空模板时恢复 Skill 区；
- `form.templateId/templateValues` 随 `POST /api/batch/options`（600ms 防抖）写入 `data/batch.json`，刷新/重启后由 `/api/batch` 状态恢复模板选择与字段值；运行中锁定模板选择与动态字段（`fieldset disabled`）。

### 4.4 编辑页（P1，预留）

- AI 重绘面板可选择一个「精修模板」：字段值拼进修改描述，其余走 `resolveTemplate()`，复用同一组件与接口；本期只预留数据结构，不接界面。

### 4.5 导航入口

- 顶栏或设置侧加入「模板」入口（`/templates`），与「素材库」「批量处理」同级；创作页选择区提供「管理模板」链接。

## 5. 数据流

```text
模板管理页 ──CRUD──▶ /api/templates ──▶ templates/*/template.json
创作页/批量页 ──选择模板 + 填写字段──▶ state.templateId/templateValues
  ── POST /api/generate { templateId, templateValues, ...覆盖参数 }
  ── submitGenerationTask() ──▶ resolveTemplate() ──▶ prompt/negative/style
  ──▶ 现有 provider 生成链路 ──▶ items；历史 params.template = snapshot
```

## 6. 兼容与迁移

- 旧接口字段不变；未传 `templateId` 的请求完全走原有逻辑；
- 旧自定义 Skill 自动迁移为模板（字段为空）；`skills/` 读取逻辑保留，避免破坏现有草稿与批量状态；
- IndexedDB 只新增字段，不升库版本、不清旧数据；旧历史无 `params.template` 视为纯提示词；
- 模板删除不影响已生成历史（历史存的是快照与最终提示词）。

## 7. 测试计划

1. **Node 单测 `scripts/test-templates.mjs`**：`resolveTemplate()` 的占位替换、必填/越界/未知字段、风格合并、快照生成；CRUD 的归属/重名/路径校验；Skill 迁移幂等性。
2. **接口回归**：未登录 401、跨用户不可见/不可改、内置只读、导入导出往返一致、模板图片不可越权读取。
3. **Mock 全链路**：创建模板 → 创作页选模板填字段 → 提交 → 上游收到的提示词包含字段值 → 历史记录 `params.template` 完整 → 复用参数恢复模板。
4. **批量**：模板 + 文件夹跑通，每张图使用同一组装提示词，重启后状态仍在。
5. **浏览器 E2E**（隔离 `TATUM_ROOT` + 假上游 + 无头 Chrome）：模板管理 CRUD、创作页动态表单渲染与提交、历史快照、导入导出。
6. **兼容**：旧草稿、旧历史、旧自定义 Skill、现有批量（无模板）均不回归。

## 8. 实施顺序

1. `lib/templates.mjs` 数据模型、读写、`resolveTemplate()` + 单测（不依赖前端）；
2. `server.mjs` 模板路由与 `/api/generate` 接入，Skill 迁移；接口层验证；
3. 模板管理页（列表 + 编辑弹窗 + 导入导出 + 封面）；
4. 创作页接入（选择、动态表单、历史复用、最终提示词预览）；
5. 批量页接入与状态持久化；
6. 文档（`ARCHITECTURE.md`、`README.md`）与端到端验证。

## 9. 待确认事项

- 默认内置模板清单：先只把 `gpt-images` 包装为内置模板，还是首期补齐 3–5 个带字段的示例模板（角色头像 / 商品图 / 插画 / 海报）？
- 模板图片是存模板目录（本设计）还是引用素材库条目（可复用素材库标签/清理，但删除素材会破坏模板封面）？
- 用户显式传入的参数与模板 `defaults` 冲突时：本设计为「显式优先」，是否需要「切换模板时强制套用默认值」的开关？
- 模板是否允许「纯参数模板」（无提示词字段，只预设风格/画幅/数量）？当前设计允许（`fields` 可为空）。

## 10. 实现状态

- 已确认决策（2026-12-23，按推荐默认）：首期内置模板只包装 `gpt-images` 一个（`builtin-gpt-images`）；封面/示例图存模板目录（`cover.*`、`samples/<n>.*`）；请求显式参数优先于模板 `defaults`；允许 `fields` 为空的纯参数模板。
- 第 1 步已完成：新增 `lib/templates.mjs`（`TEMPLATE_SCHEMA=1`、`TEMPLATE_FIELD_TYPES`、`TEMPLATE_LIMITS`，`initTemplates` / `listTemplates` / `getTemplate` / `createTemplate` / `updateTemplate` / `deleteTemplate` / `resolveTemplate` / `resolveTemplateById` / `saveTemplateAsset` / `readTemplateAsset` / `exportTemplate` / `importTemplate`），与单测 `scripts/test-templates.mjs`（`npm run test:templates` 通过）。
  - 存储：`templates/<id>/template.json`（tmp+rename 原子写），`builtin-*` 只读共享、`custom-*` 按 `ownerId` 隔离，其他用户访问按 404 不泄露存在性；模板 JSON ≤64KB，封面/示例图 ≤5MB 且校验 PNG/JPEG/WebP 魔数。
  - `resolveTemplate()`：字段类型校验（text/textarea/select/slider/toggle）、必填/选项/范围/长度错误定位到中文字段名，未知字段忽略，未知占位符保留；`{{key}}` 替换覆盖 `prompt` / `skillStyle` / `negativePrompt`，空值做标点与多余冒号清理；`toggle` 替换为「是/否」；画面风格与 `skillStyle` 合并进 `prompt`（`，风格`、`；风格锁定`），返回 `style` 供记录但生成时勿重复 `applyStyle`；返回 `snapshot: { id, name, version, values }`。
  - 导入：重名自动追加「副本」，编号重新生成，图片 base64 落地并清理缺失/非法素材登记；导出含模板内容与 `assets`，不含归属/内置标记。
  - `defaults` 只保存显式提供的键（未提供的键不落盘），生成链路合并时自行回退默认值。
- 第 2 步已完成（2026-12-23）：
  - `server.mjs` 启动顺序改为 `initSettings → initSkills → createAuth → initTemplates → initBatch`；模板接口：`GET/POST /api/templates`、`GET/PUT/DELETE /api/templates/:id`、`POST /api/templates/:id/assets/:slot`、`GET/HEAD /api/templates/:id/asset/:file`、`GET /api/templates/:id/export`、`POST /api/templates/import`、`POST /api/templates/preview`（支持已保存 `templateId` 或未保存 `template` 草稿）。JSON/写入接口要求本机回环 + `X-Tatum-Local: 1` + 登录；素材读取仿素材库媒体，仅要求本机回环 + 登录 Cookie + 非同站（`<img>` 可直接引用），归属隔离按 404 不泄露存在性；`/api/config` 增加 `templates`（当前用户可见列表）。
  - 生成接入：`normalize()` 新增 `templateId` / `templateValues` / `quality`（`quality` 单次请求可覆盖全局图片质量，OpenAI 适配器优先使用请求值）。`/api/generate` 记录原始请求中显式传入的字段后交给 `submitGenerationTask()`；模板模式下按 `getTemplate()` + `resolveTemplate()` 组装，显式 `count/ratio/strength/quality/negativePrompt` 优先于模板 `defaults`，显式非 `none` 的 `style` 会替换模板风格后重新组装；请求里的 `prompt` 拼接在组装结果末尾（模板正文含 `{{prompt}}` 时改为原地替换，用于内置七段式模板；空块标签/多余空行会被清理）；最终 `params.prompt` 保存组装结果并设 `style:'none'`、`skill:''`，`params.template` 保存 `snapshot`，`params.templateValues` 保存解析后的字段值。视频任务与局部重绘暂不支持 `templateId`；`/api/v1` 的 `buildParams()` 显式拒绝 `templateId/templateValues`。
  - 内置与迁移：`initTemplates(root)` 在存在 `skills/gpt-images` 但缺少 `templates/builtin-gpt-images` 时自动生成内置模板（`fields: []`，提示词为 `USE / SUBJECT: {{prompt}} / LIGHT & STYLE / AVOID` 七段式骨架）；旧 `skills/custom-*`（frontmatter `custom: true`）迁移为无字段模板（保留 `title`、`description`、`prompt`、`style`、`skill_style`、`negative`、`ratio`），归属取 `data/auth.json` 中首位管理员（无则 `local-legacy`），并在原 `SKILL.md` frontmatter 写入 `migrated_to: <模板id>`，重复启动幂等；同名不同正文时追加「（来自 Skill）」后缀。`lib/skills.mjs` 导出 `parseFrontmatter` 供迁移复用。
  - 批量接入（`lib/batch.mjs`）：状态新增 `templateId / templateValues / templateSnapshot / resolvedPrompt / resolvedNegativePrompt / templateQuality` 并随 `data/batch.json` 持久化（`batchSummary` 下发）；`setBatchOptions()` 可存模板草稿并校验归属，`startBatch()` 校验并组装固定提示词（不再要求共享 `prompt`，模板 `defaults.strength/quality` 在未显式传入时生效），`processItem()` 模板模式直接使用 `resolvedPrompt/resolvedNegativePrompt` 并给每张结果记录 `template` 快照，`resumeBatch()` 允许仅靠已保存的模板解析结果继续。
  - 验证：`scripts/test-templates.mjs` 增加内置包装与旧 Skill 迁移（含幂等与 `migrated_to` 标记）断言，`npm run test:templates` 通过；隔离 `TATUM_ROOT` + 假 OpenAI 上游接口测试覆盖鉴权、CRUD/归属/版本、素材上传读取与越权、导出导入往返、模板生成默认值/显式优先级/字段错误/跨用户/视频拒绝、`{{prompt}}` 替换、批量模板执行与 `batch.json` 快照持久化，全部通过。
- 第 3 步已完成（2026-12-23）：模板管理页 `/templates`（`public/templates.html`、`public/js/templates/main.js`、`TemplatesApp.vue`、`TemplateForm.vue`、`api.js`）。
  - `TemplatesApp.vue`：顶栏与 `Templates` 标题、说明与操作区（新建 / 导入 / 刷新）；全部 / 内置 / 我的三个分组与数量、按名称/简介/分类/风格/标签的客户端搜索；模板卡片展示封面（回退示例图 1，加载失败继续回退或占位图）、内置/我的标记、版本 `vN`、简介、分类/风格/字段数、标签与示例图数量；我的模板可编辑/复制/导出/删除，内置模板只读查看/复制/导出；复制通过服务端导出→导入保留封面/示例图并自动按重名规则追加「副本」；导出下载 `tatum-template-<id>.json`（含 base64 图片、无归属信息）；导入读取本地 JSON 并校验 `template` 字段，调用 `POST /api/templates/import` 后刷新列表；删除使用确认弹窗并提示不影响已有作品；关键操作成功/失败均在页面顶部绿色/红色提示条显示，卡片操作互斥防重入。
  - `TemplateForm.vue`：新建/编辑/只读查看共用弹窗（960px 宽、可滚动），字段区用 `<fieldset :disabled="readonly">` 统一锁定内置模板交互；基本信息（名称/分类/简介/风格/标签）、封面与 4 张示例图（PNG/JPEG/WebP ≤5MB；已有模板选择后立即上传并以 `updatedAt` 刷新图片地址，新模板先本地 objectURL 预览、创建成功后按顺序上传）、提示词正文（`{{字段标识}}` 占位插入按钮）、风格锁定、负向词、动态字段编辑器（增删最多 20 个；text / textarea / select / slider / toggle 类型切换时初始化对应默认值与校验，select 选项编辑同步校准默认值）、默认生成参数（画幅/数量/质量/改写幅度）、防抖 450ms 调用 `POST /api/templates/preview` 的实时组装预览（展示字段取值、最终提示词、负向词或组装错误）；保存前做客户端字段校验，提交失败在弹窗底部显示服务端中文错误；Esc/遮罩/关闭按钮可关闭（保存中禁止关闭），卸载时清理预览定时器与未上传预览 objectURL。
  - `api.js`：`fetchTemplates` / `fetchTemplate` / `createTemplate` / `updateTemplate` / `deleteTemplate` / `uploadTemplateAsset` / `exportTemplate` / `importTemplate` / `previewTemplate` / `templateAssetUrl`，均携带 `X-Tatum-Local: 1`，401 时调用 `markLoggedOut()`。
  - 路由与入口：`vite.config.js` 和 `server.mjs` 增加 `/templates → templates.html`、`/templates.html|/templates/ → /templates`，Vite 多页入口新增 `templates`；创作页、素材库、批量页顶栏新增「作图模板」链接到 `/templates`。
  - 验证：`npm run build` 通过；隔离 `TATUM_ROOT` + 无头 Chrome CDP 端到端验证通过：内置模板展示、新建含两字段/封面/实时预览的模板、封面落盘并展示、编辑回填与版本升到 v2、内置只读查看（全部控件禁用且无保存按钮）、复制内置模板生成「副本」、导出 JSON 实际下载且含封面 base64、导入重名生成「头像模板 E2E 副本」并落盘封面、关键词搜索与分组筛选、删除确认及目录移除、`/`、`/library`、`/batch` 顶栏入口存在；全程无页面异常或 `console.error`。
- 第 4 步已完成（2026-12-23）：创作页接入模板（`public/js/create/state.js`、`components/ParamPanel.vue`、`components/LightboxModal.vue`、`public/js/templates/TemplateFields.vue`、`public/js/templates/fields.js`）。
  - `TemplateFields.vue` + `fields.js`：通用动态字段表单（text / textarea / select / slider / toggle），`v-model:values` 输出字段值，`defaultTemplateValues` 生成默认值、`normalizeTemplateValues` 合并历史/回填值、`validateTemplateFields` 做必填/选项/范围/长度校验（中文错误定位到字段标签），`templateHasPromptSlot` / `templateNeedsPrompt` 判断 `{{prompt}}` 占位与主描述是否必填。
  - `state.js`：新增 `templates / templateId / templateName / templateVersion / templateValues / templateSnapshot / templatePreview`；`activeTemplate()`、`templateActive()`（视频模式下不启用）；`onTemplateChange()` 切换模板并把尚未手动改过的 `defaults.ratio / count / strength` 带入（用 `templateTouched` 记录用户是否手动改过画幅/数量/强度/负向词；逐张处理时不覆盖画幅）；`onTemplateValues()` 归一并同步快照；`toggleTemplatePreview()` / `scheduleTemplatePreview()` / `refreshTemplatePreview()` 以 350ms 防抖调用 `POST /api/templates/preview`（带 `style` 显式覆盖与 `prompt` 补充描述），展开即可看到组装后的最终提示词与负向词；`buildParams()` 仅图片模式附带 `templateId + templateValues` 并清空 `skill/skillStyle`；`validate()` 先校验模板字段，主描述仅在含 `{{prompt}}` 或模板正文为空时必填；`loadConfig()` 校验模板仍可见，失效时清空并提示；草稿结构新增 `templateId/templateValues`（旧草稿兼容）；`resetParams()` 清空模板与预览；`reuseParams()` 按快照恢复模板与字段值（描述恢复为当时的 `extraPrompt`），模板已删除时降级为纯提示词并按历史最终提示词恢复并提示「模板已删除，已按原提示词恢复」。
  - `ParamPanel.vue`：新增「作图模板」选择区（内置 / 我的分组，首项「不使用模板 / 纯提示词」，附「管理模板」入口），展示封面、简介、分类/模板风格/字段数，渲染 `TemplateFields`，提供可折叠的「预览最终提示词」；主描述在模板模式下显示写入占位或追加末尾的说明并按需标记必填/可选；负向词留空时提示模板默认负向词；选模板时隐藏「提示词 Skill」区（切回后恢复），显式选择画面风格会覆盖模板风格；数量与改写幅度变化会标记已手动改动。
  - 历史与灯箱：`/api/task/:id` 新增 `resolved` 字段（最终提示词、负向词、画幅/数量/强度/质量、`template` 快照、`templateValues`，不含参考图大字段）；`generate()` 用其补全写入历史的参数，`item.prompt` 为组装后的最终提示词，`params.template` 为 `{ id, name, version, values, extraPrompt }`，`params.style` 保留用户显式风格；`LightboxModal.vue` 新增「作图模板」信息块，展示模板名、版本与各字段取值（优先使用当前模板的字段标签）；`/api/templates/preview` 支持可选 `style` 覆盖与 `prompt` 合入（与生成链路共用 `applyTemplateExtraPrompt()`）。
  - 验证：`npm run build`、`npm run test:templates`、`npm run test:inpaint` 通过；隔离 `TATUM_ROOT`（junction 到 `dist/`）+ 假 OpenAI 上游 + 无头 Chrome CDP 端到端验证通过：选模板、默认画幅/数量/强度带入、动态字段渲染与修改、实时预览（含风格覆盖与 `{{prompt}}` 替换）、两次上游请求均带组装后的最终提示词与质量、灯箱模板名/版本/字段值、复用参数完整回填、重置参数清空模板并恢复 Skill 区、模板删除后历史回填降级为最终提示词并提示；全程无页面异常或 `console.error`。
- 第 5 步已完成（2026-12-23）：批量页接入模板（`public/js/batch/BatchApp.vue`、`lib/batch.mjs`、`lib/templates.mjs`、`server.mjs`）。
  - 服务端：`applyTemplateExtraPrompt()` 移入 `lib/templates.mjs` 导出，`server.mjs` 与 `lib/batch.mjs` 共用；`lib/batch.mjs` 新增 `resolveBatchTemplate()` / `clearResolvedTemplate()` / `refreshResolvedTemplate()`：`startBatch()` 解析模板并组装最终提示词（显式非 `none` 风格覆盖模板风格、共享描述按 `{{prompt}}` 替换或追加、含 `{{prompt}}` 或正文为空时补充描述必填、模板默认 `strength/quality` 生效），`state.prompt` 在模板模式下保存补充描述；`setBatchOptions()` 草稿阶段尽力组装（字段未填完不报错、清空组装结果；模板不可见则清空选择；暂停后改参数会刷新组装结果供「继续」使用）；`initBatch()` 启动时发现模板已删除则降级为纯提示词并保留最终提示词。
  - 批量页 `BatchApp.vue`：顶部「作图模板」选择（分组、封面/简介/标签、管理模板链接）与 `TemplateFields` 动态表单（运行中 `fieldset disabled` 锁定）；选中模板隐藏提示词 Skill、显式风格回到「无」、未手动改过改写幅度时带入 `defaults.strength`；共享描述框变为「补充描述」（必填/追加说明与占位随模板切换），负向词留空提示模板默认负向词，风格提示可覆盖模板风格；可折叠「预览最终提示词」（350ms 防抖，带显式风格与补充描述）；`collectOptions()` 附带 `templateId/templateValues` 随 600ms 防抖保存；刷新后从 `/api/batch` 状态恢复模板选择与字段值；开始前用 `validateTemplateFields` / `templateNeedsPrompt` 校验；主按钮文案切换为「用此模板批量处理」。
  - 验证：`node --check`、`npm run build`、`npm run test:templates` 通过；`lib/batch.mjs` 隔离集成测试覆盖草稿组装/必填错误/`{{prompt}}` 替换/显式风格覆盖/默认 strength+quality/每张 `template` 快照/纯提示词回归/删除模板后重启降级；隔离 `TATUM_ROOT` + 假 OpenAI 上游 + 无头 Chrome CDP 端到端验证通过：模板展示与默认值（强度 0.75、风格回「无」、Skill 区隐藏）→ 必填字段拦截 toast → 字段修改与预览（替换占位、模板负向词）→ 草稿落盘并在刷新后恢复模板与字段 → 开始批量完成 2 张、上游收到的提示词含组装内容/模板风格/负向词/`quality=high`、输出文件写入且 `batch.json` 记录模板快照、页面显示「全部完成」→ 全程无 console 错误与异常；临时脚本与目录已清理，本机 5173 服务已重启并运行最新构建。
- 第 6 步已完成（2026-12-23）：文档校对与全链路回归。
  - 文档：`README.md`、`ARCHITECTURE.md`、`docs/TEMPLATES.md` 中模板相关说明与实际行为核对一致；同时纠正「创作页表单草稿自动保存/恢复」的过期描述（代码中 `scheduleDraftSave()/saveDraft()` 为空实现、启动时清理旧 `form-draft`，创作页刷新回到默认参数；模板字段恢复走历史复用，批量模板草稿存 `data/batch.json`）。
  - 回归：`npm run test:templates`、`npm run test:inpaint` 通过；隔离 `TATUM_ROOT` + 假 OpenAI 上游 + 无头 Chrome CDP 全链路 13 项检查通过——模板管理页（新模板+内置模板展示）、创作页（选模板、动态字段、Skill 隐藏、实时预览、生成时上游收到占位替换/1536×1024/quality=high、灯箱模板快照）、创作页刷新默认状态、批量模板链路 API（组装提示词、模板默认强度 0.75/质量 high、试跑 1 张、输出文件与 `batch.json` 模板快照）、批量页纯提示词 UI 回归（2 张全部完成）、素材库入库与页面展示、图片编辑页局部重绘（蒙版涂抹 → 变体 → 应用到画布 → 撤销/重做，上游收到 edits 请求）；全程无 `console.error` 与页面未捕获异常。
