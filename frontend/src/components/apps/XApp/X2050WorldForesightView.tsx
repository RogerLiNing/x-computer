import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Compass,
  Filter,
  GitBranch,
  Loader2,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import { api } from '@/utils/api';
import type {
  ActionRiskLevel,
  AnticipationItem,
  ForesightSimulation,
  ForesightTrajectory,
  X2050Overview,
} from '@/types/x2050';

interface Props {
  overview: X2050Overview;
  onMutated: () => Promise<void> | void;
  onHandoffToChat: (promptText: string) => void;
  initialSimGoal?: string;
  onConsumeInitialSimGoal?: () => void;
}

const CATEGORY_META: Record<AnticipationItem['category'], { label: string; cls: string }> = {
  risk: { label: '风险预警', cls: 'bg-rose-500/15 text-rose-300 border-rose-500/30' },
  opportunity: { label: '机会窗口', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  preparation: { label: '事前筹备', cls: 'bg-cyan-500/15 text-cyan-300 border-cyan-500/30' },
  follow_up: { label: '承诺跟进', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
};

const STYLE_META: Record<ForesightTrajectory['style'], { badge: string; accent: string }> = {
  conservative: { badge: '稳健路径', accent: 'text-emerald-300 border-emerald-500/30 bg-emerald-500/10' },
  balanced: { badge: '平衡路径', accent: 'text-cyan-300 border-cyan-500/30 bg-cyan-500/10' },
  bold: { badge: '激进路径', accent: 'text-violet-300 border-violet-500/30 bg-violet-500/10' },
};

const RISK_LABEL: Record<ActionRiskLevel, string> = {
  low: '低风险',
  medium: '中风险',
  high: '高风险',
};

const VERDICT_META = {
  allow: {
    label: '契约允许自主执行',
    cls: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200',
    icon: ShieldCheck,
  },
  require_approval: {
    label: '需用户确认后执行',
    cls: 'border-amber-500/30 bg-amber-500/10 text-amber-200',
    icon: AlertTriangle,
  },
  deny: {
    label: '触发契约红线 · 已拦截',
    cls: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
    icon: ShieldAlert,
  },
} as const;

export function X2050WorldForesightView({
  overview,
  onMutated,
  onHandoffToChat,
  initialSimGoal,
  onConsumeInitialSimGoal,
}: Props) {
  const { worldState, simulations, anticipations } = overview;

  const [goalInput, setGoalInput] = useState('');
  const [riskSelect, setRiskSelect] = useState<'' | ActionRiskLevel>('');
  const [costInput, setCostInput] = useState('');
  const [simulating, setSimulating] = useState(false);
  const [refreshingAntic, setRefreshingAntic] = useState(false);
  const [actingId, setActingId] = useState<string | null>(null);
  const [selectedSimId, setSelectedSimId] = useState<string | null>(simulations[0]?.id ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedSimId && simulations.length > 0) {
      setSelectedSimId(simulations[0]!.id);
    } else if (selectedSimId && !simulations.some((s) => s.id === selectedSimId)) {
      setSelectedSimId(simulations[0]?.id ?? null);
    }
  }, [simulations, selectedSimId]);

  const runSimulation = async (overrideGoal?: string) => {
    const goal = (overrideGoal ?? goalInput).trim();
    if (!goal || simulating) return;
    setSimulating(true);
    setError(null);
    try {
      const parsedCost = costInput.trim() === '' ? undefined : Number(costInput);
      const res = await api.x2050Simulate({
        goal,
        riskLevel: riskSelect || undefined,
        estimatedCostCny: parsedCost !== undefined && Number.isFinite(parsedCost) ? parsedCost : undefined,
      });
      setSelectedSimId(res.simulation.id);
      if (!overrideGoal) setGoalInput('');
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '推演失败');
    } finally {
      setSimulating(false);
    }
  };

  useEffect(() => {
    if (initialSimGoal && initialSimGoal.trim()) {
      setGoalInput(initialSimGoal.trim());
      onConsumeInitialSimGoal?.();
      void runSimulation(initialSimGoal.trim());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSimGoal]);

  const activeSim: ForesightSimulation | null = useMemo(
    () => simulations.find((s) => s.id === selectedSimId) ?? simulations[0] ?? null,
    [simulations, selectedSimId],
  );

  const activeAnticipations = useMemo(
    () => anticipations.filter((a) => a.status === 'active'),
    [anticipations],
  );

  const handleRefreshAnticipations = async () => {
    if (refreshingAntic) return;
    setRefreshingAntic(true);
    setError(null);
    try {
      await api.x2050RefreshAnticipations();
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '刷新主动预判失败');
    } finally {
      setRefreshingAntic(false);
    }
  };

  const handleAnticipationAction = async (item: AnticipationItem, action: 'accept' | 'dismiss') => {
    setActingId(item.id);
    setError(null);
    try {
      await api.x2050ActOnAnticipation(item.id, action);
      await onMutated();
      if (action === 'accept') {
        onHandoffToChat(
          `[采纳 X-2050 预判 · ${item.horizon}] ${item.title}\n建议执行方案：\n${item.preparedDraft}`,
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败');
    } finally {
      setActingId(null);
    }
  };

  const handleAdoptTrajectory = (sim: ForesightSimulation, traj: ForesightTrajectory) => {
    const stepsText = traj.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n');
    const prompt = [
      `[按 X-2050 推演路径执行] 目标：${sim.goal}`,
      `选定路径：${traj.label}（置信度 ${Math.round(traj.confidence * 100)}%，${traj.reversible ? '可回滚' : '不可逆'}）`,
      `核心策略：${traj.summary}`,
      `执行步骤：\n${stepsText}`,
      traj.sideEffects.length ? `需规避的副作用：${traj.sideEffects.join('；')}` : '',
      '请先核对当前约束并开始推进，遇到需拍板节点时暂停请示。',
    ]
      .filter(Boolean)
      .join('\n');
    onHandoffToChat(prompt);
  };

  const VerdictIcon = activeSim ? VERDICT_META[activeSim.contractVerdict.verdict].icon : ShieldCheck;

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
      {/* 1. Live World Telemetry Strip */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/60 px-3 py-2">
          <div className="text-[10px] text-desktop-muted">认知演化代际</div>
          <div className="mt-0.5 text-base font-semibold text-violet-300">Gen {worldState.evolutionGeneration}</div>
          <div className="text-[10px] text-desktop-muted/70">受控自进化版本</div>
        </div>
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/60 px-3 py-2">
          <div className="text-[10px] text-desktop-muted">委托信任指数</div>
          <div className="mt-0.5 text-base font-semibold text-emerald-300">{worldState.trustIndex}%</div>
          <div className="text-[10px] text-desktop-muted/70">{worldState.activeContractsCount} 份生效契约</div>
        </div>
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/60 px-3 py-2">
          <div className="text-[10px] text-desktop-muted">因果公理锁定</div>
          <div className="mt-0.5 text-base font-semibold text-amber-300">{worldState.lockedAxiomsCount}</div>
          <div className="text-[10px] text-desktop-muted/70">硬约束优先注入</div>
        </div>
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/60 px-3 py-2">
          <div className="text-[10px] text-desktop-muted">多 Bot 项目群</div>
          <div className="mt-0.5 text-base font-semibold text-cyan-300">
            {worldState.activeWorkGroupsCount}
            {worldState.waitingDecisionsCount > 0 && (
              <span className="ml-1.5 text-[11px] text-rose-300">({worldState.waitingDecisionsCount} 待拍板)</span>
            )}
          </div>
          <div className="text-[10px] text-desktop-muted/70">协同推进中</div>
        </div>
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/60 px-3 py-2">
          <div className="text-[10px] text-desktop-muted">待闭环承诺</div>
          <div className="mt-0.5 text-base font-semibold text-desktop-text">{worldState.openFollowUpsCount}</div>
          <div className="text-[10px] text-desktop-muted/70">今日日程 {worldState.todayEventsCount} 项</div>
        </div>
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/60 px-3 py-2">
          <div className="text-[10px] text-desktop-muted">持续自主目标</div>
          <div className="mt-0.5 text-base font-semibold text-desktop-text">{worldState.activeGoalsCount}</div>
          <div className="text-[10px] text-desktop-muted/70">生命循环持续感知</div>
        </div>
      </section>

      {/* Risk signals & highlights */}
      {(worldState.riskSignals.length > 0 || worldState.highlights.length > 0) && (
        <section className="rounded-xl border border-desktop-border bg-desktop-surface/40 px-3 py-2.5 flex flex-col sm:flex-row sm:items-center gap-2 justify-between">
          <div className="flex flex-wrap items-center gap-1.5">
            {worldState.riskSignals.map((sig, i) => (
              <span
                key={`risk-${i}`}
                className="inline-flex items-center gap-1 rounded-full border border-rose-500/40 bg-rose-500/15 px-2.5 py-0.5 text-[11px] text-rose-200"
              >
                <AlertTriangle className="w-3 h-3 shrink-0" />
                {sig}
              </span>
            ))}
            {worldState.highlights.map((hl, i) => (
              <span
                key={`hl-${i}`}
                className="inline-flex items-center gap-1 rounded-full border border-white/10 bg-white/5 px-2.5 py-0.5 text-[11px] text-desktop-text/85"
              >
                <Compass className="w-3 h-3 text-cyan-300 shrink-0" />
                {hl}
              </span>
            ))}
          </div>
          <span className="text-[10px] text-desktop-muted shrink-0">
            态势快照 {new Date(worldState.capturedAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
          </span>
        </section>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2. Counterfactual Foresight Sandbox */}
      <section className="rounded-xl border border-cyan-500/25 bg-gradient-to-br from-cyan-500/[0.06] via-desktop-surface/60 to-violet-500/[0.04] p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
              <GitBranch className="w-4 h-4 text-cyan-300" />
              反事实多路径推演沙盒（World Model + Selective Foresight）
            </h3>
            <p className="text-[11px] text-desktop-muted mt-0.5">
              在行动前平行推演「稳健 / 平衡 / 激进」3 条世界线，自动对照因果公理与意图契约并过滤低置信幻觉路径。
            </p>
          </div>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void runSimulation();
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="text"
            value={goalInput}
            onChange={(e) => setGoalInput(e.target.value)}
            placeholder="输入你准备做的关键决策或复杂目标，例如：重构线上部署流程并切换新架构…"
            className="flex-1 rounded-lg border border-white/15 bg-black/25 px-3 py-2 text-xs text-desktop-text placeholder:text-desktop-muted/60 outline-none focus:border-cyan-400/50"
          />
          <select
            value={riskSelect}
            onChange={(e) => setRiskSelect(e.target.value as '' | ActionRiskLevel)}
            className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-2 text-xs text-desktop-text outline-none"
            title="预估风险级别"
          >
            <option value="">自动识别风险</option>
            <option value="low">低风险</option>
            <option value="medium">中风险</option>
            <option value="high">高风险</option>
          </select>
          <input
            type="number"
            min="0"
            step="10"
            value={costInput}
            onChange={(e) => setCostInput(e.target.value)}
            placeholder="预估费用 ¥"
            className="w-28 rounded-lg border border-white/15 bg-black/25 px-2.5 py-2 text-xs text-desktop-text placeholder:text-desktop-muted/60 outline-none"
          />
          <button
            type="submit"
            disabled={simulating || !goalInput.trim()}
            className="rounded-lg bg-cyan-500/85 hover:bg-cyan-500 disabled:opacity-50 px-3.5 py-2 text-xs font-medium text-slate-950 flex items-center justify-center gap-1.5 shrink-0 transition-colors"
          >
            {simulating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            {simulating ? '推演中…' : '推演 3 条路径'}
          </button>
        </form>

        {/* Recent simulation selector */}
        {simulations.length > 1 && (
          <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
            <span className="text-[10px] text-desktop-muted shrink-0">历史推演：</span>
            {simulations.slice(0, 6).map((sim) => (
              <button
                key={sim.id}
                type="button"
                onClick={() => setSelectedSimId(sim.id)}
                className={`rounded-full px-2.5 py-0.5 text-[10px] border truncate max-w-[180px] transition-colors ${
                  activeSim?.id === sim.id
                    ? 'border-cyan-400/50 bg-cyan-500/20 text-cyan-200'
                    : 'border-white/10 bg-white/5 text-desktop-muted hover:text-desktop-text'
                }`}
                title={sim.goal}
              >
                {sim.goal}
              </button>
            ))}
          </div>
        )}

        {/* Active Simulation Result */}
        {activeSim ? (
          <div className="space-y-2.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-white/10 bg-black/20 px-3 py-2">
              <div className="min-w-0">
                <div className="text-xs font-medium text-desktop-text">推演目标：{activeSim.goal}</div>
                <div className="text-[11px] text-cyan-200/90 mt-0.5">
                  推荐理由：{activeSim.recommendationReason}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <span className="rounded-full border border-white/15 bg-white/5 px-2 py-0.5 text-[10px] text-desktop-muted">
                  {activeSim.generatedBy === 'llm' ? 'LLM 推演引擎' : '确定性回退引擎'}
                </span>
                <span
                  className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-medium ${
                    VERDICT_META[activeSim.contractVerdict.verdict].cls
                  }`}
                  title={activeSim.contractVerdict.reason}
                >
                  <VerdictIcon className="w-3 h-3" />
                  {VERDICT_META[activeSim.contractVerdict.verdict].label}
                </span>
              </div>
            </div>

            {/* Contract reason + Causal Conflicts */}
            {(activeSim.contractVerdict.verdict !== 'allow' || activeSim.causalConflicts.length > 0) && (
              <div className="space-y-1.5">
                {activeSim.contractVerdict.verdict !== 'allow' && (
                  <div className={`rounded-lg border px-3 py-1.5 text-[11px] ${VERDICT_META[activeSim.contractVerdict.verdict].cls}`}>
                    <span className="font-medium">
                      契约裁决{activeSim.contractVerdict.matchedContractTitle ? `（${activeSim.contractVerdict.matchedContractTitle}）` : ''}：
                    </span>
                    {activeSim.contractVerdict.reason}
                  </div>
                )}
                {activeSim.causalConflicts.map((conflict, idx) => (
                  <div
                    key={`${conflict.nodeId}-${idx}`}
                    className={`rounded-lg border px-3 py-1.5 text-[11px] flex items-start gap-2 ${
                      conflict.severity === 'critical'
                        ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                        : 'border-amber-500/35 bg-amber-500/10 text-amber-200'
                    }`}
                  >
                    <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-medium">因果冲突（{conflict.nodeLabel}）：</span>
                      {conflict.explanation}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* 3 Trajectories Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5">
              {activeSim.trajectories.map((traj) => {
                const isRecommended = traj.id === activeSim.recommendedTrajectoryId;
                const styleMeta = STYLE_META[traj.style];
                const confPct = Math.round(traj.confidence * 100);
                return (
                  <div
                    key={traj.id}
                    className={`rounded-xl border p-3 flex flex-col justify-between gap-2.5 transition-all ${
                      traj.filteredOut
                        ? 'border-white/10 bg-black/25 opacity-65'
                        : isRecommended
                          ? 'border-cyan-400/50 bg-cyan-500/[0.09] shadow-lg shadow-cyan-950/20'
                          : 'border-desktop-border bg-desktop-surface/60'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-start justify-between gap-1.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${styleMeta.accent}`}>
                            {styleMeta.badge}
                          </span>
                          {isRecommended && !traj.filteredOut && (
                            <span className="rounded bg-cyan-400/20 border border-cyan-400/40 px-1.5 py-0.5 text-[10px] font-semibold text-cyan-200">
                              首选推荐
                            </span>
                          )}
                          {traj.filteredOut && (
                            <span className="inline-flex items-center gap-0.5 rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[10px] text-rose-200">
                              <Filter className="w-2.5 h-2.5" />
                              选择性过滤
                            </span>
                          )}
                        </div>
                        <span className="text-[10px] text-desktop-muted shrink-0">{traj.estimatedEffort}</span>
                      </div>

                      <div>
                        <div className="text-xs font-semibold text-desktop-text">{traj.label}</div>
                        <p className="text-[11px] text-desktop-muted mt-0.5 leading-relaxed">{traj.summary}</p>
                      </div>

                      {traj.filteredOut && traj.filterReason && (
                        <div className="rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[10px] text-rose-200">
                          过滤原因：{traj.filterReason}
                        </div>
                      )}

                      {/* Confidence Bar & Badges */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[10px]">
                          <span className="text-desktop-muted">推演置信度</span>
                          <span className={confPct < 55 ? 'text-rose-300 font-medium' : 'text-cyan-300 font-medium'}>
                            {confPct}%
                          </span>
                        </div>
                        <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
                          <div
                            className={`h-full rounded-full ${confPct < 55 ? 'bg-rose-400' : isRecommended ? 'bg-cyan-400' : 'bg-emerald-400'}`}
                            style={{ width: `${Math.max(4, Math.min(100, confPct))}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap gap-1 pt-0.5">
                          <span
                            className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] ${
                              traj.reversible ? 'bg-emerald-500/15 text-emerald-300' : 'bg-rose-500/15 text-rose-300'
                            }`}
                          >
                            <RotateCcw className="w-2.5 h-2.5" />
                            {traj.reversible ? '可回滚' : '不可逆'}
                          </span>
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-desktop-muted">
                            {RISK_LABEL[traj.riskLevel]}
                          </span>
                        </div>
                      </div>

                      {/* Steps */}
                      <ol className="space-y-1 text-[11px] text-desktop-text/90 pl-3.5 list-decimal">
                        {traj.steps.map((step, i) => (
                          <li key={i} className="leading-snug">{step}</li>
                        ))}
                      </ol>

                      <div className="rounded-lg bg-black/20 px-2 py-1.5 text-[10px] space-y-1">
                        <div>
                          <span className="text-emerald-300 font-medium">预期收益：</span>
                          <span className="text-desktop-text/85">{traj.expectedGain}</span>
                        </div>
                        {traj.sideEffects.length > 0 && (
                          <div>
                            <span className="text-amber-300 font-medium">潜在副作用：</span>
                            <span className="text-desktop-muted">{traj.sideEffects.join('；')}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    <button
                      type="button"
                      disabled={activeSim.contractVerdict.verdict === 'deny'}
                      onClick={() => handleAdoptTrajectory(activeSim, traj)}
                      className={`w-full rounded-lg px-2.5 py-1.5 text-[11px] font-medium flex items-center justify-center gap-1 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        isRecommended && !traj.filteredOut
                          ? 'bg-cyan-500/25 hover:bg-cyan-500/35 text-cyan-100 border border-cyan-400/40'
                          : 'bg-white/5 hover:bg-white/10 text-desktop-text border border-white/10'
                      }`}
                    >
                      按此路径交办给 X
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border border-dashed border-white/15 py-6 text-center text-xs text-desktop-muted">
            输入任意目标即可启动多路径推演（也可在「意图中枢」输入内容后点「先推演」一键直达）。
          </div>
        )}
      </section>

      {/* 3. Proactive Anticipations */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-amber-300" />
              主动预判与先行草案（Anticipatory Intelligence）
            </h3>
            <p className="text-[11px] text-desktop-muted">
              X 根据你的待办承诺、项目群阻塞、今日日程与关注议题，提前备好可一键采纳的执行方案。
            </p>
          </div>
          <button
            type="button"
            onClick={() => void handleRefreshAnticipations()}
            disabled={refreshingAntic}
            className="rounded-lg border border-desktop-border bg-desktop-surface px-2.5 py-1.5 text-[11px] text-desktop-text hover:bg-white/10 disabled:opacity-50 flex items-center gap-1 shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${refreshingAntic ? 'animate-spin' : ''}`} />
            重扫世界态势
          </button>
        </div>

        {activeAnticipations.length === 0 ? (
          <div className="rounded-xl border border-desktop-border bg-desktop-surface/40 px-4 py-5 text-center text-xs text-desktop-muted">
            当前没有待处理的主动预判项，点击右上角「重扫世界态势」生成最新预判。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
            {activeAnticipations.map((item) => {
              const cat = CATEGORY_META[item.category];
              const busy = actingId === item.id;
              return (
                <div
                  key={item.id}
                  className="rounded-xl border border-desktop-border bg-desktop-surface/55 p-3 flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${cat.cls}`}>
                          {cat.label}
                        </span>
                        <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-desktop-muted">
                          时间窗 {item.horizon}
                        </span>
                      </div>
                      <span className="text-[10px] text-cyan-300 font-medium">
                        置信度 {Math.round(item.confidence * 100)}%
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-desktop-text">{item.title}</div>
                    <p className="text-[11px] text-desktop-muted leading-relaxed">{item.rationale}</p>
                    <div className="rounded-lg border border-white/10 bg-black/25 px-2.5 py-2 text-[11px] text-desktop-text/90 whitespace-pre-wrap">
                      <div className="text-[10px] text-desktop-muted mb-0.5">先行备妥草案：</div>
                      {item.preparedDraft}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAnticipationAction(item, 'accept')}
                      className="flex-1 rounded-lg bg-desktop-highlight/90 hover:bg-desktop-highlight px-2.5 py-1.5 text-[11px] font-medium text-white flex items-center justify-center gap-1 disabled:opacity-50"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      采纳并交办给 X
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleAnticipationAction(item, 'dismiss')}
                      className="rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 px-2.5 py-1.5 text-[11px] text-desktop-muted hover:text-desktop-text disabled:opacity-50"
                    >
                      忽略
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
