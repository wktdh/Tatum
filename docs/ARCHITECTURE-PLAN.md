# Tatum 架构评估与演进规划（面向视觉作图系统）

> 状态：规划稿（2026-12-24）。本文回答三个问题：现状是什么、要变成什么、在什么规则下演进。
> 工程事实以根目录 `ARCHITECTURE.md` 为准；本文是演进路线与架构治理约定，落地某一阶段时再同步更新 `ARCHITECTURE.md`。

## 1. 结论摘要

1. **现状**：Tatum 是一个本机优先的模块化单体——单 Node 进程（手写路由）+ Vue 3 多页应用（6 个页面入口）+ 本地 JSON/文件存储 + 浏览器 IndexedDB，能力上已覆盖「创作 → 模板/Skill → 批量 → 素材库 → 图片/视频编辑 → 任务中心 → 对外 v1 API」。
2. **主要矛盾**：能力增长快于结构演进。接入层（`server.mjs`）、创作页状态（`state.js`）、素材库页（`LibraryApp.vue`）已形成三个超 2000 行的热点；前后端各写一份领域规则；任务执行存在四套并行实现；数据层只有读取兜底、没有版本迁移；质量门禁尚未成体系。
3. **目标形态**：保持**本机优先的模块化单体**，不微服务化。通过「接入层模块化 → 领域规则单一事实源 → 存储抽象与迁移 → 统一 Job 模型 → 前端共享基础层」五步，让每个新能力都按固定槽位接入，而不是继续往热点文件里堆。
4. **演进原则**：先边界后拆分、先抽象后迁移；每一步都可独立验收、可回滚；不重写、不改变用户可见行为与既有契约（URL、IndexedDB 库名、v1 API）。

## 2. 现状评估

### 2.1 技术栈与运行形态

| 维度 | 现状 |
| --- | --- |
| 运行 | Node.js 18+（ESM），单进程；生产由 `server.mjs` 托管 `dist/` 与 `/api/*`；开发 `scripts/dev.mjs` 起 Vite 5173 + `node --watch` 5174 |
| 后端 HTTP | 原生 `node:http`，`server.mjs` 内按 `pathname + method` 顺序判断（约 47 处路由分支）；无框架 |
| 前端 | Vue 3 `<script setup>` + Vite 5 多页构建（`index / batch / library / templates / image / video` 六个入口）；无 vue-router、无 Pinia |
| 状态管理 | 创作页为共享 `reactive state`（`public/js/create/state.js`，2835 行）；批量页、素材库页、模板页各自维护状态 |
| 持久化（服务端） | `data/` 下 JSON 元数据 + 文件存储：`auth.json`、`settings.json`、`batch.json`、`api-tokens.json`、`tasks/`（24h）、`api/`（7d）、`library/`、`video/`；写入用 tmp+rename 原子化 |
| 持久化（浏览器） | IndexedDB（库名固定 `vision-studio`）：作品历史 + 按账号隔离的 kv 偏好 |
| 媒体处理 | 服务端 `sharp` + FFmpeg/FFprobe 子进程；图片编辑器为浏览器 Canvas 2D；视频编辑器为 FFmpeg 串行导出队列 |
| 模型接入 | `providers/` 适配器 + `REGISTRY`；当前按 kind 固定：图片 = `openai`，视频 = `ark`；`mock` 仅调试兜底 |
| 安全边界 | 本机接口：回环地址 + `X-Tatum-Local: 1` + Cookie 会话 + 归属校验；`/api/v1`：Bearer Token + scope + 限流 + 幂等键 |
| 质量保障 | `scripts/test-*.mjs` 脚本测试 + `node --check` + `npm run build` + 手工/临时 E2E；无 lint、无类型检查、无 CI |
| 分发 | Node SEA：Windows `build:exe`、macOS `build:dmg` |

### 2.2 现状结构图

```
浏览器（Vue 3 多页：/  /library  /templates  /batch  /image  /video）
   │  同源 /api/*（X-Tatum-Local + Cookie；7 个前端文件各自拼装请求头）
   ▼
server.mjs（2101 行：静态托管 + 约 47 处路由分支 + normalize() + runTask() + 文件夹选择框）
   ├── lib/*.mjs        领域模块：library(993) / batch(1159) / templates(1063) / openapi(851)
   │                    taskstore(455) / skills / inpaint / image-edit / video / settings / auth / apitokens …
   ├── providers/*      openai / ark / mock（按 kind 固定选择）
   └── data/*           JSON 元数据 + 文件（library/ tasks/ api/ video/ …）
   │
   ▼
模型厂商（OpenAI Images 兼容协议 / 火山方舟视频 API）
```

