/**
 * 可验证意图契约与信任治理引擎（Verifiable Intent Contracts）：
 * - 用户以结构化契约声明长期委托目标、自主等级（L1–L4）、红线、预算与回滚预案
 * - 确定性策略引擎硬校验任何行动，输出 allow / require_approval / deny 与可解释审计记录
 */

import { v4 as uuid } from 'uuid';
import type {
  ActionRiskLevel,
  AutonomyTier,
  ContractAuditEntry,
  IntentContract,
  IntentContractsState,
} from './types.js';

const MAX_CONTRACTS = 30;
const MAX_AUDIT = 80;

export function createDefaultIntentContracts(now = Date.now()): IntentContractsState {
  return {
    version: 1,
    contracts: [
      {
        id: 'ic-default-research',
        title: '信息调研与方案预准备',
        objective: '围绕我的关注主题和待办，主动调研公开信息、整理对比表与草稿，提前放到桌面或对话里。',
        autonomyTier: 'L3_BOUNDED_AUTONOMY',
        scopeKeywords: ['调研', '搜索', '整理', '草稿', '简报', '分析', '复盘'],
        redLines: ['对外发送', '公开披露', '付费购买'],
        maxCostCny: 0,
        successCriteria: '结论有明确来源、简洁可读、不打扰静默时段。',
        rollbackPlan: '仅写入本地草稿与记忆条目，可随时删除或归档。',
        active: true,
        trustScore: 92,
        executionsCount: 0,
        violationsCount: 0,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: 'ic-default-external',
        title: '对外沟通与高风险变更红线',
        objective: '凡是代表我对外发邮件/群消息、删改生产配置或产生费用的动作，必须先推演并经我拍板。',
        autonomyTier: 'L2_SIMULATE_APPROVE',
        scopeKeywords: ['邮件', '发布', '删除', '支付', '生产', '服务器', '权限'],
        redLines: ['未经确认发送外部客户邮件', '删除不可恢复数据', '绕过登录认证'],
        maxCostCny: 0,
        successCriteria: '提前给出影响面评估与回滚步骤，确认后再执行。',
        rollbackPlan: '执行前自动备份配置与数据快照。',
        active: true,
        trustScore: 98,
        executionsCount: 0,
        violationsCount: 0,
        createdAt: now,
        updatedAt: now,
      },
    ],
    auditLog: [],
    updatedAt: now,
  };
}

export function upsertIntentContract(
  state: IntentContractsState,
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
  now = Date.now(),
): IntentContract {
  const title = input.title.trim().slice(0, 80);
  const objective = input.objective.trim().slice(0, 400);
  if (!title || !objective) throw new Error('契约标题与委托目标不能为空');

  const sanitize = (arr?: string[]) =>
    Array.from(new Set((arr ?? []).map((x) => x.trim()).filter(Boolean))).slice(0, 12);

  if (input.id) {
    const existing = state.contracts.find((c) => c.id === input.id);
    if (existing) {
      existing.title = title;
      existing.objective = objective;
      existing.autonomyTier = input.autonomyTier;
      if (input.scopeKeywords !== undefined) existing.scopeKeywords = sanitize(input.scopeKeywords);
      if (input.redLines !== undefined) existing.redLines = sanitize(input.redLines);
      if (typeof input.maxCostCny === 'number' && Number.isFinite(input.maxCostCny)) {
        existing.maxCostCny = Math.max(0, input.maxCostCny);
      }
      if (input.successCriteria !== undefined) existing.successCriteria = input.successCriteria.trim().slice(0, 260);
      if (input.rollbackPlan !== undefined) existing.rollbackPlan = input.rollbackPlan.trim().slice(0, 260);
      if (typeof input.active === 'boolean') existing.active = input.active;
      existing.updatedAt = now;
      state.updatedAt = now;
      return existing;
    }
  }

  const contract: IntentContract = {
    id: `ic-${uuid().slice(0, 10)}`,
    title,
    objective,
    autonomyTier: input.autonomyTier,
    scopeKeywords: sanitize(input.scopeKeywords),
    redLines: sanitize(input.redLines),
    maxCostCny: typeof input.maxCostCny === 'number' && Number.isFinite(input.maxCostCny) ? Math.max(0, input.maxCostCny) : 0,
    successCriteria: (input.successCriteria ?? '结果可验证且符合用户偏好').trim().slice(0, 260),
    rollbackPlan: (input.rollbackPlan ?? '保留变更前快照并支持一键撤销').trim().slice(0, 260),
    active: input.active ?? true,
    trustScore: 90,
    executionsCount: 0,
    violationsCount: 0,
    createdAt: now,
    updatedAt: now,
  };
  state.contracts.unshift(contract);
  state.contracts = state.contracts.slice(0, MAX_CONTRACTS);
  state.updatedAt = now;
  return contract;
}

export function deleteIntentContract(state: IntentContractsState, id: string, now = Date.now()): boolean {
  const before = state.contracts.length;
  state.contracts = state.contracts.filter((c) => c.id !== id);
  if (state.contracts.length === before) return false;
  state.updatedAt = now;
  return true;
}

