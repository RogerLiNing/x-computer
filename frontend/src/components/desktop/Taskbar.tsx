import { useState, useEffect } from 'react';
import { useDesktopStore } from '@/store/desktopStore';
import { useConfigStore } from '@/store/configStore';
import { useConnectionStore } from '@/store/connectionStore';

import { getAppTitle, getApp, isAppEnabled } from '@/appRegistry';
import { useAppRegistryRevision } from '@/hooks/useAppRegistry';
import { getUserId } from '@/utils/userId';
import { Bell, Search } from 'lucide-react';
import type { AppIdentifier } from '@shared/index';
import { AppIcon } from '@/brand/AppIcon';
import { BrandMark } from '@/brand/BrandMark';

const API_BASE = '/api';

export function Taskbar() {
  const {
    windows, activeWindowId,
    openApp, focusWindow, minimizeWindow,
  } = useDesktopStore();
  const { taskbarPinned, toggleSearch } = useConfigStore();
  const { connected } = useConnectionStore();
  useAppRegistryRevision();

  const [clock, setClock] = useState(new Date());

  useEffect(() => {
    const timer = setInterval(() => setClock(new Date()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const unreadCount = 0;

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

      {/* Pinned & open apps：小屏横向滚动 */}
      <div className="flex items-center gap-0.5 flex-1 min-w-0 overflow-x-auto overflow-y-hidden py-1 scrollbar-thin">
        {taskbarPinned.map((appId) => {
          if (!isAppEnabled(appId)) return null;
          const app = getApp(appId);
          const title = getAppTitle(appId);
          const openWindows = (Array.isArray(windows) ? windows : []).filter((w) => w.appId === appId);
          const hasOpen = openWindows.length > 0;
          const isActive = openWindows.some((w) => w.id === activeWindowId);
          const isMiniApp = app?.source === 'miniapp';
          const miniAppIconUrl = isMiniApp
            ? `${API_BASE}/apps/sandbox/${encodeURIComponent(getUserId())}/apps/${appId}/icon.png`
            : '';

          return (
            <button
              key={String(appId)}
              className={`min-w-[44px] min-h-[44px] w-10 h-10 shrink-0 rounded-lg flex items-center justify-center transition-all relative group overflow-hidden touch-manipulation ${
                isActive
                  ? 'bg-white/15 shadow-inner'
                  : hasOpen
                    ? 'bg-white/8 hover:bg-white/12'
                    : 'hover:bg-white/8'
              }`}
              title={title}
              onClick={() => {
                if (isActive && openWindows.length === 1) {
                  minimizeWindow(openWindows[0].id);
                } else if (hasOpen) {
                  focusWindow(openWindows[0].id);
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
                className={!isActive ? 'opacity-90' : ''}
              />
              {hasOpen && (
                <div
                  className={`absolute bottom-0.5 rounded-full transition-all ${
                    isActive ? 'w-4 h-1 bg-desktop-highlight' : 'w-1 h-1 bg-desktop-muted/60'
                  }`}
                />
              )}
              <div className="absolute bottom-full mb-2 px-2 py-1 bg-desktop-surface/95 backdrop-blur-sm border border-white/10 rounded-lg text-[10px] text-desktop-text opacity-0 group-hover:opacity-100 transition-opacity pointer-events-none whitespace-nowrap">
                {title}
              </div>
            </button>
          );
        })}
      </div>

      {/* System tray */}
      <div className="flex items-center gap-1.5">
        {/* Connection status */}
        <div className={`w-2 h-2 rounded-full ${connected ? 'bg-green-400' : 'bg-red-400 animate-pulse'}`}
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
