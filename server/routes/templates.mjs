// 作图模板接口（/api/templates*）：CRUD、素材图片、导入导出与组装预览（本机页面 + 归属隔离）。
import { readTemplateAsset } from '../../lib/templates.mjs';
import { STYLE_IDS } from '../../lib/styles.mjs';
import {
  listTemplates,
  getTemplate,
  createTemplate,
  updateTemplate,
  deleteTemplate,
  resolveTemplate,
  resolveTemplateDraft,
  applyTemplateExtraPrompt,
  saveTemplateAsset,
  exportTemplate,
  importTemplate,
  TEMPLATE_LIMITS,
} from '../../lib/templates.mjs';
import { json, readBody, readBuffer, isLocalAppRequest, isLoopbackRequest } from '../http.mjs';

const ASSET_READ_RE = /^\/api\/templates\/([^/]+)\/asset\/(.+)$/;

export function registerTemplateRoutes(router) {
  router.scope(
    '/api/templates',
    {
      middleware: [
        ({ req, res, pathname }) => {
          // 模板封面/示例图会被 <img> 直接引用（无法附带自定义请求头）：类似素材库媒体，仅限本机回环 + 已登录用户
          const assetRead = ASSET_READ_RE.exec(pathname);
          if (assetRead && ['GET', 'HEAD'].includes(req.method)) return true;
          if (!isLocalAppRequest(req)) {
            json(res, 403, { error: '仅允许本机 Tatum 页面访问作图模板' });
            return false;
          }
          return true;
        },
      ],
      onError: (err, { res }) => {
        if (!res.headersSent) json(res, err.statusCode || 400, { error: err?.message || '模板操作失败' });
      },
      fallback: ({ res }) => json(res, 404, { error: '模板接口不存在' }),
    },
    (r) => {
      r.route(['GET', 'HEAD'], '/api/templates/:id/asset/*', ({ req, res, pathname }) => {
        const assetRead = ASSET_READ_RE.exec(pathname);
        if (!assetRead) {
          json(res, 404, { error: '模板接口不存在' });
          return;
        }
        if (!isLoopbackRequest(req) || req.headers['sec-fetch-site'] === 'cross-site') {
          json(res, 403, { error: '请从本机 Tatum 页面访问模板图片' });
          return;
        }
        try {
          const id = decodeURIComponent(assetRead[1]);
          const file = decodeURIComponent(assetRead[2]);
          const asset = readTemplateAsset(id, file, req.user.id);
          res.writeHead(200, {
            'Content-Type': asset.mime,
            'Content-Length': asset.buffer.length,
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          });
          if (req.method === 'HEAD') res.end();
          else res.end(asset.buffer);
        } catch (err) {
          if (!res.headersSent) json(res, err.statusCode || 404, { error: err?.message || '模板图片不存在' });
          else res.end();
        }
      });

      r.get('/api/templates', ({ req, res, url }) => {
        const userId = req.user.id;
        const all = url.searchParams.get('all') === '1' && req.user.role === 'admin';
        json(res, 200, {
          templates: listTemplates({
            userId,
            kind: url.searchParams.get('kind') || '',
            q: url.searchParams.get('q') || '',
            all,
          }),
        });
      });

      r.post('/api/templates', async ({ req, res }) => {
        const userId = req.user.id;
        let body;
        try {
          body = JSON.parse((await readBody(req, 256 * 1024)) || '{}');
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 201, { template: createTemplate(body, userId) });
      });

      r.post('/api/templates/import', async ({ req, res }) => {
        const userId = req.user.id;
        let body;
        try {
          const limit = Math.ceil(TEMPLATE_LIMITS.assetBytes * 5 * 1.5) + 2 * 1024 * 1024;
          body = JSON.parse((await readBody(req, limit)) || '{}');
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 201, { template: importTemplate(body, userId) });
      });

      r.post('/api/templates/preview', async ({ req, res }) => {
        const userId = req.user.id;
        let body;
        try {
          body = JSON.parse((await readBody(req, 512 * 1024)) || '{}');
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        const values =
          body.templateValues && typeof body.templateValues === 'object' && !Array.isArray(body.templateValues)
            ? body.templateValues
            : {};
        if (body.template && typeof body.template === 'object' && !Array.isArray(body.template)) {
          json(res, 200, resolveTemplateDraft(body.template, values));
          return;
        }
        const id = String(body.templateId || '').trim();
        if (!id) {
          json(res, 400, { error: '请选择模板或提供模板草稿' });
          return;
        }
        let template = getTemplate(id, userId);
        // 预览时可按用户显式选择的画面风格覆盖模板自带风格（与生成链路一致）
        const styleOverride = String(body.style || '').trim();
        if (STYLE_IDS.includes(styleOverride) && styleOverride !== 'none') {
          template = { ...template, style: styleOverride };
        }
        const resolved = resolveTemplate(template, values);
        if (typeof body.prompt === 'string') {
          resolved.prompt = applyTemplateExtraPrompt(resolved.prompt, body.prompt);
        }
        json(res, 200, resolved);
      });

      r.get('/api/templates/:id/export', ({ req, res, params }) => {
        json(res, 200, exportTemplate(decodeURIComponent(params.id), req.user.id));
      });

      r.post('/api/templates/:id/assets/:slot', async ({ req, res, params }) => {
        const userId = req.user.id;
        const id = decodeURIComponent(params.id);
        const slot = decodeURIComponent(params.slot);
        const buffer = await readBuffer(
          req,
          TEMPLATE_LIMITS.assetBytes + 1,
          `模板图片不能超过 ${Math.round(TEMPLATE_LIMITS.assetBytes / 1024 / 1024)} MB`
        );
        const saved = saveTemplateAsset(id, slot, buffer, userId);
        json(res, 200, { template: saved.template, file: saved.file });
      });

      r.get('/api/templates/:id', ({ req, res, params }) => {
        json(res, 200, { template: getTemplate(decodeURIComponent(params.id), req.user.id) });
      });

      r.put('/api/templates/:id', async ({ req, res, params }) => {
        const userId = req.user.id;
        const id = decodeURIComponent(params.id);
        let body;
        try {
          body = JSON.parse((await readBody(req, 256 * 1024)) || '{}');
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 200, { template: updateTemplate(id, body, userId) });
      });

      r.delete('/api/templates/:id', ({ req, res, params }) => {
        const id = decodeURIComponent(params.id);
        deleteTemplate(id, req.user.id);
        json(res, 200, { ok: true, id });
      });
    }
  );
}
