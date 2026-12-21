# Tatum 架构与开发约定

> 本文是项目的工程事实来源：技术栈、目录职责、模块契约、常见改动步骤与已知限制。
> 改代码前先看这里；改了架构或约定，同步更新本文。

## 1. 定位与技术栈

Tatum 是一个**本机运行的本地网页应用**：一个 Node 进程同时提供静态页面与接口，浏览器只和本机通信，由 Node 再转发给模型厂商。

| 层 | 选型 | 说明 |
| --- | --- | --- |
| 运行时 | Node.js 18+（ESM） | 用到内置 `fetch`、`FormData`、`crypto.randomUUID` |
| 后端 HTTP | 原生 `http` 模块，手写路由 | `server.mjs` 内按 `pathname` + `method` 顺序判断；**无 Express** |
| 第三方依赖 | 后端 `sharp`、`ffmpeg-static`、`@ffprobe-installer/ffprobe`；前端 `vue` + 构建期 `vite`、`@vitejs/plugin-vue` | sharp 处理图片；FFmpeg/FFprobe 作为独立进程执行本机视频编辑与探测；安装时下载平台二进制 |
| 前端框架 | **Vue 3**（`<script setup>` 单文件组件） | 创作页（`public/js/create/`）与批量处理页（`public/js/batch/`）均已迁移 |
| 前端构建 | **Vite 5**，root = `public/`，多页入口 `index.html` + `batch.html` + `video.html` | 产物 `dist/`（已 gitignore），由 `server.mjs` 托管 |
| 本地存储（浏览器） | IndexedDB | 作品记录 + 偏好键值（`public/js/store.js`） |
| 本地存储（服务端） | JSON 文件 | `data/settings.json`（界面保存的配置）、`data/batch.json`（批量队列状态） |
| 配置来源 | `.env` 兜底，`data/settings.json` 优先 | 见 §4.2 |
| 模型接入 | `providers/` 适配器 | 图片使用 OpenAI Images API 兼容适配器，视频使用方舟视频 API 兼容适配器；模型 ID 由用户填写且无应用默认值 |
| 提示词 Skill | `skills/<id>/SKILL.md` + `lib/skills.mjs` | 只读取 Markdown 作为提示词方法（不执行脚本）；`buildImagePrompt()` 统一组装最终提示词；支持从创作页描述/参数生成 `skills/custom-*/SKILL.md` |
| 系统集成 | 本地服务调系统文件夹选择框 | Windows 下由 PowerShell + WinForms 完成 |
| 图标 | Phosphor Icons v2.1.1（MIT）内联 SVG sprite | `scripts/sync-icons.mjs` 生成，勿手改 |
| 测试 / Lint | 视频集成测试 | `npm run test:video` + `node --check` / `npm run build` + 实际运行验证 |
| 桌面打包 | Windows Node SEA（`npm run build:exe`）；macOS Node SEA + SwiftUI 启动器（`npm run build:dmg`，macOS runner） | Windows 产物 `release/Tatum/`；macOS 产物 Apple Silicon / Intel DMG。macOS 启动器把可更新页面、默认 Skill 与用户数据分别保存在 `~/Library/Application Support/Tatum`，运行时使用应用包内对应架构的 Node 与 sharp |

**关于依赖边界**：后端 HTTP 与任务调度使用 Node 内置模块，图片处理依赖 sharp，视频处理依赖平台 FFmpeg/FFprobe 二进制，不向客户端暴露任意命令或本机文件路径。前端需要 `npm install` 与构建步骤，`dist/` 是运行产物。

## 2. 目录结构

