export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export function normalizeRect(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return {
    left: Math.min(a.x, b.x),
    top: Math.min(a.y, b.y),
    right: Math.max(a.x, b.x),
    bottom: Math.max(a.y, b.y),
  };
}

export function rectsIntersect(a: Rect, b: Rect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}

export function namesInMarquee(
  items: Array<{ name: string; rect: Rect }>,
  marquee: Rect,
): string[] {
  return items.filter((item) => rectsIntersect(item.rect, marquee)).map((item) => item.name);
}
