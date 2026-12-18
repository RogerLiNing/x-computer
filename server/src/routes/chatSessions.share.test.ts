import { afterEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import request from 'supertest';
import express from 'express';
import { createChatSessionRouter, createSharedSessionRouter } from './chatSessions.js';

describe('chat share token hardening', () => {
  const original = process.env.SHARE_SECRET;
  afterEach(() => {
    if (original === undefined) delete process.env.SHARE_SECRET;
    else process.env.SHARE_SECRET = original;
    vi.restoreAllMocks();
  });

  function fakeDb(overrides: Record<string, unknown> = {}) {
    const configs = new Map<string, string>();
    return {
      getSession: async (id: string) =>
        id === 'sess-1' ? { id: 'sess-1', user_id: 'owner', title: 't', created_at: 1, updated_at: 1 } : null,
      getMessages: async () => [],
      getConfig: async (userId: string, key: string) => configs.get(`${userId}:${key}`),
      setConfig: async (userId: string, key: string, value: string) => {
        configs.set(`${userId}:${key}`, value);
      },
      listSessions: async () => [],
      createSession: async () => ({ id: 'sess-1', user_id: 'owner', title: 't', created_at: 1, updated_at: 1 }),
      updateSession: async () => null,
      deleteSession: async () => {},
      addMessage: async () => ({}),
      deleteMessage: async () => {},
      configs,
      ...overrides,
    } as any;
  }

  it('无 SHARE_SECRET 时拒绝生成分享链接', async () => {
    delete process.env.SHARE_SECRET;
    const db = fakeDb();
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.userId = 'owner';
      next();
    });
    app.use('/sessions', createChatSessionRouter(db));
    const res = await request(app).post('/sessions/sess-1/share');
    expect(res.status).toBe(503);
    expect(res.body.error).toMatch(/SHARE_SECRET/);
  });

  it('解析 sessionId:expires:sig 并校验 DB 记录（吊销后 410）', async () => {
    process.env.SHARE_SECRET = 'test-share-secret';
    const db = fakeDb();
    const expiresAt = Date.now() + 60_000;
    const payload = `sess-1:${expiresAt}`;
    const sig = createHmac('sha256', 'test-share-secret').update(payload).digest('hex');
    const token = Buffer.from(`${payload}:${sig}`).toString('base64url');

    await db.setConfig('owner', `share_token:sess-1:${token}`, JSON.stringify({ createdAt: Date.now(), expiresAt }));

    const app = express();
    app.use('/shared', createSharedSessionRouter(db));

    const ok = await request(app).get(`/shared/${token}`);
    expect(ok.status).toBe(200);
    expect(ok.body.session.id).toBe('sess-1');

    // 吊销
    db.configs.delete(`owner:share_token:sess-1:${token}`);
    const revoked = await request(app).get(`/shared/${token}`);
    expect(revoked.status).toBe(410);
  });
});
