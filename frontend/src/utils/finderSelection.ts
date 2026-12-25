/** Finder 风格选中：单击单选，⌘/Ctrl 切换，Shift 连选。 */

export function applyFinderSelection(
  names: string[],
  current: Iterable<string>,
  clicked: string,
  modifiers: { metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean },
  lastClicked: string | null,
): { selected: Set<string>; lastClicked: string } {
  if (modifiers.shiftKey && lastClicked) {
    const a = names.indexOf(lastClicked);
    const b = names.indexOf(clicked);
    if (a >= 0 && b >= 0) {
      const [lo, hi] = a < b ? [a, b] : [b, a];
      return { selected: new Set(names.slice(lo, hi + 1)), lastClicked };
    }
  }
  if (modifiers.metaKey || modifiers.ctrlKey) {
    const next = new Set(current);
    if (next.has(clicked)) next.delete(clicked);
    else next.add(clicked);
    return { selected: next, lastClicked: clicked };
  }
  return { selected: new Set([clicked]), lastClicked: clicked };
}

export function nextUntitledName(existing: string[], base = '未命名文件夹'): string {
  if (!existing.includes(base)) return base;
  for (let i = 2; i < 1000; i++) {
    const name = `${base} ${i}`;
    if (!existing.includes(name)) return name;
  }
  return `${base} ${Date.now()}`;
}
