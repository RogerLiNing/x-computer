import { Router } from 'express';
import type { WebPushService } from '../push/webPush.js';

function userIdOf(req: unknown): string | undefined {
  const userId = (req as { userId?: string }).userId;
  if (!userId || userId === 'anonymous') return undefined;
  return userId;
}

export function createPushRouter(push: WebPushService | null): Router {
  const router = Router();

  router.get('/push/vapid-public-key', async (_req, res) => {
    if (!push) return res.json({ enabled: false });
    try {
      res.json({ enabled: true, publicKey: await push.publicKey() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '推送未就绪' });
    }
  });

  router.get('/push/status', async (req, res) => {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: '需要登录' });
    if (!push) return res.json({ enabled: false, subscriptions: 0 });
    res.json({ enabled: true, subscriptions: await push.subscriptionCount(userId) });
  });

  router.post('/push/subscribe', async (req, res) => {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: '需要登录' });
    if (!push) return res.status(503).json({ error: '推送未启用' });
    try {
      await push.subscribe(userId, req.body);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '订阅失败' });
    }
  });

  router.post('/push/unsubscribe', async (req, res) => {
    const userId = userIdOf(req);
    if (!userId) return res.status(401).json({ error: '需要登录' });
    if (!push) return res.status(503).json({ error: '推送未启用' });
    try {
      await push.unsubscribe(userId, (req.body as { endpoint?: unknown } | undefined)?.endpoint);
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '取消订阅失败' });
    }
  });

  return router;
}
