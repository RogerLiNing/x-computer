import { Router } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { randomBytes } from 'crypto';
import type { SandboxShell } from '../tooling/SandboxShell.js';
import type { UserSandboxManager } from '../tooling/UserSandboxManager.js';
import type { AppDatabase } from '../db/database.js';
import type { ChatMessageRow } from '../db/database.js';
import { resolveSandboxOwnerId } from '../middleware/sandboxOwner.js';

async function getUserShell(
  req: Express.Request,
  defaultShell: SandboxShell,
  manager?: UserSandboxManager,
): Promise<SandboxShell> {
  const owner = resolveSandboxOwnerId(req);
  if (manager && owner) {
    const sandbox = await manager.getForUser(owner);
    return sandbox.sandboxShell;
  }
  if (req.userId === 'anonymous') {
    throw new Error('匿名会话缺少独立沙箱，请刷新页面后重试');
  }
  return defaultShell;
}

/** 在沙箱工作区或 os.tmpdir 下创建临时目录，用完由调用方 cleanup。 */
export function createCodeExecTempDir(workspaceRoot?: string): string {
  const base = workspaceRoot && workspaceRoot.trim()
    ? path.join(workspaceRoot, '.x-computer-tmp')
    : os.tmpdir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, 'code-exec-'));
}

export function cleanupCodeExecTempDir(dir: string): void {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch { /* ignore */ }
}

/** 将绝对路径转为相对 workspace 的 POSIX 风格路径，供容器/本机 shell 使用。 */
export function toWorkspaceRelative(workspaceRoot: string, absPath: string): string {
  const root = path.resolve(workspaceRoot);
  const resolved = path.resolve(absPath);
  const rel = path.relative(root, resolved);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    throw new Error('临时文件路径不在工作区内');
  }
  return rel.split(path.sep).join('/');
}

/**
 * 将用户代码写成临时脚本，返回可在沙箱内执行的命令（无固定 heredoc EOF）。
 * 避免 `XEOF` 与用户代码冲突导致的注入/截断。
 */
export function prepareSandboxedCodeCommand(
  lang: string,
  code: string,
  tempDir: string,
  workspaceRoot: string,
): { command: string; scriptPath: string } {
  const id = randomBytes(8).toString('hex');
  switch (lang) {
    case 'python':
    case 'python3':
    case 'python2': {
      const scriptPath = path.join(tempDir, `exec-${id}.py`);
      fs.writeFileSync(scriptPath, code, 'utf-8');
      const rel = toWorkspaceRelative(workspaceRoot, scriptPath);
      return { command: `python3 ${JSON.stringify(rel)}`, scriptPath };
    }
    case 'js':
    case 'javascript':
    case 'node': {
      const scriptPath = path.join(tempDir, `exec-${id}.js`);
      fs.writeFileSync(scriptPath, code, 'utf-8');
      const rel = toWorkspaceRelative(workspaceRoot, scriptPath);
      return { command: `node ${JSON.stringify(rel)}`, scriptPath };
    }
    case 'bash':
    case 'sh':
    case 'shell':
      return { command: code, scriptPath: '' };
    default:
      return { command: code, scriptPath: '' };
  }
}

export type ChatExportPayload = {
  title: string;
  exportDate: string;
  messages: Array<{
    role: string;
    content: string;
    toolCalls: unknown[];
    created_at: string;
  }>;
};

