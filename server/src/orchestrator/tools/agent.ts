/**
 * Agent（智能体）管理工具：CRUD、团队（流水线）、群组（并行）。
 *
 * 从 ToolExecutor.ts 提取（lines 2864–3468 + helpers 434–537），
 * 减少主文件体积。
 */

import type { ToolDefinition } from '@x-computer/shared';
import type { AgentDefinition, AgentTeam, AgentGroup } from '@x-computer/shared';
import { parseAgentIds } from '../../utils/agentIds.js';
import { UncertainToolOutcomeError } from '../../tooling/UncertainToolOutcomeError.js';
import type {GroupRunProgressPayload} from '../ToolExecutor.js';

// ── Config keys ────────────────────────────────────────────────────────────────

const X_AGENTS_CONFIG_KEY = 'x_agents';
const X_AGENT_TEAMS_CONFIG_KEY = 'x_agent_teams';
const X_AGENT_GROUPS_CONFIG_KEY = 'x_agent_groups';
export interface ExpertDispatchRequest {
  action:'dispatch'|'status'|'team'|'group'; userId:string; parentRunId:string; toolCallId:string;
  agentId?:string; teamId?:string; groupId?:string; goal?:string; runId?:string; signal?:AbortSignal;
  inputFiles?:string[];followUp?:boolean;waitForResult?:boolean;onProgress?:(data:GroupRunProgressPayload)=>void;
}
export type ExpertDispatchRunner=(request:ExpertDispatchRequest)=>Promise<unknown>;

// ── Shared types ───────────────────────────────────────────────────────────────

