/**
 * PersonalAgentService：主动式个人助理引擎。
 *
 * 四大主动找用户场景：
 * 1. 跟进提醒与催办（follow_up）：自动从聊天抽取或手动录入的承诺/待办，到点主动问进展
 * 2. 定时简报（morning_briefing / evening_review）：结合日历、待办与关注主题主动推送晨间计划与晚间复盘
 * 3. 事件驱动汇报（event_report）：后台任务、节点任务、重要邮件/信号触发后立即主动汇报
 * 4. 闲时主动关怀与建议（idle_care）：长时间无互动时结合待办与关注主题轻声打招呼并给出可执行建议
 */

import { v4 as uuid } from 'uuid';
import type { TaskLLMConfig } from '../../../shared/src/index.js';
import type { AppDatabase, CalendarEventRow } from '../db/database.js';
import { callLLM } from '../chat/chatService.js';
import { serverLogger } from '../observability/ServerLogger.js';
import { OutreachDispatcher, type ChannelSenders } from './outreachDispatcher.js';
import {
  canOutreachNow,
  countTodayOutreach,
  extractHeuristicFollowUps,
  isFollowUpDue,
  localDateKey,
  mergePersonalAgentConfig,
} from './policy.js';
import {
  createDefaultPersonalAgentConfig,
  createDefaultPersonalAgentState,
  PERSONAL_AGENT_CONFIG_KEY,
  PERSONAL_AGENT_STATE_KEY,
  type FollowUpItem,
  type FollowUpStatus,
  type OutreachFeedback,
  type OutreachKind,
  type OutreachPriority,
  type OutreachRecord,
  type PersonalAgentConfig,
  type PersonalAgentState,
  type PersonalEventInput,
} from './types.js';

const DEFAULT_TICK_INTERVAL_MS = 5 * 60 * 1000; // 每 5 分钟巡检一次
const MAX_FOLLOW_UPS = 100;
const MAX_OUTREACH_HISTORY = 100;

export interface PersonalAgentServiceOptions {
  db: AppDatabase;
  getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>;
  now?: () => number;
  tickIntervalMs?: number;
  channelSenders?: ChannelSenders;
}

export class PersonalAgentService {
  private readonly db: AppDatabase;
  private readonly getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private readonly dispatcher: OutreachDispatcher;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly busyUsers = new Set<string>();
  private readonly recentEventDedupe = new Map<string, number>();

