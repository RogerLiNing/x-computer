/**
 * Skill 发现：扫描目录下子目录中的 SKILL.md，解析 frontmatter（name、description、metadata）、
 * 自动推断需要的配置字段（API Key、环境变量等），供设置页动态展示输入框。
 * 正则匹配不到时可使用大模型提取。与 OpenClaw/OpenCode/Claude SKILL.md 格式对齐。
 */

import fs from 'fs';
import path from 'path';

export interface SkillConfigField {
  key: string;
  label?: string;
  description?: string;
}

export interface DiscoveredSkill {
  id: string;
  name: string;
  description: string;
  /** 是否需要在设置中配置 API Key（由 metadata 或推断的 configFields 决定） */
  requiresApiKey: boolean;
  /** SKILL.md 所在目录名，用于展示或定位 */
  dirName: string;
  /** 从 Skill 描述中解析出的需配置字段（环境变量、API Key 等），供设置页展示输入框 */
  configFields?: SkillConfigField[];
  /** Agent Skills 规范字段 */
  license?: string;
  compatibility?: string;
  /** 预先放行的工具名（实验性） */
  allowedTools?: string[];
  /** 为 true 时不在模型可见列表里出现，只能由用户用 /skill:name 显式触发 */
  disableModelInvocation?: boolean;
}

const FRONTMATTER_RE = /^---\s*\n([\s\S]*?)\n---/;

/** 解析 metadata 中的 requires.env 或 configFields */
function parseMetadataConfig(block: string): SkillConfigField[] | undefined {
  const metaMatch = block.match(/^metadata:\s*(.+)/m);
  if (!metaMatch) return undefined;
  try {
    const raw = metaMatch[1].trim();
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const meta = (parsed?.openclaw ?? parsed?.clawdbot) as Record<string, unknown> | undefined;
    const env = meta?.requires && typeof (meta.requires as Record<string, unknown>).env === 'object'
      ? ((meta.requires as { env: string[] }).env)
      : undefined;
    if (Array.isArray(env) && env.length > 0) {
      return env.filter((k): k is string => typeof k === 'string').map((key) => ({ key }));
    }
    const xc = parsed?.xComputer as { configFields?: SkillConfigField[] } | undefined;
    if (Array.isArray(xc?.configFields) && xc.configFields.length > 0) {
      return xc.configFields;
    }
  } catch {
    // ignore JSON parse errors
  }
  return undefined;
}

/** 从正文中正则提取环境变量名（如 GEMINI_API_KEY、APIFY_API_TOKEN） */
function extractEnvVarsFromBody(content: string): string[] {
  const seen = new Set<string>();
  const results: string[] = [];
  const re = /\b([A-Z][A-Z0-9_]+(?:API_KEY|API_TOKEN))\b/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const k = m[1];
    if (!seen.has(k)) {
      seen.add(k);
      results.push(k);
    }
  }
  return results;
}

/** 为 env key 生成可读 label（通用规则，非硬编码具体 Skill） */
function envKeyToLabel(key: string): string {
  if (/GEMINI|GOOGLE/.test(key)) return 'Google';
  if (/OPENAI/.test(key)) return 'OpenAI';
  if (/ANTHROPIC/.test(key)) return 'Anthropic';
  if (/XAI/.test(key)) return 'xAI';
  if (/ZHIPU/.test(key)) return '智谱';
  if (/SERPAPI|SERP_API/.test(key)) return 'SerpApi';
  return key.replace(/_/g, ' ');
}

export interface SkillSpecFields { license?: string; compatibility?: string; allowedTools?: string[]; disableModelInvocation?: boolean }

