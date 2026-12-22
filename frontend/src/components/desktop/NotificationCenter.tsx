import { useConnectionStore } from '@/store/connectionStore';
import { useDesktopStore } from '@/store/desktopStore';
import { api } from '@/utils/api';
import { openNotificationLink } from '@/utils/openNotificationLink';
import { X, AlertTriangle, Info, AlertCircle, ShieldCheck, Sparkles, MessageSquare, Clock, VolumeX } from 'lucide-react';

const OUTREACH_KIND_LABEL: Record<string, string> = {
  follow_up: '跟进提醒',
  morning_briefing: '晨间简报',
  evening_review: '晚间复盘',
  event_report: '动态汇报',
  idle_care: '个人助理',
  initiative: '主动帮忙',
};

export function NotificationCenter() {
  const {
    notifications,
    markNotificationRead,
    personalOutreachToasts,
    dismissPersonalOutreach,
  } = useConnectionStore();
  const openApp = useDesktopStore((s) => s.openApp);
  const list = Array.isArray(notifications) ? notifications : [];
  const recent = list.filter((n) => !n.read).slice(0, 5);
  const outreachList = Array.isArray(personalOutreachToasts) ? personalOutreachToasts.slice(0, 3) : [];

  if (recent.length === 0 && outreachList.length === 0) return null;

  const icons = {
    info: <Info size={14} className="text-blue-400" />,
    warning: <AlertTriangle size={14} className="text-yellow-400" />,
    error: <AlertCircle size={14} className="text-red-400" />,
    approval: <ShieldCheck size={14} className="text-purple-400" />,
  };

  return (
    <div className="absolute top-4 right-4 w-80 flex flex-col gap-2 z-[9999]">
      {outreachList.map((item) => (
        <div
          key={item.id}
          className="bg-desktop-surface/95 backdrop-blur-xl border border-desktop-highlight/30 rounded-xl p-3 animate-slide-up shadow-xl"
        >
          <div className="flex items-start gap-2">
            <div className="mt-0.5 shrink-0 w-6 h-6 rounded-lg bg-desktop-highlight/15 flex items-center justify-center">
              <Sparkles size={13} className="text-desktop-highlight" />
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="text-[10px] px-1.5 py-0.5 rounded bg-desktop-highlight/15 text-desktop-highlight font-medium">
                  {OUTREACH_KIND_LABEL[item.kind] ?? '个人助理'}
                </span>
                {item.priority === 'urgent' && (
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-500/20 text-red-300">紧急</span>
                )}
              </div>
              <div className="text-xs font-medium text-desktop-text mt-1 truncate">{item.title}</div>
              <div className="text-[11px] text-desktop-muted mt-0.5 line-clamp-3 whitespace-pre-wrap">
                {item.content}
              </div>
              <div className="flex items-center gap-1.5 mt-2.5 flex-wrap">
                {item.groupId && (
                  <button
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-amber-500/25 hover:bg-amber-500/35 text-amber-200 transition-colors"
                    onClick={() => {
                      openApp('im-group-chat', {
                        groupId: item.groupId,
                        windowTitle: `👥 ${item.groupTitle || '项目群聊'}`,
                      });
                      dismissPersonalOutreach(item.id);
                    }}
                  >
                    <MessageSquare size={11} />
                    进群拍板
                  </button>
                )}
                {item.sessionId && !item.groupId && (
                  <button
                    className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] font-medium bg-desktop-highlight/20 hover:bg-desktop-highlight/30 text-desktop-highlight transition-colors"
                    onClick={() => {
                      openNotificationLink(`app:chat-session:${item.sessionId}`);
                      api.personalAgentFeedback(item.id, 'helpful').catch(() => {});
                      dismissPersonalOutreach(item.id);
                    }}
                  >
                    <MessageSquare size={11} />
                    去聊一聊
                  </button>
                )}
                <button
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-white/5 hover:bg-white/10 text-desktop-muted hover:text-desktop-text transition-colors"
                  onClick={() => {
                    api.personalAgentFeedback(item.id, 'snoozed', { snoozeMinutes: 120 }).catch(() => {});
                    dismissPersonalOutreach(item.id);
                  }}
                >
                  <Clock size={11} />
                  2h后提醒
                </button>
                <button
                  className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-white/5 hover:bg-white/10 text-desktop-muted hover:text-desktop-text transition-colors"
                  title="不再提醒此类话题"
                  onClick={() => {
                    api.personalAgentFeedback(item.id, 'muted', { muteKeyword: item.title.slice(0, 20) }).catch(() => {});
                    dismissPersonalOutreach(item.id);
                  }}
                >
                  <VolumeX size={11} />
                  静音
                </button>
              </div>
            </div>
            <button
              className="shrink-0 w-5 h-5 rounded flex items-center justify-center hover:bg-white/10"
              onClick={() => dismissPersonalOutreach(item.id)}
            >
              <X size={12} className="text-desktop-muted" />
            </button>
          </div>
        </div>
      ))}

      {recent.map((n) => (
        <div
          key={n.id}
          className="bg-desktop-surface/95 backdrop-blur-lg border border-white/10 rounded-xl p-3 animate-slide-up shadow-lg"
        >
          <div className="flex items-start gap-2">
            <div className="mt-0.5">{icons[n.type]}</div>
            <div className="flex-1 min-w-0">
              <div className="text-xs font-medium text-desktop-text">{n.title}</div>
              <div className="text-[11px] text-desktop-muted mt-0.5 line-clamp-2">{n.message}</div>
            </div>
            <button
              className="shrink-0 w-5 h-5 rounded flex items-center justify-center hover:bg-white/10"
              onClick={() => markNotificationRead(n.id)}
            >
              <X size={12} className="text-desktop-muted" />
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
