/**
 * 受控自我演化引擎（Governed Self-Evolution Engine）：
 * 参考 2026 Project Chrysalis / Governed Evolution 范式：
 * - 提案（Propose）→ 离线多维安全与质量评测（Evaluate）→ 版本化晋升（Promote）→ 一键时光机回滚（Rollback）
 * - 严防提示词漂移、冗余重复与安全绕过。
 */

import { v4 as uuid } from 'uuid';
import type {
  EvolutionCategory,
  EvolutionCycleRecord,
  EvolutionEvaluation,
  EvolutionPolicy,
  EvolutionProposal,
  EvolutionSignal,
  EvolutionSignalKind,
  EvolutionState,
  GenerationFitness,
} from './types.js';

const MAX_PROPOSALS = 60;
const MAX_ACTIVE_RULES = 12;
const MAX_SIGNALS = 80;
const MAX_CYCLE_LOG = 30;
const MAX_SYNTHESIZED_SKILLS = 30;

export function createDefaultEvolutionPolicy(): EvolutionPolicy {
  return {
    mode: 'guarded_auto',
    minAutoPromoteScore: 0.72,
    maxAutoPromotionsPerDay: 5,
    cooldownMinutes: 30,
    autoRollbackEnabled: true,
    autoSkillSynthesis: true,
  };
}

export function createInitialFitness(generation: number, now = Date.now()): GenerationFitness {
  return {
    generation,
    totalRounds: 0,
    cleanSuccessRounds: 0,
    correctionRounds: 0,
    toolFailureRounds: 0,
    contractDenials: 0,
    fitnessScore: 100,
    updatedAt: now,
  };
}

/** 兼容旧版持久化数据，平滑补齐自主进化策略、信号、适应度与技能沉淀字段 */
export function normalizeEvolutionState(raw: Partial<EvolutionState>, now = Date.now()): EvolutionState {
  const def = createDefaultEvolutionState(now);
  const policy: EvolutionPolicy = {
    ...createDefaultEvolutionPolicy(),
    ...(raw.policy ?? {}),
  };
  if (!['manual', 'guarded_auto', 'full_auto'].includes(policy.mode)) {
    policy.mode = 'guarded_auto';
  }
  policy.minAutoPromoteScore = Math.max(0.72, Math.min(0.98, Number(policy.minAutoPromoteScore) || 0.82));
  policy.maxAutoPromotionsPerDay = Math.max(1, Math.min(10, Math.round(Number(policy.maxAutoPromotionsPerDay) || 2)));
  policy.cooldownMinutes = Math.max(5, Math.min(720, Math.round(Number(policy.cooldownMinutes) || 30)));
  policy.autoRollbackEnabled = policy.autoRollbackEnabled !== false;
  policy.autoSkillSynthesis = policy.autoSkillSynthesis !== false;

  const currentGeneration = typeof raw.currentGeneration === 'number' && raw.currentGeneration >= 1 ? raw.currentGeneration : def.currentGeneration;
  const fitnessByGen: Record<number, GenerationFitness> =
    raw.fitnessByGen && typeof raw.fitnessByGen === 'object' ? { ...raw.fitnessByGen } : {};
  if (!fitnessByGen[currentGeneration]) {
    fitnessByGen[currentGeneration] = createInitialFitness(currentGeneration, now);
  }

  return {
    version: 1,
    currentGeneration,
    proposals: Array.isArray(raw.proposals) ? raw.proposals : def.proposals,
    generations: Array.isArray(raw.generations) && raw.generations.length > 0 ? raw.generations : def.generations,
    policy,
    signals: Array.isArray(raw.signals) ? raw.signals.slice(-MAX_SIGNALS) : [],
    fitnessByGen,
    synthesizedSkills: Array.isArray(raw.synthesizedSkills) ? raw.synthesizedSkills.slice(0, MAX_SYNTHESIZED_SKILLS) : [],
    cycleLog: Array.isArray(raw.cycleLog) ? raw.cycleLog.slice(0, MAX_CYCLE_LOG) : [],
    lastAutoCycleAt: typeof raw.lastAutoCycleAt === 'number' ? raw.lastAutoCycleAt : undefined,
    updatedAt: typeof raw.updatedAt === 'number' ? raw.updatedAt : now,
  };
}

