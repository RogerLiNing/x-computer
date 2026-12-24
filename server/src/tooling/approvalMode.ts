import { DangerousCommandDetector } from '../security/DangerousCommandDetector.js';

export type ApprovalMode = 'ask' | 'auto' | 'all';

export const APPROVAL_MODE_CONFIG_KEY = 'approval_mode';

export function parseApprovalMode(raw: unknown): ApprovalMode {
  const val = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (val === 'auto' || val === 'all' || val === 'ask') return val;
  return 'all';
}

/**
 * 判断当前审核模式下是否自动放行 Shell 命令：
 * - ask：全部需人工确认
 * - auto：非 critical / high 风险的常规命令自动放行
 * - all：除 critical（如 rm -rf /）外全部免审放行
 */
export function shouldAutoApproveShell(mode: ApprovalMode, command: string): boolean {
  if (mode === 'ask') return false;
  const severity = DangerousCommandDetector.analyze(command).severity;
  if (severity === 'critical') return false;
  if (mode === 'all') return true;
  return severity !== 'high';
}

/**
 * 判断当前审核模式下是否自动放行外发消息（邮件 / QQ / Telegram 等）：
 * - ask / auto：外发消息仍需人工确认
 * - all：全部免审放行
 */
export function shouldAutoApproveSend(mode: ApprovalMode): boolean {
  return mode === 'all';
}
