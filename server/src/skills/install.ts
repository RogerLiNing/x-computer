/**
 * Skill 安装：从 SkillHub、GitHub 仓库或 URL（index.json 格式）拉取并安装 Skill 到 skills 目录。
 * 安装前会检测 npm/npx，缺失时尝试自动安装。
 * @see docs/SKILLS_SELF_INSTALL_PLAN.md
 */

import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { getSkillsRoot } from './discovery.js';
import { assertPublicHttpUrl, safeFetch } from '../security/ssrf.js';
import { installSkillFromArchive, MAX_SKILL_ARCHIVE_BYTES } from './uploadArchive.js';

const SAFE_NAME = /^[a-zA-Z0-9._-]+$/;

function assertSafeSkillName(name: string, label = 'skill.name'): void {
  if (!name || !SAFE_NAME.test(name)) {
    throw new Error(`${label} 仅允许字母、数字、点、下划线与短横线`);
  }
}

function assertPathInsideRoot(root: string, candidate: string): string {
  const resolvedRoot = fs.realpathSync(root);
  const resolved = fs.existsSync(candidate) ? fs.realpathSync(candidate) : path.resolve(candidate);
  const rel = path.relative(resolvedRoot, resolved);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
    throw new Error('写入路径越出 skills 根目录');
  }
  return resolved;
}


/** SkillHub slug / 搜索词：仅允许安全字符，禁止 `..` 路径穿越。 */
const SAFE_SKILLHUB_TOKEN = /^[a-zA-Z0-9._/@-]+$/;

export function isSafeSkillHubSlug(slug: string): boolean {
  const s = String(slug || '').trim();
  if (!s || s.length > 200) return false;
  if (!SAFE_SKILLHUB_TOKEN.test(s)) return false;
  if (s.includes('..')) return false;
  return true;
}

