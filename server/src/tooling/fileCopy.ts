import type { SandboxFS } from './SandboxFS.js';

function normalizePath(input: string): string {
  const trimmed = String(input || '').replace(/\\/g, '/').replace(/\/+/g, '/');
  const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withSlash.length > 1 && withSlash.endsWith('/')) return withSlash.slice(0, -1);
  return withSlash || '/';
}

function splitName(name: string): { stem: string; ext: string } {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { stem: name, ext: '' };
  return { stem: name.slice(0, dot), ext: name.slice(dot) };
}

function joinPath(dir: string, name: string): string {
  const parent = normalizePath(dir);
  return parent === '/' ? `/${name}` : `${parent}/${name}`;
}

function parentPath(userPath: string): string {
  const normalized = normalizePath(userPath);
  if (normalized === '/') return '/';
  return normalized.split('/').slice(0, -1).join('/') || '/';
}

function baseName(userPath: string): string {
  return normalizePath(userPath).split('/').filter(Boolean).pop() || '';
}

export async function uniqueCopyPath(
  fs: SandboxFS,
  destDir: string,
  name: string,
  duplicate: boolean,
): Promise<string> {
  const first = joinPath(destDir, name);
  if (!(await fs.exists(first))) return first;
  const { stem, ext } = splitName(name);
  if (duplicate) {
    const copyName = `${stem} 副本${ext}`;
    if (!(await fs.exists(joinPath(destDir, copyName)))) return joinPath(destDir, copyName);
    for (let i = 2; i < 1000; i++) {
      const candidate = `${stem} 副本 ${i}${ext}`;
      if (!(await fs.exists(joinPath(destDir, candidate)))) return joinPath(destDir, candidate);
    }
    return joinPath(destDir, `${stem} 副本 ${Date.now()}${ext}`);
  }
  for (let i = 2; i < 1000; i++) {
    const candidate = `${stem} ${i}${ext}`;
    if (!(await fs.exists(joinPath(destDir, candidate)))) return joinPath(destDir, candidate);
  }
  return joinPath(destDir, `${stem} ${Date.now()}${ext}`);
}

async function copyRecursive(fs: SandboxFS, src: string, dest: string): Promise<void> {
  const stat = await fs.stat(src);
  if (stat.isDirectory) {
    if (dest === src || dest.startsWith(`${src}/`)) {
      throw new Error('不能把文件夹复制到它自己里面');
    }
    await fs.mkdir(dest);
    const entries = await fs.list(src);
    for (const entry of entries) {
      await copyRecursive(fs, joinPath(src, entry.name), joinPath(dest, entry.name));
    }
    return;
  }
  const data = await fs.readBinary(src);
  await fs.writeBinary(dest, data);
}

export interface CopyResult {
  from: string;
  to: string;
}

export async function copyPaths(
  fs: SandboxFS,
  paths: string[],
  destDir: string,
  duplicate = false,
): Promise<CopyResult[]> {
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('缺少要复制的路径');
  const results: CopyResult[] = [];
  for (const raw of paths) {
    const from = normalizePath(raw);
    if (!(await fs.exists(from))) throw new Error(`找不到「${from}」`);
    const targetDir = duplicate ? parentPath(from) : normalizePath(destDir || '/');
    if (!(await fs.exists(targetDir))) throw new Error(`找不到目标文件夹「${targetDir}」`);
    const destStat = await fs.stat(targetDir);
    if (!destStat.isDirectory) throw new Error(`「${targetDir}」不是文件夹`);
    const name = baseName(from);
    if (!name) throw new Error('不能复制根目录');
    const to = await uniqueCopyPath(fs, targetDir, name, duplicate);
    await copyRecursive(fs, from, to);
    results.push({ from, to });
  }
  return results;
}
