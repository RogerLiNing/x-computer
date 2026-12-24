import type { QQSupervisor } from '../im-groups/QQSupervisor.js';
/**
 * 主脑拉群协作 REST API：
 * - GET    /api/im/groups
 * - GET    /api/im/groups/:id
 * - POST   /api/im/groups
 * - POST   /api/im/groups/:id/reply
 * - DELETE /api/im/groups/:id
 */

import { Router, type Request, type Response } from 'express';
import type { WorkGroupService } from '../im-groups/WorkGroupService.js';

function getUserId(req: Request): string | null {
  const uid = req.userId;
  if (!uid || uid === 'anonymous') return null;
  return uid;
}

export function createWorkGroupsRouter(service: WorkGroupService, qq?: QQSupervisor): Router {
  const router = Router();

  router.get('/', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const groups = await service.listGroups(userId);
    for (const group of groups) {
      if (service.isOperationalWait(group)) void service.resumeOperationalWait(userId, group.id);
    }
    return res.json({ groups });
  });

  router.get('/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const groupId = String(req.params.id ?? '');
    let group = await service.getGroup(userId, groupId);
    if (!group) return res.status(404).json({ error: '群聊不存在' });
    if (service.isOperationalWait(group)) {
      group = (await service.resumeOperationalWait(userId, groupId)) ?? group;
    }
    return res.json({ group });
  });

  router.post('/', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
    if (!goal) return res.status(400).json({ error: '请描述需要群里完成的目标' });
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : undefined;
    const botIds = Array.isArray(req.body?.botIds)
      ? req.body.botIds.filter((x: unknown): x is string => typeof x === 'string' && x.trim().length > 0)
      : undefined;
    try {
      const group = await service.createGroup(userId, { goal, title, botIds });
      return res.status(201).json({ group });
    } catch (err) {
      return res.status(500).json({ error: err instanceof Error ? err.message : '拉群失败' });
    }
  });

  router.post('/:id/qq', async (req: Request, res: Response) => {
    const uid = getUserId(req);
    if (!uid) return res.status(401).json({ error: '请先登录' });
    if (!qq) return res.status(503).json({ error: 'QQ 渠道未启用' });
    const id = String(req.params.id);
    res.set('Cache-Control', 'no-store');
    try {
      if (req.body?.revoke === true) {
        await qq.revoke(uid, id);
        return res.json({ revoked: true });
      }
      return res.json({ command: await qq.issue(uid, id) });
    } catch {
      return res.status(400).json({ error: '无法更新绑定，请检查项目群。' });
    }
  });

  router.post('/:id/reply', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
    if (!content) return res.status(400).json({ error: '回复内容不能为空' });
    try {
      const group = await service.postUserReply(userId, String(req.params.id ?? ''), content);
      return res.json({ group });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '回复失败' });
    }
  });

  router.delete('/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const ok = await service.deleteGroup(userId, String(req.params.id ?? ''));
    if (!ok) return res.status(404).json({ error: '群聊不存在' });
    return res.json({ ok: true });
  });

  return router;
}