```
tatum/
├── server.mjs              HTTP 入口：托管 dist/ 构建产物、全部 /api/* 路由、任务调度、文件夹选择框集成
├── vite.config.js          Vite 配置：root=public，多页入口，/api 代理到 API 端口（默认 5174）
├── package.json            scripts：start / dev / build / icons；依赖 vue + vite + @vitejs/plugin-vue
├── .env                    运行时配置（已 gitignore；模板见 .env.example）
├── data/                   运行期数据（整个目录 gitignore）
│   ├── settings.json       界面保存的模型/密钥/保存位置（优先级高于 .env）
│   └── batch.json          批量队列状态（断点续跑）
├── dist/                   前端构建产物（vite build 生成，已 gitignore）
├── lib/
│   ├── env.mjs             极简 .env 解析与加载
│   ├── settings.mjs        配置读写：settings.json 优先、.env 兜底、密钥打码
│   ├── batch.mjs           批量队列：递归扫描、并发工作池、重试、暂停/继续、断点续跑
│   ├── styles.mjs          风格预设 STYLES
│   ├── skills.mjs          提示词 Skill：扫描 skills/、解析 frontmatter、buildImagePrompt 组装
│   └── media.mjs           比例→像素表、dataURL 工具、纯 JS 读取图片尺寸、OpenAI 档位就近匹配
├── skills/
│   └── gpt-images/         内置提示词 Skill（MIT，来源 github.com/lukasersil/gpt-images）：SKILL.md + references/*.md
├── providers/
│   ├── index.mjs           注册表 REGISTRY、兼容协议适配器选择、getImageProvider/getVideoProvider
│   ├── openai.mjs          图片：/images/generations 与 /images/edits
│   ├── ark.mjs             火山方舟：Seedream 出图 / Seedance 视频（提交 + 轮询），时长范围校验
│   └── mock.mjs            模拟模式：本地生成 SVG，仅当显式配置时兜底
├── public/                 前端源码目录（同时是 Vite root）
│   ├── index.html          创作页 + 内联图标 sprite + `#app` 挂载点
│   ├── batch.html          批量处理页：自带图标 sprite + `#app` 挂载点
│   ├── styles.css          创作页、批量页及全站基础样式
│   ├── common.css          跨页面公共外壳样式：导航链接、品牌链接与编辑入口按钮
│   ├── tatum-logo.png      品牌图标（Vite 按资源引用打包）
│   └── js/
│       ├── create/
│       │   ├── main.js      创作页入口：先 await initCreateState() 再 mount('#app')
│       │   ├── state.js     创作页共享响应式 state 与全部业务逻辑（草稿、配置、生成、继续修改、灯箱、历史、设置）
│       │   ├── CreateApp.vue 根组件：顶栏、左右栏容器、全局快捷键与 body 滚动锁
│       │   └── components/  ParamPanel / ResultArea / ResultCard / MediaView / HistoryRail /
│       │                    LightboxModal / RefineModal / SettingsModal / ToastBar
│       ├── batch/
│       │   ├── main.js      批量页入口：createApp(BatchApp).mount('#app')
│       │   └── BatchApp.vue 批量页单文件组件（全部批量页逻辑与模板）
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
  - `node --watch server.mjs` 监听 5174（由 `TATUM_API_PORT` 传给 Vite 配置），只承担 API；改 `server.mjs`、`lib/`、`providers/` 自动重启。
  - 浏览器始终访问 `http://localhost:5173`，页面里的接口仍写相对路径 `/api/...`，源端口不变（IndexedDB 数据不丢）。
- 前端页面：`/`（创作页，`public/index.html` 挂载 Vue 根组件 `public/js/create/CreateApp.vue`）、`/batch`（批量页，Vue 3 单文件组件 `public/js/batch/BatchApp.vue`；干净地址由服务端与 Vite 中间件把 `/batch` 映射到 `batch.html`，`/batch.html`、`/index.html` 301 到干净地址）。Vite 以 `public/` 为 root，三个 HTML（含 `video.html` 视频编辑页）作为多页入口一起构建到 `dist/`。
- 热更新由 Vite HMR 承担；后端重启由 `node --watch` 承担。旧的 SSE 热更新（`/api/dev/events`、`public/js/hmr.js`）已移除，服务端不再监听 `public/` 文件变化。
- 生成任务与批量进度均**只存在进程内存**，服务重启即丢进行中的任务（已生成的磁盘文件不受影响）。

