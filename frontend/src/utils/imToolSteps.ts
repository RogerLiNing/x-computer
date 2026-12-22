import type { ToolCallRecord } from '@/components/shared/types';
import type { ToolStep } from '@/store/imChatStore';

export interface BotToolEvent {
  type: string;
  id?: string;
  toolName?: string;
  input?: object;
  output?: unknown;
  error?: string;
  duration?: number;
}

/** 把一次工具事件写进步骤列表。完成事件按 id，对不上时按同名进行中步骤收口。 */
export function applyBotToolEvent(steps: ToolStep[], ev: BotToolEvent): ToolStep[] {
  if (ev.type === 'tool_start' && ev.toolName) {
    const id = ev.id || `ts-${steps.length}-${ev.toolName}`;
    if (steps.some((s) => s.id === id)) return steps;
    return [...steps, { id, name: ev.toolName, input: ev.input as ToolCallRecord['input'], status: 'running' }];
  }
  if (ev.type !== 'tool_complete' && ev.type !== 'tool_end' && ev.type !== 'tool_error') return steps;
  const failed = ev.type === 'tool_error' || Boolean(ev.error);
  const status: ToolStep['status'] = failed ? 'error' : 'done';
  const byId = ev.id ? steps.findIndex((s) => s.id === ev.id) : -1;
  const byName = steps.findIndex((s) => s.status === 'running' && (!ev.toolName || s.name === ev.toolName));
  const target = byId >= 0 ? byId : byName;
  if (target < 0) return steps;
  return steps.map((s, i) => (i === target ? { ...s, status, output: ev.output, error: ev.error, duration: ev.duration ?? s.duration } : s));
}

/** 回复结束后，仍停在进行中的步骤改为完成，避免图标一直转。 */
export function finishRunningToolSteps(steps: ToolStep[], status: ToolStep['status'] = 'done'): ToolStep[] {
  if (!steps.some((s) => s.status === 'running')) return steps;
  return steps.map((s) => (s.status === 'running' ? { ...s, status } : s));
}

export function botToolCalls(steps: ToolStep[]): ToolCallRecord[] {
  return steps.map(({name, status, ...fields}) => ({
    ...fields, toolName: name,
    status: status === 'done' ? 'completed' : status === 'error' ? 'failed' : 'running',
  }));
}
