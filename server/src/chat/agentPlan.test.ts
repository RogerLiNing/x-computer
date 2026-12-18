import { describe, expect, it } from 'vitest';
import { applyPlanUpdate, applyPlanWrite, markPlanFinished, markPlanRunning, seedPlan } from './agentPlan.js';

describe('agentPlan', () => {
  it('seeds a one-step plan from the user request', () => {
    expect(seedPlan('  整理周报  ').steps[0]?.title).toBe('整理周报');
  });

  it('writes and updates steps', () => {
    const written = applyPlanWrite({ steps: ['看现状', '改代码'] });
    expect(written?.steps).toHaveLength(2);
    const running = markPlanRunning(written!);
    expect(running?.steps[0]?.status).toBe('running');
    const updated = applyPlanUpdate(running, { id: 's1', status: 'done' });
    expect(updated?.steps[0]?.status).toBe('done');
    expect(markPlanFinished(updated)?.steps.every((s) => s.status === 'done')).toBe(true);
  });
});
