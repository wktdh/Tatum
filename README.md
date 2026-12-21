# Tatum

Tatum 是一个在本机运行、通过浏览器操作的 AI 图片与视频创作工具。你可以输入文字生成图片、上传已有图片继续修改，也可以对整个文件夹的图片统一换风格、调整背景或修改角色外观，并通过文字或首帧图片生成视频。

适合游戏开发者、美术设计师、内容创作者，以及需要反复修改和批量处理图片的人。Windows 用户下载便携版后即可启动，模型 API Key、接口地址与模型 ID 可在界面中配置。

## 可以用来做什么

| 想完成的事情 | 使用功能 | 示例 |
| --- | --- | --- |
| 从描述制作图片素材 | 文生图 | 角色头像、插画、海报背景、场景概念图 |
| 在已有图片上继续创作 | 图生图 | 修改服装、替换背景、调整配色、转换绘画风格 |
| 统一处理一批素材 | 批量处理文件夹 | 为一组游戏头像统一画风，为整批商品图调整背景 |
| 修改已经生成的作品 | 继续修改这张图 | 保留角色外观，只调整某一处服饰或背景 |
| 编辑本地图片文件 | 图片编辑 | 裁剪、旋转、调整色彩明暗、加文字标记并导出 |
| 复用一套创作要求 | 提示词 Skill 与风格锁定 | 保存常用角色风格、配色和负向词，应用到下一组素材 |
| 用文字制作短视频 | 文生视频 | 描述场景、动作和运镜，生成视频片段 |
| 让静态图片动起来 | 图生视频 | 上传角色图或场景图作为首帧，添加动作和镜头描述 |
| 修改已有视频 | 视频编辑 | 裁剪、拼接、变速、画幅调整、配乐、添加文字并导出 MP4 |

### 示例一 · 批量制作同一画风的角色头像

把需要处理的头像放进一个文件夹，打开顶栏的批量处理页，选择输入与输出文件夹，填写共用提示词。例如下面这段文字。

> 将这些角色统一为明亮的卡通游戏头像，保留各自的性别和主要外貌特征，服饰与发型各不相同，背景统一为浅灰色，主体居中。

可以先“试跑 10 张”查看效果，再处理整批图片。每张图片独立生成，按原图尺寸输出，结果保留子文件夹结构。处理过程中可以查看缩略图，点击后放大对比原图和处理结果，任务支持暂停、继续、失败重试与断点续跑。

### 示例二 · 在生成结果上继续统一修改

单张作品可以点击“继续修改这张图”，填写本轮调整要求。例如“保留人物和构图，把背景改为浅灰色”。

整批作品可以把**上一轮的输出文件夹设为本轮输入文件夹**，另选一个新输出文件夹，再填写本轮提示词并开始处理。每一轮都能继续使用上一轮结果作为底图。

“重置队列”会清空当前任务记录和预览。图片文件保存在输出文件夹，后续仍可选作输入。

### 示例三 · 制作图片或视频创意草稿

在文生图页描述主体、场景、光线和画风，生成候选画面后继续修改。需要视频时，可以在文生视频页直接描述动作与镜头，也可以把图片上传到图生视频页作为首帧，例如“镜头缓慢推进，微风吹动人物头发，背景光线柔和变化”。

### 示例四 · 剪辑生成的视频或本地视频

打开顶栏“视频编辑”，导入本地视频；也可以在生成结果或历史记录的视频预览中点击“编辑视频”。

1. 在片段时间线中选择视频，设置开始/结束时间、播放速度，使用箭头调整拼接顺序，也可复制或移除片段。
2. 在“画面”中选择横屏、竖屏或方形，完整显示或居中裁切，并调整每段的旋转和水平镜像。
3. 在“声音”中调整每段原声音量、静音或添加背景音乐。配乐时长不足会循环。
4. 在“文字”中添加标题或字幕，设置颜色、字号、位置及成片中的出现时间。
5. 点击“生成完整预览”检查拼接、配乐和文字的实际效果，再按需要选择 480p / 720p / 1080p 短边分辨率与画质，导出 MP4（H.264 + AAC，30 fps）。

片段预览用于选取时间范围；旋转与画幅为示意，完整效果以生成的预览或成片为准。编辑在本机通过 FFmpeg 完成，不需要模型配置，不产生模型调用费用。导入文件单个上限 2 GB，项目最多 30 个片段，成片最长 4 小时；浏览器无法预览的编码仍可尝试导出为兼容的 MP4。