/** PDF 导出脚本：从 argv[1] JSON 文件加载数据，不把用户内容插进源码。 */
export function buildChatExportPdfScript(): string {
  return `
import sys
try:
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.units import cm
    from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
    from reportlab.lib import colors
    from reportlab.platypus import SimpleDocTemplate, Paragraph, Spacer, HRFlowable
except ImportError:
    print("ERROR:reportlab_not_installed")
    sys.exit(1)

import io, base64, json
from datetime import datetime

with open(sys.argv[1], 'r', encoding='utf-8') as f:
    data = json.load(f)

msgs = data.get('messages') or []
title = str(data.get('title') or 'Conversation')
export_date = str(data.get('exportDate') or '')

buffer = io.BytesIO()
doc = SimpleDocTemplate(buffer, pagesize=A4, leftMargin=2*cm, rightMargin=2*cm, topMargin=2*cm, bottomMargin=2*cm)
styles = getSampleStyleSheet()

title_style = ParagraphStyle('Title', parent=styles['Title'], fontSize=16, spaceAfter=10, textColor=colors.HexColor('#1a1a2e'))
meta_style = ParagraphStyle('Meta', parent=styles['Normal'], fontSize=9, textColor=colors.HexColor('#888888'), spaceAfter=20)
role_user_style = ParagraphStyle('RoleUser', parent=styles['Normal'], fontSize=10, textColor=colors.HexColor('#3b82f6'), fontName='Helvetica-Bold', spaceAfter=4)
role_asst_style = ParagraphStyle('RoleAsst', parent=styles['Normal'], fontSize=10, textColor=colors.HexColor('#10b981'), fontName='Helvetica-Bold', spaceAfter=4)
content_style = ParagraphStyle('Content', parent=styles['Normal'], fontSize=9, leading=14, textColor=colors.HexColor('#333333'), spaceAfter=12)
tool_style = ParagraphStyle('Tool', parent=styles['Normal'], fontSize=8, textColor=colors.HexColor('#999999'), fontName='Helvetica-Oblique')

elements = []
safe_title = title.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
elements.append(Paragraph(safe_title, title_style))
elements.append(Paragraph(f'Export date: {export_date} | X-Computer'.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;'), meta_style))
elements.append(HRFlowable(width="100%", thickness=1, color=colors.HexColor('#e5e5e5'), spaceAfter=12))

for m in msgs:
    role = m.get('role')
    content = m.get('content') or ''
    tool_calls = m.get('toolCalls', []) or []
    created = m.get('created_at', '')
    try:
        time_str = datetime.fromisoformat(str(created).replace('Z', '+00:00')).strftime('%Y-%m-%d %H:%M')
    except Exception:
        time_str = str(created)[:16]

    role_label = 'User' if role == 'user' else 'Assistant'
    role_style = role_user_style if role == 'user' else role_asst_style

    elements.append(Paragraph(f'{role_label}  · {time_str}', role_style))

    safe_content = content.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    elements.append(Paragraph(safe_content, content_style))

    if tool_calls:
        tool_names = ', '.join(str(t.get('name', '')) for t in tool_calls if isinstance(t, dict) and t.get('name'))
        elements.append(Paragraph(f'[Tools: {tool_names}]', tool_style))

    elements.append(Spacer(1, 8))

elements.append(HRFlowable(width="100%", thickness=1, color=colors.HexColor('#e5e5e5'), spaceBefore=12))
elements.append(Paragraph('Exported from X-Computer', meta_style))

doc.build(elements)
data_out = buffer.getvalue()
sys.stdout.write(base64.b64encode(data_out).decode('ascii'))
`.trim();
}

