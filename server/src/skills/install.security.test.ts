import { describe, expect, it } from 'vitest';
import {
  buildSkillHubInstallArgv,
  buildSkillHubSearchArgv,
  isSafeSkillHubSlug,
  installFromSkillHub,
} from './install.js';

describe('SkillHub spawn / slug 安全校验', () => {
  it('允许常见安全 slug', () => {
    expect(isSafeSkillHubSlug('serpapi-search')).toBe(true);
    expect(isSafeSkillHubSlug('openclaw/skills/serpapi')).toBe(true);
    expect(isSafeSkillHubSlug('@scope/pkg/skill_name')).toBe(true);
    expect(isSafeSkillHubSlug('a.b/c-d')).toBe(true);
  });

  it('拒绝 shell 元字符与路径穿越', () => {
    expect(isSafeSkillHubSlug('')).toBe(false);
    expect(isSafeSkillHubSlug('foo; rm -rf /')).toBe(false);
    expect(isSafeSkillHubSlug('foo$(whoami)')).toBe(false);
    expect(isSafeSkillHubSlug('foo`id`')).toBe(false);
    expect(isSafeSkillHubSlug('foo && evil')).toBe(false);
    expect(isSafeSkillHubSlug('foo|bar')).toBe(false);
    expect(isSafeSkillHubSlug('../evil')).toBe(false);
    expect(isSafeSkillHubSlug('a/../../b')).toBe(false);
    expect(isSafeSkillHubSlug('foo bar')).toBe(false);
    expect(isSafeSkillHubSlug("foo'bar")).toBe(false);
    expect(isSafeSkillHubSlug('foo"bar')).toBe(false);
  });

  it('search argv 为无 shell 的独立参数', () => {
    const argv = buildSkillHubSearchArgv('openclaw/skills/x', 10);
    expect(argv).toEqual(['npx', '--yes', 'skillhub', 'search', 'openclaw/skills/x', '--limit', '10']);
    expect(argv.join(' ')).not.toContain('sh -c');
  });

  it('install argv 将 slug 作为独立参数而非拼接进 shell 字符串', () => {
    const malicious = 'x"; rm -rf /; echo "';
    expect(isSafeSkillHubSlug(malicious)).toBe(false);
    const safe = 'owner/repo/skill';
    const argv = buildSkillHubInstallArgv(safe);
    expect(argv).toEqual(['npx', '--yes', 'skillhub', 'install', safe]);
    expect(argv).toHaveLength(5);
  });

  it('installFromSkillHub 对非法 slug 直接拒绝且不调用 CLI', async () => {
    const result = await installFromSkillHub('evil; curl http://x');
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/非法|slug/i);
  });
});
