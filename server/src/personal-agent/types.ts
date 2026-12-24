/**
 * Personal Agent（主动式个人助理）核心类型定义。
 */

export type OutreachKind =
  | 'follow_up'
  | 'morning_briefing'
  | 'evening_review'
  | 'event_report'
  | 'idle_care'
  | 'initiative';

export type OutreachPriority = 'low' | 'normal' | 'urgent';

export type FollowUpStatus = 'open' | 'reminded' | 'snoozed' | 'done' | 'dismissed';

export type OutreachFeedback = 'helpful' | 'snoozed' | 'muted' | 'dismissed';

export interface QuietHoursConfig {
  enabled: boolean;
  /** 0-23 */
  startHour: number;
  /** 0-23 */
  endHour: number;
}

export interface PersonalAgentScenariosConfig {
  /** 跟进提醒与催办（从聊天提取或手动添加的待办/承诺） */
  followUps: boolean;
  /** 晨间简报 */
  morningBriefing: boolean;
  /** 晨间简报小时（0-23，本地时间） */
  morningHour: number;
  /** 晚间复盘 */
  eveningReview: boolean;
  /** 晚间复盘小时（0-23，本地时间） */
  eveningHour: number;
  /** 事件驱动汇报（重要邮件、后台任务、节点任务完成/异常等） */
  eventReports: boolean;
  /** 闲时主动关怀与建议 */
  idleCare: boolean;
  /** 多少小时无互动后可触发闲时主动关怀 */
  idleHoursThreshold: number;
  /** 听到新情况后判断是否该主动帮用户办事 */
  initiative: boolean;
}

export interface PersonalAgentBudgetConfig {
  /** 每日普通主动触达上限 */
  maxOutreachPerDay: number;
  /** 两次普通主动触达的最小间隔（分钟） */
  minGapMinutes: number;
  quietHours: QuietHoursConfig;
}

export interface PersonalAgentChannelsConfig {
  /** 网页桌面（Chat 主动消息 + 桌面卡片 + 浏览器系统通知） */
  webChat: boolean;
  /** QQ 私聊/群聊（留空 targetId 时自动回退到 qq_config.allowFrom[0]） */
  qq: {
    enabled: boolean;
    targetType: 'private' | 'group';
    targetId: string;
  };
  /** Telegram（留空 chatId 时自动回退到 telegram_config.allowFrom[0]） */
  telegram: {
    enabled: boolean;
    chatId: string;
  };
  /** WhatsApp（留空 target 时自动回退到 whatsapp_config.allowFrom[0]） */
  whatsapp: {
    enabled: boolean;
    target: string;
  };
  /** Email（留空 to 时自动回退到 email_config.user） */
  email: {
    enabled: boolean;
    to: string;
  };
}

export interface PersonalAgentConfig {
  enabled: boolean;
  scenarios: PersonalAgentScenariosConfig;
  budget: PersonalAgentBudgetConfig;
  channels: PersonalAgentChannelsConfig;
  /** 用户长期关注的主题（纳入晨间简报与闲时建议） */
  watchTopics: string[];
  /** 用户静音的话题关键词（命中时不主动打扰） */
  mutedTopics: string[];
}

export interface FollowUpItem {
  id: string;
  title: string;
  context?: string;
  sourceSessionId?: string;
  dueAt?: number | null;
  status: FollowUpStatus;
  priority: OutreachPriority;
  createdAt: number;
  updatedAt: number;
  remindedCount: number;
  lastRemindedAt?: number | null;
  snoozedUntil?: number | null;
}

export interface OutreachRecord {
  id: string;
  kind: OutreachKind;
  priority: OutreachPriority;
  title: string;
  content: string;
  sessionId?: string;
  followUpId?: string;
  channelsDelivered: string[];
  createdAt: number;
  feedback?: OutreachFeedback;
}

export interface WatchSnapshot {
  fingerprint: string;
  checkedAt: number;
}

export interface PersonalAgentState {
  version: 1;
  lastInteractionAt?: number | null;
  lastUserMessage?: string | null;
  lastMorningBriefingDate?: string | null;
  lastEveningReviewDate?: string | null;
  lastIdleCareAt?: number | null;
  lastInitiativeCheckAt?: number | null;
  pendingInitiativeCue?: string | null;
  deliveredOpportunityKeys: string[];
  dedicatedSessionId?: string | null;
  followUps: FollowUpItem[];
  outreachHistory: OutreachRecord[];
  /** 关注主题上次看到的结果。首次只记录，之后只在变化时通知。 */
  watchSnapshots: Record<string, WatchSnapshot>;
}

export interface PersonalEventInput {
  userId: string;
  title: string;
  body: string;
  priority?: OutreachPriority;
  source?: string;
  dedupeKey?: string;
}

export const PERSONAL_AGENT_CONFIG_KEY = 'personal_agent_config_v1';
export const PERSONAL_AGENT_STATE_KEY = 'personal_agent_state_v1';
export const PERSONAL_AGENT_IM_SESSION_KEY = 'im_bot_session_builtin-personal';

export function createDefaultPersonalAgentConfig(): PersonalAgentConfig {
  return {
    enabled: true,
    scenarios: {
      followUps: true,
      morningBriefing: true,
      morningHour: 9,
      eveningReview: true,
      eveningHour: 21,
      eventReports: true,
      idleCare: true,
      idleHoursThreshold: 18,
      initiative: true,
    },
    budget: {
      maxOutreachPerDay: 6,
      minGapMinutes: 60,
      quietHours: {
        enabled: true,
        startHour: 23,
        endHour: 7,
      },
    },
    channels: {
      webChat: true,
      qq: { enabled: true, targetType: 'private', targetId: '' },
      telegram: { enabled: false, chatId: '' },
      whatsapp: { enabled: false, target: '' },
      email: { enabled: false, to: '' },
    },
    watchTopics: [],
    mutedTopics: [],
  };
}

export function createDefaultPersonalAgentState(): PersonalAgentState {
  return {
    version: 1,
    lastInteractionAt: null,
    lastUserMessage: null,
    lastMorningBriefingDate: null,
    lastEveningReviewDate: null,
    lastIdleCareAt: null,
    lastInitiativeCheckAt: null,
    pendingInitiativeCue: null,
    deliveredOpportunityKeys: [],
    dedicatedSessionId: null,
    followUps: [],
    outreachHistory: [],
    watchSnapshots: {},
  };
}
