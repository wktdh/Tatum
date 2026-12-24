// Tatum 本地服务入口：初始化运行环境、装配路由模块、全局门禁与启动生命周期。
// 路由实现见 server/routes/*.mjs；参数归一化见 server/params.mjs；生成执行见 server/generation.mjs。
import http from 'node:http';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import { loadEnv } from './lib/env.mjs';
import { initSettings } from './lib/settings.mjs';
import { initSkills } from './lib/skills.mjs';
import { initTemplates } from './lib/templates.mjs';
import { getImageProvider, getVideoProvider } from './providers/index.mjs';
import { createVideoEditor } from './lib/video.mjs';
import { createLibrary } from './lib/library.mjs';
import { createOpenApi } from './lib/openapi.mjs';
import { initTaskStore, closeTaskStore } from './lib/taskstore.mjs';
import { createAuth } from './lib/auth.mjs';
import { runAs } from './lib/identity.mjs';
import { initBatch } from './lib/batch.mjs';

import {
  json,
  readBody,
  LOCAL_HEADER,
  requireUser,
  requireAdmin,
  isLocalAppRequest,
} from './server/http.mjs';
import { createRouter } from './server/router.mjs';
import { createGenerationService } from './server/generation.mjs';
import { createStaticHandler } from './server/static.mjs';
import { registerVideoRoutes } from './server/routes/video.mjs';
import { registerLibraryRoutes } from './server/routes/library.mjs';
import { registerConfigRoutes } from './server/routes/config.mjs';
import { registerSettingsRoutes } from './server/routes/settings.mjs';
import { registerBatchRoutes } from './server/routes/batch.mjs';
import { registerTokenRoutes } from './server/routes/tokens.mjs';
import { registerSkillRoutes } from './server/routes/skills.mjs';
import { registerTemplateRoutes } from './server/routes/templates.mjs';
import { registerTaskRoutes } from './server/routes/tasks.mjs';

// 开发/直接运行 Node 时以源码目录为根；打包成 exe（SEA）后以可执行文件所在目录为根。
// 打包构建会通过 esbuild define 注入 __TATUM_PACKAGED__ = true。
const PACKAGED = typeof __TATUM_PACKAGED__ !== 'undefined' && __TATUM_PACKAGED__;
const ROOT = process.env.TATUM_ROOT || (PACKAGED ? path.dirname(process.execPath) : path.dirname(fileURLToPath(import.meta.url)));
loadEnv(ROOT);
initSettings(ROOT);
initSkills(ROOT);
const auth = createAuth(ROOT);
initTemplates(ROOT);
const videoEditor = createVideoEditor(ROOT);
const library = createLibrary(ROOT);
initBatch(ROOT, { getProvider: getImageProvider, library });
const taskStoreInfo = initTaskStore(ROOT);
if (taskStoreInfo.recovered) {
  console.log(`  [tasks] ${taskStoreInfo.recovered} 个上次未完成的生成任务已标记为中断`);
}

/** @type {Map<string, {status:string, stage:string, progress:number, items:any[], error:string|null, createdAt:number, params:any}>} */
const tasks = new Map();
const generation = createGenerationService(tasks);
const openapi = createOpenApi(ROOT, { library, submitTask: generation.submitGenerationTask, getUser: auth.user });
generation.attachOpenApi(openapi);

const PORT = Number(process.env.PORT || 5173);
// 默认只监听本机回环；确需局域网访问时显式设置 HOST=0.0.0.0，且只有 /api/v1（Token 鉴权）对外可用。
const HOST = String(process.env.HOST || '127.0.0.1');
const HOST_IS_LOOPBACK = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
// 前端构建产物目录（vite build 输出）：服务端只托管 dist，不再直接托管 public 源码
const DIST_DIR = path.join(ROOT, 'dist');
const serveStatic = createStaticHandler(DIST_DIR);

