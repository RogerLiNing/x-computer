/** Text travels as utf8; anything with NUL bytes or invalid UTF-8 travels as base64. */
export function encodeForTransfer(data: Buffer): { content: string; encoding: 'utf8' | 'base64' } {
  const probe = data.subarray(0, 8000);
  if (probe.includes(0)) return { content: data.toString('base64'), encoding: 'base64' };
  const text = data.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(data)) return { content: data.toString('base64'), encoding: 'base64' };
  return { content: text, encoding: 'utf8' };
}
