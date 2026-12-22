import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  discoverSkills,
  resolveBuiltinSkillsRoot,
  setProjectSkillsRoot,
  setSkillsRoot,
  setGetSkillsRootForUser,
  resetSkillDiscoveryState,
  getDiscoveredSkills,
  getSkillContentByName,
  readSkillSidecar,
} from './discovery.js';
import { expandSkillCommand } from './skillCommand.js';

const BUILTIN_SKILL_NAMES = [
  'algorithmic-art',
  'brainstorming',
  'canvas-design',
  'doc-coauthoring',
  'docx',
  'frontend-design',
  'grilling',
  'internal-comms',
  'mcp-builder',
  'pdf',
  'pptx',
  'react-best-practices',
  'realtime-crypto-price-api',
  'serpapi',
  'skill-creator',
  'systematic-debugging',
  'test-driven-development',
  'theme-factory',
  'verification-before-completion',
  'wait-what',
  'weather',
  'weather-query',
  'webapp-testing',
  'writing-plans',
  'xlsx',
] as const;

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const skillsRoot = path.join(repoRoot, 'skills');

describe('builtin skills pack', () => {
  afterEach(() => {
    resetSkillDiscoveryState();
  });

  it('resolves the repo skills directory from the server workspace cwd', () => {
    expect(resolveBuiltinSkillsRoot(path.join(repoRoot, 'server'))).toBe(skillsRoot);
    expect(resolveBuiltinSkillsRoot(repoRoot)).toBe(skillsRoot);
  });

  it('discovers the 25 default builtin skills with name and description', () => {
    const skills = discoverSkills(skillsRoot);
    const names = skills.map((skill) => skill.name).sort();
    expect(names).toEqual([...BUILTIN_SKILL_NAMES].sort());
    for (const skill of skills) {
      expect(skill.description.length).toBeGreaterThan(10);
      expect(skill.dirName).toBe(skill.name);
      expect(existsSync(path.join(skillsRoot, skill.dirName, 'X-COMPUTER.md'))).toBe(true);
    }
    expect(discoverSkills(skillsRoot).find((skill) => skill.name === 'doc-coauthoring')?.license).toMatch(/LICENSE\.txt/);
  });

  it('keeps office skills on the current Apache license text', () => {
    for (const name of ['docx', 'pdf', 'pptx', 'xlsx'] as const) {
      const skill = discoverSkills(skillsRoot).find((item) => item.name === name);
      expect(skill?.license).toMatch(/LICENSE\.txt/);
      const license = readFileSync(path.join(skillsRoot, name, 'LICENSE.txt'), 'utf-8');
      expect(license).toContain('Apache License');
      expect(license).not.toContain('Proprietary');
    }
  });

  it('keeps redistributed MIT skill licenses', () => {
    for (const name of ['grilling', 'wait-what', 'brainstorming', 'writing-plans', 'systematic-debugging', 'test-driven-development', 'verification-before-completion', 'react-best-practices'] as const) {
      const licensePath = path.join(skillsRoot, name, 'LICENSE');
      expect(existsSync(licensePath)).toBe(true);
      expect(readFileSync(licensePath, 'utf-8')).toMatch(/MIT License|Permission is hereby granted/);
    }
  });

  it('loads X-Computer adaptation notes with builtin skills', () => {
    const emptyRoot = mkdtempSync(path.join(os.tmpdir(), 'x-skills-empty-'));
    setProjectSkillsRoot(skillsRoot);
    setSkillsRoot(emptyRoot);
    try {
      const discovered = getDiscoveredSkills().map((skill) => skill.name);
      expect(discovered).toEqual(expect.arrayContaining(['docx', 'brainstorming', 'grilling']));
      const loaded = getSkillContentByName('grilling');
      expect(loaded?.content).toContain('design tree');
      expect(readSkillSidecar('grilling', 'X-COMPUTER.md')).toContain('skill.load');
      expect(readSkillSidecar('grilling', '../SKILL.md')).toBeNull();
      expect(readSkillSidecar('grilling', '..\\SKILL.md')).toBeNull();
    } finally {
      rmSync(emptyRoot, { recursive: true, force: true });
    }
  });

  it('does not mix a user skill body with a builtin sidecar', () => {
    const userRoot = mkdtempSync(path.join(os.tmpdir(), 'x-skills-user-'));
    mkdirSync(path.join(userRoot, 'grilling'));
    writeFileSync(path.join(userRoot, 'grilling', 'SKILL.md'), '---\nname: grilling\ndescription: custom grilling skill for tests\n---\ncustom body only');
    setProjectSkillsRoot(skillsRoot);
    setSkillsRoot(mkdtempSync(path.join(os.tmpdir(), 'x-skills-empty-')));
    setGetSkillsRootForUser(() => userRoot);
    try {
      expect(getSkillContentByName('grilling', 'user-1')?.content).toContain('custom body only');
      expect(readSkillSidecar('grilling', 'X-COMPUTER.md', 'user-1')).toBeNull();
    } finally {
      rmSync(userRoot, { recursive: true, force: true });
    }
  });

  it('copies builtin skills into a user sandbox so attachments are reachable', () => {
    const userRoot = mkdtempSync(path.join(os.tmpdir(), 'x-skills-copy-'));
    setProjectSkillsRoot(skillsRoot);
    setSkillsRoot(mkdtempSync(path.join(os.tmpdir(), 'x-skills-empty-')));
    setGetSkillsRootForUser(() => userRoot);
    try {
      getDiscoveredSkills('user-copy');
      expect(existsSync(path.join(userRoot, 'internal-comms', 'examples', '3p-updates.md'))).toBe(true);
      expect(existsSync(path.join(userRoot, 'docx', 'SKILL.md'))).toBe(true);
    } finally {
      rmSync(userRoot, { recursive: true, force: true });
    }
  });

  it('includes adaptation notes when the user invokes /skill:wait-what', () => {
    setProjectSkillsRoot(skillsRoot);
    setSkillsRoot(mkdtempSync(path.join(os.tmpdir(), 'x-skills-empty-')));
    const out = expandSkillCommand([{ role: 'user', content: '/skill:wait-what' }], undefined);
    expect(out[0].content).toContain('X-Computer 适配说明');
    expect(out[0].content).toContain('/skill:wait-what');
  });

  it('marks wait-what as user-invoked only', () => {
    const skill = discoverSkills(skillsRoot).find((item) => item.name === 'wait-what');
    expect(skill?.disableModelInvocation).toBe(true);
  });
});

describe('resolveBuiltinSkillsRoot fallback', () => {
  let tempRoot: string;

  beforeEach(() => {
    tempRoot = mkdtempSync(path.join(os.tmpdir(), 'builtin-skills-'));
  });

  afterEach(() => {
    rmSync(tempRoot, { recursive: true, force: true });
  });

  it('falls back to the parent skills directory when cwd/skills is empty', () => {
    const serverDir = path.join(tempRoot, 'server');
    mkdirSync(path.join(tempRoot, 'skills', 'docx'), { recursive: true });
    writeFileSync(path.join(tempRoot, 'skills', 'docx', 'SKILL.md'), '---\nname: docx\ndescription: office skill for fallback test\n---\nbody');
    mkdirSync(path.join(serverDir, 'skills'), { recursive: true });
    expect(resolveBuiltinSkillsRoot(serverDir)).toBe(path.join(tempRoot, 'skills'));
  });
});