### 2.3 应当保留的优势

- **本机优先**：数据与密钥留在本机，出网只发生在 `providers/`；不依赖云服务即可完整运行。
- **模块契约已经存在**：`lib/` 各模块职责清晰、导出面稳定（如 `library.ingest/getItems/readMedia`、`batch` 注入 `{ getProvider, library }` 而不直读 `data/`）。
- **安全模型明确**：本机守卫、归属校验、v1 的 scope/限流/幂等、路径校验都是显式规则，不是隐式假设。
- **规则可测试**：素材库标签、参数归一化、模板解析、局部重绘、视频导出等都有脚本测试。
- **文档即事实源**：`ARCHITECTURE.md` + `docs/{API,TASKS,TEMPLATES,INPAINT}.md`。

### 2.4 关键问题（按影响排序）

| # | 问题 | 证据 | 对「视觉作图系统」的影响 |
| --- | --- | --- | --- |
| 1 | 接入层集中 | `server.mjs` 2101 行、约 47 处路由分支；配置/保存/批量/生成/模板全部在一个 if 链 | 每加一个接口都要动同一个文件，难以独立测试与评审 |
| 2 | 领域规则前后端双写 | 标签/搜索/参数规则：`lib/library.mjs` ↔ `public/js/library-tags.js`、`library-params.js`；模板字段校验：`lib/templates.mjs` ↔ `public/js/templates/fields.js`，靠「同语义」人工对齐 | 规则一改就要同步两处，长期必然漂移；新参数/新筛选成本高 |
| 3 | 前端无统一外壳 | 6 个 HTML 入口；`api.js`、`auth.js`、`library-api.js`、`saver.js`、`templates/api.js`、`batch/BatchApp.vue`、`batch/BatchImage.vue` 共 7 个文件各自处理 `X-Tatum-Local` 与 401；图标 sprite 在多个 HTML 重复维护；无共享 Modal/Toast/表单基础层 | 新页面/新交互重复造轮子；跨页跳转全量刷新；体验与一致性难保证 |
| 4 | 任务执行四套并行 | 界面任务（内存 Map + `taskstore`）、v1 任务（`openapi` 落盘）、批量队列（`data/batch.json`）、视频导出（`lib/video.mjs` 内存队列）各自实现状态机；均无取消/重试/并发配额的统一抽象 | 无法形成统一的「任务中心 / 队列 / 取消 / 重试」，长任务能力扩展受限 |
| 5 | 数据层缺少迁移与索引 | 结构演进靠读取时兜底（`withDefaults` 等）；素材列表全量读 meta 后在客户端过滤/分面；服务端/模块内 38 处同步文件调用 | 素材上万后列表线性变慢；结构变更没有版本轨迹，回滚困难 |
| 6 | 服务商能力硬编码 | `getImageProvider()` 恒返回 openai、`getVideoProvider()` 恒返回 ark；时长/分辨率/尺寸规则分散在适配器与前端 | 多模型、自动路由/降级、按能力选模型都要改核心代码 |
| 7 | 质量门禁未成体系 | 无 lint / 格式 / 类型检查；测试为分散脚本，无统一 `npm test`；E2E 为临时脚本未入仓 | 热点文件改动回归风险高，重构缺少安全网 |
| 8 | 领域模型分散 | 作品（IndexedDB）、素材条目（`data/library`）、任务（`data/tasks`）、模板/Skill 各自独立，仅靠 `params.taskId` 弱关联 | 难以支撑「血缘追踪、版本对比、项目/画布、批量复用」等系统级能力 |

### 2.5 复杂度分布（热点清单）

