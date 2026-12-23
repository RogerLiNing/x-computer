import { useCallback, useEffect, useState } from 'react';
import { api } from '@/utils/api';
import { disableClosedPagePush, enableClosedPagePush, pushSupported } from '@/utils/webPush';
import { openNotificationLink } from '@/utils/openNotificationLink';
import {
  Bell,
  Check,
  Clock,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';

type OverviewData = Awaited<ReturnType<typeof api.personalAgentGetState>>;
type PersonalConfig = OverviewData['config'];

const KIND_LABEL: Record<string, string> = {
  follow_up: '跟进提醒',
  morning_briefing: '晨间简报',
  evening_review: '晚间复盘',
  event_report: '动态汇报',
  idle_care: '闲时关怀',
  initiative: '主动帮忙',
};

function Toggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <button
      type="button"
      onClick={() => onChange(!checked)}
      className={`w-9 h-5 rounded-full transition-colors relative shrink-0 ${
        checked ? 'bg-desktop-highlight' : 'bg-white/15'
      }`}
    >
      <span
        className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
          checked ? 'translate-x-4' : 'translate-x-0'
        }`}
      />
    </button>
  );
}

export function PersonalAgentSettingsTab() {
  const [data, setData] = useState<OverviewData | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [triggering, setTriggering] = useState<string | null>(null);
  const [newFollowUp, setNewFollowUp] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  const [browserPerm, setBrowserPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    typeof window !== 'undefined' && 'Notification' in window ? window.Notification.permission : 'unsupported',
  );

  const showToast = (msg: string) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg((prev) => (prev === msg ? null : prev)), 3000);
  };

  const load = useCallback(async () => {
    try {
      const res = await api.personalAgentGetState();
      setData(res);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
    const onOutreach = () => { void load(); };
    window.addEventListener('x:personal-agent-outreach', onOutreach);
    return () => window.removeEventListener('x:personal-agent-outreach', onOutreach);
  }, [load]);

  const patchConfig = async (patch: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await api.personalAgentUpdateConfig(patch);
      setData((prev) => (prev ? { ...prev, config: res.config as PersonalConfig } : prev));
      showToast('配置已保存');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleAddFollowUp = async () => {
    const title = newFollowUp.trim();
    if (!title) return;
    try {
      await api.personalAgentCreateFollowUp({ title });
      setNewFollowUp('');
      await load();
      showToast('已加入跟进清单');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '添加失败');
    }
  };

  const handleTrigger = async (kind: 'morning_briefing' | 'evening_review' | 'follow_up' | 'idle_care' | 'initiative') => {
    setTriggering(kind);
    try {
      const result = await api.personalAgentTrigger(kind);
      await load();
      showToast(result.record ? `已触发「${KIND_LABEL[kind]}」主动触达` : `本轮没有需要发出的「${KIND_LABEL[kind]}」`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '触发失败');
    } finally {
      setTriggering(null);
    }
  };

  const requestBrowserPermission = async () => {
    if (!pushSupported()) {
      if (typeof window === 'undefined' || !('Notification' in window)) return;
      const perm = await window.Notification.requestPermission();
      setBrowserPerm(perm);
      showToast(perm === 'granted' ? '已开启浏览器系统通知' : '未授予浏览器通知权限');
      return;
    }
    try {
      const result = await enableClosedPagePush();
      setBrowserPerm(typeof Notification !== 'undefined' ? Notification.permission : 'unsupported');
      if (result === 'granted') showToast('已允许关掉页面后仍接收主动消息');
      else if (result === 'denied') showToast('未授予通知权限');
      else showToast('当前环境还不能在关掉页面后推送');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '推送订阅失败');
    }
  };

  const stopClosedPagePush = async () => {
    try {
      await disableClosedPagePush();
      showToast('已关闭页面关掉后的推送');
    } catch (err) {
      showToast(err instanceof Error ? err.message : '取消推送失败');
    }
  };

  if (loading || !data) {
    return <div className="p-4 text-xs text-desktop-muted">加载个人助理配置中…</div>;
  }

  const { config, state, stats } = data;
  const openFollowUps = state.followUps.filter((f) => f.status !== 'done' && f.status !== 'dismissed');
  const recentOutreach = [...state.outreachHistory].reverse().slice(0, 12);

  return (
    <div className="space-y-5 text-xs">
      {/* 顶部标题与总开关 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles size={16} className="text-desktop-highlight" />
              <h3 className="text-sm font-semibold text-desktop-text">Personal Agent · 主动找你</h3>
              {saving && <span className="text-[11px] text-desktop-muted">保存中…</span>}
            </div>
            <p className="text-[11px] text-desktop-muted mt-1">
              让 Agent 记住你的承诺与关注点，按需主动发起跟进提醒、晨间简报、晚间复盘、事件汇报、听到新情况后的主动帮忙与闲时建议，并通过桌面与外部渠道触达你。
            </p>
          </div>
          <Toggle checked={config.enabled} onChange={(v) => patchConfig({ enabled: v })} />
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-desktop-muted">
          <span className="px-2 py-0.5 rounded bg-white/5">
            今日已触达：{stats.todayOutreachCount} / {config.budget.maxOutreachPerDay}
          </span>
          <span className="px-2 py-0.5 rounded bg-white/5">待跟进事项：{stats.openFollowUpCount}</span>
          {browserPerm !== 'unsupported' && browserPerm !== 'granted' && (
            <button
              type="button"
              onClick={() => void requestBrowserPermission()}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-desktop-highlight/20 text-desktop-highlight hover:bg-desktop-highlight/30"
            >
              <Bell size={11} />
              开启关掉页面后的通知
            </button>
          )}
          {browserPerm === 'granted' && (
            <button
              type="button"
              onClick={() => void stopClosedPagePush()}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-desktop-text"
            >
              <Bell size={11} />
              关闭页面关掉后的推送
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            className="ml-auto inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white/5 hover:bg-white/10 text-desktop-text"
          >
            <RefreshCw size={11} />
            刷新
          </button>
        </div>
        {toastMsg && <div className="text-[11px] text-desktop-highlight">{toastMsg}</div>}
      </div>

      {/* 立即体验 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-2.5">
        <div className="font-medium text-desktop-text">立即体验主动触达</div>
        <div className="flex flex-wrap gap-2">
          {(
            [
              ['morning_briefing', '发送晨间简报'],
              ['evening_review', '发送晚间复盘'],
              ['follow_up', '检查待跟进事项'],
              ['idle_care', '发送闲时关怀'],
              ['initiative', '判断并主动帮忙'],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              disabled={triggering !== null}
              onClick={() => void handleTrigger(kind)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-desktop-highlight/15 hover:bg-desktop-highlight/25 text-desktop-highlight disabled:opacity-50"
            >
              <Play size={11} />
              {triggering === kind ? '触发中…' : label}
            </button>
          ))}
        </div>
      </div>

      {/* 主动场景配置 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
        <div className="font-medium text-desktop-text">主动找你的场景</div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-desktop-text">跟进提醒与催办</div>
            <div className="text-[11px] text-desktop-muted">自动从聊天中识别承诺与待办，到点主动问进展</div>
          </div>
          <Toggle
            checked={config.scenarios.followUps}
            onChange={(v) => patchConfig({ scenarios: { followUps: v } })}
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-desktop-text">晨间简报</div>
            <div className="text-[11px] text-desktop-muted">汇总今日日程、待跟进事项和关注主题</div>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={config.scenarios.morningHour}
              onChange={(e) => patchConfig({ scenarios: { morningHour: Number(e.target.value) } })}
              className="bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
              ))}
            </select>
            <Toggle
              checked={config.scenarios.morningBriefing}
              onChange={(v) => patchConfig({ scenarios: { morningBriefing: v } })}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-desktop-text">晚间复盘</div>
            <div className="text-[11px] text-desktop-muted">回顾今日进展并预告明日日程</div>
          </div>
          <div className="flex items-center gap-2">
            <select
              value={config.scenarios.eveningHour}
              onChange={(e) => patchConfig({ scenarios: { eveningHour: Number(e.target.value) } })}
              className="bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            >
              {Array.from({ length: 24 }, (_, h) => (
                <option key={h} value={h}>{`${String(h).padStart(2, '0')}:00`}</option>
              ))}
            </select>
            <Toggle
              checked={config.scenarios.eveningReview}
              onChange={(v) => patchConfig({ scenarios: { eveningReview: v } })}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-desktop-text">事件驱动汇报</div>
            <div className="text-[11px] text-desktop-muted">后台定时任务、节点任务或重要事件完成时立刻主动汇报</div>
          </div>
          <Toggle
            checked={config.scenarios.eventReports}
            onChange={(v) => patchConfig({ scenarios: { eventReports: v } })}
          />
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-desktop-text">闲时主动关怀与建议</div>
            <div className="text-[11px] text-desktop-muted">长时间未互动时结合待办与关注主题轻声打招呼</div>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              min={2}
              max={168}
              value={config.scenarios.idleHoursThreshold}
              onChange={(e) => patchConfig({ scenarios: { idleHoursThreshold: Number(e.target.value) || 18 } })}
              className="w-14 bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text text-right"
            />
            <span className="text-[11px] text-desktop-muted">小时</span>
            <Toggle
              checked={config.scenarios.idleCare}
              onChange={(v) => patchConfig({ scenarios: { idleCare: v } })}
            />
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-desktop-text">听到新情况后主动帮忙</div>
            <div className="text-[11px] text-desktop-muted">你提到新安排或变化后，助理会自己判断要不要先去查清楚，再把结果告诉你</div>
          </div>
          <Toggle
            checked={config.scenarios.initiative ?? true}
            onChange={(v) => patchConfig({ scenarios: { initiative: v } })}
          />
        </div>
      </div>

      {/* 多端触达渠道 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
        <div>
          <div className="font-medium text-desktop-text">多端触达渠道</div>
          <div className="text-[11px] text-desktop-muted mt-0.5">
            外部渠道留空目标 ID 时，会自动使用你在「消息渠道」里配置好的白名单首个账号或发件邮箱。
          </div>
        </div>

        <div className="flex items-center justify-between">
          <span className="text-desktop-text">网页桌面（Chat 专属会话 + 弹窗卡片 + 浏览器通知）</span>
          <Toggle
            checked={config.channels.webChat}
            onChange={(v) => patchConfig({ channels: { webChat: v } })}
          />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          <div className="rounded-lg border border-white/10 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-desktop-text font-medium">QQ 私聊/群</span>
              <Toggle
                checked={config.channels.qq.enabled}
                onChange={(v) => patchConfig({ channels: { qq: { ...config.channels.qq, enabled: v } } })}
              />
            </div>
            <input
              type="text"
              placeholder="QQ号/OpenID（留空自动取白名单首位）"
              defaultValue={config.channels.qq.targetId}
              onBlur={(e) => {
                if (e.target.value.trim() !== config.channels.qq.targetId) {
                  void patchConfig({ channels: { qq: { ...config.channels.qq, targetId: e.target.value.trim() } } });
                }
              }}
              className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            />
          </div>

          <div className="rounded-lg border border-white/10 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-desktop-text font-medium">Telegram</span>
              <Toggle
                checked={config.channels.telegram.enabled}
                onChange={(v) => patchConfig({ channels: { telegram: { ...config.channels.telegram, enabled: v } } })}
              />
            </div>
            <input
              type="text"
              placeholder="Chat ID（留空自动取白名单首位）"
              defaultValue={config.channels.telegram.chatId}
              onBlur={(e) => {
                if (e.target.value.trim() !== config.channels.telegram.chatId) {
                  void patchConfig({ channels: { telegram: { ...config.channels.telegram, chatId: e.target.value.trim() } } });
                }
              }}
              className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            />
          </div>

          <div className="rounded-lg border border-white/10 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-desktop-text font-medium">WhatsApp</span>
              <Toggle
                checked={config.channels.whatsapp.enabled}
                onChange={(v) => patchConfig({ channels: { whatsapp: { ...config.channels.whatsapp, enabled: v } } })}
              />
            </div>
            <input
              type="text"
              placeholder="号码/JID（留空自动取白名单首位）"
              defaultValue={config.channels.whatsapp.target}
              onBlur={(e) => {
                if (e.target.value.trim() !== config.channels.whatsapp.target) {
                  void patchConfig({ channels: { whatsapp: { ...config.channels.whatsapp, target: e.target.value.trim() } } });
                }
              }}
              className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            />
          </div>

          <div className="rounded-lg border border-white/10 p-2.5 space-y-1.5">
            <div className="flex items-center justify-between">
              <span className="text-desktop-text font-medium">Email 邮件</span>
              <Toggle
                checked={config.channels.email.enabled}
                onChange={(v) => patchConfig({ channels: { email: { ...config.channels.email, enabled: v } } })}
              />
            </div>
            <input
              type="email"
              placeholder="收件邮箱（留空自动发往发件人邮箱）"
              defaultValue={config.channels.email.to}
              onBlur={(e) => {
                if (e.target.value.trim() !== config.channels.email.to) {
                  void patchConfig({ channels: { email: { ...config.channels.email, to: e.target.value.trim() } } });
                }
              }}
              className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            />
          </div>
        </div>
      </div>

      {/* 防打扰预算与关注主题 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
        <div className="font-medium text-desktop-text">防打扰与关注主题</div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          <label className="space-y-1">
            <span className="text-[11px] text-desktop-muted">每日主动上限</span>
            <input
              type="number"
              min={1}
              max={30}
              value={config.budget.maxOutreachPerDay}
              onChange={(e) => patchConfig({ budget: { maxOutreachPerDay: Number(e.target.value) || 6 } })}
              className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            />
          </label>
          <label className="space-y-1">
            <span className="text-[11px] text-desktop-muted">最小间隔（分钟）</span>
            <input
              type="number"
              min={0}
              max={720}
              value={config.budget.minGapMinutes}
              onChange={(e) => patchConfig({ budget: { minGapMinutes: Number(e.target.value) || 0 } })}
              className="w-full bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
            />
          </label>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-desktop-muted">
              <span>静默时段</span>
              <Toggle
                checked={config.budget.quietHours.enabled}
                onChange={(v) => patchConfig({ budget: { quietHours: { enabled: v } } })}
              />
            </div>
            <div className="flex items-center gap-1.5">
              <input
                type="number"
                min={0}
                max={23}
                value={config.budget.quietHours.startHour}
                onChange={(e) => patchConfig({ budget: { quietHours: { startHour: Number(e.target.value) } } })}
                className="w-14 bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
              />
              <span className="text-desktop-muted">~</span>
              <input
                type="number"
                min={0}
                max={23}
                value={config.budget.quietHours.endHour}
                onChange={(e) => patchConfig({ budget: { quietHours: { endHour: Number(e.target.value) } } })}
                className="w-14 bg-black/30 border border-white/10 rounded px-2 py-1 text-[11px] text-desktop-text"
              />
              <span className="text-[11px] text-desktop-muted">点</span>
            </div>
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="text-[11px] text-desktop-muted">长期关注主题（纳入晨间简报与闲时建议）</div>
          <div className="flex gap-2">
            <input
              type="text"
              value={newTopic}
              onChange={(e) => setNewTopic(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && newTopic.trim()) {
                  void patchConfig({ watchTopics: [...config.watchTopics, newTopic.trim()] });
                  setNewTopic('');
                }
              }}
              placeholder="如：AI Agent、竞品动态、项目交付进度"
              className="flex-1 bg-black/30 border border-white/10 rounded px-2.5 py-1.5 text-[11px] text-desktop-text"
            />
            <button
              type="button"
              onClick={() => {
                if (!newTopic.trim()) return;
                void patchConfig({ watchTopics: [...config.watchTopics, newTopic.trim()] });
                setNewTopic('');
              }}
              className="px-3 py-1.5 rounded bg-white/10 hover:bg-white/15 text-desktop-text"
            >
              添加
            </button>
          </div>
          {config.watchTopics.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-1">
              {config.watchTopics.map((topic) => (
                <span key={topic} className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-desktop-highlight/15 text-desktop-highlight text-[11px]">
                  {topic}
                  <button
                    type="button"
                    onClick={() => void patchConfig({ watchTopics: config.watchTopics.filter((t) => t !== topic) })}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
            </div>
          )}
        </div>

        {config.mutedTopics.length > 0 && (
          <div className="space-y-1">
            <div className="text-[11px] text-desktop-muted">已静音关键词（点击移除）</div>
            <div className="flex flex-wrap gap-1.5">
              {config.mutedTopics.map((topic) => (
                <button
                  key={topic}
                  type="button"
                  onClick={() => void patchConfig({ mutedTopics: config.mutedTopics.filter((t) => t !== topic) })}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white/10 text-desktop-muted hover:text-desktop-text text-[11px]"
                >
                  {topic}
                  <X size={10} />
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* 跟进清单 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-3">
        <div className="font-medium text-desktop-text">跟进清单（自动抽取 + 手动录入）</div>
        <div className="flex gap-2">
          <input
            type="text"
            value={newFollowUp}
            onChange={(e) => setNewFollowUp(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleAddFollowUp();
            }}
            placeholder="输入需要 Agent 帮我跟进的事，如：把方案发给张总…"
            className="flex-1 bg-black/30 border border-white/10 rounded px-2.5 py-1.5 text-[11px] text-desktop-text"
          />
          <button
            type="button"
            onClick={() => void handleAddFollowUp()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-desktop-highlight/20 hover:bg-desktop-highlight/30 text-desktop-highlight"
          >
            <Plus size={12} />
            添加
          </button>
        </div>

        {openFollowUps.length === 0 ? (
          <div className="text-[11px] text-desktop-muted py-2">暂无待跟进事项。日常聊天里提到「记得提醒我…」「明天要…」时也会自动记录。</div>
        ) : (
          <div className="space-y-1.5">
            {openFollowUps.map((item) => (
              <div key={item.id} className="flex items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <div className="text-desktop-text truncate">{item.title}</div>
                  <div className="text-[10px] text-desktop-muted flex items-center gap-2 mt-0.5">
                    <span>状态：{item.status === 'snoozed' ? '已延后' : item.status === 'reminded' ? `已提醒 ${item.remindedCount} 次` : '待跟进'}</span>
                    {item.dueAt && <span>计划：{new Date(item.dueAt).toLocaleString()}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    title="标记完成"
                    onClick={() => void api.personalAgentUpdateFollowUp(item.id, { status: 'done' }).then(load)}
                    className="p-1 rounded hover:bg-green-500/20 text-green-400"
                  >
                    <Check size={13} />
                  </button>
                  <button
                    type="button"
                    title="延后 2 小时"
                    onClick={() => void api.personalAgentUpdateFollowUp(item.id, { snoozeMinutes: 120 }).then(load)}
                    className="p-1 rounded hover:bg-white/10 text-desktop-muted"
                  >
                    <Clock size={13} />
                  </button>
                  <button
                    type="button"
                    title="删除"
                    onClick={() => void api.personalAgentDeleteFollowUp(item.id).then(load)}
                    className="p-1 rounded hover:bg-red-500/20 text-red-400"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 最近主动触达记录 */}
      <div className="rounded-xl border border-white/10 bg-white/[0.02] p-4 space-y-2.5">
        <div className="font-medium text-desktop-text">最近主动找你的记录</div>
        {recentOutreach.length === 0 ? (
          <div className="text-[11px] text-desktop-muted py-1">还没有主动触达记录，可以点击上方「立即体验主动触达」测试一下。</div>
        ) : (
          <div className="space-y-2">
            {recentOutreach.map((rec) => (
              <div key={rec.id} className="rounded-lg border border-white/10 bg-black/20 p-2.5 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-desktop-highlight/15 text-desktop-highlight shrink-0">
                      {KIND_LABEL[rec.kind] ?? rec.kind}
                    </span>
                    <span className="text-desktop-text font-medium truncate">{rec.title}</span>
                  </div>
                  <span className="text-[10px] text-desktop-muted shrink-0">
                    {new Date(rec.createdAt).toLocaleString()}
                  </span>
                </div>
                <div className="text-[11px] text-desktop-muted line-clamp-2 whitespace-pre-wrap">{rec.content}</div>
                <div className="flex items-center justify-between pt-1">
                  <span className="text-[10px] text-desktop-muted">
                    已触达渠道：{rec.channelsDelivered.length > 0 ? rec.channelsDelivered.join(', ') : '无'}
                  </span>
                  {rec.sessionId && (
                    <button
                      type="button"
                      onClick={() => openNotificationLink(`app:chat-session:${rec.sessionId}`)}
                      className="inline-flex items-center gap-1 text-[11px] text-desktop-highlight hover:underline"
                    >
                      <MessageSquare size={11} />
                      打开对话
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
