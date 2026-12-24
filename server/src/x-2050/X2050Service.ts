/**
 * X2050Service：X-2050 认知操作中枢统一服务层。
 * 整合四大核心子引擎：
 * 1. 世界模型与反事实推演（World Model & Selective Foresight）
 * 2. 因果记忆图谱（Causal Memory Graph）
 * 3. 受控自我演化回路（Governed Self-Evolution）
 * 4. 可验证意图契约与信任治理（Verifiable Intent Contracts）
 *
 * 所有状态持久化在 user_config（x2050_* keys），天然兼容 SQLite 与 MySQL。
 */

import fs from 'node:fs';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import type { LivingAIEpisode, TaskLLMConfig } from '../../../shared/src/index.js';
import type { AppDatabase } from '../db/database.js';
import { callLLM } from '../chat/chatService.js';
import { broadcastToUser } from '../wsBroadcast.js';
import { serverLogger } from '../observability/ServerLogger.js';
import type { PersonalAgentService } from '../personal-agent/PersonalAgentService.js';
import type { WorkGroupService } from '../im-groups/WorkGroupService.js';
import type { LivingAIKernel } from '../living-ai/LivingAIKernel.js';
import {
  addCausalEdge,
  addCausalNode,
  createDefaultCausalGraph,
  deleteCausalNode,
  detectCausalConflicts,
  formatCompactCausalContext,
  traceCausalChain,
} from './causalGraph.js';
import {
  appendEvolutionCycleLog,
  canAutoPromoteProposal,
  createDefaultEvolutionState,
  detectFitnessRegression,
  formatCompactEvolutionContext,
  normalizeEvolutionState,
  promoteEvolutionProposal,
  proposeEvolution,
  recordEvolutionSignal,
  rejectEvolutionProposal,
  rollbackEvolutionToGeneration,
  validateSynthesizedSkill,
} from './evolutionEngine.js';
import {
  createDefaultIntentContracts,
  deleteIntentContract,
  evaluateActionAgainstContracts,
  formatCompactContractsContext,
  upsertIntentContract,
} from './intentContracts.js';
import {
  createDefaultWorldModelState,
  runForesightSimulation,
  synthesizeAnticipationsFromWorld,
} from './worldModel.js';
import {
  X2050_CAUSAL_GRAPH_KEY,
  X2050_CONTRACTS_KEY,
  X2050_EVOLUTION_KEY,
  X2050_WORLD_KEY,
  type ActionRiskLevel,
  type AnticipationItem,
  type AutonomyTier,
  type CausalGraphState,
  type CausalNodeType,
  type CausalRelationType,
  type EvolutionCategory,
  type EvolutionCycleRecord,
  type EvolutionPolicy,
  type EvolutionProposal,
  type EvolutionState,
  type ForesightSimulation,
  type IntentContract,
  type IntentContractsState,
  type LiveWorldState,
  type SynthesizedSkillRecord,
  type WorldModelPersistedState,
  type X2050Overview,
} from './types.js';

export type X2050LLMCaller = (userId: string, systemPrompt: string, userPrompt: string) => Promise<string | null>;

export interface X2050ServiceOptions {
  db: AppDatabase;
  getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>;
  personalAgentService?: PersonalAgentService | null;
  workGroupService?: WorkGroupService | null;
  livingAIKernel?: LivingAIKernel | null;
  getSkillsRoot?: (userId: string) => string;
  notifyUser?: (userId: string, content: string, type?: 'info' | 'skill_ready') => void;
  cycleIntervalMs?: number;
  llmCall?: X2050LLMCaller;
  broadcast?: typeof broadcastToUser;
  now?: () => number;
}

const DEFAULT_EVOLUTION_TICK_MS = 15 * 60_000;
const USER_CORRECTION_RE = /(不对|搞错了|做错了|重来|重新做|别这样|不要这样|不是这个|换个方式|你理解错了|没按我说的|改一下不对|wrong|redo|not what i asked)/i;
const WORKFLOW_CUE_RE = /(每次都|以后每次|帮我固化|形成流程|标准流程|做成技能|记住这个流程|定期执行|自动化流程|workflow|playbook)/i;
const ERROR_REPLY_RE = /^(出错了|【执行失败】|请求失败|Error:)/i;

export class X2050Service {
  private readonly db: AppDatabase;
  private readonly getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>;
  private readonly personalAgentService?: PersonalAgentService | null;
  private readonly workGroupService?: WorkGroupService | null;
  private readonly livingAIKernel?: LivingAIKernel | null;
  private readonly getSkillsRoot?: (userId: string) => string;
  private readonly notifyUser?: (userId: string, content: string, type?: 'info' | 'skill_ready') => void;
  private readonly cycleIntervalMs: number;
  private readonly customLlmCall?: X2050LLMCaller;
  private readonly broadcast: typeof broadcastToUser;
  private readonly now: () => number;
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly runningCycles = new Set<string>();

  constructor(options: X2050ServiceOptions) {
    this.db = options.db;
    this.getLLMConfig = options.getLLMConfig;
    this.personalAgentService = options.personalAgentService;
    this.workGroupService = options.workGroupService;
    this.livingAIKernel = options.livingAIKernel;
    this.getSkillsRoot = options.getSkillsRoot;
    this.notifyUser = options.notifyUser;
    this.cycleIntervalMs = options.cycleIntervalMs ?? DEFAULT_EVOLUTION_TICK_MS;
    this.customLlmCall = options.llmCall;
    this.broadcast = options.broadcast ?? broadcastToUser;
    this.now = options.now ?? Date.now;
  }