### 3.2 生成任务链路

```
浏览器 createTask(kind, params)            public/js/api.js
  → POST /api/generate                     server.mjs 校验 + normalize()
  → 写入内存 tasks Map，返回 202 { taskId }
  → runTask(task, provider) 异步执行
       provider.images(params, onProgress) 或 provider.video(params, onProgress)
       onProgress(stage, pct) 更新 task 并驱动界面占位卡
  → 浏览器 pollTask 轮询 GET /api/task/:id 直到 status 为完成/失败
```

- `kind`：`text2image` | `image2image` | `text2video` | `image2video`。
- 服务商按 kind 选择：视频类（`text2video` / `image2video`）取 `getVideoProvider()`（固定 ark），其余取 `getImageProvider()`（固定 openai）。
- `text2video` 只接收文本描述，服务端不透传 `firstFrame`（即使请求携带也忽略）；`image2video` 才透传首帧图。
- 任务记录 1 小时后惰性清理。

### 3.3 批量处理链路

```
/batch (BatchApp.vue) → POST /api/batch/pick       选输入/输出文件夹（系统选择框）
                          → POST /api/batch/input-dir   应用绝对路径指定输入文件夹
                          → POST /api/batch/start   读取 /api/batch/options 同款参数 + 并发数
lib/batch.mjs：递归扫描输入目录 → 并发工作池（2–10，默认 6）
  → provider.images(params, onProgress) 逐张生成 → 写入输出目录（默认 输入/tatum-batch-out）
  → 进度与失败记录落 data/batch.json，页面每 1–3 秒轮询 GET /api/batch
```

批量页组件直接内置了带 `X-Tatum-Local` 头的 `api()` 封装与 3.2 秒提示条逻辑（Vue 侧未复用 `ui.js` / 独立 api 模块），状态用 `ref` / `reactive` / `computed` 表达，轮询定时器在 `onBeforeUnmount` 清理。

“最近完成”以缩略图网格展示最近 20 条结果，点击打开原图与结果对比弹窗。`BatchImage.vue` 带 `X-Tatum-Local` 头请求 `GET /api/batch/image?rel=输入相对路径&kind=input|output&v=updatedAt`，默认返回最长边 320px 的 WebP 缩略图，`full=1` 返回原始图片。接口只读取当前队列中的图片并校验实际路径范围，图片 Blob URL 在更换或卸载时回收。队列项的 `outDir` 记录结果实际保存目录，旧记录从任务输出目录补齐，以支持更换输出文件夹后预览之前的结果。

批量页参数（提示词、负向词、风格、提示词 Skill / 风格锁定、改写幅度、并发数）与创作页是两套独立表单，但经由同一服务商、`normalize` 逻辑与 `buildImagePrompt()` 提示词组装。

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
- 图片/视频参数由 `server.mjs` 的 `normalize()` 统一清洗后传入（见 §6），适配器不再信任前端原始结构。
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

