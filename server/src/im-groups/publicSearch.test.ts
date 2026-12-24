import { describe, expect, it } from 'vitest';
import { asksForTrendingRepos, publicQuery, searchQuery } from './publicSearch.js';
import type { WorkGroup } from './types.js';

const group = { messages: [] } as unknown as WorkGroup;

describe('public search topic', () => {
  it('keeps a query whose words are already in the user request', () => {
    expect(publicQuery('热门仓库', group, '看热门仓库')).toBe('热门仓库');
  });

  it('does not accept a model rewrite that adds words the user did not say', () => {
    expect(publicQuery('GitHub Trending', group, '看热门仓库')).toBe('');
    expect(publicQuery('今日热门仓库', group, '看热门仓库')).toBe('');
  });

  it('falls back to the user request when a search rewrite is rejected', () => {
    expect(searchQuery('GitHub Trending', group, '看热门仓库')).toBe('看热门仓库');
    expect(searchQuery('unrelated 新闻', group, '查一下最新新闻')).toBe('查一下最新新闻');
  });

  it('still refuses secrets and an explicit offline instruction', () => {
    expect(searchQuery('secret@example.org', group, '查 secret@example.org')).toBe('');
    expect(searchQuery('declaude 新闻', group, '不要联网，复述旧消息')).toBe('');
  });

  it('recognizes a request to see trending repositories', () => {
    expect(asksForTrendingRepos('看热门仓库')).toBe(true);
    expect(asksForTrendingRepos('今日热门仓库')).toBe(true);
    expect(asksForTrendingRepos('不是仓库，是新闻')).toBe(false);
  });
});
