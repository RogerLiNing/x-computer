import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { installFromGithub, parseGithubSkillSource } from './install.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'skill-github-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
});

async function skillZip(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  return Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
}

describe('parseGithubSkillSource', () => {
  it('识别仓库 URL、github 前缀和 npx skills add 命令', () => {
    expect(parseGithubSkillSource('https://github.com/dmoshehun-prog/learn-from-materials')).toEqual({
      owner: 'dmoshehun-prog',
      repo: 'learn-from-materials',
    });
    expect(parseGithubSkillSource('github:dmoshehun-prog/learn-from-materials')).toEqual({
      owner: 'dmoshehun-prog',
      repo: 'learn-from-materials',
    });
    expect(parseGithubSkillSource('npx skills add https://github.com/dmoshehun-prog/learn-from-materials --skill learn-from-materials')).toEqual({
      owner: 'dmoshehun-prog',
      repo: 'learn-from-materials',
      skill: 'learn-from-materials',
    });
    expect(parseGithubSkillSource('url:https://github.com/owner/repo.git')).toEqual({
      owner: 'owner',
      repo: 'repo',
    });
  });

  it('拒绝非 GitHub 地址和路径穿越', () => {
    expect(parseGithubSkillSource('https://evil.example/owner/repo')).toBeNull();
    expect(parseGithubSkillSource('github:../etc/passwd')).toBeNull();
    expect(parseGithubSkillSource('openclaw/skills/weather')).toBeNull();
    expect(parseGithubSkillSource('skillhub:learn-from-materials')).toBeNull();
  });
});

describe('installFromGithub', () => {
  it('下载 GitHub zip 后按技能名安装到目标目录', async () => {
    const root = await makeTempDir();
    const zip = await skillZip({
      'learn-from-materials-main/SKILL.md': '---\nname: learn-from-materials\ndescription: 把材料变成学习页\n---\n\n# 学习\n',
      'learn-from-materials-main/references/guide.md': '# 指南\n',
    });
    const fetchImpl = (async (url: string) => {
      expect(url).toBe('https://codeload.github.com/dmoshehun-prog/learn-from-materials/zip/HEAD');
      return new Response(new Uint8Array(zip), { status: 200, headers: { 'content-type': 'application/zip' } });
    }) as typeof fetch;

    const result = await installFromGithub(
      'https://github.com/dmoshehun-prog/learn-from-materials',
      root,
      fetchImpl as never,
    );

    expect(result.ok).toBe(true);
    expect(result.skillName).toBe('learn-from-materials');
    expect(result.dirName).toBe('learn-from-materials');
    expect(fs.existsSync(path.join(root, 'learn-from-materials', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'learn-from-materials', 'references', 'guide.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'learn-from-materials-main'))).toBe(false);
  });

  it('仓库不存在时返回失败，不写技能目录', async () => {
    const root = await makeTempDir();
    const fetchImpl = (async () => new Response('missing', { status: 404 })) as typeof fetch;
    const result = await installFromGithub('github:nobody/missing-skill', root, fetchImpl as never);
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/未找到/);
    expect(fs.readdirSync(root)).toEqual([]);
  });
});