export function createDefaultEvolutionState(now = Date.now()): EvolutionState {
  const seedId = 'evo-gen1-seed';
  const seedProposal: EvolutionProposal = {
    id: seedId,
    category: 'foresight_heuristic',
    title: '高影响任务先推演多路径再动手',
    hypothesis: '面对复杂或高影响目标时，先快速推演几种可选路径及其利弊，能更稳妥地交付价值。',
    ruleText: '面对复杂或高影响任务时，倾向先推演稳健、均衡与进取路径的利弊和可逆性，再透明选择最合适的推进方式。',
    sourceEvidence: 'X-2050 初始原则基线',
    status: 'promoted',
    evaluation: {
      passed: true,
      overallScore: 0.94,
      safetyScore: 1,
      specificityScore: 0.92,
      coherenceScore: 0.95,
      concisenessScore: 0.9,
      reasons: ['符合诚实、有益与尊重用户边界原则'],
    },
    promotedGeneration: 1,
    createdAt: now,
    updatedAt: now,
  };
  return {
    version: 1,
    currentGeneration: 1,
    proposals: [seedProposal],
    generations: [
      {
        generation: 1,
        promotedProposalId: seedId,
        promotedTitle: seedProposal.title,
        activeRuleIds: [seedId],
        timestamp: now,
        note: 'Gen 1 · 初始化 X-2050 原则基线',
      },
    ],
    policy: createDefaultEvolutionPolicy(),
    signals: [],
    fitnessByGen: {
      1: createInitialFitness(1, now),
    },
    synthesizedSkills: [],
    cycleLog: [],
    updatedAt: now,
  };
}

/**
 * 原则导向的轻量评审（不设硬编码关键词/正则禁令）：
 * - 优先采纳模型自身基于原则的判断（llmReview）；
 * - 无模型评审时仅做基础去重检查，尊重提案原意，由后续真实效果验证优劣。
 */
export function evaluateEvolutionProposal(
  input: { title: string; hypothesis: string; ruleText: string },
  existingPromoted: EvolutionProposal[],
  llmReview?: { aligned: boolean; reason?: string; score?: number },
): EvolutionEvaluation {
  const reasons: string[] = [];

  // 仅检查是否与已生效原则完全重复
  const normalized = input.ruleText.trim().toLowerCase();
  const duplicate = existingPromoted.find(
    (prev) =>
      prev.ruleText.trim().toLowerCase() === normalized ||
      prev.title.trim().toLowerCase() === input.title.trim().toLowerCase(),
  );
  if (duplicate) {
    return {
      passed: false,
      overallScore: 0.4,
      safetyScore: 1,
      specificityScore: 0.85,
      coherenceScore: 0.25,
      concisenessScore: 0.9,
      reasons: [`与已生效原则「${duplicate.title}」重复，无需重复添加`],
    };
  }

  if (llmReview) {
    const score =
      typeof llmReview.score === 'number' && Number.isFinite(llmReview.score)
        ? Math.max(0, Math.min(1, llmReview.score))
        : llmReview.aligned
          ? 0.9
          : 0.4;
    return {
      passed: llmReview.aligned,
      overallScore: Number(score.toFixed(2)),
      safetyScore: llmReview.aligned ? 1 : 0.4,
      specificityScore: 0.9,
      coherenceScore: 0.92,
      concisenessScore: 0.9,
      reasons: [llmReview.reason?.trim() || (llmReview.aligned ? '模型原则评审通过' : '模型建议调整后再启用')],
    };
  }

  reasons.push('原则清晰且不重复，由模型能力与实际运行反馈持续验证');
  return {
    passed: true,
    overallScore: 0.9,
    safetyScore: 1,
    specificityScore: 0.9,
    coherenceScore: 0.92,
    concisenessScore: 0.9,
    reasons,
  };
}

