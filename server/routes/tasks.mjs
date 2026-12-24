// 生成任务接口（/api/generate、/api/tasks、/api/task/:id）：界面发起、列表与轮询。
import { json, readBody, requireLocal } from '../http.mjs';
import { normalize, explicitTemplateFields } from '../params.mjs';
import { readTask, listStoredTasks, resolvedFromParams } from '../../lib/taskstore.mjs';

export function registerTaskRoutes(router, { tasks, generation }) {
  router.post('/api/generate', async ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机 Tatum 页面创建生成任务')) return;
    const raw = await readBody(req);
    let payload;
    try {
      payload = JSON.parse(raw || '{}');
    } catch {
      json(res, 400, { error: '请求格式错误' });
      return;
    }

    const kind = ['text2image', 'image2image', 'image2video', 'text2video'].includes(payload.kind)
      ? payload.kind
      : 'text2image';
    try {
      const rawParams =
        payload.params && typeof payload.params === 'object' && !Array.isArray(payload.params)
          ? payload.params
          : {};
      const params = normalize(rawParams);
      const explicit = explicitTemplateFields(rawParams);
      const { task, provider } = generation.submitGenerationTask({
        kind,
        params,
        source: 'ui',
        userId: req.user.id,
        explicit,
      });
      json(res, 202, { taskId: task.id, provider: provider.id });
    } catch (err) {
      json(res, err.statusCode || 400, { error: err?.message || '创建任务失败' });
    }
  });

  router.get('/api/tasks', ({ req, res, url }) => {
    if (!requireLocal(req, res, '仅允许本机 Tatum 页面查询任务列表')) return;
    const limit = Number(url.searchParams.get('limit') || 20);
    json(res, 200, { tasks: listStoredTasks(req.user.id, { limit }) });
  });

  router.get('/api/task/*', async ({ req, res, pathname }) => {
    if (!requireLocal(req, res, '仅允许本机 Tatum 页面查询任务')) return;
    const id = pathname.slice('/api/task/'.length);
    const task = tasks.get(id);
    if (task && task.userId === req.user.id && task.source === 'ui') {
      json(res, 200, {
        id: task.id,
        status: task.status,
        stage: task.stage,
        progress: task.progress,
        items: task.items,
        error: task.error,
        provider: task.provider,
        kind: task.kind,
        // 返回组装/解析后的关键参数（不含参考图等大字段），供前端历史快照与模板信息展示
        resolved: resolvedFromParams(task.params || {}),
      });
      return;
    }
    // 内存中没有（服务已重启，或超过内存保留时间被清理）：回退到 data/tasks 持久化记录
    const stored = await readTask(id, req.user.id);
    if (!stored) {
      json(res, 404, { error: '任务不存在或已过期' });
      return;
    }
    json(res, 200, {
      id: stored.id,
      status: stored.status,
      stage: stored.stage,
      progress: stored.progress,
      items: stored.items,
      error: stored.error,
      provider: stored.provider,
      kind: stored.kind,
      resolved: stored.resolved,
    });
  });
}
