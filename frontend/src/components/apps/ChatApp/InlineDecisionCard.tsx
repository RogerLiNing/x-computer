import { useEffect, useState } from 'react';
import { AlertTriangle, Check, Terminal, X, Mail, HelpCircle, Play } from 'lucide-react';
import { api, type ChatRunSnapshot } from '@/utils/api';

const CHANNEL_LABELS: Record<string, string> = {
  'x.send_email': '邮件',
  'x.send_telegram': 'Telegram',
  'x.send_qq': 'QQ',
  'x.send_whatsapp': 'WhatsApp',
  'x.send_discord': 'Discord',
  'x.send_slack': 'Slack',
};

export function hasPendingDecision(run: ChatRunSnapshot | null | undefined): boolean {
  if (!run) return false;
  return (
    run.shellApproval?.status === 'pending' ||
    run.sendApproval?.status === 'pending' ||
    run.userQuestion?.status === 'pending'
  );
}

interface InlineDecisionCardProps {
  run: ChatRunSnapshot | null | undefined;
  onRunChanged?: (next: ChatRunSnapshot) => void;
  onRefresh?: () => Promise<void>;
}

/**
 * 在对话消息流内直接展示待确认的命令、外发消息或补充提问，
 * 避免用户只看到“有条命令需要你决定，尚未执行”却找不到具体内容与操作按钮。
 */
