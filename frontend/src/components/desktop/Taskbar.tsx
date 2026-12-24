import { useState, useEffect, useMemo } from 'react';
import { useDesktopStore } from '@/store/desktopStore';
import { useConfigStore } from '@/store/configStore';
import { useConnectionStore } from '@/store/connectionStore';

import { getAppTitle, getApp, isAppEnabled } from '@/appRegistry';
import { useAppRegistryRevision } from '@/hooks/useAppRegistry';
import { getUserId } from '@/utils/userId';
import { Bell, Search, X } from 'lucide-react';
import type { AppIdentifier, AppWindow } from '@shared/index';
import { AppIcon } from '@/brand/AppIcon';
import { BrandMark } from '@/brand/BrandMark';

const API_BASE = '/api';

export function Taskbar() {
  const {
    windows, activeWindowId,
    openApp, focusWindow, minimizeWindow, closeWindow, reorderWindow,
  } = useDesktopStore();
  const { taskbarPinned, toggleSearch } = useConfigStore();
  const { connected } = useConnectionStore();
  useAppRegistryRevision();

  const [clock, setClock] = useState(new Date());
  const [draggedWindowId, setDraggedWindowId] = useState<string | null>(null);
  const [dragOverWindowId, setDragOverWindowId] = useState<string | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const unreadCount = 0;
  const windowList = Array.isArray(windows) ? windows : [];

  // 保证 im 始终在固定列表里（即使用户历史云端配置里没有）
  const pinnedList = useMemo<AppIdentifier[]>(() => {
    const base = Array.isArray(taskbarPinned) ? taskbarPinned : [];
    const seen = new Set<string>();
    const out: AppIdentifier[] = [];
    for (const id of ['im' as AppIdentifier, ...base]) {
      const k = String(id);
      if (seen.has(k) || !isAppEnabled(id)) continue;
      seen.add(k);
      out.push(id);
    }
    return out;
  }, [taskbarPinned]);

  const renderWindowButton = (win: AppWindow) => {
    const app = getApp(win.appId);
    const label = win.title || getAppTitle(win.appId);
    const isActive = win.id === activeWindowId && !win.isMinimized;
    const isMinimized = win.isMinimized;
    const isMiniApp = app?.source === 'miniapp';
    const isDragTarget = dragOverWindowId === win.id && draggedWindowId !== win.id;
    const miniAppIconUrl = isMiniApp
      ? `${API_BASE}/apps/sandbox/${encodeURIComponent(getUserId())}/apps/${win.appId}/icon.png`
      : '';

    return (
      <div
        key={win.id}
        data-taskbar-window-id={win.id}
        role="button"
        tabIndex={0}
        draggable
        onDragStart={(e) => {
          setDraggedWindowId(win.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('application/x-taskbar-window', win.id);
        }}
        onDragOver={(e) => {
          if (!draggedWindowId || draggedWindowId === win.id) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDragOverWindowId(win.id);
        }}
        onDragLeave={() => {
          if (dragOverWindowId === win.id) setDragOverWindowId(null);
        }}
        onDrop={(e) => {
          e.preventDefault();
          const fromId = draggedWindowId || e.dataTransfer.getData('application/x-taskbar-window');
          if (fromId && fromId !== win.id) reorderWindow?.(fromId, win.id);
          setDraggedWindowId(null);
          setDragOverWindowId(null);
        }}
        onDragEnd={() => {
          setDraggedWindowId(null);
          setDragOverWindowId(null);
        }}
        title={isMinimized ? `${label}（已最小化，点击还原）` : isActive ? `${label}（点击最小化）` : `${label}（点击切换）`}
        onClick={() => {
          if (isActive) {
            minimizeWindow(win.id);
          } else {
            focusWindow(win.id);
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (isActive) minimizeWindow(win.id);
            else focusWindow(win.id);
          }
        }}
        className={`h-9 sm:h-10 min-w-[40px] sm:min-w-[104px] max-w-[168px] shrink-0 rounded-lg px-2 sm:px-2.5 flex items-center gap-2 transition-all relative group cursor-grab active:cursor-grabbing touch-manipulation border ${
          isActive
            ? 'bg-white/15 border-white/15 text-desktop-text shadow-inner'
            : isMinimized
              ? 'bg-white/[0.04] border-white/[0.06] text-desktop-muted hover:bg-white/10 hover:text-desktop-text'
              : 'bg-white/[0.08] border-white/10 text-desktop-text/90 hover:bg-white/12'
        } ${isDragTarget ? 'ring-1 ring-desktop-highlight/70' : ''} ${draggedWindowId === win.id ? 'opacity-50' : ''}`}
      >
        <div className={`shrink-0 ${isMinimized ? 'opacity-70' : ''}`}>
          <AppIcon
            appId={String(win.appId)}
            iconName={app?.icon}
            size="sm"
            imageUrl={isMiniApp ? miniAppIconUrl : undefined}
          />
        </div>
        <span className={`hidden sm:inline text-xs truncate flex-1 ${isMinimized ? 'opacity-75' : 'font-medium'}`}>
          {label}
        </span>
        <button
          type="button"
          title="关闭窗口"
          onClick={(e) => {
            e.stopPropagation();
            closeWindow(win.id);
          }}
          className="hidden sm:flex w-4 h-4 rounded items-center justify-center opacity-0 group-hover:opacity-100 hover:bg-white/15 text-desktop-muted hover:text-desktop-text transition-opacity shrink-0"
        >
          <X size={10} />
        </button>
        {/* Windows 风格底部状态条：激活宽亮条 / 后台中条 / 最小化短条 */}
        <div
          className={`absolute bottom-0.5 left-1/2 -translate-x-1/2 rounded-full transition-all ${
            isActive
              ? 'w-6 h-[3px] bg-desktop-highlight'
              : isMinimized
                ? 'w-2.5 h-[2px] bg-desktop-highlight/60'
                : 'w-3.5 h-[2.5px] bg-desktop-muted/75'
          }`}
        />
      </div>
    );
  };

  return (
    <div className="h-12 sm:h-[52px] bg-desktop-taskbar/95 backdrop-blur-xl border-t border-white/5 flex items-center px-2 sm:px-3 gap-0.5 sm:gap-1 z-50 relative select-none safe-area-pb">
      {/* Start / AI button — brand mark */}
      <button
        className="min-w-[44px] min-h-[44px] w-10 h-10 rounded-xl flex items-center justify-center hover:brightness-110 active:brightness-95 transition-all mr-0.5 sm:mr-1 touch-manipulation"
        title="AI 助手"
        onClick={() => openApp('chat')}
      >
        <BrandMark size={36} />
      </button>

      {/* Search button */}
      <button
        className="min-w-[44px] min-h-[44px] w-10 h-10 rounded-xl flex items-center justify-center hover:bg-white/8 active:bg-white/12 transition-colors mr-0.5 sm:mr-1 touch-manipulation"
        title="搜索 (⌘K)"
        onClick={toggleSearch}
      >
        <Search size={17} className="text-desktop-muted" />
      </button>

      <div className="w-px h-6 sm:h-7 bg-white/10 mx-0.5 sm:mx-1 shrink-0" />

      {/* Pinned apps always stay on the left; all open/minimized windows sit to their right */}
      <div className="flex items-center gap-1 flex-1 min-w-0 overflow-x-auto overflow-y-hidden py-1 scrollbar-thin">
        {pinnedList.map((appId) => {
          const app = getApp(appId);
          const title = getAppTitle(appId);
          const openWindows = windowList.filter((w) => w.appId === appId);
          const hasOpen = openWindows.length > 0;
          const isActivePinned = openWindows.some((w) => w.id === activeWindowId && !w.isMinimized);
          const isMiniApp = app?.source === 'miniapp';
          const miniAppIconUrl = isMiniApp
            ? `${API_BASE}/apps/sandbox/${encodeURIComponent(getUserId())}/apps/${appId}/icon.png`
            : '';

          return (
            <button
              key={String(appId)}
              data-taskbar-pinned-id={String(appId)}
              className={`min-w-[40px] min-h-[40px] w-10 h-10 shrink-0 rounded-lg flex items-center justify-center transition-all relative group overflow-hidden touch-manipulation ${
                isActivePinned ? 'bg-white/12' : 'hover:bg-white/8'
              }`}
              title={title}
              onClick={() => {
                if (openWindows.length === 1) {
                  const only = openWindows[0]!;
                  if (only.id === activeWindowId && !only.isMinimized) {
                    minimizeWindow(only.id);
                  } else {
                    focusWindow(only.id);
                  }
                } else {
                  openApp(appId);
                }
              }}
            >
              <AppIcon
                appId={String(appId)}
                iconName={app?.icon}
                size="sm"
                imageUrl={isMiniApp ? miniAppIconUrl : undefined}
                className={hasOpen ? 'opacity-100' : 'opacity-85 group-hover:opacity-100'}
              />
              {hasOpen && (
                <span
                  className={`absolute bottom-0.5 left-1/2 -translate-x-1/2 rounded-full transition-all ${
                    isActivePinned ? 'w-3.5 h-[2.5px] bg-desktop-highlight' : 'w-1.5 h-[2.5px] bg-desktop-muted/80'
                  }`}
                />
              )}
            </button>
          );
        })}

        {windowList.length > 0 && (
          <>
            <div data-taskbar-divider="true" className="w-px h-6 bg-white/10 mx-1 shrink-0" />
            {windowList.map((win) => renderWindowButton(win))}
          </>
        )}
      </div>

      {/* System tray */}
      <div className="flex items-center gap-1.5 shrink-0">
        {/* Connection status */}
        <div
          className={`w-2 h-2 rounded-full ${connected ? 'bg-green-400' : 'bg-red-400 animate-pulse'}`}
          title={connected ? '已连接到服务器' : '未连接'}
        />

        {/* Notifications */}
        <button
          className="relative w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/8 transition-colors"
          onClick={() => openApp('chat')}
        >
          <Bell size={15} className="text-desktop-muted" />
          {unreadCount > 0 && (
            <span className="absolute -top-0.5 -right-0.5 min-w-[16px] h-4 bg-desktop-highlight text-white text-[10px] font-bold rounded-full flex items-center justify-center px-1">
              {unreadCount}
            </span>
          )}
        </button>

        {/* Clock：小屏只显示时间 */}
        <div className="text-[10px] sm:text-[11px] text-desktop-muted/70 tabular-nums pl-1 sm:px-2 text-right shrink-0">
          <div>{clock.toLocaleTimeString('zh-CN', { timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit' })}</div>
          <div className="hidden sm:block text-[9px] text-desktop-muted/40">
            {clock.toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric' })}
          </div>
        </div>
      </div>
    </div>
  );
}
