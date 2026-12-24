# Tatum 架构与开发约定

> 本文是项目的工程事实来源：技术栈、目录职责、模块契约、常见改动步骤与已知限制。
> 改代码前先看这里；改了架构或约定，同步更新本文。

## 1. 定位与技术栈

Tatum 是一个**本机运行的本地网页应用**：一个 Node 进程同时提供静态页面与接口，浏览器只和本机通信，由 Node 再转发给模型厂商。

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 运行时 | Node.js 18+（ESM） | 用到内置 `fetch`、`FormData`、`crypto.randomUUID` |
| 后端 HTTP | 原生 `http` 模块 + 轻量自研路由 | `server/router.mjs`（方法 + 路径模式、作用域中间件/回退/错误处理）+ `server/routes/*.mjs` 按域注册；全局门禁与启动在 `server.mjs`；**无 Express** |
| 第三方依赖 | 后端 `sharp`、`ffmpeg-static`、`@ffprobe-installer/ffprobe`；前端 `vue` + 构建期 `vite`、`@vitejs/plugin-vue` | sharp 处理图片；FFmpeg/FFprobe 作为独立进程执行本机视频编辑与探测；安装时下载平台二进制 |
| 前端框架 | **Vue 3**（`<script setup>` 单文件组件） | 创作页（`public/js/create/`）、批量处理页（`public/js/batch/`）与模板管理页（`public/js/templates/`）均已迁移 |
| 前端构建 | **Vite 5**，root = `public/`，多页入口 `index.html` + `batch.html` + `video.html` + `image.html` + `library.html` + `templates.html` | 产物 `dist/`（已 gitignore），由 `server.mjs` 托管 |
| 本地存储（浏览器） | IndexedDB | 作品记录 + 偏好键值（`public/js/store.js`） |
| 本地存储（服务端） | JSON 文件 | `data/auth.json`（账号与会话）、`data/auth-setup-code.txt`（首次初始化码）、`data/settings.json`（界面保存的配置）、`data/batch.json`（批量队列状态）、`data/tasks/`（界面生成任务索引与结果，保留 24 小时）、`data/library/`（素材文件、元数据与缩略图） |
| 配置来源 | `.env` 兜底，`data/settings.json` 优先 | 见 §4.2 |
| 模型接入 | `providers/` 适配器 | 图片使用 OpenAI Images API 兼容适配器，视频使用方舟视频 API 兼容适配器；模型 ID 由用户填写且无应用默认值 |
| 提示词 Skill | `skills/<id>/SKILL.md` + `lib/skills.mjs` | 只读取 Markdown 作为提示词方法（不执行脚本）；`buildImagePrompt()` 统一组装最终提示词；支持从创作页描述/参数生成 `skills/custom-*/SKILL.md` |
| 作图模板 | `templates/<id>/template.json` + `lib/templates.mjs` | 带字段表单、默认参数、封面/示例图与版本的 Skill 超集；`resolveTemplate()` 在服务端校验字段、替换 `{{key}}`/`{{prompt}}` 并合并风格；`builtin-*` 只读共享、`custom-*` 按 `ownerId` 隔离；启动时自动包装 `builtin-gpt-images` 并把旧 `skills/custom-*` 迁移为无字段模板（写 `migrated_to` 幂等） |
| 系统集成 | 本地服务调系统文件夹选择框 | Windows 下由 PowerShell + WinForms 完成 |
| 图标 | Phosphor Icons v2.1.1（MIT）内联 SVG sprite | `scripts/sync-icons.mjs` 生成，勿手改 |
| 测试 / 质量门禁 | 脚本测试 + ESLint + `scripts/check.mjs` | `npm run check` = 语法检查 → ESLint（flat config，`eslint.config.js`）→ 稳定测试集（`test:image-pixels/retouch`、`test:inpaint`、`test:templates`、`test:taskstore*`、`test:library*`、`test-image-reference`）→ `npm run build` 冒烟；`npm test` 跳过构建；单独脚本：`test:video`、`test:video-quality`、`test:image`、`test:inpaint`、`test:templates`、`test:tasks`、`test:library`；规范见 `CONTRIBUTING.md`、`docs/adr/`、`docs/ARCHITECTURE-PLAN.md` |
| 桌面打包 | Windows Node SEA（`npm run build:exe`）；macOS Node SEA + SwiftUI 启动器（`npm run build:dmg`，macOS runner） | Windows 产物 `release/Tatum/`；macOS 产物 Apple Silicon / Intel DMG。macOS 启动器把可更新页面、默认 Skill 与用户数据分别保存在 `~/Library/Application Support/Tatum`，运行时使用应用包内对应架构的 Node 与 sharp |

**关于依赖边界**：后端 HTTP 与任务调度使用 Node 内置模块，图片处理依赖 sharp，视频处理依赖平台 FFmpeg/FFprobe 二进制，不向客户端暴露任意命令或本机文件路径。前端需要 `npm install` 与构建步骤，`dist/` 是运行产物。

## 2. 目录结构

