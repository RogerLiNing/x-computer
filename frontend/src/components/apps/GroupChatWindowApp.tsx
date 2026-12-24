import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { api } from '@/utils/api';
import { ExecutionProgress } from '@/components/shared/ExecutionProgress';
import { MarkdownContent, ToolCallBlock, type ToolCallRecord } from '@/components/shared';
import { formatDecisionReply, resolveDecisionChoices } from '@/utils/imGroupDecision';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Loader2,
  Send,
  Users,
} from 'lucide-react';

type WorkGroupData = Awaited<ReturnType<typeof api.listWorkGroups>>['groups'][number];

interface Props {
  windowId: string;
  metadata?: Record<string, unknown>;
}

const MSG_TYPE_BADGE: Record<string, { label: string; cls: string }> = {
  assignment: { label: '主管分工', cls: 'bg-sky-500/20 text-sky-300' },
  question_to_supervisor: { label: '提问主管', cls: 'bg-purple-500/20 text-purple-300' },
  supervisor_answer: { label: '主管解答', cls: 'bg-indigo-500/20 text-indigo-300' },
  decision_request: { label: '等你拍板', cls: 'bg-amber-500/25 text-amber-200' },
  user_decision: { label: '老板拍板', cls: 'bg-emerald-500/25 text-emerald-200' },
  deliverable: { label: '阶段交付', cls: 'bg-teal-500/20 text-teal-200' },
  summary: { label: '结项总结', cls: 'bg-emerald-500/25 text-emerald-200' },
};

const STEP_STATUS_ICON: Record<string, ReactNode> = {
  pending: <Clock size={12} className="text-desktop-muted shrink-0" />,
  running: <Loader2 size={12} className="text-sky-400 animate-spin shrink-0" />,
  waiting_user: <AlertCircle size={12} className="text-amber-400 animate-pulse shrink-0" />,
  done: <CheckCircle2 size={12} className="text-emerald-400 shrink-0" />,
  failed: <AlertCircle size={12} className="text-rose-400 shrink-0" />,
};

function MemberActivity({ calls, running = false }: { calls?: ToolCallRecord[]; running?: boolean }) {
  return <ExecutionProgress calls={calls} running={running}
    render={call => <ToolCallBlock key={call.id} compact tc={call} />} />;
}

function SupervisorLink({ groupId }: { groupId: string }) {
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const update = async (revoke: boolean) => {
    setBusy(true);
    try {
      const result = await api.workGroupQQ(groupId, revoke);
      setMessage(result.command ?? '本群已解绑，未使用的口令已失效。');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '操作失败');
    } finally { setBusy(false); }
  };
  return <details className="relative text-xs" onToggle={e => { if (!e.currentTarget.open) setMessage(''); }}>
    <summary className="cursor-pointer text-sky-300">QQ 主管</summary>
    <div className="absolute z-20 -right-16 top-7 w-64 space-y-2 rounded-xl border border-white/15 bg-slate-900 p-3 text-gray-200 shadow-xl">
      <p>生成口令后，5 分钟内私发给已连接的 QQ 机器人。请勿转发。新绑定会替换原项目和联系人。</p>
      <p>发「主管 进度」查分工，「主管 结果」看答复。发「主管 具体要求」可追问或拍板。</p>
      {message && <div role="status" className="select-all break-all text-sky-300">{message}</div>}
      <div className="flex justify-between">
        <button disabled={busy} onClick={() => void update(false)} className="text-sky-300">生成一次性口令</button>
        <button disabled={busy} onClick={() => void update(true)}>解除本群绑定</button>
      </div>
    </div>
  </details>;
}

