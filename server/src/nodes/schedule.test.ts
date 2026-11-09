import { describe, expect, it } from 'vitest';
import type { NodeRecord } from './NodeRegistry.js';
import { pickNode, spreadGoals } from './schedule.js';

const node = (id: string, labels: string[], metrics?: Partial<NonNullable<NodeRecord['metrics']>>, cpus = 4): NodeRecord => ({
  id, userId: 'roger', name: id, labels, createdAt: 1, specs: { hostname: id, platform: 'linux', arch: 'x64', cpus, memoryMb: 4096, agentVersion: 't' },
  ...(metrics ? { metrics: { load1: 0, memoryUsedMb: 0, memoryTotalMb: 4096, runningTasks: 0, uptimeSec: 1, ...metrics } } : {}),
});
const nodes = [node('busy', ['cn'], { runningTasks: 2, load1: 1 }), node('idle', ['cn'], { runningTasks: 0, load1: 3.5 }), node('calm', ['cn'], { runningTasks: 0, load1: 0.2 }), node('off', ['cn', 'gpu'], { runningTasks: 0 }), node('hk', ['overseas'])];
const online = (id: string) => id !== 'off';

describe('pickNode', () => {
  it('matches id and exact name before labels, even when offline', () => {
    expect(pickNode(nodes, 'off', online)?.id).toBe('off');
    expect(pickNode(nodes, 'hk', online)?.id).toBe('hk');
  });
  it('prefers online label matches, then fewest running tasks, then lowest load per core', () => {
    expect(pickNode(nodes, 'cn', online)?.id).toBe('calm');
    expect(pickNode(nodes, 'CN', online)?.id).toBe('calm');
    expect(pickNode(nodes, 'gpu', online)?.id).toBe('off');
  });
  it('returns undefined for unknown refs', () => {
    expect(pickNode(nodes, 'mars', online)).toBeUndefined();
  });
});

describe('spreadGoals', () => {
  it('round-robins goals over online label matches ordered by current load', () => {
    const plan = spreadGoals(nodes, 'cn', ['a', 'b', 'c', 'd'], online);
    expect(plan.map((item) => [item.goal, item.node.id])).toEqual([['a', 'calm'], ['b', 'idle'], ['c', 'busy'], ['d', 'calm']]);
  });
  it('falls back to the single resolved node when the ref is a name or nothing is online', () => {
    expect(spreadGoals(nodes, 'hk', ['a', 'b'], online).map((item) => item.node.id)).toEqual(['hk', 'hk']);
    expect(spreadGoals(nodes, 'gpu', ['a'], online).map((item) => item.node.id)).toEqual(['off']);
    expect(spreadGoals(nodes, 'mars', ['a'], online)).toEqual([]);
  });
});