| 文件 | 行数 | 备注 |
| --- | ---: | --- |
| `public/styles.css` | 3458 | 单文件全局样式 |
| `public/js/create/state.js` | 2835 | 创作页全部业务逻辑 |
| `public/js/library/LibraryApp.vue` | 2390 | 列表/筛选/预览/编辑/多选全部内聚 |
| `server.mjs` | 2101 | 接入层 + 装配 + 任务执行 |
| `public/js/image-editor/ImageEditorApp.vue` | 1623 | 图片编辑器 |
| `public/js/templates/TemplateForm.vue` | 1297 | 模板表单 |
| `lib/batch.mjs` | 1159 | 批量队列 |
| `lib/templates.mjs` | 1063 | 模板领域 |
| `public/js/templates/TemplatesApp.vue` | 1059 | 模板管理页 |
| `public/js/batch/BatchApp.vue` | 1035 | 批量页 |
| `lib/library.mjs` | 993 | 素材库领域 |
| `lib/openapi.mjs` | 851 | v1 路由与任务落盘 |

> 这些大文件是既有形态，**不要求一次性重排**；规划的作用是让新代码不再进入这些文件，并让其中可独立的部分按阶段迁出。

## 3. 目标定位与架构原则

**定位**：本机优先、可私有化部署的「视觉作图系统」——覆盖输入（提示词 / 模板 / Skill / 参考图 / 已有素材）→ 生成与编辑（图片 / 视频 / 局部重绘 / 批量 / 二次创作）→ 资产化管理（素材库 / 参数 / 血缘 / 模板与 Skill）→ 开放能力（v1 API）。

**架构原则**：

1. **模块化单体**：单进程、单机优先；按领域垂直切片，模块之间通过接口交互，不微服务化。
2. **先边界后拆分**：用「绞杀者」方式把 `server.mjs`、`state.js`、`LibraryApp.vue` 的职责逐块迁出，每步可独立验收。
3. **规则单一事实源**：标签、参数白名单、模板字段、枚举与能力常量只写一份，前后端共享。
4. **契约先行**：接口有 schema 与统一错误码；持久化结构带版本，迁移可追踪。
5. **可验证**：每个改动有对应门禁（lint / 单测 / 集成 / 构建 / E2E 冒烟）。
6. **安全红线不放松**：本机接口守卫、归属校验、密钥不出本机、不接受客户端路径与命令。

## 4. 目标架构

### 4.1 分层与依赖方向

依赖只允许自上而下，同层不跨模块直接调用内部实现：

```
┌─────────────────────────────────────────────────────────────────┐
│ 表现层  public/js/pages + public/js/shared                       │
│   pages：create / library / templates / batch / image / video   │
│   shared：http 客户端 · UI 基础组件 · 设计令牌 · 领域规则(import) │
└──────────────────────────┬──────────────────────────────────────┘
                           │ HTTP/JSON（本机 /api/*；对外 /api/v1）
┌──────────────────────────▼──────────────────────────────────────┐
│ 接入层  server/routes/*（HTTP 适配：解析、守卫、鉴权、错误映射）  │
│   auth · settings · tokens · skills · templates · library        │
│   generation · tasks · batch · video · save · v1(openapi)        │
└──────────────────────────┬──────────────────────────────────────┘
                           │ 调用领域服务（不直接读写 data/ 路径）
┌──────────────────────────▼──────────────────────────────────────┐
│ 领域层  modules/<domain>/{routes, service, repo, schema}         │
│   assets(素材) · prompts(模板/Skill) · generation(任务)          │
│   batch · media-edit(图片/视频编辑) · identity · settings        │
│   external-api(v1)                                               │
└──────────────────────────┬──────────────────────────────────────┘
                           │
┌──────────────────────────▼──────────────────────────────────────┐
│ 基础设施层  infra/*                                              │
│   storage(atomic-json → 可选 SQLite) · blobstore · job-runner    │
│   media-engine(sharp/ffmpeg) · logger · event/audit              │
└──────────────────────────┬──────────────────────────────────────┘
                           ▼
      providers/*（协议适配器 + 能力矩阵）→ 模型厂商
```

**目标目录（渐进迁移，不要求一次到位）**：

```
server.mjs                  启动与装配（目标 < 300 行）
shared/domain/*.js          前后端共享规则（标签/参数/模板字段/枚举等，纯 ESM 零依赖）
server/routes/*.mjs         按域拆分的 HTTP 路由（或 modules/<d>/routes.mjs）
modules/<domain>/            领域服务 + 仓储接口 + 校验
infra/                       atomic-json / job-runner / media / logger
providers/                  协议适配器（保留）+ 能力数据
public/js/shared/           http 客户端 · UI 基础组件 · 设计令牌
public/js/pages（现有页面）  页面与组件，只做展示与调用
```

