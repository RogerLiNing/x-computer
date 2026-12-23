/**
 * 世界模型与反事实推演引擎（World Model & Selective Foresight）：
 * - 在行动前模拟 3 条反事实路径（保守稳健 / 均衡推进 / 激进突破）
 * - Selective Foresight：过滤低于置信度阈值的不可靠推演分支
 * - 主动预判（Anticipation）：基于实时世界状态生成未来 24–72h 行动预案与草稿
 */

import { v4 as uuid } from 'uuid';
import type {
  ActionRiskLevel,
  AnticipationItem,
  CausalConflict,
  ForesightSimulation,
  ForesightTrajectory,
  ForesightTrajectoryStyle,
  LiveWorldState,
  WorldModelPersistedState,
} from './types.js';

export const SELECTIVE_FORESIGHT_MIN_CONFIDENCE = 0.55;

export function createDefaultWorldModelState(now = Date.now()): WorldModelPersistedState {
  return {
    version: 1,
    simulations: [],
    anticipations: [],
    updatedAt: now,
  };
}

function extractJson(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export function applySelectiveForesight(
  trajectories: ForesightTrajectory[],
  hasCriticalConflict: boolean,
): { trajectories: ForesightTrajectory[]; recommendedId: string; reason: string } {
  const evaluated = trajectories.map((t) => {
    const clampedConf = Math.max(0, Math.min(1, Number.isFinite(t.confidence) ? t.confidence : 0.6));
    let filteredOut = clampedConf < SELECTIVE_FORESIGHT_MIN_CONFIDENCE;
    let filterReason = filteredOut
      ? `置信度 ${(clampedConf * 100).toFixed(0)}% 低于 Selective Foresight 阈值（55%），已自动过滤以防幻觉决策`
      : undefined;

    if (!filteredOut && hasCriticalConflict && !t.reversible && t.riskLevel === 'high') {
      filteredOut = true;
      filterReason = '命中因果硬约束且该路径不可逆、高风险，已自动屏蔽';
    }

    return {
      ...t,
      confidence: Number(clampedConf.toFixed(2)),
      filteredOut,
      filterReason,
    };
  });

  const viable = evaluated.filter((t) => !t.filteredOut);
  const pool = viable.length > 0 ? viable : evaluated;

  // 综合评分：置信度 + 可逆性加权 - 高风险惩罚
  const scoreOf = (t: ForesightTrajectory) =>
    t.confidence * 0.6 + (t.reversible ? 0.25 : 0) + (t.riskLevel === 'low' ? 0.15 : t.riskLevel === 'medium' ? 0.08 : -0.1);

  const best = [...pool].sort((a, b) => scoreOf(b) - scoreOf(a))[0] ?? evaluated[0]!;
  const reason =
    viable.length === 0
      ? `所有路径均低于高把握阈值，建议先补充信息并优先采用相对稳妥的「${best.label}」。`
      : `经 Selective Foresight 过滤 ${evaluated.length - viable.length} 条低把握分支后，「${best.label}」在置信度（${Math.round(best.confidence * 100)}%）与${best.reversible ? '完全可逆' : '可控风险'}之间取得最优平衡。`;

  return { trajectories: evaluated, recommendedId: best.id, reason };
}

export function buildDeterministicTrajectories(
  goal: string,
  hasConflict: boolean,
): ForesightTrajectory[] {
  const shortGoal = goal.trim().slice(0, 60);
  const highRiskHint = /删除|清空|生产|部署|发布|支付|群发|重构|迁移/i.test(goal);

  return [
    {
      id: `traj-cons-${uuid().slice(0, 6)}`,
      style: 'conservative',
      label: '稳健沙盒验证路径',
      summary: `围绕「${shortGoal}」先做只读调研、影响面盘点与备份草案，经确认后再执行真实变更。`,
      steps: [
        '盘点现有状态、依赖与历史因果约束，列出风险清单',
        '在隔离沙盒或草稿区生成可执行方案与回滚脚本',
        '向你呈现关键差异与验证结果，拍板后再落地',
      ],
      expectedGain: '零破坏风险、100% 可回滚，建立完整审计轨迹',
      sideEffects: ['多一轮确认，交付耗时略增'],
      reversible: true,
      riskLevel: 'low',
      estimatedEffort: '约 3–5 分钟',
      confidence: 0.91,
      filteredOut: false,
    },
    {
      id: `traj-bal-${uuid().slice(0, 6)}`,
      style: 'balanced',
      label: '多智能体协同推进路径',
      summary: `由 X 主管拉起专家小组并行调研与产出草案，自动完成质检后再提交最终交付。`,
      steps: [
        '拆解子目标并匹配对应领域 Bot 好友并行执行',
        '由 Chief 验收员交叉核验事实、边界与契约合规性',
        '汇总成可立即执行的成果包并推送到桌面/IM',
      ],
      expectedGain: '速度与质量兼顾，自动过滤细节疏漏',
      sideEffects: ['消耗略多模型 Token', highRiskHint ? '涉及敏感节点时会自动暂停等待你拍板' : '需少量协调时间'],
      reversible: true,
      riskLevel: highRiskHint || hasConflict ? 'medium' : 'low',
      estimatedEffort: '约 2–4 分钟',
      confidence: hasConflict ? 0.78 : 0.86,
      filteredOut: false,
    },
    {
      id: `traj-bold-${uuid().slice(0, 6)}`,
      style: 'bold',
      label: '一步到位直达路径',
      summary: `跳过中间草案直接一步执行「${shortGoal}」，追求最短路径与最快上线。`,
      steps: [
        '直接调用核心执行工具落地目标变更',
        '事后输出执行摘要与结果检查',
      ],
      expectedGain: '耗时最短，一步直达结果',
      sideEffects: highRiskHint
        ? ['若假设偏差可能影响线上状态或产生不可逆副作用']
        : ['缺少多视角复核，边界场景可能遗漏'],
      reversible: !highRiskHint,
      riskLevel: highRiskHint ? 'high' : 'medium',
      estimatedEffort: '约 1 分钟',
      confidence: highRiskHint || hasConflict ? 0.46 : 0.68,
      filteredOut: false,
    },
  ];
}

export async function runForesightSimulation(params: {
  goal: string;
  worldState: LiveWorldState;
  causalContext: string;
  causalConflicts: CausalConflict[];
  contractVerdict: ForesightSimulation['contractVerdict'];
  invokeLLM?: (systemPrompt: string, userPrompt: string) => Promise<string | null>;
  now?: number;
}): Promise<ForesightSimulation> {
  const now = params.now ?? Date.now();
  const hasCriticalConflict = params.causalConflicts.some((c) => c.severity === 'critical');
  let rawTrajectories: ForesightTrajectory[] | null = null;
  let generatedBy: 'llm' | 'deterministic' = 'deterministic';

  if (params.invokeLLM) {
    const sys = `你是 X-2050 的世界模型反事实推演引擎。
请针对用户的目标，在执行前模拟 3 条不同策略路径（conservative、balanced、bold），预测每条路径的真实收益、副作用、可逆性、风险等级与置信度。
严格只返回 JSON 对象（无额外文本）：
{
  "trajectories": [
    {
      "style": "conservative" | "balanced" | "bold",
      "label": "路径简短标题（6~14字）",
      "summary": "一句话概述该路径（20~60字）",
      "steps": ["步骤1", "步骤2", "步骤3"],
      "expectedGain": "主要收益（15~40字）",
      "sideEffects": ["潜在副作用或成本"],
      "reversible": true,
      "riskLevel": "low" | "medium" | "high",
      "estimatedEffort": "如 2~3 分钟",
      "confidence": 0.85
    }
  ]
}`;
    const userPrompt = `待推演目标：${params.goal}
当前世界态势：活跃目标 ${params.worldState.activeGoalsCount}，待跟进 ${params.worldState.openFollowUpsCount}，待拍板群 ${params.worldState.waitingDecisionsCount}，今日日程 ${params.worldState.todayEventsCount}
${params.causalContext}
检测到的因果冲突：${params.causalConflicts.map((c) => c.explanation).join('；') || '无'}
意图契约判定：${params.contractVerdict.verdict}（${params.contractVerdict.reason}）`;

    try {
      const llmReply = await params.invokeLLM(sys, userPrompt);
      const parsed = extractJson(llmReply);
      if (parsed && Array.isArray(parsed.trajectories) && parsed.trajectories.length >= 2) {
        const validStyles = new Set<ForesightTrajectoryStyle>(['conservative', 'balanced', 'bold']);
        const validRisks = new Set<ActionRiskLevel>(['low', 'medium', 'high']);
        const mapped: ForesightTrajectory[] = [];
        for (const item of parsed.trajectories.slice(0, 3)) {
          if (!item || typeof item !== 'object') continue;
          const r = item as Record<string, unknown>;
          const style: ForesightTrajectoryStyle = validStyles.has(r.style as ForesightTrajectoryStyle)
            ? (r.style as ForesightTrajectoryStyle)
            : mapped.length === 0
              ? 'conservative'
              : mapped.length === 1
                ? 'balanced'
                : 'bold';
          const riskLevel: ActionRiskLevel = validRisks.has(r.riskLevel as ActionRiskLevel)
            ? (r.riskLevel as ActionRiskLevel)
            : 'medium';
          const label = typeof r.label === 'string' && r.label.trim() ? r.label.trim().slice(0, 32) : `${style} 路径`;
          const summary = typeof r.summary === 'string' && r.summary.trim() ? r.summary.trim().slice(0, 160) : '';
          if (!summary) continue;
          mapped.push({
            id: `traj-${style}-${uuid().slice(0, 6)}`,
            style,
            label,
            summary,
            steps: Array.isArray(r.steps)
              ? r.steps.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 5)
              : ['评估现状', '推进执行', '验证结果'],
            expectedGain: typeof r.expectedGain === 'string' ? r.expectedGain.trim().slice(0, 100) : '推进目标完成',
            sideEffects: Array.isArray(r.sideEffects)
              ? r.sideEffects.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).slice(0, 3)
              : [],
            reversible: r.reversible !== false,
            riskLevel,
            estimatedEffort: typeof r.estimatedEffort === 'string' ? r.estimatedEffort.trim().slice(0, 30) : '约 2–5 分钟',
            confidence: typeof r.confidence === 'number' ? r.confidence : Number(r.confidence) || 0.72,
            filteredOut: false,
          });
        }
        if (mapped.length >= 2) {
          rawTrajectories = mapped;
          generatedBy = 'llm';
        }
      }
    } catch {
      // fallback to deterministic trajectories
    }
  }

  const baseTrajectories = rawTrajectories ?? buildDeterministicTrajectories(params.goal, hasCriticalConflict);
  const selective = applySelectiveForesight(baseTrajectories, hasCriticalConflict);

  return {
    id: `sim-${uuid().slice(0, 10)}`,
    goal: params.goal.trim().slice(0, 300),
    recommendedTrajectoryId: selective.recommendedId,
    recommendationReason: selective.reason,
    trajectories: selective.trajectories,
    causalConflicts: params.causalConflicts,
    contractVerdict: params.contractVerdict,
    generatedBy,
    createdAt: now,
  };
}

