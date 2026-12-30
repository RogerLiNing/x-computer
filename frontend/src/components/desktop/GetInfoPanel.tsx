import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { TAG_COLORS } from '@/utils/fileTags';

export interface GetInfoData {
  name: string;
  path: string;
  type: 'file' | 'directory';
  size?: number;
  created?: string;
  modified?: string;
  tags?: string[];
}

function formatSize(bytes?: number): string {
  if (bytes == null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  if (!iso.includes('T')) return iso;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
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
}

export function GetInfoPanel({
  info,
  onClose,
  onToggleTag,
}: {
  info: GetInfoData | null;
  onClose: () => void;
  onToggleTag?: (tag: string) => void;
}) {
  useEffect(() => {
    if (!info) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [info, onClose]);

  if (!info) return null;
  return createPortal(
    <div className="fixed inset-0 z-[100000] bg-black/40 flex items-center justify-center p-6" onClick={onClose}>
      <div
        className="w-[360px] rounded-2xl border border-white/10 bg-[#16161a] shadow-2xl p-4 text-sm"
        onClick={(e) => e.stopPropagation()}
        data-get-info="true"
      >
        <div className="flex items-center justify-between mb-3">
          <h2 className="text-desktop-text font-medium truncate">{info.name} 简介</h2>
          <button type="button" className="p-1 rounded hover:bg-white/10" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <dl className="space-y-2 text-xs text-desktop-muted">
          <div className="flex justify-between gap-3"><dt>种类</dt><dd className="text-desktop-text">{info.type === 'directory' ? '文件夹' : '文件'}</dd></div>
          <div className="flex justify-between gap-3"><dt>大小</dt><dd className="text-desktop-text">{info.type === 'file' ? formatSize(info.size) : '—'}</dd></div>
          <div className="flex justify-between gap-3"><dt>位置</dt><dd className="text-desktop-text truncate" title={info.path}>{info.path}</dd></div>
          <div className="flex justify-between gap-3"><dt>创建时间</dt><dd className="text-desktop-text">{formatDateTime(info.created)}</dd></div>
          <div className="flex justify-between gap-3"><dt>修改时间</dt><dd className="text-desktop-text">{formatDateTime(info.modified)}</dd></div>
        </dl>
        <div className="mt-4">
          <div className="text-xs text-desktop-muted mb-2">标签</div>
          <div className="flex flex-wrap gap-2">
            {TAG_COLORS.map((tag) => {
              const active = info.tags?.includes(tag.id);
              return (
                <button
                  key={tag.id}
                  type="button"
                  title={tag.label}
                  onClick={() => onToggleTag?.(tag.id)}
                  className={`w-5 h-5 rounded-full ${tag.className} ${active ? 'ring-2 ring-white' : 'opacity-50'}`}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
