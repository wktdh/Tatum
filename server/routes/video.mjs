// 视频编辑器接口（/api/video/*）：能力探测、素材上传/读取、导出与取消。
import { json, readBody, isLoopbackRequest, isUserAppRequest } from '../http.mjs';

export function registerVideoRoutes(router, { videoEditor }) {
  router.scope(
    '/api/video/',
    {
      middleware: [
        ({ req, res, pathname }) => {
          const mediaMatch = /^\/api\/video\/assets\/([a-f0-9-]{36})\/(media|download)$/.exec(pathname);
          // Media elements cannot set custom headers. Only expose registered opaque IDs on loopback.
          const loopback = isLoopbackRequest(req);
          if (!loopback || (!mediaMatch && !isUserAppRequest(req)) || req.headers['sec-fetch-site'] === 'cross-site') {
            json(res, 403, { error: '请从本机 Tatum 页面访问视频编辑器' });
            return false;
          }
          return true;
        },
      ],
      onError: (err, { res }) => {
        if (!res.headersSent && !res.destroyed) {
          json(res, 400, { error: err.code === 'ENOENT' ? '素材不存在或视频引擎未安装，请检查安装包' : err.message });
        }
      },
      fallback: ({ res }) => json(res, 404, { error: '视频接口不存在' }),
    },
    (r) => {
      r.route(['GET', 'HEAD'], '/api/video/assets/:id([a-f0-9-]{36})/media', async ({ req, res, params }) => {
        await videoEditor.media(req, res, params.id, false);
      });
      r.route(['GET', 'HEAD'], '/api/video/assets/:id([a-f0-9-]{36})/download', async ({ req, res, params }) => {
        await videoEditor.media(req, res, params.id, true);
      });
      r.get('/api/video/capabilities', ({ res }) => json(res, 200, videoEditor.capabilities()));
      r.get('/api/video/assets', async ({ res }) => json(res, 200, { assets: await videoEditor.list() }));
      r.post('/api/video/assets', async ({ req, res }) => {
        const name = decodeURIComponent(String(req.headers['x-tatum-filename'] || '素材'));
        json(res, 201, await videoEditor.upload(req, name));
      });
      r.post('/api/video/exports', async ({ req, res }) => {
        json(res, 202, await videoEditor.start(JSON.parse(await readBody(req, 256 * 1024))));
      });
      r.get('/api/video/exports/:id([a-f0-9-]{36})', ({ res, params }) => json(res, 200, videoEditor.view(params.id)));
      r.delete('/api/video/exports/:id([a-f0-9-]{36})', ({ res, params }) => json(res, 200, videoEditor.cancel(params.id)));
    }
  );
}
