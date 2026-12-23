import { Router } from 'express';
import type { AppDatabase } from '../db/database.js';
import { GoalStore } from '../goals/GoalStore.js';

export function createGoalsRouter(db: AppDatabase): Router {
  const router = Router();
  const store = new GoalStore(db);

  router.get('/goals', async (req, res) => {
    const userId = (req as { userId?: string }).userId;
    if (!userId || userId === 'anonymous') return res.status(401).json({ error: '需要登录' });
    try {
      res.json({ goals: await store.list(userId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : '读取目标失败' });
    }
  });

  router.post('/goals', async (req, res) => {
    const userId = (req as { userId?: string }).userId;
    if (!userId || userId === 'anonymous') return res.status(401).json({ error: '需要登录' });
    try {
      const goal = await store.upsert(userId, req.body ?? {});
      res.status(201).json({ goal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '保存目标失败' });
    }
  });

  router.put('/goals/:id', async (req, res) => {
    const userId = (req as { userId?: string }).userId;
    if (!userId || userId === 'anonymous') return res.status(401).json({ error: '需要登录' });
    try {
      const goal = await store.upsert(userId, { ...(req.body ?? {}), id: req.params.id });
      res.json({ goal });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : '更新目标失败' });
    }
  });

  return router;
}
