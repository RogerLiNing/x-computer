import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentOrchestrator } from './AgentOrchestrator.js';
import { AuditLogger } from '../observability/AuditLogger.js';
import { ToolExecutor } from './ToolExecutor.js';
import { callLLMWithTools } from '../chat/chatService.js';
import type { ChatMessage, LLMToolDef } from '../chat/chatService.js';

vi.mock('../chat/chatService.js', () => ({
  callLLMWithTools: vi.fn(), callLLMWithToolsStream: vi.fn(), callLLM: vi.fn(), callLLMGenerateImage: vi.fn(),
}));

const config = { providerId: 'test', modelId: 'model', apiType: 'openai' as const };
const def = (name: string): LLMToolDef => ({ name, description: name, parameters: { type: 'object' } });
const input = [{ role: 'user' as const, content: '看一下这本书' }];
const listCall = { content: '', toolCalls: [{ id: 'call-1', name: 'file.list', arguments: {} }] };
const empty = { content: '', toolCalls: [] };

function createOrchestrator(available: string[]) {
  const orchestrator = new AgentOrchestrator(new AuditLogger());
  vi.spyOn(orchestrator, 'getLLMToolDefsFiltered').mockResolvedValue(available.map(def));
  const executor = Reflect.get(orchestrator, 'executor') as ToolExecutor;
  const execute = vi.spyOn(executor, 'execute');
  return { orchestrator, execute };
}

beforeEach(() => { vi.resetAllMocks(); });

describe('empty model replies', () => {
  it('asks the model once more instead of finishing on an empty reply after tool use', async () => {
    const { orchestrator, execute } = createOrchestrator(['file.list']);
    execute.mockResolvedValue({ id: 'r', toolName: 'file.list', input: {}, output: { entries: [] }, startedAt: 1, completedAt: 2, runtimeType: 'container' });
    vi.mocked(callLLMWithTools)
      .mockResolvedValueOnce(listCall)
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce({ content: '这本书讲的是刻板印象威胁。', toolCalls: [] });
    let saved: ChatMessage[] = [];
    const result = await orchestrator.runChatAgentLoop({
      messages: input, llmConfig: config, systemPrompt: '', allowedToolNames: ['file.list'],
      onCheckpoint: async (messages) => { saved = messages; },
    });
    expect(callLLMWithTools).toHaveBeenCalledTimes(3);
    expect(result.content).toBe('这本书讲的是刻板印象威胁。');
    expect(saved.some((m) => m.role === 'assistant' && m.content === '' && !m.tool_calls?.length)).toBe(false);
  });

  it('tells the user plainly when the model stays silent, instead of a placeholder', async () => {
    const { orchestrator, execute } = createOrchestrator(['file.list']);
    execute.mockResolvedValue({ id: 'r', toolName: 'file.list', input: {}, output: { entries: [] }, startedAt: 1, completedAt: 2, runtimeType: 'container' });
    vi.mocked(callLLMWithTools).mockResolvedValueOnce(listCall).mockResolvedValue(empty);
    const result = await orchestrator.runChatAgentLoop({
      messages: input, llmConfig: config, systemPrompt: '', allowedToolNames: ['file.list'],
    });
    expect(callLLMWithTools).toHaveBeenCalledTimes(3);
    expect(result.content).not.toContain('无文本回复');
    expect(result.content).toContain('没有给出回复');
  });
});

describe('on-demand loading only offers tools this run can use', () => {
  it('reports a tool outside the plan as unavailable instead of loaded', async () => {
    const { orchestrator, execute } = createOrchestrator(['capability.search', 'capability.load', 'file.extract_text']);
    execute.mockImplementation(async (step, runtime, context) => {
      const real = ToolExecutor.prototype.execute;
      return real.call(Reflect.get(orchestrator, 'executor'), step, runtime, context);
    });
    vi.mocked(callLLMWithTools)
      .mockResolvedValueOnce({ content: '', toolCalls: [{ id: 'load', name: 'capability.load', arguments: { names: ['file.parse', 'file.extract_text'] } }] })
      .mockResolvedValueOnce({ content: '好的', toolCalls: [] });
    let loaded: string[] = [];
    let saved: ChatMessage[] = [];
    await orchestrator.runChatAgentLoop({
      messages: input, llmConfig: config, systemPrompt: '', toolLoadingMode: 'on_demand',
      onLoadedToolsChange: (names) => { loaded = names; },
      onCheckpoint: async (messages) => { saved = messages; },
    });
    const receipt = JSON.parse(saved.find((m) => m.role === 'tool')!.content) as { loaded: string[]; unavailable: string[] };
    expect(receipt.loaded).toEqual(['file.extract_text']);
    expect(receipt.unavailable).toEqual(['file.parse']);
    expect(loaded).toEqual(['file.extract_text']);
    const secondTools = vi.mocked(callLLMWithTools).mock.calls[1]![1].map((t) => t.name);
    expect(secondTools).toContain('file.extract_text');
    expect(secondTools).not.toContain('file.parse');
  });
});
