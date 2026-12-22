/**
 * 沙箱内压缩 / 解压（zip）。
 */

import fs from 'fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { finished } from 'node:stream/promises';
import { ZipArchive } from 'archiver';
import JSZip from 'jszip';
import type { SandboxFS } from './SandboxFS.js';

const MAX_ENTRIES = 2000;
const MAX_BYTES = 512 * 1024 * 1024;

export interface CompressResult {
  path: string;
  size: number;
  entryCount: number;
}

export interface ExtractResult {
  dest: string;
  entryCount: number;
  skipped: string[];
}

function normalizeUserPath(p: string): string {
  return String(p || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .split('/')
    .filter((part) => part && part !== '.')
    .join('/');
}

function joinUser(dir: string, name: string): string {
  const base = normalizeUserPath(dir);
  const leaf = String(name || '').replace(/^\/+/, '');
  return base ? `${base}/${leaf}` : leaf;
}

function parentOf(userPath: string): string {
  const norm = normalizeUserPath(userPath);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? '' : norm.slice(0, idx);
}

function baseName(userPath: string): string {
  const norm = normalizeUserPath(userPath);
  const idx = norm.lastIndexOf('/');
  return idx < 0 ? norm : norm.slice(idx + 1);
}

/** 拒绝路径穿越与绝对路径的 zip 条目名 */
export function safeZipEntryName(name: string): string | null {
  const raw = String(name || '').replace(/\\/g, '/');
  if (!raw || raw.includes('\0')) return null;
  if (raw.startsWith('/') || raw.startsWith('../') || raw.includes('/../') || raw.endsWith('/..')) return null;
  if (raw === '..' || raw.split('/').includes('..')) return null;
  if (/^[a-zA-Z]:/.test(raw)) return null;
  const parts = raw.split('/').filter((p) => p && p !== '.');
  if (parts.length === 0) return null;
  if (parts.some((p) => p === '..')) return null;
  return parts.join('/');
}

interface CollectedFile {
  sandboxPath: string;
  zipPath: string;
  size: number;
}

async function collect(
  sandbox: SandboxFS,
  userPath: string,
  zipPath: string,
  out: CollectedFile[],
): Promise<void> {
  const st = await sandbox.stat(userPath);
  if (st.isDirectory) {
    const entries = await sandbox.list(userPath);
    for (const entry of entries) {
      await collect(
        sandbox,
        joinUser(userPath, entry.name),
        zipPath ? `${zipPath}/${entry.name}` : entry.name,
        out,
      );
    }
    return;
  }
  out.push({ sandboxPath: userPath, zipPath, size: st.size });
}

export function defaultCompressDest(paths: string[]): string {
  const first = normalizeUserPath(paths[0] || 'archive');
  const parent = parentOf(first);
  const name = paths.length === 1 ? baseName(first) : 'archive';
  const zipName = name.toLowerCase().endsWith('.zip') ? name : `${name}.zip`;
  return parent ? `${parent}/${zipName}` : zipName;
}

export function defaultExtractDest(archivePath: string): string {
  const norm = normalizeUserPath(archivePath);
  const name = baseName(norm).replace(/\.zip$/i, '') || 'extracted';
  const parent = parentOf(norm);
  return parent ? `${parent}/${name}` : name;
}

export async function compressToZip(
  sandbox: SandboxFS,
  paths: string[],
  dest: string,
  options?: { overwrite?: boolean },
): Promise<CompressResult> {
  const unique = [...new Set((paths || []).map(normalizeUserPath).filter(Boolean))];
  if (unique.length === 0) throw new Error('请至少选择一个文件或文件夹');
  const destPath = normalizeUserPath(dest);
  if (!destPath.toLowerCase().endsWith('.zip')) throw new Error('压缩目标须为 .zip 文件');

  if (!options?.overwrite && (await sandbox.exists(destPath))) {
    throw new Error(`目标已存在：/${destPath}（可传 overwrite: true 覆盖）`);
  }

  const files: CollectedFile[] = [];
  let total = 0;
  for (const userPath of unique) {
    const zipRoot = baseName(userPath) || userPath;
    await collect(sandbox, userPath, zipRoot, files);
    total = files.reduce((s, f) => s + f.size, 0);
    if (files.length > MAX_ENTRIES) throw new Error(`文件数超过上限 ${MAX_ENTRIES}`);
    if (total > MAX_BYTES) throw new Error(`总大小超过上限 ${Math.round(MAX_BYTES / (1024 * 1024))} MB`);
  }
  if (files.length === 0) throw new Error('所选路径下没有可压缩的文件');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'x-zip-'));
  const tmpFile = path.join(tmpDir, 'out.zip');
  try {
    const output = createWriteStream(tmpFile);
    const archive = new ZipArchive({ zlib: { level: 6 } });
    const done = finished(output);
    archive.on('error', (err) => output.destroy(err));
    archive.pipe(output);
    for (const file of files) {
      const { stream } = await sandbox.openReadStream(file.sandboxPath);
      archive.append(stream, { name: file.zipPath });
    }
    await archive.finalize();
    await done;

    const buf = await fs.readFile(tmpFile);
    const parent = parentOf(destPath);
    if (parent) await sandbox.mkdir(parent);
    if (options?.overwrite && (await sandbox.exists(destPath))) {
      await sandbox.writeBinary(destPath, buf);
    } else {
      try {
        await sandbox.writeBinaryNew(destPath, buf);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new Error(`目标已存在：/${destPath}`);
        }
        throw err;
      }
    }
    return { path: `/${destPath}`, size: buf.length, entryCount: files.length };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function extractZip(
  sandbox: SandboxFS,
  archivePath: string,
  dest: string,
  options?: { overwrite?: boolean },
): Promise<ExtractResult> {
  const src = normalizeUserPath(archivePath);
  const destRoot = normalizeUserPath(dest);
  if (!src.toLowerCase().endsWith('.zip')) throw new Error('目前仅支持解压 .zip 文件');
  if (!(await sandbox.exists(src))) throw new Error(`找不到压缩包：/${src}`);

  const st = await sandbox.stat(src);
  if (st.isDirectory) throw new Error('压缩包路径不能是文件夹');
  if (st.size > MAX_BYTES) throw new Error(`压缩包过大（上限 ${Math.round(MAX_BYTES / (1024 * 1024))} MB）`);

  const buf = await sandbox.readBinary(src);
  const zip = await JSZip.loadAsync(buf);
  const skipped: string[] = [];
  let count = 0;
  let writtenBytes = 0;

  await sandbox.mkdir(destRoot || '/');

  const entries = Object.values(zip.files);
  if (entries.length > MAX_ENTRIES) throw new Error(`压缩包内文件数超过上限 ${MAX_ENTRIES}`);

  for (const entry of entries) {
    const safe = safeZipEntryName(entry.name);
    if (!safe) {
      skipped.push(entry.name);
      continue;
    }
    if (entry.dir) {
      await sandbox.mkdir(joinUser(destRoot, safe));
      continue;
    }
    const data = await entry.async('nodebuffer');
    writtenBytes += data.length;
    if (writtenBytes > MAX_BYTES) throw new Error(`解压后总大小超过上限 ${Math.round(MAX_BYTES / (1024 * 1024))} MB`);
    const target = joinUser(destRoot, safe);
    const parent = parentOf(target);
    if (parent) await sandbox.mkdir(parent);
    if (!options?.overwrite && (await sandbox.exists(target))) {
      skipped.push(entry.name);
      continue;
    }
    await sandbox.writeBinary(target, data);
    count += 1;
  }

  return {
    dest: destRoot ? `/${destRoot}` : '/',
    entryCount: count,
    skipped,
  };
}