export interface GroupRunRecord {
  id: string;
  groupId: string;
  groupName: string;
  goal: string;
  results: Array<{ agentId: string; agentName: string; content: string }>;
  cancelled?: boolean;
  createdAt: number;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

async function resolveGetConfig(
  getConfig: (userId: string, key: string) => string | undefined | Promise<string | undefined>,
  userId: string,
  key: string,
): Promise<string | undefined> {
  const raw = getConfig(userId, key);
  return raw instanceof Promise ? await raw : raw;
}

async function getConfigValue(
  getConfig: ((userId: string, key: string) => string | undefined | Promise<string | undefined>) | undefined,
  userId: string,
  key: string,
): Promise<string | undefined> {
  if (!getConfig) return undefined;
  const r = getConfig(userId, key);
  const resolved = r instanceof Promise ? await r : r;
  return resolved ?? undefined;
}

async function loadAgents(getConfig: (userId: string, key: string) => string | undefined | Promise<string | undefined>, userId: string): Promise<AgentDefinition[]> {
  const raw = await resolveGetConfig(getConfig, userId, X_AGENTS_CONFIG_KEY);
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

async function saveAgents(setConfig: (userId: string, key: string, value: string) => void | Promise<void>, userId: string, list: AgentDefinition[]): Promise<void> {
  try{await setConfig(userId, X_AGENTS_CONFIG_KEY, JSON.stringify(list));}
  catch{throw new UncertainToolOutcomeError('成员配置保存结果未知，请先查看成员列表，不要重复创建。');}
}

async function loadTeams(getConfig: (userId: string, key: string) => string | undefined | Promise<string | undefined>, userId: string): Promise<AgentTeam[]> {
  const raw = await resolveGetConfig(getConfig, userId, X_AGENT_TEAMS_CONFIG_KEY);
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

async function saveTeams(setConfig: (userId: string, key: string, value: string) => void | Promise<void>, userId: string, list: AgentTeam[]): Promise<void> {
  try{await setConfig(userId, X_AGENT_TEAMS_CONFIG_KEY, JSON.stringify(list));}
  catch{throw new UncertainToolOutcomeError('团队配置保存结果未知，请先查看团队列表，不要重复创建。');}
}

async function loadGroups(getConfig: (userId: string, key: string) => string | undefined | Promise<string | undefined>, userId: string): Promise<AgentGroup[]> {
  const raw = await resolveGetConfig(getConfig, userId, X_AGENT_GROUPS_CONFIG_KEY);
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

async function saveGroups(setConfig: (userId: string, key: string, value: string) => void | Promise<void>, userId: string, list: AgentGroup[]): Promise<void> {
  try{await setConfig(userId, X_AGENT_GROUPS_CONFIG_KEY, JSON.stringify(list));}
  catch{throw new UncertainToolOutcomeError('群组配置保存结果未知，请先查看群组列表，不要重复创建。');}
}

// ── Tool Definitions ────────────────────────────────────────────────────────

export const createAgentDef: ToolDefinition = {
  name: 'x.create_agent',
  displayName: '创建智能体',
  description: '创建一个由 X 管理的智能体。你是管理者，智能体是执行者。可指定：name（名称）、system_prompt（该智能体的系统提示词：角色、能力、约束）、tool_names（该智能体可用的工具名列表，如 file.read,file.write,shell.run；空数组表示使用全部工具）、可选 role（角色标签，如写手、审核、数据分析师，便于组队）、goal_template、output_description。可选 llm_provider_id、llm_model_id 指定该智能体执行时使用的大模型（由 llm.* 工具管理）；未指定则使用用户默认模型。可选 node 指定在哪台节点服务器上执行（节点名或标签，见 node.list），这样该智能体的任务就在那台机器上跑、能用它的网络和算力。创建后可用 x.run_agent 派发任务或加入团队。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'name', type: 'string', description: '智能体名称', required: true },
    { name: 'system_prompt', type: 'string', description: '该智能体的系统提示词（角色、能力、约束）', required: true },
    { name: 'tool_names', type: 'array', description: '该智能体可调用的工具名列表，如 ["file.read","file.write"]；空则用全部或按插件/默认极简集解析', required: false },
    { name: 'skill_ids', type: 'array', description: '可选：绑定的技能 ID/目录名列表（为空则继承全部可见技能）', required: false },
    { name: 'plugin_ids', type: 'array', description: '可选：绑定的能力插件组列表（如 web, file, shell, memory, email, scheduler, nodes）', required: false },
    { name: 'mcp_server_ids', type: 'array', description: '可选：绑定的 MCP 服务器 ID 列表', required: false },
    { name: 'avatar', type: 'string', description: '可选：头像 Emoji', required: false },
    { name: 'signature', type: 'string', description: '可选：一句简短个性签名', required: false },
    { name: 'greeting', type: 'string', description: '可选：首次对话开场白', required: false },
    { name: 'proactive_enabled', type: 'boolean', description: '可选：是否允许该 Bot 主动跟进', required: false },
    { name: 'memory_enabled', type: 'boolean', description: '可选：是否启用独立记忆（默认 true）', required: false },
    { name: 'role', type: 'string', description: '角色标签（如写手、审核、数据分析师），便于组队与派活', required: false },
    { name: 'goal_template', type: 'string', description: '目标描述模板或说明（派发时可作为 goal 填入）', required: false },
    { name: 'output_description', type: 'string', description: '期望输出内容说明', required: false },
    { name: 'llm_provider_id', type: 'string', description: '可选：该智能体使用的大模型提供商 ID（llm.list_providers 返回的 id）', required: false },
    { name: 'llm_model_id', type: 'string', description: '可选：该智能体使用的大模型 ID（llm.list_models 返回的 id）', required: false },
    { name: 'node', type: 'string', description: '可选：在哪台节点服务器上执行（节点 id、名称或标签）', required: false },
  ],
  requiredPermissions: [],
};

export const listAgentsDef: ToolDefinition = {
  name: 'x.list_agents',
  displayName: '列出智能体',
  description: '列出当前用户下由 X 创建的所有智能体（id、name、toolNames、goal_template、output_description）。派发任务前可先查看可用智能体。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [],
  requiredPermissions: [],
};

export const runAgentDef: ToolDefinition = {
  name: 'x.run_agent',
  displayName: '运行智能体',
  description: '等待式兼容入口，实际执行保存在可停止恢复的独立任务中；新交办可优先使用对应的 x.dispatch_* 后台入口。派发任务给已创建的智能体执行。你是管理者，智能体是执行者。传入 agent_id（x.list_agents 返回的 id）、goal（本次要完成的目标或用户消息）。智能体会用自己的提示词和工具完成任务并返回结果。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    {name:'input_files',type:'array',description:'可选：本轮附件、已读取文件或已交付成果；省略时带上本轮附件的完整工作副本。',required:false},
    { name: 'agent_id', type: 'string', description: '智能体 ID（从 x.list_agents 获取）', required: true },
    { name: 'goal', type: 'string', description: '本次要完成的目标或交给智能体的用户消息', required: true },
  ],
  requiredPermissions: [],
};

export const dispatchAgentDef:ToolDefinition={
  name:'x.dispatch_agent',displayName:'交给专家后台办理',domain:['chat','agent'],riskLevel:'low',requiredPermissions:[],
  description:'把任务交给已有专家后台执行，先保存独立工作记录，再返回运行编号。主对话可继续；这只是接单回执。用 x.get_agent_run 查看真实成果，完成后请用户在工作台验收；专家任务可在工作台单独停止和继续。',
  parameters:[{name:'follow_up',type:'boolean',description:'默认让主助手在完成后核对并继续原目标；用户只要求转交、不要求后续处理时设为 false。',required:false},{name:'input_files',type:'array',description:'可选：本轮附件或已读取、已交付文件的路径；省略时带上本轮附件。',required:false},{name:'agent_id',type:'string',description:'已有专家编号',required:true},{name:'goal',type:'string',description:'本次目标、输入和交付要求',required:true}],
};
export const getAgentRunDef:ToolDefinition={
  name:'x.get_agent_run',displayName:'查看专家进度和成果',domain:['chat','agent'],riskLevel:'low',requiredPermissions:[],
  description:'按后台交办返回的 run_id 查看专家的实际状态、验收状态和可打开成果；有修改版时自动跟进最新版本。未验收或已退回的作品不能当作通过验收。处理中时不要频繁轮询；用户可在工作台查看进度。',
  parameters:[{name:'run_id',type:'string',description:'后台专家运行编号',required:true}],
};
export const dispatchTeamDef:ToolDefinition={name:'x.dispatch_team',displayName:'交给团队后台接力',domain:['chat','agent'],riskLevel:'low',requiredPermissions:[],
  description:'把任务交给已有团队后台接力，每位成员有独立工作记录。上一位完成后才交给下一位；失败或停止后可从保存进度继续。返回接单回执，用 x.get_agent_run 查看最终成果。',
  parameters:[{name:'follow_up',type:'boolean',description:'默认让主助手在完成后核对并继续原目标；用户只要求转交、不要求后续处理时设为 false。',required:false},{name:'input_files',type:'array',description:'可选：本轮附件或已读取、已交付文件的路径；省略时带上本轮附件。',required:false},{name:'team_id',type:'string',description:'已有团队编号',required:true},{name:'goal',type:'string',description:'目标及成果要求',required:true}]};
export const dispatchGroupDef:ToolDefinition={name:'x.dispatch_group',displayName:'交给群组后台协作',domain:['chat','agent'],riskLevel:'low',requiredPermissions:[],
  description:'把同一目标交给已有群组，按并发上限分批独立执行，汇集真实结果。失败或停止后保留各成员进度，返回接单回执，用 x.get_agent_run 查看成果。',
  parameters:[{name:'follow_up',type:'boolean',description:'默认让主助手在完成后核对并继续原目标；用户只要求转交、不要求后续处理时设为 false。',required:false},{name:'input_files',type:'array',description:'可选：本轮附件或已读取、已交付文件的路径；省略时带上本轮附件。',required:false},{name:'group_id',type:'string',description:'已有群组编号',required:true},{name:'goal',type:'string',description:'目标及成果要求',required:true}]};

export const updateAgentDef: ToolDefinition = {
  name: 'x.update_agent',
  displayName: '更新智能体',
  description: '更新已创建的智能体。传入 agent_id 及要修改的字段（name、system_prompt、tool_names、role、goal_template、output_description、llm_provider_id、llm_model_id、node），未传的字段保持不变；node 传空字符串表示改回在 X 内执行。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'agent_id', type: 'string', description: '智能体 ID', required: true },
    { name: 'name', type: 'string', description: '新名称', required: false },
    { name: 'system_prompt', type: 'string', description: '新系统提示词', required: false },
    { name: 'tool_names', type: 'array', description: '新工具名列表', required: false },
    { name: 'skill_ids', type: 'array', description: '新绑定的技能 ID 列表', required: false },
    { name: 'plugin_ids', type: 'array', description: '新绑定的能力插件组列表', required: false },
    { name: 'mcp_server_ids', type: 'array', description: '新绑定的 MCP 服务器 ID 列表', required: false },
    { name: 'avatar', type: 'string', description: '新头像 Emoji', required: false },
    { name: 'signature', type: 'string', description: '新个性签名', required: false },
    { name: 'greeting', type: 'string', description: '新开场白', required: false },
    { name: 'proactive_enabled', type: 'boolean', description: '是否允许主动跟进', required: false },
    { name: 'memory_enabled', type: 'boolean', description: '是否启用独立记忆', required: false },
    { name: 'role', type: 'string', description: '角色标签（如写手、审核、数据分析师）', required: false },
    { name: 'goal_template', type: 'string', description: '新目标模板', required: false },
    { name: 'output_description', type: 'string', description: '新输出说明', required: false },
    { name: 'llm_provider_id', type: 'string', description: '可选：该智能体使用的大模型提供商 ID', required: false },
    { name: 'llm_model_id', type: 'string', description: '可选：该智能体使用的大模型 ID', required: false },
    { name: 'node', type: 'string', description: '可选：在哪台节点服务器上执行；空字符串取消', required: false },
  ],
  requiredPermissions: [],
};

export const removeAgentDef: ToolDefinition = {
  name: 'x.remove_agent',
  displayName: '删除智能体',
  description: '删除一个已创建的智能体。传入 agent_id（从 x.list_agents 获取）。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [{ name: 'agent_id', type: 'string', description: '要删除的智能体 ID', required: true }],
  requiredPermissions: [],
};

export const createTeamDef: ToolDefinition = {
  name: 'x.create_team',
  displayName: '创建团队',
  description: '创建一个智能体团队。团队由多个智能体按顺序组成流水线（如收集→撰写→审核）。传入 name（团队名称）、agent_ids（智能体 id 数组，顺序即执行顺序，从 x.list_agents 获取）。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'name', type: 'string', description: '团队名称', required: true },
    { name: 'agent_ids', type: 'array', description: '智能体 id 数组，顺序即执行顺序', required: true },
  ],
  requiredPermissions: [],
};