### 4.2 七项关键设计决策

**A. 接入层：轻量路由表 + 中间件链（替代 if 链）**

- 新增 `server/router.mjs`：基于 method + 路径模式注册 handler，支持中间件（`localGuard` / `auth` / `adminOnly` / `bodyLimit`），统一响应与错误映射；路由按域拆文件，`server.mjs` 只做启动、静态托管与装配。
- 原则：**新接口只进路由模块**，不再往 `server.mjs` 追加 `if`；每个路由文件可单独写 HTTP 集成测试。

**B. 共享领域规则 `shared/domain/`（消除双写）**

- 把现有两端同语义规则收敛为纯 ESM 模块（不依赖 Node 专有 API、不依赖 Vue）：标签清洗/拆分/匹配、生成参数白名单与归一化、模板字段取值与校验、模式/来源/比例/分辨率枚举、能力常量。
- 服务端 `lib/` 与前端页面同时导入同一份，删除 `library-tags.js` / `library-params.js` / `fields.js` 中的重复实现（保留薄封装以稳定调用点）。
- 校验库选择：优先保持零依赖的手写规范化（集中在 shared），是否引入 `zod` 等 schema 依赖单独写 ADR 决策（需评估错误文案、体积、与现有中文错误信息的兼容）。

**C. 数据层：版本化 + 仓储接口 + 按阈值升级存储**

- 统一 `infra/storage/atomic-json.mjs`（tmp + rename、统一编码与错误），迁移所有散落的同步写为异步（请求路径禁止 sync IO，启动/退出除外）。
- 每类持久结构加 `schemaVersion` 与顺序迁移函数；启动时执行迁移并备份旧文件；新增结构变更必须附带迁移测试。
- 仓储接口（`repo`）隔离存储实现：`LibraryRepo`、`TaskRepo`、`BatchRepo`、`TemplateRepo`、`AuthRepo`、`SettingsRepo`；业务层只依赖接口。
- 素材列表改为服务端分页/排序/筛选/分面（接口先兼容返回全量，前端可逐步切换）；JSON 在素材量达到阈值（约 5000 条）或需要事务/复杂查询时，替换为 SQLite 实现（Node 22+ 的 `node:sqlite` 或 `better-sqlite3`，需 ADR），文件仍存磁盘，DB 只存元数据与索引。

**D. 统一 Job 模型与 JobRunner（四套执行收敛为一套）**

- 统一 `Job`：`id / kind / source(ui|api|batch|video) / ownerId / status(queued|running|succeeded|failed|canceled) / stage / progress / input(摘要) / outputs(引用) / error / createdAt / startedAt / finishedAt / parentId / idempotencyKey`。
- `infra/job-runner.mjs`：进程内队列 + 持久化；按 provider/模型设置并发配额；`AbortSignal` 取消；可重试错误指数退避重试；进度事件节流落盘；重启策略按类型区分（远程生成不可续跑 → 标记中断失败；批量/导出可续跑 → 重新入队）。
- 实施顺序：先合并界面任务与 v1 任务（当前两套落盘），再接入批量子项与视频导出；`GET /api/tasks` 统一查询，任务中心改读新接口。
- 适配器契约稳定为 `generate(input, ctx)` + `onProgress` + `signal`，错误归一为 `ProviderError{ code, retryable, message }`。

**E. 服务商能力矩阵（数据化）**

- `providers/` 保留协议适配器（openai 兼容图片 / 方舟视频 / 未来协议）；「模型能力」抽为数据：每个 provider × model 声明 `kinds / ratios / sizes / maxRefImages / supportsMask / seed / duration / resolution / 并发上限`。
- 设置中「按 kind 绑定默认 provider + model」；当前的 `openai` / `ark` 固定值变为默认配置。前端从 `/api/config` 读取能力，不写死模型规则。
- 新增模型 / 服务商时只加数据与适配器，不改业务代码。

**F. 前端：先共享基础层，再评估单页外壳**

- 短期（不重写页面）：
  - `public/js/shared/http.js`：统一 fetch（自动 `X-Tatum-Local`、401 跳登录、错误归一、超时/取消），7 处封装收敛为 1 处；
  - `public/js/shared/ui/`：抽取 Modal / Toast / Confirm / Field / Tabs 等基础组件与 `tokens.css` 设计令牌（替代 `styles.css` 无限扩张，新样式进组件/令牌）；
  - 图标 sprite 改为构建期统一注入或单份共享，不再在多个 HTML 复写。