```
tatum/
├── server.mjs              HTTP 入口（约 220 行）：初始化运行环境、装配路由模块、全局门禁（认证/v1/本机校验/管理员）、静态托管回退、启动与优雅退出
├── server/                服务端装配层（Phase 1 拆分产物，路由实现统一在此）
│   ├── router.mjs          轻量路由器：method + path 模式（`:param`/正则约束/`*`）、scope(prefix, { middleware, onError, fallback })、按注册顺序匹配
│   ├── http.mjs            HTTP 基础：上限常量、json/readBody/readBuffer、isLoopbackRequest/isLocalAppRequest/isUserAppRequest、requireUser/requireAdmin/requireLocal、sanitizeFilename
│   ├── params.mjs          生成参数归一化 normalize()、模板字段清洗/explicitTemplateFields、视频时长与分辨率能力读取
│   ├── generation.mjs      生成任务服务 createGenerationService(tasks)：runImages/runInpaintImages/runTask/submitGenerationTask，任务终态经 taskstore/openapi 落盘
│   ├── settings-service.mjs 设置快照 settingsPayload() 与写入校验 persistSettings()
│   ├── folder.mjs          保存文件夹与系统选择框（PICKER_SCRIPT、选择进程互斥、save-folder 信息、handleSaveFile 流式写盘）
│   ├── static.mjs          createStaticHandler(DIST_DIR)：dist 托管、干净地址 301、未构建 503 提示页
│   └── routes/             按域路由模块（registerXxxRoutes(router, deps)）：video / library / config / settings / batch / tokens / skills / templates / tasks
├── vite.config.js          Vite 配置：root=public，多页入口，/api 代理到 API 端口（默认 5174）
├── package.json            scripts：start / dev / build / icons；依赖 vue + vite + @vitejs/plugin-vue
├── .env                    运行时配置（已 gitignore；模板见 .env.example）
├── docs/API.md             对外开放 API（v1）文档、错误码与调用示例
├── docs/adr/               架构决策记录（0001 本机优先模块化单体、0002 分层与依赖方向）
├── docs/ARCHITECTURE-PLAN.md 架构评估与分阶段演进规划（Phase 0–4）
├── CONTRIBUTING.md         开发规范：命令、改动落位、契约、测试要求、技术债
├── eslint.config.js        ESLint 9 扁平配置（Phase 0 基础规则，0 error / 历史告警为 warn）
├── data/                   运行期数据（整个目录 gitignore）
│   ├── auth.json            本地账号、角色与 HttpOnly 会话
│   ├── auth-setup-code.txt  首次启动创建管理员所需的初始化码
│   ├── settings.json       界面保存的模型/密钥/保存位置（优先级高于 .env）
│   ├── batch.json          批量队列状态（断点续跑）
│   ├── api-tokens.json     对外 API Token（SHA-256 哈希、前缀、scopes；不存明文）
│   ├── api/                对外 API 任务：tasks.json（元数据）+ results/<taskId>/<index>.<ext>（保留 7 天）
│   ├── tasks/              界面生成任务：index.json（元数据索引，不含 base64）+ results/<taskId>/<index>.json（完整结果项，保留 24 小时）
│   └── library/            素材库：files/<uuid>、meta/<uuid>.json、thumbs/<uuid>.webp|jpg
├── dist/                   前端构建产物（vite build 生成，已 gitignore）
├── lib/
│   ├── env.mjs             极简 .env 解析与加载
│   ├── settings.mjs        配置读写：settings.json 优先、.env 兜底、密钥打码
│   ├── batch.mjs           批量队列：文件夹扫描 / 素材库输入解析、并发工作池、重试、暂停/继续、断点续跑，结果写文件夹或素材库
│   ├── library.mjs         素材库：图片/视频校验（sharp / ffprobe）、存储、缩略图、重命名、删除、ZIP 打包、Range 流式读取
│   ├── apitokens.mjs       对外 API Token：生成 / 列表 / 撤销 / 校验（timingSafeEqual、SHA-256 哈希落盘、lastUsedAt 节流）
│   ├── openapi.mjs         /api/v1 路由：Bearer 鉴权与 scope、限流、幂等键、任务落盘与重启恢复、结果 Range/HEAD、素材库 v1
│   ├── taskstore.mjs       界面生成任务持久化：data/tasks 索引原子写、结果项文件、重启恢复（进行中→中断失败）、24 小时过期清理、resolvedFromParams
│   ├── styles.mjs          风格预设 STYLES
│   ├── skills.mjs          提示词 Skill：扫描 skills/、解析 frontmatter、buildImagePrompt 组装
│   ├── templates.mjs       作图模板：模型校验/CRUD/归属隔离/素材读写/导入导出、resolveTemplate 组装、内置包装与旧 Skill 迁移
│   ├── media.mjs           比例→像素表、dataURL 工具、纯 JS 读取图片尺寸、OpenAI 档位就近匹配
├── skills/
│   └── gpt-images/         内置提示词 Skill（MIT，来源 github.com/lukasersil/gpt-images）：SKILL.md + references/*.md
├── templates/              作图模板目录（运行时自动生成/保留，勿手动清空）：builtin-* 内置只读、custom-* 用户模板（含封面/示例图）
├── providers/
│   ├── index.mjs           注册表 REGISTRY、兼容协议适配器选择、getImageProvider/getVideoProvider
│   ├── openai.mjs          图片：/images/generations 与 /images/edits
│   ├── ark.mjs             火山方舟：Seedream 出图 / Seedance 视频（提交 + 轮询），时长范围校验
│   └── mock.mjs            模拟模式：本地生成 SVG，仅当显式配置时兜底
├── public/                 前端源码目录（同时是 Vite root）
│   ├── index.html          创作页 + 内联图标 sprite + `#app` 挂载点
│   ├── batch.html          批量处理页：自带图标 sprite + `#app` 挂载点
│   ├── library.html        素材库管理页：自带图标 sprite + `#app` 挂载点
│   ├── templates.html      作图模板管理页：自带图标 sprite + `#app` 挂载点
│   ├── image.html / video.html  图片编辑器 / 视频编辑器入口
│   ├── styles.css          创作页、批量页及全站基础样式
│   ├── common.css          跨页面公共外壳样式：导航链接、品牌链接与编辑入口按钮
│   ├── tatum-logo.png      品牌图标（Vite 按资源引用打包）
│   └── js/
│       ├── create/
│       │   ├── main.js      创作页入口：先 await initCreateState() 再 mount('#app')
│       │   ├── state.js     创作页共享响应式 state 与全部业务逻辑（草稿、配置、生成、继续修改、灯箱、历史、设置）
│       │   ├── CreateApp.vue 根组件：顶栏、左右栏容器、全局快捷键与 body 滚动锁
│       │   └── components/  ParamPanel / ResultArea / ResultCard / MediaView / HistoryRail /
│       │                    LightboxModal / TaskCenterModal / RefineModal / SettingsModal / ToastBar
│       ├── batch/
│       │   ├── main.js      批量页入口：createApp(BatchApp).mount('#app')
│       │   └── BatchApp.vue 批量页单文件组件（全部批量页逻辑与模板）
│       ├── library/
│       │   ├── main.js      素材库页入口
│       │   ├── LibraryApp.vue 素材库页：图片/视频分类、上传占位骨架、搜索与标签筛选、生成参数筛选与分面、预览（含参数详情与复用入口）、编辑名称/标签与清除参数、删除、多选与批量操作（加标签/加前缀/ZIP/删除）
│       │   └── TagEditor.vue 标签编辑器：胶囊 + 回车/逗号添加 + 已有标签候选 + 超长/超数量校验（编辑与批量加标签弹窗复用）
│       ├── templates/
│       │   ├── main.js      模板管理页入口（mountAuthenticated）
│       │   ├── TemplatesApp.vue 模板管理页：分组/搜索/卡片、复制（导出→导入）、导出 JSON、导入校验、删除确认
│       │   ├── TemplateForm.vue 新建/编辑/只读弹窗：基本信息、封面与示例图上传、动态字段编辑、默认参数、防抖实时组装预览
│       │   ├── TemplateFields.vue 通用动态字段表单（text/textarea/select/slider/toggle），供创作页与批量页复用
│       │   ├── fields.js    模板字段默认值、取值归一化与必填/范围校验（与服务端 resolveTemplate 规则一致）
│       │   └── api.js       模板接口封装：CRUD、素材上传、导入导出、预览、素材 URL（带 X-Tatum-Local / 401 登出）
│       ├── shared/LibraryPicker.vue  共享选择弹窗（按 kind=image|video 过滤，多选/单选、标签筛选与标签搜索、全选当前、清空已选，供创作页与编辑器复用）
│       ├── library-api.js  素材库客户端：带进度上传（XHR，可附带生成参数 PATCH）、列表（kind/q/tag/mode/style/template/hasParams）、单条读取、更新（名称/标签/生成参数）、删除、ZIP 链接、读取为 File、格式化工具
│       ├── library-tags.js 素材库标签与搜索规则（清洗、拆分、合并去重、上限校验、名称/标签/#前缀/参数文本匹配与参数筛选；与 lib/library.mjs 同语义）
│       ├── library-params.js 素材生成参数规则：由作品/局部重绘构造 meta.params 快照（不存参考图/首帧图/蒙版）、模式与来源徽标、提示词摘要、客户端参数分面
│       ├── image-editor/   图片编辑器（Canvas 2D）
│       ├── video/          视频编辑器（FFmpeg 本地导出）
│       ├── api.js          任务创建/轮询、配置/设置接口封装（创作页用）
│       ├── store.js        IndexedDB 封装（作品 + kv 偏好）
│       ├── saver.js       作品保存位置与写盘
│       └── ui.js           通用工具：toast（旧版兼容保留）、时间、文件名、复制、下载
└── scripts/
    ├── dev.mjs             开发启动器：同时拉起 Vite(5173) 与 node --watch server.mjs(5174)
    └── sync-icons.mjs      图标映射表 + 从 Phosphor 拉取生成 sprite
