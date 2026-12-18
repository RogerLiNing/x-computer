import { Router } from 'express';
import type { AgentOrchestrator } from '../orchestrator/AgentOrchestrator.js';
import type { AuditLogger } from '../observability/AuditLogger.js';

export function createHealthRouter(_orchestrator: AgentOrchestrator, _audit: AuditLogger): Router {
  const router = Router();

  /** 公开探针：不返回任务/审计等聚合计数，避免信息泄露 */
  router.get('/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  return router;
}