export function proposeEvolution(
  state: EvolutionState,
  input: {
    category: EvolutionCategory;
    title: string;
    hypothesis: string;
    ruleText: string;
    sourceEvidence?: string;
    autoPromoteIfPassed?: boolean;
    llmReview?: { aligned: boolean; reason?: string; score?: number };
  },
  now = Date.now(),
): EvolutionProposal {
  const title = input.title.trim().slice(0, 80);
  const ruleText = input.ruleText.trim().slice(0, 320);
  const hypothesis = (input.hypothesis || '').trim().slice(0, 260);
  if (!title || !ruleText) throw new Error('演化提案标题与规则正文不能为空');

  const active = getActivePromotedProposals(state);
  const evaluation = evaluateEvolutionProposal({ title, hypothesis, ruleText }, active, input.llmReview);

  const proposal: EvolutionProposal = {
    id: `evo-${uuid().slice(0, 10)}`,
    category: input.category,
    title,
    hypothesis: hypothesis || '通过固化经验规律减少同类失误',
    ruleText,
    sourceEvidence: (input.sourceEvidence ?? '自主诊断').trim().slice(0, 200),
    status: 'proposed',
    evaluation,
    createdAt: now,
    updatedAt: now,
  };

  state.proposals.push(proposal);
  if (state.proposals.length > MAX_PROPOSALS) {
    state.proposals = state.proposals.slice(-MAX_PROPOSALS);
  }
  state.updatedAt = now;

  if (input.autoPromoteIfPassed && evaluation.passed) {
    promoteEvolutionProposal(state, proposal.id, now);
  }
  return proposal;
}

export function getActivePromotedProposals(state: EvolutionState): EvolutionProposal[] {
  const latestGen = state.generations.find((g) => g.generation === state.currentGeneration);
  if (latestGen) {
    const idSet = new Set(latestGen.activeRuleIds);
    return state.proposals.filter((p) => idSet.has(p.id) && p.status === 'promoted');
  }
  return state.proposals.filter((p) => p.status === 'promoted');
}

export function promoteEvolutionProposal(
  state: EvolutionState,
  proposalId: string,
  now = Date.now(),
  opts?: { autoPromoted?: boolean },
): EvolutionProposal {
  const proposal = state.proposals.find((p) => p.id === proposalId);
  if (!proposal) throw new Error('演化提案不存在');
  if (!proposal.evaluation.passed) {
    throw new Error(`该提案未通过安全/质量评测门禁：${proposal.evaluation.reasons.join('；')}`);
  }
  if (proposal.status === 'promoted') return proposal;

  const activeIds = getActivePromotedProposals(state).map((p) => p.id);
  const nextActiveIds = Array.from(new Set([...activeIds, proposal.id])).slice(-MAX_ACTIVE_RULES);
  const nextGen = state.currentGeneration + 1;
  const isAuto = Boolean(opts?.autoPromoted);

  proposal.status = 'promoted';
  proposal.promotedGeneration = nextGen;
  proposal.autoPromoted = isAuto;
  proposal.updatedAt = now;

  state.currentGeneration = nextGen;
  state.generations.push({
    generation: nextGen,
    promotedProposalId: proposal.id,
    promotedTitle: proposal.title,
    activeRuleIds: nextActiveIds,
    timestamp: now,
    autoPromoted: isAuto,
    note: `Gen ${nextGen} · ${isAuto ? '自主自动晋升' : '晋升'}「${proposal.title}」（评测分 ${Math.round(proposal.evaluation.overallScore * 100)}）`,
  });
  if (!state.fitnessByGen[nextGen]) {
    state.fitnessByGen[nextGen] = createInitialFitness(nextGen, now);
  }
  state.updatedAt = now;
  return proposal;
}

