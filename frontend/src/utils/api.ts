/**
 * API client for X-Computer backend.
 * All requests go through the Vite proxy at /api → localhost:4000/api
 */

import { getSystemLogStore } from '@/store/systemLogStore';
import { getUserId, getUserIdOrNull } from './userId.js';
import i18n from '../i18n.js';
import type {
  LivingAIConfig,
  LivingAIGoal,
  LivingAIStatus,
  XPackageRecord,
} from '@x-computer/shared';
import type { ToolCallRecord } from '@/components/shared';
import type {
  ActionRiskLevel,
  AnticipationItem,
  AutonomyTier,
  CausalConflict,
  CausalEdge,
  CausalGraphState,
  CausalNode,
  CausalNodeType,
  CausalRelationType,
  CausalTraceResult,
  EvaluateContractDecision,
  EvolutionCategory,
  EvolutionCycleRecord,
  EvolutionPolicy,
  EvolutionProposal,
  EvolutionState,
  ForesightSimulation,
  IntentContract,
  IntentContractsState,
  SynthesizedSkillRecord,
  X2050Overview,
} from '@/types/x2050';

export interface ChatRunArtifact { path: string; name: string; size: number; ownerName?:string }
export type ChatRunStatus = 'running' | 'stopping' | 'completed' | 'paused' | 'interrupted' | 'failed' | 'blocked';
export interface ChatRunSnapshot {
  executionPlan?: Array<{tool:string; title:string; callId?:string}>;
  userQuestion?: { id: string; toolCallId: string; question: string; options: string[]; status: 'pending' | 'answered' | 'cancelled'; answer?: string };
  sendApproval?: { sender?: { accountId: string; label: string }; id: string; toolCallId: string; toolName: string; input: Record<string, string>; hash: string;
    expiresAt: number; status: 'pending' | 'approved' | 'executing' | 'completed' | 'rejected' };
  shellApproval?: {id:string;toolCallId:string;command:string;workdir:string;timeout:number;workspace:string;executionMode:'container'|'host';hash:string;expiresAt:number;status:'pending'|'approved'|'executing'|'completed'|'rejected'};
  waitingForModel?:boolean;
  followup?:{rootRunId:string;sourceRunId:string;sequence:number;eventKey:string};
  followupRunId?:string;
  loadedToolNames?:string[];
  conversationUpdatedAt?:number;
  inputFiles?:Array<{path:string;name:string;size:number;sha256:string;sourcePath:string;relativePath:string}>;
  expert?:{parentRunId:string;agentId:string;agentName:string;depth:number};
  expertRuns?:Array<{id:string;agentName:string;status?:ChatRunSnapshot['status'];returnPending?:boolean}>;
  review?: {status:'pending'|'accepted'|'changes_requested';feedback?:string;delegationId?:string;revisionRunId?:string;delegationPending?:boolean};
  id: string;
  sessionId: string;
  status: ChatRunStatus;
  content: string;
  error?: string;
  artifacts: ChatRunArtifact[];
  toolCalls: ToolCallRecord[];
  updatedAt: number;
  canResume: boolean;
  assistantMessageId?: string;
  userMessageId?: string;
}
export type WorkbenchRun = Pick<ChatRunSnapshot,'id'|'sessionId'|'status'|'review'|'artifacts'|'updatedAt'|'canResume'> & {title:string;scene?:'normal_chat'|'x_direct'};
export interface AssistantWorkbenchData {
 active: WorkbenchRun[]; finished: WorkbenchRun[];
 attention: Array<{id:string;title:string;detail:string;sessionId?:string;source:'run'|'delegation'|'notification';sourceId:string;appId?:'browser';link?:string|null;at:number}>;
 limited:boolean;
}
export interface ChatRunStarted extends Partial<ChatRunSnapshot> { runId: string; sessionId: string; status: ChatRunStatus; serverPersisted: true }
export interface ChatAgentResult {
  toolCalls?: ToolCallRecord[];
  executionPlan?: ChatRunSnapshot['executionPlan'];
  content: string;
  loadedToolNames?: string[];
  runId?: string;
  status?: ChatRunStatus;
  artifacts?: ChatRunArtifact[];
  serverPersisted?: boolean;
}

/** MCP 服务器配置（与后端、Cursor mcp.json 兼容） */
export interface McpServerConfig {
  id: string;
  /** HTTP 传输：JSON-RPC 端点 URL；支持 ${VAR} 从 env 或环境变量替换 */
  url?: string;
  /** Stdio 传输：启动命令，如 npx */
  command?: string;
  /** Stdio 传输：命令参数，如 ["bing-cn-mcp"] */
  args?: string[];
  name?: string;
  /** HTTP 传输：请求头（如 API Key）；值支持 ${VAR} 替换 */
  headers?: Record<string, string>;
  /** 环境变量（Cursor 兼容）：URL/headers 中 ${VAR} 的替换来源，可填 API Key 等 */
  env?: Record<string, string>;
}

/** MCP 工具列表项（tools/list 返回，含参数 schema） */
export interface McpToolSchema {
  name: string;
  description: string;
  inputSchema?: {
    type?: string;
    properties?: Record<string, { type?: string; description?: string }>;
    required?: string[];
  };
}

/** MCP 测试接口返回 */
export interface McpTestResponse {
  ok: boolean;
  toolsCount?: number;
  tools?: McpToolSchema[];
  error?: string;
}

/** 消息反应 API 返回 */
export interface ReactionResponse {
  success: boolean;
  reactions: Record<string, boolean>;
}

/** 将 mcpServers 对象或 servers 数组规范化为 McpServerConfig[] */
export function normalizeMcpConfig(config: unknown): McpServerConfig[] {
  if (Array.isArray(config)) {
    return config.filter((s) => s && typeof s.id === 'string');
  }
  const obj = config as Record<string, unknown>;
  if (obj && typeof obj === 'object' && typeof obj.id === 'string' && (obj.url || obj.command)) {
    return [obj as unknown as McpServerConfig];
  }
  const mcpServers = obj?.mcpServers;
  if (mcpServers && typeof mcpServers === 'object') {
    return Object.entries(mcpServers).map(([id, cfg]) => {
      const c = (cfg ?? {}) as Record<string, unknown>;
      return { id, ...c, name: (c.name as string) ?? id } as McpServerConfig;
    });
  }
  const servers = obj?.servers;
  if (Array.isArray(servers)) {
    return servers.filter((s) => s && typeof s.id === 'string');
  }
  return [];
}

const BASE = '/api';

/** API 错误：含 status、code，便于前端友好展示 */
export class ApiError extends Error {
  constructor(
    message: string,
    public status?: number,
    public code?: string,
    public details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** 判断是否为配额超限错误（429 或 quota_exceeded），便于统一展示升级入口 */
export function isQuotaError(err: unknown): boolean {
  if (err instanceof ApiError && (err.code === 'quota_exceeded' || err.status === 429)) return true;
  const msg = (err as { message?: string })?.message ?? String(err);
  return msg.includes('quota_exceeded') || /quota|429|limit/i.test(msg);
}

function logApiError(opts: {
  path: string;
  method?: string;
  status?: number;
  message: string;
  detail?: string;
}) {
  try {
    const isSystemLogsEndpoint = opts.path.includes('config/system_logs');
    getSystemLogStore().addLog(
      {
        level: 'error',
        category: 'system',
        source: 'api',
        message: opts.message,
        detail: opts.detail,
        url: opts.path,
        method: opts.method,
      },
      isSystemLogsEndpoint ? { skipCloudSync: true } : undefined,
    );
  } catch (_) {
    // avoid breaking callers if store fails
  }
}

/** 构建包含 userId、Accept-Language 的请求头 */
function getDefaultHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const userId = getUserIdOrNull();
  if (userId) headers['X-User-Id'] = userId;
  try {
    const lng = i18n.language || navigator.language;
    headers['Accept-Language'] = lng?.startsWith('zh') ? 'zh-CN' : 'en';
  } catch {
    headers['Accept-Language'] = 'en';
  }
  return headers;
}


// ── 节点（x-node） ──────────────────────────────────────────
export interface NodeInfo {
  id: string; name: string; labels: string[]; online: boolean; lastSeenAt?: number; createdAt: number;
  specs?: { hostname: string; platform: string; arch: string; cpus: number; memoryMb: number; agentVersion: string };
  metrics?: { load1: number; memoryUsedMb: number; memoryTotalMb: number; diskFreeMb?: number; runningTasks: number; uptimeSec: number };
}
export interface NodeTaskInfo {
  id: string; nodeId: string; nodeName: string; goal: string;
  status: 'queued' | 'running' | 'waiting_user' | 'completed' | 'failed' | 'cancelled';
  progress: Array<{ kind: string; at: number; text?: string; toolName?: string; step?: number }>;
  result?: { ok: boolean; content: string; error?: string; steps: number; modelCalls: number; files?: Array<{ path: string; size: number }>; synced?: Array<{ path: string; size: number }>; syncFailed?: Array<{ path: string; error: string }> };
  question?: { questionId: string; question: string; options?: string[] };
  createdAt: number; updatedAt: number;
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const url = `${BASE}${path}`;
  const method = options?.method ?? 'GET';
  try {
    const res = await fetch(url, {
      ...options,
      headers: { ...getDefaultHeaders(), ...(options?.headers as Record<string, string> ?? {}) },
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      const code = err?.error;
      const message = err?.message || (typeof code === 'string' ? code : null) || `HTTP ${res.status}`;
      const detail = typeof err === 'object' ? JSON.stringify(err, null, 2) : String(err);
      logApiError({ path: url, method, status: res.status, message, detail });
      throw new ApiError(String(message), res.status, typeof code === 'string' ? code : undefined, err);
    }
    const json = await res.json();
    // 自动解包 { success, data } 包装格式
    if (json && typeof json === 'object' && 'success' in json && 'data' in json) {
      return json.data as T;
    }
    return json as T;
  } catch (e) {
    if (e instanceof Error && e.message.startsWith('HTTP')) {
      throw e; // already logged above
    }
    const message = e instanceof Error ? e.message : String(e);
    const detail = e instanceof Error ? e.stack : undefined;
    logApiError({ path: url, method, message, detail });
    throw e;
  }
}

export interface UsageTotals { calls: number; promptTokens: number; completionTokens: number; costUsd: number | null }

export interface QQProfile {
  id:string; appId:string; name:string; description:string; avatar:string; enabled:boolean; sandbox:boolean; status:string;
}
const qqPath = (action:string,id='') => '/qq/'+action+(id?'?qqId='+encodeURIComponent(id):'');
export const api = {
  // Mode
  getMode: () => request<{ mode: string }>('/mode'),

  getXProactiveMessages: () =>
    request<{ messages: Array<{ id: string; content: string; type: string; createdAt: number; read?: boolean }> }>('/x/proactive-messages'),

  /** 标记 X 主动消息为已读（用户点击已读或 X 通过工具标记） */
  markXProactiveMessageRead: (id: string) =>
    request<{ success: boolean; marked: number }>('/x/proactive-messages/read', {
      method: 'POST',
      body: JSON.stringify({ id }),
    }),

  /** 定时任务状态：是否在跑、任务数、下次运行时间，便于确认定时是否正常 */
  getXSchedulerStatus: () =>
    request<{
      running: boolean;
      backgroundAutostart?:boolean;
      jobCount: number;
      nextRunAt: number | null;
      nextRunAtISO: string | null;
      jobs: Array<{ id: string; intent: string; runAt: number; runAtISO: string; cron?: string }>;
    }>('/x/scheduler-status'),

  /** X 近期已完成清单（一次性 + 定时/周期），供界面展示 */
  /** 近期已完成：条目含 summary，定时任务可有 schedule/title/action 便于解析展示 */
  getXDoneLog: (limit?: number) =>
    request<{
      ok: boolean;
      oneTime: Array<{ at: number; summary: string; schedule?: string; title?: string; action?: string }>;
      scheduled: Array<{ at: number; summary: string; schedule?: string; title?: string; action?: string }>;
    }>(limit != null ? `/x/done-log?limit=${limit}` : '/x/done-log'),

  /** 获取认证配置（是否允许注册等，无需登录） */
  authGetSettings: () => request<{ allowRegister: boolean;passwordResetAvailable?:boolean }>('/auth/settings'),

  /** 获取验证码（登录/注册前调用） */
  authGetCaptcha: () =>
    request<{ id: string; question: string }>('/auth/captcha'),

  /** 注册：邮箱+密码+验证码；若当前为匿名则自动将匿名数据关联到新账号 */
  authRegister: (email: string, password: string, captchaId: string, captchaAnswer: string) =>
    request<{ userId: string }>('/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, password, captchaId, captchaAnswer }),
    }),

  /** 登录：邮箱+密码+验证码；若当前为匿名则自动将匿名数据关联到该账号 */
  authLogin: (email: string, password: string, captchaId: string, captchaAnswer: string) =>
    request<{ userId: string }>('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password, captchaId, captchaAnswer }),
    }),

  /** 请求密码重置验证码 */
  authRequestPasswordReset: (email: string) =>
    request<{ success: boolean; message?: string }>('/auth/request-password-reset', {
      method: 'POST',
      body: JSON.stringify({ email }),
    }),

