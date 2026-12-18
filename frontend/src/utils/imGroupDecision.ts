export type DecisionSelectionMode = 'single' | 'multiple';

export interface DecisionChoiceSource {
  question: string;
  options?: string[];
  selectionMode?: DecisionSelectionMode | string;
}

export function normalizeDecisionOptions(options?: string[]): string[] {
  const out: string[] = [];
  for (const raw of options ?? []) {
    const text = raw.trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out.slice(0, 6);
}

export function ensureDecisionOptions(question: string, options?: string[]): string[] {
  const cleaned = normalizeDecisionOptions(options);
  if (cleaned.length >= 2) return cleaned;
  const match = question.replace(/[？?]\s*$/, '').match(/(.{2,24}?)还是(.{2,24})$/);
  if (match) {
    const left = match[1].replace(/^.*[，,：:\s]/, '').trim();
    const right = match[2].trim();
    if (left && right && left !== right) return [left, right];
  }
  if (cleaned.length === 1) return [cleaned[0], '先按这个方案推进', '先暂停，等我补充'];
  return ['按主管建议继续推进', '先暂停，等我补充'];
}

export function inferSelectionMode(question: string, explicit?: string): DecisionSelectionMode {
  if (explicit === 'multiple' || explicit === 'single') return explicit;
  if (/哪些|多选|同时选|可以选多项|选出所有|哪几项|哪几个/.test(question)) return 'multiple';
  return 'single';
}

export function resolveDecisionChoices(decision: DecisionChoiceSource): {
  options: string[];
  selectionMode: DecisionSelectionMode;
} {
  return {
    options: ensureDecisionOptions(decision.question, decision.options),
    selectionMode: inferSelectionMode(decision.question, decision.selectionMode),
  };
}

export function formatDecisionReply(selected: string[], custom: string): string {
  const parts = selected.map((item) => item.trim()).filter(Boolean);
  const extra = custom.trim();
  if (extra && !parts.includes(extra)) parts.push(extra);
  return parts.join('；');
}
