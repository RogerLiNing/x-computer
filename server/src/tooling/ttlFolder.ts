/**
 * TTL（自毁）文件夹：进入其中的文件在 ttlSeconds 后自动删除，计时自进入起算。
 * 元数据存于隐藏文件 .x-ttl.json / .x-ttl-entries.json（list 会跳过点文件）。
 */

import fs from 'fs/promises';
import path from 'path';
import type { FSEntry, SandboxFS } from './SandboxFS.js';

export const TTL_META_NAME = '.x-ttl.json';
export const TTL_ENTRIES_NAME = '.x-ttl-entries.json';

/** 允许的 TTL 秒数：1 分钟～24 小时 */
export const TTL_MIN_SECONDS = 60;
export const TTL_MAX_SECONDS = 86400;

export const TTL_PRESETS = [
  { seconds: 300, label: '5 分钟' },
  { seconds: 600, label: '10 分钟' },
  { seconds: 1800, label: '30 分钟' },
  { seconds: 3600, label: '1 小时' },
] as const;

export interface TtlFolderConfig {
  version: 1;
  ttlSeconds: number;
  createdAt: string;
}

export interface TtlEntriesFile {
  version: 1;
  entries: Record<string, { enteredAt: string }>;
}

function normalizeUserPath(userPath: string): string {
  const raw = String(userPath || '').replace(/\\/g, '/');
  const parts = raw.split('/').filter((p) => p && p !== '.');
  if (parts.some((p) => p === '..')) throw new Error('Path traversal detected — access denied');
  return parts.join('/');
}

function parentDir(userPath: string): string | null {
  const norm = normalizeUserPath(userPath);
  if (!norm) return null;
  const idx = norm.lastIndexOf('/');
  if (idx < 0) return '';
  return norm.slice(0, idx);
}

function joinUser(dir: string, name: string): string {
  const base = normalizeUserPath(dir);
  const leaf = String(name || '').replace(/^\/+/, '');
  return base ? `${base}/${leaf}` : leaf;
}

function relativeTo(dir: string, filePath: string): string {
  const base = normalizeUserPath(dir);
  const full = normalizeUserPath(filePath);
  if (!base) return full;
  if (full === base) return '';
  if (!full.startsWith(base + '/')) throw new Error('Path is not under TTL folder');
  return full.slice(base.length + 1);
}

export function clampTtlSeconds(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) throw new Error(`ttlSeconds 须为 ${TTL_MIN_SECONDS}–${TTL_MAX_SECONDS} 的整数秒`);
  const sec = Math.floor(n);
  if (sec < TTL_MIN_SECONDS || sec > TTL_MAX_SECONDS) {
    throw new Error(`ttlSeconds 须为 ${TTL_MIN_SECONDS}–${TTL_MAX_SECONDS} 的整数秒`);
  }
  return sec;
}

