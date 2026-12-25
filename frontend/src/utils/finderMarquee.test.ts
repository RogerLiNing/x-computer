import { describe, expect, it } from 'vitest';
import { namesInMarquee, normalizeRect, rectsIntersect } from './finderMarquee';

describe('finderMarquee', () => {
  it('normalizes drag corners', () => {
    expect(normalizeRect({ x: 30, y: 40 }, { x: 10, y: 5 })).toEqual({
      left: 10, top: 5, right: 30, bottom: 40,
    });
  });

  it('selects items whose boxes intersect the marquee', () => {
    const marquee = normalizeRect({ x: 0, y: 0 }, { x: 50, y: 50 });
    const names = namesInMarquee([
      { name: 'a', rect: { left: 10, top: 10, right: 20, bottom: 20 } },
      { name: 'b', rect: { left: 80, top: 80, right: 90, bottom: 90 } },
      { name: 'c', rect: { left: 40, top: 40, right: 70, bottom: 70 } },
    ], marquee);
    expect(names).toEqual(['a', 'c']);
    expect(rectsIntersect(marquee, { left: 50, top: 50, right: 60, bottom: 60 })).toBe(false);
  });
});