/** The Agent Skills specification fields beyond name/description. */
export function parseSkillSpecFields(block: string): SkillSpecFields {
  const field = (key: string) => block.match(new RegExp(`^${key}:\\s*(.+)$`, 'm'))?.[1]?.trim().replace(/^['"]|['"]$/g, '');
  const allowed = field('allowed-tools');
  const allowedTools = allowed ? allowed.replace(/^\[|\]$/g, '').split(/[,\s]+/).map((item) => item.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean) : undefined;
  const disable = field('disable-model-invocation');
  return {
    ...(field('license') ? { license: field('license') } : {}),
    ...(field('compatibility') ? { compatibility: field('compatibility') } : {}),
    ...(allowedTools?.length ? { allowedTools } : {}),
    ...(disable !== undefined ? { disableModelInvocation: /^(true|yes|1)$/i.test(disable) } : {}),
  };
}

function parseFrontmatter(
  mdContent: string
): { name?: string; description?: string; requiresApiKey: boolean; configFields?: SkillConfigField[] } & SkillSpecFields {
  const match = mdContent.match(FRONTMATTER_RE);
  const block = match?.[1] ?? '';
  const content = match ? mdContent.slice(match[0].length) : mdContent;
  let name: string | undefined;
  let description: string | undefined;
  let requiresApiKey = false;
  const spec = parseSkillSpecFields(block);
  const lines = block.split('\n');
  for (const line of lines) {
    const nameMatch = line.match(/^name:\s*(.+)/);
    if (nameMatch) {
      name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
      continue;
    }
    const descMatch = line.match(/^description:\s*(.+)/);
    if (descMatch) {
      description = descMatch[1].trim().replace(/^['"]|['"]$/g, '');
      continue;
    }
    if (/requiresApiKey:\s*true/.test(line)) requiresApiKey = true;
  }
  let configFields = parseMetadataConfig(block);
  if (!configFields?.length) {
    const envVars = extractEnvVarsFromBody(content);
    if (envVars.length > 0) {
      configFields = envVars.map((key) => ({ key, label: envKeyToLabel(key) }));
      requiresApiKey = true;
    }
  } else {
    requiresApiKey = true;
  }
  return { name, description, requiresApiKey, configFields, ...spec };
}

/**
 * 扫描目录下所有 SKILL.md，返回可发现的 Skill 列表。
 * @param skillsRoot 根目录（如项目根下的 skills/）
 */
const MAX_SKILL_SCAN_DEPTH = 3;

/** Directories containing SKILL.md are discovered recursively (Agent Skills layout), skipping node_modules and hidden folders. */
export function discoverSkills(skillsRoot: string, depth = 0): DiscoveredSkill[] {
  const result: DiscoveredSkill[] = [];
  if (!fs.existsSync(skillsRoot) || !fs.statSync(skillsRoot).isDirectory()) {
    return result;
  }
  const dirs = fs.readdirSync(skillsRoot, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules' && !d.name.startsWith('.'));
  for (const dir of dirs) {
    const skillDir = path.join(skillsRoot, dir.name);
    const skillPath = path.join(skillDir, 'SKILL.md');
    if (!fs.existsSync(skillPath)) {
      if (depth < MAX_SKILL_SCAN_DEPTH) result.push(...discoverSkills(skillDir, depth + 1).map((skill) => ({ ...skill, dirName: `${dir.name}/${skill.dirName}` })));
      continue;
    }
    try {
      const content = fs.readFileSync(skillPath, 'utf-8');
      const { name, description, requiresApiKey, configFields, ...spec } = parseFrontmatter(content);
      if (!name || !description) continue;
      result.push({
        id: name,
        name,
        description,
        requiresApiKey,
        dirName: dir.name,
        ...(configFields?.length ? { configFields } : {}),
        ...spec,
      });
    } catch {
      // 解析失败则跳过
    }
  }
  return result;
}

/** 解析 SKILL.md 全文，返回 frontmatter 与正文 content（OpenCode 风格） */
function parseSkillMarkdown(mdContent: string): { name?: string; description?: string; content: string } {
  const match = mdContent.match(FRONTMATTER_RE);
  const content = match ? mdContent.slice(match[0].length).trim() : mdContent.trim();
  const block = match?.[1] ?? '';
  let name: string | undefined;
  let description: string | undefined;
  for (const line of block.split('\n')) {
    const nameMatch = line.match(/^name:\s*(.+)/);
    if (nameMatch) {
      name = nameMatch[1].trim().replace(/^['"]|['"]$/g, '');
      continue;
    }
    const descMatch = line.match(/^description:\s*(.+)/);
    if (descMatch) description = descMatch[1].trim().replace(/^['"]|['"]$/g, '');
  }
  return { name, description, content };
}

let skillsRootOverride: string | undefined;
/** 项目内置 skills 路径（仓库 skills/ 目录）；dev 时 workspaceRoot 为临时目录，主工作区为空，需从此处发现内置 Skill */
let projectSkillsRoot: string | undefined;
/** 登录用户沙箱内的 skills 路径；由 createApp 注入，用于支持用户在沙箱内复制/安装的 Skill */
let getSkillsRootForUser: ((userId: string) => string) | undefined;

/** 设置 skills 根目录（主工作区下的 skills），由 createApp 在启动时注入 */
export function setSkillsRoot(root: string | undefined): void {
  skillsRootOverride = root;
}

/** 设置项目内置 skills 路径（如 process.cwd()/skills），确保 dev 时 X 能发现仓库中的 Skill */
export function setProjectSkillsRoot(root: string | undefined): void {
  projectSkillsRoot = root;
}

/** 测试之间复位模块级 skills 根目录，避免互相污染。 */
export function resetSkillDiscoveryState(): void {
  skillsRootOverride = undefined;
  projectSkillsRoot = undefined;
  getSkillsRootForUser = undefined;
}

function isDirectory(dir: string): boolean {
  try {
    return fs.existsSync(dir) && fs.statSync(dir).isDirectory();
  } catch {
    return false;
  }
}

function directoryHasSkill(dir: string): boolean {
  if (!isDirectory(dir)) return false;
  try {
    return discoverSkills(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * 解析仓库内置 skills 目录。
 * 开发时 server 工作区的 cwd 是 server/，技能在上一级仓库根目录。
 * 只有目录里至少能发现一个 Skill 才算有效，避免空的 cwd/skills 挡住回退。
 */
export function resolveBuiltinSkillsRoot(cwd = process.cwd()): string {
  const resolvedCwd = path.resolve(cwd);
  const candidates = [path.join(resolvedCwd, 'skills')];
  if (path.basename(resolvedCwd) === 'server') {
    candidates.push(path.resolve(resolvedCwd, '..', 'skills'));
  }
  for (const root of candidates) {
    if (directoryHasSkill(root)) return root;
  }
  return candidates[0];
}

function extraSkillRoots(cwd = process.cwd()): string[] {
  const resolvedCwd = path.resolve(cwd);
  const roots = [
    path.join(resolvedCwd, '.claude', 'skills'),
    path.join(resolvedCwd, '.agents', 'skills'),
  ];
  if (path.basename(resolvedCwd) === 'server') {
    roots.push(
      path.resolve(resolvedCwd, '..', '.claude', 'skills'),
      path.resolve(resolvedCwd, '..', '.agents', 'skills'),
    );
  }
  return roots.filter((root) => isDirectory(root));
}

/** 设置登录用户沙箱内的 skills 路径获取函数；传入 userId 返回 users/{id}/workspace/skills */
export function setGetSkillsRootForUser(fn: ((userId: string) => string) | undefined): void {
  getSkillsRootForUser = fn;
}

/**
 * 返回主工作区的 skills 根目录。
 * 若已调用 setSkillsRoot 则优先使用；否则按 process.cwd 查找。
 */
export function getSkillsRoot(userId?: string): string {
  if (userId && userId !== 'anonymous' && getSkillsRootForUser) {
    return getSkillsRootForUser(userId);
  }
  if (skillsRootOverride) return skillsRootOverride;
  return resolveBuiltinSkillsRoot();
}

/** 返回主工作区 skills 根目录（不考虑 userId），供 skill.install、deleteSkill 等使用 */
function getMainSkillsRoot(): string {
  if (skillsRootOverride) return skillsRootOverride;
  return resolveBuiltinSkillsRoot();
}

/** 把项目内置技能复制到用户沙箱，便于 file.read / shell.run 访问附件。已存在的目录不覆盖。 */
function ensureBuiltinSkillsCopied(userId?: string): void {
  if (!userId || userId === 'anonymous' || !getSkillsRootForUser || !projectSkillsRoot) return;
  if (!isDirectory(projectSkillsRoot)) return;
  const destRoot = getSkillsRootForUser(userId);
  if (path.resolve(destRoot) === path.resolve(projectSkillsRoot)) return;
  try {
    fs.mkdirSync(destRoot, { recursive: true });
    for (const skill of discoverSkills(projectSkillsRoot)) {
      const source = path.join(projectSkillsRoot, skill.dirName);
      const dest = path.join(destRoot, skill.dirName);
      if (fs.existsSync(dest)) continue;
      fs.cpSync(source, dest, { recursive: true });
    }
  } catch {
    // 复制失败时仍可从项目内置目录发现和加载
  }
}

function skillContentRoots(userId?: string): string[] {
  ensureBuiltinSkillsCopied(userId);
  const roots: string[] = [];
  if (userId && userId !== 'anonymous' && getSkillsRootForUser) {
    roots.push(getSkillsRootForUser(userId));
  }
  roots.push(getMainSkillsRoot());
  if (projectSkillsRoot && isDirectory(projectSkillsRoot)) {
    roots.push(projectSkillsRoot);
  }
  roots.push(...extraSkillRoots());
  return [...new Set(roots.map((root) => path.resolve(root)))];
}

/**
 * 发现当前可用的 Skills 列表。
 * 合并来源（后者覆盖前者）：.claude/.agents 外部目录 → 项目内置 skills → 主工作区 skills → 用户沙箱 skills。
 * 确保 dev 时（workspaceRoot 为临时目录）X 也能发现仓库中的 Skill。
 */
export function getDiscoveredSkills(userId?: string): DiscoveredSkill[] {
  const byDir = new Map<string, DiscoveredSkill>();
  ensureBuiltinSkillsCopied(userId);

  // 后者覆盖前者：外部目录 → 项目内置 → 主工作区 → 用户沙箱
  for (const extraRoot of extraSkillRoots()) {
    for (const s of discoverSkills(extraRoot)) byDir.set(s.dirName, s);
  }
  if (projectSkillsRoot && isDirectory(projectSkillsRoot)) {
    for (const s of discoverSkills(projectSkillsRoot)) byDir.set(s.dirName, s);
  }
  const mainRoot = getMainSkillsRoot();
  for (const s of discoverSkills(mainRoot)) byDir.set(s.dirName, s);

  if (userId && userId !== 'anonymous' && getSkillsRootForUser) {
    const userRoot = getSkillsRootForUser(userId);
    for (const s of discoverSkills(userRoot)) byDir.set(s.dirName, s);
  }

  return Array.from(byDir.values());
}

/** Skills the model may pick on its own; `disable-model-invocation: true` ones are only reachable via /skill:name. */
export function getModelVisibleSkills(userId?: string): DiscoveredSkill[] {
  return getDiscoveredSkills(userId).filter((skill) => !skill.disableModelInvocation);
}

/**
 * Parses a leading explicit `/skill:name rest` command.
 * Allows letters, digits, hyphens, underscores, dots, and nested `dir/name` while rejecting `..`.
 */
export function parseSkillCommand(message: string): { name: string; args: string } | undefined {
  const trimmed = message.trim();
  const match = /^\/skill:([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,2})(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!match) return undefined;
  const name = match[1]!;
  if (name.includes('..')) return undefined;
  return { name, args: (match[2] ?? '').trim() };
}

/**
 * Parses one or more leading `/skill:name` tokens (e.g. `/skill:a /skill:b 请求内容`).
 * Also extracts a leading bare `/name rest` candidate so `expandSkillCommand` can match it
 * when `name` actually corresponds to an installed skill.
 */
export function parseLeadingSkillInvocation(message: string): {
  explicit: boolean;
  names: string[];
  args: string;
} | undefined {
  const trimmed = message.trim();
  if (!trimmed.startsWith('/')) return undefined;

  // 1) One or more explicit `/skill:<name>` prefixes
  const explicitNames: string[] = [];
  let rest = trimmed;
  while (true) {
    const m = /^\/skill:([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,2})(?:\s+|$)/i.exec(rest);
    if (!m) break;
    const name = m[1]!;
    if (name.includes('..')) return undefined;
    explicitNames.push(name);
    rest = rest.slice(m[0].length);
  }
  if (explicitNames.length > 0) {
    return {
      explicit: true,
      names: Array.from(new Set(explicitNames)),
      args: rest.trim(),
    };
  }

  // 2) Bare `/<name> rest` candidate (caller verifies it matches an existing skill)
  const bare = /^\/([a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*){0,2})(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!bare) return undefined;
  const candidate = bare[1]!;
  if (candidate.includes('..')) return undefined;
  return {
    explicit: false,
    names: [candidate],
    args: (bare[2] ?? '').trim(),
  };
}

/** 目录名安全校验：仅允许字母数字、短横线、下划线，禁止路径穿越 */
function isSafeDirName(name: string): boolean {
  return /^[a-zA-Z0-9_-]+$/.test(name) && name.length > 0 && name.length <= 64;
}

/**
 * 删除指定 Skill（递归删除 skill 目录，含 node_modules，完整卸载）。
 * @returns { ok: true } 或 { ok: false, error: string }
 */
export function deleteSkill(dirName: string, userId?: string): { ok: true } | { ok: false; error: string } {
  if (!isSafeDirName(dirName)) {
    return { ok: false, error: '无效的 Skill 目录名' };
  }
  const roots: string[] = userId && userId !== 'anonymous' && getSkillsRootForUser
    ? [getSkillsRootForUser(userId), getMainSkillsRoot()]
    : [getMainSkillsRoot()];
  for (const root of roots) {
    const targetDir = path.join(root, dirName);
    const resolved = path.resolve(targetDir);
    const rootResolved = path.resolve(root);
    if (!resolved.startsWith(rootResolved + path.sep) && resolved !== rootResolved) continue;
    try {
      if (!fs.existsSync(targetDir)) continue;
      const stat = fs.statSync(targetDir);
      if (!stat.isDirectory()) continue;
      fs.rmSync(targetDir, { recursive: true });
      return { ok: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      return { ok: false, error: `删除失败: ${msg}` };
    }
  }
  return { ok: false, error: `Skill 不存在: ${dirName}` };
}

export type LLMConfigForExtraction = {
  providerId: string;
  modelId: string;
  baseUrl?: string;
  apiKey?: string;
};

/**
 * 当正则匹配不到 configFields 时，使用大模型从 Skill 正文提取需配置的字段（环境变量、API Key 等）。
 * 返回解析出的 configFields，解析失败或未找到时返回空数组。
 */
export async function extractConfigFieldsWithLLM(
  skillContent: string,
  llmConfig: LLMConfigForExtraction
): Promise<SkillConfigField[]> {
  const { callLLM } = await import('../chat/chatService.js');
  const systemPrompt = `你是一个 Skill 配置解析助手。根据 Skill 的 SKILL.md 正文，提取需要用户配置的 API Key、环境变量等字段。
输出严格的 JSON 数组，每项格式：{"key":"ENV_VAR_NAME","label":"可读名称","description":"可选说明"}
例如：[{"key":"GEMINI_API_KEY","label":"Google Gemini","description":"获取地址：https://aistudio.google.com/apikey"}]
只输出 JSON，不要其他文字。若无法确定任何需配置字段，输出 []。`;
  const userContent = `请从以下 Skill 内容中提取需要配置的字段（API Key、环境变量等）：\n\n${skillContent.slice(0, 8000)}`;
  try {
    const raw = await callLLM({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userContent },
      ],
      providerId: llmConfig.providerId,
      modelId: llmConfig.modelId,
      baseUrl: llmConfig.baseUrl,
      apiKey: llmConfig.apiKey,
    });
    const trimmed = (raw ?? '').trim().replace(/^```json?\s*|\s*```$/g, '');
    const parsed = JSON.parse(trimmed) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is { key: string; label?: string; description?: string } => x && typeof (x as { key?: unknown }).key === 'string')
      .map((x) => ({ key: (x as { key: string }).key, label: (x as { label?: string }).label, description: (x as { description?: string }).description }));
  } catch {
    return [];
  }
}

/**
 * 对已发现的 Skills 进行 LLM 富化：对无 configFields 的 Skill 调用大模型提取。
 * 供 GET /skills?extract=llm 使用。
 */
export async function enrichSkillsWithLLMExtraction(
  skills: DiscoveredSkill[],
  llmConfig: LLMConfigForExtraction,
  getContent: (skillName: string) => string | null
): Promise<DiscoveredSkill[]> {
  const result: DiscoveredSkill[] = [];
  for (const s of skills) {
    if (s.configFields?.length) {
      result.push(s);
      continue;
    }
    const content = getContent(s.name);
    if (!content) {
      result.push(s);
      continue;
    }
    const fields = await extractConfigFieldsWithLLM(content, llmConfig);
    result.push({
      ...s,
      requiresApiKey: fields.length > 0 || s.requiresApiKey,
      ...(fields.length ? { configFields: fields } : {}),
    });
  }
  return result;
}

function findSkillInRoot(
  root: string,
  skillName: string,
  depth = 0,
  prefix = '',
): { name: string; description: string; content: string; dirName: string } | null {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) return null;
  const nameTrimmed = skillName.trim();
  const nameLower = nameTrimmed.toLowerCase();
  const dirs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && d.name !== 'node_modules' && !d.name.startsWith('.'));
  for (const dir of dirs) {
    const dirPath = path.join(root, dir.name);
    const relDirName = prefix ? `${prefix}/${dir.name}` : dir.name;
    const skillPath = path.join(dirPath, 'SKILL.md');
    if (fs.existsSync(skillPath)) {
      try {
        const raw = fs.readFileSync(skillPath, 'utf-8');
        const parsed = parseSkillMarkdown(raw);
        const matchByName = parsed.name && (parsed.name === nameTrimmed || parsed.name.toLowerCase() === nameLower);
        const matchByDir = dir.name.toLowerCase() === nameLower || relDirName.toLowerCase() === nameLower;
        if (matchByName || matchByDir) {
          return {
            name: parsed.name ?? dir.name,
            description: parsed.description ?? '',
            content: parsed.content,
            dirName: relDirName,
          };
        }
      } catch {
        // skip
      }
    } else if (depth < MAX_SKILL_SCAN_DEPTH) {
      const nested = findSkillInRoot(dirPath, skillName, depth + 1, relDirName);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * 按名称加载 Skill 的完整内容（SKILL.md 正文）。
 * 查找顺序：用户沙箱 → 主工作区 → 项目内置（后者为 fallback，确保 dev 时能加载）。
 */
export function getSkillContentByName(skillName: string, userId?: string): { name: string; description: string; content: string; dirName: string } | null {
  for (const root of skillContentRoots(userId)) {
    const found = findSkillInRoot(root, skillName);
    if (found) return found;
  }
  return null;
}

const SIDECAR_ALLOWLIST = new Set(['X-COMPUTER.md']);
const MAX_SIDECAR_CHARS = 32_000;

/** 读取 Skill 目录中的附属说明，例如 X-COMPUTER.md。找不到则返回 null。 */
export function readSkillSidecar(skillName: string, fileName: string, userId?: string): string | null {
  if (!SIDECAR_ALLOWLIST.has(fileName)) return null;
  for (const root of skillContentRoots(userId)) {
    const found = findSkillInRoot(root, skillName);
    if (!found) continue;
    const skillDir = path.resolve(root, found.dirName);
    const sidecarPath = path.resolve(skillDir, fileName);
    if (!sidecarPath.startsWith(skillDir + path.sep)) return null;
    try {
      if (!fs.existsSync(sidecarPath)) return null;
      const stat = fs.lstatSync(sidecarPath);
      if (!stat.isFile() || stat.isSymbolicLink()) return null;
      const realSkillDir = fs.realpathSync(skillDir);
      const realSidecar = fs.realpathSync(sidecarPath);
      if (!realSidecar.startsWith(realSkillDir + path.sep)) return null;
      return fs.readFileSync(realSidecar, 'utf-8').slice(0, MAX_SIDECAR_CHARS);
    } catch {
      return null;
    }
  }
  return null;
}
