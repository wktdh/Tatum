# 局部重绘（AI Inpaint）实现设计

> 目标：在图片编辑页对当前画布涂抹选区，输入修改描述，仅重绘选区内容，选区外保持原图不变。
> 范围：本地单实例、登录用户、OpenAI 兼容图片接口（当前唯一图片服务商）。

## 1. 目标与边界

### 首期包含

- 图片编辑页新增「AI 重绘」页签；
- 画笔涂抹 / 橡皮擦 / 撤销笔画 / 清空选区；
- 蒙版半透明预览、画笔光圈大小随缩放变化；
- 修改描述（必填）、重绘变体数量（1–4）、边缘羽化（0–32px）、是否保留选区外像素（默认保留）；
- 复用现有生成任务链路：登录鉴权、任务归属、进度轮询、错误提示；
- 应用结果后成为新底图，支持撤销 / 重做，可导出或存入素材库。

### 首期不做

- 扩图（下一期复用同一管线，只需改画布与外扩蒙版）；
- 高清放大；
- 对外 `/api/v1` 暴露 `op: inpaint`；
- 批量重绘、多轮对话式重绘、图层系统；
- 独立的任务取消接口（前端仅在任务进行中禁用按钮）。

## 2. 用户流程

1. 打开 `/image`，导入图片或从素材库选择；
2. 切到「AI 重绘」页签，在画布上涂抹要修改的区域；
3. 输入修改描述（如「把花瓶换成玻璃花瓶，保留光影方向」），按需调整变体数量、羽化、保留选区外像素；
4. 点击「开始重绘」，按钮禁用并展示阶段与进度；
5. 完成后展示变体缩略图，用户选择一张：
   - 「应用」：合成结果替换当前画布成为新底图（可撤销）；
   - 「存入素材库」：直接存入当前用户素材库。
6. 失败时保留选区与描述，显示服务商错误信息，可直接重试。

## 3. 前端设计

### 3.1 文件改动

| 文件 | 改动 |
| --- | --- |
| `public/js/image-editor/ImageEditorApp.vue` | 新增 `inpaint` 页签与状态；画布叠加蒙版层；接入生成任务、结果应用与撤销 |
| `public/js/image-editor/components/InpaintPanel.vue`（新增） | 右侧工具面板：画笔/橡皮、大小、撤销笔画、清空、描述、数量、羽化、保留选区外、生成按钮、变体缩略图 |
| `public/js/image-editor/core/inpaint-mask.js`（新增） | 蒙版离屏 canvas 管理：绘制、擦除、笔画栈、清空、导出 PNG |
| `public/js/image-editor/image-editor.css` | 蒙版遮罩、画笔光标、进度与变体列表样式 |
| `public/js/api.js` | 无需改接口，直接复用 `createTask` / `pollTask` |

### 3.2 蒙版编辑

- 蒙版是独立离屏 canvas，分辨率固定为当前画布像素 `state.canvasWidth × state.canvasHeight`；
- 内部约定：**白色不透明 = 需要重绘，黑色/透明 = 保留**；前端只负责画硬边蒙版，羽化在服务端完成；
- 画笔尺寸以画布像素为单位，光标光圈按 `stage` 显示比例换算（复用现有 `brushCursorStyle` 的思路）；
- 指针坐标沿用现有 `stage` 比例换算（`offsetX / clientWidth`）转为画布像素；
- 笔画栈只记录每次落笔的增量用于「撤销笔画」，不进入编辑器全局 undo；
- 清空蒙版、导入新图、应用裁剪/旋转/缩放画布后，旧蒙版坐标失效，必须自动清空并提示；
- 在 `stage` 上叠加一层蒙版显示 canvas（半透明高亮色，如 `rgba(255, 76, 76, .45)`），不拦截指针事件。

### 3.3 提交

调用现有接口，不新增路由：

