import { describe, expect, it } from 'vitest';
import {
  hasInitiativeContext,
  isSubstantiveInitiativeCue,
  normalizeOpportunityKey,
  parseInitiativeDecision,
  rememberOpportunity,
  shouldRunInitiative,
} from './initiative.js';

describe('initiative decision parsing', () => {
  it('reads a fenced JSON decision and normalizes the opportunity key', () => {
    const decision = parseInitiativeDecision(`\`\`\`json
{"shouldAct":true,"confidence":0.86,"opportunityKey":"Shenzhen Talent Subsidy","title":"深圳人才补助","reason":"用户刚去深圳工作","searchQuery":"深圳 人才补贴 申请条件"}
\`\`\``);
    expect(decision).toMatchObject({
      shouldAct: true,
      confidence: 0.86,
      opportunityKey: 'shenzhen-talent-subsidy',
      title: '深圳人才补助',
    });
    expect(shouldRunInitiative(decision, [])).toBe(true);
  });

  it('stays quiet when confidence is low or the opportunity was already delivered', () => {
    const decision = parseInitiativeDecision(
      '{"shouldAct":true,"confidence":0.4,"opportunityKey":"shenzhen-talent-subsidy","title":"深圳人才补助","reason":"","searchQuery":""}',
    );
    expect(shouldRunInitiative(decision, [])).toBe(false);

    const confident = parseInitiativeDecision(
      '{"shouldAct":true,"confidence":0.9,"opportunityKey":"shenzhen-talent-subsidy","title":"深圳人才补助","reason":"","searchQuery":""}',
    );
    expect(shouldRunInitiative(confident, ['shenzhen-talent-subsidy'])).toBe(false);
    expect(shouldRunInitiative(confident, ['深圳人才补助'])).toBe(false);
  });

  it('accepts a string true from the judge', () => {
    const decision = parseInitiativeDecision(
      '{"shouldAct":"true","confidence":"0.9","opportunityKey":"","title":"深圳人才补助","reason":"去深圳工作","searchQuery":"深圳 人才补贴"}',
    );
    expect(decision?.shouldAct).toBe(true);
    expect(decision?.opportunityKey).toBe('深圳人才补助');
  });

  it('treats short greetings as insufficient context and remembers delivered keys', () => {
    expect(hasInitiativeContext(['', '  '])).toBe(false);
    expect(hasInitiativeContext(['我下周去深圳上班'])).toBe(true);
    expect(normalizeOpportunityKey(' 深圳 人才补助 ')).toBe('深圳-人才补助');
    expect(rememberOpportunity(['a', 'b'], 'a')).toEqual(['b', 'a']);
  });

  it('treats a new work update as a cue, and ignores greetings', () => {
    expect(isSubstantiveInitiativeCue('我下周去深圳上班')).toBe(true);
    expect(isSubstantiveInitiativeCue('去深圳工作')).toBe(true);
    expect(isSubstantiveInitiativeCue('我去深圳')).toBe(true);
    expect(isSubstantiveInitiativeCue('hi')).toBe(false);
    expect(isSubstantiveInitiativeCue('好的')).toBe(false);
  });
});
