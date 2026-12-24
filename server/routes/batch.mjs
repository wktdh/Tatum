// 批量处理队列接口（/api/batch*，仅本机页面）。
import path from 'node:path';
import { opendir } from 'node:fs/promises';
import { statSync } from 'node:fs';
import { json, readBody, isLocalAppRequest } from '../http.mjs';
import {
  getBatchStatus,
  getBatchImage,
  setBatchDir,
  setBatchSource,
  setBatchOutMode,
  setBatchLibraryInput,
  getBatchLibraryInput,
  setBatchOptions,
  startBatch,
  pauseBatch,
  resumeBatch,
  retryFailed,
  resetBatch,
} from '../../lib/batch.mjs';
import {
  cancelActivePicker,
  pickFolderNative,
  getBatchInputVersion,
  bumpBatchInputVersion,
} from '../folder.mjs';

export function registerBatchRoutes(router) {
  router.scope(
    '/api/batch',
    {
      middleware: [
        ({ req, res }) => {
          if (!isLocalAppRequest(req)) {
            json(res, 403, { error: '仅允许本机页面使用批量处理' });
            return false;
          }
          return true;
        },
      ],
      onError: (err, { res }) => {
        json(res, err.statusCode || 400, { error: err?.message || '批量处理操作失败' });
      },
      fallback: ({ res }) => json(res, 404, { error: '接口不存在' }),
    },
    (r) => {
      r.get('/api/batch', ({ res }) => json(res, 200, getBatchStatus()));

      r.get('/api/batch/image', async ({ res, url }) => {
        const { buffer, mime } = await getBatchImage(url.searchParams.get('rel'), {
          kind: url.searchParams.get('kind') || 'output',
          thumbnail: url.searchParams.get('full') !== '1',
          version: url.searchParams.get('v') || '',
        });
        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': buffer.length,
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        res.end(buffer);
      });

      r.get('/api/batch/library-input', ({ res }) => json(res, 200, getBatchLibraryInput()));

      const parseSmallBody = async (req) => JSON.parse((await readBody(req, 64 * 1024)) || '{}');

      r.post('/api/batch/source', async ({ req, res }) => {
        let body;
        try {
          body = await parseSmallBody(req);
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 200, setBatchSource(body.inSource));
      });

      r.post('/api/batch/out-mode', async ({ req, res }) => {
        let body;
        try {
          body = await parseSmallBody(req);
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 200, setBatchOutMode(body.outMode));
      });

      r.post('/api/batch/library-input', async ({ req, res }) => {
        let body;
        try {
          body = await parseSmallBody(req);
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        json(res, 200, setBatchLibraryInput(body.ids));
      });

      r.post('/api/batch/input-dir', async ({ req, res }) => {
        let body;
        try {
          body = await parseSmallBody(req);
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        const dir = typeof body?.dir === 'string' ? body.dir.trim().replace(/^"(.*)"$/, '$1') : '';
        const windowsRelative = process.platform === 'win32' && !/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(dir);
        if (!path.isAbsolute(dir) || dir.includes('\0') || windowsRelative) {
          json(res, 400, { error: '请输入完整的文件夹路径' });
          return;
        }
        const inputDir = path.resolve(dir);
        try {
          const folder = await opendir(inputDir);
          await folder.close();
        } catch (err) {
          const error = err.code === 'ENOTDIR' ? '所填路径不是文件夹' : '找不到该文件夹或没有读取权限';
          json(res, 400, { error });
          return;
        }
        const next = setBatchDir('in', inputDir);
        bumpBatchInputVersion();
        json(res, 200, next);
      });

      r.post('/api/batch/pick', async ({ req, res }) => {
        let body = {};
        try {
          body = await parseSmallBody(req);
        } catch {}
        const target = body.target === 'out' ? 'out' : 'in';
        const inputVersion = getBatchInputVersion();
        await cancelActivePicker();
        try {
          const current = getBatchStatus();
          const picked = await pickFolderNative(
            target === 'out' ? '选择输出文件夹' : '选择输入文件夹',
            target === 'out' ? current.outDir : current.dirIn
          );
          if (!picked || (target === 'in' && inputVersion !== getBatchInputVersion())) {
            json(res, 200, { canceled: true, ...getBatchStatus() });
            return;
          }
          let info = null;
          try {
            info = statSync(picked);
          } catch {}
          if (!info?.isDirectory()) {
            json(res, 400, { error: '所选路径不是有效文件夹' });
            return;
          }
          const next = setBatchDir(target, picked);
          json(res, 200, { canceled: false, ...next });
        } catch (err) {
          json(res, 500, { error: err?.message || '打开文件夹选择框失败' });
        }
      });

      const startOrOptions = async ({ req, res, pathname }) => {
        let body;
        try {
          body = await parseSmallBody(req);
        } catch {
          json(res, 400, { error: '请求格式错误' });
          return;
        }
        const next = pathname === '/api/batch/start' ? await startBatch(body) : setBatchOptions(body);
        json(res, 200, next);
      };
      r.post('/api/batch/start', startOrOptions);
      r.post('/api/batch/options', startOrOptions);

      r.post('/api/batch/pause', ({ res }) => json(res, 200, pauseBatch()));
      r.post('/api/batch/resume', ({ res }) => json(res, 200, resumeBatch()));
      r.post('/api/batch/retry', ({ res }) => json(res, 200, retryFailed()));
      r.post('/api/batch/reset', ({ res }) => json(res, 200, resetBatch()));
    }
  );
}
