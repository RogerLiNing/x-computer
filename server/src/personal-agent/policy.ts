/**
 * Personal Agent 防打扰策略、时间判断与轻量承诺/待办抽取。
 */

import type {
  FollowUpItem,
  OutreachKind,
  OutreachPriority,
  OutreachRecord,
  PersonalAgentConfig,
  PersonalAgentState,
  QuietHoursConfig,
} from './types.js';
import { createDefaultPersonalAgentConfig } from './types.js';

export const WATCH_CHECK_INTERVAL_MS = 8 * 3600_000;

export function watchFingerprint(notes: string): string {
  return notes
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 12)
    .join('\n')
    .slice(0, 800);
}

export function briefingHasSubstance(input: {
  eventCount: number;
  openFollowUpCount: number;
  watchTopicCount: number;
  lastUserMessage?: string | null;
}): boolean {
  if (input.eventCount > 0 || input.openFollowUpCount > 0 || input.watchTopicCount > 0) return true;
  return (input.lastUserMessage ?? '').trim().length >= 8;
}

export function localDateKey(ts: number): string {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function isInQuietHours(now: number, quiet: QuietHoursConfig): boolean {
  if (!quiet.enabled) return false;
  const hour = new Date(now).getHours();
  const start = clampHour(quiet.startHour);
  const end = clampHour(quiet.endHour);
  if (start === end) return false;
  if (start > end) {
    // 跨午夜，例如 23 -> 7
    return hour >= start || hour < end;
  }
  return hour >= start && hour < end;
}

export function clampHour(h: number): number {
  if (!Number.isFinite(h)) return 0;
  return Math.max(0, Math.min(23, Math.floor(h)));
}

export function countTodayOutreach(history: OutreachRecord[], now: number): number {
  const today = localDateKey(now);
  return history.filter((r) => localDateKey(r.createdAt) === today).length;
}

export function matchesMutedTopic(text: string | undefined, mutedTopics: string[]): string | null {
  if (!text || !mutedTopics.length) return null;
  const lower = text.toLowerCase();
  for (const topic of mutedTopics) {
    const clean = topic.trim().toLowerCase();
    if (clean && lower.includes(clean)) return topic;
  }
  return null;
}

export interface OutreachDecision {
  allowed: boolean;
  reason?: string;
}

export function canOutreachNow(
  config: PersonalAgentConfig,
  state: PersonalAgentState,
  kind: OutreachKind,
  priority: OutreachPriority,
  now: number,
  topicText?: string,
  options?: { force?: boolean },
): OutreachDecision {
  if (options?.force) return { allowed: true };
  if (!config.enabled) return { allowed: false, reason: 'disabled' };

  const muted = matchesMutedTopic(topicText, config.mutedTopics);
  if (muted && priority !== 'urgent') {
    return { allowed: false, reason: `muted_topic:${muted}` };
  }

  if (priority !== 'urgent' && isInQuietHours(now, config.budget.quietHours)) {
    return { allowed: false, reason: 'quiet_hours' };
  }

  const todayCount = countTodayOutreach(state.outreachHistory, now);
  const dailyLimit = Math.max(1, config.budget.maxOutreachPerDay);
  const effectiveLimit = priority === 'urgent' ? dailyLimit + 2 : dailyLimit;
  if (todayCount >= effectiveLimit) {
    return { allowed: false, reason: 'daily_budget_exceeded' };
  }

  const isScheduledBriefing = kind === 'morning_briefing' || kind === 'evening_review';
  if (priority !== 'urgent' && !isScheduledBriefing && state.outreachHistory.length > 0) {
    const latest = state.outreachHistory.reduce((max, r) => Math.max(max, r.createdAt), 0);
    const gapMs = Math.max(0, config.budget.minGapMinutes) * 60_000;
    if (gapMs > 0 && now - latest < gapMs) {
      return { allowed: false, reason: 'min_gap_not_reached' };
    }
  }

  return { allowed: true };
}

export function mergePersonalAgentConfig(
  base: PersonalAgentConfig,
  patch: Partial<PersonalAgentConfig> | Record<string, unknown>,
): PersonalAgentConfig {
  const def = createDefaultPersonalAgentConfig();
  const src = (patch ?? {}) as Record<string, unknown>;
  const scenariosPatch = (src.scenarios ?? {}) as Partial<PersonalAgentConfig['scenarios']>;
  const budgetPatch = (src.budget ?? {}) as Partial<PersonalAgentConfig['budget']>;
  const quietPatch = (budgetPatch.quietHours ?? {}) as Partial<QuietHoursConfig>;
  const channelsPatch = (src.channels ?? {}) as Partial<PersonalAgentConfig['channels']>;

  const sanitizeList = (v: unknown, fallback: string[]): string[] => {
    if (!Array.isArray(v)) return fallback;
    return Array.from(
      new Set(
        v
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.trim())
          .filter(Boolean),
      ),
    ).slice(0, 50);
  };

  return {
    enabled: typeof src.enabled === 'boolean' ? src.enabled : base.enabled ?? def.enabled,
    scenarios: {
      followUps: typeof scenariosPatch.followUps === 'boolean' ? scenariosPatch.followUps : base.scenarios.followUps,
      morningBriefing:
        typeof scenariosPatch.morningBriefing === 'boolean'
          ? scenariosPatch.morningBriefing
          : base.scenarios.morningBriefing,
      morningHour:
        typeof scenariosPatch.morningHour === 'number'
          ? clampHour(scenariosPatch.morningHour)
          : base.scenarios.morningHour,
      eveningReview:
        typeof scenariosPatch.eveningReview === 'boolean'
          ? scenariosPatch.eveningReview
          : base.scenarios.eveningReview,
      eveningHour:
        typeof scenariosPatch.eveningHour === 'number'
          ? clampHour(scenariosPatch.eveningHour)
          : base.scenarios.eveningHour,
      eventReports:
        typeof scenariosPatch.eventReports === 'boolean'
          ? scenariosPatch.eventReports
          : base.scenarios.eventReports,
      idleCare: typeof scenariosPatch.idleCare === 'boolean' ? scenariosPatch.idleCare : base.scenarios.idleCare,
      idleHoursThreshold:
        typeof scenariosPatch.idleHoursThreshold === 'number' && Number.isFinite(scenariosPatch.idleHoursThreshold)
          ? Math.max(2, Math.min(168, Math.round(scenariosPatch.idleHoursThreshold)))
          : base.scenarios.idleHoursThreshold,
      initiative: typeof scenariosPatch.initiative === 'boolean' ? scenariosPatch.initiative : base.scenarios.initiative,
    },
    budget: {
      maxOutreachPerDay:
        typeof budgetPatch.maxOutreachPerDay === 'number' && Number.isFinite(budgetPatch.maxOutreachPerDay)
          ? Math.max(1, Math.min(30, Math.round(budgetPatch.maxOutreachPerDay)))
          : base.budget.maxOutreachPerDay,
      minGapMinutes:
        typeof budgetPatch.minGapMinutes === 'number' && Number.isFinite(budgetPatch.minGapMinutes)
          ? Math.max(0, Math.min(720, Math.round(budgetPatch.minGapMinutes)))
          : base.budget.minGapMinutes,
      quietHours: {
        enabled:
          typeof quietPatch.enabled === 'boolean' ? quietPatch.enabled : base.budget.quietHours.enabled,
        startHour:
          typeof quietPatch.startHour === 'number'
            ? clampHour(quietPatch.startHour)
            : base.budget.quietHours.startHour,
        endHour:
          typeof quietPatch.endHour === 'number'
            ? clampHour(quietPatch.endHour)
            : base.budget.quietHours.endHour,
      },
    },
    channels: {
      webChat: typeof channelsPatch.webChat === 'boolean' ? channelsPatch.webChat : base.channels.webChat,
      qq: {
        enabled: typeof channelsPatch.qq?.enabled === 'boolean' ? channelsPatch.qq.enabled : base.channels.qq.enabled,
        targetType: channelsPatch.qq?.targetType === 'group' ? 'group' : base.channels.qq.targetType,
        targetId: typeof channelsPatch.qq?.targetId === 'string' ? channelsPatch.qq.targetId.trim() : base.channels.qq.targetId,
      },
      telegram: {
        enabled:
          typeof channelsPatch.telegram?.enabled === 'boolean'
            ? channelsPatch.telegram.enabled
            : base.channels.telegram.enabled,
        chatId:
          typeof channelsPatch.telegram?.chatId === 'string'
            ? channelsPatch.telegram.chatId.trim()
            : base.channels.telegram.chatId,
      },
      whatsapp: {
        enabled:
          typeof channelsPatch.whatsapp?.enabled === 'boolean'
            ? channelsPatch.whatsapp.enabled
            : base.channels.whatsapp.enabled,
        target:
          typeof channelsPatch.whatsapp?.target === 'string'
            ? channelsPatch.whatsapp.target.trim()
            : base.channels.whatsapp.target,
      },
      email: {
        enabled:
          typeof channelsPatch.email?.enabled === 'boolean'
            ? channelsPatch.email.enabled
            : base.channels.email.enabled,
        to: typeof channelsPatch.email?.to === 'string' ? channelsPatch.email.to.trim() : base.channels.email.to,
      },
    },
    watchTopics: sanitizeList(src.watchTopics, base.watchTopics),
    mutedTopics: sanitizeList(src.mutedTopics, base.mutedTopics),
  };
}

