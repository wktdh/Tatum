// 对外 API Token 管理（/api/tokens*，仅本机页面）。
import { json, readBody, isLocalAppRequest } from '../http.mjs';

export function registerTokenRoutes(router, { openapi }) {
  router.scope(
    '/api/tokens',
    {
      middleware: [
        ({ req, res }) => {
          if (!isLocalAppRequest(req)) {
            json(res, 403, { error: '仅允许本机 Tatum 页面管理 API Token' });
            return false;
          }
          return true;
        },
      ],
      fallback: ({ res }) => json(res, 404, { error: 'Token 接口不存在' }),
    },
    (r) => {
      r.get('/api/tokens', ({ res }) => {
        json(res, 200, { tokens: openapi.tokens.list(), scopes: openapi.tokens.scopes, limits: openapi.limits });
      });
      r.post('/api/tokens', async ({ req, res }) => {
        let payload;
        try {
          payload = JSON.parse((await readBody(req, 16 * 1024)) || '{}');
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        try {
          json(res, 201, openapi.tokens.create(payload || {}));
        } catch (err) {
          json(res, 400, { error: err?.message || '创建 Token 失败' });
        }
      });
      r.delete('/api/tokens/:id([a-f0-9-]{36})', ({ res, params }) => {
        try {
          json(res, 200, { ok: true, ...openapi.tokens.revoke(params.id) });
        } catch (err) {
          json(res, 404, { error: err?.message || 'Token 不存在或已撤销' });
        }
      });
    }
  );
}
