/**
 * X-2050 认知操作系统核心类型定义：
 * 1. 世界模型与反事实推演（WorldState / ForesightSimulation / AnticipationItem）
 * 2. 因果记忆图谱（CausalNode / CausalEdge / CausalConflict）
 * 3. 受控自我演化回路（EvolutionProposal / EvolutionGeneration / EvolutionEvaluation）
 * 4. 可验证意图契约与信任治理（IntentContract / ContractEvaluationResult）
 */

export const X2050_CAUSAL_GRAPH_KEY = 'x2050_causal_graph_v1';
export const X2050_EVOLUTION_KEY = 'x2050_evolution_v1';
export const X2050_CONTRACTS_KEY = 'x2050_intent_contracts_v1';
export const X2050_WORLD_KEY = 'x2050_world_model_v1';

// ── 1. 因果记忆图谱 ──────────────────────────────────────────────

export type CausalNodeType =
  | 'goal'
  | 'decision'
  | 'constraint'
  | 'preference'
  | 'event'
  | 'lesson';

export type CausalRelationType =
  | 'caused_by'
  | 'leads_to'
  | 'constrains'
  | 'supports'
  | 'supersedes'
  | 'conflicts_with';

export interface CausalNode {
  id: string;
  type: CausalNodeType;
  label: string;
  detail: string;
  /** 0.0 - 1.0，随时间或反证可衰减 */
  confidence: number;
  /** 锁定为核心公理/硬约束：不可被自动衰减，优先注入主脑上下文 */
  locked: boolean;
  tags: string[];
  evidence?: string[];
  createdAt: number;
  updatedAt: number;
}

export interface CausalEdge {
  id: string;
  fromId: string;
  toId: string;
  relation: CausalRelationType;
  rationale?: string;
  weight: number; // 0.0 - 1.0
  createdAt: number;
}

export interface CausalConflict {
  nodeId: string;
  nodeLabel: string;
  nodeType: CausalNodeType;
  matchedTerms: string[];
  severity: 'warning' | 'critical';
  explanation: string;
}

export interface CausalGraphState {
  version: 1;
  nodes: CausalNode[];
  edges: CausalEdge[];
  updatedAt: number;
}

// ── 2. 受控自我演化回路 ──────────────────────────────────────────

export type EvolutionCategory =
  | 'cognitive_rule'
  | 'workflow_playbook'
  | 'foresight_heuristic'
  | 'guardrail';

export type EvolutionStatus = 'proposed' | 'promoted' | 'rejected' | 'rolled_back';

export type EvolutionAutonomyMode = 'manual' | 'guarded_auto' | 'full_auto';

export interface EvolutionPolicy {
  mode: EvolutionAutonomyMode;
  /** 自动晋升所需的最低综合分（0.72 - 0.98，安全分始终要求 1.0） */
  minAutoPromoteScore: number;
  /** 24 小时内最多自动晋升代数，防止失控漂移 */
  maxAutoPromotionsPerDay: number;
  /** 两次自动进化周期的最小间隔（分钟） */
  cooldownMinutes: number;
  /** 检测到当前代际适应度明显退化时自动回滚 */
  autoRollbackEnabled: boolean;
  /** 检测到高频多步流程时自动沉淀并验证新 Skill */
  autoSkillSynthesis: boolean;
}

export type EvolutionSignalKind =
  | 'user_correction'
  | 'tool_failure'
  | 'task_success'
  | 'contract_denial'
  | 'living_reflection'
  | 'repeated_workflow';

export interface EvolutionSignal {
  id: string;
  kind: EvolutionSignalKind;
  summary: string;
  detail?: string;
  generation: number;
  consumed: boolean;
  createdAt: number;
}

export interface GenerationFitness {
  generation: number;
  totalRounds: number;
  cleanSuccessRounds: number;
  correctionRounds: number;
  toolFailureRounds: number;
  contractDenials: number;
  /** 0 - 100 综合适应度分 */
  fitnessScore: number;
  updatedAt: number;
}

export interface SynthesizedSkillRecord {
  id: string;
  slug: string;
  name: string;
  description: string;
  triggerPattern: string;
  markdown: string;
  filePath?: string;
  status: 'active' | 'draft' | 'rolled_back';
  safetyPassed: boolean;
  validationReasons: string[];
  generation: number;
  createdAt: number;
  updatedAt: number;
}

export interface EvolutionCycleRecord {
  at: number;
  trigger: 'heartbeat' | 'signal_threshold' | 'living_ai' | 'manual';
  outcome: 'promoted' | 'proposed' | 'rolled_back' | 'skill_synthesized' | 'noop';
  summary: string;
  generationAfter: number;
}

export interface EvolutionEvaluation {
  passed: boolean;
  overallScore: number; // 0.0 - 1.0
  safetyScore: number; // 0.0 - 1.0 (必须 = 1.0 才允许晋升)
  specificityScore: number;
  coherenceScore: number;
  concisenessScore: number;
  reasons: string[];
}