- 中期（按需）：评估 MPA → SPA 外壳（`vue-router` + 共享 AppShell：顶栏/导航/账号/Toast/主题；编辑器与批量页作为懒加载路由），保持 URL 与 IndexedDB 同源不变。**触发条件**：出现跨页共享状态需求（画布/项目）或页面间跳转体验成为问题时再做。
- 大组件拆分：`LibraryApp.vue` 拆为列表/筛选栏/预览/编辑/多选区 + composables；`state.js` 按域拆为多个 composable/store 后组合导出，对外接口不变。

**G. 质量门禁与架构守护**

- `npm run check` 聚合：`lint`（ESLint 正确性规则，先不强制全量格式化）→ `typecheck`（先对 `shared/`、`lib/` 用 JSDoc + `tsc --checkJs --noEmit`）→ 单测/集成 → `build` → E2E 冒烟。不要求一次全绿才允许运行，但作为合并/交付门禁逐步收紧。
- 测试组织：用 Node 内置 `node:test` 统一现有脚本入口；分层——shared 规则单测、模块 service 单测（临时目录）、HTTP 集成（隔离 `TATUM_ROOT`）、E2E 冒烟入仓（如 Playwright 或现有 CDP 脚本，保留 2–3 条主链路：生成→入库→复用；模板 CRUD；素材库；批量）。
- 文档与 ADR：重大架构决策写 `docs/adr/NNNN-*.md`（背景 / 选项 / 决定 / 后果）；`ARCHITECTURE.md` 持续作为工程事实源。
- 轻量架构守护脚本：检查依赖方向（`server/routes` 不直接写 `data/` 文件、`shared/domain` 不 import `node:*` / `vue`、页面不直连厂商域名）。

## 5. 演进路线

| 阶段 | 目标 | 主要交付 | 验收标准 |
| --- | --- | --- | --- |
| **Phase 0 立规范**（已完成 2026-12-24） | 规则与门禁先行，不改行为 | 本规划文档 + `docs/adr/`（0001、0002）；`CONTRIBUTING.md`；`eslint.config.js` + `npm run lint`；`scripts/check.mjs` 统一 `npm test` / `npm run check`；`.editorconfig`；依赖方向说明 | 语法检查 + ESLint（0 error / 26 历史 warning）+ 9 个稳定测试脚本 + 构建冒烟全部纳入 check 并通过；未改业务代码 |
| **Phase 1 拆接入与共享**（进行中：路由拆分已完成 2026-12-24） | 接入层瘦身 + 前端基础层起步 | `server/router.mjs` + 路由按域拆出；统一错误 envelope；`shared/http.js` + `shared/ui` 起步；sprite 统一 | `server.mjs` < 400 行；路由集成测试全通过；前端 7 处请求封装收敛为 1；`npm run build` 与 E2E 冒烟通过 |
| **Phase 2 规则与数据** | 规则单一事实源 + 数据可迁移 | `shared/domain/` 覆盖标签/参数/模板字段/枚举，删除双写；`atomic-json` 统一 + schemaVersion/迁移；repo 接口；素材服务端分页筛选；异步 IO | 同一份规则单测同时验证前后端；旧 `data/` 自动迁移测试通过；万级素材列表有性能基线 |
| **Phase 3 统一任务** | Job 模型落地 | `JobRunner` + 统一任务接口；界面任务与 v1 任务合并；批量/视频导出接入；取消/重试/配额 | 重启恢复语义矩阵测试；取消/重试 E2E；任务中心改读统一接口 |
| **Phase 4 能力扩展** | 视觉系统能力按槽位接入 | 能力矩阵与多服务商；扩图/放大/抠图/ControlNet 等新能力；画布/项目/血缘（远期）；按需 SQLite 或 SPA 外壳 | 每个新能力以「domain 模块 + provider 能力 + 前端页面/面板」交付，不修改核心路由与 `state.js` 热点 |

> 顺序理由：规则与路由是安全网，先建；数据与任务抽象是后续所有能力的地基；能力扩展放在最后，避免在旧结构上叠加新热点。

