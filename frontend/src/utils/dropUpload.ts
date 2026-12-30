/**
 * 通用拖放上传工具：支持从宿主电脑（macOS / Windows）拖入单个文件、多个文件或整个文件夹，
 * 自动保留目录层级并上传到指定沙箱目录。
 */

import { api } from '@/utils/api';

export interface DroppedFileItem {
  file: File;
  /** 相对于投放根目录的路径，例如 "报价单.xlsx" 或 "客户资料/合同.pdf" */
  relativePath: string;
}

interface FileSystemEntryLike {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (cb: (file: File) => void, errCb?: (err: unknown) => void) => void;
  createReader?: () => {
    readEntries: (cb: (entries: FileSystemEntryLike[]) => void, errCb?: (err: unknown) => void) => void;
  };
}

function readAllDirectoryEntries(entry: FileSystemEntryLike): Promise<FileSystemEntryLike[]> {
  return new Promise((resolve) => {
    const reader = entry.createReader?.();
    if (!reader) return resolve([]);
    const results: FileSystemEntryLike[] = [];
    const readBatch = () => {
      reader.readEntries(
        (batch) => {
          if (!batch.length) return resolve(results);
          results.push(...batch);
          readBatch();
        },
        () => resolve(results),
      );
    };
    readBatch();
  });
}

async function collectEntry(entry: FileSystemEntryLike, prefix: string): Promise<DroppedFileItem[]> {
  if (entry.isFile && entry.file) {
    const file = await new Promise<File | null>((resolve) => {
      entry.file!(
        (f) => resolve(f),
        () => resolve(null),
      );
    });
    if (!file) return [];
    const rel = prefix ? `${prefix}/${file.name}` : file.name;
    return [{ file, relativePath: rel }];
  }
  if (entry.isDirectory) {
    const subPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
    const children = await readAllDirectoryEntries(entry);
    const out: DroppedFileItem[] = [];
    for (const child of children) {
      out.push(...(await collectEntry(child, subPrefix)));
    }
    return out;
  }
  return [];
}

/** 判断拖拽事件是否来自操作系统外部文件（而非桌面内部图标拖拽） */
export function isExternalFileDrag(dataTransfer: DataTransfer | null | undefined): boolean {
  if (!dataTransfer) return false;
  if (dataTransfer.files && dataTransfer.files.length > 0) return true;
  const types = Array.from(dataTransfer.types ?? []);
  return types.includes('Files');
}

/** 从 DataTransfer 收集所有拖入的文件（支持递归展开文件夹） */
export async function collectDroppedFiles(dataTransfer: DataTransfer): Promise<DroppedFileItem[]> {
  const items = Array.from(dataTransfer.items ?? []);
  const entries: FileSystemEntryLike[] = [];
  for (const item of items) {
    const getter = (item as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntryLike | null }).webkitGetAsEntry;
    if (typeof getter === 'function') {
      const entry = getter.call(item);
      if (entry) entries.push(entry);
    }
  }

  if (entries.length > 0) {
    const out: DroppedFileItem[] = [];
    for (const entry of entries) {
      out.push(...(await collectEntry(entry, '')));
    }
    if (out.length > 0) return out;
  }

  return Array.from(dataTransfer.files ?? []).map((file) => ({
    file,
    relativePath: file.name,
  }));
}

export interface BatchUploadResult {
  uploaded: Array<{ name: string; path: string }>;
  failed: Array<{ name: string; error: string }>;
}

function sanitizeSegment(seg: string): string {
  return seg.replace(/[\\:*?"<>|\x00]/g, '_').trim() || 'file';
}

/** 将收集到的文件批量上传到目标目录（targetDir 为空或 '/' 时上传到根目录） */
export async function uploadDroppedFiles(
  items: DroppedFileItem[],
  targetDir: string,
  onProgress?: (done: number, total: number, currentName: string, currentFilePercent?: number) => void,
): Promise<BatchUploadResult> {
  const cleanDir = targetDir.replace(/^\/+|\/+$/g, '');
  const uploaded: Array<{ name: string; path: string }> = [];
  const failed: Array<{ name: string; error: string }> = [];

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    onProgress?.(i, items.length, item.file.name, item.file.size > 4 * 1024 * 1024 ? 0 : undefined);
    const safeRel = item.relativePath
      .split('/')
      .filter((s) => s && s !== '.' && s !== '..')
      .map(sanitizeSegment)
      .join('/');
    const targetPath = cleanDir ? `${cleanDir}/${safeRel}` : safeRel;
    try {
      const res = await api.uploadFile(item.file, targetPath, {
        onProgress: (loaded, total) => {
          if (total > 4 * 1024 * 1024) {
            const pct = Math.min(100, Math.round((loaded / total) * 100));
            onProgress?.(i, items.length, item.file.name, pct);
          }
        },
      });
      uploaded.push({ name: item.file.name, path: res?.path || targetPath });
    } catch (err) {
      failed.push({
        name: item.file.name,
        error: err instanceof Error ? err.message : '上传失败',
      });
    }
  }
  onProgress?.(items.length, items.length, '');
  return { uploaded, failed };
}

/** 触发浏览器下载沙箱文件 */
export async function downloadSandboxFile(path: string, filename?: string): Promise<void> {
  await api.downloadFile(path, filename);
}