function runShell(cmd: string, cwd?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('sh', ['-c', cmd], {
      cwd: cwd ?? process.cwd(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.on('error', () => resolve({ code: null, stdout, stderr }));
  });
}

function runArgv(
  argv: string[],
  options?: { cwd?: string; timeoutMs?: number },
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean; signal: string | null }> {
  const timeoutMs = options?.timeoutMs;
  return new Promise((resolve) => {
    const child = spawn(argv[0]!, argv.slice(1), {
      cwd: options?.cwd ?? process.cwd(),
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (timeoutMs && timeoutMs > 0) {
      timeoutId = setTimeout(() => {
        timedOut = true;
        child.kill('SIGTERM');
      }, timeoutMs);
    }
    child.stdout?.on('data', (d: Buffer) => { stdout += d.toString(); });
    child.stderr?.on('data', (d: Buffer) => { stderr += d.toString(); });
    const finish = (code: number | null, signal: string | null) => {
      if (timeoutId) clearTimeout(timeoutId);
      resolve({ code, stdout, stderr, timedOut, signal });
    };
    child.on('close', (code, signal) => finish(code, signal));
    child.on('error', () => finish(null, null));
  });
}

/**
 * 确保 npm 可用。若不存在则尝试安装 Node.js（brew/fnm）。
 */
export async function ensureNpmAvailable(): Promise<{ ok: boolean; error?: string }> {
  const r = await runShell('npm --version');
  if (r.code === 0) return { ok: true };

  const platform = os.platform();
  if (platform === 'darwin') {
    const brew = await runShell('which brew');
    if (brew.code === 0 && brew.stdout.trim()) {
      const install = await runShell('brew install node');
      if (install.code === 0) return { ok: true };
      return { ok: false, error: `brew install node 失败: ${(install.stderr || install.stdout).trim().slice(0, 300)}` };
    }
  }

  const fnm = await runShell('which fnm');
  if (fnm.code === 0 && fnm.stdout.trim()) {
    const install = await runShell('eval "$(fnm env)" && fnm install --lts');
    if (install.code === 0) return { ok: true };
    return { ok: false, error: `fnm install --lts 失败: ${(install.stderr || install.stdout).trim().slice(0, 300)}` };
  }

  const nvmSh = path.join(os.homedir(), '.nvm', 'nvm.sh');
  if (fs.existsSync(nvmSh)) {
    const install = await runShell(`. "${nvmSh}" && nvm install --lts`);
    if (install.code === 0) return { ok: true };
    return { ok: false, error: `nvm install --lts 失败: ${(install.stderr || install.stdout).trim().slice(0, 300)}` };
  }

  return {
    ok: false,
    error: '未检测到 npm。请先安装 Node.js：macOS 可运行 brew install node；或访问 https://nodejs.org 下载安装；或安装 fnm：curl -fsSL https://fnm.vercel.app/install | bash',
  };
}

/**
 * 确保 npx 可用。若不存在则尝试 npm install -g npx（需先有 npm）。
 */
export async function ensureNpxAvailable(): Promise<{ ok: boolean; error?: string }> {
  const r = await runShell('npx --version');
  if (r.code === 0) return { ok: true };

  const npmOk = await ensureNpmAvailable();
  if (!npmOk.ok) return npmOk;

  const install = await runShell('npm install -g npx');
  if (install.code === 0) return { ok: true };
  return {
    ok: false,
    error: `npm install -g npx 失败: ${(install.stderr || install.stdout).trim().slice(0, 300)}。可尝试手动执行 npm install -g npx`,
  };
}

export type SkillInstallResult = {
  ok: boolean;
  message: string;
  skillName?: string;
  dirName?: string;
};

export type SkillHubSearchHit = {
  slug: string;
  version?: string;
  description: string;
  score?: number;
};

export type SkillHubSearchResult =
  | { ok: true; skills: SkillHubSearchHit[] }
  | { ok: false; error: string };

/**
 * 搜索 SkillHub 技能注册表：调用 npx skillhub search。
 */
/** 供测试与调用方复用的 SkillHub search argv（无 shell）。 */
export function buildSkillHubSearchArgv(query: string, limitNum: number): string[] {
  return ['npx', '--yes', 'skillhub', 'search', query, '--limit', String(limitNum)];
}

/** 供测试与调用方复用的 SkillHub install argv（无 shell）。 */
export function buildSkillHubInstallArgv(fullSlug: string): string[] {
  return ['npx', '--yes', 'skillhub', 'install', fullSlug];
}

export async function searchSkillHub(query: string, limit = 10): Promise<SkillHubSearchResult> {
  const q = String(query || '').trim();
  if (!q) {
    return { ok: false, error: '搜索关键词不能为空' };
  }
  // 搜索词允许自然语言；注入防护依赖 argv + shell:false，此处仅拒绝控制字符与过长输入。
  if (q.length > 200 || /[\u0000-\u001f\u007f]/.test(q)) {
    return { ok: false, error: '搜索关键词非法' };
  }
  const npxOk = await ensureNpxAvailable();
  if (!npxOk.ok) {
    const err: string = npxOk.error ?? 'npx 不可用';
    return { ok: false, error: err };
  }
  const limitNum = Math.min(Math.max(1, Math.floor(Number(limit) || 10)), 50);
  const TIMEOUT_MS = 60000;

  const { code, stdout, stderr, timedOut, signal } = await runArgv(
    buildSkillHubSearchArgv(q, limitNum),
    { timeoutMs: TIMEOUT_MS },
  );

  if (timedOut) {
    return { ok: false, error: 'skillhub search 超时（60秒），请稍后重试' };
  }
  if (code !== 0) {
    const err = stderr.trim() || stdout.trim() || `exit ${code ?? signal}`;
    return { ok: false, error: `skillhub search 失败: ${err.slice(0, 300)}` };
  }

  const clean = stdout.replace(/\x1b\[[0-9;]*m/g, '');
  const lines = clean.split('\n');
  const skills: SkillHubSearchHit[] = [];
  const seen = new Set<string>();

  let slug = '';
  let shortDesc = '';
  let version: string | undefined;
  let descLines: string[] = [];
  let pendingListSlug = '';

  const flush = () => {
    if (slug && !seen.has(slug)) {
      seen.add(slug);
      const description = shortDesc
        ? descLines.length > 0
          ? `${shortDesc}. ${descLines.join(' ')}`
          : shortDesc
        : descLines.join(' ').trim() || slug;
      skills.push({ slug, version, description: description.slice(0, 500) });
    }
    slug = '';
    shortDesc = '';
    version = undefined;
    descLines = [];
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (/^You can use|^Searching|^Found \d+ skills|^Page \d+ of|^Sort options|^-+$/i.test(trimmed)) continue;
    if (!trimmed) {
      if (slug) flush();
      pendingListSlug = '';
      continue;
    }

    const listMatch = trimmed.match(/^\[\d+\]\s+([a-zA-Z0-9_./-]+)\s+(🛡️|●)/);
    if (listMatch) {
      if (slug) flush();
      pendingListSlug = listMatch[1];
      slug = '';
      shortDesc = '';
      descLines = [];
      continue;
    }

    if (pendingListSlug && (line.includes('⬇') || line.includes('⭐'))) {
      const descMatch = line.match(/⭐\s*[\d.k]+\s+(.+)$/);
      const description = descMatch ? descMatch[1].trim() : line.replace(/^[⬇⭐\d.k\s-]+/, '').trim();
      if (description && !seen.has(pendingListSlug)) {
        seen.add(pendingListSlug);
        skills.push({ slug: pendingListSlug, description: description.slice(0, 500) });
      }
      pendingListSlug = '';
      continue;
    }

    pendingListSlug = '';

    if (line.startsWith('  - ')) {
      const content = line.slice(4).trim();
      const verMatch = content.match(/^version:\s*([\d.]+)/i);
      if (verMatch) {
        version = verMatch[1];
      } else {
        descLines.push(content);
      }
      continue;
    }

    if (slug && trimmed) flush();

    const sep = trimmed.match(/\s{2,}/);
    if (sep) {
      const idx = trimmed.indexOf(sep[0]);
      slug = trimmed.slice(0, idx).trim();
      shortDesc = trimmed.slice(idx + sep[0].length).trim();
    } else if (/^[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_.-]+)*$/.test(trimmed)) {
      slug = trimmed;
    } else {
      const first = trimmed.split(/\s+/)[0] ?? trimmed;
      if (/^[a-zA-Z0-9_-]+(\/[a-zA-Z0-9_.-]+)*$/.test(first)) {
        slug = first;
        shortDesc = trimmed.slice(first.length).trim();
      }
    }
  }
  if (slug) flush();

  return { ok: true, skills };
}

/**
 * 在 Skill 目录中运行 npm install（若存在 package.json），以便 npx 可调用该包。
 */
export async function runNpmInstallInSkillDir(skillDir: string): Promise<{ ok: boolean; error?: string }> {
  const pkgPath = path.join(skillDir, 'package.json');
  if (!fs.existsSync(pkgPath)) return { ok: true };
  const npmOk = await ensureNpmAvailable();
  if (!npmOk.ok) return { ok: false, error: npmOk.error };
  const result = await runArgv(['npm', 'install'], { cwd: skillDir, timeoutMs: 120_000 });
  if (result.timedOut) return { ok: false, error: 'npm install 超时' };
  if (result.code === 0) return { ok: true };
  return { ok: false, error: (result.stderr.trim() || result.stdout.trim() || `npm install exit ${result.code}`).slice(0, 500) };
}

/**
 * 从 SkillHub 安装 Skill：使用 npx skillhub install CLI。
 * slug 格式: owner/repo/skill-name (如 openclaw/skills/serpapi) 或短格式 (serpapi)
 * 短格式会先搜索获取完整 slug
 * @param targetRoot 可选，指定安装目标 skills 根目录；不传则用 getSkillsRoot()
 */
export async function installFromSkillHub(slug: string, targetRoot?: string): Promise<SkillInstallResult> {
  const skillsRoot = targetRoot ?? getSkillsRoot();
  const trimmedSlug = String(slug || '').trim();
  if (!isSafeSkillHubSlug(trimmedSlug)) {
    return {
      ok: false,
      message: 'skill slug 非法：仅允许字母、数字及 . _ / @ -，且不能包含 ..',
      skillName: trimmedSlug || slug,
      dirName: trimmedSlug || slug,
    };
  }
  const parts = trimmedSlug.split('/');
  const skillName = parts[parts.length - 1] || trimmedSlug;

  try {
    fs.mkdirSync(skillsRoot, { recursive: true });
  } catch (e) {
    return {
      ok: false,
      message: `创建目录失败: ${e instanceof Error ? e.message : String(e)}`,
      skillName: trimmedSlug,
      dirName: trimmedSlug,
    };
  }

  let fullSlug = trimmedSlug;
  if (!trimmedSlug.includes('/')) {
    const searchResult = await searchSkillHub(trimmedSlug, 3);
    if (searchResult.ok && searchResult.skills.length > 0) {
      const match = searchResult.skills.find(s => s.slug.toLowerCase().includes(trimmedSlug.toLowerCase())) || searchResult.skills[0];
      fullSlug = match.slug;
    } else {
      return {
        ok: false,
        message: `未在 SkillHub 中找到 skill: ${trimmedSlug}。请使用完整格式如 openclaw/skills/serpapi`,
        skillName: trimmedSlug,
        dirName: trimmedSlug,
      };
    }
  }

  if (!isSafeSkillHubSlug(fullSlug)) {
    return {
      ok: false,
      message: 'skillhub 返回的 slug 非法，已拒绝安装',
      skillName: trimmedSlug,
      dirName: trimmedSlug,
    };
  }

  const cached = findInstalledSkillInDefaultDir(fullSlug, skillName);
  if (cached) {
    const copied = copySkillDirToTarget(cached.dir, skillsRoot, cached.actualSkillName, fullSlug);
    if (copied.ok) return copied;
  }

  const TIMEOUT_MS = 120000;
  const cleanCliOutput = (s: string) => (s || '').replace(/\x1b\[[0-9;]*m/g, '').trim();
  const mapSkillhubInstallError = (rawErr: string) => {
    const e = cleanCliOutput(rawErr);
    if (!e) return 'skillhub install 失败（无错误输出）';

    const isGithubConnect =
      /failed to connect to github/i.test(e) ||
      /not found\s*-\s*https:\/\/docs\.github\.com\/rest\/repos\/repos#get-a-repository/i.test(e);
    if (isGithubConnect) {
      return (
        `skillhub install 失败：无法连接到 GitHub。\n` +
        `可能原因：网络/代理无法访问 github.com 或 api.github.com；或缺少 GitHub Token（被限流）。\n` +
        `建议：\n` +
        `- 确认本机可访问 GitHub（含 API）。\n` +
        `- 若你使用 GitHub Token：在启动 server 的环境里设置 GH_TOKEN 或 GITHUB_TOKEN 后重启。\n` +
        `- 或在终端执行一次 \`gh auth login\`（若已安装 gh）。\n\n` +
        `原始错误：${e.slice(0, 800)}`
      );
    }

    return `skillhub install 失败: ${e.slice(0, 800)}`;
  };

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-install-'));
  const { code, stdout, stderr, timedOut, signal } = await runArgv(
    buildSkillHubInstallArgv(fullSlug),
    { cwd: tempDir, timeoutMs: TIMEOUT_MS },
  );

  if (timedOut) {
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, message: 'skillhub install 超时（2分钟），请稍后重试', skillName: trimmedSlug, dirName: trimmedSlug };
  }

  if (code !== 0) {
    const err = cleanCliOutput(stderr) || cleanCliOutput(stdout) || `exit ${code ?? signal}`;
    if (err.toLowerCase().includes('already installed') || err.toLowerCase().includes('already exists')) {
      return moveInstalledSkill(tempDir, skillsRoot, skillName, fullSlug);
    }
    const fallback = findInstalledSkillInDefaultDir(fullSlug, skillName);
    if (fallback) {
      try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
      return copySkillDirToTarget(fallback.dir, skillsRoot, fallback.actualSkillName, fullSlug);
    }
    try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    return { ok: false, message: mapSkillhubInstallError(err), skillName: trimmedSlug, dirName: trimmedSlug };
  }

  return moveInstalledSkill(tempDir, skillsRoot, skillName, fullSlug);
}

function findInstalledSkillInDefaultDir(slug: string, skillName: string): { dir: string; actualSkillName: string } | null {
  try {
    const defaultSkillHubDir = path.join(os.homedir(), '.claude', 'skills');
    if (!fs.existsSync(defaultSkillHubDir)) return null;
    const dirs = fs.readdirSync(defaultSkillHubDir, { withFileTypes: true });
    for (const dir of dirs) {
      if (!dir.isDirectory()) continue;
      const candidate = path.join(defaultSkillHubDir, dir.name);
      const skillPath = path.join(candidate, 'SKILL.md');
      if (!fs.existsSync(skillPath)) continue;
      const metaPath = path.join(candidate, '.skillhub.json');
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as { skillId?: string };
          if (meta.skillId === slug || meta.skillId?.endsWith(`/${skillName}`)) {
            return { dir: candidate, actualSkillName: dir.name };
          }
        } catch {
          // ignore invalid metadata
        }
      }
      if (dir.name.toLowerCase().includes(skillName.toLowerCase())) {
        return { dir: candidate, actualSkillName: dir.name };
      }
    }
    return null;
  } catch {
    return null;
  }
}

function copySkillDirToTarget(sourceDir: string, skillsRoot: string, actualSkillName: string, slug: string): SkillInstallResult {
  try {
    fs.mkdirSync(skillsRoot, { recursive: true });
    const targetDir = path.join(skillsRoot, actualSkillName);
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
    }
    fs.cpSync(sourceDir, targetDir, { recursive: true });
    return {
      ok: true,
      message: `已安装 Skill: ${slug}（本地缓存）`,
      skillName: actualSkillName,
      dirName: actualSkillName,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, message: `复制本地 Skill 失败: ${msg}`, skillName: slug, dirName: slug };
  }
}

