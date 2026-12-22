/**
 * 支持 HTTP Range 的断点续传下载。
 * 进度保存在 IndexedDB；中断后再次调用同一 key 可从已下字节继续。
 */

const DB_NAME = 'x-computer-downloads';
const STORE = 'parts';
const CHUNK_FLUSH_BYTES = 2 * 1024 * 1024;

export interface DownloadProgress {
  received: number;
  total: number | null;
  percent: number | null;
}

export interface ResumableDownloadOptions {
  url: string;
  fileName: string;
  headers?: Record<string, string>;
  /** 用于区分同一 URL 的不同任务（如不同 archive id） */
  key?: string;
  signal?: AbortSignal;
  onProgress?: (progress: DownloadProgress) => void;
}

interface StoredPart {
  key: string;
  fileName: string;
  etag: string | null;
  total: number | null;
  received: number;
  chunks: ArrayBuffer[];
  updatedAt: number;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB 打开失败'));
  });
}

async function idbGet(key: string): Promise<StoredPart | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result as StoredPart | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(part: StoredPart): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(part);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbDelete(key: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function parseTotal(res: Response, fallback: number | null): number | null {
  const cr = res.headers.get('content-range');
  if (cr) {
    const m = /\/(\d+)\s*$/.exec(cr);
    if (m) return Number(m[1]);
  }
  if (res.status === 200) {
    const len = res.headers.get('content-length');
    if (len && /^\d+$/.test(len)) return Number(len);
  }
  return fallback;
}

function triggerSave(blob: Blob, fileName: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(link.href);
}

export async function getPendingDownload(key: string): Promise<{ received: number; total: number | null; fileName: string } | null> {
  try {
    const part = await idbGet(key);
    if (!part || part.received <= 0) return null;
    return { received: part.received, total: part.total, fileName: part.fileName };
  } catch {
    return null;
  }
}

export async function clearPendingDownload(key: string): Promise<void> {
  try {
    await idbDelete(key);
  } catch {
    /* ignore */
  }
}

/** 带断点续传的下载；完成后触发浏览器保存并清除本地进度。 */
export async function resumableDownload(options: ResumableDownloadOptions): Promise<void> {
  const key = options.key || options.url;
  const headers: Record<string, string> = { ...(options.headers || {}) };
  let stored: StoredPart | undefined;
  try {
    stored = await idbGet(key);
  } catch {
    stored = undefined;
  }

  let chunks: Blob[] = stored?.chunks?.length
    ? stored.chunks.map((buf) => new Blob([buf]))
    : [];
  let received = stored?.received ?? 0;
  let total = stored?.total ?? null;
  const fileName = options.fileName || stored?.fileName || 'download';

  if (received > 0) {
    headers.Range = `bytes=${received}-`;
  }

  const res = await fetch(options.url, { headers, signal: options.signal });
  if (res.status === 416) {
    await idbDelete(key);
    throw new Error('续传范围无效，请重新下载');
  }
  if (!res.ok && res.status !== 206) {
    const text = await res.text();
    let msg = text || `HTTP ${res.status}`;
    try {
      const j = JSON.parse(text) as { error?: string };
      if (j?.error) msg = j.error;
    } catch {
      /* ignore */
    }
    throw new Error(msg);
  }

  // 服务器不支持 Range 时回退整文件
  if (res.status === 200 && received > 0) {
    chunks = [];
    received = 0;
  }

  total = parseTotal(res, total);
  const etag = res.headers.get('etag');
  if (stored?.etag && etag && stored.etag !== etag) {
    chunks = [];
    received = 0;
  }

  if (!res.body) {
    const blob = await res.blob();
    triggerSave(blob, fileName);
    await idbDelete(key).catch(() => undefined);
    return;
  }

  const reader = res.body.getReader();
  let pending: Uint8Array[] = [];
  let pendingBytes = 0;

  const flush = async () => {
    if (!pending.length) return;
    const merged = new Blob(pending.map((chunk) => {
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      return copy;
    }));
    chunks.push(merged);
    pending = [];
    pendingBytes = 0;
    const buffers = await Promise.all(chunks.map(async (c) => c.arrayBuffer()));
    await idbPut({
      key,
      fileName,
      etag,
      total,
      received,
      chunks: buffers,
      updatedAt: Date.now(),
    });
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value?.byteLength) continue;
      pending.push(value);
      pendingBytes += value.byteLength;
      received += value.byteLength;
      options.onProgress?.({
        received,
        total,
        percent: total && total > 0 ? Math.min(100, Math.round((received / total) * 100)) : null,
      });
      if (pendingBytes >= CHUNK_FLUSH_BYTES) await flush();
    }
    await flush();
  } catch (err) {
    await flush().catch(() => undefined);
    throw err;
  }

  const finalBlob = new Blob(chunks);
  triggerSave(finalBlob, fileName);
  await idbDelete(key).catch(() => undefined);
}