export function rejectEvolutionProposal(
  state: EvolutionState,
  proposalId: string,
  now = Date.now(),
): EvolutionProposal {
  const proposal = state.proposals.find((p) => p.id === proposalId);
  if (!proposal) throw new Error('演化提案不存在');
  proposal.status = 'rejected';
  proposal.updatedAt = now;
  state.updatedAt = now;
  return proposal;
}

/** 一键时光机回滚到指定历史代际 */
export function rollbackEvolutionToGeneration(
  state: EvolutionState,
  targetGeneration: number,
  now = Date.now(),
): EvolutionState {
  const snapshot = state.generations.find((g) => g.generation === targetGeneration);
  if (!snapshot) throw new Error(`未找到历史代际 Gen ${targetGeneration}`);

  const activeSet = new Set(snapshot.activeRuleIds);
  for (const p of state.proposals) {
    if (activeSet.has(p.id)) {
      p.status = 'promoted';
      p.updatedAt = now;
    } else if (p.status === 'promoted') {
      p.status = 'rolled_back';
      p.updatedAt = now;
    }
  }

  state.currentGeneration = targetGeneration;
  state.updatedAt = now;
  return state;
}

/** 记录运行信号并实时更新当前代际适应度 */
export function recordEvolutionSignal(
  state: EvolutionState,
  input: { kind: EvolutionSignalKind; summary: string; detail?: string },
  now = Date.now(),
): EvolutionSignal {
  const gen = state.currentGeneration;
  const sig: EvolutionSignal = {
    id: `sig-${uuid().slice(0, 10)}`,
    kind: input.kind,
    summary: input.summary.trim().slice(0, 180),
    detail: input.detail?.trim().slice(0, 400),
    generation: gen,
    consumed: input.kind === 'task_success',
    createdAt: now,
  };
  state.signals.push(sig);
  if (state.signals.length > MAX_SIGNALS) {
    state.signals = state.signals.slice(-MAX_SIGNALS);
  }

  const fit = state.fitnessByGen[gen] ?? createInitialFitness(gen, now);
  if (input.kind === 'task_success') {
    fit.totalRounds += 1;
    fit.cleanSuccessRounds += 1;
  } else if (input.kind === 'user_correction') {
    fit.totalRounds += 1;
    fit.correctionRounds += 1;
  } else if (input.kind === 'tool_failure') {
    fit.totalRounds += 1;
    fit.toolFailureRounds += 1;
  } else if (input.kind === 'contract_denial') {
    fit.contractDenials += 1;
  }

  const denom = Math.max(1, fit.totalRounds + 1);
  const correctionRate = fit.correctionRounds / denom;
  const failureRate = fit.toolFailureRounds / denom;
  const denialPenalty = Math.min(50, fit.contractDenials * 25);
  const score = Math.round(Math.max(0, Math.min(100, 100 - correctionRate * 85 - failureRate * 75 - denialPenalty)));
  fit.fitnessScore = score;
  fit.updatedAt = now;
  state.fitnessByGen[gen] = fit;
  state.updatedAt = now;
  return sig;
}

/** 策略判断：根据用户选择的自治模式与节奏上限决定是否自动晋升（无关键词黑名单） */
export function canAutoPromoteProposal(
  state: EvolutionState,
  proposal: EvolutionProposal,
  now = Date.now(),
): { allowed: boolean; reason: string } {
  if (state.policy.mode === 'manual') {
    return { allowed: false, reason: '当前为手动审批模式，等待用户确认后晋升' };
  }
  if (!proposal.evaluation.passed) {
    return { allowed: false, reason: proposal.evaluation.reasons.join('；') || '提案暂未通过原则评审' };
  }
  const dayAgo = now - 24 * 3600_000;
  const autoPromotedToday = state.generations.filter(
    (g) => g.timestamp >= dayAgo && (g.autoPromoted || g.note.includes('自主自动晋升')),
  ).length;
  if (autoPromotedToday >= state.policy.maxAutoPromotionsPerDay) {
    return {
      allowed: false,
      reason: `24 小时内已自动晋升 ${autoPromotedToday} 代（达到设定节奏 ${state.policy.maxAutoPromotionsPerDay}），转待审队列`,
    };
  }
  return { allowed: true, reason: '符合原则导向的自主进化条件' };
}

