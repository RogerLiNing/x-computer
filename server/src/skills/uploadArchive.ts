/**
 * 手动上传 Skill 压缩包（.zip / .skill / .tar.gz / .tgz）或单个 SKILL.md 并安全解压加载到 skills 目录。
 * - 支持包根目录直接放 SKILL.md
 * - 支持单层/多层嵌套目录（如 repo-main/my-skill/SKILL.md）
 * - 支持一个压缩包内含多个 Skill 目录（批量加载）
 * - 严格拦截路径穿越（../、绝对路径、符号链接）、隐藏/垃圾文件（__MACOSX、.DS_Store）以及超大解压炸弹
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { discoverSkills, type DiscoveredSkill } from './discovery.js';

export const MAX_SKILL_ARCHIVE_BYTES = 40 * 1024 * 1024; // 40 MB compressed
const MAX_EXTRACTED_BYTES = 80 * 1024 * 1024; // 80 MB uncompressed
const MAX_EXTRACTED_FILES = 800;
const MAX_SCAN_DEPTH = 4;

export interface InstalledUploadedSkill {
  dirName: string;
  name: string;
  description: string;
  id: string;
}

export interface InstallSkillArchiveResult {
  ok: boolean;
  installed: InstalledUploadedSkill[];
  dirName?: string;
  message: string;
  error?: string;
}

function sanitizeSlug(raw: string, fallbackPrefix = 'uploaded-skill'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/\.(zip|skill|tar\.gz|tgz|md)$/i, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[-._]+|[-._]+$/g, '')
    .slice(0, 64);
  if (cleaned) return cleaned;
  return `${fallbackPrefix}-${Date.now().toString(36)}`;
}

function parseFrontmatterName(markdown: string): string | undefined {
  const fm = markdown.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!fm) return undefined;
  const line = fm[1]?.match(/^name:\s*(.+)/m)?.[1]?.trim();
  return line ? line.replace(/^['"]|['"]$/g, '') : undefined;
}

function isIgnoredEntry(relPath: string): boolean {
  const parts = relPath.split('/').filter(Boolean);
  return parts.some((p) => p === '__MACOSX' || p === '.DS_Store' || p === 'node_modules' || p.startsWith('._'));
}

function validateSafeRelativePath(rawPath: string): string | null {
  if (!rawPath || rawPath.includes('\0')) return null;
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) return null;
  const parts = normalized.split('/');
  if (parts.some((p) => p === '..')) return null;
  return normalized.replace(/\/+$/, '');
}

async function extractZipToDir(buffer: Buffer, destDir: string): Promise<void> {
  const zip = await JSZip.loadAsync(buffer);
  let totalBytes = 0;
  let fileCount = 0;

  const entries = Object.values(zip.files);
  for (const entry of entries) {
    if (entry.dir) continue;
    const rawName = (entry as { unsafeOriginalName?: string }).unsafeOriginalName || entry.name;
    const safeRel = validateSafeRelativePath(rawName);
    if (!safeRel) {
      throw new Error(`压缩包包含不安全路径：${rawName}`);
    }
    if (isIgnoredEntry(safeRel)) continue;

    fileCount += 1;
    if (fileCount > MAX_EXTRACTED_FILES) {
      throw new Error(`压缩包文件数量超过上限（最多 ${MAX_EXTRACTED_FILES} 个文件）`);
    }

    const content = await entry.async('nodebuffer');
    totalBytes += content.length;
    if (totalBytes > MAX_EXTRACTED_BYTES) {
      throw new Error(`压缩包解压后超过大小上限（最大 ${Math.round(MAX_EXTRACTED_BYTES / 1024 / 1024)} MB）`);
    }

    const outPath = path.join(destDir, safeRel);
    const resolvedDest = path.resolve(destDir);
    const resolvedOut = path.resolve(outPath);
    if (!resolvedOut.startsWith(resolvedDest + path.sep)) {
      throw new Error(`压缩包包含越界路径：${entry.name}`);
    }
    await fsp.mkdir(path.dirname(resolvedOut), { recursive: true });
    await fsp.writeFile(resolvedOut, content);
  }
}

function runTarExtract(archivePath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('tar', ['-xzf', archivePath, '-C', destDir, '--no-same-owner'], {
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr?.on('data', (d: Buffer) => {
      stderr += d.toString();
    });
    child.on('error', (err) => reject(new Error(`解压 tar.gz 失败：${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`解压 tar.gz 失败：${stderr.trim().slice(0, 200) || `exit ${code}`}`));
    });
  });
}

async function sanitizeExtractedTree(rootDir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  const resolvedRoot = path.resolve(rootDir);

  const walk = async (dir: string): Promise<void> => {
    const items = await fsp.readdir(dir, { withFileTypes: true });
    for (const item of items) {
      const fullPath = path.join(dir, item.name);
      const stat = await fsp.lstat(fullPath);
      if (stat.isSymbolicLink()) {
        await fsp.rm(fullPath, { force: true });
        continue;
      }
      const rel = path.relative(resolvedRoot, path.resolve(fullPath)).replace(/\\/g, '/');
      if (isIgnoredEntry(rel)) {
        await fsp.rm(fullPath, { recursive: true, force: true });
        continue;
      }
      if (stat.isDirectory()) {
        await walk(fullPath);
      } else if (stat.isFile()) {
        files += 1;
        bytes += stat.size;
        if (files > MAX_EXTRACTED_FILES) {
          throw new Error(`压缩包文件数量超过上限（最多 ${MAX_EXTRACTED_FILES} 个文件）`);
        }
        if (bytes > MAX_EXTRACTED_BYTES) {
          throw new Error(`压缩包解压后超过大小上限（最大 ${Math.round(MAX_EXTRACTED_BYTES / 1024 / 1024)} MB）`);
        }
      }
    }
  };

  await walk(rootDir);
  return { files, bytes };
}

/** 在解压目录中查找所有包含 SKILL.md 的目录（不跨进已经命中的技能子目录内部，保留其 scripts/references 等伴随文件） */
async function findSkillDirs(dir: string, depth = 0): Promise<string[]> {
  if (depth > MAX_SCAN_DEPTH) return [];
  const entries = await fsp.readdir(dir, { withFileTypes: true });
  const hasSkillMd = entries.some((e) => e.isFile() && e.name.toLowerCase() === 'skill.md');
  if (hasSkillMd) {
    return [dir];
  }
  const found: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === '__MACOSX' || entry.name === 'node_modules' || entry.name.startsWith('.')) {
      continue;
    }
    const sub = await findSkillDirs(path.join(dir, entry.name), depth + 1);
    found.push(...sub);
  }
  return found;
}

