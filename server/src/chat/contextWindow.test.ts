import { describe, expect, it } from 'vitest';
import { describeModel } from '../llm/modelCatalog.js';
import { contextWindowForStoredConfig } from './contextWindow.js';

describe('contextWindowForStoredConfig', () => {
  it('uses the configured chat model window', () => {
    const raw = JSON.stringify({
      defaultByModality: { chat: { providerId: 'anthropic', modelId: 'claude-sonnet-4-20250514' } },
    });
    expect(contextWindowForStoredConfig(raw)).toBe(describeModel('anthropic', 'claude-sonnet-4-20250514').contextWindow);
    expect(contextWindowForStoredConfig(raw)).not.toBe(128_000);
  });

  it('falls back when the stored config is missing or invalid', () => {
    expect(contextWindowForStoredConfig(null)).toBeGreaterThan(0);
    expect(contextWindowForStoredConfig('{')).toBeGreaterThan(0);
  });
});
