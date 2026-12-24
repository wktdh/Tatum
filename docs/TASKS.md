# 任务队列持久化（界面生成任务）

> 状态：步骤 1–3 均已完成（后端持久化与接口、创作页「最近任务」面板、刷新续看与历史去重）。
> 相关代码：`lib/taskstore.mjs`、`server.mjs`（`runTask` / `submitGenerationTask` / `/api/task/:id` / `/api/tasks`）、`scripts/test-taskstore.mjs`、`scripts/test-taskstore-server.mjs`、`public/js/create/state.js`（任务中心动作）、`public/js/create/components/TaskCenterModal.vue`。

## 1. 背景与范围

- `/api/generate` 创建的界面生成任务（`source: 'ui'`）原先只存在于 `server.mjs` 的内存 `tasks` Map，服务重启后进行中任务丢失、已完成任务无法再查询。
- 本层把界面任务落盘到 `data/tasks/`：
  - 元数据索引 `data/tasks/index.json`（不含图片 base64 等大字段）；
  - 结果项完整内容 `data/tasks/results/<taskId>/<index>.json`（含 `dataUrl` / `frames` 等，供 `/api/task/:id` 读回）。
- 保留期 **24 小时**（`TASK_STORE_TTL_MS`）；启动时与每小时清理过期记录与无主结果目录。
- 不改动对外 API 任务（`source: 'api'` 继续由 `lib/openapi.mjs` 落盘 `data/api/`，保留 7 天）与批量任务（`data/batch.json`，可续跑）。
- 本次**不做**：任务取消、单条重试、并发排队（当前任务仍创建后立即 `runTask`）；重启后不自动续跑被中断的任务。

## 2. 存储格式

`data/tasks/index.json`：

```json
{
  "version": 1,
  "updatedAt": 1800000000000,
  "tasks": [
    {
      "id": "<uuid>",
      "userId": "<user id>",
      "kind": "text2image",
      "status": "succeeded",
      "stage": "完成",
      "progress": 100,
      "error": null,
      "provider": "openai",
      "createdAt": 1800000000000,
      "startedAt": 1800000000010,
      "finishedAt": 1800000005000,
      "resolved": {
        "prompt": "最终提示词",
        "negativePrompt": "",
        "ratio": "1:1",
        "count": 1,
        "strength": 0.65,
        "quality": "high",
        "style": "none",
        "skillStyle": "",
        "template": null,
        "templateValues": null
      },
      "items": [
        { "file": "0.json", "kind": "image", "mime": "image/png", "width": 1024, "height": 1024, "duration": 0, "seed": "12345", "mock": false }
      ]
    }
  ]
}
```

结果文件 `data/tasks/results/<taskId>/0.json`：单个结果项对象原样 JSON（`dataUrl`、`mime`、`width`、`height`、`seed`、`mock`、视频的 `frames`/`poster`/`duration` 等）。

写入策略：

- 索引使用临时文件 + `renameSync` 原子写；任务创建 / 开始时的状态更新 300ms 防抖（`schedulePersist`），终态由 `completeTask()` 立即写盘。
- 运行中的 `stage` / `progress` 只保存在内存，不逐次写盘（避免高频写 JSON）；重启恢复时以中断前最后一次写入的状态为准并标为失败。
- 结果保存失败（磁盘错误等）会把任务改判为 `failed`（`error` 以「结果保存失败：」开头），同步更新内存任务对象，不留下半套结果文件。
- 索引文件与结果目录均不保存 `refImages` / `mask` / `firstFrame` 等请求大字段（`resolvedFromParams()` 只提炼摘要）。
- 退出（`process.on('exit')` / `SIGINT` / `SIGTERM`）调用 `closeTaskStore()` 写入未落盘的防抖索引。

## 3. 生命周期

| 时机 | server.mjs 调用 | taskstore 行为 |
| --- | --- | --- |
| 启动 | `initTaskStore(ROOT)` | 读索引；`queued` / `running` → `failed`（`stage: '任务已中断'`，`error: TASK_RECOVERED_ERROR`，清理其残留结果目录）；清理过期条目与无主结果目录；起每小时定时清理 |
| 创建任务 | `recordTask(task)`（queue） | 写元数据（`status: 'queued'`），300ms 防抖写索引 |
| 开始运行 | `runTask` 里 `recordTask(task)`（running） | 更新 `startedAt` / `status: 'running'` |
| 成功 / 失败 | `runTask` finally 里 `completeTask(task)` | 成功：逐项写结果文件并只把描述符写入索引；失败：清空结果目录；立即写索引 |
| 内存清理（60 分钟）后查询 | `GET /api/task/:id` → `readTask(id, userId)` | 从索引 + 结果文件还原完整 items（含 `dataUrl`） |
| 过期 | `pruneTaskStore()`（启动 / 每小时）或显式调用 | 按 `finishedAt || createdAt` 超过 24 小时的条目删记录与结果目录；删除索引里不存在的无主结果目录 |

重启中断错误文案：`服务重启，任务已中断，请重新提交`（`TASK_RECOVERED_ERROR`）。

## 4. 接口变化

