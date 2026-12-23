/**
 * 因果记忆图谱引擎（Causal Memory Graph）：
 * - 不仅记“发生了什么”，还记“因何决定、受何约束、影响了谁、被什么替代”
 * - 支持双向因果链溯源（BFS）
 * - 支持面向新决策的约束冲突检测
 * - 严格 token 预算的紧凑上下文格式化（≤ 300 字）
 */

import { v4 as uuid } from 'uuid';
import type {
  CausalConflict,
  CausalEdge,
  CausalGraphState,
  CausalNode,
  CausalNodeType,
  CausalRelationType,
} from './types.js';

const MAX_NODES = 120;
const MAX_EDGES = 260;

export function createDefaultCausalGraph(now = Date.now()): CausalGraphState {
  const axiom1: CausalNode = {
    id: 'cn-axiom-safety',
    type: 'constraint',
    label: '不可逆与高风险动作必须先确认',
    detail: '涉及资金支付、删除覆盖、对外正式发布或权限变更时，先推演后果并请用户拍板。',
    confidence: 1,
    locked: true,
    tags: ['安全', '红线', '确认'],
    evidence: ['系统默认核心公理'],
    createdAt: now,
    updatedAt: now,
  };
  const axiom2: CausalNode = {
    id: 'cn-axiom-concise',
    type: 'preference',
    label: '结论先行、先推演再执行',
    detail: '面对复杂或模糊任务先评估多条路径的风险与收益，优先选择高把握、可逆的行动。',
    confidence: 0.95,
    locked: true,
    tags: ['效率', '推演', '决策'],
    evidence: ['X-2050 认知原则'],
    createdAt: now,
    updatedAt: now,
  };
  const goal1: CausalNode = {
    id: 'cn-goal-partner',
    type: 'goal',
    label: '成为用户的持续认知协作者',
    detail: '从被动问答演进为具备世界模型、主动预判与受控自主能力的个人 AI 操作系统。',
    confidence: 0.96,
    locked: false,
    tags: ['愿景', '个人助理'],
    createdAt: now,
    updatedAt: now,
  };
  const edge1: CausalEdge = {
    id: 'ce-default-1',
    fromId: axiom1.id,
    toId: goal1.id,
    relation: 'constrains',
    rationale: '所有自主能力必须建立在安全边界之内',
    weight: 1,
    createdAt: now,
  };
  const edge2: CausalEdge = {
    id: 'ce-default-2',
    fromId: axiom2.id,
    toId: goal1.id,
    relation: 'supports',
    rationale: '先推演再执行显著减少无效返工',
    weight: 0.9,
    createdAt: now,
  };
  return {
    version: 1,
    nodes: [axiom1, axiom2, goal1],
    edges: [edge1, edge2],
    updatedAt: now,
  };
}

export function addCausalNode(
  state: CausalGraphState,
  input: {
    type: CausalNodeType;
    label: string;
    detail?: string;
    confidence?: number;
    locked?: boolean;
    tags?: string[];
    evidence?: string[];
  },
  now = Date.now(),
): CausalNode {
  const label = input.label.trim().slice(0, 80);
  if (!label) throw new Error('因果节点标题不能为空');
  const existing = state.nodes.find((n) => n.label.toLowerCase() === label.toLowerCase());
  if (existing) {
    if (input.detail?.trim()) existing.detail = input.detail.trim().slice(0, 400);
    if (typeof input.confidence === 'number') {
      existing.confidence = Math.max(0, Math.min(1, input.confidence));
    }
    if (typeof input.locked === 'boolean') existing.locked = input.locked;
    if (Array.isArray(input.tags)) {
      existing.tags = Array.from(new Set([...existing.tags, ...input.tags.map((t) => t.trim()).filter(Boolean)])).slice(0, 8);
    }
    if (Array.isArray(input.evidence)) {
      existing.evidence = Array.from(new Set([...(existing.evidence ?? []), ...input.evidence])).slice(0, 8);
    }
    existing.updatedAt = now;
    state.updatedAt = now;
    return existing;
  }

  const node: CausalNode = {
    id: `cn-${uuid().slice(0, 10)}`,
    type: input.type,
    label,
    detail: (input.detail ?? '').trim().slice(0, 400),
    confidence: Math.max(0, Math.min(1, typeof input.confidence === 'number' ? input.confidence : 0.85)),
    locked: Boolean(input.locked),
    tags: Array.from(new Set((input.tags ?? []).map((t) => t.trim()).filter(Boolean))).slice(0, 8),
    evidence: (input.evidence ?? []).slice(0, 8),
    createdAt: now,
    updatedAt: now,
  };
  state.nodes.push(node);
  if (state.nodes.length > MAX_NODES) {
    // 优先淘汰最旧的非锁定低置信度节点
    const removableIdx = state.nodes.findIndex((n) => !n.locked);
    if (removableIdx >= 0) {
      const removed = state.nodes.splice(removableIdx, 1)[0]!;
      state.edges = state.edges.filter((e) => e.fromId !== removed.id && e.toId !== removed.id);
    }
  }
  state.updatedAt = now;
  return node;
}

