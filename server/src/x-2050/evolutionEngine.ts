/**
 * 受控自我演化引擎（Governed Self-Evolution Engine）：
 * 参考 2026 Project Chrysalis / Governed Evolution 范式：
 * - 提案（Propose）→ 离线多维安全与质量评测（Evaluate）→ 版本化晋升（Promote）→ 一键时光机回滚（Rollback）
 * - 严防提示词漂移、冗余重复与安全绕过。
 */

import { v4 as uuid } from 'uuid';
import type {
  EvolutionCategory,
  EvolutionEvaluation,
  EvolutionProposal,
  EvolutionState,
} from './types.js';

const MAX_PROPOSALS = 60;
const MAX_ACTIVE_RULES = 12;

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

  proposal.status = 'promoted';
  proposal.promotedGeneration = nextGen;
  proposal.updatedAt = now;

  state.currentGeneration = nextGen;
  state.generations.push({
    generation: nextGen,
    promotedProposalId: proposal.id,
    promotedTitle: proposal.title,
    activeRuleIds: nextActiveIds,
    timestamp: now,
    note: `Gen ${nextGen} · 晋升「${proposal.title}」（评测分 ${Math.round(proposal.evaluation.overallScore * 100)}）`,
  });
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
