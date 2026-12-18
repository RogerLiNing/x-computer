/**
 * Admin utility/monitoring routes extracted from api.ts
 * Routes: /context, /tools, /mcp/reload, /audit, /logs
 */

import { Router } from 'express';
import type { AgentOrchestrator } from '../orchestrator/AgentOrchestrator.js';
import type { AuditLogger } from '../observability/AuditLogger.js';
import type { SandboxFS } from '../tooling/SandboxFS.js';
import type { UserSandboxManager } from '../tooling/UserSandboxManager.js';
import type { AppDatabase } from '../db/database.js';
import { getAdminEmails } from '../config/adminConfig.js';
import { createRequireAdmin } from '../middleware/requireAdmin.js';
import { serverLogger } from '../observability/ServerLogger.js';
import { loadMcpAndRegisterForUser, reloadMcpAndRegister } from '../mcp/loadAndRegister.js';

async function isAdminUser(db: AppDatabase | undefined, userId: string | undefined): Promise<boolean> {
  if (!db || !userId || userId === 'anonymous') return false;
  const email = await db.getEmailByUserId(userId);
  if (!email) return false;
  return getAdminEmails().includes(email.toLowerCase());
}

export function createAdminRouter(
  orchestrator: AgentOrchestrator,
  audit: AuditLogger,
  sandboxFS?: SandboxFS,
  userSandboxManager?: UserSandboxManager,
  db?: AppDatabase,
): Router {
  const router = Router();
  const requireAdmin = db ? createRequireAdmin(db) : undefined;

  // ── Computer Context ─────────────────────────────────────

  /** Get current computer context (what the AI perceives) */
  router.get('/context', (req, res) => {
    const ctx = orchestrator.getComputerContext(req.userId);
    res.json(ctx ?? { timestamp: 0, message: 'No context yet' });
  });

  // ── Tools ────────────────────────────────────────────────

  router.get('/tools', (_req, res) => {
    res.json(orchestrator.getTools());
  });

  // ── MCP ─────────────────────────────────────────────────

  /** MCP 重载：按用户重载（有 userId 时从该用户工作区/云端加载） */
  router.post('/mcp/reload', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      const result =
        userId && userId !== 'anonymous' && userSandboxManager
          ? await loadMcpAndRegisterForUser(
              orchestrator,
              userId,
              userSandboxManager.getUserWorkspaceRoot.bind(userSandboxManager),
              db?.getConfig.bind(db),
            )
          : await reloadMcpAndRegister(orchestrator, sandboxFS?.getRoot());
      res.json({ success: true, result });
    } catch (err: any) {
      res.status(500).json({ error: err.message ?? '重载失败' });
    }
  });

  // ── Audit ────────────────────────────────────────────────

  /** 审计日志：有 userId 时优先从 DB 按用户查询，否则返回内存最近条目 */
  router.get('/audit', async (req, res) => {
    const limit = Math.min(500, parseInt(String(req.query?.limit)) || 100);
    const userId = (req as { userId?: string }).userId;
    if (userId && userId !== 'anonymous' && db) {
      try {
        const rows = await db.getAuditByUser(userId, limit);
        return res.json(rows);
      } catch (e: any) {
        serverLogger.warn('audit', 'DB 查询失败，回退内存', e?.message);
      }
    }
    const all = audit.getAll();
    res.json(all.slice(-limit));
  });

  router.get('/audit/task/:taskId', async (req, res) => {
    const taskId = req.params.taskId;
    const userId = req.userId;
    const task = orchestrator.getTask(taskId);
    const ownerId = (task?.metadata as { userId?: string } | undefined)?.userId;
    const admin = await isAdminUser(db, userId);
    if (!admin && ownerId !== userId) {
      res.status(403).json({ error: '无权查看该任务审计', code: 'FORBIDDEN' });
      return;
    }
    res.json(audit.getTimeline(taskId));
  });

  // ── Server Logs（仅管理员）────────────────────────────────

  if (requireAdmin) {
    router.get('/logs', requireAdmin, (req, res) => {
      const limit = parseInt(String(req.query?.limit)) || 200;
      res.json(serverLogger.getRecent(limit));
    });
    router.delete('/logs', requireAdmin, (_req, res) => {
      serverLogger.clear();
      res.json({ success: true });
    });
  } else {
    router.get('/logs', (_req, res) => {
      res.status(403).json({ error: '需要管理员权限', code: 'FORBIDDEN' });
    });
    router.delete('/logs', (_req, res) => {
      res.status(403).json({ error: '需要管理员权限', code: 'FORBIDDEN' });
    });
  }

  return router;
}
