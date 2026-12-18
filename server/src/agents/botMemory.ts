/**
 * 每个 Bot 好友的独立记忆存储（Personal Agent Memory）。
 * 使用 user_config 持久化（bot_memory_<agentId>），兼容 SQLite 与 MySQL。
 */

import { v4 as uuid } from 'uuid';
import type { AppDatabase } from '../db/database.js';

export type BotMemoryCategory = 'fact' | 'preference' | 'decision' | 'note';

export interface BotMemoryEntry {
  id: string;
  content: string;
  category: BotMemoryCategory;
  createdAt: number;
}

const MAX_BOT_MEMORIES = 100;

function memoryKey(agentId: string): string {
  return `bot_memory_${agentId}`;
}

export async function loadBotMemories(
  db: AppDatabase | undefined,
  userId: string,
  agentId: string,
): Promise<BotMemoryEntry[]> {
  if (!db || !userId || userId === 'anonymous' || !agentId) return [];
  const raw = await db.getConfig(userId, memoryKey(agentId));
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw) as BotMemoryEntry[];
    return Array.isArray(arr)
      ? arr.filter((m) => m && typeof m.id === 'string' && typeof m.content === 'string')
      : [];
  } catch {
    return [];
  }
}

export async function addBotMemory(
  db: AppDatabase | undefined,
  userId: string,
  agentId: string,
  content: string,
  category: BotMemoryCategory = 'fact',
): Promise<BotMemoryEntry | null> {
  const clean = content.trim().slice(0, 500);
  if (!db || !userId || userId === 'anonymous' || !agentId || !clean) return null;
  const list = await loadBotMemories(db, userId, agentId);
  if (list.some((m) => m.content.toLowerCase() === clean.toLowerCase())) {
    return list.find((m) => m.content.toLowerCase() === clean.toLowerCase()) ?? null;
  }
  const entry: BotMemoryEntry = {
    id: `bmem-${uuid().slice(0, 10)}`,
    content: clean,
    category,
    createdAt: Date.now(),
  };
  list.push(entry);
  await db.setConfig(userId, memoryKey(agentId), JSON.stringify(list.slice(-MAX_BOT_MEMORIES)));
  return entry;
}

export async function deleteBotMemory(
  db: AppDatabase | undefined,
  userId: string,
  agentId: string,
  memoryId: string,
): Promise<boolean> {
  if (!db || !userId || userId === 'anonymous' || !agentId) return false;
  const list = await loadBotMemories(db, userId, agentId);
  const next = list.filter((m) => m.id !== memoryId);
  if (next.length === list.length) return false;
  await db.setConfig(userId, memoryKey(agentId), JSON.stringify(next));
  return true;
}

const MAX_PROMPT_MEMORIES = 10;
const MAX_PROMPT_MEMORY_CHARS = 600;

export function formatBotMemoryPrompt(entries: BotMemoryEntry[]): string {
  if (!entries.length) return '';
  const recent = entries.slice(-MAX_PROMPT_MEMORIES);
  const lines: string[] = [];
  let total = 0;
  for (const m of recent) {
    const line = `- ${m.content.slice(0, 80)}`;
    if (total + line.length > MAX_PROMPT_MEMORY_CHARS) break;
    lines.push(line);
    total += line.length;
  }
  return lines.length > 0 ? `## 专属记忆\n${lines.join('\n')}` : '';
}

/**
 * 轻量自动记忆捕获：当用户明确表达偏好、要求记住某事或做出约定，自动沉淀进该 Bot 的专属记忆。
 */
export async function captureBotMemoryFromMessage(
  db: AppDatabase | undefined,
  userId: string,
  agentId: string,
  userMessage: string,
): Promise<BotMemoryEntry | null> {
  const text = userMessage.trim();
  if (!text || text.length < 4 || text.length > 600) return null;

  const patterns: Array<{ regex: RegExp; category: BotMemoryCategory }> = [
    { regex: /(?:请记住|记住|帮我记一下|以后都|以后请|不要忘了)[：:，,\s]*(.{4,160})/i, category: 'preference' },
    { regex: /(?:我喜欢|我偏好|我习惯|我不喜欢|我讨厌)(.{3,120})/i, category: 'preference' },
    { regex: /(?:我是|我在做|我的项目是|我负责)(.{3,120})/i, category: 'fact' },
    { regex: /(?:remember that|keep in mind|my preference is)\s+(.{4,160})/i, category: 'preference' },
  ];

  for (const { regex, category } of patterns) {
    const match = regex.exec(text);
    if (match?.[0]) {
      return addBotMemory(db, userId, agentId, match[0].trim().slice(0, 180), category);
    }
  }
  return null;
}

