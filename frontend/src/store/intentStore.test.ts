import { beforeEach, describe, expect, it } from 'vitest';
import { useIntentStore } from './intentStore';

describe('intent handoff store', () => {
  beforeEach(() => useIntentStore.setState({ pending: null }));

  it('holds a submitted request until a chat window takes it', () => {
    const id = useIntentStore.getState().submit('  订明天去长沙的高铁  ');
    expect(id).not.toBeNull();
    expect(useIntentStore.getState().pending).toEqual({ id, text: '订明天去长沙的高铁' });
  });

  it('ignores input that is not a request', () => {
    expect(useIntentStore.getState().submit('   ')).toBeNull();
    expect(useIntentStore.getState().pending).toBeNull();
  });

  it('hands the request to exactly one taker', () => {
    const id = useIntentStore.getState().submit('写周报')!;
    expect(useIntentStore.getState().take(id)).toEqual({ id, text: '写周报' });
    expect(useIntentStore.getState().take(id)).toBeNull();
    expect(useIntentStore.getState().pending).toBeNull();
  });

  it('does not release a newer request to a taker holding an old id', () => {
    const first = useIntentStore.getState().submit('第一件事')!;
    const second = useIntentStore.getState().submit('第二件事')!;
    expect(first).not.toBe(second);
    expect(useIntentStore.getState().take(first)).toBeNull();
    expect(useIntentStore.getState().pending?.text).toBe('第二件事');
  });
});
