import { describe, expect, it } from 'vitest';
import { encodeForTransfer } from './transfer.js';

describe('encodeForTransfer', () => {
  it('sends valid UTF-8 text as utf8', () => {
    expect(encodeForTransfer(Buffer.from('# 报告\n一切正常', 'utf8'))).toEqual({ content: '# 报告\n一切正常', encoding: 'utf8' });
  });
  it('sends binary (NUL bytes or invalid UTF-8) as base64', () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0]);
    expect(encodeForTransfer(png)).toEqual({ content: png.toString('base64'), encoding: 'base64' });
    const invalid = Buffer.from([0xff, 0xfe, 0x41]);
    expect(encodeForTransfer(invalid).encoding).toBe('base64');
  });
});
