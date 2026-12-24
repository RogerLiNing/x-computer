import { create } from 'zustand';
import type { AppIdentifier, AppWindow } from '@shared/index';
import { getAppTitle, getAppDefaultSize, isMobileViewport } from '@/appRegistry';

// ── Window helpers ─────────────────────────────────────────

let nextZIndex = 1;
let windowCounter = 0;

function makeWindowId(): string {
  return `win-${++windowCounter}-${Date.now()}`;
}

// ── Store interface ────────────────────────────────────────

interface DesktopStore {
  // Windows
  windows: AppWindow[];
  activeWindowId: string | null;
  openApp: (appId: AppIdentifier, meta?: Record<string, unknown>) => string;
  closeWindow: (windowId: string) => void;
  focusWindow: (windowId: string) => void;
  minimizeWindow: (windowId: string) => void;
  maximizeWindow: (windowId: string) => void;
  restoreWindow: (windowId: string) => void;
  moveWindow: (windowId: string, x: number, y: number) => void;
  resizeWindow: (windowId: string, w: number, h: number) => void;
  setWindowTitle: (windowId: string, title: string) => void;
  setWindowMetadata: (windowId: string, metadata: Record<string, unknown>) => void;
  reorderWindow: (draggedId: string, targetId: string) => void;
}

// ── Store ──────────────────────────────────────────────────

