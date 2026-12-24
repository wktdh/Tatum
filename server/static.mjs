// 静态资源托管：dist/ 构建产物、干净页面地址、未构建提示页。
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { json, MIME } from './http.mjs';

export function createStaticHandler(DIST_DIR) {
const NOT_BUILT_HTML = `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>Tatum · 前端尚未构建</title>
<style>body{font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;background:#f5f6fa;color:#232733;margin:0;padding:48px 20px;line-height:1.7}
main{max-width:640px;margin:0 auto;background:#fff;border:1px solid #e3e6ef;border-radius:14px;padding:28px 32px}
code{background:#eef0f6;border-radius:6px;padding:2px 7px;font-size:13px}li{margin:6px 0}</style></head>
<body><main><h2>Tatum 前端尚未构建</h2>
<p>当前服务端托管的是 <code>dist/</code> 下的构建产物，但还没有找到 <code>dist/index.html</code>。</p>
<ul>
  <li>生产运行：先在项目目录执行 <code>npm install</code>（首次）和 <code>npm run build</code>，再重启 <code>npm start</code>。</li>
  <li>开发调试：直接执行 <code>npm run dev</code>，打开 <code>http://localhost:5173</code>（Vite 提供页面并把 /api 代理到本服务）。</li>
</ul></main></body></html>`;

// 页面干净地址：/batch → batch.html；旧的 .html 地址重定向到干净地址
const CLEAN_PAGES = {
  '/batch': 'batch.html',
  '/video': 'video.html',
  '/image': 'image.html',
  '/library': 'library.html',
  '/templates': 'templates.html',
};
const CLEAN_REDIRECTS = {
  '/batch.html': '/batch',
  '/index.html': '/',
  '/video.html': '/video',
  '/video/': '/video',
  '/image.html': '/image',
  '/image/': '/image',
  '/library.html': '/library',
  '/library/': '/library',
  '/templates.html': '/templates',
  '/templates/': '/templates',
};

async function serveStatic(req, res, pathname, search) {
  if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
    res.writeHead(503, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(NOT_BUILT_HTML);
    return;
  }
  const redirect = CLEAN_REDIRECTS[pathname];
  if (redirect) {
    res.writeHead(301, { Location: redirect + (search || '') });
    res.end();
    return;
  }
  let route = pathname;
  if (route === '/batch/') {
    // 带尾斜杠会改变相对资源解析路径，统一跳到 /batch
    res.writeHead(301, { Location: '/batch' + (search || '') });
    res.end();
    return;
  }
  let relative = 'index.html';
  if (route !== '/') {
    try {
      relative = CLEAN_PAGES[route] || decodeURIComponent(route.replace(/^\/+/, ''));
    } catch {
      json(res, 400, { error: '路径格式错误' });
      return;
    }
  }
  const target = path.join(DIST_DIR, relative);
  const rel = path.relative(DIST_DIR, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    json(res, 403, { error: '禁止访问' });
    return;
  }
  try {
    const info = await stat(target);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(target);
    const ext = path.extname(target).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': data.length,
      // 带哈希的构建资源可长缓存；HTML 始终取最新
      'Cache-Control': relative.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(data);
  } catch {
    json(res, 404, { error: '页面不存在' });
  }
}

  return serveStatic;
}
