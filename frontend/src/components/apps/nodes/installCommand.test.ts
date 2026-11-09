import { describe, expect, it } from 'vitest';
import { buildInstallCommand, parseLabels } from './installCommand';
import { TASK_STATUS_LABEL, describeProgress, formatLoad } from './format';

describe('node install command', () => {
  it('builds the curl one-liner with name and labels, quoting what needs quoting', () => {
    expect(buildInstallCommand('https://x.itoolcloud.cn', 'xn_abc', 'hk-02', ['overseas', 'browser']))
      .toBe('curl -fsSL https://x.itoolcloud.cn/downloads/x-node-install.sh | bash -s -- xn_abc --name hk-02 --labels overseas,browser');
    expect(buildInstallCommand('http://localhost:5173/', 'xn_abc', '香港 02', [])).toContain(`--name '香港 02' --server http://localhost:5173`);
  });
  it('normalises label input', () => {
    expect(parseLabels('GPU, overseas  gpu，cn-mainland')).toEqual(['gpu', 'overseas', 'cn-mainland']);
  });
  it('labels statuses and progress in Chinese', () => {
    expect(TASK_STATUS_LABEL.waiting_user).toBe('等你回答');
    expect(describeProgress({ kind: 'tool_start', at: 1, toolName: 'shell_run' })).toBe('调用 shell_run');
    expect(formatLoad({ id: 'n', name: 'n', labels: [], online: true, createdAt: 1, specs: { hostname: 'h', platform: 'linux', arch: 'x64', cpus: 16, memoryMb: 1, agentVersion: '1' }, metrics: { load1: 3.456, memoryUsedMb: 1, memoryTotalMb: 1, runningTasks: 0, uptimeSec: 1 } })).toBe('3.46 / 16 核');
  });
});
