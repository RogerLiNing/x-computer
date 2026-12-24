import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import JSZip from 'jszip';
import { afterEach, describe, expect, it } from 'vitest';
import { installSkillFromArchive } from './uploadArchive.js';

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'skill-upload-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    await fsp.rm(d, { recursive: true, force: true }).catch(() => {});
  }
});

describe('installSkillFromArchive', () => {
  it('installs a zip with SKILL.md and sidecar files inside a nested folder', async () => {
    const root = await makeTempDir();
    const zip = new JSZip();
    zip.file(
      'repo-main/my-awesome-skill/SKILL.md',
      '---\nname: awesome-helper\ndescription: Helps do awesome things\n---\n\n# Awesome\nUse references/guide.md.',
    );
    zip.file('repo-main/my-awesome-skill/references/guide.md', '# Guide\nDetails here.');
    zip.file('__MACOSX/repo-main/._SKILL.md', 'junk');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'my-awesome-skill.zip',
      targetRoot: root,
    });

    expect(res.ok).toBe(true);
    expect(res.installed).toHaveLength(1);
    expect(res.dirName).toBe('my-awesome-skill');
    expect(res.installed[0]?.name).toBe('awesome-helper');
    expect(fs.existsSync(path.join(root, 'my-awesome-skill', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'my-awesome-skill', 'references', 'guide.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, '__MACOSX'))).toBe(false);
  });

  it('installs a zip with SKILL.md at the archive root (.skill extension)', async () => {
    const root = await makeTempDir();
    const zip = new JSZip();
    zip.file('SKILL.md', '---\nname: pdf-toolkit\ndescription: PDF utils\n---\n\nBody');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'pdf-toolkit.skill',
      targetRoot: root,
    });

    expect(res.ok).toBe(true);
    expect(res.dirName).toBe('pdf-toolkit');
    expect(fs.existsSync(path.join(root, 'pdf-toolkit', 'SKILL.md'))).toBe(true);
  });

  it('batch-installs multiple skills from a single pack zip', async () => {
    const root = await makeTempDir();
    const zip = new JSZip();
    zip.file('skills/alpha/SKILL.md', '---\nname: alpha\ndescription: First\n---\n\nA');
    zip.file('skills/beta/SKILL.md', '---\nname: beta\ndescription: Second\n---\n\nB');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'pack.zip',
      targetRoot: root,
    });

    expect(res.ok).toBe(true);
    expect(res.installed.map((s) => s.dirName).sort()).toEqual(['alpha', 'beta']);
    expect(fs.existsSync(path.join(root, 'alpha', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'beta', 'SKILL.md'))).toBe(true);
  });

  it('rejects zip path traversal entries', async () => {
    const root = await makeTempDir();
    // JSZip strips "../" when writing entries, so patch a same-length placeholder in the raw zip bytes
    const zip = new JSZip();
    zip.file('aa/escape/SKILL.md', '---\nname: evil\ndescription: bad\n---\n\n');
    const evilBuf = Buffer.from(await zip.generateAsync({ type: 'nodebuffer' }));
    const srcBytes = Buffer.from('aa/escape/SKILL.md');
    const dstBytes = Buffer.from('../escape/SKILL.md');
    expect(srcBytes.length).toBe(dstBytes.length);
    let pos = evilBuf.indexOf(srcBytes);
    expect(pos).toBeGreaterThan(-1);
    while (pos >= 0) {
      dstBytes.copy(evilBuf, pos);
      pos = evilBuf.indexOf(srcBytes, pos + srcBytes.length);
    }

    const res = await installSkillFromArchive({
      buffer: evilBuf,
      originalName: 'evil.zip',
      targetRoot: root,
    });

    expect(res.ok).toBe(false);
    expect(res.message).toContain('不安全路径');
  });

  it('returns a clear error when no SKILL.md is present', async () => {
    const root = await makeTempDir();
    const zip = new JSZip();
    zip.file('README.md', '# Not a skill');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'empty.zip',
      targetRoot: root,
    });

    expect(res.ok).toBe(false);
    expect(res.message).toContain('SKILL.md');
  });

  it('installs a .tar.gz skill archive', async () => {
    const root = await makeTempDir();
    const src = await makeTempDir();
    const skillDir = path.join(src, 'tar-demo');
    await fsp.mkdir(skillDir, { recursive: true });
    await fsp.writeFile(
      path.join(skillDir, 'SKILL.md'),
      '---\nname: tar-demo\ndescription: From tar.gz\n---\n\nHello',
      'utf-8',
    );
    const archivePath = path.join(src, 'tar-demo.tar.gz');
    execFileSync('tar', ['-czf', archivePath, '-C', src, 'tar-demo']);
    const buf = await fsp.readFile(archivePath);

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'tar-demo.tar.gz',
      targetRoot: root,
    });

    expect(res.ok).toBe(true);
    expect(res.dirName).toBe('tar-demo');
    expect(fs.existsSync(path.join(root, 'tar-demo', 'SKILL.md'))).toBe(true);
  });

  it('unwraps a GitHub zipball root so the skill keeps the repository name', async () => {
    const root = await makeTempDir();
    const zip = new JSZip();
    zip.file(
      'learn-from-materials-main/SKILL.md',
      '---\nname: learn-from-materials\ndescription: 学习材料\n---\n\nBody',
    );
    zip.file('learn-from-materials-main/references/guide.md', '# Guide');
    const buf = await zip.generateAsync({ type: 'nodebuffer' });

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'learn-from-materials.zip',
      targetRoot: root,
    });

    expect(res.ok).toBe(true);
    expect(res.dirName).toBe('learn-from-materials');
    expect(fs.existsSync(path.join(root, 'learn-from-materials', 'SKILL.md'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'learn-from-materials-main'))).toBe(false);
  });

  it('supports uploading a standalone SKILL.md file', async () => {
    const root = await makeTempDir();
    const buf = Buffer.from('---\nname: solo-writer\ndescription: Solo skill\n---\n\nWrite well.', 'utf-8');

    const res = await installSkillFromArchive({
      buffer: buf,
      originalName: 'SKILL.md',
      targetRoot: root,
    });

    expect(res.ok).toBe(true);
    expect(res.dirName).toBe('solo-writer');
    expect(fs.existsSync(path.join(root, 'solo-writer', 'SKILL.md'))).toBe(true);
  });
});