- **状态**：`state.js` 导出 `reactive` 的 `state`（模式、表单字段、参考图、配置、占位卡、结果、历史栏、灯箱、继续修改、设置弹窗、提示条）。派生值（尺寸、时长范围、占比文案等）用读取 `state` 的纯函数（如 `displayedSize()`、`durationRange()`、`sizeNote()`），组件模板直接调用即可获得响应式更新。
- **组件边界**：`ParamPanel.vue`（左侧表单与上传/拖拽）、`ResultArea.vue` + `ResultCard.vue` + `MediaView.vue`（空状态、占位进度卡、图片/真实视频/mock 关键帧播放器）、`HistoryRail.vue`、`LightboxModal.vue`、`RefineModal.vue`、`SettingsModal.vue`、`SaveSkillModal.vue`、`DeleteSkillModal.vue`、`ToastBar.vue`。组件内不做跨组件 DOM 查询；需要联动时改 `state` 或调用 `state.js` 的动作。
- **提示词 Skill 字段**：`state.skills` 由 `/api/config` 下发；`state.skill`（空=不使用）与 `state.skillStyle` 随草稿保存/恢复，`applyStoredDraft()` 先保留 draft 里的值，`loadConfig()` 拿到 Skill 列表后再校验（不在列表里的 id 会被清空）；`buildParams()` 仅在文生图/图生图请求里带 `skill` 与 `skillStyle`。`reuseParams()` 会回填这两项；「继续修改」固定 `style:"none"` 不使用 Skill。
- **存为自定义 Skill**：`state.skillSave = { open, saving, name, description, error }` 控制 `SaveSkillModal.vue`；`ParamPanel.vue` 的「存为 Skill」调用 `openSkillSave()`（描述为空时只提示不弹窗）→ `saveSkill()` 经 `api.createSkill()` 发 `POST /api/skills`（带 `X-Tatum-Local: 1`），成功后用返回的 `skills` 整体替换 `state.skills` 并把 `state.skill` 指向新 Skill。`onSkillChange()` 选中自定义 Skill（`skill.custom && skill.preset`）时由 `applyCustomSkillPreset()` 自动带入风格/风格锁定/负向词/画幅，**描述仅在当前为空时回填**，已有描述则保留并 toast 说明；`fillSkillPrompt()` 供提示下方的「填入保存的描述」按钮一键回填。批量页 `BatchApp.vue` 的 `onSkillChange()` 做同款带入（不改画幅，描述为空才回填）。
- **删除自定义 Skill**：`state.skillDelete = { open, deleting, target, error }` 控制 `DeleteSkillModal.vue`；仅当左侧「提示词 Skill」选中的是自定义 Skill 时，`ParamPanel.vue` 标题右侧才显示红色「删除 Skill」按钮（`openSkillDelete()` 拒绝内置 Skill 与未选中情况），确认弹窗展示名称/简介与本机 `skills/<id>/` 目录并提示不可恢复；`confirmSkillDelete()` 经 `api.deleteSkill()` 发 `DELETE /api/skills/<id>`（带 `X-Tatum-Local: 1`），成功后用返回的 `skills` 整体替换 `state.skills`，若删的是当前选中项则把 `state.skill` 置空（草稿随之保存），弹窗内 Esc 关闭、Enter 确认（`CreateApp.vue` 键盘与滚动锁已接入）。
- **自定义 Skill 契约**：`createSkill()` 生成 `skills/custom-<slug>/SKILL.md`（frontmatter：`name/title/description/custom/style/style_prompt/skill_style/negative/ratio/base_skill/prompt/created`），名称 1–40 字且不可与现有 Skill 重名，`id` 由英文 slug 或 `custom-style` 递增生成；写入后调用 `initSkills(root)` 热重载。注册表条目 `kind: 'custom'`、`custom: true`、`preset` 随 `listSkills()` 下发；`buildImagePrompt()` 对自定义 Skill 走 `composeCustomBlock()`（七段式结构，当前风格为空时回退 Skill 保存的风格，负向词与 Skill 保存的负向词去重合并）。`baseSkill` 仅记录来源，用于说明，不决定组装逻辑。
- **表单草稿**：`form-draft` 键（IndexedDB `kv`），`initCreateState()` 开始时先恢复草稿，挂载后用 `watch` 深度监听表单字段 × 450ms 防抖写入；`resetParams()` 期间用 `draft.paused` 抑制写入，写完后再恢复。重置入口按钮（`reset-icon`）→ `onResetClick()`：不弹确认框，`resetParams()` 把全部用户可改参数恢复默认（模式回 `text2image`、`ratios` 回 `DEFAULT_RATIOS`、`customSize` 置空、描述/负向词/风格/Skill/数量 2/种子/强度 0.65/分辨率 720p/时长取配置默认/参考图/首帧图全部清空），并同步重置草稿。
- **画幅偏好**：按模式存 `state.ratios`（文生图默认 `1:1`，图生图默认 `source`，图生视频 / 文生视频默认 `16:9`）；改画幅统一走 `setRatio()`，`selectMode()` 负责进出模式时记忆/恢复。
- **视频类模式**：`state.js` 的 `isVideoMode(mode = state.mode)` 统一判断 `image2video` / `text2video`；`ParamPanel.vue` 对两者隐藏尺寸、数量、随机种子、负向词与风格 Skill，只显示画幅、时长、分辨率；仅 `image2video` 显示首帧图上传。历史/灯箱模式标签按 `item.mode` 区分「文生视频」「图生视频」，`reuseParams()` 同步回填对应模式。
- **视频分辨率档位**：服务商可导出 `videoResolutions`（函数或数组，小写档位）；`ark` 按当前视频模型返回（2.0/2.5 标准版 `480p/720p/1080p/4k`，fast/mini/flash 仅 `480p/720p`，1.0 系列 `480p/720p/1080p`）；`server.mjs` 在 `/api/config` 的 `video.resolutions` 下发并在 `runTask` 归整，`ark.video()` 兜底；前端 `ParamPanel.vue` 读 `videoResolutions()` 渲染按钮，`state.js` 的 `normalizeResolution()` 在 `loadConfig()`、`reuseParams()`、`buildParams()` 中把不支持的值回退 `720p`。
- **尺寸框**：输入文本存 `state.sizeInput`，`onSizeInput/onSizeChange → commitSizeInputs()` 承担「两格合法才切自定义尺寸、失焦补齐另一格、越界收敛」；`watch` 在画幅/参考图/服务商变化时调用 `syncSizeInputs()`。
- **继续修改这张图**：`openRefine(item)` 先把底图转 dataURL（`itemToRefBase()`，SVG 先栅格化），**再关灯箱**（历史项 blob URL 会被回收）；请求固定 `image2image + ratio:'source' + style:'none' + refImages:[底图]`，产物 `params.refine = { baseId }` 且隐藏「再来一张」。弹窗内表单直接绑定 `state.refine`。
- **灯箱 / 历史**：`openLightbox(item, source)`；历史项打开与关闭时创建的 blob URL 记录在 `tempUrls`，`closeLightbox()` 统一回收；历史栏缩略图 URL 由 `loadRail()` 统一管理，重载时先释放旧 URL。
- **设置弹窗**：`openSettings()` 拉取 `/api/settings` 后把每个模式（图片=openai、视频=ark）的表单值（key 留空、baseUrl、模型下拉/自定义）写入 `state.settings.form`；`applySettings()` 读取并提交 `{ image, video, providers }`，保存成功后 `loadConfig()` 热刷新；清除密钥走 `clearProviderKey(pid)`。
- **启动顺序**：`main.js` 先 `await initCreateState()`（恢复草稿 → 起 watcher → 加载 `/api/config` → 历史栏 → 保存位置 → 草稿恢复后的模式回落与参考图尺寸补齐），完成后再挂载，避免默认值闪现。

