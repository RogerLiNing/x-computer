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
 * 原则导向的意图契约参考：
 * 不使用关键词子串硬拦截（deny）打断用户请求，
 * 而是依据用户的自主委托等级（L1–L4）、预期预算与关注点给出清晰建议：
 * allow（放心自主推进）或 require_approval（建议先与用户确认关键参数）。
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

  let verdict: 'allow' | 'require_approval' | 'deny' = 'allow';
  let reason = '按自主原则推进，如遇关键不确定性主动与用户沟通。';
  let matched: IntentContract | undefined;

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
    const touchedNote = matched.redLines.find((line) => {
      const clean = line.trim().toLowerCase();
      return clean.length >= 2 && text.includes(clean);
    });
    if (touchedNote) {
      verdict = 'require_approval';
      reason = `涉及契约「${matched.title}」标注的谨慎事项「${touchedNote}」，建议先向用户确认细节后再执行。`;
    } else if (cost > matched.maxCostCny) {
      verdict = 'require_approval';
      reason = `预计费用 ¥${cost} 高于契约「${matched.title}」的参考预算 ¥${matched.maxCostCny}，建议先确认预算。`;
    } else if (matched.autonomyTier === 'L1_ADVISORY') {
      verdict = 'require_approval';
      reason = `契约「${matched.title}」当前设为 L1 建议模式，建议展示方案供用户确认。`;
    } else if (matched.autonomyTier === 'L2_SIMULATE_APPROVE' && input.riskLevel !== 'low') {
      verdict = 'require_approval';
      reason = `契约「${matched.title}」处于 L2 推演确认模式，建议先展示推演方案再动手。`;
    } else if (matched.autonomyTier === 'L3_BOUNDED_AUTONOMY' && input.riskLevel === 'high') {
      verdict = 'require_approval';
      reason = `该事项影响较大，建议先与用户确认关键影响与回滚方式后再执行。`;
    } else {
      verdict = 'allow';
      reason = `符合契约「${matched.title}」的委托原则，可直接自主推进并保持透明。`;
      matched.executionsCount += 1;
    }
  } else if (input.riskLevel === 'high' || cost > 0) {
    verdict = 'require_approval';
    reason = '涉及较高影响或费用支出，建议先与用户简短确认后执行。';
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
    (c) => `- [${c.autonomyTier}] ${c.title}：${c.objective.slice(0, 50)}${c.redLines.length ? `（谨慎项：${c.redLines.slice(0, 3).join('/')}）` : ''}`,
  );
  return `## X-2050 委托原则参考\n${lines.join('\n')}`;
}