/** 确保目录内有大写规范名 SKILL.md */
async function normalizeSkillMdFilename(skillDir: string): Promise<string> {
  const entries = await fsp.readdir(skillDir);
  const exact = entries.find((e) => e === 'SKILL.md');
  if (exact) return path.join(skillDir, 'SKILL.md');
  const match = entries.find((e) => e.toLowerCase() === 'skill.md');
  if (!match) throw new Error('缺少 SKILL.md');
  const from = path.join(skillDir, match);
  const to = path.join(skillDir, 'SKILL.md');
  await fsp.rename(from, to);
  return to;
}

async function copyDirRecursive(src: string, dest: string): Promise<void> {
  await fsp.mkdir(dest, { recursive: true });
  const entries = await fsp.readdir(src, { withFileTypes: true });
  for (const entry of entries) {
    if (isIgnoredEntry(entry.name)) continue;
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    const stat = await fsp.lstat(srcPath);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      await copyDirRecursive(srcPath, destPath);
    } else if (stat.isFile()) {
      await fsp.copyFile(srcPath, destPath);
    }
  }
}

/** GitHub zipball 只有一层 `repo-main/` 且技能在仓库根目录时，去掉这层包装，避免目录名带 -main。 */
async function unwrapGithubSkillRoot(extractDir: string): Promise<string> {
  const entries = await fsp.readdir(extractDir, { withFileTypes: true });
  const visible = entries.filter((entry) => !isIgnoredEntry(entry.name));
  if (visible.length !== 1 || !visible[0]?.isDirectory()) return extractDir;
  const rootName = visible[0].name;
  if (!/-(?:main|master|head)$/i.test(rootName) && !/-[0-9a-f]{7,40}$/i.test(rootName)) return extractDir;
  const inner = path.join(extractDir, rootName);
  const innerEntries = await fsp.readdir(inner);
  if (!innerEntries.some((name) => name.toLowerCase() === 'skill.md')) return extractDir;
  return inner;
}

async function skillDirMatches(skillDir: string, onlySkill: string): Promise<boolean> {
  const want = onlySkill.trim().toLowerCase();
  if (!want) return true;
  if (path.basename(skillDir).toLowerCase() === want) return true;
  try {
    const md = await fsp.readFile(path.join(skillDir, 'SKILL.md'), 'utf-8').catch(async () => {
      const skillMd = await normalizeSkillMdFilename(skillDir);
      return fsp.readFile(skillMd, 'utf-8');
    });
    const name = parseFrontmatterName(md);
    return Boolean(name && name.toLowerCase() === want);
  } catch {
    return false;
  }
}

