/**
 * 项目群公开网页读取：从任务目标里找出 URL，抓取正文，供群内 Bot 自己阅读。
 * 只访问公网 HTTP(S)，不把“打不开页面”升级成用户拍板。
 */

import { safeFetch } from '../security/ssrf.js';

const MAX_SEED_URLS = 6;
const MAX_TRENDING_REPOS = 25;
const MAX_PAGE_CHARS = 7000;
const MAX_CONTEXT_CHARS = 36000;
const FETCH_TIMEOUT_MS = 12000;
const FETCH_CONCURRENCY = 4;

const SKIP_GITHUB_OWNERS = new Set([
  'topics',
  'trending',
  'settings',
  'features',
  'collections',
  'events',
  'sponsors',
  'about',
  'pricing',
  'login',
  'signup',
  'marketplace',
  'explore',
  'notifications',
  'pulls',
  'issues',
  'orgs',
  'users',
  'apps',
  'security',
  'customer-stories',
  'readme',
  'site',
  'contact',
]);

export interface FetchedPage {
  url: string;
  text: string;
  html?: string;
}

export type PageFetcher = (url: string) => Promise<FetchedPage | null>;

const OPERATIONAL_RE =
  /无法访问|打不开|没有.{0,12}工具|工具列表为空|未.{0,8}挂载|网页|页面|http|https|抓取|读取内容|读取页面|原始\s*html|仓库清单|开放.{0,12}(权限|访问)|网络访问|转交|方案执行官|trending|github\.com|请提供今日|请为本节点|注入可用/i;

const REAL_DECISION_RE =
  /预算|定价|报价|付费|花钱|对外发布|公开发布|上线策略|删除|不可逆|授权账号|签约|合同|二选一|还是|选哪个|要不要/i;

export function extractHttpUrls(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"'）)\]，。；;」』】》]+/gi) ?? [];
  const urls: string[] = [];
  for (const raw of found) {
    const cleaned = raw.replace(/[.,;:!?]+$/g, '');
    try {
      const url = new URL(cleaned);
      if (url.protocol !== 'http:' && url.protocol !== 'https:') continue;
      if (!urls.includes(url.href)) urls.push(url.href);
    } catch {
      // 忽略无法解析的片段
    }
  }
  return urls.slice(0, MAX_SEED_URLS);
}

export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|h[1-6]|li|tr|section|article)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function extractGithubTrendingRepos(html: string): string[] {
  const repos: string[] = [];
  const re = /href="\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)"/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html))) {
    const owner = match[1];
    const repo = match[2];
    if (SKIP_GITHUB_OWNERS.has(owner.toLowerCase())) continue;
    if (repo.toLowerCase() === 'blob' || repo.toLowerCase() === 'tree') continue;
    const full = `${owner}/${repo}`;
    if (!repos.includes(full)) repos.push(full);
    if (repos.length >= MAX_TRENDING_REPOS) break;
  }
  return repos;
}

export function isGithubTrendingUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return /(^|\.)github\.com$/i.test(parsed.hostname) && /^\/trending(\/|$)/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function isOperationalBlocker(question: string, context?: string): boolean {
  const text = `${question}\n${context ?? ''}`.trim();
  if (!text) return false;
  return OPERATIONAL_RE.test(text);
}

export function shouldAskUserDecision(question: string, options?: string[], context?: string): boolean {
  if (isOperationalBlocker(question, context)) return false;
  if (options && options.length >= 2) return true;
  return REAL_DECISION_RE.test(`${question}\n${context ?? ''}`);
}

export function isUserInstruction(text: string, options?: string[]): boolean {
  const trimmed = text.trim();
  if (options?.some((opt) => trimmed === opt || trimmed.includes(opt))) return false;
  if (trimmed.length <= 24 && /^(同意|可以|就这样|按此|选|定|用|采用)/.test(trimmed)) return false;
  return /自己去|不要问我|别问我|你让我做什么|你们自己|让他们自己|不用问/.test(trimmed);
}

export type DecisionSelectionMode = 'single' | 'multiple';

export function normalizeDecisionOptions(options?: string[]): string[] {
  const out: string[] = [];
  for (const raw of options ?? []) {
    const text = raw.trim();
    if (text && !out.includes(text)) out.push(text);
  }
  return out.slice(0, 6);
}

