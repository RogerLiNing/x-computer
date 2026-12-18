import { describe, expect, it } from 'vitest';
import {
  describeActivityStep,
  extractPlanFromToolCalls,
  latestVisibleStep,
  summarizeActivity,
} from './agentActivity';

describe('agentActivity', () => {
  it('summarizes file, search and command counts', () => {
    const summary = summarizeActivity([
      { id: '1', toolName: 'file.read', status: 'completed', input: { path: 'a.ts' } },
      { id: '2', toolName: 'search.web', status: 'completed', input: { query: 'ttl' } },
      { id: '3', toolName: 'shell.run', status: 'running', input: { command: 'ls' } },
    ]);
    expect(summary).toBe('正在探索 1 个文件，1 次搜索，1 个命令');
  });

  it('describes the latest non-plan step', () => {
    const latest = latestVisibleStep([
      { id: '1', toolName: 'plan.write', status: 'completed' },
      { id: '2', toolName: 'file.read', status: 'completed', input: { path: 'docs/a.md' } },
    ]);
    expect(latest?.id).toBe('2');
    expect(describeActivityStep(latest!)).toBe('已读取 a.md');
  });

  it('rebuilds plan state from plan.write and plan.update', () => {
    const plan = extractPlanFromToolCalls([
      { toolName: 'plan.write', input: { steps: ['看现状', '改代码'] } },
      { toolName: 'plan.update', input: { id: 's1', status: 'done' } },
    ]);
    expect(plan?.steps.map((s) => s.status)).toEqual(['done', 'pending']);
  });
});
