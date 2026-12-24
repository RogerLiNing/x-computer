/**
 * 定时扫描各用户沙箱中的 TTL 安全文件夹，删除已到期的文件。
 */

import type { UserSandboxManager } from './UserSandboxManager.js';
import { SandboxFS } from './SandboxFS.js';
import { sweepTtlFolders } from './ttlFolder.js';
import { serverLogger } from '../observability/ServerLogger.js';

const DEFAULT_INTERVAL_MS = 15_000;

export class TtlFolderSweeper {
  private timer: ReturnType<typeof setInterval> | null = null;
  private running = false;

  constructor(
    private readonly manager: UserSandboxManager,
    private readonly intervalMs = DEFAULT_INTERVAL_MS,
    private readonly defaultFS?: SandboxFS,
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tick();
    }, this.intervalMs);
    this.timer.unref?.();
    serverLogger.info('ttl', 'TTL 安全文件夹清理已启动', `intervalMs=${this.intervalMs}`);
    void this.tick();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<{ deleted: string[]; checked: number }> {
    if (this.running) return { deleted: [], checked: 0 };
    this.running = true;
    const deleted: string[] = [];
    let checked = 0;
    try {
      const userIds = await this.manager.listUsers();
      for (const userId of userIds) {
        try {
          const sandbox = await this.manager.getForUser(userId);
          const result = await sweepTtlFolders(sandbox.sandboxFS);
          deleted.push(...result.deleted.map((p) => `${userId}:${p}`));
          checked += result.checked;
        } catch (err) {
          serverLogger.warn('ttl', `用户 ${userId} TTL 清理失败`, err instanceof Error ? err.message : String(err));
        }
      }
      if (this.defaultFS) {
        try {
          const result = await sweepTtlFolders(this.defaultFS);
          deleted.push(...result.deleted);
          checked += result.checked;
        } catch {
          /* ignore default sandbox errors */
        }
      }
      if (deleted.length > 0) {
        serverLogger.info('ttl', `已删除 ${deleted.length} 个过期文件`, deleted.slice(0, 20).join(', '));
      }
    } finally {
      this.running = false;
    }
    return { deleted, checked };
  }
}
