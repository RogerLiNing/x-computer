import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Folder, File, ChevronRight, ArrowUp, Home, HardDrive,
  Trash2, Search, RefreshCw, Edit, FolderPlus, FilePlus,
  ArrowUpDown, ArrowUp as ArrowUpIcon, ArrowDown, Download, Upload, Copy, Users,
  Package, Timer, Archive, FolderArchive,
} from 'lucide-react';

/** 与服务端 SPACE_MOUNT_DIR 一致：根目录下的共享空间文件夹 */
const SPACE_MOUNT_DIR = '共享空间';

const TTL_PRESET_OPTIONS = [
  { seconds: 300, label: '5 分钟' },
  { seconds: 600, label: '10 分钟' },
  { seconds: 1800, label: '30 分钟' },
  { seconds: 3600, label: '1 小时' },
] as const;

import { api } from '@/utils/api';
import { useDesktopStore } from '@/store/desktopStore';
import { useConnectionStore } from '@/store/connectionStore';
import { useConfigStore } from '@/store/configStore';
import { collectDroppedFiles, isExternalFileDrag, uploadDroppedFiles } from '@/utils/dropUpload';
import { applyFinderSelection } from '@/utils/finderSelection';
interface FileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified?: string;
  created?: string;
  /** TTL 安全文件夹，或位于其中的文件 */
  ttlSeconds?: number;
  /** 预计自动删除时间 */
  expiresAt?: string;
  trashId?: string;
  originalPath?: string;
}

interface Props {
  windowId: string;
  metadata?: Record<string, unknown>;
}