**Phase 1 路由拆分落地记录（2026-12-24）**：`server.mjs` 从 2101 行降至约 220 行，只保留初始化、全局门禁（认证 / v1 / 本机校验 / 管理员）、`runAs` 上下文、`/api/*` 404 兜底、静态回退与启动/退出；新增 `server/router.mjs`（method + 路径模式、`:param` 正则约束、`*` 通配、`scope(prefix, { middleware, onError, fallback })`）与 `server/routes/*.mjs` 九个域模块（video / library / config / settings / batch / tokens / skills / templates / tasks），以及 `server/http.mjs`、`server/params.mjs`、`server/generation.mjs`、`server/settings-service.mjs`、`server/folder.mjs`、`server/static.mjs`。保持原有匹配顺序、守卫文案、各域错误处理与错误体（本机接口仍 `{ error: string }`，v1 仍 `{ error: { code, message } }`，统一 envelope 未动）；顺带移除 `server.mjs` 中未使用的 `currentIdentity`/`owns` 导入与死代码 `stopPublicWatch?.()`（原被 try/catch 吞掉的未定义引用）。验证：`npm run check` 全部通过（ESLint 0 error / 23 warnings）；另跑隔离根目录的临时路由冒烟覆盖静态页、全局门禁、config/settings/save-folder/batch/tokens/skills/templates（含图片上传与读取）/video/generate/tasks/未知接口，全部通过；临时脚本已清理。Phase 1 剩余：前端 `shared/http.js` + `shared/ui` 起步、sprite 统一、错误 envelope 统一（如需）。

**Phase 0 落地记录（2026-12-24）**：新增 `eslint.config.js`（ESLint 9 flat config + `eslint-plugin-vue` essential，基础规则；`no-control-regex` 关闭、`no-undef` 暂为 warn）、`.editorconfig`、`scripts/check.mjs`（语法 → ESLint → 稳定测试 → 构建冒烟，支持 `--skip-*` 与 `--verbose`）、`CONTRIBUTING.md`、`docs/adr/README.md` 与 0001/0002 两条 ADR；`package.json` 新增 `lint` / `test` / `check`，新增 devDependencies（eslint、@eslint/js、eslint-plugin-vue、globals）。纳入默认门禁的测试：image-pixels、image-retouch、inpaint、templates、taskstore、taskstore-server、library、library-server、image-reference；`test-video` 与 `test-video-quality` 因未适配管理员初始化/登录 Cookie 暂未纳入，留待后续修复。记录的两处历史遗留 `no-undef`：`server.mjs` 的 `stopPublicWatch?.()`（未声明，当前被 try/catch 吞掉）、`scripts/test-image-reference.mjs` 的 `nativeAppFetch`（声明在 try 块内、finally 不可见，恢复 fetch 逻辑实际未执行）；按要求未改业务代码。

## 6. 开发规范（在规范架构内开发）

### 6.1 新代码落位

| 改动类型 | 落位 | 不允许 |
| --- | --- | --- |
| 新页面 / 页面交互 | `public/js/<page>/`，共性抽到 `public/js/shared/` | 页面里直接写 fetch 与鉴权头 |
| 新本机接口 | `server/routes/<domain>.mjs`（或 `modules/<domain>/routes.mjs`） | 往 `server.mjs` 加 `if (pathname...)` |
| 新业务规则 | `modules/<domain>/service.mjs`；前后端共用规则进 `shared/domain/` | 在组件或路由里复制一份规则 |
| 新持久化结构 | `infra/storage` + `repo` 实现，带 `schemaVersion` 与迁移 | 直接 `writeFileSync(path.join(ROOT,'data',...))` |
| 新模型 / 服务商 | `providers/` 适配器 + 能力数据 + 设置字段 | 在页面或 `normalize()` 里写死模型规则 |
| 新长耗时操作 | 通过 `JobRunner` 提交 `Job`，汇报进度、支持取消 | 在请求处理里 `await` 长任务或自建队列 |
| 新对外接口 | `lib/openapi.mjs`（v1 兼容规则内） | 破坏 v1 既有字段/错误格式 |

### 6.2 依赖方向

- 允许：`pages → shared(http/ui) → routes → service → repo/infra → providers`。
- 禁止：`shared/domain` 依赖 `node:*` 或 `vue`；`routes` 直接读写 `data/` 路径；`providers` 反向依赖业务模块；页面跨模块直接 import 另一模块的内部实现。
- 模块间调用通过显式注入（现有 `initBatch(ROOT, { getProvider, library })` 是范式）。

