import { loadDefaultConfig } from '../config/defaultConfig.js';
import { describeModel } from '../llm/modelCatalog.js';

interface StoredChatModel {
  defaultByModality?: {
    chat?: { providerId?: string; modelId?: string };
    text?: { providerId?: string; modelId?: string };
  };
}

/** 会话上下文条使用当前默认对话模型的窗口，而不是固定 128K。 */
export function contextWindowForStoredConfig(raw: string | null | undefined): number {
  const stored = parseConfig(raw);
  const selected = stored?.defaultByModality?.chat ?? stored?.defaultByModality?.text;
  if (selected?.providerId && selected?.modelId) {
    return describeModel(selected.providerId, selected.modelId).contextWindow;
  }
  const fallback = loadDefaultConfig()?.llm_config as StoredChatModel | undefined;
  const preset = fallback?.defaultByModality?.chat ?? fallback?.defaultByModality?.text;
  if (preset?.providerId && preset?.modelId) {
    return describeModel(preset.providerId, preset.modelId).contextWindow;
  }
  return describeModel('', '').contextWindow;
}

function parseConfig(raw: string | null | undefined): StoredChatModel | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as StoredChatModel;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}
