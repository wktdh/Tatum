// Vite 配置：前端源码仍放在 public/（Vite root），构建产物输出到 dist/ 由 server.mjs 托管。
// 开发模式（npm run dev）：Vite 监听 5173，/api 代理到本机 Node 服务（默认 5174，见 scripts/dev.mjs）。
import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const WEB_ROOT = path.join(ROOT_DIR, 'public');
const API_PORT = Number(process.env.TATUM_API_PORT || 5174);
const WEB_PORT = Number(process.env.TATUM_WEB_PORT || 5173);

// 开发 / 预览环境下的干净地址：/batch → /batch.html；.html 地址重定向到干净地址
const CLEAN_PAGES = {
  '/batch': '/batch.html',
  '/video': '/video.html',
  '/image': '/image.html',
  '/library': '/library.html',
  '/templates': '/templates.html',
};
const CLEAN_REDIRECTS = {
  '/batch.html': '/batch',
  '/batch/': '/batch',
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
function cleanUrlsPlugin() {
  const middleware = (req, res, next) => {
    if (!req.url) return next();
    const url = new URL(req.url, 'http://localhost');
    const redirect = CLEAN_REDIRECTS[url.pathname];
    if (redirect) {
      res.statusCode = 301;
      res.setHeader('Location', redirect + url.search);
      res.end();
      return;
    }
    const target = CLEAN_PAGES[url.pathname];
    if (target) req.url = target + url.search;
    next();
  };
  return {
    name: 'tatum-clean-urls',
    configureServer(server) {
      server.middlewares.use(middleware);
    },
    configurePreviewServer(server) {
      server.middlewares.use(middleware);
    },
  };
}

export default defineConfig({
  root: WEB_ROOT,
  base: './',
  publicDir: false,
  plugins: [vue(), cleanUrlsPlugin()],
  server: {
    port: WEB_PORT,
    strictPort: true,
    proxy: {
      '/api': { target: `http://127.0.0.1:${API_PORT}`, changeOrigin: false },
    },
  },
  build: {
    outDir: path.join(ROOT_DIR, 'dist'),
    // 不交给 Vite 清空输出目录：本机环境的回收站删除钩子会超时（[safe-delete] ETIMEDOUT）。
    // 需要干净产物时先手动删除 dist/ 再构建。
    emptyOutDir: false,
    target: 'esnext',
    rollupOptions: {
      input: {
        main: path.join(WEB_ROOT, 'index.html'),
        batch: path.join(WEB_ROOT, 'batch.html'),
        video: path.join(WEB_ROOT, 'video.html'),
        image: path.join(WEB_ROOT, 'image.html'),
        library: path.join(WEB_ROOT, 'library.html'),
        templates: path.join(WEB_ROOT, 'templates.html'),
      },
    },
  },
});
