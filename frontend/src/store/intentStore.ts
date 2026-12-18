import { create } from 'zustand';
import { normalizeIntent } from '@/utils/assistantIntent';

export interface PendingIntent {
  id: string;
  text: string;
}

interface IntentState {
  /** 已从意图入口提交、尚未被聊天窗口接收的交办。 */
  pending: PendingIntent | null;
  /** 提交一句交办；不是有效交办时返回 null。新的提交会替换尚未接收的旧提交。 */
  submit: (raw: string) => string | null;
  /** 聊天窗口凭编号取走交办；每个编号只能取走一次。 */
  take: (id: string) => PendingIntent | null;
}

let sequence = 0;

/** 聊天窗口是按需加载的，交办先放在这里，等窗口就绪后取走。 */
export const useIntentStore = create<IntentState>((set, get) => ({
  pending: null,
  submit: (raw) => {
    const text = normalizeIntent(raw);
    if (!text) return null;
    sequence += 1;
    const id = `intent-${Date.now()}-${sequence}`;
    set({ pending: { id, text } });
    return id;
  },
  take: (id) => {
    const current = get().pending;
    if (!current || current.id !== id) return null;
    set({ pending: null });
    return current;
  },
}));
