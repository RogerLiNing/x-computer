import { describe, expect, it } from 'vitest';
import { applyFinderSelection, nextUntitledName } from './finderSelection';

describe('applyFinderSelection', () => {
  const names = ['a', 'b', 'c', 'd'];

  it('click selects a single item', () => {
    expect(applyFinderSelection(names, [], 'b', {}, null).selected).toEqual(new Set(['b']));
  });

  it('meta click toggles membership', () => {
    const once = applyFinderSelection(names, ['a'], 'c', { metaKey: true }, 'a');
    expect(once.selected).toEqual(new Set(['a', 'c']));
    const twice = applyFinderSelection(names, once.selected, 'a', { metaKey: true }, 'c');
    expect(twice.selected).toEqual(new Set(['c']));
  });

  it('shift click selects a range', () => {
    const result = applyFinderSelection(names, ['a'], 'c', { shiftKey: true }, 'a');
    expect(result.selected).toEqual(new Set(['a', 'b', 'c']));
  });
});

describe('nextUntitledName', () => {
  it('uses Finder-style numbered names', () => {
    expect(nextUntitledName([])).toBe('未命名文件夹');
    expect(nextUntitledName(['未命名文件夹'])).toBe('未命名文件夹 2');
    expect(nextUntitledName(['未命名文件夹', '未命名文件夹 2'])).toBe('未命名文件夹 3');
  });
});
