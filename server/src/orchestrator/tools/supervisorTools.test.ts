import { describe, expect, it, vi } from 'vitest';
import type { ToolDefinition } from '../../../../shared/src/index.js';
import type { AppDatabase } from '../../db/database.js';
import type { AgentOrchestrator } from '../AgentOrchestrator.js';
import { registerSupervisorTools } from './supervisorTools.js';

function createMockEnv() {
  const configs = new Map<string, string>();
  const handlers = new Map<string, (input: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown>>();
  const defs: ToolDefinition[] = [];

  const db = {
    ensureUser: vi.fn(async () => {}),
    getConfig: vi.fn(async (uid: string, key: string) => configs.get(`${uid}:${key}`)),
    setConfig: vi.fn(async (uid: string, key: string, value: string) => {
      configs.set(`${uid}:${key}`, value);
    }),
  } as unknown as AppDatabase;

  const orchestrator = {
    registerDynamicTool: vi.fn((def: ToolDefinition, handler: (input: Record<string, unknown>, ctx: Record<string, unknown>) => Promise<unknown>) => {
      defs.push(def);
      handlers.set(def.name, handler);
    }),
    getTools: vi.fn(() => [
      { name: 'web_search' },
      { name: 'shell.run' },
      { name: 'file.read' },
    ]),
    unregisterDynamicToolsByPrefix: vi.fn(),
  } as unknown as AgentOrchestrator;

  const installRemoteSkill = vi.fn(async (source: string) => {
    const slug = source.replace(/^(skillhub|openclaw):/i, '').split('/').pop() || 'remote-skill';
    return { ok: true, dirName: slug, message: `已安装 ${slug}` };
  });

  const synthesizeSkill = vi.fn(async (_uid: string, input: { slug?: string; name?: string }) => ({
    slug: input.slug || 'auto-skill',
    name: input.name || '自动技能',
    status: 'active',
    safetyPassed: true,
    filePath: '/tmp/skills/auto-skill/SKILL.md',
  }));

  const reloadUserMcp = vi.fn(async () => ({
    totalTools: 2,
    servers: [{ id: 'github-mcp', toolsCount: 2 }],
  }));

  registerSupervisorTools({
    db,
    orchestrator,
    getSkillsRoot: () => '/tmp/skills',
    installRemoteSkill,
    synthesizeSkill,
    reloadUserMcp,
  });

  return {
    configs,
    handlers,
    defs,
    installRemoteSkill,
    synthesizeSkill,
    reloadUserMcp,
    call: (name: string, input: Record<string, unknown>, userId = 'u1') => {
      const fn = handlers.get(name);
      if (!fn) throw new Error(`tool ${name} not registered`);
      return fn(input, { userId }) as Promise<Record<string, unknown>>;
    },
  };
}

describe('registerSupervisorTools', () => {
  it('registers all four supervisor tools', () => {
    const env = createMockEnv();
    expect(env.defs.map((d) => d.name)).toEqual([
      'supervisor.inventory',
      'supervisor.provision_skill',
      'supervisor.equip_bot',
      'supervisor.register_mcp',
    ]);
  });

  it('equip_bot creates a new bot, auto-installs missing skills, and updates in merge mode', async () => {
    const env = createMockEnv();

    const created = await env.call('supervisor.equip_bot', {
      name: 'GitHub 源码专家',
      role: '源码分析',
      avatar: '🧑‍💻',
      plugin_ids: ['web', 'shell'],
      tool_names: ['file.read'],
      auto_install_skills: ['openclaw:github-reader'],
    });
    expect(created.ok).toBe(true);
    expect(created.created).toBe(true);
    expect(env.installRemoteSkill).toHaveBeenCalledWith('openclaw:github-reader', '/tmp/skills');
    const agent = created.agent as { id: string; skillIds: string[]; pluginIds: string[]; toolNames: string[] };
    expect(agent.skillIds).toEqual(['github-reader']);
    expect(agent.pluginIds).toEqual(['web', 'shell']);
    expect(agent.toolNames).toEqual(['file.read']);

    const updated = await env.call('supervisor.equip_bot', {
      agent_id: agent.id,
      skill_ids: ['code-review'],
      mcp_server_ids: ['github-mcp'],
    });
    expect(updated.ok).toBe(true);
    expect(updated.created).toBe(false);
    const updatedAgent = updated.agent as { skillIds: string[]; pluginIds: string[]; mcpServerIds: string[] };
    expect(updatedAgent.skillIds).toEqual(['github-reader', 'code-review']);
    expect(updatedAgent.pluginIds).toEqual(['web', 'shell']);
    expect(updatedAgent.mcpServerIds).toEqual(['github-mcp']);
  });

  it('provision_skill synthesizes a missing skill and equips it onto target bot', async () => {
    const env = createMockEnv();
    const created = await env.call('supervisor.equip_bot', { name: '调研员', role: '检索' });
    const botId = (created.agent as { id: string }).id;

    const provisioned = await env.call('supervisor.provision_skill', {
      focus_hint: '分析 GitHub 仓库依赖图',
      slug: 'dep-graph',
      name: '依赖图分析',
      bot_ids: [botId],
    });
    expect(provisioned.ok).toBe(true);
    expect(env.synthesizeSkill).toHaveBeenCalledOnce();
    expect(provisioned.skillId).toBe('dep-graph');
    expect(provisioned.equippedBots).toEqual(['调研员']);

    const inventory = await env.call('supervisor.inventory', {});
    expect(inventory.ok).toBe(true);
    const bots = inventory.bots as Array<{ id: string; skillIds: string[] }>;
    expect(bots.find((b) => b.id === botId)?.skillIds).toEqual(['dep-graph']);
  });

  it('register_mcp saves config, reloads user MCP, and binds mcpServerIds to bot', async () => {
    const env = createMockEnv();
    const created = await env.call('supervisor.equip_bot', { name: '全栈助手', role: '开发' });
    const botId = (created.agent as { id: string }).id;

    const res = await env.call('supervisor.register_mcp', {
      id: 'github-mcp',
      name: 'GitHub MCP',
      url: 'https://example.com/mcp',
      bot_ids: [botId],
    });
    expect(res.ok).toBe(true);
    expect(env.reloadUserMcp).toHaveBeenCalledWith('u1');
    expect(res.toolsCount).toBe(2);
    expect(res.equippedBots).toEqual(['全栈助手']);

    const savedBots = JSON.parse(env.configs.get('u1:x_agents') || '[]') as Array<{ id: string; mcpServerIds: string[] }>;
    expect(savedBots.find((b) => b.id === botId)?.mcpServerIds).toEqual(['github-mcp']);
  });
});
