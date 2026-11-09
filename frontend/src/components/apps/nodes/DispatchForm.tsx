import { useState } from 'react';
import { Send } from 'lucide-react';
import type { NodeInfo, api } from '@/utils/api';

interface Props {
  nodes: NodeInfo[];
  initialNode?: string;
  client: Pick<typeof api, 'createNodeTask'>;
  onCreated: () => void;
}

/** Hands a goal to one node (by name) or to a label (X picks the least-loaded online node). */
export function DispatchForm({ nodes, initialNode, client, onCreated }: Props) {
  const [target, setTarget] = useState(initialNode ?? nodes.find((node) => node.online)?.name ?? '');
  const [goal, setGoal] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labels = [...new Set(nodes.flatMap((node) => node.labels))];

  const submit = async () => {
    if (!target.trim() || !goal.trim()) { setError('选节点、写清目标和交付物'); return; }
    setBusy(true); setError(null);
    try { await client.createNodeTask(target.trim(), goal.trim()); setGoal(''); onCreated(); }
    catch (reason: unknown) { setError(reason instanceof Error ? reason.message : '派发失败'); }
    finally { setBusy(false); }
  };

  return (
    <section className="rounded-xl border border-white/8 bg-white/[0.03] p-3">
      <h4 className="mb-2 text-sm font-medium">派一个任务</h4>
      <div className="flex flex-col gap-2">
        <select value={target} onChange={(event) => setTarget(event.target.value)} className="rounded-lg border border-white/10 bg-black/20 px-2 py-1.5 text-sm outline-none focus:border-blue-400/50">
          <option value="">选择节点或标签…</option>
          <optgroup label="节点">{nodes.map((node) => <option key={node.id} value={node.name}>{node.name}{node.online ? '' : '（离线，会排队）'}</option>)}</optgroup>
          {labels.length > 0 && <optgroup label="标签（自动选最空闲的在线节点）">{labels.map((label) => <option key={label} value={label}>#{label}</option>)}</optgroup>}
        </select>
        <textarea value={goal} onChange={(event) => setGoal(event.target.value)} rows={3} placeholder="要做什么、交付什么。例：抓取这 20 个网址的标题和正文，整理成 result.csv" className="resize-none rounded-lg border border-white/10 bg-black/20 px-2 py-1.5 text-sm outline-none focus:border-blue-400/50" />
        <div className="flex items-center gap-2">
          <button type="button" disabled={busy} onClick={() => void submit()} className="flex items-center gap-1 rounded-lg bg-blue-500/30 px-3 py-1.5 text-sm text-blue-50 hover:bg-blue-500/40 disabled:opacity-50"><Send size={13} />{busy ? '派发中…' : '交给节点'}</button>
          <span className="text-[11px] text-desktop-muted">完成后成果会存到「节点成果/」并通知你。</span>
        </div>
        {error && <p role="alert" className="text-xs text-rose-300">{error}</p>}
      </div>
    </section>
  );
}