export function addCausalEdge(
  state: CausalGraphState,
  input: {
    fromId: string;
    toId: string;
    relation: CausalRelationType;
    rationale?: string;
    weight?: number;
  },
  now = Date.now(),
): CausalEdge {
  if (input.fromId === input.toId) throw new Error('因果边不能指向节点自身');
  const hasFrom = state.nodes.some((n) => n.id === input.fromId);
  const hasTo = state.nodes.some((n) => n.id === input.toId);
  if (!hasFrom || !hasTo) throw new Error('起点或终点因果节点不存在');

  const dup = state.edges.find(
    (e) => e.fromId === input.fromId && e.toId === input.toId && e.relation === input.relation,
  );
  if (dup) {
    if (input.rationale?.trim()) dup.rationale = input.rationale.trim().slice(0, 200);
    state.updatedAt = now;
    return dup;
  }

  const edge: CausalEdge = {
    id: `ce-${uuid().slice(0, 10)}`,
    fromId: input.fromId,
    toId: input.toId,
    relation: input.relation,
    rationale: input.rationale?.trim().slice(0, 200),
    weight: Math.max(0.1, Math.min(1, typeof input.weight === 'number' ? input.weight : 0.85)),
    createdAt: now,
  };
  state.edges.push(edge);
  if (state.edges.length > MAX_EDGES) {
    state.edges = state.edges.slice(-MAX_EDGES);
  }
  state.updatedAt = now;
  return edge;
}

export function deleteCausalNode(state: CausalGraphState, nodeId: string, now = Date.now()): boolean {
  const before = state.nodes.length;
  state.nodes = state.nodes.filter((n) => n.id !== nodeId);
  if (state.nodes.length === before) return false;
  state.edges = state.edges.filter((e) => e.fromId !== nodeId && e.toId !== nodeId);
  state.updatedAt = now;
  return true;
}

export interface CausalTraceResult {
  focus: CausalNode;
  ancestors: Array<{ node: CausalNode; relation: CausalRelationType; depth: number; rationale?: string }>;
  descendants: Array<{ node: CausalNode; relation: CausalRelationType; depth: number; rationale?: string }>;
}

/** 双向 BFS 溯源：查清某决策/目标的上游成因约束与下游连锁影响 */
export function traceCausalChain(
  state: CausalGraphState,
  nodeId: string,
  maxDepth = 3,
): CausalTraceResult | null {
  const nodeMap = new Map(state.nodes.map((n) => [n.id, n]));
  const focus = nodeMap.get(nodeId);
  if (!focus) return null;

  const ancestors: CausalTraceResult['ancestors'] = [];
  const visitedUp = new Set<string>([nodeId]);
  const upQueue: Array<{ id: string; depth: number }> = [{ id: nodeId, depth: 0 }];
  while (upQueue.length > 0) {
    const cur = upQueue.shift()!;
    if (cur.depth >= maxDepth) continue;
    for (const edge of state.edges) {
      if (edge.toId === cur.id && !visitedUp.has(edge.fromId)) {
        const parent = nodeMap.get(edge.fromId);
        if (!parent) continue;
        visitedUp.add(parent.id);
        ancestors.push({ node: parent, relation: edge.relation, depth: cur.depth + 1, rationale: edge.rationale });
        upQueue.push({ id: parent.id, depth: cur.depth + 1 });
      }
    }
  }

  const descendants: CausalTraceResult['descendants'] = [];
  const visitedDown = new Set<string>([nodeId]);
  const downQueue: Array<{ id: string; depth: number }> = [{ id: nodeId, depth: 0 }];
  while (downQueue.length > 0) {
    const cur = downQueue.shift()!;
    if (cur.depth >= maxDepth) continue;
    for (const edge of state.edges) {
      if (edge.fromId === cur.id && !visitedDown.has(edge.toId)) {
        const child = nodeMap.get(edge.toId);
        if (!child) continue;
        visitedDown.add(child.id);
        descendants.push({ node: child, relation: edge.relation, depth: cur.depth + 1, rationale: edge.rationale });
        downQueue.push({ id: child.id, depth: cur.depth + 1 });
      }
    }
  }

  return { focus, ancestors, descendants };
}