export interface ExtractedFollowUpCandidate {
  title: string;
  dueAt: number | null;
  priority: OutreachPriority;
}

/**
 * 零成本启发式承诺/跟进抽取：从用户自然语言中识别明确的待办与跟进意图。
 */
export function extractHeuristicFollowUps(
  userMessage: string,
  now: number,
): ExtractedFollowUpCandidate[] {
  const text = userMessage.trim();
  if (!text || text.length < 4 || text.length > 2000) return [];

  // 忽略纯问句或闲聊
  const patterns: Array<{ regex: RegExp; defaultHours: number; priority: OutreachPriority }> = [
    { regex: /(?:记得|别忘了|帮我跟进|提醒我|待办[:：]?)\s*(.{3,80})/i, defaultHours: 4, priority: 'normal' },
    { regex: /(?:明天|明早|明天上午|明天下午)(?:要|得|需要|记得|计划)?\s*(.{3,80})/i, defaultHours: 20, priority: 'normal' },
    { regex: /(?:今晚|今天晚上|今天下午|今天之内|今天之前)(?:要|得|需要|记得|得把)?\s*(.{3,80})/i, defaultHours: 3, priority: 'normal' },
    { regex: /(?:下周|回头|过几天)(?:要|得|需要|记得|跟进)\s*(.{3,80})/i, defaultHours: 72, priority: 'low' },
    { regex: /(?:remind me to|follow up on|don't forget to|todo[:：]?)\s*(.{3,100})/i, defaultHours: 4, priority: 'normal' },
  ];

  const results: ExtractedFollowUpCandidate[] = [];
  const seen = new Set<string>();

  for (const { regex, defaultHours, priority } of patterns) {
    const match = regex.exec(text);
    if (!match?.[1]) continue;
    const rawTitle = match[1]
      .split(/[。！？!?\n；;]/)[0]
      .replace(/^[，,、\s]+|[，,、\s]+$/g, '')
      .trim();
    if (rawTitle.length < 3) continue;
    const key = rawTitle.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    let dueAt = now + defaultHours * 3600_000;
    if (/明天|明早/.test(text)) {
      const tomorrow = new Date(now + 24 * 3600_000);
      tomorrow.setHours(/下午/.test(text) ? 14 : 9, 30, 0, 0);
      dueAt = tomorrow.getTime();
    } else if (/今晚|今天晚上/.test(text)) {
      const tonight = new Date(now);
      tonight.setHours(20, 0, 0, 0);
      dueAt = tonight.getTime() > now ? tonight.getTime() : now + 2 * 3600_000;
    }

    const isUrgent = /紧急|务必|千万|deadline|截止|urgent|asap/i.test(text);
    results.push({
      title: rawTitle.slice(0, 80),
      dueAt,
      priority: isUrgent ? 'urgent' : priority,
    });
    if (results.length >= 2) break;
  }

  return results;
}

export function isFollowUpDue(item: FollowUpItem, now: number): boolean {
  if (item.status === 'done' || item.status === 'dismissed') return false;
  if (item.status === 'snoozed') {
    return typeof item.snoozedUntil === 'number' && item.snoozedUntil <= now;
  }
  if (item.status === 'reminded') {
    // 已提醒过但未闭环：超过 24 小时且提醒次数 < 3 可再次温和跟进
    if (item.remindedCount >= 3) return false;
    const last = item.lastRemindedAt ?? item.updatedAt;
    return now - last >= 24 * 3600_000;
  }
  // status === 'open'
  if (typeof item.dueAt === 'number') {
    return item.dueAt <= now;
  }
  // 没有明确 dueAt 的 open 待办：创建超过 12 小时后可主动问一句进展
  return now - item.createdAt >= 12 * 3600_000;
}
