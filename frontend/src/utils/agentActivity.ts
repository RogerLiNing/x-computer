/** Agent 执行步骤的分类、摘要文案和计划解析。 */

export type ActivityKind = 'read' | 'search' | 'command' | 'write' | 'plan' | 'other';

export interface ActivityStep {
  id: string;
  toolName: string;
  status: 'running' | 'completed' | 'failed' | 'done' | 'error';
  input?: Record<string, unknown>;
  duration?: number;
}

export interface AgentPlanStep {
  id: string;
  title: string;
  status: 'pending' | 'running' | 'done' | 'skipped';
}

export interface AgentPlan {
  steps: AgentPlanStep[];
}

const READ_TOOLS = /^(file\.read|file\.list|file\.tail|file\.extract_text|office\.read)/;
const SEARCH_TOOLS = /^(search\.|web_search|file\.grep|grep|capability\.search)/;
const COMMAND_TOOLS = /^(shell\.|python\.|code\.)/;
const WRITE_TOOLS = /^(file\.write|office\.|file\.mkdir)/;

export function classifyTool(toolName: string): ActivityKind {
  if (toolName.startsWith('plan.')) return 'plan';
  if (READ_TOOLS.test(toolName) || toolName === 'file.read') return 'read';
  if (SEARCH_TOOLS.test(toolName) || toolName.includes('search') || toolName.includes('grep')) return 'search';
  if (COMMAND_TOOLS.test(toolName) || toolName === 'shell.run' || toolName === 'python.run') return 'command';
  if (WRITE_TOOLS.test(toolName)) return 'write';
  return 'other';
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function basename(path: string): string {
  const clean = path.replace(/\\/g, '/');
  return clean.split('/').filter(Boolean).pop() || path;
}

export function describeActivityStep(step: ActivityStep): string {
  const input = step.input ?? {};
  const path = str(input.path) || str(input.file) || str(input.target);
  const query = str(input.query) || str(input.pattern) || str(input.q);
  const command = str(input.command) || str(input.cmd);
  const running = step.status === 'running';
  const kind = classifyTool(step.toolName);

  if (kind === 'read' && path) return `${running ? '正在读取' : '已读取'} ${basename(path)}`;
  if (kind === 'search' && query) return `${running ? '正在检索' : '已检索'} ${query}`;
  if (kind === 'command') {
    const label = command || step.toolName;
    return `${running ? '运行中' : '已运行'} ${label.length > 72 ? `${label.slice(0, 69)}…` : label}`;
  }
  if (kind === 'write' && path) return `${running ? '正在写入' : '已写入'} ${basename(path)}`;
  if (kind === 'plan') return running ? '正在更新计划' : '已更新计划';
  return `${running ? '进行中' : '已完成'} ${step.toolName}`;
}

export function summarizeActivity(steps: ActivityStep[]): string {
  let files = 0;
  let searches = 0;
  let commands = 0;
  for (const step of steps) {
    const kind = classifyTool(step.toolName);
    if (kind === 'read' || kind === 'write') files += 1;
    else if (kind === 'search') searches += 1;
    else if (kind === 'command') commands += 1;
  }
  const running = steps.some((s) => s.status === 'running');
  const parts: string[] = [];
  if (files) parts.push(`${files} 个文件`);
  if (searches) parts.push(`${searches} 次搜索`);
  if (commands) parts.push(`${commands} 个命令`);
  if (!parts.length) parts.push(`${steps.length} 步`);
  return `${running ? '正在探索' : '已探索'} ${parts.join('，')}`;
}

export function latestVisibleStep(steps: ActivityStep[]): ActivityStep | null {
  return [...steps].reverse().find((s) => classifyTool(s.toolName) !== 'plan') ?? steps.at(-1) ?? null;
}

function asPlanSteps(raw: unknown): AgentPlanStep[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item, index) => {
    if (typeof item === 'string' && item.trim()) {
      return [{ id: `s${index + 1}`, title: item.trim(), status: 'pending' as const }];
    }
    if (!item || typeof item !== 'object') return [];
    const rec = item as Record<string, unknown>;
    const title = str(rec.title) || str(rec.text) || str(rec.name);
    if (!title) return [];
    const status = rec.status === 'running' || rec.status === 'done' || rec.status === 'skipped' ? rec.status : 'pending';
    return [{ id: str(rec.id) || `s${index + 1}`, title, status }];
  });
}

export function parsePlanPayload(input?: Record<string, unknown>, output?: unknown): AgentPlan | null {
  const fromOutput = output && typeof output === 'object' ? (output as Record<string, unknown>).steps ?? (output as Record<string, unknown>).plan : undefined;
  const steps = asPlanSteps(fromOutput ?? input?.steps ?? input?.plan);
  return steps.length ? { steps } : null;
}

export function extractPlanFromToolCalls(
  toolCalls: Array<{ toolName: string; status?: string; input?: Record<string, unknown>; output?: unknown }>,
): AgentPlan | null {
  let plan: AgentPlan | null = null;
  for (const call of toolCalls) {
    if (call.toolName === 'plan.write') {
      plan = parsePlanPayload(call.input, call.output) ?? plan;
    } else if (call.toolName === 'plan.update' && plan) {
      const id = str(call.input?.id) || str(call.input?.stepId);
      const title = str(call.input?.title);
      const status = call.input?.status;
      const nextStatus = status === 'running' || status === 'done' || status === 'skipped' || status === 'pending' ? status : 'done';
      plan = {
        steps: plan.steps.map((step) =>
          (id && step.id === id) || (title && step.title === title) ? { ...step, status: nextStatus } : step,
        ),
      };
    }
  }
  return plan;
}

export function seedPlanFromRequest(text: string): AgentPlan {
  const title = text.replace(/\s+/g, ' ').trim().slice(0, 80) || '完成这次交办';
  return { steps: [{ id: 's1', title, status: 'pending' }] };
}
