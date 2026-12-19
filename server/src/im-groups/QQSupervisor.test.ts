import { expect, it, vi } from 'vitest';
import { QQSupervisor } from './QQSupervisor.js';
import type { QQMessagePayload } from '../qq/qqService.js';
import type { WorkGroup } from './types.js';

it('restricts project access to a paired private peer and handles retries once', async () => {
  let binding = '';
  const group = { id: 'g', title: '项目', plan: [{ botName: '小王', status: 'done', task: '调查' }],
    messages: [{ senderKind: 'supervisor', content: '结论' }] } as unknown as WorkGroup;
  const postUserReply = vi.fn(async () => group);
  const send = vi.fn(async (_uid: string, _address: unknown, text: string) => !!text);
  const bridge = new QQSupervisor({
    getConfig: async () => binding, setConfig: async (_, __, value) => { binding = value; },
  }, { getGroup: async () => group, postUserReply }, { validate: async () => {}, send });
  const receive = (text: string, fromId = 'me', messageType = 'private') =>
    bridge.handle('u', { text, fromId, chatId: fromId, messageId: text, messageType,
      origin: { accountId: 'bot', configDigest: 'digest' } } as QQMessagePayload);
  expect(await receive('你好')).toBe(false);
  const leaked = await bridge.issue('u', 'g');
  await receive(leaked, 'me', 'group');
  await receive(leaked);
  expect(binding).toBe('');
  const code = await bridge.issue('u', 'g');
  await receive(code);
  await receive(code, 'other');
  await receive('主管 进度', 'other');
  expect(send.mock.calls.at(-1)?.[2]).toContain('请先');
  await receive('主管 进度');
  expect(send.mock.calls.at(-1)?.[2]).toContain('小王');
  await Promise.all([receive('主管 复查'), receive('主管 复查')]);
  expect(postUserReply).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.at(-1)?.[2]).toContain('结论');
  await receive('主管 解绑');
  await receive('主管 结果');
  expect(send.mock.calls.at(-1)?.[2]).toContain('请先');
});
