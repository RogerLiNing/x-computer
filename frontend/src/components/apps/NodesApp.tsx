import { useCallback, useEffect, useState } from 'react';
import { Server, Plus, RefreshCw } from 'lucide-react';
import { api, type NodeInfo, type NodeTaskInfo } from '@/utils/api';
import { NodeCard } from './nodes/NodeCard';
import { EnrollPanel } from './nodes/EnrollPanel';
import { DispatchForm } from './nodes/DispatchForm';
import { TaskList } from './nodes/TaskList';

interface Props {
  windowId: string;
  metadata?: Record<string, unknown>;
  /** Injected in tests; the app uses the real client. */
  client?: Pick<typeof api, 'listNodes' | 'listNodeTasks' | 'createNodeEnrollToken' | 'removeNode' | 'createNodeTask' | 'answerNodeTask' | 'cancelNodeTask'>;
}

const REFRESH_DEBOUNCE_MS = 400;

/** Your node servers: who is online, how loaded, what they are doing, and a way to add more. */
export function NodesApp({ metadata, client = api }: Props) {
  const [nodes, setNodes] = useState<NodeInfo[] | null>(null);
  const [tasks, setTasks] = useState<NodeTaskInfo[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [enrolling, setEnrolling] = useState(false);
  const [dispatchTo, setDispatchTo] = useState<string | undefined>();
  const focusId = typeof metadata?.taskId === 'string' ? metadata.taskId : undefined;

  const refresh = useCallback(async () => {
    try {
      const [nodeList, taskList] = await Promise.all([client.listNodes(), client.listNodeTasks()]);
      setNodes(nodeList.nodes); setTasks(taskList.tasks); setError(null);
    } catch (reason: unknown) { setError(reason instanceof Error ? reason.message : '读取节点失败'); }
  }, [client]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    let timer: number | undefined;
    const onChange = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void refresh(), REFRESH_DEBOUNCE_MS); };
    window.addEventListener('x:nodes-changed', onChange);
    const poll = window.setInterval(() => void refresh(), 30_000);
    return () => { window.removeEventListener('x:nodes-changed', onChange); window.clearTimeout(timer); window.clearInterval(poll); };
  }, [refresh]);

  const remove = async (node: NodeInfo) => {
    if (!window.confirm(`移除节点「${node.name}」？它上面的 x-node 会断开并停止重连，需要重新注册才能再用。`)) return;
    try { await client.removeNode(node.id); await refresh(); } catch (reason: unknown) { setError(reason instanceof Error ? reason.message : '移除失败'); }
  };

  const online = nodes?.filter((node) => node.online).length ?? 0;
  return (
    <div className="flex h-full flex-col gap-3 overflow-y-auto p-4 text-desktop-text">
      <header className="flex items-center gap-2">
        <Server size={16} className="text-blue-300" />
        <h2 className="text-base font-semibold">节点</h2>
        {nodes && <span className="text-xs text-desktop-muted">{online} / {nodes.length} 在线</span>}
        <button type="button" onClick={() => void refresh()} title="刷新" className="ml-auto rounded p-1 text-desktop-muted hover:bg-white/10 hover:text-white"><RefreshCw size={14} /></button>
        <button type="button" onClick={() => setEnrolling(true)} className="flex items-center gap-1 rounded-lg bg-blue-500/30 px-2.5 py-1 text-xs text-blue-50 hover:bg-blue-500/40"><Plus size={13} />接入服务器</button>
      </header>
      {error && <p role="alert" className="rounded-lg bg-rose-500/15 px-3 py-2 text-xs text-rose-200">{error}</p>}
      {enrolling && <EnrollPanel client={client} onClose={() => setEnrolling(false)} />}
      {nodes && nodes.length === 0 && !enrolling && (
        <div className="rounded-xl border border-dashed border-white/10 p-6 text-center text-sm text-desktop-muted">
          还没有节点。把你自己的服务器接进来，X 就能把爬取、批处理、长脚本这类活派过去跑。
          <div className="mt-3"><button type="button" onClick={() => setEnrolling(true)} className="rounded-lg bg-blue-500/30 px-3 py-1.5 text-sm text-blue-50 hover:bg-blue-500/40">接入第一台</button></div>
        </div>
      )}
      {nodes && nodes.length > 0 && (
        <section className="grid gap-2 md:grid-cols-2">
          {nodes.map((node) => <NodeCard key={node.id} node={node} onRemove={(target) => void remove(target)} onDispatch={(target) => setDispatchTo(target.name)} />)}
        </section>
      )}
      {nodes && nodes.length > 0 && <DispatchForm key={dispatchTo ?? 'default'} nodes={nodes} initialNode={dispatchTo} client={client} onCreated={() => void refresh()} />}
      <section>
        <h3 className="mb-1.5 text-sm font-medium">任务</h3>
        <TaskList tasks={tasks} focusId={focusId} client={client} onChanged={() => void refresh()} />
      </section>
    </div>
  );
}

export default NodesApp;
