import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SandboxFS } from './SandboxFS.js';
import { copyPaths } from './fileCopy.js';

async function makeFs(): Promise<SandboxFS> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'x-copy-'));
  const sandbox = new SandboxFS(root);
  await sandbox.init();
  return sandbox;
}

describe('fileCopy', () => {
  it('copies a file into another folder and uniquifies on conflict', async () => {
    const fs = await makeFs();
    await fs.mkdir('/docs');
    await fs.write('/docs/note.txt', 'hello');
    await fs.mkdir('/dest');
    const first = await copyPaths(fs, ['/docs/note.txt'], '/dest');
    expect(first[0]?.to).toBe('/dest/note.txt');
    expect(await fs.read('/dest/note.txt')).toContain('hello');
    const second = await copyPaths(fs, ['/docs/note.txt'], '/dest');
    expect(second[0]?.to).toBe('/dest/note 2.txt');
  });

  it('duplicates with Finder-style 副本 names', async () => {
    const fs = await makeFs();
    await fs.write('/草稿.txt', 'a');
    const copied = await copyPaths(fs, ['/草稿.txt'], '/', true);
    expect(copied[0]?.to).toBe('/草稿 副本.txt');
    expect(await fs.read('/草稿.txt')).toContain('a');
    expect(await fs.read('/草稿 副本.txt')).toContain('a');
  });

  it('copies a folder recursively', async () => {
    const fs = await makeFs();
    await fs.mkdir('/项目/资料');
    await fs.write('/项目/资料/a.txt', 'x');
    await fs.mkdir('/备份');
    const copied = await copyPaths(fs, ['/项目'], '/备份');
    expect(copied[0]?.to).toBe('/备份/项目');
    expect(await fs.read('/备份/项目/资料/a.txt')).toContain('x');
  });
});