### 4.4 浏览器存储（`public/js/store.js`）

- IndexedDB 库名固定 `vision-studio`（历史原因，**改名会丢已有作品**）。
- 两个仓：`items`（作品记录，保留上限 120 条）与 `kv`（偏好：`form-draft` 等）。
- 作品、草稿只存本地，不做账号与云同步；不要用 `localStorage` 存图片数据。
- 历史记录每条会保存 `params.refImages`，占用较大，参考图压缩（前端到 1536px）是必要的。

### 4.5 下载与保存位置（`public/js/saver.js`）

- 默认：`state.saveDirName` 为空，走浏览器下载（`ui.downloadUrl`）。
- 指定文件夹：由本地服务弹出系统选择框（`/api/save-folder/pick`），之后下载通过 `/api/save-file` 把 blob 交给服务端流式落盘（上限 512MB，同名自动追加 `-2`、`-3`），路径存 `SAVE_DIR`。
- 选择框互斥与恢复：`PICKER_SCRIPT` 用一个不可见的置顶 WinForms 窗口作 owner 再 `ShowDialog($owner)`，并用 WinForms Timer（300ms）在对话框整个打开期间持续通过 Win32 `SetWindowPos(HWND_TOPMOST)` 强制置顶，前 8 次同时 `BringWindowToTop` + `SetForegroundWindow` 提到前台（后台进程启动的对话框 owner 置顶可能失效、中途也可能被系统取消置顶，表现为「一直打不开」）；输出结果后立即 `[Environment]::Exit(0)`。服务端用 `activePicker` 记录当前子进程，不再返回 409：新选择请求到来时先 `cancelActivePicker()`（置取消标记并 `kill`，旧请求按取消返回，最多等 1 秒），再启动新选择框；`spawnPicker` 内也会先取消残留的旧进程，避免快速双击产生孤儿对话框。前端选择按钮在请求进行中仍可再次点击（批量页 `pickSeq`、设置页 `savePickSeq` 序号防并发串台），用于旧窗口丢失时重新弹出；批量页按钮在请求进行中显示「正在打开…」。

