import { describe, it, expect } from 'vitest';
import { contentRangeHeader, parseByteRange } from './httpRange.js';

describe('parseByteRange', () => {
  it('returns null when header missing', () => {
    expect(parseByteRange(undefined, 100)).toBeNull();
  });

  it('parses open-ended range', () => {
    expect(parseByteRange('bytes=10-', 100)).toEqual({ start: 10, end: 99 });
  });

  it('parses closed range', () => {
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 });
  });

  it('parses suffix range', () => {
    expect(parseByteRange('bytes=-20', 100)).toEqual({ start: 80, end: 99 });
  });

  it('rejects out of bounds start', () => {
    expect(parseByteRange('bytes=100-', 100)).toBe('invalid');
  });

  it('rejects multi-range', () => {
    expect(parseByteRange('bytes=0-1,2-3', 100)).toBe('invalid');
  });

  it('builds Content-Range header', () => {
    expect(contentRangeHeader({ start: 10, end: 19 }, 100)).toBe('bytes 10-19/100');
  });
});
