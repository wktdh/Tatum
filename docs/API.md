# Tatum 对外开放 API（v1）

Tatum 提供一套独立的 /api/v1 HTTP 接口，供脚本、本地服务或其他系统调用图片 / 视频生成、任务查询与素材库能力。它只接受 Bearer Token，与界面使用的 /api/*（仅限本机回环 + X-Tatum-Local 请求头）完全分开。

## 1. 启用与鉴权

1. 打开 Tatum 创作页右上角齿轮「设置」→「对外 API」标签页；
2. 填写 Token 名称、勾选权限，点击「生成 Token」；
3. 明文 Token 只在创建时显示一次（形如 tt_xxxxxxxxxxxxxxxx），请立即复制保存；服务端仅保存 SHA-256 哈希；
4. 之后在所有请求中携带请求头：

```
Authorization: Bearer tt_xxxxxxxxxxxxxxxx
```

权限范围（scopes）：

| scope | 说明 | 可用接口 |
| --- | --- | --- |
| image:generate | 图片生成 | `POST /api/v1/images` |
| video:generate | 视频生成 | `POST /api/v1/videos` |
| library:read | 读取素材库 | `GET /api/v1/library/items`、素材内容 / 缩略图 |
| library:write | 上传素材到素材库 | `POST /api/v1/library/items` |

Token 可在同一标签页随时撤销（二次确认），撤销后立即失效（后续请求返回 401）。Token 列表只显示前缀、名称、权限、创建与最近使用时间。

## 2. 基础约定

- **Base URL**：`http://127.0.0.1:5173/api/v1`（`npm start` 或打包版默认端口；`npm run dev` 下 5173 的 `/api` 会代理到后端，同样可用）；
- **协议**：HTTP/1.1，JSON 请求与响应（素材上传与内容下载为二进制流）；不启用 CORS，请由服务端 / 脚本直接调用，不要从浏览器跨站直连；
- **版本**：响应头带 `X-Tatum-Api-Version: v1`，路径以 `/api/v1` 开头；
- **异步任务**：生成类接口立即返回 202 与任务 ID，之后轮询 `GET /api/v1/tasks/:id`，成功后再下载结果；
- **任务可见性**：任务只对创建它的 Token 可见（其他 Token 查询 / 下载均返回 404）；
- **请求体上限**：JSON 请求体最大 64 MB；素材上传遵循素材库限制（图片 ≤ 25 MB，视频 ≤ 1 GB）；
- **限流**：每个 Token 同时最多 3 个进行中任务（queued / running），每天（本地日）最多提交 200 个任务；
- **幂等**：提交生成任务时可带 `Idempotency-Key` 请求头（1–128 字符）。同一 Token 在 24 小时内用同一键重复提交会返回同一个任务（响应头 `Idempotent-Replayed: 1`），不会重复计费；
- **结果保留**：API 任务结果保存在 `data/api/results/<taskId>/`，任务元数据在 `data/api/tasks.json`，保留 7 天后自动清理。

## 3. 错误格式

所有错误返回统一 JSON：

```json
{
  "error": {
    "code": "INVALID_REQUEST",
    "message": "请填写提示词"
  }
}
```

| HTTP | code | 含义 |
| --- | --- | --- |
| 400 | `INVALID_REQUEST` | 参数缺失 / 格式错误 / 请求体不是 JSON 对象 |
| 400 | `INVALID_REFERENCE` | 引用的素材库素材不存在、ID 格式错误或不是图片 |
| 400 | `INVALID_UPLOAD` | 上传文件校验失败（格式、内容损坏等） |
| 401 | `UNAUTHORIZED` | 缺少或无效的 Token（响应头带 `WWW-Authenticate: Bearer`） |
| 403 | `FORBIDDEN` | Token 缺少所需权限 |
| 404 | `NOT_FOUND` | 资源 / 任务不存在（或不属于当前 Token）、接口不存在 |
| 404 | `RESULT_NOT_FOUND` | 任务失败 / 结果索引越界 / 结果文件不存在或过期 |
| 409 | `TASK_NOT_READY` | 任务仍在执行，结果尚未生成 |
| 413 | `PAYLOAD_TOO_LARGE` | 请求体或上传文件超过上限 |
| 429 | `RATE_LIMITED` | 当前 Token 进行中的任务达到 3 个 |
| 429 | `DAILY_LIMIT_EXCEEDED` | 当前 Token 今日任务数达到 200 个 |
| 503 | `MODEL_NOT_CONFIGURED` | 对应模型未配置（先在设置里填写 API Key 与模型 ID） |
| 500 | `INTERNAL_ERROR` | 服务端异常 |

## 4. 图片生成

### POST /api/v1/images

权限：`image:generate`。请求体（JSON）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| kind | string | `text2image`（默认，文生图）或 `image2image`（图生图，必须提供参考图与修改描述） |
| prompt | string | 提示词 / 修改描述，最长 4000 字 |
| negativePrompt | string | 负向词，最长 2000 字 |
| ratio | string | 画幅：`1:1`、`4:3`、`3:4`、`16:9`、`9:16`、`21:9`、`3:2`、`2:3`、`source`（跟随参考图 / 原图尺寸）、`custom`；默认 `1:1` |
| size | object | 自定义尺寸 `{ "width": 1024, "height": 1024 }`，配合 `ratio: "custom"`；64–8192 |
| count | number | 生成数量 1–10，默认 1 |
| seed | number/string | 随机种子，可复现；留空自动生成 |
| style | string | 风格预设 ID（见 `GET /api/config` 的 `styles`，如 `none`） |
| skill / skillStyle | string | 提示词 Skill ID 与风格锁定（≤500 字） |
| strength | number | 参考图改写强度 0.1–1（OpenAI 通道不接收该参数，仅记录） |
| perRef | boolean | 逐张处理（每张参考图各出一张） |
| refImages | string[] | 参考图 data URL 数组（`data:image/...;base64,...`） |
| refLibraryIds | string[] | 素材库图片 ID 数组；与 `refImages` 合并，最多共 10 张 |

响应 `202 Accepted`（同时带 `Location: /api/v1/tasks/<id>`）：

```json
{
  "id": "0b0e5c2f-3f43-4e49-9e61-4f0c9a4e2d1a",
  "object": "generation.task",
  "kind": "text2image",
  "status": "queued",
  "createdAt": 1797940000000,
  "taskUrl": "/api/v1/tasks/0b0e5c2f-3f43-4e49-9e61-4f0c9a4e2d1a"
}
```

示例（文生图 2 张）：

```bash
curl -s http://127.0.0.1:5173/api/v1/images \
  -H "Authorization: Bearer $TATUM_TOKEN" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: order-1001-cover" \
  -d '{"kind":"text2image","prompt":"电商主图：白色陶瓷马克杯，纯白背景，柔和棚拍光","ratio":"1:1","count":2}'
```

示例（图生图，参考图来自素材库，保持原图尺寸）：

```bash
curl -s http://127.0.0.1:5173/api/v1/images \
  -H "Authorization: Bearer $TATUM_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"image2image","prompt":"换成浅灰纯色背景，保留杯子","ratio":"source","refLibraryIds":["<素材库图片ID>"]}'
```

## 5. 视频生成

### POST /api/v1/videos

权限：`video:generate`。与图片接口相同的异步返回结构。主要字段：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| kind | string | `text2video`（默认，文生视频）或 `image2video`（图生视频） |
| prompt | string | 画面 / 运镜描述；`image2video` 允许只给首帧图 |
| ratio | string | `1:1`、`4:3`、`3:4`、`16:9`、`9:16`、`21:9`、`3:2`、`2:3`（`source`/`custom` 按 16:9 处理）；默认 `1:1` |
| duration | number | 时长（整数秒），由当前视频模型范围归整（Seedance 2.0 为 4–15 秒，2.5 为 4–30 秒，1.0 为 2–12 秒） |
| resolution | string | `480p` / `720p` / `1080p` / `4k`（以模型支持为准，默认 720p） |
| seed | number/string | 随机种子 |
| firstFrame | string | 首帧图 data URL（`image2video`） |
| firstFrameLibraryId | string | 首帧图素材库图片 ID；与 `firstFrame` 二选一，Id 优先 |
| refImages | string[] | 兼容字段：未提供首帧时取第一张参考图作为首帧 |

```bash
curl -s http://127.0.0.1:5173/api/v1/videos \
  -H "Authorization: Bearer $TATUM_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"kind":"image2video","prompt":"镜头缓慢推进，光影自然变化","ratio":"16:9","duration":5,"firstFrameLibraryId":"<素材库图片ID>"}'
```

## 6. 任务查询与结果下载

### GET /api/v1/tasks/:id

权限：任意有效 Token，且必须由创建该任务的同一 Token 查询。

响应：

```json
{
  "id": "0b0e5c2f-3f43-4e49-9e61-4f0c9a4e2d1a",
  "object": "generation.task",
  "kind": "text2image",
  "status": "succeeded",
  "stage": "",
  "progress": 100,
  "provider": "openai",
  "createdAt": 1797940000000,
  "finishedAt": 1797940008500,
  "error": null,
  "params": {
    "prompt": "……",
    "ratio": "1:1",
    "count": 2,
    "refCount": 0,
    "hasFirstFrame": false
  },
  "items": [
    {
      "index": 0,
      "kind": "image",
      "mime": "image/png",
      "width": 1024,
      "height": 1024,
      "duration": 0,
      "seed": "123456789",
      "size": 2048576,
      "url": "/api/v1/tasks/0b0e5c2f-3f43-4e49-9e61-4f0c9a4e2d1a/content?index=0"
    }
  ]
}
```

- `status`：`queued` → `running` → `succeeded` / `failed`；失败时 `error` 为 `{ "code": "GENERATION_FAILED", "message": "..." }`；
- 服务重启时尚未完成的任务会被标记为 `failed`，`error.message` 说明「服务重启，任务已中断，请重新提交」；
- `params` 为创建任务时的参数摘要（不包含参考图 base64）。

### GET /api/v1/tasks/:id/content?index=0

下载第 `index` 个结果（默认 0）。成功返回二进制流（图片或视频），支持 `Range`（返回 206）与 `HEAD`：

```bash
curl -L http://127.0.0.1:5173/api/v1/tasks/<taskId>/content?index=0 \
  -H "Authorization: Bearer $TATUM_TOKEN" -o result.png
# 以附件下载（Content-Disposition: attachment）
curl -L "http://127.0.0.1:5173/api/v1/tasks/<taskId>/content?index=0&download=1" \
  -H "Authorization: Bearer $TATUM_TOKEN" -o result.png
```

任务进行中请求返回 `409 TASK_NOT_READY`；失败任务、索引越界或结果文件过期返回 `404 RESULT_NOT_FOUND`。

## 7. 素材库接口

### GET /api/v1/library/items

权限：`library:read`。查询参数：`kind=image|video`、`q=名称/标签/生成参数关键词`（空格分隔多个词需全部命中；每个词匹配名称、标签与生成参数文本——提示词、最终提示词、负向提示词、模板名、模板字段值，忽略大小写；以 `#` 开头只匹配标签，如 `#海报`）、`tag=标签`（精确匹配单个标签，忽略大小写，可省略开头 `#`）、`mode`（生成模式：`text2image` / `image2image` / `text2video` / `image2video` / `inpaint` / `edit`）、`style`（风格 id，如 `watercolor`）、`template`（作图模板 id）、`hasParams=1`（仅返回带生成参数快照的素材）、`limit`（1–200，默认 50）、`offset`（默认 0）。响应：

```json
{
  "object": "list",
  "items": [
    {
      "id": "4aec4e6e-4705-4535-b02b-643b433066b4",
      "object": "library.item",
      "name": "工作间.jpg",
      "kind": "image",
      "mime": "image/jpeg",
      "ext": ".jpg",
      "size": 372771,
      "width": 1729,
      "height": 917,
      "duration": null,
      "tags": ["海报", "暖色"],
      "params": {
        "version": 1,
        "source": "create",
        "mode": "text2image",
        "prompt": "晨光里的猫在窗台晒太阳",
        "promptFinal": "USE: Image generation. ...",
        "negativePrompt": "低清晰度, 水印",
        "style": "watercolor",
        "ratio": "1:1",
        "count": 1,
        "seed": "12345",
        "quality": "high",
        "provider": "OpenAI 兼容图片",
        "providerId": "openai",
        "template": { "id": "custom-xxx-1", "name": "晨光模板", "version": 1 },
        "templateValues": { "animal": "猫", "place": "窗台" }
      },
      "createdAt": 1797932251321,
      "updatedAt": 1797932251321,
      "contentUrl": "/api/v1/library/items/4aec4e6e-4705-4535-b02b-643b433066b4/content",
      "thumbUrl": "/api/v1/library/items/4aec4e6e-4705-4535-b02b-643b433066b4/thumb"
    }
  ],
  "total": 1,
  "limit": 50,
  "offset": 0,
  "stats": { "total": { "count": 1, "bytes": 372771 }, "image": { "count": 1, "bytes": 372771 }, "video": { "count": 0, "bytes": 0 } },
  "tags": [{ "name": "海报", "key": "海报", "count": 1 }],
  "paramFacets": {
    "withParams": 1,
    "modes": [{ "value": "text2image", "count": 1 }],
    "styles": [{ "value": "watercolor", "count": 1 }],
    "templates": [{ "id": "custom-xxx-1", "name": "晨光模板", "count": 1 }]
  }
}
```

`tags` 与 `paramFacets` 均按当前 `kind` 汇总（不受 `q`、`tag`、`mode`、`style`、`template`、`hasParams` 影响）：`tags` 按出现次数倒序；`paramFacets` 只统计带 `params` 的素材（`withParams`、`modes`、`styles` 不含 `none`、`templates` 按模板 id 合并并带名称，均按次数倒序、同数按名称排序）；每个条目最多 12 个标签、单个标签最多 20 字符，标签清洗与校验规则同界面素材库。

`params` 为生成参数快照，无参数时为 `null`。可能出现的字段：`version`（固定 1）、`source`（`create` / `refine` / `inpaint` / `batch` / `edit`）、`mode`（`text2image` / `image2image` / `text2video` / `image2video` / `inpaint` / `edit`）、`prompt` / `promptFinal`、`negativePrompt` / `negativeFinal`、`style`、`skill`、`skillStyle`、`ratio` / `size`、`count`、`seed`、`strength`、`quality`、`resolution`、`duration`、`perRef`、`refCount`（仅参考图数量）、`template`（`{ id, name, version }`）与 `templateValues`、`providerId` / `provider`、`taskId`、`inpaint`（`{ feather, preserveOutside }`）。快照只保存可复用的文本与数值，**不包含参考图、首帧图、蒙版等图片数据**；未列出的字段会被服务端丢弃。

### POST /api/v1/library/items

权限：`library:write`。请求体为文件原始字节（不是 multipart），文件名通过请求头 `X-Tatum-Filename`（URL 编码，如 `%E4%B8%BB%E5%9B%BE.png`）或查询参数 `?name=` 指定；类型由文件内容校验，JPG/PNG/WebP 图片与 MP4/MOV/WebM/MKV/AVI 视频。成功返回 201 `{ "object": "library.item", "item": { ... } }`。

```bash
curl -s -X POST "http://127.0.0.1:5173/api/v1/library/items?name=sku-001.png" \
  -H "Authorization: Bearer $TATUM_TOKEN" \
  -H "Content-Type: image/png" \
  --data-binary @sku-001.png
```

### GET /api/v1/library/items/:id/content

权限：`library:read`。返回素材原始字节，支持 `Range`、`HEAD` 与 `?download=1`。

### GET /api/v1/library/items/:id/thumb

权限：`library:read`。返回素材缩略图（webp 或 jpg）；没有缩略图返回 404。

> 素材的删除、重命名、标签编辑与生成参数编辑仍只在本机 `/library` 页面操作，不在 v1 中暴露；v1 上传的素材默认没有标签且 `params` 为 `null`，由本机页面维护。

## 8. 轮询与完整示例

```js
const BASE = 'http://127.0.0.1:5173/api/v1';
const headers = { Authorization: `Bearer ${process.env.TATUM_TOKEN}`, 'Content-Type': 'application/json' };

async function generateImage(prompt) {
  const created = await fetch(`${BASE}/images`, {
    method: 'POST',
    headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ kind: 'text2image', prompt, ratio: '1:1', count: 1 }),
  }).then((r) => r.json());
  if (!created.id) throw new Error(JSON.stringify(created));

  for (;;) {
    const task = await fetch(`${BASE}/tasks/${created.id}`, { headers }).then((r) => r.json());
    if (task.status === 'succeeded') {
      const buf = Buffer.from(await fetch(`${BASE}/tasks/${created.id}/content?index=0`, { headers }).then((r) => r.arrayBuffer()));
      return buf; // PNG 等二进制
    }
    if (task.status === 'failed') throw new Error(task.error?.message || '生成失败');
    await new Promise((r) => setTimeout(r, 1500));
  }
}
```

Python 示例（仅标准库之外需 requests）：

```python
import requests, time, os

BASE = "http://127.0.0.1:5173/api/v1"
H = {"Authorization": f"Bearer {os.environ['TATUM_TOKEN']}"}

r = requests.post(f"{BASE}/images", headers=H, json={"kind": "text2image", "prompt": "陶瓷马克杯，纯白背景", "count": 1})
task_id = r.json()["id"]
while True:
    t = requests.get(f"{BASE}/tasks/{task_id}", headers=H).json()
    if t["status"] == "succeeded":
        data = requests.get(f"{BASE}/tasks/{task_id}/content?index=0", headers=H).content
        open("result.png", "wb").write(data)
        break
    if t["status"] == "failed":
        raise RuntimeError(t["error"]["message"])
    time.sleep(1.5)
```

## 9. 局域网 / 其他设备访问

默认只监听本机回环地址 `127.0.0.1`，其他设备无法连接。确需让同一局域网的其他系统调用时，显式设置 `HOST`：

```bash
HOST=0.0.0.0 npm start        # 或打包版：在启动环境中设置 HOST=0.0.0.0
```

- 外部设备只能访问 `/api/v1/*`（需 Bearer Token）与静态页面；
- 界面使用的 `/api/*`（保存文件夹、批量处理、素材库管理、设置、技能管理等）仍然只接受回环地址且需要 `X-Tatum-Local` 请求头，局域网访问一律 403；
- 公网暴露前请自行在反向代理上启用 HTTPS、访问限制与防火墙，Tatum 自身不内置 TLS；
- v1 响应不设置 CORS 头，浏览器跨站页面无法直接调用；服务端 / 脚本调用不受影响。

## 10. 数据与清理

- Token 哈希：`data/api-tokens.json`（仅存 SHA-256 与前缀，不存明文）；
- 任务元数据：`data/api/tasks.json`（不含 base64 结果）；
- 任务结果：`data/api/results/<taskId>/<index>.<ext>`，保留 7 天；任务元数据同样保留 7 天后清理；
- 删除对应目录 / 撤销 Token 不会影响素材库与界面历史记录；界面作品仍存浏览器 IndexedDB。