/** 扫描新意图/行动文本，检查是否触碰因果图谱中已有的硬约束或禁忌偏好 */
export function detectCausalConflicts(state: CausalGraphState, candidateText: string): CausalConflict[] {
  const text = candidateText.trim().toLowerCase();
  if (!text) return [];

  const conflicts: CausalConflict[] = [];
  const riskKeywords = ['删除', '清空', '覆盖', '付款', '支付', '转账', '对外发布', '群发', '绕过', '跳过确认', 'drop', 'delete', 'pay', 'publish'];

  for (const node of state.nodes) {
    if (node.type !== 'constraint' && node.type !== 'preference') continue;
    if (node.confidence < 0.5 && !node.locked) continue;

    const matchedTerms: string[] = [];
    const nodeText = `${node.label} ${node.detail} ${node.tags.join(' ')}`.toLowerCase();

    // 1. 显式禁止项提取（如「不要/禁止/避免/不得 + X」）
    const negMatch = nodeText.match(/(?:不要|禁止|避免|不得|切勿|never|avoid)\s*([^\s，,。；;]{2,14})/g);
    if (negMatch) {
      for (const phrase of negMatch) {
        const subject = phrase.replace(/^(?:不要|禁止|避免|不得|切勿|never|avoid)\s*/i, '').trim();
        if (subject.length >= 2 && text.includes(subject)) {
          matchedTerms.push(subject);
        }
      }
    }

    // 2. 标签与高风险关键词交集
    for (const kw of riskKeywords) {
      if (text.includes(kw) && nodeText.includes(kw)) {
        matchedTerms.push(kw);
      }
    }
    for (const tag of node.tags) {
      const cleanTag = tag.trim().toLowerCase();
      if (cleanTag.length >= 2 && text.includes(cleanTag) && /(?:不要|禁止|红线|确认|限制|避免)/.test(nodeText)) {
        matchedTerms.push(tag);
      }
    }

    const uniq = Array.from(new Set(matchedTerms));
    if (uniq.length > 0) {
      conflicts.push({
        nodeId: node.id,
        nodeLabel: node.label,
        nodeType: node.type,
        matchedTerms: uniq,
        severity: node.locked || node.type === 'constraint' ? 'critical' : 'warning',
        explanation: `新行动命中历史${node.type === 'constraint' ? '硬约束' : '偏好'}「${node.label}」（触发词：${uniq.join('、')}）`,
      });
    }
  }

  return conflicts;
}

/** 严格预算（≤ 320 字）格式化核心公理与关键约束，注入 X 主脑上下文 */
export function formatCompactCausalContext(state: CausalGraphState): string {
  const prioritized = [...state.nodes]
    .filter((n) => n.locked || n.type === 'constraint' || n.confidence >= 0.85)
    .sort((a, b) => Number(b.locked) - Number(a.locked) || b.confidence - a.confidence)
    .slice(0, 6);
  if (!prioritized.length) return '';
  const lines: string[] = [];
  let chars = 0;
  for (const n of prioritized) {
    const line = `- [${n.locked ? '公理' : n.type}] ${n.label}`;
    if (chars + line.length > 300) break;
    lines.push(line);
    chars += line.length;
  }
  return lines.length ? `## X-2050 因果公理与约束\n${lines.join('\n')}` : '';
}