素材及每次导出的新文件保存在 `data/video/`，macOS 位于 `~/Library/Application Support/Tatum/data/video/`。编辑草稿保存在当前浏览器，刷新后可恢复；运行中的导出任务在服务重启后会停止。新建项目只清空当前片段和文字，素材库与已导出文件保留。可以在“最近导出”中下载或继续编辑。

### 示例五 · 快速修改本地图片

打开“图片编辑”，导入 PNG、JPEG 或 WebP 图片。可自由或按常见比例裁剪，旋转和翻转，改变图片尺寸或扩展画布；通过亮度、对比度、饱和度、色温、色调、曝光、高光、阴影和锐化调整画面，并添加文字、箭头、矩形和圆形。修复笔刷与取样填补可按住 Alt 在干净区域取样，再涂抹瑕疵或框选要填补的区域。支持撤销/重做以及 PNG、JPEG、WebP 导出，可调节 JPEG/WebP 质量。所有处理在浏览器本机完成，不需要模型或 API Key，原文件不变。单张最多 2400 万像素。

## 模型与数据如何使用

图片功能使用兼容 OpenAI Images API 的接口，视频功能使用兼容火山方舟视频 API 的接口。可填写提供相同接口格式的服务商地址与自己的模型 ID。首次使用不预选模型。使用者需要提供对应 API Key，生成费用由模型服务商收取，批量处理按图片逐张调用。实际生成效果和视频规格取决于所配置的模型与接口。

程序在本机运行，API Key 与设置保存在本机 `data/`，作品历史保存在当前浏览器的 IndexedDB，批量结果直接写入指定输出文件夹。生成时，提示词和参考图片会发送给你配置的模型服务商。

## Windows 下载与使用