export function extractEitherOrOptions(question: string): string[] {
  const match = question.replace(/[？?]\s*$/, '').match(/(.{2,24}?)还是(.{2,24})$/);
  if (!match) return [];
  const left = match[1].replace(/^.*[，,：:\s]/, '').trim();
  const right = match[2].trim();
  if (!left || !right || left === right) return [];
  return [left, right];
}

export function ensureDecisionOptions(question: string, options?: string[]): string[] {
  const cleaned = normalizeDecisionOptions(options);
  if (cleaned.length >= 2) return cleaned;
  const extracted = extractEitherOrOptions(question);
  if (extracted.length >= 2) return extracted;
  if (cleaned.length === 1) return [cleaned[0], '先按这个方案推进', '先暂停，等我补充'];
  return ['按主管建议继续推进', '先暂停，等我补充'];
}

export function inferSelectionMode(question: string, explicit?: string): DecisionSelectionMode {
  if (explicit === 'multiple' || explicit === 'single') return explicit;
  if (/哪些|多选|同时选|可以选多项|选出所有|哪几项|哪几个/.test(question)) return 'multiple';
  return 'single';
}

async function mapPool<T, R>(items: T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function run() {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await worker(items[idx]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => run()));
  return out;
}

export async function defaultFetchPage(url: string): Promise<FetchedPage | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await safeFetch(url, {
      method: 'GET',
      headers: {
        'User-Agent': 'x-computer-work-group',
        Accept: 'text/html,application/xhtml+xml,application/json,text/plain;q=0.9,*/*;q=0.8',
      },
      signal: controller.signal,
    });
    const raw = await res.text();
    const contentType = res.headers.get('content-type') ?? '';
    const html = contentType.includes('html') || /<html|<body|<a\s/i.test(raw) ? raw : undefined;
    const text = (html ? htmlToText(raw) : raw).slice(0, MAX_PAGE_CHARS);
    if (!res.ok && !text) return { url, text: `读取失败：HTTP ${res.status}` };
    return { url, text: text || `读取失败：HTTP ${res.status}`, html };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { url, text: `读取失败：${msg}` };
  } finally {
    clearTimeout(timer);
  }
}

function readmeUrl(fullName: string): string {
  return `https://raw.githubusercontent.com/${fullName}/HEAD/README.md`;
}

export async function gatherWorkGroupWebContext(params: {
  texts: string[];
  extraUrls?: string[];
  fetchPage?: PageFetcher;
}): Promise<string> {
  const fetchPage = params.fetchPage ?? defaultFetchPage;
  const seeds = extractHttpUrls([...params.texts, ...(params.extraUrls ?? [])].join('\n'));
  for (const extra of params.extraUrls ?? []) {
    if (!seeds.includes(extra) && /^https?:\/\//i.test(extra)) seeds.push(extra);
  }
  if (seeds.length === 0) return '';

  const pages = await mapPool(seeds.slice(0, MAX_SEED_URLS), FETCH_CONCURRENCY, (url) => fetchPage(url));
  const blocks: string[] = [];
  const repoNames: string[] = [];

  for (const page of pages) {
    if (!page) continue;
    blocks.push(`## ${page.url}\n${page.text.slice(0, MAX_PAGE_CHARS)}`);
    if (page.html && isGithubTrendingUrl(page.url)) {
      repoNames.push(...extractGithubTrendingRepos(page.html));
    }
  }

  const uniqueRepos = [...new Set(repoNames)].slice(0, MAX_TRENDING_REPOS);
  if (uniqueRepos.length > 0) {
    const readmes = await mapPool(uniqueRepos, FETCH_CONCURRENCY, async (fullName) => {
      const page = await fetchPage(readmeUrl(fullName));
      const body = page?.text?.trim() || '（该仓库没有读到 README）';
      return `## 仓库 ${fullName}\n链接：https://github.com/${fullName}\n${body.slice(0, 1800)}`;
    });
    blocks.push(`今日 Trending 仓库 ${uniqueRepos.length} 个：${uniqueRepos.join('、')}`);
    blocks.push(...readmes);
  }

  return blocks.join('\n\n').slice(0, MAX_CONTEXT_CHARS);
}
