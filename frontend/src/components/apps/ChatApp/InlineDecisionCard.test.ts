import { createElement } from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ChatRunSnapshot } from '@/utils/api';
import { InlineDecisionCard, hasPendingDecision } from './InlineDecisionCard';

const baseRun: ChatRunSnapshot = {
  id: 'run-1',
  sessionId: 'sess-1',
  status: 'blocked',
  content: '有条命令需要你决定，尚未执行。',
  artifacts: [],
  toolCalls: [],
  updatedAt: Date.now(),
  canResume: false,
};

describe('InlineDecisionCard', () => {
  it('renders pending shell approval command, workdir, and action buttons inline', () => {
    const run: ChatRunSnapshot = {
      ...baseRun,
      shellApproval: {
        id: 'app-1',
        toolCallId: 'tc-1',
        command: 'grep -rn "商业保险" tool-results/',
        workdir: '.',
        timeout: 30000,
        workspace: '/tmp/ws',
        executionMode: 'container',
        hash: 'h1',
        expiresAt: Date.now() + 60_000,
        status: 'pending',
      },
    };
    expect(hasPendingDecision(run)).toBe(true);
    const html = renderToStaticMarkup(createElement(InlineDecisionCard, { run }));
    expect(html).toContain('商业保险');
    expect(html).toContain('允许这一次');
    expect(html).toContain('不执行这条命令');
    expect(html).toContain('目录：.');
  });

  it('renders pending send approval recipient and message body inline', () => {
    const run: ChatRunSnapshot = {
      ...baseRun,
      sendApproval: {
        id: 'send-1',
        toolCallId: 'tc-2',
        toolName: 'x.send_email',
        input: { to: 'boss@example.com', subject: '保单汇总', body: '已整理完成' },
        hash: 'h2',
        expiresAt: Date.now() + 60_000,
        status: 'pending',
      },
    };
    expect(hasPendingDecision(run)).toBe(true);
    const html = renderToStaticMarkup(createElement(InlineDecisionCard, { run }));
    expect(html).toContain('boss@example.com');
    expect(html).toContain('保单汇总');
    expect(html).toContain('已整理完成');
    expect(html).toContain('确认发送这一次');
  });

  it('renders pending user question with clickable options inline', () => {
    const run: ChatRunSnapshot = {
      ...baseRun,
      userQuestion: {
        id: 'q-1',
        toolCallId: 'tc-3',
        question: '要导出成 PDF 还是 Excel？',
        options: ['PDF', 'Excel'],
        status: 'pending',
      },
    };
    expect(hasPendingDecision(run)).toBe(true);
    const html = renderToStaticMarkup(createElement(InlineDecisionCard, { run }));
    expect(html).toContain('要导出成 PDF 还是 Excel？');
    expect(html).toContain('PDF');
    expect(html).toContain('Excel');
    expect(html).toContain('补充好了，继续做');
  });
});
