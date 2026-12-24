import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import {
  normalizeSpillPath,
  recallSpilledResult,
  spillToolResultForContext,
  TOOL_RESULT_SPILL_CHARS,
} from './toolResultSpill.js';

const dirs: string[] = [];

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function sandbox(): Promise<SandboxFS> {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'x-spill-'));
  dirs.push(dir);
  return new SandboxFS(dir);
}

describe('tool result spill', () => {
  it('keeps short results in the model context', async () => {
    const fs = await sandbox();
    const content = await spillToolResultForContext(fs, { toolName: 'file.read', callId: 'c1', output: { text: 'ok' } });
    expect(content).toBe(JSON.stringify({ text: 'ok' }));
  });

  it('writes long results to the sandbox and leaves a recall receipt', async () => {
    const fs = await sandbox();
    const output = { body: '测'.repeat(TOOL_RESULT_SPILL_CHARS) };
    const content = await spillToolResultForContext(fs, { toolName: 'web_fetch', callId: 'call/1', output });
    const receipt = JSON.parse(content) as { spilled: boolean; path: string; chars: number; preview: string };
    expect(receipt.spilled).toBe(true);
    expect(receipt.path).toBe('tool-results/web_fetch-call_1.json');
    expect(receipt.chars).toBeGreaterThan(TOOL_RESULT_SPILL_CHARS);
    expect(receipt.preview.length).toBeLessThan(receipt.chars);
    expect(await fs.read(receipt.path)).toBe(JSON.stringify(output));
  });

  it('rejects paths outside the spill directory', () => {
    expect(normalizeSpillPath('tool-results/../secret.txt')).toBeNull();
    expect(normalizeSpillPath('/etc/passwd')).toBeNull();
    expect(normalizeSpillPath('tool-results/nested/a.json')).toBeNull();
    expect(normalizeSpillPath('tool-results/web_fetch-call_1.json')).toBe('tool-results/web_fetch-call_1.json');
  });

  it('recalls a spilled result in pages', async () => {
    const fs = await sandbox();
    const output = 'abcdefghij'.repeat(500);
    const serialized = JSON.stringify(output);
    const receipt = JSON.parse(await spillToolResultForContext(fs, { toolName: 'grep', callId: 'g1', output })) as { path: string };
    const first = await recallSpilledResult(fs, { path: receipt.path, offset: 0, limit: 12 });
    expect(first.text).toBe(serialized.slice(0, 12));
    expect(first.done).toBe(false);
    const rest = await recallSpilledResult(fs, { path: receipt.path, offset: first.nextOffset, limit: 8000 });
    expect(rest.text.startsWith(serialized.slice(12, 24))).toBe(true);
    expect(await fs.read(receipt.path)).toBe(serialized);
  });
});
