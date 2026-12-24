/**
 * Personal Agent REST API：
 * - GET    /api/personal-agent/state
 * - PUT    /api/personal-agent/config
 * - POST   /api/personal-agent/follow-ups
 * - PATCH  /api/personal-agent/follow-ups/:id
 * - DELETE /api/personal-agent/follow-ups/:id
 * - POST   /api/personal-agent/outreach/:id/feedback
 * - POST   /api/personal-agent/trigger
 */

import { Router, type Request, type Response } from 'express';
import type { PersonalAgentService } from '../personal-agent/PersonalAgentService.js';
import type { FollowUpStatus, OutreachFeedback, OutreachKind, OutreachPriority } from '../personal-agent/types.js';

function getUserId(req: Request): string | null {
  const uid = req.userId;
  if (!uid || uid === 'anonymous') return null;
  return uid;
}

const VALID_TRIGGER_KINDS = new Set<Exclude<OutreachKind, 'event_report'>>([
  'morning_briefing',
  'evening_review',
  'follow_up',
  'idle_care',
  'initiative',
]);

const VALID_FEEDBACK = new Set<OutreachFeedback>(['helpful', 'snoozed', 'muted', 'dismissed']);
const VALID_STATUS = new Set<FollowUpStatus>(['open', 'reminded', 'snoozed', 'done', 'dismissed']);
const VALID_PRIORITY = new Set<OutreachPriority>(['low', 'normal', 'urgent']);

export function createPersonalAgentRouter(service: PersonalAgentService): Router {
  const router = Router();

  router.get('/state', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const overview = await service.getOverview(userId);
    return res.json(overview);
  });

  router.put('/config', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    if (!req.body || typeof req.body !== 'object') {
      return res.status(400).json({ error: '无效的配置内容' });
    }
    const config = await service.updateConfig(userId, req.body);
    return res.json({ config });
  });

  router.post('/follow-ups', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (!title) return res.status(400).json({ error: '请输入跟进事项内容' });
    const priority = VALID_PRIORITY.has(req.body?.priority) ? (req.body.priority as OutreachPriority) : 'normal';
    const dueAt =
      typeof req.body?.dueAt === 'number' && Number.isFinite(req.body.dueAt)
        ? req.body.dueAt
        : typeof req.body?.dueAt === 'string' && req.body.dueAt.trim()
          ? Date.parse(req.body.dueAt)
          : null;
    const item = await service.createFollowUp(userId, {
      title,
      context: typeof req.body?.context === 'string' ? req.body.context : undefined,
      dueAt: Number.isFinite(dueAt as number) ? (dueAt as number) : null,
      priority,
      sourceSessionId: typeof req.body?.sourceSessionId === 'string' ? req.body.sourceSessionId : undefined,
    });
    return res.status(201).json({ item });
  });

  router.patch('/follow-ups/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const id = String(req.params.id ?? '');
    const status = VALID_STATUS.has(req.body?.status) ? (req.body.status as FollowUpStatus) : undefined;
    const priority = VALID_PRIORITY.has(req.body?.priority) ? (req.body.priority as OutreachPriority) : undefined;
    const snoozeMinutes =
      typeof req.body?.snoozeMinutes === 'number' && Number.isFinite(req.body.snoozeMinutes)
        ? req.body.snoozeMinutes
        : undefined;
    const item = await service.updateFollowUp(userId, id, {
      status,
      priority,
      snoozeMinutes,
      title: typeof req.body?.title === 'string' ? req.body.title : undefined,
      dueAt:
        req.body?.dueAt === null
          ? null
          : typeof req.body?.dueAt === 'number' && Number.isFinite(req.body.dueAt)
            ? req.body.dueAt
            : undefined,
    });
    if (!item) return res.status(404).json({ error: '跟进事项不存在' });
    return res.json({ item });
  });

  router.delete('/follow-ups/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const deleted = await service.deleteFollowUp(userId, String(req.params.id ?? ''));
    if (!deleted) return res.status(404).json({ error: '跟进事项不存在' });
    return res.json({ ok: true });
  });

  router.post('/outreach/:id/feedback', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const feedback = req.body?.feedback as OutreachFeedback;
    if (!VALID_FEEDBACK.has(feedback)) {
      return res.status(400).json({ error: '无效的反馈类型' });
    }
    const result = await service.recordFeedback(userId, String(req.params.id ?? ''), feedback, {
      muteKeyword: typeof req.body?.muteKeyword === 'string' ? req.body.muteKeyword : undefined,
      snoozeMinutes:
        typeof req.body?.snoozeMinutes === 'number' && Number.isFinite(req.body.snoozeMinutes)
          ? req.body.snoozeMinutes
          : undefined,
    });
    if (!result.ok) return res.status(404).json({ error: '主动消息记录不存在' });
    return res.json(result);
  });

  router.post('/trigger', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const kind = req.body?.kind as Exclude<OutreachKind, 'event_report'>;
    if (!VALID_TRIGGER_KINDS.has(kind)) {
      return res.status(400).json({ error: '不支持的主动触发类型' });
    }
    const record = await service.triggerNow(userId, kind);
    return res.json({ ok: true, record });
  });

  return router;
}
