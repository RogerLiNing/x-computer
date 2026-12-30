import type { SandboxFS } from './SandboxFS.js';

export const FILE_TAGS_PATH = '.x-file-tags.json';

export const TAG_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple', 'gray'] as const;
export type TagColor = (typeof TAG_COLORS)[number];

interface TagIndex {
  tags: Record<string, TagColor[]>;
}

function normalizePath(input: string): string {
  const trimmed = String(input || '').replace(/\\/g, '/').replace(/\/+/g, '/');
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withSlash.length > 1 && withSlash.endsWith('/')) return withSlash.slice(0, -1);
  return withSlash || '/';
}

function isTagColor(value: string): value is TagColor {
  return (TAG_COLORS as readonly string[]).includes(value);
}

async function readIndex(fs: SandboxFS): Promise<TagIndex> {
  try {
    if (!(await fs.exists(FILE_TAGS_PATH))) return { tags: {} };
    const raw = await fs.read(FILE_TAGS_PATH);
    const parsed = JSON.parse(raw) as TagIndex;
    return { tags: parsed?.tags && typeof parsed.tags === 'object' ? parsed.tags : {} };
  } catch {
    return { tags: {} };
  }
}

async function writeIndex(fs: SandboxFS, index: TagIndex): Promise<void> {
  await fs.writeOverwrite(FILE_TAGS_PATH, JSON.stringify(index, null, 2));
}

export async function listFileTags(fs: SandboxFS): Promise<Record<string, TagColor[]>> {
  return (await readIndex(fs)).tags;
}

export async function getFileTags(fs: SandboxFS, userPath: string): Promise<TagColor[]> {
  const index = await readIndex(fs);
  return index.tags[normalizePath(userPath)] ?? [];
}

export async function setFileTags(fs: SandboxFS, userPath: string, tags: string[]): Promise<TagColor[]> {
  const path = normalizePath(userPath);
  if (path === '/') throw new Error('不能给根目录加标签');
  if (!(await fs.exists(path))) throw new Error(`找不到「${path}」`);
  const next = [...new Set(tags.filter(isTagColor))];
  const index = await readIndex(fs);
  if (next.length === 0) delete index.tags[path];
  else index.tags[path] = next;
  await writeIndex(fs, index);
  return next;
}

export async function moveFileTags(fs: SandboxFS, fromPath: string, toPath: string): Promise<void> {
  const from = normalizePath(fromPath);
  const to = normalizePath(toPath);
  const index = await readIndex(fs);
  const next: Record<string, TagColor[]> = {};
  let changed = false;
  for (const [path, tags] of Object.entries(index.tags)) {
    if (path === from || path.startsWith(`${from}/`)) {
      next[to + path.slice(from.length)] = tags;
      changed = true;
    } else {
      next[path] = tags;
    }
  }
  if (changed) await writeIndex(fs, { tags: next });
}

export async function copyFileTags(fs: SandboxFS, fromPath: string, toPath: string): Promise<void> {
  const from = normalizePath(fromPath);
  const to = normalizePath(toPath);
  const index = await readIndex(fs);
  let changed = false;
  for (const [path, tags] of Object.entries(index.tags)) {
    if (path === from || path.startsWith(`${from}/`)) {
      index.tags[to + path.slice(from.length)] = [...tags];
      changed = true;
    }
  }
  if (changed) await writeIndex(fs, index);
}