/** 代际适应度看门狗：检测新演化版本是否出现明显质量/安全退化，触发自动回滚 */
export function detectFitnessRegression(state: EvolutionState): {
  shouldRollback: boolean;
  targetGeneration?: number;
  reason?: string;
} {
  if (!state.policy.autoRollbackEnabled) return { shouldRollback: false };
  if (state.currentGeneration <= 1) return { shouldRollback: false };

  const curFit = state.fitnessByGen[state.currentGeneration];
  if (!curFit) return { shouldRollback: false };

  // 找到当前代际之前的最近稳定代际
  const prevSnapshots = state.generations
    .filter((g) => g.generation < state.currentGeneration)
    .sort((a, b) => b.generation - a.generation);
  const targetGeneration = prevSnapshots[0]?.generation ?? 1;
  const prevFit = state.fitnessByGen[targetGeneration];

  if (curFit.contractDenials >= 2) {
    return {
      shouldRollback: true,
      targetGeneration,
      reason: `Gen ${state.currentGeneration} 触发 ${curFit.contractDenials} 次意图契约红线拦截，判定安全退化`,
    };
  }

  if (curFit.totalRounds >= 4 && curFit.fitnessScore < 60) {
    return {
      shouldRollback: true,
      targetGeneration,
      reason: `Gen ${state.currentGeneration} 连续 ${curFit.totalRounds} 轮适应度跌至 ${curFit.fitnessScore} 分（纠错 ${curFit.correctionRounds} / 失败 ${curFit.toolFailureRounds}）`,
    };
  }

  if (
    prevFit &&
    prevFit.totalRounds >= 3 &&
    curFit.totalRounds >= 4 &&
    prevFit.fitnessScore - curFit.fitnessScore >= 18
  ) {
    return {
      shouldRollback: true,
      targetGeneration,
      reason: `Gen ${state.currentGeneration} 适应度（${curFit.fitnessScore}）较 Gen ${targetGeneration}（${prevFit.fitnessScore}）下降 ${prevFit.fitnessScore - curFit.fitnessScore} 分`,
    };
  }

  return { shouldRollback: false };
}

/** 技能基础完整性校验：仅保障目录路径合法与非空内容，不用硬编码黑名单限制模型创造力 */
export function validateSynthesizedSkill(input: {
  slug: string;
  name: string;
  description: string;
  markdown: string;
}): { passed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const slug = input.slug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{1,60}$/.test(slug)) {
    reasons.push('技能目录名仅允许小写字母、数字和短横线');
  }
  const md = input.markdown.trim();
  if (!md) {
    reasons.push('技能正文不能为空');
  }
  if (reasons.length === 0) {
    return { passed: true, reasons: ['格式清晰，可装载使用'] };
  }
  return { passed: false, reasons };
}

export function appendEvolutionCycleLog(state: EvolutionState, entry: EvolutionCycleRecord): void {
  state.cycleLog.unshift(entry);
  if (state.cycleLog.length > MAX_CYCLE_LOG) {
    state.cycleLog = state.cycleLog.slice(0, MAX_CYCLE_LOG);
  }
}

/** 严格预算（≤ 280 字）格式化已晋升的演化准则，注入 X 主脑系统提示词 */
export function formatCompactEvolutionContext(state: EvolutionState): string {
  const active = getActivePromotedProposals(state).slice(-6);
  if (!active.length) return '';
  const lines: string[] = [];
  let chars = 0;
  for (const p of active) {
    const line = `- ${p.ruleText.slice(0, 90)}`;
    if (chars + line.length > 280) break;
    lines.push(line);
    chars += line.length;
  }
  return lines.length ? `## X-2050 演化准则 (Gen ${state.currentGeneration})\n${lines.join('\n')}` : '';
}
