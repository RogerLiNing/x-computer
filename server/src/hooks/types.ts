/**
 * 事件式钩子类型（对齐 OpenClaw hooks）。
 * 用于 task_complete、memory_captured、x_chat_round_complete 等事件，扩展时不必改核心流程。
 */

export type HookEventName =
  | 'task_complete'
  | 'memory_captured'
  | 'x_chat_round_complete'
  | 'chat_round_complete'
  | 'session_end';

export interface TaskCompletePayload {
  taskId: string;
  /** 与 TaskEvent task_complete 的 data 一致 */
  data: unknown;
}

export interface MemoryCapturedPayload {
  workspaceId?: string;
  type: 'preference' | 'decision' | 'fact';
  content: string;
  /** 写入的 daily 文件路径，如 memory/2026-02-11.md */
  filePath?: string;
}

/** 主脑（X）与用户一轮对话结束，用于自动判断是否进化自我约定 */
export interface XChatRoundCompletePayload {
  userId: string;
  lastUserMessage: string;
  lastAssistantContent: string;
}

/** 会话归档/结束时触发，用于自动生成会话摘要 */
export interface SessionEndPayload {
  userId: string;
  sessionId: string;
}

/** 任意对话完成一轮后触发，供 Personal Agent 抽取跟进事项与更新活跃时间 */
export interface ChatRoundCompletePayload {
  userId: string;
  sessionId?: string;
  lastUserMessage: string;
  lastAssistantContent: string;
}

export type HookPayloadMap = {
  task_complete: TaskCompletePayload;
  memory_captured: MemoryCapturedPayload;
  x_chat_round_complete: XChatRoundCompletePayload;
  chat_round_complete: ChatRoundCompletePayload;
  session_end: SessionEndPayload;
};

export type HookHandler<E extends HookEventName = HookEventName> = (payload: HookPayloadMap[E]) => void | Promise<void>;