  constructor(options: PersonalAgentServiceOptions) {
    this.db = options.db;
    this.getLLMConfig = options.getLLMConfig;
    this.now = options.now ?? Date.now;
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.dispatcher = new OutreachDispatcher(options.db, options.channelSenders);
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tickAllUsers();
    }, this.tickIntervalMs);
    this.timer.unref?.();
    serverLogger.info('personal-agent', 'Personal Agent 主动巡检已启动', `tickIntervalMs=${this.tickIntervalMs}`);
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
    serverLogger.info('personal-agent', 'Personal Agent 主动巡检已停止');
  }

  // ── 配置与状态读写 ─────────────────────────────────────────────

  async getConfig(userId: string): Promise<PersonalAgentConfig> {
    const def = createDefaultPersonalAgentConfig();
    if (!userId || userId === 'anonymous') return def;
    const raw = await this.db.getConfig(userId, PERSONAL_AGENT_CONFIG_KEY);
    if (!raw) return def;
    try {
      return mergePersonalAgentConfig(def, JSON.parse(raw));
    } catch {
      return def;
    }
  }

  async updateConfig(
    userId: string,
    patch: Partial<PersonalAgentConfig> | Record<string, unknown>,
  ): Promise<PersonalAgentConfig> {
    const current = await this.getConfig(userId);
    const next = mergePersonalAgentConfig(current, patch);
    await this.db.setConfig(userId, PERSONAL_AGENT_CONFIG_KEY, JSON.stringify(next));
    return next;
  }

  async getState(userId: string): Promise<PersonalAgentState> {
    const def = createDefaultPersonalAgentState();
    if (!userId || userId === 'anonymous') return def;
    const raw = await this.db.getConfig(userId, PERSONAL_AGENT_STATE_KEY);
    if (!raw) return def;
    try {
      const parsed = JSON.parse(raw) as Partial<PersonalAgentState>;
      return {
        ...def,
        ...parsed,
        version: 1,
        followUps: Array.isArray(parsed.followUps) ? parsed.followUps : [],
        outreachHistory: Array.isArray(parsed.outreachHistory) ? parsed.outreachHistory : [],
      };
    } catch {
      return def;
    }
  }

  private async saveState(userId: string, state: PersonalAgentState): Promise<void> {
    state.followUps = state.followUps.slice(-MAX_FOLLOW_UPS);
    state.outreachHistory = state.outreachHistory.slice(-MAX_OUTREACH_HISTORY);
    await this.db.setConfig(userId, PERSONAL_AGENT_STATE_KEY, JSON.stringify(state));
  }

  async getOverview(userId: string) {
    const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
    const now = this.now();
    return {
      config,
      state,
      stats: {
        todayOutreachCount: countTodayOutreach(state.outreachHistory, now),
        openFollowUpCount: state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed').length,
        running: this.timer !== null,
      },
    };
  }

  // ── 跟进事项管理 ───────────────────────────────────────────────

  async createFollowUp(
    userId: string,
    input: {
      title: string;
      context?: string;
      dueAt?: number | null;
      priority?: OutreachPriority;
      sourceSessionId?: string;
    },
  ): Promise<FollowUpItem> {
    const title = input.title.trim().slice(0, 120);
    if (!title) throw new Error('跟进事项标题不能为空');
    // 确保用户已有配置记录，以便巡检器发现
    const existingCfg = await this.db.getConfig(userId, PERSONAL_AGENT_CONFIG_KEY);
    if (!existingCfg) {
      await this.db.setConfig(userId, PERSONAL_AGENT_CONFIG_KEY, JSON.stringify(createDefaultPersonalAgentConfig()));
    }
    const state = await this.getState(userId);
    const now = this.now();
    const item: FollowUpItem = {
      id: `fu-${uuid().slice(0, 12)}`,
      title,
      context: input.context?.trim().slice(0, 500),
      sourceSessionId: input.sourceSessionId,
      dueAt: typeof input.dueAt === 'number' && Number.isFinite(input.dueAt) ? input.dueAt : null,
      status: 'open',
      priority: input.priority ?? 'normal',
      createdAt: now,
      updatedAt: now,
      remindedCount: 0,
      lastRemindedAt: null,
      snoozedUntil: null,
    };
    state.followUps.push(item);
    await this.saveState(userId, state);
    return item;
  }

  async updateFollowUp(
    userId: string,
    followUpId: string,
    patch: {
      status?: FollowUpStatus;
      title?: string;
      dueAt?: number | null;
      snoozeMinutes?: number;
      priority?: OutreachPriority;
    },
  ): Promise<FollowUpItem | null> {
    const state = await this.getState(userId);
    const item = state.followUps.find((f) => f.id === followUpId);
    if (!item) return null;
    const now = this.now();
    if (typeof patch.title === 'string' && patch.title.trim()) {
      item.title = patch.title.trim().slice(0, 120);
    }
    if (patch.dueAt !== undefined) {
      item.dueAt = patch.dueAt;
    }
    if (patch.priority) {
      item.priority = patch.priority;
    }
    if (typeof patch.snoozeMinutes === 'number' && patch.snoozeMinutes > 0) {
      item.status = 'snoozed';
      item.snoozedUntil = now + patch.snoozeMinutes * 60_000;
    } else if (patch.status) {
      item.status = patch.status;
      if (patch.status !== 'snoozed') item.snoozedUntil = null;
    }
    item.updatedAt = now;
    await this.saveState(userId, state);
    return item;
  }

  async deleteFollowUp(userId: string, followUpId: string): Promise<boolean> {
    const state = await this.getState(userId);
    const before = state.followUps.length;
    state.followUps = state.followUps.filter((f) => f.id !== followUpId);
    if (state.followUps.length === before) return false;
    await this.saveState(userId, state);
    return true;
  }

  async recordFeedback(
    userId: string,
    outreachId: string,
    feedback: OutreachFeedback,
    options?: { muteKeyword?: string; snoozeMinutes?: number },
  ): Promise<{ ok: boolean; record?: OutreachRecord }> {
    const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
    const record = state.outreachHistory.find((r) => r.id === outreachId);
    if (!record) return { ok: false };
    const now = this.now();
    record.feedback = feedback;

    if (feedback === 'snoozed' && record.followUpId) {
      const fu = state.followUps.find((f) => f.id === record.followUpId);
      if (fu) {
        fu.status = 'snoozed';
        fu.snoozedUntil = now + (options?.snoozeMinutes ?? 120) * 60_000;
        fu.updatedAt = now;
      }
    } else if (feedback === 'dismissed' && record.followUpId) {
      const fu = state.followUps.find((f) => f.id === record.followUpId);
      if (fu) {
        fu.status = 'dismissed';
        fu.updatedAt = now;
      }
    } else if (feedback === 'muted') {
      const keyword = (options?.muteKeyword || record.title).trim().slice(0, 40);
      if (keyword && !config.mutedTopics.includes(keyword)) {
        config.mutedTopics = [...config.mutedTopics, keyword].slice(0, 50);
        await this.db.setConfig(userId, PERSONAL_AGENT_CONFIG_KEY, JSON.stringify(config));
      }
    }

    await this.saveState(userId, state);
    return { ok: true, record };
  }

  // ── 观察对话，自动提取跟进事项 ──────────────────────────────────

  async observeChatRound(payload: {
    userId?: string;
    sessionId?: string;
    lastUserMessage?: string;
    assistantReply?: string;
  }): Promise<FollowUpItem[]> {
    const userId = payload.userId;
    if (!userId || userId === 'anonymous') return [];
    const now = this.now();

    // 首次互动自动激活默认配置，让巡检器能覆盖该用户
    const existingCfg = await this.db.getConfig(userId, PERSONAL_AGENT_CONFIG_KEY);
    if (!existingCfg) {
      await this.db.setConfig(userId, PERSONAL_AGENT_CONFIG_KEY, JSON.stringify(createDefaultPersonalAgentConfig()));
    }

    const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
    state.lastInteractionAt = now;

    const added: FollowUpItem[] = [];
    if (config.enabled && config.scenarios.followUps && payload.lastUserMessage) {
      const candidates = extractHeuristicFollowUps(payload.lastUserMessage, now);
      const existingTitles = new Set(
        state.followUps
          .filter((f) => f.status !== 'done' && f.status !== 'dismissed')
          .map((f) => f.title.toLowerCase()),
      );
      for (const c of candidates) {
        if (existingTitles.has(c.title.toLowerCase())) continue;
        existingTitles.add(c.title.toLowerCase());
        const item: FollowUpItem = {
          id: `fu-${uuid().slice(0, 12)}`,
          title: c.title,
          context: payload.lastUserMessage.slice(0, 300),
          sourceSessionId: payload.sessionId,
          dueAt: c.dueAt,
          status: 'open',
          priority: c.priority,
          createdAt: now,
          updatedAt: now,
          remindedCount: 0,
          lastRemindedAt: null,
          snoozedUntil: null,
        };
        state.followUps.push(item);
        added.push(item);
      }
    }

    await this.saveState(userId, state);
    if (added.length > 0) {
      serverLogger.info('personal-agent', '从对话自动记录跟进事项', `userId=${userId} count=${added.length}`);
    }
    return added;
  }

  // ── 实时事件驱动汇报 ───────────────────────────────────────────

  async notifyEvent(input: PersonalEventInput): Promise<OutreachRecord | null> {
    const { userId, title, body, priority = 'normal', dedupeKey } = input;
    if (!userId || userId === 'anonymous') return null;
    const now = this.now();

    if (dedupeKey) {
      const fullKey = `${userId}:${dedupeKey}`;
      const prev = this.recentEventDedupe.get(fullKey);
      if (prev && now - prev < 15 * 60_000) return null;
      this.recentEventDedupe.set(fullKey, now);
      if (this.recentEventDedupe.size > 500) {
        for (const [k, ts] of this.recentEventDedupe) {
          if (now - ts > 60 * 60_000) this.recentEventDedupe.delete(k);
        }
      }
    }

    const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
    if (!config.enabled || !config.scenarios.eventReports) return null;

    const decision = canOutreachNow(config, state, 'event_report', priority, now, `${title} ${body}`);
    if (!decision.allowed) return null;

    return this.executeOutreach(userId, config, state, {
      kind: 'event_report',
      priority,
      title: title.slice(0, 100),
      content: body.slice(0, 2000),
    });
  }

  // ── 定时巡检与手动触发 ─────────────────────────────────────────

  async tickAllUsers(): Promise<void> {
    let userIds: string[] = [];
    try {
      const [cfgUsers, stateUsers] = await Promise.all([
        this.db.getUserIdsWithConfigKey(PERSONAL_AGENT_CONFIG_KEY),
        this.db.getUserIdsWithConfigKey(PERSONAL_AGENT_STATE_KEY),
      ]);
      userIds = Array.from(new Set([...cfgUsers, ...stateUsers])).filter((id) => id && id !== 'anonymous');
    } catch (err) {
      serverLogger.warn('personal-agent', '读取巡检用户列表失败', err instanceof Error ? err.message : String(err));
      return;
    }

    for (const userId of userIds) {
      await this.tickUser(userId);
    }
  }

  async tickUser(userId: string): Promise<OutreachRecord | null> {
    if (!userId || userId === 'anonymous' || this.busyUsers.has(userId)) return null;
    this.busyUsers.add(userId);
    try {
      const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
      if (!config.enabled) return null;
      const now = this.now();
      const hour = new Date(now).getHours();
      const today = localDateKey(now);

      // 1. 晨间简报
      if (
        config.scenarios.morningBriefing &&
        state.lastMorningBriefingDate !== today &&
        hour >= config.scenarios.morningHour &&
        hour < Math.min(24, config.scenarios.morningHour + 3)
      ) {
        const decision = canOutreachNow(config, state, 'morning_briefing', 'normal', now);
        if (decision.allowed) {
          return await this.runMorningBriefing(userId, config, state, false);
        }
      }

      // 2. 晚间复盘
      if (
        config.scenarios.eveningReview &&
        state.lastEveningReviewDate !== today &&
        hour >= config.scenarios.eveningHour &&
        hour < Math.min(24, config.scenarios.eveningHour + 3)
      ) {
        const decision = canOutreachNow(config, state, 'evening_review', 'normal', now);
        if (decision.allowed) {
          return await this.runEveningReview(userId, config, state, false);
        }
      }

      // 3. 到期跟进催办
      if (config.scenarios.followUps) {
        const due = state.followUps
          .filter((f) => isFollowUpDue(f, now))
          .sort((a, b) => (a.priority === 'urgent' ? -1 : b.priority === 'urgent' ? 1 : (a.dueAt ?? a.createdAt) - (b.dueAt ?? b.createdAt)));
        if (due.length > 0) {
          const item = due[0];
          const decision = canOutreachNow(config, state, 'follow_up', item.priority, now, item.title);
          if (decision.allowed) {
            return await this.runFollowUpCheck(userId, config, state, item);
          }
        }
      }

      // 4. 闲时主动关怀与建议
      if (config.scenarios.idleCare) {
        const thresholdMs = config.scenarios.idleHoursThreshold * 3600_000;
        const lastInteract = state.lastInteractionAt ?? 0;
        const lastCare = state.lastIdleCareAt ?? 0;
        if (lastInteract > 0 && now - lastInteract >= thresholdMs && now - lastCare >= 24 * 3600_000) {
          const decision = canOutreachNow(config, state, 'idle_care', 'low', now);
          if (decision.allowed) {
            return await this.runIdleCare(userId, config, state, false);
          }
        }
      }

      return null;
    } catch (err) {
      serverLogger.warn('personal-agent', '单用户巡检异常', `userId=${userId} err=${err instanceof Error ? err.message : String(err)}`);
      return null;
    } finally {
      this.busyUsers.delete(userId);
    }
  }

  async triggerNow(userId: string, kind: Exclude<OutreachKind, 'event_report'>): Promise<OutreachRecord | null> {
    const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
    if (kind === 'morning_briefing') {
      return this.runMorningBriefing(userId, config, state, true);
    }
    if (kind === 'evening_review') {
      return this.runEveningReview(userId, config, state, true);
    }
    if (kind === 'idle_care') {
      return this.runIdleCare(userId, config, state, true);
    }
    // follow_up
    const open = state.followUps.find((f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed');
    if (open) {
      return this.runFollowUpCheck(userId, config, state, open, true);
    }
    return this.executeOutreach(userId, config, state, {
      kind: 'follow_up',
      priority: 'normal',
      title: '当前没有待跟进事项',
      content: '我检查了你的跟进清单，目前没有未闭环的待办。如果你有想让我记着提醒或催办的事，直接告诉我即可。',
    });
  }

  // ── 四大场景内容生成 ───────────────────────────────────────────

  private async polishWithLLM(userId: string, systemPrompt: string, userPrompt: string, fallback: string): Promise<string> {
    if (!this.getLLMConfig) return fallback;
    try {
      const llm = await this.getLLMConfig(userId);
      if (!llm?.providerId || !llm?.modelId) return fallback;
      const reply = await callLLM({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        providerId: llm.providerId,
        modelId: llm.modelId,
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
      });
      const text = (reply ?? '').trim();
      return text.length >= 12 ? text : fallback;
    } catch {
      return fallback;
    }
  }

  private async getDayCalendarEvents(userId: string, baseTs: number): Promise<CalendarEventRow[]> {
    const start = new Date(baseTs);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 24 * 3600_000 - 1);
    try {
      return await this.db.listCalendarEvents(userId, { startTime: start.getTime(), endTime: end.getTime() });
    } catch {
      return [];
    }
  }

  private async runFollowUpCheck(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
    item: FollowUpItem,
    force = false,
  ): Promise<OutreachRecord> {
    const now = this.now();
    const fallback = `之前你提到要跟进「${item.title}」，现在进展怎么样了？如果需要我帮你起草回复、整理材料或推迟提醒，直接告诉我。`;
    const content = await this.polishWithLLM(
      userId,
      '你是一位体贴、克制、像老朋友一样的个人助理。用 2~3 句简洁自然的中文主动询问用户这项待办的进展，并提出一个你可以顺手帮忙的小动作。不要客套废话。',
      `待跟进事项：${item.title}\n原始上下文：${item.context || '无'}\n已提醒次数：${item.remindedCount}`,
      fallback,
    );

    item.status = 'reminded';
    item.remindedCount += 1;
    item.lastRemindedAt = now;
    item.snoozedUntil = null;
    item.updatedAt = now;

    return this.executeOutreach(
      userId,
      config,
      state,
      {
        kind: 'follow_up',
        priority: item.priority,
        title: `进展怎么样了：${item.title}`,
        content,
        followUpId: item.id,
      },
      force,
    );
  }

  private async runMorningBriefing(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
    force: boolean,
  ): Promise<OutreachRecord> {
    const now = this.now();
    const events = await this.getDayCalendarEvents(userId, now);
    const openFollowUps = state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed');

    const lines: string[] = [];
    if (events.length > 0) {
      lines.push('**今日日程**');
      for (const ev of events.slice(0, 6)) {
        const timeStr = ev.all_day ? '全天' : new Date(ev.start_time).toTimeString().slice(0, 5);
        lines.push(`- ${timeStr} ${ev.title}`);
      }
    } else {
      lines.push('**今日日程**：暂无安排。');
    }

    if (openFollowUps.length > 0) {
      lines.push('', '**待跟进事项**');
      for (const fu of openFollowUps.slice(0, 6)) {
        lines.push(`- ${fu.title}`);
      }
    } else {
      lines.push('', '**待跟进事项**：清单目前是空的。');
    }

    if (config.watchTopics.length > 0) {
      lines.push('', `**你的关注主题**：${config.watchTopics.join('、')}`);
    }
    lines.push('', '今天最想优先推进哪一件？直接回复我，我马上帮你铺开。');

    const fallback = lines.join('\n');
    const content = await this.polishWithLLM(
      userId,
      '你是用户的专属个人助理。根据用户今日日程、待跟进事项和关注主题，写一份清爽、简短的晨间简报（Markdown 列表，控制在 200 字以内），最后用一句话问用户今天最想先推进哪件事。',
      fallback,
      fallback,
    );

    state.lastMorningBriefingDate = localDateKey(now);
    return this.executeOutreach(
      userId,
      config,
      state,
      {
        kind: 'morning_briefing',
        priority: 'normal',
        title: `${localDateKey(now)} 晨间简报`,
        content,
      },
      force,
    );
  }

  private async runEveningReview(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
    force: boolean,
  ): Promise<OutreachRecord> {
    const now = this.now();
    const today = localDateKey(now);
    const tomorrowEvents = await this.getDayCalendarEvents(userId, now + 24 * 3600_000);
    const doneToday = state.followUps.filter((f) => f.status === 'done' && localDateKey(f.updatedAt) === today);
    const stillOpen = state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed');

    const lines: string[] = [
      `今天已完成 **${doneToday.length}** 项跟进，还有 **${stillOpen.length}** 项待继续。`,
    ];
    if (stillOpen.length > 0) {
      lines.push('', '**尚未闭环**');
      for (const fu of stillOpen.slice(0, 5)) lines.push(`- ${fu.title}`);
    }
    if (tomorrowEvents.length > 0) {
      lines.push('', '**明日日程预告**');
      for (const ev of tomorrowEvents.slice(0, 5)) {
        const timeStr = ev.all_day ? '全天' : new Date(ev.start_time).toTimeString().slice(0, 5);
        lines.push(`- ${timeStr} ${ev.title}`);
      }
    }
    lines.push('', '有没有哪些事需要我顺延到明天，或者现在帮你先准备好？');

    const fallback = lines.join('\n');
    const content = await this.polishWithLLM(
      userId,
      '你是用户的专属个人助理。写一份轻松简短的晚间复盘（180字以内），回顾今日完成与未完事项、预告明日日程，语气温暖不催促。',
      fallback,
      fallback,
    );

    state.lastEveningReviewDate = today;
    return this.executeOutreach(
      userId,
      config,
      state,
      {
        kind: 'evening_review',
        priority: 'normal',
        title: `${today} 晚间复盘`,
        content,
      },
      force,
    );
  }

  private async runIdleCare(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
    force: boolean,
  ): Promise<OutreachRecord> {
    const now = this.now();
    const open = state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded');
    const hints: string[] = [];
    if (open.length > 0) hints.push(`手头还有「${open[0].title}」等 ${open.length} 件事待跟进`);
    if (config.watchTopics.length > 0) hints.push(`可以帮你刷一下「${config.watchTopics[0]}」的最新动态`);

    const fallback =
      hints.length > 0
        ? `有一阵子没聊啦，顺手帮你看了下：${hints.join('；')}。有需要我提前处理或调研的，随时叫我。`
        : '有一阵子没聊啦，最近进展顺利吗？如果有想调研的话题、要整理的文档或待办，直接丢给我就好。';

    const content = await this.polishWithLLM(
      userId,
      '你是用户的专属个人助理。用户有一段时间没来对话了，用 2 句轻松自然的话主动打个招呼，并结合他的待办或关注主题给出 1 个低负担的具体建议。不要显得像客服。',
      `待办：${open.map((x) => x.title).join('；') || '无'}\n关注主题：${config.watchTopics.join('、') || '无'}`,
      fallback,
    );

    state.lastIdleCareAt = now;
    return this.executeOutreach(
      userId,
      config,
      state,
      {
        kind: 'idle_care',
        priority: 'low',
        title: '好久没聊，需要我先帮你处理点什么吗？',
        content,
      },
      force,
    );
  }

  private async executeOutreach(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
    params: {
      kind: OutreachKind;
      priority: OutreachPriority;
      title: string;
      content: string;
      followUpId?: string;
    },
    _force = false,
  ): Promise<OutreachRecord> {
    const now = this.now();
    const outreachId = `po-${uuid().slice(0, 12)}`;
    const dispatched = await this.dispatcher.dispatch({
      outreachId,
      userId,
      kind: params.kind,
      priority: params.priority,
      title: params.title,
      content: params.content,
      followUpId: params.followUpId,
      createdAt: now,
      config,
      state,
    });

    const record: OutreachRecord = {
      id: outreachId,
      kind: params.kind,
      priority: params.priority,
      title: params.title,
      content: params.content,
      sessionId: dispatched.sessionId,
      followUpId: params.followUpId,
      channelsDelivered: dispatched.channelsDelivered,
      createdAt: now,
    };

    state.outreachHistory.push(record);
    await this.saveState(userId, state);

    serverLogger.info(
      'personal-agent',
      '已主动触达用户',
      `userId=${userId} kind=${params.kind} channels=${dispatched.channelsDelivered.join(',') || 'none'}`,
    );
    return record;
  }
}