export async function installSkillFromArchive(params: {
  buffer: Buffer;
  originalName: string;
  targetRoot: string;
  onlySkill?: string;
}): Promise<InstallSkillArchiveResult> {
  const { buffer, originalName, targetRoot } = params;
  if (!buffer || buffer.length === 0) {
    return { ok: false, installed: [], message: '上传文件为空', error: '上传文件为空' };
  }
  if (buffer.length > MAX_SKILL_ARCHIVE_BYTES) {
    const msg = `压缩包超过大小限制（最大 ${Math.round(MAX_SKILL_ARCHIVE_BYTES / 1024 / 1024)} MB）`;
    return { ok: false, installed: [], message: msg, error: msg };
  }

  const lowerName = originalName.trim().toLowerCase();
  const isZip = lowerName.endsWith('.zip') || lowerName.endsWith('.skill');
  const isTarGz = lowerName.endsWith('.tar.gz') || lowerName.endsWith('.tgz');
  const isMd = lowerName.endsWith('.md');

  if (!isZip && !isTarGz && !isMd) {
    const msg = '仅支持 .zip、.skill、.tar.gz、.tgz 压缩包或单个 SKILL.md 文件';
    return { ok: false, installed: [], message: msg, error: msg };
  }

  await fsp.mkdir(targetRoot, { recursive: true });
  const resolvedRoot = fs.realpathSync(targetRoot);
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'xc-skill-upload-'));

  try {
    const extractDir = path.join(tmpDir, 'extracted');
    await fsp.mkdir(extractDir, { recursive: true });

    if (isMd) {
      await fsp.writeFile(path.join(extractDir, 'SKILL.md'), buffer);
    } else if (isZip) {
      await extractZipToDir(buffer, extractDir);
    } else {
      const archivePath = path.join(tmpDir, 'upload.tar.gz');
      await fsp.writeFile(archivePath, buffer);
      await runTarExtract(archivePath, extractDir);
      await sanitizeExtractedTree(extractDir);
    }

    const skillRoot = await unwrapGithubSkillRoot(extractDir);
    let skillDirs = await findSkillDirs(skillRoot);
    if (params.onlySkill?.trim()) {
      const matched: string[] = [];
      for (const dir of skillDirs) {
        if (await skillDirMatches(dir, params.onlySkill)) matched.push(dir);
      }
      skillDirs = matched;
    }
    if (skillDirs.length === 0) {
      const msg = params.onlySkill?.trim()
        ? `未找到名为「${params.onlySkill.trim()}」的 Skill。`
        : '未在上传内容中找到 SKILL.md，请确认压缩包内包含合法的 Skill 目录。';
      return { ok: false, installed: [], message: msg, error: msg };
    }

    const installed: InstalledUploadedSkill[] = [];
    const usedSlugs = new Set<string>();

    for (const skillDir of skillDirs) {
      const skillMdPath = await normalizeSkillMdFilename(skillDir);
      const mdContent = await fsp.readFile(skillMdPath, 'utf-8');
      const fmName = parseFrontmatterName(mdContent);
      const isAtRoot = path.resolve(skillDir) === path.resolve(skillRoot);
      const rawDirBase = isAtRoot ? fmName || originalName : path.basename(skillDir);
      let dirName = sanitizeSlug(rawDirBase, sanitizeSlug(fmName || originalName));
      if (usedSlugs.has(dirName)) {
        dirName = `${dirName}-${usedSlugs.size + 1}`;
      }
      usedSlugs.add(dirName);

      const destDir = path.join(resolvedRoot, dirName);
      const resolvedDest = path.resolve(destDir);
      if (!resolvedDest.startsWith(resolvedRoot + path.sep)) {
        throw new Error(`目标目录越界：${dirName}`);
      }

      if (fs.existsSync(resolvedDest)) {
        await fsp.rm(resolvedDest, { recursive: true, force: true });
      }
      await copyDirRecursive(skillDir, resolvedDest);

      const discovered: DiscoveredSkill[] = discoverSkills(resolvedRoot).filter((s) => s.dirName === dirName);
      const meta = discovered[0];
      installed.push({
        dirName,
        id: meta?.id || dirName,
        name: meta?.name || fmName || dirName,
        description: meta?.description || '',
      });
    }

    return {
      ok: true,
      installed,
      dirName: installed[0]?.dirName,
      message:
        installed.length === 1
          ? `已加载 Skill「${installed[0]!.name}」（${installed[0]!.dirName}）`
          : `已成功加载 ${installed.length} 个 Skill：${installed.map((s) => s.name).join('、')}`,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, installed: [], message: `加载 Skill 失败：${msg}`, error: msg };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
