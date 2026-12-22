import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { MemoryService } from './MemoryService.js';

describe('MemoryService daily logs', () => {
  let fs: SandboxFS;
  let memory: MemoryService;

  beforeEach(async () => {
    fs = new SandboxFS(await mkdtemp(path.join(os.tmpdir(), 'memory-daily-')));
    await fs.init();
    memory = new MemoryService(fs);
  });

  it('keeps a finished conversation turn in the daily log even when the user only said hi', async () => {
    await memory.appendDaily('[对话] 用户: hi... | 助手: 你好，有什么想聊的吗？...');
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(await memory.readDaily(today)).toContain('[对话] 用户: hi...');
  });

  it('appends the same greeting turn again instead of dropping the second one', async () => {
    const line = '[对话] 用户: hi... | 助手: 你好，有什么想聊的吗？...';
    await memory.appendDaily(line);
    await memory.appendDaily(line);
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect((await memory.readDaily(today)).split(line)).toHaveLength(3);
  });

  it('still skips short acknowledgements that are not conversation logs', async () => {
    await memory.appendDaily('好的');
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    expect(await memory.readDaily(today)).toBe('');
  });
});
