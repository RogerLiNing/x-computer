import { describe, expect, it, vi } from 'vitest';
import { fillChatMemory, lastUserQuery } from './chatMemory.js';

describe('fillChatMemory', () => {
  it('keeps memory the client already recalled', async () => {
    const recall = vi.fn(async () => '服务端记忆');
    await expect(fillChatMemory('客户端记忆', [{ role: 'user', content: '合同' }], recall)).resolves.toBe('客户端记忆');
    expect(recall).not.toHaveBeenCalled();
  });

  it('recalls from the latest user sentence when the client sent nothing', async () => {
    const recall = vi.fn(async (query: string) => `记得：${query}`);
    await expect(
      fillChatMemory('  ', [
        { role: 'user', content: '上周的合同' },
        { role: 'assistant', content: '好' },
        { role: 'user', content: '盖章了吗' },
      ], recall),
    ).resolves.toBe('记得：盖章了吗');
    expect(recall).toHaveBeenCalledWith('盖章了吗');
  });

  it('continues without memory when recall fails', async () => {
    const recall = vi.fn(async () => {
      throw new Error('unavailable');
    });
    await expect(fillChatMemory(undefined, [{ role: 'user', content: '合同' }], recall)).resolves.toBeUndefined();
  });

  it('reads the latest user query', () => {
    expect(lastUserQuery([{ role: 'assistant', content: '你好' }])).toBe('');
  });
});
