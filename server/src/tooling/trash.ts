import { randomUUID } from 'node:crypto';
import type { SandboxFS } from './SandboxFS.js';

export const TRASH_DIR = '.Trash';
const INDEX_PATH = `${TRASH_DIR}/index.json`;
const ITEMS_DIR = `${TRASH_DIR}/items`;

export interface TrashItem {
  id: string;
  name: string;
  originalPath: string;
  type: 'file' | 'directory';
  size: number;
  deletedAt: string;
}

interface TrashIndex {
  items: TrashItem[];
}

function normalizePath(input: string): string {
  const trimmed = String(input || '').replace(/\\/g, '/').replace(/\/+/g, '/');
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withSlash.length > 1 && withSlash.endsWith('/')) return withSlash.slice(0, -1);
  return withSlash || '/';
}

function isProtectedPath(userPath: string): boolean {
  const p = normalizePath(userPath);
  if (p === '/' || p === `/${TRASH_DIR}` || p.startsWith(`/${TRASH_DIR}/`)) return true;
  if (p === '/共享空间' || p === '/memory' || p === '/桌面') return true;
  if (p === '/.web-push-vapid.json' || p === '/x-computer.db') return true;
  return false;
}

function splitName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

async function uniqueChildPath(fs: SandboxFS, dirPath: string, name: string): Promise<string> {
  const parent = normalizePath(dirPath);
  const first = parent === '/' ? `/${name}` : `${parent}/${name}`;
  if (!(await fs.exists(first))) return first;
  const { stem, ext } = splitName(name);
  for (let i = 2; i < 1000; i++) {
    const candidateName = `${stem} ${i}${ext}`;
    const candidate = parent === '/' ? `/${candidateName}` : `${parent}/${candidateName}`;
    if (!(await fs.exists(candidate))) return candidate;
  }
  return parent === '/' ? `/${stem} ${Date.now()}${ext}` : `${parent}/${stem} ${Date.now()}${ext}`;
}

async function readIndex(fs: SandboxFS): Promise<TrashIndex> {
  try {
    if (!(await fs.exists(INDEX_PATH))) return { items: [] };
    const raw = await fs.read(INDEX_PATH);
    const parsed = JSON.parse(raw) as TrashIndex;
    return { items: Array.isArray(parsed.items) ? parsed.items : [] };
  } catch {
    return { items: [] };
  }
}

async function writeIndex(fs: SandboxFS, index: TrashIndex): Promise<void> {
  await fs.mkdir(TRASH_DIR);
  await fs.mkdir(ITEMS_DIR);
  await fs.writeOverwrite(INDEX_PATH, JSON.stringify(index, null, 2));
}

async function ensureTrash(fs: SandboxFS): Promise<void> {
  await fs.mkdir(TRASH_DIR);
  await fs.mkdir(ITEMS_DIR);
}

function storedPath(id: string): string {
  return `${ITEMS_DIR}/${id}`;
}

export async function listTrash(fs: SandboxFS): Promise<TrashItem[]> {
  const index = await readIndex(fs);
  const kept: TrashItem[] = [];
  for (const item of index.items) {
    if (await fs.exists(storedPath(item.id))) kept.push(item);
  }
  if (kept.length !== index.items.length) await writeIndex(fs, { items: kept });
  return kept.sort((a, b) => Date.parse(b.deletedAt) - Date.parse(a.deletedAt));
}

export async function moveToTrash(fs: SandboxFS, paths: string[]): Promise<TrashItem[]> {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('缺少要删除的路径');
  await ensureTrash(fs);
  const index = await readIndex(fs);
  const moved: TrashItem[] = [];

  for (const raw of paths) {
    const originalPath = normalizePath(raw);
    if (isProtectedPath(originalPath)) throw new Error(`不能删除「${originalPath}」`);
    if (!(await fs.exists(originalPath))) throw new Error(`找不到「${originalPath}」`);
    const stat = await fs.stat(originalPath);
    const id = randomUUID();
    const dest = storedPath(id);
    await fs.rename(originalPath, dest);
    const name = originalPath.split('/').filter(Boolean).pop() || originalPath;
    const item: TrashItem = {
      id,
      name,
      originalPath,
      type: stat.isDirectory ? 'directory' : 'file',
      size: stat.size,
      deletedAt: new Date().toISOString(),
    };
    index.items.push(item);
    moved.push(item);
  }

  await writeIndex(fs, index);
  return moved;
}

export async function restoreFromTrash(fs: SandboxFS, ids: string[]): Promise<Array<{ id: string; path: string }>> {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('缺少要放回的项目');
  const index = await readIndex(fs);
  const restored: Array<{ id: string; path: string }> = [];

  for (const id of ids) {
    const item = index.items.find((entry) => entry.id === id);
    if (!item) throw new Error('废纸篓中找不到该项目');
    const from = storedPath(item.id);
    if (!(await fs.exists(from))) throw new Error(`「${item.name}」已不在废纸篓中`);

    const original = normalizePath(item.originalPath);
    const parent = original === '/' ? '/' : original.split('/').slice(0, -1).join('/') || '/';
    if (parent !== '/' && !(await fs.exists(parent))) await fs.mkdir(parent);
    const dest = (await fs.exists(original)) ? await uniqueChildPath(fs, parent, item.name) : original;
    await fs.rename(from, dest);
    index.items = index.items.filter((entry) => entry.id !== id);
    restored.push({ id, path: dest });
  }

  await writeIndex(fs, index);
  return restored;
}

export async function emptyTrash(fs: SandboxFS): Promise<number> {
  const index = await readIndex(fs);
  let count = 0;
  for (const item of index.items) {
    const target = storedPath(item.id);
    if (await fs.exists(target)) {
      await fs.delete(target);
      count += 1;
    }
  }
  await writeIndex(fs, { items: [] });
  return count;
}

export async function deleteTrashItems(fs: SandboxFS, ids: string[]): Promise<number> {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('缺少要彻底删除的项目');
  const index = await readIndex(fs);
  let count = 0;
  for (const id of ids) {
    const item = index.items.find((entry) => entry.id === id);
    if (!item) continue;
    const target = storedPath(item.id);
    if (await fs.exists(target)) {
      await fs.delete(target);
      count += 1;
    }
    index.items = index.items.filter((entry) => entry.id !== id);
  }
  await writeIndex(fs, index);
  return count;
}
