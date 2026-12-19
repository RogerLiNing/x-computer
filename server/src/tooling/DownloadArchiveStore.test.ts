import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { SandboxFS } from './SandboxFS.js';
import { DownloadArchiveStore, resetDownloadArchiveStoreForTests } from './DownloadArchiveStore.js';

describe('DownloadArchiveStore', () => {
  let workspace: string;
  let archiveRoot: string;
  let sandbox: SandboxFS;
  let store: DownloadArchiveStore;

  beforeEach(async () => {
    resetDownloadArchiveStoreForTests();
    workspace = await mkdtemp(path.join(os.tmpdir(), 'x-arch-ws-'));
    archiveRoot = await mkdtemp(path.join(os.tmpdir(), 'x-arch-out-'));
    sandbox = new SandboxFS(workspace);
    await sandbox.writeOverwrite('a.txt', 'hello-a');
    await sandbox.writeOverwrite('b.txt', 'hello-b');
    await sandbox.mkdir('docs');
    await sandbox.writeOverwrite('docs/note.md', '# note');
    store = new DownloadArchiveStore(archiveRoot);
  });

  afterEach(async () => {
    store.stop();
    await rm(workspace, { recursive: true, force: true });
    await rm(archiveRoot, { recursive: true, force: true });
  });

  it('packs multiple files into a zip', async () => {
    const meta = await store.createArchive('user-1', sandbox, ['a.txt', 'b.txt'], 'bundle');
    expect(meta.fileName).toBe('bundle.zip');
    expect(meta.entryCount).toBe(2);
    expect(meta.size).toBeGreaterThan(20);
    const buf = await readFile(meta.absPath);
    // ZIP local file header magic
    expect(buf[0]).toBe(0x50);
    expect(buf[1]).toBe(0x4b);
  });

  it('packs a folder recursively', async () => {
    const meta = await store.createArchive('user-1', sandbox, ['docs']);
    expect(meta.entryCount).toBe(1);
    const got = store.get(meta.id, 'user-1');
    expect(got?.size).toBe(meta.size);
    expect(store.get(meta.id, 'other')).toBeNull();
  });

  it('supports ranged stream', async () => {
    const meta = await store.createArchive('user-1', sandbox, ['a.txt', 'b.txt']);
    const stream = store.openStream(meta, { start: 0, end: 3 });
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).length).toBe(4);
  });

  it('rejects empty selection', async () => {
    await expect(store.createArchive('user-1', sandbox, [])).rejects.toThrow(/至少/);
  });
});
