import { useRef, useCallback, useMemo, useState, useEffect, type ReactElement } from 'react';
import { useDesktopStore } from '@/store/desktopStore';
import { useConfigStore } from '@/store/configStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useMiniAppsStore } from '@/store/miniAppsStore';
import { useAdminStore } from '@/store/adminStore';
import { getAllApps } from '@/appRegistry';
import { useAppRegistryRevision } from '@/hooks/useAppRegistry';
import { api } from '@/utils/api';
import { applyFinderSelection } from '@/utils/finderSelection';
import { namesInMarquee, normalizeRect } from '@/utils/finderMarquee';
import { getFileClipboard, setFileClipboard } from '@/utils/fileClipboard';
import { pushFileUndo } from '@/utils/fileUndo';
import { applyFileUndo } from '@/utils/applyFileUndo';
import { TAG_COLORS } from '@/utils/fileTags';
import { QuickLookOverlay, type QuickLookTarget } from '@/components/desktop/QuickLookOverlay';
import { GetInfoPanel, type GetInfoData } from '@/components/desktop/GetInfoPanel';
import { getUserId } from '@/utils/userId';
import {
  collectDroppedFiles,
  downloadSandboxFile,
  isExternalFileDrag,
  uploadDroppedFiles,
} from '@/utils/dropUpload';
import {
  Download,
  File as FileIcon,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  Pencil,
  Trash2,
  X,
} from 'lucide-react';
import type { AppIdentifier, AppManifest } from '@shared/index';
import { AppIcon } from '@/brand/AppIcon';

const API_BASE = '/api';

const DEFAULT_GRID_COLS = 6;
const CELL_W = 96;
const CELL_H = 88;
const GAP = 10;
const PAD_LEFT = 16;
const PAD_TOP = 16;

const DESKTOP_DIR = '桌面';
const DESKTOP_FILE_POS_PREFIX = 'desktop-file:';

// Folder popup sizing - macOS style
const FOLDER_POPUP_MIN_COLS = 4;
const FOLDER_ICON_SIZE = 64;
const FOLDER_ICON_GAP = 12;

interface DesktopFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified?: string;
  created?: string;
  tags?: string[];
}

type DragItem =
  | { kind: 'app'; id: string; app: AppManifest }
  | { kind: 'folder'; id: string; name: string }
  | { kind: 'file'; id: string; entry: DesktopFileEntry };

interface ActiveDragState {
  item: DragItem;
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  moved: boolean;
  targetCol: number;
  targetRow: number;
  hoverAppFolderId: string | null;
  hoverTrash: boolean;
  hoverFsFolder: string | null;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fileIconVisual(entry: DesktopFileEntry): {
  bg: string;
  icon: ReactElement;
} {
  if (entry.type === 'directory') {
    return {
      bg: 'linear-gradient(145deg, #fcd34d 0%, #f59e0b 100%)',
      icon: <Folder size={28} className="text-amber-950/80 drop-shadow-sm" />,
    };
  }
  const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
    return {
      bg: 'linear-gradient(145deg, #38bdf8 0%, #0284c7 100%)',
      icon: <ImageIcon size={28} className="text-white drop-shadow-sm" />,
    };
  }
  if (['xls', 'xlsx', 'csv'].includes(ext)) {
    return {
      bg: 'linear-gradient(145deg, #34d399 0%, #059669 100%)',
      icon: <FileSpreadsheet size={28} className="text-white drop-shadow-sm" />,
    };
  }
  if (['pdf', 'doc', 'docx', 'ppt', 'pptx', 'md', 'txt'].includes(ext)) {
    return {
      bg: 'linear-gradient(145deg, #818cf8 0%, #4f46e5 100%)',
      icon: <FileText size={28} className="text-white drop-shadow-sm" />,
    };
  }
  return {
    bg: 'linear-gradient(145deg, #94a3b8 0%, #475569 100%)',
    icon: <FileIcon size={28} className="text-white drop-shadow-sm" />,
  };
}

