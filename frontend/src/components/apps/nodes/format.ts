import type { NodeInfo, NodeTaskInfo } from '@/utils/api';

export const TASK_STATUS_LABEL: Record<NodeTaskInfo['status'], string> = {
  queued: '排队中', running: '执行中', waiting_user: '等你回答', completed: '已完成', failed: '失败', cancelled: '已取消',
};

export const TASK_STATUS_CLASS: Record<NodeTaskInfo['status'], string> = {
  queued: 'bg-white/10 text-desktop-muted', running: 'bg-blue-500/25 text-blue-100', waiting_user: 'bg-amber-500/25 text-amber-100',
  completed: 'bg-emerald-500/25 text-emerald-100', failed: 'bg-rose-500/25 text-rose-100', cancelled: 'bg-white/10 text-desktop-muted',
};

export function formatAgo(timestamp?: number): string {
  if (!timestamp) return '从未';
  const seconds = Math.max(0, Math.round((Date.now() - timestamp) / 1000));
  if (seconds < 60) return `${seconds} 秒前`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)} 小时前`;
  return `${Math.round(seconds / 86400)} 天前`;
}

export function formatMemory(node: NodeInfo): string {
  const total = node.metrics?.memoryTotalMb ?? node.specs?.memoryMb;
  if (!total) return '—';
  const used = node.metrics?.memoryUsedMb;
  return used === undefined ? `${(total / 1024).toFixed(0)} GB` : `${(used / 1024).toFixed(1)} / ${(total / 1024).toFixed(0)} GB`;
}

export function formatLoad(node: NodeInfo): string {
  if (node.metrics?.load1 === undefined) return '—';
  const cores = node.specs?.cpus ?? 1;
  return `${node.metrics.load1.toFixed(2)} / ${cores} 核`;
}

/** One line describing the latest progress item, for the collapsed task row. */
export function describeProgress(item: NodeTaskInfo['progress'][number] | undefined): string {
  if (!item) return '';
  if (item.kind === 'tool_start') return `调用 ${item.toolName ?? '工具'}`;
  if (item.kind === 'tool_result') return `${item.toolName ?? '工具'} 返回`;
  return item.text?.slice(0, 80) ?? item.kind;
}
