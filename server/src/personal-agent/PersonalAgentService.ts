/**
 * PersonalAgentService：主动式个人助理引擎。
 *
 * 主动找用户的场景：
 * 1. 跟进提醒与催办（follow_up）：自动从聊天抽取或手动录入的承诺/待办，到点主动问进展
 * 2. 定时简报（morning_briefing / evening_review）：结合日历、待办与关注主题主动推送晨间计划与晚间复盘
 * 3. 事件驱动汇报（event_report）：后台任务、节点任务、重要邮件/信号触发后立即主动汇报
 * 4. 闲时主动关怀与建议（idle_care）：长时间无互动时结合待办与关注主题轻声打招呼并给出可执行建议
 * 5. 主动办事（initiative）：听到新情况后判断用户没开口但值得帮忙的事，先调研再主动告知
 */

import { v4 as uuid } from 'uuid';
import type { TaskLLMConfig } from '../../../shared/src/index.js';
import type { AppDatabase, CalendarEventRow } from '../db/database.js';
import { callLLM } from '../chat/chatService.js';
import { serverLogger } from '../observability/ServerLogger.js';
import { OutreachDispatcher, type ChannelSenders } from './outreachDispatcher.js';
import {
  WATCH_CHECK_INTERVAL_MS,
  briefingHasSubstance,
  canOutreachNow,
  countTodayOutreach,
  extractHeuristicFollowUps,
  isFollowUpDue,
  localDateKey,
  mergePersonalAgentConfig,
  watchFingerprint,
} from './policy.js';
import {
  hasInitiativeContext,
  isSubstantiveInitiativeCue,
  opportunityKeysFor,
  parseInitiativeDecision,
  rememberOpportunity,
  shouldRunInitiative,
  type InitiativeDecision,
  type InitiativeJudgeInput,
} from './initiative.js';
import {
  createDefaultPersonalAgentConfig,
  createDefaultPersonalAgentState,
  PERSONAL_AGENT_CONFIG_KEY,
  PERSONAL_AGENT_IM_SESSION_KEY,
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
  readUserMemory?: (userId: string) => Promise<string>;
  searchWeb?: (userId: string, query: string) => Promise<{ notes: string; error?: string } | string>;
  appendUserDaily?: (userId: string, content: string) => Promise<void>;
  judgeInitiative?: (userId: string, input: InitiativeJudgeInput) => Promise<InitiativeDecision | null>;
  workInitiative?: (
    userId: string,
    decision: InitiativeDecision,
    context: string,
    searchNotes: string,
  ) => Promise<string | null>;
}

export class PersonalAgentService {
  private readonly db: AppDatabase;
  private readonly getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>;
  private readonly now: () => number;
  private readonly tickIntervalMs: number;
  private readonly dispatcher: OutreachDispatcher;
  private readonly readUserMemory?: (userId: string) => Promise<string>;
  private readonly searchWeb?: PersonalAgentServiceOptions['searchWeb'];
  private readonly appendUserDaily?: (userId: string, content: string) => Promise<void>;
  private readonly judgeInitiativeHook?: PersonalAgentServiceOptions['judgeInitiative'];
  private readonly workInitiativeHook?: PersonalAgentServiceOptions['workInitiative'];
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly busyUsers = new Set<string>();
  private readonly recentEventDedupe = new Map<string, number>();