// 路由表：按域注册，匹配顺序即注册顺序
const router = createRouter();
registerVideoRoutes(router, { videoEditor });
registerLibraryRoutes(router, { library });
registerConfigRoutes(router);
registerSettingsRoutes(router);
registerBatchRoutes(router);
registerTokenRoutes(router, { openapi });
registerSkillRoutes(router, { ROOT });
registerTemplateRoutes(router);
registerTaskRoutes(router, { tasks, generation });

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  try {
    // 会话认证接口先于业务路由处理；注册仅首次初始化和登录后使用。
    if (pathname.startsWith('/api/auth/')) {
      await auth.handle(req, res, pathname, readBody, json);
      return;
    }
    req.user = auth.session(req);
    // 对外开放 API：独立的 Token 鉴权接口层，与 /api/* 的本机校验互不影响
    if (pathname === '/api/v1' || pathname.startsWith('/api/v1/')) {
      await openapi.handle(req, res, url, pathname);
      return;
    }
    if (pathname.startsWith('/api/')) {
      if (!requireUser(req, res)) return;
      auth.checkOrigin(req);
      if (!['GET', 'HEAD'].includes(req.method) && req.headers[LOCAL_HEADER] !== '1') {
        json(res, 403, { error: '缺少请求校验头' });
        return;
      }
      const adminOnly =
        pathname === '/api/settings' ||
        pathname.startsWith('/api/save-') ||
        pathname.startsWith('/api/batch') ||
        (pathname.startsWith('/api/skills') && req.method !== 'GET');
      if (adminOnly && (!requireAdmin(req, res) || !isLocalAppRequest(req))) {
        if (!res.headersSent) json(res, 403, { error: '此操作仅允许本机管理员使用' });
        return;
      }
    }
    return await runAs(req.user || { id: 'anonymous' }, async () => {
      try {
        const handled = await router.dispatch({ req, res, url, pathname, params: {}, user: req.user || null });
        if (handled) return;
        if (pathname.startsWith('/api/')) {
          json(res, 404, { error: '接口不存在' });
          return;
        }
        await serveStatic(req, res, pathname, url.search);
      } catch (err) {
        console.error('[server error]', err);
        if (!res.headersSent) json(res, 500, { error: err?.message || '服务器内部错误' });
        else res.end();
      }
    });
  } catch (err) {
    if (!res.headersSent) json(res, err.statusCode || 500, { error: err.statusCode ? err.message : '服务器内部错误' });
    else res.end();
  }
});

// 定期清理 1 小时前的任务，避免内存无限增长
setInterval(() => {
  const cutoff = Date.now() - 60 * 60 * 1000;
  for (const [id, task] of tasks) {
    if ((task.finishedAt || task.createdAt) < cutoff) tasks.delete(id);
  }
}, 10 * 60 * 1000).unref();

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error(`\n  端口 ${PORT} 已被占用。`);
    console.error(`  · 若已有一个实例在运行，直接访问 http://localhost:${PORT} 即可；`);
    console.error(`  · 或换端口启动：PORT=${PORT + 1} node server.mjs\n`);
    process.exit(1);
  }
  throw err;
});

function openBrowser(url) {
  if (process.env.TATUM_NO_OPEN === '1') return;
  try {
    if (process.platform === 'win32') {
      spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore', windowsHide: true }).unref();
    } else if (process.platform === 'darwin') {
      spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    } else {
      spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
    }
  } catch {}
}

server.listen(PORT, HOST, () => {
  const describe = (fn) => {
    try {
      const p = fn();
      return `${p.short || p.label}${p.id === 'mock' ? '（模拟模式，未调用真实接口）' : ''}`;
    } catch (err) {
      return err.message;
    }
  };
  console.log(`\n  Tatum 已启动`);
  console.log(`  本地地址:  http://localhost:${PORT}`);
  if (!HOST_IS_LOOPBACK) {
    console.log(`  对外监听:  HOST=${HOST}，其他设备可用 http://<本机IP>:${PORT}/api/v1（需 API Token）`);
    console.log(`             界面与本机接口 /api/* 仍只接受本机回环请求`);
  }
  console.log(`  对外 API:  http://localhost:${PORT}/api/v1（需在设置弹窗「对外 API」生成 Token）`);
  console.log(`  图片模型:  ${describe(getImageProvider)}`);
  console.log(`  视频模型:  ${describe(getVideoProvider)}`);
  console.log(`  模型配置:  界面右上角齿轮（写入 data/settings.json，.env 作为回退）`);
  if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
    console.log(`  前端产物:  未找到 dist/，先执行 npm run build；开发调试请用 npm run dev 打开 5173`);
  }
  console.log('');
  // 打包后的 exe 双击运行没有终端入口，自动打开默认浏览器
  if (PACKAGED) openBrowser(`http://localhost:${PORT}`);
});

process.on('exit', () => {
  videoEditor.shutdown();
  try {
    openapi.close();
  } catch {}
  try {
    closeTaskStore();
  } catch {}
});

for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  videoEditor.shutdown();
  try {
    openapi.close();
  } catch {}
  try {
    closeTaskStore();
  } catch {}
  server.close();
  setTimeout(() => process.exit(0), 1000).unref();
});
