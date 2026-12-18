import { describe, expect, it } from 'vitest';
import { applyBotToolEvent, finishRunningToolSteps } from './imToolSteps';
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