  constructor(options: PersonalAgentServiceOptions) {
    this.db = options.db;
    this.getLLMConfig = options.getLLMConfig;
    this.now = options.now ?? Date.now;
    this.tickIntervalMs = options.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS;
    this.dispatcher = new OutreachDispatcher(options.db, options.channelSenders);
    this.readUserMemory = options.readUserMemory;
    this.searchWeb = options.searchWeb;
    this.appendUserDaily = options.appendUserDaily;
    this.judgeInitiativeHook = options.judgeInitiative;
    this.workInitiativeHook = options.workInitiative;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tickAllUsers();
    }, this.tickIntervalMs);
    this.timer.unref?.();
    void this.tickAllUsers();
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

  /** Persist default config so the inspector can find this user before the first chat. */
  private async ensureRegistered(userId: string): Promise<void> {
    if (!userId || userId === 'anonymous') return;
    const existing = await this.db.getConfig(userId, PERSONAL_AGENT_CONFIG_KEY);
    if (!existing) {
      await this.db.setConfig(userId, PERSONAL_AGENT_CONFIG_KEY, JSON.stringify(createDefaultPersonalAgentConfig()));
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
        lastUserMessage: typeof parsed.lastUserMessage === 'string' ? parsed.lastUserMessage : def.lastUserMessage,
        lastInitiativeCheckAt:
          typeof parsed.lastInitiativeCheckAt === 'number' && Number.isFinite(parsed.lastInitiativeCheckAt)
            ? parsed.lastInitiativeCheckAt
            : def.lastInitiativeCheckAt,
        pendingInitiativeCue: typeof parsed.pendingInitiativeCue === 'string' ? parsed.pendingInitiativeCue : def.pendingInitiativeCue,
        deliveredOpportunityKeys: Array.isArray(parsed.deliveredOpportunityKeys)
          ? parsed.deliveredOpportunityKeys.filter((key): key is string => typeof key === 'string')
          : [],
        followUps: Array.isArray(parsed.followUps) ? parsed.followUps : [],
        outreachHistory: Array.isArray(parsed.outreachHistory) ? parsed.outreachHistory : [],
        watchSnapshots: sanitizeWatchSnapshots(parsed.watchSnapshots),
      };
    } catch {
      return def;
    }
  }

  private async saveState(userId: string, state: PersonalAgentState): Promise<void> {
    const latest = await this.getState(userId);
    if ((latest.lastInteractionAt ?? 0) > (state.lastInteractionAt ?? 0)) {
      state.lastInteractionAt = latest.lastInteractionAt;
      state.lastUserMessage = latest.lastUserMessage;
    }
    if (!state.dedicatedSessionId && latest.dedicatedSessionId) {
      state.dedicatedSessionId = latest.dedicatedSessionId;
    }
    if ((latest.lastInitiativeCheckAt ?? 0) > (state.lastInitiativeCheckAt ?? 0)) {
      state.lastInitiativeCheckAt = latest.lastInitiativeCheckAt;
    }
    if ((latest.lastInteractionAt ?? 0) > (state.lastInteractionAt ?? 0) && latest.pendingInitiativeCue) {
      state.pendingInitiativeCue = latest.pendingInitiativeCue;
    }
    if ((latest.lastIdleCareAt ?? 0) > (state.lastIdleCareAt ?? 0)) {
      state.lastIdleCareAt = latest.lastIdleCareAt;
    }
    state.deliveredOpportunityKeys = rememberOpportunity(
      latest.deliveredOpportunityKeys,
      state.deliveredOpportunityKeys,
    );
    const historyById = new Map(latest.outreachHistory.map((record) => [record.id, record]));
    for (const record of state.outreachHistory) historyById.set(record.id, record);
    state.outreachHistory = Array.from(historyById.values()).sort((a, b) => a.createdAt - b.createdAt);
    state.followUps = state.followUps.slice(-MAX_FOLLOW_UPS);
    state.outreachHistory = state.outreachHistory.slice(-MAX_OUTREACH_HISTORY);
    state.watchSnapshots = mergeWatchSnapshots(latest.watchSnapshots, state.watchSnapshots);
    await this.db.setConfig(userId, PERSONAL_AGENT_STATE_KEY, JSON.stringify(state));
  }

  async getOverview(userId: string) {
    await this.ensureRegistered(userId);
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
    if (payload.lastUserMessage?.trim()) {
      state.lastUserMessage = payload.lastUserMessage.trim().slice(0, 500);
      if (config.enabled && config.scenarios.initiative && isSubstantiveInitiativeCue(payload.lastUserMessage)) {
        state.pendingInitiativeCue = state.lastUserMessage;
      }
    }
    if (payload.sessionId && !state.dedicatedSessionId) {
      const imSessionId = await this.db.getConfig(userId, PERSONAL_AGENT_IM_SESSION_KEY);
      if (imSessionId && payload.sessionId === imSessionId) {
        state.dedicatedSessionId = payload.sessionId;
      }
    }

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
    if (state.pendingInitiativeCue) {
      await this.considerInitiative(userId);
    }
    return added;
  }

  /** 对话带来新情况后，判断要不要主动帮用户办事。 */
  async considerInitiative(userId: string): Promise<OutreachRecord | null> {
    if (!userId || userId === 'anonymous' || this.busyUsers.has(userId)) return null;
    this.busyUsers.add(userId);
    try {
      const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
      if (!config.enabled || !config.scenarios.initiative || !state.pendingInitiativeCue) return null;
      return await this.runInitiative(userId, config, state, false);
    } catch (err) {
      serverLogger.warn('personal-agent', '主动办事判断异常', `userId=${userId} err=${err instanceof Error ? err.message : String(err)}`);
      return null;
    } finally {
      this.busyUsers.delete(userId);
    }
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
      const [cfgUsers, stateUsers, imUsers] = await Promise.all([
        this.db.getUserIdsWithConfigKey(PERSONAL_AGENT_CONFIG_KEY),
        this.db.getUserIdsWithConfigKey(PERSONAL_AGENT_STATE_KEY),
        this.db.getUserIdsWithConfigKey(PERSONAL_AGENT_IM_SESSION_KEY),
      ]);
      userIds = Array.from(new Set([...cfgUsers, ...stateUsers, ...imUsers])).filter((id) => id && id !== 'anonymous');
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
      await this.ensureRegistered(userId);
      const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
      if (!config.enabled) return null;
      const now = this.now();
      const hour = new Date(now).getHours();
      const today = localDateKey(now);
      const morningEndHour = config.scenarios.eveningReview && config.scenarios.eveningHour > config.scenarios.morningHour
        ? config.scenarios.eveningHour
        : 24;

      // 1. 晨间简报：当天错过 3 小时窗口后，晚间复盘开始前仍补发一次
      if (
        config.scenarios.morningBriefing &&
        state.lastMorningBriefingDate !== today &&
        hour >= config.scenarios.morningHour &&
        hour < morningEndHour
      ) {
        const decision = canOutreachNow(config, state, 'morning_briefing', 'normal', now);
        if (decision.allowed) {
          const briefing = await this.runMorningBriefing(userId, config, state, false);
          if (briefing) return briefing;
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
          const review = await this.runEveningReview(userId, config, state, false);
          if (review) return review;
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

      // 4. 若刚才对话留下了待判断的新情况，等当前可以触达时再处理
      if (config.scenarios.initiative && state.pendingInitiativeCue) {
        const initiative = await this.runInitiative(userId, config, state, false);
        if (initiative) return initiative;
      }

      // 5. 关注主题：先看，只有结果变了才说话
      if (config.scenarios.eventReports && config.watchTopics.length > 0 && this.searchWeb) {
        const watch = await this.runWatchChecks(userId, config, state);
        if (watch) return watch;
      }

      // 6. 闲时主动关怀与建议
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
    if (!userId || userId === 'anonymous' || this.busyUsers.has(userId)) return null;
    this.busyUsers.add(userId);
    try {
      return await this.triggerNowUnlocked(userId, kind);
    } finally {
      this.busyUsers.delete(userId);
    }
  }

  private async triggerNowUnlocked(userId: string, kind: Exclude<OutreachKind, 'event_report'>): Promise<OutreachRecord | null> {
    const [config, state] = await Promise.all([this.getConfig(userId), this.getState(userId)]);
    if (kind === 'morning_briefing') {
      return (await this.runMorningBriefing(userId, config, state, true))!;
    }
    if (kind === 'evening_review') {
      return (await this.runEveningReview(userId, config, state, true))!;
    }
    if (kind === 'idle_care') {
      return this.runIdleCare(userId, config, state, true);
    }
    if (kind === 'initiative') {
      return this.runInitiative(userId, config, state, true);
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
  ): Promise<OutreachRecord | null> {
    const now = this.now();
    const events = await this.getDayCalendarEvents(userId, now);
    const openFollowUps = state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed');
    if (
      !force &&
      !briefingHasSubstance({
        eventCount: events.length,
        openFollowUpCount: openFollowUps.length,
        watchTopicCount: config.watchTopics.length,
        lastUserMessage: state.lastUserMessage,
      })
    ) {
      state.lastMorningBriefingDate = localDateKey(now);
      await this.saveState(userId, state);
      return null;
    }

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
    if (state.lastUserMessage) {
      lines.push('', `**最近你提到**：${state.lastUserMessage}`);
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
  ): Promise<OutreachRecord | null> {
    const now = this.now();
    const today = localDateKey(now);
    const tomorrowEvents = await this.getDayCalendarEvents(userId, now + 24 * 3600_000);
    const doneToday = state.followUps.filter((f) => f.status === 'done' && localDateKey(f.updatedAt) === today);
    const stillOpen = state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed');
    if (!force && doneToday.length === 0 && stillOpen.length === 0 && tomorrowEvents.length === 0) {
      state.lastEveningReviewDate = today;
      await this.saveState(userId, state);
      return null;
    }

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

  private async buildInitiativeContext(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
  ): Promise<string> {
    const memory = this.readUserMemory ? await this.readUserMemory(userId).catch(() => '') : '';
    const open = state.followUps
      .filter((item) => item.status === 'open' || item.status === 'reminded' || item.status === 'snoozed')
      .map((item) => item.title)
      .slice(0, 8);
    return [
      `最近用户说：${state.lastUserMessage?.trim() || '无'}`,
      `关注主题：${config.watchTopics.join('、') || '无'}`,
      `待跟进：${open.join('；') || '无'}`,
      `已主动办过：${state.deliveredOpportunityKeys.join('、') || '无'}`,
      `记忆摘录：${memory.trim().slice(-2500) || '无'}`,
    ].join('\n');
  }

  private async defaultJudgeInitiative(userId: string, input: InitiativeJudgeInput): Promise<InitiativeDecision | null> {
    if (!this.getLLMConfig) return null;
    try {
      const llm = await this.getLLMConfig(userId);
      if (!llm?.providerId || !llm?.modelId) return null;
      const reply = await callLLM({
        messages: [
          {
            role: 'system',
            content:
              '你是个人助理的判断器，只做决定，不写给用户看的长文。根据用户近况判断：现在是否值得主动帮他做一件他没有开口的事。只输出 JSON：{"shouldAct":boolean,"confidence":0到1,"opportunityKey":"稳定短键","title":"短标题","reason":"依据","searchQuery":"若需查资料则给出搜索词，否则空字符串"}。只有用户没想到、但对其有实际帮助的事才 shouldAct=true，例如换城市工作后的人才补贴、证件或安顿事项。没有新线索、只是寒暄、或已经办过的机会，必须 shouldAct=false。',
          },
          {
            role: 'user',
            content: `${input.context}\n已办机会：${input.deliveredOpportunityKeys.join('、') || '无'}`,
          },
        ],
        providerId: llm.providerId,
        modelId: llm.modelId,
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
      });
      return parseInitiativeDecision(reply ?? '');
    } catch {
      return null;
    }
  }

  private async defaultWorkInitiative(
    userId: string,
    decision: InitiativeDecision,
    context: string,
    searchNotes: string,
  ): Promise<string | null> {
    const fallback = [
      `我根据你最近的情况，先帮你看了「${decision.title}」。`,
      decision.reason,
      searchNotes ? `查到的要点：\n${searchNotes}` : '',
      '如果你要，我可以继续帮你核对条件和准备材料。',
    ]
      .filter(Boolean)
      .join('\n\n');

    if (!this.getLLMConfig) return fallback;
    try {
      const llm = await this.getLLMConfig(userId);
      if (!llm?.providerId || !llm?.modelId) return fallback;
      const reply = await callLLM({
        messages: [
          {
            role: 'system',
            content:
              '你是用户的个人助理。用户没有开口，但你已经判断值得主动帮忙，并且完成了调研。用简洁中文告诉用户：你发现了什么、为什么和他有关、他接下来可以做什么。有搜索结果时只依据这些结果，不要编造补贴金额或截止日期。控制在 220 字以内。',
          },
          {
            role: 'user',
            content: `机会：${decision.title}\n判断依据：${decision.reason}\n用户近况：\n${context}\n调研结果：\n${searchNotes || '这次没有可用的公开搜索结果，请只根据已知近况给出谨慎建议，并标明需要再核对。'}`,
          },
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

  private async runInitiative(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
    force: boolean,
  ): Promise<OutreachRecord | null> {
    const now = this.now();
    const memory = this.readUserMemory ? await this.readUserMemory(userId).catch(() => '') : '';
    if (!force && !hasInitiativeContext([state.lastUserMessage, memory])) {
      return null;
    }

    const outreachGate = canOutreachNow(config, state, 'initiative', 'normal', now);
    if (!force && !outreachGate.allowed) return null;

    const context = await this.buildInitiativeContext(userId, config, state);
    const judge = this.judgeInitiativeHook ?? ((uid, input) => this.defaultJudgeInitiative(uid, input));
    const decision = await judge(userId, {
      context,
      deliveredOpportunityKeys: state.deliveredOpportunityKeys,
    });

    state.lastInitiativeCheckAt = now;
    if (!decision) {
      await this.saveState(userId, state);
      serverLogger.info('personal-agent', '主动办事判断未得到有效结果', `userId=${userId}`);
      return null;
    }

    state.pendingInitiativeCue = null;
    await this.saveState(userId, state);

    if (!shouldRunInitiative(decision, state.deliveredOpportunityKeys)) {
      return null;
    }

    const muteGate = canOutreachNow(
      config,
      state,
      'initiative',
      'normal',
      now,
      `${decision.title} ${decision.reason} ${decision.searchQuery}`,
    );
    if (!force && !muteGate.allowed) return null;

    let searchNotes = '';
    if (decision.searchQuery && this.searchWeb) {
      try {
        const searched = await this.searchWeb(userId, decision.searchQuery);
        if (typeof searched === 'string') {
          searchNotes = searched;
        } else {
          if (searched.error) {
            serverLogger.warn('personal-agent', '主动办事搜索失败', `userId=${userId} err=${searched.error}`);
            return null;
          }
          searchNotes = searched.notes;
        }
      } catch (err) {
        serverLogger.warn('personal-agent', '主动办事搜索失败', `userId=${userId} err=${err instanceof Error ? err.message : String(err)}`);
        return null;
      }
      if (!searchNotes.trim()) {
        serverLogger.info('personal-agent', '主动办事没有可用搜索结果', `userId=${userId} query=${decision.searchQuery}`);
        return null;
      }
    }

    const worker = this.workInitiativeHook ?? ((uid, next, ctx, notes) => this.defaultWorkInitiative(uid, next, ctx, notes));
    const content = (await worker(userId, decision, context, searchNotes))?.trim();
    if (!content) return null;

    state.deliveredOpportunityKeys = rememberOpportunity(state.deliveredOpportunityKeys, opportunityKeysFor(decision));
    if (this.appendUserDaily) {
      await this.appendUserDaily(userId, `[主动办事] ${decision.title}: ${content.slice(0, 300)}`).catch(() => undefined);
    }

    return this.executeOutreach(
      userId,
      config,
      state,
      {
        kind: 'initiative',
        priority: 'normal',
        title: decision.title,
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
  ): Promise<OutreachRecord | null> {
    const now = this.now();
    const open = state.followUps.filter((f) => f.status === 'open' || f.status === 'reminded');
    const hints: string[] = [];
    if (open.length > 0) hints.push(`手头还有「${open[0].title}」等 ${open.length} 件事待跟进`);
    if (config.watchTopics.length > 0) hints.push(`可以帮你刷一下「${config.watchTopics[0]}」的最新动态`);

    const fallback =
      hints.length > 0
        ? `有一阵子没聊啦，顺手帮你看了下：${hints.join('；')}。有需要我提前处理或调研的，随时叫我。`
        : '有一阵子没聊啦，最近进展顺利吗？如果有想调研的话题、要整理的文档或待办，直接丢给我就好。';

    if (!force && hints.length === 0) return null;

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

  private async runWatchChecks(
    userId: string,
    config: PersonalAgentConfig,
    state: PersonalAgentState,
  ): Promise<OutreachRecord | null> {
    if (!this.searchWeb) return null;
    const now = this.now();
    const topics = config.watchTopics.slice(0, 5);
    let changed: { topic: string; notes: string } | null = null;

    for (const topic of topics) {
      const previous = state.watchSnapshots[topic];
      if (previous && now - previous.checkedAt < WATCH_CHECK_INTERVAL_MS) continue;
      let notes = '';
      try {
        const searched = await this.searchWeb(userId, topic);
        notes = typeof searched === 'string' ? searched : searched.error ? '' : searched.notes;
      } catch (err) {
        serverLogger.warn('personal-agent', '关注主题检索失败', err instanceof Error ? err.message : String(err));
        state.watchSnapshots[topic] = {
          fingerprint: previous?.fingerprint ?? '',
          checkedAt: now,
        };
        continue;
      }
      const fingerprint = watchFingerprint(notes);
      if (!fingerprint) {
        state.watchSnapshots[topic] = { fingerprint: previous?.fingerprint ?? '', checkedAt: now };
        continue;
      }
      if (!previous?.fingerprint) {
        state.watchSnapshots[topic] = { fingerprint, checkedAt: now };
        continue;
      }
      if (previous.fingerprint === fingerprint) {
        state.watchSnapshots[topic] = { fingerprint, checkedAt: now };
        continue;
      }
      const decision = canOutreachNow(config, state, 'event_report', 'normal', now, `${topic} ${notes}`);
      if (!decision.allowed) {
        state.watchSnapshots[topic] = { fingerprint: previous.fingerprint, checkedAt: now };
        continue;
      }
      state.watchSnapshots[topic] = { fingerprint, checkedAt: now };
      changed = { topic, notes };
      break;
    }

    await this.saveState(userId, state);
    if (!changed) return null;
    return this.executeOutreach(userId, config, state, {
      kind: 'event_report',
      priority: 'normal',
      title: `关注有更新：${changed.topic}`.slice(0, 100),
      content: `你让我盯着的「${changed.topic}」有了新结果：\n\n${changed.notes}`.slice(0, 2000),
    });
  }
}

function sanitizeWatchSnapshots(raw: unknown): PersonalAgentState['watchSnapshots'] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next: PersonalAgentState['watchSnapshots'] = {};
  for (const [topic, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!topic || !value || typeof value !== 'object') continue;
    const snapshot = value as { fingerprint?: unknown; checkedAt?: unknown };
    if (typeof snapshot.fingerprint !== 'string' || typeof snapshot.checkedAt !== 'number') continue;
    next[topic] = { fingerprint: snapshot.fingerprint, checkedAt: snapshot.checkedAt };
  }
  return next;
}

function mergeWatchSnapshots(
  latest: PersonalAgentState['watchSnapshots'] | undefined,
  incoming: PersonalAgentState['watchSnapshots'] | undefined,
): PersonalAgentState['watchSnapshots'] {
  const merged = { ...(latest ?? {}) };
  for (const [topic, snapshot] of Object.entries(incoming ?? {})) {
    const current = merged[topic];
    if (!current || snapshot.checkedAt >= current.checkedAt) merged[topic] = snapshot;
  }
  return merged;
}
