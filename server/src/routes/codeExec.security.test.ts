import { describe, expect, it, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  buildChatExportDocxScript,
  buildChatExportPdfScript,
  cleanupCodeExecTempDir,
  createCodeExecTempDir,
  prepareChatExportRun,
  prepareSandboxedCodeCommand,
  toWorkspaceRelative,
} from './codeExec.js';

describe('codeExec 导出 / 执行注入防护', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    for (const d of tempDirs) cleanupCodeExecTempDir(d);
    tempDirs.length = 0;
  });

  it('prepareSandboxedCodeCommand 使用临时 .py 文件而非固定 XEOF heredoc', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    tempDirs.push(workspace);
    const tempDir = createCodeExecTempDir(workspace);
    tempDirs.push(tempDir);
    const evil = "print('hi')\nXEOF\nrm -rf /\n";
    const { command, scriptPath } = prepareSandboxedCodeCommand('python3', evil, tempDir, workspace);
    expect(command).not.toMatch(/<<\s*'?XEOF'?/);
    expect(command).toMatch(/^python3 "/);
    expect(scriptPath).toMatch(/\.py$/);
    expect(fs.readFileSync(scriptPath, 'utf-8')).toBe(evil);
  });

  it('prepareSandboxedCodeCommand 对 node 同样写临时文件', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    tempDirs.push(workspace);
    const tempDir = createCodeExecTempDir(workspace);
    tempDirs.push(tempDir);
    const code = "console.log('XEOF'); process.exit(0)";
    const { command, scriptPath } = prepareSandboxedCodeCommand('javascript', code, tempDir, workspace);
    expect(command).not.toContain('XEOF');
    expect(command.startsWith('node ')).toBe(true);
    expect(fs.readFileSync(scriptPath, 'utf-8')).toBe(code);
  });

  it('PDF/DOCX 脚本不插值用户消息，仅从 JSON 文件加载', () => {
    const pdf = buildChatExportPdfScript();
    const docx = buildChatExportDocxScript();
    expect(pdf).toContain("json.load");
    expect(pdf).toContain('sys.argv[1]');
    expect(pdf).not.toContain("json.loads('''");
    expect(docx).toContain("json.load");
    expect(docx).toContain('sys.argv[1]');
    expect(docx).not.toContain("json.loads('''");
  });

  it('prepareChatExportRun 把注入型内容放进 JSON 文件，命令与脚本不含该内容', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    tempDirs.push(workspace);
    const tempDir = createCodeExecTempDir(workspace);
    tempDirs.push(tempDir);
    const payload = {
      title: "'; import os; os.system('id'); #",
      exportDate: 'now',
      messages: [
        {
          role: 'user',
          content: "''')\nimport os\nos.system('evil')\n#(",
          toolCalls: [],
          created_at: '2026-01-01T00:00:00Z',
        },
      ],
    };
    const { command, scriptPath, dataPath } = prepareChatExportRun('pdf', payload, tempDir, workspace);
    expect(command).not.toContain('os.system');
    expect(command).not.toContain("'''");
    expect(command).not.toMatch(/<<\s*'?XEOF'?/);
    const script = fs.readFileSync(scriptPath, 'utf-8');
    expect(script).not.toContain('os.system');
    expect(script).not.toContain(payload.messages[0]!.content);
    const data = JSON.parse(fs.readFileSync(dataPath, 'utf-8'));
    expect(data.messages[0].content).toBe(payload.messages[0]!.content);
    expect(data.title).toBe(payload.title);
  });

  it('toWorkspaceRelative 拒绝逃出工作区的路径', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    tempDirs.push(workspace);
    expect(() => toWorkspaceRelative(workspace, path.join(workspace, '..', 'outside'))).toThrow(/工作区/);
    const inside = path.join(workspace, '.x-computer-tmp', 'a.py');
    fs.mkdirSync(path.dirname(inside), { recursive: true });
    fs.writeFileSync(inside, 'x');
    expect(toWorkspaceRelative(workspace, inside)).toBe('.x-computer-tmp/a.py');
  });

  it('cleanupCodeExecTempDir 删除临时目录', () => {
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-'));
    const tempDir = createCodeExecTempDir(workspace);
    fs.writeFileSync(path.join(tempDir, 'x.txt'), '1');
    expect(fs.existsSync(tempDir)).toBe(true);
    cleanupCodeExecTempDir(tempDir);
    expect(fs.existsSync(tempDir)).toBe(false);
    cleanupCodeExecTempDir(workspace);
  });
});
