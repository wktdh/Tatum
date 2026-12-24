# 开发规范（Contributing）

本文件是 Phase 0 立规范的落地说明，配套文档：`docs/ARCHITECTURE-PLAN.md`（演进规划）、`docs/adr/`（架构决策）、`ARCHITECTURE.md`（工程事实来源）。**新增与修改代码均须遵守**，与既有约定冲突时先更新 ADR。

## 常用命令

| 命令 | 作用 |
| --- | --- |
| `npm run dev` | 开发模式（Vite 5173 + Node API 5174，`/api` 代理） |
| `npm run build` | 生产构建到 `dist/` |
| `npm start` | 启动生产服务（托管 `dist/`，默认 `127.0.0.1:5173`） |
| `npm run lint` | ESLint 检查（0 错误为通过；历史遗留为 warning） |
| `npm test` | 语法检查 + ESLint + 稳定测试集（不含构建） |
| `npm run check` | 完整门禁：语法 → ESLint → 测试 → 构建冒烟 |
| `npm run check -- --skip-build` | 跳过构建，其余同上 |
| `npm run check -- --verbose` | 打印每个测试脚本的完整输出 |

单项测试仍可单独运行：`test:library`、`test:templates`、`test:tasks`、`test:inpaint`、`test:image`、`test:video`、`test:video-quality`。

> 说明：`test:video` 与 `test:video-quality` 目前尚未适配管理员初始化/登录 Cookie 门禁，未纳入默认 `check`；修复前单独运行会失败，改动视频链路时请一并处理。

## 改动落到哪里

| 改动类型 | 落位 | 不允许 |
| --- | --- | --- |
| 页面 / 页面交互 | `public/js/<page>/`；共性进 `public/js/shared/` | 页面直接写 fetch、拼鉴权头、直连模型厂商 |
| 本机接口 | 路由放 `server/routes/<domain>.mjs` 并通过 `router.scope/get/post/...` 注册；领域函数放 `lib/` 或 `server/` 服务模块 | 在 `server.mjs` 继续堆叠无关分支或手写 `if` 链 |
| 业务规则 | 领域模块；前后端共用规则最终进 `shared/domain/` | 组件或路由里复制一份规则 |
| 持久化结构 | 原子写 + repository；结构变更带版本号与迁移 | 直接写 `data/` 路径文件 |
| 模型 / 服务商 | `providers/` 适配器 + 能力描述 | 在页面或 `normalize()` 里写死模型规则 |
| 测试 | `scripts/test-*.mjs`；新规则补单测、新接口补集成测试 | 只手工验证不落测试 |

依赖方向：`表现层 → 接入层 → 领域层 → 基础设施 / providers`，不得反向；详见 [ADR 0002](docs/adr/0002-layering-and-dependency-direction.md)。

## 契约与数据

- 错误响应统一为 `{ "error": { "code": "...", "message": "..." } }`；新增接口不得返回裸字符串错误。
- 本机接口一律使用 `isLocalAppRequest(req)` 守卫；新增 `data/` 结构必须考虑旧数据兼容与迁移。
- `/api/v1` 只做兼容性增量变更；字段含义或分页语义变化须更新 `docs/API.md`。
- 安全边界不放松：默认仅监听回环地址；密钥/Token 明文只存本机 `data/`（已 gitignore）且不回显；删除/写文件类接口校验归属与路径边界。

## 测试与交付

1. 改规则：补对应单测；改 HTTP 行为：补集成测试；改主要页面流程：跑 E2E 冒烟（必要时补脚本，临时脚本不留在 `tmp/`）。
2. 交付前执行 `npm run check`，通过后才算完成。
3. 涉及结构、接口、持久化或用户体验的变更，同步更新 `ARCHITECTURE.md`、`README.md`、`docs/`；架构级取舍新增 ADR。
4. ESLint 基线：当前 0 error、若干历史 warning；新增代码不得引入新的 error，尽量不新增 warning。剩余 1 处历史遗留 `no-undef`（`scripts/test-image-reference.mjs` 的 `nativeAppFetch` 声明在 try 块内、finally 不可见）待修复后把 `no-undef` 恢复为 error。

## 当前技术债（后续阶段处理）

- `public/js/create/state.js`、`public/js/library/LibraryApp.vue`、`public/styles.css` 仍为前端热点文件（Phase 1 后续 / Phase 2 拆分）；`server.mjs` 已于 Phase 1 路由拆分完成瘦身（约 220 行）。
- 标签/参数/模板字段规则在前后端各有一份（Phase 2 收敛到 `shared/domain/`）。
- 前端 7 处请求封装与鉴权头处理分散（Phase 1 收敛到 `shared/http.js`）。
- 界面任务、v1 任务、批量、视频导出四套执行链路（Phase 3 统一 Job）。
- 视频测试未适配认证门禁（见上）。
