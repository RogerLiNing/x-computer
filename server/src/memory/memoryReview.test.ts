import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { MemoryService } from './MemoryService.js';
import { buildMemoryBackupZip, buildMemoryReview } from './memoryReview.js';

describe('memory review', () => {
  it('shows saved memory, daily notes and a downloadable backup', async () => {
    const fs = new SandboxFS(await mkdtemp(path.join(os.tmpdir(), 'review-')));
    await fs.init();
    const memory = new MemoryService(fs);
    await memory.topics.writeMain('- 2026-12-01 · 对花生过敏');
    await memory.topics.writeDaily('2026-12-20', '- 今天把合同送去盖章');
    await memory.topics.write('搬家', '- 2026-12-20 · 先列清单');
    const review = await buildMemoryReview(memory);
    expect(review.main).toContain('花生过敏');
    expect(review.daily[0]).toMatchObject({ date: '2026-12-20' });
    expect(review.topics.map((topic) => topic.name)).toContain('搬家');
    expect(review.canUndo).toBe(true);
    const zip = await JSZip.loadAsync(await buildMemoryBackupZip(memory));
    expect(await zip.file('memory/MEMORY.md')?.async('string')).toContain('花生过敏');
    expect(await zip.file('memory/2026-12-20.md')?.async('string')).toContain('合同');
    expect(await zip.file('memory/topics/搬家.md')?.async('string')).toContain('先列清单');
  });
});
