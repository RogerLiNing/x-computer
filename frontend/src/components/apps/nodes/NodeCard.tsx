import { Cpu, MemoryStick, Activity, Trash2, ListChecks } from 'lucide-react';
import type { NodeInfo } from '@/utils/api';
import { formatAgo, formatLoad, formatMemory } from './format';

interface Props {
  node: NodeInfo;
  onRemove: (node: NodeInfo) => void;
  onDispatch: (node: NodeInfo) => void;
}

export function NodeCard({ node, onRemove, onDispatch }: Props) {
  const running = node.metrics?.runningTasks ?? 0;
  return (
    <article className="rounded-xl border border-white/8 bg-white/[0.03] p-3">
      <div className="flex items-start gap-2">
        <span aria-label={node.online ? '在线' : '离线'} className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${node.online ? 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.8)]' : 'bg-white/25'}`} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <h4 className="truncate text-sm font-medium">{node.name}</h4>
            {node.labels.map((label) => <span key={label} className="rounded bg-blue-500/15 px-1.5 py-0.5 text-[10px] text-blue-200">{label}</span>)}
          </div>
          <p className="truncate text-[11px] text-desktop-muted">{node.specs?.hostname ?? node.id} · {node.specs ? `${node.specs.platform}/${node.specs.arch}` : '尚未上报'} · {node.online ? '在线' : `最后在线 ${formatAgo(node.lastSeenAt)}`}</p>
        </div>
        <button type="button" title="派任务" onClick={() => onDispatch(node)} className="rounded p-1 text-desktop-muted hover:bg-white/10 hover:text-white"><ListChecks size={14} /></button>
        <button type="button" title="移除节点" onClick={() => onRemove(node)} className="rounded p-1 text-desktop-muted hover:bg-rose-500/20 hover:text-rose-200"><Trash2 size={14} /></button>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-2 text-[11px]">
        <div className="rounded-lg bg-black/15 px-2 py-1.5"><dt className="flex items-center gap-1 text-desktop-muted"><Cpu size={11} />负载</dt><dd className="mt-0.5">{formatLoad(node)}</dd></div>
        <div className="rounded-lg bg-black/15 px-2 py-1.5"><dt className="flex items-center gap-1 text-desktop-muted"><MemoryStick size={11} />内存</dt><dd className="mt-0.5">{formatMemory(node)}</dd></div>
        <div className="rounded-lg bg-black/15 px-2 py-1.5"><dt className="flex items-center gap-1 text-desktop-muted"><Activity size={11} />任务</dt><dd className="mt-0.5">{running ? `${running} 个执行中` : '空闲'}</dd></div>
      </dl>
    </article>
  );
}