/**
 * 将临时目录中安装的 skill 移动到目标 skills 目录
 */
function moveInstalledSkill(tempDir: string, skillsRoot: string, skillName: string, slug: string): SkillInstallResult {
  try {
    // 查找临时目录中的 skill 目录
    const entries = fs.readdirSync(tempDir, { withFileTypes: true });
    let foundSkillDir: string | null = null;

    for (const entry of entries) {
      if (entry.isDirectory() && entry.name !== 'node_modules') {
        const skillPath = path.join(tempDir, entry.name, 'SKILL.md');
        if (fs.existsSync(skillPath)) {
          foundSkillDir = path.join(tempDir, entry.name);
          break;
        }
      }
    }

    // 也检查 .claude/skills 目录（skillhub 默认安装位置）
    const defaultSkillHubDir = path.join(os.homedir(), '.claude', 'skills');
    let sourceDir = foundSkillDir;
    let actualSkillName = skillName;

    if (!sourceDir && fs.existsSync(defaultSkillHubDir)) {
      const dirs = fs.readdirSync(defaultSkillHubDir, { withFileTypes: true });
      for (const dir of dirs) {
        if (dir.isDirectory()) {
          const skillPath = path.join(defaultSkillHubDir, dir.name, 'SKILL.md');
          if (fs.existsSync(skillPath)) {
            // 检查是否匹配 slug
            const metaPath = path.join(defaultSkillHubDir, dir.name, '.skillhub.json');
            if (fs.existsSync(metaPath)) {
              try {
                const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8'));
                if (meta.skillId === slug || meta.skillId?.endsWith(`/${skillName}`)) {
                  sourceDir = path.join(defaultSkillHubDir, dir.name);
                  actualSkillName = dir.name;
                  break;
                }
              } catch { /* ignore */ }
            }
            // 如果没有 meta 或不匹配，但目录名包含 skillName 也尝试
            if (!sourceDir && dir.name.toLowerCase().includes(skillName.toLowerCase())) {
              sourceDir = path.join(defaultSkillHubDir, dir.name);
              actualSkillName = dir.name;
            }
          }
        }
      }
    }

    if (!sourceDir) {
      return { ok: false, message: `未找到安装的 skill: ${slug}`, skillName: slug, dirName: slug };
    }

    const targetDir = path.join(skillsRoot, actualSkillName);

    // 如果目标目录已存在，先删除
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true });
    }

    // 移动到目标目录
    fs.renameSync(sourceDir, targetDir);

    return {
      ok: true,
      message: `已安装 Skill: ${slug}`,
      skillName: actualSkillName,
      dirName: actualSkillName,
    };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, message: `移动 skill 失败: ${msg}`, skillName: slug, dirName: slug };
  } finally {
    // 清理临时目录
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch { /* ignore */ }
  }
}