```json
POST /api/generate
{
  "kind": "image2image",
  "params": {
    "prompt": "把花瓶换成玻璃花瓶",
    "op": "inpaint",
    "refImages": ["data:image/png;base64,<当前扁平图>"],
    "mask": "data:image/png;base64,<同尺寸蒙版>",
    "ratio": "source",
    "strength": 0.85,
    "count": 1,
    "feather": 8,
    "preserveOutside": true
  }
}
```

要点：

- 提交前先把**当前画布可见结果**扁平化为 PNG（复用 `createOutputBlob` 的画布合成逻辑，单独提供 `createFlattenedDataURL('image/png')`），包含当前裁剪、旋转、调色、标注、修复的结果；
- `mask` 与 `refImages[0]` 尺寸必须一致，均为 `canvasWidth × canvasHeight`；
- 按钮在任务进行中禁用；`pollTask` 的 `onTick` 映射到面板进度条；组件卸载时停止轮询，不再回写结果。

### 3.4 结果应用与撤销

- 服务端返回的每张变体已经是**原画布尺寸、选区外已合成原图**的 PNG；
- 应用时：`createImageBitmap` 生成新 bitmap → 替换 `bitmap.value` → 扁平化重置编辑状态：
  - `rotate = 0`、`flipX/flipY = false`、`crop = {0,0,1,1}`、`background = "#ffffff"`；
  - `adjustments` 重置为默认、`annotations = []`、`retouch = []`；
  - `width/height/canvasWidth/canvasHeight` 更新为新尺寸，同步 `imageWidthDraft` 等输入框；
  - 清空蒙版与变体列表；
- **历史栈改造**：当前 `cloneState()` 只存声明式参数，不存 bitmap，而重绘会替换底图。需把历史记录改为 `{ state, bitmap }`：
  - 普通操作仍保存相同 bitmap 引用，内存开销不变；
  - 应用重绘前把旧 bitmap 引用放入历史记录；
  - `undo/redo` 同时恢复 `state` 与 `bitmap`；
  - 被替换下来的旧 bitmap 不立即 `close()`，由历史记录持有，淘汰后自然回收；导入新图仍清空历史并关闭旧 bitmap；
  - 历史栈容量维持 40 条；含底图替换的记录不额外复制像素，只保存引用。

## 4. 后端设计

### 4.1 参数校验（`server.mjs` → `normalize()`）

新增字段白名单：

| 字段 | 规则 |
| --- | --- |
| `op` | 仅 `''` 或 `'inpaint'` |
| `mask` | `data:image/png;base64,...`；`op === 'inpaint'` 时必填，缺省 400「请先涂抹需要重绘的区域」 |
| `feather` | 0–32，默认 8 |
| `preserveOutside` | 布尔，默认 `true` |

`submitGenerationTask()` 增加校验：

- `op === 'inpaint'` 时要求 `kind === 'image2image'`、`refImages.length === 1`；
- 图片服务商不支持时返回 400 `MODEL_UNAVAILABLE`「当前图片接口不支持局部重绘」；
- `count` 限制为 1–4；
- 提示词必填沿用现有逻辑。

### 4.2 新增 `lib/inpaint.mjs`

封装三件事：几何准备、蒙版转换、结果还原与合成。

#### `prepareInpaintEdit({ imageDataUrl, maskDataUrl, sourceSize })`

1. sharp 读取源图与蒙版：EXIF 自动旋转、转 sRGB、去掉源图 alpha（透明处合成到白色或保留为 PNG 底）；
2. 用 `nearestOpenAISize(sourceSize)` 选出模型支持的工作画布（1024²/1536×1024/1024×1536）；
3. 源图等比缩放后居中放入工作画布，记录内容矩形 `content = { left, top, width, height }`（与现有 `prepareReferenceEdit` 的 letterbox 方式一致，便于后续复用几何恢复逻辑）；
4. 蒙版按完全相同的缩放与位移变换到工作画布，内容矩形以外的 padding 区域一律标记为「保留」；
5. 按服务商约定输出 mask PNG（见 4.3），返回 `{ image, mask, content, canvasWidth, canvasHeight, target: sourceSize }`。

