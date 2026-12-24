/**
 * X-2050 认知操作系统 REST API（挂载于 /api/x2050）：
 * - GET    /overview
 * - POST   /simulate
 * - POST   /anticipate
 * - POST   /anticipations/:id/action
 * - POST   /causal/nodes
 * - DELETE /causal/nodes/:id
 * - POST   /causal/edges
 * - GET    /causal/trace/:id
 * - POST   /causal/conflicts
 * - POST   /evolution/diagnose
 * - POST   /evolution/propose
 * - POST   /evolution/:id/promote
 * - POST   /evolution/:id/reject
 * - POST   /evolution/rollback/:generation
 * - POST   /contracts
 * - PATCH  /contracts/:id
 * - DELETE /contracts/:id
 * - POST   /contracts/evaluate
 */

import { Router, type Request, type Response } from 'express';
import type { X2050Service } from '../x-2050/X2050Service.js';
import type {
  ActionRiskLevel,
  AutonomyTier,
  CausalNodeType,
  CausalRelationType,
  EvolutionAutonomyMode,
  EvolutionCategory,
} from '../x-2050/types.js';

function getUserId(req: Request): string | null {
  const uid = req.userId;
  if (!uid || uid === 'anonymous') return null;
  return uid;
}

const VALID_NODE_TYPES = new Set<CausalNodeType>(['goal', 'decision', 'constraint', 'preference', 'event', 'lesson']);
const VALID_RELATIONS = new Set<CausalRelationType>(['caused_by', 'leads_to', 'constrains', 'supports', 'supersedes', 'conflicts_with']);
const VALID_EVO_CATS = new Set<EvolutionCategory>(['cognitive_rule', 'workflow_playbook', 'foresight_heuristic', 'guardrail']);
const VALID_EVO_MODES = new Set<EvolutionAutonomyMode>(['manual', 'guarded_auto', 'full_auto']);
const VALID_TIERS = new Set<AutonomyTier>(['L1_ADVISORY', 'L2_SIMULATE_APPROVE', 'L3_BOUNDED_AUTONOMY', 'L4_DELEGATED']);
const VALID_RISKS = new Set<ActionRiskLevel>(['low', 'medium', 'high']);