```

## 3. 运行时视图

### 3.1 进程模型

- **生产模式**（`npm run build` → `npm start`）：单个 Node 进程监听 `PORT`（默认 5173），托管 `dist/` 静态构建产物并提供 `/api/*`。`dist/` 缺失时页面返回 503 提示页并给出构建命令。
- **开发模式**（`npm run dev` → `scripts/dev.mjs`）：两个进程——
  - Vite dev server 监听 5173（`TATUM_WEB_PORT` 可覆盖），提供页面与 HMR，`/api/*` 代理到 `127.0.0.1:5174`；
  - `node --watch server.mjs` 监听 5174（由 `TATUM_API_PORT` 传给 Vite 配置），只承担 API；改 `server.mjs`、`server/`、`lib/`、`providers/` 自动重启。
  - 浏览器始终访问 `http://localhost:5173`，页面里的接口仍写相对路径 `/api/...`，源端口不变（IndexedDB 数据不丢）。
- 前端页面：`/`（创作页，`public/index.html` 挂载 Vue 根组件 `public/js/create/CreateApp.vue`）、`/batch`（批量页，Vue 3 单文件组件 `public/js/batch/BatchApp.vue`）、`/templates`（模板管理页，`public/js/templates/TemplatesApp.vue`；干净地址由服务端与 Vite 中间件把 `/batch`、`/templates` 等映射到对应 `.html`，`.html` 及带尾斜杠地址 301 到干净地址）。Vite 以 `public/` 为 root，`index.html`、`batch.html`、`video.html`、`image.html`、`library.html`、`templates.html` 作为多页入口一起构建到 `dist/`；独立页面（如 `library.html`、`templates.html`）自带所需 Phosphor 图标 sprite，新增页面图标需同步其内联 sprite 与 `vite.config.js` / `server.mjs` 的页面映射。
- 热更新由 Vite HMR 承担；后端重启由 `node --watch` 承担。旧的 SSE 热更新（`/api/dev/events`、`public/js/hmr.js`）已移除，服务端不再监听 `public/` 文件变化。
- 生成任务的进行中状态保存在内存 `tasks` Map（60 分钟后清理以释放内存）；界面任务（`source:'ui'`）另由 `lib/taskstore.mjs` 持久化到 `data/tasks/`：创建 / 开始 / 终态时写入元数据索引，成功任务的结果项写到 `data/tasks/results/<taskId>/<index>.json`，索引本身不含 dataURL；结果保留 24 小时后自动清理。服务重启后 `initTaskStore()` 把上次遗留的 `queued/running` 标记为 `failed`（错误说明「服务重启，任务已中断，请重新提交」），已完成 / 已失败记录与结果文件仍可通过 `/api/task/:id` 查询，`GET /api/tasks` 可列出当前账号最近任务摘要；对外 API 任务仍由 `lib/openapi.mjs` 落盘到 `data/api/`（保留 7 天）；批量进度落盘 `data/batch.json` 可续跑。
- 创作页任务中心（`state.taskCenter` + `TaskCenterModal.vue`）：顶栏历史图标按钮打开「最近任务」面板（`GET /api/tasks?limit=30`，展示类型/状态/时间/提示词摘要/进度/错误，打开且存在进行中任务或活跃跟踪时每 2 秒静默刷新）；已完成任务可「载入画布」（`loadTaskResults()` 经 `GET /api/task/:id` 取回完整结果，按 `resolved` 重建参数写入画布与 IndexedDB 历史），进行中任务可「继续查看」（`followTask()` 接着轮询）。作品与历史记录带 `taskId` / `taskIndex`：`saveRecord()` 写入 `record.taskId` 与 `record.taskIndex`，`loadRail()` 汇总为 `state.taskCenter.imported`，`taskHistoryIndices()` 查同一任务已保存的序号集合，历史已有该任务结果时只进画布不重复保存（部分缺失只补写缺失序号）。发起任务后把 `{ id, kind, createdAt }` 存入 IndexedDB `kv` 偏好 `active-task`（`db.setPref`，按账号隔离），终态清理；`initCreateState()` 在 `loadRail()` 后**不 await** 调用 `initTaskCenter()`：读取偏好并查 `/api/task/:id`，进行中则重建占位卡并继续轮询、已完成则直接载入画布（均按 `taskId` 去重）、失败/404 则清理偏好并提示（服务重启导致的中断同样走此路径）。

### 3.2 生成任务链路

```
浏览器 createTask(kind, params)            public/js/api.js
  → POST /api/generate                     server/routes/tasks.mjs 校验 + server/params.mjs normalize()
  → 写入内存 tasks Map，返回 202 { taskId }；界面任务同时 recordTask() 落盘 data/tasks
  → runTask(task, provider) 异步执行
       provider.images(params, onProgress) 或 provider.video(params, onProgress)
       onProgress(stage, pct) 更新 task 并驱动界面占位卡（进度不逐次写盘）
  → 浏览器 pollTask 轮询 GET /api/task/:id 直到 status 为完成/失败
  → 终态：界面任务 completeTask() 写结果文件并立即写索引；对外 API 任务 finalizeTask() 写 data/api
  → 刷新续看：前端创建任务后把 taskId 写 IndexedDB kv 偏好 active-task；刷新后 initTaskCenter() 查 /api/task/:id，
    进行中则恢复占位卡并继续 pollTask（完成后写画布与历史，按 taskId 去重），已完成则直接载入，失败/404 清理偏好
  → 重启后：内存无记录时 GET /api/task/:id 回退 data/tasks（结果文件读回为 dataUrl）；遗留 queued/running 在启动时标为 failed
```

- `kind`：`text2image` | `image2image` | `text2video` | `image2video`。
- 作图模板：`POST /api/generate` 的参数可带 `templateId + templateValues`（仅图片任务，视频与局部重绘暂不支持）。`submitGenerationTask()` 用 `getTemplate()` + `resolveTemplate()` 校验并组装最终提示词，`defaults` 只补未显式传入的 `count/ratio/strength/quality/negativePrompt`（显式非 `none` 的 `style` 会覆盖模板风格后重新组装），请求里原有 `prompt` 经 `applyTemplateExtraPrompt()` 合入（模板正文含 `{{prompt}}` 时原地替换，否则追加末尾）；最终参数设 `style:'none'`、`skill:''`，并记录 `params.template` 快照与解析后的 `templateValues`。`GET /api/task/:id` 返回 `resolved`（最终提示词、负向词、画幅/数量/强度/质量、`template` 快照与 `templateValues`，不含参考图）。`/api/templates/preview` 支持可选 `style`（覆盖模板风格）与 `prompt`（合入最终提示词）。`/api/config` 下发 `templates`，模板 CRUD/素材/导入导出/预览接口位于 `/api/templates*`（本机回环 + 登录 + `X-Tatum-Local`；素材读取仿素材库媒体允许 `<img>` 直连）。对外 `/api/v1` 拒绝 `templateId/templateValues`。
- 创作页模板接入（`public/js/create/`）：`ParamPanel.vue` 顶部为「作图模板」选择区（`不使用模板 / 纯提示词`、内置/我的分组、管理模板链接、封面/简介/字段数），选中后渲染 `public/js/templates/TemplateFields.vue`（由 `fields.js` 提供默认值、归一化与校验）并可展开「预览最终提示词」；模板与「提示词 Skill」互斥，显式选择的画面风格覆盖模板风格。`state.js` 维护 `templates / templateId / templateName / templateVersion / templateValues / templateSnapshot / templatePreview`，选中模板时仅对未手动改过的项带入 `defaults`（`templateTouched`），`buildParams()` 仅图片模式附带 `templateId + templateValues`；`reuseParams()` 按 `params.template` 恢复模板与字段（缺失时降级为历史最终提示词），`resetParams()` 清空模板；历史 `params.template` 含 `extraPrompt`，灯箱 `LightboxModal.vue` 展示模板名、版本与字段取值。模板列表与预览接口来自 `/api/config` 与 `/api/templates/preview`。
- 模板管理页 `/templates`（`TemplatesApp.vue` + `TemplateForm.vue` + `api.js`）：卡片列表按账号展示「内置 / 我的」模板与封面（无封面或加载失败回退示例图/占位图），支持搜索与分组；新建/编辑弹窗内可编辑基本信息、动态字段（5 种控件）、默认生成参数，上传封面与 4 张示例图（已有模板选中文件即上传，新模板创建成功后上传），并以 450ms 防抖调用 `/api/templates/preview` 实时展示组装结果；内置模板以只读模式查看；复制通过导出→导入保留图片并按服务端重名规则生成「副本」；导出下载 JSON；删除需确认且仅限本人模板。创作页/素材库/批量页顶栏均有 `/templates` 入口。
- 服务商按 kind 选择：视频类（`text2video` / `image2video`）取 `getVideoProvider()`（固定 ark），其余取 `getImageProvider()`（固定 openai）。
- `text2video` 只接收文本描述，服务端不透传 `firstFrame`（即使请求携带也忽略）；`image2video` 才透传首帧图。
- 任务记录 1 小时后惰性清理。

### 3.3 批量处理链路

```
/batch (BatchApp.vue) → POST /api/batch/source        切换输入来源 folder | library（清空队列，保留选择）
                          → POST /api/batch/library-input  设置素材库输入 ID 列表（GET 读取当前选择，供选择器预选）
                          → POST /api/batch/pick / input-dir  选输入/输出文件夹（自动把对应位置切回 folder）
                          → POST /api/batch/out-mode   切换输出位置 folder | library
                          → POST /api/batch/start      读取 /api/batch/options 同款参数 + 并发数
lib/batch.mjs：文件夹输入递归扫描输入目录；素材库输入按 ID 经 library.getItems() 取元数据 → 并发工作池（2–10，默认 6）
  → provider.images(params, onProgress) 逐张生成
  → 输出到文件夹（默认 输入/tatum-batch-out）或 library.ingest(buffer, name, mime) 存入素材库
  → 进度与失败记录落 data/batch.json，页面每 1–3 秒轮询 GET /api/batch
```

批量状态新增 `inSource`（`folder` | `library`）、`outMode`（`folder` | `library`）、`libIds`（素材库输入 ID 列表）；每条队列记录带 `libId`（素材库输入）与 `outTarget`（`folder` | `library`，输出到文件夹、素材库分别用 `out` 存相对路径、素材 ID）。`effectiveOutDir()` 只在文件夹输入时回落到「输入/tatum-batch-out」，素材库输入必须显式选择输出文件夹。素材库输入按素材 ID 匹配已有记录（改名沿用原记录），文件夹输入仍按相对路径匹配。切换输入来源/重新选素材库输入走 `clearQueue()`；切换输出位置保留已完成记录，新结果按当时 `outMode` 写入。

批量模板字段：`templateId`、`templateValues`、`templateSnapshot`、`resolvedPrompt`、`resolvedNegativePrompt`、`templateQuality` 随状态持久化；`resolveBatchTemplate()` 统一解析模板并组装整批共用提示词（显式非 `none` 风格覆盖模板风格；共享描述在正文含 `{{prompt}}` 时原地替换、否则追加末尾，含 `{{prompt}}` 或正文为空时必填，复用 `lib/templates.mjs` 导出的 `applyTemplateExtraPrompt()`）。`setBatchOptions()` 草稿阶段尽力组装（字段未填完不报错、清空组装结果；模板不可见则清空选择；暂停后改参数会刷新结果），`startBatch()` 严格校验并组装（模板模式下 `state.prompt` 保存补充描述，每张文件记录 `template` 快照，模板默认 `strength/quality` 在未显式传入时生效），`processItem()` 模板模式直接用解析后的提示词与负向词并应用模板默认质量，`resumeBatch()` 可在仅存模板解析结果时继续；`initBatch()` 发现模板已被删除时降级为纯提示词并保留最终提示词。未选模板时仍走原有共享提示词 + 风格/Skill 链路。

批量页组件直接内置了带 `X-Tatum-Local` 头的 `api()` 封装与 3.2 秒提示条逻辑（Vue 侧未复用 `ui.js` / 独立 api 模块），状态用 `ref` / `reactive` / `computed` 表达，轮询定时器在 `onBeforeUnmount` 清理。

“最近完成”以缩略图网格展示最近 20 条结果，点击打开原图与结果对比弹窗。`BatchImage.vue` 带 `X-Tatum-Local` 头请求 `GET /api/batch/image?rel=输入相对路径&kind=input|output&v=updatedAt`，默认返回最长边 320px 的 WebP 缩略图，`full=1` 返回原始图片。文件夹来源仍校验实际路径范围；素材库输入走 `library.readMedia(libId)`，素材库输出优先 `library.readThumb(out)`、回退整图缩略，均返回同样的 `{ buffer, mime }`，前端无需区分。图片 Blob URL 在更换或卸载时回收。队列项的 `outDir` 记录结果实际保存目录，旧记录从任务输出目录补齐，以支持更换输出文件夹后预览之前的结果。

批量页参数（作图模板选择 + `TemplateFields` 动态字段 + 最终提示词预览、补充描述/提示词、负向词、风格、提示词 Skill / 风格锁定、改写幅度、并发数）与创作页是两套独立表单，但经由同一服务商、`normalize` 逻辑与 `buildImagePrompt()` 提示词组装。选模板时隐藏 Skill 区、显式风格回到「无」、未手动改过的改写幅度带入 `defaults.strength`，主按钮显示「用此模板批量处理」；`collectOptions()` 附带 `templateId/templateValues` 随 600ms 防抖保存，刷新后由 `/api/batch` 状态恢复模板与字段值；运行中模板选择与动态字段锁定。素材库输入复用 `LibraryPicker.vue`（`kind="image"`、`initial` 传入已选 ID 用于预选）。

### 3.4 素材库（图片 / 视频分类）

```
/library (LibraryApp.vue) → POST /api/library/items（原始字节流 + X-Tatum-Filename / X-Tatum-Filetype）
  lib/library.mjs：按扩展名/MIME 预判类别 → 流式落盘 data/library/files/<uuid>
    → sharp 校验图片 / ffprobe 校验视频 → 生成缩略图（图片 webp / 视频 ffmpeg 截帧 jpg）
    → 写 meta/<uuid>.json（kind: image | video、尺寸、时长、大小、tags 初始为空数组、params 默认 null）→ 201 返回 item
GET /api/library/items?kind=&q=&tag=&mode=&style=&template=&hasParams=1 → { items, stats, tags, paramFacets }
  q：空格分隔多个词需全部命中，每词匹配名称、标签或参数文本（提示词/最终提示词/负向词/模板名/模板字段值，忽略大小写），`#xxx` 只匹配标签；
  tag/mode/style/template/hasParams：精确筛选（template 为模板 id，hasParams=1 仅带参数），可与 q 叠加；
  tags 与 paramFacets 按当前 kind 汇总、不受筛选影响；paramFacets = { withParams, modes[{value,count}], styles[...]（不含 none）, templates[{id,name,count}] }
GET /api/library/items/<id> → { item }（含 params，不存在 404）
PATCH /api/library/items/<id> { name?, tags?, params? } 编辑名称、标签与生成参数（至少一项；tags 完整标签数组；params 对象更新，null/空对象清除）；DELETE 同步清理文件/元数据/缩略图
GET /api/library/items/<id>/media?download=1（支持 Range）；GET .../thumb
GET /api/library/archive?ids=a,b,c → application/zip（Store 无压缩流式打包，同名追加 -2，上限 500 个 / 4 GB）
创作页结果卡片 / 灯箱、图片编辑器 → uploadLibraryFile(File, onProgress?, params?) 复用 POST /api/library/items 存入素材库，成功后立即 PATCH 写入生成参数
批量处理输出到素材库 → library.ingest(buffer, name, mime, { params: libraryParamsFor(...) }) 一步写入参数；图片编辑器局部重绘变体附带 source:'inpaint' 参数
```

`lib/library.mjs` 除 HTTP 用的 `upload/list/update/remove/archive/media/thumb` 外，还导出供批处理调用的内部接口：`ingest(buffer, name, mime)`（与 upload 共用 `finalizeItem`：sharp 校验、缩略图、写 meta，仅接受图片）、`getItems(ids)`（按顺序返回仍存在的元数据）、`readMedia(id)`（`{ buffer, item }`）、`readThumb(id)`（`{ buffer, mime } | null`）。`server.mjs` 先创建 `library` 再 `initBatch(ROOT, { getProvider, library })` 注入，批处理不直接读 `data/library` 路径。

标签与搜索：`finalizeItem()` 为新素材写 `tags: []`，旧元数据缺少 `tags` 时读取统一补空数组；标签规则为去控制字符、合并空白、去首尾空白与开头 `#`，忽略大小写去重（保留首次写法），单个标签按 Unicode 码点 ≤ 20 字，每个素材 ≤ 12 个（`lib/library.mjs` 的 `normalizeTags()`，前端 `public/js/library-tags.js` 同规则）。`list()` 返回的 `tags` 分面按当前 `kind` 汇总（不受 `q` / `tag` 影响，按出现次数倒序、同数按中文排序），`stats` 仍为全库统计。素材库页 `LibraryApp.vue` 在客户端用 `libraryItemMatches()` 即时筛选（与接口同语义，无需每次请求）：标签栏展示当前分类的标签与数量，点击筛选/再点或「清除标签筛选」取消；卡片显示前 3 个标签（超出显示 `+N` 并悬停展示全部），卡片标签可直接点击筛选；搜索支持名称或标签、空格多词与 `#标签`，无结果文案随关键词与标签变化；`watch(tagList)` 在切换分类、刷新或移除最后一个带该标签的素材后自动清除失效的已选标签。编辑弹窗（名称 + 标签，含校验与「已有标签」候选）与预览弹窗（展示标签、可进入编辑）复用 `TagEditor.vue`；多选「加标签」把新标签追加到每个素材（`mergeTags`），逐个 `PATCH`（并发 3），已达 12 个上限的素材跳过并在错误条列出、其余照常保存；批量加标签/加前缀/删除共用 `bulkBusy` 与 `bulkStatus` 进度。`LibraryPicker.vue` 同样复用搜索规则，工具栏提供标签下拉筛选（只作用于当前类型），卡片显示前 2 个标签摘要，`全选当前` 只选中标签/搜索筛选后的结果。

生成参数快照（`meta.params`）：素材元数据新增可空对象 `params`（旧元数据缺省补 `null`），由 `lib/library.mjs` 的 `normalizeParams()` 白名单清洗（未知字段丢弃、非对象/数组报错、空对象与 `null` 视为清除），只保存可复用的文本与数值，**不保存参考图、首帧图、蒙版等 dataURL 大字段**。字段：`version:1`、`source`（create/refine/inpaint/batch/edit）、`mode`（text2image/image2image/text2video/image2video/inpaint/edit）、`prompt`（模板模式下为用户补充描述）/`promptFinal`（组装后的最终提示词）、`negativePrompt`/`negativeFinal`、`style`（STYLE_IDS）、`skill`/`skillStyle`、`ratio`/`size{width,height}`、`count`、`seed`、`strength`、`quality`、`resolution`、`duration`、`perRef`、`refCount`（仅数量）、`template{id,name,version}`+`templateValues`、`providerId`/`provider`、`taskId`、`inpaint{feather,preserveOutside}`。写入入口统一：创作页生成结果 `saveItemToLibrary()` 用 `libraryParamsFromItem(item)`（`params.refine` → `source:'refine'`、`refCount:1`），`uploadLibraryFile(file, undefined, params)` 先上传再 `PATCH params`（PATCH 失败时抛错带 `uploaded`，界面标记已入库并提示「素材已入库，但生成参数保存失败」）；图片编辑器局部重绘变体用 `libraryParamsFromInpaint({ prompt, count, feather, preserveOutside })`；批量输出到素材库由 `lib/batch.mjs` 的 `libraryParamsFor(item, promptText, negativeText, provider)` 生成 `source:'batch'` 快照随 `ingest(..., { params })` 写入。搜索与筛选：`q` 的每个词除名称/标签外还匹配 `paramSearchText(item)`（prompt/promptFinal/negativePrompt/negativeFinal/模板名/模板字段值/`skillStyle`），`#` 前缀语义不变；`list()` 的 `mode/style/template/hasParams` 对 `params` 精确筛选；`paramFacets` 只统计带 `params` 的素材（`styles` 排除 none；`templates` 按 id 合并并带名称）。前端 `public/js/library-params.js` 与 `public/js/library-tags.js` 保持同语义：`libraryItemMatches()` 支持关键词/标签/模式/风格/模板/仅带参数过滤，`collectParamFacets()` 汇总客户端分面；`LibraryApp.vue` 在标签栏下方新增「生成参数」筛选栏（模式/风格/模板下拉 + 「仅带生成参数（N）」复选框 + 清除全部筛选），卡片显示 `.lib-param-brief`（模式·模板徽标 + 提示词摘要），预览弹窗参数块展示提示词/负向词/最终提示词（各带复制按钮）、模板字段（字段名优先取 `/api/config` 的模板定义 label）与参数行，底部「复用参数到创作页」链接到 `/?reuse=<素材ID>`；编辑弹窗可「清除参数」（`PATCH { params: null }`，不动素材文件/名称/标签）；`LibraryPicker.vue` 卡片同样显示参数徽标与提示词摘要并随搜索命中提示词。

元数据复用到创作页：`/?reuse=<素材ID>` 由 `state.js` 的 `initLibraryReuseFromQuery()`（位于 `initCreateState()` 中配置/历史/保存位置之后、`initTaskCenter()` 之前）处理，`takeReuseQueryId()` 校验 UUID 并立即用 `history.replaceState` 移除查询参数；随后 `fetchLibraryItem(id)` 取 `meta.params`，与历史「用同样参数再来一张」`reuseParams(item)` 共用 `applyParamsToForm(p, { fromLibrary, item })`。`fromLibrary` 时：模式按 `params.mode` 恢复（`inpaint`/`edit` 映射为 `image2image`，非法值按素材 `kind` 回退）；快照中的模板仍可见则恢复模板与字段值、主描述取 `template.extraPrompt`（无模板时取 `promptFinal || prompt || item.prompt`），模板已被删除则降级为纯提示词并采用 `negativeFinal || negativePrompt`、提示「模板已删除，已按原提示词恢复」；清空 `refImages/refDims/perRef/firstFrame`（素材库不保存这些原始数据），复用为图生图/图生视频时提示「原参考图未保存（共 N 张），请重新上传参考图」/「原首帧图未保存，请重新上传首帧图」；风格/Skill/画幅/自定义尺寸/数量/种子/强度/分辨率/时长按校验结果回填（模板模式下不恢复 Skill 与 skillStyle）。`historyParamsOf()` 同时记录 `resolved.quality`，使入库快照能带上实际清晰度。

素材库页 `LibraryApp.vue`：多选模式维护 `selectedIds` / `selectedSet`（`load()` 后按现存 ID 收敛），批量加标签/加前缀/删除用 `mapLimit(..., 3)` 逐个调用 `PATCH`/`DELETE` 并在 `bulkStatus` 显示进度，下载所选直接跳转 `libraryArchiveUrl(selectedIds)`；页面内 `notice` 为 4.5 秒自动消失的绿色提示条（`.lib-alert.is-ok`）。创作页 `state.library = { saving, saved }` 按作品 id 记录入库状态，`saveItemToLibrary(item)` 把 `item.url`（或 `item.blob`）转为 `File` 后走 `uploadLibraryFile`，帧序列预览视频（`frames.length` 且 `url` 非 `data:video/`）由 `canSaveToLibrary()` 排除；图片编辑器 `saveToLibrary()` 复用 `createOutputBlob()` 导出当前编辑结果为 `<原名>-edited.<ext>` 再上传。

选择入口统一使用 `public/js/shared/LibraryPicker.vue`：创作页读入为 `File` 后走原有 `addFiles('ref'|'frame')` 压缩流程；图片编辑器直接调用 `importFile(File)`；视频编辑器重新上传为 `/api/video/assets` 素材后加入时间线（视频编辑器渲染链路仍只读 `data/video/`）。选择器工具栏 `toggleSelectFiltered()` 支持「全选当前 / 取消全选」（只作用于搜索过滤后的列表，遵循 `max` 上限，满额时在 `pickNotice` 提示未选数量），页脚提供「清空已选」。

### 3.5 对外开放 API 链路（`/api/v1`）

```
外部系统 → Authorization: Bearer tt_...（lib/apitokens.mjs 校验 SHA-256 哈希，校验 scope）
  → lib/openapi.mjs：限流（每 Token 3 个进行中 / 每日 200 个）、Idempotency-Key（24h）、解析 refLibraryIds / firstFrameLibraryId
  → submitGenerationTask()（server/generation.mjs，与界面 /api/generate 共用校验、normalize 与 runTask）
  → 成功后在 runTask finally → openapi.finalizeTask()：结果 dataURL 落盘 data/api/results/<taskId>/<index>.<ext>
    → 任务元数据（不含 base64）写 data/api/tasks.json，结果字段仅保留描述信息
  → 客户端轮询 GET /api/v1/tasks/:id，成功后在 GET /api/v1/tasks/:id/content?index=N 下载（支持 Range / HEAD / download=1）
```

- 任务与界面任务共用 `tasks` Map 生成，但 API 任务带 `source:'api'`、`tokenId`、`idemKey`；`/api/v1` 只允许创建它的 Token 查询与下载，界面任务不经 v1 暴露。
- 重启恢复：启动时读取 `data/api/tasks.json`，将 `queued/running` 的任务标记为 `failed`（错误说明「服务重启，任务已中断」），已完成任务的结果文件继续可下载；超过 7 天的任务元数据与 `data/api/results/<taskId>/` 自动清理（启动时与每小时）。
- 素材库 v1 复用 `lib/library.mjs`：`GET /api/v1/library/items`（分页 limit ≤200，支持 `mode/style/template/hasParams` 与 `q` 反查生成参数，响应含条目 `params` 与 `paramFacets`）、`POST`（原始字节 + `X-Tatum-Filename` 或 `?name=` 走 `library.upload`，默认 `params:null`）、`GET .../content|thumb`；删除/重命名/标签与参数编辑仍不在 v1 暴露（仅本机 `/library` 页面维护）。
- Token 管理接口 `/api/tokens`（GET 列表含 scopes/limits、POST 创建、DELETE 撤销）仅本机页面可调用；界面位于设置弹窗第三个标签 `ApiTokenPane.vue`。
- `/api/v1` 不设置 CORS 头，不处理预检；错误统一 `{ error: { code, message } }`。

## 4. 模块契约

### 4.1 服务商适配器（`providers/*.mjs`）

每个服务商导出一组固定成员，并登记到 `providers/index.mjs` 的 `REGISTRY`：

| 导出 | 必需 | 说明 |
| --- | --- | --- |
| `id` / `label` / `short` | 是 | 内部标识、完整名称、顶栏短名 |
| `defaultBaseUrl` | 否 | 未配置接口地址时的默认值 |
| `supports` | 是 | `{ image, video, imageEdit, seed }` 布尔能力声明 |
| `maxRefImages` | 否 | 参考图上限，默认 10 |
| `live()` | 是 | 是否已配置可用密钥（决定「待配置」标记） |
| `images(params, onProgress)` | 图片服务商 | 返回 `{ kind:'image', mime, dataUrl, width, height, ... }[]` |
| `video(params, onProgress)` | 视频服务商 | 返回 `{ kind:'video', mime, dataUrl, duration, poster }` |
| `videoDuration()` | 视频服务商 | 返回 `{ min, max }`（秒）；`mock` 可导出为常量对象 |

约定：

- **必须周期性调用 `onProgress(stage, pct)`**，stage 为面向用户的短句，pct 为 0–100。
- 图片/视频参数由 `server/params.mjs` 的 `normalize()` 统一清洗后传入（见 §6），适配器不再信任前端原始结构。
- 想支持新的时长/尺寸能力，优先在适配器内按模型 ID 判定并暴露给 `/api/config`，前端不写死模型规则。
- 图片使用 OpenAI Images API 兼容协议，视频使用火山方舟视频 API 兼容协议；用户自由填写接口地址、API Key 与模型 ID，应用不提供模型预设或默认 ID。接口需符合适配器要求的请求与响应格式。
- `openai.mjs` 的 `video()` 只是占位报错；`ark.mjs` 的 `images()` 仍保留但当前未被路由使用。

### 4.2 配置与密钥（`lib/settings.mjs` + `.env`）

- 读取顺序：`data/settings.json` → `.env` / 进程环境变量 → 代码内默认值。
- 界面可写字段白名单见 `EDITABLE`；其中 `SAVE_DIR` 为服务端自用。
- 设置接口只回传打码片段（`maskKey`），**任何日志、接口、文档都不要输出完整 Key**。
- `.gitignore` 已忽略个人 `.env` 文件、`data/`、`.workbuddy/` 与 `skills/custom-*/`，公开提交仅包含空白的 `.env.example` 配置模板。
- 只改 `.env` 时需重启服务；界面保存写入 `data/settings.json` 后热生效。
- 两套模型配置字段：OpenAI = `OPENAI_API_KEY / OPENAI_BASE_URL / OPENAI_IMAGE_MODEL`；方舟 = `ARK_API_KEY / ARK_BASE_URL / ARK_IMAGE_MODEL / ARK_VIDEO_MODEL`。

### 4.3 创作页状态与组件（`public/js/create/`）

> 创作页已完成 Vue 3 迁移：`state.js` 保存共享响应式 `state` 与全部业务动作（原 `app.js` 的逻辑按原样迁入），`CreateApp.vue` 及 `components/` 只负责渲染与调用动作，不再手写 DOM。旧命令式实现已移除，备份仅留在 `.workbuddy/legacy/app.js.bak`（不参与构建）。

- **状态**：`state.js` 导出 `reactive` 的 `state`（模式、表单字段、参考图、配置、占位卡、结果、历史栏、最近任务 `state.taskCenter = { open, loading, error, list, activeTaskId, imported, importing }`、灯箱、继续修改、设置弹窗、提示条、素材库入库状态 `state.library = { saving, saved }`）。派生值（尺寸、时长范围、占比文案等）用读取 `state` 的纯函数（如 `displayedSize()`、`durationRange()`、`sizeNote()`），组件模板直接调用即可获得响应式更新。
- **组件边界**：`ParamPanel.vue`（左侧表单与上传/拖拽）、`ResultArea.vue` + `ResultCard.vue` + `MediaView.vue`（空状态、占位进度卡、图片/真实视频/mock 关键帧播放器）、`HistoryRail.vue`、`LightboxModal.vue`、`TaskCenterModal.vue`、`RefineModal.vue`、`SettingsModal.vue`、`SaveSkillModal.vue`、`DeleteSkillModal.vue`、`ToastBar.vue`。组件内不做跨组件 DOM 查询；需要联动时改 `state` 或调用 `state.js` 的动作。
- **提示词 Skill 字段**：`state.skills` 由 `/api/config` 下发；`state.skill`（空=不使用）与 `state.skillStyle` 仍保留在草稿结构定义中（当前表单草稿自动保存/恢复已关闭，字段值仅在当前会话或历史复用中生效）；`loadConfig()` 拿到 Skill 列表后校验（不在列表里的 id 会被清空）；`buildParams()` 仅在文生图/图生图请求里带 `skill` 与 `skillStyle`。`reuseParams()` 会回填这两项；「继续修改」固定 `style:"none"` 不使用 Skill。
- **存为自定义 Skill**：`state.skillSave = { open, saving, name, description, error }` 控制 `SaveSkillModal.vue`；`ParamPanel.vue` 的「存为 Skill」调用 `openSkillSave()`（描述为空时只提示不弹窗）→ `saveSkill()` 经 `api.createSkill()` 发 `POST /api/skills`（带 `X-Tatum-Local: 1`），成功后用返回的 `skills` 整体替换 `state.skills` 并把 `state.skill` 指向新 Skill。`onSkillChange()` 选中自定义 Skill（`skill.custom && skill.preset`）时由 `applyCustomSkillPreset()` 自动带入风格/风格锁定/负向词/画幅，**描述仅在当前为空时回填**，已有描述则保留并 toast 说明；`fillSkillPrompt()` 供提示下方的「填入保存的描述」按钮一键回填。批量页 `BatchApp.vue` 的 `onSkillChange()` 做同款带入（不改画幅，描述为空才回填）。
- **删除自定义 Skill**：`state.skillDelete = { open, deleting, target, error }` 控制 `DeleteSkillModal.vue`；仅当左侧「提示词 Skill」选中的是自定义 Skill 时，`ParamPanel.vue` 标题右侧才显示红色「删除 Skill」按钮（`openSkillDelete()` 拒绝内置 Skill 与未选中情况），确认弹窗展示名称/简介与本机 `skills/<id>/` 目录并提示不可恢复；`confirmSkillDelete()` 经 `api.deleteSkill()` 发 `DELETE /api/skills/<id>`（带 `X-Tatum-Local: 1`），成功后用返回的 `skills` 整体替换 `state.skills`，若删的是当前选中项则把 `state.skill` 置空（草稿字段同步更新；当前草稿自动保存关闭），弹窗内 Esc 关闭、Enter 确认（`CreateApp.vue` 键盘与滚动锁已接入）。
- **自定义 Skill 契约**：`createSkill()` 生成 `skills/custom-<slug>/SKILL.md`（frontmatter：`name/title/description/custom/style/style_prompt/skill_style/negative/ratio/base_skill/prompt/created`），名称 1–40 字且不可与现有 Skill 重名，`id` 由英文 slug 或 `custom-style` 递增生成；写入后调用 `initSkills(root)` 热重载。注册表条目 `kind: 'custom'`、`custom: true`、`preset` 随 `listSkills()` 下发；`buildImagePrompt()` 对自定义 Skill 走 `composeCustomBlock()`（七段式结构，当前风格为空时回退 Skill 保存的风格，负向词与 Skill 保存的负向词去重合并）。`baseSkill` 仅记录来源，用于说明，不决定组装逻辑。
- **表单草稿**：首页表单草稿自动保存/恢复已关闭（`state.js` 的 `scheduleDraftSave()` / `saveDraft()` 为空实现，启动时 `restoreDraft()` 清理旧 `form-draft` 键），因此刷新后回到默认参数；`draftPayload()` / `applyStoredDraft()` 仍保留 `templateId/templateValues` 等字段定义以兼容旧结构。重置入口按钮（`reset-icon`）→ `onResetClick()` 仍可用：不弹确认框，`resetParams()` 把全部用户可改参数恢复默认（模式回 `text2image`、`ratios` 回 `DEFAULT_RATIOS`、`customSize` 置空、描述/负向词/风格/Skill/模板/数量/种子/强度/分辨率/时长/参考图/首帧图全部清空），并清理旧草稿。
- **画幅偏好**：按模式存 `state.ratios`（文生图默认 `1:1`，图生图默认 `source`，图生视频 / 文生视频默认 `16:9`）；改画幅统一走 `setRatio()`，`selectMode()` 负责进出模式时记忆/恢复。
- **视频类模式**：`state.js` 的 `isVideoMode(mode = state.mode)` 统一判断 `image2video` / `text2video`；`ParamPanel.vue` 对两者隐藏尺寸、数量、随机种子、负向词与风格 Skill，只显示画幅、时长、分辨率；仅 `image2video` 显示首帧图上传。历史/灯箱模式标签按 `item.mode` 区分「文生视频」「图生视频」，`reuseParams()` 同步回填对应模式。
- **视频分辨率档位**：服务商可导出 `videoResolutions`（函数或数组，小写档位）；`ark` 按当前视频模型返回（2.0/2.5 标准版 `480p/720p/1080p/4k`，fast/mini/flash 仅 `480p/720p`，1.0 系列 `480p/720p/1080p`）；`server/routes/config.mjs` 在 `/api/config` 的 `video.resolutions` 下发并在 `server/generation.mjs` 的 `runTask` 归整，`ark.video()` 兜底；前端 `ParamPanel.vue` 读 `videoResolutions()` 渲染按钮，`state.js` 的 `normalizeResolution()` 在 `loadConfig()`、`reuseParams()`、`buildParams()` 中把不支持的值回退 `720p`。
- **尺寸框**：输入文本存 `state.sizeInput`，`onSizeInput/onSizeChange → commitSizeInputs()` 承担「两格合法才切自定义尺寸、失焦补齐另一格、越界收敛」；`watch` 在画幅/参考图/服务商变化时调用 `syncSizeInputs()`。
- **继续修改这张图**：`openRefine(item)` 先把底图转 dataURL（`itemToRefBase()`，SVG 先栅格化），**再关灯箱**（历史项 blob URL 会被回收）；请求固定 `image2image + ratio:'source' + style:'none' + refImages:[底图]`，产物 `params.refine = { baseId }` 且隐藏「再来一张」。弹窗内表单直接绑定 `state.refine`。
- **灯箱 / 历史**：`openLightbox(item, source)`；历史项打开与关闭时创建的 blob URL 记录在 `tempUrls`，`closeLightbox()` 统一回收；历史栏缩略图 URL 由 `loadRail()` 统一管理，重载时先释放旧 URL。历史记录多存一个 `taskId`（生成任务的 id），`loadRail()` 汇总到 `state.taskCenter.imported` 用于载入去重。
- **最近任务与刷新续看**：顶栏 `.task-btn` 调 `openTaskCenter()`（启动 2 秒静默刷新定时器）打开 `TaskCenterModal.vue`，关闭 / Esc / 卸载调 `closeTaskCenter()` / `disposeTaskCenter()`；`refreshTaskCenter()` 拉 `GET /api/tasks?limit=30`。`loadTaskResults(taskId)` 取回完整结果并用 `paramsFromTaskInfo()` 从 `resolved` 重建历史参数（不恢复参考图/蒙版），`acceptItems(items, { persistHistory, autoSave })` 控制是否写历史与自动保存。`generate()` / `runRefine()` 创建任务后 `rememberActiveTask()` 写 IndexedDB kv 偏好 `active-task`（按账号隔离，`forgetActiveTask()` 在终态清理），并给产物 `item.taskId`；启动时 `initTaskCenter()`（在 `initCreateState()` 末尾不 await 调用）读取偏好并查 `/api/task/:id`，`followTask()` 用 `resolved.count/ratio` 重建占位卡、继续 `pollTask()`，失败/404 清理偏好并提示。`followTaskFromCenter()` 供面板按钮调用，`state.busy` 保证同一时刻只跟踪一个任务。
- **设置弹窗**：`openSettings()` 拉取 `/api/settings` 后把每个模式（图片=openai、视频=ark）的表单值（key 留空、baseUrl、模型下拉/自定义）写入 `state.settings.form`；`applySettings()` 读取并提交 `{ image, video, providers }`，保存成功后 `loadConfig()` 热刷新；清除密钥走 `clearProviderKey(pid)`。第三个标签「对外 API」渲染 `ApiTokenPane.vue`（始终挂载、弹窗打开时刷新），通过 `/api/tokens` 创建/撤销 Token，明文只保存在组件本地 `created` 状态中，新建后自动调用 `load()` 刷新列表；底部在该标签只显示「关闭」按钮。
- **启动顺序**：`main.js` 先 `await initCreateState()`（清理旧 `form-draft` → 起 watcher（空实现）→ 加载 `/api/config` → 历史栏 → 保存位置 → 处理 `?reuse=<素材ID>` 回填表单 → 不 await 地调用 `initTaskCenter()` 恢复上次未结束的生成任务），完成后再挂载，避免默认值闪现。

### 4.4 浏览器存储（`public/js/store.js`）

- IndexedDB 库名固定 `vision-studio`（历史原因，**改名会丢已有作品**）。
- 两个仓：`works`（作品记录，保留上限 120 条，每条可带 `taskId` 标记来源生成任务）与 `kv`（按账号隔离的偏好键，如 `active-task`；旧 `form-draft` 已不再写入）。
- 作品、草稿只存本地，不做账号与云同步；不要用 `localStorage` 存图片数据。
- 历史记录每条会保存 `params.refImages`，占用较大，参考图压缩（前端到 1536px）是必要的。

### 4.5 下载与保存位置（`public/js/saver.js`）

- 默认：`state.saveDirName` 为空，走浏览器下载（`ui.downloadUrl`）。
- 指定文件夹：由本地服务弹出系统选择框（`/api/save-folder/pick`），之后下载通过 `/api/save-file` 把 blob 交给服务端流式落盘（上限 512MB，同名自动追加 `-2`、`-3`），路径存 `SAVE_DIR`。
- 选择框互斥与恢复：`PICKER_SCRIPT` 用一个不可见的置顶 WinForms 窗口作 owner 再 `ShowDialog($owner)`，并用 WinForms Timer（300ms）在对话框整个打开期间持续通过 Win32 `SetWindowPos(HWND_TOPMOST)` 强制置顶，前 8 次同时 `BringWindowToTop` + `SetForegroundWindow` 提到前台（后台进程启动的对话框 owner 置顶可能失效、中途也可能被系统取消置顶，表现为「一直打不开」）；输出结果后立即 `[Environment]::Exit(0)`。服务端用 `activePicker` 记录当前子进程，不再返回 409：新选择请求到来时先 `cancelActivePicker()`（置取消标记并 `kill`，旧请求按取消返回，最多等 1 秒），再启动新选择框；`spawnPicker` 内也会先取消残留的旧进程，避免快速双击产生孤儿对话框。前端选择按钮在请求进行中仍可再次点击（批量页 `pickSeq`、设置页 `savePickSeq` 序号防并发串台），用于旧窗口丢失时重新弹出；批量页按钮在请求进行中显示「正在打开…」。

### 4.6 本机接口安全边界

以下接口必须同时满足「回环地址」且带请求头 `X-Tatum-Local: 1`（`isLocalAppRequest()`）：

- `/api/config`、`/api/settings`（GET/POST，读取/修改模型与密钥设置）、`/api/generate`、`/api/task/<id>`
- `/api/tokens` 及其子路由（对外 API Token 的列表、创建、撤销）
- `/api/save-folder`、`/api/save-folder/pick`、`/api/save-folder/reset`、`/api/save-file`
- `/api/batch` 及其全部子路由
- `/api/library/items`（列表、上传、编辑名称与标签、删除）：媒体流 `/api/library/items/<id>/(media|thumb)` 与打包下载 `/api/library/archive` 因 `<img>/<video>` 或下载链接无法附带自定义头，仅校验回环地址并拒绝 `Sec-Fetch-Site: cross-site`（与 `/api/video/assets/<id>/media` 同一策略）
- `POST /api/skills`（写入 `skills/custom-*/SKILL.md` 并热重载）
- `DELETE /api/skills/<id>`（仅删除 `skills/` 下一层、frontmatter `custom: true` 的自定义 Skill 目录并热重载；内置 Skill 与越界路径拒绝）

新增任何能读写本机文件或启动系统进程的接口，都沿用同一校验，不要放宽到「仅靠端口只监听 127.0.0.1」。

**监听地址与对外接口**：服务默认只绑定 `127.0.0.1`（`HOST` 环境变量可覆盖；`HOST=0.0.0.0` 时启动日志会提示对外监听）。即使监听所有网卡，上述本机接口仍会因非回环地址被 403 拒绝；只有 `/api/v1/*` 使用 Bearer Token 对非本机请求开放。`lib/openapi.mjs` 不让外部调用保存目录、系统选择框、Skill 写入、模型设置与素材删除/重命名。

前端 `public/js/api.js` 中 `/api/config`、`/api/generate`、`/api/task`、`/api/settings` 与 Token 管理请求都统一附带 `X-Tatum-Local: 1`。

### 4.7 图标

- `index.html` 的 `<!-- ICONS:START --> ... <!-- ICONS:END -->` 之间是生成的 sprite，**不要手改**。新增/更换图标：在 `scripts/sync-icons.mjs` 的 `MAP` 增改 `'i-xxx': 'phosphor-name'`，运行 `npm run icons`，再在页面里 `<use href="#i-xxx"/>`。
- `batch.html` 不加载上述 sprite，自带一份只含所需 symbol 的小集合；给批量页加图标时两处都要补。

## 5. 常见改动怎么做

**新增一个前端参数**（以视频时长为例）

1. 在 `public/js/create/state.js` 的 `state` 默认值、`applyStoredDraft()`、`draftPayload()`、`resetParams()` 里处理新字段；
2. 在 `ParamPanel.vue` 输出控件并绑定 `state` 字段（草稿结构保留定义但当前自动保存关闭；需要跨组件填入时改 `state` 并递增 `focusPromptNonce` 之类的触发器）；
3. `buildParams()` 里带上字段；参数回填 `reuseParams()` 里还原；
4. `server/params.mjs` 的 `normalize()` 做类型与宽松范围校验；
5. 范围/能力若随模型变化，由服务商导出 → `/api/config` 下发 → 前端读取并归整，不写死。

**新增一种接口协议**

1. `providers/` 新建 `<id>.mjs`，按 §4.1 导出；
2. 登记到 `providers/index.mjs` 的 `REGISTRY`；
3. 在 `lib/settings.mjs` 的 `PROVIDER_FIELDS` 与 `EDITABLE` 补字段；
4. 在设置说明中写清请求与响应格式要求，并移除适配器已有默认模型 ID；
5. 跑通一次 `node server.mjs` 后确认 `/api/config` 的 `configured`、`supports`、`video.duration`、`video.resolutions` 正确。

**新增一个 API**

1. 在 `server/routes/` 对应域模块用 `registerXxxRoutes(router, deps)` 注册（新的域模块在 `server.mjs` 装配处调用一次）：`r.get/post/put/patch/delete(pattern, handler)` 或 `r.route(['GET','HEAD'], pattern, handler)`；需要前缀守卫/统一 404/错误处理时用 `router.scope(prefix, { middleware, onError, fallback }, setup)`，保持与既有路由一致的匹配顺序；
2. 本机能力类接口先过 `isLocalAppRequest()` / `requireLocal(req, res, 文案)`，仅媒体读取类（无法带自定义请求头）才只校验回环 + `sec-fetch-site`；
3. 前端封装进 `public/js/api.js`（或 `saver.js`；批量页接口直接写在 `BatchApp.vue` 的 `api()` 中）统一错误处理；
4. 前端不直连任何厂商域名，所有出网调用只发生在 `providers/` 或 `lib/batch.mjs`。

### 5.1 路由组织（`server/`）

- **匹配顺序**：`router.dispatch(ctx)` 按注册顺序依次匹配 method + 完整路径正则；`scope` 的 `fallback` 在该作用域路由之后注册，仅同前缀未命中时执行，最后回落到 `server.mjs` 的 `/api/*` 404 与 `serveStatic`。
- **全局门禁**（仍在 `server.mjs`，先于路由）：`/api/auth/*` 直接交给 `auth.handle`；其余请求解析 `req.user`；`/api/v1*` 交给 `lib/openapi.mjs`；`/api/*` 统一要求已登录（401）、`auth.checkOrigin`、非 GET/HEAD 必须带 `X-Tatum-Local: 1`（403 缺少请求校验头）、管理员专属前缀（`/api/settings`、`/api/save-*`、`/api/batch*`、非 GET 的 `/api/skills*`）要求管理员 + 本机。
- **域守卫**：`video` / `library` / `templates` / `batch` / `tokens` 在各自 scope 中间件里做本机、回环与 `sec-fetch-site` 校验；`library` 媒体与归档、`video` 媒体仅回环即可，`templates` 图片资源只要求回环 + 已登录；`skills` 与 `tasks` 在各自 handler 内用 `requireLocal` 给出接口专属文案。
- **错误处理**：域内抛错由 scope `onError` 转成原有错误响应（保持各接口既有状态码与 `{ error: "..." }` 文案）；无 scope 错误处理的错误由 `server.mjs` 记录 `[server error]` 并返回 500。v1 错误体仍为 `{ error: { code, message } }`，本机接口维持既有的 `{ error: string }` 扁平形式（统一 envelope 留待后续阶段，避免破坏现有客户端与测试）。
- **对应关系**：`/api/video/*` → `routes/video.mjs`；`/api/library*` → `routes/library.mjs`；`/api/config` → `routes/config.mjs`；`/api/settings`、`/api/save-*` → `routes/settings.mjs`；`/api/batch*` → `routes/batch.mjs`；`/api/tokens*` → `routes/tokens.mjs`；`/api/skills*` → `routes/skills.mjs`；`/api/templates*` → `routes/templates.mjs`；`/api/generate`、`/api/tasks*` → `routes/tasks.mjs`。

## 6. 数据模型速查

`POST /api/generate` 的 `params`（`normalize()` 输出）：

| 字段 | 说明 |
| --- | --- |
| `prompt` / `negativePrompt` | 描述与负向词（限长 4000 / 2000） |
| `ratio` | 预设画幅 ID 或 `source` / `custom`（由 `lib/media.mjs` 映射像素） |
| `size` | `{ width, height }` 自定义尺寸，64–4096 且有效，否则 `null` |
| `count` | 图片张数 1–10 |
| `seed` | 数字字符串或空（随机）；上限 `SEED_MAX` |
| `style` | 风格预设 ID（`lib/styles.mjs`） |
| `skill` | 提示词 Skill ID（`lib/skills.mjs` 已加载的 id；空表示未使用） |
| `skillStyle` | 风格锁定文本（≤500 字），选 Skill 时与画面风格一起放进 `LIGHT & STYLE` |
| `refImages` / `refSizes` | 参考图 dataURL 数组及用户原始像素尺寸（同序） |
| `perRef` | 逐张处理：每张参考图单独出图（需 >1 张） |
| `strength` | 改写幅度 0.1–1（仅元数据，部分服务商不接收） |
| `resolution` | 视频分辨率（随模型档位，如 480p/720p/1080p/4k，超档位回落 720p） |
| `duration` | 视频时长整数秒（1–60 宽松校验，模型范围由服务商收紧） |
| `firstFrame` | 视频首帧 dataURL |

`GET /api/task/:id` 返回：`{ id, status, stage, progress, items, error, provider, kind, resolved }`；`items` 每项含 `kind`、`mime`、`dataUrl`、尺寸/时长等，前端据此写入 IndexedDB；`resolved` 为组装/解析后的参数摘要（`prompt`、`negativePrompt`、`ratio`、`count`、`strength`、`quality`、`style`、`skillStyle`、`template`、`templateValues`，不含参考图与蒙版，由 `resolvedFromParams()` 统一生成）。内存中没有该任务时（服务重启或内存缓存被清理）回退 `data/tasks` 持久化记录，成功任务的结果项从 `data/tasks/results/<taskId>/<index>.json` 读回；查不到返回 404「任务不存在或已过期」。`GET /api/tasks?limit=N`（默认 20，最大 200）仅限本机回环 + 登录 + `X-Tatum-Local: 1`，返回当前账号最近任务摘要 `{ tasks: [{ id, kind, status, stage, progress, error, provider, createdAt, startedAt, finishedAt, itemCount, items(描述符，不含 dataUrl), resolved }] }`（创建时间倒序）。

界面任务存储：`data/tasks/index.json` = `{ version: 1, updatedAt, tasks: [{ id, userId, kind, status, stage, progress, error, provider, createdAt, startedAt, finishedAt, resolved, items: [{ file, kind, mime, width, height, duration, seed, mock }] }] }`；每个结果项完整内容（含 `dataUrl` / `frames` 等）写在 `data/tasks/results/<taskId>/<index>.json`。索引用 tmp + rename 原子写，运行中状态 300ms 防抖写，终态立即写；启动时与每小时清理超过 24 小时的记录与无主结果目录；服务启动恢复的条目数与退出前防抖写入由 `initTaskStore()` / `closeTaskStore()` 管理。

对外 API 数据：`data/api-tokens.json` = `{ version, tokens: [{ id, name, scopes, prefix, hash, createdAt, lastUsedAt }] }`；`data/api/tasks.json` = `{ version, tasks: [{ id, tokenId, idemKey, kind, status, stage, progress, provider, error, createdAt, finishedAt, params(摘要), items: [{ kind, mime, file, size, width, height, duration, seed }] }] }`，结果文件位于 `data/api/results/<taskId>/<index>.<ext>`。

## 7. 已知限制（不要当成 bug 重复排查）

- 界面任务（`/api/generate` 创建）进行中保存在内存，并由 `data/tasks/` 持久化 24 小时：重启后进行中的任务标记为中断失败（不会恢复重跑），已完成任务结果仍可通过 `/api/task/:id` 或 `/api/tasks` 查询；创作页刷新/重开时若任务仍在服务端运行会继续轮询并落入画布与历史（按 `taskId` 去重，仅恢复 `resolved` 摘要内的参数，不含参考图/蒙版），服务重启中断的任务会在前端提示并清除跟踪；对外 API 任务结果与元数据落盘 `data/api/` 并保留 7 天，但重启时进行中的任务同样会被标记为中断失败；批量进度落盘可续跑。
- 对外 API 只提供图片/视频生成、任务查询与素材库读取/上传；不暴露素材删除、重命名、保存目录、系统选择框、Skill 写入与模型设置。每个 Token 固定 3 个并发 / 每日 200 个任务，结果保留 7 天，Token 只存哈希。
- 当前支持本地账号认证：首次启动读取 `data/auth-setup-code.txt` 创建管理员，后续可注册普通账号；会话通过 HttpOnly Cookie 保存。生成任务、素材库条目、视频编辑资源/导出任务、对外 API Token 均写入 `userId` 并在读取、媒体流、缩略图、ZIP 下载与任务查询时校验归属；旧数据无 `userId` 时视为 `local-legacy`，不会自动分配给新账号。账号与会话仍保存在单机 JSON，正式公网 SaaS 需要迁移到数据库/共享会话与对象存储。
- 提示词 Skill 只作用于图片请求的 `prompt`：服务端读取 `skills/<id>/SKILL.md` 与 references 仅作说明/来源展示，不执行脚本、不自动请求 Skill 描述里的外部接口；`gpt-images` 的 `official-spec.md` 是上游快照，硬参数以当前服务商为准。自定义 Skill 由 `POST /api/skills` 从当前描述/参数生成（不做模型改写），可由 `DELETE /api/skills/<id>` 删除，文件写入/删除后当前进程热重载；`deleteSkill()` 只接受注册表中 `custom: true` 的 Skill，且目标必须是 `skills/` 的直接子目录（用 `path.relative` 校验），拒绝删除内置 Skill 与任何越界路径。
- mock 模式的「视频」是 8 张 SVG 关键帧循环，不是真实 mp4；mock 仅在显式配置时使用，不展示在设置选项里。
- 图片适配器按 OpenAI Images API 的请求与响应格式工作，模型 ID 与接口地址由用户填写。API 兼容服务实际支持的编辑参数与尺寸档位可能不同。
- 方舟不支持参考强度参数；视频时长范围按模型 ID 推断，第三方中转可能更窄，以接口报错为准。
- 系统文件夹选择框仅 Windows 支持，批量处理的输入目录也可直接粘贴本机绝对路径。
- 前端页面均为 Vue 3 单文件组件（创作页 `public/js/create/`、批量页 `public/js/batch/`、视频编辑页 `public/js/video/`）；创作页采用「共享 reactive state + 组件只读渲染」的组织方式，新增交互优先改 `state.js` 动作而不是在组件里操作 DOM。
- 前端源码改动后：开发模式由 Vite 即时生效；生产模式必须重新 `npm run build`，否则 `dist/` 仍是旧版本。`vite.config.js` 中 `emptyOutDir: false` 是规避本机回收站删除钩子超时（`[safe-delete] ETIMEDOUT`）；需要干净产物时先手动删除 `dist/` 再构建。
- 服务端路由已按 Phase 1 拆分为 `server/router.mjs` + `server/routes/*.mjs`（`server.mjs` 约 220 行只做装配与全局门禁）；`styles.css` 约 3450 行、创作页 `state.js` 约 2800 行仍承担大量业务逻辑与样式。这是当前已接受的形态，局部改动请遵循上文约定与 `CONTRIBUTING.md`，不要顺手重排无关代码。

## 8. 改动守则

1. 改前先定位所属区块与契约（§4），遵循 `CONTRIBUTING.md` 与 `docs/adr/0002-layering-and-dependency-direction.md` 的落位与依赖方向（表现层 → 接入层 → 领域层 → 基础设施/providers，不得反向；新接口按域注册到 `server/routes/*.mjs`，不在 `server.mjs` 堆叠分支）。交付前执行 `npm run check`（语法 + ESLint + 稳定测试集 + 构建冒烟）；改完 `node --check` 服务端脚本、`npm run build` 验证前端可构建（含 Vue 模板编译），再做一次实际运行验证：服务端改动看 `/api/config` 与真实/模拟流程，页面改动看 `npm run dev` 下页面与控制台。
2. 作品历史只存 IndexedDB，前端不直连厂商，本机接口必须带鉴权头，密钥不明文外泄。
3. 改动涉及结构、约定、技术栈时，更新本文件与 README 对应描述；架构级取舍新增 ADR（`docs/adr/`）。
4. `data/` 与 `.env` 属于运行期数据，不纳入文档示例或提交内容。

## 图片编辑（本机 Canvas）

`public/image.html` 挂载 `public/js/image-editor/ImageEditorApp.vue`，页面通过 `/image` 提供，和 `/video` 同属独立的 Vue 页面。图片在浏览器中读取、处理与导出，不上传服务器，也不依赖模型。

- `components/AdjustmentsPanel.vue` 管理局部影像参数，`MarkupPanel.vue` 管理文字和图形标注，`ExportPanel.vue` 管理格式和压缩质量；画布、裁剪、变换、尺寸和历史记录由 `ImageEditorApp.vue` 管理。
- 绘制管线以源位图为基础应用方向、裁剪、尺寸、色彩调整、画布底色、取样修复笔刷、取样区域填补与标注。修复点和路径随编辑参数进入撤销历史，导出重新渲染且隐藏编辑选择框。PNG、JPEG、WebP 使用 Canvas 编码；JPEG/WebP 质量由导出面板传入。
- 本机内存与 Canvas 资源限制将单张图像/画布限制为 2400 万像素。撤销历史保存编辑参数，最多 40 步；源文件保持不变。

## 视频编辑（本机 FFmpeg）

- 页面 `/video`：`public/video.html` + `public/js/video/VideoApp.vue`，与创作页、批量页共用设计令牌。`api.js` 封装视频请求，也由生成/历史视频的“编辑视频”操作复用。
- `lib/video.mjs`：`createVideoEditor(ROOT)` 管理素材上传、FFprobe 探测、磁盘元数据、串行导出队列、进度、取消及 Range 媒体读取。素材保存在 `data/video/<UUID>`，旁边的 JSON 保存探测信息，导出同样作为新素材保存；不接受客户端文件路径或 FFmpeg 滤镜。
- `GET /api/video/capabilities` 检查引擎；`GET/POST /api/video/assets` 列出/流式上传（单文件 2 GB）；`GET/HEAD /api/video/assets/:id/media` 提供播放器读取和 Range；`GET .../download` 下载。
- `POST /api/video/exports` 创建导出；`GET/DELETE /api/video/exports/:id` 查看/取消。非媒体接口要求 loopback 和 `x-tatum-local: 1`；媒体接口使用已登记 UUID，限制本机读取和跨站访问。
- 每个项目最多 30 个片段、10 条文字，成片最长 4 小时。顺序执行 trim / setpts / atempo / transpose / flip / scale / pad 或 crop / concat，再混合循环配乐及叠加文字。中文文字通过 sharp 将 SVG 转成 PNG，避免 drawtext 字体路径和转义差异。输出 H.264 yuv420p、AAC、30 fps、faststart MP4。
- 即时片段预览为选取内容和方向/画幅示意；完整预览调用相同导出流程，以 360p 短边生成。配乐、文字、拼接效果以渲染成片为准。浏览器草稿存 localStorage，文件存磁盘，服务重启保留素材和成片但停止进行中的导出。
- `scripts/video-runtime.mjs` 在 Windows/macOS SEA 旁复制 `bin/ffmpeg`、`bin/ffprobe` 及 `licenses/ffmpeg/`。引擎路径从 `process.execPath` 解析，不受 macOS 用户数据根目录影响；开发运行时从 npm 包解析。引擎以独立子进程调用，随包保留 GPL 许可证和构建/源码信息。
- `npm run test:video` 生成真实测试素材，验证裁剪、拼接、变速、画幅、中文文字、配乐、导出取消、持久化及 HTTP Range；不读取真实模型配置或调用模型接口。
