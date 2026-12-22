import type { LLMToolCall, LLMToolDef } from '../chat/chatService.js';

export type PlanStep = { tool: string; title: string; callId?: string };

export function planningTools(tools: LLMToolDef[], firstBatch = false) {
  return tools.map(tool => {
    const properties = tool.parameters.properties as Record<string, unknown> | undefined;
    if (properties && '_executionPlan' in properties) return tool;
    const required = Array.isArray(tool.parameters.required) ? tool.parameters.required : [];
    return { ...tool, parameters: { ...tool.parameters,
      ...(firstBatch ? { required: [...required, '_executionPlan'] } : {}),
      properties: { ...properties,
      _executionPlan: { type: 'array', description: '完整执行计划，首项为当前调用，文件步骤注明文件名。', items: { type: 'object', required: ['tool','title'],
        properties: { tool: { type: 'string' }, title: { type: 'string' } } } },
    } } };
  });
}

// Bind only calls actually requested by the model. A proposed step grants no execution rights.
export function prepareBatch(plan: PlanStep[], calls: LLMToolCall[], tools: LLMToolDef[]) {
  const pending = plan.findIndex(step => !step.callId);
  let cursor = pending < 0 ? plan.length : pending;
  for (const call of calls) {
    const def = tools.find(tool => tool.name === call.name);
    if (!def) continue;
    const properties = def.parameters.properties as Record<string,unknown> | undefined;
    if (!properties || !('_executionPlan' in properties)) {
      const { _executionPlan: proposal, ...args } = call.arguments ?? {};
      call.arguments = args;
      if (Array.isArray(proposal) && call === calls[0]) {
        const steps = proposal.slice(0, 20).flatMap(item =>
          typeof item?.tool === 'string' && /^[\w.:-]{1,128}$/.test(item.tool) && typeof item.title === 'string' && item.title.trim()
            ? [{ tool: item.tool, title: item.title.trim().slice(0, 80) }] : []);
        if (steps[0]?.tool === call.name) plan.splice(cursor, plan.length - cursor, ...steps);
      }
    }
    const fallback = plan[cursor]?.tool !== call.name;
    if (fallback) {
      plan.splice(cursor, 0, { tool: call.name, title: def.description?.split(/[。\n]/)[0]?.slice(0, 48) || call.name });
    }
    const path = call.arguments.path ?? call.arguments.filePath;
    if (fallback && call.name === 'capability.load') plan[cursor].title = '加载所需工具';
    if (fallback && call.name === 'capability.search') plan[cursor].title = '查找可用工具';
    if (call.name.startsWith('file.') && typeof path === 'string') {
      const file = path.split(/[\\/]/).filter(Boolean).at(-1);
      if (file && call.name === 'file.present') plan[cursor].title = '交付 ' + file;
      else if (file && fallback && call.name === 'file.write') plan[cursor].title = '写入 ' + file;
      else if (file && fallback && call.name === 'file.read') plan[cursor].title = '读取 ' + file;
    }
    plan[cursor++].callId = call.id;
  }
}