- `GET /api/task/:id`（本机回环 + 登录 + `X-Tatum-Local: 1`）：
  - 优先读内存任务（校验 `userId` 且 `source === 'ui'`）；
  - 内存中没有（服务重启 / 超过 60 分钟被清理）时回退 `readTask(id, req.user.id)`；
  - 返回字段不变：`{ id, status, stage, progress, items, error, provider, kind, resolved }`；`resolved` 改由共享的 `resolvedFromParams()` 生成（`taskstore.mjs`，`/api/task/:id` 与落盘共用）；
  - 查不到（或不属于当前账号）统一 404：`任务不存在或已过期`。
- `GET /api/tasks?limit=N`（新增，默认 20，最大 200）：仅本机回环 + 登录 + `X-Tatum-Local: 1`，返回当前账号最近任务摘要（按 `createdAt` 倒序）：
  `{ tasks: [{ id, kind, status, stage, progress, error, provider, createdAt, startedAt, finishedAt, itemCount, items(描述符，无 dataUrl), resolved }] }`。
- 启动日志：若恢复出被中断任务，打印 `[tasks] N 个上次未完成的生成任务已标记为中断`。

## 5. 前端任务中心与刷新续看（步骤 3）

### 5.1 入口与面板（`TaskCenterModal.vue`）

- 顶栏新增「最近任务」图标按钮（`#i-history`，`CreateApp.vue` 的 `.task-btn`）；当前页面跟踪着任务时按钮高亮并显示绿点 `.task-dot`，可用 `state.taskCenter.activeTaskId` 判断。
- 面板数据来自 `GET /api/tasks?limit=30`（`public/js/api.js` 的 `fetchTasks()`）：按创建时间倒序展示类型（文生图/图生图/文生视频/图生视频）、状态（排队中/生成中/已完成/已失败）、相对时间、`resolved.prompt` 摘要、结果数量/进度与错误原因；空列表、加载中与读取失败（带重试）均有独立状态。
- 面板打开时启动 2 秒定时器 `refreshTaskCenter({ silent: true })`：仅当列表中存在 `queued/running` 任务或当前有跟踪任务时才静默刷新（保持列表新鲜但不动加载态）；关闭面板、Esc 或组件卸载（`disposeTaskCenter()`）时清理定时器。`CreateApp.vue` 已把 `state.taskCenter.open` 接入 Escape 关闭顺序与 `body` 滚动锁。
- 操作按钮：已完成任务显示「载入画布」（已载入过显示「已载入 · 再次载入画布」），点击调 `loadTaskResults(id)`；进行中/排队任务显示「继续查看」（当前页面已跟踪该任务显示「继续跟踪中」并禁用；有任务在跑时禁用其他任务操作），点击调 `followTaskFromCenter(id)`；失败任务只展示错误，不提供操作。

### 5.2 载入已完成任务与历史去重

- `loadTaskResults(taskId)`：`GET /api/task/:id` 取回完整结果项（`dataUrl` / `frames` 等），用 `paramsFromTaskInfo(info)` 从 `resolved` 摘要重建历史参数（prompt / negativePrompt / ratio / count / strength / style / skillStyle / quality / template / templateValues），经 `normalizeItem()` 转成画布作品并打上 `item.taskId`；视频结果按原逻辑补封面（`attachVideoPoster()`）。
- 历史去重：`saveRecord()` 新增写入 `record.taskId` 与 `record.taskIndex`（该作品在任务结果中的序号）；`loadRail()` 读取历史记录时把带 `taskId` 的记录汇总到 `state.taskCenter.imported`；`taskHistoryIndices(taskId)` 查询 IndexedDB（`db.list(120)`）中同一任务已保存的 `taskIndex` 集合，`acceptItems(items, { skipTaskIndices, autoSave })` 对已存在的序号只加入画布、不重复写 IndexedDB 与自动保存文件夹，若历史只保存了部分结果（例如保存中途刷新）则只补写缺失序号。若该任务结果已完整存在于历史中，toast 说明「历史记录中已有该任务结果，未重复保存」；部分存在时说明「已跳过历史中已有的结果」。
- 正常生成（`generate()` / `runRefine()`）产出的作品同样带 `item.taskId` / `item.taskIndex`，因此「面板载入过的任务」与「刚生成的任务」共用同一套逐项去重标记。

### 5.3 刷新续看与跟踪进行中任务

- 任务创建成功后 `generate()` / `runRefine()` 调 `rememberActiveTask(taskId, kind)`：把 `{ id, kind, createdAt }` 写入 IndexedDB `kv` 偏好 `active-task`（`store.setPref`，按当前账号隔离），内存 `state.taskCenter.activeTaskId` 同步设置；任务轮询结束（成功/失败/出错）后在 `finally` 里 `forgetActiveTask(taskId)` 清理偏好。
- 页面启动时 `initCreateState()` 在 `loadRail()`、`initSaveLocation()` 之后**不 await** 地调用 `initTaskCenter()`（避免阻塞首屏挂载）：读取 `active-task` 偏好并 `GET /api/task/:id`：
  - `queued` / `running`：`followTask()` 按 `resolved.count` 与 `resolved.ratio`（对应 `RATIO_DIMS`）重建占位卡，`setBusy(true)`，`pollTask()` 继续轮询；到终态后按 5.2 的方式载入画布与历史（按 `taskId + taskIndex` 逐项去重，历史已有则不重复保存），toast「已恢复上次任务：N 个作品」；
  - `succeeded`：直接 `loadTaskResults()` 载入画布并清理偏好（适合任务在刷新/关闭页面期间已经完成）；
  - `failed`：清理偏好并 toast 错误（例如服务重启导致的「服务重启，任务已中断，请重新提交」）；
  - 404：清理偏好；其他网络错误保留偏好，下次打开/刷新重试。
