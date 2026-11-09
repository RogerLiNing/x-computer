import type { NodeRecord } from './NodeRegistry.js';

type IsOnline = (nodeId: string) => boolean;

/** Lower is better: offline nodes last, then fewer running tasks, then lower load per core. */
function rank(node: NodeRecord, isOnline: IsOnline): [number, number, number] {
  const cores = Math.max(1, node.specs?.cpus ?? 1);
  return [isOnline(node.id) ? 0 : 1, node.metrics?.runningTasks ?? 0, (node.metrics?.load1 ?? 0) / cores];
}

const byRank = (isOnline: IsOnline) => (a: NodeRecord, b: NodeRecord): number => {
  const [ra, rb] = [rank(a, isOnline), rank(b, isOnline)];
  return ra[0] - rb[0] || ra[1] - rb[1] || ra[2] - rb[2];
};

/** Nodes carrying the label, best candidates first. */
export function labelCandidates(nodes: readonly NodeRecord[], label: string, isOnline: IsOnline): NodeRecord[] {
  const needle = label.trim().toLowerCase();
  return nodes.filter((node) => node.labels.includes(needle)).sort(byRank(isOnline));
}

/** Resolves a node reference: exact id, exact name, then the best node carrying the label. */
export function pickNode(nodes: readonly NodeRecord[], ref: string, isOnline: IsOnline): NodeRecord | undefined {
  const needle = ref.trim();
  return nodes.find((node) => node.id === needle) ?? nodes.find((node) => node.name === needle) ?? labelCandidates(nodes, needle, isOnline)[0];
}

/** Distributes goals round-robin over the online nodes matching a label; a name or id keeps everything on that node. */
export function spreadGoals(nodes: readonly NodeRecord[], ref: string, goals: readonly string[], isOnline: IsOnline): Array<{ goal: string; node: NodeRecord }> {
  const exact = nodes.find((node) => node.id === ref.trim()) ?? nodes.find((node) => node.name === ref.trim());
  const candidates = exact ? [exact] : labelCandidates(nodes, ref, isOnline);
  const online = candidates.filter((node) => isOnline(node.id));
  const pool = online.length ? online : candidates.slice(0, 1);
  if (!pool.length) return [];
  return goals.map((goal, index) => ({ goal, node: pool[index % pool.length]! }));
}
