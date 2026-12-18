import { describe, expect, it } from 'vitest';
import {
  extractGithubTrendingRepos,
  extractHttpUrls,
  htmlToText,
  isOperationalBlocker,
  isUserInstruction,
  shouldAskUserDecision,
} from './workGroupWeb.js';

describe('workGroupWeb helpers', () => {
  it('extracts the trending url from a task goal', () => {
    expect(extractHttpUrls('每天总结 https://github.com/trending 上面的GitHub仓库')).toEqual([
      'https://github.com/trending',
    ]);
  });

  it('strips html into readable text', () => {
    expect(htmlToText('<html><script>bad()</script><h1>Hello</h1><p>World &amp; more</p></html>')).toContain(
      'Hello',
    );
    expect(htmlToText('<p>World &amp; more</p>')).toContain('World & more');
  });

  it('reads repository links from a trending page', () => {
    const html = `
      <a href="/topics/foo">topic</a>
      <h2><a href="/acme/rocket">acme / rocket</a></h2>
      <h2><a href="/openai/gym">openai / gym</a></h2>
    `;
    expect(extractGithubTrendingRepos(html)).toEqual(['acme/rocket', 'openai/gym']);
  });

  it('treats missing page access as an operational blocker, not a user decision', () => {
    const question = '请提供今日 GitHub Trending 的原始 HTML或完整仓库清单，或为情报调研员开放只读网页/API访问权限';
    expect(isOperationalBlocker(question)).toBe(true);
    expect(shouldAskUserDecision(question, ['方案A', '方案B'])).toBe(false);
  });

  it('still asks the user for a real pricing decision', () => {
    expect(shouldAskUserDecision('首月推广价定 99 元还是 199 元？', ['定 99 元快速获客', '定 199 元保毛利'])).toBe(
      true,
    );
  });

  it('treats a complaint about doing the work as an instruction', () => {
    expect(isUserInstruction('主管啊，你要让他们自己去访问页面，读取内容啊，你让我做什么给你')).toBe(true);
    expect(isUserInstruction('定 99 元快速获客', ['定 99 元快速获客', '定 199 元保毛利'])).toBe(false);
    expect(isUserInstruction('再加一条短信', ['公众号', '邮件'])).toBe(false);
  });
});

describe('decision choices', () => {
  it('keeps provided options and fills fallbacks when none are given', async () => {
    const { ensureDecisionOptions, inferSelectionMode } = await import('./workGroupWeb.js');
    expect(ensureDecisionOptions('首月推广价定多少？', ['定 99 元快速获客', '定 199 元保毛利'])).toEqual([
      '定 99 元快速获客',
      '定 199 元保毛利',
    ]);
    expect(ensureDecisionOptions('要不要对外发布？')).toEqual(['按主管建议继续推进', '先暂停，等我补充']);
    expect(inferSelectionMode('这次要覆盖哪些渠道？')).toBe('multiple');
    expect(inferSelectionMode('首月推广价定 99 元还是 199 元？')).toBe('single');
  });
});
