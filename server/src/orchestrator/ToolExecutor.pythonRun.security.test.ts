import { describe, expect, it } from 'vitest';
import path from 'path';
import os from 'os';
import { buildPythonRunEnv } from './ToolExecutor.js';
import { SandboxFS } from '../tooling/SandboxFS.js';

describe('python.run 路径与环境安全', () => {
  it('buildPythonRunEnv 不复制完整 process.env（无密钥泄露）', () => {
    const prev = process.env.AWS_SECRET_ACCESS_KEY;
    process.env.AWS_SECRET_ACCESS_KEY = 'should-not-leak';
    process.env.OPENAI_API_KEY = 'also-secret';
    try {
      const env = buildPythonRunEnv('/tmp/sandbox-root');
      expect(env.HOME).toBe('/tmp/sandbox-root');
      expect(env.USER).toBe('x-computer');
      expect(env.PYTHONUNBUFFERED).toBe('1');
      expect(env.AWS_SECRET_ACCESS_KEY).toBeUndefined();
      expect(env.OPENAI_API_KEY).toBeUndefined();
      expect(Object.keys(env).every((k) =>
        ['PATH', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ', 'TERM', 'HOME', 'USER', 'PYTHONUNBUFFERED', 'PYTHONDONTWRITEBYTECODE'].includes(k),
      )).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.AWS_SECRET_ACCESS_KEY;
      else process.env.AWS_SECRET_ACCESS_KEY = prev;
      delete process.env.OPENAI_API_KEY;
    }
  });

  it('SandboxFS.resolveWithinRoot 阻止 .. 穿越', async () => {
    const root = path.join(os.tmpdir(), `py-resolve-${Date.now()}`);
    const fs = new SandboxFS(root);
    await fs.init();
    await expect(fs.resolveWithinRoot('../etc/passwd')).rejects.toThrow(/traversal|denied|沙箱/i);
  });

  it('SandboxFS.resolveWithinRoot 对合法脚本返回 root 内真实路径', async () => {
    const root = path.join(os.tmpdir(), `py-resolve-ok-${Date.now()}`);
    const fs = new SandboxFS(root);
    await fs.init();
    await fs.write('ok.py', 'print(1)\n');
    const resolved = await fs.resolveWithinRoot('ok.py');
    expect(resolved.path.endsWith(`${path.sep}ok.py`)).toBe(true);
    expect(resolved.path.startsWith(resolved.root)).toBe(true);
    const rel = path.relative(resolved.root, resolved.path);
    expect(rel === '..' || rel.startsWith(`..${path.sep}`)).toBe(false);
  });
});
