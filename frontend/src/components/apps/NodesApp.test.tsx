import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { NodesApp } from './NodesApp';
import { TaskList } from './nodes/TaskList';
import { NodeCard } from './nodes/NodeCard';
import type { NodeInfo, NodeTaskInfo } from '@/utils/api';

vi.mock('@/utils/api', () => ({ api: {} }));
vi.mock('@/store/desktopStore', () => ({ useDesktopStore: (select: (state: { openApp: () => void }) => unknown) => select({ openApp: vi.fn() }) }));

const node: NodeInfo = { id: 'node-1', name: 'box-16c32g', labels: ['x86', 'compute'], online: true, createdAt: 1, lastSeenAt: Date.now(),
  specs: { hostname: 'frp-vps', platform: 'linux', arch: 'x64', cpus: 16, memoryMb: 32090, agentVersion: '0.1.0' }, metrics: { load1: 3.4, memoryUsedMb: 15648, memoryTotalMb: 32090, runningTasks: 1, uptimeSec: 100 } };
const task: NodeTaskInfo = { id: 'ntask-1', nodeId: 'node-1', nodeName: 'box-16c32g', goal: '巡检并写报告', status: 'completed', progress: [{ kind: 'tool_start', at: 1, toolName: 'shell_run' }], createdAt: 1, updatedAt: Date.now(),
  result: { ok: true, content: '一切正常', steps: 3, modelCalls: 3, synced: [{ path: '节点成果/box-16c32g/ntask-1/report.md', size: 9 }] } };

describe('NodesApp', () => {
  it('renders the shell before data arrives', () => {
    const client = { listNodes: vi.fn(async () => ({ nodes: [node] })), listNodeTasks: vi.fn(async () => ({ tasks: [task] })), createNodeEnrollToken: vi.fn(), removeNode: vi.fn(), createNodeTask: vi.fn(), answerNodeTask: vi.fn(), cancelNodeTask: vi.fn() };
    const html = renderToStaticMarkup(<NodesApp windowId="w" client={client as never} />);
    expect(html).toContain('节点');
    expect(html).toContain('接入服务器');
  });
  it('shows node load, labels and online state on the card', () => {
    const html = renderToStaticMarkup(<NodeCard node={node} onRemove={() => {}} onDispatch={() => {}} />);
    expect(html).toContain('box-16c32g');
    expect(html).toContain('compute');
    expect(html).toContain('3.40 / 16 核');
    expect(html).toContain('1 个执行中');
    expect(html).toContain('aria-label="在线"');
  });
  it('lists tasks with status and expands the focused one to show synced files', () => {
    const client = { answerNodeTask: vi.fn(), cancelNodeTask: vi.fn() };
    const html = renderToStaticMarkup(<TaskList tasks={[task]} focusId="ntask-1" client={client as never} onChanged={() => {}} />);
    expect(html).toContain('已完成');
    expect(html).toContain('一切正常');
    expect(html).toContain('节点成果/box-16c32g/ntask-1/report.md');
    expect(html).toContain('3 步 · 3 次推理');
  });
  it('offers answer controls for a task waiting on the user', () => {
    const waiting: NodeTaskInfo = { ...task, id: 'ntask-2', status: 'waiting_user', result: undefined, question: { questionId: 'q', question: '抓哪个站？', options: ['A 站', 'B 站'] } };
    const html = renderToStaticMarkup(<TaskList tasks={[waiting]} focusId="ntask-2" client={{ answerNodeTask: vi.fn(), cancelNodeTask: vi.fn() } as never} onChanged={() => {}} />);
    expect(html).toContain('等你回答');
    expect(html).toContain('抓哪个站？');
    expect(html).toContain('A 站');
    expect(html).toContain('取消');
  });
});