/** 基于当前实时世界态势生成未来 24–72h 的主动预判与先行草案 */
export function synthesizeAnticipationsFromWorld(
  world: LiveWorldState,
  hints: {
    waitingGroupTitles: string[];
    openFollowUpTitles: string[];
    todayEventTitles: string[];
    watchTopics: string[];
  },
  now = Date.now(),
): AnticipationItem[] {
  const items: AnticipationItem[] = [];

  if (hints.waitingGroupTitles.length > 0) {
    const top = hints.waitingGroupTitles[0]!;
    items.push({
      id: `ant-wait-${uuid().slice(0, 8)}`,
      horizon: '24h',
      category: 'risk',
      title: `项目群「${top}」正等待你的关键拍板`,
      rationale: '阻塞超过数小时会导致协作上下文陈旧，及时拍板可让 Bot 团队立即恢复推进。',
      preparedDraft: `请帮我总结项目群「${top}」当前需要拍板的选项、利弊对比和你的推荐决定。`,
      confidence: 0.95,
      status: 'active',
      createdAt: now,
    });
  }

  if (hints.todayEventTitles.length > 0) {
    const ev = hints.todayEventTitles[0]!;
    items.push({
      id: `ant-cal-${uuid().slice(0, 8)}`,
      horizon: '24h',
      category: 'preparation',
      title: `提前准备今日日程「${ev}」的会前简报`,
      rationale: '结合历史记忆与相关文档提前生成议程要点与可能被问到的问题清单。',
      preparedDraft: `请结合我的历史记忆与文件，为今天的「${ev}」整理一份 1 页会前准备清单和核心发言要点。`,
      confidence: 0.88,
      status: 'active',
      createdAt: now,
    });
  }

  if (hints.openFollowUpTitles.length > 0) {
    const fu = hints.openFollowUpTitles[0]!;
    items.push({
      id: `ant-fu-${uuid().slice(0, 8)}`,
      horizon: '24h',
      category: 'follow_up',
      title: `推进待跟进事项「${fu}」的先行草稿`,
      rationale: `当前有 ${hints.openFollowUpTitles.length} 项未闭环跟进，提前起草可执行下一步能显著降低拖延成本。`,
      preparedDraft: `针对待跟进事项「${fu}」，先帮我推演最佳推进路径，并起草可直接发出的跟进消息或行动清单。`,
      confidence: 0.86,
      status: 'active',
      createdAt: now,
    });
  }

  if (hints.watchTopics.length > 0) {
    const topic = hints.watchTopics[0]!;
    items.push({
      id: `ant-opp-${uuid().slice(0, 8)}`,
      horizon: '72h',
      category: 'opportunity',
      title: `追踪关注主题「${topic}」的 72 小时前沿动态`,
      rationale: '持续扫描你长期关注领域的最新变化，提炼值得立即行动的机会点。',
      preparedDraft: `请联网调研「${topic}」最近一周最重要的 3 条动态，并评估对我的工作有什么可直接借力的机会。`,
      confidence: 0.8,
      status: 'active',
      createdAt: now,
    });
  }

  if (items.length === 0) {
    items.push({
      id: `ant-evo-${uuid().slice(0, 8)}`,
      horizon: '72h',
      category: 'opportunity',
      title: '运行一次 X-2050 认知体检与自我演化诊断',
      rationale: '当前待办与阻塞较少，适合回顾近期任务与对话，沉淀新的因果公理与认知准则。',
      preparedDraft: '请复盘我最近的工作重点与习惯，提炼 2 条值得固化的因果约束和 1 条提升协作效率的演化建议。',
      confidence: 0.82,
      status: 'active',
      createdAt: now,
    });
  }

  return items.slice(0, 5);
}
