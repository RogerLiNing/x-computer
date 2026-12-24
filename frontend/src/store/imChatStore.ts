import type { ChatRunSnapshot } from '@/utils/api';
import type { ToolCallRecord } from '@/components/shared/types';
import { create } from 'zustand';

export interface AttachedFileItem {
  name: string;
  path: string;
}

export interface ToolStep extends Pick<ToolCallRecord, 'input' | 'output' | 'error'> {
  id: string;
  name: string;
  status: 'running' | 'done' | 'error';
  duration?: number;
}

export interface ChatBubble {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  images?: string[];
  attachedFiles?: AttachedFileItem[];
  toolSteps?: ToolStep[];
  toolCalls?: ToolCallRecord[];
  executionPlan?: ChatRunSnapshot['executionPlan'];
  createdAt?: string;
}

export interface ImChatTab {
  botId: string;
  agentId?: string;
  channel?: 'qq';
  botName: string;
  avatar: string;
  role: string;
  signature?: string;
  scene: 'normal_chat' | 'x_direct';
  sessionId?: string;
  lastPreview?: string;
  lastTime?: number;
  unreadCount?: number;
}

export interface BotStreamStatus {
  sending: boolean;
  activeTool: string | null;
}

// 模块级保存每个 Bot 独立的 AbortController，切 Tab 不会中断后台流式输出
const botAbortControllers = new Map<string, AbortController>();

export function setBotAbortController(botId: string, controller: AbortController | null): void {
  if (controller) botAbortControllers.set(botId, controller);
  else botAbortControllers.delete(botId);
}

export function abortBotStream(botId: string): void {
  botAbortControllers.get(botId)?.abort();
  botAbortControllers.delete(botId);
}

interface ImChatStore {
  tabs: ImChatTab[];
  activeBotId: string | null;
  messagesByBot: Record<string, ChatBubble[]>;
  loadedBots: Record<string, boolean>;
  streamingByBot: Record<string, BotStreamStatus>;
  flashingByBot: Record<string, boolean>;

  openTab: (tab: ImChatTab) => void;
  setActiveBot: (botId: string) => void;
  closeTab: (botId: string) => number;
  updateTabMeta: (botId: string, patch: Partial<ImChatTab>) => void;

  setBotMessages: (botId: string, updater: ChatBubble[] | ((prev: ChatBubble[]) => ChatBubble[])) => void;
  markBotLoaded: (botId: string) => void;
  setBotStreaming: (botId: string, status: Partial<BotStreamStatus>) => void;
  incrementTabUnreadIfInactive: (botId: string) => void;
  incrementTabUnread: (botId: string) => void;
  clearTabUnread: (botId: string) => void;
  markBotFlash: (botId: string) => void;
  clearBotFlash: (botId: string) => void;
}

function withoutFlash(flashingByBot: Record<string, boolean>, botId: string): Record<string, boolean> {
  if (!flashingByBot[botId]) return flashingByBot;
  const next = { ...flashingByBot };
  delete next[botId];
  return next;
}

export const useImChatStore = create<ImChatStore>((set, get) => ({
  tabs: [],
  activeBotId: null,
  messagesByBot: {},
  loadedBots: {},
  streamingByBot: {},
  flashingByBot: {},

  openTab: (tab) =>
    set((s) => {
      const exists = s.tabs.find((t) => t.botId === tab.botId);
      const nextTabs = exists
        ? s.tabs.map((t) =>
            t.botId === tab.botId
              ? { ...t, ...tab, unreadCount: 0, lastTime: tab.lastTime ?? t.lastTime ?? Date.now() }
              : t,
          )
        : [{ ...tab, unreadCount: 0, lastTime: tab.lastTime ?? Date.now() }, ...s.tabs];
      return { tabs: nextTabs, activeBotId: tab.botId, flashingByBot: withoutFlash(s.flashingByBot, tab.botId) };
    }),

  setActiveBot: (botId) =>
    set((s) => ({
      activeBotId: botId,
      tabs: s.tabs.map((t) => (t.botId === botId ? { ...t, unreadCount: 0 } : t)),
      flashingByBot: withoutFlash(s.flashingByBot, botId),
    })),

  closeTab: (botId) => {
    abortBotStream(botId);
    const cur = get();
    const idx = cur.tabs.findIndex((t) => t.botId === botId);
    if (idx < 0) return cur.tabs.length;
    const nextTabs = cur.tabs.filter((t) => t.botId !== botId);
    let nextActive = cur.activeBotId;
    if (cur.activeBotId === botId) {
      nextActive = nextTabs[idx]?.botId ?? nextTabs[idx - 1]?.botId ?? null;
    }
    set({
      tabs: nextTabs,
      activeBotId: nextActive,
      flashingByBot: withoutFlash(cur.flashingByBot, botId),
    });
    return nextTabs.length;
  },

  updateTabMeta: (botId, patch) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.botId === botId ? { ...t, ...patch } : t)),
    })),

  setBotMessages: (botId, updater) =>
    set((s) => {
      const prev = s.messagesByBot[botId] ?? [];
      const next = typeof updater === 'function' ? updater(prev) : updater;
      return { messagesByBot: { ...s.messagesByBot, [botId]: next } };
    }),

  markBotLoaded: (botId) =>
    set((s) => ({ loadedBots: { ...s.loadedBots, [botId]: true } })),

  setBotStreaming: (botId, status) =>
    set((s) => {
      const prev = s.streamingByBot[botId] ?? { sending: false, activeTool: null };
      return {
        streamingByBot: {
          ...s.streamingByBot,
          [botId]: { ...prev, ...status },
        },
      };
    }),

  incrementTabUnread: (botId) =>
    set((s) => ({
      tabs: s.tabs.map((t) =>
        t.botId === botId ? { ...t, unreadCount: (t.unreadCount ?? 0) + 1 } : t,
      ),
    })),

  clearTabUnread: (botId) =>
    set((s) => ({
      tabs: s.tabs.map((t) => (t.botId === botId ? { ...t, unreadCount: 0 } : t)),
      flashingByBot: withoutFlash(s.flashingByBot, botId),
    })),

  incrementTabUnreadIfInactive: (botId) =>
    set((s) => {
      if (s.activeBotId === botId) return s;
      return {
        tabs: s.tabs.map((t) =>
          t.botId === botId ? { ...t, unreadCount: (t.unreadCount ?? 0) + 1 } : t,
        ),
        flashingByBot: { ...s.flashingByBot, [botId]: true },
      };
    }),

  markBotFlash: (botId) =>
    set((s) => (s.flashingByBot[botId] ? s : { flashingByBot: { ...s.flashingByBot, [botId]: true } })),

  clearBotFlash: (botId) =>
    set((s) => ({ flashingByBot: withoutFlash(s.flashingByBot, botId) })),
}));
