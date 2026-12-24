/**
 * X-2050 认知操作系统前端类型定义（与 server/src/x-2050/types.ts 保持一致）
 */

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
  confidence: number;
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
  weight: number;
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

export interface CausalTraceResult {
  focus: CausalNode;
  ancestors: Array<{ node: CausalNode; relation: CausalRelationType; depth: number; rationale?: string }>;
  descendants: Array<{ node: CausalNode; relation: CausalRelationType; depth: number; rationale?: string }>;
}

export type EvolutionCategory =
  | 'cognitive_rule'
  | 'workflow_playbook'
  | 'foresight_heuristic'
  | 'guardrail';

export type EvolutionStatus = 'proposed' | 'promoted' | 'rejected' | 'rolled_back';

export type EvolutionAutonomyMode = 'manual' | 'guarded_auto' | 'full_auto';

export interface EvolutionPolicy {
  mode: EvolutionAutonomyMode;
  minAutoPromoteScore: number;
  maxAutoPromotionsPerDay: number;
  cooldownMinutes: number;
  autoRollbackEnabled: boolean;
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
  overallScore: number;
  safetyScore: number;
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
  scopeKeywords: string[];
  redLines: string[];
  maxCostCny: number;
  successCriteria: string;
  rollbackPlan: string;
  active: boolean;
  trustScore: number;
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

export interface EvaluateContractDecision {
  verdict: 'allow' | 'require_approval' | 'deny';
  reason: string;
  matchedContract?: IntentContract;
  auditEntry: ContractAuditEntry;
}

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
  trustIndex: number;
  highlights: string[];
  riskSignals: string[];
}

export interface X2050Overview {
  worldState: LiveWorldState;
  simulations: ForesightSimulation[];
  anticipations: AnticipationItem[];
  causalGraph: CausalGraphState;
  evolution: EvolutionState;
  contracts: IntentContractsState;
}
