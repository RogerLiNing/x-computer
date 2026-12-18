import { useCallback, useEffect, useState } from 'react';
import { api } from '@/utils/api';
import { useDesktopStore } from '@/store/desktopStore';
import { useConfigStore } from '@/store/configStore';
import { useConnectionStore } from '@/store/connectionStore';
import {
  collectDroppedFiles,
  downloadSandboxFile,
  isExternalFileDrag,
  uploadDroppedFiles,
} from '@/utils/dropUpload';
import {
  Download,
  File,
  FileSpreadsheet,
  FileText,
  Folder,
  FolderOpen,
  Image as ImageIcon,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';

interface DesktopFileEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  modified?: string;
}

const DESKTOP_DIR = '桌面';

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileIcon(entry: DesktopFileEntry) {
  if (entry.type === 'directory') return <Folder size={18} className="text-amber-400 shrink-0" />;
  const ext = entry.name.split('.').pop()?.toLowerCase() ?? '';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp'].includes(ext)) {
    return <ImageIcon size={18} className="text-sky-400 shrink-0" />;
  }
  if (['xls', 'xlsx', 'csv'].includes(ext)) {
    return <FileSpreadsheet size={18} className="text-emerald-400 shrink-0" />;
  }
  if (['pdf', 'doc', 'docx', 'ppt', 'pptx', 'md', 'txt'].includes(ext)) {
    return <FileText size={18} className="text-indigo-400 shrink-0" />;
  }
  return <File size={18} className="text-zinc-300 shrink-0" />;
}

export function DesktopFilesLayer() {
  const openApp = useDesktopStore((s) => s.openApp);
  const showContextMenu = useConfigStore((s) => s.showContextMenu);
  const addNotification = useConnectionStore((s) => s.addNotification);

  const [entries, setEntries] = useState<DesktopFileEntry[]>([]);
  const [hoverFolder, setHoverFolder] = useState<string | null>(null);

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
      setEntries(sorted);
    } catch {
      // 桌面目录尚未创建时忽略
      setEntries([]);
    }
  }, []);

  useEffect(() => {
    void loadDesktopFiles();
    const onRefresh = () => { void loadDesktopFiles(); };
    window.addEventListener('x:desktop-files-changed', onRefresh);
    return () => window.removeEventListener('x:desktop-files-changed', onRefresh);
  }, [loadDesktopFiles]);

  const handleOpenEntry = (entry: DesktopFileEntry) => {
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
      void handleDownload(entry);
    }
  };

  const handleDownload = async (entry: DesktopFileEntry) => {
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
  };

  const handleDelete = async (entry: DesktopFileEntry) => {
    if (!window.confirm(`确定删除桌面${entry.type === 'directory' ? '文件夹' : '文件'}「${entry.name}」吗？`)) return;
    try {
      await api.deleteFile(`/${DESKTOP_DIR}/${entry.name}`);
      await loadDesktopFiles();
    } catch (err) {
      addNotification({
        type: 'error',
        title: '删除失败',
        message: err instanceof Error ? err.message : '删除失败',
      });
    }
  };

  const handleFolderDrop = async (e: React.DragEvent, folderName: string) => {
    if (!isExternalFileDrag(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setHoverFolder(null);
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
        title: '部分文件上传失败',
        message: res.failed.map((f) => `${f.name}: ${f.error}`).join('；'),
      });
    }
  };

  const handleContextMenu = (e: React.MouseEvent, entry: DesktopFileEntry) => {
    e.preventDefault();
    e.stopPropagation();
    showContextMenu(e.clientX, e.clientY, [
      { label: entry.type === 'directory' ? '打开文件夹' : '打开 / 预览', action: () => handleOpenEntry(entry) },
      ...(entry.type === 'file' ? [{ label: '下载到本地', action: () => void handleDownload(entry) }] : []),
      { label: '在文件管理中查看', action: () => openApp('file-manager', { initialPath: `/${DESKTOP_DIR}` }) },
      { label: '', action: () => {}, separator: true },
      { label: '删除', action: () => void handleDelete(entry) },
    ]);
  };

  if (entries.length === 0) return null;

  return (
    <div className="absolute bottom-4 left-4 z-10 max-w-[560px] pointer-events-auto">
      <div className="rounded-2xl bg-black/35 backdrop-blur-xl border border-white/10 shadow-xl px-3 py-2.5">
        <div className="flex items-center justify-between gap-3 mb-2">
          <div className="flex items-center gap-1.5 text-[11px] font-medium text-white/85">
            <Upload size={12} className="text-sky-400" />
            <span>桌面文件（{entries.length}）</span>
            <span className="text-[10px] text-white/45 font-normal">拖文件到桌面即可上传 · 点下载带走</span>
          </div>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => openApp('file-manager', { initialPath: `/${DESKTOP_DIR}` })}
              title="在文件管理中打开桌面目录"
              className="p-1 rounded hover:bg-white/10 text-white/60 hover:text-white"
            >
              <FolderOpen size={12} />
            </button>
            <button
              type="button"
              onClick={() => void loadDesktopFiles()}
              title="刷新桌面文件"
              className="p-1 rounded hover:bg-white/10 text-white/60 hover:text-white"
            >
              <RefreshCw size={12} />
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 max-h-[168px] overflow-y-auto pr-0.5">
          {entries.map((entry) => {
            const isTargetFolder = entry.type === 'directory' && hoverFolder === entry.name;
            return (
              <div
                key={entry.name}
                onDoubleClick={() => handleOpenEntry(entry)}
                onContextMenu={(e) => handleContextMenu(e, entry)}
                onDragOver={(e) => {
                  if (entry.type === 'directory' && isExternalFileDrag(e.dataTransfer)) {
                    e.preventDefault();
                    e.stopPropagation();
                    setHoverFolder(entry.name);
                  }
                }}
                onDragLeave={() => {
                  if (hoverFolder === entry.name) setHoverFolder(null);
                }}
                onDrop={(e) => {
                  if (entry.type === 'directory') void handleFolderDrop(e, entry.name);
                }}
                className={`group flex items-center gap-2 px-2.5 py-1.5 rounded-xl border transition-all cursor-pointer max-w-[230px] ${
                  isTargetFolder
                    ? 'bg-sky-500/25 border-sky-400/60 scale-[1.02]'
                    : 'bg-white/[0.06] hover:bg-white/[0.12] border-white/[0.08]'
                }`}
                title={`${entry.name}${entry.size ? ` (${formatBytes(entry.size)})` : ''} — 双击打开，点击右侧图标下载`}
              >
                {getFileIcon(entry)}
                <div className="min-w-0 flex-1">
                  <div className="text-[11px] text-white/90 truncate">{entry.name}</div>
                  {entry.type === 'file' && entry.size > 0 && (
                    <div className="text-[9px] text-white/45">{formatBytes(entry.size)}</div>
                  )}
                </div>
                <div className="flex items-center gap-0.5 shrink-0">
                  {entry.type === 'file' && (
                    <button
                      type="button"
                      title="下载到本地"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDownload(entry);
                      }}
                      className="p-1 rounded-md bg-sky-500/20 hover:bg-sky-500/35 text-sky-300 transition-colors"
                    >
                      <Download size={11} />
                    </button>
                  )}
                  <button
                    type="button"
                    title="删除"
                    onClick={(e) => {
                      e.stopPropagation();
                      void handleDelete(entry);
                    }}
                    className="opacity-0 group-hover:opacity-100 p-1 rounded-md hover:bg-rose-500/25 text-white/50 hover:text-rose-300 transition-opacity"
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
