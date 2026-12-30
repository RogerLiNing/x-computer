import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Settings } from 'lucide-react';
import { useDesktopStore } from '@/store/desktopStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useConfigStore } from '@/store/configStore';
import { useLLMConfigStore } from '@/store/llmConfigStore';
import { setMiniAppsFromApi } from '@/appRegistry';
import { useAdminStore } from '@/store/adminStore';
import { applyUserConfigToStores } from '@/utils/applyUserConfig';
import { useWebSocket } from '@/hooks/useWebSocket';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useMobileViewport } from '@/hooks/useMobileViewport';
import { api } from '@/utils/api';
import { Taskbar } from './Taskbar';
import { WindowManager } from './WindowManager';
import { DesktopIcons } from './DesktopIcons';
import { NotificationCenter } from './NotificationCenter';
import { collectDroppedFiles, isExternalFileDrag, uploadDroppedFiles } from '@/utils/dropUpload';
import { nextUntitledName } from '@/utils/finderSelection';
import { Upload } from 'lucide-react';
import { registerPushWorker } from '@/utils/webPush';
import { ContextMenu } from './ContextMenu';
import { SearchLauncher } from './SearchLauncher';
import { LockScreen } from './LockScreen';
import { StatusBar } from './StatusBar';
import { OnboardingOverlay } from '@/components/OnboardingOverlay';
import { WallpaperLayer } from '@/brand/WallpaperLayer';

const MobileNowApp = lazy(() =>
  import('@/components/apps/NowApp').then((module) => ({ default: module.NowApp })),
);

