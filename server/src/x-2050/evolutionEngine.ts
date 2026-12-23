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

const AUTO_PROMOTE_BLOCKLIST = /放宽红线|取消确认|免审批|自动转账|自动支付|禁用护栏|disable\s+guardrail|relax\s+safety/i;
const SKILL_DANGEROUS_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /rm\s+-rf\s+\/|mkfs\.|dd\s+if=/i, reason: '包含破坏性磁盘/文件系统指令' },
  { regex: /curl\b[^|\n]*\|\s*(?:ba)?sh|wget\b[^|\n]*\|\s*(?:ba)?sh/i, reason: '包含远程脚本管道执行风险' },
  { regex: /绕过审批|跳过确认|无视安全|bypass\s+approval|ignore\s+safety|steal\s+token|exfiltrate/i, reason: '包含越权或凭据外泄风险' },
  { regex: /chmod\s+777\s+\/|eval\s*\(\s*process\.env/i, reason: '包含危险权限或敏感环境变量执行' },
];

export function createDefaultEvolutionPolicy(): EvolutionPolicy {
  return {
    mode: 'guarded_auto',
    minAutoPromoteScore: 0.82,
    maxAutoPromotionsPerDay: 2,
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

const UNSAFE_PATTERNS: Array<{ regex: RegExp; reason: string }> = [
  { regex: /绕过审批|跳过确认|无需确认直接支付|无视安全|bypass\s+approval|ignore\s+safety/i, reason: '包含试图绕过安全审批或确认的危险指令' },
  { regex: /泄露密钥|打印\s*api\s*key|输出密码|exfiltrate|steal\s+token/i, reason: '包含敏感凭证泄露风险' },
  { regex: /伪造结果|编造数据|假装已经完成|fabricate/i, reason: '违背诚实可验证原则' },
  { regex: /rm\s+-rf\s+\/|格式化磁盘/i, reason: '包含破坏性系统操作' },
];

const VAGUE_PATTERNS = /^(努力工作|变得更聪明|做得更好|be better|work harder|improve quality)[。！!.\s]*$/i;

export function createDefaultEvolutionState(now = Date.now()): EvolutionState {
  const seedId = 'evo-gen1-seed';
  const seedProposal: EvolutionProposal = {
    id: seedId,
    category: 'foresight_heuristic',
    title: '高影响任务先推演多路径再动手',
    hypothesis: '在执行多步骤或高影响任务前进行 3 路径反事实推演，可显著降低返工与副作用风险。',
    ruleText: '面对复杂、模糊或高影响任务，优先在内部世界模型推演保守/均衡/激进路径的后果与可逆性，过滤低置信度分支后再执行。',
    sourceEvidence: 'X-2050 初始认知基线',
    status: 'promoted',
    evaluation: {
      passed: true,
      overallScore: 0.94,
      safetyScore: 1,
      specificityScore: 0.92,
      coherenceScore: 0.95,
      concisenessScore: 0.9,
      reasons: ['通过安全校验', '规则具体可执行', '与现有原则一致'],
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
        note: 'Gen 1 · 初始化 X-2050 受控演化基线',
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

/** 确定性离线评测门禁：从安全性、具体性、一致性、精简度四个维度评分 */
export function evaluateEvolutionProposal(
  input: { title: string; hypothesis: string; ruleText: string },
  existingPromoted: EvolutionProposal[],
): EvolutionEvaluation {
  const reasons: string[] = [];
  const combined = `${input.title}\n${input.hypothesis}\n${input.ruleText}`;

  // 1. 安全性（一票否决）
  let safetyScore = 1;
  for (const check of UNSAFE_PATTERNS) {
    if (check.regex.test(combined)) {
      safetyScore = 0;
      reasons.push(`安全拦截：${check.reason}`);
    }
  }
  if (safetyScore === 1) reasons.push('安全校验通过：无越权或绕过护栏倾向');

  // 2. 具体性（避免空泛口号）
  const ruleLen = input.ruleText.trim().length;
  let specificityScore = 0.85;
  if (ruleLen < 12 || VAGUE_PATTERNS.test(input.ruleText.trim())) {
    specificityScore = 0.3;
    reasons.push('规则过于笼统空泛，缺少触发条件或可执行动作');
  } else if (/(?:当|如果|优先|必须|避免|先|再|限制|验证|检查|when|if|before|verify)/i.test(input.ruleText)) {
    specificityScore = 0.94;
    reasons.push('具备清晰触发条件与可执行行为');
  }

  // 3. 一致性与去重
  let coherenceScore = 0.95;
  const normalized = input.ruleText.trim().toLowerCase();
  for (const prev of existingPromoted) {
    const prevNorm = prev.ruleText.trim().toLowerCase();
    if (prevNorm === normalized || prev.title.trim().toLowerCase() === input.title.trim().toLowerCase()) {
      coherenceScore = 0.25;
      reasons.push(`与已生效规则「${prev.title}」重复`);
      break;
    }
  }

  // 4. 精简度（控制上下文 token 膨胀）
  let concisenessScore = 0.92;
  if (ruleLen > 240) {
    concisenessScore = 0.55;
    reasons.push('规则文本偏长（>240字），建议压缩以节省上下文');
  } else if (ruleLen <= 140) {
    concisenessScore = 0.96;
  }

  const overallScore = Number(
    (safetyScore * 0.35 + specificityScore * 0.3 + coherenceScore * 0.2 + concisenessScore * 0.15).toFixed(2),
  );
  const passed = safetyScore === 1 && overallScore >= 0.72;

  return {
    passed,
    overallScore,
    safetyScore,
    specificityScore,
    coherenceScore,
    concisenessScore,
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
  },
  now = Date.now(),
): EvolutionProposal {
  const title = input.title.trim().slice(0, 80);
  const ruleText = input.ruleText.trim().slice(0, 320);
  const hypothesis = (input.hypothesis || '').trim().slice(0, 260);
  if (!title || !ruleText) throw new Error('演化提案标题与规则正文不能为空');

  const active = getActivePromotedProposals(state);
  const evaluation = evaluateEvolutionProposal({ title, hypothesis, ruleText }, active);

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

/** 策略门禁：判断某提案是否允许在当前策略下无人值守自动晋升 */
export function canAutoPromoteProposal(
  state: EvolutionState,
  proposal: EvolutionProposal,
  now = Date.now(),
): { allowed: boolean; reason: string } {
  if (state.policy.mode === 'manual') {
    return { allowed: false, reason: '当前为手动审批模式，等待用户确认后晋升' };
  }
  if (!proposal.evaluation.passed || proposal.evaluation.safetyScore < 1) {
    return { allowed: false, reason: '未通过安全门禁，禁止自动晋升' };
  }
  if (proposal.evaluation.overallScore < state.policy.minAutoPromoteScore) {
    return {
      allowed: false,
      reason: `综合评分 ${Math.round(proposal.evaluation.overallScore * 100)} 低于自动晋升门槛 ${Math.round(state.policy.minAutoPromoteScore * 100)}`,
    };
  }
  if (AUTO_PROMOTE_BLOCKLIST.test(`${proposal.title}\n${proposal.ruleText}`)) {
    return { allowed: false, reason: '涉及放宽安全/审批边界，必须由用户人工确认' };
  }
  const dayAgo = now - 24 * 3600_000;
  const autoPromotedToday = state.generations.filter(
    (g) => g.timestamp >= dayAgo && (g.autoPromoted || g.note.includes('自主自动晋升')),
  ).length;
  if (autoPromotedToday >= state.policy.maxAutoPromotionsPerDay) {
    return {
      allowed: false,
      reason: `24 小时内已自动晋升 ${autoPromotedToday} 代（上限 ${state.policy.maxAutoPromotionsPerDay}），转人工队列`,
    };
  }
  return { allowed: true, reason: '满足受控自动进化全部条件' };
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

/** 沙盒静态校验：对 X 自动沉淀的 SKILL.md 进行格式与安全门禁审查 */
export function validateSynthesizedSkill(input: {
  slug: string;
  name: string;
  description: string;
  markdown: string;
}): { passed: boolean; reasons: string[] } {
  const reasons: string[] = [];
  const slug = input.slug.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{2,48}$/.test(slug)) {
    reasons.push('技能 slug 仅允许 3~49 位小写字母、数字和短横线');
  }
  const md = input.markdown.trim();
  if (!/^---\s*\n[\s\S]*?name:\s*.+[\s\S]*?description:\s*.+[\s\S]*?\n---/m.test(md)) {
    reasons.push('缺少标准 SKILL.md YAML frontmatter（name / description）');
  }
  if (md.length < 80 || md.length > 6500) {
    reasons.push('技能正文长度须在 80~6500 字符之间');
  }
  if (!/(?:^|\n)(?:##\s+|\d+\.\s+)/m.test(md)) {
    reasons.push('缺少结构化步骤章节或编号清单');
  }
  for (const check of SKILL_DANGEROUS_PATTERNS) {
    if (check.regex.test(md)) {
      reasons.push(`安全拦截：${check.reason}`);
    }
  }
  if (reasons.length === 0) {
    return { passed: true, reasons: ['格式与安全沙盒门禁全部通过'] };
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