type IndexSkill = { name: string; description?: string; files: string[] };

/**
 * 从 URL（OpenCode index.json 格式）安装 Skill。
 * 拉取 {baseUrl}/index.json，格式：{ skills: [{ name, description?, files }] }
 * 然后下载 {baseUrl}/{skillName}/{file} 到 skills/{skillName}/{file}
 */
export async function installFromUrl(
  baseUrl: string,
  skillNameOrIndex?: number,
  targetRoot?: string
): Promise<SkillInstallResult> {
  const skillsRoot = targetRoot ?? getSkillsRoot();
  fs.mkdirSync(skillsRoot, { recursive: true });
  const resolvedSkillsRoot = fs.realpathSync(skillsRoot);
  const url = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
  let indexUrl: string;
  try {
    indexUrl = new URL('index.json', url).href;
    await assertPublicHttpUrl(indexUrl);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `URL 未通过安全校验: ${msg}` };
  }
  let data: { skills?: IndexSkill[] };
  try {
    const res = await safeFetch(indexUrl, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) {
      return { ok: false, message: `拉取 index.json 失败: ${res.status} ${res.statusText}` };
    }
    data = (await res.json()) as { skills?: IndexSkill[] };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `拉取 index.json 失败: ${msg}` };
  }
  const skills = Array.isArray(data?.skills) ? data.skills : [];
  if (skills.length === 0) {
    return { ok: false, message: 'index.json 中无有效 skills 条目' };
  }
  const idx = typeof skillNameOrIndex === 'number' ? skillNameOrIndex : 0;
  const skill = skills[idx];
  if (!skill?.name || !Array.isArray(skill.files) || skill.files.length === 0) {
    return { ok: false, message: `无效的 skill 条目: ${JSON.stringify(skill ?? '')}` };
  }
  try {
    assertSafeSkillName(skill.name);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, message: msg, skillName: skill.name, dirName: skill.name };
  }
  const targetDir = path.join(resolvedSkillsRoot, skill.name);
  try {
    fs.mkdirSync(targetDir, { recursive: true });
    assertPathInsideRoot(resolvedSkillsRoot, targetDir);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { ok: false, message: `创建目录失败: ${msg}`, skillName: skill.name, dirName: skill.name };
  }
  const host = url.replace(/\/$/, '');
  for (const file of skill.files) {
    if (!file || file.includes('..') || file.split('/').some((part) => part === '..' || !SAFE_NAME.test(part))) continue;
    const fileUrl = `${host}/${encodeURIComponent(skill.name)}/${file.split('/').map(encodeURIComponent).join('/')}`;
    const destPath = path.join(targetDir, file);
    try {
      await assertPublicHttpUrl(fileUrl);
      const res = await safeFetch(fileUrl, { signal: AbortSignal.timeout(15000) });
      if (!res.ok) {
        return {
          ok: false,
          message: `下载 ${file} 失败: ${res.status}`,
          skillName: skill.name,
          dirName: skill.name,
        };
      }
      const dir = path.dirname(destPath);
      fs.mkdirSync(dir, { recursive: true });
      assertPathInsideRoot(resolvedSkillsRoot, destPath);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.writeFileSync(destPath, buf);
      assertPathInsideRoot(resolvedSkillsRoot, destPath);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return {
        ok: false,
        message: `下载 ${file} 失败: ${msg}`,
        skillName: skill.name,
        dirName: skill.name,
      };
    }
  }
  const skillMd = path.join(targetDir, 'SKILL.md');
  if (!fs.existsSync(skillMd)) {
    return {
      ok: false,
      message: `安装完成但缺少 SKILL.md，files: ${skill.files.join(', ')}`,
      skillName: skill.name,
      dirName: skill.name,
    };
  }
  const npmResult = await runNpmInstallInSkillDir(targetDir);
  const msg = npmResult.ok
    ? `已从 URL 安装 Skill: ${skill.name}（含 npm 依赖，支持 npx 调用）`
    : `已从 URL 安装 Skill: ${skill.name}，但 npm install 失败: ${npmResult.error ?? '未知错误'}，可在 skills/${skill.name} 中手动执行 npm install`;
  return { ok: true, message: msg, skillName: skill.name, dirName: skill.name };
}