export const listTeamsDef: ToolDefinition = {
  name: 'x.list_teams',
  displayName: '列出团队',
  description: '列出当前用户下所有智能体团队（id、name、agentIds）。用于 run_team 前查看或组队规划。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [],
  requiredPermissions: [],
};

export const runTeamDef: ToolDefinition = {
  name: 'x.run_team',
  displayName: '运行团队',
  description: '等待式兼容入口，实际执行保存在可停止恢复的独立任务中；新交办可优先使用对应的 x.dispatch_* 后台入口。按团队顺序依次执行智能体（流水线）。传入 team_id（从 x.list_teams 获取）、goal（本次团队要完成的目标）。第一个智能体以 goal 执行；后续每个智能体会收到「上一环节输出」加本次 goal 作为目标，适合收集→撰写→审核等办公流程。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    {name:'input_files',type:'array',description:'可选：本轮附件、已读取文件或已交付成果；省略时带上本轮附件的完整工作副本。',required:false},
    { name: 'team_id', type: 'string', description: '团队 ID（从 x.list_teams 获取）', required: true },
    { name: 'goal', type: 'string', description: '本次团队要完成的目标', required: true },
  ],
  requiredPermissions: [],
};

export const updateTeamDef: ToolDefinition = {
  name: 'x.update_team',
  displayName: '更新团队',
  description: '更新团队。传入 team_id 及要修改的 name 或 agent_ids，未传的保持不变。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'team_id', type: 'string', description: '团队 ID', required: true },
    { name: 'name', type: 'string', description: '新名称', required: false },
    { name: 'agent_ids', type: 'array', description: '新的智能体 id 顺序', required: false },
  ],
  requiredPermissions: [],
};

