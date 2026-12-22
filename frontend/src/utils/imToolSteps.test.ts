import { describe, expect, it } from 'vitest';
import { applyBotToolEvent, botToolCalls, finishRunningToolSteps } from './imToolSteps';
import type { ToolStep } from '@/store/imChatStore';

const running = (id: string, name: string): ToolStep => ({ id, name, status: 'running' });

describe('bot tool steps', () => {
  it('marks a tool done when the complete event uses the same id', () => {
    const next = applyBotToolEvent([running('call-1', 'file.read')], {
      type: 'tool_complete',
      id: 'call-1',
      toolName: 'file.read',
      duration: 120,
    });
    expect(next[0]).toMatchObject({ status: 'done', duration: 120 });
  });

  it('stops the spinner when the complete event only matches the running tool name', () => {
    const next = applyBotToolEvent(
      [running('local-1', 'search.web'), running('local-2', 'file.read')],
      { type: 'tool_complete', id: 'server-9', toolName: 'file.read' },
    );
    expect(next.map((s) => s.status)).toEqual(['running', 'done']);
  });

  it('finishes leftover running steps after the reply ends', () => {
    const next = finishRunningToolSteps([
      { id: 'a', name: 'search.web', status: 'done' },
      running('b', 'file.read'),
    ]);
    expect(next.map((s) => s.status)).toEqual(['done', 'done']);
  });
});

it('retains per-file input, output and failures across overlapping IM calls', () => {
  let steps: ToolStep[] = [];
  for (const id of ['a', 'b']) {
    steps = applyBotToolEvent(steps, { type: 'tool_start', id, toolName: 'file.read', input: { path: id } });
  }
  steps = applyBotToolEvent(steps, { type: 'tool_complete', id: 'b', output: 'text' });
  steps = applyBotToolEvent(steps, { type: 'tool_complete', id: 'a', error: 'missing' });
  expect(botToolCalls(steps)).toMatchObject([
    { toolName: 'file.read', input: {path:'a'}, status:'failed', error:'missing' },
    { toolName: 'file.read', input: {path:'b'}, status:'completed', output:'text' },
  ]);
});
