import type { AgentDefinition } from '@x-computer/shared';
import type { NodeTask, TaskOptions } from './NodeTaskService.js';

/** The slice of NodeTaskService the provider needs; narrow so tests can fake it. */
export interface NodeTaskClient {
  create: (userId: string, nodeRef: string, goal: string, options?: TaskOptions) => Promise<NodeTask>;
  get: (userId: string, taskId: string) => Promise<NodeTask | undefined>;
  cancel?: (userId: string, taskId: string) => Promise<boolean>;
}

export interface WaitOptions { signal?: AbortSignal; pollMs?: number; timeoutMs?: number }

const TERMINAL: ReadonlySet<NodeTask['status']> = new Set(['completed', 'failed', 'cancelled', 'waiting_user']);
const DEFAULT_POLL_MS = 1500;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
  const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  function onAbort() { clearTimeout(timer); reject(new Error('任务已取消')); }
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort, { once: true });
});

/** Waits for a node task to finish, fail, be cancelled, or ask a question; aborting cancels it on the node. */
export async function waitForNodeTask(tasks: Pick<NodeTaskClient, 'get' | 'cancel'>, userId: string, taskId: string, options: WaitOptions = {}): Promise<NodeTask> {
  const started = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  for (;;) {
    const task = await tasks.get(userId, taskId);
    if (!task) throw new Error('节点任务不存在');
    if (TERMINAL.has(task.status)) return task;
    if (Date.now() - started > timeoutMs) { await tasks.cancel?.(userId, taskId); throw new Error('等待节点任务超时，已取消'); }
    try { await sleep(options.pollMs ?? DEFAULT_POLL_MS, options.signal); }
    catch (error) { await tasks.cancel?.(userId, taskId); throw error; }
  }
}

export interface RunAgentOnNodeParams { agentDef: AgentDefinition; goal: string; userId: string; signal?: AbortSignal }

/** Runs an X agent whose definition names a node: the node's sub-agent does the work with the agent's prompt as context. */
export async function runAgentOnNode(tasks: NodeTaskClient, params: RunAgentOnNodeParams, wait: WaitOptions = {}): Promise<{ content: string }> {
  const nodeRef = params.agentDef.node?.trim();
  if (!nodeRef) throw new Error('该智能体没有指定节点');
  const context = [params.agentDef.systemPrompt && `角色设定：${params.agentDef.systemPrompt}`, params.agentDef.outputDescription && `期望输出：${params.agentDef.outputDescription}`].filter(Boolean).join('\n');
  const task = await tasks.create(params.userId, nodeRef, params.goal, context ? { context } : {});
  const done = await waitForNodeTask(tasks, params.userId, task.id, { ...wait, signal: params.signal ?? wait.signal });
  if (done.status === 'waiting_user') throw new Error(`节点「${done.nodeName}」需要用户回答后才能继续：${done.question?.question ?? ''}（任务 ${done.id}）`);
  if (done.status === 'cancelled') throw new Error(`节点任务 ${done.id} 已取消`);
  if (done.status === 'failed' || !done.result?.ok) throw new Error(done.result?.error || `节点「${done.nodeName}」执行失败`);
  const synced = done.result.synced?.length ? `\n\n成果文件：${done.result.synced.map((file) => file.path).join('、')}` : '';
  return { content: `${done.result.content}${synced}` };
}