- 面板中点击进行中任务的「继续查看」走同一 `followTask()` 逻辑；同一时刻只跟踪一个任务（沿用 `state.busy`）。刷新页面后任务继续在服务端执行，重新打开页面即可恢复占位卡并接收结果；若期间服务端重启，进行中任务在服务端启动时已标记中断，前端会提示错误并清除跟踪。

### 5.4 已知边界

- 载入历史参数来自 `resolved` 摘要，不包含 `refImages` / `mask` / `firstFrame` 等原始大字段，也无法恢复模板字段之外的原始请求上下文；作品本身可正常查看、下载、存入素材库、继续修改与用同样参数再来（需自备参考图）。
- 服务端不保存可重放的完整请求参数，因此失败任务暂不支持一键重试；任务取消与并发排队也不在本层范围（见 §7）。
- 刷新续看依赖服务端内存中的进行中任务：服务未重启时可持续轮询；若任务已超过 24 小时保留期或已被清理，`/api/task/:id` 返回 404，前端只清理跟踪并提示，不会恢复结果。

## 6. 测试与验证

- `npm run test:tasks`（`scripts/test-taskstore.mjs`）：参数摘要剥离大字段与 `strength` 缺省处理；queued/running/succeeded/failed 落盘；索引不含 base64 / 参考图 / 蒙版；结果文件与索引描述符；不覆盖终态；对外 API 任务不进入本存储；重启恢复（running→failed、已完成可读回、残留目录清理）；TTL 边界清理与无主目录清理；索引损坏容错。
- 隔离 `TATUM_ROOT` + 假 OpenAI 上游集成测试（`scripts/test-taskstore-server.mjs`，`npm run test:tasks` 与单测一并执行）：
  1. 初始化管理员、登录，创建文生图任务 → 轮询成功，`data/tasks/index.json` 不含 base64，结果文件包含完整 `dataUrl`；
  2. `/api/tasks` 列表字段正确；缺少 `X-Tatum-Local` 返回 403，未登录返回 401，未知任务 404；
  3. 重启服务后同一 Cookie 会话仍有效，`/api/task/:id` 从磁盘读回相同结果与 `resolved`；
  4. 上游延迟 1.8s 时创建任务并等索引写入 `running` 后重启，重启后该任务返回 `failed` / `任务已中断` / `服务重启，任务已中断，请重新提交`，且列表按创建时间倒序；此前已完成任务不受影响。
- 隔离 `TATUM_ROOT`（拷贝 `dist/`）+ 假 OpenAI 上游（可配置延迟/失败）+ 无头 Chrome CDP 端到端验证（临时脚本，验证后已清理）：
  1. 顶栏「最近任务」打开空状态面板；
  2. 延迟 3.2s 的任务点击生成后途中刷新页面：自动恢复占位卡并继续轮询（不重复请求上游），完成后落入画布并写入 1 条带 `taskId` 的 IndexedDB 历史与 1 条历史栏记录，toast「已恢复上次任务」；
  3. 再次刷新：画布为空、无占位卡、历史仍 1 条，跟踪标记已清除；
  4. 最近任务面板显示任务类型/已完成状态/提示词摘要与「已载入 · 再次载入画布」，点击载入后画布出现作品、历史仍 1 条并提示未重复保存；
  5. 上游返回 500 时任务失败：toast 显示上游错误，面板列表显示「已失败」与错误原因且无操作按钮，跟踪标记清除；
  6. 清空历史后从面板「载入画布」：画布新增作品，历史新增 1 条带原 `taskId` 的记录；再次载入同一任务：画布可再次出现作品但历史仍 1 条；
  7. `/api/tasks` 返回 2 条任务摘要且不含 `data:` 结果、缺少 `X-Tatum-Local` 返回 403；全程无 `console.error` 或页面未捕获异常。
- 回归：`npm run test:templates`、`npm run test:inpaint`、`npm run build` 通过。

## 7. 后续（未实现）

1. **任务控制**：取消进行中的任务（需要向 provider 链路传 `AbortSignal`）、单条失败重试（需要保存可重放的最小参数，或引用原始表单/模板数据）、全局与每 Token 并发排队。
2. 任务存储体量增长后的优化：结果大文件（视频）改用二进制存储、可配置 TTL、统计与容量提示。
3. 最近任务面板可补充结果缩略图与筛选（按状态/类型）；刷新续看目前只跟踪单个活跃任务，可扩展为同时跟踪多个标签页任务。
