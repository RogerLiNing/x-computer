import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SandboxFS } from './SandboxFS.js';
import {
  compressToZip,
  defaultCompressDest,
  defaultExtractDest,
  extractZip,
  safeZipEntryName,
} from './zipOps.js';

describe('zipOps', () => {
  let root: string;
  let sandbox: SandboxFS;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'x-zipops-'));
    sandbox = new SandboxFS(root);
    await sandbox.writeOverwrite('a.txt', 'hello');
    await sandbox.mkdir('docs');
    await sandbox.writeOverwrite('docs/note.md', '# hi');
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('safeZipEntryName rejects traversal', () => {
    expect(safeZipEntryName('../x')).toBeNull();
    expect(safeZipEntryName('/abs')).toBeNull();
    expect(safeZipEntryName('ok/file.txt')).toBe('ok/file.txt');
  });

  it('default dest helpers', () => {
    expect(defaultCompressDest(['docs/a.txt'])).toBe('docs/a.txt.zip');
    expect(defaultExtractDest('docs/bundle.zip')).toBe('docs/bundle');
  });

  it('compresses and extracts round-trip', async () => {
    const compressed = await compressToZip(sandbox, ['a.txt', 'docs'], 'bundle.zip');
    expect(compressed.entryCount).toBe(2);
    expect(await sandbox.exists('bundle.zip')).toBe(true);

    const extracted = await extractZip(sandbox, 'bundle.zip', 'out');
    expect(extracted.entryCount).toBe(2);
    expect(await sandbox.read('out/a.txt')).toBe('hello');
    expect(await sandbox.read('out/docs/note.md')).toContain('# hi');
  });

  it('refuses overwrite by default', async () => {
    await compressToZip(sandbox, ['a.txt'], 'once.zip');
    await expect(compressToZip(sandbox, ['a.txt'], 'once.zip')).rejects.toThrow(/已存在/);
  });
});