async function readJson<T>(sandbox: SandboxFS, filePath: string): Promise<T | null> {
  try {
    if (!(await sandbox.exists(filePath))) return null;
    const raw = await sandbox.read(filePath);
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeJson(sandbox: SandboxFS, filePath: string, data: unknown): Promise<void> {
  await sandbox.writeOverwrite(filePath, JSON.stringify(data, null, 2) + '\n');
}

export async function readTtlConfig(sandbox: SandboxFS, dirPath: string): Promise<TtlFolderConfig | null> {
  const meta = await readJson<TtlFolderConfig>(sandbox, joinUser(dirPath, TTL_META_NAME));
  if (!meta || meta.version !== 1 || typeof meta.ttlSeconds !== 'number') return null;
  try {
    clampTtlSeconds(meta.ttlSeconds);
  } catch {
    return null;
  }
  return meta;
}

export async function writeTtlConfig(sandbox: SandboxFS, dirPath: string, ttlSeconds: number): Promise<TtlFolderConfig> {
  const sec = clampTtlSeconds(ttlSeconds);
  const config: TtlFolderConfig = {
    version: 1,
    ttlSeconds: sec,
    createdAt: new Date().toISOString(),
  };
  await sandbox.mkdir(dirPath);
  await writeJson(sandbox, joinUser(dirPath, TTL_META_NAME), config);
  const existing = await readJson<TtlEntriesFile>(sandbox, joinUser(dirPath, TTL_ENTRIES_NAME));
  if (!existing) {
    await writeJson(sandbox, joinUser(dirPath, TTL_ENTRIES_NAME), { version: 1, entries: {} } satisfies TtlEntriesFile);
  }
  return config;
}

export async function findEnclosingTtl(
  sandbox: SandboxFS,
  filePath: string,
): Promise<{ dir: string; config: TtlFolderConfig } | null> {
  let dir = parentDir(filePath);
  while (dir !== null) {
    const config = await readTtlConfig(sandbox, dir === '' ? '/' : dir);
    if (config) return { dir: dir === '' ? '' : dir, config };
    dir = parentDir(dir);
  }
  return null;
}

async function loadEntries(sandbox: SandboxFS, ttlDir: string): Promise<TtlEntriesFile> {
  const data = await readJson<TtlEntriesFile>(sandbox, joinUser(ttlDir, TTL_ENTRIES_NAME));
  if (data && data.version === 1 && data.entries && typeof data.entries === 'object') return data;
  return { version: 1, entries: {} };
}

async function saveEntries(sandbox: SandboxFS, ttlDir: string, data: TtlEntriesFile): Promise<void> {
  await writeJson(sandbox, joinUser(ttlDir, TTL_ENTRIES_NAME), data);
}

/** 文件首次进入 TTL 文件夹时记录 enteredAt；已有记录不重置。 */
export async function markFileEntered(sandbox: SandboxFS, filePath: string, enteredAt?: string): Promise<void> {
  const norm = normalizeUserPath(filePath);
  if (!norm || path.posix.basename(norm).startsWith('.')) return;

  const enclosing = await findEnclosingTtl(sandbox, norm);
  if (!enclosing) return;

  const rel = relativeTo(enclosing.dir, norm);
  if (!rel || rel.startsWith('.') || rel.includes('/.')) return;

  const data = await loadEntries(sandbox, enclosing.dir);
  if (data.entries[rel]) return;

  data.entries[rel] = { enteredAt: enteredAt || new Date().toISOString() };
  await saveEntries(sandbox, enclosing.dir, data);
}

/** 重命名/移动后更新 TTL 追踪；移入开始计时，移出清除记录。 */
export async function onPathRenamed(sandbox: SandboxFS, oldPath: string, newPath: string): Promise<void> {
  const from = normalizeUserPath(oldPath);
  const to = normalizeUserPath(newPath);
  if (!from || !to) return;

  const oldTtl = await findEnclosingTtl(sandbox, from);
  const newTtl = await findEnclosingTtl(sandbox, to);

  // 目录整体移动：若新旧都在同一 TTL 根下，批量改 key 前缀
  let isDirectory = false;
  try {
    isDirectory = (await sandbox.stat(to)).isDirectory;
  } catch {
    /* ignore */
  }

  if (oldTtl && newTtl && oldTtl.dir === newTtl.dir) {
    const oldRel = relativeTo(oldTtl.dir, from);
    const newRel = relativeTo(newTtl.dir, to);
    if (!oldRel || !newRel) return;
    const data = await loadEntries(sandbox, oldTtl.dir);
    const next: TtlEntriesFile = { version: 1, entries: {} };
    for (const [key, val] of Object.entries(data.entries)) {
      if (key === oldRel || key.startsWith(oldRel + '/')) {
        const suffix = key.slice(oldRel.length);
        next.entries[newRel + suffix] = val;
      } else {
        next.entries[key] = val;
      }
    }
    await saveEntries(sandbox, oldTtl.dir, next);
    return;
  }

  if (oldTtl) {
    const oldRel = relativeTo(oldTtl.dir, from);
    const data = await loadEntries(sandbox, oldTtl.dir);
    const next: TtlEntriesFile = { version: 1, entries: {} };
    for (const [key, val] of Object.entries(data.entries)) {
      if (key === oldRel || key.startsWith(oldRel + '/')) continue;
      next.entries[key] = val;
    }
    await saveEntries(sandbox, oldTtl.dir, next);
  }

  if (newTtl && !isDirectory) {
    await markFileEntered(sandbox, to);
  } else if (newTtl && isDirectory) {
    // 移入目录：递归登记其中文件
    await markTreeEntered(sandbox, to);
  }
}

async function markTreeEntered(sandbox: SandboxFS, dirPath: string): Promise<void> {
  const entries = await sandbox.list(dirPath);
  for (const entry of entries) {
    const child = joinUser(dirPath, entry.name);
    if (entry.type === 'directory') await markTreeEntered(sandbox, child);
    else await markFileEntered(sandbox, child);
  }
}

/** 为 list 结果附加 ttlSeconds / expiresAt */
export async function enrichListWithTtl(
  sandbox: SandboxFS,
  dirPath: string,
  entries: FSEntry[],
): Promise<FSEntry[]> {
  const dirNorm = normalizeUserPath(dirPath);
  // 用虚拟子路径，使 findEnclosingTtl 从当前目录开始向上查找
  const enclosing = await findEnclosingTtl(sandbox, joinUser(dirNorm, '__ttl_probe__'));

  let entryMap: Record<string, { enteredAt: string }> = {};
  if (enclosing) {
    entryMap = (await loadEntries(sandbox, enclosing.dir)).entries;
  }

  const out: FSEntry[] = [];
  for (const entry of entries) {
    const childPath = joinUser(dirNorm, entry.name);
    const next: FSEntry = { ...entry };

    if (entry.type === 'directory') {
      const childTtl = await readTtlConfig(sandbox, childPath);
      if (childTtl) next.ttlSeconds = childTtl.ttlSeconds;
    } else if (enclosing) {
      const rel = relativeTo(enclosing.dir, childPath);
      let enteredAt = entryMap[rel]?.enteredAt;
      if (!enteredAt) {
        // 已存在但未登记：用创建时间起算并落盘
        enteredAt = entry.created || entry.modified || new Date().toISOString();
        await markFileEntered(sandbox, childPath, enteredAt);
        entryMap[rel] = { enteredAt };
      }
      const expires = new Date(enteredAt).getTime() + enclosing.config.ttlSeconds * 1000;
      next.expiresAt = new Date(expires).toISOString();
      next.ttlSeconds = enclosing.config.ttlSeconds;
    }

    out.push(next);
  }

  return out;
}

export async function getDirTtlInfo(
  sandbox: SandboxFS,
  dirPath: string,
): Promise<{ ttlSeconds: number; createdAt: string } | null> {
  const config = await readTtlConfig(sandbox, dirPath);
  if (!config) return null;
  return { ttlSeconds: config.ttlSeconds, createdAt: config.createdAt };
}

/** 扫描沙箱中所有 TTL 文件夹并删除过期文件 */
export async function sweepTtlFolders(sandbox: SandboxFS): Promise<{ deleted: string[]; checked: number }> {
  const root = sandbox.getRoot();
  const ttlDirs = await findTtlDirsOnDisk(root);
  const deleted: string[] = [];
  let checked = 0;
  const now = Date.now();

  for (const absDir of ttlDirs) {
    const relDir = path.relative(root, absDir).split(path.sep).join('/');
    const userDir = relDir || '/';
    const config = await readTtlConfig(sandbox, userDir);
    if (!config) continue;

    const data = await loadEntries(sandbox, userDir);
    const next: TtlEntriesFile = { version: 1, entries: {} };
    let changed = false;

    for (const [rel, info] of Object.entries(data.entries)) {
      checked += 1;
      const fileUserPath = joinUser(userDir === '/' ? '' : userDir, rel);
      const entered = Date.parse(info.enteredAt);
      if (!Number.isFinite(entered)) {
        changed = true;
        continue;
      }
      if (now - entered < config.ttlSeconds * 1000) {
        next.entries[rel] = info;
        continue;
      }
      try {
        if (await sandbox.exists(fileUserPath)) {
          const st = await sandbox.stat(fileUserPath);
          if (!st.isDirectory) {
            await sandbox.delete(fileUserPath);
            deleted.push(fileUserPath.startsWith('/') ? fileUserPath : `/${fileUserPath}`);
          }
        }
      } catch {
        /* 已不存在或无法删 */
      }
      changed = true;
    }

    // 扫描磁盘上未登记但已过期的文件（用 mtime）
    await walkFiles(sandbox, userDir === '/' ? '' : userDir, async (fileRel) => {
      if (data.entries[fileRel] || next.entries[fileRel]) return;
      checked += 1;
      const fileUserPath = joinUser(userDir === '/' ? '' : userDir, fileRel);
      try {
        const st = await sandbox.stat(fileUserPath);
        const entered = Date.parse(st.modified);
        if (Number.isFinite(entered) && now - entered >= config.ttlSeconds * 1000) {
          await sandbox.delete(fileUserPath);
          deleted.push(fileUserPath.startsWith('/') ? fileUserPath : `/${fileUserPath}`);
          changed = true;
        } else {
          next.entries[fileRel] = { enteredAt: st.modified };
          changed = true;
        }
      } catch {
        /* ignore */
      }
    });

    if (changed || Object.keys(next.entries).length !== Object.keys(data.entries).length) {
      await saveEntries(sandbox, userDir, next);
    }
  }

  return { deleted, checked };
}

async function walkFiles(
  sandbox: SandboxFS,
  dirPath: string,
  visit: (relFromTtlRoot: string, fullUserPath: string) => Promise<void>,
  prefix = '',
): Promise<void> {
  const entries = await sandbox.list(dirPath || '/');
  for (const entry of entries) {
    const name = entry.name;
    const full = joinUser(dirPath, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (entry.type === 'directory') {
      await walkFiles(sandbox, full, visit, rel);
    } else {
      await visit(rel, full);
    }
  }
}

async function findTtlDirsOnDisk(root: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === TTL_META_NAME) {
        found.push(dir);
        continue;
      }
      if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name === '.git') continue;
      // 跳过隐藏目录（除了我们自己的元数据所在层已处理）
      if (entry.name.startsWith('.')) continue;
      await walk(path.join(dir, entry.name));
    }
  }
  await walk(root);
  return found;
}
