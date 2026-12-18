import { describe, expect, it } from 'vitest';
import {
  ensureDecisionOptions,
  formatDecisionReply,
  inferSelectionMode,
  resolveDecisionChoices,
} from './imGroupDecision';

describe('im group decision choices', () => {
  it('fills clickable options when the supervisor did not provide any', () => {
    expect(ensureDecisionOptions('要不要对外发布？')).toEqual(['按主管建议继续推进', '先暂停，等我补充']);
    expect(resolveDecisionChoices({ question: '这次要覆盖哪些渠道？' }).selectionMode).toBe('multiple');
  });

  it('formats multi-select and custom input into one reply', () => {
    expect(formatDecisionReply(['公众号', '邮件'], '再加一条站内信')).toBe('公众号；邮件；再加一条站内信');
    expect(formatDecisionReply(['定 99 元快速获客'], '')).toBe('定 99 元快速获客');
  });

  it('keeps a pricing question as single choice', () => {
    expect(inferSelectionMode('首月推广价定 99 元还是 199 元？')).toBe('single');
  });
});
