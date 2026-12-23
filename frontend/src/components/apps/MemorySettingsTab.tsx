import { useCallback, useEffect, useState } from 'react';
import { api } from '@/utils/api';
import { getUserId } from '@/utils/userId';

type Review = Awaited<ReturnType<typeof api.memoryReview>>;

export function MemorySettingsTab() {
  const [review, setReview] = useState<Review | null>(null);
  const [main, setMain] = useState('');
  const [topicName, setTopicName] = useState<string | null>(null);
  const [topicContent, setTopicContent] = useState('');
  const [dailyDate, setDailyDate] = useState<string | null>(null);
  const [dailyContent, setDailyContent] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const next = await api.memoryReview();
    setReview(next);
    setMain(next.main);
  }, []);

  useEffect(() => {
    void load().catch((err) => setMessage(err instanceof Error ? err.message : '读取记忆失败'));
  }, [load]);

  const run = async (action: () => Promise<void>, ok: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      await load();
      setMessage(ok);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(false);
    }
  };

  const openTopic = async (name: string) => {
    const topic = await api.memoryTopic(name);
    setTopicName(name);
    setTopicContent(topic.content);
    setDailyDate(null);
  };

  const openDaily = async (date: string) => {
    const daily = await api.memoryDaily(date);
    setDailyDate(date);
    setDailyContent(daily.content);
    setTopicName(null);
  };

  const exportBackup = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/api/memory/export', { headers: { 'X-User-Id': getUserId() } });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw new Error(typeof body.error === 'string' ? body.error : '导出失败');
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'x-computer-memory.zip';
      link.click();
      URL.revokeObjectURL(url);
      setMessage('备份已开始下载');
    } catch (err) {
      setMessage(err instanceof Error ? err.message : '导出失败');
    } finally {
      setBusy(false);
    }
  };

  if (!review) return <div className="text-xs text-desktop-muted">正在读取助手记住的内容…</div>;

  return (
    <div className="space-y-4 text-xs">
      <div>
        <h3 className="text-sm font-medium text-desktop-text">助手记住的内容</h3>
        <p className="text-[11px] text-desktop-muted mt-1">这里是助手会用来了解你的记录。你可以改正、撤销上一次写入，或下载一份自己保管的备份。</p>
      </div>
      <div className="flex flex-wrap gap-2">
        <button type="button" disabled={busy || !review.canUndo} onClick={() => void run(async () => { const undone = await api.memoryUndo(); if (!undone.ok) throw new Error(undone.error || '没有可撤销的修改'); }, '已撤销上一次记忆修改')} className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40">撤销上一次修改</button>
        <button type="button" disabled={busy} onClick={() => void exportBackup()} className="px-3 py-1.5 rounded-lg bg-desktop-highlight/15 text-desktop-highlight hover:bg-desktop-highlight/25 disabled:opacity-40">下载记忆备份</button>
      </div>
      {message && <div className="text-[11px] text-desktop-highlight">{message}</div>}

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <div className="font-medium text-desktop-text">长期记忆</div>
        <textarea aria-label="长期记忆" value={main} onChange={(event) => setMain(event.target.value)} className="w-full min-h-36 rounded-lg bg-black/20 border border-white/10 p-2 text-desktop-text outline-none" />
        <button type="button" disabled={busy} onClick={() => void run(async () => { await api.memorySaveMain(main); }, '长期记忆已保存')} className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40">保存长期记忆</button>
      </section>

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <div className="font-medium text-desktop-text">主题笔记</div>
        {review.topics.length === 0 && <div className="text-desktop-muted">还没有主题笔记。</div>}
        <div className="flex flex-wrap gap-2">
          {review.topics.map((topic) => (
            <button key={topic.name} type="button" onClick={() => void openTopic(topic.name)} className={`px-2 py-1 rounded-lg ${topicName === topic.name ? 'bg-desktop-accent/40' : 'bg-white/5 hover:bg-white/10'}`}>
              {topic.title}
            </button>
          ))}
        </div>
        {topicName && (
          <>
            <textarea aria-label="主题笔记" value={topicContent} onChange={(event) => setTopicContent(event.target.value)} className="w-full min-h-32 rounded-lg bg-black/20 border border-white/10 p-2 text-desktop-text outline-none" />
            <button type="button" disabled={busy} onClick={() => void run(async () => { await api.memorySaveTopic(topicName, topicContent); }, '主题笔记已保存')} className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40">保存主题笔记</button>
          </>
        )}
      </section>

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <div className="font-medium text-desktop-text">近期每日记录</div>
        {review.daily.length === 0 && <div className="text-desktop-muted">还没有每日记录。</div>}
        <div className="space-y-1">
          {review.daily.map((item) => (
            <button key={item.date} type="button" onClick={() => void openDaily(item.date)} className={`w-full text-left px-2 py-1.5 rounded-lg ${dailyDate === item.date ? 'bg-desktop-accent/40' : 'bg-white/5 hover:bg-white/10'}`}>
              <span className="text-desktop-text">{item.date}</span>
              <span className="text-desktop-muted ml-2">{item.excerpt || '（空）'}</span>
            </button>
          ))}
        </div>
        {dailyDate && (
          <>
            <textarea aria-label="每日记录" value={dailyContent} onChange={(event) => setDailyContent(event.target.value)} className="w-full min-h-32 rounded-lg bg-black/20 border border-white/10 p-2 text-desktop-text outline-none" />
            <button type="button" disabled={busy} onClick={() => void run(async () => { await api.memorySaveDaily(dailyDate, dailyContent); }, '每日记录已保存')} className="px-3 py-1.5 rounded-lg bg-white/5 hover:bg-white/10 disabled:opacity-40">保存每日记录</button>
          </>
        )}
      </section>

      {review.journal.length > 0 && (
        <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-1">
          <div className="font-medium text-desktop-text">最近的记忆修改</div>
          {review.journal.map((item) => (
            <div key={`${item.at}-${item.file}`} className="text-desktop-muted">{item.file} · {item.reason}</div>
          ))}
        </section>
      )}
    </div>
  );
}
