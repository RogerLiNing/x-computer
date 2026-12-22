/** 超长工具结果外置到沙箱：模型上下文只保留路径、长度和预览，完整内容稍后用 context.recall 回查。 */

export const TOOL_RESULT_DIR = 'tool-results';
export const TOOL_RESULT_SPILL_CHARS = 4000;
export const TOOL_RESULT_PREVIEW_CHARS = 800;
export const CONTEXT_RECALL_DEFAULT_LIMIT = 4000;
export const CONTEXT_RECALL_MAX_LIMIT = 8000;

export interface SpillStore {
  mkdir(dirPath: string): Promise<void>;
  writeOverwrite(filePath: string, content: string): Promise<void>;
  read(filePath: string): Promise<string>;
}

export interface SpilledToolReceipt {
  spilled: true;
  path: string;
  chars: number;
  preview: string;
  hint: string;
}

const SPILL_HINT = '完整结果已写入沙箱。需要细节时调用 context.recall，传入 path；可用 offset 和 limit 分段读取。';

export function serializeToolOutput(output: unknown): string {
  return JSON.stringify(output) ?? 'null';
}

export function spillFileName(toolName: string, callId: string): string {
  const safeTool = toolName.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 40) || 'tool';
  const safeId = callId.replace(/[^a-zA-Z0-9._-]+/g, '_').slice(0, 48) || 'call';
  return `${TOOL_RESULT_DIR}/${safeTool}-${safeId}.json`;
}

/** 只允许读取本轮外置的 tool-results 文件，拒绝绝对路径和目录穿越。 */
export function normalizeSpillPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const normalized = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0') || normalized.split('/').includes('..')) return null;
  if (!normalized.startsWith(`${TOOL_RESULT_DIR}/`) || normalized.endsWith('/')) return null;
  if (normalized.slice(TOOL_RESULT_DIR.length + 1).includes('/')) return null;
  return normalized;
}

export async function spillToolResultForContext(
  store: SpillStore | undefined,
  input: { toolName: string; callId: string; output: unknown },
): Promise<string> {
  const serialized = serializeToolOutput(input.output);
  if (serialized.length <= TOOL_RESULT_SPILL_CHARS) return serialized;
  const preview = serialized.slice(0, TOOL_RESULT_PREVIEW_CHARS);
  if (!store) {
    return JSON.stringify({
      truncated: true,
      chars: serialized.length,
      preview,
      hint: '结果过长，但当前沙箱不可用，只保留了开头。请缩小查询范围后重试。',
    });
  }
  const path = spillFileName(input.toolName, input.callId);
  try {
    await store.mkdir(TOOL_RESULT_DIR);
    await store.writeOverwrite(path, serialized);
  } catch {
    return JSON.stringify({
      truncated: true,
      chars: serialized.length,
      preview,
      hint: '结果过长，写入沙箱失败，只保留了开头。请缩小查询范围后重试。',
    });
  }
  const receipt: SpilledToolReceipt = {
    spilled: true,
    path,
    chars: serialized.length,
    preview,
    hint: SPILL_HINT,
  };
  return JSON.stringify(receipt);
}

export async function recallSpilledResult(
  store: SpillStore,
  input: { path?: unknown; offset?: unknown; limit?: unknown },
): Promise<{ path: string; offset: number; nextOffset: number; done: boolean; text: string; chars: number }> {
  const path = normalizeSpillPath(input.path);
  if (!path) throw new Error('context.recall: path 必须是 tool-results/ 下的外置结果文件');
  const content = await store.read(path);
  const offset = clampInt(input.offset, 0, content.length, 0);
  const limit = clampInt(input.limit, 1, CONTEXT_RECALL_MAX_LIMIT, CONTEXT_RECALL_DEFAULT_LIMIT);
  const text = content.slice(offset, offset + limit);
  const nextOffset = offset + text.length;
  return { path, offset, nextOffset, done: nextOffset >= content.length, text, chars: content.length };
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const parsed = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : fallback;
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(parsed)));
}
