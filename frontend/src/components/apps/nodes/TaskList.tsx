import { useState } from 'react';
import { ChevronDown, ChevronRight, XCircle, FolderOpen } from 'lucide-react';
import type { NodeTaskInfo, api } from '@/utils/api';
import { useDesktopStore } from '@/store/desktopStore';
import { TASK_STATUS_CLASS, TASK_STATUS_LABEL, describeProgress, formatAgo } from './format';

interface Props {
  tasks: NodeTaskInfo[];
  focusId?: string;
  client: Pick<typeof api, 'answerNodeTask' | 'cancelNodeTask'>;
  onChanged: () => void;
}

const ACTIVE: ReadonlySet<NodeTaskInfo['status']> = new Set(['queued', 'running', 'waiting_user']);

export function TaskList({ tasks, focusId, client, onChanged }: Props) {
  const [open, setOpen] = useState<string | null>(focusId ?? null);
  if (!tasks.length) return <p className="rounded-xl border border-dashed border-white/10 p-4 text-center text-xs text-desktop-muted">还没有节点任务。在上面派一个，或在对话里说「让某某节点去做…」。</p>;
  return (
    <ul className="flex flex-col gap-1.5">
      {tasks.map((task) => (
        <li key={task.id} className={`rounded-xl border bg-white/[0.03] ${task.id === focusId ? 'border-blue-400/40' : 'border-white/8'}`}>
          <button type="button" onClick={() => setOpen(open === task.id ? null : task.id)} className="flex w-full items-center gap-2 px-3 py-2 text-left">
            {open === task.id ? <ChevronDown size={13} className="shrink-0 text-desktop-muted" /> : <ChevronRight size={13} className="shrink-0 text-desktop-muted" />}
            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] ${TASK_STATUS_CLASS[task.status]}`}>{TASK_STATUS_LABEL[task.status]}</span>
            <span className="min-w-0 flex-1 truncate text-sm">{task.goal}</span>
            <span className="shrink-0 text-[11px] text-desktop-muted">{task.nodeName} · {formatAgo(task.updatedAt)}</span>
          </button>
          {open === task.id && <TaskDetail task={task} client={client} onChanged={onChanged} />}
          {open !== task.id && task.status === 'running' && <p className="px-9 pb-2 text-[11px] text-desktop-muted">{describeProgress(task.progress.at(-1))}</p>}
        </li>
      ))}
    </ul>
  );
}

function TaskDetail({ task, client, onChanged }: { task: NodeTaskInfo; client: Props['client']; onChanged: () => void }) {
  const [answer, setAnswer] = useState('');
  const [error, setError] = useState<string | null>(null);
  const openApp = useDesktopStore((state) => state.openApp);
  const act = async (run: () => Promise<unknown>) => { setError(null); try { await run(); onChanged(); } catch (reason: unknown) { setError(reason instanceof Error ? reason.message : '操作失败'); } };
  return (
    <div className="border-t border-white/5 px-3 py-2 text-xs">
      {task.question && task.status === 'waiting_user' && (
        <div className="mb-2 rounded-lg bg-amber-500/10 p-2">
          <p className="mb-1 text-amber-100">节点问：{task.question.question}</p>
          {task.question.options?.length ? <div className="mb-1 flex flex-wrap gap-1">{task.question.options.map((option) => <button key={option} type="button" onClick={() => void act(() => client.answerNodeTask(task.id, option))} className="rounded bg-white/10 px-2 py-0.5 hover:bg-white/20">{option}</button>)}</div> : null}
          <div className="flex gap-1"><input value={answer} onChange={(event) => setAnswer(event.target.value)} placeholder="回答…" className="flex-1 rounded border border-white/10 bg-black/20 px-2 py-1 outline-none" /><button type="button" onClick={() => void act(() => client.answerNodeTask(task.id, answer))} className="rounded bg-blue-500/30 px-2 py-1 text-blue-50">发送</button></div>
        </div>
      )}
      {task.result && (
        <div className="mb-2 rounded-lg bg-black/20 p-2">
          <p className="whitespace-pre-wrap">{task.result.ok ? task.result.content : `失败：${task.result.error ?? task.result.content}`}</p>
          {task.result.synced?.length ? <ul className="mt-1.5 flex flex-col gap-0.5">{task.result.synced.map((file) => <li key={file.path}><button type="button" onClick={() => openApp('file-manager', { path: file.path.split('/').slice(0, -1).join('/') })} className="flex items-center gap-1 text-emerald-200 hover:underline"><FolderOpen size={11} />{file.path}</button></li>)}</ul> : null}
          {task.result.syncFailed?.length ? <p className="mt-1 text-amber-200">{task.result.syncFailed.length} 个文件留在节点上：{task.result.syncFailed[0]!.error}</p> : null}
          <p className="mt-1 text-[10px] text-desktop-muted">{task.result.steps} 步 · {task.result.modelCalls} 次推理</p>
        </div>
      )}
      {task.progress.length > 0 && (
        <ol className="max-h-40 overflow-y-auto rounded-lg bg-black/10 p-2 font-mono text-[10px] leading-relaxed text-desktop-muted">
          {task.progress.slice(-30).map((item, index) => <li key={`${item.at}-${index}`}>{new Date(item.at).toLocaleTimeString()} {describeProgress(item)}</li>)}
        </ol>
      )}
      <div className="mt-2 flex items-center gap-2">
        {ACTIVE.has(task.status) && <button type="button" onClick={() => void act(() => client.cancelNodeTask(task.id))} className="flex items-center gap-1 rounded px-2 py-1 text-rose-200 hover:bg-rose-500/15"><XCircle size={12} />取消</button>}
        <span className="text-[10px] text-desktop-muted">{task.id}</span>
      </div>
      {error && <p role="alert" className="mt-1 text-rose-300">{error}</p>}
    </div>
  );
}
