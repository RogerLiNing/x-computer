import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { SandboxFS } from './SandboxFS.js';
import { deleteTrashItems, emptyTrash, listTrash, moveToTrash, restoreFromTrash } from './trash.js';

async function makeFs(): Promise<SandboxFS> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'x-trash-'));
  const sandbox = new SandboxFS(root);
  await sandbox.init();
  return sandbox;
}

describe('trash', () => {
  it('moves files into trash and hides them from the original folder', async () => {
    const fs = await makeFs();
    await fs.mkdir('/桌面');
    await fs.write('/桌面/草稿.txt', 'hello');
    const moved = await moveToTrash(fs, ['/桌面/草稿.txt']);
    expect(moved).toHaveLength(1);
    expect(moved[0]?.originalPath).toBe('/桌面/草稿.txt');
    expect(await fs.exists('/桌面/草稿.txt')).toBe(false);
    const listed = await listTrash(fs);
    expect(listed.map((item) => item.name)).toEqual(['草稿.txt']);
  });

  it('restores to the original path, uniquifying when occupied', async () => {
    const fs = await makeFs();
    await fs.write('/备忘.txt', 'old');
    const [item] = await moveToTrash(fs, ['/备忘.txt']);
    await fs.write('/备忘.txt', 'new');
    const restored = await restoreFromTrash(fs, [item!.id]);
    expect(restored[0]?.path).toBe('/备忘 2.txt');
    expect(await fs.read('/备忘.txt')).toBe('new');
    expect(await fs.read('/备忘 2.txt')).toBe('old');
  });

  it('can trash the same path again after restore', async () => {
    const fs = await makeFs();
    await fs.mkdir('/桌面/未命名文件夹');
    await moveToTrash(fs, ['/桌面/未命名文件夹']);
    const [item] = await listTrash(fs);
    await restoreFromTrash(fs, [item!.id]);
    await moveToTrash(fs, ['/桌面/未命名文件夹']);
    expect(await listTrash(fs)).toHaveLength(1);
    expect(await emptyTrash(fs)).toBe(1);
  });

  it('empties trash permanently', async () => {
    const fs = await makeFs();
    await fs.mkdir('/桌面/项目夹');
    await moveToTrash(fs, ['/桌面/项目夹']);
    expect(await emptyTrash(fs)).toBe(1);
    expect(await listTrash(fs)).toEqual([]);
  });

  it('refuses to trash protected folders', async () => {
    const fs = await makeFs();
    await expect(moveToTrash(fs, ['/桌面'])).rejects.toThrow('不能删除');
    await expect(moveToTrash(fs, ['/共享空间'])).rejects.toThrow('不能删除');
  });

  it('permanently deletes selected trash items', async () => {
    const fs = await makeFs();
    await fs.write('/a.txt', 'a');
    await fs.write('/b.txt', 'b');
    const moved = await moveToTrash(fs, ['/a.txt', '/b.txt']);
    expect(await deleteTrashItems(fs, [moved[0]!.id])).toBe(1);
    expect((await listTrash(fs)).map((item) => item.name)).toEqual(['b.txt']);
  });
});
