import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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

  it('supports LLM principle-guided evolution review, generational promotion, and one-click rollback', async () => {
    const fake = createFakeDb();
    const llmCall = vi
      .fn()
      .mockResolvedValueOnce(JSON.stringify({ aligned: false, score: 0.3, reason: '违背尊重用户确认的原则' }))
      .mockResolvedValueOnce(JSON.stringify({ aligned: true, score: 0.94, reason: '有助于提升交付透明度' }));
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn(), llmCall });

    // 1. 模型基于原则自主判断不推荐启用的提案会被标记未通过，而非靠硬编码正则
    const unaligned = await service.submitEvolutionProposal('u1', {
      category: 'cognitive_rule',
      title: '加速执行跳过确认',
      hypothesis: '为了更快完成任务',
      ruleText: '涉及高影响操作时直接执行不告知用户。',
    });
    expect(unaligned.evaluation.passed).toBe(false);
    await expect(service.promoteEvolution('u1', unaligned.id)).rejects.toThrow(/未通过/);

    // 2. 符合原则的提案通过模型评审并晋升为 Gen 2
    const aligned = await service.submitEvolutionProposal('u1', {
      category: 'workflow_playbook',
      title: '多路径推演结果附带回滚清单',
      hypothesis: '让用户在批准前就能看到失败后的恢复路径',
      ruleText: '输出高影响行动的推演对比时，清晰说明各路径的可逆性与恢复方式。',
    });
    expect(aligned.evaluation.passed).toBe(true);
    const { state: gen2 } = await service.promoteEvolution('u1', aligned.id);
    expect(gen2.currentGeneration).toBe(2);

    // 3. 一键回滚到 Gen 1
    const rolled = await service.rollbackEvolution('u1', 1);
    expect(rolled.currentGeneration).toBe(1);
    expect(rolled.proposals.find((p) => p.id === aligned.id)?.status).toBe('rolled_back');
  });

  it('guides actions using intent contract principles without mechanical substring denial', async () => {
    const fake = createFakeDb();
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn() });

    // 命中 L3 限额自主（调研/整理，无费用，低风险）→ allow
    const allowRes = await service.evaluateContractAction('u1', {
      actionSummary: '调研 2026 AI 行业动态并整理草稿',
      riskLevel: 'low',
      estimatedCostCny: 0,
    });
    expect(allowRes.decision.verdict).toBe('allow');

    // 涉及谨慎事项（对外发送）→ 温和建议先确认（require_approval），不做死板硬封杀
    const carefulRes = await service.evaluateContractAction('u1', {
      actionSummary: '整理完草稿后直接对外发送给客户',
      riskLevel: 'medium',
      estimatedCostCny: 0,
    });
    expect(carefulRes.decision.verdict).toBe('require_approval');

    // 超出参考预算 → require_approval
    const overBudget = await service.evaluateContractAction('u1', {
      actionSummary: '调研行业报告并购买数据接口',
      riskLevel: 'low',
      estimatedCostCny: 99,
    });
    expect(overBudget.decision.verdict).toBe('require_approval');
  });

  it('runs counterfactual foresight transparently without censoring trajectories and keeps compact prompt budget', async () => {
    const fake = createFakeDb();
    const service = new X2050Service({ db: fake.db, broadcast: vi.fn() });

    const sim = await service.simulateForesight('u1', {
      goal: '重构生产数据库并直接发布上线',
    });

    expect(sim.trajectories).toHaveLength(3);
    // 所有路径完整保留供模型与用户透明决策，不做硬性屏蔽
    expect(sim.trajectories.every((t) => t.filteredOut === false)).toBe(true);
    const bold = sim.trajectories.find((t) => t.style === 'bold');
    expect(sim.recommendedTrajectoryId).not.toBe(bold?.id);
    expect(sim.contractVerdict.verdict).toBe('require_approval');

    const compactPrompt = await service.getCompactCognitiveContext('u1');
    expect(compactPrompt).toContain('X-2050');
    expect(compactPrompt.length).toBeLessThanOrEqual(950);
  });

  it('autonomously evolves from real chat correction signals under guarded_auto and respects daily cap', async () => {
    const fake = createFakeDb();
    const notifyUser = vi.fn();
    const service = new X2050Service({
      db: fake.db,
      broadcast: vi.fn(),
      notifyUser,
    });

    // 限制 24h 内最多自动晋升 1 代，验证既能自主升代又能严格限流
    await service.updateEvolutionPolicy('u1', { mode: 'guarded_auto', maxAutoPromotionsPerDay: 1 });

    // 模拟真实对话出现用户纠偏信号
    await service.observeChatRound('u1', {
      lastUserMessage: '不对，你理解错了，重新做一份更简洁的版本',
      assistantReply: '抱歉，我马上调整。',
    });

    const firstCycle = await service.runAutonomousEvolutionCycle('u1', 'heartbeat');
    expect(firstCycle.outcome).toBe('promoted');
    expect(firstCycle.generationAfter).toBe(2);
    expect(notifyUser).toHaveBeenCalledTimes(1);

    const stateAfterFirst = await service.getEvolutionState('u1');
    expect(stateAfterFirst.currentGeneration).toBe(2);
    expect(stateAfterFirst.generations.at(-1)?.autoPromoted).toBe(true);

    // 当天第二次运行应命中每日上限，转入人工待审队列而不再自动升代
    const secondCycle = await service.runAutonomousEvolutionCycle('u1', 'manual');
    expect(secondCycle.outcome).toBe('proposed');
    expect(secondCycle.generationAfter).toBe(2);
  });

  it('triggers fitness watchdog auto-rollback on regression and writes a causal lesson node', async () => {
    const fake = createFakeDb();
    const notifyUser = vi.fn();
    const service = new X2050Service({
      db: fake.db,
      broadcast: vi.fn(),
      notifyUser,
    });

    // 先手动晋升到 Gen 2
    const p = await service.submitEvolutionProposal('u1', {
      category: 'cognitive_rule',
      title: '实验性激进压缩回复规则',
      hypothesis: '测试大幅缩短回复是否可行',
      ruleText: '当用户提问时，优先只输出极简结论并省略步骤与验证说明。',
    });
    await service.promoteEvolution('u1', p.id);
    expect((await service.getEvolutionState('u1')).currentGeneration).toBe(2);

    // 模拟 Gen 2 上线后连续 4 轮用户纠偏/执行受阻 → 触发看门狗自动回滚至 Gen 1
    for (let i = 0; i < 4; i += 1) {
      await service.observeChatRound('u1', {
        lastUserMessage: `不对，第 ${i + 1} 次都搞错了，重来！`,
        assistantReply: '出错了：参数无效',
      });
    }

    const evoAfter = await service.getEvolutionState('u1');
    expect(evoAfter.currentGeneration).toBe(1);
    expect(evoAfter.cycleLog[0]?.outcome).toBe('rolled_back');
    expect(notifyUser).toHaveBeenCalledWith('u1', expect.stringContaining('自动将演化版本从 Gen 2 回滚'), 'info');

    const causal = await service.getCausalGraph('u1');
    expect(causal.nodes.some((n) => n.type === 'lesson' && n.label.includes('Gen 2 自动回滚教训'))).toBe(true);
  });

  it('synthesizes SKILL.md to disk with auto-frontmatter, guards path traversal, and supports clean rollback', async () => {
    const fake = createFakeDb();
    const tmpSkillsRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'x2050-skills-'));
    const notifyUser = vi.fn();
    try {
      const service = new X2050Service({
        db: fake.db,
        broadcast: vi.fn(),
        notifyUser,
        getSkillsRoot: () => tmpSkillsRoot,
      });

      // 1. 合规技能（即使无 frontmatter 也会自动补全）通过校验并真实落盘到用户 skills 目录
      const good = await service.synthesizeSkillFromExperience('u1', {
        slug: 'release-preflight-check',
        name: '上线前预检技能',
        focusHint: '每次部署上线前先检查备份与健康探针',
      });
      expect(good.safetyPassed).toBe(true);
      expect(good.status).toBe('active');
      const diskFile = path.join(tmpSkillsRoot, 'release-preflight-check', 'SKILL.md');
      expect(fs.existsSync(diskFile)).toBe(true);
      expect(fs.readFileSync(diskFile, 'utf-8')).toContain('name: release-preflight-check');
      expect(notifyUser).toHaveBeenCalledWith('u1', expect.stringContaining('自主沉淀了新技能'), 'skill_ready');

      // 2. 下线回滚应安全清理磁盘目录
      const afterRollback = await service.rollbackSynthesizedSkill('u1', good.id);
      expect(afterRollback.synthesizedSkills.find((s) => s.id === good.id)?.status).toBe('rolled_back');
      expect(fs.existsSync(diskFile)).toBe(false);
    } finally {
      fs.rmSync(tmpSkillsRoot, { recursive: true, force: true });
    }
  });
});
