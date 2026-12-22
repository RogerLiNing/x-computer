import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SandboxFS } from './SandboxFS.js';
import {
  clampTtlSeconds,
  readTtlConfig,
  sweepTtlFolders,
  writeTtlConfig,
} from './ttlFolder.js';

describe('ttlFolder', () => {
  let root: string;
  let sandbox: SandboxFS;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'x-ttl-'));
    sandbox = new SandboxFS(root);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('clampTtlSeconds rejects out of range', () => {
    expect(clampTtlSeconds(300)).toBe(300);
    expect(() => clampTtlSeconds(30)).toThrow(/60/);
    expect(() => clampTtlSeconds(100000)).toThrow(/86400/);
  });

  it('creates TTL folder and marks files on write', async () => {
    await writeTtlConfig(sandbox, '安全箱', 300);
    const config = await readTtlConfig(sandbox, '安全箱');
    expect(config?.ttlSeconds).toBe(300);

    await sandbox.writeOverwrite('安全箱/secret.txt', 'top-secret');
    const entries = await sandbox.list('安全箱');
    const file = entries.find((e) => e.name === 'secret.txt');
    expect(file?.ttlSeconds).toBe(300);
    expect(file?.expiresAt).toBeTruthy();
    const expires = Date.parse(file!.expiresAt!);
    expect(expires - Date.now()).toBeGreaterThan(290_000);
    expect(expires - Date.now()).toBeLessThanOrEqual(300_000);
  });

  it('parent list shows ttlSeconds on TTL directory', async () => {
    await writeTtlConfig(sandbox, '临时', 600);
    await sandbox.mkdir('普通');
    const entries = await sandbox.list('/');
    const ttlDir = entries.find((e) => e.name === '临时');
    const normal = entries.find((e) => e.name === '普通');
    expect(ttlDir?.ttlSeconds).toBe(600);
    expect(normal?.ttlSeconds).toBeUndefined();
  });

  it('does not reset enteredAt on overwrite', async () => {
    await writeTtlConfig(sandbox, 'box', 600);
    await sandbox.writeOverwrite('box/a.txt', 'one');
    const first = (await sandbox.list('box')).find((e) => e.name === 'a.txt')!.expiresAt!;
    await new Promise((r) => setTimeout(r, 50));
    await sandbox.writeOverwrite('box/a.txt', 'two');
    const second = (await sandbox.list('box')).find((e) => e.name === 'a.txt')!.expiresAt!;
    expect(second).toBe(first);
  });

  it('starts timer when file is moved into TTL folder', async () => {
    await sandbox.writeOverwrite('outside.txt', 'data');
    await writeTtlConfig(sandbox, 'vault', 300);
    await sandbox.rename('outside.txt', 'vault/inside.txt');
    const file = (await sandbox.list('vault')).find((e) => e.name === 'inside.txt');
    expect(file?.expiresAt).toBeTruthy();
  });

  it('sweep deletes expired files and keeps fresh ones', async () => {
    await writeTtlConfig(sandbox, 'vault', 60);
    await sandbox.writeOverwrite('vault/old.txt', 'gone');
    await sandbox.writeOverwrite('vault/new.txt', 'keep');
    // markFileEntered 不覆盖已有记录，直接改 entries 文件把 old 拨到过去
    await sandbox.writeOverwrite(
      'vault/.x-ttl-entries.json',
      JSON.stringify({
        version: 1,
        entries: {
          'old.txt': { enteredAt: new Date(Date.now() - 120_000).toISOString() },
          'new.txt': { enteredAt: new Date().toISOString() },
        },
      }),
    );

    const result = await sweepTtlFolders(sandbox);
    expect(result.deleted.some((p) => p.endsWith('old.txt'))).toBe(true);
    expect(await sandbox.exists('vault/old.txt')).toBe(false);
    expect(await sandbox.exists('vault/new.txt')).toBe(true);
  });

  it('onPathRenamed within same TTL folder preserves timer', async () => {
    await writeTtlConfig(sandbox, 'vault', 600);
    await sandbox.writeOverwrite('vault/a.txt', 'x');
    const before = (await sandbox.list('vault')).find((e) => e.name === 'a.txt')!.expiresAt!;
    await sandbox.rename('vault/a.txt', 'vault/b.txt');
    const after = (await sandbox.list('vault')).find((e) => e.name === 'b.txt')!.expiresAt!;
    expect(after).toBe(before);
  });

  it('nested files under TTL folder are tracked', async () => {
    await writeTtlConfig(sandbox, 'vault', 300);
    await sandbox.mkdir('vault/sub');
    await sandbox.writeOverwrite('vault/sub/deep.txt', 'nested');
    const entries = await sandbox.list('vault/sub');
    expect(entries.find((e) => e.name === 'deep.txt')?.expiresAt).toBeTruthy();
  });
});
