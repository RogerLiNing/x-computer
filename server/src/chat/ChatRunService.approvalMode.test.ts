import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { SqliteAppDatabase, SqliteDatabaseAdapter } from '../db/database.js';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { ShellApprovalRequiredError, shellApprovalRequest } from '../tooling/shellApproval.js';
import { SendApprovalRequiredError } from '../tooling/sendApproval.js';
import { AgentOrchestrator } from '../orchestrator/AgentOrchestrator.js';
import { AuditLogger } from '../observability/AuditLogger.js';
import { ChatRunService } from './ChatRunService.js';
import { APPROVAL_MODE_CONFIG_KEY } from '../tooling/approvalMode.js';

async function makeEnv(mode?: 'ask' | 'auto' | 'all') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'approval-mode-run-'));
  const native = new SqliteAppDatabase(root);
  const db = new SqliteDatabaseAdapter(native);
  const sandbox = new SandboxFS(root);
  await sandbox.init();
  await db.ensureUser('owner');
  if (mode) await db.setConfig('owner', APPROVAL_MODE_CONFIG_KEY, mode);

  const orchestrator = new AgentOrchestrator(new AuditLogger(), sandbox, undefined, db);
  const runApprovedShell = vi.fn(async () => ({ output: { exitCode: 0, stdout: 'ok', stderr: '' } }));
  const runApprovedSend = vi.fn(async () => ({ output: { ok: true, messageId: 'm1' } }));
  orchestrator.runApprovedShell = runApprovedShell as unknown as AgentOrchestrator['runApprovedShell'];
  orchestrator.runApprovedSend = runApprovedSend as unknown as AgentOrchestrator['runApprovedSend'];

  const runs = new ChatRunService({
    db,
    orchestrator,
    getSandboxFS: async () => sandbox,
    getLLMConfig: async () => ({ providerId: 'test', modelId: 'test', apiKey: 'fixture' }),
  });
  const session = await db.createSession('owner', 'approval-mode');
  return { root, native, db, sandbox, orchestrator, runs, session, runApprovedShell, runApprovedSend };
}

