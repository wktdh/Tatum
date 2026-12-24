// 素材库接口（/api/library/*）：列表/检索、上传、单条读写改删、媒体与缩略图、ZIP 打包。
import { json, readBody, isLoopbackRequest, isUserAppRequest } from '../http.mjs';

export function registerLibraryRoutes(router, { library }) {
  router.scope(
    '/api/library',
    {
      middleware: [
        ({ req, res, pathname }) => {
          const mediaMatch = /^\/api\/library\/items\/([a-f0-9-]{36})\/(media|thumb)$/.exec(pathname);
          const archiveMatch = pathname === '/api/library/archive';
          // 图片/视频标签与下载链接无法附带自定义请求头，媒体、缩略图与打包下载仅限本机回环访问；其余接口还必须带本机校验头
          if (!isLoopbackRequest(req) || (!mediaMatch && !archiveMatch && !isUserAppRequest(req)) || req.headers['sec-fetch-site'] === 'cross-site') {
            json(res, 403, { error: '请从本机 Tatum 页面访问素材库' });
            return false;
          }
          return true;
        },
      ],
      onError: (err, { res }) => {
        if (res.headersSent) {
          if (!res.destroyed) res.destroy();
        } else if (!res.destroyed) {
          const code = /不存在|已被删除/.test(err?.message || '') ? 404 : 400;
          json(res, code, { error: err?.message || '素材库操作失败' });
        }
      },
      fallback: ({ res }) => json(res, 404, { error: '素材库接口不存在' }),
    },
    (r) => {
      r.get('/api/library/archive', async ({ res, url }) => {
        const ids = String(url.searchParams.get('ids') || '')
          .split(',')
          .map((v) => v.trim())
          .filter(Boolean);
        await library.archive(ids, res);
      });
      r.route(['GET', 'HEAD'], '/api/library/items/:id([a-f0-9-]{36})/media', async ({ req, res, url, params }) => {
        await library.media(req, res, params.id, url.searchParams.get('download') === '1');
      });
      r.route(['GET', 'HEAD'], '/api/library/items/:id([a-f0-9-]{36})/thumb', async ({ req, res, params }) => {
        await library.thumb(req, res, params.id);
      });
      r.get('/api/library/items', async ({ res, url }) => {
        json(
          res,
          200,
          await library.list({
            kind: url.searchParams.get('kind') || '',
            q: url.searchParams.get('q') || '',
            tag: url.searchParams.get('tag') || '',
            mode: url.searchParams.get('mode') || '',
            style: url.searchParams.get('style') || '',
            template: url.searchParams.get('template') || '',
            hasParams: url.searchParams.get('hasParams') === '1',
          })
        );
      });
      r.post('/api/library/items', async ({ req, res }) => {
        let name = '素材';
        try {
          name = decodeURIComponent(String(req.headers['x-tatum-filename'] || '素材'));
        } catch {}
        const item = await library.upload(req, name, String(req.headers['x-tatum-filetype'] || ''));
        json(res, 201, { item });
      });
      r.get('/api/library/items/:id([a-f0-9-]{36})', async ({ res, params }) => {
        json(res, 200, { item: await library.get(params.id) });
      });
      r.patch('/api/library/items/:id([a-f0-9-]{36})', async ({ req, res, params }) => {
        let body = {};
        try {
          body = JSON.parse((await readBody(req, 64 * 1024)) || '{}');
        } catch (err) {
          if (err?.statusCode === 413) {
            json(res, 413, { error: '生成参数过大，请精简后重试' });
            return;
          }
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 200, { item: await library.update(params.id, body) });
      });
      r.delete('/api/library/items/:id([a-f0-9-]{36})', async ({ res, params }) => {
        json(res, 200, { ok: true, ...(await library.remove(params.id)) });
      });
    }
  );
}