### 4.6 本机接口安全边界

以下接口必须同时满足「回环地址」且带请求头 `X-Tatum-Local: 1`（`isLocalAppRequest()`）：

- `/api/save-folder`、`/api/save-folder/pick`、`/api/save-folder/reset`、`/api/save-file`
- `/api/batch` 及其全部子路由
- `POST /api/skills`（写入 `skills/custom-*/SKILL.md` 并热重载）
- `DELETE /api/skills/<id>`（仅删除 `skills/` 下一层、frontmatter `custom: true` 的自定义 Skill 目录并热重载；内置 Skill 与越界路径拒绝）

新增任何能读写本机文件或启动系统进程的接口，都沿用同一校验，不要放宽到「仅靠端口只监听 127.0.0.1」。

### 4.7 图标

- `index.html` 的 `<!-- ICONS:START --> ... <!-- ICONS:END -->` 之间是生成的 sprite，**不要手改**。新增/更换图标：在 `scripts/sync-icons.mjs` 的 `MAP` 增改 `'i-xxx': 'phosphor-name'`，运行 `npm run icons`，再在页面里 `<use href="#i-xxx"/>`。
- `batch.html` 不加载上述 sprite，自带一份只含所需 symbol 的小集合；给批量页加图标时两处都要补。

## 5. 常见改动怎么做

**新增一个前端参数**（以视频时长为例）

1. 在 `public/js/create/state.js` 的 `state` 默认值、`applyStoredDraft()`、`draftPayload()`、`resetParams()` 里处理新字段；
2. 在 `ParamPanel.vue` 输出控件并绑定 `state` 字段（草稿会由深度 `watch` 自动防抖保存；需要跨组件填入时改 `state` 并递增 `focusPromptNonce` 之类的触发器）；
3. `buildParams()` 里带上字段；参数回填 `reuseParams()` 里还原；
4. `server.mjs` 的 `normalize()` 做类型与宽松范围校验；
5. 范围/能力若随模型变化，由服务商导出 → `/api/config` 下发 → 前端读取并归整，不写死。

**新增一种接口协议**

1. `providers/` 新建 `<id>.mjs`，按 §4.1 导出；
2. 登记到 `providers/index.mjs` 的 `REGISTRY`；
3. 在 `lib/settings.mjs` 的 `PROVIDER_FIELDS` 与 `EDITABLE` 补字段；
4. 在设置说明中写清请求与响应格式要求，并移除适配器已有默认模型 ID；
5. 跑通一次 `node server.mjs` 后确认 `/api/config` 的 `configured`、`supports`、`video.duration`、`video.resolutions` 正确。

