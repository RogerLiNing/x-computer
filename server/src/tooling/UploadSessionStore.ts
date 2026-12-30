/**
 * 大文件分片上传会话存储：
 * - 将每个分片按偏移量直接写入宿主机临时文件，避免整文件驻留内存；
 * - 每个分片默认 4 MB，兼容 Nginx 等反向代理的请求体大小限制；
 * - 全部接收完毕后流式/原子落盘到用户沙箱并清理临时文件。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import type { SandboxFS } from './SandboxFS.js';

export const DEFAULT_UPLOAD_CHUNK_SIZE = 4 * 1024 * 1024; // 4 MB
export const MIN_UPLOAD_CHUNK_SIZE = 256 * 1024; // 256 KB
export const MAX_UPLOAD_CHUNK_SIZE = 16 * 1024 * 1024; // 16 MB
export const MAX_UPLOAD_FILE_BYTES = 10 * 1024 * 1024 * 1024; // 10 GB
const SESSION_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const MAX_ACTIVE_SESSIONS_PER_OWNER = 20;

export interface UploadSession {
  id: string;
  ownerKey: string;
  targetPath: string;
  fileName: string;
  totalSize: number;
  chunkSize: number;
  totalChunks: number;
  absPath: string;
  receivedChunks: Set<number>;
  createdAt: number;
  expiresAt: number;
}

export interface InitUploadOptions {
  ownerKey: string;
  targetPath: string;
  totalSize: number;
  chunkSize?: number;
}

export interface InitUploadResult {
  uploadId: string;
  path: string;
  chunkSize: number;
  totalChunks: number;
  expiresAt: string;
}

function normalizeTargetPath(raw: string): string {
  const cleaned = String(raw || '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!cleaned || cleaned.includes('..') || cleaned.includes('\0')) {
    throw new Error('Invalid path');
  }
  return cleaned;
}

function clampChunkSize(requested?: number): number {
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested <= 0) {
    return DEFAULT_UPLOAD_CHUNK_SIZE;
  }
  return Math.max(MIN_UPLOAD_CHUNK_SIZE, Math.min(MAX_UPLOAD_CHUNK_SIZE, Math.floor(requested)));
}

export class UploadSessionStore {
  private readonly sessions = new Map<string, UploadSession>();
  private readonly root: string;
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(rootDir?: string) {
    this.root = rootDir || path.join(os.tmpdir(), 'x-computer-uploads');
  }

  start(): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => {
      void this.sweep();
    }, 60_000);
    this.sweeper.unref?.();
  }

  stop(): void {
    if (this.sweeper) clearInterval(this.sweeper);
    this.sweeper = null;
  }

  async init(options: InitUploadOptions): Promise<InitUploadResult> {
    const { ownerKey, totalSize } = options;
    if (!ownerKey) throw new Error('缺少上传身份');
    const targetPath = normalizeTargetPath(options.targetPath);

    if (typeof totalSize !== 'number' || !Number.isSafeInteger(totalSize) || totalSize < 0) {
      throw new Error('无效的文件大小');
    }
    if (totalSize > MAX_UPLOAD_FILE_BYTES) {
      throw new Error(`单文件大小超出上限（最大 ${Math.round(MAX_UPLOAD_FILE_BYTES / (1024 * 1024 * 1024))} GB）`);
    }

    await this.sweep();
    let activeForOwner = 0;
    for (const s of this.sessions.values()) {
      if (s.ownerKey === ownerKey) activeForOwner++;
    }
    if (activeForOwner >= MAX_ACTIVE_SESSIONS_PER_OWNER) {
      throw new Error('同时进行的分片上传过多，请稍后重试');
    }

    const chunkSize = clampChunkSize(options.chunkSize);
    const totalChunks = totalSize === 0 ? 0 : Math.ceil(totalSize / chunkSize);
    const id = randomUUID().replace(/-/g, '').slice(0, 24);
    const dir = path.join(this.root, ownerKey.replace(/[^\w-]/g, '_').slice(0, 64));
    await fs.mkdir(dir, { recursive: true });
    const absPath = path.join(dir, `${id}.part`);
    await fs.writeFile(absPath, Buffer.alloc(0));

    const now = Date.now();
    const session: UploadSession = {
      id,
      ownerKey,
      targetPath,
      fileName: path.posix.basename(targetPath) || 'file',
      totalSize,
      chunkSize,
      totalChunks,
      absPath,
      receivedChunks: new Set<number>(),
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
    };
    this.sessions.set(id, session);

    return {
      uploadId: id,
      path: targetPath,
      chunkSize,
      totalChunks,
      expiresAt: new Date(session.expiresAt).toISOString(),
    };
  }

  private getOwnedSession(id: string, ownerKey: string): UploadSession {
    const session = this.sessions.get(id);
    if (!session || session.ownerKey !== ownerKey) {
      throw new Error('上传会话不存在或已过期，请重新上传');
    }
    if (Date.now() > session.expiresAt) {
      void this.remove(id);
      throw new Error('上传会话已过期，请重新上传');
    }
    return session;
  }

  async writeChunk(id: string, ownerKey: string, chunkIndex: number, data: Buffer): Promise<{
    index: number;
    receivedChunks: number;
    totalChunks: number;
  }> {
    const session = this.getOwnedSession(id, ownerKey);
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex >= session.totalChunks) {
      throw new Error(`无效的分片序号: ${chunkIndex}`);
    }
    const offset = chunkIndex * session.chunkSize;
    const expectedLen = Math.min(session.chunkSize, session.totalSize - offset);
    if (data.length !== expectedLen) {
      throw new Error(`分片大小不匹配（期望 ${expectedLen} 字节，实际 ${data.length} 字节）`);
    }

    const fh = await fs.open(session.absPath, 'r+');
    try {
      await fh.write(data, 0, data.length, offset);
    } finally {
      await fh.close();
    }

    session.receivedChunks.add(chunkIndex);
    session.expiresAt = Date.now() + SESSION_TTL_MS;
    return {
      index: chunkIndex,
      receivedChunks: session.receivedChunks.size,
      totalChunks: session.totalChunks,
    };
  }

  async complete(
    id: string,
    ownerKey: string,
    sandbox: SandboxFS,
  ): Promise<{ path: string; fileName: string; size: number }> {
    const session = this.getOwnedSession(id, ownerKey);
    if (session.receivedChunks.size !== session.totalChunks) {
      throw new Error(
        `分片未接收完整（已收到 ${session.receivedChunks.size}/${session.totalChunks}）`,
      );
    }

    const st = await fs.stat(session.absPath);
    if (st.size !== session.totalSize) {
      throw new Error(`文件大小校验失败（期望 ${session.totalSize} 字节，实际 ${st.size} 字节）`);
    }

    this.sessions.delete(id);
    try {
      await sandbox.writeFromFile(session.targetPath, session.absPath);
    } finally {
      await fs.unlink(session.absPath).catch(() => {});
    }

    return {
      path: session.targetPath,
      fileName: session.fileName,
      size: session.totalSize,
    };
  }

  async abort(id: string, ownerKey: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session || session.ownerKey !== ownerKey) return;
    await this.remove(id);
  }

  async remove(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (!session) return;
    this.sessions.delete(id);
    await fs.unlink(session.absPath).catch(() => {});
  }

  async sweep(): Promise<void> {
    const now = Date.now();
    for (const [id, session] of [...this.sessions.entries()]) {
      if (now > session.expiresAt) {
        await this.remove(id);
      }
    }
  }
}

let sharedStore: UploadSessionStore | null = null;
export function getUploadSessionStore(): UploadSessionStore {
  if (!sharedStore) {
    sharedStore = new UploadSessionStore();
    sharedStore.start();
  }
  return sharedStore;
}