export function GroupChatWindowApp({ metadata }: Props) {
  const groupId = String(metadata?.groupId ?? '');
  const [group, setGroup] = useState<WorkGroupData | null>(null);
  const [loading, setLoading] = useState(true);
  const [reply, setReply] = useState('');
  const [selectedOptions, setSelectedOptions] = useState<string[]>([]);
  const [customDecision, setCustomDecision] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showSidebar, setShowSidebar] = useState(true);
  const endRef = useRef<HTMLDivElement>(null);
  const messagesContainerRef = useRef<HTMLDivElement>(null);

  const scrollToBottom = useCallback(() => {
    requestAnimationFrame(() => {
      const el = messagesContainerRef.current;
      if (el) {
        el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
      }
    });
  }, []);

  const request = useRef(0);
  const load = useCallback(async () => {
    if (!groupId) return;
    const version = ++request.current;
    try {
      const res = await api.getWorkGroup(groupId);
      if (version !== request.current) return;
      setGroup(res.group);
      setError(null);
    } catch (err) {
      if (version === request.current) setError(err instanceof Error ? err.message : '加载群聊失败');
    } finally {
      setLoading(false);
    }
  }, [groupId]);

  useEffect(() => {
    void load().then(scrollToBottom);
  }, [load, scrollToBottom]);

  useEffect(() => {
    setSelectedOptions([]);
    setCustomDecision('');
  }, [group?.pendingDecision?.id]);

  useEffect(() => {
    if (!groupId) return;
    const onGroupEvent = (e: Event) => {
      const msg = (e as CustomEvent<{ type?: string; data?: { groupId?: string; id?: string } }>).detail;
      const targetId = msg?.data?.groupId ?? msg?.data?.id;
      if (targetId === groupId) {
        void load().then(scrollToBottom);
      }
    };
    window.addEventListener('x:im-group-event', onGroupEvent);
    return () => window.removeEventListener('x:im-group-event', onGroupEvent);
  }, [groupId, load, scrollToBottom]);

  const handleSendReply = async (overrideText?: string) => {
    const text = (overrideText ?? reply).trim();
    if (!text || submitting || !groupId) return;
    setSubmitting(true);
    setError(null);
    setReply('');
    setSelectedOptions([]);
    setCustomDecision('');
    try {
      const res = await api.replyWorkGroup(groupId, text);
      setGroup(current => current && current.updatedAt > res.group.updatedAt ? current : res.group);
      scrollToBottom();
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSubmitting(false);
    }
  };

  const decisionChoices = group?.pendingDecision ? resolveDecisionChoices(group.pendingDecision) : null;

  const toggleOption = (option: string) => {
    if (!decisionChoices) return;
    if (decisionChoices.selectionMode === 'single') {
      void handleSendReply(formatDecisionReply([option], customDecision));
      return;
    }
    setSelectedOptions((prev) => (prev.includes(option) ? prev.filter((item) => item !== option) : [...prev, option]));
  };

  const submitDecision = () => {
    const text = formatDecisionReply(selectedOptions, customDecision || reply);
    void handleSendReply(text);
  };

  if (loading) {
    return (
      <div className="h-full flex items-center justify-center bg-desktop-surface text-xs text-desktop-muted gap-2">
        <Loader2 size={14} className="animate-spin" />
        <span>正在进入项目群聊…</span>
      </div>
    );
  }

  if (!group) {
    return (
      <div className="h-full flex items-center justify-center bg-desktop-surface text-xs text-rose-300">
        {error || '未找到该群聊'}
      </div>
    );
  }

  const done = group.plan.filter(step => step.status === 'done').length;
  const active = group.plan.find(step => step.status === 'running');
  const memberLabel = (id: string, name: string) => {
    const bots = group.members.filter(member => member.kind === 'bot');
    return bots.filter(bot => bot.name === name).length > 1
      ? name + ' · ' + (bots.findIndex(bot => bot.id === id) + 1) : name;
  };
  const statusMeta =
    group.status === 'waiting_user'
      ? { label: '等你拍板', cls: 'bg-amber-500/25 text-amber-200 animate-pulse' }
      : group.status === 'running'
        ? { label: 'Bot 协作中', cls: 'bg-sky-500/20 text-sky-300' }
        : group.status === 'completed'
          ? { label: '已完成', cls: 'bg-emerald-500/20 text-emerald-300' }
          : { label: '已中断', cls: 'bg-rose-500/20 text-rose-300' };

  return (
    <div className="h-full flex flex-col bg-desktop-surface/95 text-desktop-text overflow-hidden">
      {/* 顶栏 */}
      <div className="px-3.5 py-2.5 border-b border-white/10 bg-black/15 flex items-center gap-2.5">
        <div className="w-8 h-8 rounded-xl bg-desktop-highlight/20 border border-white/10 flex items-center justify-center text-base shrink-0">
          👥
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold truncate">{group.title}</span>
            <span className={`text-[10px] px-1.5 py-0.5 rounded-full shrink-0 ${statusMeta.cls}`}>
              {statusMeta.label}
            </span>
          </div>
          <div className="text-[10px] text-desktop-muted truncate mt-0.5">
            目标：{group.goal} · {group.members.length} 人在群
          </div>
        </div>
        <SupervisorLink key={groupId} groupId={groupId} />
        <button
          type="button"
          onClick={() => setShowSidebar((v) => !v)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white/5 hover:bg-white/10 text-[11px] text-desktop-muted hover:text-desktop-text"
        >
          <Users size={12} />
          成员/进度
        </button>
      </div>

      {/* 主体：左侧群聊消息 + 右侧成员与分工进度 */}
      <div className="flex-1 flex min-h-0">
        <div className="flex-1 flex flex-col min-w-0">
          {group.plan.length > 0 && <details key={group.id + group.plan[0].id}
            open={group.status === 'running' || group.status === 'waiting_user'}
            className="shrink-0 max-h-36 overflow-auto border-b border-white/10 px-4 py-2 text-xs text-gray-400">
            <summary className="cursor-pointer text-gray-200">执行计划 · {done}/{group.plan.length}
              {active && <span className="ml-3 text-sky-300">{memberLabel(active.botId, active.botName)} 正在执行</span>}
            </summary>
            {group.plan.map(step => <div key={step.id} className="mt-1.5 flex items-center gap-2">
              {STEP_STATUS_ICON[step.status]}
              <span className="shrink-0 text-gray-300">{step.botAvatar} {memberLabel(step.botId, step.botName)}</span>
              <span className="truncate" title={step.task}>{step.task}</span>
            </div>)}
          </details>}
          {/* 等你拍板横幅 */}
          {group.status === 'waiting_user' && group.pendingDecision && decisionChoices && (
            <div className="px-3.5 py-2.5 bg-amber-500/15 border-b border-amber-400/25 space-y-2">
              <div className="flex items-start gap-2">
                <AlertCircle size={14} className="text-amber-300 shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-semibold text-amber-100">
                    需要你拍板：{group.pendingDecision.question}
                  </div>
                  <div className="text-[10px] text-amber-200/80 mt-0.5">
                    {decisionChoices.selectionMode === 'multiple'
                      ? '可多选，勾好后点确认。也可以自己补一句。'
                      : '点一项即可继续。也可以自己补一句。'}
                  </div>
                </div>
              </div>
              <div className="space-y-1.5 pl-5">
                {decisionChoices.options.map((opt) => {
                  const checked = selectedOptions.includes(opt);
                  return (
                    <button
                      key={opt}
                      type="button"
                      disabled={submitting}
                      onClick={() => toggleOption(opt)}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg border text-[11px] font-medium disabled:opacity-50 ${
                        checked
                          ? 'bg-amber-400/40 border-amber-200/50 text-amber-50'
                          : 'bg-amber-400/20 hover:bg-amber-400/30 border-amber-300/30 text-amber-50'
                      }`}
                    >
                      {decisionChoices.selectionMode === 'multiple' ? (checked ? '☑ ' : '☐ ') : ''}
                      {opt}
                    </button>
                  );
                })}
                <div className="flex items-center gap-1.5 pt-0.5">
                  <input
                    type="text"
                    value={customDecision}
                    disabled={submitting}
                    onChange={(e) => setCustomDecision(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.nativeEvent.isComposing) submitDecision();
                    }}
                    placeholder="其他，自己补一句…"
                    className="flex-1 bg-black/30 border border-amber-300/25 rounded-lg px-2.5 py-1.5 text-[11px] text-desktop-text outline-none placeholder:text-amber-100/40"
                  />
                  <button
                    type="button"
                    disabled={
                      submitting ||
                      (decisionChoices.selectionMode === 'multiple'
                        ? selectedOptions.length === 0 && !customDecision.trim()
                        : !customDecision.trim())
                    }
                    onClick={submitDecision}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-400/35 hover:bg-amber-400/45 border border-amber-300/30 text-[11px] font-medium text-amber-50 disabled:opacity-40"
                  >
                    确认
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* 消息流 */}
          <div ref={messagesContainerRef} className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3 space-y-3">
            {group.messages.map((m) => {
              if (m.senderKind === 'system') {
                return (
                  <div key={m.id} className="text-center">
                    <span className="inline-block px-2.5 py-1 rounded-full bg-white/[0.06] text-[10px] text-desktop-muted">
                      {m.content}
                    </span>
                  </div>
                );
              }
              const isUser = m.senderKind === 'user';
              const badge = MSG_TYPE_BADGE[m.type];
              return (
                <div key={m.id} className={`flex items-start gap-2 ${isUser ? 'flex-row-reverse' : 'flex-row'}`}>
                  <div
                    className={`w-7 h-7 rounded-full shrink-0 flex items-center justify-center text-sm border border-white/10 ${
                      m.senderKind === 'supervisor'
                        ? 'bg-indigo-500/25'
                        : isUser
                          ? 'bg-desktop-highlight/30'
                          : 'bg-white/10'
                    }`}
                  >
                    {m.senderAvatar}
                  </div>
                  <div className={`min-w-0 max-w-[90%] space-y-1 ${isUser ? 'items-end flex flex-col' : ''}`}>
                    <div className={`flex items-center gap-1.5 text-[10px] text-desktop-muted ${isUser ? 'flex-row-reverse' : ''}`}>
                      <span className="font-medium text-desktop-text/85 text-xs">{memberLabel(m.senderId, m.senderName)}</span>
                      {badge && (
                        <span className={`px-1.5 py-0.2 rounded text-[9px] ${badge.cls}`}>{badge.label}</span>
                      )}
                    </div>
                    {m.toolCalls?.length ? <MemberActivity calls={m.toolCalls} /> : null}
                    <div
                      className={`rounded-2xl px-3 py-2 text-xs leading-relaxed break-words ${
                        isUser
                          ? 'bg-desktop-highlight text-white rounded-tr-sm'
                          : m.type === 'decision_request'
                            ? 'bg-amber-500/15 border border-amber-400/30 text-amber-50 rounded-tl-sm'
                            : m.senderKind === 'supervisor'
                              ? 'bg-indigo-500/15 border border-indigo-400/25 text-desktop-text rounded-tl-sm'
                              : 'bg-white/[0.07] border border-white/10 text-desktop-text rounded-tl-sm'
                      }`}
                    >
                      <div className="prose prose-invert prose-xs max-w-none [&_p]:my-1 [&_pre]:my-1.5 [&_ul]:my-1 [&_ol]:my-1">
                        <MarkdownContent content={m.content} />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}

            {group.plan.filter(step => ['running','waiting_user','failed'].includes(step.status)).map(step => (
              <div key={step.id} className="flex items-start gap-2">
                <span className="w-7 text-center">{step.botAvatar}</span>
                <div className="min-w-0 max-w-[90%]">
                  <div className="flex items-center gap-2 text-xs">
                    {memberLabel(step.botId, step.botName)} {STEP_STATUS_ICON[step.status]}
                    {step.status === 'running' ? '执行中' : step.status === 'failed' ? '已中断' : '等你拍板'}
                  </div>
                  <MemberActivity calls={step.toolCalls} running={step.status === 'running'} />
                </div>
              </div>
            ))}
            {group.status === 'running' && !active && (
              <div className="text-xs text-sky-300 pl-9">🧠 X 主管 · {done === group.plan.length ? '正在汇总交付' : '正在协调分工'}</div>
            )}

            {error && (
              <div className="px-3 py-1.5 rounded-lg bg-rose-500/15 text-rose-300 text-[11px]">{error}</div>
            )}
            <div ref={endRef} />
          </div>

          {/* 底部回复框 */}
          <div className="p-2.5 border-t border-white/10 bg-black/20 flex items-center gap-2">
            <input
              type="text"
              value={reply}
              onChange={(e) => setReply(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  void handleSendReply();
                }
              }}
              placeholder={
                group.status === 'waiting_user'
                  ? '也可以在这里自己补一句…'
                  : '在群里发一句话或补充要求…'
              }
              className="flex-1 bg-black/30 border border-white/10 rounded-xl px-3 py-2 text-xs text-desktop-text outline-none placeholder:text-desktop-muted/50 focus:border-desktop-highlight/50"
            />
            <button
              type="button"
              disabled={submitting || !reply.trim()}
              onClick={() => void handleSendReply()}
              className="h-9 px-3.5 rounded-xl bg-desktop-highlight hover:opacity-90 text-white disabled:opacity-40 inline-flex items-center gap-1 text-xs font-medium shrink-0"
            >
              <Send size={13} />
              {group.status === 'waiting_user' ? '拍板' : '发送'}
            </button>
          </div>
        </div>

        {/* 右侧 QQ 群成员 & 分工进度栏 */}
        {showSidebar && (
          <div className="w-48 border-l border-white/10 bg-black/15 p-2.5 overflow-y-auto space-y-3 text-[11px] shrink-0 hidden sm:block">
            <div className="space-y-1.5">
              <div className="text-[10px] font-medium text-desktop-muted uppercase tracking-wider">
                群成员 ({group.members.length})
              </div>
              {group.members.map((mem) => (
                <div key={mem.id} className="flex items-center gap-1.5 py-0.5">
                  <span className="text-sm">{mem.avatar}</span>
                  <div className="min-w-0 flex-1">
                    <div className="text-desktop-text truncate leading-tight">{mem.name}</div>
                    <div className="text-[9px] text-desktop-muted truncate">{mem.role}</div>
                  </div>
                </div>
              ))}
            </div>

            <div className="space-y-1.5 pt-2 border-t border-white/10">
              <div className="text-[10px] font-medium text-desktop-muted uppercase tracking-wider">
                任务分工进度
              </div>
              {group.plan.map((step) => (
                <div key={step.id} className="rounded-lg bg-white/[0.04] border border-white/5 p-2 space-y-1">
                  <div className="flex items-center gap-1.5">
                    {STEP_STATUS_ICON[step.status]}
                    <span className="font-medium text-desktop-text truncate">{step.botName}</span>
                  </div>
                  <div className="text-[10px] text-desktop-muted line-clamp-2 leading-snug">{step.task}</div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default GroupChatWindowApp;