export const removeTeamDef: ToolDefinition = {
  name: 'x.remove_team',
  displayName: '删除团队',
  description: '删除一个智能体团队。传入 team_id（从 x.list_teams 获取）。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [{ name: 'team_id', type: 'string', description: '要删除的团队 ID', required: true }],
  requiredPermissions: [],
};

export const createGroupDef: ToolDefinition = {
  name: 'x.create_group',
  displayName: '创建群组',
  description: '创建一个智能体群组（类似群聊）。可指定 name；可选 agent_ids 直接加入成员，也可先建空群再用 x.add_agents_to_group 加人。用于把多个智能体放进一个群，再通过 x.run_group 派发任务并收集各人结果。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'name', type: 'string', description: '群组名称', required: true },
    { name: 'agent_ids', type: 'array', description: '可选，初始成员智能体 id 列表', required: false },
  ],
  requiredPermissions: [],
};

export const listGroupsDef: ToolDefinition = {
  name: 'x.list_groups',
  displayName: '列出群组',
  description: '列出当前用户下所有智能体群组（id、name、agentIds）。用于 run_group 或管理成员前查看。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [],
  requiredPermissions: [],
};

export const addAgentsToGroupDef: ToolDefinition = {
  name: 'x.add_agents_to_group',
  displayName: '添加成员到群组',
  description: '把已有智能体加入群组。传入 group_id（从 x.list_groups 获取）、agent_ids（要加入的智能体 id 列表）。可多次调用以陆续加人。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'group_id', type: 'string', description: '群组 ID', required: true },
    { name: 'agent_ids', type: 'array', description: '要加入的智能体 id 列表', required: true },
  ],
  requiredPermissions: [],
};