  /** 使用验证码重置密码 */
  authResetPassword: (email: string, code: string, newPassword: string) =>
    request<{ success: boolean; message?: string }>('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify({ email, code, newPassword }),
    }),

  // ── Heartbeat 心跳 ─────────────────────────────────────────────

  /** 获取当前用户心跳配置 */
  heartbeatGetConfig: () =>
    request<{
      userId: string;
      enabled: boolean;
      intervalMinutes: number;
      lastCheckAt: number | null;
      lastSummaryAt: number | null;
      quotaAlertThreshold: number;
      taskAlertEnabled: boolean;
    }>('/heartbeat/config'),

  /** 更新心跳配置 */
  heartbeatSetConfig: (config: {
    enabled?: boolean;
    intervalMinutes?: number;
    quotaAlertThreshold?: number;
    taskAlertEnabled?: boolean;
  }) =>
    request<{ success: boolean }>('/heartbeat/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  /** 获取心跳通知列表 */
  heartbeatGetNotifications: (limit?: number) => {
    const url = limit ? `/heartbeat/notifications?limit=${limit}` : '/heartbeat/notifications';
    return request<{
      notifications: Array<{
        id: string;
        userId: string;
        checkType: string;
        content: string;
        payload?: Record<string, unknown>;
        notifiedAt: number;
        dismissed: boolean;
      }>;
    }>(url);
  },

  /** 忽略通知 */
  heartbeatDismissNotification: (id: string) =>
    request<{ success: boolean }>(`/heartbeat/notifications/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  /** 获取 HEARTBEAT.md 检查清单内容 */
  heartbeatGetChecklist: () =>
    request<{ content: string }>('/heartbeat/checklist'),

  /** 保存 HEARTBEAT.md 检查清单内容 */
  heartbeatSetChecklist: (content: string) =>
    request<{ success: boolean }>('/heartbeat/checklist', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    }),

  /** 手动执行一次检查清单 */
  heartbeatRunChecklist: () =>
    request<{
      success: boolean;
      findings: Array<{ item: string; output: string; status: string }>;
      summary: string;
    }>('/heartbeat/checklist/run', { method: 'POST' }),

  /** 获取历史检查记录 */
  heartbeatGetCheckHistory: (limit?: number) => {
    const url = limit ? `/heartbeat/checklist/history?limit=${limit}` : '/heartbeat/checklist/history';
    return request<{
      history: Array<{
        id: string; runAt: string; summary: string;
        findings: Array<{ item: string; output: string; status: string }>;
        notificationSent: boolean; createdAt: string;
      }>;
    }>(url);
  },

  // ── Personal Agent（主动式个人助理） ─────────────────────────
  personalAgentGetState: () =>
    request<{
      config: {
        enabled: boolean;
        scenarios: {
          followUps: boolean;
          morningBriefing: boolean;
          morningHour: number;
          eveningReview: boolean;
          eveningHour: number;
          eventReports: boolean;
          idleCare: boolean;
          idleHoursThreshold: number;
          initiative: boolean;
        };
        budget: {
          maxOutreachPerDay: number;
          minGapMinutes: number;
          quietHours: { enabled: boolean; startHour: number; endHour: number };
        };
        channels: {
          webChat: boolean;
          qq: { enabled: boolean; targetType: 'private' | 'group'; targetId: string };
          telegram: { enabled: boolean; chatId: string };
          whatsapp: { enabled: boolean; target: string };
          email: { enabled: boolean; to: string };
        };
        watchTopics: string[];
        mutedTopics: string[];
      };
      state: {
        lastInteractionAt?: number | null;
        lastMorningBriefingDate?: string | null;
        lastEveningReviewDate?: string | null;
        lastIdleCareAt?: number | null;
        lastInitiativeCheckAt?: number | null;
        lastUserMessage?: string | null;
        deliveredOpportunityKeys?: string[];
        dedicatedSessionId?: string | null;
        followUps: Array<{
          id: string;
          title: string;
          context?: string;
          dueAt?: number | null;
          status: 'open' | 'reminded' | 'snoozed' | 'done' | 'dismissed';
          priority: 'low' | 'normal' | 'urgent';
          createdAt: number;
          updatedAt: number;
          remindedCount: number;
          snoozedUntil?: number | null;
        }>;
        outreachHistory: Array<{
          id: string;
          kind: 'follow_up' | 'morning_briefing' | 'evening_review' | 'event_report' | 'idle_care' | 'initiative';
          priority: 'low' | 'normal' | 'urgent';
          title: string;
          content: string;
          sessionId?: string;
          followUpId?: string;
          channelsDelivered: string[];
          createdAt: number;
          feedback?: 'helpful' | 'snoozed' | 'muted' | 'dismissed';
        }>;
      };
      stats: {
        todayOutreachCount: number;
        openFollowUpCount: number;
        running: boolean;
      };
    }>('/personal-agent/state'),

  personalAgentUpdateConfig: (patch: Record<string, unknown>) =>
    request<{ config: unknown }>('/personal-agent/config', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),

  personalAgentCreateFollowUp: (input: {
    title: string;
    context?: string;
    dueAt?: number | string | null;
    priority?: 'low' | 'normal' | 'urgent';
  }) =>
    request<{ item: unknown }>('/personal-agent/follow-ups', {
      method: 'POST',
      body: JSON.stringify(input),
    }),

  personalAgentUpdateFollowUp: (
    id: string,
    patch: { status?: string; title?: string; snoozeMinutes?: number; priority?: string },
  ) =>
    request<{ item: unknown }>(`/personal-agent/follow-ups/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  personalAgentDeleteFollowUp: (id: string) =>
    request<{ ok: boolean }>(`/personal-agent/follow-ups/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  personalAgentFeedback: (
    outreachId: string,
    feedback: 'helpful' | 'snoozed' | 'muted' | 'dismissed',
    options?: { muteKeyword?: string; snoozeMinutes?: number },
  ) =>
    request<{ ok: boolean }>(`/personal-agent/outreach/${encodeURIComponent(outreachId)}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ feedback, ...options }),
    }),

  personalAgentTrigger: (kind: 'morning_briefing' | 'evening_review' | 'follow_up' | 'idle_care' | 'initiative') =>
    request<{ ok: boolean; record: { id: string; title: string; content: string } | null }>('/personal-agent/trigger', {
      method: 'POST',
      body: JSON.stringify({ kind }),
    }),

  /** 列出决策日志 */
  decisionsList: (options?: { status?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (options?.status) params.set('status', options.status);
    if (options?.search) params.set('search', options.search);
    const qs = params.toString();
    return request<Array<{
      id: string; title: string; context: string | null; decisionText: string;
      rationale: string | null; alternatives: string[]; outcome: string | null;
      outcomePositive: boolean | null; tags: string[]; status: string;
      followUpAt: string | null; createdAt: string; updatedAt: string;
    }>>(`/decisions${qs ? `?${qs}` : ''}`);
  },

  /** 创建决策日志 */
  decisionsCreate: (data: {
    title: string; decisionText: string; context?: string; rationale?: string;
    alternatives?: string[]; tags?: string[]; followUpAt?: string;
  }) =>
    request<{
      id: string; title: string; decisionText: string; context: string | null;
      rationale: string | null; alternatives: string[]; outcome: string | null;
      outcomePositive: boolean | null; tags: string[]; status: string;
      followUpAt: string | null; createdAt: string; updatedAt: string;
    }>('/decisions', { method: 'POST', body: JSON.stringify(data) }),

  /** 更新决策日志 */
  decisionsUpdate: (id: string, data: {
    title?: string; context?: string | null; decisionText?: string; rationale?: string | null;
    alternatives?: string[]; outcome?: string | null; outcomePositive?: boolean | null;
    tags?: string[]; status?: string; followUpAt?: string | null;
  }) =>
    request<{
      id: string; title: string; decisionText: string; context: string | null;
      rationale: string | null; alternatives: string[]; outcome: string | null;
      outcomePositive: boolean | null; tags: string[]; status: string;
      followUpAt: string | null; createdAt: string; updatedAt: string;
    }>(`/decisions/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),

  /** 删除决策日志 */
  decisionsDelete: (id: string) =>
    request<void>(`/decisions/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** 获取待回顾的决策 */
  decisionsFollowup: () =>
    request<{ journals: Array<{ id: string; title: string; follow_up_at: string | null; created_at: string }> }>('/decisions/followup'),

  // ── Delegations ────────────────────────────────────────────────

  /** 列出委托 */
  delegationsList: (options?: { status?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (options?.status) params.set('status', options.status);
    if (options?.search) params.set('search', options.search);
    const qs = params.toString();
    return request<Array<{
      id: string; title: string; description: string | null; delegatedTo: string;
      dueAt: string | null; lastCheckedAt: string | null; status: string;
      followUpCount: number; notes: string | null; source: string | null;
      tags: string[]; createdAt: string; updatedAt: string;
    }>>(`/delegations${qs ? `?${qs}` : ''}`);
  },

  /** 创建委托 */
  delegationsCreate: (data: {
    title: string; delegatedTo: string; description?: string;
    dueAt?: string; source?: string; tags?: string[];
  }) =>
    request<{
      id: string; title: string; description: string | null; delegatedTo: string;
      dueAt: string | null; lastCheckedAt: string | null; status: string;
      followUpCount: number; notes: string | null; source: string | null;
      tags: string[]; createdAt: string; updatedAt: string;
    }>('/delegations', { method: 'POST', body: JSON.stringify(data) }),

  /** 更新委托 */
  delegationsUpdate: (id: string, data: {
    title?: string; description?: string | null; delegatedTo?: string;
    dueAt?: string | null; status?: string; notes?: string | null; tags?: string[];
  }) =>
    request<{
      id: string; title: string; description: string | null; delegatedTo: string;
      dueAt: string | null; lastCheckedAt: string | null; status: string;
      followUpCount: number; notes: string | null; source: string | null;
      tags: string[]; createdAt: string; updatedAt: string;
    }>(`/delegations/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),

  /** 删除委托 */
  delegationsDelete: (id: string) =>
    request<void>(`/delegations/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** 获取逾期委托 */
  delegationsOverdue: () =>
    request<{ delegations: Array<{
      id: string; title: string; delegatedTo: string; dueAt: string | null; status: string;
    }> }>('/delegations/overdue'),

  // ── Weekly Planner ──────────────────────────────────────────

  /** 列出周计划 */
  weeklyPlansList: (options?: { status?: string; year?: number }) => {
    const params = new URLSearchParams();
    if (options?.status) params.set('status', options.status);
    if (options?.year != null) params.set('year', String(options.year));
    const qs = params.toString();
    return request<Array<{
      id: string; title: string; weekStart: string; weekEnd: string; status: string;
      goals: string[]; reflection: string | null; rating: number | null;
      tags: string[]; createdAt: string; updatedAt: string;
    }>>(`/weekly-plans${qs ? `?${qs}` : ''}`);
  },

  /** 获取单个周计划（含条目） */
  weeklyPlansGet: (id: string) =>
    request<{
      id: string; title: string; weekStart: string; weekEnd: string; status: string;
      goals: string[]; reflection: string | null; rating: number | null;
      tags: string[]; createdAt: string; updatedAt: string;
      entries: Array<{ id: string; planId: string; date: string; completed: boolean; notes: string | null; createdAt: string; updatedAt: string }>;
    }>(`/weekly-plans/${encodeURIComponent(id)}`),

  /** 创建周计划 */
  weeklyPlansCreate: (data: {
    title: string; weekStart: string; weekEnd: string;
    goals?: string[]; tags?: string[];
  }) =>
    request<{
      id: string; title: string; weekStart: string; weekEnd: string; status: string;
      goals: string[]; reflection: string | null; rating: number | null;
      tags: string[]; createdAt: string; updatedAt: string;
    }>('/weekly-plans', { method: 'POST', body: JSON.stringify(data) }),

  /** 更新周计划 */
  weeklyPlansUpdate: (id: string, data: {
    title?: string; weekStart?: string; weekEnd?: string; status?: string;
    goals?: string[]; reflection?: string | null; rating?: number | null; tags?: string[];
  }) =>
    request<{
      id: string; title: string; weekStart: string; weekEnd: string; status: string;
      goals: string[]; reflection: string | null; rating: number | null;
      tags: string[]; createdAt: string; updatedAt: string;
    }>(`/weekly-plans/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),

  /** 删除周计划 */
  weeklyPlansDelete: (id: string) =>
    request<void>(`/weekly-plans/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** 更新日条目 */
  weeklyPlansUpdateEntry: (planId: string, data: { date: string; completed?: boolean; notes?: string }) =>
    request<{ id: string; planId: string; date: string; completed: boolean; notes: string | null; createdAt: string; updatedAt: string }>(
      `/weekly-plans/${encodeURIComponent(planId)}/entries`,
      { method: 'PUT', body: JSON.stringify(data) },
    ),

  /** 获取 OAuth 提供商配置状态（前端据此决定是否显示 OAuth 按钮） */
  oauthGetStatus: () =>
    request<{ google: boolean; github: boolean }>('/auth/oauth/status'),

  /** 获取 Google OAuth 授权 URL */
  oauthGetGoogleUrl: () =>
    request<{ authUrl: string; state: string }>('/auth/oauth/google/url'),

  /** 获取 GitHub OAuth 授权 URL */
  oauthGetGithubUrl: () =>
    request<{ authUrl: string; state: string }>('/auth/oauth/github/url'),

  // ── Feature Flags ────────────────────────────────────────────────────

  /** 获取所有功能开关（含元信息） */
  featureFlagsGetAll: () =>
    request<{
      flags: Array<{
        key: string;
        name: string;
        description: string;
        defaultValue: boolean;
        category: string;
        envVar: string;
        enabled: boolean;
      }>;
      stats: { total: number; enabled: number; disabled: number; byCategory: Record<string, { total: number; enabled: number }> };
    }>('/admin/feature-flags'),

  /** 获取单个功能开关 */
  featureFlagsGet: (key: string) =>
    request<{
      key: string;
      name: string;
      description: string;
      defaultValue: boolean;
      category: string;
      envVar: string;
      enabled: boolean;
    }>(`/admin/feature-flags/${encodeURIComponent(key)}`),

  /** 运行时覆盖功能开关（不持久化，重启后失效） */
  featureFlagsOverride: (key: string, enabled: boolean) =>
    request<{ success: boolean; key: string; enabled: boolean; note: string }>(`/admin/feature-flags/${encodeURIComponent(key)}/override`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),

  /** 重置所有运行时覆盖 */
  featureFlagsReset: () =>
    request<{ success: boolean }>('/admin/feature-flags/reset', { method: 'POST' }),

  // ── 使用量分析 ────────────────────────────────────────────────────

  /** 获取使用量总览（AI调用、任务统计、每日趋势） */
  usageGetOverview: (days?: number) =>
    request<{
      period: { days: number; start: number; end: number };
      aiCalls: number;
      tasks: { total: number; completed: number; failed: number };
      byResourceType: Array<{ type: string; total: number }>;
      dailyApiCalls: Array<{ date: string; count: number }>;
      dailyTaskCounts: Array<{ date: string; count: number; status: string }>;
      recentTasks: Array<{ id: string; title: string; status: string; createdAt: string; updatedAt: string }>;
    }>(`/admin/usage/overview${days ? `?days=${days}` : ''}`),

  /** 获取使用量摘要（简洁，适合小组件） */
  usageGetSummary: (days?: number) =>
    request<{
      period: { days: number; label: string };
      current: { aiCalls: number; tasks: number; completedTasks: number };
      previous: { aiCalls: number; tasks: number; completedTasks: number };
      trends: { aiCalls: number; tasks: number; completedTasks: number };
    }>(`/admin/usage/summary${days ? `?days=${days}` : ''}`),

  /** 获取每日使用量详细数据 */
  usageGetDaily: (days?: number) =>
    request<{
      period: { days: number; start: number; end: number };
      daily: Array<{
        date: string;
        aiCalls: number;
        tasks: number;
        completedTasks: number;
        failedTasks: number;
      }>;
    }>(`/admin/usage/daily${days ? `?days=${days}` : ''}`),

  /** 获取任务详细统计 */
  usageGetTasks: (days?: number) =>
    request<{
      period: { days: number; start: number; end: number };
      byStatus: Array<{ status: string; count: number }>;
      byDomain: Array<{ domain: string; count: number }>;
      topTasks: Array<{ id: string; title: string; domain: string; status: string; createdAt: string; updatedAt: string }>;
      avgTasksPerDay: number;
    }>(`/admin/usage/tasks${days ? `?days=${days}` : ''}`),

  // ── Webhooks ────────────────────────────────────────────────────

  /** 列出当前用户所有 Webhook */
  webhooksList: () =>
    request<Array<{
      id: string;
      userId: string;
      name: string;
      description: string | null;
      urlPath: string;
      events: string[];
      enabled: boolean;
      headers: Record<string, string> | null;
      createdAt: number;
      updatedAt: number;
    }>>('/admin/webhooks'),

  /** 创建 Webhook */
  webhooksCreate: (params: {
    name: string;
    description?: string;
    events: string[];
    headers?: Record<string, string>;
  }) =>
    request<{
      id: string;
      userId: string;
      name: string;
      urlPath: string;
      secret: string;
      events: string[];
      enabled: boolean;
      createdAt: number;
    }>('/admin/webhooks', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  /** 获取单个 Webhook */
  webhooksGet: (id: string) =>
    request<{
      id: string;
      userId: string;
      name: string;
      description: string | null;
      urlPath: string;
      secret: string;
      events: string[];
      enabled: boolean;
      headers: Record<string, string> | null;
      createdAt: number;
      updatedAt: number;
    }>(`/admin/webhooks/${encodeURIComponent(id)}`),

  /** 更新 Webhook */
  webhooksUpdate: (id: string, fields: {
    name?: string;
    description?: string;
    events?: string[];
    enabled?: boolean;
    headers?: Record<string, string> | null;
  }) =>
    request<{ id: string; name: string; enabled: boolean }>(`/admin/webhooks/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(fields),
    }),

  /** 删除 Webhook */
  webhooksDelete: (id: string) =>
    request<{ success: boolean }>(`/admin/webhooks/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  /** 重新生成 Webhook 密钥 */
  webhooksRegenerateSecret: (id: string) =>
    request<{ secret: string }>(`/admin/webhooks/${encodeURIComponent(id)}/regenerate-secret`, {
      method: 'POST',
    }),

  /** 获取 Webhook 调用日志 */
  webhooksGetLogs: (id: string, limit?: number) =>
    request<Array<{
      id: string;
      webhookId: string;
      event: string;
      payload: string | null;
      headers: Record<string, string> | null;
      ipAddress: string | null;
      signatureValid: boolean;
      responseStatus: number | null;
      triggeredTaskId: string | null;
      createdAt: number;
    }>>(`/admin/webhooks/${encodeURIComponent(id)}/logs${limit ? `?limit=${limit}` : ''}`),

  // ── 定时任务 ────────────────────────────────────────────────────

  scheduledRunsList: (focusId?: string) => request<{ runs: Array<{
    id: string; name: string; status: string; scheduled_at: number;
    replyStatus?: 'not_sent' | 'sending' | 'sent' | 'unknown';
    execution_session_id: string | null; run_id: string | null; error: string | null;
  }> }>(focusId ? `/x/scheduled-runs?focus=${encodeURIComponent(focusId)}` : '/x/scheduled-runs'),
  scheduledRunStop: (id: string) => request<{ success: boolean }>(`/x/scheduled-runs/${encodeURIComponent(id)}/stop`, { method: 'POST' }),

  /** 列出当前用户所有定时任务 */
  scheduledJobsList: () =>
    request<Array<{
      id: string; userId: string; name: string; intent: string;
      cron: string | null; enabled: boolean; nextRun: number; createdAt: number;
    }>>('/scheduled-jobs'),

  /** 创建定时任务 */
  scheduledJobsCreate: (params: { name?: string; intent: string; cron?: string; nextRun?: number }) =>
    request<{ id: string; userId: string; name: string; intent: string; cron: string | null; enabled: boolean; nextRun: number; createdAt: number }>(
      '/scheduled-jobs', { method: 'POST', body: JSON.stringify(params) }
    ),

  /** 更新定时任务 */
  scheduledJobsUpdate: (id: string, fields: { name?: string; intent?: string; cron?: string | null; enabled?: boolean; nextRun?: number | null }) =>
    request<{ id: string; userId: string; name: string; intent: string; cron: string | null; enabled: boolean; nextRun: number }>(
      `/scheduled-jobs/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(fields) }
    ),

  /** 删除定时任务 */
  scheduledJobsDelete: (id: string) =>
    request<{ success: boolean }>(`/scheduled-jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** 启用/禁用定时任务 */
  scheduledJobsToggle: (id: string) =>
    request<{ id: string; enabled: boolean }>(`/scheduled-jobs/${encodeURIComponent(id)}/toggle`, { method: 'POST' }),

  // ── 提示词模板 ────────────────────────────────────────────────

  promptTemplatesList: (params?: { category?: string }) => {
    const qs = params?.category ? `?category=${encodeURIComponent(params.category)}` : '';
    return request<Array<{
      id: string; userId: string; name: string; content: string;
      category: string | null; description: string | null; variables: string[] | null;
      createdAt: number; updatedAt: number;
    }>>(`/prompt-templates${qs}`);
  },

  promptTemplatesCreate: (params: {
    name: string; content: string; category?: string; description?: string; variables?: string[];
  }) =>
    request<{
      id: string; userId: string; name: string; content: string;
      category: string | null; description: string | null; variables: string[] | null;
      createdAt: number; updatedAt: number;
    }>(`/prompt-templates`, { method: 'POST', body: JSON.stringify(params) }),

  promptTemplatesUpdate: (id: string, fields: {
    name?: string; content?: string; category?: string | null; description?: string | null; variables?: string[] | null;
  }) =>
    request<{
      id: string; userId: string; name: string; content: string;
      category: string | null; description: string | null; variables: string[] | null;
      createdAt: number; updatedAt: number;
    }>(`/prompt-templates/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(fields) }),

  promptTemplatesDelete: (id: string) =>
    request<{ success: boolean }>(`/prompt-templates/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ── 通知偏好设置 ────────────────────────────────────────────────

  /** 获取当前用户通知偏好 */
  notificationPreferencesGet: () =>
    request<{
      inApp: boolean;
      email: boolean;
      taskEvents: boolean;
      approval: boolean;
      heartbeat: boolean;
      heartbeatDaily: boolean;
      webhook: boolean;
      system: boolean;
      skill: boolean;
      quietHoursEnabled: boolean;
      quietHoursStart: string | null;
      quietHoursEnd: string | null;
    }>('/notification-preferences'),

  /** 更新通知偏好（部分更新） */
  notificationPreferencesUpdate: (prefs: {
    inApp?: boolean;
    email?: boolean;
    taskEvents?: boolean;
    approval?: boolean;
    heartbeat?: boolean;
    heartbeatDaily?: boolean;
    webhook?: boolean;
    system?: boolean;
    skill?: boolean;
    quietHoursEnabled?: boolean;
    quietHoursStart?: string | null;
    quietHoursEnd?: string | null;
  }) =>
    request<{ success: boolean; message: string }>('/notification-preferences', {
      method: 'PUT',
      body: JSON.stringify(prefs),
    }),

  // ── 公告管理 ────────────────────────────────────────────────

  // ── 系统提示词 ────────────────────────────────────────────────

  systemPromptsList: () =>
    request<{ success: boolean; data: Array<{
      id: string; mode: string; content: string; enabled: boolean;
      createdBy: string | null; createdAt: number; updatedAt: number;
    }> }>('/admin/system-prompts'),

  systemPromptsUpdate: (mode: string, params: { content: string; enabled?: boolean }) =>
    request<{ success: boolean; data: {
      id: string; mode: string; content: string; enabled: boolean;
      createdBy: string | null; createdAt: number; updatedAt: number;
    } }>(`/admin/system-prompts/${encodeURIComponent(mode)}`, { method: 'PUT', body: JSON.stringify(params) }),

  systemPromptsDelete: (id: string) =>
    request<{ success: boolean }>(`/admin/system-prompts/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ── 公告管理 ────────────────────────────────────────────────

  announcementsList: () =>
    request<{ announcements: Array<{
      id: string; title: string; title_en: string | null;
      content: string; content_en: string | null; type: string;
      target: string; priority: number; is_active: number;
      start_at: number | null; end_at: number | null; created_by: string | null;
      created_at: number; updated_at: number;
    }> }>('/admin/announcements'),

  announcementsActive: () =>
    request<{ announcements: Array<{
      id: string; title: string; content: string; type: string; priority: number; created_at: number;
    }> }>('/announcements/active'),

  announcementsCreate: (params: {
    title: string; title_en?: string; content: string; content_en?: string;
    type?: string; target?: string; priority?: number; start_at?: number | null; end_at?: number | null;
  }) =>
    request<{ success: boolean; id: string }>('/admin/announcements', {
      method: 'POST',
      body: JSON.stringify(params),
    }),

  announcementsUpdate: (id: string, params: {
    title?: string; title_en?: string; content?: string; content_en?: string;
    type?: string; target?: string; priority?: number; is_active?: boolean;
    start_at?: number | null; end_at?: number | null;
  }) =>
    request<{ success: boolean }>(`/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(params),
    }),

  announcementsDelete: (id: string) =>
    request<{ success: boolean }>(`/admin/announcements/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  /** 获取当前用户订阅信息（套餐、额度、使用量）。需已登录，匿名返回 401。canConfigureLLM 表示是否可配置大模型（仅专业版） */
  getSubscriptionMe: () =>
    request<{
      subscription: {
        id: string;
        planId: string;
        status: string;
        billingCycle: string;
        currentPeriodStart: number;
        currentPeriodEnd: number;
        cancelAtPeriodEnd?: boolean;
      } | null;
      limits: { aiCallsLimit: number; storageLimit: number; concurrentTasksLimit: number };
      usage: { aiCalls: number; storage: number; tasks: number };
      canConfigureLLM?: boolean;
    }>('/subscriptions/me'),

  /** 获取所有可用套餐 */
  getSubscriptionPlans: () =>
    request<{ plans: Array<{ id: string; name: string; displayNameEn: string; displayNameZh: string; priceMonthly: number; priceYearly: number; aiCallsLimit: number; storageLimit: number; concurrentTasksLimit: number; features: string[] }> }>('/subscriptions/plans'),

  /** 获取当前用户使用历史 */
  getSubscriptionUsage: (limit?: number) =>
    request<{ history: Array<{ id: string; resourceType: string; amount: number; periodStart: number; periodEnd: number; createdAt: number }> }>(`/subscriptions/me/usage${limit != null ? `?limit=${limit}` : ''}`),

  /** 获取当前用户账单/发票历史 */
  getSubscriptionInvoices: (limit?: number) =>
    request<{ invoices: Array<{ id: string; subscriptionId: string | null; amount: number; currency: string; status: string; stripeInvoiceId: string | null; description: string | null; createdAt: number }> }>(`/subscriptions/me/invoices${limit != null ? `?limit=${limit}` : ''}`),

  /** 创建 Stripe Checkout 跳转升级/购买 */
  postSubscriptionCheckout: (planId: string, billingCycle: 'monthly' | 'yearly', trialPeriodDays?: number) =>
    request<{ sessionId: string; url: string }>('/subscriptions/checkout', {
      method: 'POST',
      body: JSON.stringify({ planId, billingCycle, trialPeriodDays }),
    }),

  /** 取消订阅（周期结束时生效） */
  postSubscriptionCancel: () =>
    request<{ success: boolean; message?: string }>('/subscriptions/me/cancel', { method: 'POST' }),

  /** 重新激活已取消的订阅 */
  postSubscriptionReactivate: () =>
    request<{ success: boolean; message?: string }>('/subscriptions/me/reactivate', { method: 'POST' }),

  /** 打开 X 主脑时调用，X 发一条开场消息 */
  postXGreet: () => request<{ content: string }>('/x/greet', { method: 'POST' }),

  /** 用户手动触发 X 立即执行一次（与定时任务同流程）。可选 intent；后端根据 providerId/modelId 解析凭证 */
  postXRunNow: (intent?: string, llm?: { providerId: string; modelId: string }, requestId = crypto.randomUUID()) =>
    request<{ content: string; runId?: string; sessionId?: string; error?: string }>('/x/run-now', {
      method: 'POST',
      body: JSON.stringify({
        requestId,
        ...(intent != null && intent !== '' ? { intent } : {}),
        ...(llm?.providerId && llm?.modelId
          ? { providerId: llm.providerId, modelId: llm.modelId }
          : {}),
      }),
      headers: { 'Content-Type': 'application/json' },
    }),

  getLivingAIStatus: () =>
    request<LivingAIStatus>('/x/life/status'),

  patchLivingAIConfig: (patch: Partial<LivingAIConfig>) =>
    request<LivingAIStatus>('/x/life/config', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  postLivingAIWake: () =>
    request<LivingAIStatus>('/x/life/wake', {
      method: 'POST',
    }),

  postLivingAIGoal: (goal: { title: string; description?: string; priority?: number }) =>
    request<LivingAIStatus>('/x/life/goals', {
      method: 'POST',
      body: JSON.stringify(goal),
    }),

  patchLivingAIGoal: (
    goalId: string,
    patch: Partial<Pick<LivingAIGoal, 'title' | 'description' | 'priority' | 'status' | 'progress'>>,
  ) =>
    request<LivingAIStatus>(`/x/life/goals/${encodeURIComponent(goalId)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  setMode: (mode: string) =>
    request('/mode', { method: 'POST', body: JSON.stringify({ mode }) }),

  // Tools
  getTools: () => request<any[]>('/tools'),

  // Policy
  getRules: () => request<any[]>('/policy/rules'),

  // Audit
  getAudit: (limit = 100) => request<any[]>(`/audit?limit=${limit}`),

  // Server Logs
  getServerLogs: (limit = 200) =>
    request<any[]>(`/logs?limit=${limit}`),

  clearServerLogs: () =>
    request<{ success: boolean }>('/logs', { method: 'DELETE' }),

  // Health
  health: () => request<any>('/health'),

  // File system (new)
  listFiles: (path: string) =>
    request<any>(`/fs?path=${encodeURIComponent(path)}`),

  readFile: (path: string) =>
    request<any>(`/fs/read?path=${encodeURIComponent(path)}`),

  writeFile: (path: string, content: string) =>
    request('/fs/write', { method: 'POST', body: JSON.stringify({ path, content }) }),

  /** 将二进制内容（base64）写入沙箱路径，如图片保存到沙箱 */
  writeFileBinary: (path: string, contentBase64: string) =>
    request<{ success: boolean; path: string }>('/fs/write-binary', {
      method: 'POST',
      body: JSON.stringify({ path, contentBase64 }),
    }),

  /** 读取办公文档；PPTX 仅返回按实际页序排列的文字。 */
  readOfficeFile: (path: string, signal?: AbortSignal, options?: { ocr?: boolean; expectedSha256?: string }) =>
    request<{ type: 'docx' | 'xlsx' | 'pptx' | 'pdf'; path: string; sha256?: string; text?: string; sheets?: { name: string; rows: string[][]; range?: string }[]; slides?: { title?: string; content?: string }[]; pages?: { page: number; text: string; ocr?: boolean }[]; warnings?: string[] }>(
      `/fs/read-office?path=${encodeURIComponent(path)}${options?.ocr ? '&ocr=true&expected_sha256=' + encodeURIComponent(options.expectedSha256 ?? '') : ''}`,
      { signal },
    ),

  editOfficeCopy: (path: string, expectedSha256: string, content: { find: string; replace: string; expected_occurrences: number; slide?: number } | { cells: { sheet: string; cell: string; value: string }[] }) =>
    request<{ ok: boolean; path: string; changes: number; warnings: string[] }>('/fs/edit-office', { method: 'POST', body: JSON.stringify({ path, expectedSha256, content }) }),

  /** 保存办公文档；content: docx 为 { text, title? }，xlsx 为 { sheets: [{ name, rows }] } */
  writeOfficeFile: (path: string, type: 'docx' | 'xlsx', content: { text?: string; title?: string; sheets?: { name: string; rows: string[][] }[] }) =>
    request<{ success: boolean; path: string }>('/fs/write-office', {
      method: 'POST',
      body: JSON.stringify({ path, type, content }),
    }),

  /** 获取沙箱在宿主机上的绝对路径 */
  getWorkspacePath: () =>
    request<{ path: string }>('/fs/workspace-path'),

  createDir: (path: string, options?: { ttlSeconds?: number }) =>
    request<{ success: boolean; path: string; ttl?: { ttlSeconds: number; createdAt: string } }>('/fs/mkdir', {
      method: 'POST',
      body: JSON.stringify({ path, ...(options?.ttlSeconds != null ? { ttlSeconds: options.ttlSeconds } : {}) }),
    }),

  /** TTL 安全文件夹预设（进入后到期自动删除） */
  getTtlPresets: () =>
    request<{ presets: { seconds: number; label: string }[]; minSeconds: number; maxSeconds: number }>('/fs/ttl-presets'),

  deleteFile: (path: string) =>
    request('/fs/delete', { method: 'POST', body: JSON.stringify({ path }) }),

  listTrash: () =>
    request<{ items: Array<{ id: string; name: string; originalPath: string; type: 'file' | 'directory'; size: number; deletedAt: string }> }>('/fs/trash'),

  moveToTrash: (paths: string[]) =>
    request<{ success: boolean; items: Array<{ id: string; name: string; originalPath: string }> }>('/fs/trash', {
      method: 'POST',
      body: JSON.stringify({ paths }),
    }),

  restoreTrash: (ids: string[]) =>
    request<{ success: boolean; restored: Array<{ id: string; path: string }> }>('/fs/trash/restore', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  emptyTrash: () =>
    request<{ success: boolean; count: number }>('/fs/trash/empty', { method: 'POST', body: JSON.stringify({}) }),

  deleteTrashItems: (ids: string[]) =>
    request<{ success: boolean; count: number }>('/fs/trash/delete', {
      method: 'POST',
      body: JSON.stringify({ ids }),
    }),

  renameFile: (oldPath: string, newPath: string) =>
    request('/fs/rename', { method: 'POST', body: JSON.stringify({ oldPath, newPath }) }),

  copyFiles: (paths: string[], destDir: string, duplicate = false) =>
    request<{ success: boolean; copied: Array<{ from: string; to: string }> }>('/fs/copy', {
      method: 'POST',
      body: JSON.stringify({ paths, destDir, duplicate }),
    }),

  listFileTags: () =>
    request<{ tags: Record<string, string[]> }>('/fs/tags'),

  setFileTags: (path: string, tags: string[]) =>
    request<{ success: boolean; path: string; tags: string[] }>('/fs/tags', {
      method: 'POST',
      body: JSON.stringify({ path, tags }),
    }),

  statFile: (path: string) =>
    request<{ path: string; size: number; modified: string; isDirectory: boolean; tags?: string[] }>(
      `/fs/stat?path=${encodeURIComponent(path)}`,
    ),

  /** 下载文件：支持 Range 断点续传（带 X-User-Id） */
  downloadFile: async (
    path: string,
    fileName?: string,
    options?: { signal?: AbortSignal; onProgress?: (p: { received: number; total: number | null; percent: number | null }) => void },
  ) => {
    const { resumableDownload } = await import('./resumableDownload');
    const url = `/api/fs/download?path=${encodeURIComponent(path)}`;
    const name = fileName || path.split('/').pop() || 'download';
    await resumableDownload({
      url,
      fileName: name,
      key: `file:${path}`,
      headers: { 'X-User-Id': getUserId() },
      signal: options?.signal,
      onProgress: options?.onProgress,
    });
  },

  /** 将多选路径打成 zip，返回可 Range 下载的归档信息 */
  createArchive: (paths: string[], fileName?: string) =>
    request<{
      id: string;
      fileName: string;
      size: number;
      entryCount: number;
      expiresAt: string;
      downloadPath: string;
    }>('/fs/archive', {
      method: 'POST',
      body: JSON.stringify({ paths, fileName }),
    }),

  /** 下载已打包的 zip（断点续传） */
  downloadArchive: async (
    id: string,
    fileName: string,
    options?: { signal?: AbortSignal; onProgress?: (p: { received: number; total: number | null; percent: number | null }) => void },
  ) => {
    const { resumableDownload } = await import('./resumableDownload');
    await resumableDownload({
      url: `/api/fs/archive/${encodeURIComponent(id)}`,
      fileName,
      key: `archive:${id}`,
      headers: { 'X-User-Id': getUserId() },
      signal: options?.signal,
      onProgress: options?.onProgress,
    });
  },

  /** 沙箱内压缩为 zip */
  compressPaths: (paths: string[], dest?: string, overwrite?: boolean) =>
    request<{ success: boolean; path: string; size: number; entryCount: number }>('/fs/compress', {
      method: 'POST',
      body: JSON.stringify({ paths, dest, overwrite }),
    }),

  /** 解压沙箱内的 zip */
  extractArchive: (archive: string, dest?: string, overwrite?: boolean) =>
    request<{ success: boolean; dest: string; entryCount: number; skipped: string[] }>('/fs/extract', {
      method: 'POST',
      body: JSON.stringify({ archive, dest, overwrite }),
    }),

  /** 上传文件到沙箱：小文件直接 multipart 上传，大文件（>4MB）自动分片流式上传并支持单片重试与进度回调。 */
  uploadFile: async (
    file: File,
    targetPath?: string,
    options?: { onProgress?: (loaded: number, total: number) => void; signal?: AbortSignal },
  ) => {
    const CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB，兼容各类反向代理单次请求体大小限制
    const authHeaders: Record<string, string> = {};
    const userId = getUserIdOrNull();
    if (userId) authHeaders['X-User-Id'] = userId;

    const extractError = async (res: Response): Promise<string> => {
      const parsed = await res.json().catch(() => null);
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error;
      }
      if (res.status === 413) return '文件超出服务器单次请求大小限制 (413)';
      if (res.status === 502 || res.status === 504) return `服务器响应超时 (HTTP ${res.status})，请重试`;
      return `上传失败 (HTTP ${res.status})`;
    };

    // 小文件直传（减少额外往返）
    if (file.size <= CHUNK_SIZE) {
      const formData = new FormData();
      formData.append('file', file);
      if (targetPath) formData.append('path', targetPath);
      const res = await fetch('/api/fs/upload', {
        method: 'POST',
        headers: authHeaders,
        body: formData,
        signal: options?.signal,
      });
      if (!res.ok) {
        throw new Error(await extractError(res));
      }
      options?.onProgress?.(file.size, file.size);
      return res.json() as Promise<{ success: boolean; path: string; fileName: string; size: number }>;
    }

    // 大文件分片上传：init -> 逐片 PUT（含重试）-> complete
    const finalTargetPath = (targetPath || file.name).trim();
    const initRes = await fetch('/api/fs/upload/init', {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: finalTargetPath,
        size: file.size,
        chunkSize: CHUNK_SIZE,
      }),
      signal: options?.signal,
    });
    if (!initRes.ok) {
      throw new Error(await extractError(initRes));
    }
    const initData = (await initRes.json()) as {
      uploadId: string;
      chunkSize: number;
      totalChunks: number;
    };
    const { uploadId, chunkSize, totalChunks } = initData;

    try {
      options?.onProgress?.(0, file.size);
      for (let index = 0; index < totalChunks; index++) {
        const start = index * chunkSize;
        const end = Math.min(file.size, start + chunkSize);
        const chunkBlob = file.slice(start, end);

        let lastErr: Error | null = null;
        let nonRetryable = false;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const chunkRes = await fetch(`/api/fs/upload/${encodeURIComponent(uploadId)}/chunk?index=${index}`, {
              method: 'PUT',
              headers: {
                ...authHeaders,
                'Content-Type': 'application/octet-stream',
              },
              body: chunkBlob,
              signal: options?.signal,
            });
            if (chunkRes.ok) {
              lastErr = null;
              break;
            }
            const errMsg = await extractError(chunkRes);
            lastErr = new Error(errMsg);
            // 仅对 5xx / 429 重试，4xx 立即失败
            if (chunkRes.status < 500 && chunkRes.status !== 429) {
              nonRetryable = true;
              break;
            }
          } catch (err) {
            if (options?.signal?.aborted) throw err;
            lastErr = err instanceof Error ? err : new Error(String(err));
          }
          if (attempt < 2) {
            await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
          }
        }
        if (nonRetryable || lastErr) throw lastErr;
        options?.onProgress?.(end, file.size);
      }

      const completeRes = await fetch(`/api/fs/upload/${encodeURIComponent(uploadId)}/complete`, {
        method: 'POST',
        headers: { ...authHeaders, 'Content-Type': 'application/json' },
        signal: options?.signal,
      });
      if (!completeRes.ok) {
        throw new Error(await extractError(completeRes));
      }
      return completeRes.json() as Promise<{ success: boolean; path: string; fileName: string; size: number }>;
    } catch (err) {
      // 失败或取消时通知后端清理临时分片文件
      fetch(`/api/fs/upload/${encodeURIComponent(uploadId)}`, {
        method: 'DELETE',
        headers: authHeaders,
      }).catch(() => {});
      throw err;
    }
  },

  // Shell (new)
  execCommand: (command: string, cwd?: string) =>
    request<any>('/shell/exec', { method: 'POST', body: JSON.stringify({ command, cwd }) }),

  // Chat (凭证由服务器端根据 providerId/modelId 统一解析，前端不再传 apiKey)
  chat: (body: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    providerId: string;
    modelId: string;
    scene?: string;
    capabilities?: string;
    computerContext?: string;
    taskSummary?: string;
    memory?: string;
  }) => request<{ content: string }>('/chat', { method: 'POST', body: JSON.stringify(body) }),

  /** 主脑欢迎语（与后端一致） */
  getWelcomeMessage: () =>
    request<{ content: string }>('/prompts/welcome'),

  /** 记忆状态（对齐 OpenClaw status）：索引条数、memory 文件数、最近嵌入错误等 */
  memoryStatus: () =>
    request<{
      vectorEnabled: boolean;
      indexCount: number;
      filesInMemory: number;
      indexPath: string;
      workspaceRoot: string;
      lastEmbedError?: string;
    }>('/memory/status'),

  /** 向量/关键词召回。若传 vectorConfig 则 POST 走向量检索，否则 GET 走关键词 */
  memoryRecall: (params?: {
    query?: string;
    days?: number;
    topK?: number;
    vectorConfig?: { providerId: string; modelId: string; baseUrl?: string; apiKey?: string };
  }) => {
    const vec = params?.vectorConfig;
    if (vec?.providerId && vec?.modelId && params?.query) {
      return request<{ content: string }>('/memory/recall', {
        method: 'POST',
        body: JSON.stringify({
          query: params.query,
          days: params.days ?? 30,
          topK: params.topK ?? 5,
          providerId: vec.providerId,
          modelId: vec.modelId,
          baseUrl: vec.baseUrl,
          apiKey: vec.apiKey,
        }),
      });
    }
    const sp = new URLSearchParams();
    if (params?.query) sp.set('q', params.query);
    if (params?.days != null) sp.set('days', String(params.days));
    const qs = sp.toString();
    return request<{ content: string }>(`/memory/recall${qs ? `?${qs}` : ''}`);
  },

  memoryReview: () =>
    request<{
      main: string;
      topics: Array<{ name: string; title: string; aliases: string[]; updatedAt?: string }>;
      daily: Array<{ date: string; excerpt: string }>;
      journal: Array<{ at: number; file: string; reason: string }>;
      canUndo: boolean;
    }>('/memory/review'),

  memorySaveMain: (content: string) =>
    request<{ ok: boolean }>('/memory/main', { method: 'PUT', body: JSON.stringify({ content }) }),

  memoryTopic: (name: string) =>
    request<{ name: string; content: string }>(`/memory/topics/${encodeURIComponent(name)}`),

  memorySaveTopic: (name: string, content: string) =>
    request<{ ok: boolean }>(`/memory/topics/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ content }) }),

  memoryDaily: (date: string) =>
    request<{ date: string; content: string }>(`/memory/daily/${encodeURIComponent(date)}`),

  memorySaveDaily: (date: string, content: string) =>
    request<{ ok: boolean }>(`/memory/daily/${encodeURIComponent(date)}`, { method: 'PUT', body: JSON.stringify({ content }) }),

  memoryUndo: () =>
    request<{ ok: boolean; file?: string; reason?: string; error?: string }>('/memory/undo', { method: 'POST', body: JSON.stringify({}) }),

  listGoals: () =>
    request<{ goals: Array<{ id: string; title: string; detail: string; nextStep: string; status: 'active' | 'paused' | 'done' | 'dropped'; createdAt: number; updatedAt: number }> }>('/goals'),

  createGoal: (body: { title: string; detail?: string; nextStep?: string }) =>
    request<{ goal: { id: string; title: string } }>('/goals', { method: 'POST', body: JSON.stringify(body) }),

  updateGoal: (id: string, body: { title?: string; detail?: string; nextStep?: string; status?: 'active' | 'paused' | 'done' | 'dropped' }) =>
    request<{ goal: { id: string; title: string; status: string } }>(`/goals/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),

  pushPublicKey: () =>
    request<{ enabled: boolean; publicKey?: string }>('/push/vapid-public-key'),

  pushStatus: () =>
    request<{ enabled: boolean; subscriptions: number }>('/push/status'),

  pushSubscribe: (subscription: { endpoint?: string; keys?: { p256dh?: string; auth?: string } }) =>
    request<{ ok: boolean }>('/push/subscribe', { method: 'POST', body: JSON.stringify(subscription) }),

  pushUnsubscribe: (endpoint: string) =>
    request<{ ok: boolean }>('/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }),

  /** 记忆捕获：写入当日 Daily，可选 type 为 preference/decision 时同时写入 MEMORY；传 vectorConfig 则建向量索引 */
  memoryCapture: (body: {
    content: string;
    type?: 'preference' | 'decision' | 'fact';
    vectorConfig?: { providerId: string; modelId: string; baseUrl?: string; apiKey?: string };
  }) => {
    const payload = body.vectorConfig
      ? { content: body.content, type: body.type, ...body.vectorConfig }
      : { content: body.content, type: body.type };
    return request<{ success: boolean }>('/memory/capture', { method: 'POST', body: JSON.stringify(payload) });
  },

  /** 测试向量嵌入连接（校验配置是否可用） */
  memoryTestEmbedding: (vectorConfig: { providerId: string; modelId: string; baseUrl?: string; apiKey?: string }) =>
    request<{ ok: boolean; error?: string; dimensions?: number }>('/memory/test-embedding', {
      method: 'POST',
      body: JSON.stringify(vectorConfig),
    }),

  /** 从 memory/*.md 重建向量索引（适用于已有大量记忆文件但未建索引时） */
  memoryRebuildIndex: (vectorConfig: { providerId: string; modelId: string; baseUrl?: string; apiKey?: string }) =>
    request<{ indexed: number; filesFound?: number; fileNames?: string[]; workspaceRoot?: string; error?: string; embedError?: string }>('/memory/rebuild-index', {
      method: 'POST',
      body: JSON.stringify(vectorConfig),
    }),

  /** MCP 状态：已加载的服务器与工具数 */
  mcpStatus: () =>
    request<{ servers: { id: string; name?: string; url: string; toolsCount: number; error?: string }[]; totalTools: number }>('/mcp/status'),

  /** MCP 配置：获取当前配置（用于界面展示） */
  mcpGetConfig: () =>
    request<{ servers: McpServerConfig[]; configPath: string; fromEnv: boolean; inherited?: boolean }>('/mcp/config'),

  /** MCP 配置：保存并重载。支持 { servers } 或 { mcpServers } 格式 */
  mcpSaveConfig: (payload: { servers?: McpServerConfig[]; mcpServers?: Record<string, Record<string, unknown>> }) =>
    request<{ success: boolean; configPath: string; result: { servers: unknown[]; totalTools: number } }>('/mcp/config', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  /** MCP 测试：测试单个服务器连接，返回工具列表（含 inputSchema） */
  mcpTest: (server: McpServerConfig) =>
    request<McpTestResponse>('/mcp/test', {
      method: 'POST',
      body: JSON.stringify(server),
    }),

  /** MCP Registry 搜索：从 registry.modelcontextprotocol.io 搜索 MCP 服务器 */
  mcpRegistrySearch: (query: string, limit?: number) => {
    const params = new URLSearchParams({ q: query });
    if (typeof limit === 'number') params.set('limit', String(limit));
    return request<{ ok: boolean; servers?: Array<{ name: string; title?: string; description?: string; version?: string; websiteUrl?: string; config: { id: string; name?: string; url?: string; command?: string; args?: string[]; headers?: Record<string, string>; env?: Record<string, string> } }>; error?: string }>(`/mcp/registry/search?${params}`);
  },

  /** MCP 重载：从文件/环境变量重新加载 */
  mcpReload: () =>
    request<{ success: boolean; result: { servers: unknown[]; totalTools: number } }>('/mcp/reload', {
      method: 'POST',
    }),

  /** Skill 发现：扫描 skills 目录，返回可配置的 Skill 列表。extract=llm 时对无 configFields 的 Skill 用大模型提取 */
  getSkills: (opts?: { extract?: 'llm' }) => {
    const q = opts?.extract === 'llm' ? '?extract=llm' : '';
    return request<Array<{ id: string; name: string; description: string; requiresApiKey: boolean; dirName: string; configFields?: Array<{ key: string; label?: string; description?: string }> }>>(`/skills${q}`);
  },

  /** Skill 搜索：从 SkillHub 搜索技能 */
  searchSkills: (query: string, limit?: number) => {
    const params = new URLSearchParams({ q: query });
    if (typeof limit === 'number') params.set('limit', String(limit));
    return request<{ ok: boolean; skills?: Array<{ slug: string; version?: string; description: string; score?: number }>; error?: string }>(`/skills/search?${params}`);
  },

  /** 精选 Skill 推荐：返回预设推荐列表，已安装的会标记 installed，source 表示来源（skillhub 或 openclaw） */
  getRecommendedSkills: () =>
    request<Array<{ slug: string; name: string; description: string; category?: string; source: string; installed: boolean }>>('/skills/recommended'),

  /** 获取 OpenClaw Skill 详情：从 GitHub 获取 SKILL.md */
  getOpenClawSkillDetail: (slug: string) =>
    request<{ slug: string; content: string }>(`/skills/openclaw/${encodeURIComponent(slug)}`),

  /** 安装 Skill：source 格式 skillhub:<slug> 或 openclaw:<slug> */
  installSkill: (source: string) =>
    request<{ success: boolean; message?: string; dirName?: string }>('/skills/install', {
      method: 'POST',
      body: JSON.stringify({ source }),
    }),

  /** 手动上传 Skill 压缩包（.zip / .skill / .tar.gz / .tgz）或单个 SKILL.md 并自动解压加载 */
  uploadSkillArchive: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const headers: Record<string, string> = {};
    const userId = getUserIdOrNull();
    if (userId) headers['X-User-Id'] = userId;
    const res = await fetch('/api/skills/upload', {
      method: 'POST',
      headers,
      body: formData,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(data?.error || '上传 Skill 压缩包失败');
    }
    return data as {
      success: boolean;
      dirName?: string;
      installed?: Array<{ dirName: string; id: string; name: string; description: string }>;
      message?: string;
    };
  },

  /** 删除 Skill：移除 skills/<dirName> 目录 */
  deleteSkill: (dirName: string) =>
    request<{ success: boolean }>(`/skills/${encodeURIComponent(dirName)}`, { method: 'DELETE' }),

  /** 自动记忆判断：根据本轮对话由 LLM 判断是否写入记忆（OpenClaw 式）；传 vectorConfig 则写入后建向量索引 */
  /** 根据用户问题与 AI 回复，生成 2～4 个建议追问（用于回复下方展示） */
  suggestFollowUps: (body: {
    userMessage: string;
    assistantReply: string;
    providerId?: string;
    modelId?: string;
    baseUrl?: string;
    apiKey?: string;
  }) =>
    request<{ suggestions: string[] }>('/chat/suggest-follow-ups', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  memoryConsiderCapture: (body: {
    userMessage: string;
    assistantReply: string;
    providerId: string;
    modelId: string;
    baseUrl?: string;
    apiKey?: string;
    vectorConfig?: { providerId: string; modelId: string; baseUrl?: string; apiKey?: string };
  }) => {
    const { vectorConfig, ...rest } = body;
    const payload = {
      ...rest,
      ...(vectorConfig
        ? {
            vectorProviderId: vectorConfig.providerId,
            vectorModelId: vectorConfig.modelId,
            vectorBaseUrl: vectorConfig.baseUrl,
            vectorApiKey: vectorConfig.apiKey,
          }
        : {}),
    };
    return request<{ ok?: boolean }>('/memory/consider-capture', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  /** 写作意图分类：凭证由服务器端统一解析 */
  classifyWritingIntent: (body: {
    userMessage: string;
    hasOpenAiDocument: boolean;
    providerId: string;
    modelId: string;
  },options?:{signal?:AbortSignal}) =>
    request<{ intent: 'generate_image' | 'generate_and_save_to_editor' | 'save_to_editor' | 'edit_current_document' | 'normal_chat' | 'create_task'; suggestedPath?: string }>('/chat/classify-writing-intent', {
      method: 'POST',
      body: JSON.stringify(body),
      signal:options?.signal,
    }),

  /** 图片生成：凭证由服务器端统一解析 */
  generateImage: (body: { prompt: string; providerId: string; modelId: string }) =>
    request<{ content: string; images: string[] }>('/chat/generate-image', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** 从一条 AI 回复中提取「仅正文」：凭证由服务器端统一解析 */
  extractCleanContent: async (body: {
    message: string;
    providerId: string;
    modelId: string;
  }): Promise<string> => {
    const res = await request<{ content: string }>('/chat', {
      method: 'POST',
      body: JSON.stringify({
        messages: [{ role: 'user', content: body.message }],
        scene: 'extract_clean_content',
        providerId: body.providerId,
        modelId: body.modelId,
      }),
    });
    const out = (res?.content ?? '').trim();
    return out || body.message;
  },

  /** 带 tools 的聊天；支持 scene 注入主脑提示。凭证由服务器端统一解析 */
  chatWithTools: (body: {
    messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
    tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>;
    providerId: string;
    modelId: string;
    scene?: string;
    capabilities?: string;
    computerContext?: string;
    taskSummary?: string;
    memory?: string;
  }) =>
    request<{
      content: string;
      toolCalls: Array<{ name: string; arguments: Record<string, unknown> }>;
      /** 本轮所有工具调用记录（含服务端执行的 MCP 等），供前端展示调用过程 */
      toolCallHistory?: Array<{ id: string; name: string; input: Record<string, unknown>; output?: unknown; error?: string; duration?: number }>;
    }>('/chat/with-tools', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** 聊天 Agent 循环：带工具执行。凭证由服务器端统一解析 */
  chatAgent: (body: {
    sessionId?:string;
    requestId?:string;
    messages: Array<{ role: string; content: string }>;
    providerId: string;
    modelId: string;
    scene?: string;
    computerContext?: string;
    taskSummary?: string;
    memory?: string;
    referenceImagePaths?: string[];
    attachedFilePaths?: string[];
    loadedToolNames?: string[];
  }) =>
    request<{ content: string; loadedToolNames?: string[];runId?:string;sessionId?:string;requestId?:string;status?:ChatRunSnapshot['status'];serverPersisted?:boolean;canResume?:boolean }>('/chat/agent', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  /** 聊天 Agent 流式：SSE 推送工具调用进度及内容片段。凭证由服务器端统一解析。返回 { content, loadedToolNames? }。 */
  getAssistantWorkbench: () => request<AssistantWorkbenchData>('/chat/runs/workbench'),
  getAttention: () => request<{items:Array<{id:string;title:string;detail:string;sessionId?:string;source:'run'|'delegation'|'notification';sourceId:string;at:number}>}>('/chat/runs/attention'),
  reviewChatRun: (id:string,data:{decision:'accepted'|'changes_requested';feedback?:string;delegationId?:string;expectedUpdatedAt:number}) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/review`,{method:'POST',body:JSON.stringify(data)}),
  answerChatQuestion: (id: string, data: { questionId: string; answer: string; expectedUpdatedAt: number }) =>
    request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/answer`, { method: 'POST', body: JSON.stringify(data) }),
  decideChannelSend: (id:string,data:{approvalId:string;hash:string;decision:'approve'|'reject';expectedUpdatedAt:number}) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/send-decision`,{method:'POST',body:JSON.stringify(data)}),
  decideShellCommand: (id:string,data:{approvalId:string;hash:string;decision:'approve'|'reject';expectedUpdatedAt:number}) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/shell-decision`,{method:'POST',body:JSON.stringify(data)}),
  reviseChatRun: (id:string) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/revise`,{method:'POST'}),
  listChatRuns: (sessionId: string) => request<{ runs: ChatRunSnapshot[] }>(`/chat/runs?sessionId=${encodeURIComponent(sessionId)}`),
  getChatRun: (id: string) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}`),
  stopChatRun: (id: string) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/stop`, { method: 'POST' }),
  stopChatRunRequest: (sessionId: string, requestId: string) => request<{ status: 'paused' | 'stopping' }>('/chat/runs/stop-request', { method: 'POST', body: JSON.stringify({ sessionId, requestId }) }),
  resumeChatRun: (id: string) => request<ChatRunSnapshot>(`/chat/runs/${encodeURIComponent(id)}/resume`, { method: 'POST' }),
  chatAgentStream: async (
    body: {
      messages: Array<{ role: string; content: string }>;
      providerId: string;
      modelId: string;
      scene?: string;
      computerContext?: string;
      taskSummary?: string;
      memory?: string;
      agentId?: string;
      referenceImagePaths?: string[];
      attachedFilePaths?: string[];
      loadedToolNames?: string[];
      sessionId?: string;
      requestId?: string;
      userMessage?: { content: string; images?: string[]; attachedFiles?: Array<{ name: string; path: string }> };
    },
    onToolEvent: (event: { type: string; id?: string; toolName?: string; input?: object; output?: unknown; error?: string; duration?: number }) => void,
    opts?: AbortSignal | { signal?: AbortSignal; onContentChunk?: (chunk: string) => void; onRunStarted?: (run: ChatRunStarted) => void;
      onPlan?: (update: Pick<ChatRunSnapshot, 'id' | 'updatedAt' | 'executionPlan'>) => void },
  ): Promise<ChatAgentResult> => {
    const optsObj = opts && typeof opts === 'object' && !('aborted' in opts) ? opts : { signal: opts as AbortSignal | undefined };
    const signal = optsObj.signal;
    let loadedToolNames: string[] | undefined;
    let result: ChatAgentResult | undefined;
    const res = await fetch(`${BASE}/chat/agent/stream`, {
      method: 'POST',
      headers: getDefaultHeaders(),
      body: JSON.stringify(body),
      signal,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err?.error || `HTTP ${res.status}`);
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error('无法读取流');
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split(/\n\n+/);
        buffer = parts.pop() ?? '';
        for (const block of parts) {
          let eventType = '';
          for (const line of block.split('\n')) {
            if (line.startsWith('event: ')) {
              eventType = line.slice(7).trim();
            } else if (line.startsWith('data: ') && eventType) {
              const data = line.slice(6);
              try {
                const obj = JSON.parse(data);
                if (eventType === 'run_started') {
                  optsObj.onRunStarted?.(obj);
                } else if (eventType === 'execution_plan') {
                  optsObj.onPlan?.(obj);
                } else if (eventType === 'tool_start') {
                  onToolEvent({ type: 'tool_start', id: obj.id, toolName: obj.toolName, input: obj.input });
                } else if (eventType === 'tool_complete') {
                  onToolEvent({
                    type: 'tool_complete',
                    id: obj.id,
                    toolName: obj.toolName,
                    output: obj.output,
                    error: obj.error,
                    duration: obj.duration,
                  });
                } else if (eventType === 'content_chunk' && typeof obj.content === 'string') {
                  optsObj.onContentChunk?.(obj.content);
                } else if (eventType === 'done') {
                  content = obj.content ?? '';
                  if (Array.isArray(obj.loadedToolNames)) loadedToolNames = obj.loadedToolNames;
                  result = { ...obj, content, loadedToolNames };
                } else if (eventType === 'error') {
                  throw new Error(obj.error || '未知错误');
                }
              } catch (e) {
                if (e instanceof SyntaxError) continue;
                throw e;
              }
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    if (!result && body.sessionId) throw new Error('连接已断开，任务可能仍在后台执行，请查看任务状态。');
    return result ?? (loadedToolNames?.length ? { content, loadedToolNames } : { content });
  },

  /** 流式聊天：支持 scene 注入主脑提示；凭证由服务器端统一解析。onChunk 每收到一段内容调用一次。可选 signal 用于中止请求。 */
  chatStream: async (
    body: {
      messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
      providerId: string;
      modelId: string;
      scene?: string;
      capabilities?: string;
      computerContext?: string;
      taskSummary?: string;
      memory?: string;
    },
    onChunk: (chunk: string) => void,
    signal?: AbortSignal,
  ): Promise<string> => {
    const res = await fetch(`${BASE}/chat`, {
      method: 'POST',
      headers: getDefaultHeaders(),
      body: JSON.stringify({ ...body, stream: true }),
      signal,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      const message = err?.error || `HTTP ${res.status}`;
      const detail = typeof err === 'object' ? JSON.stringify(err, null, 2) : String(err);
      logApiError({ path: `${BASE}/chat`, method: 'POST', status: res.status, message, detail });
      throw new Error(message);
    }
    const reader = res.body?.getReader();
    if (!reader) throw new Error('无法读取流');
    const decoder = new TextDecoder();
    let full = '';
    let buffer = '';
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.startsWith('data: ')) {
            const data = line.slice(6).trim();
            if (data === '[DONE]') continue;
            try {
              const parsed = JSON.parse(data) as { content?: string; error?: string };
              if (parsed.error) throw new Error(parsed.error);
              if (typeof parsed.content === 'string') {
                full += parsed.content;
                onChunk(parsed.content);
              }
            } catch (e) {
              if (e instanceof Error) throw e;
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
    return full;
  },

  /** 编辑器 Agent 流式写入：凭证由服务器端统一解析。后端流式推送到指定编辑器（通过 WebSocket editor_stream），先返回 202 接受请求 */
  editorAgentStream: (body: {
    windowId: string;
    instruction: string;
    providerId: string;
    modelId: string;
  }) =>
    request<{ ok: boolean; windowId: string }>('/chat/editor-agent-stream', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  // ── 用户与配置 API ──────────────────────────────────────

  /** 获取当前用户信息 */
  getMe: (options?: {signal?:AbortSignal}) =>
    request<{ id: string; displayName: string | null; email: string | null; createdAt: string; updatedAt: string }>('/users/me',options),

  /** 获取用户资料 */
  getUserProfile: () =>
    request<{ displayName: string | null; bio: string | null; timezone: string | null; language: string | null }>('/users/me/profile'),

  /** 更新用户资料 */
  updateUserProfile: (data: { displayName?: string; bio?: string | null; timezone?: string | null; language?: string | null }) =>
    request<{ success: boolean }>('/users/me/profile', {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),

  /** 获取所有用户配置 */
  getUserConfig: () => request<Record<string, unknown>>('/users/me/config'),

  /** 批量更新用户配置 */
  setUserConfig: (config: Record<string, unknown>) =>
    request<{ success: boolean }>('/users/me/config', {
      method: 'PUT',
      body: JSON.stringify(config),
    }),

  /** 拉取 IMAP 收件箱邮件，供邮件应用展示。需登录并配置 IMAP（设置→通知/邮件） */
  getEmailInbox: (limit = 20) =>
    request<{ ok: boolean; emails: Array<{ uid: number; from: string; subject: string; date?: string; text?: string; unseen?: boolean }>; error?: string }>(
      `/email/inbox?limit=${limit}`,
    ),

  /** R052 WhatsApp 状态 */
  getWhatsAppStatus: () =>
    request<{ ok: boolean; enabled: boolean; status: string; allowFrom: string[]; allowSelfChat?: boolean; proxy?: string; error?: string }>('/whatsapp/status'),

  /** R052 WhatsApp 系统代理检测（macOS）：返回当前系统代理 URL */
  getWhatsAppSystemProxy: () =>
    request<{ ok: boolean; proxy?: string; error?: string }>('/whatsapp/system-proxy'),

  /** R052 WhatsApp 登录，返回 QR 码或 alreadyConnected。可选传 proxy 覆盖当前配置 */
  whatsAppLogin: (proxy?: string) =>
    request<{ ok: boolean; qr?: string; alreadyConnected?: boolean; error?: string }>(
      '/whatsapp/login',
      { method: 'POST', body: JSON.stringify(proxy ? { proxy } : {}) },
    ),

  /** R052 WhatsApp 登出 */
  whatsAppLogout: () =>
    request<{ ok: boolean; message?: string; error?: string }>('/whatsapp/logout', { method: 'POST' }),

  /** R052 WhatsApp 收件箱 */
  getWhatsAppInbox: (limit = 20) =>
    request<{
      ok: boolean;
      messages: Array<{ id: string; fromJid: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }>;
      error?: string;
    }>(`/whatsapp/inbox?limit=${limit}`),

  // ── Telegram ──
  getTelegramStatus: () =>
    request<{ ok: boolean; enabled: boolean; status: string; botInfo?: { username?: string; id?: number }; allowFrom: string[]; dmPolicy?: string; error?: string }>('/telegram/status'),
  telegramConnect: () =>
    request<{ ok: boolean; error?: string }>('/telegram/connect', { method: 'POST' }),
  telegramDisconnect: () =>
    request<{ ok: boolean; error?: string }>('/telegram/disconnect', { method: 'POST' }),
  getTelegramInbox: (limit = 20) =>
    request<{ ok: boolean; messages: Array<{ id: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean }>; error?: string }>(`/telegram/inbox?limit=${limit}`),

  // ── Discord ──
  getDiscordStatus: () =>
    request<{ ok: boolean; enabled: boolean; status: string; botInfo?: { username?: string; id?: string }; allowFrom: string[]; dmPolicy?: string; error?: string }>('/discord/status'),
  discordConnect: () =>
    request<{ ok: boolean; error?: string }>('/discord/connect', { method: 'POST' }),
  discordDisconnect: () =>
    request<{ ok: boolean; error?: string }>('/discord/disconnect', { method: 'POST' }),
  getDiscordInbox: (limit = 20) =>
    request<{ ok: boolean; messages: Array<{ id: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean }>; error?: string }>(`/discord/inbox?limit=${limit}`),

  // ── Slack ──
  getSlackStatus: () =>
    request<{ ok: boolean; enabled: boolean; status: string; allowFrom: string[]; dmPolicy?: string; error?: string }>('/slack/status'),
  slackConnect: () =>
    request<{ ok: boolean; error?: string }>('/slack/connect', { method: 'POST' }),
  slackDisconnect: () =>
    request<{ ok: boolean; error?: string }>('/slack/disconnect', { method: 'POST' }),
  getSlackInbox: (limit = 20) =>
    request<{ ok: boolean; messages: Array<{ id: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean }>; error?: string }>(`/slack/inbox?limit=${limit}`),

  // ── QQ 渠道
  listQQProfiles: () => request<{accounts:QQProfile[]}>('/qq/accounts'),
  saveQQProfile: (body: Omit<QQProfile,'id'|'status'> & {secret:string;edit:boolean}) =>
    request<{id:string}>('/qq/accounts',{method:'POST',body:JSON.stringify(body)}),
  getQQStatus: (id='') =>
    request<{ ok: boolean; enabled: boolean; status: string; botInfo?: { id?: string; username?: string }; dmPolicy?: string; groupPolicy?: string; selfOpenid?: string | null; error?: string }>(qqPath('status',id)),
  qqConnect: (id='') =>
    request<{ ok: boolean; error?: string }>(qqPath('connect',id), { method: 'POST' }),
  qqDisconnect: () =>
    request<{ ok: boolean; error?: string }>('/qq/disconnect', { method: 'POST' }),
  getQQInbox: (limit = 20,id='') =>
    request<{ ok: boolean; messages: Array<{ id: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean }>; error?: string }>(`/qq/inbox?limit=${limit}&qqId=${encodeURIComponent(id)}`),
  qqSendMessage: (body: { qqId?:string; text: string; targetId?: string; targetType?: 'private' | 'group' }) =>
    request<{
      ok: boolean;
      message?: { id: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean };
      error?: string;
    }>(qqPath('send',body.qqId), { method: 'POST', body: JSON.stringify(body) }),

  /** 获取单个配置 */
  getUserConfigKey: (key: string) =>
    request<{ key: string; value: unknown }>(`/users/me/config/${key}`),

  /** 更新单个配置 */
  /** X 制作的小程序列表（按用户隔离） */
  createAppPreview: (appId:string) => request<{url:string;expiresAt:number}>('/apps/preview',{method:'POST',body:JSON.stringify({appId})}),
  getAppVersions: (appId:string) => request<{versions:Array<{id:string;name:string;createdAt:number}>}>(`/apps/${encodeURIComponent(appId)}/versions`),
  restoreAppVersion: (appId:string,versionId:string) => request<{app:{id:string;name:string;path:string}}>(`/apps/${encodeURIComponent(appId)}/versions/${encodeURIComponent(versionId)}/restore`,{method:'POST'}),
  createContentPreview: (content:string,mode:'html'|'react') => request<{url:string;expiresAt:number}>('/apps/preview',{method:'POST',body:JSON.stringify({content,mode})}),

  /** 节点：列表、令牌、任务 */
  listNodes: () => request<{ nodes: NodeInfo[] }>('/nodes'),
  createNodeEnrollToken: (name: string, labels: string[]) => request<{ token: string; expiresAt: number }>('/nodes/enroll-tokens', { method: 'POST', body: JSON.stringify({ name, labels }) }),
  removeNode: (id: string) => request<{ ok: boolean }>(`/nodes/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  listNodeTasks: () => request<{ tasks: NodeTaskInfo[] }>('/nodes/tasks'),
  getNodeTask: (id: string) => request<{ task: NodeTaskInfo }>(`/nodes/tasks/${encodeURIComponent(id)}`),
  createNodeTask: (node: string, goal: string) => request<{ task: NodeTaskInfo }>('/nodes/tasks', { method: 'POST', body: JSON.stringify({ node, goal }) }),
  answerNodeTask: (id: string, answer: string) => request<{ ok: boolean }>(`/nodes/tasks/${encodeURIComponent(id)}/answer`, { method: 'POST', body: JSON.stringify({ answer }) }),
  cancelNodeTask: (id: string) => request<{ ok: boolean }>(`/nodes/tasks/${encodeURIComponent(id)}/cancel`, { method: 'POST' }),

  /** 本人模型用量：总计、按模型、按天 */
  getModelUsage: (days?: number) =>
    request<{ since: number; totals: UsageTotals; byModel: Array<UsageTotals & { providerId: string; modelId: string }>; byDay: Array<UsageTotals & { day: string }> }>(`/usage/models${days ? `?days=${days}` : ''}`),

  /** 包注册表：已安装的包（应用/工具/技能）、内置后端插件、可安装目录 */
  listPackages: () =>
    request<{ packages: XPackageRecord[]; builtin: Array<{ id: string; name: string; description?: string; enabled: boolean; startupPolicy: string; permissions: string[] }> }>('/packages'),
  setPackageEnabled: (id: string, enabled: boolean) =>
    request<{ ok: boolean; package: XPackageRecord }>(`/packages/${encodeURIComponent(id)}/enabled`, { method: 'POST', body: JSON.stringify({ enabled }) }),
  removePackage: (id: string) =>
    request<{ ok: boolean }>(`/packages/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  searchPackageCatalog: (q: string) =>
    request<{ configured: boolean; packages: Array<{ id: string; name: string; description?: string; author?: string; catalog: string; versions: Array<{ version: string }> }> }>(`/packages/catalog?q=${encodeURIComponent(q)}`),

  getMiniApps: () =>
    request<{ apps: Array<{ id: string; name: string; path: string }> }>('/apps'),

  /** X 智能体管理：与 x.create_agent / x.list_agents 共用同一存储 */
  listAgents: () =>
    request<{
      agents: Array<{
        id: string;
        name: string;
        role?: string;
        systemPrompt: string;
        toolNames: string[];
        goalTemplate?: string;
        outputDescription?: string;
        node?: string;
        avatar?: string;
        signature?: string;
        greeting?: string;
        createdAt: number;
        updatedAt: number;
      }>;
    }>('/agents'),
  createAgent: (body: {
    name: string;
    system_prompt: string;
    tool_names?: string[];
    role?: string;
    goal_template?: string;
    output_description?: string;
    avatar?: string;
    signature?: string;
    greeting?: string;
  }) =>
    request<{
      agent: {
        id: string;
        name: string;
        role?: string;
        systemPrompt: string;
        toolNames: string[];
        goalTemplate?: string;
        outputDescription?: string;
        avatar?: string;
        signature?: string;
        greeting?: string;
        createdAt: number;
        updatedAt: number;
      };
      message: string;
    }>('/agents', { method: 'POST', body: JSON.stringify(body) }),
  updateAgent: (
    id: string,
    body: {
      name?: string;
      system_prompt?: string;
      tool_names?: string[];
      role?: string;
      goal_template?: string;
      output_description?: string;
      avatar?: string;
      signature?: string;
      greeting?: string;
      memory_enabled?: boolean;
      skill_ids?: string[];
      plugin_ids?: string[];
      mcp_server_ids?: string[];
      proactive_enabled?: boolean;
    },
  ) =>
    request<{
      agent: {
        id: string;
        name: string;
        role?: string;
        systemPrompt: string;
        toolNames: string[];
        goalTemplate?: string;
        outputDescription?: string;
        avatar?: string;
        signature?: string;
        greeting?: string;
        memoryEnabled?: boolean;
        skillIds?: string[];
        pluginIds?: string[];
        mcpServerIds?: string[];
        proactiveEnabled?: boolean;
        createdAt: number;
        updatedAt: number;
      };
      message: string;
    }>(`/agents/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  getAgentCapabilities: (id: string) =>
    request<{
      agent: {
        id: string;
        name: string;
        role?: string;
        systemPrompt: string;
        memoryEnabled?: boolean;
        skillIds?: string[];
        pluginIds?: string[];
        mcpServerIds?: string[];
        proactiveEnabled?: boolean;
      };
      memories: Array<{ id: string; content: string; category: string; createdAt: number }>;
      availableSkills: Array<{ id: string; name: string; description: string }>;
      availablePlugins: Array<{ id: string; name: string; description: string }>;
      availableMcpServers: Array<{ id: string; name: string; enabled: boolean }>;
    }>(`/agents/${encodeURIComponent(id)}/capabilities`),
  addAgentMemory: (id: string, body: { content: string; category?: 'fact' | 'preference' | 'decision' | 'note' }) =>
    request<{ memory: { id: string; content: string; category: string; createdAt: number } }>(
      `/agents/${encodeURIComponent(id)}/memories`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  deleteAgentMemory: (id: string, memId: string) =>
    request<{ ok: boolean }>(`/agents/${encodeURIComponent(id)}/memories/${encodeURIComponent(memId)}`, {
      method: 'DELETE',
    }),
  removeAgent: (id: string) =>
    request<{ message: string }>(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** AI 对话式生成/修改 Bot 好友草稿 */
  generateAgentDraft: (body: {
    description: string;
    currentDraft?: {
      name?: string;
      avatar?: string;
      role?: string;
      signature?: string;
      systemPrompt?: string;
      toolNames?: string[];
      greeting?: string;
    };
  }) =>
    request<{
      draft: {
        name: string;
        avatar: string;
        role: string;
        signature: string;
        systemPrompt: string;
        toolNames: string[];
        greeting: string;
        assistantNote: string;
        generatedBy: 'llm' | 'heuristic';
      };
    }>('/agents/generate-draft', { method: 'POST', body: JSON.stringify(body) }),
  /** 获取或创建某个 Bot 好友绑定的持久化聊天会话 */
  getOrCreateBotSession: (botId: string) =>
    request<{ sessionId: string; created: boolean }>(`/agents/${encodeURIComponent(botId)}/session`, {
      method: 'POST',
    }),

  // ── 主脑拉群协作（WorkGroups） ─────────────────────────────────
  listWorkGroups: () =>
    request<{
      groups: Array<{
        id: string;
        title: string;
        goal: string;
        status: 'running' | 'waiting_user' | 'completed' | 'failed';
        members: Array<{ id: string; name: string; avatar: string; role: string; kind: 'supervisor' | 'bot' | 'user' }>;
        plan: Array<{
          toolCalls?: ToolCallRecord[];
          id: string;
          botId: string;
          botName: string;
          botAvatar: string;
          botRole: string;
          task: string;
          status: 'pending' | 'running' | 'waiting_user' | 'done' | 'failed';
          output?: string;
        }>;
        messages: Array<{
          id: string;
          groupId: string;
          stepId?: string;
          toolCalls?: ToolCallRecord[];
          senderId: string;
          senderName: string;
          senderAvatar: string;
          senderKind: 'supervisor' | 'bot' | 'user' | 'system';
          type: string;
          content: string;
          options?: string[];
          createdAt: number;
        }>;
        pendingDecision: {
          id: string;
          stepId: string;
          question: string;
          context?: string;
          options?: string[];
          selectionMode?: 'single' | 'multiple';
          askedByBotName?: string;
          notifiedChannels: string[];
          createdAt: number;
        } | null;
        createdAt: number;
        updatedAt: number;
      }>;
    }>('/im/groups'),
  getWorkGroup: (groupId: string) =>
    request<{
      group: Awaited<ReturnType<typeof api.listWorkGroups>>['groups'][number];
    }>(`/im/groups/${encodeURIComponent(groupId)}`),
  createWorkGroup: (body: { goal: string; title?: string; botIds?: string[] }) =>
    request<{
      group: Awaited<ReturnType<typeof api.listWorkGroups>>['groups'][number];
    }>('/im/groups', { method: 'POST', body: JSON.stringify(body) }),
  workGroupQQ: (groupId: string, revoke = false) =>
    request<{ command?: string; revoked?: boolean }>(`/im/groups/${encodeURIComponent(groupId)}/qq`, {
      method: 'POST', body: JSON.stringify({ revoke }),
    }),
  replyWorkGroup: (groupId: string, content: string) =>
    request<{
      group: Awaited<ReturnType<typeof api.listWorkGroups>>['groups'][number];
    }>(`/im/groups/${encodeURIComponent(groupId)}/reply`, { method: 'POST', body: JSON.stringify({ content }) }),
  deleteWorkGroup: (groupId: string) =>
    request<{ ok: boolean }>(`/im/groups/${encodeURIComponent(groupId)}`, { method: 'DELETE' }),

  /** X 智能体团队：与 x.create_team / x.list_teams / x.run_team 共用同一存储 */
  listTeams: () =>
    request<{ teams: Array<{ id: string; name: string; agentIds: string[]; createdAt: number; updatedAt: number }> }>('/teams'),
  createTeam: (body: { name: string; agent_ids: string[] }) =>
    request<{ team: { id: string; name: string; agentIds: string[]; createdAt: number; updatedAt: number }; message: string }>('/teams', { method: 'POST', body: JSON.stringify(body) }),
  updateTeam: (id: string, body: { name?: string; agent_ids?: string[] }) =>
    request<{ team: { id: string; name: string; agentIds: string[]; createdAt: number; updatedAt: number }; message: string }>(`/teams/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  removeTeam: (id: string) =>
    request<{ message: string }>(`/teams/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** X 智能体群组：与 x.create_group / x.list_groups / x.run_group 共用同一存储 */
  listGroups: () =>
    request<{ groups: Array<{ id: string; name: string; agentIds: string[]; createdAt: number; updatedAt: number }> }>('/groups'),
  createGroup: (body: { name: string; agent_ids?: string[] }) =>
    request<{ group: { id: string; name: string; agentIds: string[]; createdAt: number; updatedAt: number }; message: string }>('/groups', { method: 'POST', body: JSON.stringify(body) }),
  updateGroup: (id: string, body: { name?: string; agent_ids?: string[] }) =>
    request<{ group: { id: string; name: string; agentIds: string[]; createdAt: number; updatedAt: number }; message: string }>(`/groups/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  removeGroup: (id: string) =>
    request<{ message: string }>(`/groups/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  /** 请求停止当前用户正在执行的群组任务（x.run_group 会在每名成员间检查） */
  cancelGroupRun: () =>
    request<{ success: boolean; message?: string }>('/x/cancel-group-run', { method: 'POST' }),

  /** 群组执行记录（对话与工作过程），可选按 groupId 筛选 */
  getGroupRunHistory: (params?: { groupId?: string; limit?: number }) => {
    const q = new URLSearchParams();
    if (params?.groupId) q.set('groupId', params.groupId);
    if (params?.limit != null) q.set('limit', String(params.limit));
    const query = q.toString();
    return request<{ runs: Array<{ id: string;runId?:string;sessionId?:string;status?:ChatRunSnapshot['status'];canResume?:boolean; groupId: string; groupName: string; goal: string; results: Array<{ agentId: string; agentName: string; content: string }>; cancelled?: boolean; createdAt: number }> }>(
      `/x/group-run-history${query ? `?${query}` : ''}`,
    );
  },

  setUserConfigKey: (key: string, value: unknown) =>
    request<{ success: boolean; value?: unknown }>(`/users/me/config/${key}`, {
      method: 'PUT',
      body: JSON.stringify({ value }),
    }),

  /** 从提供商 baseUrl 导入模型列表（服务端代理，避免 CORS） */
  importLLMModels: (baseUrl: string, apiKey?: string, providerId?: string) =>
    request<{ models: Array<{ id: string; name?: string }> }>('/llm/import-models', {
      method: 'POST',
      body: JSON.stringify({ baseUrl, apiKey: apiKey ?? '', providerId }),
    }),

  // ── 搜索 API ─────────────────────────────────────────
  testSearchProvider: (provider: string, apiKey: string) =>
    request<{ ok: boolean; error?: string }>('/search/test', {
      method: 'POST',
      body: JSON.stringify({ provider, apiKey }),
    }),

  // ── 聊天会话 API（云端持久化）──────────────────────────

  /** 获取会话列表；scene 可选：x_direct（仅 X 主脑）、normal_chat（仅 AI 助手） */
  listChatSessions: (limit = 50, scene?: string) =>
    request<Array<{ id: string; title: string | null; createdAt: string; updatedAt: string; tags: string[]; isPinned?: boolean; isArchived?: boolean; summary?: string | null; parentSessionId?: string | null; preview?: string | null }>>(
      scene ? `/chat/sessions?limit=${limit}&scene=${encodeURIComponent(scene)}` : `/chat/sessions?limit=${limit}`,
    ),

  /** 创建新会话；scene 可选：x_direct（X 主脑）、normal_chat（AI 助手） */
  createChatSession: (title?: string, scene?: string) =>
    request<{ id: string; title: string | null; createdAt: string; updatedAt: string; tags: string[]; isArchived?: boolean }>(
      '/chat/sessions',
      { method: 'POST', body: JSON.stringify({ title, scene }) },
    ),

  /** 获取会话详情 */
  getChatSession: (sessionId: string) =>
    request<{ id: string; title: string | null; createdAt: string; updatedAt: string }>(
      `/chat/sessions/${sessionId}`,
    ),

  /** 搜索会话内的消息 */
  searchChatMessages: (sessionId: string, q: string) =>
    request<Array<{ id: string; role: string; content: string; createdAt: string; snippet: string }>>(
      `/chat/sessions/${sessionId}/messages/search?q=${encodeURIComponent(q)}`,
    ),

  /** 更新会话标题 */
  updateChatSessionTitle: (sessionId: string, title: string) =>
    request<{ success: boolean }>(`/chat/sessions/${sessionId}`, {
      method: 'PUT',
      body: JSON.stringify({ title }),
    }),

  /** 使用 LLM 生成会话标题（仅当标题为空时） */
  generateSessionTitle: (sessionId: string, providerId: string, modelId: string, baseUrl?: string, apiKey?: string) =>
    request<{ title: string }>(`/chat/sessions/${sessionId}/title`, {
      method: 'POST',
      body: JSON.stringify({ providerId, modelId, baseUrl, apiKey }),
    }),

  /** 创建分支会话（复制所有消息） */
  forkChatSession: (sessionId: string) =>
    request<{ id: string; title: string | null; createdAt: string; updatedAt: string; tags: string[]; summary: string | null; parentSessionId: string | null }>(
      `/chat/sessions/${sessionId}/branch`,
      { method: 'POST' },
    ),

  /** 获取会话上下文统计（消息数、估算token数、占用百分比） */
  getSessionContextStats: (sessionId: string) =>
    request<{
      messageCount: number;
      estimatedTokens: number;
      estimatedChars: number;
      modelContextLimit: number;
      usagePercent: number;
      treemapData: Array<{ name: string; value: number; chars: number; children: unknown[] }>;
      breakdown: {
        system: { tokens: number; chars: number };
        user: { tokens: number; chars: number };
        assistant: { tokens: number; chars: number };
        toolCalls: { tokens: number; chars: number };
      };
    }>(
      `/chat/sessions/${sessionId}/context-stats`,
    ),

  generateSessionSummary: (sessionId: string, providerId: string, modelId: string, baseUrl?: string, apiKey?: string) =>
    request<{ summary: string }>(`/chat/sessions/${sessionId}/summary`, {
      method: 'PATCH',
      body: JSON.stringify({ providerId, modelId, baseUrl, apiKey }),
    }),

  /** LLM 自动分析会话内容并打标签 */
  autoTagSession: (sessionId: string, providerId: string, modelId: string, baseUrl?: string, apiKey?: string, merge = true) =>
    request<{ tags: string[] }>(`/chat/sessions/${sessionId}/auto-tag`, {
      method: 'PATCH',
      body: JSON.stringify({ providerId, modelId, baseUrl, apiKey, merge }),
    }),

  /** 置顶/取消置顶会话 */
  pinChatSession: (sessionId: string, pinned: boolean) =>
    request<{ success: boolean; pinned: boolean }>(`/chat/sessions/${sessionId}/pin`, {
      method: 'PATCH',
      body: JSON.stringify({ pinned }),
    }),

  /** 删除会话 */
  deleteChatSession: (sessionId: string) =>
    request<{ success: boolean }>(`/chat/sessions/${sessionId}`, { method: 'DELETE' }),

  /** 创建提醒（定时消息） */
  createReminder: (message: string, at: string | number, sessionId?: string) =>
    request<{ id: string; intent: string; runAt: number; runAtISO: string; sessionId?: string }>('/reminders', {
      method: 'POST',
      body: JSON.stringify({ message, at, sessionId }),
    }),

  /** 删除提醒 */
  deleteReminder: (id: string) =>
    request<{ success: boolean }>(`/reminders/${id}`, { method: 'DELETE' }),

  /** 更新消息表情反应 */
  setMessageReaction: (msgId: string, reactions: Record<string, boolean>) =>
    request<ReactionResponse>(`/chat/messages/${msgId}/reactions`, {
      method: 'PATCH',
      body: JSON.stringify({ reactions }),
    }),

  /** 更新消息内容（用于消息编辑） */
  updateChatMessage: (msgId: string, content: string) =>
    request<{ success: boolean }>(`/chat/messages/${msgId}`, {
      method: 'PATCH',
      body: JSON.stringify({ content }),
    }),

  /** 执行代码（Python/JavaScript/Bash）并返回输出 */
  executeCode: (code: string, language: string) =>
    request<{ stdout: string; stderr: string; exitCode: number }>('/code/exec', {
      method: 'POST',
      body: JSON.stringify({ code, language }),
    }),

  /** 收藏/取消收藏消息 */
  setMessageBookmark: (msgId: string, bookmarked: boolean) =>
    request<{ success: boolean; bookmarked: boolean }>(`/chat/sessions/messages/${msgId}/bookmark`, {
      method: 'PATCH',
      body: JSON.stringify({ bookmarked }),
    }),

  /** 获取当前用户所有会话中被收藏的消息 */
  getBookmarkedMessages: (limit = 100) =>
    request<
      Array<{
        id: string;
        sessionId: string;
        role: string;
        content: string;
        toolCalls?: unknown;
        images?: string[];
        reactions?: Record<string, boolean>;
        bookmarked: boolean;
        createdAt: string;
      }>
    >(`/chat/sessions/bookmarks?limit=${limit}`),

  /** 跨会话全文搜索消息 */
  searchMessages: (q: string, limit = 50) =>
    request<
      Array<{
        id: string;
        sessionId: string;
        sessionTitle: string | null;
        role: string;
        content: string;
        snippet: string;
        createdAt: string;
      }>
    >(`/chat/sessions/search?q=${encodeURIComponent(q)}&limit=${limit}`),

  /** 从指定消息分支创建新会话 */
  branchSession: (messageId: string) =>
    request<{ id: string; title: string; createdAt: string }>('/chat/sessions/branch', {
      method: 'POST',
      body: JSON.stringify({ messageId }),
    }),

  /** 生成会话分享链接（7天有效期） */
  shareChatSession: (sessionId: string) =>
    request<{ token: string; expiresAt: number }>(`/chat/sessions/${sessionId}/share`, { method: 'POST' }),

  /** 获取当前用户的提醒列表 */
  listReminders: () =>
    request<{ reminders: Array<{ id: string; name?: string; intent: string; runAt: number; runAtISO: string; sessionId?: string; cron?: string }> }>('/reminders'),

  /** 获取会话消息 */
  getChatMessages: (sessionId: string, limit = 200) =>
    request<
      Array<{
        id: string;
        role: string;
        content: string;
        toolCalls?: unknown;
        images?: string[];
        attachedFiles?: Array<{ name: string; path: string }>;
        reactions?: Record<string, boolean>;
        bookmarked?: boolean;
        createdAt: string;
      }>
    >(`/chat/sessions/${sessionId}/messages?limit=${limit}`),

  /** 导出会话（Markdown） */
  exportChatSessionMarkdown: (sessionId: string) => {
    return `${window.location.origin}/api/chat/sessions/${sessionId}/export?format=markdown`;
  },

  /** 导出会话（JSON） */
  exportChatSessionJson: (sessionId: string) => {
    return `${window.location.origin}/api/chat/sessions/${sessionId}/export?format=json`;
  },

  /** 导出会话（HTML） */
  exportChatSessionHtml: (sessionId: string) => {
    return `${window.location.origin}/api/chat/sessions/${sessionId}/export?format=html`;
  },

  /** 导出会话（PDF）- 生成并下载 PDF 文件 */
  exportChatSessionPdf: async (sessionId: string) => {
    const res = await fetch('/api/code/chat-export-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': getUserId() },
      body: JSON.stringify({ sessionId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Download failed' }));
      throw new Error(err.error || 'PDF download failed');
    }
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `conversation-${sessionId}.pdf`;
    link.click();
    URL.revokeObjectURL(link.href);
  },

  /** 导出会话（DOCX）- 生成并下载 Word 文档 */
  exportChatSessionDocx: async (sessionId: string) => {
    const res = await fetch('/api/code/chat-export-docx', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-User-Id': getUserId() },
      body: JSON.stringify({ sessionId }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: 'Download failed' }));
      throw new Error(err.error || 'DOCX download failed');
    }
    const blob = await res.blob();
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `conversation-${sessionId}.docx`;
    link.click();
    URL.revokeObjectURL(link.href);
  },

  /** 归档会话 */
  archiveSession: (sessionId: string) =>
    request<{ success: boolean; is_archived: boolean }>(`/chat/sessions/${sessionId}/archive`, {
      method: 'PATCH',
      body: JSON.stringify({}),
    }),

  /** 取消归档会话 */
  unarchiveSession: (sessionId: string) =>
    request<{ success: boolean; is_archived: boolean }>(`/chat/sessions/${sessionId}/unarchive`, {
      method: 'PATCH',
      body: JSON.stringify({}),
    }),

  /** 获取已归档会话列表 */
  getArchivedSessions: (limit = 50) =>
    request<Array<{ id: string; title: string; createdAt: string; updatedAt: string; tags: string[]; isPinned: boolean; isArchived: boolean }>>(
      `/chat/sessions/archived?limit=${limit}`,
    ),

  /** 更新会话标签 */
  updateSessionTags: (sessionId: string, tags: string[]) =>
    request<{ success: boolean; tags: string[] }>(`/chat/sessions/${sessionId}/tags`, {
      method: 'PATCH',
      body: JSON.stringify({ tags }),
    }),

  /** 追加消息到会话。images: 图片路径或 URL；attachedFiles: 用户附带文档 [{ name, path }] */
  addChatMessage: (
    sessionId: string,
    role: string,
    content: string,
    toolCalls?: unknown,
    images?: string[],
    attachedFiles?: Array<{ name: string; path: string }>,
  ) =>
    request<{
      id: string;
      role: string;
      content: string;
      toolCalls?: unknown;
      images?: string[];
      attachedFiles?: Array<{ name: string; path: string }>;
      createdAt: string;
    }>(`/chat/sessions/${sessionId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ role, content, toolCalls, images, attachedFiles }),
    }),

  /** 删除单条消息 */
  deleteChatMessage: (sessionId: string, messageId: string) =>
    request<{ success: boolean }>(`/chat/sessions/${sessionId}/messages/${messageId}`, {
      method: 'DELETE',
    }),

  // ── 服务器管理 ──────────────────────────────────
  
  listServers: () =>
    request<{
      count: number;
      servers: Array<{
        serverId: string;
        name: string;
        host: string;
        port: number;
        username: string;
        authType: 'password' | 'privateKey';
        description?: string;
        tags?: string[];
        createdAt: string;
      }>;
    }>('/servers'),

  addServer: (data: {
    name: string;
    host: string;
    port?: number;
    username: string;
    authType: 'password' | 'privateKey';
    password?: string;
    privateKey?: string;
    passphrase?: string;
    description?: string;
    tags?: string[];
  }) =>
    request<{
      serverId: string;
      name: string;
      host: string;
      port: number;
      username: string;
      message: string;
    }>('/servers', {
      method: 'POST',
      body: JSON.stringify(data),
    }),

  updateServer: (serverId: string, data: {
    name?: string;
    host?: string;
    port?: number;
    username?: string;
    authType?: 'password' | 'privateKey';
    password?: string;
    privateKey?: string;
    passphrase?: string;
    description?: string;
    tags?: string[];
  }) =>
    request<{ success: boolean }>(`/servers/${serverId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),

  deleteServer: (serverId: string) =>
    request<{ success: boolean }>(`/servers/${serverId}`, { method: 'DELETE' }),

  testServerConnection: (serverId: string) =>
    request<{
      serverId: string;
      success: boolean;
      message: string;
      duration: number;
    }>(`/servers/${serverId}/test`, { method: 'POST' }),

  // Admin（需管理员权限）
  adminCheck: () => request<{ admin: boolean }>('/admin/check'),
  adminListUsers: (params?: { limit?: number; offset?: number; search?: string }) => {
    const q = new URLSearchParams();
    if (params?.limit != null) q.set('limit', String(params.limit));
    if (params?.offset != null) q.set('offset', String(params.offset));
    if (params?.search) q.set('search', params.search);
    return request<{
      users: Array<{
        id: string;
        displayName: string | null;
        email: string | null;
        createdAt: string;
        updatedAt: string;
        banned: boolean;
        planId?: string;
        planStatus?: string | null;
        limits?: { aiCallsLimit: number; storageLimit: number; concurrentTasksLimit: number } | null;
        usage?: { aiCalls: number; storage: number; tasks: number } | null;
      }>;
      total: number;
    }>(`/admin/users?${q.toString()}`);
  },
  adminGetUser: (userId: string) =>
    request<{ id: string; displayName: string | null; email: string | null; createdAt: string; updatedAt: string; banned: boolean }>(`/admin/users/${encodeURIComponent(userId)}`),
  adminBanUser: (userId: string) =>
    request<{ success: boolean; banned: boolean }>(`/admin/users/${encodeURIComponent(userId)}/ban`, { method: 'POST' }),
  adminUnbanUser: (userId: string) =>
    request<{ success: boolean; banned: boolean }>(`/admin/users/${encodeURIComponent(userId)}/unban`, { method: 'POST' }),
  adminSetUserPlan: (userId: string, planId: string, billingCycle?: 'monthly' | 'yearly') =>
    request<{ success: boolean; planId: string; billingCycle: string }>(`/admin/users/${encodeURIComponent(userId)}/plan`, {
      method: 'POST',
      body: JSON.stringify({ planId, billingCycle: billingCycle ?? 'monthly' }),
    }),
  adminGetPlans: () =>
    request<{ plans: Array<{ id: string; name: string; displayNameEn: string; displayNameZh: string; aiCallsLimit: number; storageLimit: number; concurrentTasksLimit: number }> }>('/admin/plans'),
  adminStats: () =>
    request<{ totalUsers: number; totalTasks: number }>('/admin/stats'),
  adminConfig: () =>
    request<{ allowRegister: boolean }>('/admin/config'),

  // ── 系统健康 ────────────────────────────────────────────────

  /** 获取完整系统健康状态（管理员） */
  systemHealthGet: () =>
    request<{
      uptime: number;
      memory: {
        heapUsed: number;
        heapTotal: number;
        rss: number;
        systemTotal: number;
        systemFree: number;
        systemUsedPercent: number;
        heapUsedPercent: number;
      };
      cpu: { loadavg: number[]; cores: number };
      tasks: { total: number; pending: number; running: number; completed: number; failed: number };
      database: { dialect: string; status: string; error?: string };
      disk: Array<{ mount: string; total: number; free: number; usedPercent: number }>;
      version: string;
      pid: number;
      timestamp: number;
    }>('/admin/health'),

  /** 获取快速系统统计（低开销） */
  systemHealthStats: () =>
    request<{
      uptime: number;
      memoryUsedPercent: number;
      systemUsedPercent: number;
      loadavg1m: number;
      cores: number;
      tasks: { total: number; pending: number; running: number };
      dbStatus: string;
      disk: Array<{ mount: string; total: number; free: number; usedPercent: number }>;
    }>('/admin/health/stats'),

  // ── Lifecycle Hooks ─────────────────────────────────────────────

  hooksList: () =>
    request<Array<{
      id: string; userId: string; name: string; hookPoint: string;
      url: string; enabled: boolean; failureMode: string;
      timeoutMs: number; headers: Record<string, string>; priority: number;
      createdAt: number; updatedAt: number;
    }>>('/hooks'),

  hooksCreate: (params: {
    name: string; hookPoint: string; url: string;
    enabled?: boolean; failureMode?: string; timeoutMs?: number;
    headers?: Record<string, string>; priority?: number;
  }) =>
    request<{
      id: string; userId: string; name: string; hookPoint: string;
      url: string; enabled: boolean; failureMode: string;
      timeoutMs: number; headers: Record<string, string>; priority: number;
      createdAt: number; updatedAt: number;
    }>('/hooks', { method: 'POST', body: JSON.stringify(params) }),

  hooksUpdate: (id: string, params: {
    name?: string; hookPoint?: string; url?: string;
    enabled?: boolean; failureMode?: string; timeoutMs?: number;
    headers?: Record<string, string>; priority?: number;
  }) =>
    request<{
      id: string; userId: string; name: string; hookPoint: string;
      url: string; enabled: boolean; failureMode: string;
      timeoutMs: number; headers: Record<string, string>; priority: number;
      createdAt: number; updatedAt: number;
    }>(`/hooks/${id}`, { method: 'PUT', body: JSON.stringify(params) }),

  hooksDelete: (id: string) =>
    request<{ message: string }>(`/hooks/${id}`, { method: 'DELETE' }),

  hooksToggle: (id: string, enabled: boolean) =>
    request<{
      id: string; userId: string; name: string; hookPoint: string;
      url: string; enabled: boolean; failureMode: string;
      timeoutMs: number; headers: Record<string, string>; priority: number;
      createdAt: number; updatedAt: number;
    }>(`/hooks/${id}/toggle`, { method: 'POST', body: JSON.stringify({ enabled }) }),

  // ── LLM Council ───────────────────────────────────────────────

  councilQuery: (params: {
    prompt: string;
    context?: string;
    models: Array<{ providerId: string; modelId: string }>;
    synthesisPrompt?: string;
  }) =>
    request<{
      success: boolean;
      data?: {
        results: Array<{
          providerId: string;
          modelId: string;
          response: string;
          error?: string;
          elapsedMs: number;
        }>;
        synthesis?: string;
      };
      error?: string;
    }>('/llm/council', { method: 'POST', body: JSON.stringify(params) }),

  // ── Audit Log ────────────────────────────────────────────────

  auditLogQuery: (params?: {
    taskId?: string; type?: string; riskLevel?: string;
    startTime?: number; endTime?: number; limit?: number; offset?: number;
  }) => {
    const qs = params
      ? '?' + Object.entries(params)
          .filter(([, v]) => v !== undefined && v !== null && v !== '')
          .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`)
          .join('&')
      : '';
    return request<{
      data: Array<{
        id: string; userId: string | null; taskId: string; stepId: string | null;
        type: string; intent: string | null; action: string | null; result: string | null;
        riskLevel: string | null; metadata: Record<string, unknown> | null; createdAt: number;
      }>;
      meta: { total: number; limit: number; offset: number };
    }>(`/audit-log${qs}`);
  },

  auditLogStats: () =>
    request<{ data: { total: number; byType: Record<string, number> } }>('/audit-log/stats'),

  // ── Notifications ───────────────────────────────────────────────

  getNotifications: async (options?: { limit?: number; includeRead?: boolean }) => {
    const params = new URLSearchParams();
    if (options?.limit) params.set('limit', String(options.limit));
    if (options?.includeRead) params.set('includeRead', 'true');
    const qs = params.toString();
    const result=await request<Array<{
        id: string; userId: string; type: string; title: string; body: string | null;
        link: string | null; read: boolean; createdAt: number; expiresAt: number | null;
      }>>(`/notifications${qs ? '?' + qs : ''}`);
    if(!Array.isArray(result))throw new Error('通知数据格式暂不可用');return result;
  },

  getUnreadNotificationCount: async () => {
    const result=await request<{count:number}>('/notifications/unread-count');
    if(!result||!Number.isSafeInteger(result.count)||result.count<0)throw new Error('通知计数格式暂不可用');return result;
  },

  markNotificationRead: (id: string) =>
    request<{ success: boolean }>(`/notifications/${encodeURIComponent(id)}/read`, { method: 'PATCH' }),

  markAllNotificationsRead: () =>
    request<{ success: boolean }>('/notifications/mark-all-read', { method: 'POST' }),

  deleteNotification: (id: string) =>
    request<{ success: boolean }>(`/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ── Usage Analytics ────────────────────────────────────────────────

  getUsageOverview: (days = 30) =>
    request<{
      data: {
        period: { days: number; start: number; end: number };
        aiCalls: number;
        tasks: { total: number; completed: number; failed: number };
        byResourceType: Array<{ type: string; total: number }>;
        dailyApiCalls: Array<{ date: string; count: number }>;
        dailyTaskCounts: Array<{ date: string; count: number; status: string }>;
        recentTasks: Array<{ id: string; title: string; status: string; createdAt: string; updatedAt: string }>;
      };
    }>(`/admin/usage/overview?days=${days}`),

  getUsageSummary: (days = 7) =>
    request<{
      data: {
        period: { days: number; label: string };
        current: { aiCalls: number; tasks: number; completedTasks: number };
        previous: { aiCalls: number; tasks: number; completedTasks: number };
        trends: { aiCalls: number; tasks: number; completedTasks: number };
      };
    }>(`/admin/usage/summary?days=${days}`),

  getUsageDaily: (days = 30) =>
    request<{
      data: {
        period: { days: number; start: number; end: number };
        daily: Array<{
          date: string; aiCalls: number; tasks: number;
          completedTasks: number; failedTasks: number;
        }>;
      };
    }>(`/admin/usage/daily?days=${days}`),

  getUsageTasks: (days = 30) =>
    request<{
      data: {
        period: { days: number; start: number; end: number };
        byStatus: Array<{ status: string; count: number }>;
        byDomain: Array<{ domain: string; count: number }>;
        topTasks: Array<{ id: string; title: string; domain: string; status: string; createdAt: string; updatedAt: string }>;
        avgTasksPerDay: number;
      };
    }>(`/admin/usage/tasks?days=${days}`),

  // ── Do Not Disturb ────────────────────────────────────────────────

  getDndPreferences: async () => {
    const result=await request<{enabled:boolean;quietHoursStart:string|null;quietHoursEnd:string|null}>('/notifications/dnd');
    if(!result||typeof result.enabled!=='boolean'||![result.quietHoursStart,result.quietHoursEnd].every(value=>value===null||typeof value==='string'))throw new Error('免打扰设置格式暂不可用');return result;
  },

  setDndPreferences: (prefs: { enabled?: boolean; quietHoursStart?: string | null; quietHoursEnd?: string | null }) =>
    request<{ success: boolean }>('/notifications/dnd', { method: 'PUT', body: JSON.stringify(prefs) }),

  // ── Calendar Events ────────────────────────────────────────────────

  calendarListEvents: (params?: { year?: number; month?: number }) => {
    const q = new URLSearchParams();
    if (params?.year != null) q.set('year', String(params.year));
    if (params?.month != null) q.set('month', String(params.month));
    const qs = q.toString();
    return request<Array<{
      id: string; title: string; description: string | null;
      startTime: number; endTime: number | null; allDay: boolean; color: string;
      createdAt: string; updatedAt: string;
    }>>(`/calendar/events${qs ? `?${qs}` : ''}`);
  },

  calendarCreateEvent: (params: {
    title: string; description?: string; startTime: number; endTime?: number | null; allDay?: boolean; color?: string;
  }) =>
    request<{
      id: string; title: string; description: string | null;
      startTime: number; endTime: number | null; allDay: boolean; color: string;
      createdAt: string; updatedAt: string;
    }>('/calendar/events', { method: 'POST', body: JSON.stringify(params) }),

  calendarUpdateEvent: (id: string, fields: {
    title?: string; description?: string; startTime?: number; endTime?: number | null; allDay?: boolean; color?: string;
  }) =>
    request<{
      id: string; title: string; description: string | null;
      startTime: number; endTime: number | null; allDay: boolean; color: string;
      createdAt: string; updatedAt: string;
    }>(`/calendar/events/${id}`, { method: 'PUT', body: JSON.stringify(fields) }),

  calendarDeleteEvent: (id: string) =>
    request<void>(`/calendar/events/${id}`, { method: 'DELETE' }),

  // ── Quick Notes ──────────────────────────────────────────────────

  notesList: () =>
    request<Array<{
      id: string; title: string; content: string; color: string;
      pinned: boolean; createdAt: string; updatedAt: string;
    }>>('/notes'),

  notesCreate: (params: { title?: string; content?: string; color?: string; pinned?: boolean }) =>
    request<{
      id: string; title: string; content: string; color: string;
      pinned: boolean; createdAt: string; updatedAt: string;
    }>('/notes', { method: 'POST', body: JSON.stringify(params) }),

  notesUpdate: (id: string, fields: { title?: string; content?: string; color?: string; pinned?: boolean }) =>
    request<{
      id: string; title: string; content: string; color: string;
      pinned: boolean; createdAt: string; updatedAt: string;
    }>(`/notes/${id}`, { method: 'PUT', body: JSON.stringify(fields) }),

  notesDelete: (id: string) =>
    request<void>(`/notes/${id}`, { method: 'DELETE' }),

  // ── Bookmarks ──────────────────────────────────────────────────

  bookmarksList: (options?: { folder?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (options?.folder) params.set('folder', options.folder);
    if (options?.search) params.set('search', options.search);
    const qs = params.toString();
    return request<Array<{
      id: string; title: string; url: string; description: string | null;
      folder: string; tags: string[]; favicon: string | null;
      createdAt: string; updatedAt: string;
    }>>(`/bookmarks${qs ? `?${qs}` : ''}`);
  },

  bookmarksCreate: (params: {
    title?: string; url?: string; description?: string; folder?: string; tags?: string[]; favicon?: string;
  }) =>
    request<{
      id: string; title: string; url: string; description: string | null;
      folder: string; tags: string[]; favicon: string | null;
      createdAt: string; updatedAt: string;
    }>('/bookmarks', { method: 'POST', body: JSON.stringify(params) }),

  bookmarksUpdate: (id: string, fields: {
    title?: string; url?: string; description?: string | null; folder?: string; tags?: string[]; favicon?: string | null;
  }) =>
    request<{
      id: string; title: string; url: string; description: string | null;
      folder: string; tags: string[]; favicon: string | null;
      createdAt: string; updatedAt: string;
    }>(`/bookmarks/${id}`, { method: 'PUT', body: JSON.stringify(fields) }),

  bookmarksDelete: (id: string) =>
    request<void>(`/bookmarks/${id}`, { method: 'DELETE' }),

  // ── Reading List ─────────────────────────────────────────────────
  readingListList: (options?: { status?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (options?.status) params.set('status', options.status);
    if (options?.search) params.set('search', options.search);
    const qs = params.toString();
    return request<Array<{
      id: string; title: string; author: string | null; url: string | null;
      notes: string | null; priority: string | null; status: string | null;
      rating: number | null; tags: string[]; source: string | null;
      createdAt: string; updatedAt: string;
    }>>(`/reading-list${qs ? `?${qs}` : ''}`);
  },

  readingListCreate: (data: {
    title: string; author?: string; url?: string; notes?: string;
    priority?: string; status?: string; rating?: number; tags?: string[]; source?: string;
  }) =>
    request<{
      id: string; title: string; author: string | null; url: string | null;
      notes: string | null; priority: string | null; status: string | null;
      rating: number | null; tags: string[]; source: string | null;
      createdAt: string; updatedAt: string;
    }>('/reading-list', { method: 'POST', body: JSON.stringify(data) }),

  readingListUpdate: (id: string, data: {
    title?: string; author?: string | null; url?: string | null; notes?: string | null;
    priority?: string | null; status?: string | null; rating?: number | null; tags?: string[]; source?: string | null;
  }) =>
    request<{
      id: string; title: string; author: string | null; url: string | null;
      notes: string | null; priority: string | null; status: string | null;
      rating: number | null; tags: string[]; source: string | null;
      createdAt: string; updatedAt: string;
    }>(`/reading-list/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),

  readingListDelete: (id: string) =>
    request<void>(`/reading-list/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // ── Changelog ────────────────────────────────────────────────────
  changelogList: (options?: { year?: number }) => {
    const params = new URLSearchParams();
    if (options?.year) params.set('year', String(options.year));
    const qs = params.toString();
    return request<Array<{
      id: string; version: string; title: string; titleEn: string | null;
      content: string; contentEn: string | null; tags: string[];
      releasedAt: string | null; createdAt: string;
    }>>(`/changelog${qs ? `?${qs}` : ''}`);
  },

  changelogCreate: (data: {
    version: string; title: string; titleEn?: string; content: string;
    contentEn?: string; tags?: string[]; releasedAt?: string;
  }) =>
    request<{
      id: string; version: string; title: string; titleEn: string | null;
      content: string; contentEn: string | null; tags: string[];
      releasedAt: string | null; createdAt: string;
    }>('/changelog', { method: 'POST', body: JSON.stringify(data) }),

  changelogUpdate: (id: string, data: {
    version?: string; title?: string; titleEn?: string | null; content?: string;
    contentEn?: string | null; tags?: string[]; releasedAt?: string | null;
  }) =>
    request<{
      id: string; version: string; title: string; titleEn: string | null;
      content: string; contentEn: string | null; tags: string[];
      releasedAt: string | null; createdAt: string;
    }>(`/changelog/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(data) }),

  changelogDelete: (id: string) =>
    request<void>(`/changelog/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // Task-related API methods
  createTask: (body: {
    domain: string;
    title: string;
    description: string;
    mode: string;
    llmConfig?: unknown;
    chatContext?: unknown;
  }) => request<{ id: string; steps?: unknown[]; status: string }>('/tasks', {
    method: 'POST',
    body: JSON.stringify(body),
  }),

  taskCompletionReply: (body: {
    taskId: string;
    sessionId?: string;
    userMessage?: string;
    task: {
      title: string;
      description: string;
      status: string;
      result?: string;
      steps?: unknown[];
    };
  }) => request<{ content?: string }>('/tasks/completion-reply', {
    method: 'POST',
    body: JSON.stringify(body),
  }),
  /** 已发现的 Skill 列表（来自 /api/skills），供命令面板展示"技能"分组 */
  listSkills: () =>
    request<
      Array<{
        id: string;
        name: string;
        description: string;
        dirName: string;
        requiresApiKey?: boolean;
      }>
    >('/skills'),

  // ── X-2050 认知操作系统 API ──────────────────────────────────────

  x2050GetOverview: () =>
    request<X2050Overview>('/x2050/overview'),

  x2050Simulate: (body: { goal: string; riskLevel?: ActionRiskLevel; estimatedCostCny?: number }) =>
    request<{ simulation: ForesightSimulation }>('/x2050/simulate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  x2050RefreshAnticipations: () =>
    request<{ anticipations: AnticipationItem[] }>('/x2050/anticipate', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050ActOnAnticipation: (id: string, action: 'accept' | 'dismiss') =>
    request<{ item: AnticipationItem }>(`/x2050/anticipations/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),

  x2050AddCausalNode: (body: {
    type: CausalNodeType;
    label: string;
    detail?: string;
    confidence?: number;
    locked?: boolean;
    tags?: string[];
    evidence?: string[];
    linkToNodeId?: string;
    relation?: CausalRelationType;
    rationale?: string;
  }) =>
    request<{ node: CausalNode; edge: CausalEdge | null; graph: CausalGraphState }>('/x2050/causal/nodes', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  x2050AddCausalEdge: (body: {
    fromId: string;
    toId: string;
    relation: CausalRelationType;
    rationale?: string;
    weight?: number;
  }) =>
    request<{ edge: CausalEdge; graph: CausalGraphState }>('/x2050/causal/edges', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  x2050DeleteCausalNode: (id: string) =>
    request<{ ok: boolean }>(`/x2050/causal/nodes/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  x2050TraceCausalNode: (id: string) =>
    request<{ trace: CausalTraceResult }>(`/x2050/causal/trace/${encodeURIComponent(id)}`),

  x2050CheckConflicts: (text: string) =>
    request<{ conflicts: CausalConflict[] }>('/x2050/causal/conflicts', {
      method: 'POST',
      body: JSON.stringify({ text }),
    }),

  x2050DiagnoseEvolution: () =>
    request<{ proposal: EvolutionProposal }>('/x2050/evolution/diagnose', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050ProposeEvolution: (body: {
    category: EvolutionCategory;
    title: string;
    hypothesis: string;
    ruleText: string;
    sourceEvidence?: string;
    autoPromoteIfPassed?: boolean;
  }) =>
    request<{ proposal: EvolutionProposal }>('/x2050/evolution/propose', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  x2050PromoteEvolution: (id: string) =>
    request<{ proposal: EvolutionProposal; state: EvolutionState }>(`/x2050/evolution/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050RejectEvolution: (id: string) =>
    request<{ proposal: EvolutionProposal; state: EvolutionState }>(`/x2050/evolution/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050RollbackEvolution: (generation: number) =>
    request<{ state: EvolutionState }>(`/x2050/evolution/rollback/${encodeURIComponent(String(generation))}`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050UpdateEvolutionPolicy: (patch: Partial<EvolutionPolicy>) =>
    request<{ state: EvolutionState }>('/x2050/evolution/policy', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  x2050RunEvolutionCycle: () =>
    request<{ record: EvolutionCycleRecord; state: EvolutionState }>('/x2050/evolution/cycle', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050SynthesizeSkill: (body?: { slug?: string; name?: string; description?: string; focusHint?: string }) =>
    request<{ skill: SynthesizedSkillRecord; state: EvolutionState }>('/x2050/evolution/synthesize-skill', {
      method: 'POST',
      body: JSON.stringify(body ?? {}),
    }),

  x2050RollbackSynthesizedSkill: (id: string) =>
    request<{ state: EvolutionState }>(`/x2050/evolution/skills/${encodeURIComponent(id)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  x2050CreateContract: (body: {
    title: string;
    objective: string;
    autonomyTier: AutonomyTier;
    scopeKeywords?: string[];
    redLines?: string[];
    maxCostCny?: number;
    successCriteria?: string;
    rollbackPlan?: string;
    active?: boolean;
  }) =>
    request<{ contract: IntentContract; state: IntentContractsState }>('/x2050/contracts', {
      method: 'POST',
      body: JSON.stringify(body),
    }),

  x2050UpdateContract: (
    id: string,
    patch: Partial<{
      title: string;
      objective: string;
      autonomyTier: AutonomyTier;
      scopeKeywords: string[];
      redLines: string[];
      maxCostCny: number;
      successCriteria: string;
      rollbackPlan: string;
      active: boolean;
    }>,
  ) =>
    request<{ contract: IntentContract; state: IntentContractsState }>(`/x2050/contracts/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  x2050DeleteContract: (id: string) =>
    request<{ ok: boolean }>(`/x2050/contracts/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),

  x2050EvaluateContract: (body: { actionSummary: string; riskLevel: ActionRiskLevel; estimatedCostCny?: number }) =>
    request<{ decision: EvaluateContractDecision; state: IntentContractsState }>('/x2050/contracts/evaluate', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
};