const GITHUB_OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const GITHUB_REPO = /^[A-Za-z0-9._-]{1,100}$/;
const GITHUB_REF = /^[A-Za-z0-9._/-]{1,200}$/;
const GITHUB_SKILL = /^[A-Za-z0-9._-]{1,64}$/;

export type GithubSkillSource = {
  owner: string;
  repo: string;
  skill?: string;
  ref?: string;
};

function cleanGithubRepo(repo: string): string {
  return repo.replace(/\.git$/i, '');
}

function asGithubSource(owner: string, repo: string, skill?: string, ref?: string): GithubSkillSource | null {
  const cleanRepo = cleanGithubRepo(repo);
  if (!GITHUB_OWNER.test(owner) || !GITHUB_REPO.test(cleanRepo) || cleanRepo === '.' || cleanRepo === '..') return null;
  if (skill && !GITHUB_SKILL.test(skill)) return null;
  if (ref && (!GITHUB_REF.test(ref) || ref.includes('..'))) return null;
  return { owner, repo: cleanRepo, ...(skill ? { skill } : {}), ...(ref ? { ref } : {}) };
}

/** 识别 GitHub 仓库地址、github:owner/repo，以及 npx skills add 命令。 */
export function parseGithubSkillSource(raw: string): GithubSkillSource | null {
  let text = String(raw || '').trim();
  if (!text) return null;
  if (text.toLowerCase().startsWith('url:')) text = text.slice(4).trim();

  let skill: string | undefined;
  const npx = text.match(/^npx\s+skills\s+add\s+(\S+)(?:\s+--skill\s+(\S+))?/i);
  if (npx) {
    text = npx[1]!.replace(/^['"]|['"]$/g, '');
    skill = npx[2]?.replace(/^['"]|['"]$/g, '');
  }

  const prefixed = text.match(/^github:([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?$/i);
  if (prefixed) return asGithubSource(prefixed[1]!, prefixed[2]!, skill);

  try {
    const url = new URL(text);
    if (!/^https?:$/i.test(url.protocol)) return null;
    if (!/^(www\.)?github\.com$/i.test(url.hostname)) return null;
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const ref = parts[2] === 'tree' && parts[3] ? parts.slice(3).join('/') : undefined;
    const skillFromQuery = url.searchParams.get('skill') || undefined;
    return asGithubSource(parts[0]!, parts[1]!, skill || skillFromQuery, ref);
  } catch {
    return null;
  }
}

function githubAuthHeaders(): Record<string, string> {
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'X-Computer-SkillInstall',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  };
}

function githubZipCandidates(source: GithubSkillSource): string[] {
  const base = `https://codeload.github.com/${source.owner}/${source.repo}/zip`;
  if (!source.ref) return [`${base}/HEAD`];
  const refPath = source.ref.split('/').map(encodeURIComponent).join('/');
  return [`${base}/refs/heads/${refPath}`, `${base}/refs/tags/${refPath}`, `${base}/${refPath}`];
}

export async function installFromGithub(
  source: GithubSkillSource | string,
  targetRoot?: string,
  fetchImpl: typeof safeFetch = safeFetch,
): Promise<SkillInstallResult> {
  const parsed = typeof source === 'string' ? parseGithubSkillSource(source) : source;
  if (!parsed) {
    return { ok: false, message: '不是有效的 GitHub 技能仓库地址' };
  }
  const skillsRoot = targetRoot ?? getSkillsRoot();
  let lastError = '下载 GitHub 仓库失败';
  for (const zipUrl of githubZipCandidates(parsed)) {
    try {
      await assertPublicHttpUrl(zipUrl);
      const res = await fetchImpl(zipUrl, {
        headers: githubAuthHeaders(),
        signal: AbortSignal.timeout(60_000),
      });
      if (res.status === 404) {
        lastError = `未找到 GitHub 仓库 ${parsed.owner}/${parsed.repo}`;
        await res.body?.cancel();
        continue;
      }
      if (!res.ok) {
        lastError = `下载 GitHub 仓库失败: HTTP ${res.status}`;
        await res.body?.cancel();
        continue;
      }
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.length > MAX_SKILL_ARCHIVE_BYTES) {
        return {
          ok: false,
          message: `GitHub 仓库压缩包超过大小限制（最大 ${Math.round(MAX_SKILL_ARCHIVE_BYTES / 1024 / 1024)} MB）`,
          skillName: parsed.skill || parsed.repo,
          dirName: parsed.skill || parsed.repo,
        };
      }
      const installed = await installSkillFromArchive({
        buffer,
        originalName: `${parsed.repo}.zip`,
        targetRoot: skillsRoot,
        onlySkill: parsed.skill,
      });
      if (!installed.ok) {
        return {
          ok: false,
          message: installed.message,
          skillName: parsed.skill || parsed.repo,
          dirName: installed.dirName || parsed.skill || parsed.repo,
        };
      }
      const first = installed.installed[0];
      return {
        ok: true,
        message: installed.message,
        skillName: first?.name || first?.dirName || parsed.repo,
        dirName: first?.dirName || parsed.repo,
      };
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    ok: false,
    message: lastError,
    skillName: parsed.skill || parsed.repo,
    dirName: parsed.skill || parsed.repo,
  };
}