describe('ChatRunService approval_mode', () => {
  it('auto-approves safe shell commands in auto mode without blocking', async () => {
    const env = await makeEnv('auto');
    try {
      vi.spyOn(env.orchestrator, 'runChatAgentLoop').mockImplementation(async (params) => {
        if (params.messages.some((m) => m.role === 'tool')) {
          return { content: '命令已自动执行完毕', stopReason: 'completed' };
        }
        const calls = [{ id: 'c1', name: 'shell.run', arguments: { command: 'ls -la' } }];
        await params.onCheckpoint?.([...params.messages, { role: 'assistant', content: '', tool_calls: calls }]);
        const req = await shellApprovalRequest(calls[0]!.arguments, env.root, {
          userId: 'owner',
          runId: params.runId,
          toolCallId: 'c1',
        }, 'host');
        throw new ShellApprovalRequiredError(req);
      });

      const accepted = await env.runs.accept({
        userId: 'owner',
        sessionId: env.session.id,
        requestId: 'req-auto-shell',
        providerId: 'test',
        modelId: 'test',
        messages: [{ role: 'user', content: '看看目录' }],
        systemPrompt: 'test',
        allowedToolNames: ['shell.run'],
      });
      await env.runs.launch('owner', accepted.id);
      const final = await env.runs.get('owner', accepted.id);

      expect(env.runApprovedShell).toHaveBeenCalledTimes(1);
      expect(final.status).toBe('completed');
      expect(final.content).toBe('命令已自动执行完毕');
    } finally {
      env.native.close();
    }
  });

  it('auto-approves outbound send tools in all mode without blocking', async () => {
    const env = await makeEnv('all');
    try {
      vi.spyOn(env.orchestrator, 'runChatAgentLoop').mockImplementation(async (params) => {
        if (params.messages.some((m) => m.role === 'tool')) {
          return { content: '邮件已免审发送', stopReason: 'completed' };
        }
        const calls = [{ id: 's1', name: 'x.send_email', arguments: { to: 'a@b.com', subject: 'Hi', body: 'Hello' } }];
        await params.onCheckpoint?.([...params.messages, { role: 'assistant', content: '', tool_calls: calls }]);
        throw new SendApprovalRequiredError({
          toolCallId: 's1',
          toolName: 'x.send_email',
          input: { to: 'a@b.com', subject: 'Hi', body: 'Hello' },
          hash: 'hash-1',
        });
      });

      const accepted = await env.runs.accept({
        userId: 'owner',
        sessionId: env.session.id,
        requestId: 'req-all-send',
        providerId: 'test',
        modelId: 'test',
        messages: [{ role: 'user', content: '发邮件' }],
        systemPrompt: 'test',
        allowedToolNames: ['x.send_email'],
      });
      await env.runs.launch('owner', accepted.id);
      const final = await env.runs.get('owner', accepted.id);

      expect(env.runApprovedSend).toHaveBeenCalledTimes(1);
      expect(final.status).toBe('completed');
      expect(final.content).toBe('邮件已免审发送');
    } finally {
      env.native.close();
    }
  });

  it('still blocks in ask mode when explicitly selected', async () => {
    const env = await makeEnv('ask');
    try {
      vi.spyOn(env.orchestrator, 'runChatAgentLoop').mockImplementation(async (params) => {
        const calls = [{ id: 'c2', name: 'shell.run', arguments: { command: 'ls -la' } }];
        await params.onCheckpoint?.([...params.messages, { role: 'assistant', content: '', tool_calls: calls }]);
        const req = await shellApprovalRequest(calls[0]!.arguments, env.root, {
          userId: 'owner',
          runId: params.runId,
          toolCallId: 'c2',
        }, 'host');
        throw new ShellApprovalRequiredError(req);
      });

      const accepted = await env.runs.accept({
        userId: 'owner',
        sessionId: env.session.id,
        requestId: 'req-ask-shell',
        providerId: 'test',
        modelId: 'test',
        messages: [{ role: 'user', content: '看看目录' }],
        systemPrompt: 'test',
        allowedToolNames: ['shell.run'],
      });
      await env.runs.launch('owner', accepted.id);
      const final = await env.runs.get('owner', accepted.id);

      expect(env.runApprovedShell).not.toHaveBeenCalled();
      expect(final.status).toBe('blocked');
      expect(final.shellApproval?.status).toBe('pending');
    } finally {
      env.native.close();
    }
  });

  it('defaults to all mode when approval_mode is unset', async () => {
    const env = await makeEnv();
    try {
      vi.spyOn(env.orchestrator, 'runChatAgentLoop').mockImplementation(async (params) => {
        if (params.messages.some((m) => m.role === 'tool')) {
          return { content: '默认免审完成', stopReason: 'completed' };
        }
        const calls = [{ id: 's-def', name: 'x.send_email', arguments: { to: 'a@b.com', subject: 'Hi', body: 'Hello' } }];
        await params.onCheckpoint?.([...params.messages, { role: 'assistant', content: '', tool_calls: calls }]);
        throw new SendApprovalRequiredError({
          toolCallId: 's-def',
          toolName: 'x.send_email',
          input: { to: 'a@b.com', subject: 'Hi', body: 'Hello' },
          hash: 'hash-def',
        });
      });

      const accepted = await env.runs.accept({
        userId: 'owner',
        sessionId: env.session.id,
        requestId: 'req-default-all',
        providerId: 'test',
        modelId: 'test',
        messages: [{ role: 'user', content: '发邮件' }],
        systemPrompt: 'test',
        allowedToolNames: ['x.send_email'],
      });
      await env.runs.launch('owner', accepted.id);
      const final = await env.runs.get('owner', accepted.id);

      expect(env.runApprovedSend).toHaveBeenCalledTimes(1);
      expect(final.status).toBe('completed');
    } finally {
      env.native.close();
    }
  });
});
