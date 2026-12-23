import { describe, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../db/database.js';
import { parsePushSubscription, WebPushService } from './webPush.js';

describe('web push', () => {
  it('rejects a subscription that is not an https endpoint with keys', () => {
    expect(parsePushSubscription({ endpoint: 'http://example.com', keys: { p256dh: 'a', auth: 'b' } })).toBeNull();
    expect(parsePushSubscription({ endpoint: 'https://push.example/sub', keys: { p256dh: 'a', auth: 'b' } })?.endpoint).toBe('https://push.example/sub');
  });

  it('stores a subscription and drops it when the push service says it is gone', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'push-'));
    const db = await createDatabase(root, { type: 'sqlite' });
    const send = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('gone'), { statusCode: 410 }));
    const push = new WebPushService(db, path.join(root, '.web-push-vapid.json'), send);
    await push.subscribe('u1', { endpoint: 'https://push.example/one', keys: { p256dh: 'p', auth: 'a' } });
    expect(await push.subscriptionCount('u1')).toBe(1);
    expect((await push.sendToUser('u1', { title: '跟进', body: '合同还没盖章' })).delivered).toBe(1);
    expect((await push.sendToUser('u1', { title: '跟进', body: '合同还没盖章' })).delivered).toBe(0);
    expect(await push.subscriptionCount('u1')).toBe(0);
    expect(await push.publicKey()).toMatch(/^[A-Za-z0-9_-]+$/);
  });
});
