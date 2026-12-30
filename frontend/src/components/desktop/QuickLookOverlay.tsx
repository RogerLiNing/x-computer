import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { File, Folder, X } from 'lucide-react';
import { api } from '@/utils/api';
import { getUserId } from '@/utils/userId';

export interface QuickLookTarget {
  path: string;
  name: string;
  type: 'file' | 'directory';
}

const IMAGE_EXTS = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'svg', 'ico'];
const TEXT_EXTS = ['txt', 'md', 'json', 'ts', 'tsx', 'js', 'jsx', 'py', 'css', 'html', 'csv', 'yml', 'yaml', 'toml'];

export function QuickLookOverlay({
  target,
  onClose,
}: {
  target: QuickLookTarget | null;
  onClose: () => void;
}) {
  const [text, setText] = useState<string | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [folderCount, setFolderCount] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setText(null);
    setImageUrl(null);
    setFolderCount(null);
    setError(null);
    if (!target) return;
    const ext = target.name.split('.').pop()?.toLowerCase() ?? '';
    let revoked: string | null = null;
    let cancelled = false;
    void (async () => {
      try {
        if (target.type === 'directory') {
          const listed = await api.listFiles(target.path);
          if (!cancelled) setFolderCount((listed.entries || []).length);
          return;
        }
        if (IMAGE_EXTS.includes(ext)) {
          const res = await fetch(`/api/fs/read-binary?path=${encodeURIComponent(target.path)}`, {
            headers: { 'X-User-Id': getUserId() },
          });
          if (!res.ok) throw new Error('无法预览图片');
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          revoked = url;
          if (!cancelled) setImageUrl(url);
          return;
        }
        if (TEXT_EXTS.includes(ext)) {
          const result = await api.readFile(target.path);
          const content = typeof result === 'string' ? result : String(result?.content ?? '');
          if (!cancelled) setText(content.slice(0, 8000));
          return;
        }
        if (!cancelled) setText(null);
      } catch (err) {
        if (!cancelled) setError(err instanceof Error ? err.message : '无法预览');
      }
    })();
    return () => {
      cancelled = true;
      if (revoked) URL.revokeObjectURL(revoked);
    };
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === ' ') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [target, onClose]);

  if (!target) return null;

  return createPortal(
    <div
      className="fixed inset-0 z-[100000] bg-black/55 backdrop-blur-sm flex items-center justify-center p-8"
      onClick={onClose}
      data-quick-look="true"
    >
      <div
        className="w-[min(720px,92vw)] max-h-[82vh] rounded-2xl border border-white/10 bg-[#16161a] shadow-2xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2 px-4 py-2 border-b border-white/10 text-sm text-desktop-text">
          {target.type === 'directory' ? <Folder size={16} className="text-yellow-400" /> : <File size={16} />}
          <span className="truncate flex-1">{target.name}</span>
          <button type="button" className="p-1 rounded hover:bg-white/10" onClick={onClose} title="关闭">
            <X size={14} />
          </button>
        </div>
        <div className="flex-1 min-h-[240px] overflow-auto p-4 text-sm text-desktop-muted">
          {error && <p className="text-red-400">{error}</p>}
          {imageUrl && <img src={imageUrl} alt={target.name} className="max-h-[68vh] mx-auto object-contain" />}
          {text != null && <pre className="whitespace-pre-wrap text-xs text-desktop-text/90 font-mono">{text}</pre>}
          {folderCount != null && <p>文件夹，内有 {folderCount} 个项目</p>}
          {!error && !imageUrl && text == null && folderCount == null && (
            <p>此类型暂不支持完整预览。可双击用对应应用打开。</p>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
