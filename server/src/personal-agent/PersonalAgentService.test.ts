import { describe, expect, it, vi } from 'vitest';
import { PersonalAgentService } from './PersonalAgentService.js';
import { canOutreachNow, extractHeuristicFollowUps, isInQuietHours } from './policy.js';
import { createDefaultPersonalAgentConfig, createDefaultPersonalAgentState } from './types.js';
import type { AppDatabase, CalendarEventRow, ChatMessageRow, ChatSessionRow, NotificationRow } from '../db/database.js';

function createFakeDb() {
  const configs = new Map<string, string>();
  const sessions = new Map<string, ChatSessionRow>();
  const messages: ChatMessageRow[] = [];
  const notifications: NotificationRow[] = [];
  const calendarEvents: CalendarEventRow[] = [];

  const keyOf = (u: string, k: string) => `${u}::${k}`;

  const db = {
    async getConfig(userId: string, key: string) {
      return configs.get(keyOf(userId, key));
    },
    async setConfig(userId: string, key: string, value: string) {
      configs.set(keyOf(userId, key), value);
    },
    async getUserIdsWithConfigKey(key: string) {
      const users: string[] = [];
      for (const k of configs.keys()) {
        const [u, cfgKey] = k.split('::');
        if (cfgKey === key) users.push(u);
      }
      return users;
    },
    async createSession(userId: string, title?: string, scene?: string | null): Promise<ChatSessionRow> {
      const row: ChatSessionRow = {
        id: `sess-${sessions.size + 1}`,
        user_id: userId,
        title: title ?? null,
        scene: scene ?? null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        is_archived: 0,
      };
      sessions.set(row.id, row);
      return row;
    },
    async getSession(sessionId: string) {
      return sessions.get(sessionId);
    },
    async addMessage(sessionId: string, role: string, content: string): Promise<ChatMessageRow> {
      const row: ChatMessageRow = {
        id: `msg-${messages.length + 1}`,
        session_id: sessionId,
        role,
        content,
        tool_calls_json: null,
        images_json: null,
        attached_files_json: null,
        reactions: null,
        bookmarked: 0,
        created_at: new Date().toISOString(),
      };
      messages.push(row);
      return row;
    },
    async createNotification(params: { userId: string; type: string; title: string; body?: string; link?: string }): Promise<NotificationRow> {
      const row: NotificationRow = {
        id: `notice-${notifications.length + 1}`,
        user_id: params.userId,
        type: params.type,
        title: params.title,
        body: params.body ?? null,
        link: params.link ?? null,
        read: 0,
        created_at: Date.now(),
        expires_at: null,
      };
      notifications.push(row);
      return row;
    },
    async listCalendarEvents(userId: string): Promise<CalendarEventRow[]> {
      return calendarEvents.filter((e) => e.user_id === userId);
    },
  } as unknown as AppDatabase;

  return { db, configs, sessions, messages, notifications, calendarEvents };
}

describe('Personal Agent policy', () => {
  it('respects overnight quiet hours for normal priority but allows urgent', () => {
    const cfg = createDefaultPersonalAgentConfig();
    const state = createDefaultPersonalAgentState();
    const lateNight = new Date(2026, 10, 10, 23, 30, 0).getTime();
    const morning = new Date(2026, 10, 10, 9, 30, 0).getTime();

    expect(isInQuietHours(lateNight, cfg.budget.quietHours)).toBe(true);
    expect(isInQuietHours(morning, cfg.budget.quietHours)).toBe(false);
    expect(canOutreachNow(cfg, state, 'follow_up', 'normal', lateNight)).toEqual({
      allowed: false,
      reason: 'quiet_hours',
    });
    expect(canOutreachNow(cfg, state, 'event_report', 'urgent', lateNight)).toEqual({ allowed: true });
  });

  it('enforces daily budget, min gap, and muted topics', () => {
    const cfg = createDefaultPersonalAgentConfig();
    cfg.budget.maxOutreachPerDay = 2;
    cfg.budget.minGapMinutes = 60;
    cfg.mutedTopics = ['周报'];
    const state = createDefaultPersonalAgentState();
    const t0 = new Date(2026, 10, 10, 10, 0, 0).getTime();

    expect(canOutreachNow(cfg, state, 'follow_up', 'normal', t0, '提交周报').allowed).toBe(false);

    state.outreachHistory.push({
      id: 'po-1',
      kind: 'follow_up',
      priority: 'normal',
      title: 'A',
      content: 'a',
      channelsDelivered: ['web_chat'],
      createdAt: t0 - 15 * 60_000,
    });
    expect(canOutreachNow(cfg, state, 'follow_up', 'normal', t0)).toEqual({
      allowed: false,
      reason: 'min_gap_not_reached',
    });

    state.outreachHistory.push({
      id: 'po-2',
      kind: 'idle_care',
      priority: 'low',
      title: 'B',
      content: 'b',
      channelsDelivered: ['web_chat'],
      createdAt: t0 - 120 * 60_000,
    });
    expect(canOutreachNow(cfg, state, 'follow_up', 'normal', t0 + 90 * 60_000)).toEqual({
      allowed: false,
      reason: 'daily_budget_exceeded',
    });
  });

  it('extracts heuristic follow-ups from natural Chinese/English chat messages', () => {
    const now = new Date(2026, 10, 10, 14, 0, 0).getTime();
    const res1 = extractHeuristicFollowUps('记得提醒我把方案发给张总，挺紧急的', now);
    expect(res1.length).toBeGreaterThan(0);
    expect(res1[0].title).toContain('把方案发给张总');
    expect(res1[0].priority).toBe('urgent');

    const res2 = extractHeuristicFollowUps('明天上午要和设计团队对一下原型图', now);
    expect(res2.length).toBeGreaterThan(0);
    expect(res2[0].title).toContain('和设计团队对一下原型图');
  });
});

