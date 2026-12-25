import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SandboxFS } from './SandboxFS.js';
import { copyFileTags, getFileTags, moveFileTags, setFileTags } from './fileTags.js';

async function makeFs(): Promise<SandboxFS> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'x-tags-'));
  const sandbox = new SandboxFS(root);
  await sandbox.init();
  return sandbox;
}

describe('fileTags', () => {
  it('sets, lists, and ignores unknown colors', async () => {
    const fs = await makeFs();
    await fs.write('/a.txt', 'a');
    expect(await setFileTags(fs, '/a.txt', ['red', 'nope', 'blue'])).toEqual(['red', 'blue']);
    expect(await getFileTags(fs, '/a.txt')).toEqual(['red', 'blue']);
  });

  it('moves and copies tags with the path', async () => {
    const fs = await makeFs();
    await fs.mkdir('/夹');
    await fs.write('/夹/a.txt', 'a');
    await setFileTags(fs, '/夹', ['green']);
    await setFileTags(fs, '/夹/a.txt', ['red']);
    await moveFileTags(fs, '/夹', '/新夹');
    expect(await getFileTags(fs, '/新夹')).toEqual(['green']);
    expect(await getFileTags(fs, '/新夹/a.txt')).toEqual(['red']);
    await copyFileTags(fs, '/新夹', '/备份');
    expect(await getFileTags(fs, '/备份/a.txt')).toEqual(['red']);
  });
});
