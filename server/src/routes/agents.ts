import { Router } from 'express';
import type { AgentOrchestrator } from '../orchestrator/AgentOrchestrator.js';
import type { AppDatabase } from '../db/database.js';
import type { AgentDefinition, AgentTeam, AgentGroup, TaskLLMConfig } from '../../../shared/src/index.js';
import { parseAgentIds } from '../utils/agentIds.js';
import { callLLM } from '../chat/chatService.js';
import { getModelVisibleSkills } from '../skills/discovery.js';
import {
  addBotMemory,
  BOT_PLUGIN_CATALOG,
  deleteBotMemory,
  loadBotMemories,
  type BotMemoryCategory,
} from '../agents/botMemory.js';

export const X_AGENTS_CONFIG_KEY = 'x_agents';
export const X_AGENT_TEAMS_CONFIG_KEY = 'x_agent_teams';

export async function loadAgentsFromDb(db: AppDatabase | undefined, uid: string): Promise<AgentDefinition[]> {
  if (!db) return [];
  const raw = await db.getConfig(uid, X_AGENTS_CONFIG_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as unknown[];
    return Array.isArray(arr)
      ? arr.filter((x): x is AgentDefinition => {
          if (!x || typeof x !== 'object') return false;
          const a = x as Record<string, unknown>;
          return typeof a.id === 'string' && typeof a.name === 'string';
        })
      : [];
  } catch {
    return [];
  }
}

export async function saveAgentsToDb(db: AppDatabase | undefined, uid: string, list: AgentDefinition[]): Promise<void> {
  if (!db) return;
  await db.ensureUser(uid);
  await db.setConfig(uid, X_AGENTS_CONFIG_KEY, JSON.stringify(list));
}

export interface BotDraftResult {
  name: string;
  avatar: string;
  role: string;
  signature: string;
  systemPrompt: string;
  toolNames: string[];
  greeting: string;
  assistantNote: string;
  generatedBy: 'llm' | 'heuristic';
}

function buildHeuristicBotDraft(
  description: string,
  availableToolNames: string[],
  currentDraft?: Partial<BotDraftResult>,
): BotDraftResult {
  const clean = description.trim();
  const pickTools = (patterns: RegExp[]) =>
    availableToolNames.filter((t) => patterns.some((p) => p.test(t))).slice(0, 8);

  let avatar = currentDraft?.avatar || '🤖';
  let role = currentDraft?.role || '专属好友助手';
  let name = currentDraft?.name || '';
  let tools: string[] = currentDraft?.toolNames ?? [];

  if (/代码|编程|开发|pr|review|前端|后端|debug|bug/i.test(clean)) {
    avatar = '🧑‍💻';
    role = '代码审查与研发专家';
    if (!name) name = '代码老炮';
    tools = pickTools([/^file\./, /^shell\./, /^web\.search/]);
  } else if (/英语|口语|翻译|外语|english/i.test(clean)) {
    avatar = '🇬🇧';
    role = '英语口语陪练';
    if (!name) name = 'Emma 陪练';
    tools = [];
  } else if (/调研|搜索|新闻|资讯|研报|行业|分析/i.test(clean)) {
    avatar = '🕵️';
    role = '信息调研与分析员';
    if (!name) name = '情报侦探';
    tools = pickTools([/^web\./, /^http\./, /^file\./]);
  } else if (/写作|文案|公众号|小红书|文章|润色/i.test(clean)) {
    avatar = '✍️';
    role = '内容创作与润色顾问';
    if (!name) name = '灵感写手';
    tools = pickTools([/^web\.search/, /^file\./]);
  } else if (/心理|倾听|陪伴|聊天|情绪|树洞/i.test(clean)) {
    avatar = '🌿';
    role = '温暖倾听伙伴';
    if (!name) name = '晴空树洞';
    tools = [];
  } else if (/运维|服务器|节点|监控|部署/i.test(clean)) {
    avatar = '🛠️';
    role = '运维与节点管家';
    if (!name) name = '运维铁人';
    tools = pickTools([/^node\./, /^shell\./, /^file\./]);
  } else {
    if (!name) {
      const short = clean.replace(/^(帮我|请)?(创建|新建|做|建)?(一个|个)?/, '').slice(0, 10).trim();
      name = short || '我的新好友';
    }
    tools = pickTools([/^web\.search/, /^file\./]);
  }

  const signature =
    currentDraft?.signature ||
    `专注于「${role}」，随时在线等你来聊。`;
  const systemPrompt =
    currentDraft?.systemPrompt
      ? `${currentDraft.systemPrompt}\n\n补充要求：${clean}`
      : `你是「${name}」，定位是用户的「${role}」。\n用户对你的期待：${clean}\n\n交流风格：\n- 像一位靠谱、有温度的 QQ 好友一样自然交流，避免机械官腔；\n- 回答直接给重点和可执行建议，必要时主动追问关键信息。`;
  const greeting =
    currentDraft?.greeting ||
    `嗨！我是${name}（${role}），很高兴加上好友～有什么需要我帮忙的直接发我就行！`;

  return {
    name,
    avatar,
    role,
    signature,
    systemPrompt,
    toolNames: tools,
    greeting,
    assistantNote: currentDraft
      ? '已按你的补充要求更新了好友设定，你可以继续微调或直接加为好友。'
      : '已根据你的描述生成了好友设定，满意的话点「加为好友并开聊」即可，也可以继续告诉我哪里需要调整。',
    generatedBy: 'heuristic',
  };
}

