/** 对话交办的执行计划：生成、更新、写入快照。 */

export type AgentPlanStatus = 'pending' | 'running' | 'done' | 'skipped';

export interface AgentPlanStep {
  id: string;
  title: string;
  status: AgentPlanStatus;
}

export interface AgentPlan {
  steps: AgentPlanStep[];
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function normalizePlanSteps(raw: unknown): AgentPlanStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    if (typeof item === 'string' && item.trim()) {
      return [{ id: `s${index + 1}`, title: item.trim().slice(0, 200), status: 'pending' as const }];
    }
    if (!item || typeof item !== 'object') return [];
    const rec = item as Record<string, unknown>;
    const title = text(rec.title) || text(rec.text) || text(rec.name);
    if (!title) return [];
    const status: AgentPlanStatus =
      rec.status === 'running' || rec.status === 'done' || rec.status === 'skipped' ? rec.status : 'pending';
    return [{ id: text(rec.id) || `s${index + 1}`, title: title.slice(0, 200), status }];
  }).slice(0, 12);
}

export function seedPlan(request: string): AgentPlan {
  const title = request.replace(/\s+/g, ' ').trim().slice(0, 80) || '完成这次交办';
  return { steps: [{ id: 's1', title, status: 'pending' }] };
}

export function applyPlanWrite(input: Record<string, unknown> | undefined): AgentPlan | null {
  const steps = normalizePlanSteps(input?.steps ?? input?.plan);
  return steps.length ? { steps } : null;
}

export function applyPlanUpdate(plan: AgentPlan | undefined, input: Record<string, unknown> | undefined): AgentPlan | undefined {
  if (!plan) return plan;
  const id = text(input?.id) || text(input?.stepId);
  const title = text(input?.title);
  const statusRaw = text(input?.status);
  const status: AgentPlanStatus =
    statusRaw === 'running' || statusRaw === 'done' || statusRaw === 'skipped' || statusRaw === 'pending' ? statusRaw : 'done';
  return {
    steps: plan.steps.map((step) => ((id && step.id === id) || (title && step.title === title) ? { ...step, status } : step)),
  };
}

export function markPlanRunning(plan: AgentPlan | undefined): AgentPlan | undefined {
  if (!plan || plan.steps.some((s) => s.status === 'running')) return plan;
  const idx = plan.steps.findIndex((s) => s.status === 'pending');
  if (idx < 0) return plan;
  return { steps: plan.steps.map((s, i) => (i === idx ? { ...s, status: 'running' } : s)) };
}

export function markPlanFinished(plan: AgentPlan | undefined, failed = false): AgentPlan | undefined {
  if (!plan) return plan;
  return {
    steps: plan.steps.map((s) =>
      s.status === 'done' || s.status === 'skipped' ? s : { ...s, status: failed ? s.status : 'done' },
    ),
  };
}

export const PLAN_PROMPT = [
  '执行前先制定计划：在调用其他工具前，先用 plan.write 写出 3 到 8 步可执行计划。',
  '然后严格按计划推进；每完成一步立刻调用 plan.update 把该步标为 done，开始下一步时标为 running。',
  '计划有变时可以再次 plan.write 更新。全部完成后再给用户结论。',
].join('');

export const PLAN_TOOL_NAMES = ['plan.write', 'plan.update'] as const;