前往 [Releases](https://github.com/wktdh/Tatum/releases/latest) 下载 `Tatum-portable-win-x64.zip`，完整解压后双击其中的 `Tatum.exe`。适用于 Windows x64，无需安装 Node.js。

程序启动后会打开浏览器，通过本机地址 `http://localhost:5173` 操作。使用期间保持程序窗口开启，也可以为 EXE 创建桌面快捷方式。EXE 需要与同级 `dist/`、`node_modules/`、`skills/`、`bin/` 和 `licenses/` 配套使用。

首次使用时在右上角设置中填写自己的 API Key、兼容接口地址与模型 ID，生成时需要联网调用模型服务。程序不预设模型，用户可只配置需要的图片或视频接口。发布包的配置和任务记录从空白开始，作品历史保存在使用者自己的浏览器中。配置保存在程序同级 `data/`，更新时请保留该目录和自行创建的 `skills/custom-*/`。

## macOS 下载与使用

在 [Releases](https://github.com/wktdh/Tatum/releases/latest) 下载对应芯片版本的 DMG：Apple 芯片选 `Tatum-macos-arm64.dmg`，Intel 芯片选 `Tatum-macos-x64.dmg`。打开 DMG，将 Tatum 拖到 Applications 后启动。首次启动若 macOS 提示无法验证开发者，在 Finder 中按住 Control 点按 Tatum，选择“打开”。

macOS 版启动后会自动打开浏览器，Tatum 窗口用于查看运行状态和退出服务。设置和作品配置保存在 `~/Library/Application Support/Tatum`。

## 功能与实现说明

- 本地网页应用：后端为 Node 服务，图片处理使用 sharp，视频处理使用 FFmpeg / FFprobe；前端为 **Vue 3 + Vite**
- 技术栈、目录职责、模块契约与开发约定见 **[ARCHITECTURE.md](./ARCHITECTURE.md)**（改代码前先读）
- 图标使用 **Phosphor Icons**（MIT 许可）regular 字重官方 SVG，内联 sprite 离线可用；需要新增图标时在 `scripts/sync-icons.mjs` 的映射表里加一项并运行 `npm run icons`
- **自定义模型接口**：图片接入兼容 OpenAI Images API 的服务商，视频接入兼容火山方舟视频 API 的服务商；自行填写接口地址、API Key 和模型 ID，应用不预选模型
- 作品历史自动保存在**浏览器本地**（IndexedDB），批量结果保存到指定本地文件夹
- 支持上传参考图 / 首帧图（自动压缩到 1536px）、批量生成、风格预设、提示词 Skill、参数回填、一键下载
- **提示词 Skill（多张风格统一）**：已内置 GitHub 开源 Skill [`gpt-images`](https://github.com/lukasersil/gpt-images)（MIT），文件放在 `skills/gpt-images/`。在创作页或批量页的「提示词 Skill」中选择后，服务端会按七段式结构（USE / SUBJECT / LIGHT & STYLE / AVOID）组装提示词，并把「画面风格 + 风格锁定」固定在同一段 `LIGHT & STYLE` 里；风格锁定会随草稿保存，同一组参数生成多张或整批出图时画风更统一。只读取 Skill 文本，不执行其中的任何脚本。**也可以「存为 Skill」**：在创作页左侧「提示词 Skill」右上角点「存为 Skill」，给当前描述、画面风格、风格锁定、负向词与画幅取名并保存（写入 `skills/custom-*/SKILL.md`）；下次选中该 Skill 会自动带入保存的描述与参数（已有新描述时只套画风、不覆盖描述），也可点「填入保存的描述」一键回填，批量页同样可选。选中自定义 Skill 后，同一位置会多出红色 **「删除 Skill」** 按钮：确认后永久移除 `skills/` 下对应的自定义目录（内置 Skill 不可删除，删除后下拉同步刷新）。
- 图生图**默认画幅即为「原图尺寸 · 跟随参考图」**，也可切换为固定比例；配合「逐张处理」时每张参考图各出一张、各按自己的原始像素输出（切到其他模式再切回会恢复你上次在该模式选的画幅）
- **可手填输出尺寸**：文生图 / 图生图在「画幅比例」下方有「尺寸」宽 × 高输入框（64–4096 px）。输入框始终带默认值：预设画幅按当前服务商档位（如 1:1 → 1024×1024、16:9 → 1280×720）、图生图「原图尺寸」跟随参考图、自定义兜底 1024×1024，清空后也显示默认占位；直接改宽或高会自动切到「自定义尺寸」并记住该值，只留一格为空时按画幅比例/当前值补齐。实际输出以服务商能力为准（OpenAI 仅三档固定尺寸，会按宽高比取最接近一档并在输入框右侧提示实际输出尺寸）
- **可指定作品保存文件夹**：默认走浏览器下载目录，也可在结果区头部或设置里选一个本地文件夹，之后点「下载」直接写入该文件夹（不再弹保存框，也没有浏览器授权确认弹窗）
- **批量处理文件夹**：顶栏面板图标进入 `/batch`，选定输入 / 输出文件夹，由本地服务按同一套提示词与参数并发逐张处理（默认 6 路，可调 2–10 路；可选「提示词 Skill + 风格锁定」让整批共用同一套画风），支持 429 自动退避重试、暂停 / 继续、失败单独重试与断点续跑，适合成百上千张图片的批处理
- **文生视频**：独立页签，只填描述即可生成视频（不带首帧图）；与图生视频共用视频模型、时长与分辨率参数，结果与历史记录标注为「文生视频」。
- **视频时长可自定义**：文生视频 / 图生视频的「视频时长」保留 5 秒 / 10 秒 / 30 秒快捷按钮（30 秒仅当前模型上限足够时可选，否则置灰并提示上限），旁边可直接填写自定义整数秒；允许范围随当前视频模型变化（Seedance 2.0 为 4–15 秒、2.5 为 4–30 秒、1.0 为 2–12 秒），超范围会在失焦或提交时归整到边界值
- **继续修改单张作品**：任意生成结果（含历史记录）的卡片或灯箱里有「继续修改这张图」按钮，以该图为底图、在独立弹窗里只描述要改的那一处；不复用左侧面板的描述、风格与参考图，固定原图尺寸，可链式反复微调
- **表单草稿自动保存**：左侧模式、描述、负向词、风格、提示词 Skill 与风格锁定、各模式画幅、自定义尺寸、数量、种子、强度、逐张处理、参考图与首帧图会防抖写入 IndexedDB（键 `form-draft`），刷新或重开页面自动恢复并提示「已恢复上次的参数与参考图」；模式切换栏右侧的图标按钮可一键把所有参数恢复默认（模式回到文生图、画幅回到该模式默认、自定义尺寸清空，描述/参考图等全部清空）并清掉草稿，不弹确认框

## 快速开始

```bash
cd tatum
npm install              # 首次：安装依赖并下载 FFmpeg 视频引擎
npm run dev              # 开发模式：打开 http://localhost:5173（Vite HMR，/api 代理到 5174 的 Node 服务）

# 生产模式（不使用热更新）：
npm run build            # 前端构建到 dist/
npm start                # 启动 node server.mjs，打开 http://localhost:5173
```

- `.env` 里的 `PORT` 是**生产模式** Node 服务的端口（默认 5173）；开发模式下 API 服务固定跑在 5174（可用 `TATUM_API_PORT` 覆盖），页面由 Vite 在 5173 / `TATUM_WEB_PORT` 提供。
- 开发模式由 `scripts/dev.mjs` 同时拉起 Vite 与 `node --watch server.mjs`：改 `public/` 下的 Vue / CSS / JS 由 Vite 热更新；改 `server.mjs`、`lib/`、`providers/` 自动重启后端。
- 生产模式下服务端只托管 `dist/` 构建产物；若还没有构建，访问页面会看到「前端尚未构建」的提示并给出命令。改动前端源码后需重新 `npm run build`。

需要 Node.js 18+。后端使用 `sharp` 处理图片，`ffmpeg-static` 与 `@ffprobe-installer/ffprobe` 提供各平台视频引擎。首次安装需要下载引擎二进制；若 npm 提示需要允许安装脚本，应允许 `ffmpeg-static` 的安装脚本并确认引擎下载成功。前端依赖 `vue` 与构建期的 `vite`、`@vitejs/plugin-vue`。

运行 `npm run test:video` 可以验证真实视频裁剪、拼接、变速、文字、配乐、导出、取消及媒体 Range 接口。测试素材和结果位于临时目录，测试结束自动清理。

视频引擎采用 GPL 构建，以独立进程调用；分发包包含 `licenses/ffmpeg/` 中的许可证、上游及源码/构建信息。FFmpeg 来自 [ffmpeg-static b6.1.1](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1)，FFprobe 的平台构建来源见随包元数据。修改或重新分发二进制时需遵守其对应许可证。

### 打包成 Windows 便携版 exe

```bash
npm run build:exe
```

产物在 `release/Tatum/`（同时生成 `release/Tatum-portable-win-x64.zip` 方便分发）：

- `Tatum.exe`：Node 22 SEA 单可执行文件（内置打包后的后端），双击后启动本地服务并自动打开默认浏览器；
- 同级必须保留 `dist/`、`skills/`、`node_modules/`（sharp 及其运行依赖）、`bin/`（FFmpeg / FFprobe）、`licenses/` 与可写的 `data/`；`使用说明.txt` 随包附带。

实现见 `scripts/build-exe.mjs`：`vite build` → esbuild 把后端打成单文件 CJS → Node `--experimental-sea-config` + `postject` 注入 `Tatum.exe` → 复制运行目录。`lib/resize.mjs` 在打包模式下用 `createRequire` 从 exe 所在目录加载 `sharp`；`server.mjs` 用 `__TATUM_PACKAGED__`（esbuild define）判断打包环境，`ROOT` 取 exe 所在目录，可用 `TATUM_ROOT` 覆盖；设置 `TATUM_NO_OPEN=1` 可禁用自动打开浏览器。打包后的 exe 为无签名程序，首次运行可能出现 SmartScreen 提示；运行时保持控制台窗口开启，关闭即停止服务。

应用不预设模型 ID。请先确认服务商支持对应的图片或视频 API 格式，再在右上角设置中填写接口地址、API Key 和模型 ID。

## 作品保存位置

默认情况下，点击作品上的「下载」会走浏览器默认下载目录（通常是系统「下载」文件夹）。要固定保存到自定义位置：

1. 点结果区头部右侧的文件夹按钮（默认显示「下载目录」），或打开右上角齿轮 → 设置弹窗底部「作品保存位置」→「选择文件夹」；
2. 本地 Node 服务会调起系统原生文件夹选择框，选定文件夹即可，**不会出现浏览器「允许此网站修改文件？」的授权确认弹窗**；
3. 之后每次点「下载」都会由本地服务直接写入该文件夹，不再弹出保存框；同名文件自动追加 `-2`、`-3` 序号，不会覆盖。保存成功后会提示实际落盘的文件名。

说明：

- 文件夹选择与写入都由本地 Node 服务完成（Windows 下通过 PowerShell + 系统对话框），因此不依赖浏览器的 File System Access API，也没有站点授权弹窗。
- `/api/save-folder*` 与 `/api/save-file` 接口只接受本机回环地址并校验 `X-Tatum-Local` 请求头，跨站页面或局域网其他设备无法调用。
- 文件夹路径保存在 `data/settings.json` 的 `SAVE_DIR` 字段中，刷新页面或重启服务后仍然有效；仅对本机生效。
- 随时可在设置弹窗里「恢复默认」，或点文件夹按钮更换目录。原文件夹被移动/删除时，下载会自动回退到浏览器下载目录并提示重新指定。
- 非 Windows 系统暂不支持由服务端弹出文件夹选择框，会提示改用浏览器下载目录。

## 批量处理文件夹

单次页面生成受 OpenAI `images/edits` 每轮 4 张参考图与串行调用的限制，处理成百上千张图片时请使用批量处理页：点击顶栏面板图标，或直接打开 `http://localhost:5173/batch`。

1. **设置输入文件夹**：点击「选择输入」，或把完整文件夹路径粘贴到输入框后点击「应用」。服务端会校验目录能否读取，开始批量处理时递归扫描其中的 png / jpg / jpeg / webp（跳过隐藏文件与输出目录），保留子文件夹结构；
2. **选择输出文件夹**：可留空，默认写入「输入文件夹 / tatum-batch-out」；输出目录不能与输入目录相同；
3. **填写提示词和参数**：所有图片共用提示词、负向词、风格、提示词 Skill / 风格锁定与改写幅度；每张图片独立调用一次模型，按原图尺寸适配输出；并发数默认 6 路，可调 2–10 路；
4. 点「试跑 10 张」可先验证单张效果、耗时与费用，再点「开始批量处理」全量运行；任务运行中可随时暂停，进行中的图片会跑完并保存。

说明：

- 状态保存在 `data/batch.json`：每张图片的处理结果、耗时与错误都会落盘，服务重启或暂停后点「继续」从未完成的部分接着跑，已完成图片自动跳过，不会重复计费；失败图片自动重试最多 4 次（对 429 / 5xx / 网络错误退避重试），仍失败的可在「失败原因汇总」查看并点「重试失败」。
- 输出文件保留输入目录结构，扩展名按返回格式确定（通常为 `.png`），同名时自动追加 `-2`、`-3`，不会覆盖原图。
- 批量任务按张计费，费用取决于服务商与模型档位；`/api/batch*` 接口仅接受本机回环地址并校验 `X-Tatum-Local` 请求头。
- 输出文件名与已有文件同名不会覆盖：同一输入目录再次启动只补充新文件；如需重跑全部图片，先「重置队列」。

## 接入模型接口

点击顶栏右上角齿轮，按需配置图片或视频模型。至少填写一个模型 ID，另一个模式可以留空。

**方式一：界面配置（推荐，无需重启）**

点顶栏右上角齿轮 → 设置弹窗切换「图片模型」「视频模型」，填写对应接口地址、API Key 与服务商提供的模型 ID，再保存并应用。

- 图片接口需兼容 OpenAI 的 `/images/generations` 与 `/images/edits`；视频接口需兼容火山方舟的视频生成与任务查询 API。模型 ID 不预设，具体支持能力取决于服务商的兼容实现。仅兼容 OpenAI 聊天补全接口的服务商不能直接用作图像接口。
- 配置写入 `data/settings.json`（已在 `.gitignore` 中），优先级高于 `.env`；密钥在界面上只显示打码片段，不会回传到页面。保存后顶栏徽标立即变为「图片 … · 视频 …」，未配置密钥时会显示「待配置」。

**方式二：`.env`**

```bash
cp .env.example .env
```

```ini
# 填写服务商支持的模型 ID；应用不预设模型
OPENAI_API_KEY=你的 OpenAI Key
OPENAI_BASE_URL=https://api.openai.com/v1
OPENAI_IMAGE_MODEL=你的图片模型 ID
ARK_API_KEY=你的方舟 API Key
ARK_BASE_URL=https://ark.cn-beijing.volces.com/api/v3
ARK_VIDEO_MODEL=你的视频模型 ID
```

`data/settings.json` 中的同名项会覆盖 `.env`，两者冲突时以界面保存的为准。

> 模型 ID 以所使用服务商控制台提供的值为准。
> 费用与响应速度由服务商和模型决定，生成过程会显示任务进度。

内置的接口协议：

| 用途 | 服务商 | 说明 |
| --- | --- | --- |
| 图片模型 | OpenAI Images API 兼容接口 | 文生图 / 图生图；填写兼容接口地址及服务商模型 ID |
| 视频模型 | 方舟视频 API 兼容接口 | 文生视频 / 图生视频；填写兼容接口地址及服务商模型 ID |

> `providers/mock.mjs` 仅作为离线调试兜底保留，设置面板不再展示。

## 适配层设计

浏览器不直连模型服务，所有请求经本地 Node 代理转发，API Key 只存在于服务端（`data/settings.json` 或 `.env`）。这样既避免 Key 泄漏，也绕开了各家接口的 CORS 限制。

调用链路：

```
浏览器 ──POST /api/generate──▶ 本地服务创建任务 ──▶ provider.images() / provider.video()
   ▲                                                          │
   └────GET /api/task/:id 轮询进度与结果 ◀── onProgress(stage, pct) ┘
```

因为模拟服务商也走同一套任务、轮询、进度回调，所以切换到真实模型时**界面代码零改动**。

运行期配置由 `lib/settings.mjs` 统一读取（`data/settings.json` 优先，`.env` 兜底），图片与视频的服务商分别由 `IMAGE_PROVIDER` / `VIDEO_PROVIDER` 决定；服务商内部一律用 `getSetting('ARK_API_KEY')` 而不是直接读 `process.env`，因此界面保存后**不用重启**即可生效。

画面风格由 `lib/styles.mjs` 定义，`/api/config` 下发给界面；提示词 Skill 由 `lib/skills.mjs` 从 `skills/<id>/SKILL.md` 加载（兼容 Agent Skills frontmatter），`/api/config` 的 `skills` 字段下发给界面。服务端在调用模型前统一走 `buildImagePrompt()`：未选 Skill 时保持把风格描述拼到用户提示词之后（`applyStyle`）；选中 `gpt-images` 时按七段式结构组装，并把画面风格与「风格锁定」放进固定的 `LIGHT & STYLE` 块；选中自定义 Skill（`custom: true`）时同样按七段式块组装，并用 Skill 保存的风格/负向词作为缺省回退。`POST /api/skills`（仅本机）接收 `{ name, description, prompt, negativePrompt, style, skillStyle, ratio, baseSkill }`，由 `createSkill()` 生成 `skills/custom-<slug>/SKILL.md` 并热重载，返回 `{ ok, skill, skills }`；`DELETE /api/skills/<id>`（仅本机）由 `deleteSkill()` 只删除 `skills/` 直接子目录中带 `custom: true` 的自定义 Skill，内置 Skill 与越界路径一律拒绝，返回 `{ ok, id, skills }`。历史记录里仍保留用户原文 + 风格/ Skill 名，便于复用。

### 新增一个服务商

在 `providers/` 下新建文件，导出以下成员，然后在 `providers/index.mjs` 的 `REGISTRY` 里登记即可：

```js
export const id = 'myvendor';
export const label = '我的服务商';
export const supports = { image: true, video: false, imageEdit: true };
export const maxRefImages = 10;                     // 可选：参考图上限，默认 10
export const videoDuration = { min: 4, max: 15 };   // 可选：视频时长范围（整数秒），也可导出函数按当前模型动态返回
export function live() { return Boolean(getSetting('MY_API_KEY')); }   // 是否已配置密钥

// 返回数组，每项 { kind:'image', mime, dataUrl, width?, height? }
export async function images(params, onProgress) {}

// 返回 { kind:'video', mime, dataUrl, duration, poster? }
// 或 { kind:'video', frames:[dataUrl...], duration }（无编码器时用关键帧模拟）
export async function video(params, onProgress) {}
```

密钥从 `lib/settings.mjs` 的 `getSetting('MY_API_KEY')` 读取；如果要让它在界面里可配置，再把对应字段加进 `lib/settings.mjs` 的 `EDITABLE` / `PROVIDER_FIELDS`。若同时支持图片与视频，记得导出 `short`（设置面板里的简称）与 `defaultBaseUrl`（接口地址占位提示）。

`params` 字段：

| 字段 | 说明 |
| --- | --- |
| `prompt` / `negativePrompt` | 正向 / 负向提示词（风格或 Skill 结构由服务端拼接进最终请求） |
| `ratio` | `1:1` `4:3` `3:4` `16:9` `9:16` `21:9` `3:2` `2:3`，或 `source`（跟随参考图原始尺寸，仅图生图） |
| `style` | 风格 id，见 `lib/styles.mjs`；仅作记录，风格文案已在最终请求中 |
| `skill` / `skillStyle` | 提示词 Skill id（`/api/config` 的 `skills`，空=不用）与整批共用的风格锁定文本（≤500 字） |
| `count` | 生成数量 1–10（`perRef` 为真时忽略，改为按参考图数量输出，最多 10 张） |
| `seed` | 空字符串表示随机：服务端会随机生成 0–2147483647 的具体种子并随结果返回，按张顺延；支持种子的服务商（ark / mock）会真正下发，OpenAI 仅记录不生效 |
| `refImages` | 图生图的参考图，`data:image/...;base64,...` 数组，**最多 10 张**（服务商可声明更小的 `maxRefImages`） |
| `refSizes` | 可选，与 `refImages` 同序的 `{width,height}`。前端上传前会把图压到 1536px，这里传用户上传时的真实像素尺寸，`ratio=source` 时优先使用；缺省时服务端自行解析图片头（PNG / JPEG / WebP / GIF） |
| `perRef` | 可选，图生图逐张处理：每张参考图单独调用一次模型，各自出图（配合 `ratio=source` 即各按原尺寸） |
| `strength` | 图生图改写幅度 0.2–0.95 |
| `resolution` / `duration` | 视频分辨率与时长（整数秒）。时长范围由服务商按当前模型决定（Seedance 2.0 为 4–15、2.5 为 4–30、1.0 为 2–12），服务端会把超范围的值归整到边界，前端输入上限随 `/api/config` 的 `video.duration` 同步；视频分辨率档位随 `/api/config` 的 `video.resolutions` 下发（Seedance 2.0 / 2.5 标准版为 480p/720p/1080p/4k，fast / mini / flash 仅 480p/720p，1.0 系列为 480p/720p/1080p），不支持 4K 的模型会自动回落 720p |
| `firstFrame` | 图生视频首帧图（dataURL，仅图生视频模式使用） |

## 目录结构

```
tatum/
├── server.mjs              # 零第三方依赖 HTTP 服务：托管 dist/ 构建产物 + 任务接口
├── vite.config.js          # Vite 配置：root=public，两页入口，/api 代理到 API 端口
├── dist/                   # npm run build 产物（已忽略提交，由 server.mjs 托管）
├── providers/
│   ├── index.mjs           # 服务商注册表
│   ├── mock.mjs            # 模拟服务商（确定性构图）
│   ├── ark.mjs             # 火山方舟 Seedream / Seedance
│   └── openai.mjs          # OpenAI Images API 兼容图片接口
├── lib/
│   ├── env.mjs             # .env 解析
│   ├── settings.mjs        # 运行时配置（data/settings.json 优先，.env 兜底）
│   ├── styles.mjs          # 画面风格预设 + 模型候选项
│   ├── skills.mjs          # 加载 skills/ 下的提示词 Skill，组装统一提示词
│   └── media.mjs           # 比例映射、dataURL 转换
├── skills/
│   └── gpt-images/         # 内置 Skill（MIT，来源 github.com/lukasersil/gpt-images）：SKILL.md + references/
├── data/
│   └── settings.json       # 界面保存的配置（自动生成，已忽略提交）
├── public/                 # 前端源码（Vite root）
│   ├── index.html          # 创作页（图标 sprite + #app 挂载点）
│   ├── batch.html          # 批量处理页（挂载 Vue 组件）
│   ├── styles.css
│   └── js/
│       ├── create/         # 创作页 Vue：main.js + state.js + CreateApp.vue + components/
│       ├── batch/          # 批量页 Vue：main.js + BatchApp.vue
│       └── {api,store,saver,ui}.js
├── scripts/
│   ├── dev.mjs             # npm run dev：同时启动 Vite 与 node --watch server.mjs
│   └── sync-icons.mjs      # 重新生成图标 sprite
└── .env.example
```

## 已知限制

- 参考图最多 10 张（`providers/openai.mjs` 的 `maxRefImages` 为 10，单次生成数量 1–10 张）；「继续修改这张图」同样支持 1–10 张。若所接中转站或上游模型对 `n` / 多图数量限制更小，会按其返回的接口错误提示，此时可改用批量处理页（每张独立调用）或降低数量。
- 批量处理页（`/batch`，源码入口 `public/batch.html`、`lib/batch.mjs`、`public/js/batch/BatchApp.vue`）单张独立调用，不受单次生成数量上限影响。
- 方舟的图像接口没有「参考强度」参数，`strength` 仅作为元数据与模拟服务商使用；真实改写力度通过提示词控制更可靠。
- 模拟模式的视频是 8 张关键帧循环播放，不是编码后的 mp4；切到 `ark` 即为真实视频。
- 视频时长按模型支持范围归整（Seedance 2.0 4–15 秒、2.5 4–30 秒、1.0 2–12 秒）；使用第三方中转或自定义模型 ID 时，若上游实际范围更窄，会按其接口报错提示。
- 历史记录存在浏览器 IndexedDB，最多保留 120 条，清空浏览器数据会丢失；换设备不同步。
- 任务状态保存在服务端内存，重启服务后正在进行的任务会丢失（已保存的作品不受影响）。
- 单次请求体上限 32MB，前端已把上传图压到 1536px 以内。
- 界面保存的配置是**明文**写在 `data/settings.json`（本地单机工具，已在 `.gitignore` 中）；多人共用同一台机器时请注意文件权限。
- 风格是「提示词增强」而不是独立的风格模型：效果取决于所选模型对文字描述的理解，不同风格在同一服务商下的差异强弱不一。
- 提示词 Skill 只把 `skills/` 下的 Markdown 当提示词方法使用，不执行其中任何脚本，也不会自动调用 Skill 里提到的外部 API；`gpt-images` 的参数表是 2026-09-08 的快照，模型 ID / 尺寸等硬限制以你配置的服务商为准。
- 自定义 Skill 保存在本地 `skills/custom-*/SKILL.md`（仅本机接口可写、名称不可重名）；当前没有删除按钮，不再需要时手动删除对应目录并重启/触发服务重载即可。自定义 Skill 的 `SKILL.md` 可手动编辑，改完需重载服务后生效。
- 「原图尺寸」与「自定义尺寸」在不同服务商下的保真程度不同：`ark` 按原比例输出、单边限制 512–4096 并补到 8 的倍数；`openai` 只有 1024²/1536×1024/1024×1536 三档，会取比例最接近的一档（无法精确保尺寸，界面会提示实际输出尺寸）；`mock` 长边上限 3072。共同点是**宽高比始终不变**。
- 「逐张处理」会为每张参考图单独调用一次模型，Token / 计费与耗时按参考图张数成倍增加。
- 「继续修改」的产物记录里只保留来源 id、不重复保存底图数据；因此它不提供「用同样参数再来一张」，想再改一次直接点「继续修改这张图」即可。该功能固定以底图 1 张为参考、不叠加画面风格，改写幅度（`strength`）是对模型的提示权重，实际保持程度仍取决于服务商；兼容图片 API 不一定接收 `strength` 参数。
- 表单草稿按「当前这一组参考图」占空间（dataURL 字符串存 IndexedDB，约 1 字节/字符）：实测单张压缩后约 0.35–1.2 MB，OpenAI 上限 4 张约 2–3 MB、通用上限 10 张约 5–6 MB，细节多的 PNG 可能到 10–15 MB。草稿只覆盖写一份、不随生成累积；但图生图历史记录本身会把参考图存进每条记录的 `params.refImages`（现有设计），历史越多占用越大，必要时可清空历史记录。无痕模式或配额不足时草稿写入会静默失败，不影响正常生成；「重置参数」会把所有参数恢复默认并清空草稿（模式/画幅/尺寸、描述、参考图等全部重置），此后刷新不再恢复之前的参数。
- 指定保存文件夹由本地 Node 服务代选并代写，Windows 下会弹出系统原生文件夹选择框；服务端未运行在桌面会话时无法弹出对话框。该功能仅支持本机访问，不适用于远程部署。