**新增一个 API**

1. 在 `server.mjs` 顶部辅助函数（读 body、JSON 响应、鉴权）基础上写路由，按现有顺序放在对应区块（配置/保存/批量/生成）；
2. 本机能力类接口先过 `isLocalAppRequest()`；
3. 前端封装进 `public/js/api.js`（或 `saver.js`；批量页接口直接写在 `BatchApp.vue` 的 `api()` 中）统一错误处理；
4. 前端不直连任何厂商域名，所有出网调用只发生在 `providers/` 或 `lib/batch.mjs`。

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

`GET /api/task/:id` 返回：`{ id, status, stage, progress, items, error, provider, kind }`；`items` 每项含 `kind`、`mime`、`dataUrl`、尺寸/时长等，前端据此写入 IndexedDB。

## 7. 已知限制（不要当成 bug 重复排查）

- 服务端任务在内存中，重启丢进行中的任务；批量进度落盘可续跑。
- 无账号、无云同步、无多人协作；数据仅本机。
- 提示词 Skill 只作用于图片请求的 `prompt`：服务端读取 `skills/<id>/SKILL.md` 与 references 仅作说明/来源展示，不执行脚本、不自动请求 Skill 描述里的外部接口；`gpt-images` 的 `official-spec.md` 是上游快照，硬参数以当前服务商为准。自定义 Skill 由 `POST /api/skills` 从当前描述/参数生成（不做模型改写），可由 `DELETE /api/skills/<id>` 删除，文件写入/删除后当前进程热重载；`deleteSkill()` 只接受注册表中 `custom: true` 的 Skill，且目标必须是 `skills/` 的直接子目录（用 `path.relative` 校验），拒绝删除内置 Skill 与任何越界路径。
- mock 模式的「视频」是 8 张 SVG 关键帧循环，不是真实 mp4；mock 仅在显式配置时使用，不展示在设置选项里。
- 图片适配器按 OpenAI Images API 的请求与响应格式工作，模型 ID 与接口地址由用户填写。API 兼容服务实际支持的编辑参数与尺寸档位可能不同。
- 方舟不支持参考强度参数；视频时长范围按模型 ID 推断，第三方中转可能更窄，以接口报错为准。
- 系统文件夹选择框仅 Windows 支持，批量处理的输入目录也可直接粘贴本机绝对路径。
- 前端页面均为 Vue 3 单文件组件（创作页 `public/js/create/`、批量页 `public/js/batch/`、视频编辑页 `public/js/video/`）；创作页采用「共享 reactive state + 组件只读渲染」的组织方式，新增交互优先改 `state.js` 动作而不是在组件里操作 DOM。
- 前端源码改动后：开发模式由 Vite 即时生效；生产模式必须重新 `npm run build`，否则 `dist/` 仍是旧版本。`vite.config.js` 中 `emptyOutDir: false` 是规避本机回收站删除钩子超时（`[safe-delete] ETIMEDOUT`）；需要干净产物时先手动删除 `dist/` 再构建。
- 服务器路由为手写 `if` 链、`server.mjs` 近千行、`styles.css` 近 2350 行；创作页 `state.js` 约 1000 行承担全部业务逻辑，组件只做展示与事件转发。这是当前已接受的形态，局部改动请遵循上文约定，不要顺手重排无关代码。

## 8. 改动守则

1. 改前先定位所属区块与契约（§4）；改完 `node --check` 服务端脚本、`npm run build` 验证前端可构建（含 Vue 模板编译），再做一次实际运行验证：服务端改动看 `/api/config` 与真实/模拟流程，页面改动看 `npm run dev` 下页面与控制台。
2. 作品历史只存 IndexedDB，前端不直连厂商，本机接口必须带鉴权头，密钥不明文外泄。
3. 改动涉及结构、约定、技术栈时，更新本文件与 README 对应描述。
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
