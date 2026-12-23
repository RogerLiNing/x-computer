import type { ToolDefinition } from '@x-computer/shared';
import type { ToolExecutorDeps, ToolHandler } from './types.js';
import { recallSpilledResult } from '../../chat/toolResultSpill.js';

export const contextRecallDefinition: ToolDefinition = {
  name: 'context.recall',
  displayName: '回查外置结果',
  description: '分段读取已外置到沙箱 tool-results/ 的超长工具结果。传入回执里的 path，可用 offset 和 limit 继续读取。不要用它读取其他文件。',
  domain: ['chat', 'agent', 'office', 'coding'],
  riskLevel: 'low',
  parameters: [
    { name: 'path', type: 'string', description: '外置结果路径，必须位于 tool-results/ 下', required: true },
    { name: 'offset', type: 'number', description: '从第几个字符开始读取，默认 0', required: false },
    { name: 'limit', type: 'number', description: '本次最多读取的字符数，默认 4000，最大 8000', required: false },
  ],
  requiredPermissions: [],
};

export function createContextRecallHandler(deps: ToolExecutorDeps): ToolHandler {
  return async (input, ctx) => {
    const fs = await deps.resolveFS(ctx);
    if (!fs) throw new Error('context.recall: 当前沙箱不可用');
    return recallSpilledResult(fs, input ?? {});
  };
}