export function createX2050Router(service: X2050Service): Router {
  const router = Router();

  router.get('/overview', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const overview = await service.getOverview(userId);
    return res.json(overview);
  });

  // ── 世界模型与推演 ─────────────────────────────────────────────

  router.post('/simulate', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
    if (!goal) return res.status(400).json({ error: '请输入要推演的目标或决策' });
    const riskLevel = VALID_RISKS.has(req.body?.riskLevel) ? (req.body.riskLevel as ActionRiskLevel) : undefined;
    const estimatedCostCny =
      typeof req.body?.estimatedCostCny === 'number' && Number.isFinite(req.body.estimatedCostCny)
        ? req.body.estimatedCostCny
        : undefined;
    try {
      const simulation = await service.simulateForesight(userId, { goal, riskLevel, estimatedCostCny });
      return res.status(201).json({ simulation });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '推演失败' });
    }
  });

  router.post('/anticipate', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const anticipations = await service.refreshAnticipations(userId);
    return res.json({ anticipations });
  });

  router.post('/anticipations/:id/action', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const action = req.body?.action;
    if (action !== 'accept' && action !== 'dismiss') {
      return res.status(400).json({ error: 'action 须为 accept 或 dismiss' });
    }
    const item = await service.actOnAnticipation(userId, String(req.params.id ?? ''), action);
    if (!item) return res.status(404).json({ error: '预判项不存在' });
    return res.json({ item });
  });

  // ── 因果记忆图谱 ───────────────────────────────────────────────

  router.post('/causal/nodes', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const type: CausalNodeType = VALID_NODE_TYPES.has(req.body?.type) ? req.body.type : 'decision';
    const label = typeof req.body?.label === 'string' ? req.body.label.trim() : '';
    if (!label) return res.status(400).json({ error: '节点标题不能为空' });
    try {
      const result = await service.recordCausalMemory(userId, {
        type,
        label,
        detail: typeof req.body?.detail === 'string' ? req.body.detail : undefined,
        confidence: typeof req.body?.confidence === 'number' ? req.body.confidence : undefined,
        locked: typeof req.body?.locked === 'boolean' ? req.body.locked : undefined,
        tags: Array.isArray(req.body?.tags) ? req.body.tags : undefined,
        evidence: Array.isArray(req.body?.evidence) ? req.body.evidence : undefined,
        linkToNodeId: typeof req.body?.linkToNodeId === 'string' ? req.body.linkToNodeId : undefined,
        relation: VALID_RELATIONS.has(req.body?.relation) ? (req.body.relation as CausalRelationType) : undefined,
        rationale: typeof req.body?.rationale === 'string' ? req.body.rationale : undefined,
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '写入因果节点失败' });
    }
  });

  router.post('/causal/edges', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const fromId = typeof req.body?.fromId === 'string' ? req.body.fromId.trim() : '';
    const toId = typeof req.body?.toId === 'string' ? req.body.toId.trim() : '';
    const relation = req.body?.relation as CausalRelationType;
    if (!fromId || !toId || !VALID_RELATIONS.has(relation)) {
      return res.status(400).json({ error: '缺少有效的起点、终点或关系类型' });
    }
    try {
      const result = await service.linkCausalNodes(userId, {
        fromId,
        toId,
        relation,
        rationale: typeof req.body?.rationale === 'string' ? req.body.rationale : undefined,
        weight: typeof req.body?.weight === 'number' ? req.body.weight : undefined,
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '连接因果边失败' });
    }
  });

  router.delete('/causal/nodes/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const ok = await service.removeCausalNode(userId, String(req.params.id ?? ''));
    if (!ok) return res.status(404).json({ error: '节点不存在' });
    return res.json({ ok: true });
  });

  router.get('/causal/trace/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const trace = await service.traceCausalNode(userId, String(req.params.id ?? ''));
    if (!trace) return res.status(404).json({ error: '节点不存在' });
    return res.json({ trace });
  });

  router.post('/causal/conflicts', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const text = typeof req.body?.text === 'string' ? req.body.text : '';
    const conflicts = await service.checkCausalConflicts(userId, text);
    return res.json({ conflicts });
  });

  // ── 受控自我演化 ───────────────────────────────────────────────

  router.post('/evolution/diagnose', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const proposal = await service.diagnoseAndProposeEvolution(userId);
    return res.status(201).json({ proposal });
  });

  router.post('/evolution/propose', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const category: EvolutionCategory = VALID_EVO_CATS.has(req.body?.category) ? req.body.category : 'cognitive_rule';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const ruleText = typeof req.body?.ruleText === 'string' ? req.body.ruleText.trim() : '';
    if (!title || !ruleText) return res.status(400).json({ error: '标题和规则内容不能为空' });
    try {
      const proposal = await service.submitEvolutionProposal(userId, {
        category,
        title,
        hypothesis: typeof req.body?.hypothesis === 'string' ? req.body.hypothesis : '',
        ruleText,
        sourceEvidence: typeof req.body?.sourceEvidence === 'string' ? req.body.sourceEvidence : undefined,
        autoPromoteIfPassed: Boolean(req.body?.autoPromoteIfPassed),
      });
      return res.status(201).json({ proposal });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '提交提案失败' });
    }
  });

  router.post('/evolution/:id/promote', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    try {
      const result = await service.promoteEvolution(userId, String(req.params.id ?? ''));
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '晋升失败' });
    }
  });

  router.post('/evolution/:id/reject', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    try {
      const result = await service.rejectEvolution(userId, String(req.params.id ?? ''));
      return res.json(result);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '拒绝失败' });
    }
  });

  router.post('/evolution/rollback/:generation', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const gen = Number(req.params.generation);
    if (!Number.isInteger(gen) || gen < 1) return res.status(400).json({ error: '无效的代际编号' });
    try {
      const state = await service.rollbackEvolution(userId, gen);
      return res.json({ state });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '回滚失败' });
    }
  });

  router.patch('/evolution/policy', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const body = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (VALID_EVO_MODES.has(body.mode)) patch.mode = body.mode;
    if (typeof body.minAutoPromoteScore === 'number' && Number.isFinite(body.minAutoPromoteScore)) {
      patch.minAutoPromoteScore = body.minAutoPromoteScore;
    }
    if (typeof body.maxAutoPromotionsPerDay === 'number' && Number.isFinite(body.maxAutoPromotionsPerDay)) {
      patch.maxAutoPromotionsPerDay = body.maxAutoPromotionsPerDay;
    }
    if (typeof body.cooldownMinutes === 'number' && Number.isFinite(body.cooldownMinutes)) {
      patch.cooldownMinutes = body.cooldownMinutes;
    }
    if (typeof body.autoRollbackEnabled === 'boolean') patch.autoRollbackEnabled = body.autoRollbackEnabled;
    if (typeof body.autoSkillSynthesis === 'boolean') patch.autoSkillSynthesis = body.autoSkillSynthesis;
    const state = await service.updateEvolutionPolicy(userId, patch);
    return res.json({ state });
  });

  router.post('/evolution/cycle', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    try {
      const record = await service.runAutonomousEvolutionCycle(userId, 'manual');
      const state = await service.getEvolutionState(userId);
      return res.json({ record, state });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '自主进化周期失败' });
    }
  });

  router.post('/evolution/synthesize-skill', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    try {
      const skill = await service.synthesizeSkillFromExperience(userId, {
        slug: typeof req.body?.slug === 'string' ? req.body.slug : undefined,
        name: typeof req.body?.name === 'string' ? req.body.name : undefined,
        description: typeof req.body?.description === 'string' ? req.body.description : undefined,
        focusHint: typeof req.body?.focusHint === 'string' ? req.body.focusHint : undefined,
        markdown: typeof req.body?.markdown === 'string' ? req.body.markdown : undefined,
      });
      const state = await service.getEvolutionState(userId);
      return res.status(201).json({ skill, state });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '沉淀技能失败' });
    }
  });

  router.post('/evolution/skills/:id/rollback', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    try {
      const state = await service.rollbackSynthesizedSkill(userId, String(req.params.id ?? ''));
      return res.json({ state });
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '下线技能失败' });
    }
  });

  // ── 意图契约与治理 ─────────────────────────────────────────────

  router.post('/contracts', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const objective = typeof req.body?.objective === 'string' ? req.body.objective.trim() : '';
    const autonomyTier: AutonomyTier = VALID_TIERS.has(req.body?.autonomyTier) ? req.body.autonomyTier : 'L2_SIMULATE_APPROVE';
    if (!title || !objective) return res.status(400).json({ error: '契约标题与委托目标不能为空' });
    try {
      const result = await service.saveContract(userId, {
        title,
        objective,
        autonomyTier,
        scopeKeywords: Array.isArray(req.body?.scopeKeywords) ? req.body.scopeKeywords : undefined,
        redLines: Array.isArray(req.body?.redLines) ? req.body.redLines : undefined,
        maxCostCny: typeof req.body?.maxCostCny === 'number' ? req.body.maxCostCny : undefined,
        successCriteria: typeof req.body?.successCriteria === 'string' ? req.body.successCriteria : undefined,
        rollbackPlan: typeof req.body?.rollbackPlan === 'string' ? req.body.rollbackPlan : undefined,
        active: typeof req.body?.active === 'boolean' ? req.body.active : true,
      });
      return res.status(201).json(result);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : '保存契约失败' });
    }
  });

  router.patch('/contracts/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const id = String(req.params.id ?? '');
    const current = await service.getIntentContracts(userId);
    const existing = current.contracts.find((c) => c.id === id);
    if (!existing) return res.status(404).json({ error: '契约不存在' });
    const result = await service.saveContract(userId, {
      id,
      title: typeof req.body?.title === 'string' ? req.body.title : existing.title,
      objective: typeof req.body?.objective === 'string' ? req.body.objective : existing.objective,
      autonomyTier: VALID_TIERS.has(req.body?.autonomyTier) ? req.body.autonomyTier : existing.autonomyTier,
      scopeKeywords: Array.isArray(req.body?.scopeKeywords) ? req.body.scopeKeywords : existing.scopeKeywords,
      redLines: Array.isArray(req.body?.redLines) ? req.body.redLines : existing.redLines,
      maxCostCny: typeof req.body?.maxCostCny === 'number' ? req.body.maxCostCny : existing.maxCostCny,
      successCriteria: typeof req.body?.successCriteria === 'string' ? req.body.successCriteria : existing.successCriteria,
      rollbackPlan: typeof req.body?.rollbackPlan === 'string' ? req.body.rollbackPlan : existing.rollbackPlan,
      active: typeof req.body?.active === 'boolean' ? req.body.active : existing.active,
    });
    return res.json(result);
  });

  router.delete('/contracts/:id', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const ok = await service.removeContract(userId, String(req.params.id ?? ''));
    if (!ok) return res.status(404).json({ error: '契约不存在' });
    return res.json({ ok: true });
  });

  router.post('/contracts/evaluate', async (req: Request, res: Response) => {
    const userId = getUserId(req);
    if (!userId) return res.status(401).json({ error: '请先登录' });
    const actionSummary = typeof req.body?.actionSummary === 'string' ? req.body.actionSummary.trim() : '';
    if (!actionSummary) return res.status(400).json({ error: '请输入待校验的动作描述' });
    const riskLevel: ActionRiskLevel = VALID_RISKS.has(req.body?.riskLevel) ? req.body.riskLevel : 'medium';
    const estimatedCostCny =
      typeof req.body?.estimatedCostCny === 'number' && Number.isFinite(req.body.estimatedCostCny)
        ? req.body.estimatedCostCny
        : 0;
    const result = await service.evaluateContractAction(userId, { actionSummary, riskLevel, estimatedCostCny });
    return res.json(result);
  });

  return router;
}