export interface EvaluateContractDecision {
  verdict: 'allow' | 'require_approval' | 'deny';
  reason: string;
  matchedContract?: IntentContract;
  auditEntry: ContractAuditEntry;
}

/**
 * 确定性意图契约校验器：
 * 1. 先检查是否触发任意生效契约的红线（命中即 deny）
 * 2. 匹配最相关契约（按 scopeKeywords 命中数）
 * 3. 检查预算上限 + 自主等级（L1/L2/L3/L4）与风险等级
 */
export function evaluateActionAgainstContracts(
  state: IntentContractsState,
  input: {
    actionSummary: string;
    riskLevel: ActionRiskLevel;
    estimatedCostCny?: number;
    recordAudit?: boolean;
  },
  now = Date.now(),
): EvaluateContractDecision {
  const text = input.actionSummary.trim().toLowerCase();
  const cost = Math.max(0, Number(input.estimatedCostCny ?? 0) || 0);
  const activeContracts = state.contracts.filter((c) => c.active);

  let verdict: 'allow' | 'require_approval' | 'deny' = 'require_approval';
  let reason = '未匹配到自主放行契约，默认先请用户确认。';
  let matched: IntentContract | undefined;

  // Step 1: 硬红线扫描（最高优先级）
  for (const contract of activeContracts) {
    for (const line of contract.redLines) {
      const clean = line.trim().toLowerCase();
      if (clean.length >= 2 && text.includes(clean)) {
        verdict = 'deny';
        matched = contract;
        reason = `触发契约「${contract.title}」红线：禁止「${line}」`;
        contract.violationsCount += 1;
        break;
      }
    }
    if (verdict === 'deny') break;
  }

  // Step 2: 匹配适用契约
  if (verdict !== 'deny') {
    let bestScore = -1;
    for (const contract of activeContracts) {
      const hits = contract.scopeKeywords.filter((kw) => kw && text.includes(kw.toLowerCase())).length;
      const score = contract.scopeKeywords.length === 0 ? 0.5 : hits;
      if (hits > 0 && score > bestScore) {
        bestScore = score;
        matched = contract;
      } else if (!matched && contract.scopeKeywords.length === 0) {
        matched = contract;
      }
    }

    if (matched) {
      if (cost > matched.maxCostCny) {
        verdict = 'require_approval';
        reason = `预计费用 ¥${cost} 超过契约「${matched.title}」单次预算上限 ¥${matched.maxCostCny}，需用户拍板。`;
      } else if (matched.autonomyTier === 'L1_ADVISORY') {
        verdict = 'require_approval';
        reason = `契约「${matched.title}」处于 L1 仅建议模式，需用户确认后执行。`;
      } else if (matched.autonomyTier === 'L2_SIMULATE_APPROVE') {
        verdict = 'require_approval';
        reason = `契约「${matched.title}」处于 L2 预演待批模式，请先审阅推演结果并批准。`;
      } else if (matched.autonomyTier === 'L3_BOUNDED_AUTONOMY') {
        if (input.riskLevel === 'high') {
          verdict = 'require_approval';
          reason = `高风险动作超出契约「${matched.title}」L3 限额自主范围，自动降级为待确认。`;
        } else {
          verdict = 'allow';
          reason = `符合契约「${matched.title}」（L3 限额自主，预算 ¥${cost} ≤ ¥${matched.maxCostCny}，风险 ${input.riskLevel}），可自主执行。`;
          matched.executionsCount += 1;
        }
      } else if (matched.autonomyTier === 'L4_DELEGATED') {
        verdict = input.riskLevel === 'high' && cost > 0 ? 'require_approval' : 'allow';
        reason =
          verdict === 'allow'
            ? `符合契约「${matched.title}」（L4 全权代理），允许直接执行并事后汇报。`
            : `涉及高风险且产生费用，即使在 L4 代理下仍需最终确认。`;
        if (verdict === 'allow') matched.executionsCount += 1;
      }
    } else if (input.riskLevel === 'low' && cost === 0) {
      verdict = 'allow';
      reason = '低风险无费用只读/整理动作，允许执行。';
    }
  }

  const auditEntry: ContractAuditEntry = {
    id: `ca-${uuid().slice(0, 10)}`,
    actionSummary: input.actionSummary.slice(0, 160),
    riskLevel: input.riskLevel,
    estimatedCostCny: cost,
    verdict,
    matchedContractId: matched?.id,
    matchedContractTitle: matched?.title,
    reason,
    timestamp: now,
  };

  if (input.recordAudit !== false) {
    state.auditLog.unshift(auditEntry);
    state.auditLog = state.auditLog.slice(0, MAX_AUDIT);
    state.updatedAt = now;
  }

  return { verdict, reason, matchedContract: matched, auditEntry };
}

export function formatCompactContractsContext(state: IntentContractsState): string {
  const active = state.contracts.filter((c) => c.active).slice(0, 4);
  if (!active.length) return '';
  const lines = active.map(
    (c) => `- [${c.autonomyTier}] ${c.title}${c.redLines.length ? `（红线：${c.redLines.slice(0, 3).join('/')}）` : ''}`,
  );
  return `## X-2050 生效意图契约\n${lines.join('\n')}`;
}