/** DOCX 导出脚本：从 argv[1] JSON 文件加载数据。 */
export function buildChatExportDocxScript(): string {
  return `
import sys
try:
    from docx import Document
    from docx.shared import Pt, RGBColor, Inches
    from docx.enum.text import WD_ALIGN_PARAGRAPH
    from docx.oxml.ns import qn
except ImportError:
    print("ERROR:python-docx_not_installed")
    sys.exit(1)

import io, base64, json
from datetime import datetime

with open(sys.argv[1], 'r', encoding='utf-8') as f:
    data = json.load(f)

msgs = data.get('messages') or []
title = str(data.get('title') or 'Conversation')
export_date = str(data.get('exportDate') or '')

doc = Document()
heading = doc.add_heading(title, level=1)
heading.alignment = WD_ALIGN_PARAGRAPH.LEFT

meta = doc.add_paragraph()
meta.add_run(f'Export date: {export_date} | X-Computer').font.size = Pt(9)
meta.runs[0].font.color.rgb = RGBColor(0x88, 0x88, 0x88)
meta.paragraph_format.space_after = Pt(12)

doc.add_paragraph('─' * 60)

for m in msgs:
    role = m.get('role')
    content = m.get('content') or ''
    tool_calls = m.get('toolCalls', []) or []
    created = m.get('created_at', '')
    try:
        time_str = datetime.fromisoformat(str(created).replace('Z', '+00:00')).strftime('%Y-%m-%d %H:%M')
    except Exception:
        time_str = str(created)[:16]

    role_label = 'User' if role == 'user' else 'Assistant'
    role_para = doc.add_paragraph()
    role_run = role_para.add_run(f'{role_label}  · {time_str}')
    role_run.font.bold = True
    if role == 'user':
        role_run.font.color.rgb = RGBColor(0x3b, 0x82, 0xf6)
    else:
        role_run.font.color.rgb = RGBColor(0x10, 0xb9, 0x81)
    role_para.paragraph_format.space_after = Pt(2)

    if content:
        content_para = doc.add_paragraph(content)
        content_para.paragraph_format.space_after = Pt(8)
        for run in content_para.runs:
            run.font.size = Pt(10)
            run.font.color.rgb = RGBColor(0x33, 0x33, 0x33)

    if tool_calls:
        tool_names = ', '.join(str(t.get('name', '')) for t in tool_calls if isinstance(t, dict) and t.get('name'))
        tool_para = doc.add_paragraph()
        tool_run = tool_para.add_run(f'[Tools: {tool_names}]')
        tool_run.font.size = Pt(8)
        tool_run.font.italic = True
        tool_run.font.color.rgb = RGBColor(0x99, 0x99, 0x99)
        tool_para.paragraph_format.space_after = Pt(8)

    doc.add_paragraph('')

doc.add_paragraph('─' * 60)
footer = doc.add_paragraph()
footer.add_run('Exported from X-Computer').font.size = Pt(9)
footer.runs[0].font.color.rgb = RGBColor(0x88, 0x88, 0x88)

buf = io.BytesIO()
doc.save(buf)
data_out = buf.getvalue()
sys.stdout.write(base64.b64encode(data_out).decode('ascii'))
`.trim();
}

/** 把导出 payload 与脚本写入临时文件，返回 python3 命令（脚本路径 + JSON 路径，无用户内容插值）。 */
export function prepareChatExportRun(
  kind: 'pdf' | 'docx',
  payload: ChatExportPayload,
  tempDir: string,
  workspaceRoot: string,
): { command: string; scriptPath: string; dataPath: string } {
  const id = randomBytes(8).toString('hex');
  const dataPath = path.join(tempDir, `chat-${id}.json`);
  const scriptPath = path.join(tempDir, `export-${id}.py`);
  fs.writeFileSync(dataPath, JSON.stringify(payload), 'utf-8');
  fs.writeFileSync(
    scriptPath,
    kind === 'pdf' ? buildChatExportPdfScript() : buildChatExportDocxScript(),
    'utf-8',
  );
  const relScript = toWorkspaceRelative(workspaceRoot, scriptPath);
  const relData = toWorkspaceRelative(workspaceRoot, dataPath);
  return {
    command: `python3 ${JSON.stringify(relScript)} ${JSON.stringify(relData)}`,
    scriptPath,
    dataPath,
  };
}

function messagesToExportPayload(
  title: string,
  messages: ChatMessageRow[],
): ChatExportPayload {
  return {
    title: title || 'Conversation',
    exportDate: new Date().toLocaleString(),
    messages: messages.map((m) => ({
      role: m.role,
      content: m.content || '',
      toolCalls: m.tool_calls_json ? JSON.parse(m.tool_calls_json) : [],
      created_at: m.created_at,
    })),
  };
}

