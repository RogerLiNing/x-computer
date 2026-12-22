import { createUserRouter } from '../user.js';
import express from 'express';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import type { AppDatabase } from '../../db/database.js';
import { createQQRouter } from './qq.js';
import { disconnectQQ, reconnectQQForConfiguredUsers, setQQMessageHandler } from '../../qq/qqService.js';
import { createChannelReplyTransport } from '../../messaging/channelReply.js';
import { accountsKey } from '../../qq/qqAccounts.js';
const sdk = vi.hoisted(() => ({ sent: vi.fn(), receive: new Map<string, Function>() }));
vi.mock('qq-official-bot', () => ({
  ReceiverMode: { WEBSOCKET: 'ws' },
  Bot: class {
    constructor(private cfg: { appid: string }) {}
    on(event: string, fn: Function) {
      if (event === 'message.private.friend') sdk.receive.set(this.cfg.appid, fn);
    }
    async start() {}
    stop() {}
    async getSelfInfo() {
      return { id: this.cfg.appid, username: 'bot' };
    }
    async sendPrivateMessage(id: string, text: string) {
      sdk.sent(this.cfg.appid, id, text);
    }
  },
}));
it('keeps QQ credentials, restored sessions, replies and inboxes separate', async () => {
  const configs = new Map<string, string>();
  const read = (_uid: string, k: string) => configs.get(k);
  const inbox = vi.fn(() => []);
  const db = {
    ensureUser: async () => ({}),
    getAllConfig: async () => Object.fromEntries(configs),
    getConfig: read,
    setConfig: (_uid: string, k: string, v: string) => configs.set(k, v),
    insertChannelMessage: vi.fn(),
    getChannelMessagesByUser: inbox,
  } as unknown as AppDatabase;
  const app = express()
    .use(express.json())
    .use((req, _res, next) => {
      req.userId = 'owner';
      next();
    })
    .use(createQQRouter(db))
    .use('/users',createUserRouter(db));
  const api = request(app);
  const add = (appId: string) =>
    api.post('/qq/accounts').send({ appId, secret: 'key' + appId, name: 'bot' + appId, enabled: true });
  try {
    await add('111').expect(200);
    await add('222').expect(200);
    await add('222').expect(409);
    await api
      .post('/qq/accounts')
      .send({ appId: '222', edit: true, name: '助手', secret: '', enabled: true })
      .expect(200);
    expect(JSON.parse(configs.get(accountsKey)!)[0].secret).toBe('key222');
    const list = await api.get('/qq/accounts').expect(200);
    expect(list.body.accounts.map((a: { id: string }) => a.id)).toEqual(['', '222']);
    expect(list.text).not.toContain('key222');
    await api.get('/users/me/config/'+accountsKey).expect(403);
    const publicConfig=await api.get('/users/me/config').expect(200);
    expect(publicConfig.text).not.toContain('key111');
    expect(publicConfig.text).not.toContain('key222');
    const handler = vi.fn();
    setQQMessageHandler(handler);
    await reconnectQQForConfiguredUsers(read, () => ['owner']);
    await sdk.receive.get('222')!({
      user_id: 'peer',
      sender: { user_name: 'test' },
      raw_message: 'hello',
      message_id: 'm',
    });
    const msg = handler.mock.calls[0][1];
    expect(msg.qqId).toBe('222');
    await createChannelReplyTransport(read).send(
      'owner',
      { ...msg.origin, channel: 'qq', target: 'peer', targetType: 'private' },
      'reply',
    );
    expect(sdk.sent).toHaveBeenCalledWith('222', 'peer', 'reply');
    await api.post('/qq/send?qqId=222').send({ targetId: 'p', text: 'test' }).expect(200);
    expect(sdk.sent).toHaveBeenLastCalledWith('222', 'p', 'test');
    await api.get('/qq/inbox?qqId=222').expect(200);
    expect(inbox).toHaveBeenCalledWith('owner', 'qq:222', 20);
    await api.get('/qq/inbox?qqId=333').expect(404);
    await api.post('/qq/disconnect?qqId=222').expect(200);
    expect((await api.get('/qq/status')).body.status).toBe('connected');
  } finally {
    disconnectQQ('owner');
    disconnectQQ('owner', '222');
  }
});
