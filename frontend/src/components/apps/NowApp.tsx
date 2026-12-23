import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type AssistantWorkbenchData } from '@/utils/api';
import { useDesktopStore } from '@/store/desktopStore';

type Goal = Awaited<ReturnType<typeof api.listGoals>>['goals'][number];
type CalendarEvent = Awaited<ReturnType<typeof api.calendarListEvents>>[number];

function todayRange(): { start: number; end: number } {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  return { start: start.getTime(), end: end.getTime() };
}

export function NowApp() {
  const { t, i18n } = useTranslation();
  const openApp = useDesktopStore((state) => state.openApp);
  const [goals, setGoals] = useState<Goal[]>([]);
  const [work, setWork] = useState<AssistantWorkbenchData | null>(null);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [title, setTitle] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setError('');
    try {
      const now = new Date();
      const [goalRes, workRes, monthEvents] = await Promise.allSettled([
        api.listGoals(),
        api.getAssistantWorkbench(),
        api.calendarListEvents({ year: now.getFullYear(), month: now.getMonth() }),
      ]);
      const range = todayRange();
      if (goalRes.status === 'fulfilled') {
        setGoals(goalRes.value.goals.filter((goal) => goal.status === 'active' || goal.status === 'paused'));
      }
      if (workRes.status === 'fulfilled') setWork(workRes.value);
      if (monthEvents.status === 'fulfilled') {
        setEvents(monthEvents.value.filter((event) => event.startTime >= range.start && event.startTime < range.end));
      }
      const failed = [goalRes, workRes, monthEvents].find((result) => result.status === 'rejected');
      if (failed && failed.status === 'rejected') {
        setError(failed.reason instanceof Error ? failed.reason.message : t('now.loadFailed'));
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('now.loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const addGoal = async () => {
    const next = title.trim();
    if (!next) return;
    try {
      await api.createGoal({ title: next });
      setTitle('');
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('now.saveFailed'));
    }
  };

  const markDone = async (goal: Goal) => {
    try {
      await api.updateGoal(goal.id, { status: 'done' });
      await load();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : t('now.updateFailed'));
    }
  };

  return (
    <div className="h-full overflow-auto p-4 space-y-4 text-sm text-desktop-text">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold">{t('now.title')}</h2>
          <p className="text-xs text-desktop-muted mt-1">{t('now.intro')}</p>
        </div>
        <button type="button" onClick={() => void load()} className="rounded-lg border border-white/15 px-3 py-1.5 text-xs">{t('now.refresh')}</button>
      </div>
      {loading && <p className="text-xs text-desktop-muted">{t('now.loading')}</p>}
      {error && <p role="alert" className="text-xs text-amber-300">{error}</p>}

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <h3 className="font-medium">{t('now.goals')}</h3>
        <div className="flex gap-2">
          <input aria-label={t('now.goalPlaceholder')} value={title} onChange={(event) => setTitle(event.target.value)} placeholder={t('now.goalPlaceholder')} className="flex-1 rounded-lg bg-black/20 border border-white/10 px-3 py-2 text-xs outline-none" />
          <button type="button" onClick={() => void addGoal()} className="rounded-lg bg-desktop-highlight/20 px-3 py-2 text-xs text-desktop-highlight">{t('now.saveGoal')}</button>
        </div>
        {goals.length === 0 && <p className="text-xs text-desktop-muted">{t('now.noGoals')}</p>}
        {goals.map((goal) => (
          <div key={goal.id} className="flex items-start justify-between gap-3 border-t border-white/10 pt-2">
            <div>
              <p>{goal.title}{goal.status === 'paused' ? ` · ${t('now.paused')}` : ''}</p>
              {goal.nextStep && <p className="text-xs text-desktop-muted">{t('now.nextStep', { step: goal.nextStep })}</p>}
            </div>
            <button type="button" onClick={() => void markDone(goal)} className="shrink-0 rounded-lg border border-white/15 px-2 py-1 text-xs">{t('now.markDone')}</button>
          </div>
        ))}
      </section>

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <h3 className="font-medium">{t('now.attention')}</h3>
        {!work?.attention.length && <p className="text-xs text-desktop-muted">{t('now.noAttention')}</p>}
        {work?.attention.map((item) => (
          <button key={item.id} type="button" onClick={() => openApp('chat', item.sessionId ? { sessionId: item.sessionId } : undefined)} className="block w-full text-left border-t border-white/10 pt-2">
            <span>{item.title}</span>
            <span className="block text-xs text-desktop-muted">{item.detail}</span>
          </button>
        ))}
      </section>

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <h3 className="font-medium">{t('now.active')}</h3>
        {!work?.active.length && <p className="text-xs text-desktop-muted">{t('now.noActive')}</p>}
        {work?.active.map((item) => (
          <button key={item.id} type="button" onClick={() => openApp(item.scene === 'x_direct' ? 'x' : 'chat', { sessionId: item.sessionId })} className="block w-full text-left border-t border-white/10 pt-2">
            {item.title}
          </button>
        ))}
      </section>

      <section className="rounded-xl border border-white/10 bg-white/[0.02] p-3 space-y-2">
        <div className="flex items-center justify-between">
          <h3 className="font-medium">{t('now.today')}</h3>
          <button type="button" onClick={() => openApp('calendar')} className="text-xs text-desktop-muted">{t('now.openCalendar')}</button>
        </div>
        <p className="text-xs text-desktop-muted">{t('now.localOnly')}</p>
        {events.length === 0 && <p className="text-xs text-desktop-muted">{t('now.noEvents')}</p>}
        {events.map((event) => (
          <p key={event.id} className="border-t border-white/10 pt-2">{event.allDay ? t('now.allDay') : new Date(event.startTime).toLocaleTimeString(i18n.language, { hour: '2-digit', minute: '2-digit' })} · {event.title}</p>
        ))}
      </section>

      <button type="button" onClick={() => openApp('chat')} className="rounded-lg bg-white/5 px-3 py-2 text-xs">{t('now.talk')}</button>
    </div>
  );
}