export function createCodeExecRouter(shell: SandboxShell, userSandboxManager?: UserSandboxManager, db?: AppDatabase): Router {
  const router = Router();

  const EXECUTABLE = new Set(['python', 'python3', 'python2', 'bash', 'sh', 'shell', 'js', 'javascript', 'node']);

  /** POST /api/code/exec — Execute code in the sandbox and return stdout/stderr/exitCode */
  router.post('/exec', async (req, res) => {
    let tempDir: string | undefined;
    try {
      const sh = await getUserShell(req, shell, userSandboxManager);
      const { code, language = 'bash' } = req.body ?? {};

      if (typeof code !== 'string' || !code.trim()) {
        res.status(400).json({ error: 'Missing code' });
        return;
      }

      if (!EXECUTABLE.has(language.toLowerCase())) {
        res.status(400).json({ error: `Language '${language}' is not executable` });
        return;
      }

      const lang = language.toLowerCase();
      const workspaceRoot = sh.getWorkspaceRoot();
      tempDir = createCodeExecTempDir(workspaceRoot);
      const { command } = prepareSandboxedCodeCommand(lang, code.trim(), tempDir, workspaceRoot);
      const result = await sh.execute(command);
      res.json({
        stdout: result.stdout ?? '',
        stderr: result.stderr ?? '',
        exitCode: result.exitCode ?? 0,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      res.status(400).json({ error: msg });
    } finally {
      if (tempDir) cleanupCodeExecTempDir(tempDir);
    }
  });

  /** POST /api/code/chat-export-pdf — Generate a PDF from a chat session */
  if (db) {
    router.post('/chat-export-pdf', async (req, res) => {
      let tempDir: string | undefined;
      try {
        const { sessionId } = req.body ?? {};
        if (!sessionId || typeof sessionId !== 'string') {
          res.status(400).json({ error: 'Missing sessionId' });
          return;
        }

        const session = await db.getSession(sessionId);
        if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
        if (session.user_id !== req.userId) { res.status(403).json({ error: 'Forbidden' }); return; }

        const messages = await db.getMessages(sessionId, 2000);
        const sh = await getUserShell(req, shell, userSandboxManager);
        const payload = messagesToExportPayload(session.title || 'Conversation', messages);

        const workspaceRoot = sh.getWorkspaceRoot();
        tempDir = createCodeExecTempDir(workspaceRoot);
        const { command } = prepareChatExportRun('pdf', payload, tempDir, workspaceRoot);
        const result = await sh.execute(command);
        if (result.exitCode !== 0) {
          if (result.stdout?.includes('ERROR:reportlab_not_installed')) {
            res.status(500).json({ error: 'PDF library not installed. Install with: pip install reportlab' });
            return;
          }
          res.status(500).json({ error: 'PDF generation failed', detail: result.stderr || result.stdout });
          return;
        }

        const pdfBuffer = Buffer.from(result.stdout.trim(), 'base64');
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="conversation-${sessionId}.pdf"`);
        res.setHeader('Content-Length', String(pdfBuffer.length));
        res.end(pdfBuffer);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: msg });
      } finally {
        if (tempDir) cleanupCodeExecTempDir(tempDir);
      }
    });
  }

  /** POST /api/code/chat-export-docx — Generate a DOCX from a chat session */
  if (db) {
    router.post('/chat-export-docx', async (req, res) => {
      let tempDir: string | undefined;
      try {
        const { sessionId } = req.body ?? {};
        if (!sessionId || typeof sessionId !== 'string') {
          res.status(400).json({ error: 'Missing sessionId' });
          return;
        }

        const session = await db.getSession(sessionId);
        if (!session) { res.status(404).json({ error: 'Session not found' }); return; }
        if (session.user_id !== req.userId) { res.status(403).json({ error: 'Forbidden' }); return; }

        const messages = await db.getMessages(sessionId, 2000);
        const sh = await getUserShell(req, shell, userSandboxManager);
        const payload = messagesToExportPayload(session.title || 'Conversation', messages);

        const workspaceRoot = sh.getWorkspaceRoot();
        tempDir = createCodeExecTempDir(workspaceRoot);
        const { command } = prepareChatExportRun('docx', payload, tempDir, workspaceRoot);
        const result = await sh.execute(command);
        if (result.exitCode !== 0) {
          if (result.stdout?.includes('ERROR:python-docx_not_installed')) {
            res.status(500).json({ error: 'DOCX library not installed. Install with: pip install python-docx' });
            return;
          }
          res.status(500).json({ error: 'DOCX generation failed', detail: result.stderr || result.stdout });
          return;
        }

        const docxBuffer = Buffer.from(result.stdout.trim(), 'base64');
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        res.setHeader('Content-Disposition', `attachment; filename="conversation-${sessionId}.docx"`);
        res.setHeader('Content-Length', String(docxBuffer.length));
        res.end(docxBuffer);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        res.status(500).json({ error: msg });
      } finally {
        if (tempDir) cleanupCodeExecTempDir(tempDir);
      }
    });
  }

  return router;
}