export interface EvolutionProposal {
  id: string;
  category: EvolutionCategory;
  title: string;
  hypothesis: string;
  ruleText: string;
  sourceEvidence: string;
  status: EvolutionStatus;
  evaluation: EvolutionEvaluation;
  promotedGeneration?: number;
  autoPromoted?: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface EvolutionGenerationSnapshot {
  generation: number;
  promotedProposalId: string;
  promotedTitle: string;
  activeRuleIds: string[];
  timestamp: number;
  note: string;
  autoPromoted?: boolean;
}

export interface EvolutionState {
  version: 1;
  currentGeneration: number;
  proposals: EvolutionProposal[];
  generations: EvolutionGenerationSnapshot[];
  policy: EvolutionPolicy;
  signals: EvolutionSignal[];
  fitnessByGen: Record<number, GenerationFitness>;
  synthesizedSkills: SynthesizedSkillRecord[];
  cycleLog: EvolutionCycleRecord[];
  lastAutoCycleAt?: number;
  updatedAt: number;
}

// ── 3. 可验证意图契约与信任治理 ──────────────────────────────────

export type AutonomyTier =
  | 'L1_ADVISORY'
  | 'L2_SIMULATE_APPROVE'
  | 'L3_BOUNDED_AUTONOMY'
  | 'L4_DELEGATED';

export type ActionRiskLevel = 'low' | 'medium' | 'high';

export interface IntentContract {
  id: string;
  title: string;
  objective: string;
  autonomyTier: AutonomyTier;
  /** 适用范围关键词（如 "邮件"、"代码"、"日报"、"消费"；为空表示全局通用） */
  scopeKeywords: string[];
  /** 明确禁止越过的红线关键词/规则 */
  redLines: string[];
  /** 单次/单日预算上限（人民币元，0 表示不允许产生任何费用） */
  maxCostCny: number;
  successCriteria: string;
  rollbackPlan: string;
  active: boolean;
  trustScore: number; // 0 - 100
  executionsCount: number;
  violationsCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface ContractAuditEntry {
  id: string;
  actionSummary: string;
  riskLevel: ActionRiskLevel;
  estimatedCostCny: number;
  verdict: 'allow' | 'require_approval' | 'deny';
  matchedContractId?: string;
  matchedContractTitle?: string;
  reason: string;
  timestamp: number;
}

export interface IntentContractsState {
  version: 1;
  contracts: IntentContract[];
  auditLog: ContractAuditEntry[];
  updatedAt: number;
}

// ── 4. 世界模型与反事实推演 ──────────────────────────────────────

export type ForesightTrajectoryStyle = 'conservative' | 'balanced' | 'bold';

export interface ForesightTrajectory {
  id: string;
  style: ForesightTrajectoryStyle;
  label: string;
  summary: string;
  steps: string[];
  expectedGain: string;
  sideEffects: string[];
  reversible: boolean;
  riskLevel: ActionRiskLevel;
  estimatedEffort: string;
  /** Selective Foresight 置信度（0.0 - 1.0），低于阈值自动标为低置信度过滤 */
  confidence: number;
  filteredOut: boolean;
  filterReason?: string;
}

export interface ForesightSimulation {
  id: string;
  goal: string;
  recommendedTrajectoryId: string;
  recommendationReason: string;
  trajectories: ForesightTrajectory[];
  causalConflicts: CausalConflict[];
  contractVerdict: {
    verdict: 'allow' | 'require_approval' | 'deny';
    reason: string;
    matchedContractTitle?: string;
  };
  generatedBy: 'llm' | 'deterministic';
  createdAt: number;
}

export interface AnticipationItem {
  id: string;
  horizon: '24h' | '72h' | '7d';
  category: 'risk' | 'opportunity' | 'preparation' | 'follow_up';
  title: string;
  rationale: string;
  preparedDraft: string;
  confidence: number;
  status: 'active' | 'accepted' | 'dismissed';
  createdAt: number;
}

export interface LiveWorldState {
  capturedAt: number;
  activeGoalsCount: number;
  openFollowUpsCount: number;
  activeWorkGroupsCount: number;
  waitingDecisionsCount: number;
  todayEventsCount: number;
  lockedAxiomsCount: number;
  activeContractsCount: number;
  evolutionGeneration: number;
  trustIndex: number; // 0 - 100
  highlights: string[];
  riskSignals: string[];
}

export interface WorldModelPersistedState {
  version: 1;
  simulations: ForesightSimulation[];
  anticipations: AnticipationItem[];
  updatedAt: number;
}

export interface X2050Overview {
  worldState: LiveWorldState;
  simulations: ForesightSimulation[];
  anticipations: AnticipationItem[];
  causalGraph: CausalGraphState;
  evolution: EvolutionState;
  contracts: IntentContractsState;
}