export function InlineDecisionCard({ run, onRunChanged, onRefresh }: InlineDecisionCardProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [answer, setAnswer] = useState('');

  useEffect(() => {
    setAnswer('');
    setError('');
  }, [run?.id, run?.shellApproval?.id, run?.sendApproval?.id, run?.userQuestion?.id]);

  if (!run) return null;

  const refresh = async () => {
    window.dispatchEvent(new Event('x:workbench-refresh'));
    window.dispatchEvent(new Event('x:notifications-refresh'));
    await onRefresh?.();
  };

  const decideApproval = async (kind: 'shellApproval' | 'sendApproval', decision: 'approve' | 'reject') => {
    const proposal = run[kind];
    if (!proposal || busy) return;
    setBusy(true);
    setError('');
    try {
      const submit = kind === 'shellApproval' ? api.decideShellCommand : api.decideChannelSend;
      const next = await submit(run.id, {
        approvalId: proposal.id,
        hash: proposal.hash,
        decision,
        expectedUpdatedAt: run.updatedAt,
      });
      onRunChanged?.(next);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      try {
        const latest = await api.getChatRun(run.id);
        onRunChanged?.(latest);
      } catch {
        /* 保留当前错误信息 */
      }
    } finally {
      setBusy(false);
    }
  };

  const submitAnswer = async (text: string) => {
    const q = run.userQuestion;
    if (!q || busy || !text.trim()) return;
    setBusy(true);
    setError('');
    try {
      const next = await api.answerChatQuestion(run.id, {
        questionId: q.id,
        answer: text.trim(),
        expectedUpdatedAt: run.updatedAt,
      });
      setAnswer('');
      onRunChanged?.(next);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const pauseTask = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await api.stopChatRun(run.id);
      onRunChanged?.(next);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const resumeTask = async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const next = await api.resumeChatRun(run.id);
      onRunChanged?.(next);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const shell = run.shellApproval?.status === 'pending' ? run.shellApproval : null;
  const send = run.sendApproval?.status === 'pending' ? run.sendApproval : null;
  const question = run.userQuestion?.status === 'pending' ? run.userQuestion : null;

  if (shell) {
    const expired = shell.expiresAt <= Date.now();
    return (
      <section
        aria-label="运行命令前确认"
        className="mt-3 rounded-xl border border-amber-400/45 bg-amber-500/[0.08] p-3.5 text-xs text-gray-100 space-y-2.5"
      >
        <div className="flex items-start gap-2">
          <Terminal size={15} className="text-amber-300 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-amber-200">
              需要你确认是否运行以下命令（尚未执行）
            </div>
            <p className="text-[11px] text-amber-100/75 mt-0.5">
              {shell.executionMode === 'container'
                ? '运行环境：你的隔离沙箱电脑。批准后仅执行这一次。'
                : '运行环境：未隔离的本地环境，可能访问当前机器权限允许的文件和网络。不清楚请点「不执行」。'}
            </p>
          </div>
        </div>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-white/10 bg-black/40 p-2.5 font-mono text-[11px] text-amber-50">
          {shell.command}
        </pre>
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-gray-300/85">
          <span className="break-all">目录：{shell.workdir}</span>
          <span>超时：{Math.round(shell.timeout / 1000)} 秒</span>
          <span>
            {expired ? '已过期，请拒绝后重试' : `有效至：${new Date(shell.expiresAt).toLocaleTimeString()}`}
          </span>
        </div>
        {error && (
          <p role="alert" className="text-[11px] text-rose-300 flex items-center gap-1">
            <AlertTriangle size={12} className="shrink-0" />
            <span>{error}</span>
          </p>
        )}
        <div className="flex flex-wrap gap-2 pt-0.5">
          <button
            type="button"
            disabled={busy || expired}
            onClick={() => void decideApproval('shellApproval', 'approve')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3.5 py-1.5 text-xs font-medium text-black disabled:opacity-45 transition-colors"
          >
            <Check size={13} />
            {busy ? '处理中…' : '允许这一次'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void decideApproval('shellApproval', 'reject')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 hover:bg-white/10 px-3.5 py-1.5 text-xs text-gray-100 disabled:opacity-45 transition-colors"
          >
            <X size={13} />
            不执行这条命令
          </button>
        </div>
      </section>
    );
  }

  if (send) {
    const expired = send.expiresAt <= Date.now();
    return (
      <section
        aria-label="发送前确认"
        className="mt-3 rounded-xl border border-amber-400/45 bg-amber-500/[0.08] p-3.5 text-xs text-gray-100 space-y-2.5"
      >
        <div className="flex items-start gap-2">
          <Mail size={15} className="text-amber-300 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-amber-200">
              需要你确认是否发送这条消息（尚未发出）
            </div>
            <p className="text-[11px] text-amber-100/75 mt-0.5 break-all">
              渠道：{CHANNEL_LABELS[send.toolName] || send.toolName} · 收件人：
              {send.input.to || send.input.chatId || send.input.channelId || send.input.targetId}
              {send.input.subject ? ` · 主题：${send.input.subject}` : ''}
            </p>
          </div>
        </div>
        <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-all rounded-lg border border-white/10 bg-black/40 p-2.5 text-[11px] text-gray-100">
          {send.input.message || send.input.body}
        </pre>
        {error && (
          <p role="alert" className="text-[11px] text-rose-300 flex items-center gap-1">
            <AlertTriangle size={12} className="shrink-0" />
            <span>{error}</span>
          </p>
        )}
        <div className="flex flex-wrap gap-2 pt-0.5">
          <button
            type="button"
            disabled={busy || expired}
            onClick={() => void decideApproval('sendApproval', 'approve')}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3.5 py-1.5 text-xs font-medium text-black disabled:opacity-45 transition-colors"
          >
            <Check size={13} />
            {busy ? '处理中…' : '确认发送这一次'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void decideApproval('sendApproval', 'reject')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/25 hover:bg-white/10 px-3.5 py-1.5 text-xs text-gray-100 disabled:opacity-45 transition-colors"
          >
            <X size={13} />
            不发送
          </button>
        </div>
      </section>
    );
  }

  if (question) {
    return (
      <section
        aria-label="补充信息"
        className="mt-3 rounded-xl border border-amber-400/45 bg-amber-500/[0.08] p-3.5 text-xs text-gray-100 space-y-2.5"
      >
        <div className="flex items-start gap-2">
          <HelpCircle size={15} className="text-amber-300 shrink-0 mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="font-semibold text-amber-200 break-words">{question.question}</div>
          </div>
        </div>
        {!!question.options.length && (
          <div className="flex flex-wrap gap-2">
            {question.options.map((opt) => (
              <button
                key={opt}
                type="button"
                disabled={busy}
                onClick={() => void submitAnswer(opt)}
                className="rounded-lg border border-white/25 hover:bg-white/10 px-3 py-1.5 text-xs text-gray-100 disabled:opacity-45 text-left break-words transition-colors"
              >
                {opt}
              </button>
            ))}
          </div>
        )}
        <textarea
          value={answer}
          maxLength={4000}
          disabled={busy}
          rows={2}
          placeholder="也可以直接输入补充说明…"
          onChange={(e) => setAnswer(e.target.value)}
          className="w-full rounded-lg border border-white/20 bg-black/35 px-3 py-2 text-xs text-gray-100 outline-none focus:border-amber-400/60 resize-none"
        />
        {error && (
          <p role="alert" className="text-[11px] text-rose-300 flex items-center gap-1">
            <AlertTriangle size={12} className="shrink-0" />
            <span>{error}</span>
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            disabled={busy || !answer.trim()}
            onClick={() => void submitAnswer(answer)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-amber-400 hover:bg-amber-300 px-3.5 py-1.5 text-xs font-medium text-black disabled:opacity-45 transition-colors"
          >
            <Check size={13} />
            {busy ? '保存中…' : '补充好了，继续做'}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void pauseTask()}
            className="rounded-lg border border-white/25 hover:bg-white/10 px-3.5 py-1.5 text-xs text-gray-100 disabled:opacity-45 transition-colors"
          >
            先停在这里
          </button>
        </div>
      </section>
    );
  }

  if (run.status === 'blocked' && run.canResume) {
    return (
      <div className="mt-2.5 flex items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void resumeTask()}
          className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-1.5 text-xs text-amber-100 disabled:opacity-45 transition-colors"
        >
          <Play size={12} />
          {busy ? '恢复中…' : '继续执行'}
        </button>
        {error && <span className="text-[11px] text-rose-300">{error}</span>}
      </div>
    );
  }

  return null;
}
