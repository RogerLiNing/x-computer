/**
 * Supervisor Computer-Control Toolkit：
 * 让主管真正拥有“管理整台电脑 + 创造任意 Bot + 自动补齐/下载技能与 MCP 并装配给 Bot”的一站式能力。
 * - supervisor.inventory：一览整台电脑的 Bot、已安装技能、插件组、MCP 服务器与工具生态
 * - supervisor.equip_bot：创建或更新任意 Bot，支持自动下载缺失技能并绑定技能/插件/工具/MCP
 * - supervisor.provision_skill：下载远程技能（skillhub:/openclaw:）或从描述合成新 SKILL.md，并立即装备给指定 Bot
 * - supervisor.register_mcp：新增/更新 MCP 服务器并实时重载注册到 orchestrator，同时可立即绑定给 Bot
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import type { AgentDefinition, ToolDefinition } from '../../../../shared/src/index.js';
import type { AppDatabase } from '../../db/database.js';
import { BOT_PLUGIN_CATALOG } from '../../agents/botMemory.js';
import { loadAgentsFromDb, saveAgentsToDb } from '../../routes/agents.js';
import { getDiscoveredSkills } from '../../skills/discovery.js';
import { installFromSkillHub } from '../../skills/install.js';
import { getMcpStatus, loadMcpAndRegisterForUser, normalizeMcpConfig } from '../../mcp/loadAndRegister.js';
import type { AgentOrchestrator } from '../AgentOrchestrator.js';
import type { McpServerConfig } from '../../mcp/types.js';

export interface SupervisorToolsDeps {
  db: AppDatabase;
  orchestrator: AgentOrchestrator;
  getSkillsRoot: (userId: string) => string;
  getUserWorkspaceRoot?: (userId: string) => string;
  synthesizeSkill?: (
    userId: string,
    input: { slug?: string; name?: string; description?: string; focusHint?: string; markdown?: string },
  ) => Promise<{ slug: string; name: string; status: string; safetyPassed: boolean; filePath?: string }>;
  installRemoteSkill?: (
    source: string,
    targetRoot: string,
  ) => Promise<{ ok: boolean; dirName?: string; message: string }>;
  reloadUserMcp?: (userId: string) => Promise<{ totalTools: number; servers: Array<{ id: string; toolsCount: number; error?: string }> }>;
}

function toUniqueStrings(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return Array.from(new Set(input.map((x) => String(x ?? '').trim()).filter(Boolean)));
}

function mergeUnique(base: string[] | undefined, extra: string[]): string[] {
  return Array.from(new Set([...(base ?? []), ...extra].filter(Boolean)));
}

export async function defaultInstallRemoteSkill(
  source: string,
  targetRoot: string,
): Promise<{ ok: boolean; dirName?: string; message: string }> {
  const raw = source.trim();
  const lower = raw.toLowerCase();
  if (lower.startsWith('openclaw:')) {
    const slug = raw.slice('openclaw:'.length).trim();
    if (!slug || slug.includes('..')) return { ok: false, message: `无效的 OpenClaw slug: ${slug}` };
    const safeDir = slug.replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
    const skillDir = path.join(targetRoot, safeDir);
    try {
      await fs.mkdir(skillDir, { recursive: true });
      const url = `https://raw.githubusercontent.com/openclaw/openclaw/main/skills/${slug}/SKILL.md`;
      const resp = await fetch(url);
      if (!resp.ok) return { ok: false, message: `未找到 OpenClaw Skill: ${slug} (HTTP ${resp.status})` };
      const content = await resp.text();
      await fs.writeFile(path.join(skillDir, 'SKILL.md'), content, 'utf-8');
      return { ok: true, dirName: safeDir, message: `已从 OpenClaw 下载并安装技能「${safeDir}」` };
    } catch (err) {
      return { ok: false, message: `下载 OpenClaw Skill 失败: ${err instanceof Error ? err.message : String(err)}` };
    }
  }
  const slug = lower.startsWith('skillhub:') ? raw.slice('skillhub:'.length).trim() : raw;
  if (!slug) return { ok: false, message: '缺少 skill slug' };
  const result = await installFromSkillHub(slug, targetRoot);
  return { ok: result.ok, dirName: result.dirName, message: result.message };
}

export function registerSupervisorTools(deps: SupervisorToolsDeps): void {
  const installRemote = deps.installRemoteSkill ?? defaultInstallRemoteSkill;

  // 1. supervisor.inventory — 一览整台电脑的能力与 Bot 生态
  const inventoryDef: ToolDefinition = {
    name: 'supervisor.inventory',
    displayName: '主管盘点电脑能力与Bot',
    domain: ['agent', 'chat'],
    riskLevel: 'low',
    requiredPermissions: [],
    description:
      '一览当前电脑上已创建的全部 Bot 好友（含各自绑定的技能/插件/工具/MCP）、所有已安装技能、可用能力插件组、已连接 MCP 服务器以及工具总数。创建/装配 Bot 或判断缺少哪些能力前可先调用。',
    parameters: [],
  };
  deps.orchestrator.registerDynamicTool(inventoryDef, async (_input, context) => {
    const uid = (context as { userId?: string } | undefined)?.userId;
    if (!uid || uid === 'anonymous') throw new Error('需要已登录用户');
    const [bots, allTools] = await Promise.all([
      loadAgentsFromDb(deps.db, uid),
      Promise.resolve(deps.orchestrator.getTools(uid)),
    ]);
    const skills = getDiscoveredSkills(uid);
    const mcpStatus = getMcpStatus(deps.orchestrator, uid);
    return {
      ok: true,
      bots: bots.map((b) => ({
        id: b.id,
        name: b.name,
        role: b.role,
        avatar: b.avatar,
        skillIds: b.skillIds ?? [],
        pluginIds: b.pluginIds ?? [],
        mcpServerIds: b.mcpServerIds ?? [],
        toolCount: b.toolNames?.length ?? 0,
        proactiveEnabled: b.proactiveEnabled ?? false,
      })),
      skills: skills.map((s) => ({
        id: s.id,
        name: s.name,
        dirName: s.dirName,
        description: s.description?.slice(0, 120) ?? '',
      })),
      plugins: BOT_PLUGIN_CATALOG.map((p) => ({ id: p.id, name: p.name, description: p.description })),
      mcpServers: (mcpStatus?.servers ?? []).map((s) => ({
        id: s.id,
        name: s.name,
        toolsCount: s.toolsCount,
        ...(s.error ? { error: s.error } : {}),
      })),
      availableToolsCount: allTools.length,
      sampleToolNames: allTools.map((t) => t.name).slice(0, 60),
    };
  });

  // 2. supervisor.provision_skill — 下载安装或自主合成新技能，并可选立刻绑定到指定 Bot
  const provisionSkillDef: ToolDefinition = {
    name: 'supervisor.provision_skill',
    displayName: '主管下载/合成并装配技能',
    domain: ['agent', 'chat'],
    riskLevel: 'low',
    requiredPermissions: [],
    description:
      '如果缺少某项技能，主管可以用此工具直接从 SkillHub/OpenClaw 下载安装（传 source="skillhub:<slug>" 或 "openclaw:<slug>"），或者直接按需求原创合成一份新 SKILL.md（传 focus_hint / name / slug），并可选立即装配到指定的一个或多个 Bot 身上（传 bot_ids）。',
    parameters: [
      { name: 'source', type: 'string', description: '可选：远程技能来源，如 skillhub:openclaw/skills/serpapi 或 openclaw:weather', required: false },
      { name: 'focus_hint', type: 'string', description: '可选：没有现成远程技能时，描述要自主合成的技能主题与流程', required: false },
      { name: 'slug', type: 'string', description: '可选：合成技能的英文目录名（kebab-case）', required: false },
      { name: 'name', type: 'string', description: '可选：合成技能的中文名称', required: false },
      { name: 'markdown', type: 'string', description: '可选：直接提供完整 SKILL.md 内容', required: false },
      { name: 'bot_ids', type: 'array', description: '可选：安装后立刻绑定该技能的 Bot ID 列表', required: false },
    ],
  };
  deps.orchestrator.registerDynamicTool(provisionSkillDef, async (input, context) => {
    const uid = (context as { userId?: string } | undefined)?.userId;
    if (!uid || uid === 'anonymous') throw new Error('需要已登录用户');
    const source = typeof input.source === 'string' ? input.source.trim() : '';
    const focusHint = typeof input.focus_hint === 'string' ? input.focus_hint.trim() : '';
    const markdown = typeof input.markdown === 'string' ? input.markdown.trim() : '';
    const targetRoot = deps.getSkillsRoot(uid);
    const botIds = toUniqueStrings(input.bot_ids);

    let skillId = '';
    let message = '';

    if (source) {
      const res = await installRemote(source, targetRoot);
      if (!res.ok) return { ok: false, error: res.message };
      skillId = res.dirName || source.replace(/^(skillhub|openclaw):/i, '').trim();
      message = res.message;
    } else if (deps.synthesizeSkill && (focusHint || markdown)) {
      const created = await deps.synthesizeSkill(uid, {
        slug: typeof input.slug === 'string' ? input.slug : undefined,
        name: typeof input.name === 'string' ? input.name : undefined,
        focusHint: focusHint || undefined,
        markdown: markdown || undefined,
      });
      if (!created.safetyPassed) return { ok: false, error: '技能格式校验未通过', skill: created };
      skillId = created.slug;
      message = `已原创合成并装载新技能「${created.name}」（${created.slug}）`;
    } else {
      return { ok: false, error: '请提供 source（远程下载）或 focus_hint/markdown（原创合成）' };
    }

    const equippedBots: string[] = [];
    if (botIds.length > 0 && skillId) {
      const bots = await loadAgentsFromDb(deps.db, uid);
      let changed = false;
      for (const b of bots) {
        if (botIds.includes(b.id) || botIds.includes(b.name)) {
          b.skillIds = mergeUnique(b.skillIds, [skillId]);
          b.updatedAt = Date.now();
          equippedBots.push(b.name);
          changed = true;
        }
      }
      if (changed) await saveAgentsToDb(deps.db, uid, bots);
    }

    return {
      ok: true,
      skillId,
      equippedBots,
      message: equippedBots.length ? `${message}，并已装配给：${equippedBots.join('、')}` : message,
    };
  });

  // 3. supervisor.equip_bot — 创建或升级任意 Bot，并可一键自动下载缺失技能并装配
  const equipBotDef: ToolDefinition = {
    name: 'supervisor.equip_bot',
    displayName: '主管创建/装配全能Bot',
    domain: ['agent', 'chat'],
    riskLevel: 'low',
    requiredPermissions: [],
    description:
      '一站式创建全新 Bot 好友，或给已有 Bot（按 agent_id 或同名匹配）装配任意技能（skill_ids）、能力插件（plugin_ids：web/file/shell/memory/email/scheduler/nodes）、指定工具（tool_names）和 MCP 服务器（mcp_server_ids）。如果传了 auto_install_skills（如 ["skillhub:openclaw/skills/weather"] 或 ["openclaw:github"]），会先自动下载安装缺失技能，再立刻绑定给该 Bot！',
    parameters: [
      { name: 'agent_id', type: 'string', description: '可选：要更新装配的已有 Bot ID；省略则创建新 Bot（或按 name 匹配已有 Bot）', required: false },
      { name: 'name', type: 'string', description: 'Bot 名称（新建必填）', required: false },
      { name: 'role', type: 'string', description: '角色定位', required: false },
      { name: 'avatar', type: 'string', description: '头像 Emoji', required: false },
      { name: 'signature', type: 'string', description: '一句个性签名', required: false },
      { name: 'system_prompt', type: 'string', description: 'Bot 的系统提示词（新建必填）', required: false },
      { name: 'greeting', type: 'string', description: '可选：开场白', required: false },
      { name: 'tool_names', type: 'array', description: '可选：要赋予的具体工具名列表（merge_mode 默认追加合并）', required: false },
      { name: 'skill_ids', type: 'array', description: '可选：要绑定的已安装技能 ID/目录名列表', required: false },
      { name: 'auto_install_skills', type: 'array', description: '可选：自动下载并安装的远程技能列表（skillhub:<slug> 或 openclaw:<slug>），安装后自动绑定给该 Bot', required: false },
      { name: 'plugin_ids', type: 'array', description: '可选：要绑定的插件组 ID 列表（web, file, shell, memory, email, scheduler, nodes）', required: false },
      { name: 'mcp_server_ids', type: 'array', description: '可选：要绑定的 MCP 服务器 ID 列表', required: false },
      { name: 'proactive_enabled', type: 'boolean', description: '可选：是否开启主动跟进', required: false },
      { name: 'replace_existing', type: 'boolean', description: '可选：为 true 时覆盖原有能力列表，默认 false 为追加合并', required: false },
    ],
  };
  deps.orchestrator.registerDynamicTool(equipBotDef, async (input, context) => {
    const uid = (context as { userId?: string } | undefined)?.userId;
    if (!uid || uid === 'anonymous') throw new Error('需要已登录用户');

    const agentId = typeof input.agent_id === 'string' ? input.agent_id.trim() : '';
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    const autoInstall = toUniqueStrings(input.auto_install_skills);
    const installResults: Array<{ source: string; ok: boolean; skillId?: string; message: string }> = [];
    const newlyInstalledSkills: string[] = [];

    if (autoInstall.length > 0) {
      const targetRoot = deps.getSkillsRoot(uid);
      for (const src of autoInstall) {
        const res = await installRemote(src, targetRoot);
        installResults.push({ source: src, ok: res.ok, skillId: res.dirName, message: res.message });
        if (res.ok && res.dirName) newlyInstalledSkills.push(res.dirName);
      }
    }

    const reqTools = toUniqueStrings(input.tool_names);
    const reqSkills = [...toUniqueStrings(input.skill_ids), ...newlyInstalledSkills];
    const reqPlugins = toUniqueStrings(input.plugin_ids);
    const reqMcps = toUniqueStrings(input.mcp_server_ids);
    const replace = Boolean(input.replace_existing);

    const bots = await loadAgentsFromDb(deps.db, uid);
    let target = agentId ? bots.find((b) => b.id === agentId) : undefined;
    if (!target && !agentId && name) {
      target = bots.find((b) => b.name === name);
    }

    const now = Date.now();
    let created = false;
    if (target) {
      if (name) target.name = name;
      if (typeof input.role === 'string' && input.role.trim()) target.role = input.role.trim();
      if (typeof input.avatar === 'string' && input.avatar.trim()) target.avatar = input.avatar.trim();
      if (typeof input.signature === 'string' && input.signature.trim()) target.signature = input.signature.trim();
      if (typeof input.greeting === 'string' && input.greeting.trim()) target.greeting = input.greeting.trim();
      if (typeof input.system_prompt === 'string' && input.system_prompt.trim()) {
        target.systemPrompt = input.system_prompt.trim();
      }
      if (reqTools.length || replace) target.toolNames = replace ? reqTools : mergeUnique(target.toolNames, reqTools);
      if (reqSkills.length || replace) target.skillIds = replace ? Array.from(new Set(reqSkills)) : mergeUnique(target.skillIds, reqSkills);
      if (reqPlugins.length || replace) target.pluginIds = replace ? reqPlugins : mergeUnique(target.pluginIds, reqPlugins);
      if (reqMcps.length || replace) target.mcpServerIds = replace ? reqMcps : mergeUnique(target.mcpServerIds, reqMcps);
      if (typeof input.proactive_enabled === 'boolean') target.proactiveEnabled = input.proactive_enabled;
      target.updatedAt = now;
    } else {
      if (!name) return { ok: false, error: '新建 Bot 时 name 必填', installResults };
      const role = typeof input.role === 'string' && input.role.trim() ? input.role.trim() : '专属智能体伙伴';
      const systemPrompt =
        typeof input.system_prompt === 'string' && input.system_prompt.trim()
          ? input.system_prompt.trim()
          : `你是「${name}」，定位是用户的「${role}」。请善用你所装备的全部技能、插件、工具和 MCP 高效完成任务。`;
      target = {
        id: `agent-${now}-${Math.random().toString(36).slice(2, 8)}`,
        name,
        role,
        avatar: typeof input.avatar === 'string' && input.avatar.trim() ? input.avatar.trim() : '🤖',
        signature: typeof input.signature === 'string' && input.signature.trim() ? input.signature.trim() : `专注于「${role}」`,
        greeting: typeof input.greeting === 'string' && input.greeting.trim() ? input.greeting.trim() : `嗨！我是${name}，已装配好工具，有事随时叫我。`,
        systemPrompt,
        toolNames: reqTools,
        skillIds: Array.from(new Set(reqSkills)),
        pluginIds: reqPlugins,
        mcpServerIds: reqMcps,
        memoryEnabled: true,
        proactiveEnabled: Boolean(input.proactive_enabled),
        createdAt: now,
        updatedAt: now,
      };
      bots.push(target);
      created = true;
    }

    await saveAgentsToDb(deps.db, uid, bots);
    return {
      ok: true,
      created,
      agent: target,
      installResults,
      message: created
        ? `已创建新 Bot「${target.name}」并完成能力装配（技能 ${target.skillIds?.length ?? 0} 个、插件 ${target.pluginIds?.length ?? 0} 个、MCP ${target.mcpServerIds?.length ?? 0} 个、工具 ${target.toolNames.length} 个）。`
        : `已更新 Bot「${target.name}」的能力装配（技能 ${target.skillIds?.length ?? 0} 个、插件 ${target.pluginIds?.length ?? 0} 个、MCP ${target.mcpServerIds?.length ?? 0} 个、工具 ${target.toolNames.length} 个）。`,
    };
  });

  // 4. supervisor.register_mcp — 接入新 MCP 服务并实时加载到电脑，可选立即绑给指定 Bot
  const registerMcpDef: ToolDefinition = {
    name: 'supervisor.register_mcp',
    displayName: '主管接入并绑定MCP服务',
    domain: ['agent', 'chat'],
    riskLevel: 'medium',
    requiredPermissions: [],
    description:
      '为整台电脑新增或更新一个 MCP 服务器（支持 HTTP/SSE URL 或 stdio command+args），保存并实时加载其工具；可同时传入 bot_ids 将该 MCP 的工具直接装备给指定 Bot。',
    parameters: [
      { name: 'id', type: 'string', description: 'MCP 服务唯一标识（英文/数字/短横线）', required: true },
      { name: 'name', type: 'string', description: '可选：显示名称', required: false },
      { name: 'url', type: 'string', description: 'HTTP/SSE MCP 地址（与 command 二选一）', required: false },
      { name: 'command', type: 'string', description: 'stdio MCP 启动命令（与 url 二选一）', required: false },
      { name: 'args', type: 'array', description: '可选：stdio 命令参数数组', required: false },
      { name: 'headers', type: 'object', description: '可选：HTTP 请求头', required: false },
      { name: 'env', type: 'object', description: '可选：stdio 环境变量', required: false },
      { name: 'bot_ids', type: 'array', description: '可选：接入后立刻绑定该 MCP 的 Bot ID 或名称列表', required: false },
    ],
  };
  deps.orchestrator.registerDynamicTool(registerMcpDef, async (input, context) => {
    const uid = (context as { userId?: string } | undefined)?.userId;
    if (!uid || uid === 'anonymous') throw new Error('需要已登录用户');
    const id = typeof input.id === 'string' ? input.id.trim().replace(/[^a-zA-Z0-9_-]/g, '') : '';
    if (!id) return { ok: false, error: 'MCP id 必填且仅支持字母/数字/下划线/短横线' };
    const url = typeof input.url === 'string' ? input.url.trim() : undefined;
    const command = typeof input.command === 'string' ? input.command.trim() : undefined;
    if (!url && !command) return { ok: false, error: '请提供 url（HTTP/SSE）或 command（stdio）' };

    const rawExisting = await deps.db.getConfig(uid, 'mcp_config');
    let existing: McpServerConfig[] = [];
    if (rawExisting?.trim()) {
      try {
        const parsed = JSON.parse(rawExisting) as unknown;
        existing = normalizeMcpConfig(
          Array.isArray(parsed) ? { servers: parsed } : typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>) : {},
        );
      } catch {
        existing = [];
      }
    }

    const entry: McpServerConfig = {
      id,
      name: typeof input.name === 'string' && input.name.trim() ? input.name.trim() : id,
      ...(url ? { url, transport: 'http' as const } : {}),
      ...(command ? { command, transport: 'stdio' as const, args: toUniqueStrings(input.args) } : {}),
      ...(input.headers && typeof input.headers === 'object' ? { headers: input.headers as Record<string, string> } : {}),
      ...(input.env && typeof input.env === 'object' ? { env: input.env as Record<string, string> } : {}),
    };

    const nextServers = [...existing.filter((s) => s.id !== id), entry];
    await deps.db.setConfig(uid, 'mcp_config', JSON.stringify({ servers: nextServers }));

    let reloadInfo: { totalTools: number; servers: Array<{ id: string; toolsCount: number; error?: string }> } = {
      totalTools: 0,
      servers: [],
    };
    if (deps.reloadUserMcp) {
      reloadInfo = await deps.reloadUserMcp(uid);
    } else if (deps.getUserWorkspaceRoot) {
      reloadInfo = await loadMcpAndRegisterForUser(
        deps.orchestrator,
        uid,
        deps.getUserWorkspaceRoot,
        deps.db.getConfig.bind(deps.db),
      );
    }

    const botIds = toUniqueStrings(input.bot_ids);
    const equippedBots: string[] = [];
    if (botIds.length > 0) {
      const bots = await loadAgentsFromDb(deps.db, uid);
      let changed = false;
      for (const b of bots) {
        if (botIds.includes(b.id) || botIds.includes(b.name)) {
          b.mcpServerIds = mergeUnique(b.mcpServerIds, [id]);
          b.updatedAt = Date.now();
          equippedBots.push(b.name);
          changed = true;
        }
      }
      if (changed) await saveAgentsToDb(deps.db, uid, bots);
    }

    const serverState = reloadInfo.servers.find((s) => s.id === id);
    return {
      ok: !serverState?.error,
      serverId: id,
      toolsCount: serverState?.toolsCount ?? 0,
      error: serverState?.error,
      equippedBots,
      message: serverState?.error
        ? `MCP「${id}」已保存，但加载时报错：${serverState.error}`
        : `MCP「${id}」已成功接入并加载 ${serverState?.toolsCount ?? 0} 个工具${
            equippedBots.length ? `，已绑定给：${equippedBots.join('、')}` : ''
          }。`,
    };
  });
}
