import { describe, expect, it } from 'vitest';
import {
  INTENT_MAX_LENGTH,
  decideIntentDelivery,
  normalizeIntent,
  shouldLeadWithIntent,
} from './assistantIntent';

describe('normalizeIntent', () => {
  it('trims surrounding whitespace and keeps inner text', () => {
    expect(normalizeIntent('  帮我整理 本周的会议纪要 \n')).toBe('帮我整理 本周的会议纪要');
  });

  it('returns null for empty or whitespace-only input', () => {
    expect(normalizeIntent('')).toBeNull();
    expect(normalizeIntent('   \n\t')).toBeNull();
  });

  it('returns null for a tag filter, which is a search and not a request', () => {
    expect(normalizeIntent('#工作')).toBeNull();
  });

  it('rejects text longer than the limit instead of silently cutting it', () => {
    expect(normalizeIntent('a'.repeat(INTENT_MAX_LENGTH))).toHaveLength(INTENT_MAX_LENGTH);
    expect(normalizeIntent('a'.repeat(INTENT_MAX_LENGTH + 1))).toBeNull();
  });
});

describe('shouldLeadWithIntent', () => {
  it('leads when nothing else matches', () => {
    expect(shouldLeadWithIntent('终端', 0)).toBe(true);
  });

  it('lets a short keyword open its matching app first', () => {
    expect(shouldLeadWithIntent('终端', 2)).toBe(false);
    expect(shouldLeadWithIntent('chat', 1)).toBe(false);
  });

  it('leads for sentence-like input even when something matches', () => {
    expect(shouldLeadWithIntent('帮我把文件夹里的发票汇总成表格', 3)).toBe(true);
    expect(shouldLeadWithIntent('open the terminal and run tests', 1)).toBe(true);
  });
});

describe('decideIntentDelivery', () => {
  const idle = { sessionLoading: false, busy: false, hasSession: false };

  it('waits while the conversation is still being restored', () => {
    expect(decideIntentDelivery({ ...idle, sessionLoading: true })).toBe('wait');
  });

  it('keeps the request as a draft while the assistant is busy, even mid-restore', () => {
    expect(decideIntentDelivery({ ...idle, busy: true })).toBe('draft');
    expect(decideIntentDelivery({ ...idle, busy: true, hasSession: true })).toBe('draft');
  });

  it('opens a fresh conversation before sending into an existing one', () => {
    expect(decideIntentDelivery({ ...idle, hasSession: true })).toBe('new-session');
  });

  it('sends once the conversation is fresh and idle', () => {
    expect(decideIntentDelivery(idle)).toBe('send');
  });
});
