// HTTP 基础工具：常量、响应、请求体读取、本机与角色守卫。
// 路由层与服务层共用；不依赖具体领域模块。
import path from 'node:path';

export const MAX_REF_IMAGES = 10; // 参考图数量硬上限，具体以服务商能力为准
// 原始参考图每张上限 25MB，按 base64 开销与 JSON 余量限定请求大小。
export const MAX_BODY = Math.ceil(MAX_REF_IMAGES * 25 * 1024 * 1024 * 4 / 3) + 2 * 1024 * 1024;
export const MAX_IMAGE_COUNT = 10; // 单次生成数量上限
export const SAVE_MAX_BYTES = 512 * 1024 * 1024; // 服务端代写保存文件夹时单个文件上限
export const LOCAL_HEADER = 'x-tatum-local';
// 'source' = 跟随参考图原始尺寸，'custom' = 自定义宽高，其余为固定比例
export const RATIO_IDS = ['1:1', '4:3', '3:4', '16:9', '9:16', '21:9', '3:2', '2:3', 'source', 'custom'];
export const SIZE_MIN = 64;
export const SIZE_MAX = 8192;
export const SEED_MAX = 2147483647; // 与方舟 seed 取值上限一致（0 ~ 2^31-1）
export const SEED_SPAN = SEED_MAX + 1;

export const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export function json(res, code, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(body),
  });
  res.end(body);
}

export function readBody(req, limit = MAX_BODY) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('请求体过大，请压缩参考图后重试'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** 读取二进制请求体（模板封面/示例图上传），超过上限立即拒绝 */
export function readBuffer(req, limit, message = '上传内容过大') {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let over = false;
    req.on('data', (chunk) => {
      if (over) return;
      size += chunk.length;
      if (size > limit) {
        over = true;
        chunks.length = 0;
        reject(Object.assign(new Error(message), { statusCode: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (!over) resolve(Buffer.concat(chunks));
    });
    req.on('error', (err) => {
      if (!over) reject(err);
    });
  });
}

/* ============================================================
   本机请求守卫：仅接受本机回环请求 + 自定义请求头，
   防止跨站页面或局域网设备调用。
   ============================================================ */

export function isLoopbackRequest(req) {
  const addr = String(req.socket?.remoteAddress || '');
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export function isLocalAppRequest(req) {
  return isLoopbackRequest(req) && req.headers[LOCAL_HEADER] === '1';
}

export function isUserAppRequest(req) {
  return Boolean(req.user) && req.headers[LOCAL_HEADER] === '1';
}

export function requireUser(req, res) {
  if (!req.user) {
    json(res, 401, { error: '请先登录 Tatum' });
    return null;
  }
  return req.user;
}

export function requireAdmin(req, res) {
  const user = requireUser(req, res);
  if (!user) return null;
  if (user.role !== 'admin') {
    json(res, 403, { error: '仅管理员可执行此操作' });
    return null;
  }
  return user;
}

/** 仅本机页面可用：失败时直接返回 403 与指定文案（各接口文案不同，由调用方传入） */
export function requireLocal(req, res, message) {
  if (isLocalAppRequest(req)) return true;
  json(res, 403, { error: message });
  return false;
}

/** 路径里的文件名清洗：去掉目录与非法字符 */
export function sanitizeFilename(raw) {
  let name = String(raw || '');
  try {
    name = decodeURIComponent(name);
  } catch {}
  name = path
    .basename(name)
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_')
    .trim();
  if (!name || name === '.' || name === '..') name = `tatum-${Date.now()}.png`;
  return name.slice(0, 180);
}