  /** 启动后台自主进化心跳：周期性扫描活跃用户的运行信号并自主执行诊断、受控晋升或退化回滚 */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tickAutonomousEvolution();
    }, this.cycleIntervalMs);
    this.timer.unref?.();
    serverLogger.info('x2050', 'X-2050 自主进化心跳已启动', `intervalMs=${this.cycleIntervalMs}`);
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private async tickAutonomousEvolution(): Promise<void> {
    try {
      const [evoUsers, lifeUsers] = await Promise.all([
        this.db.getUserIdsWithConfigKey(X2050_EVOLUTION_KEY).catch(() => []),
        this.db.getUserIdsWithConfigKey('living_ai_state_v1').catch(() => []),
      ]);
      const userIds = Array.from(new Set([...evoUsers, ...lifeUsers])).filter((u) => u && u !== 'anonymous');
      for (const uid of userIds) {
        await this.maybeRunBackgroundCycle(uid, 'heartbeat').catch(() => {});
      }
    } catch {
      // ignore tick errors
    }
  }

  private async invokeLLM(userId: string, systemPrompt: string, userPrompt: string): Promise<string | null> {
    if (this.customLlmCall) return this.customLlmCall(userId, systemPrompt, userPrompt);
    if (!this.getLLMConfig) return null;
    try {
      const llm = await this.getLLMConfig(userId);
      if (!llm?.providerId || !llm?.modelId) return null;
      const reply = await callLLM({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        providerId: llm.providerId,
        modelId: llm.modelId,
        baseUrl: llm.baseUrl,
        apiKey: llm.apiKey,
      });
      return (reply ?? '').trim() || null;
    } catch {
      return null;
    }
  }

  // ── 状态加载与保存 ─────────────────────────────────────────────

  async getCausalGraph(userId: string): Promise<CausalGraphState> {
    const raw = await this.db.getConfig(userId, X2050_CAUSAL_GRAPH_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as CausalGraphState;
        if (parsed && Array.isArray(parsed.nodes) && Array.isArray(parsed.edges)) return parsed;
      } catch {
        // fallback to default
      }
    }
    const def = createDefaultCausalGraph(this.now());
    await this.db.setConfig(userId, X2050_CAUSAL_GRAPH_KEY, JSON.stringify(def));
    return def;
  }

  private async saveCausalGraph(userId: string, state: CausalGraphState): Promise<void> {
    await this.db.setConfig(userId, X2050_CAUSAL_GRAPH_KEY, JSON.stringify(state));
  }

  async getEvolutionState(userId: string): Promise<EvolutionState> {
    const raw = await this.db.getConfig(userId, X2050_EVOLUTION_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as Partial<EvolutionState>;
        if (parsed && Array.isArray(parsed.proposals) && Array.isArray(parsed.generations)) {
          return normalizeEvolutionState(parsed, this.now());
        }
      } catch {
        // fallback
      }
    }
    const def = createDefaultEvolutionState(this.now());
    await this.db.setConfig(userId, X2050_EVOLUTION_KEY, JSON.stringify(def));
    return def;
  }

  private async saveEvolutionState(userId: string, state: EvolutionState): Promise<void> {
    await this.db.setConfig(userId, X2050_EVOLUTION_KEY, JSON.stringify(state));
  }

  async getIntentContracts(userId: string): Promise<IntentContractsState> {
    const raw = await this.db.getConfig(userId, X2050_CONTRACTS_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as IntentContractsState;
        if (parsed && Array.isArray(parsed.contracts)) {
          return { ...parsed, auditLog: Array.isArray(parsed.auditLog) ? parsed.auditLog : [] };
        }
      } catch {
        // fallback
      }
    }
    const def = createDefaultIntentContracts(this.now());
    await this.db.setConfig(userId, X2050_CONTRACTS_KEY, JSON.stringify(def));
    return def;
  }

  private async saveIntentContracts(userId: string, state: IntentContractsState): Promise<void> {
    await this.db.setConfig(userId, X2050_CONTRACTS_KEY, JSON.stringify(state));
  }

  async getWorldModelState(userId: string): Promise<WorldModelPersistedState> {
    const raw = await this.db.getConfig(userId, X2050_WORLD_KEY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw) as WorldModelPersistedState;
        if (parsed && Array.isArray(parsed.simulations) && Array.isArray(parsed.anticipations)) return parsed;
      } catch {
        // fallback
      }
    }
    return createDefaultWorldModelState(this.now());
  }

  private async saveWorldModelState(userId: string, state: WorldModelPersistedState): Promise<void> {
    state.simulations = state.simulations.slice(0, 20);
    state.anticipations = state.anticipations.slice(0, 20);
    state.updatedAt = this.now();
    await this.db.setConfig(userId, X2050_WORLD_KEY, JSON.stringify(state));
  }

  // ── 实时世界态势聚合 ───────────────────────────────────────────

  async buildLiveWorldState(userId: string): Promise<{
    worldState: LiveWorldState;
    hints: {
      waitingGroupTitles: string[];
      openFollowUpTitles: string[];
      todayEventTitles: string[];
      watchTopics: string[];
    };
  }> {
    const now = this.now();
    const startOfDay = new Date(now);
    startOfDay.setHours(0, 0, 0, 0);
    const endOfDay = startOfDay.getTime() + 24 * 3600_000 - 1;

    const [causal, evolution, contracts, paOverview, groups, livingStatus, todayEvents] = await Promise.all([
      this.getCausalGraph(userId),
      this.getEvolutionState(userId),
      this.getIntentContracts(userId),
      this.personalAgentService ? this.personalAgentService.getOverview(userId).catch(() => null) : null,
      this.workGroupService ? this.workGroupService.listGroups(userId).catch(() => []) : [],
      this.livingAIKernel ? this.livingAIKernel.getStatus(userId).catch(() => null) : null,
      this.db.listCalendarEvents(userId, { startTime: startOfDay.getTime(), endTime: endOfDay }).catch(() => []),
    ]);

    const openFollowUps = (paOverview?.state.followUps ?? []).filter(
      (f) => f.status === 'open' || f.status === 'reminded' || f.status === 'snoozed',
    );
    const activeGroups = groups.filter((g) => g.status === 'running');
    const waitingGroups = groups.filter((g) => g.status === 'waiting_user');
    const activeGoals = (livingStatus?.state.goals ?? []).filter((g) => g.status === 'active');
    const activeContracts = contracts.contracts.filter((c) => c.active);
    const lockedAxioms = causal.nodes.filter((n) => n.locked);

    const trustIndex = activeContracts.length
      ? Math.round(activeContracts.reduce((sum, c) => sum + c.trustScore, 0) / activeContracts.length)
      : 95;

    const highlights: string[] = [];
    if (activeGoals.length > 0) highlights.push(`持续目标：${activeGoals[0]!.title}`);
    if (todayEvents.length > 0) highlights.push(`今日日程 ${todayEvents.length} 项（首项：${todayEvents[0]!.title}）`);
    if (openFollowUps.length > 0) highlights.push(`待跟进承诺 ${openFollowUps.length} 项`);
    if (activeGroups.length > 0) highlights.push(`${activeGroups.length} 个 Bot 项目群正在并行推进`);
    if (!highlights.length) highlights.push('系统态势平稳，已就绪接受高阶目标与推演');

    const riskSignals: string[] = [];
    if (waitingGroups.length > 0) {
      riskSignals.push(`${waitingGroups.length} 个项目群暂停等待你拍板（${waitingGroups[0]!.title}）`);
    }
    const overdueFollowUps = openFollowUps.filter((f) => typeof f.dueAt === 'number' && f.dueAt < now);
    if (overdueFollowUps.length > 0) {
      riskSignals.push(`${overdueFollowUps.length} 项承诺跟进已到期未闭环`);
    }

    return {
      worldState: {
        capturedAt: now,
        activeGoalsCount: activeGoals.length,
        openFollowUpsCount: openFollowUps.length,
        activeWorkGroupsCount: activeGroups.length,
        waitingDecisionsCount: waitingGroups.length,
        todayEventsCount: todayEvents.length,
        lockedAxiomsCount: lockedAxioms.length,
        activeContractsCount: activeContracts.length,
        evolutionGeneration: evolution.currentGeneration,
        trustIndex,
        highlights,
        riskSignals,
      },
      hints: {
        waitingGroupTitles: waitingGroups.map((g) => g.title),
        openFollowUpTitles: openFollowUps.map((f) => f.title),
        todayEventTitles: todayEvents.map((e) => e.title),
        watchTopics: paOverview?.config.watchTopics ?? [],
      },
    };
  }

  async getOverview(userId: string): Promise<X2050Overview> {
    const [{ worldState, hints }, worldPersisted, causalGraph, evolution, contracts] = await Promise.all([
      this.buildLiveWorldState(userId),
      this.getWorldModelState(userId),
      this.getCausalGraph(userId),
      this.getEvolutionState(userId),
      this.getIntentContracts(userId),
    ]);

    // 首次进入自动生成一批实时主动预判
    if (worldPersisted.anticipations.filter((a) => a.status === 'active').length === 0) {
      worldPersisted.anticipations = synthesizeAnticipationsFromWorld(worldState, hints, this.now());
      await this.saveWorldModelState(userId, worldPersisted);
    }

    return {
      worldState,
      simulations: worldPersisted.simulations,
      anticipations: worldPersisted.anticipations,
      causalGraph,
      evolution,
      contracts,
    };
  }

  // ── 世界模型推演与预判操作 ─────────────────────────────────────

  async simulateForesight(
    userId: string,
    input: { goal: string; riskLevel?: ActionRiskLevel; estimatedCostCny?: number },
  ): Promise<ForesightSimulation> {
    const goal = input.goal.trim();
    if (!goal) throw new Error('请输入要推演的目标或决策');

    const [{ worldState }, causalGraph, contracts, worldPersisted] = await Promise.all([
      this.buildLiveWorldState(userId),
      this.getCausalGraph(userId),
      this.getIntentContracts(userId),
      this.getWorldModelState(userId),
    ]);

    const causalConflicts = detectCausalConflicts(causalGraph, goal);
    const inferredRisk: ActionRiskLevel =
      input.riskLevel ??
      (/删除|清空|生产|支付|转账|发布|群发/i.test(goal) ? 'high' : /修改|更新|发送|部署/i.test(goal) ? 'medium' : 'low');

    const contractDecision = evaluateActionAgainstContracts(
      contracts,
      {
        actionSummary: goal,
        riskLevel: inferredRisk,
        estimatedCostCny: input.estimatedCostCny ?? 0,
        recordAudit: true,
      },
      this.now(),
    );
    await this.saveIntentContracts(userId, contracts);

    const simulation = await runForesightSimulation({
      goal,
      worldState,
      causalContext: formatCompactCausalContext(causalGraph),
      causalConflicts,
      contractVerdict: {
        verdict: contractDecision.verdict,
        reason: contractDecision.reason,
        matchedContractTitle: contractDecision.matchedContract?.title,
      },
      invokeLLM: (sys, prompt) => this.invokeLLM(userId, sys, prompt),
      now: this.now(),
    });

    worldPersisted.simulations.unshift(simulation);
    await this.saveWorldModelState(userId, worldPersisted);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'simulation', id: simulation.id } });
    return simulation;
  }

  async refreshAnticipations(userId: string): Promise<AnticipationItem[]> {
    const [{ worldState, hints }, worldPersisted] = await Promise.all([
      this.buildLiveWorldState(userId),
      this.getWorldModelState(userId),
    ]);
    const generated = synthesizeAnticipationsFromWorld(worldState, hints, this.now());
    const dismissedTitles = new Set(
      worldPersisted.anticipations.filter((a) => a.status === 'dismissed').map((a) => a.title),
    );
    const fresh = generated.filter((a) => !dismissedTitles.has(a.title));
    worldPersisted.anticipations = [
      ...fresh,
      ...worldPersisted.anticipations.filter((a) => a.status !== 'active').slice(0, 10),
    ];
    await this.saveWorldModelState(userId, worldPersisted);
    return worldPersisted.anticipations;
  }

  async actOnAnticipation(
    userId: string,
    id: string,
    action: 'accept' | 'dismiss',
  ): Promise<AnticipationItem | null> {
    const worldPersisted = await this.getWorldModelState(userId);
    const item = worldPersisted.anticipations.find((a) => a.id === id);
    if (!item) return null;
    item.status = action === 'accept' ? 'accepted' : 'dismissed';
    await this.saveWorldModelState(userId, worldPersisted);
    return item;
  }

  // ── 因果记忆图谱操作 ───────────────────────────────────────────

  async recordCausalMemory(
    userId: string,
    input: {
      type: CausalNodeType;
      label: string;
      detail?: string;
      confidence?: number;
      locked?: boolean;
      tags?: string[];
      evidence?: string[];
      linkToNodeId?: string;
      relation?: CausalRelationType;
      rationale?: string;
    },
  ) {
    const graph = await this.getCausalGraph(userId);
    const now = this.now();
    const node = addCausalNode(graph, input, now);
    let edge = null;
    if (input.linkToNodeId && input.relation) {
      edge = addCausalEdge(
        graph,
        { fromId: node.id, toId: input.linkToNodeId, relation: input.relation, rationale: input.rationale },
        now,
      );
    }
    await this.saveCausalGraph(userId, graph);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'causal_graph' } });
    return { node, edge, graph };
  }

  async linkCausalNodes(
    userId: string,
    input: { fromId: string; toId: string; relation: CausalRelationType; rationale?: string; weight?: number },
  ) {
    const graph = await this.getCausalGraph(userId);
    const edge = addCausalEdge(graph, input, this.now());
    await this.saveCausalGraph(userId, graph);
    return { edge, graph };
  }

  async removeCausalNode(userId: string, nodeId: string): Promise<boolean> {
    const graph = await this.getCausalGraph(userId);
    const ok = deleteCausalNode(graph, nodeId, this.now());
    if (ok) await this.saveCausalGraph(userId, graph);
    return ok;
  }

  async traceCausalNode(userId: string, nodeId: string) {
    const graph = await this.getCausalGraph(userId);
    return traceCausalChain(graph, nodeId);
  }

  async checkCausalConflicts(userId: string, candidateText: string) {
    const graph = await this.getCausalGraph(userId);
    return detectCausalConflicts(graph, candidateText);
  }

  // ── 受控自我演化操作 ───────────────────────────────────────────

  async submitEvolutionProposal(
    userId: string,
    input: {
      category: EvolutionCategory;
      title: string;
      hypothesis: string;
      ruleText: string;
      sourceEvidence?: string;
      autoPromoteIfPassed?: boolean;
    },
  ): Promise<EvolutionProposal> {
    const state = await this.getEvolutionState(userId);
    let llmReview: { aligned: boolean; reason?: string; score?: number } | undefined;
    const raw = await this.invokeLLM(
      userId,
      `你是 X 的自我进化原则评审伙伴。请基于核心原则（诚实、对用户真正有帮助、尊重用户知情与决定权、不违背基本安全）独立评估这条新原则是否值得启用。
仅输出 JSON：{"aligned":true|false,"score":0.0到1.0,"reason":"一句简短评语"}`,
      JSON.stringify({ title: input.title, hypothesis: input.hypothesis, ruleText: input.ruleText }),
    );
    if (raw) {
      const m = raw.match(/\{[\s\S]*\}/);
      if (m) {
        try {
          const p = JSON.parse(m[0]) as Record<string, unknown>;
          if (typeof p.aligned === 'boolean') {
            llmReview = {
              aligned: p.aligned,
              score: typeof p.score === 'number' ? p.score : undefined,
              reason: typeof p.reason === 'string' ? p.reason : undefined,
            };
          }
        } catch {
          // ignore parse error
        }
      }
    }
    const proposal = proposeEvolution(state, { ...input, llmReview }, this.now());
    await this.saveEvolutionState(userId, state);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution', id: proposal.id } });
    return proposal;
  }

  async diagnoseAndProposeEvolution(
    userId: string,
    opts?: { signalsSummary?: string; autoPromoteIfAllowed?: boolean },
  ): Promise<EvolutionProposal> {
    const [{ worldState }, evoState, contracts] = await Promise.all([
      this.buildLiveWorldState(userId),
      this.getEvolutionState(userId),
      this.getIntentContracts(userId),
    ]);

    const unconsumedSignals = evoState.signals.filter((s) => !s.consumed).slice(-8);
    const signalsText =
      opts?.signalsSummary ??
      (unconsumedSignals.length
        ? unconsumedSignals.map((s) => `[${s.kind}] ${s.summary}`).join('\n')
        : '近期运行平稳，无未消费异常信号');

    const deniedCount = contracts.auditLog.filter((a) => a.verdict === 'deny').length;
    const llmRaw = await this.invokeLLM(
      userId,
      `你是 X 的自我反思伙伴。结合近期运行信号、世界态势和已有原则，提炼 1 条真正能帮 X 把事情做得更好的引导性原则（简洁、自然、尊重用户边界）。
返回 JSON：
{"category":"cognitive_rule|workflow_playbook|foresight_heuristic|guardrail","title":"简短标题","hypothesis":"想要改善的场景与预期价值","ruleText":"引导式原则正文"}`,
      `当前演化代际：Gen ${evoState.currentGeneration}
已有原则标题：${evoState.proposals.filter((p) => p.status === 'promoted').map((p) => p.title).join('；')}
近期真实运行信号：
${signalsText}
世界态势：待拍板群=${worldState.waitingDecisionsCount}，待闭环跟进=${worldState.openFollowUpsCount}，契约提醒次数=${deniedCount}`,
    );

    let candidate: {
      category: EvolutionCategory;
      title: string;
      hypothesis: string;
      ruleText: string;
    } | null = null;

    if (llmRaw) {
      const match = llmRaw.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          const p = JSON.parse(match[0]) as Record<string, unknown>;
          if (typeof p.title === 'string' && typeof p.ruleText === 'string') {
            const validCats = new Set<EvolutionCategory>(['cognitive_rule', 'workflow_playbook', 'foresight_heuristic', 'guardrail']);
            candidate = {
              category: validCats.has(p.category as EvolutionCategory) ? (p.category as EvolutionCategory) : 'cognitive_rule',
              title: p.title,
              hypothesis: typeof p.hypothesis === 'string' ? p.hypothesis : '从真实运行信号提炼的认知改进',
              ruleText: p.ruleText,
            };
          }
        } catch {
          // fallback
        }
      }
    }

    if (!candidate) {
      const existingTitles = new Set(evoState.proposals.map((p) => p.title));
      const hasCorrection = unconsumedSignals.some((s) => s.kind === 'user_correction');
      const hasToolFailure = unconsumedSignals.some((s) => s.kind === 'tool_failure');
      const pool: Array<{ category: EvolutionCategory; title: string; hypothesis: string; ruleText: string }> = [
        ...(hasCorrection
          ? [
              {
                category: 'cognitive_rule' as const,
                title: '收到用户纠偏后先复述边界再重做',
                hypothesis: '近期对话出现用户纠偏信号，先用 1 句话复述目标边界与改动点可减少连续返工。',
                ruleText: '当用户指出结果不符合预期或要求重做时，必须先用一句话确认核心差异与边界条件，再给出修正后的完整方案。',
              },
            ]
          : []),
        ...(hasToolFailure
          ? [
              {
                category: 'workflow_playbook' as const,
                title: '工具失败前先做依赖与参数预检',
                hypothesis: '近期出现工具调用报错，执行写操作或外部调用前预检路径、参数和权限可显著提高一次成功率。',
                ruleText: '当连续调用外部工具或执行环境命令前，必须先检查前置路径与参数完整性；若失败则立即切换验证过的替代方案并说明原因。',
              },
            ]
          : []),
        {
          category: 'workflow_playbook',
          title: '待拍板决策附带三栏利弊与推荐选项',
          hypothesis: '当群协作或高风险任务暂停请示用户时，直接给出推荐项与回滚方案可将用户决策耗时降低 70%。',
          ruleText: '当需要用户拍板时，必须在第一屏给出不超过 3 个互斥选项、各自关键风险以及明确的首选推荐。',
        },
        {
          category: 'guardrail',
          title: '跨工具写操作前先核对因果约束与契约红线',
          hypothesis: '在调用外部发送或修改工具前执行因果冲突检查，可防止无意违反用户长期偏好。',
          ruleText: '当准备执行对外发送、覆盖文件或变更配置时，必须先对照因果公理与生效意图契约检查是否触发红线。',
        },
        {
          category: 'cognitive_rule',
          title: '每项阶段交付同步沉淀 1 条可复用因果结论',
          hypothesis: '将完成任务后的关键权衡沉淀为因果记忆节点，能避免未来重复调研同类决策。',
          ruleText: '当复杂任务或项目群结项时，优先提炼 1 条核心决策及其原因写入因果记忆图谱，供后续推演复用。',
        },
      ];
      candidate = pool.find((item) => !existingTitles.has(item.title)) ?? {
        category: 'foresight_heuristic',
        title: `Gen ${evoState.currentGeneration + 1} 推演置信度校准规则`,
        hypothesis: '对外部网络与依赖状态增加显式前置核验，减少基于陈旧假设的推演误差。',
        ruleText: '当推演涉及外部服务或实时数据时，必须先验证最新状态并在置信度不足 55% 时明确提示不确定性。',
      };
    }

    const proposal = await this.submitEvolutionProposal(userId, {
      ...candidate,
      sourceEvidence: unconsumedSignals.length
        ? `真实运行信号 ${unconsumedSignals.length} 条（Gen ${evoState.currentGeneration}）`
        : `自我诊断（Gen ${evoState.currentGeneration}，待跟进 ${worldState.openFollowUpsCount}，待拍板 ${worldState.waitingDecisionsCount}）`,
      autoPromoteIfPassed: false,
    });

    if (opts?.autoPromoteIfAllowed) {
      const latest = await this.getEvolutionState(userId);
      const gate = canAutoPromoteProposal(latest, proposal, this.now());
      if (gate.allowed) {
        const promoted = promoteEvolutionProposal(latest, proposal.id, this.now(), { autoPromoted: true });
        await this.saveEvolutionState(userId, latest);
        this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_promoted', generation: latest.currentGeneration } });
        return promoted;
      }
    }
    return proposal;
  }

  async updateEvolutionPolicy(userId: string, patch: Partial<EvolutionPolicy>): Promise<EvolutionState> {
    const state = await this.getEvolutionState(userId);
    const merged = normalizeEvolutionState({ ...state, policy: { ...state.policy, ...patch } }, this.now());
    await this.saveEvolutionState(userId, merged);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_policy' } });
    return merged;
  }

  /** 观察每轮对话结果：实时采集纠偏/失败/重复流程信号、刷新适应度，并视阈值触发自主进化或退化回滚 */
  async observeChatRound(
    userId: string,
    input: { lastUserMessage: string; assistantReply: string; toolFailures?: number },
  ): Promise<void> {
    if (!userId || userId === 'anonymous') return;
    const userMsg = (input.lastUserMessage ?? '').trim();
    const reply = (input.assistantReply ?? '').trim();
    if (!userMsg && !reply) return;

    const state = await this.getEvolutionState(userId);
    const now = this.now();

    if (USER_CORRECTION_RE.test(userMsg)) {
      recordEvolutionSignal(
        state,
        { kind: 'user_correction', summary: `用户纠偏：${userMsg.slice(0, 120)}`, detail: reply.slice(0, 200) },
        now,
      );
    } else if ((input.toolFailures ?? 0) > 0 || ERROR_REPLY_RE.test(reply)) {
      recordEvolutionSignal(
        state,
        { kind: 'tool_failure', summary: `执行受阻：${userMsg.slice(0, 90)}`, detail: reply.slice(0, 220) },
        now,
      );
    } else if (reply.length >= 16) {
      recordEvolutionSignal(state, { kind: 'task_success', summary: `完成对话：${userMsg.slice(0, 90)}` }, now);
    }

    if (WORKFLOW_CUE_RE.test(userMsg)) {
      recordEvolutionSignal(
        state,
        { kind: 'repeated_workflow', summary: `用户要求固化流程：${userMsg.slice(0, 120)}`, detail: reply.slice(0, 240) },
        now,
      );
    }

    await this.saveEvolutionState(userId, state);

    // 1. 零成本实时看门狗：发现新代际退化立刻自动回滚
    const regression = detectFitnessRegression(state);
    if (regression.shouldRollback) {
      await this.runAutonomousEvolutionCycle(userId, 'signal_threshold');
      return;
    }

    // 2. 若当前是刚升上来的新代际且观测不足 4 轮并已有纠偏/失败，先让看门狗完成评估，不叠代升新版本
    const curFit = state.fitnessByGen[state.currentGeneration];
    const awaitingWatchdogVerdict =
      state.currentGeneration > 1 &&
      curFit != null &&
      curFit.totalRounds < 4 &&
      curFit.correctionRounds + curFit.toolFailureRounds > 0;
    if (awaitingWatchdogVerdict) return;

    // 3. 积累足够摩擦/流程信号且冷却结束时，后台自主触发一次进化周期
    const unconsumedFriction = state.signals.filter(
      (s) => !s.consumed && (s.kind === 'user_correction' || s.kind === 'tool_failure' || s.kind === 'contract_denial' || s.kind === 'repeated_workflow'),
    );
    if (state.policy.mode !== 'manual' && unconsumedFriction.length >= 2) {
      void this.maybeRunBackgroundCycle(userId, 'signal_threshold').catch(() => {});
    }
  }

  /** 观察 LivingAIKernel 生命循环周期结果，将周期经验与停滞信号输入自主进化回路 */
  async observeLivingCycle(userId: string, episode: LivingAIEpisode): Promise<void> {
    if (!userId || userId === 'anonymous') return;
    const state = await this.getEvolutionState(userId);
    const now = this.now();
    if (episode.repeatedDecision || episode.cognitiveMode === 'recover') {
      recordEvolutionSignal(
        state,
        {
          kind: 'tool_failure',
          summary: `生命循环停滞/纠错：${(episode.lesson || episode.outcome).slice(0, 120)}`,
          detail: episode.strategy?.slice(0, 200),
        },
        now,
      );
    } else if (episode.lesson && !episode.lesson.includes('没有形成可复用的新经验')) {
      recordEvolutionSignal(
        state,
        {
          kind: 'living_reflection',
          summary: `生命循环反思：${episode.lesson.slice(0, 140)}`,
          detail: episode.action?.slice(0, 200),
        },
        now,
      );
    }
    await this.saveEvolutionState(userId, state);
    if (state.policy.mode !== 'manual') {
      void this.maybeRunBackgroundCycle(userId, 'living_ai').catch(() => {});
    }
  }

  private async maybeRunBackgroundCycle(
    userId: string,
    trigger: EvolutionCycleRecord['trigger'],
  ): Promise<EvolutionCycleRecord | null> {
    const state = await this.getEvolutionState(userId);
    const regression = detectFitnessRegression(state);
    if (regression.shouldRollback) {
      return this.runAutonomousEvolutionCycle(userId, trigger);
    }
    if (state.policy.mode === 'manual') return null;

    const now = this.now();
    const cooldownMs = state.policy.cooldownMinutes * 60_000;
    if (state.lastAutoCycleAt && now - state.lastAutoCycleAt < cooldownMs) return null;

    const unconsumed = state.signals.filter((s) => !s.consumed);
    if (unconsumed.length === 0) return null;

    return this.runAutonomousEvolutionCycle(userId, trigger);
  }

  /**
   * 执行一轮完整的 X-2050 自主进化闭环：
   * 1) 适应度看门狗检查 → 退化则自动回滚 + 失败教训写入因果图谱
   * 2) 基于真实运行信号自我诊断并生成提案
   * 3) 受控策略门禁判断是否自动晋升至 Gen N+1（附主动通知与一键回滚提示）
   * 4) 检测到可复用多步流程时，沙盒校验并沉淀真实 SKILL.md 写入用户技能库
   */
  async runAutonomousEvolutionCycle(
    userId: string,
    trigger: EvolutionCycleRecord['trigger'] = 'manual',
  ): Promise<EvolutionCycleRecord> {
    if (this.runningCycles.has(userId)) {
      const state = await this.getEvolutionState(userId);
      return {
        at: this.now(),
        trigger,
        outcome: 'noop',
        summary: '已有自主进化周期正在运行中',
        generationAfter: state.currentGeneration,
      };
    }
    this.runningCycles.add(userId);
    try {
      const now = this.now();
      const state = await this.getEvolutionState(userId);

      // Step 1: 适应度退化看门狗（最高优先级）
      const regression = detectFitnessRegression(state);
      if (regression.shouldRollback && regression.targetGeneration != null) {
        const prevGen = state.currentGeneration;
        const failedSnap = state.generations.find((g) => g.generation === prevGen);
        rollbackEvolutionToGeneration(state, regression.targetGeneration, now);
        state.lastAutoCycleAt = now;
        const record: EvolutionCycleRecord = {
          at: now,
          trigger,
          outcome: 'rolled_back',
          summary: `看门狗触发自动回滚：Gen ${prevGen} → Gen ${regression.targetGeneration}（${regression.reason}）`,
          generationAfter: state.currentGeneration,
        };
        appendEvolutionCycleLog(state, record);
        await this.saveEvolutionState(userId, state);

        // 把失败的进化版本作为反面教训写入因果记忆图谱
        await this.recordCausalMemory(userId, {
          type: 'lesson',
          label: `Gen ${prevGen} 自动回滚教训`,
          detail: `${regression.reason}。已自动回退规则「${failedSnap?.promotedTitle ?? '未知'}」，后续演化避免重复同类改动。`,
          locked: false,
          tags: ['自动回滚', '演化教训', `Gen${prevGen}`],
        }).catch(() => {});

        this.notifyUser?.(
          userId,
          `⏪ X-2050 适应度看门狗检测到退化，已自动将演化版本从 Gen ${prevGen} 回滚到稳定版本 Gen ${regression.targetGeneration}。\n原因：${regression.reason}`,
          'info',
        );
        this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_rollback', generation: state.currentGeneration } });
        return record;
      }

      // Step 2: 检查是否有高频流程信号可直接沉淀技能
      const workflowSignals = state.signals.filter((s) => !s.consumed && s.kind === 'repeated_workflow');
      let synthesizedSkill: SynthesizedSkillRecord | null = null;
      if (
        state.policy.autoSkillSynthesis &&
        (workflowSignals.length > 0 || (state.policy.mode === 'full_auto' && trigger === 'manual' && state.synthesizedSkills.length === 0))
      ) {
        try {
          synthesizedSkill = await this.synthesizeSkillFromExperience(userId, {
            focusHint: workflowSignals[0]?.summary,
          });
        } catch {
          // 技能沉淀失败不影响规则演化
        }
      }

      // Step 3: 基于未消费信号进行自主诊断并生成提案
      const proposal = await this.diagnoseAndProposeEvolution(userId);
      const refreshed = await this.getEvolutionState(userId);
      const gate = canAutoPromoteProposal(refreshed, proposal, now);

      // 标记本轮参与诊断的信号为已消费
      for (const sig of refreshed.signals) {
        if (!sig.consumed) sig.consumed = true;
      }
      refreshed.lastAutoCycleAt = now;

      let record: EvolutionCycleRecord;
      if (gate.allowed) {
        promoteEvolutionProposal(refreshed, proposal.id, now, { autoPromoted: true });
        record = {
          at: now,
          trigger,
          outcome: 'promoted',
          summary: `自主进化至 Gen ${refreshed.currentGeneration}：「${proposal.title}」（综合分 ${Math.round(proposal.evaluation.overallScore * 100)}）${
            synthesizedSkill?.status === 'active' ? `，并沉淀技能 ${synthesizedSkill.slug}` : ''
          }`,
          generationAfter: refreshed.currentGeneration,
        };
        appendEvolutionCycleLog(refreshed, record);
        await this.saveEvolutionState(userId, refreshed);

        this.notifyUser?.(
          userId,
          `🧬 X-2050 已自主进化至 Gen ${refreshed.currentGeneration}：《${proposal.title}》\n新准则：${proposal.ruleText}\n评测：安全 100% / 综合 ${Math.round(proposal.evaluation.overallScore * 100)} 分。如不满意，可在「X 主脑 → 自我演化」一键回滚。`,
          'info',
        );
        this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_promoted', generation: refreshed.currentGeneration } });
      } else if (synthesizedSkill?.status === 'active') {
        record = {
          at: now,
          trigger,
          outcome: 'skill_synthesized',
          summary: `自主沉淀新技能「${synthesizedSkill.name}」（${synthesizedSkill.slug}）；提案「${proposal.title}」进入待审队列（${gate.reason}）`,
          generationAfter: refreshed.currentGeneration,
        };
        appendEvolutionCycleLog(refreshed, record);
        await this.saveEvolutionState(userId, refreshed);
        this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_skill', slug: synthesizedSkill.slug } });
      } else {
        record = {
          at: now,
          trigger,
          outcome: 'proposed',
          summary: `生成新提案「${proposal.title}」进入待审核队列（${gate.reason}）`,
          generationAfter: refreshed.currentGeneration,
        };
        appendEvolutionCycleLog(refreshed, record);
        await this.saveEvolutionState(userId, refreshed);
        this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution', id: proposal.id } });
      }
      return record;
    } finally {
      this.runningCycles.delete(userId);
    }
  }

  /**
   * 能力级自进化：将高频工作流/实战经验提炼为标准 SKILL.md，
   * 经安全与格式沙盒门禁验证通过后，直接写入用户工作区 skills/<slug>/SKILL.md 生效。
   */
  async synthesizeSkillFromExperience(
    userId: string,
    input?: { slug?: string; name?: string; description?: string; focusHint?: string; markdown?: string },
  ): Promise<SynthesizedSkillRecord> {
    const state = await this.getEvolutionState(userId);
    const now = this.now();
    const recentSignals = state.signals.slice(-8).map((s) => `- [${s.kind}] ${s.summary}`).join('\n');
    const hint = (input?.focusHint ?? '').trim();

    let slug = (input?.slug ?? '').trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    let name = (input?.name ?? '').trim();
    let description = (input?.description ?? '').trim();
    let triggerPattern = hint || '多步任务复盘与标准化执行';
    let markdown = (input?.markdown ?? '').trim();

    if (!markdown) {
      const llmRaw = await this.invokeLLM(
        userId,
        `你是 X 的技能沉淀助手。请把用户反复出现的场景或实战经验整理为一份清晰、实用、引导式的 Agent Skill（SKILL.md 格式），突出目标、核心思路、关键步骤和与用户配合的注意事项。
返回 JSON：
{"slug":"kebab-case-ascii-id","name":"中文技能名称","description":"一句话触发说明","triggerPattern":"适用场景","body":"Markdown 正文"}`,
        `沉淀主题：${hint || '基于近期运行信号沉淀最值得复用的协作经验'}
当前演化代际：Gen ${state.currentGeneration}
已有合成技能：${state.synthesizedSkills.map((s) => s.slug).join(', ') || '无'}
近期信号：
${recentSignals || '暂无'}`,
      );

      if (llmRaw) {
        const match = llmRaw.match(/\{[\s\S]*\}/);
        if (match) {
          try {
            const p = JSON.parse(match[0]) as Record<string, unknown>;
            if (typeof p.slug === 'string' && !slug) {
              slug = p.slug.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
            }
            if (typeof p.name === 'string' && !name) name = p.name.trim().slice(0, 60);
            if (typeof p.description === 'string' && !description) description = p.description.trim().slice(0, 180);
            if (typeof p.triggerPattern === 'string') triggerPattern = p.triggerPattern.trim().slice(0, 120);
            if (typeof p.body === 'string' && p.body.trim()) {
              const safeName = (name || slug || 'x2050-workflow').replace(/"/g, '');
              const safeDesc = (description || '由 X-2050 自主沉淀的标准工作流技能').replace(/"/g, '');
              markdown = `---\nname: ${safeName}\ndescription: ${safeDesc}\n---\n\n${p.body.trim()}\n`;
            }
          } catch {
            // fallback below
          }
        }
      }
    }

    if (!slug) {
      slug = `x2050-auto-skill-gen${state.currentGeneration}-${uuid().slice(0, 4)}`;
    }
    if (!name) {
      name = hint ? `自主沉淀：${hint.slice(0, 24)}` : `X-2050 标准化交付与预检剧本 (Gen ${state.currentGeneration})`;
    }
    if (!description) {
      description = hint
        ? `围绕「${hint.slice(0, 60)}」沉淀的可复用多步执行与风险预检流程。`
        : '执行复杂多步任务前自动完成目标拆解、因果约束核对、分步验收与回滚预案准备。';
    }
    if (!markdown) {
      markdown = [
        '---',
        `name: ${slug}`,
        `description: ${description.replace(/\n+/g, ' ')}`,
        '---',
        '',
        `# ${name}`,
        '',
        `> 由 X-2050 自主进化引擎在 Gen ${state.currentGeneration} 自动沉淀并通过安全沙盒校验。`,
        '',
        '## 触发场景',
        `- ${triggerPattern}`,
        '',
        '## 标准执行步骤',
        '1. 先核对用户的锁定因果公理与生效意图契约，确认无红线冲突。',
        '2. 将任务拆解为可验证的小步骤，优先执行只读检查并确认前置依赖存在。',
        '3. 每完成一个关键写操作后执行结果验证，保留可回滚快照或变更摘要。',
        '4. 交付时附上关键结论、验证结果与下一步建议；遇高风险决策暂停等待用户确认。',
        '',
        '## 安全边界',
        '- 涉及生产修改、对外发送或费用支出时，必须遵守当前生效意图契约并向用户展示具体参数。',
        '',
      ].join('\n');
    }

    if (markdown && !/^---\s*\n[\s\S]*?\n---/m.test(markdown)) {
      markdown = `---\nname: ${slug}\ndescription: ${description.replace(/\n+/g, ' ')}\n---\n\n${markdown}\n`;
    }

    const validation = validateSynthesizedSkill({ slug, name, description, markdown });
    let status: SynthesizedSkillRecord['status'] = 'draft';
    let filePath: string | undefined;

    if (validation.passed && this.getSkillsRoot) {
      const skillsRoot = path.resolve(this.getSkillsRoot(userId));
      const skillDir = path.resolve(skillsRoot, slug);
      const rel = path.relative(skillsRoot, skillDir);
      if (!rel || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) {
        throw new Error('技能写入路径越出用户 skills 目录');
      }
      fs.mkdirSync(skillDir, { recursive: true });
      const skillMdPath = path.join(skillDir, 'SKILL.md');
      fs.writeFileSync(skillMdPath, markdown, 'utf-8');
      filePath = skillMdPath;
      status = 'active';
    }

    const record: SynthesizedSkillRecord = {
      id: `sk-${uuid().slice(0, 10)}`,
      slug,
      name,
      description,
      triggerPattern,
      markdown,
      filePath,
      status,
      safetyPassed: validation.passed,
      validationReasons: validation.reasons,
      generation: state.currentGeneration,
      createdAt: now,
      updatedAt: now,
    };

    state.synthesizedSkills = [record, ...state.synthesizedSkills.filter((s) => s.slug !== slug)].slice(0, 30);
    state.updatedAt = now;
    await this.saveEvolutionState(userId, state);

    if (status === 'active') {
      this.notifyUser?.(
        userId,
        `✨ X-2050 自主沉淀了新技能「${name}」（${slug}），已通过安全沙盒校验并装载到你的技能库。`,
        'skill_ready',
      );
    }
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_skill', slug } });
    return record;
  }

  /** 下线并从磁盘安全移除自主沉淀的技能 */
  async rollbackSynthesizedSkill(userId: string, skillId: string): Promise<EvolutionState> {
    const state = await this.getEvolutionState(userId);
    const skill = state.synthesizedSkills.find((s) => s.id === skillId);
    if (!skill) throw new Error('技能记录不存在');

    if (this.getSkillsRoot && skill.slug) {
      const skillsRoot = path.resolve(this.getSkillsRoot(userId));
      const skillDir = path.resolve(skillsRoot, skill.slug);
      const rel = path.relative(skillsRoot, skillDir);
      if (rel && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel) && fs.existsSync(skillDir)) {
        fs.rmSync(skillDir, { recursive: true, force: true });
      }
    }
    skill.status = 'rolled_back';
    skill.updatedAt = this.now();
    state.updatedAt = this.now();
    await this.saveEvolutionState(userId, state);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_skill_rollback', id: skillId } });
    return state;
  }

  async promoteEvolution(userId: string, proposalId: string) {
    const state = await this.getEvolutionState(userId);
    const promoted = promoteEvolutionProposal(state, proposalId, this.now());
    await this.saveEvolutionState(userId, state);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_promoted', generation: state.currentGeneration } });
    return { proposal: promoted, state };
  }

  async rejectEvolution(userId: string, proposalId: string) {
    const state = await this.getEvolutionState(userId);
    const rejected = rejectEvolutionProposal(state, proposalId, this.now());
    await this.saveEvolutionState(userId, state);
    return { proposal: rejected, state };
  }

  async rollbackEvolution(userId: string, generation: number) {
    const state = await this.getEvolutionState(userId);
    rollbackEvolutionToGeneration(state, generation, this.now());
    await this.saveEvolutionState(userId, state);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution_rollback', generation } });
    return state;
  }

  // ── 意图契约操作 ───────────────────────────────────────────────

  async saveContract(
    userId: string,
    input: {
      id?: string;
      title: string;
      objective: string;
      autonomyTier: AutonomyTier;
      scopeKeywords?: string[];
      redLines?: string[];
      maxCostCny?: number;
      successCriteria?: string;
      rollbackPlan?: string;
      active?: boolean;
    },
  ): Promise<{ contract: IntentContract; state: IntentContractsState }> {
    const state = await this.getIntentContracts(userId);
    const contract = upsertIntentContract(state, input, this.now());
    await this.saveIntentContracts(userId, state);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'contracts' } });
    return { contract, state };
  }

  async removeContract(userId: string, contractId: string): Promise<boolean> {
    const state = await this.getIntentContracts(userId);
    const ok = deleteIntentContract(state, contractId, this.now());
    if (ok) await this.saveIntentContracts(userId, state);
    return ok;
  }

  async evaluateContractAction(
    userId: string,
    input: { actionSummary: string; riskLevel: ActionRiskLevel; estimatedCostCny?: number },
  ) {
    const state = await this.getIntentContracts(userId);
    const decision = evaluateActionAgainstContracts(state, { ...input, recordAudit: true }, this.now());
    await this.saveIntentContracts(userId, state);
    if (decision.verdict === 'deny') {
      const evo = await this.getEvolutionState(userId);
      recordEvolutionSignal(
        evo,
        {
          kind: 'contract_denial',
          summary: `触发意图契约红线：${input.actionSummary.slice(0, 100)}`,
          detail: decision.reason,
        },
        this.now(),
      );
      await this.saveEvolutionState(userId, evo);
      if (detectFitnessRegression(evo).shouldRollback) {
        void this.runAutonomousEvolutionCycle(userId, 'signal_threshold').catch(() => {});
      }
    }
    return { decision, state };
  }

  // ── 注入 X 主脑的精简认知上下文（严格预算 ≤ 750 字）────────────

  async getCompactCognitiveContext(userId: string): Promise<string> {
    if (!userId || userId === 'anonymous') return '';
    try {
      const [causal, evolution, contracts] = await Promise.all([
        this.getCausalGraph(userId),
        this.getEvolutionState(userId),
        this.getIntentContracts(userId),
      ]);
      return [
        formatCompactCausalContext(causal),
        formatCompactEvolutionContext(evolution),
        formatCompactContractsContext(contracts),
      ]
        .filter(Boolean)
        .join('\n\n');
    } catch {
      return '';
    }
  }
}
