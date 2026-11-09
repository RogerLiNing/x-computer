import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { SqliteAppDatabase, SqliteDatabaseAdapter } from '../db/database.js';
import { NodeRegistry } from './NodeRegistry.js';
import { NodeTaskService } from './NodeTaskService.js';

describe('NodeTaskService result sync', () => {
  let sqlite: SqliteAppDatabase; let registry: NodeRegistry; let db: SqliteDatabaseAdapter;
  beforeEach(async () => { sqlite = new SqliteAppDatabase(await mkdtemp(path.join(os.tmpdir(), 'node-sync-'))); db = new SqliteDatabaseAdapter(sqlite); registry = new NodeRegistry(db); });
  afterEach(() => sqlite.close());

  it('copies result files back, stores the sandbox paths on the result and tells the owner where they are', async () => {
    const { node } = await registry.enroll((await registry.createEnrollToken('roger', { name: 'hk' })).token);
    const gateway = { assignTask: vi.fn(() => true), send: vi.fn(() => true), isOnline: () => true } as never;
    const notify = vi.fn(async () => {});
    const syncFiles = vi.fn(async () => ({ synced: [{ path: '节点成果/hk/t/report.md', size: 5 }], failed: [{ path: '节点成果/hk/t/big.bin', error: '太大' }] }));
    const service = new NodeTaskService({ db, registry, gateway, notify, syncFiles });
    const task = await service.create('roger', 'hk', '写报告');
    await service.onResult(node, { taskId: task.id, ok: true, content: '完成', files: [{ path: `tasks/${task.id}/report.md`, size: 5 }, { path: `tasks/${task.id}/big.bin`, size: 9 }], steps: 2, modelCalls: 2 });
    expect(syncFiles).toHaveBeenCalledWith(expect.objectContaining({ id: task.id, nodeId: node.id, userId: 'roger' }), [expect.objectContaining({ path: `tasks/${task.id}/report.md` }), expect.anything()]);
    const stored = await service.get('roger', task.id);
    expect(stored?.status).toBe('completed');
    expect(stored?.result?.synced).toEqual([{ path: '节点成果/hk/t/report.md', size: 5 }]);
    expect(stored?.result?.syncFailed).toEqual([{ path: '节点成果/hk/t/big.bin', error: '太大' }]);
    expect(notify).toHaveBeenCalledWith(expect.objectContaining({ result: expect.objectContaining({ synced: [{ path: '节点成果/hk/t/report.md', size: 5 }] }) }), 'completed');
  });

  it('spreads many goals over the online nodes that carry a label and picks the idle one for a single task', async () => {
    const a = (await registry.enroll((await registry.createEnrollToken('roger', { name: 'a', labels: ['cn'] })).token)).node;
    const b = (await registry.enroll((await registry.createEnrollToken('roger', { name: 'b', labels: ['cn'] })).token)).node;
    const c = (await registry.enroll((await registry.createEnrollToken('roger', { name: 'c', labels: ['cn'] })).token)).node;
    await registry.touch(a.id, { metrics: { load1: 0, memoryUsedMb: 0, memoryTotalMb: 1, runningTasks: 3, uptimeSec: 1 } });
    await registry.touch(b.id, { metrics: { load1: 0, memoryUsedMb: 0, memoryTotalMb: 1, runningTasks: 0, uptimeSec: 1 } });
    const online = new Set([a.id, b.id]);
    const gateway = { assignTask: vi.fn(() => true), send: vi.fn(() => true), isOnline: (id: string) => online.has(id) } as never;
    const service = new NodeTaskService({ db, registry, gateway });
    expect((await service.create('roger', 'cn', '单个')).nodeName).toBe('b');
    const many = await service.createMany('roger', 'cn', ['一', '二', '三']);
    expect(many.map((task) => [task.goal, task.nodeName])).toEqual([['一', 'b'], ['二', 'a'], ['三', 'b']]);
    expect(many.every((task) => task.status === 'running')).toBe(true);
    await expect(service.createMany('roger', 'nowhere', ['x'])).rejects.toThrow(/找不到/);
    expect(c.id).toBeTruthy();
  });

  it('does not block completion when syncing throws', async () => {
    const { node } = await registry.enroll((await registry.createEnrollToken('roger', { name: 'hk' })).token);
    const gateway = { assignTask: vi.fn(() => true), send: vi.fn(() => true), isOnline: () => true } as never;
    const service = new NodeTaskService({ db, registry, gateway, syncFiles: vi.fn(async () => { throw new Error('boom'); }) });
    const task = await service.create('roger', 'hk', '写报告');
    await service.onResult(node, { taskId: task.id, ok: true, content: '完成', files: [{ path: 'a.txt', size: 1 }], steps: 1, modelCalls: 1 });
    const stored = await service.get('roger', task.id);
    expect(stored?.status).toBe('completed');
    expect(stored?.result?.syncFailed?.[0]?.error).toContain('boom');
  });
});