function extractJsonObject(raw: string): Record<string, unknown> | null {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : trimmed;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function createAgentsRouter(
  orchestrator: AgentOrchestrator,
  db?: AppDatabase,
  getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>,
): Router {
  const router = Router();

  // ── X 智能体管理（与 x.create_agent / x.list_agents 等工具共用 user_config.x_agents）────

  router.get('/agents', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const list = await loadAgentsFromDb(db, userId);
      res.json({ agents: list });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '读取失败' });
    }
  });

  router.post('/agents', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const body = req.body as {
        name?: string;
        system_prompt?: string;
        tool_names?: string[];
        role?: string;
        goal_template?: string;
        output_description?: string;
        llm_provider_id?: string;
        llm_model_id?: string;
        avatar?: string;
        signature?: string;
        greeting?: string;
        memory_enabled?: boolean;
        skill_ids?: string[];
        plugin_ids?: string[];
        mcp_server_ids?: string[];
        proactive_enabled?: boolean;
      };
      const name = String(body?.name ?? '').trim();
      const systemPrompt = String(body?.system_prompt ?? '').trim();
      if (!name || !systemPrompt) {
        return res.status(400).json({ error: 'name 与 system_prompt 必填' });
      }
      const toolNames = Array.isArray(body?.tool_names) ? body.tool_names.map((t) => String(t).trim()).filter(Boolean) : [];
      const role = body?.role != null ? String(body.role).trim() || undefined : undefined;
      const goalTemplate = body?.goal_template != null ? String(body.goal_template).trim() || undefined : undefined;
      const outputDescription = body?.output_description != null ? String(body.output_description).trim() || undefined : undefined;
      const llmProviderId = body?.llm_provider_id != null ? String(body.llm_provider_id).trim() || undefined : undefined;
      const llmModelId = body?.llm_model_id != null ? String(body.llm_model_id).trim() || undefined : undefined;
      const avatar = body?.avatar != null ? String(body.avatar).trim().slice(0, 8) || undefined : undefined;
      const signature = body?.signature != null ? String(body.signature).trim().slice(0, 120) || undefined : undefined;
      const greeting = body?.greeting != null ? String(body.greeting).trim().slice(0, 400) || undefined : undefined;
      const memoryEnabled = typeof body?.memory_enabled === 'boolean' ? body.memory_enabled : true;
      const skillIds = Array.isArray(body?.skill_ids) ? body.skill_ids.map((s) => String(s).trim()).filter(Boolean) : undefined;
      const pluginIds = Array.isArray(body?.plugin_ids) ? body.plugin_ids.map((s) => String(s).trim()).filter(Boolean) : undefined;
      const mcpServerIds = Array.isArray(body?.mcp_server_ids) ? body.mcp_server_ids.map((s) => String(s).trim()).filter(Boolean) : undefined;
      const proactiveEnabled = typeof body?.proactive_enabled === 'boolean' ? body.proactive_enabled : false;
      const list = await loadAgentsFromDb(db, userId);
      const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const now = Date.now();
      const agent: AgentDefinition = {
        id,
        name,
        systemPrompt,
        toolNames,
        role,
        goalTemplate,
        outputDescription,
        llmProviderId,
        llmModelId,
        avatar,
        signature,
        greeting,
        memoryEnabled,
        skillIds,
        pluginIds,
        mcpServerIds,
        proactiveEnabled,
        createdAt: now,
        updatedAt: now,
      };
      list.push(agent);
      await saveAgentsToDb(db, userId, list);
      res.status(201).json({ agent, message: `已创建智能体「${name}」` });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '创建失败' });
    }
  });

  /** AI 对话式生成/修改 Bot 好友草稿：用户只需用自然语言描述，AI 自动填充全部字段 */
  router.post('/agents/generate-draft', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const body = req.body as {
        description?: string;
        currentDraft?: Partial<BotDraftResult>;
      };
      const description = String(body?.description ?? '').trim();
      if (!description) {
        return res.status(400).json({ error: '请描述你想创建的 Bot 好友' });
      }

      const allTools = orchestrator.getTools(userId).map((t) => ({
        name: t.name,
        description: t.description?.slice(0, 80) ?? '',
      }));
      const validToolSet = new Set(allTools.map((t) => t.name));
      const fallback = buildHeuristicBotDraft(description, Array.from(validToolSet), body?.currentDraft);

      if (!getLLMConfig) {
        return res.json({ draft: fallback });
      }

      const llm = await getLLMConfig(userId);
      if (!llm?.providerId || !llm?.modelId) {
        return res.json({ draft: fallback });
      }

      const toolSample = allTools
        .slice(0, 40)
        .map((t) => `${t.name}: ${t.description}`)
        .join('\n');

      const systemPrompt = `你是一个虚拟桌面 IM（类似 QQ）的「AI 好友创建向导」。
用户会用自然语言描述想要创建的 Bot 好友，或者要求修改现有草稿。
你必须严格只返回一个 JSON 对象（不要任何额外解释），包含以下字段：
{
  "name": "简短自然有记忆点的好友昵称（2~12字）",
  "avatar": "1个最贴合人设的 Emoji",
  "role": "角色定位（4~16字）",
  "signature": "一句 QQ 风格个性签名（8~32字）",
  "systemPrompt": "完整、清晰、可直接驱动该 Bot 的中文系统提示词（包含人设、说话风格、工作方式、边界）",
  "toolNames": ["从下方可用工具中挑选最相关的 0~6 个工具名，纯聊天/陪练类可留空数组"],
  "greeting": "成为好友后，这个 Bot 主动发给用户的第一句开场白（自然亲切，20~60字）",
  "assistantNote": "一句简短说明告诉用户你做了什么设定或修改（15~45字）"
}

当前系统可用工具清单（只能从这里选，不要编造）：
${toolSample}`;

      const userPrompt = body?.currentDraft
        ? `当前草稿：\n${JSON.stringify(body.currentDraft, null, 2)}\n\n用户的新修改要求：${description}`
        : `用户想创建的 Bot 好友描述：${description}`;

      try {
        const raw = await callLLM({
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt },
          ],
          providerId: llm.providerId,
          modelId: llm.modelId,
          baseUrl: llm.baseUrl,
          apiKey: llm.apiKey,
        });
        const parsed = extractJsonObject(raw ?? '');
        if (!parsed) {
          return res.json({ draft: fallback });
        }
        const toolNames = Array.isArray(parsed.toolNames)
          ? parsed.toolNames
              .filter((t): t is string => typeof t === 'string' && validToolSet.has(t.trim()))
              .slice(0, 8)
          : fallback.toolNames;

        const draft: BotDraftResult = {
          name: typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 24) : fallback.name,
          avatar: typeof parsed.avatar === 'string' && parsed.avatar.trim() ? parsed.avatar.trim().slice(0, 8) : fallback.avatar,
          role: typeof parsed.role === 'string' && parsed.role.trim() ? parsed.role.trim().slice(0, 40) : fallback.role,
          signature: typeof parsed.signature === 'string' && parsed.signature.trim() ? parsed.signature.trim().slice(0, 100) : fallback.signature,
          systemPrompt: typeof parsed.systemPrompt === 'string' && parsed.systemPrompt.trim() ? parsed.systemPrompt.trim() : fallback.systemPrompt,
          toolNames,
          greeting: typeof parsed.greeting === 'string' && parsed.greeting.trim() ? parsed.greeting.trim().slice(0, 300) : fallback.greeting,
          assistantNote: typeof parsed.assistantNote === 'string' && parsed.assistantNote.trim() ? parsed.assistantNote.trim().slice(0, 120) : fallback.assistantNote,
          generatedBy: 'llm',
        };
        return res.json({ draft });
      } catch {
        return res.json({ draft: fallback });
      }
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '生成好友设定失败' });
    }
  });

  /** 获取或创建某个 Bot 好友绑定的持久化聊天会话（首次打开自动写入好友开场白） */
  router.post('/agents/:id/session', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      if (!db) return res.status(503).json({ error: '数据库未就绪' });
      const botId = String(req.params?.id ?? '').trim();
      if (!botId) return res.status(400).json({ error: 'botId 必填' });

      const configKey = `im_bot_session_${botId}`;
      const existingSessionId = await db.getConfig(userId, configKey);
      if (existingSessionId) {
        const existing = await db.getSession(existingSessionId);
        if (existing && existing.user_id === userId && !existing.is_archived) {
          return res.json({ sessionId: existing.id, created: false });
        }
      }

      let title = 'Bot 好友对话';
      let greeting: string | undefined;
      let scene: string = 'normal_chat';
      if (botId === 'builtin-x') {
        title = 'X 主脑 · 好友对话';
        scene = 'x_direct';
        greeting = '你好，我是 X 主脑。可以直接让我操作电脑、编排任务或调度节点。';
      } else if (botId === 'builtin-personal') {
        title = '个人助理 · 主动消息';
        greeting = '嗨，我是你的个人助理！平时聊到的待办我会帮你记着跟进，早晚也会给你发简报。';
      } else {
        const list = await loadAgentsFromDb(db, userId);
        const bot = list.find((a) => a.id === botId);
        if (!bot) return res.status(404).json({ error: '未找到该 Bot 好友' });
        title = `${bot.avatar ? `${bot.avatar} ` : ''}${bot.name}`;
        greeting = bot.greeting || `嗨！我是${bot.name}${bot.role ? `（${bot.role}）` : ''}，很高兴成为你的好友～`;
      }

      const session = await db.createSession(userId, title, scene);
      await db.setConfig(userId, configKey, session.id);
      if (greeting) {
        await db.addMessage(session.id, 'assistant', greeting);
      }
      return res.status(201).json({ sessionId: session.id, created: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '获取好友会话失败' });
    }
  });

  router.put('/agents/:id', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const body = req.body as {
        name?: string;
        system_prompt?: string;
        tool_names?: string[];
        role?: string;
        goal_template?: string;
        output_description?: string;
        llm_provider_id?: string;
        llm_model_id?: string;
        avatar?: string;
        signature?: string;
        greeting?: string;
        memory_enabled?: boolean;
        skill_ids?: string[];
        plugin_ids?: string[];
        mcp_server_ids?: string[];
        proactive_enabled?: boolean;
      };
      const list = await loadAgentsFromDb(db, userId);
      const idx = list.findIndex((a) => a.id === id);
      if (idx < 0) return res.status(404).json({ error: '未找到该智能体' });
      const cur = list[idx]!;
      if (body?.name != null) cur.name = String(body.name).trim() || cur.name;
      if (body?.system_prompt != null) cur.systemPrompt = String(body.system_prompt).trim() || cur.systemPrompt;
      if (body?.tool_names !== undefined) {
        cur.toolNames = Array.isArray(body.tool_names) ? body.tool_names.map((t) => String(t).trim()).filter(Boolean) : cur.toolNames;
      }
      if (body?.role != null) cur.role = String(body.role).trim() || undefined;
      if (body?.goal_template != null) cur.goalTemplate = String(body.goal_template).trim() || undefined;
      if (body?.output_description != null) cur.outputDescription = String(body.output_description).trim() || undefined;
      if (body?.llm_provider_id !== undefined) cur.llmProviderId = String(body.llm_provider_id).trim() || undefined;
      if (body?.llm_model_id !== undefined) cur.llmModelId = String(body.llm_model_id).trim() || undefined;
      if (body?.avatar !== undefined) cur.avatar = String(body.avatar).trim().slice(0, 8) || undefined;
      if (body?.signature !== undefined) cur.signature = String(body.signature).trim().slice(0, 120) || undefined;
      if (body?.greeting !== undefined) cur.greeting = String(body.greeting).trim().slice(0, 400) || undefined;
      if (typeof body?.memory_enabled === 'boolean') cur.memoryEnabled = body.memory_enabled;
      if (body?.skill_ids !== undefined) {
        cur.skillIds = Array.isArray(body.skill_ids) ? body.skill_ids.map((s) => String(s).trim()).filter(Boolean) : [];
      }
      if (body?.plugin_ids !== undefined) {
        cur.pluginIds = Array.isArray(body.plugin_ids) ? body.plugin_ids.map((s) => String(s).trim()).filter(Boolean) : [];
      }
      if (body?.mcp_server_ids !== undefined) {
        cur.mcpServerIds = Array.isArray(body.mcp_server_ids) ? body.mcp_server_ids.map((s) => String(s).trim()).filter(Boolean) : [];
      }
      if (typeof body?.proactive_enabled === 'boolean') cur.proactiveEnabled = body.proactive_enabled;
      cur.updatedAt = Date.now();
      await saveAgentsToDb(db, userId, list);
      res.json({ agent: cur, message: '已更新智能体' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '更新失败' });
    }
  });

  /** 获取指定 Bot 的完整 Personal Agent 能力档案（独立记忆 + 可用技能 + 能力插件 + MCP 服务器） */
  router.get('/agents/:id/capabilities', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      const list = await loadAgentsFromDb(db, userId);
      const agent = list.find((a) => a.id === id);
      if (!agent) return res.status(404).json({ error: '未找到该智能体' });

      const memories = await loadBotMemories(db, userId, id);
      const availableSkills = getModelVisibleSkills(userId).map((s) => ({
        id: s.id,
        name: s.name,
        description: s.description ?? '',
      }));

      // 解析用户已配置的 MCP 服务器
      let availableMcpServers: Array<{ id: string; name: string; enabled: boolean }> = [];
      if (db) {
        const rawMcp = await db.getConfig(userId, 'mcp_config');
        if (rawMcp) {
          try {
            const parsed = JSON.parse(rawMcp) as { servers?: Array<{ id?: string; name?: string; enabled?: boolean }> };
            const servers = Array.isArray(parsed?.servers) ? parsed.servers : Array.isArray(parsed) ? (parsed as Array<{ id?: string; name?: string; enabled?: boolean }>) : [];
            availableMcpServers = servers
              .filter((s) => typeof s?.id === 'string' && s.id.trim())
              .map((s) => ({
                id: s.id!.trim(),
                name: (s.name || s.id!).trim(),
                enabled: s.enabled !== false,
              }));
          } catch {
            // ignore
          }
        }
      }

      return res.json({
        agent,
        memories,
        availableSkills,
        availablePlugins: BOT_PLUGIN_CATALOG.map((p) => ({
          id: p.id,
          name: p.name,
          description: p.description,
        })),
        availableMcpServers,
      });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '获取能力档案失败' });
    }
  });

  /** 给指定 Bot 手动添加一条专属长期记忆 */
  router.post('/agents/:id/memories', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      const content = typeof req.body?.content === 'string' ? req.body.content.trim() : '';
      if (!content) return res.status(400).json({ error: '记忆内容不能为空' });
      const rawCat = req.body?.category;
      const category: BotMemoryCategory =
        rawCat === 'preference' || rawCat === 'decision' || rawCat === 'note' ? rawCat : 'fact';
      const entry = await addBotMemory(db, userId, id, content, category);
      return res.status(201).json({ memory: entry });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '添加记忆失败' });
    }
  });

  /** 删除指定 Bot 的一条专属长期记忆 */
  router.delete('/agents/:id/memories/:memId', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const ok = await deleteBotMemory(db, userId, String(req.params?.id ?? ''), String(req.params?.memId ?? ''));
      if (!ok) return res.status(404).json({ error: '记忆条目不存在' });
      return res.json({ ok: true });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '删除记忆失败' });
    }
  });

  router.delete('/agents/:id', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const list = await loadAgentsFromDb(db, userId);
      const next = list.filter((a) => a.id !== id);
      if (next.length === list.length) return res.status(404).json({ error: '未找到该智能体' });
      await saveAgentsToDb(db, userId, next);
      res.json({ message: '已删除智能体' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '删除失败' });
    }
  });

  async function loadTeamsFromDb(uid: string): Promise<AgentTeam[]> {
    if (!db) return [];
    const raw = await db.getConfig(uid, X_AGENT_TEAMS_CONFIG_KEY);
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw) as unknown[];
      return Array.isArray(arr)
        ? arr.filter((x): x is AgentTeam => {
            if (!x || typeof x !== 'object') return false;
            const t = x as Record<string, unknown>;
            return typeof t.id === 'string' && typeof t.name === 'string' && Array.isArray(t.agentIds);
          })
        : [];
    } catch {
      return [];
    }
  }
  async function saveTeamsToDb(uid: string, list: AgentTeam[]): Promise<void> {
    if (!db) return;
    await db.ensureUser(uid);
    await db.setConfig(uid, X_AGENT_TEAMS_CONFIG_KEY, JSON.stringify(list));
  }

  router.get('/teams', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      res.json({ teams: await loadTeamsFromDb(userId) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '读取失败' });
    }
  });

  router.post('/teams', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const body = req.body as { name?: string; agent_ids?: string[] };
      const name = String(body?.name ?? '').trim();
      if (!name) return res.status(400).json({ error: 'name 必填' });
      const agentIds = parseAgentIds(body?.agent_ids);
      if (agentIds.length === 0) return res.status(400).json({ error: 'agent_ids 至少包含一个智能体 id' });
      const list = await loadTeamsFromDb(userId);
      const id = `team-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const now = Date.now();
      const team: AgentTeam = { id, name, agentIds, createdAt: now, updatedAt: now };
      list.push(team);
      await saveTeamsToDb(userId, list);
      res.status(201).json({ team, message: `已创建团队「${name}」` });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '创建失败' });
    }
  });

  router.put('/teams/:id', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const body = req.body as { name?: string; agent_ids?: string[] };
      const list = await loadTeamsFromDb(userId);
      const idx = list.findIndex((t) => t.id === id);
      if (idx < 0) return res.status(404).json({ error: '未找到该团队' });
      const cur = list[idx]!;
      if (body?.name != null) cur.name = String(body.name).trim() || cur.name;
      if (body?.agent_ids !== undefined) {
        cur.agentIds = parseAgentIds(body.agent_ids).length > 0 ? parseAgentIds(body.agent_ids) : cur.agentIds;
      }
      cur.updatedAt = Date.now();
      await saveTeamsToDb(userId, list);
      res.json({ team: cur, message: '已更新团队' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '更新失败' });
    }
  });

  router.delete('/teams/:id', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const list = await loadTeamsFromDb(userId);
      const next = list.filter((t) => t.id !== id);
      if (next.length === list.length) return res.status(404).json({ error: '未找到该团队' });
      await saveTeamsToDb(userId, next);
      res.json({ message: '已删除团队' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '删除失败' });
    }
  });

  const X_AGENT_GROUPS_CONFIG_KEY = 'x_agent_groups';
  async function loadGroupsFromDb(uid: string): Promise<AgentGroup[]> {
    if (!db) return [];
    const raw = await db.getConfig(uid, X_AGENT_GROUPS_CONFIG_KEY);
    if (!raw) return [];
    try {
      const arr = JSON.parse(raw) as unknown[];
      return Array.isArray(arr)
        ? arr.filter((x): x is AgentGroup => {
            if (!x || typeof x !== 'object') return false;
            const g = x as Record<string, unknown>;
            return typeof g.id === 'string' && typeof g.name === 'string' && Array.isArray(g.agentIds);
          })
        : [];
    } catch {
      return [];
    }
  }
  async function saveGroupsToDb(uid: string, list: AgentGroup[]): Promise<void> {
    if (!db) return;
    await db.ensureUser(uid);
    await db.setConfig(uid, X_AGENT_GROUPS_CONFIG_KEY, JSON.stringify(list));
  }

  router.get('/groups', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      res.json({ groups: await loadGroupsFromDb(userId) });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '读取失败' });
    }
  });

  router.post('/groups', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const body = req.body as { name?: string; agent_ids?: string[] };
      const name = String(body?.name ?? '').trim();
      if (!name) return res.status(400).json({ error: 'name 必填' });
      const agentIds = parseAgentIds(body?.agent_ids);
      const list = await loadGroupsFromDb(userId);
      const id = `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const now = Date.now();
      const group: AgentGroup = { id, name, agentIds, createdAt: now, updatedAt: now };
      list.push(group);
      await saveGroupsToDb(userId, list);
      res.status(201).json({ group, message: `已创建群组「${name}」` });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '创建失败' });
    }
  });

  router.put('/groups/:id', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const body = req.body as { name?: string; agent_ids?: string[] };
      const list = await loadGroupsFromDb(userId);
      const idx = list.findIndex((g) => g.id === id);
      if (idx < 0) return res.status(404).json({ error: '未找到该群组' });
      const cur = list[idx]!;
      if (body?.name != null) cur.name = String(body.name).trim() || cur.name;
      if (body?.agent_ids !== undefined) {
        cur.agentIds = parseAgentIds(body.agent_ids).length > 0 ? parseAgentIds(body.agent_ids) : cur.agentIds;
      }
      cur.updatedAt = Date.now();
      await saveGroupsToDb(userId, list);
      res.json({ group: cur, message: '已更新群组' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '更新失败' });
    }
  });

  router.delete('/groups/:id', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') {
        return res.status(401).json({ error: '需要已登录用户' });
      }
      const id = String(req.params?.id ?? '').trim();
      if (!id) return res.status(400).json({ error: 'id 必填' });
      const list = await loadGroupsFromDb(userId);
      const next = list.filter((g) => g.id !== id);
      if (next.length === list.length) return res.status(404).json({ error: '未找到该群组' });
      await saveGroupsToDb(userId, next);
      res.json({ message: '已删除群组' });
    } catch (err: any) {
      res.status(500).json({ error: err?.message ?? '删除失败' });
    }
  });

  return router;
}
