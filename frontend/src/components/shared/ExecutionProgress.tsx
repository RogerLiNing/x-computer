import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import type { ChatRunSnapshot } from '@/utils/api';
import type { ToolCallRecord } from './types';

import { callState, describeCall, humanize, summarizeCalls } from './toolPresentation';

export function ExecutionProgress({ calls = [], run, render, executionPlan, running }: {
  calls?: ToolCallRecord[];
  run?: ChatRunSnapshot;
  executionPlan?: ChatRunSnapshot['executionPlan'];
  running?: boolean;
  render: (call: ToolCallRecord) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const thinkStarted = useRef<number | null>(null);
  const [thinkSeconds, setThinkSeconds] = useState<number | null>(null);
  const byId = new Map((run?.toolCalls ?? []).map(call => [call.id, call]));
  for (const call of calls) {
    if (byId.get(call.id)?.status !== 'completed' && byId.get(call.id)?.status !== 'failed') byId.set(call.id, call);
  }
  const list = [...byId.values()];
  const plan = executionPlan ?? run?.executionPlan ?? [];
  const latest = list.at(-1);
  const active = running || run?.status === 'running' || list.some(call => call.status === 'running');
  const toolRunning = list.some(call => call.status === 'running');
  const thinking = Boolean(active && !toolRunning);
  useEffect(() => {
    if (thinking) {
      if (thinkStarted.current == null) thinkStarted.current = Date.now();
      return;
    }
    if (thinkStarted.current != null) {
      setThinkSeconds(Math.max(1, Math.round((Date.now() - thinkStarted.current) / 1000)));
      thinkStarted.current = null;
    }
  }, [thinking]);
  if (!latest && !plan.length && !thinking && thinkSeconds == null) return null;
  const steps = plan.map(step => {
    const call = step.callId ? byId.get(step.callId) : undefined;
    const file = call && describeCall(call).file;
    let title = humanize(step.title);
    if (file && step.tool === 'file.present') title = '交付 ' + file;
    else if (file && !title.includes(file)) title += ' ' + file;
    return { title, status: callState(call) };
  });
  const done = steps.filter(step => step.status === '已完成').length;
  const failed = list.filter(call => callState(call) === '失败').length;
  const Chevron = open ? ChevronDown : ChevronRight;
  const current = latest && describeCall(latest);
  return <div className="my-2 min-w-0 space-y-1 text-sm leading-6 text-gray-400">
    {thinkSeconds != null && !thinking && <div className="text-gray-500">思考了 {thinkSeconds} 秒</div>}
    {steps.length > 0 && <details key={run?.id} open={done !== steps.length}>
      <summary className="cursor-pointer text-gray-300">执行计划 · {done}/{steps.length}</summary>
      <ol className="pl-3">
        {steps.map((step, index) => <li key={index} className="flex gap-2">
          <span className={step.status === '失败' ? 'text-red-400' : step.status === '运行中' ? 'text-sky-300' : step.status === '已完成' ? 'text-emerald-400' : ''}>
            {step.status === '已完成' ? '✓' : step.status === '运行中' ? '◉' : step.status === '失败' ? '×' : '○'}
          </span>
          <span className="break-all"><span className="sr-only">{step.status}</span>{step.title}</span>
        </li>)}
      </ol>
    </details>}
    {latest && current && <div className="py-1">
      <button type="button" aria-expanded={open} aria-label={`工具调用 · ${list.length} 次`}
        onClick={() => setOpen(!open)}
        className="tool-activity group flex max-w-full items-center gap-1 py-1 text-left hover:text-gray-300">
        <span>
          <span className="font-medium text-gray-300">{active ? '正在探索' : '已探索'}</span>
          {' '}{summarizeCalls(list)}
          {failed > 0 && <span className="ml-2 text-red-400">{failed} 次失败</span>}
        </span>
        <Chevron size={15} className="shrink-0 text-gray-400 group-hover:text-gray-200" />
      </button>
      {open ? <div className="max-h-80 overflow-y-auto">{list.map(render)}</div> :
        <div aria-live="polite" className="truncate py-0.5">
          <span className={callState(latest) === '失败' ? 'text-red-400' : 'font-medium text-gray-300'}>{current.action}</span>
          {' '}{current.target}
        </div>}
    </div>}
    {thinking && <div className="text-gray-500">思考中</div>}
  </div>;
}