export const removeAgentsFromGroupDef: ToolDefinition = {
  name: 'x.remove_agents_from_group',
  displayName: '从群组移除成员',
  description: '从群组中移除部分智能体。传入 group_id、agent_ids（要移除的智能体 id 列表）。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'group_id', type: 'string', description: '群组 ID', required: true },
    { name: 'agent_ids', type: 'array', description: '要移除的智能体 id 列表', required: true },
  ],
  requiredPermissions: [],
};

export const runGroupDef: ToolDefinition = {
  name: 'x.run_group',
  displayName: '运行群组',
  description: '等待式兼容入口，实际执行保存在可停止恢复的独立任务中；新交办可优先使用对应的 x.dispatch_* 后台入口。向群组派发任务并收集结果。传入 group_id、goal（本次要大家完成的目标或话题）。群内每个智能体会用同一 goal 执行一轮，你作为主脑会收到所有人的输出列表（results），可据此汇总或再引导。适合头脑风暴、多角色分别贡献、分工收集后由你汇总。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    {name:'input_files',type:'array',description:'可选：本轮附件、已读取文件或已交付成果；省略时带上本轮附件的完整工作副本。',required:false},
    { name: 'group_id', type: 'string', description: '群组 ID（从 x.list_groups 获取）', required: true },
    { name: 'goal', type: 'string', description: '本次派发给群组的目标或话题', required: true },
  ],
  requiredPermissions: [],
};

export const updateGroupDef: ToolDefinition = {
  name: 'x.update_group',
  displayName: '更新群组',
  description: '更新群组。传入 group_id 及要修改的 name，未传的保持不变。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [
    { name: 'group_id', type: 'string', description: '群组 ID', required: true },
    { name: 'name', type: 'string', description: '新名称', required: false },
  ],
  requiredPermissions: [],
};

export const removeGroupDef: ToolDefinition = {
  name: 'x.remove_group',
  displayName: '删除群组',
  description: '删除一个智能体群组。传入 group_id（从 x.list_groups 获取）。',
  domain: ['chat', 'agent'],
  riskLevel: 'low',
  parameters: [{ name: 'group_id', type: 'string', description: '要删除的群组 ID', required: true }],
  requiredPermissions: [],
};

// ── Factory ─────────────────────────────────────────────────────────────────

