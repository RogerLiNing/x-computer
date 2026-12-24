import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpLeft,
  CheckCircle2,
  Link2,
  Loader2,
  Lock,
  Network,
  Plus,
  Search,
  Trash2,
  Unlock,
} from 'lucide-react';
import { api } from '@/utils/api';
import type {
  CausalConflict,
  CausalGraphState,
  CausalNode,
  CausalNodeType,
  CausalRelationType,
  CausalTraceResult,
} from '@/types/x2050';

interface Props {
  graph: CausalGraphState;
  onMutated: () => Promise<void> | void;
}

const NODE_TYPE_META: Record<
  CausalNodeType,
  { label: string; col: 0 | 1 | 2; fill: string; stroke: string; badge: string }
> = {
  constraint: {
    label: '硬约束',
    col: 0,
    fill: 'rgba(244,63,94,0.16)',
    stroke: '#fb7185',
    badge: 'border-rose-500/40 bg-rose-500/15 text-rose-200',
  },
  preference: {
    label: '偏好',
    col: 0,
    fill: 'rgba(245,158,11,0.16)',
    stroke: '#fbbf24',
    badge: 'border-amber-500/40 bg-amber-500/15 text-amber-200',
  },
  goal: {
    label: '目标',
    col: 1,
    fill: 'rgba(34,211,238,0.16)',
    stroke: '#22d3ee',
    badge: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200',
  },
  decision: {
    label: '决策',
    col: 1,
    fill: 'rgba(139,92,246,0.18)',
    stroke: '#a78bfa',
    badge: 'border-violet-500/40 bg-violet-500/15 text-violet-200',
  },
  event: {
    label: '事件',
    col: 2,
    fill: 'rgba(59,130,246,0.16)',
    stroke: '#60a5fa',
    badge: 'border-blue-500/40 bg-blue-500/15 text-blue-200',
  },
  lesson: {
    label: '教训',
    col: 2,
    fill: 'rgba(16,185,129,0.16)',
    stroke: '#34d399',
    badge: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200',
  },
};

const RELATION_LABEL: Record<CausalRelationType, string> = {
  constrains: '约束',
  supports: '支撑',
  caused_by: '源于',
  leads_to: '导致',
  supersedes: '替代',
  conflicts_with: '冲突',
};

const COL_HEADERS = ['准则与偏好（上游公理）', '目标与决策（意图核心）', '事件与教训（因果反馈）'];

