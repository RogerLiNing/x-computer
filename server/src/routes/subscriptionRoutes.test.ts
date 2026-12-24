import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createSubscriptionRoutes } from './subscriptionRoutes.js';
import type { SubscriptionService } from '../subscription/SubscriptionService.js';

function appFor(limits: { aiCallsLimit: number; storageLimit: number; concurrentTasksLimit: number }) {
  const service = {
    getUserSubscription: async () => null,
    getQuotaLimits: async () => limits,
    getCurrentUsage: async () => ({ aiCalls: '216', storage: 0, tasks: 0 }),
    getActualStorageUsage: async () => 2048,
  } as unknown as SubscriptionService;
  const app = express();
  app.use((req, _res, next) => {
    (req as { userId?: string }).userId = 'alice';
    next();
  });
  app.use('/api/subscriptions', createSubscriptionRoutes(service));
  return app;
}

describe('GET /api/subscriptions/me', () => {
  it('sends unlimited quotas as -1 so the account page never receives null', async () => {
    const res = await request(appFor({ aiCallsLimit: Infinity, storageLimit: Infinity, concurrentTasksLimit: Infinity }))
      .get('/api/subscriptions/me');
    expect(res.status).toBe(200);
    expect(res.body.limits).toEqual({ aiCallsLimit: -1, storageLimit: -1, concurrentTasksLimit: -1 });
    expect(res.body.usage).toEqual({ aiCalls: 216, storage: 2048, tasks: 0 });
  });

  it('keeps finite limits unchanged', async () => {
    const res = await request(appFor({ aiCallsLimit: 100, storageLimit: 1024, concurrentTasksLimit: 1 }))
      .get('/api/subscriptions/me');
    expect(res.body.limits).toEqual({ aiCallsLimit: 100, storageLimit: 1024, concurrentTasksLimit: 1 });
  });
});