export function DesktopIcons() {
  const containerRef = useRef<HTMLDivElement>(null);
  const folderPopupRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  const openApp = useDesktopStore((s) => s.openApp);
  const hasFocusedWindow = useDesktopStore((s) => s.windows.some((w) => w.isFocused && !w.isMinimized));
  const desktopIconPositions = useConfigStore((s) => s.desktopIconPositions);
  const setDesktopIconPosition = useConfigStore((s) => s.setDesktopIconPosition);
  const appFolders = useConfigStore((s) => s.appFolders);
  const appFolderAssignments = useConfigStore((s) => s.appFolderAssignments);
  const renameFolder = useConfigStore((s) => s.renameFolder);
  const removeFolder = useConfigStore((s) => s.removeFolder);
  const addAppToFolder = useConfigStore((s) => s.addAppToFolder);
  const removeAppFromFolder = useConfigStore((s) => s.removeAppFromFolder);
  const toggleFolderExpanded = useConfigStore((s) => s.toggleFolderExpanded);
  const setFolderPosition = useConfigStore((s) => s.setFolderPosition);
  const showContextMenu = useConfigStore((s) => s.showContextMenu);
  const addNotification = useConnectionStore((s) => s.addNotification);

  const miniApps = useMiniAppsStore((s) => s.list);
  const isAdmin = useAdminStore((s) => s.isAdmin);
  const registryRevision = useAppRegistryRevision();
  const apps = useMemo(() => getAllApps(), [miniApps, isAdmin, registryRevision]);

  const [gridCols, setGridCols] = useState(DEFAULT_GRID_COLS);
  const [desktopFiles, setDesktopFiles] = useState<DesktopFileEntry[]>([]);
  const [hoverUploadFolder, setHoverUploadFolder] = useState<string | null>(null);
  const [expandedFolderId, setExpandedFolderId] = useState<string | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [showFolderMenu, setShowFolderMenu] = useState<string | null>(null);
  const [popupPosition, setPopupPosition] = useState<{ x: number; y: number; above: boolean } | null>(null);
  const [dragState, setDragState] = useState<ActiveDragState | null>(null);
  const dragRef = useRef<ActiveDragState | null>(null);
  const justDraggedRef = useRef(false);
  const [selectedFileNames, setSelectedFileNames] = useState<Set<string>>(new Set());
  const lastSelectedFileRef = useRef<string | null>(null);
  const [renamingFileName, setRenamingFileName] = useState<string | null>(null);
  const [renameFileValue, setRenameFileValue] = useState('');
  const [trashCount, setTrashCount] = useState(0);
  const [trashDropActive, setTrashDropActive] = useState(false);
  const fileRenameInputRef = useRef<HTMLInputElement>(null);
  const [quickLook, setQuickLook] = useState<QuickLookTarget | null>(null);
  const [info, setInfo] = useState<GetInfoData | null>(null);
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null);
  const springTimerRef = useRef<number | null>(null);
  const springFolderRef = useRef<string | null>(null);

  // 动态计算整块桌面可用列数，允许把图标/文件拖到桌面任意位置
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const updateCols = () => {
      const w = el.clientWidth - PAD_LEFT * 2;
      const cols = Math.max(DEFAULT_GRID_COLS, Math.floor((w + GAP) / (CELL_W + GAP)));
      setGridCols(cols);
    };
    updateCols();
    const ro = new ResizeObserver(updateCols);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // 加载 /桌面 目录下的上传文件与文件夹，直接渲染为桌面图标
  const loadDesktopFiles = useCallback(async () => {
    try {
      const res = await api.listFiles(`/${DESKTOP_DIR}`);
      const list: DesktopFileEntry[] = Array.isArray(res)
        ? res
        : Array.isArray(res?.entries)
          ? res.entries
          : [];
      const sorted = [...list].sort((a, b) => {
        if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
        return a.name.localeCompare(b.name, 'zh-CN');
      });
      setDesktopFiles(sorted);
    } catch {
      setDesktopFiles([]);
    }
  }, []);

  const loadTrashCount = useCallback(async () => {
    try {
      const res = await api.listTrash();
      setTrashCount(res.items?.length ?? 0);
    } catch {
      setTrashCount(0);
    }
  }, []);

  useEffect(() => {
    void loadDesktopFiles();
    void loadTrashCount();
    const onRefresh = () => { void loadDesktopFiles(); void loadTrashCount(); };
    const onRename = (event: Event) => {
      const name = (event as CustomEvent<string>).detail;
      if (!name) return;
      setRenamingFileName(name);
      setRenameFileValue(name);
      setSelectedFileNames(new Set([name]));
    };
    const onClear = () => setSelectedFileNames(new Set());
    window.addEventListener('x:desktop-files-changed', onRefresh);
    window.addEventListener('x:trash-changed', onRefresh);
    window.addEventListener('x:desktop-rename-file', onRename);
    window.addEventListener('x:desktop-clear-selection', onClear);
    return () => {
      window.removeEventListener('x:desktop-files-changed', onRefresh);
      window.removeEventListener('x:trash-changed', onRefresh);
      window.removeEventListener('x:desktop-rename-file', onRename);
      window.removeEventListener('x:desktop-clear-selection', onClear);
    };
  }, [loadDesktopFiles, loadTrashCount]);

  useEffect(() => {
    if (renamingFileName && fileRenameInputRef.current) {
      fileRenameInputRef.current.focus();
      fileRenameInputRef.current.select();
    }
  }, [renamingFileName]);

  // Filter apps into root-level and foldered apps
  const { rootApps } = useMemo(() => {
    const root: AppManifest[] = [];
    apps.forEach((app) => {
      if (!appFolderAssignments[app.id]) root.push(app);
    });
    return { rootApps: root };
  }, [apps, appFolderAssignments]);

  const getAppsInFolder = useCallback(
    (folderId: string) => apps.filter((app) => appFolderAssignments[app.id] === folderId),
    [appFolderAssignments, apps],
  );

  const getPopupGrid = useCallback((appCount: number) => {
    const cols = Math.max(FOLDER_POPUP_MIN_COLS, Math.min(appCount, 6));
    const rows = Math.ceil(appCount / cols) || 1;
    return { cols, rows };
  }, []);

  const calculatePopupPosition = useCallback(
    (folderId: string) => {
      if (!containerRef.current) return null;
      const rect = containerRef.current.getBoundingClientRect();
      const folder = appFolders.find((f) => f.id === folderId);
      if (!folder) return null;

      const folderX = PAD_LEFT + folder.col * (CELL_W + GAP) + 32;
      const folderY = PAD_TOP + folder.row * (CELL_H + GAP);
      const folderBottom = folderY + CELL_H;

      const viewportHeight = window.innerHeight;
      const popupHeight = 180;
      const spaceBelow = viewportHeight - folderBottom - rect.top - 20;
      const spaceAbove = folderY - 60;

      const above = spaceBelow < popupHeight && spaceAbove > spaceBelow;
      const x = Math.min(folderX, Math.max(16, rect.width - 280));
      const y = above ? Math.max(16, folderY - popupHeight - 10) : folderBottom + 10;
      return { x, y, above };
    },
    [appFolders],
  );

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (showFolderMenu && !document.getElementById(`folder-menu-${showFolderMenu}`)?.contains(e.target as Node)) {
        setShowFolderMenu(null);
      }
      if (renamingFolderId && !document.getElementById(`folder-${renamingFolderId}`)?.contains(e.target as Node)) {
        setRenamingFolderId(null);
      }
      if (
        expandedFolderId &&
        folderPopupRef.current &&
        !folderPopupRef.current.contains(e.target as Node) &&
        !document.getElementById(`folder-${expandedFolderId}`)?.contains(e.target as Node)
      ) {
        setExpandedFolderId(null);
        toggleFolderExpanded(expandedFolderId);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [expandedFolderId, toggleFolderExpanded, showFolderMenu, renamingFolderId]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (renamingFolderId) setRenamingFolderId(null);
        else if (expandedFolderId) {
          setExpandedFolderId(null);
          toggleFolderExpanded(expandedFolderId);
        } else if (showFolderMenu) setShowFolderMenu(null);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [expandedFolderId, toggleFolderExpanded, showFolderMenu, renamingFolderId]);

  useEffect(() => {
    if (renamingFolderId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [renamingFolderId]);

  useEffect(() => {
    if (expandedFolderId) {
      setPopupPosition(calculatePopupPosition(expandedFolderId));
    }
  }, [expandedFolderId, calculatePopupPosition]);

  // 统一计算所有桌面图标位置：应用文件夹 + 根级应用 + 上传的桌面文件/文件夹
  const allPositions = useMemo(() => {
    const positions = new Map<string, { col: number; row: number }>();
    const occupied = new Set<string>();

    const placeSaved = (key: string) => {
      const savedPos = desktopIconPositions[key];
      if (
        savedPos &&
        savedPos.col >= 0 &&
        savedPos.row >= 0 &&
        !occupied.has(`${savedPos.col},${savedPos.row}`)
      ) {
        positions.set(key, savedPos);
        occupied.add(`${savedPos.col},${savedPos.row}`);
      }
    };

    const placeFallback = (key: string) => {
      if (positions.has(key)) return;
      let col = 0;
      let row = 0;
      while (occupied.has(`${col},${row}`)) {
        col++;
        if (col >= DEFAULT_GRID_COLS) {
          col = 0;
          row++;
        }
      }
      positions.set(key, { col, row });
      occupied.add(`${col},${row}`);
    };

    appFolders.forEach((folder) => {
      const col = Math.max(0, folder.col);
      const row = Math.max(0, folder.row);
      occupied.add(`${col},${row}`);
      positions.set(`folder_${folder.id}`, { col, row });
    });

    // 先保留所有已手动定位的图标/文件，确保拖放落点不会被未保存位置的默认项挤走
    rootApps.forEach((app) => placeSaved(String(app.id)));
    desktopFiles.forEach((entry) => placeSaved(`${DESKTOP_FILE_POS_PREFIX}${entry.name}`));
    rootApps.forEach((app) => placeFallback(String(app.id)));
    desktopFiles.forEach((entry) => placeFallback(`${DESKTOP_FILE_POS_PREFIX}${entry.name}`));

    return positions;
  }, [rootApps, desktopFiles, desktopIconPositions, appFolders]);

  const getPosition = useCallback(
    (key: string) => allPositions.get(key) || { col: 0, row: 0 },
    [allPositions],
  );

  // 根据指针坐标计算目标网格单元
  const pointerToCell = useCallback(
    (clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return { col: 0, row: 0 };
      const rect = el.getBoundingClientRect();
      const x = clientX - rect.left - PAD_LEFT;
      const y = clientY - rect.top - PAD_TOP;
      const maxRow = Math.max(0, Math.floor((rect.height - PAD_TOP * 2 + GAP) / (CELL_H + GAP)) - 1);
      return {
        col: Math.max(0, Math.min(gridCols - 1, Math.floor(x / (CELL_W + GAP)))),
        row: Math.max(0, Math.min(maxRow, Math.floor(y / (CELL_H + GAP)))),
      };
    },
    [gridCols],
  );

  // 找到最近的空闲格子（拖放应用文件夹等不希望重叠时使用）
  const findNearestFreeCell = useCallback(
    (targetCol: number, targetRow: number, excludeKey: string) => {
      const occupied = new Set<string>();
      for (const [k, p] of allPositions.entries()) {
        if (k !== excludeKey) occupied.add(`${p.col},${p.row}`);
      }
      if (!occupied.has(`${targetCol},${targetRow}`)) return { col: targetCol, row: targetRow };
      for (let radius = 1; radius < 20; radius++) {
        for (let dr = -radius; dr <= radius; dr++) {
          for (let dc = -radius; dc <= radius; dc++) {
            if (Math.abs(dr) !== radius && Math.abs(dc) !== radius) continue;
            const c = targetCol + dc;
            const r = targetRow + dr;
            if (c >= 0 && c < gridCols && r >= 0 && !occupied.has(`${c},${r}`)) {
              return { col: c, row: r };
            }
          }
        }
      }
      return { col: targetCol, row: targetRow };
    },
    [allPositions, gridCols],
  );

  // 开始按住拖拽（支持 App 图标 / 应用文件夹 / 上传的桌面文件与文件夹）
  const beginPointerDrag = useCallback(
    (e: React.PointerEvent, item: DragItem) => {
      if (e.button !== 0) return;
      const startTarget = e.target as HTMLElement | null;
      if (startTarget?.closest('input,button')) return;

      const cell = pointerToCell(e.clientX, e.clientY);
      const initial: ActiveDragState = {
        item,
        startX: e.clientX,
        startY: e.clientY,
        currentX: e.clientX,
        currentY: e.clientY,
        moved: false,
        targetCol: cell.col,
        targetRow: cell.row,
        hoverAppFolderId: null,
        hoverTrash: false,
        hoverFsFolder: null,
      };
      dragRef.current = initial;

      const onMove = (ev: PointerEvent) => {
        const cur = dragRef.current;
        if (!cur) return;
        const dx = ev.clientX - cur.startX;
        const dy = ev.clientY - cur.startY;
        const moved = cur.moved || Math.hypot(dx, dy) >= 5;
        if (!moved) return;

        const nextCell = pointerToCell(ev.clientX, ev.clientY);
        let hoverAppFolderId: string | null = null;
        if (cur.item.kind === 'app') {
          const hit = appFolders.find((f) => f.col === nextCell.col && f.row === nextCell.row);
          if (hit) hoverAppFolderId = hit.id;
        }
        const hitEl = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;
        const hoverTrash = Boolean(hitEl?.closest('[data-trash-drop]'));
        const folderEl = hitEl?.closest('[data-desktop-file-name]') as HTMLElement | null;
        const hoverFsFolder =
          cur.item.kind === 'file' && folderEl?.dataset.desktopFileType === 'directory'
            ? folderEl.dataset.desktopFileName ?? null
            : null;
        const nextHoverFolder = hoverFsFolder && hoverFsFolder !== (cur.item.kind === 'file' ? cur.item.entry.name : '') ? hoverFsFolder : null;
        if (nextHoverFolder !== springFolderRef.current) {
          springFolderRef.current = nextHoverFolder;
          if (springTimerRef.current) window.clearTimeout(springTimerRef.current);
          springTimerRef.current = nextHoverFolder
            ? window.setTimeout(() => {
                openApp('file-manager', { initialPath: `/${DESKTOP_DIR}/${nextHoverFolder}` });
              }, 800)
            : null;
        }
        setTrashDropActive(hoverTrash);
        const updated: ActiveDragState = {
          ...cur,
          currentX: ev.clientX,
          currentY: ev.clientY,
          moved: true,
          targetCol: nextCell.col,
          targetRow: nextCell.row,
          hoverAppFolderId,
          hoverTrash,
          hoverFsFolder: hoverFsFolder && hoverFsFolder !== (cur.item.kind === 'file' ? cur.item.entry.name : '') ? hoverFsFolder : null,
        };
        dragRef.current = updated;
        setDragState(updated);
      };

      const onUp = () => {
        window.removeEventListener('pointermove', onMove);
        window.removeEventListener('pointerup', onUp);
        window.removeEventListener('pointercancel', onUp);

        const finished = dragRef.current;
        dragRef.current = null;
        setDragState(null);
        setTrashDropActive(false);
        if (springTimerRef.current) window.clearTimeout(springTimerRef.current);
        springTimerRef.current = null;
        springFolderRef.current = null;
        if (!finished || !finished.moved) return;
        justDraggedRef.current = true;
        window.setTimeout(() => {
          justDraggedRef.current = false;
        }, 0);

        const { item: dragged, targetCol, targetRow, hoverAppFolderId, hoverTrash, hoverFsFolder } = finished;
        if (dragged.kind === 'file' && hoverTrash) {
          const names = selectedFileNames.has(dragged.entry.name) ? [...selectedFileNames] : [dragged.entry.name];
          void (async () => {
            try {
              const trashed = await api.moveToTrash(names.map((name) => `/${DESKTOP_DIR}/${name}`));
              pushFileUndo({ kind: 'trash', ids: (trashed.items || []).map((item) => item.id) });
              setSelectedFileNames(new Set());
              await loadDesktopFiles();
              await loadTrashCount();
            } catch (err) {
              addNotification({
                type: 'error',
                title: '无法移到废纸篓',
                message: err instanceof Error ? err.message : '操作失败',
              });
            }
          })();
          return;
        }
        if (dragged.kind === 'file' && hoverFsFolder) {
          const names = selectedFileNames.has(dragged.entry.name) ? [...selectedFileNames] : [dragged.entry.name];
          void (async () => {
            try {
              for (const name of names) {
                if (name === hoverFsFolder) continue;
                await api.renameFile(`/${DESKTOP_DIR}/${name}`, `/${DESKTOP_DIR}/${hoverFsFolder}/${name}`);
              }
              setSelectedFileNames(new Set());
              await loadDesktopFiles();
            } catch (err) {
              addNotification({
                type: 'error',
                title: '移动失败',
                message: err instanceof Error ? err.message : '无法移入文件夹',
              });
            }
          })();
          return;
        }
        if (dragged.kind === 'app') {
          if (hoverAppFolderId) {
            addAppToFolder(hoverAppFolderId, dragged.id as AppIdentifier);
            return;
          }
          // 若目标是应用文件夹占用的格子则找最近空位，否则直接写入并自动与原图标交换
          const folderOccupied = appFolders.some((f) => f.col === targetCol && f.row === targetRow);
          const pos = folderOccupied ? findNearestFreeCell(targetCol, targetRow, dragged.id) : { col: targetCol, row: targetRow };
          setDesktopIconPosition(dragged.id, pos.col, pos.row);
        } else if (dragged.kind === 'folder') {
          const pos = findNearestFreeCell(targetCol, targetRow, `folder_${dragged.id}`);
          setFolderPosition(dragged.id, pos.col, pos.row);
        } else if (dragged.kind === 'file') {
          const key = `${DESKTOP_FILE_POS_PREFIX}${dragged.entry.name}`;
          const folderOccupied = appFolders.some((f) => f.col === targetCol && f.row === targetRow);
          const pos = folderOccupied ? findNearestFreeCell(targetCol, targetRow, key) : { col: targetCol, row: targetRow };
          setDesktopIconPosition(key, pos.col, pos.row);
        }
      };

      window.addEventListener('pointermove', onMove);
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    },
    [addAppToFolder, addNotification, appFolders, findNearestFreeCell, loadDesktopFiles, loadTrashCount, openApp, pointerToCell, selectedFileNames, setDesktopIconPosition, setFolderPosition],
  );

  const handleOpenEntry = useCallback(
    async (entry: DesktopFileEntry) => {
      const fullPath = `/${DESKTOP_DIR}/${entry.name}`;
      if (entry.type === 'directory') {
        openApp('file-manager', { initialPath: fullPath });
        return;
      }
      const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
      if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
        openApp('image-viewer', { path: fullPath });
      } else if (['pdf', 'docx', 'doc', 'xlsx', 'xls', 'pptx', 'ppt'].includes(ext)) {
        openApp('office-viewer', { path: fullPath });
      } else if (['txt', 'md', 'json', 'ts', 'js', 'py', 'csv', 'html', 'css'].includes(ext)) {
        openApp('text-editor', { path: fullPath });
      } else {
        try {
          await downloadSandboxFile(fullPath, entry.name);
        } catch (err) {
          addNotification({
            type: 'error',
            title: '下载失败',
            message: err instanceof Error ? err.message : '无法下载文件',
          });
        }
      }
    },
    [addNotification, openApp],
  );

  const handleDownloadEntry = useCallback(
    async (entry: DesktopFileEntry) => {
      if (entry.type !== 'file') return;
      try {
        await downloadSandboxFile(`/${DESKTOP_DIR}/${entry.name}`, entry.name);
      } catch (err) {
        addNotification({
          type: 'error',
          title: '下载失败',
          message: err instanceof Error ? err.message : '无法下载文件',
        });
      }
    },
    [addNotification],
  );

  const handleDeleteEntry = useCallback(
    async (entry: DesktopFileEntry) => {
      const names = selectedFileNames.has(entry.name) && selectedFileNames.size > 1
        ? [...selectedFileNames]
        : [entry.name];
      try {
        const trashed = await api.moveToTrash(names.map((name) => `/${DESKTOP_DIR}/${name}`));
        pushFileUndo({ kind: 'trash', ids: (trashed.items || []).map((item) => item.id) });
        setSelectedFileNames(new Set());
        await loadDesktopFiles();
        await loadTrashCount();
      } catch (err) {
        addNotification({
          type: 'error',
          title: '无法移到废纸篓',
          message: err instanceof Error ? err.message : '删除失败',
        });
      }
    },
    [addNotification, loadDesktopFiles, loadTrashCount, selectedFileNames],
  );

  const commitFileRename = useCallback(async () => {
    if (!renamingFileName) return;
    const next = renameFileValue.trim();
    const current = renamingFileName;
    setRenamingFileName(null);
    if (!next || next === current) return;
    try {
      await api.renameFile(`/${DESKTOP_DIR}/${current}`, `/${DESKTOP_DIR}/${next}`);
      pushFileUndo({ kind: 'rename', pairs: [{ from: `/${DESKTOP_DIR}/${current}`, to: `/${DESKTOP_DIR}/${next}` }] });
      await loadDesktopFiles();
    } catch (err) {
      addNotification({
        type: 'error',
        title: '重命名失败',
        message: err instanceof Error ? err.message : '无法重命名',
      });
    }
  }, [addNotification, loadDesktopFiles, renameFileValue, renamingFileName]);

  const handleDesktopFolderExternalDrop = useCallback(
    async (e: React.DragEvent, folderName: string) => {
      if (!isExternalFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      e.stopPropagation();
      setHoverUploadFolder(null);
      const items = await collectDroppedFiles(e.dataTransfer);
      if (!items.length) return;
      const targetDir = `${DESKTOP_DIR}/${folderName}`;
      const res = await uploadDroppedFiles(items, targetDir);
      if (res.uploaded.length > 0) {
        addNotification({
          type: 'info',
          title: '已上传到桌面文件夹',
          message: `成功上传 ${res.uploaded.length} 个文件到「${targetDir}」`,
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
    },
    [addNotification],
  );

  const handleFileContextMenu = useCallback(
    (e: React.MouseEvent, entry: DesktopFileEntry) => {
      e.preventDefault();
      e.stopPropagation();
      if (!selectedFileNames.has(entry.name)) {
        setSelectedFileNames(new Set([entry.name]));
        lastSelectedFileRef.current = entry.name;
      }
      showContextMenu(e.clientX, e.clientY, [
        { label: entry.type === 'directory' ? '打开' : '打开', action: () => void handleOpenEntry(entry) },
        ...(entry.type === 'file' ? [{ label: '下载到本地', action: () => void handleDownloadEntry(entry) }] : []),
        { label: '在文件管理中查看', action: () => openApp('file-manager', { initialPath: entry.type === 'directory' ? `/${DESKTOP_DIR}/${entry.name}` : `/${DESKTOP_DIR}` }) },
        { label: '快速查看', action: () => setQuickLook({ path: `/${DESKTOP_DIR}/${entry.name}`, name: entry.name, type: entry.type }), shortcut: '空格' },
        { label: '复制', action: () => setFileClipboard((selectedFileNames.has(entry.name) && selectedFileNames.size > 1 ? [...selectedFileNames] : [entry.name]).map((name) => `/${DESKTOP_DIR}/${name}`)), shortcut: '⌘C' },
        { label: '制作副本', action: () => {
          const names = selectedFileNames.has(entry.name) && selectedFileNames.size > 1 ? [...selectedFileNames] : [entry.name];
          void api.copyFiles(names.map((name) => `/${DESKTOP_DIR}/${name}`), `/${DESKTOP_DIR}`, true).then((result) => {
            pushFileUndo({ kind: 'copy', created: (result.copied || []).map((item) => item.to) });
            void loadDesktopFiles();
          });
        }, shortcut: '⌘D' },
        { label: '重命名', action: () => { setRenamingFileName(entry.name); setRenameFileValue(entry.name); } },
        { label: '', action: () => {}, separator: true },
        ...TAG_COLORS.map((tag) => ({
          label: `${entry.tags?.includes(tag.id) ? '✓ ' : ''}标签：${tag.label}`,
          action: () => {
            const next = entry.tags?.includes(tag.id) ? (entry.tags || []).filter((item) => item !== tag.id) : [...(entry.tags || []), tag.id];
            void api.setFileTags(`/${DESKTOP_DIR}/${entry.name}`, next).then(() => loadDesktopFiles());
          },
        })),
        { label: '显示简介', action: () => setInfo({
          name: entry.name,
          path: `/${DESKTOP_DIR}/${entry.name}`,
          type: entry.type,
          size: entry.size,
          created: entry.created,
          modified: entry.modified,
          tags: entry.tags ?? [],
        }), shortcut: '⌘I' },
        { label: '', action: () => {}, separator: true },
        { label: '移到废纸篓', action: () => void handleDeleteEntry(entry), shortcut: '⌘⌫' },
      ]);
    },
    [handleDeleteEntry, handleDownloadEntry, handleOpenEntry, openApp, selectedFileNames, showContextMenu],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (hasFocusedWindow) return;
      if (target?.closest('input,textarea,[contenteditable="true"],[data-app-window]')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        if (desktopFiles.length === 0) return;
        e.preventDefault();
        setSelectedFileNames(new Set(desktopFiles.map((entry) => entry.name)));
        return;
      }
      if (e.key === ' ' && selectedFileNames.size === 1) {
        const entry = desktopFiles.find((item) => selectedFileNames.has(item.name));
        if (!entry) return;
        e.preventDefault();
        setQuickLook((cur) => cur ? null : { path: `/${DESKTOP_DIR}/${entry.name}`, name: entry.name, type: entry.type });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'c' && selectedFileNames.size > 0) {
        e.preventDefault();
        setFileClipboard([...selectedFileNames].map((name) => `/${DESKTOP_DIR}/${name}`));
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'v') {
        const clip = getFileClipboard();
        if (!clip?.paths.length) return;
        e.preventDefault();
        void api.copyFiles(clip.paths, `/${DESKTOP_DIR}`).then((result) => {
          pushFileUndo({ kind: 'copy', created: (result.copied || []).map((item) => item.to) });
          void loadDesktopFiles();
        });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'd' && selectedFileNames.size > 0) {
        e.preventDefault();
        void api.copyFiles([...selectedFileNames].map((name) => `/${DESKTOP_DIR}/${name}`), `/${DESKTOP_DIR}`, true).then((result) => {
          pushFileUndo({ kind: 'copy', created: (result.copied || []).map((item) => item.to) });
          void loadDesktopFiles();
        });
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        void applyFileUndo().then(() => loadDesktopFiles());
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'i' && selectedFileNames.size === 1) {
        const entry = desktopFiles.find((item) => selectedFileNames.has(item.name));
        if (!entry) return;
        e.preventDefault();
        setInfo({
          name: entry.name,
          path: `/${DESKTOP_DIR}/${entry.name}`,
          type: entry.type,
          size: entry.size,
          created: entry.created,
          modified: entry.modified,
          tags: entry.tags ?? [],
        });
      }
      if ((e.key === 'Backspace' && (e.metaKey || e.ctrlKey)) || e.key === 'Delete') {
        if (selectedFileNames.size === 0) return;
        e.preventDefault();
        const first = desktopFiles.find((entry) => selectedFileNames.has(entry.name));
        if (first) void handleDeleteEntry(first);
      }
      if (e.key === 'Enter' && selectedFileNames.size === 1) {
        const entry = desktopFiles.find((item) => selectedFileNames.has(item.name));
        if (!entry) return;
        e.preventDefault();
        setRenamingFileName(entry.name);
        setRenameFileValue(entry.name);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [desktopFiles, handleDeleteEntry, hasFocusedWindow, loadDesktopFiles, selectedFileNames]);

  const handleFolderClick = useCallback(
    (folderId: string) => {
      setExpandedFolderId(expandedFolderId === folderId ? null : folderId);
      toggleFolderExpanded(folderId);
    },
    [expandedFolderId, toggleFolderExpanded],
  );

  const handleFolderDoubleClick = useCallback((folderId: string, currentName: string) => {
    setRenamingFolderId(folderId);
    setRenameValue(currentName);
  }, []);

  const handleRenameSubmit = useCallback(
    (folderId: string) => {
      if (renameValue.trim()) renameFolder(folderId, renameValue.trim());
      setRenamingFolderId(null);
      setRenameValue('');
    },
    [renameValue, renameFolder],
  );

  const handleDeleteFolder = useCallback(
    (folderId: string) => {
      if (expandedFolderId === folderId) {
        setExpandedFolderId(null);
        toggleFolderExpanded(folderId);
      }
      removeFolder(folderId);
      setShowFolderMenu(null);
    },
    [expandedFolderId, toggleFolderExpanded, removeFolder],
  );

  const handleAppFolderContextMenu = useCallback(
    (e: React.MouseEvent, folderId: string, folderName: string) => {
      e.preventDefault();
      e.stopPropagation();
      showContextMenu(e.clientX, e.clientY, [
        { label: '打开', action: () => handleFolderClick(folderId) },
        { label: '重命名', action: () => handleFolderDoubleClick(folderId, folderName) },
        { label: '', action: () => {}, separator: true },
        { label: '删除', action: () => handleDeleteFolder(folderId) },
      ]);
    },
    [handleDeleteFolder, handleFolderClick, handleFolderDoubleClick, showContextMenu],
  );

  const expandedFolder = useMemo(
    () => appFolders.find((f) => f.id === expandedFolderId),
    [appFolders, expandedFolderId],
  );

  const expandedFolderApps = expandedFolder ? getAppsInFolder(expandedFolder.id) : [];
  const popupGrid = getPopupGrid(expandedFolderApps.length);

  return (
    <div ref={containerRef} className="absolute inset-0 pointer-events-none overflow-hidden">
      <div
        className="absolute inset-0 pointer-events-auto"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          const start = { x: e.clientX, y: e.clientY };
          const onMove = (ev: PointerEvent) => {
            setMarquee({ x1: start.x, y1: start.y, x2: ev.clientX, y2: ev.clientY });
            const box = normalizeRect(start, { x: ev.clientX, y: ev.clientY });
            const nodes = [...document.querySelectorAll('[data-desktop-file-name]')] as HTMLElement[];
            const names = namesInMarquee(nodes.map((node) => {
              const rect = node.getBoundingClientRect();
              return { name: node.dataset.desktopFileName || '', rect: { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom } };
            }), box);
            setSelectedFileNames(new Set(names.filter(Boolean)));
          };
          const onUp = (ev: PointerEvent) => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            setMarquee(null);
            if (Math.hypot(ev.clientX - start.x, ev.clientY - start.y) >= 4) {
              (window as Window & { __xDesktopMarquee?: boolean }).__xDesktopMarquee = true;
            }
          };
          window.addEventListener('pointermove', onMove);
          window.addEventListener('pointerup', onUp);
        }}
      />
      {marquee && (
        <div
          className="fixed z-[70] pointer-events-none border border-sky-400/80 bg-sky-400/15"
          style={{
            left: Math.min(marquee.x1, marquee.x2),
            top: Math.min(marquee.y1, marquee.y2),
            width: Math.abs(marquee.x2 - marquee.x1),
            height: Math.abs(marquee.y2 - marquee.y1),
          }}
        />
      )}
      {/* 拖拽目标网格高亮 */}
      {dragState?.moved && !dragState.hoverAppFolderId && !dragState.hoverTrash && !dragState.hoverFsFolder && (
        <div
          className="absolute rounded-2xl border-2 border-dashed border-sky-400/70 bg-sky-400/10 pointer-events-none transition-all duration-75"
          style={{
            left: PAD_LEFT + dragState.targetCol * (CELL_W + GAP),
            top: PAD_TOP + dragState.targetRow * (CELL_H + GAP),
            width: CELL_W,
            height: CELL_H,
          }}
        />
      )}

      {/* 应用文件夹图标 */}
      {appFolders.map((folder) => {
        const pos = { col: Math.max(0, folder.col), row: Math.max(0, folder.row) };
        const isExpanded = expandedFolderId === folder.id;
        const folderApps = getAppsInFolder(folder.id);
        const isHovered = dragState?.moved && dragState.hoverAppFolderId === folder.id;
        const isRenaming = renamingFolderId === folder.id;
        const isDragging = dragState?.moved && dragState.item.kind === 'folder' && dragState.item.id === folder.id;

        return (
          <div
            id={`folder-${folder.id}`}
            key={`folder_${folder.id}`}
            data-folder-id={folder.id}
            onPointerDown={(e) => beginPointerDrag(e, { kind: 'folder', id: folder.id, name: folder.name })}
            onContextMenu={(e) => handleAppFolderContextMenu(e, folder.id, folder.name)}
            className={`absolute pointer-events-auto flex items-center justify-center transition-opacity ${
              isDragging ? 'opacity-35' : ''
            }`}
            style={{
              left: PAD_LEFT + pos.col * (CELL_W + GAP),
              top: PAD_TOP + pos.row * (CELL_H + GAP),
              width: CELL_W,
              height: CELL_H,
            }}
          >
            <div
              className={`relative flex flex-col items-center cursor-grab active:cursor-grabbing select-none transition-transform duration-150 ${
                isExpanded ? 'scale-105' : isHovered ? 'scale-110' : 'hover:scale-105'
              }`}
              onClick={(e) => {
                e.stopPropagation();
                if (!justDraggedRef.current) handleFolderClick(folder.id);
              }}
            >
              <div className="relative w-16 h-14">
                <div className="absolute inset-0 bg-gradient-to-b from-amber-300 to-amber-500 rounded-lg shadow-lg" />
                <div
                  className="absolute bottom-0 left-0 right-0 h-4 bg-gradient-to-b from-amber-200 to-amber-400 rounded-b-lg"
                  style={{ clipPath: 'polygon(0 30%, 15% 0, 85% 0, 100% 30%, 100% 100%, 0 100%)' }}
                />
                <div className="absolute -top-0.5 left-1 w-5 h-2 bg-gradient-to-b from-amber-200 to-amber-400 rounded-t-md" />
                {folderApps.length > 0 && (
                  <div className="absolute -top-1 -right-1 min-w-5 h-5 px-1 bg-desktop-accent rounded-full flex items-center justify-center shadow-md">
                    <span className="text-[10px] font-semibold text-white">{folderApps.length}</span>
                  </div>
                )}
                {isHovered && (
                  <div className="absolute inset-0 bg-white/25 rounded-lg border-2 border-dashed border-white/70" />
                )}
                {isExpanded && (
                  <div className="absolute inset-0 bg-white/10 rounded-lg ring-2 ring-desktop-accent" />
                )}
              </div>

              <div className="mt-1 max-w-[82px]">
                {isRenaming ? (
                  <input
                    ref={renameInputRef}
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onBlur={() => handleRenameSubmit(folder.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleRenameSubmit(folder.id);
                      if (e.key === 'Escape') {
                        setRenamingFolderId(null);
                        setRenameValue('');
                      }
                    }}
                    className="w-full bg-black/60 text-white text-[11px] text-center rounded px-1 py-0.5 outline-none border border-desktop-accent"
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span
                    className="block text-[11px] text-white text-center drop-shadow-lg leading-tight line-clamp-2 px-1 py-0.5 rounded hover:bg-white/20 cursor-text"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      handleFolderDoubleClick(folder.id, folder.name);
                    }}
                  >
                    {folder.name}
                  </span>
                )}
              </div>
            </div>

            {showFolderMenu === folder.id && (
              <div
                id={`folder-menu-${folder.id}`}
                className="absolute top-full left-1/2 -translate-x-1/2 mt-2 z-50 bg-desktop-surface/95 backdrop-blur-xl border border-white/20 rounded-xl shadow-2xl py-1 min-w-[140px] overflow-hidden animate-scale-in"
                onClick={(e) => e.stopPropagation()}
              >
                <button
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-desktop-text hover:bg-white/10 transition-colors"
                  onClick={() => {
                    handleFolderDoubleClick(folder.id, folder.name);
                    setShowFolderMenu(null);
                  }}
                >
                  <Pencil size={12} />
                  <span>重命名</span>
                </button>
                <div className="h-px bg-white/10 my-1" />
                <button
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-red-400 hover:bg-red-500/20 transition-colors"
                  onClick={() => handleDeleteFolder(folder.id)}
                >
                  <Trash2 size={12} />
                  <span>删除</span>
                </button>
              </div>
            )}

            <button
              type="button"
              className="absolute top-1 right-1 w-4 h-4 opacity-0 hover:opacity-100 cursor-pointer z-10 bg-black/40 rounded-full flex items-center justify-center"
              onClick={(e) => {
                e.stopPropagation();
                setShowFolderMenu(showFolderMenu === folder.id ? null : folder.id);
              }}
            >
              <span className="text-[8px] text-white/70">⋮</span>
            </button>
          </div>
        );
      })}

      {/* 根级应用图标 */}
      {rootApps.map((app) => {
        const pos = getPosition(String(app.id));
        const isMiniApp = app.source === 'miniapp';
        const miniAppIconUrl = isMiniApp
          ? `${API_BASE}/apps/sandbox/${encodeURIComponent(getUserId())}/apps/${app.id}/icon.png`
          : '';
        const isDragging = dragState?.moved && dragState.item.kind === 'app' && dragState.item.id === app.id;

        return (
          <div
            key={app.id}
            data-desktop-icon-id={String(app.id)}
            onPointerDown={(e) => beginPointerDrag(e, { kind: 'app', id: String(app.id), app })}
            className={`absolute pointer-events-auto flex items-center justify-center cursor-grab active:cursor-grabbing transition-opacity ${
              isDragging ? 'opacity-35' : ''
            }`}
            style={{
              left: PAD_LEFT + pos.col * (CELL_W + GAP),
              top: PAD_TOP + pos.row * (CELL_H + GAP),
              width: CELL_W,
              height: CELL_H,
            }}
          >
            <div
              className="flex flex-col items-center select-none group"
              onDoubleClick={() => openApp(app.id)}
            >
              <div className="relative group-hover:scale-105 transition-transform duration-200">
                <AppIcon
                  appId={String(app.id)}
                  iconName={app.icon}
                  size="xl"
                  imageUrl={isMiniApp ? miniAppIconUrl : undefined}
                />
                {app.availability === 'demo' && (
                  <span className="absolute -top-0.5 -right-0.5 px-1 py-0.5 rounded text-[9px] bg-black/50 text-white/90 backdrop-blur-sm">
                    演示
                  </span>
                )}
              </div>
              <span className="mt-1 text-[11px] text-white drop-shadow-lg group-hover:text-desktop-text text-center leading-tight line-clamp-2 max-w-[84px] px-1 py-0.5 rounded hover:bg-white/20">
                {app.name}
              </span>
            </div>
          </div>
        );
      })}

      {/* 上传到 /桌面 的文件与文件夹（直接作为普通桌面图标融入网格） */}
      {desktopFiles.map((entry) => {
        const key = `${DESKTOP_FILE_POS_PREFIX}${entry.name}`;
        const pos = getPosition(key);
        const visual = fileIconVisual(entry);
        const isDragging = dragState?.moved && dragState.item.kind === 'file' && dragState.item.id === key;
        const isUploadTarget = entry.type === 'directory' && hoverUploadFolder === entry.name;
        const isSelected = selectedFileNames.has(entry.name);
        const isFsDropTarget = entry.type === 'directory' && dragState?.hoverFsFolder === entry.name;
        const isRenamingFile = renamingFileName === entry.name;

        return (
          <div
            key={key}
            data-desktop-file-name={entry.name}
            data-desktop-file-type={entry.type}
            onPointerDown={(e) => beginPointerDrag(e, { kind: 'file', id: key, entry })}
            onClick={(e) => {
              e.stopPropagation();
              if (justDraggedRef.current) return;
              const names = desktopFiles.map((item) => item.name);
              const next = applyFinderSelection(names, selectedFileNames, entry.name, e, lastSelectedFileRef.current);
              setSelectedFileNames(next.selected);
              lastSelectedFileRef.current = next.lastClicked;
            }}
            onContextMenu={(e) => handleFileContextMenu(e, entry)}
            onDragOver={(e) => {
              if (entry.type !== 'directory') return;
              if (isExternalFileDrag(e.dataTransfer) || e.dataTransfer.types.includes('application/x-xcomputer-paths')) {
                e.preventDefault();
                e.stopPropagation();
                setHoverUploadFolder(entry.name);
              }
            }}
            onDragLeave={() => {
              if (hoverUploadFolder === entry.name) setHoverUploadFolder(null);
            }}
            onDrop={(e) => {
              if (entry.type !== 'directory') return;
              const internal = e.dataTransfer.getData('application/x-xcomputer-paths');
              if (internal) {
                e.preventDefault();
                e.stopPropagation();
                setHoverUploadFolder(null);
                const paths = JSON.parse(internal) as string[];
                void (async () => {
                  try {
                    for (const src of paths) {
                      const base = src.split('/').filter(Boolean).pop();
                      if (!base) continue;
                      await api.renameFile(src, `/${DESKTOP_DIR}/${entry.name}/${base}`);
                    }
                    await loadDesktopFiles();
                  } catch (err) {
                    addNotification({
                      type: 'error',
                      title: '移动失败',
                      message: err instanceof Error ? err.message : '无法移入文件夹',
                    });
                  }
                })();
                return;
              }
              void handleDesktopFolderExternalDrop(e, entry.name);
            }}
            className={`absolute pointer-events-auto flex items-center justify-center cursor-grab active:cursor-grabbing transition-opacity ${
              isDragging ? 'opacity-35' : ''
            } ${isSelected ? 'rounded-xl bg-white/15' : ''} ${isFsDropTarget ? 'ring-2 ring-sky-400 rounded-xl' : ''}`}
            style={{
              left: PAD_LEFT + pos.col * (CELL_W + GAP),
              top: PAD_TOP + pos.row * (CELL_H + GAP),
              width: CELL_W,
              height: CELL_H,
            }}
            title={`${entry.name}${entry.size ? ` (${formatBytes(entry.size)})` : ''} — 双击打开，拖动可移动位置，右键更多操作`}
          >
            <div
              className={`flex flex-col items-center select-none group transition-transform duration-150 ${
                isUploadTarget ? 'scale-110' : ''
              }`}
              onDoubleClick={() => void handleOpenEntry(entry)}
            >
              <div
                className={`relative w-16 h-16 rounded-[18px] shadow-md flex items-center justify-center transition-transform duration-200 group-hover:scale-105 ${
                  isUploadTarget ? 'ring-2 ring-sky-400' : ''
                }`}
                style={{ background: visual.bg }}
              >
                {visual.icon}
                {!!entry.tags?.length && (
                  <span className="absolute bottom-1 flex gap-0.5">
                    {entry.tags.map((tag) => (
                      <span key={tag} className={`w-1.5 h-1.5 rounded-full ${TAG_COLORS.find((item) => item.id === tag)?.className || 'bg-zinc-400'}`} />
                    ))}
                  </span>
                )}
                {entry.type === 'file' && (
                  <button
                    type="button"
                    title="下载到本地"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDownloadEntry(entry);
                    }}
                    className="opacity-0 group-hover:opacity-100 absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-black/70 hover:bg-sky-500 text-white border border-white/20 flex items-center justify-center shadow transition-all"
                  >
                    <Download size={12} />
                  </button>
                )}
              </div>
              {isRenamingFile ? (
                <input
                  ref={fileRenameInputRef}
                  value={renameFileValue}
                  onChange={(e) => setRenameFileValue(e.target.value)}
                  onBlur={() => void commitFileRename()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitFileRename();
                    if (e.key === 'Escape') setRenamingFileName(null);
                  }}
                  onClick={(e) => e.stopPropagation()}
                  className="mt-1 w-[84px] bg-black/60 text-white text-[11px] text-center rounded px-1 py-0.5 outline-none border border-desktop-accent"
                />
              ) : (
              <span className={`mt-1 text-[11px] text-white drop-shadow-lg group-hover:text-desktop-text text-center leading-tight line-clamp-2 max-w-[84px] px-1 py-0.5 rounded break-all ${
                isSelected ? 'bg-sky-500/80' : 'hover:bg-white/20'
              }`}>
                {entry.name}
              </span>
              )}
            </div>
          </div>
        );
      })}

      <div
        data-trash-drop="true"
        className={`absolute pointer-events-auto right-4 bottom-4 w-[88px] flex flex-col items-center cursor-pointer select-none ${
          trashDropActive ? 'scale-110' : ''
        }`}
        title="废纸篓 — 拖入文件或文件夹，双击打开"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={() => openApp('file-manager', { trash: true, initialPath: '/.Trash', windowTitle: '废纸篓' })}
        onContextMenu={(e) => {
          e.preventDefault();
          e.stopPropagation();
          showContextMenu(e.clientX, e.clientY, [
            { label: '打开', action: () => openApp('file-manager', { trash: true, initialPath: '/.Trash', windowTitle: '废纸篓' }) },
            { label: '', action: () => {}, separator: true },
            {
              label: '清倒废纸篓',
              disabled: trashCount === 0,
              action: () => {
                if (!window.confirm('清倒废纸篓后将无法恢复，确定继续吗？')) return;
                void api.emptyTrash().then(() => {
                  setTrashCount(0);
                  window.dispatchEvent(new Event('x:trash-changed'));
                }).catch((err) => {
                  addNotification({
                    type: 'error',
                    title: '清空失败',
                    message: err instanceof Error ? err.message : '无法清空废纸篓',
                  });
                });
              },
            },
          ]);
        }}
        onDragOver={(e) => {
          if (isExternalFileDrag(e.dataTransfer)) return;
          if (!e.dataTransfer.types.includes('application/x-xcomputer-paths')) return;
          e.preventDefault();
          e.stopPropagation();
          setTrashDropActive(true);
        }}
        onDragLeave={() => setTrashDropActive(false)}
        onDrop={(e) => {
          const internal = e.dataTransfer.getData('application/x-xcomputer-paths');
          if (!internal) return;
          e.preventDefault();
          e.stopPropagation();
          setTrashDropActive(false);
          const paths = JSON.parse(internal) as string[];
          void api.moveToTrash(paths).then(() => {
            window.dispatchEvent(new Event('x:desktop-files-changed'));
            window.dispatchEvent(new Event('x:fs-changed'));
            void loadTrashCount();
          }).catch((err) => {
            addNotification({
              type: 'error',
              title: '无法移到废纸篓',
              message: err instanceof Error ? err.message : '操作失败',
            });
          });
        }}
      >
        <div className={`relative w-16 h-16 rounded-[18px] shadow-md flex items-center justify-center ${
          trashDropActive ? 'ring-2 ring-sky-400' : ''
        }`}
          style={{ background: trashCount > 0 ? 'linear-gradient(145deg, #94a3b8 0%, #334155 100%)' : 'linear-gradient(145deg, #cbd5e1 0%, #64748b 100%)' }}
        >
          <Trash2 size={28} className="text-white drop-shadow-sm" />
          {trashCount > 0 && (
            <span className="absolute -top-1 -right-1 min-w-5 h-5 px-1 bg-desktop-accent rounded-full flex items-center justify-center text-[10px] font-semibold text-white">
              {trashCount}
            </span>
          )}
        </div>
        <span className="mt-1 text-[11px] text-white drop-shadow-lg text-center">废纸篓</span>
      </div>

      {/* 拖拽中的悬浮图标预览 */}
      {dragState?.moved && (
        <div
          className="fixed z-[9995] pointer-events-none flex flex-col items-center opacity-90 scale-105"
          style={{
            left: dragState.currentX - 32,
            top: dragState.currentY - 32,
          }}
        >
          {dragState.item.kind === 'app' && (
            <>
              <AppIcon
                appId={String(dragState.item.app.id)}
                iconName={dragState.item.app.icon}
                size="xl"
                imageUrl={
                  dragState.item.app.source === 'miniapp'
                    ? `${API_BASE}/apps/sandbox/${encodeURIComponent(getUserId())}/apps/${dragState.item.app.id}/icon.png`
                    : undefined
                }
              />
              <span className="mt-1 text-[11px] text-white drop-shadow-lg">{dragState.item.app.name}</span>
            </>
          )}
          {dragState.item.kind === 'folder' && (
            <>
              <div className="relative w-16 h-14">
                <div className="absolute inset-0 bg-gradient-to-b from-amber-300 to-amber-500 rounded-lg shadow-lg" />
                <div
                  className="absolute bottom-0 left-0 right-0 h-4 bg-gradient-to-b from-amber-200 to-amber-400 rounded-b-lg"
                  style={{ clipPath: 'polygon(0 30%, 15% 0, 85% 0, 100% 30%, 100% 100%, 0 100%)' }}
                />
              </div>
              <span className="mt-1 text-[11px] text-white drop-shadow-lg">{dragState.item.name}</span>
            </>
          )}
          {dragState.item.kind === 'file' && (
            <>
              <div
                className="w-16 h-16 rounded-[18px] shadow-xl flex items-center justify-center"
                style={{ background: fileIconVisual(dragState.item.entry).bg }}
              >
                {fileIconVisual(dragState.item.entry).icon}
              </div>
              <span className="mt-1 text-[11px] text-white drop-shadow-lg max-w-[84px] truncate">
                {dragState.item.entry.name}
              </span>
            </>
          )}
        </div>
      )}

      {/* Folder popup - macOS style */}
      {expandedFolder && popupPosition && (
        <div
          ref={folderPopupRef}
          className="fixed z-[9999] pointer-events-auto animate-scale-in"
          style={{
            left: popupPosition.x,
            top: popupPosition.y,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div
            className={`absolute left-8 -translate-x-0 w-4 h-2 overflow-hidden ${
              popupPosition.above ? '-bottom-2 rotate-180' : '-top-2'
            }`}
          >
            <div
              className="w-4 h-4 bg-desktop-surface/95 backdrop-blur-xl border border-white/20 mx-auto"
              style={{ clipPath: 'polygon(50% 0%, 0% 100%, 100% 100%)' }}
            />
          </div>

          <div className="bg-desktop-surface/95 backdrop-blur-xl border border-white/20 rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-4 py-3 border-b border-white/10 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <FolderOpen size={16} className="text-amber-400" />
                <span className="text-sm font-medium text-desktop-text">{expandedFolder.name}</span>
              </div>
              <button
                className="w-6 h-6 rounded-full hover:bg-white/10 flex items-center justify-center text-desktop-muted hover:text-desktop-text transition-colors"
                onClick={() => {
                  setExpandedFolderId(null);
                  toggleFolderExpanded(expandedFolder.id);
                }}
              >
                <X size={14} />
              </button>
            </div>

            <div
              className="p-3"
              style={{
                minWidth: popupGrid.cols * (FOLDER_ICON_SIZE / 2 + FOLDER_ICON_GAP),
              }}
            >
              {expandedFolderApps.length === 0 ? (
                <div className="py-8 text-center">
                  <div className="w-16 h-16 mx-auto mb-3 rounded-2xl bg-white/5 flex items-center justify-center">
                    <Folder size={32} className="text-desktop-muted/30" />
                  </div>
                  <p className="text-xs text-desktop-muted">拖拽应用到此处添加</p>
                </div>
              ) : (
                <div
                  className="grid gap-3"
                  style={{
                    gridTemplateColumns: `repeat(${popupGrid.cols}, ${FOLDER_ICON_SIZE / 2 + FOLDER_ICON_GAP}px)`,
                  }}
                >
                  {expandedFolderApps.map((app) => {
                    const isMiniApp = app.source === 'miniapp';
                    const miniAppIconUrl = isMiniApp
                      ? `${API_BASE}/apps/sandbox/${encodeURIComponent(getUserId())}/apps/${app.id}/icon.png`
                      : '';
                    return (
                      <div key={app.id} className="flex flex-col items-center group">
                        <div className="relative hover:scale-105 transition-transform" onDoubleClick={() => openApp(app.id)}>
                          <AppIcon
                            appId={String(app.id)}
                            iconName={app.icon}
                            size="lg"
                            imageUrl={isMiniApp ? miniAppIconUrl : undefined}
                          />
                          <button
                            type="button"
                            className="absolute -top-1 -right-1 w-5 h-5 rounded-full bg-red-500/80 text-white opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity hover:bg-red-500"
                            onClick={(e) => {
                              e.stopPropagation();
                              removeAppFromFolder(expandedFolder.id, app.id as string);
                            }}
                          >
                            <X size={10} />
                          </button>
                        </div>
                        <span className="mt-1 text-[10px] text-desktop-text/80 text-center leading-tight line-clamp-2 max-w-[60px]">
                          {app.name}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      <QuickLookOverlay target={quickLook} onClose={() => setQuickLook(null)} />
      <GetInfoPanel
        info={info}
        onClose={() => setInfo(null)}
        onToggleTag={(tag) => {
          if (!info) return;
          const next = info.tags?.includes(tag) ? (info.tags || []).filter((item) => item !== tag) : [...(info.tags || []), tag];
          void api.setFileTags(info.path, next).then((result) => {
            setInfo({ ...info, tags: result.tags });
            void loadDesktopFiles();
          });
        }}
      />
    </div>
  );
}