describe('PersonalAgentService end-to-end', () => {
  it('observes chat round, extracts follow-up, and reaches out across webChat + QQ + Email when due', async () => {
    const fake = createFakeDb();
    let currentTime = new Date(2026, 10, 10, 10, 0, 0).getTime();
    const sendQQ = vi.fn().mockResolvedValue({ ok: true });
    const sendEmail = vi.fn().mockResolvedValue({ ok: true });
    const broadcast = vi.fn();

    await fake.db.setConfig('u1', 'qq_config', JSON.stringify({ enabled: true, allowFrom: ['10001'] }));
    await fake.db.setConfig('u1', 'email_smtp_config', JSON.stringify({ host: 'smtp.test', port: 465, user: 'me@test.com', pass: 'secret' }));

    const service = new PersonalAgentService({
      db: fake.db,
      now: () => currentTime,
      channelSenders: { sendQQ, sendEmail, broadcast },
    });

    await service.updateConfig('u1', {
      scenarios: { morningBriefing: false, eveningReview: false },
      channels: {
        webChat: true,
        qq: { enabled: true, targetType: 'private', targetId: '' },
        email: { enabled: true, to: '' },
      },
    });

    const extracted = await service.observeChatRound({
      userId: 'u1',
      sessionId: 'orig-sess',
      lastUserMessage: '记得帮我跟进合同盖章进度',
    });
    expect(extracted).toHaveLength(1);

    // 推进 5 小时，超过默认 4 小时 dueAt
    currentTime += 5 * 3600_000;
    const record = await service.tickUser('u1');
    expect(record).not.toBeNull();
    expect(record!.kind).toBe('follow_up');
    expect(record!.channelsDelivered).toEqual(expect.arrayContaining(['web_chat', 'qq', 'email']));
    expect(fake.messages).toHaveLength(1);
    expect(fake.notifications).toHaveLength(1);
    expect(sendQQ).toHaveBeenCalledTimes(1);
    expect(sendEmail).toHaveBeenCalledTimes(1);
    expect(broadcast).toHaveBeenCalledWith('u1', expect.objectContaining({ type: 'personal_agent_outreach' }));
  });

  it('delivers morning briefing once per day including calendar events & watch topics', async () => {
    const fake = createFakeDb();
    const currentTime = new Date(2026, 10, 10, 9, 15, 0).getTime();
    fake.calendarEvents.push({
      id: 'ev-1',
      user_id: 'u1',
      title: '产品评审会',
      description: null,
      start_time: new Date(2026, 10, 10, 10, 30, 0).getTime(),
      end_time: null,
      all_day: 0,
      color: '#3b82f6',
      created_at: '',
      updated_at: '',
    });

    const service = new PersonalAgentService({
      db: fake.db,
      now: () => currentTime,
      channelSenders: { broadcast: vi.fn() },
    });
    await service.updateConfig('u1', { watchTopics: ['AI Agent', '前端架构'] });

    const first = await service.tickUser('u1');
    expect(first?.kind).toBe('morning_briefing');
    expect(first?.content).toContain('产品评审会');
    expect(first?.content).toContain('AI Agent');

    // 同一天再次巡检不会重复发送晨间简报
    const second = await service.tickUser('u1');
    expect(second).toBeNull();
  });

  it('supports snoozing and muting via feedback', async () => {
    const fake = createFakeDb();
    const currentTime = new Date(2026, 10, 10, 14, 0, 0).getTime();
    const service = new PersonalAgentService({
      db: fake.db,
      now: () => currentTime,
      channelSenders: { broadcast: vi.fn() },
    });

    const fu = await service.createFollowUp('u1', { title: '整理季度复盘' });
    const record = await service.triggerNow('u1', 'follow_up');
    expect(record?.followUpId).toBe(fu.id);

    const fb = await service.recordFeedback('u1', record!.id, 'snoozed', { snoozeMinutes: 90 });
    expect(fb.ok).toBe(true);
    const state = await service.getState('u1');
    expect(state.followUps[0].status).toBe('snoozed');
    expect(state.followUps[0].snoozedUntil).toBe(currentTime + 90 * 60_000);

    await service.recordFeedback('u1', record!.id, 'muted', { muteKeyword: '季度复盘' });
    const cfg = await service.getConfig('u1');
    expect(cfg.mutedTopics).toContain('季度复盘');
  });
});
