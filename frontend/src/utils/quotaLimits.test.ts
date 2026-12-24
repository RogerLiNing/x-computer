import { describe, expect, it } from 'vitest';
import { isUnlimitedLimit } from './quotaLimits';

describe('isUnlimitedLimit', () => {
  it('treats -1, Infinity and the null that JSON makes of Infinity as unlimited', () => {
    expect(isUnlimitedLimit(-1)).toBe(true);
    expect(isUnlimitedLimit(Infinity)).toBe(true);
    expect(isUnlimitedLimit(JSON.parse(JSON.stringify({ limit: Infinity })).limit)).toBe(true);
    expect(isUnlimitedLimit(undefined)).toBe(true);
  });

  it('keeps real limits, including zero', () => {
    expect(isUnlimitedLimit(100)).toBe(false);
    expect(isUnlimitedLimit(0)).toBe(false);
  });
});
