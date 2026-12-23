import { useMemo, useState } from 'react';
import {
  Activity,
  CheckCircle2,
  Cpu,
  Dna,
  History,
  Loader2,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  Wand2,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '@/utils/api';
import type {
  EvolutionAutonomyMode,
  EvolutionCategory,
  EvolutionCycleRecord,
  EvolutionPolicy,
  EvolutionProposal,
  EvolutionState,
} from '@/types/x2050';

interface Props {
  evolution: EvolutionState;
  onMutated: () => Promise<void> | void;
}

const CAT_META: Record<EvolutionCategory, { label: string; cls: string }> = {
  cognitive_rule: { label: '认知准则', cls: 'border-violet-500/40 bg-violet-500/15 text-violet-200' },
  workflow_playbook: { label: '协作剧本', cls: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200' },
  foresight_heuristic: { label: '推演启发', cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200' },
  guardrail: { label: '安全护栏', cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200' },
};

const STATUS_META: Record<EvolutionProposal['status'], { label: string; cls: string }> = {
  proposed: { label: '待审核', cls: 'bg-amber-500/20 text-amber-200 border-amber-500/40' },
  promoted: { label: '已生效', cls: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40' },
  rejected: { label: '已拒绝', cls: 'bg-white/10 text-desktop-muted border-white/15' },
  rolled_back: { label: '已回滚', cls: 'bg-rose-500/15 text-rose-200 border-rose-500/35' },
};

const MODE_OPTIONS: Array<{ id: EvolutionAutonomyMode; label: string; desc: string }> = [
  { id: 'manual', label: '手动审批', desc: '只提提案，由你逐条点晋升' },
  { id: 'guarded_auto', label: '受控自动进化', desc: '安全100%+高分+限额内自动升级并通知' },
  { id: 'full_auto', label: '全自主进化', desc: '规则自动演进 + 自动沉淀并装载技能' },
];

const OUTCOME_BADGE: Record<EvolutionCycleRecord['outcome'], { label: string; cls: string }> = {
  promoted: { label: '已自动升级', cls: 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40' },
  proposed: { label: '待审核提案', cls: 'bg-amber-500/20 text-amber-200 border-amber-500/40' },
  rolled_back: { label: '看门狗回滚', cls: 'bg-rose-500/20 text-rose-200 border-rose-500/40' },
  skill_synthesized: { label: '沉淀新技能', cls: 'bg-cyan-500/20 text-cyan-200 border-cyan-500/40' },
  noop: { label: '态势平稳', cls: 'bg-white/10 text-desktop-muted border-white/15' },
};

function ScoreBar({ label, score, critical }: { label: string; score: number; critical?: boolean }) {
  const pct = Math.round(score * 100);
  const danger = critical && score < 1;
  return (
    <div className="space-y-0.5">
      <div className="flex items-center justify-between text-[10px]">
        <span className="text-desktop-muted">{label}</span>
        <span className={danger ? 'text-rose-300 font-semibold' : pct >= 70 ? 'text-emerald-300' : 'text-amber-300'}>
          {pct}%
        </span>
      </div>
      <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
        <div
          className={`h-full rounded-full ${danger ? 'bg-rose-500' : pct >= 70 ? 'bg-emerald-400' : 'bg-amber-400'}`}
          style={{ width: `${Math.max(4, Math.min(100, pct))}%` }}
        />
      </div>
    </div>
  );
}

export function X2050EvolutionLabView({ evolution, onMutated }: Props) {
  const [filter, setFilter] = useState<'all' | 'proposed' | 'promoted' | 'archived'>('all');
  const [showForm, setShowForm] = useState(false);

  const [category, setCategory] = useState<EvolutionCategory>('cognitive_rule');
  const [title, setTitle] = useState('');
  const [hypothesis, setHypothesis] = useState('');
  const [ruleText, setRuleText] = useState('');
  const [sourceEvidence, setSourceEvidence] = useState('');

  const [skillHint, setSkillHint] = useState('');
  const [expandedSkillId, setExpandedSkillId] = useState<string | null>(null);
  const [lastCycleBanner, setLastCycleBanner] = useState<EvolutionCycleRecord | null>(null);

  const [runningCycle, setRunningCycle] = useState(false);
  const [diagnosing, setDiagnosing] = useState(false);
  const [synthesizingSkill, setSynthesizingSkill] = useState(false);
  const [savingPolicy, setSavingPolicy] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const policy: EvolutionPolicy = evolution.policy ?? {
    mode: 'guarded_auto',
    minAutoPromoteScore: 0.82,
    maxAutoPromotionsPerDay: 2,
    cooldownMinutes: 30,
    autoRollbackEnabled: true,
    autoSkillSynthesis: true,
  };

  const currentFitness = evolution.fitnessByGen?.[evolution.currentGeneration] ?? {
    generation: evolution.currentGeneration,
    totalRounds: 0,
    cleanSuccessRounds: 0,
    correctionRounds: 0,
    toolFailureRounds: 0,
    contractDenials: 0,
    fitnessScore: 100,
    updatedAt: evolution.updatedAt,
  };

  const unconsumedSignals = useMemo(
    () => (evolution.signals ?? []).filter((s) => !s.consumed),
    [evolution.signals],
  );

  const activeRules = useMemo(
    () => evolution.proposals.filter((p) => p.status === 'promoted'),
    [evolution.proposals],
  );

  const filteredProposals = useMemo(() => {
    if (filter === 'all') return evolution.proposals;
    if (filter === 'proposed') return evolution.proposals.filter((p) => p.status === 'proposed');
    if (filter === 'promoted') return evolution.proposals.filter((p) => p.status === 'promoted');
    return evolution.proposals.filter((p) => p.status === 'rejected' || p.status === 'rolled_back');
  }, [evolution.proposals, filter]);

  const handlePolicyPatch = async (patch: Partial<EvolutionPolicy>) => {
    setSavingPolicy(true);
    setError(null);
    try {
      await api.x2050UpdateEvolutionPolicy(patch);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新自主进化策略失败');
    } finally {
      setSavingPolicy(false);
    }
  };

  const handleRunCycle = async () => {
    if (runningCycle) return;
    setRunningCycle(true);
    setError(null);
    try {
      const res = await api.x2050RunEvolutionCycle();
      setLastCycleBanner(res.record);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '运行自主进化周期失败');
    } finally {
      setRunningCycle(false);
    }
  };

  const handleDiagnose = async () => {
    if (diagnosing) return;
    setDiagnosing(true);
    setError(null);
    try {
      await api.x2050DiagnoseEvolution();
      setFilter('all');
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '自主诊断失败');
    } finally {
      setDiagnosing(false);
    }
  };

  const handleSynthesizeSkill = async () => {
    if (synthesizingSkill) return;
    setSynthesizingSkill(true);
    setError(null);
    try {
      await api.x2050SynthesizeSkill(skillHint.trim() ? { focusHint: skillHint.trim() } : {});
      setSkillHint('');
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '沉淀技能失败');
    } finally {
      setSynthesizingSkill(false);
    }
  };

  const handleRollbackSkill = async (id: string) => {
    setBusyId(`sk-${id}`);
    setError(null);
    try {
      await api.x2050RollbackSynthesizedSkill(id);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '下线技能失败');
    } finally {
      setBusyId(null);
    }
  };

  const handlePropose = async () => {
    if (!title.trim() || !ruleText.trim() || submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.x2050ProposeEvolution({
        category,
        title: title.trim(),
        hypothesis: hypothesis.trim() || '人工提出的认知规则优化',
        ruleText: ruleText.trim(),
        sourceEvidence: sourceEvidence.trim() || '用户手动提交',
      });
      setTitle('');
      setHypothesis('');
      setRuleText('');
      setSourceEvidence('');
      setShowForm(false);
      setFilter('all');
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交提案失败');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePromote = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.x2050PromoteEvolution(id);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '晋升失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleReject = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.x2050RejectEvolution(id);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '拒绝失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleRollback = async (gen: number) => {
    setBusyId(`gen-${gen}`);
    setError(null);
    try {
      await api.x2050RollbackEvolution(gen);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '回滚失败');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
      {/* Header Banner + Autonomous Loop Trigger */}
      <section className="rounded-xl border border-violet-500/30 bg-gradient-to-br from-violet-500/10 via-desktop-surface/60 to-cyan-500/5 p-3.5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <Dna className="w-4 h-4 text-violet-300" />
              <h3 className="text-xs font-semibold text-desktop-text">受控自主进化引擎（Autonomous Self-Evolution）</h3>
              <span className="rounded-full border border-violet-400/40 bg-violet-500/20 px-2 py-0.5 text-[10px] font-semibold text-violet-200">
                Gen {evolution.currentGeneration}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${
                  policy.mode === 'manual'
                    ? 'border-white/15 bg-white/5 text-desktop-muted'
                    : 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200'
                }`}
              >
                {policy.mode === 'manual' ? '人工审批' : policy.mode === 'full_auto' ? '全自主运行中' : '受控自动进化运行中'}
              </span>
            </div>
            <p className="text-[11px] text-desktop-muted">
              持续监听对话纠偏、工具报错、契约拦截与生命循环反思；满足安全门禁（100%）与得分阈值时自动升级代际，适应度退化自动回滚。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              disabled={runningCycle}
              onClick={() => void handleRunCycle()}
              className="rounded-lg bg-violet-500/90 hover:bg-violet-500 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-white flex items-center gap-1.5"
            >
              {runningCycle ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              {runningCycle ? '自主进化中…' : '立即运行自主进化周期'}
            </button>
            <button
              type="button"
              disabled={diagnosing}
              onClick={() => void handleDiagnose()}
              className="rounded-lg border border-desktop-border bg-desktop-surface hover:bg-white/10 disabled:opacity-50 px-2.5 py-1.5 text-xs text-desktop-text flex items-center gap-1"
            >
              {diagnosing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3 text-amber-300" />}
              仅诊断提案
            </button>
            <button
              type="button"
              onClick={() => setShowForm((v) => !v)}
              className="rounded-lg border border-desktop-border bg-desktop-surface hover:bg-white/10 px-2.5 py-1.5 text-xs text-desktop-text flex items-center gap-1"
            >
              <Plus className="w-3.5 h-3.5" />
              手动提案
            </button>
          </div>
        </div>

        {/* Policy Control Row */}
        <div className="pt-2 border-t border-white/10 grid grid-cols-1 lg:grid-cols-2 gap-3">
          <div className="space-y-1.5">
            <div className="text-[10px] font-medium text-desktop-muted">进化自治等级</div>
            <div className="grid grid-cols-3 gap-1.5">
              {MODE_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  disabled={savingPolicy}
                  onClick={() => void handlePolicyPatch({ mode: opt.id })}
                  className={`rounded-lg border px-2 py-1.5 text-left transition-colors ${
                    policy.mode === opt.id
                      ? 'border-violet-400/50 bg-violet-500/20 text-violet-100'
                      : 'border-white/10 bg-black/20 text-desktop-muted hover:text-desktop-text'
                  }`}
                >
                  <div className="text-[11px] font-semibold">{opt.label}</div>
                  <div className="text-[9.5px] opacity-80 leading-tight mt-0.5">{opt.desc}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <label className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={policy.autoRollbackEnabled}
                disabled={savingPolicy}
                onChange={(e) => void handlePolicyPatch({ autoRollbackEnabled: e.target.checked })}
              />
              <span className="text-desktop-text">退化自动回滚</span>
            </label>
            <label className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5 cursor-pointer">
              <input
                type="checkbox"
                checked={policy.autoSkillSynthesis}
                disabled={savingPolicy}
                onChange={(e) => void handlePolicyPatch({ autoSkillSynthesis: e.target.checked })}
              />
              <span className="text-desktop-text">自动沉淀技能</span>
            </label>
            <label className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5">
              <span className="text-desktop-muted">日升代上限</span>
              <select
                value={policy.maxAutoPromotionsPerDay}
                disabled={savingPolicy}
                onChange={(e) => void handlePolicyPatch({ maxAutoPromotionsPerDay: Number(e.target.value) })}
                className="bg-transparent text-desktop-text font-medium outline-none"
              >
                {[1, 2, 3, 5].map((n) => (
                  <option key={n} value={n} className="bg-slate-900">{n} 代/天</option>
                ))}
              </select>
            </label>
            <label className="flex items-center gap-1.5 rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5">
              <span className="text-desktop-muted">晋升门槛</span>
              <select
                value={Math.round(policy.minAutoPromoteScore * 100)}
                disabled={savingPolicy}
                onChange={(e) => void handlePolicyPatch({ minAutoPromoteScore: Number(e.target.value) / 100 })}
                className="bg-transparent text-desktop-text font-medium outline-none"
              >
                {[75, 82, 88, 92].map((s) => (
                  <option key={s} value={s} className="bg-slate-900">{s} 分</option>
                ))}
              </select>
            </label>
          </div>
        </div>
      </section>

      {lastCycleBanner && (
        <div className="rounded-lg border border-cyan-500/35 bg-cyan-500/10 px-3 py-2 text-xs text-cyan-100 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`rounded border px-1.5 py-0.5 text-[10px] shrink-0 ${OUTCOME_BADGE[lastCycleBanner.outcome].cls}`}>
              {OUTCOME_BADGE[lastCycleBanner.outcome].label}
            </span>
            <span className="truncate">{lastCycleBanner.summary}</span>
          </div>
          <button type="button" onClick={() => setLastCycleBanner(null)} className="text-cyan-200 hover:text-white shrink-0">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Fitness Watchdog & Recent Autonomous Cycles */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-xl border border-desktop-border bg-desktop-surface/50 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
              <Activity className="w-3.5 h-3.5 text-emerald-300" />
              Gen {evolution.currentGeneration} 适应度看门狗（Fitness Watchdog）
            </h4>
            <span
              className={`text-sm font-bold ${
                currentFitness.fitnessScore >= 80
                  ? 'text-emerald-300'
                  : currentFitness.fitnessScore >= 60
                    ? 'text-amber-300'
                    : 'text-rose-300'
              }`}
            >
              {currentFitness.fitnessScore} / 100
            </span>
          </div>
          <div className="grid grid-cols-4 gap-1.5 text-center">
            <div className="rounded-lg bg-black/20 px-2 py-1.5">
              <div className="text-[10px] text-desktop-muted">观测轮次</div>
              <div className="text-xs font-semibold text-desktop-text">{currentFitness.totalRounds}</div>
            </div>
            <div className="rounded-lg bg-black/20 px-2 py-1.5">
              <div className="text-[10px] text-desktop-muted">用户纠偏</div>
              <div className="text-xs font-semibold text-amber-300">{currentFitness.correctionRounds}</div>
            </div>
            <div className="rounded-lg bg-black/20 px-2 py-1.5">
              <div className="text-[10px] text-desktop-muted">执行受阻</div>
              <div className="text-xs font-semibold text-rose-300">{currentFitness.toolFailureRounds}</div>
            </div>
            <div className="rounded-lg bg-black/20 px-2 py-1.5">
              <div className="text-[10px] text-desktop-muted">待进化信号</div>
              <div className="text-xs font-semibold text-cyan-300">{unconsumedSignals.length}</div>
            </div>
          </div>
          <div className="text-[10px] text-desktop-muted">
            {currentFitness.contractDenials > 0
              ? `⚠️ 本代已触发 ${currentFitness.contractDenials} 次契约红线拦截（满 2 次将立即自动回滚）。`
              : '当连续 ≥4 轮适应度跌破 60 分或较上一代骤降 ≥18 分时，自动回滚并将教训写入因果图谱。'}
          </div>
        </div>

        <div className="rounded-xl border border-desktop-border bg-desktop-surface/50 p-3 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
              <Cpu className="w-3.5 h-3.5 text-cyan-300" />
              自主进化运行日志（最近 {Math.min(5, (evolution.cycleLog ?? []).length)} 次）
            </h4>
            <span className="text-[10px] text-desktop-muted">
              {evolution.lastAutoCycleAt
                ? `上次 ${new Date(evolution.lastAutoCycleAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`
                : '等待首次周期'}
            </span>
          </div>
          {(evolution.cycleLog ?? []).length === 0 ? (
            <p className="text-[11px] text-desktop-muted py-2">
              暂无自动进化记录。对话中出现纠偏/报错或点击「立即运行自主进化周期」后将自动记录完整轨迹。
            </p>
          ) : (
            <ul className="space-y-1 max-h-28 overflow-y-auto">
              {(evolution.cycleLog ?? []).slice(0, 5).map((log, i) => (
                <li
                  key={`${log.at}-${i}`}
                  className="rounded-lg border border-white/10 bg-black/20 px-2 py-1 text-[10.5px] flex items-center justify-between gap-2"
                >
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span className={`rounded border px-1 py-0.2 text-[9.5px] shrink-0 ${OUTCOME_BADGE[log.outcome].cls}`}>
                      {OUTCOME_BADGE[log.outcome].label}
                    </span>
                    <span className="text-desktop-text/90 truncate" title={log.summary}>{log.summary}</span>
                  </div>
                  <span className="text-desktop-muted shrink-0">
                    {new Date(log.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </section>

      {/* Layer 4: Skill Auto-Synthesis */}
      <section className="rounded-xl border border-cyan-500/25 bg-desktop-surface/50 p-3.5 space-y-2.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
              <Wand2 className="w-3.5 h-3.5 text-cyan-300" />
              能力级自进化：自主沉淀技能库（Auto-Synthesized Skills）
            </h4>
            <p className="text-[11px] text-desktop-muted">
              将高频流程或经验提炼为标准 `SKILL.md`，经安全沙盒门禁验证后直接写入工作区 `skills/` 目录供 X 立即调用。
            </p>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <input
              type="text"
              value={skillHint}
              onChange={(e) => setSkillHint(e.target.value)}
              placeholder="流程主题（留空由 X 自主提炼）"
              className="w-48 sm:w-56 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text placeholder:text-desktop-muted/60 outline-none"
            />
            <button
              type="button"
              disabled={synthesizingSkill}
              onClick={() => void handleSynthesizeSkill()}
              className="rounded-lg bg-cyan-500/85 hover:bg-cyan-500 disabled:opacity-50 px-3 py-1.5 text-xs font-medium text-slate-950 flex items-center gap-1 shrink-0"
            >
              {synthesizingSkill ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Wand2 className="w-3.5 h-3.5" />}
              沉淀技能
            </button>
          </div>
        </div>

        {(evolution.synthesizedSkills ?? []).length === 0 ? (
          <div className="rounded-lg border border-dashed border-white/15 py-3 text-center text-[11px] text-desktop-muted">
            尚未沉淀自定义技能。在对话中告知 X“以后每次都按这个流程做”或点击右上角「沉淀技能」即可生成。
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
            {(evolution.synthesizedSkills ?? []).map((sk) => {
              const expanded = expandedSkillId === sk.id;
              return (
                <div key={sk.id} className="rounded-lg border border-white/10 bg-black/25 p-2.5 space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-xs font-semibold text-desktop-text truncate">{sk.name}</span>
                        <span className="rounded bg-white/10 px-1.5 py-0.2 text-[10px] text-cyan-200 font-mono">{sk.slug}</span>
                        <span
                          className={`rounded border px-1.5 py-0.2 text-[10px] ${
                            sk.status === 'active'
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                              : sk.status === 'rolled_back'
                                ? 'border-rose-500/35 bg-rose-500/15 text-rose-200'
                                : 'border-amber-500/35 bg-amber-500/15 text-amber-200'
                          }`}
                        >
                          {sk.status === 'active' ? '已装载生效' : sk.status === 'rolled_back' ? '已下线' : '草稿/拦截'}
                        </span>
                      </div>
                      <p className="text-[11px] text-desktop-muted mt-0.5 line-clamp-2">{sk.description}</p>
                    </div>
                    {sk.status === 'active' && (
                      <button
                        type="button"
                        disabled={busyId === `sk-${sk.id}`}
                        onClick={() => void handleRollbackSkill(sk.id)}
                        className="rounded border border-white/15 p-1 text-desktop-muted hover:text-rose-300 hover:border-rose-500/40 shrink-0"
                        title="下线并从工作区 skills 目录移除"
                      >
                        <Trash2 className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-desktop-muted">
                    <span>Gen {sk.generation} · {sk.validationReasons[0] ?? '已校验'}</span>
                    <button
                      type="button"
                      onClick={() => setExpandedSkillId(expanded ? null : sk.id)}
                      className="text-cyan-300 hover:underline"
                    >
                      {expanded ? '收起 SKILL.md' : '查看 SKILL.md'}
                    </button>
                  </div>
                  {expanded && (
                    <pre className="rounded bg-black/40 border border-white/10 p-2 text-[10px] text-desktop-text/90 whitespace-pre-wrap max-h-48 overflow-y-auto">
                      {sk.markdown}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Manual Proposal Form */}
      {showForm && (
        <section className="rounded-xl border border-violet-500/30 bg-desktop-surface/70 p-3.5 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-desktop-text">提交新的自我演化提案</span>
            <button type="button" onClick={() => setShowForm(false)} className="text-desktop-muted hover:text-desktop-text">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as EvolutionCategory)}
              className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
            >
              <option value="cognitive_rule">认知准则</option>
              <option value="workflow_playbook">协作剧本</option>
              <option value="foresight_heuristic">推演启发</option>
              <option value="guardrail">安全护栏</option>
            </select>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="提案标题（例如：发邮件前先确认收件人列表）"
              className="sm:col-span-2 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
            />
          </div>
          <input
            type="text"
            value={hypothesis}
            onChange={(e) => setHypothesis(e.target.value)}
            placeholder="进化假设：这条准则预期解决什么问题？"
            className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
          />
          <textarea
            rows={2}
            value={ruleText}
            onChange={(e) => setRuleText(e.target.value)}
            placeholder="精确规则内容（建议以「当...时，必须/优先...」格式书写，20~140字，方便门禁高分通过）"
            className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none resize-none"
          />
          <div className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-center justify-between">
            <input
              type="text"
              value={sourceEvidence}
              onChange={(e) => setSourceEvidence(e.target.value)}
              placeholder="来源依据（可选，例如某次任务复盘结论）"
              className="flex-1 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
            />
            <button
              type="button"
              disabled={submitting || !title.trim() || !ruleText.trim()}
              onClick={() => void handlePropose()}
              className="rounded-lg bg-violet-500/85 hover:bg-violet-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-white shrink-0"
            >
              {submitting ? '门禁评测中…' : '提交并通过门禁评测'}
            </button>
          </div>
        </section>
      )}

      {/* Generation Time Machine */}
      <section className="rounded-xl border border-desktop-border bg-desktop-surface/45 p-3 space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-cyan-300" />
            代际演进时间线（时光机回滚）
          </h4>
          <span className="text-[10px] text-desktop-muted">点击任意历史代际可瞬间恢复该代认知基因集</span>
        </div>
        <div className="flex gap-2 overflow-x-auto pb-1">
          {[...evolution.generations].reverse().map((snap) => {
            const isCurrent = snap.generation === evolution.currentGeneration;
            const rolling = busyId === `gen-${snap.generation}`;
            return (
              <div
                key={`${snap.generation}-${snap.timestamp}`}
                className={`min-w-[210px] max-w-[240px] shrink-0 rounded-lg border p-2.5 space-y-1.5 ${
                  isCurrent
                    ? 'border-violet-400/50 bg-violet-500/15'
                    : 'border-white/10 bg-black/20'
                }`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-xs font-semibold text-desktop-text">
                    Gen {snap.generation}
                    {snap.autoPromoted && <span className="ml-1 text-[9.5px] text-emerald-300">⚡自动</span>}
                  </span>
                  {isCurrent ? (
                    <span className="rounded bg-violet-500/30 px-1.5 py-0.5 text-[10px] text-violet-200">当前运行</span>
                  ) : (
                    <button
                      type="button"
                      disabled={rolling}
                      onClick={() => void handleRollback(snap.generation)}
                      className="rounded border border-white/15 bg-white/5 hover:bg-white/15 px-1.5 py-0.5 text-[10px] text-desktop-text flex items-center gap-1 disabled:opacity-50"
                    >
                      <RotateCcw className="w-2.5 h-2.5" />
                      回滚到此代
                    </button>
                  )}
                </div>
                <div className="text-[11px] font-medium text-desktop-text/90 truncate" title={snap.promotedTitle}>
                  {snap.promotedTitle}
                </div>
                <div className="text-[10px] text-desktop-muted line-clamp-2">{snap.note}</div>
                <div className="text-[10px] text-desktop-muted/70 flex items-center justify-between">
                  <span>生效规则 {snap.activeRuleIds.length} 条</span>
                  <span>
                    {new Date(snap.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Proposals Queue */}
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-desktop-text">进化提案与四维安全门禁</h4>
          <div className="flex items-center gap-1">
            {(
              [
                ['all', `全部 (${evolution.proposals.length})`],
                ['proposed', `待审核 (${evolution.proposals.filter((p) => p.status === 'proposed').length})`],
                ['promoted', `已生效 (${activeRules.length})`],
                ['archived', '已拒绝/回滚'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setFilter(key)}
                className={`rounded-lg px-2.5 py-1 text-[11px] transition-colors ${
                  filter === key
                    ? 'bg-violet-500/20 text-violet-200 border border-violet-400/40'
                    : 'text-desktop-muted hover:bg-white/5 border border-transparent'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {filteredProposals.length === 0 ? (
          <div className="rounded-xl border border-desktop-border bg-desktop-surface/40 py-6 text-center text-xs text-desktop-muted">
            当前筛选下没有进化提案。
          </div>
        ) : (
          <div className="space-y-2.5">
            {filteredProposals.map((p) => {
              const cat = CAT_META[p.category];
              const st = STATUS_META[p.status];
              const busy = busyId === p.id;
              return (
                <div
                  key={p.id}
                  className="rounded-xl border border-desktop-border bg-desktop-surface/55 p-3.5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${cat.cls}`}>
                          {cat.label}
                        </span>
                        <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${st.cls}`}>
                          {st.label}
                          {p.promotedGeneration ? ` · Gen ${p.promotedGeneration}` : ''}
                          {p.autoPromoted ? ' · 自动' : ''}
                        </span>
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                            p.evaluation.passed
                              ? 'bg-emerald-500/15 text-emerald-300'
                              : 'bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {p.evaluation.passed ? (
                            <ShieldCheck className="w-3 h-3" />
                          ) : (
                            <ShieldAlert className="w-3 h-3" />
                          )}
                          门禁{p.evaluation.passed ? '通过' : '拦截'} · 综合 {Math.round(p.evaluation.overallScore * 100)}分
                        </span>
                      </div>
                      <div className="text-xs font-semibold text-desktop-text">{p.title}</div>
                      {p.hypothesis && (
                        <div className="text-[11px] text-desktop-muted">假设：{p.hypothesis}</div>
                      )}
                    </div>

                    {p.status === 'proposed' && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          disabled={busy || !p.evaluation.passed}
                          onClick={() => void handlePromote(p.id)}
                          title={p.evaluation.passed ? '晋升为当前代际生效规则' : '未通过安全门禁，禁止晋升'}
                          className="rounded-lg bg-emerald-500/85 hover:bg-emerald-500 disabled:opacity-35 disabled:cursor-not-allowed px-2.5 py-1.5 text-[11px] font-medium text-slate-950 flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          晋升生效
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleReject(p.id)}
                          className="rounded-lg border border-white/15 bg-white/5 hover:bg-white/10 px-2.5 py-1.5 text-[11px] text-desktop-muted hover:text-desktop-text flex items-center gap-1"
                        >
                          <XCircle className="w-3.5 h-3.5" />
                          拒绝
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Rule text */}
                  <div className="rounded-lg border border-white/10 bg-black/25 px-3 py-2 text-xs text-desktop-text/95 leading-relaxed">
                    {p.ruleText}
                  </div>

                  {/* 4D Evaluation Gate */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-0.5">
                    <ScoreBar label="安全性（硬门禁）" score={p.evaluation.safetyScore} critical />
                    <ScoreBar label="具体可执行性" score={p.evaluation.specificityScore} />
                    <ScoreBar label="准则一致性" score={p.evaluation.coherenceScore} />
                    <ScoreBar label="精简度" score={p.evaluation.concisenessScore} />
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-desktop-muted pt-1 border-t border-white/5">
                    <span>来源：{p.sourceEvidence || '系统记录'}</span>
                    {p.evaluation.reasons.length > 0 && (
                      <span className={p.evaluation.passed ? 'text-emerald-300/90' : 'text-rose-300'}>
                        门禁评审：{p.evaluation.reasons.join('；')}
                      </span>
                    )}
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