### 6.3 契约与错误

- 统一错误响应：`{ error: { code, message, details? } }`；本机接口与 v1 采用同一套错误码表（认证、参数、冲突、限流、内部错误）。
- 请求体校验在接入层或 `schema` 完成，业务层不再信任原始输入；校验失败不产生副作用（不落盘）。
- `/api/v1` 只做向后兼容的增量变更；任何破坏性变更开新版本。

### 6.4 数据变更

- 任何持久结构变化：`schemaVersion + 1`、写迁移函数、补迁移测试、启动时自动迁移并保留备份。
- 写入必须原子（tmp + rename）；读旧结构必须先兼容再迁移，不能直接丢弃。
- 请求处理路径禁止同步文件 IO。

### 6.5 测试与文档

- 规则改动补单测；HTTP 改动补集成（隔离 `TATUM_ROOT`）；主链路改动跑 E2E 冒烟；交付前 `npm run check`。
- 结构、契约、技术栈变化同步更新 `ARCHITECTURE.md` 与 README/`docs/API.md`；重大取舍写 ADR。
- 安全红线：本机接口保持回环 + `X-Tatum-Local`；媒体类接口按既有「回环 + 同源」策略；所有读写校验归属；密钥不出本机、不进日志、不进文档。

## 7. 风险与取舍

| 议题 | 建议 | 理由 |
| --- | --- | --- |
| 是否转微服务 / 上云 SaaS | 不做；保持单进程模块化单体 | 本机优先是产品前提；v1 已隔离，未来若要做云端，`modules/` 可整体后移，不提前付代价 |
| 是否一次性重写前端为 SPA + TS | 不一次重写 | 6 个页面已有完整功能与测试；先共享基础层，SPA/TS 按触发条件推进 |
| 是否引入 TypeScript | 分两步：`shared/` + `lib/` 用 JSDoc + `tsc --checkJs`；Vue SFC 保持 JS，远期再评估全量 TS | 用最低成本先拿到类型检查收益，避免一次性改造 2.6 万行 |
| 是否引入 SQLite | 先做 repo 接口与迁移框架，到数据量/并发阈值再替换实现 | 当前 JSON + 原子写可用；接口先行使替换不影响业务层 |
| 是否引入新校验依赖 | 规则先集中到 `shared/domain`；`zod` 等依赖单独立 ADR | 保持后端零框架与中文错误文案兼容 |
| 大文件热点 | 不顺手重排；新代码不进热点，按阶段迁出可独立单元 | 控制回归风险，保持每步可验收 |
| 不可破坏的兼容项 | URL 干净路径、IndexedDB 库名 `vision-studio`、v1 契约、`ARCHITECTURE.md` 记录的安全边界 | 用户数据与外部集成依赖这些约定 |

## 8. 附：视觉作图系统能力地图（供排期参考）

| 能力域 | 已有 | 下一步（架构内接入） | 远期 |
| --- | --- | --- | --- |
| 输入与提示词 | 模板、Prompt Skill、风格预设、参考图/首帧 | 规则进 `shared/domain`；模板版本与迁移 | 提示词/模板市场、评测与推荐 |
| 生成与编辑 | 文生图/图生图/文生视频/图生视频/继续修改/局部重绘/批量 | 统一 Job、取消/重试/并发、多服务商能力矩阵 | 扩图、放大修复、抠图、ControlNet、视频续写 |
| 资产与知识 | 素材库（标签/参数反查/复用）、参数快照、任务历史 | 服务端分页筛选、血缘（任务→素材→编辑） | 项目/画布、版本对比、收藏与分组 |
| 工作流 | 任务中心、批量队列、刷新续看 | 统一任务面板（缩略图/状态筛选/多任务跟踪） | 工作流编排、定时任务 |
| 开放与集成 | `/api/v1`（生成/任务/素材库）、Token/限流/幂等 | OpenAPI 描述、统一错误码 | Webhook、签名回调 |

---

**配套文档**：工程事实见根目录 `ARCHITECTURE.md`；对外接口见 `docs/API.md`；任务存储见 `docs/TASKS.md`；模板见 `docs/TEMPLATES.md`；局部重绘见 `docs/INPAINT.md`。
