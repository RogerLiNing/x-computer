import { describe, expect, it, vi } from 'vitest';
import { syncTaskFiles, syncedPathFor, NODE_RESULTS_DIR } from './resultSync.js';

const task = { id: 'ntask-1', userId: 'roger', nodeId: 'node-a', nodeName: 'hk-02' };

describe('node result sync', () => {
  it('maps node workspace paths into the user sandbox under the results folder', () => {
    expect(syncedPathFor(task, 'tasks/ntask-1/report.md')).toBe(`${NODE_RESULTS_DIR}/hk-02/ntask-1/report.md`);
    expect(syncedPathFor(task, 'tasks/ntask-1/out/data.csv')).toBe(`${NODE_RESULTS_DIR}/hk-02/ntask-1/out/data.csv`);
    expect(syncedPathFor(task, 'loose.txt')).toBe(`${NODE_RESULTS_DIR}/hk-02/ntask-1/loose.txt`);
    expect(syncedPathFor(task, '../../etc/passwd')).toBe(`${NODE_RESULTS_DIR}/hk-02/ntask-1/etc/passwd`);
  });

  it('pulls text and binary files from the node and writes them into the sandbox', async () => {
    const written: Array<[string, Buffer]> = [];
    const readFile = vi.fn(async (_nodeId: string, path: string) => path.endsWith('.png')
      ? { content: Buffer.from([137, 80, 78, 71, 0, 1]).toString('base64'), encoding: 'base64' as const }
      : { content: '# 报告', encoding: 'utf8' as const });
    const result = await syncTaskFiles({ readFile, sandboxFor: async () => ({ writeBinary: async (path: string, data: Buffer) => { written.push([path, data]); } }) }, task,
      [{ path: 'tasks/ntask-1/report.md', size: 7 }, { path: 'tasks/ntask-1/chart.png', size: 6 }]);
    expect(result.synced.map((file) => file.path)).toEqual([`${NODE_RESULTS_DIR}/hk-02/ntask-1/report.md`, `${NODE_RESULTS_DIR}/hk-02/ntask-1/chart.png`]);
    expect(written[0]![1].toString('utf8')).toBe('# 报告');
    expect([...written[1]![1]]).toEqual([137, 80, 78, 71, 0, 1]);
    expect(readFile).toHaveBeenCalledWith('node-a', 'tasks/ntask-1/report.md');
    expect(result.failed).toEqual([]);
  });

  it('skips oversized files, caps the count, and reports per-file failures without throwing', async () => {
    const readFile = vi.fn(async (_nodeId: string, path: string) => { if (path.includes('broken')) throw new Error('读不到'); return { content: 'x' }; });
    const writeBinary = vi.fn(async () => {});
    const files = [{ path: 'a.txt', size: 1 }, { path: 'big.bin', size: 50 * 1024 * 1024 }, { path: 'broken.txt', size: 1 }, { path: 'c.txt', size: 1 }];
    const result = await syncTaskFiles({ readFile, sandboxFor: async () => ({ writeBinary }), maxFiles: 3 }, task, files);
    expect(result.synced.map((file) => file.path.split('/').pop())).toEqual(['a.txt']);
    expect(result.failed.map((file) => [file.path.split('/').pop(), file.error])).toEqual([['big.bin', expect.stringContaining('超过')], ['broken.txt', '读不到'], ['c.txt', expect.stringContaining('上限')]]);
    expect(writeBinary).toHaveBeenCalledTimes(1);
  });

  it('does nothing when the user has no sandbox', async () => {
    const result = await syncTaskFiles({ readFile: vi.fn(), sandboxFor: async () => undefined }, task, [{ path: 'a.txt', size: 1 }]);
    expect(result).toEqual({ synced: [], failed: [{ path: `${NODE_RESULTS_DIR}/hk-02/ntask-1/a.txt`, error: '用户工作区不可用' }] });
  });
});