/** 能力插件分组定义（供 Bot 绑定与工具解析） */
export interface BotPluginCatalogItem {
  id: string;
  name: string;
  description: string;
  toolPrefixes: string[];
}

export const BOT_PLUGIN_CATALOG: BotPluginCatalogItem[] = [
  { id: 'web', name: '联网搜索与网页', description: '联网检索、抓取网页、HTTP 请求', toolPrefixes: ['web.', 'http.', 'browser.'] },
  { id: 'file', name: '文件与文档', description: '读写沙箱文件、搜索与整理文档', toolPrefixes: ['file.', 'fs.', 'office.', 'pageindex.'] },
  { id: 'shell', name: '终端与代码执行', description: '执行命令、运行脚本与代码', toolPrefixes: ['shell.', 'code.', 'codemode.'] },
  { id: 'memory', name: '长期记忆', description: '检索和记录长期记忆与主题笔记', toolPrefixes: ['memory.'] },
  { id: 'email', name: '邮件收发', description: '读取与发送电子邮件', toolPrefixes: ['email.', 'x.send_email', 'x.check_email'] },
  { id: 'scheduler', name: '定时与提醒', description: '创建定时任务和到点提醒', toolPrefixes: ['x.schedule_', 'reminder.'] },
  { id: 'nodes', name: '节点服务器', description: '查看和向远程节点派发任务', toolPrefixes: ['node.'] },
];

/** 未显式绑定插件/工具时的默认极简工具集（其余能力走按需搜索加载，避免塞入几十个工具和全部 MCP） */
const DEFAULT_SLIM_BOT_TOOLS = [
  'capability.search',
  'capability.load',
  'web.search',
  'web_search',
  'memory.search',
  'memory.add',
];

const MAX_BOT_TOOLS_IN_CONTEXT = 16;

export function resolveBotAllowedTools(
  allToolNames: string[],
  agent: {
    toolNames?: string[];
    pluginIds?: string[];
    mcpServerIds?: string[];
    memoryEnabled?: boolean;
  },
): string[] | undefined {
  const validSet = new Set(allToolNames);
  const hasExplicitTools = Array.isArray(agent.toolNames) && agent.toolNames.length > 0;
  const hasPlugins = Array.isArray(agent.pluginIds) && agent.pluginIds.length > 0;
  const hasMcp = Array.isArray(agent.mcpServerIds) && agent.mcpServerIds.length > 0;

  // 默认极简模式：不把全部系统工具和未绑定的 MCP 塞进上下文，只给按需加载入口 + 基础搜索/记忆
  if (!hasExplicitTools && !hasPlugins && !hasMcp) {
    const slim = DEFAULT_SLIM_BOT_TOOLS.filter((name) => {
      if (agent.memoryEnabled === false && name.startsWith('memory.')) return false;
      return validSet.has(name);
    });
    return slim.length > 0 ? slim : [];
  }

  const allowed = new Set<string>();
  for (const t of agent.toolNames ?? []) {
    if (validSet.has(t)) allowed.add(t);
  }

  if (hasPlugins) {
    const selected = BOT_PLUGIN_CATALOG.filter((p) => agent.pluginIds!.includes(p.id));
    for (const toolName of allToolNames) {
      if (toolName.startsWith('mcp.')) continue; // MCP 仅由 mcpServerIds 显式放行
      if (selected.some((p) => p.toolPrefixes.some((prefix) => toolName.startsWith(prefix)))) {
        allowed.add(toolName);
      }
    }
  }

  if (hasMcp) {
    for (const serverId of agent.mcpServerIds!) {
      const prefix = `mcp.${serverId}.`;
      for (const toolName of allToolNames) {
        if (toolName.startsWith(prefix)) allowed.add(toolName);
      }
    }
  }

  if (agent.memoryEnabled !== false) {
    for (const memTool of ['memory.search', 'memory.add']) {
      if (validSet.has(memTool)) allowed.add(memTool);
    }
  }

  // 始终保留按需发现工具，并限制单轮注入上限，避免工具 schema 撑爆上下文
  for (const metaTool of ['capability.search', 'capability.load']) {
    if (validSet.has(metaTool)) allowed.add(metaTool);
  }

  return Array.from(allowed).slice(0, MAX_BOT_TOOLS_IN_CONTEXT);
}
