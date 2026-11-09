import { describe, expect, it, vi } from 'vitest';
import { runAgentOnNode, waitForNodeTask } from './agentProvider.js';
import type { NodeTask } from './NodeTaskService.js';

const base = (status: NodeTask['status'], extra: Partial<NodeTask> = {}): NodeTask => ({ id: 't1', userId: 'roger', nodeId: 'n', nodeName: 'hk', goal: 'g', status, progress: [], createdAt: 1, updatedAt: 1, ...extra });

describe('waitForNodeTask', () => {
  it('polls until the task reaches a terminal state', async () => {
    const states = [base('running'), base('running'), base('completed', { result: { taskId: 't1', ok: true, content: '好了', steps: 1, modelCalls: 1 } })];
    const get = vi.fn(async () => states.shift() ?? base('completed'));
    const task = await waitForNodeTask({ get }, 'roger', 't1', { pollMs: 1 });
    expect(task.status).toBe('completed');
    expect(get).toHaveBeenCalledTimes(3);
  });
  it('stops when aborted and cancels the task', async () => {
    const controller = new AbortController();
    const cancel = vi.fn(async () => true);
    const pending = waitForNodeTask({ get: async () => base('running'), cancel }, 'roger', 't1', { pollMs: 1, signal: controller.signal });
    controller.abort();
    await expect(pending).rejects.toThrow(/取消|abort/i);
    expect(cancel).toHaveBeenCalledWith('roger', 't1');
  });
  it('fails on timeout', async () => {
    await expect(waitForNodeTask({ get: async () => base('running') }, 'roger', 't1', { pollMs: 1, timeoutMs: 5 })).rejects.toThrow(/超时/);
  });
});

describe('runAgentOnNode', () => {
  it('creates a task on the agent\'s node with the prompt as context and returns content plus synced files', async () => {
    const create = vi.fn(async () => base('running'));
    const get = vi.fn(async () => base('completed', { result: { taskId: 't1', ok: true, content: '报告完成', steps: 3, modelCalls: 3, synced: [{ path: '节点成果/hk/t1/report.md', size: 9 }] } }));
    const out = await runAgentOnNode({ create, get }, { agentDef: { id: 'a', name: '爬虫', systemPrompt: '你是爬虫', toolNames: [], node: 'overseas', createdAt: 1, updatedAt: 1 }, goal: '抓 10 页', userId: 'roger' }, { pollMs: 1 });
    expect(create).toHaveBeenCalledWith('roger', 'overseas', '抓 10 页', expect.objectContaining({ context: expect.stringContaining('你是爬虫') }));
    expect(out.content).toContain('报告完成');
    expect(out.content).toContain('节点成果/hk/t1/report.md');
  });
  it('throws with the node error when the task fails or waits on a question', async () => {
    const failed = { create: async () => base('running'), get: async () => base('failed', { result: { taskId: 't1', ok: false, content: '', error: '磁盘满', steps: 1, modelCalls: 1 } }) };
    await expect(runAgentOnNode(failed, { agentDef: { id: 'a', name: 'x', systemPrompt: '', toolNames: [], node: 'hk', createdAt: 1, updatedAt: 1 }, goal: 'g', userId: 'roger' }, { pollMs: 1 })).rejects.toThrow('磁盘满');
    const asking = { create: async () => base('running'), get: async () => base('waiting_user', { question: { questionId: 'q', question: '哪个目录？' } }) };
    await expect(runAgentOnNode(asking, { agentDef: { id: 'a', name: 'x', systemPrompt: '', toolNames: [], node: 'hk', createdAt: 1, updatedAt: 1 }, goal: 'g', userId: 'roger' }, { pollMs: 1 })).rejects.toThrow('哪个目录');
  });
});