export function createAgentHandlers(ctx: {
  resolveRunCustomAgentLoop: () => ((params: { agentDef: AgentDefinition; goal: string; userId: string; signal?: AbortSignal; allowedToolNames?:string[]; blockedToolNames?:string[]; delegationDepth?:number }) => Promise<{ content: string }>) | undefined;
  resolveExpertDispatchRunner?:()=>ExpertDispatchRunner|undefined;
}) {
  const expertHandler=async(action:ExpertDispatchRequest['action'],input:any,context:any,waitForResult=false)=>{
    const runner=ctx.resolveExpertDispatchRunner?.();
    if(!runner||!context?.userId||!context.runId||!context.toolCallId)throw new Error('请在有工作记录的助手对话中交办专家任务。');
    return runner({action,userId:context.userId,parentRunId:context.runId,toolCallId:context.toolCallId,
      agentId:input.agent_id,teamId:input.team_id,groupId:input.group_id,goal:input.goal,runId:input.run_id,inputFiles:input.input_files,followUp:input.follow_up,waitForResult,onProgress:waitForResult&&action==='group'&&context.onGroupRunProgress?(data)=>context.onGroupRunProgress(context.userId,data):undefined,signal:context.signal});
  };

  // ── Agent CRUD ────────────────────────────────────────────────────────────

  const createAgentHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写智能体配置' };
    const name = String(input.name ?? '').trim();
    const systemPrompt = String(input.system_prompt ?? '').trim();
    if (!name || !systemPrompt) return { ok: false, error: 'name 与 system_prompt 必填' };
    const rawTools = input.tool_names;
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? Array.from(new Set(v.map((t: any) => String(t).trim()).filter(Boolean))) : undefined;
    const toolNames = toStrArr(rawTools) ?? [];
    const skillIds = toStrArr(input.skill_ids);
    const pluginIds = toStrArr(input.plugin_ids);
    const mcpServerIds = toStrArr(input.mcp_server_ids);
    const avatar = input.avatar != null ? String(input.avatar).trim() || undefined : undefined;
    const signature = input.signature != null ? String(input.signature).trim() || undefined : undefined;
    const greeting = input.greeting != null ? String(input.greeting).trim() || undefined : undefined;
    const proactiveEnabled = typeof input.proactive_enabled === 'boolean' ? input.proactive_enabled : undefined;
    const memoryEnabled = typeof input.memory_enabled === 'boolean' ? input.memory_enabled : undefined;
    const role = input.role != null ? String(input.role).trim() : undefined;
    const goalTemplate = input.goal_template != null ? String(input.goal_template).trim() : undefined;
    const outputDescription = input.output_description != null ? String(input.output_description).trim() : undefined;
    const llmProviderId = input.llm_provider_id != null ? String(input.llm_provider_id).trim() || undefined : undefined;
    const llmModelId = input.llm_model_id != null ? String(input.llm_model_id).trim() || undefined : undefined;
    const node = input.node != null ? String(input.node).trim() || undefined : undefined;
    const list = await loadAgents(getConfig, userId);
    const id = `agent-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    const agent: AgentDefinition = {
      id, name, systemPrompt, toolNames,
      ...(skillIds ? { skillIds } : {}),
      ...(pluginIds ? { pluginIds } : {}),
      ...(mcpServerIds ? { mcpServerIds } : {}),
      ...(avatar ? { avatar } : {}),
      ...(signature ? { signature } : {}),
      ...(greeting ? { greeting } : {}),
      ...(proactiveEnabled !== undefined ? { proactiveEnabled } : {}),
      ...(memoryEnabled !== undefined ? { memoryEnabled } : {}),
      role: role || undefined,
      goalTemplate: goalTemplate || undefined,
      outputDescription: outputDescription || undefined,
      llmProviderId: llmProviderId || undefined,
      llmModelId: llmModelId || undefined,
      node,
      createdAt: now, updatedAt: now,
    };
    list.push(agent);
    await saveAgents(setConfig, userId, list);
    return { ok: true, agentId: id, message: `已创建智能体「${name}」` };
  };

  const listAgentsHandler = async (_input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { agents: [], message: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    if (!getConfig) return { agents: [], message: '无法读取配置' };
    const list = await loadAgents(getConfig, userId);
    return { agents: list };
  };

  const runAgentHandler = (input: any, context: any): Promise<unknown> => expertHandler('dispatch',input,context,true);

  const updateAgentHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const agentId = String(input.agent_id ?? '').trim();
    if (!agentId) return { ok: false, error: 'agent_id 必填' };
    const list = await loadAgents(getConfig, userId);
    const idx = list.findIndex((a) => a.id === agentId);
    if (idx < 0) return { ok: false, error: '未找到该智能体' };
    const now = Date.now();
    const cur = list[idx]!;
    const toStrArr = (v: unknown) =>
      Array.isArray(v) ? Array.from(new Set(v.map((t: any) => String(t).trim()).filter(Boolean))) : undefined;
    if (input.name != null) cur.name = String(input.name).trim() || cur.name;
    if (input.system_prompt != null) cur.systemPrompt = String(input.system_prompt).trim() || cur.systemPrompt;
    if (input.tool_names !== undefined)
      cur.toolNames = toStrArr(input.tool_names) ?? cur.toolNames;
    if (input.skill_ids !== undefined) cur.skillIds = toStrArr(input.skill_ids) ?? [];
    if (input.plugin_ids !== undefined) cur.pluginIds = toStrArr(input.plugin_ids) ?? [];
    if (input.mcp_server_ids !== undefined) cur.mcpServerIds = toStrArr(input.mcp_server_ids) ?? [];
    if (input.avatar !== undefined) cur.avatar = String(input.avatar).trim() || undefined;
    if (input.signature !== undefined) cur.signature = String(input.signature).trim() || undefined;
    if (input.greeting !== undefined) cur.greeting = String(input.greeting).trim() || undefined;
    if (typeof input.proactive_enabled === 'boolean') cur.proactiveEnabled = input.proactive_enabled;
    if (typeof input.memory_enabled === 'boolean') cur.memoryEnabled = input.memory_enabled;
    if (input.role != null) cur.role = String(input.role).trim() || undefined;
    if (input.goal_template != null) cur.goalTemplate = String(input.goal_template).trim() || undefined;
    if (input.output_description != null) cur.outputDescription = String(input.output_description).trim() || undefined;
    if (input.llm_provider_id !== undefined) cur.llmProviderId = String(input.llm_provider_id).trim() || undefined;
    if (input.llm_model_id !== undefined) cur.llmModelId = String(input.llm_model_id).trim() || undefined;
    if (input.node !== undefined) cur.node = String(input.node).trim() || undefined;
    cur.updatedAt = now;
    await saveAgents(setConfig, userId, list);
    return { ok: true, message: '已更新智能体' };
  };

  const removeAgentHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const agentId = String(input.agent_id ?? '').trim();
    if (!agentId) return { ok: false, error: 'agent_id 必填' };
    const original = await loadAgents(getConfig, userId);
    const list = original.filter((a) => a.id !== agentId);
    if (list.length === original.length) return { ok: false, error: '未找到该智能体' };
    await saveAgents(setConfig, userId, list);
    return { ok: true, message: '已删除智能体' };
  };

  // ── Team ─────────────────────────────────────────────────────────────────

  const createTeamHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const name = String(input.name ?? '').trim();
    if (!name) return { ok: false, error: 'name 必填' };
    const agentIds = parseAgentIds(input.agent_ids);
    if (agentIds.length === 0) return { ok: false, error: 'agent_ids 至少包含一个智能体 id' };
    const teams = await loadTeams(getConfig, userId);
    const id = `team-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    const team: AgentTeam = { id, name, agentIds, createdAt: now, updatedAt: now };
    teams.push(team);
    await saveTeams(setConfig, userId, teams);
    return { ok: true, teamId: id, message: `已创建团队「${name}」` };
  };

  const listTeamsHandler = async (_input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { teams: [], message: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    if (!getConfig) return { teams: [], message: '无法读取配置' };
    const teams = await loadTeams(getConfig, userId);
    return { teams };
  };

  const runTeamHandler = (input: any, context: any): Promise<unknown> => expertHandler('team',input,context,true);

  const updateTeamHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const teamId = String(input.team_id ?? '').trim();
    if (!teamId) return { ok: false, error: 'team_id 必填' };
    const teams = await loadTeams(getConfig, userId);
    const idx = teams.findIndex((t) => t.id === teamId);
    if (idx < 0) return { ok: false, error: '未找到该团队' };
    const cur = teams[idx]!;
    if (input.name != null) cur.name = String(input.name).trim() || cur.name;
    if (input.agent_ids !== undefined) {
      const next = parseAgentIds(input.agent_ids);
      cur.agentIds = next.length > 0 ? next : cur.agentIds;
    }
    cur.updatedAt = Date.now();
    await saveTeams(setConfig, userId, teams);
    return { ok: true, message: '已更新团队' };
  };

  const removeTeamHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const teamId = String(input.team_id ?? '').trim();
    if (!teamId) return { ok: false, error: 'team_id 必填' };
    const list = await loadTeams(getConfig, userId);
    const next = list.filter((t) => t.id !== teamId);
    if (next.length === list.length) return { ok: false, error: '未找到该团队' };
    await saveTeams(setConfig, userId, next);
    return { ok: true, message: '已删除团队' };
  };

  // ── Group ────────────────────────────────────────────────────────────────

  const createGroupHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const name = String(input.name ?? '').trim();
    if (!name) return { ok: false, error: 'name 必填' };
    const agentIds = parseAgentIds(input.agent_ids);
    const groups = await loadGroups(getConfig, userId);
    const id = `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const now = Date.now();
    const group: AgentGroup = { id, name, agentIds, createdAt: now, updatedAt: now };
    groups.push(group);
    await saveGroups(setConfig, userId, groups);
    return { ok: true, groupId: id, message: `已创建群组「${name}」` };
  };

  const listGroupsHandler = async (_input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { groups: [], message: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    if (!getConfig) return { groups: [], message: '无法读取配置' };
    const groups = await loadGroups(getConfig, userId);
    return { groups };
  };

  const addAgentsToGroupHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const groupId = String(input.group_id ?? '').trim();
    if (!groupId) return { ok: false, error: 'group_id 必填' };
    const toAdd = parseAgentIds(input.agent_ids);
    if (toAdd.length === 0) return { ok: false, error: 'agent_ids 至少包含一个 id' };
    const groups = await loadGroups(getConfig, userId);
    const g = groups.find((x) => x.id === groupId);
    if (!g) return { ok: false, error: '未找到该群组' };
    const existing = new Set(g.agentIds);
    for (const id of toAdd) { if (!existing.has(id)) { g.agentIds.push(id); existing.add(id); } }
    g.updatedAt = Date.now();
    await saveGroups(setConfig, userId, groups);
    return { ok: true, message: `已向群组加入 ${toAdd.length} 个智能体` };
  };

  const removeAgentsFromGroupHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const groupId = String(input.group_id ?? '').trim();
    if (!groupId) return { ok: false, error: 'group_id 必填' };
    const toRemove = parseAgentIds(input.agent_ids);
    const groups = await loadGroups(getConfig, userId);
    const g = groups.find((x) => x.id === groupId);
    if (!g) return { ok: false, error: '未找到该群组' };
    const set = new Set(toRemove);
    g.agentIds = g.agentIds.filter((id: string) => !set.has(id));
    g.updatedAt = Date.now();
    await saveGroups(setConfig, userId, groups);
    return { ok: true, message: '已从群组移除指定智能体' };
  };

  const runGroupHandler = (input: any, context: any): Promise<unknown> => expertHandler('group',input,context,true);

  const updateGroupHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const groupId = String(input.group_id ?? '').trim();
    if (!groupId) return { ok: false, error: 'group_id 必填' };
    const groups = await loadGroups(getConfig, userId);
    const idx = groups.findIndex((g) => g.id === groupId);
    if (idx < 0) return { ok: false, error: '未找到该群组' };
    const cur = groups[idx]!;
    if (input.name != null) cur.name = String(input.name).trim() || cur.name;
    cur.updatedAt = Date.now();
    await saveGroups(setConfig, userId, groups);
    return { ok: true, message: '已更新群组' };
  };

  const removeGroupHandler = async (input: any, ctx: any): Promise<unknown> => {
    const userId = ctx?.userId;
    if (!userId || userId === 'anonymous') return { ok: false, error: '需要已登录用户' };
    const getConfig = ctx?.getConfig;
    const setConfig = ctx?.setConfig;
    if (!getConfig || !setConfig) return { ok: false, error: '无法读写配置' };
    const groupId = String(input.group_id ?? '').trim();
    if (!groupId) return { ok: false, error: 'group_id 必填' };
    const list = await loadGroups(getConfig, userId);
    const next = list.filter((g) => g.id !== groupId);
    if (next.length === list.length) return { ok: false, error: '未找到该群组' };
    await saveGroups(setConfig, userId, next);
    return { ok: true, message: '已删除群组' };
  };

  return {
    dispatchAgentHandler:(input:any,context:any)=>expertHandler('dispatch',input,context),
    getAgentRunHandler:(input:any,context:any)=>expertHandler('status',input,context),
    dispatchTeamHandler:(input:any,context:any)=>expertHandler('team',input,context),
    dispatchGroupHandler:(input:any,context:any)=>expertHandler('group',input,context),
    createAgentHandler,
    listAgentsHandler,
    runAgentHandler,
    updateAgentHandler,
    removeAgentHandler,
    createTeamHandler,
    listTeamsHandler,
    runTeamHandler,
    updateTeamHandler,
    removeTeamHandler,
    createGroupHandler,
    listGroupsHandler,
    addAgentsToGroupHandler,
    removeAgentsFromGroupHandler,
    runGroupHandler,
    updateGroupHandler,
    removeGroupHandler,
  };
}
