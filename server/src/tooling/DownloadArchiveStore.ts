/**
 * 批量打包下载：将多选路径打成 zip，落盘后支持 Range 断点续传。
 */

import fs from 'fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import path from 'path';
import os from 'os';
import { randomUUID } from 'node:crypto';
import { finished } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { ZipArchive } from 'archiver';
import type { SandboxFS } from './SandboxFS.js';

const MAX_ENTRIES = 2000;
const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024; // 512 MB
const ARCHIVE_TTL_MS = 60 * 60 * 1000; // 1 hour

export interface ArchiveMeta {
  id: string;
  ownerKey: string;
  fileName: string;
  absPath: string;
  size: number;
  createdAt: number;
  expiresAt: number;
  entryCount: number;
}

interface CollectedFile {
  sandboxPath: string;
  zipPath: string;
  size: number;
}

function normalizePath(p: string): string {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
}

function safeZipName(name: string): string {
  const base = name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'archive';
  return base.toLowerCase().endsWith('.zip') ? base : `${base}.zip`;
}

export class DownloadArchiveStore {
  private readonly archives = new Map<string, ArchiveMeta>();
  private readonly root: string;
  private sweeper: ReturnType<typeof setInterval> | null = null;

  constructor(rootDir?: string) {
    this.root = rootDir || path.join(os.tmpdir(), 'x-computer-archives');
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

  async createArchive(
    ownerKey: string,
    sandbox: SandboxFS,
    paths: string[],
    fileName?: string,
  ): Promise<ArchiveMeta> {
    if (!ownerKey) throw new Error('缺少下载身份');
    const unique = [...new Set((paths || []).map(normalizePath).filter(Boolean))];
    if (unique.length === 0) throw new Error('请至少选择一个文件或文件夹');
    if (unique.length > MAX_ENTRIES) throw new Error(`一次最多选择 ${MAX_ENTRIES} 个路径`);

    const files: CollectedFile[] = [];
    let totalBytes = 0;
    for (const userPath of unique) {
      await this.collect(sandbox, userPath, path.posix.basename(userPath) || userPath, files, () => {
        totalBytes = files.reduce((sum, f) => sum + f.size, 0);
        if (files.length > MAX_ENTRIES) throw new Error(`打包文件数超过上限 ${MAX_ENTRIES}`);
        if (totalBytes > MAX_UNCOMPRESSED_BYTES) {
          throw new Error(`打包总大小超过上限 ${Math.round(MAX_UNCOMPRESSED_BYTES / (1024 * 1024))} MB`);
        }
      });
    }
    if (files.length === 0) throw new Error('所选路径下没有可下载的文件');

    const id = randomUUID().replace(/-/g, '').slice(0, 24);
    const dir = path.join(this.root, ownerKey.replace(/[^\w-]/g, '_').slice(0, 64));
    await fs.mkdir(dir, { recursive: true });
    const absPath = path.join(dir, `${id}.zip`);
    const zipName = safeZipName(
      fileName ||
        (unique.length === 1 ? path.posix.basename(unique[0]) : `x-computer-${files.length}files`),
    );

    await this.writeZip(sandbox, files, absPath);
    const st = await fs.stat(absPath);
    const now = Date.now();
    const meta: ArchiveMeta = {
      id,
      ownerKey,
      fileName: zipName,
      absPath,
      size: st.size,
      createdAt: now,
      expiresAt: now + ARCHIVE_TTL_MS,
      entryCount: files.length,
    };
    this.archives.set(id, meta);
    return meta;
  }

  get(id: string, ownerKey: string): ArchiveMeta | null {
    const meta = this.archives.get(id);
    if (!meta) return null;
    if (meta.ownerKey !== ownerKey) return null;
    if (Date.now() > meta.expiresAt) {
      void this.remove(id);
      return null;
    }
    return meta;
  }

  openStream(meta: ArchiveMeta, range?: { start: number; end: number }): Readable {
    if (!range) return createReadStream(meta.absPath);
    return createReadStream(meta.absPath, { start: range.start, end: range.end });
  }

  async remove(id: string): Promise<void> {
    const meta = this.archives.get(id);
    if (!meta) return;
    this.archives.delete(id);
    try {
      await fs.unlink(meta.absPath);
    } catch {
      /* ignore */
    }
  }

  async sweep(): Promise<void> {
    const now = Date.now();
    for (const [id, meta] of [...this.archives.entries()]) {
      if (now > meta.expiresAt) await this.remove(id);
    }
  }

  private async collect(
    sandbox: SandboxFS,
    userPath: string,
    zipPath: string,
    out: CollectedFile[],
    afterEach: () => void,
  ): Promise<void> {
    const st = await sandbox.stat(userPath);
    if (st.isDirectory) {
      const entries = await sandbox.list(userPath);
      for (const entry of entries) {
        const childUser = userPath ? `${userPath.replace(/\/$/, '')}/${entry.name}` : entry.name;
        const childZip = zipPath ? `${zipPath}/${entry.name}` : entry.name;
        await this.collect(sandbox, childUser, childZip, out, afterEach);
      }
      return;
    }
    out.push({ sandboxPath: userPath, zipPath, size: st.size });
    afterEach();
  }

  private async writeZip(sandbox: SandboxFS, files: CollectedFile[], absPath: string): Promise<void> {
    const output = createWriteStream(absPath);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const done = finished(output);
    archive.on('error', (err) => {
      output.destroy(err);
    });
    archive.pipe(output);

    for (const file of files) {
      const { stream } = await sandbox.openReadStream(file.sandboxPath);
      archive.append(stream, { name: file.zipPath });
    }
    await archive.finalize();
    await done;
  }
}

let singleton: DownloadArchiveStore | null = null;

export function getDownloadArchiveStore(): DownloadArchiveStore {
  if (!singleton) {
    singleton = new DownloadArchiveStore();
    if (process.env.NODE_ENV !== 'test') singleton.start();
  }
  return singleton;
}

/** 测试用：重置单例 */
export function resetDownloadArchiveStoreForTests(): void {
  if (singleton) {
    singleton.stop();
    singleton = null;
  }
}