export function X2050CausalGraphView({ graph, onMutated }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(graph.nodes[0]?.id ?? null);
  const [trace, setTrace] = useState<CausalTraceResult | null>(null);
  const [traceLoading, setTraceLoading] = useState(false);

  const [conflictQuery, setConflictQuery] = useState('');
  const [conflicts, setConflicts] = useState<CausalConflict[] | null>(null);
  const [checkingConflict, setCheckingConflict] = useState(false);

  const [rightMode, setRightMode] = useState<'inspect' | 'add_node' | 'add_edge'>('inspect');

  // Add node form
  const [newType, setNewType] = useState<CausalNodeType>('constraint');
  const [newLabel, setNewLabel] = useState('');
  const [newDetail, setNewDetail] = useState('');
  const [newTags, setNewTags] = useState('');
  const [newLocked, setNewLocked] = useState(true);
  const [newLinkTarget, setNewLinkTarget] = useState('');
  const [newLinkRel, setNewLinkRel] = useState<CausalRelationType>('constrains');

  // Add edge form
  const [edgeFrom, setEdgeFrom] = useState('');
  const [edgeTo, setEdgeTo] = useState('');
  const [edgeRel, setEdgeRel] = useState<CausalRelationType>('supports');
  const [edgeRationale, setEdgeRationale] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selectedId && !graph.nodes.some((n) => n.id === selectedId)) {
      setSelectedId(graph.nodes[0]?.id ?? null);
    } else if (!selectedId && graph.nodes.length > 0) {
      setSelectedId(graph.nodes[0]!.id);
    }
  }, [graph.nodes, selectedId]);

  useEffect(() => {
    if (!selectedId) {
      setTrace(null);
      return;
    }
    let cancelled = false;
    setTraceLoading(true);
    api
      .x2050TraceCausalNode(selectedId)
      .then((res) => {
        if (!cancelled) setTrace(res.trace);
      })
      .catch(() => {
        if (!cancelled) setTrace(null);
      })
      .finally(() => {
        if (!cancelled) setTraceLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [selectedId, graph.updatedAt]);

  const selectedNode: CausalNode | null = useMemo(
    () => graph.nodes.find((n) => n.id === selectedId) ?? null,
    [graph.nodes, selectedId],
  );

  const highlightedIds = useMemo(() => {
    const set = new Set<string>();
    if (!selectedId) return set;
    set.add(selectedId);
    if (trace) {
      trace.ancestors.forEach((a) => set.add(a.node.id));
      trace.descendants.forEach((d) => set.add(d.node.id));
    }
    return set;
  }, [selectedId, trace]);

  // Deterministic 3-column SVG layout
  const layout = useMemo(() => {
    const cols: [CausalNode[], CausalNode[], CausalNode[]] = [[], [], []];
    for (const node of graph.nodes) {
      cols[NODE_TYPE_META[node.type].col].push(node);
    }
    const maxRows = Math.max(1, cols[0].length, cols[1].length, cols[2].length);
    const width = 760;
    const nodeW = 196;
    const nodeH = 54;
    const rowGap = 76;
    const topPad = 46;
    const height = Math.max(300, topPad + maxRows * rowGap + 24);
    const colXs = [24, 282, 540];

    const positions = new Map<string, { x: number; y: number; cx: number; cy: number }>();
    cols.forEach((colNodes, cIdx) => {
      colNodes.forEach((n, rIdx) => {
        const x = colXs[cIdx]!;
        const y = topPad + rIdx * rowGap;
        positions.set(n.id, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
      });
    });

    return { width, height, nodeW, nodeH, colXs, positions };
  }, [graph.nodes]);

  const handleCheckConflicts = async () => {
    if (!conflictQuery.trim() || checkingConflict) return;
    setCheckingConflict(true);
    setError(null);
    try {
      const res = await api.x2050CheckConflicts(conflictQuery.trim());
      setConflicts(res.conflicts);
    } catch (e) {
      setError(e instanceof Error ? e.message : '冲突检测失败');
    } finally {
      setCheckingConflict(false);
    }
  };

  const handleToggleLock = async (node: CausalNode) => {
    setBusy(true);
    setError(null);
    try {
      await api.x2050AddCausalNode({
        type: node.type,
        label: node.label,
        detail: node.detail,
        locked: !node.locked,
      });
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '更新锁定状态失败');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteNode = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await api.x2050DeleteCausalNode(id);
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '删除节点失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateNode = async () => {
    if (!newLabel.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      const tags = newTags
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await api.x2050AddCausalNode({
        type: newType,
        label: newLabel.trim(),
        detail: newDetail.trim() || undefined,
        locked: newLocked,
        tags: tags.length ? tags : undefined,
        linkToNodeId: newLinkTarget || undefined,
        relation: newLinkTarget ? newLinkRel : undefined,
      });
      setNewLabel('');
      setNewDetail('');
      setNewTags('');
      setNewLinkTarget('');
      setSelectedId(res.node.id);
      setRightMode('inspect');
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '新增因果节点失败');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateEdge = async () => {
    if (!edgeFrom || !edgeTo || busy) return;
    setBusy(true);
    setError(null);
    try {
      await api.x2050AddCausalEdge({
        fromId: edgeFrom,
        toId: edgeTo,
        relation: edgeRel,
        rationale: edgeRationale.trim() || undefined,
      });
      setEdgeRationale('');
      setRightMode('inspect');
      await onMutated();
    } catch (e) {
      setError(e instanceof Error ? e.message : '建立因果边失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 overflow-hidden">
      {/* Top Conflict Pre-check Bar */}
      <div className="shrink-0 px-4 py-2.5 border-b border-desktop-border bg-desktop-surface/40 space-y-2">
        <div className="flex flex-col sm:flex-row sm:items-center gap-2">
          <div className="flex items-center gap-2 text-xs text-desktop-muted shrink-0">
            <Network className="w-4 h-4 text-amber-300" />
            <span>
              因果节点 <strong className="text-desktop-text">{graph.nodes.length}</strong> · 因果边{' '}
              <strong className="text-desktop-text">{graph.edges.length}</strong> · 锁定公理{' '}
              <strong className="text-amber-300">{graph.nodes.filter((n) => n.locked).length}</strong>
            </span>
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleCheckConflicts();
            }}
            className="flex-1 flex items-center gap-1.5"
          >
            <input
              type="text"
              value={conflictQuery}
              onChange={(e) => setConflictQuery(e.target.value)}
              placeholder="输入拟执行的想法或动作，实时检测是否与历史公理/约束冲突…"
              className="flex-1 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text placeholder:text-desktop-muted/60 outline-none focus:border-amber-400/50"
            />
            <button
              type="submit"
              disabled={checkingConflict || !conflictQuery.trim()}
              className="rounded-lg border border-amber-400/40 bg-amber-500/15 hover:bg-amber-500/25 px-3 py-1.5 text-xs font-medium text-amber-200 disabled:opacity-50 flex items-center gap-1 shrink-0"
            >
              {checkingConflict ? <Loader2 className="w-3 h-3 animate-spin" /> : <Search className="w-3 h-3" />}
              冲突预检
            </button>
          </form>
        </div>

        {conflicts !== null && (
          <div className="flex flex-wrap gap-1.5">
            {conflicts.length === 0 ? (
              <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-200">
                <CheckCircle2 className="w-3.5 h-3.5" />
                未检测到与当前因果公理或偏好的冲突
              </span>
            ) : (
              conflicts.map((c, idx) => (
                <button
                  key={`${c.nodeId}-${idx}`}
                  type="button"
                  onClick={() => {
                    setSelectedId(c.nodeId);
                    setRightMode('inspect');
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11px] text-left ${
                    c.severity === 'critical'
                      ? 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                      : 'border-amber-500/40 bg-amber-500/15 text-amber-200'
                  }`}
                >
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>
                    <strong>{c.nodeLabel}</strong>：{c.explanation}
                  </span>
                </button>
              ))
            )}
          </div>
        )}

        {error && <div className="text-xs text-rose-300">{error}</div>}
      </div>

      {/* Main Split: SVG Graph + Right Inspector */}
      <div className="flex-1 flex flex-col lg:flex-row min-h-0 overflow-hidden">
        {/* SVG Canvas */}
        <div className="flex-1 overflow-auto p-3 bg-[radial-gradient(circle_at_top_left,rgba(34,211,238,0.06),transparent_55%)]">
          <svg
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="w-full min-w-[680px] h-auto select-none"
          >
            <defs>
              <marker id="x2050-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
              </marker>
              <marker id="x2050-arrow-hi" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
                <path d="M 0 1 L 10 5 L 0 9 z" fill="#22d3ee" />
              </marker>
            </defs>

            {/* Column Headers */}
            {layout.colXs.map((x, idx) => (
              <g key={idx}>
                <text x={x} y={24} fill="rgba(148,163,184,0.85)" fontSize="11" fontWeight="600">
                  {COL_HEADERS[idx]}
                </text>
                <line x1={x} y1={31} x2={x + layout.nodeW} y2={31} stroke="rgba(255,255,255,0.08)" strokeWidth="1" />
              </g>
            ))}

            {/* Edges */}
            {graph.edges.map((edge) => {
              const p1 = layout.positions.get(edge.fromId);
              const p2 = layout.positions.get(edge.toId);
              if (!p1 || !p2) return null;
              const isHighlighted = highlightedIds.has(edge.fromId) && highlightedIds.has(edge.toId);
              const goingRight = p2.x > p1.x;
              const sameCol = p2.x === p1.x;
              const startX = sameCol ? p1.x + layout.nodeW : goingRight ? p1.x + layout.nodeW : p1.x;
              const startY = p1.cy;
              const endX = sameCol ? p2.x + layout.nodeW : goingRight ? p2.x : p2.x + layout.nodeW;
              const endY = p2.cy;
              const dx = sameCol ? 42 : Math.max(36, Math.abs(endX - startX) * 0.45);
              const c1x = sameCol ? startX + dx : goingRight ? startX + dx : startX - dx;
              const c2x = sameCol ? endX + dx : goingRight ? endX - dx : endX + dx;
              const d = `M ${startX} ${startY} C ${c1x} ${startY}, ${c2x} ${endY}, ${endX} ${endY}`;
              const midX = (startX + endX) / 2 + (sameCol ? 28 : 0);
              const midY = (startY + endY) / 2 - 4;
              const strokeColor =
                edge.relation === 'conflicts_with'
                  ? '#fb7185'
                  : isHighlighted
                    ? '#22d3ee'
                    : 'rgba(148,163,184,0.45)';

              return (
                <g key={edge.id} opacity={highlightedIds.size > 1 && !isHighlighted ? 0.25 : 0.95}>
                  <path
                    d={d}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth={isHighlighted ? 2 : 1.3}
                    strokeDasharray={edge.relation === 'conflicts_with' ? '4 3' : undefined}
                    markerEnd={isHighlighted ? 'url(#x2050-arrow-hi)' : 'url(#x2050-arrow)'}
                  />
                  <rect
                    x={midX - 18}
                    y={midY - 9}
                    width={36}
                    height={14}
                    rx={4}
                    fill="rgba(15,23,42,0.9)"
                    stroke={isHighlighted ? 'rgba(34,211,238,0.4)' : 'rgba(255,255,255,0.1)'}
                    strokeWidth="0.7"
                  />
                  <text
                    x={midX}
                    y={midY + 1}
                    textAnchor="middle"
                    fill={isHighlighted ? '#a5f3fc' : '#cbd5e1'}
                    fontSize="9"
                  >
                    {RELATION_LABEL[edge.relation]}
                  </text>
                </g>
              );
            })}

            {/* Nodes */}
            {graph.nodes.map((node) => {
              const pos = layout.positions.get(node.id);
              if (!pos) return null;
              const meta = NODE_TYPE_META[node.type];
              const isSelected = node.id === selectedId;
              const isRelated = highlightedIds.size <= 1 || highlightedIds.has(node.id);
              const shortLabel = node.label.length > 14 ? `${node.label.slice(0, 14)}…` : node.label;
              return (
                <g
                  key={node.id}
                  className="cursor-pointer"
                  opacity={isRelated ? 1 : 0.35}
                  onClick={() => {
                    setSelectedId(node.id);
                    setRightMode('inspect');
                  }}
                >
                  <rect
                    x={pos.x}
                    y={pos.y}
                    width={layout.nodeW}
                    height={layout.nodeH}
                    rx={10}
                    fill={meta.fill}
                    stroke={isSelected ? '#22d3ee' : node.locked ? '#fbbf24' : meta.stroke}
                    strokeWidth={isSelected ? 2.2 : node.locked ? 1.6 : 1}
                  />
                  <text x={pos.x + 10} y={pos.y + 18} fill="#94a3b8" fontSize="9.5">
                    {meta.label} · {Math.round(node.confidence * 100)}%
                  </text>
                  {node.locked && (
                    <text x={pos.x + layout.nodeW - 10} y={pos.y + 18} textAnchor="end" fill="#fbbf24" fontSize="9.5">
                      🔒 公理
                    </text>
                  )}
                  <text x={pos.x + 10} y={pos.y + 38} fill="#f8fafc" fontSize="11.5" fontWeight="600">
                    {shortLabel}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Right Side Panel: Inspector / Add Node / Add Edge */}
        <aside className="w-full lg:w-80 shrink-0 border-t lg:border-t-0 lg:border-l border-desktop-border bg-desktop-surface/40 flex flex-col min-h-0 overflow-hidden">
          <div className="shrink-0 flex items-center gap-1 p-2 border-b border-desktop-border">
            <button
              type="button"
              onClick={() => setRightMode('inspect')}
              className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-medium transition-colors ${
                rightMode === 'inspect' ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40' : 'text-desktop-muted hover:bg-white/5'
              }`}
            >
              节点溯源
            </button>
            <button
              type="button"
              onClick={() => setRightMode('add_node')}
              className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
                rightMode === 'add_node' ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40' : 'text-desktop-muted hover:bg-white/5'
              }`}
            >
              <Plus className="w-3 h-3" />
              节点
            </button>
            <button
              type="button"
              onClick={() => {
                setEdgeFrom((prev) => prev || selectedId || graph.nodes[0]?.id || '');
                setEdgeTo((prev) => prev || graph.nodes.find((n) => n.id !== selectedId)?.id || '');
                setRightMode('add_edge');
              }}
              className={`flex-1 rounded-lg px-2 py-1 text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
                rightMode === 'add_edge' ? 'bg-cyan-500/20 text-cyan-200 border border-cyan-400/40' : 'text-desktop-muted hover:bg-white/5'
              }`}
            >
              <Link2 className="w-3 h-3" />
              连边
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-3 space-y-3">
            {rightMode === 'inspect' && (
              <>
                {selectedNode ? (
                  <>
                    <div className="space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-medium ${NODE_TYPE_META[selectedNode.type].badge}`}>
                          {NODE_TYPE_META[selectedNode.type].label}
                        </span>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleToggleLock(selectedNode)}
                            className={`rounded-md border px-2 py-0.5 text-[10px] flex items-center gap-1 ${
                              selectedNode.locked
                                ? 'border-amber-400/40 bg-amber-500/15 text-amber-200'
                                : 'border-white/15 bg-white/5 text-desktop-muted hover:text-desktop-text'
                            }`}
                            title="锁定的公理不会被衰减，并始终注入 X 主脑上下文"
                          >
                            {selectedNode.locked ? <Lock className="w-2.5 h-2.5" /> : <Unlock className="w-2.5 h-2.5" />}
                            {selectedNode.locked ? '已锁公理' : '锁为公理'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteNode(selectedNode.id)}
                            className="rounded-md border border-white/10 p-1 text-desktop-muted hover:text-rose-300 hover:border-rose-500/40"
                            title="删除节点"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>

                      <h4 className="text-sm font-semibold text-desktop-text">{selectedNode.label}</h4>
                      <p className="text-xs text-desktop-muted leading-relaxed">
                        {selectedNode.detail || '暂无详细说明'}
                      </p>

                      {selectedNode.tags.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {selectedNode.tags.map((t) => (
                            <span key={t} className="rounded bg-white/10 px-1.5 py-0.5 text-[10px] text-desktop-text/80">
                              #{t}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Bidirectional Causal Trace */}
                    <div className="pt-2 border-t border-desktop-border space-y-2.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[11px] font-semibold text-desktop-text">双向因果链溯源</span>
                        {traceLoading && <Loader2 className="w-3 h-3 animate-spin text-cyan-300" />}
                      </div>

                      <div>
                        <div className="text-[10px] text-amber-300 font-medium flex items-center gap-1 mb-1">
                          <ArrowUpLeft className="w-3 h-3" />
                          上游成因 / 约束（{trace?.ancestors.length ?? 0}）
                        </div>
                        {!trace || trace.ancestors.length === 0 ? (
                          <p className="text-[11px] text-desktop-muted/70">暂无上游因果节点</p>
                        ) : (
                          <ul className="space-y-1">
                            {trace.ancestors.map((a) => (
                              <li key={`${a.node.id}-${a.relation}`}>
                                <button
                                  type="button"
                                  onClick={() => setSelectedId(a.node.id)}
                                  className="w-full text-left rounded-lg border border-white/10 bg-black/20 hover:bg-white/5 px-2.5 py-1.5 text-[11px]"
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-medium text-desktop-text truncate">{a.node.label}</span>
                                    <span className="text-[10px] text-cyan-300 shrink-0">{RELATION_LABEL[a.relation]}</span>
                                  </div>
                                  {a.rationale && <div className="text-[10px] text-desktop-muted mt-0.5">{a.rationale}</div>}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>

                      <div>
                        <div className="text-[10px] text-cyan-300 font-medium flex items-center gap-1 mb-1">
                          <ArrowDownRight className="w-3 h-3" />
                          下游影响 / 结论（{trace?.descendants.length ?? 0}）
                        </div>
                        {!trace || trace.descendants.length === 0 ? (
                          <p className="text-[11px] text-desktop-muted/70">暂无下游因果节点</p>
                        ) : (
                          <ul className="space-y-1">
                            {trace.descendants.map((d) => (
                              <li key={`${d.node.id}-${d.relation}`}>
                                <button
                                  type="button"
                                  onClick={() => setSelectedId(d.node.id)}
                                  className="w-full text-left rounded-lg border border-white/10 bg-black/20 hover:bg-white/5 px-2.5 py-1.5 text-[11px]"
                                >
                                  <div className="flex items-center justify-between gap-1">
                                    <span className="font-medium text-desktop-text truncate">{d.node.label}</span>
                                    <span className="text-[10px] text-violet-300 shrink-0">{RELATION_LABEL[d.relation]}</span>
                                  </div>
                                  {d.rationale && <div className="text-[10px] text-desktop-muted mt-0.5">{d.rationale}</div>}
                                </button>
                              </li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-desktop-muted">点击左侧图谱中的节点查看详情与双向因果链。</p>
                )}
              </>
            )}

            {rightMode === 'add_node' && (
              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">节点类型</label>
                  <select
                    value={newType}
                    onChange={(e) => setNewType(e.target.value as CausalNodeType)}
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  >
                    <option value="constraint">硬约束（不可违背的红线/前提）</option>
                    <option value="preference">长期偏好（风格/习惯）</option>
                    <option value="goal">高阶目标</option>
                    <option value="decision">重要决策</option>
                    <option value="event">关键事件</option>
                    <option value="lesson">经验教训</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">节点标题</label>
                  <input
                    type="text"
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="例如：生产配置改动前必须先备份"
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">原因与细节</label>
                  <textarea
                    rows={3}
                    value={newDetail}
                    onChange={(e) => setNewDetail(e.target.value)}
                    placeholder="记录背后的因果理由、触发条件或反例…"
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none resize-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">关键词标签（逗号分隔，用于冲突检测）</label>
                  <input
                    type="text"
                    value={newTags}
                    onChange={(e) => setNewTags(e.target.value)}
                    placeholder="生产, 部署, 备份"
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  />
                </div>
                <label className="flex items-center gap-2 text-[11px] text-desktop-text cursor-pointer">
                  <input
                    type="checkbox"
                    checked={newLocked}
                    onChange={(e) => setNewLocked(e.target.checked)}
                    className="rounded"
                  />
                  锁定为核心公理（优先注入 X 主脑上下文）
                </label>
                {graph.nodes.length > 0 && (
                  <div className="pt-1 border-t border-white/10 space-y-1.5">
                    <label className="block text-[11px] text-desktop-muted">可选：同时连边到已有节点</label>
                    <div className="flex gap-1.5">
                      <select
                        value={newLinkRel}
                        onChange={(e) => setNewLinkRel(e.target.value as CausalRelationType)}
                        className="rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-[11px] text-desktop-text outline-none"
                      >
                        {Object.entries(RELATION_LABEL).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                      <select
                        value={newLinkTarget}
                        onChange={(e) => setNewLinkTarget(e.target.value)}
                        className="flex-1 min-w-0 rounded-lg border border-white/15 bg-black/25 px-2 py-1.5 text-[11px] text-desktop-text outline-none"
                      >
                        <option value="">暂不连边</option>
                        {graph.nodes.map((n) => (
                          <option key={n.id} value={n.id}>{n.label}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                )}
                <button
                  type="button"
                  disabled={busy || !newLabel.trim()}
                  onClick={() => void handleCreateNode()}
                  className="w-full rounded-lg bg-cyan-500/85 hover:bg-cyan-500 disabled:opacity-50 py-1.5 text-xs font-medium text-slate-950"
                >
                  {busy ? '写入中…' : '写入因果图谱'}
                </button>
              </div>
            )}

            {rightMode === 'add_edge' && (
              <div className="space-y-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">起点节点（因 / 约束）</label>
                  <select
                    value={edgeFrom}
                    onChange={(e) => setEdgeFrom(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  >
                    <option value="">请选择起点</option>
                    {graph.nodes.map((n) => (
                      <option key={n.id} value={n.id}>{n.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">因果关系</label>
                  <select
                    value={edgeRel}
                    onChange={(e) => setEdgeRel(e.target.value as CausalRelationType)}
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  >
                    {Object.entries(RELATION_LABEL).map(([k, v]) => (
                      <option key={k} value={k}>{v}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">终点节点（果 / 目标）</label>
                  <select
                    value={edgeTo}
                    onChange={(e) => setEdgeTo(e.target.value)}
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  >
                    <option value="">请选择终点</option>
                    {graph.nodes.map((n) => (
                      <option key={n.id} value={n.id}>{n.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] text-desktop-muted mb-1">因果理由（可选）</label>
                  <input
                    type="text"
                    value={edgeRationale}
                    onChange={(e) => setEdgeRationale(e.target.value)}
                    placeholder="为什么两者存在该因果关系？"
                    className="w-full rounded-lg border border-white/15 bg-black/25 px-2.5 py-1.5 text-xs text-desktop-text outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy || !edgeFrom || !edgeTo || edgeFrom === edgeTo}
                  onClick={() => void handleCreateEdge()}
                  className="w-full rounded-lg bg-cyan-500/85 hover:bg-cyan-500 disabled:opacity-50 py-1.5 text-xs font-medium text-slate-950"
                >
                  {busy ? '连接中…' : '建立因果边'}
                </button>
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