export const useDesktopStore = create<DesktopStore>((set, get) => ({
  // -- Windows --
  windows: [],
  activeWindowId: null,

  openApp: (appId, meta) => {
    // 好友主面板单例：已打开则直接聚焦
    if (appId === 'im') {
      const existingIm = get().windows.find((w) => w.appId === 'im');
      if (existingIm) {
        get().focusWindow(existingIm.id);
        return existingIm.id;
      }
    }
    // QQ 风格对话窗：已打开时复用同一对话窗并在左侧边栏切换/展示多个 Bot
    if (appId === 'im-chat') {
      const existingChatWin = get().windows.find((w) => w.appId === 'im-chat');
      if (existingChatWin) {
        const customTitle =
          typeof meta?.windowTitle === 'string' && meta.windowTitle.trim() ? meta.windowTitle.trim() : existingChatWin.title;
        const needWider = existingChatWin.width < 720 && !existingChatWin.isMaximized;
        set((s) => ({
          windows: s.windows.map((w) =>
            w.id === existingChatWin.id
              ? {
                  ...w,
                  title: customTitle,
                  metadata: meta ?? w.metadata,
                  width: needWider ? 740 : w.width,
                  isMinimized: false,
                  isFocused: true,
                  zIndex: ++nextZIndex,
                }
              : { ...w, isFocused: false },
          ),
          activeWindowId: existingChatWin.id,
        }));
        return existingChatWin.id;
      }
    }
    // 独立项目群聊窗按 groupId 去重
    if (appId === 'im-group-chat' && typeof meta?.groupId === 'string' && meta.groupId) {
      const existingGroupWin = get().windows.find(
        (w) => w.appId === 'im-group-chat' && w.metadata?.groupId === meta.groupId,
      );
      if (existingGroupWin) {
        get().focusWindow(existingGroupWin.id);
        return existingGroupWin.id;
      }
    }

    const size = getAppDefaultSize(appId);
    const existing = get().windows.filter((w) => !w.isMinimized);
    const offset = (existing.length % 8) * 28;
    const mobile = isMobileViewport();
    const taskbarH = mobile ? 48 : 52;
    const screenW = window.innerWidth;
    const screenH = window.innerHeight - taskbarH;
    const isImDock = appId === 'im' && !mobile;
    const winW = size.w;
    const winH = isImDock
      ? Math.max(520, Math.min(size.h, screenH - 80))
      : size.h;
    const x = mobile
      ? 0
      : isImDock
        ? Math.max(20, screenW - winW - 20)
        : Math.max(40, Math.min(screenW - winW - 40, (screenW - winW) / 2 + offset - 100));
    const y = mobile
      ? 0
      : isImDock
        ? Math.max(12, Math.floor((screenH - winH) / 2))
        : Math.max(20, Math.min(screenH - winH - 20, (screenH - winH) / 2 + offset - 80));

    const customTitle = typeof meta?.windowTitle === 'string' && meta.windowTitle.trim() ? meta.windowTitle.trim() : null;

    const win: AppWindow = {
      id: makeWindowId(),
      appId,
      title: customTitle ?? getAppTitle(appId),
      x,
      y,
      width: winW,
      height: winH,
      isMinimized: false,
      isMaximized: mobile,
      isFocused: true,
      zIndex: ++nextZIndex,
      metadata: meta,
    };
    set((s) => ({
      windows: [...s.windows.map((w) => ({ ...w, isFocused: false })), win],
      activeWindowId: win.id,
    }));
    return win.id;
  },

  closeWindow: (windowId) => {
    set((s) => {
      const remaining = s.windows.filter((w) => w.id !== windowId);
      const visible = remaining.filter((w) => !w.isMinimized);
      const newActive = visible.length > 0
        ? visible.reduce((a, b) => (a.zIndex > b.zIndex ? a : b)).id
        : null;
      return {
        windows: remaining.map((w) => ({ ...w, isFocused: w.id === newActive })),
        activeWindowId: newActive,
      };
    });
  },

  focusWindow: (windowId) => {
    set((s) => ({
      windows: s.windows.map((w) => ({
        ...w,
        isFocused: w.id === windowId,
        isMinimized: w.id === windowId ? false : w.isMinimized,
        zIndex: w.id === windowId ? ++nextZIndex : w.zIndex,
      })),
      activeWindowId: windowId,
    }));
  },

  minimizeWindow: (windowId) => {
    set((s) => {
      const updated = s.windows.map((w) =>
        w.id === windowId ? { ...w, isMinimized: true, isFocused: false } : w,
      );
      const visible = updated.filter((w) => !w.isMinimized);
      const newActive = visible.length > 0
        ? visible.reduce((a, b) => (a.zIndex > b.zIndex ? a : b)).id
        : null;
      return {
        windows: updated.map((w) => ({ ...w, isFocused: w.id === newActive })),
        activeWindowId: newActive,
      };
    });
  },

  maximizeWindow: (windowId) => {
    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === windowId ? { ...w, isMaximized: true } : w,
      ),
    }));
  },

  restoreWindow: (windowId) => {
    set((s) => ({
      windows: s.windows.map((w) =>
        w.id === windowId ? { ...w, isMaximized: false } : w,
      ),
    }));
  },

  moveWindow: (windowId, x, y) => {
    set((s) => ({
      windows: s.windows.map((w) => (w.id === windowId ? { ...w, x, y } : w)),
    }));
  },

  resizeWindow: (windowId, width, height) => {
    set((s) => ({
      windows: s.windows.map((w) => (w.id === windowId ? { ...w, width, height } : w)),
    }));
  },

  setWindowTitle: (windowId, title) => {
    set((s) => ({
      windows: s.windows.map((w) => (w.id === windowId ? { ...w, title } : w)),
    }));
  },

  setWindowMetadata: (windowId, metadata) => {
    set((s) => ({
      windows: s.windows.map((w) => (w.id === windowId ? { ...w, metadata } : w)),
    }));
  },

  reorderWindow: (draggedId, targetId) => {
    if (!draggedId || !targetId || draggedId === targetId) return;
    set((s) => {
      const from = s.windows.findIndex((w) => w.id === draggedId);
      const to = s.windows.findIndex((w) => w.id === targetId);
      if (from < 0 || to < 0 || from === to) return s;
      const next = [...s.windows];
      const [moved] = next.splice(from, 1);
      if (!moved) return s;
      next.splice(to, 0, moved);
      return { windows: next };
    });
  },
}));