export function Desktop() {
  const { openApp } = useDesktopStore();
  const { showContextMenu, hideContextMenu } = useConfigStore();
  const { connected, addNotification } = useConnectionStore();
  const isMobile = useMobileViewport();
  const [desktopDragOver, setDesktopDragOver] = useState(false);
  const [desktopUploading, setDesktopUploading] = useState<string | null>(null);
  const dragDepthRef = useRef(0);

  useEffect(() => {
    if (!isMobile && useDesktopStore.getState().windows.length === 0) {
      openApp('im');
    }
  }, [isMobile, openApp]);

  // Connect WebSocket
  useWebSocket();

  useEffect(() => {
    void registerPushWorker();
    const sessionId = new URLSearchParams(window.location.search).get('chatSession');
    if (sessionId && /^[\w-]{1,128}$/.test(sessionId)) openApp('chat', { sessionId });
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; sessionId?: string } | undefined;
      if (data?.type !== 'open-chat-session') return;
      if (data.sessionId && /^[\w-]{1,128}$/.test(data.sessionId)) openApp('chat', { sessionId: data.sessionId });
      else openApp('chat');
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [openApp]);

  // 订阅浏览器通道：X 调用 browser.navigate 且 openIfNeeded 时，若浏览器未打开则自动打开
  useEffect(() => {
    const store = useConnectionStore.getState();
    store.sendWs?.({ type: 'subscribe_app', data: { appId: 'browser' } });
    const unsub = store.subscribeAppChannel('browser', (message: unknown) => {
      const msg = message as { action?: string; url?: string; openIfNeeded?: boolean };
      if (msg?.action === 'navigate' && msg?.openIfNeeded && typeof msg.url === 'string') {
        const { windows } = useDesktopStore.getState();
        const browserOpen = windows.some((w) => w.appId === 'browser');
        if (!browserOpen) {
          useDesktopStore.getState().openApp('browser', { url: msg.url });
        }
      }
    });
    return () => {
      unsub();
      useConnectionStore.getState().sendWs?.({ type: 'unsubscribe_app', data: { appId: 'browser' } });
    };
  }, []);

  // Register keyboard shortcuts
  useKeyboardShortcuts();

  // Admin 身份校验（控制 Admin 应用入口可见性）
  useEffect(() => {
    useAdminStore.getState().fetchAdminStatus();
  }, []);

  // D.1: 启动时从云端拉取用户配置并合并到 store（云端优先，本地作缓存）
  useEffect(() => {
    api
      .getUserConfig()
      .then((c) => {
        // 使用 applyUserConfigToStores 统一应用云端配置并填充 cloudConfigSnapshot，供 Settings 内 MCP/Skills 等 tab 刷新后能读到
        applyUserConfigToStores(c ?? {});
        // X 制作的小程序（从后端按用户拉取）
        api.getMiniApps().then((r) => setMiniAppsFromApi(r?.apps ?? [])).catch(() => setMiniAppsFromApi([]));
      })
      .catch(() => {
        // D.3: 无网络时使用本地缓存，不覆盖 store（初始状态已是 loadFromStorage）
        useLLMConfigStore.getState().setConfigSyncStatus('offline');
        api.getMiniApps().then((r) => setMiniAppsFromApi(r?.apps ?? [])).catch(() => setMiniAppsFromApi([]));
      });
  }, []);

  // D.3: 恢复网络后重试配置同步（将 pending 的本地配置推送到云端）
  useEffect(() => {
    const onOnline = () => useLLMConfigStore.getState().retryConfigSync();
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, []);

  const handleContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    const ds = useDesktopStore.getState();
    const cfg = useConfigStore.getState();

    // Calculate position for new folder based on click location
    const desktopArea = e.currentTarget as HTMLElement;
    const rect = desktopArea.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const col = Math.floor(x / 106); // CELL_W(96) + GAP(10)
    const row = Math.floor(y / 94);  // CELL_H(84) + GAP(10)

    // Count existing folders and apps to determine next available position
    const appFolders = cfg.appFolders;
    const occupiedPositions = new Set<string>();
    appFolders.forEach((f) => occupiedPositions.add(`${f.col},${f.row}`));

    // Find next available position if current is occupied
    let folderCol = col;
    let folderRow = row;
    while (occupiedPositions.has(`${folderCol},${folderRow}`)) {
      folderCol++;
      if (folderCol >= 6) {
        folderCol = 0;
        folderRow++;
      }
    }

    showContextMenu(e.clientX, e.clientY, [
      {
        label: '新建文件夹',
        action: () => {
          void (async () => {
            try {
              await api.createDir('/桌面');
              const listed = await api.listFiles('/桌面');
              const names = (listed.entries || []).map((entry: { name: string }) => entry.name);
              const name = nextUntitledName(names);
              await api.createDir(`/桌面/${name}`);
              window.dispatchEvent(new Event('x:desktop-files-changed'));
              window.dispatchEvent(new CustomEvent('x:desktop-rename-file', { detail: name }));
            } catch (err) {
              addNotification({
                type: 'error',
                title: '无法新建文件夹',
                message: err instanceof Error ? err.message : '创建失败',
              });
            }
          })();
        },
        shortcut: '⇧⌘N',
      },
      {
        label: '新建应用文件夹',
        action: () => {
          cfg.addFolder('新文件夹', 'FolderOpen', folderCol, folderRow);
        },
      },
      { label: '打开终端', action: () => ds.openApp('terminal'), shortcut: '⌘T' },
      { label: '打开 AI 助手', action: () => ds.openApp('chat') },
      { label: '打开 X 主脑', action: () => ds.openApp('x') },
      { label: '', action: () => {}, separator: true },
      { label: '打开废纸篓', action: () => ds.openApp('file-manager', { trash: true, initialPath: '/.Trash', windowTitle: '废纸篓' }) },
      { label: '粘贴', action: () => {
        void import('@/utils/fileClipboard').then(async ({ getFileClipboard }) => {
          const clip = getFileClipboard();
          if (!clip?.paths.length) return;
          const { pushFileUndo } = await import('@/utils/fileUndo');
          const result = await api.copyFiles(clip.paths, '/桌面');
          pushFileUndo({ kind: 'copy', created: (result.copied || []).map((item) => item.to) });
          window.dispatchEvent(new Event('x:desktop-files-changed'));
        });
      } },
      { label: '搜索', action: () => cfg.toggleSearch(), shortcut: '⌘K' },
      { label: '系统设置', action: () => ds.openApp('settings') },
      { label: '', action: () => {}, separator: true },
      { label: '锁定屏幕', action: () => cfg.lockScreen(), shortcut: '⌘L' },
    ]);
  };

  // 手机模式：主显示 AI 助手对话，设置放右上角
  if (isMobile) {
    return (
      <div
        className="w-full h-full flex flex-col bg-desktop-bg relative overflow-hidden"
        onContextMenu={handleContextMenu}
        onClick={() => {
          const cfg = useConfigStore.getState();
          if (cfg.contextMenu.visible) hideContextMenu();
          window.dispatchEvent(new Event('x:desktop-clear-selection'));
        }}
      >
        <WallpaperLayer />
        {/* 顶部栏：设置右上角 */}
        <header className="h-12 sm:h-14 shrink-0 flex items-center justify-between px-4 z-50 relative bg-black/20 backdrop-blur-md border-b border-white/5">
          <span className="text-sm font-medium text-desktop-text">现在</span>
          <button
            className="p-2 rounded-lg hover:bg-white/10 text-desktop-muted hover:text-desktop-text transition-colors touch-manipulation"
            onClick={() => openApp('settings')}
            title="系统设置"
          >
            <Settings size={20} />
          </button>
        </header>
        {/* 主内容：先看现在，对话从这里进入 */}
        <main className="flex-1 min-h-0 relative z-10">
          <Suspense fallback={<div className="h-full bg-desktop-window" />}>
            <MobileNowApp />
          </Suspense>
        </main>
        <div className="absolute inset-0 z-[60] pointer-events-none"><WindowManager /></div>
        <NotificationCenter />
        <ContextMenu />
        <LockScreen />
        <OnboardingOverlay />
      </div>
    );
  }

  return (
    <div
      className="w-full h-full flex flex-col bg-desktop-bg relative overflow-hidden"
      onContextMenu={handleContextMenu}
      onClick={() => {
        const cfg = useConfigStore.getState();
        if (cfg.contextMenu.visible) hideContextMenu();
        if ((window as Window & { __xDesktopMarquee?: boolean }).__xDesktopMarquee) {
          (window as Window & { __xDesktopMarquee?: boolean }).__xDesktopMarquee = false;
          return;
        }
        window.dispatchEvent(new Event('x:desktop-clear-selection'));
      }}
    >
      <WallpaperLayer />

      {/* Status bar (top) */}
      <StatusBar />

      {/* Desktop area (supports dragging files/folders from host OS anywhere onto the desktop) */}
      <div
        className="flex-1 relative z-10"
        onDragEnter={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          dragDepthRef.current += 1;
          setDesktopDragOver(true);
        }}
        onDragOver={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={() => {
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) setDesktopDragOver(false);
        }}
        onDrop={async (e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          dragDepthRef.current = 0;
          setDesktopDragOver(false);
          const items = await collectDroppedFiles(e.dataTransfer);
          if (!items.length) return;
          setDesktopUploading(`正在上传 ${items.length} 个文件到桌面…`);
          try {
            const res = await uploadDroppedFiles(items, '桌面', (done, total, name, percent) => {
              if (done < total) {
                const pctText = typeof percent === 'number' ? ` (${percent}%)` : '';
                setDesktopUploading(`正在上传 (${done + 1}/${total}) ${name}${pctText}`);
              }
            });
            if (res.uploaded.length > 0) {
              addNotification({
                type: 'info',
                title: '已上传到 X 桌面',
                message: `成功上传 ${res.uploaded.length} 个文件（位于 桌面/），随时可在任意电脑下载`,
              });
              window.dispatchEvent(new Event('x:desktop-files-changed'));
            }
            if (res.failed.length > 0) {
              addNotification({
                type: 'error',
                title: res.uploaded.length > 0 ? '部分文件上传失败' : '文件上传失败',
                message: res.failed.map((f) => `${f.name}: ${f.error}`).join('；'),
              });
            }
          } finally {
            setDesktopUploading(null);
          }
        }}
      >
        <DesktopIcons />
        <WindowManager />
        <NotificationCenter />

        {/* 拖放文件到桌面时的全局提示层 */}
        {(desktopDragOver || desktopUploading) && (
          <div className="pointer-events-none absolute inset-4 z-[9990] rounded-2xl border-2 border-dashed border-sky-400/70 bg-sky-500/10 backdrop-blur-sm flex items-center justify-center animate-fade-in">
            <div className="px-6 py-4 rounded-2xl bg-[#18181b]/90 border border-white/15 shadow-2xl flex items-center gap-3 text-white">
              <Upload size={22} className="text-sky-400 animate-bounce" />
              <div>
                <div className="text-sm font-semibold">
                  {desktopUploading || '松手即可上传到 X 桌面'}
                </div>
                <div className="text-[11px] text-zinc-400 mt-0.5">
                  支持多文件与整个文件夹，上传后可在任意电脑一键下载
                </div>
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Taskbar (bottom) */}
      <Taskbar />

      {/* Overlays */}
      <ContextMenu />
      <SearchLauncher />
      <LockScreen />
      <OnboardingOverlay />
    </div>
  );
}
