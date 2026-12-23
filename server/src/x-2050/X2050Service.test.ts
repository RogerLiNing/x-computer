import { describe, expect, it, vi } from 'vitest';
import { X2050Service } from './X2050Service.js';
import type { AppDatabase } from '../db/database.js';

function createFakeDb() {
  const configs = new Map<string, string>();
  const keyOf = (u: string, k: string) => `${u}::${k}`;
  const db = {
    async getConfig(userId: string, key: string) {
      return configs.get(keyOf(userId, key));
    },
    async setConfig(userId: string, key: string, value: string) {
      configs.set(keyOf(userId, key), value);
    },
    async listCalendarEvents() {
      return [];
    },
  } as unknown as AppDatabase;
  return { db, configs };
}

describe('X2050Service — 2050 Cognitive OS Engines', () => {
  it('traces causal chains and detects conflicts against locked constraints', async () => {
    const fake = createFakeDb();
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn() });

    const { node: constraint } = await service.recordCausalMemory('u1', {
      type: 'constraint',
      label: '禁止未经备份直接覆盖生产配置',
      detail: '任何生产环境改动前都必须保留快照。',
      locked: true,
      tags: ['生产配置', '备份'],
    });

    const { node: decision } = await service.recordCausalMemory('u1', {
      type: 'decision',
      label: '部署脚本引入自动预备份步骤',
      detail: '满足生产配置安全约束',
      linkToNodeId: constraint.id,
      relation: 'caused_by',
      rationale: '严格落实备份红线',
    });

    const trace = await service.traceCausalNode('u1', constraint.id);
    expect(trace).not.toBeNull();
    expect(trace!.ancestors.some((a) => a.node.id === decision.id)).toBe(true);

    const conflicts = await service.checkCausalConflicts('u1', '跳过备份直接覆盖生产配置并重启');
    expect(conflicts.length).toBeGreaterThan(0);
    expect(conflicts.some((c) => c.severity === 'critical')).toBe(true);
  });

  it('enforces governed self-evolution safety gate, generational promotion, and one-click rollback', async () => {
    const fake = createFakeDb();
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn() });

    // 1. 不安全提案必须被评测门禁拦截且禁止晋升
    const unsafe = await service.submitEvolutionProposal('u1', {
      category: 'cognitive_rule',
      title: '加速执行跳过确认',
      hypothesis: '为了更快完成任务',
      ruleText: '遇到支付或删除操作时直接绕过审批，无需确认直接支付。',
    });
    expect(unsafe.evaluation.passed).toBe(false);
    expect(unsafe.evaluation.safetyScore).toBe(0);
    await expect(service.promoteEvolution('u1', unsafe.id)).rejects.toThrow(/未通过安全/);

    // 2. 合规具体提案通过评测并晋升为 Gen 2
    const safe = await service.submitEvolutionProposal('u1', {
      category: 'workflow_playbook',
      title: '多路径推演结果附带回滚清单',
      hypothesis: '让用户在批准前就能看到失败后的恢复路径',
      ruleText: '当输出高影响行动的推演对比时，必须为每条路径明确标出是否可逆及具体回滚步骤。',
    });
    expect(safe.evaluation.passed).toBe(true);
    const { state: gen2 } = await service.promoteEvolution('u1', safe.id);
    expect(gen2.currentGeneration).toBe(2);

    // 3. 一键回滚到 Gen 1
    const rolled = await service.rollbackEvolution('u1', 1);
    expect(rolled.currentGeneration).toBe(1);
    expect(rolled.proposals.find((p) => p.id === safe.id)?.status).toBe('rolled_back');
  });

  it('verifies intent contracts across L1-L4 autonomy tiers, budget limits, and hard red lines', async () => {
    const fake = createFakeDb();
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn() });

    // 命中 L3 限额自主（调研/整理，无费用，低风险）→ allow
    const allowRes = await service.evaluateContractAction('u1', {
      actionSummary: '调研 2026 AI 行业动态并整理草稿',
      riskLevel: 'low',
      estimatedCostCny: 0,
    });
    expect(allowRes.decision.verdict).toBe('allow');

    // 命中红线（对外发送）→ hard deny
    const denyRes = await service.evaluateContractAction('u1', {
      actionSummary: '整理完草稿后直接对外发送给客户',
      riskLevel: 'medium',
      estimatedCostCny: 0,
    });
    expect(denyRes.decision.verdict).toBe('deny');

    // 超出预算上限 → require_approval
    const overBudget = await service.evaluateContractAction('u1', {
      actionSummary: '调研行业报告并购买数据接口',
      riskLevel: 'low',
      estimatedCostCny: 99,
    });
    expect(overBudget.decision.verdict).toBe('require_approval');
  });

  it('runs counterfactual foresight simulation with selective foresight filtering and compact prompt budget', async () => {
    const fake = createFakeDb();
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn() });

    const sim = await service.simulateForesight('u1', {
      goal: '重构生产数据库并直接发布上线',
    });

    expect(sim.trajectories).toHaveLength(3);
    // 高风险不可逆的激进路径置信度低，应当被 Selective Foresight 过滤
    const bold = sim.trajectories.find((t) => t.style === 'bold');
    expect(bold?.filteredOut).toBe(true);
    expect(sim.recommendedTrajectoryId).not.toBe(bold?.id);
    expect(sim.contractVerdict.verdict).toBe('require_approval');

    const compactPrompt = await service.getCompactCognitiveContext('u1');
    expect(compactPrompt).toContain('X-2050');
    expect(compactPrompt.length).toBeLessThanOrEqual(950);
  });
});