#### `restoreInpaintResult(item, edit, { feather, preserveOutside })`

1. 模型结果缩放到工作画布 → 裁出 `content` 区域 → 缩放到原始 `sourceSize`，得到与提交图同尺寸的结果；
2. 把原始蒙版按 `feather` 做高斯模糊（`sharp.blur(feather / 2)`，0 表示不模糊），得到边缘权重；
3. `preserveOutside = true` 时逐像素合成：`out = result × w + original × (1 − w)`；`false` 时直接返回整张结果；
4. 输出 PNG dataURL 与 `width/height`，写入任务 items。

说明：即使模型不遵守蒙版、改动了选区外区域，第 3 步仍能保证选区外像素来自原图；选区内的过渡质量由羽化与提示词共同决定。

### 4.3 服务商适配

- `providers/openai.mjs`：
  - `supports` 增加 `inpaint: true`；
  - `images()` 识别 `params.op === 'inpaint'` 时，调用 `prepareInpaintEdit()` 得到 `{ image, mask }`，走现有 `requestOnce` 的 multipart 分支，把 `mask` 作为 `edit.mask` 附带；结果用 `restoreInpaintResult()` 替代 `restoreReferenceEdit()`；
  - 蒙版通道约定集中在此适配层处理：**OpenAI `/images/edits` 的 mask 以透明区域表示可编辑区**（实现前用真实 Key 验证一次；内部统一使用「白色=重绘」的格式，由适配器翻转/生成 alpha）；
  - 提示词改用专用局部编辑指令（见第 5 节），不走 `buildImagePrompt()` 的整图生成模板；
  - `strength` 对 OpenAI 只是元数据，界面注明「改写幅度」不保证生效。
- `providers/mock.mjs`：
  - 新增 `op === 'inpaint'` 分支：按蒙版区域叠加半透明色块模拟重绘并返回同尺寸图，用于无 Key 验收界面与合成链路。

### 4.4 任务链路调整（`server.mjs` → `runImages()`）

- `op === 'inpaint'` 时：
  - 不走 `planImageJobs()` 的 `perRef` 拆分，固定单任务多张（`count` 仍由服务商内部并发单张调用）；
  - 跳过 `ratio`/`targetSize` 的统一缩放逻辑，目标尺寸就是原画布尺寸；
  - 调用 `provider.images({ prompt, refImages: [flattenImage], op: 'inpaint', mask, feather, preserveOutside, count, seed })`；
  - 任务返回 `/api/task/:id` 现有白名单字段不包含 `params`，因此蒙版不会随轮询下发；任务 1 小时后清理的现有机制继续生效。

### 4.5 提示词组装

新增 `buildInpaintPrompt(prompt, negativePrompt)`：

```text
<用户描述>
Only modify the area marked by the mask. Keep everything outside the mask exactly unchanged, including composition, perspective, lighting direction, shadows, color tone and texture. The edited area must blend seamlessly with its surroundings and match the original grain and sharpness. Do not add borders, frames or watermarks unless explicitly requested.

负向提示词 / Avoid: <negativePrompt>（如有）
```

不叠加画面风格与提示词 Skill，避免整图风格模板覆盖「只改局部」的约束。

## 5. 安全与权限

- `/api/generate` 与 `/api/task/:id` 已要求登录并校验 `userId`，重绘任务自动归属当前用户，其他账号无法查询结果；
- 图片编辑页已通过 `mountAuthenticated` 拦截未登录访问；
- 服务端校验 `mask` 必须是 PNG 且与参考图同尺寸，防止异常尺寸或非图片内容进入 provider；
- 单次请求体沿用 `MAX_BODY`；提交前源图仍受编辑器现有的 2400 万像素限制约束。

## 6. 边界情况与限制

