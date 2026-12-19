/**
 * HTTP Range 解析与响应头辅助（断点续传）。
 */

export type ByteRange = { start: number; end: number };

/** 解析 `Range: bytes=...`；仅支持单一连续区间。无效返回 'invalid'，无 Range 返回 null。 */
export function parseByteRange(header: string | undefined, size: number): ByteRange | null | 'invalid' {
  if (!header || typeof header !== 'string') return null;
  const trimmed = header.trim();
  if (!trimmed.toLowerCase().startsWith('bytes=')) return 'invalid';
  const spec = trimmed.slice(6).trim();
  if (!spec || spec.includes(',')) return 'invalid';

  if (spec.startsWith('-')) {
    const suffix = Number(spec.slice(1));
    if (!Number.isInteger(suffix) || suffix <= 0) return 'invalid';
    if (size === 0) return 'invalid';
    const length = Math.min(suffix, size);
    return { start: size - length, end: size - 1 };
  }

  const dash = spec.indexOf('-');
  if (dash < 0) return 'invalid';
  const startRaw = spec.slice(0, dash);
  const endRaw = spec.slice(dash + 1);
  if (!startRaw) return 'invalid';
  const start = Number(startRaw);
  if (!Number.isInteger(start) || start < 0) return 'invalid';
  if (start >= size) return 'invalid';
  const end = endRaw === '' ? size - 1 : Number(endRaw);
  if (!Number.isInteger(end) || end < start) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

export function contentRangeHeader(range: ByteRange, size: number): string {
  return `bytes ${range.start}-${range.end}/${size}`;
}
