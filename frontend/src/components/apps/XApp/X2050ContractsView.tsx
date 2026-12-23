import { useState } from 'react';
import {
  AlertTriangle,
  FileCheck2,
  Loader2,
  Plus,
  Power,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '@/utils/api';
import type {
  ActionRiskLevel,
  AutonomyTier,
  EvaluateContractDecision,
  IntentContract,
  IntentContractsState,
} from '@/types/x2050';

interface Props {
  contractsState: IntentContractsState;
  onMutated: () => Promise<void> | void;
}

const TIER_META: Record<AutonomyTier, { label: string; desc: string; cls: string }> = {
  L1_ADVISORY: {
    label: 'L1 · 仅建议',
    desc: '所有动作均需用户确认',
    cls: 'border-slate-400/40 bg-slate-500/15 text-slate-200',
  },
  L2_SIMULATE_APPROVE: {
    label: 'L2 · 推演后审批',
    desc: '低风险可自主，中高风险需推演并审批',
    cls: 'border-cyan-400/40 bg-cyan-500/15 text-cyan-200',
  },
  L3_BOUNDED_AUTONOMY: {
    label: 'L3 · 有界自主',
    desc: '低中风险预算内自主，高风险需确认',
    cls: 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200',
  },
  L4_DELEGATED: {
    label: 'L4 · 契约全权委托',
    desc: '未触红线与预算内全权执行并留痕',
    cls: 'border-violet-400/40 bg-violet-500/15 text-violet-200',
  },
};

const VERDICT_STYLE = {
  allow: {
    label: '允许自主执行',
    cls: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
    icon: ShieldCheck,
  },
  require_approval: {
    label: '需人工确认',
    cls: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
    icon: AlertTriangle,
  },
  deny: {
    label: '红线硬拦截',
    cls: 'border-rose-500/45 bg-rose-500/15 text-rose-200',
    icon: ShieldAlert,
  },
} as const;

export function X2050ContractsView({ contractsState, onMutated }: Props) {
  // Policy simulator state
  const [simAction, setSimAction] = useState('');
  const [simRisk, setSimRisk] = useState<ActionRiskLevel>('medium');
  const [simCost, setSimCost] = useState('0');
  const [simEvaluating, setSimEvaluating] = useState(false);
  const [simResult, setSimResult] = useState<EvaluateContractDecision | null>(null);

  // Create contract form state
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [objective, setObjective] = useState('');
  const [tier, setTier] = useState<AutonomyTier>('L3_BOUNDED_AUTONOMY');
  const [scopeText, setScopeText] = useState('');
  const [redLinesText, setRedLinesText] = useState('');
  const [maxCost, setMaxCost] = useState('0');
  const [successCriteria, setSuccessCriteria] = useState('');
  const [rollbackPlan, setRollbackPlan] = useState('');

  const [busyId, setBusyId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleEvaluate = async () => {
    if (!simAction.trim() || simEvaluating) return;
    setSimEvaluating(true);
    setError(null);
    try {
      const costNum = Math.max(0, Number(simCost) || 0);
      const res = await api.x2050EvaluateContract({
        actionSummary: simAction.trim(),
        riskLevel: simRisk,
        estimatedCostCny: costNum,
      });
      setSimResult(res.decision);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '策略校验失败');
    } finally {
      setSimEvaluating(false);
    }
  };

  const handleCreateContract = async () => {
    if (!title.trim() || !objective.trim() || saving) return;
    setSaving(true);
    setError(null);
    try {
      const splitList = (s: string) =>
        s
          .split(/[,，\n]+/)
          .map((x) => x.trim())
          .filter(Boolean);
      await api.x2050CreateContract({
        title: title.trim(),
        objective: objective.trim(),
        autonomyTier: tier,
        scopeKeywords: splitList(scopeText),
        redLines: splitList(redLinesText),
        maxCostCny: Math.max(0, Number(maxCost) || 0),
        successCriteria: successCriteria.trim() || undefined,
        rollbackPlan: rollbackPlan.trim() || undefined,
        active: true,
      });
      setTitle('');
      setObjective('');
      setScopeText('');
      setRedLinesText('');
      setMaxCost('0');
      setSuccessCriteria('');
      setRollbackPlan('');
      setShowForm(false);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存意图契约失败');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (contract: IntentContract) => {
    setBusyId(contract.id);
    setError(null);
    try {
      await api.x2050UpdateContract(contract.id, { active: !contract.active });
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '切换契约状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteContract = async (id: string) => {
    setBusyId(id);
    setError(null);
    try {
      await api.x2050DeleteContract(id);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除契约失败');
    } finally {
      setBusyId(null);
    }
  };

  const SimIcon = simResult ? VERDICT_STYLE[simResult.verdict].icon : Shield;

  return (
    <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
      {/* 1. Live Contract Policy Simulator */}
      <section className="rounded-xl border border-emerald-500/30 bg-gradient-to-br from-emerald-500/[0.07] via-desktop-surface/60 to-cyan-500/[0.04] p-3.5 space-y-2.5">
        <div>
          <h3 className="text-xs font-semibold text-desktop-text flex items-center gap-1.5">
            <Shield className="w-4 h-4 text-emerald-300" />
            实时意图契约校验器（Verifiable Intent Governance）
          </h3>
          <p className="text-[11px] text-desktop-muted mt-0.5">
            在交办高风险、涉费或对外动作前，用确定性规则引擎测试 X 是「自主放行 / 停下来等你拍板 / 红线硬拦截」。
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleEvaluate();
          }}
          className="flex flex-col sm:flex-row gap-2"
        >
          <input
            type="text"
            value={simAction}
            onChange={(e) => setSimAction(e.target.value)}
            placeholder="输入拟执行动作，例如：自动整理今日研发日报并发送给团队，或直接删除生产数据库…"
            className="flex-1 rounded-lg border border-white/15 bg-black/25 px-3 py-1.5 text-xs text-desktop-text placeholder:text-desktop-muted/60 outline-none focus:border-emerald-400/50"
          />
          <select
            value={simRisk}
            onChange={(e) => setSimRisk(e.target.value as ActionRiskLevel)}
            className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
          >
            <option value="low">低风险</option>
            <option value="medium">中风险</option>
            <option value="high">高风险</option>
          </select>
          <input
            type="number"
            min="0"
            step="10"
            value={simCost}
            onChange={(e) => setSimCost(e.target.value)}
            placeholder="费用 ¥"
            className="w-24 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
          />
          <button
            type="submit"
            disabled={simEvaluating || !simAction.trim()}
            className="rounded-lg bg-emerald-500/85 hover:bg-emerald-500 disabled:opacity-50 px-3.5 py-1.5 text-xs font-medium text-slate-950 flex items-center justify-center gap-1 shrink-0"
          >
            {simEvaluating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileCheck2 className="w-3.5 h-3.5" />}
            校验策略
          </button>
        </form>

        {simResult && (
          <div className={`rounded-lg border px-3 py-2 text-xs flex items-start gap-2 ${VERDICT_STYLE[simResult.verdict].cls}`}>
            <SimIcon className="w-4 h-4 shrink-0 mt-0.5" />
            <div className="space-y-0.5">
              <div className="font-semibold">
                裁决：{VERDICT_STYLE[simResult.verdict].label}
                {simResult.matchedContract && (
                  <span className="font-normal opacity-90"> · 匹配契约「{simResult.matchedContract.title}」</span>
                )}
              </div>
              <div className="text-[11px] opacity-90">{simResult.reason}</div>
            </div>
          </div>
        )}
      </section>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-xs text-rose-200 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="text-rose-300 hover:text-white">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* 2. Contracts List & Create Form */}
      <section className="space-y-2.5">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-xs font-semibold text-desktop-text">
              委托意图契约（{contractsState.contracts.filter((c) => c.active).length} / {contractsState.contracts.length} 生效）
            </h4>
            <p className="text-[11px] text-desktop-muted">
              用明确的分级自主权（L1–L4）、红线禁区、预算上限和回滚方案约束 X 与 Bot 团队。
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowForm((v) => !v)}
            className="rounded-lg border border-desktop-border bg-desktop-surface hover:bg-white/10 px-2.5 py-1.5 text-xs text-desktop-text flex items-center gap-1 shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            新建意图契约
          </button>
        </div>

        {showForm && (
          <div className="rounded-xl border border-emerald-500/30 bg-desktop-surface/75 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-desktop-text">起草新意图契约</span>
              <button type="button" onClick={() => setShowForm(false)} className="text-desktop-muted hover:text-desktop-text">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="契约标题（如：研发日常巡检与日报）"
                className="sm:col-span-2 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              />
              <select
                value={tier}
                onChange={(e) => setTier(e.target.value as AutonomyTier)}
                className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              >
                <option value="L1_ADVISORY">L1 · 仅建议</option>
                <option value="L2_SIMULATE_APPROVE">L2 · 推演后审批</option>
                <option value="L3_BOUNDED_AUTONOMY">L3 · 有界自主</option>
                <option value="L4_DELEGATED">L4 · 全权委托</option>
              </select>
            </div>
            <input
              type="text"
              value={objective}
              onChange={(e) => setObjective(e.target.value)}
              placeholder="委托目标：明确授权 X 持续达成的终态"
              className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
            />
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={scopeText}
                onChange={(e) => setScopeText(e.target.value)}
                placeholder="适用关键词（逗号分隔，空=全局）"
                className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              />
              <input
                type="text"
                value={redLinesText}
                onChange={(e) => setRedLinesText(e.target.value)}
                placeholder="硬红线关键词（逗号分隔，如：转账,删除生产）"
                className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              />
              <input
                type="number"
                min="0"
                value={maxCost}
                onChange={(e) => setMaxCost(e.target.value)}
                placeholder="单次预算上限 ¥（0=禁费）"
                className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="text"
                value={successCriteria}
                onChange={(e) => setSuccessCriteria(e.target.value)}
                placeholder="验收标准（可选）"
                className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              />
              <input
                type="text"
                value={rollbackPlan}
                onChange={(e) => setRollbackPlan(e.target.value)}
                placeholder="回滚预案（可选）"
                className="rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="button"
                disabled={saving || !title.trim() || !objective.trim()}
                onClick={() => void handleCreateContract()}
                className="rounded-lg bg-emerald-500/85 hover:bg-emerald-500 disabled:opacity-50 px-4 py-1.5 text-xs font-medium text-slate-950"
              >
                {saving ? '保存中…' : '签署并生效'}
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-2.5">
          {contractsState.contracts.map((contract) => {
            const tm = TIER_META[contract.autonomyTier];
            const busy = busyId === contract.id;
            return (
              <div
                key={contract.id}
                className={`rounded-xl border p-3.5 space-y-2.5 transition-opacity ${
                  contract.active
                    ? 'border-desktop-border bg-desktop-surface/60'
                    : 'border-white/10 bg-black/20 opacity-60'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${tm.cls}`}>
                        {tm.label}
                      </span>
                      <span className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-desktop-muted">
                        预算上限 ¥{contract.maxCostCny}
                      </span>
                      <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] text-emerald-300 font-medium">
                        信任分 {contract.trustScore}
                      </span>
                    </div>
                    <div className="text-xs font-semibold text-desktop-text">{contract.title}</div>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleToggleActive(contract)}
                      className={`rounded-md border px-2 py-1 text-[10px] flex items-center gap-1 ${
                        contract.active
                          ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
                          : 'border-white/15 bg-white/5 text-desktop-muted'
                      }`}
                      title={contract.active ? '暂停此契约' : '启用此契约'}
                    >
                      <Power className="w-2.5 h-2.5" />
                      {contract.active ? '生效中' : '已暂停'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleDeleteContract(contract.id)}
                      className="rounded-md border border-white/10 p-1 text-desktop-muted hover:text-rose-300 hover:border-rose-500/40"
                      title="删除契约"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <p className="text-[11px] text-desktop-text/90 leading-relaxed">{contract.objective}</p>

                <div className="flex flex-wrap gap-1">
                  {contract.scopeKeywords.length === 0 ? (
                    <span className="rounded bg-cyan-500/10 border border-cyan-500/25 px-1.5 py-0.5 text-[10px] text-cyan-200">
                      全局适用
                    </span>
                  ) : (
                    contract.scopeKeywords.map((kw) => (
                      <span key={kw} className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-desktop-text/80">
                        范围:{kw}
                      </span>
                    ))
                  )}
                  {contract.redLines.map((rl) => (
                    <span
                      key={rl}
                      className="rounded border border-rose-500/35 bg-rose-500/15 px-1.5 py-0.5 text-[10px] text-rose-200"
                    >
                      红线:{rl}
                    </span>
                  ))}
                </div>

                <div className="rounded-lg bg-black/20 px-2.5 py-2 text-[10px] space-y-1 text-desktop-muted">
                  <div>
                    <span className="text-desktop-text/80">验收标准：</span>
                    {contract.successCriteria}
                  </div>
                  <div>
                    <span className="text-desktop-text/80">回滚预案：</span>
                    {contract.rollbackPlan}
                  </div>
                </div>

                <div className="flex items-center justify-between text-[10px] text-desktop-muted">
                  <span>自主执行 {contract.executionsCount} 次 · 触发拦截 {contract.violationsCount} 次</span>
                  <span>{tm.desc}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* 3. Audit Log */}
      <section className="rounded-xl border border-desktop-border bg-desktop-surface/40 p-3 space-y-2">
        <h4 className="text-xs font-semibold text-desktop-text">
          契约治理审计日志（最近 {Math.min(15, contractsState.auditLog.length)} 条）
        </h4>
        {contractsState.auditLog.length === 0 ? (
          <p className="text-[11px] text-desktop-muted">暂无策略校验记录，运行上方策略校验器或世界推演后将自动留痕。</p>
        ) : (
          <div className="space-y-1.5 max-h-60 overflow-y-auto">
            {contractsState.auditLog.slice(0, 15).map((entry) => {
              const st = VERDICT_STYLE[entry.verdict];
              return (
                <div
                  key={entry.id}
                  className="rounded-lg border border-white/10 bg-black/20 px-2.5 py-1.5 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px]"
                >
                  <div className="min-w-0 flex items-center gap-2">
                    <span className={`rounded border px-1.5 py-0.5 text-[10px] font-medium shrink-0 ${st.cls}`}>
                      {st.label}
                    </span>
                    <span className="text-desktop-text truncate" title={entry.actionSummary}>
                      {entry.actionSummary}
                    </span>
                  </div>
                  <div className="text-[10px] text-desktop-muted shrink-0 flex items-center gap-2">
                    <span>{entry.reason}</span>
                    <span>
                      {new Date(entry.timestamp).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}
                    </span>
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
