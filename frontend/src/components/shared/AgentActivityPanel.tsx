import { useMemo, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Loader2, X } from 'lucide-react';
import type { ToolCallRecord } from './types';
import {
  describeActivityStep,
  extractPlanFromToolCalls,
  latestVisibleStep,
  summarizeActivity,
  type ActivityStep,
  type AgentPlan,
} from '@/utils/agentActivity';

function toActivity(tc: ToolCallRecord): ActivityStep {
  return {
    id: tc.id,
    toolName: tc.toolName,
    status: tc.status,
    input: tc.input,
    duration: tc.duration,
  };
}

function statusIcon(status: ActivityStep['status']) {
  if (status === 'running') return <Loader2 size={11} className="animate-spin text-sky-400 shrink-0" />;
  if (status === 'failed' || status === 'error') return <X size={11} className="text-rose-400 shrink-0" />;
  return <Check size={11} className="text-emerald-400 shrink-0" />;
}

export function AgentActivityPanel({
  toolCalls,
  plan,
  thinking,
  compact,
}: {
  toolCalls?: ToolCallRecord[];
  plan?: AgentPlan | null;
  thinking?: boolean;
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const steps = useMemo(() => (toolCalls ?? []).map(toActivity), [toolCalls]);
  const visible = steps.filter((s) => !s.toolName.startsWith('plan.'));
  const resolvedPlan = plan ?? extractPlanFromToolCalls(toolCalls ?? []);
  const latest = latestVisibleStep(visible);
  if (!visible.length && !resolvedPlan && !thinking) return null;

  return (
    <div className={`flex flex-col gap-1.5 ${compact ? 'text-[11px]' : 'text-xs'} text-zinc-400`}>
      {resolvedPlan && resolvedPlan.steps.length > 0 && (
        <ol className="space-y-0.5 pl-0.5">
          {resolvedPlan.steps.map((step) => (
            <li key={step.id} className="flex items-start gap-1.5">
              {step.status === 'done' ? (
                <Check size={11} className="mt-0.5 text-emerald-400 shrink-0" />
              ) : step.status === 'running' ? (
                <Loader2 size={11} className="mt-0.5 animate-spin text-sky-400 shrink-0" />
              ) : (
                <span className="mt-1 w-[11px] h-[11px] rounded-full border border-white/20 shrink-0" />
              )}
              <span className={step.status === 'done' ? 'line-through text-zinc-500' : step.status === 'running' ? 'text-zinc-200' : ''}>
                {step.title}
              </span>
            </li>
          ))}
        </ol>
      )}

      {visible.length > 0 && (
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="flex items-center gap-1 text-left hover:text-zinc-200 transition-colors"
        >
          <span>{summarizeActivity(visible)}</span>
          {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
        </button>
      )}

      {open
        ? visible.map((step) => (
            <div key={step.id} className="flex items-center gap-1.5 pl-0.5">
              {statusIcon(step.status)}
              <span className={step.status === 'running' ? 'text-zinc-200' : ''}>{describeActivityStep(step)}</span>
            </div>
          ))
        : latest && (
            <div className="flex items-center gap-1.5 pl-0.5">
              {statusIcon(latest.status)}
              <span className={latest.status === 'running' ? 'text-zinc-200' : ''}>{describeActivityStep(latest)}</span>
            </div>
          )}

      {thinking && !visible.some((s) => s.status === 'running') && (
        <div className="pl-0.5 text-zinc-500">思考中</div>
      )}
    </div>
  );
}
