import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { MemoryService, clampMemoryRecallDays } from './MemoryService.js';

function localDateKey(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

describe('memory recall window', () => {
  let memory: MemoryService;

  beforeEach(async () => {
    const fs = new SandboxFS(await mkdtemp(path.join(os.tmpdir(), 'memory-recall-')));
    await fs.init();
    memory = new MemoryService(fs);
  });

  it('clamps the recall window to a relationship-length range', () => {
    expect(clampMemoryRecallDays(undefined)).toBe(30);
    expect(clampMemoryRecallDays(2)).toBe(2);
    expect(clampMemoryRecallDays(400)).toBe(90);
    expect(clampMemoryRecallDays(0)).toBe(1);
  });

  it('finds a daily note from last week and uses the local calendar day', async () => {
    const past = new Date();
    past.setDate(past.getDate() - 8);
    const key = localDateKey(past);
    const fs = (memory as unknown as { fs: SandboxFS }).fs;
    await fs.writeOverwrite(`memory/${key}.md`, '用户说合同盖章还没完成');

    const recentOnly = await memory.recallKeyword('合同盖章', { days: 2 });
    expect(recentOnly).not.toContain(key);

    const relationship = await memory.recallKeyword('合同盖章', { days: 30 });
    expect(relationship).toContain(key);
    expect(relationship).toContain('合同盖章还没完成');
  });
});
