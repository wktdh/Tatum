// 设置与保存位置接口：/api/settings、/api/save-folder*、/api/save-file（仅本机页面）。
import path from 'node:path';
import { statSync } from 'node:fs';
import { saveSetting } from '../../lib/settings.mjs';
import { json, readBody, requireLocal } from '../http.mjs';
import { settingsPayload, persistSettings } from '../settings-service.mjs';
import {
  saveFolderInfo,
  cancelActivePicker,
  pickFolderNative,
  handleSaveFile,
} from '../folder.mjs';

export function registerSettingsRoutes(router) {
  router.get('/api/settings', ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机 Tatum 页面读取设置')) return;
    json(res, 200, settingsPayload());
  });

  router.post('/api/settings', async ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机 Tatum 页面修改设置')) return;
    const raw = await readBody(req, 256 * 1024);
    let payload;
    try {
      payload = JSON.parse(raw || '{}');
    } catch {
      json(res, 400, { error: '请求格式错误' });
      return;
    }
    try {
      const saved = persistSettings(payload);
      json(res, 200, { ok: true, ...saved });
    } catch (err) {
      json(res, 400, { error: err.message || '保存失败' });
    }
  });

  router.get('/api/save-folder', ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机页面访问保存设置')) return;
    json(res, 200, saveFolderInfo());
  });

  router.post('/api/save-folder/pick', async ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机页面选择保存文件夹')) return;
    await cancelActivePicker();
    try {
      const picked = await pickFolderNative('选择 Tatum 作品保存文件夹');
      if (!picked) {
        json(res, 200, { canceled: true });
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
      saveSetting({ SAVE_DIR: picked });
      json(res, 200, { dir: picked, name: path.basename(picked) || picked });
    } catch (err) {
      json(res, 500, { error: err?.message || '打开文件夹选择框失败' });
    }
  });

  router.post('/api/save-folder/reset', ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机页面修改保存设置')) return;
    saveSetting({ SAVE_DIR: '' });
    json(res, 200, { ok: true, dir: '', name: '' });
  });

  router.post('/api/save-file', async ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机页面写入保存文件夹')) return;
    await handleSaveFile(req, res);
  });
}
