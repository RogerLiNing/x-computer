/** 意图入口的纯逻辑：什么算一句交办、何时排在最前、聊天窗口如何接收。 */

export const INTENT_MAX_LENGTH = 4000;
/** 达到这个长度的输入更像一句话而不是应用名。 */
const SENTENCE_MIN_LENGTH = 8;
const TAG_FILTER_PREFIX = '#';

export type IntentDelivery = 'wait' | 'draft' | 'new-session' | 'send';

export interface IntentDeliveryState {
  /** 会话列表或上次会话仍在恢复。 */
  sessionLoading: boolean;
  /** 助手正在回复或有任务在执行、恢复。 */
  busy: boolean;
  /** 当前停留在一个已有会话里。 */
  hasSession: boolean;
}

/** 返回可交办的文字；空白、标签筛选或超长输入返回 null。 */
export function normalizeIntent(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.startsWith(TAG_FILTER_PREFIX)) return null;
  if (text.length > INTENT_MAX_LENGTH) return null;
  return text;
}

/** 没有匹配项，或输入像一句话时，把「交给助手」放在第一位。 */
export function shouldLeadWithIntent(query: string, matchCount: number): boolean {
  if (matchCount === 0) return true;
  const text = query.trim();
  return text.length >= SENTENCE_MIN_LENGTH || /\s/.test(text);
}

/**
 * 交办总是进入新对话，避免混进无关上下文；
 * 助手忙时不打断，只留成草稿。
 */
export function decideIntentDelivery(state: IntentDeliveryState): IntentDelivery {
  if (state.busy) return 'draft';
  if (state.sessionLoading) return 'wait';
  return state.hasSession ? 'new-session' : 'send';
}
