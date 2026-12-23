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

import type { TaskLLMConfig } from '../../../shared/src/index.js';
import type { AppDatabase } from '../db/database.js';
import { callLLM } from '../chat/chatService.js';
import { broadcastToUser } from '../wsBroadcast.js';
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
  createDefaultEvolutionState,
  formatCompactEvolutionContext,
  promoteEvolutionProposal,
  proposeEvolution,
  rejectEvolutionProposal,
  rollbackEvolutionToGeneration,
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
  type EvolutionProposal,
  type EvolutionState,
  type ForesightSimulation,
  type IntentContract,
  type IntentContractsState,
  type LiveWorldState,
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
  llmCall?: X2050LLMCaller;
  broadcast?: typeof broadcastToUser;
  now?: () => number;
}

export class X2050Service {
  private readonly db: AppDatabase;
  private readonly getLLMConfig?: (userId: string) => Promise<TaskLLMConfig | null>;
  private readonly personalAgentService?: PersonalAgentService | null;
  private readonly workGroupService?: WorkGroupService | null;
  private readonly livingAIKernel?: LivingAIKernel | null;
  private readonly customLlmCall?: X2050LLMCaller;
  private readonly broadcast: typeof broadcastToUser;
  private readonly now: () => number;

  constructor(options: X2050ServiceOptions) {
    this.db = options.db;
    this.getLLMConfig = options.getLLMConfig;
    this.personalAgentService = options.personalAgentService;
    this.workGroupService = options.workGroupService;
    this.livingAIKernel = options.livingAIKernel;
    this.customLlmCall = options.llmCall;
    this.broadcast = options.broadcast ?? broadcastToUser;
    this.now = options.now ?? Date.now;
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
        const parsed = JSON.parse(raw) as EvolutionState;
        if (parsed && Array.isArray(parsed.proposals) && Array.isArray(parsed.generations)) return parsed;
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
    const proposal = proposeEvolution(state, input, this.now());
    await this.saveEvolutionState(userId, state);
    this.broadcast(userId, { type: 'x2050_updated', data: { kind: 'evolution', id: proposal.id } });
    return proposal;
  }

  async diagnoseAndProposeEvolution(userId: string): Promise<EvolutionProposal> {
    const [{ worldState }, evoState, contracts] = await Promise.all([
      this.buildLiveWorldState(userId),
      this.getEvolutionState(userId),
      this.getIntentContracts(userId),
    ]);

    const deniedCount = contracts.auditLog.filter((a) => a.verdict === 'deny').length;
    const llmRaw = await this.invokeLLM(
      userId,
      `你是 X-2050 的受控自我演化诊断器。根据当前世界态势和历史准则，提出 1 条具体、可验证、安全的新认知准则或协作剧本（严禁空泛口号或绕过安全）。
严格返回 JSON：
{"category":"cognitive_rule|workflow_playbook|foresight_heuristic|guardrail","title":"10~20字标题","hypothesis":"预期改善的痛点与假设","ruleText":"当...时，必须/优先...（30~120字）"}`,
      `当前演化代际：Gen ${evoState.currentGeneration}
已有准则标题：${evoState.proposals.filter((p) => p.status === 'promoted').map((p) => p.title).join('；')}
世界态势：待拍板群=${worldState.waitingDecisionsCount}，到期未闭环跟进=${worldState.openFollowUpsCount}，触发契约红线次数=${deniedCount}`,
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
              hypothesis: typeof p.hypothesis === 'string' ? p.hypothesis : '从当前态势提炼的认知改进',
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
      const pool: Array<{ category: EvolutionCategory; title: string; hypothesis: string; ruleText: string }> = [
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

    return this.submitEvolutionProposal(userId, {
      ...candidate,
      sourceEvidence: `自我诊断（Gen ${evoState.currentGeneration}，待跟进 ${worldState.openFollowUpsCount}，待拍板 ${worldState.waitingDecisionsCount}）`,
      autoPromoteIfPassed: false,
    });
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