- 工作画布固定为 OpenAI 三档尺寸：源图非该比例时需缩放并 letterbox，编辑区域分辨率可能略低于原图，还原后由原图补足选区外细节；
- 一次只支持一张底图与一块蒙版，不支持多选区分批重绘；
- 蒙版为空、描述为空、未配置图片模型时按钮禁用并给出提示；
- 图片模型不可用时普通用户会看到「联系管理员配置模型」的提示；
- 中文提示词效果取决于所配模型，必要时提示用户补充材质、光线等细节；
- 蒙版极大（接近全图）时允许提交，但提示用户全图重绘更适合用创作页。

## 7. 测试计划

1. **单元（Node 脚本 `scripts/test-inpaint.mjs`）**
   - 用 sharp 生成 1200×800 测试图 + 矩形蒙版；
   - 验证 `prepareInpaintEdit` 的尺寸映射、内容矩形与蒙版对齐；
   - 用模拟结果图验证 `restoreInpaintResult`：输出尺寸等于原画布、蒙版外像素与原图逐像素一致、蒙版内来自结果；
   - 验证 `feather = 0/8/32` 的边缘过渡与 `preserveOutside = false` 行为。
2. **Mock 全链路**：`op: 'inpaint'` 走 mock 服务商，无密钥跑通创建任务 → 轮询 → 合成 → 前端展示。
3. **浏览器端 E2E**（沿用现有无头 Chrome + CDP 方式）：登录 → `/image` → 导入测试图 → 涂抹 → 生成 → 应用 → 撤销/重做 → 存入素材库，并检查素材归属当前用户。
4. **回归**：现有 `ratio: 'source'` 的原图尺寸图生图、批量处理、继续修改不受影响。
5. **错误路径**：未登录 401、空蒙版、蒙版与图片尺寸不一致、模型未配置、任务失败提示。

## 8. 实施顺序

1. `lib/inpaint.mjs` + 单元测试（不依赖前端与真实模型）；
2. `server.mjs` 校验与 `runImages` 分支、`providers/openai.mjs` / `mock.mjs` 适配；
3. 前端 `inpaint-mask.js`、`InpaintPanel.vue`、编辑器页签与蒙版叠加层；
4. 结果应用、历史栈 bitmap 改造、素材库保存；
5. Mock 验收 + 真实 Key 验证蒙版通道约定；
6. 更新 `ARCHITECTURE.md`、`README.md` 与项目记忆。

## 9. 待确认事项

- 默认保留选区外像素（推荐），是否需要在界面保留开关；
- 默认羽化 8px、变体数量默认 1 是否符合预期；
- 是否接受首期仅支持 OpenAI 兼容图片接口；
- 应用结果后是否保留「存入素材库」快捷操作（推荐保留）。

## 10. 实现状态

- 已实现：`lib/inpaint.mjs` 与 `scripts/test-inpaint.mjs`；`server.mjs` 参数校验 + `runInpaintImages()`；`providers/openai.mjs` / `providers/mock.mjs` 蒙版适配；`lib/openapi.mjs` 拒绝 `/api/v1` 传入 `op/mask`；前端 `inpaint-mask.js`、`InpaintPanel.vue`、`ImageEditorApp.vue` 的「AI 重绘」页签、蒙版叠加与画笔光标；结果变体选择、`applyInpaintVariant()` 应用到画布、历史栈 `{ state, bitmap }` 改造（撤销/重做可恢复底图）、变体「存入素材库」快捷操作。
- 验证：`npm run test:inpaint` 与 `npm run build` 通过；已用隔离 `TATUM_ROOT` + 假上游 + 无头 Chrome 验证涂抹→2 张变体→应用（选区外保持原像素、选区内采用结果、变体清空）→撤销（恢复应用前逐字节一致）→重做；快捷入库走素材库现有上传接口，待与真实 Key 一起补一次端到端确认。
- 待完成：真实 Key 验证 OpenAI 蒙版通道约定（透明=可编辑）；`ARCHITECTURE.md` / `README.md` 同步；`scripts/test-image-reference.mjs` 补登录 Cookie。
- 已确认决策：保留选区外开关（界面已有）；羽化默认 8px、变体默认 1 张；首期仅 OpenAI 兼容图片接口；应用后在变体区保留「存入素材库」快捷操作。
