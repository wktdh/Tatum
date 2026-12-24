// 提示词 Skill 接口：保存与删除自定义 Skill（仅本机页面）。
import { json, readBody, requireLocal } from '../http.mjs';
import { listSkills, createSkill, deleteSkill } from '../../lib/skills.mjs';

export function registerSkillRoutes(router, { ROOT }) {
  router.post('/api/skills', async ({ req, res }) => {
    if (!requireLocal(req, res, '仅允许本机页面保存 Skill')) return;
    let payload;
    try {
      const raw = await readBody(req, 64 * 1024);
      payload = JSON.parse(raw || '{}');
    } catch {
      json(res, 400, { error: '请求格式错误' });
      return;
    }
    try {
      const skill = createSkill(ROOT, payload || {});
      json(res, 200, { ok: true, skill, skills: listSkills() });
    } catch (err) {
      json(res, 400, { error: err?.message || '保存 Skill 失败' });
    }
  });

  router.delete('/api/skills/*', ({ req, res, pathname }) => {
    if (!requireLocal(req, res, '仅允许本机页面删除 Skill')) return;
    let id = '';
    try {
      id = decodeURIComponent(pathname.slice('/api/skills/'.length));
    } catch {
      json(res, 400, { error: '请求地址格式错误' });
      return;
    }
    try {
      const result = deleteSkill(ROOT, id);
      json(res, 200, { ok: true, id: result.id, skills: result.skills });
    } catch (err) {
      json(res, 400, { error: err?.message || '删除 Skill 失败' });
    }
  });
}
