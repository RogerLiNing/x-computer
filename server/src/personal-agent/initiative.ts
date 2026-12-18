/**
 * 个人助理主动办事的判断层。
 * 采用类似 Jev 的做法：先对当前状态做结构化判断（是否行动、把握、机会），
 * 把握足够时再交给后续步骤去调研和触达。
 */

export const INITIATIVE_CONFIDENCE_THRESHOLD = 0.72;
export const MAX_DELIVERED_OPPORTUNITIES = 50;

export interface InitiativeDecision {
  shouldAct: boolean;
  confidence: number;
  opportunityKey: string;
  title: string;
  reason: string;
  searchQuery: string;
}

export interface InitiativeJudgeInput {
  context: string;
  deliveredOpportunityKeys: string[];
}

export function normalizeOpportunityKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

export function extractJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced?.[1] ?? trimmed).trim();
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed = JSON.parse(candidate.slice(start, end + 1)) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function parseInitiativeDecision(raw: string): InitiativeDecision | null {
  const parsed = extractJsonObject(raw);
  if (!parsed) return null;
  const confidence = typeof parsed.confidence === 'number' ? parsed.confidence : Number(parsed.confidence);
  const title = typeof parsed.title === 'string' ? parsed.title.trim().slice(0, 80) : '';
  const opportunityKey = normalizeOpportunityKey(
    typeof parsed.opportunityKey === 'string' && parsed.opportunityKey.trim()
      ? parsed.opportunityKey
      : title,
  );
  const reason = typeof parsed.reason === 'string' ? parsed.reason.trim().slice(0, 300) : '';
  const searchQuery = typeof parsed.searchQuery === 'string' ? parsed.searchQuery.trim().slice(0, 120) : '';
  if (!Number.isFinite(confidence)) return null;
  const shouldAct = parsed.shouldAct === true || parsed.shouldAct === 'true' || parsed.shouldAct === 1;
  return {
    shouldAct,
    confidence: Math.max(0, Math.min(1, confidence)),
    opportunityKey,
    title,
    reason,
    searchQuery,
  };
}

export function opportunityKeysFor(decision: Pick<InitiativeDecision, 'opportunityKey' | 'title'>): string[] {
  return Array.from(
    new Set(
      [decision.opportunityKey, normalizeOpportunityKey(decision.title)].filter(Boolean),
    ),
  );
}

export function shouldRunInitiative(
  decision: InitiativeDecision | null,
  deliveredOpportunityKeys: string[],
): decision is InitiativeDecision {
  if (!decision?.shouldAct) return false;
  if (decision.confidence < INITIATIVE_CONFIDENCE_THRESHOLD) return false;
  if (!decision.opportunityKey || !decision.title) return false;
  return opportunityKeysFor(decision).every((key) => !deliveredOpportunityKeys.includes(key));
}

export function hasInitiativeContext(parts: Array<string | null | undefined>): boolean {
  return parts.some((part) => (part ?? '').trim().length >= 2);
}

const GREETING_OR_ACK = /^(hi|hello|嗨|你好|您好|hey|hallo|好的|嗯|嗯嗯|ok|okay)[!,。！]*$/i;

/** 对话里出现了值得回头判断的新情况，寒暄和过短回复不算。 */
export function isSubstantiveInitiativeCue(message: string | null | undefined): boolean {
  const trimmed = (message ?? '').trim();
  if (!trimmed || GREETING_OR_ACK.test(trimmed)) return false;
  const hasCjk = /[\u4e00-\u9fff]/.test(trimmed);
  return trimmed.length >= (hasCjk ? 4 : 8);
}

export function rememberOpportunity(keys: string[], opportunityKey: string | string[]): string[] {
  const incoming = (Array.isArray(opportunityKey) ? opportunityKey : [opportunityKey]).filter(Boolean);
  const next = keys.filter((key) => !incoming.includes(key));
  next.push(...incoming);
  return next.slice(-MAX_DELIVERED_OPPORTUNITIES);
}
