/**
 * 主脑拉群协作（WorkGroup）核心类型定义。
 *
 * 模式：
 * - 主管（X 主脑）根据任务目标拉群并邀请合适的 Bot 好友进群分工；
 * - Bot 在群里干活，遇到技术/细节疑问直接 @主管 提问，主管在群里回答；
 * - 任务里的公开网页由群自己读取，缺页面、缺抓取能力这类执行问题由主管处理，不升级给用户；
 * - 只有预算、对外发布、不可逆操作或真正的业务二选一才暂停（waiting_user），并通过桌面弹窗 + QQ / 邮件等外渠请示用户；
 * - 用户回复决策后，群任务自动恢复继续推进直到产出总结。
 */

export type WorkGroupStatus = 'running' | 'waiting_user' | 'completed' | 'failed';

export type GroupSenderKind = 'supervisor' | 'bot' | 'user' | 'system';

export type GroupMessageType =
  | 'chat'
  | 'assignment'
  | 'question_to_supervisor'
  | 'supervisor_answer'
  | 'decision_request'
  | 'user_decision'
  | 'deliverable'
  | 'summary';

export interface WorkGroupMember {
  id: string;
  name: string;
  avatar: string;
  role: string;
  kind: 'supervisor' | 'bot' | 'user';
}

export interface GroupCall {
  id: string;
  toolName: 'web.search' | 'group.web' | 'group.context' | 'group.generate' | (string & {});
  input: { target: string; query?: string };
  status: 'running' | 'completed' | 'failed';
  duration?: number;
  output?: { characters: number };
  error?: string;
}

export interface WorkGroupMessage {
  stepId?: string;
  toolCalls?: GroupCall[];
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderAvatar: string;
  senderKind: GroupSenderKind;
  type: GroupMessageType;
  content: string;
  targetMemberId?: string;
  options?: string[];
  createdAt: number;
}

export interface WorkGroupPlanStep {
  id: string;
  botId: string;
  botName: string;
  botAvatar: string;
  botRole: string;
  systemPrompt: string;
  task: string;
  status: 'pending' | 'running' | 'waiting_user' | 'done' | 'failed';
  output?: string;
  qaRounds: number;
  toolCalls?: GroupCall[];
}

export type DecisionSelectionMode = 'single' | 'multiple';

export interface PendingUserDecision {
  id: string;
  stepId: string;
  question: string;
  context?: string;
  options?: string[];
  selectionMode?: DecisionSelectionMode;
  askedByBotId?: string;
  askedByBotName?: string;
  notifiedChannels: string[];
  createdAt: number;
}

export interface WorkGroup {
  qqPrivate?: boolean;
  id: string;
  userId: string;
  title: string;
  goal: string;
  status: WorkGroupStatus;
  members: WorkGroupMember[];
  plan: WorkGroupPlanStep[];
  messages: WorkGroupMessage[];
  pendingDecision: PendingUserDecision | null;
  createdAt: number;
  updatedAt: number;
}

export const IM_WORK_GROUPS_CONFIG_KEY = 'im_work_groups_v1';