export function FileManagerApp({ windowId: _windowId, metadata }: Props) {
  const trashMode = metadata?.trash === true || metadata?.initialPath === '/.Trash';
  const initialPath = typeof metadata?.initialPath === 'string' && metadata.initialPath ? String(metadata.initialPath) : '/';
  const [currentPath, setCurrentPath] = useState(trashMode ? '/.Trash' : initialPath);
  const [files, setFiles] = useState<FileEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(new Set());
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [dragOverList, setDragOverList] = useState(false);
  const [dragOverFolder, setDragOverFolder] = useState<string | null>(null);
  const [uploadingHint, setUploadingHint] = useState<string | null>(null);
  const dragDepthRef = useRef(0);
  const [newItemMode, setNewItemMode] = useState<'file' | 'folder' | 'ttl-folder' | null>(null);
  const [newItemName, setNewItemName] = useState('');
  const [newTtlSeconds, setNewTtlSeconds] = useState(300);
  const [dirTtl, setDirTtl] = useState<{ ttlSeconds: number; createdAt: string } | null>(null);
  type SortKey = 'name' | 'size' | 'modified' | 'created';
  const [sortBy, setSortBy] = useState<SortKey>('name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [workspacePath, setWorkspacePath] = useState<string | null>(null);
  const [downloadHint, setDownloadHint] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const lastClickedRef = useRef<string | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const lastArchiveRef = useRef<{ id: string; fileName: string } | null>(null);
  const [canResumeArchive, setCanResumeArchive] = useState(false);
  const [, setTick] = useState(0);

  const { openApp } = useDesktopStore();
  const { showContextMenu } = useConfigStore();
  const { addNotification } = useConnectionStore();

  useEffect(() => {
    api.getWorkspacePath()
      .then((r) => setWorkspacePath(r.path ?? null))
      .catch(() => setWorkspacePath(null));
  }, []);

  const formatDateTime = (iso: string | undefined): string => {
    if (!iso) return '—';
    try {
      const d = new Date(iso);
      return d.toLocaleString('zh-CN', {
        timeZone: 'Asia/Shanghai',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      }).replace(/\//g, '-');
    } catch {
      return iso;
    }
  };

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else {
      setSortBy(key);
      setSortDir('asc');
    }
  };

  const loadFiles = useCallback(async (dirPath: string) => {
    setLoading(true);
    setError(null);
    try {
      if (trashMode || dirPath === '/.Trash') {
        const result = await api.listTrash();
        setFiles((result.items || []).map((item) => ({
          name: item.name,
          type: item.type,
          size: item.size,
          modified: item.deletedAt,
          created: item.deletedAt,
          trashId: item.id,
          originalPath: item.originalPath,
        })));
        setDirTtl(null);
        return;
      }
      const result = await api.listFiles(dirPath);
      setFiles(result.entries || []);
      setDirTtl(result.ttl ?? null);
    } catch (err: any) {
      setError(err.message);
      setFiles([]);
      setDirTtl(null);
    } finally {
      setLoading(false);
    }
  }, [trashMode]);

  useEffect(() => {
    loadFiles(currentPath);
  }, [currentPath, loadFiles]);

  // 跨浏览器/跨标签实时同步：任何端上传、新建、重命名、删除、压缩或解压后立即刷新当前目录
  useEffect(() => {
    const onFsChanged = () => {
      void loadFiles(currentPath);
    };
    window.addEventListener('x:fs-changed', onFsChanged);
    return () => window.removeEventListener('x:fs-changed', onFsChanged);
  }, [currentPath, loadFiles]);

  // 倒计时刷新（仅在 TTL 目录内）
  useEffect(() => {
    if (!dirTtl && !files.some((f) => f.expiresAt || f.ttlSeconds)) return;
    const id = window.setInterval(() => setTick((n) => n + 1), 1000);
    return () => window.clearInterval(id);
  }, [dirTtl, files]);

  const navigateTo = (name: string) => {
    const newPath = currentPath === '/' ? `/${name}` : `${currentPath}/${name}`;
    setCurrentPath(newPath);
    setSelectedFiles(new Set());
    setSearch('');
  };

  const goUp = () => {
    if (trashMode || currentPath === '/') return;
    const parts = currentPath.split('/').filter(Boolean);
    parts.pop();
    setCurrentPath(parts.length === 0 ? '/' : '/' + parts.join('/'));
    setSelectedFiles(new Set());
  };

  const notifyDesktop = () => {
    window.dispatchEvent(new Event('x:desktop-files-changed'));
    window.dispatchEvent(new Event('x:trash-changed'));
  };

  const handleDelete = async (name: string) => {
    const targets = selectedFiles.has(name) && selectedFiles.size > 1 ? [...selectedFiles] : [name];
    try {
      if (trashMode) {
        if (!window.confirm(`将彻底删除 ${targets.join('、')}，无法恢复。确定继续吗？`)) return;
        const ids = files.filter((f) => targets.includes(f.name) && f.trashId).map((f) => f.trashId!);
        await api.deleteTrashItems(ids);
        addNotification({ type: 'info', title: '已彻底删除', message: targets.join('、') });
      } else {
        const paths = targets.map((item) => (currentPath === '/' ? `/${item}` : `${currentPath}/${item}`));
        await api.moveToTrash(paths);
        addNotification({ type: 'info', title: '已移到废纸篓', message: targets.join('、') });
      }
      setSelectedFiles(new Set());
      loadFiles(currentPath);
      notifyDesktop();
    } catch (err: any) {
      addNotification({ type: 'error', title: '删除失败', message: err.message });
    }
  };

  const handleRestore = async (names?: string[]) => {
    const targets = names ?? [...selectedFiles];
    const ids = files.filter((f) => targets.includes(f.name) && f.trashId).map((f) => f.trashId!);
    if (!ids.length) return;
    try {
      await api.restoreTrash(ids);
      addNotification({ type: 'info', title: '已放回原处', message: targets.join('、') });
      setSelectedFiles(new Set());
      loadFiles(currentPath);
      notifyDesktop();
    } catch (err: any) {
      addNotification({ type: 'error', title: '放回失败', message: err.message });
    }
  };

  const handleEmptyTrash = async () => {
    if (!window.confirm('清倒废纸篓后将无法恢复，确定继续吗？')) return;
    try {
      await api.emptyTrash();
      addNotification({ type: 'info', title: '废纸篓已清空', message: '项目已彻底删除' });
      loadFiles(currentPath);
      notifyDesktop();
    } catch (err: any) {
      addNotification({ type: 'error', title: '清空失败', message: err.message });
    }
  };

  const handleRename = async (oldName: string, newName: string) => {
    if (trashMode) {
      setRenaming(null);
      return;
    }
    if (!newName.trim() || newName === oldName) {
      setRenaming(null);
      return;
    }
    const oldPath = currentPath === '/' ? `/${oldName}` : `${currentPath}/${oldName}`;
    const newPath = currentPath === '/' ? `/${newName}` : `${currentPath}/${newName}`;
    try {
      await api.renameFile(oldPath, newPath);
      addNotification({ type: 'info', title: '已重命名', message: `${oldName} → ${newName}` });
      loadFiles(currentPath);
      notifyDesktop();
    } catch (err: any) {
      addNotification({ type: 'error', title: '重命名失败', message: err.message });
    }
    setRenaming(null);
  };

  const formatTtlLabel = (seconds: number): string => {
    if (seconds < 60) return `${seconds} 秒`;
    if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
    return `${Math.round(seconds / 3600)} 小时`;
  };

  const formatCountdown = (expiresAt?: string): string => {
    if (!expiresAt) return '';
    const ms = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(ms)) return '';
    if (ms <= 0) return '即将删除';
    const sec = Math.ceil(ms / 1000);
    if (sec < 60) return `${sec}s`;
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    if (m < 60) return `${m}:${String(s).padStart(2, '0')}`;
    const h = Math.floor(m / 60);
    return `${h}h${m % 60}m`;
  };

  const handleCreateNew = async () => {
    if (!newItemName.trim()) {
      setNewItemMode(null);
      return;
    }
    const fullPath = currentPath === '/' ? `/${newItemName}` : `${currentPath}/${newItemName}`;
    try {
      if (newItemMode === 'ttl-folder') {
        await api.createDir(fullPath, { ttlSeconds: newTtlSeconds });
        addNotification({
          type: 'info',
          title: '已创建安全文件夹',
          message: `${newItemName}（进入的文件 ${formatTtlLabel(newTtlSeconds)} 后自动删除）`,
        });
      } else if (newItemMode === 'folder') {
        await api.createDir(fullPath);
        addNotification({
          type: 'info',
          title: '已创建文件夹',
          message: newItemName,
        });
      } else {
        await api.writeFile(fullPath, '');
        addNotification({
          type: 'info',
          title: '已创建文件',
          message: newItemName,
        });
      }
      loadFiles(currentPath);
      notifyDesktop();
    } catch (err: any) {
      addNotification({ type: 'error', title: '创建失败', message: err.message });
    }
    setNewItemMode(null);
    setNewItemName('');
  };

  const openFile = (name: string) => {
    const fullPath = currentPath === '/' ? `/${name}` : `${currentPath}/${name}`;
    const ext = name.split('.').pop()?.toLowerCase() || '';
    const imageExts = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'];
    const officeExts = ['docx', 'xlsx', 'pptx', 'pdf'];
    const codeExts = ['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'java', 'json', 'yaml', 'yml', 'toml'];
    const audioExts = ['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'];
    const videoExts = ['mp4', 'webm', 'mov', 'ogg'];
    if (imageExts.includes(ext)) {
      openApp('image-viewer', { filePath: fullPath, fileName: name });
    } else if (officeExts.includes(ext)) {
      openApp('office-viewer', { filePath: fullPath, fileName: name });
    } else if (audioExts.includes(ext)) {
      openApp('media-viewer', { filePath: fullPath, fileName: name, mediaType: 'audio' });
    } else if (videoExts.includes(ext)) {
      openApp('media-viewer', { filePath: fullPath, fileName: name, mediaType: 'video' });
    } else if (codeExts.includes(ext)) {
      openApp('code-editor', { filePath: fullPath, fileName: name });
    } else {
      openApp('text-editor', { filePath: fullPath, fileName: name });
    }
  };

  const fullPathOf = (name: string) => (currentPath === '/' ? `/${name}` : `${currentPath}/${name}`);

  const handleDownload = async (name: string) => {
    const fullPath = fullPathOf(name);
    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setDownloading(true);
    setDownloadHint(`正在下载 ${name}…`);
    try {
      await api.downloadFile(fullPath, name, {
        signal: controller.signal,
        onProgress: (p) => {
          const pct = p.percent != null ? `${p.percent}%` : formatSize(p.received);
          setDownloadHint(`下载 ${name} ${pct}${p.total ? ` / ${formatSize(p.total)}` : ''}（支持中断后续传）`);
        },
      });
      addNotification({ type: 'info', title: '下载完成', message: name });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        addNotification({ type: 'info', title: '下载已暂停', message: '再次下载同一文件将从断点继续' });
      } else {
        addNotification({ type: 'error', title: '下载失败', message: err.message });
      }
    } finally {
      setDownloading(false);
      setDownloadHint(null);
      downloadAbortRef.current = null;
    }
  };

  const runArchiveDownload = async (id: string, fileName: string, entryCount?: number) => {
    downloadAbortRef.current?.abort();
    const controller = new AbortController();
    downloadAbortRef.current = controller;
    lastArchiveRef.current = { id, fileName };
    setCanResumeArchive(false);
    setDownloading(true);
    setDownloadHint(`正在下载 ${fileName}…`);
    try {
      await api.downloadArchive(id, fileName, {
        signal: controller.signal,
        onProgress: (p) => {
          const pct = p.percent != null ? `${p.percent}%` : formatSize(p.received);
          setDownloadHint(`下载 ${fileName} ${pct}${p.total ? ` / ${formatSize(p.total)}` : ''}（可断点续传）`);
        },
      });
      lastArchiveRef.current = null;
      setCanResumeArchive(false);
      addNotification({
        type: 'info',
        title: '打包下载完成',
        message: entryCount != null ? `${fileName}（${entryCount} 个文件）` : fileName,
      });
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        setCanResumeArchive(true);
        addNotification({ type: 'info', title: '下载已暂停', message: '点击「继续下载」可从断点续传，无需重新打包' });
      } else {
        addNotification({ type: 'error', title: '打包下载失败', message: err.message });
      }
    } finally {
      setDownloading(false);
      setDownloadHint(null);
      downloadAbortRef.current = null;
    }
  };

  /** 多选或文件夹：先打包 zip，再带 Range 下载（可断点续传） */
  const handlePackDownload = async (names?: string[]) => {
    const selected = names ?? [...selectedFiles];
    if (selected.length === 0) return;
    const paths = selected.map(fullPathOf);
    setDownloading(true);
    setDownloadHint(`正在打包 ${selected.length} 项…`);
    try {
      const zipName =
        selected.length === 1 ? selected[0] : `x-computer-${selected.length}items`;
      const archive = await api.createArchive(paths, zipName);
      await runArchiveDownload(archive.id, archive.fileName, archive.entryCount);
    } catch (err: any) {
      setDownloading(false);
      setDownloadHint(null);
      addNotification({ type: 'error', title: '打包失败', message: err.message });
    }
  };

  const handleResumeArchive = async () => {
    const last = lastArchiveRef.current;
    if (!last) return;
    await runArchiveDownload(last.id, last.fileName);
  };

  /** 压缩到当前目录下的 zip（写入沙箱，不是下载） */
  const handleCompress = async (names?: string[]) => {
    const selected = names ?? [...selectedFiles];
    if (selected.length === 0) return;
    const paths = selected.map(fullPathOf);
    try {
      const result = await api.compressPaths(paths);
      addNotification({
        type: 'info',
        title: '压缩完成',
        message: `${result.path}（${result.entryCount} 个文件）`,
      });
      loadFiles(currentPath);
    } catch (err: any) {
      addNotification({ type: 'error', title: '压缩失败', message: err.message });
    }
  };

  /** 解压 zip 到同级目录 */
  const handleExtract = async (name: string) => {
    if (!name.toLowerCase().endsWith('.zip')) {
      addNotification({ type: 'error', title: '无法解压', message: '目前仅支持 .zip 文件' });
      return;
    }
    const archive = fullPathOf(name);
    try {
      const result = await api.extractArchive(archive);
      const skipped = result.skipped?.length ? `，跳过 ${result.skipped.length} 项` : '';
      addNotification({
        type: 'info',
        title: '解压完成',
        message: `${result.dest}（${result.entryCount} 个文件${skipped}）`,
      });
      loadFiles(currentPath);
    } catch (err: any) {
      addNotification({ type: 'error', title: '解压失败', message: err.message });
    }
  };

  const selectFile = (file: FileEntry, e: React.MouseEvent) => {
    const names = filtered.map((f) => f.name);
    const next = applyFinderSelection(names, selectedFiles, file.name, e, lastClickedRef.current);
    setSelectedFiles(next.selected);
    lastClickedRef.current = next.lastClicked;
  };

  const uploadItemsToDir = useCallback(
    async (items: Awaited<ReturnType<typeof collectDroppedFiles>>, targetDir: string) => {
      if (!items.length) return;
      setUploadingHint(`正在上传 ${items.length} 个文件…`);
      try {
        const res = await uploadDroppedFiles(items, targetDir, (done, total, name) => {
          if (done < total) setUploadingHint(`正在上传 (${done + 1}/${total}) ${name}`);
        });
        if (res.uploaded.length > 0) {
          addNotification({
            type: 'info',
            title: '上传成功',
            message: `已上传 ${res.uploaded.length} 个文件到 ${targetDir || '/'}`,
          });
          loadFiles(currentPath);
          if (targetDir === '桌面' || targetDir.startsWith('桌面/') || currentPath.startsWith('/桌面')) {
            window.dispatchEvent(new Event('x:desktop-files-changed'));
          }
        }
        if (res.failed.length > 0) {
          addNotification({
            type: 'error',
            title: '部分文件上传失败',
            message: res.failed.map((f) => `${f.name}: ${f.error}`).join('；'),
          });
        }
      } finally {
        setUploadingHint(null);
      }
    },
    [addNotification, currentPath, loadFiles],
  );

  const handleUpload = async () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.onchange = async (e) => {
      const fileList = Array.from((e.target as HTMLInputElement).files ?? []);
      if (!fileList.length) return;
      const targetDir = currentPath === '/' ? '' : currentPath.replace(/^\/+/, '');
      await uploadItemsToDir(
        fileList.map((file) => ({ file, relativePath: file.name })),
        targetDir,
      );
    };
    input.click();
  };

  const handleEmptyContextMenu = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (trashMode) {
      showContextMenu(e.clientX, e.clientY, [
        { label: '清倒废纸篓', action: () => void handleEmptyTrash(), disabled: files.length === 0 },
      ]);
      return;
    }
    showContextMenu(e.clientX, e.clientY, [
      { label: '新建文件夹', action: () => { setNewItemMode('folder'); setNewItemName('未命名文件夹'); } },
      { label: '新建文件', action: () => { setNewItemMode('file'); setNewItemName('新建文件.txt'); } },
    ]);
  };

  const handleFileContextMenu = (e: React.MouseEvent, file: FileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selectedFiles.has(file.name)) {
      setSelectedFiles(new Set([file.name]));
      lastClickedRef.current = file.name;
    }
    if (trashMode) {
      showContextMenu(e.clientX, e.clientY, [
        { label: '放回原处', action: () => void handleRestore(selectedFiles.has(file.name) && selectedFiles.size > 1 ? [...selectedFiles] : [file.name]) },
        { label: '彻底删除', action: () => void handleDelete(file.name) },
        { label: '', action: () => {}, separator: true },
        { label: '清倒废纸篓', action: () => void handleEmptyTrash() },
      ]);
      return;
    }
    const fullPath = currentPath === '/' ? `/${file.name}` : `${currentPath}/${file.name}`;
    const copyPath = () => {
      navigator.clipboard.writeText(fullPath);
      addNotification({ type: 'info', title: '已复制', message: '路径已复制到剪贴板' });
    };
    const attrMsg = [
      `类型: ${file.type}`,
      `大小: ${formatSize(file.size)}`,
      `修改: ${formatDateTime(file.modified)}`,
      file.created != null ? `创建: ${formatDateTime(file.created)}` : null,
    ].filter(Boolean).join(' · ');
    showContextMenu(e.clientX, e.clientY, [
      { label: '打开', action: () => file.type === 'directory' ? navigateTo(file.name) : openFile(file.name) },
      { label: '复制路径', action: copyPath },
      ...(file.type === 'file' ? [{ label: '下载', action: () => handleDownload(file.name) }] : []),
      {
        label: file.type === 'directory' || selectedFiles.size > 1 ? '打包下载' : '打包下载（含此文件）',
        action: () => {
          const names = selectedFiles.has(file.name) && selectedFiles.size > 1
            ? [...selectedFiles]
            : [file.name];
          void handlePackDownload(names);
        },
      },
      {
        label: '压缩为 zip',
        action: () => {
          const names = selectedFiles.has(file.name) && selectedFiles.size > 1
            ? [...selectedFiles]
            : [file.name];
          void handleCompress(names);
        },
      },
      ...(file.type === 'file' && file.name.toLowerCase().endsWith('.zip')
        ? [{ label: '解压到此处', action: () => void handleExtract(file.name) }]
        : []),
      { label: '', action: () => {}, separator: true },
      { label: '重命名', action: () => { setRenaming(file.name); setRenameValue(file.name); }, shortcut: '↩' },
      { label: '移到废纸篓', action: () => handleDelete(file.name), shortcut: '⌘⌫' },
      { label: '', action: () => {}, separator: true },
      { label: '属性', action: () => addNotification({ type: 'info', title: file.name, message: attrMsg }) },
    ]);
  };

  const breadcrumbs = trashMode
    ? ['废纸篓']
    : currentPath === '/' ? ['根目录'] : ['根目录', ...currentPath.split('/').filter(Boolean)];
  let filtered = search ? files.filter((f) => f.name.toLowerCase().includes(search.toLowerCase())) : files;
  filtered = [...filtered].sort((a, b) => {
    let cmp = 0;
    if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
    switch (sortBy) {
      case 'name':
        cmp = a.name.localeCompare(b.name, 'zh-CN');
        break;
      case 'size':
        cmp = a.size - b.size;
        break;
      case 'modified':
        cmp = (new Date(a.modified ?? '').getTime() || 0) - (new Date(b.modified ?? '').getTime() || 0);
        break;
      case 'created':
        cmp = (new Date(a.created ?? a.modified ?? '').getTime() || 0) - (new Date(b.created ?? b.modified ?? '').getTime() || 0);
        break;
      default:
        cmp = a.name.localeCompare(b.name, 'zh-CN');
    }
    return sortDir === 'asc' ? cmp : -cmp;
  });

  return (
    <div
      className="h-full flex flex-col text-sm outline-none"
      tabIndex={0}
      data-file-manager="true"
      onMouseDown={(e) => {
        const target = e.target as HTMLElement;
        if (target.closest('input,textarea,button,select')) return;
        e.currentTarget.focus();
      }}
      onContextMenu={handleEmptyContextMenu}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Delete' || (e.key === 'Backspace' && (e.metaKey || e.ctrlKey))) {
          if (selectedFiles.size === 0 || renaming) return;
          e.preventDefault();
          const first = [...selectedFiles][0];
          if (first) void handleDelete(first);
        }
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
          if (renaming) return;
          e.preventDefault();
          setSelectedFiles(new Set(filtered.map((f) => f.name)));
          return;
        }
        if (e.key === 'Enter' && selectedFiles.size === 1) {
          const name = [...selectedFiles][0]!;
          const file = files.find((f) => f.name === name);
          if (!file || trashMode) return;
          if (file.type === 'directory') navigateTo(file.name);
          else openFile(file.name);
        }
      }}
      onClick={() => setSelectedFiles(new Set())}
    >
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-white/5 bg-white/[0.02] overflow-x-auto" onClick={(e) => e.stopPropagation()}>
        {!trashMode && (
          <>
        <button onClick={goUp} className="p-1.5 rounded hover:bg-white/10 transition-colors" title="上一级 (Alt+↑)">
          <ArrowUp size={14} className="text-desktop-muted" />
        </button>
        <button onClick={() => setCurrentPath('/')} className="p-1.5 rounded hover:bg-white/10 transition-colors" title="主目录">
          <Home size={14} className="text-desktop-muted" />
        </button>
        <button onClick={() => setCurrentPath(`/${SPACE_MOUNT_DIR}`)} className="p-1.5 rounded hover:bg-white/10 transition-colors" title="共享空间：和空间成员共用的文件">
          <Users size={14} className="text-desktop-muted" />
        </button>
          </>
        )}
        <button onClick={() => loadFiles(currentPath)} className="p-1.5 rounded hover:bg-white/10 transition-colors" title="刷新">
          <RefreshCw size={14} className={`text-desktop-muted ${loading ? 'animate-spin' : ''}`} />
        </button>

        <div className="w-px h-5 bg-white/10" />

        {/* New file/folder buttons */}
        {trashMode ? (
          <>
            <button
              onClick={() => void handleRestore()}
              disabled={selectedFiles.size === 0}
              className="shrink-0 whitespace-nowrap px-2 py-1 text-[11px] rounded hover:bg-white/10 disabled:opacity-40"
            >
              放回原处
            </button>
            <button
              onClick={() => void handleEmptyTrash()}
              disabled={files.length === 0}
              className="shrink-0 whitespace-nowrap px-2 py-1 text-[11px] rounded hover:bg-white/10 disabled:opacity-40"
            >
              清倒废纸篓
            </button>
          </>
        ) : (
        <button
          onClick={() => { setNewItemMode('folder'); setNewItemName('未命名文件夹'); }}
          className="p-1.5 rounded hover:bg-white/10 transition-colors"
          title="新建文件夹"
        >
          <FolderPlus size={14} className="text-desktop-muted" />
        </button>
        )}
        {!trashMode && (
        <>
        <button
          onClick={() => { setNewItemMode('ttl-folder'); setNewItemName('安全文件夹'); setNewTtlSeconds(300); }}
          className="p-1.5 rounded hover:bg-white/10 transition-colors"
          title="新建安全文件夹（进入的文件到期自动删除）"
        >
          <Timer size={14} className="text-amber-400/90" />
        </button>
        <button
          onClick={() => { setNewItemMode('file'); setNewItemName('新建文件.txt'); }}
          className="p-1.5 rounded hover:bg-white/10 transition-colors"
          title="新建文件"
        >
          <FilePlus size={14} className="text-desktop-muted" />
        </button>
        </>
        )}
        {!trashMode && (
        <>
        <button
          onClick={handleUpload}
          className="p-1.5 rounded hover:bg-white/10 transition-colors"
          title="上传文件（可多选）"
        >
          <Upload size={14} className="text-desktop-muted" />
        </button>
        <button
          onClick={() => void handlePackDownload()}
          disabled={selectedFiles.size === 0 || downloading}
          className="p-1.5 rounded hover:bg-white/10 transition-colors disabled:opacity-40"
          title="打包下载选中项（多文件打成 zip，支持断点续传）"
        >
          <Package size={14} className="text-desktop-muted" />
        </button>
        <button
          onClick={() => void handleCompress()}
          disabled={selectedFiles.size === 0}
          className="p-1.5 rounded hover:bg-white/10 transition-colors disabled:opacity-40"
          title="压缩选中项为 zip（写入当前目录）"
        >
          <Archive size={14} className="text-desktop-muted" />
        </button>
        </>
        )}
        {downloading && (
          <button
            type="button"
            onClick={() => downloadAbortRef.current?.abort()}
            className="px-2 py-1 text-[11px] rounded bg-white/10 hover:bg-white/15 text-desktop-muted"
            title="暂停下载（可稍后继续）"
          >
            暂停
          </button>
        )}
        {!downloading && canResumeArchive && (
          <button
            type="button"
            onClick={() => void handleResumeArchive()}
            className="px-2 py-1 text-[11px] rounded bg-sky-500/20 hover:bg-sky-500/30 text-sky-100"
            title="从断点继续下载未完成的 zip"
          >
            继续下载
          </button>
        )}

        {/* 宿主机路径 */}
        {workspacePath && !trashMode && (
          <div className="flex items-center gap-1 px-2 py-1 rounded bg-white/5 text-[11px] text-desktop-muted shrink-0 max-w-[240px]" title="沙箱在宿主机上的路径，点击复制">
            <HardDrive size={12} className="shrink-0 text-desktop-muted/70" />
            <span className="truncate font-mono">{workspacePath}</span>
            <button
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(workspacePath);
                  addNotification({ type: 'info', title: '已复制', message: '宿主机路径已复制到剪贴板' });
                } catch (_) {
                  addNotification({ type: 'error', title: '复制失败', message: '无法访问剪贴板' });
                }
              }}
              className="p-0.5 rounded hover:bg-white/10 shrink-0"
              title="复制路径"
            >
              <Copy size={12} />
            </button>
          </div>
        )}
        {workspacePath && !trashMode && <div className="w-px h-5 bg-white/10 shrink-0" />}

        {/* Breadcrumb */}
        <div className="flex items-center gap-1 flex-1 text-xs text-desktop-muted overflow-hidden mx-2">
          {breadcrumbs.map((part, i) => (
            <span key={i} className="flex items-center gap-1 shrink-0">
              {i > 0 && <ChevronRight size={10} className="shrink-0" />}
              <button
                className="hover:text-desktop-text truncate max-w-[120px]"
                onClick={() => {
                  if (i === 0) setCurrentPath('/');
                  else {
                    const path = '/' + breadcrumbs.slice(1, i + 1).join('/');
                    setCurrentPath(path);
                  }
                }}
              >
                {part}
              </button>
            </span>
          ))}
        </div>

        {/* Search */}
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-desktop-muted" />
          <input
            type="text"
            placeholder="搜索..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-40 shrink-0 pl-7 pr-2 py-1 text-xs bg-white/5 border border-white/10 rounded-md text-desktop-text placeholder:text-desktop-muted/50 focus:outline-none focus:border-desktop-highlight/50"
          />
        </div>
      </div>

      {/* File list (supports dragging files/folders from host OS into current directory or onto any subfolder) */}
      <div
        className="flex-1 overflow-auto p-2 relative"
        onClick={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget) setSelectedFiles(new Set());
        }}
        onContextMenu={handleEmptyContextMenu}
        onDragEnter={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.stopPropagation();
          dragDepthRef.current += 1;
          setDragOverList(true);
        }}
        onDragOver={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'copy';
        }}
        onDragLeave={(e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.stopPropagation();
          dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
          if (dragDepthRef.current === 0) {
            setDragOverList(false);
            setDragOverFolder(null);
          }
        }}
        onDrop={async (e) => {
          if (!isExternalFileDrag(e.dataTransfer)) return;
          e.preventDefault();
          e.stopPropagation();
          dragDepthRef.current = 0;
          setDragOverList(false);
          setDragOverFolder(null);
          const items = await collectDroppedFiles(e.dataTransfer);
          const targetDir = currentPath === '/' ? '' : currentPath.replace(/^\/+/, '');
          await uploadItemsToDir(items, targetDir);
        }}
      >
        {(dragOverList || uploadingHint) && (
          <div className="pointer-events-none sticky top-2 z-20 mx-2 mb-2 px-4 py-2.5 rounded-xl border-2 border-dashed border-sky-400/70 bg-sky-500/15 backdrop-blur-md flex items-center justify-center gap-2 text-xs text-sky-100">
            <Upload size={14} className="text-sky-300" />
            <span>
              {uploadingHint ||
                (dragOverFolder
                  ? `松手上传到子文件夹「${dragOverFolder}」`
                  : `松手上传到当前目录「${currentPath}」（支持多文件与文件夹）`)}
            </span>
          </div>
        )}
        {dirTtl && (
          <div className="mx-2 mb-2 px-3 py-2 rounded-lg border border-amber-500/30 bg-amber-500/10 flex items-center gap-2 text-xs text-amber-100/90">
            <Timer size={14} className="text-amber-400 shrink-0" />
            <span>
              安全文件夹：放入的文件将在进入后 {formatTtlLabel(dirTtl.ttlSeconds)} 自动删除
            </span>
          </div>
        )}
        {error ? (
          <div className="text-center py-12 text-red-400/80 text-xs">
            <p>加载失败: {error}</p>
            <button
              onClick={() => loadFiles(currentPath)}
              className="mt-2 px-3 py-1 bg-white/5 rounded-lg hover:bg-white/10 transition-colors text-desktop-muted"
            >
              重试
            </button>
          </div>
        ) : (
          <div className="grid gap-px">
            {/* New item input */}
            {newItemMode && (
              <div className="flex items-center gap-3 px-3 py-2 rounded-lg bg-desktop-highlight/5 border border-desktop-highlight/20">
                {newItemMode === 'ttl-folder' ? (
                  <Timer size={18} className="text-amber-400/90 shrink-0" />
                ) : newItemMode === 'folder' ? (
                  <FolderPlus size={18} className="text-yellow-400/80 shrink-0" />
                ) : (
                  <FilePlus size={18} className="text-desktop-muted shrink-0" />
                )}
                <input
                  type="text"
                  value={newItemName}
                  onChange={(e) => setNewItemName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleCreateNew();
                    if (e.key === 'Escape') { setNewItemMode(null); setNewItemName(''); }
                  }}
                  onBlur={() => {
                    if (newItemMode === 'ttl-folder') return;
                    void handleCreateNew();
                  }}
                  className="flex-1 bg-transparent text-xs text-desktop-text outline-none min-w-0"
                  autoFocus
                  onFocus={(e) => {
                    const dot = newItemName.lastIndexOf('.');
                    e.target.setSelectionRange(0, dot > 0 ? dot : newItemName.length);
                  }}
                />
                {newItemMode === 'ttl-folder' && (
                  <>
                    <select
                      value={newTtlSeconds}
                      onChange={(e) => setNewTtlSeconds(Number(e.target.value))}
                      onMouseDown={(e) => e.stopPropagation()}
                      className="shrink-0 text-xs bg-white/10 border border-white/15 rounded px-2 py-1 text-desktop-text outline-none"
                      title="自动删除时限"
                    >
                      {TTL_PRESET_OPTIONS.map((opt) => (
                        <option key={opt.seconds} value={opt.seconds}>{opt.label}</option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void handleCreateNew()}
                      className="shrink-0 text-xs px-2 py-1 rounded bg-amber-500/20 text-amber-100 hover:bg-amber-500/30"
                    >
                      创建
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => { setNewItemMode(null); setNewItemName(''); }}
                      className="shrink-0 text-xs px-2 py-1 rounded hover:bg-white/10 text-desktop-muted"
                    >
                      取消
                    </button>
                  </>
                )}
              </div>
            )}

            {/* Sortable header */}
            <div className="flex items-center gap-3 px-3 py-1.5 rounded-lg text-[11px] text-desktop-muted border-b border-white/5 mb-1">
              <span className="w-[18px] shrink-0" />
              <button
                className="flex-1 text-left hover:text-desktop-text flex items-center gap-0.5 min-w-0"
                onClick={() => toggleSort('name')}
              >
                <span className="truncate">名称</span>
                {sortBy === 'name' ? (sortDir === 'asc' ? <ArrowUpIcon size={10} /> : <ArrowDown size={10} />) : <ArrowUpDown size={10} className="opacity-50" />}
              </button>
              <button
                className="w-16 text-right hover:text-desktop-text flex items-center justify-end gap-0.5 shrink-0"
                onClick={() => toggleSort('size')}
              >
                大小
                {sortBy === 'size' ? (sortDir === 'asc' ? <ArrowUpIcon size={10} /> : <ArrowDown size={10} />) : <ArrowUpDown size={10} className="opacity-50" />}
              </button>
              <button
                className="w-36 text-right hover:text-desktop-text flex items-center justify-end gap-0.5 shrink-0"
                onClick={() => toggleSort('modified')}
              >
                修改时间
                {sortBy === 'modified' ? (sortDir === 'asc' ? <ArrowUpIcon size={10} /> : <ArrowDown size={10} />) : <ArrowUpDown size={10} className="opacity-50" />}
              </button>
              <button
                className="w-36 text-right hover:text-desktop-text flex items-center justify-end gap-0.5 shrink-0"
                onClick={() => toggleSort('created')}
              >
                创建时间
                {sortBy === 'created' ? (sortDir === 'asc' ? <ArrowUpIcon size={10} /> : <ArrowDown size={10} />) : <ArrowUpDown size={10} className="opacity-50" />}
              </button>
              <span className="w-14 shrink-0" />
            </div>

            {filtered.map((file) => (
              <div
                key={file.name}
                className={`flex items-center gap-3 px-3 py-2 rounded-lg cursor-pointer transition-colors group ${
                  file.type === 'directory' && dragOverFolder === file.name
                    ? 'bg-sky-500/20 ring-1 ring-sky-400/60'
                    : selectedFiles.has(file.name)
                      ? 'bg-desktop-highlight/10'
                      : 'hover:bg-white/5'
                }`}
                onDragLeave={() => {
                  if (dragOverFolder === file.name) setDragOverFolder(null);
                }}
                draggable={!trashMode && renaming !== file.name}
                onDragStart={(e) => {
                  if (trashMode) return;
                  const names = selectedFiles.has(file.name) ? [...selectedFiles] : [file.name];
                  e.dataTransfer.setData('application/x-xcomputer-paths', JSON.stringify(names.map(fullPathOf)));
                  e.dataTransfer.effectAllowed = 'move';
                }}
                onDragOver={(e) => {
                  if (file.type === 'directory' && isExternalFileDrag(e.dataTransfer)) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverFolder(file.name);
                    return;
                  }
                  if (file.type === 'directory' && e.dataTransfer.types.includes('application/x-xcomputer-paths')) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverFolder(file.name);
                  }
                }}
                onDrop={async (e) => {
                  const internal = e.dataTransfer.getData('application/x-xcomputer-paths');
                  if (file.type === 'directory' && internal) {
                    e.preventDefault();
                    e.stopPropagation();
                    setDragOverFolder(null);
                    const paths = JSON.parse(internal) as string[];
                    const destDir = fullPathOf(file.name);
                    try {
                      for (const src of paths) {
                        if (src === destDir || destDir.startsWith(`${src}/`)) continue;
                        const base = src.split('/').filter(Boolean).pop();
                        if (!base) continue;
                        await api.renameFile(src, `${destDir}/${base}`);
                      }
                      loadFiles(currentPath);
                      notifyDesktop();
                    } catch (err: any) {
                      addNotification({ type: 'error', title: '移动失败', message: err.message });
                    }
                    return;
                  }
                  if (file.type !== 'directory' || !isExternalFileDrag(e.dataTransfer)) return;
                  e.preventDefault();
                  e.stopPropagation();
                  dragDepthRef.current = 0;
                  setDragOverList(false);
                  setDragOverFolder(null);
                  const items = await collectDroppedFiles(e.dataTransfer);
                  const base = currentPath === '/' ? '' : currentPath.replace(/^\/+/, '');
                  const subDir = base ? `${base}/${file.name}` : file.name;
                  await uploadItemsToDir(items, subDir);
                }}
                onClick={(e) => { e.stopPropagation(); selectFile(file, e); }}
                onDoubleClick={() => {
                  if (trashMode) return;
                  if (file.type === 'directory') navigateTo(file.name);
                  else openFile(file.name);
                }}
                onContextMenu={(e) => handleFileContextMenu(e, file)}
              >
                {file.type === 'directory' && (currentPath === `/${SPACE_MOUNT_DIR}` || (currentPath === '/' && file.name === SPACE_MOUNT_DIR)) ? (
                  <Users size={18} className="text-sky-400/80 shrink-0" />
                ) : file.type === 'directory' && file.ttlSeconds ? (
                  <span title={`安全文件夹 · ${formatTtlLabel(file.ttlSeconds)}`} className="shrink-0">
                    <Timer size={18} className="text-amber-400/90" />
                  </span>
                ) : file.type === 'directory' ? (
                  <Folder size={18} className="text-yellow-400/80 shrink-0" />
                ) : (
                  <File size={18} className="text-desktop-muted shrink-0" />
                )}

                {renaming === file.name ? (
                  <input
                    type="text"
                    value={renameValue}
                    onChange={(e) => setRenameValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleRename(file.name, renameValue);
                      if (e.key === 'Escape') setRenaming(null);
                    }}
                    onBlur={() => handleRename(file.name, renameValue)}
                    className="flex-1 bg-white/5 text-xs text-desktop-text outline-none px-1 py-0.5 rounded border border-desktop-highlight/30"
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <span className="flex-1 text-desktop-text/90 truncate text-xs flex items-center gap-2 min-w-0">
                    <span className="truncate">{file.name}</span>
                    {file.type === 'directory' && file.ttlSeconds ? (
                      <span className="shrink-0 text-[10px] text-amber-300/80">{formatTtlLabel(file.ttlSeconds)}</span>
                    ) : null}
                    {file.type === 'file' && file.expiresAt ? (
                      <span className="shrink-0 text-[10px] text-amber-300/90 font-mono" title={`将于 ${formatDateTime(file.expiresAt)} 删除`}>
                        {formatCountdown(file.expiresAt)}
                      </span>
                    ) : null}
                  </span>
                )}

                <span className="w-16 text-[11px] text-desktop-muted text-right shrink-0">
                  {file.type === 'file' ? formatSize(file.size) : ''}
                </span>
                <span className="w-36 text-[11px] text-desktop-muted text-right shrink-0">{formatDateTime(file.modified)}</span>
                <span className="w-36 text-[11px] text-desktop-muted text-right shrink-0">{formatDateTime(file.created)}</span>

                <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity w-24 justify-end">
                  {!trashMode && (file.type === 'file' && file.name.toLowerCase().endsWith('.zip') ? (
                    <button
                      className="p-1 rounded hover:bg-white/10"
                      onClick={(e) => { e.stopPropagation(); void handleExtract(file.name); }}
                      title="解压"
                    >
                      <FolderArchive size={12} className="text-desktop-muted" />
                    </button>
                  ) : file.type === 'file' ? (
                    <button
                      className="p-1 rounded hover:bg-white/10"
                      onClick={(e) => { e.stopPropagation(); void handleDownload(file.name); }}
                      title="下载（支持断点续传）"
                    >
                      <Download size={12} className="text-desktop-muted" />
                    </button>
                  ) : (
                    <button
                      className="p-1 rounded hover:bg-white/10"
                      onClick={(e) => { e.stopPropagation(); void handlePackDownload([file.name]); }}
                      title="打包下载文件夹"
                    >
                      <Package size={12} className="text-desktop-muted" />
                    </button>
                  ))}
                  {!trashMode && (
                  <button
                    className="p-1 rounded hover:bg-white/10"
                    onClick={(e) => { e.stopPropagation(); setRenaming(file.name); setRenameValue(file.name); }}
                    title="重命名"
                  >
                    <Edit size={12} className="text-desktop-muted" />
                  </button>
                  )}
                  <button
                    className="p-1 rounded hover:bg-red-500/20"
                    onClick={(e) => { e.stopPropagation(); handleDelete(file.name); }}
                    title={trashMode ? '彻底删除' : '移到废纸篓'}
                  >
                    <Trash2 size={12} className="text-desktop-muted" />
                  </button>
                </div>
              </div>
            ))}

            {!loading && filtered.length === 0 && (
              <div className="text-center py-12 text-desktop-muted text-xs">
                {search ? '没有找到匹配的文件' : currentPath === `/${SPACE_MOUNT_DIR}` ? '你还不在任何共享空间。可以对助手说“建一个叫家庭的空间”。' : '此文件夹为空'}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Status bar */}
      <div className="px-3 py-1.5 border-t border-white/5 text-[11px] text-desktop-muted flex items-center gap-3">
        <HardDrive size={11} />
        <span>{filtered.length} 个项目</span>
        {selectedFiles.size > 0 && (
          <span>
            · {selectedFiles.size} 个选中
            {selectedFiles.size > 0 && (
              <button
                type="button"
                className="ml-1 underline hover:text-desktop-text"
                onClick={() => void handlePackDownload()}
                disabled={downloading}
              >
                打包下载
              </button>
            )}
          </span>
        )}
        {downloadHint && <span className="truncate text-sky-300/90">· {downloadHint}</span>}
        <span className="ml-auto font-mono">{trashMode ? '废纸篓' : currentPath}</span>
      </div>
    </div>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
