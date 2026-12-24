/**
 * 数据库层：用户、配置、聊天会话、任务、审计等。
 *
 * - sqlite（默认）：使用 better-sqlite3，数据文件 basePath/x-computer.db
 * - mysql：使用 mysql2，需配置 MYSQL_HOST/PORT/USER/PASSWORD/DATABASE 环境变量
 *
 * 通过 createDatabase(basePath, { type }) 创建实例；type 可由 .x-config.json 的 database.type 或环境变量 DATABASE_TYPE 指定。
 */

import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { v4 as uuid } from 'uuid';

export interface UserRow {
  id: string;
  display_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface UserConfigRow {
  user_id: string;
  key: string;
  value: string;
  updated_at: string;
}

export interface ChatSessionRow {
  id: string;
  user_id: string;
  title: string | null;
  created_at: string;
  updated_at: string;
  /** 会话场景：x_direct = X 主脑对话，null/normal_chat = AI 助手 */
  scene?: string | null;
  /** 会话标签，JSON array string */
  tags?: string | null;
  /** 是否置顶会话 */
  is_pinned?: number;
  /** 是否归档会话 */
  is_archived?: number;
  /** LLM 生成的会话摘要 */
  summary?: string | null;
  /** 父会话 ID（分支会话） */
  parent_session_id?: string | null;
  first_user_message?: string | null;
}

export interface NotificationRow {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
  read: number;
  created_at: number;
  expires_at: number | null;
}

export interface ChatMessageRow {
  id: string;
  session_id: string;
  role: string;
  content: string;
  tool_calls_json: string | null;
  images_json: string | null;
  attached_files_json: string | null;
  reactions: string | null;
  bookmarked: number | null;
  created_at: string;
}

export interface CalendarEventRow {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  start_time: number;
  end_time: number | null;
  all_day: number;
  color: string;
  created_at: string;
  updated_at: string;
}

export class SqliteAppDatabase {
  private db: Database.Database;

  constructor(basePath: string) {
    // 确保数据库目录存在（SQLite 需要本地目录）
    fs.mkdirSync(basePath, { recursive: true });
    const dbPath = path.join(basePath, 'x-computer.db');
    this.db = new Database(dbPath);
    
    // 性能优化配置
    this.db.pragma('journal_mode = WAL');        // WAL 模式，提升并发读写
    this.db.pragma('synchronous = NORMAL');      // 平衡性能与安全性
    this.db.pragma('cache_size = -64000');       // 64MB 缓存
    this.db.pragma('temp_store = MEMORY');       // 临时表使用内存
    this.db.pragma('mmap_size = 268435456');     // 256MB 内存映射
    this.db.pragma('foreign_keys = ON');
    
    this.initSchema();
  }

  /** 暴露 exec 方法供迁移系统使用（异步兼容） */
  exec(sql: string): void {
    this.db.exec(sql);
  }

  /** 异步 exec，供统一接口使用 */
  execAsync(sql: string): Promise<void> {
    this.db.exec(sql);
    return Promise.resolve();
  }

  /** 执行无结果 SQL，参数化。供迁移、订阅等使用。 */
  run(sql: string, params: unknown[] = []): Promise<void> {
    this.db.prepare(sql).run(...params);
    return Promise.resolve();
  }

  /** 查询多行 */
  query<T = unknown>(sql: string, params: unknown[] = []): Promise<T[]> {
    const rows = this.db.prepare(sql).all(...params) as T[];
    return Promise.resolve(rows);
  }

  /** 查询单行 */
  queryOne<T = unknown>(sql: string, params: unknown[] = []): Promise<T | undefined> {
    const row = this.db.prepare(sql).get(...params) as T | undefined;
    return Promise.resolve(row);
  }

  /** 数据库类型，供迁移等区分 DDL */
  getDialect(): 'sqlite' | 'mysql' {
    return 'sqlite';
  }

  /** 暴露 prepare 方法供外部使用（SQLite 专用，MySQL 请用 run/query/queryOne） */
  prepare(sql: string): Database.Statement {
    return this.db.prepare(sql);
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        display_name TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS user_config (
        user_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, key)
      );

      CREATE TABLE IF NOT EXISTS chat_sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        tags TEXT,
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_archived INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        parent_session_id TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_chat_sessions_user ON chat_sessions(user_id);
      CREATE INDEX IF NOT EXISTS idx_chat_sessions_archived ON chat_sessions(user_id, is_archived);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        role TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        tool_calls_json TEXT,
        images_json TEXT,
        attached_files_json TEXT,
        reactions TEXT,
        bookmarked INTEGER DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id);

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        domain TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL,
        steps_json TEXT,
        result_json TEXT,
        metadata_json TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);

      CREATE TABLE IF NOT EXISTS audit_log (
        id TEXT PRIMARY KEY,
        user_id TEXT,
        task_id TEXT NOT NULL,
        step_id TEXT,
        type TEXT NOT NULL,
        intent TEXT,
        action TEXT,
        result TEXT,
        risk_level TEXT,
        metadata_json TEXT,
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_log(user_id);
      CREATE INDEX IF NOT EXISTS idx_audit_task ON audit_log(task_id);

      CREATE TABLE IF NOT EXISTS scheduled_jobs (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT,
        intent TEXT NOT NULL,
        run_at INTEGER NOT NULL,
        cron TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        next_run INTEGER,
        created_at INTEGER NOT NULL,
        session_id TEXT,
        scope_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_jobs_user ON scheduled_jobs(user_id);

      CREATE TABLE IF NOT EXISTS app_backend_kv (
        user_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        key TEXT NOT NULL,
        value TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, app_id, key)
      );
      CREATE INDEX IF NOT EXISTS idx_app_backend_kv_user_app ON app_backend_kv(user_id, app_id);

      CREATE TABLE IF NOT EXISTS app_backend_queue (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        queue_name TEXT NOT NULL,
        payload TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_app_backend_queue_user_app ON app_backend_queue(user_id, app_id, queue_name);

      CREATE TABLE IF NOT EXISTS app_public_read_tokens (
        token TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        app_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_app_public_read_tokens_user_app ON app_public_read_tokens(user_id, app_id);

      CREATE TABLE IF NOT EXISTS auth_accounts (
        email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        user_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (email)
      );
      CREATE INDEX IF NOT EXISTS idx_auth_accounts_user ON auth_accounts(user_id);

      CREATE TABLE IF NOT EXISTS emails (
        user_id TEXT NOT NULL,
        uid INTEGER NOT NULL,
        message_id TEXT,
        from_addr TEXT NOT NULL,
        to_addr TEXT,
        subject TEXT NOT NULL DEFAULT '',
        date TEXT,
        text TEXT,
        unseen INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (user_id, uid)
      );
      CREATE INDEX IF NOT EXISTS idx_emails_user_date ON emails(user_id, date);

      CREATE TABLE IF NOT EXISTS handled_events (
        user_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, fingerprint)
      );
      CREATE INDEX IF NOT EXISTS idx_handled_events_completed ON handled_events(completed_at);

      CREATE TABLE IF NOT EXISTS x_board_items (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        status TEXT NOT NULL DEFAULT 'todo',
        priority TEXT NOT NULL DEFAULT 'medium',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_x_board_items_user ON x_board_items(user_id);
      CREATE INDEX IF NOT EXISTS idx_x_board_items_status ON x_board_items(user_id, status);

      CREATE TABLE IF NOT EXISTS servers (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        host TEXT NOT NULL,
        port INTEGER NOT NULL DEFAULT 22,
        username TEXT NOT NULL,
        auth_type TEXT NOT NULL CHECK(auth_type IN ('password', 'privateKey')),
        password TEXT,
        private_key TEXT,
        passphrase TEXT,
        description TEXT,
        tags TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_servers_created_at ON servers(created_at);
      CREATE INDEX IF NOT EXISTS idx_servers_host ON servers(host);
      CREATE INDEX IF NOT EXISTS idx_servers_user ON servers(user_id);

      CREATE TABLE IF NOT EXISTS whatsapp_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        message_id TEXT,
        from_jid TEXT NOT NULL,
        to_jid TEXT,
        text TEXT,
        timestamp INTEGER,
        is_group INTEGER NOT NULL DEFAULT 0,
        unseen INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_user ON whatsapp_messages(user_id);
      CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_user_time ON whatsapp_messages(user_id, timestamp);

      CREATE TABLE IF NOT EXISTS channel_messages (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        channel TEXT NOT NULL,
        channel_message_id TEXT,
        from_id TEXT NOT NULL,
        from_name TEXT,
        chat_id TEXT,
        text TEXT,
        timestamp INTEGER,
        is_group INTEGER NOT NULL DEFAULT 0,
        unseen INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_channel_messages_user ON channel_messages(user_id, channel);
      CREATE INDEX IF NOT EXISTS idx_channel_messages_user_time ON channel_messages(user_id, channel, timestamp);
    `);
    // 兼容旧库：为已有 chat_sessions 表补充 scene 列（X 主脑对话场景）
    try {
      const sessionCols = this.db.prepare('PRAGMA table_info(chat_sessions)').all() as { name: string }[];
      if (!sessionCols.some((c) => c.name === 'scene')) {
        this.db.exec('ALTER TABLE chat_sessions ADD COLUMN scene TEXT');
      }
      if (!sessionCols.some((c) => c.name === 'tags')) {
        this.db.exec('ALTER TABLE chat_sessions ADD COLUMN tags TEXT');
      }
      if (!sessionCols.some((c) => c.name === 'is_pinned')) {
        this.db.exec('ALTER TABLE chat_sessions ADD COLUMN is_pinned INTEGER NOT NULL DEFAULT 0');
      }
      if (!sessionCols.some((c) => c.name === 'is_archived')) {
        this.db.exec('ALTER TABLE chat_sessions ADD COLUMN is_archived INTEGER NOT NULL DEFAULT 0');
      }
      if (!sessionCols.some((c) => c.name === 'summary')) {
        this.db.exec('ALTER TABLE chat_sessions ADD COLUMN summary TEXT');
      }
      if (!sessionCols.some((c) => c.name === 'parent_session_id')) {
        this.db.exec('ALTER TABLE chat_sessions ADD COLUMN parent_session_id TEXT');
      }
    } catch {
      /* 忽略 */
    }
    // 兼容旧库：x_board_items 补充 source_id（关联定时任务 jobId，便于任务完成后更新看板项为 done）
    try {
      const boardCols = this.db.prepare('PRAGMA table_info(x_board_items)').all() as { name: string }[];
      if (!boardCols.some((c) => c.name === 'source_id')) {
        this.db.exec('ALTER TABLE x_board_items ADD COLUMN source_id TEXT');
      }
    } catch {
      /* 忽略 */
    }
    // 兼容旧库：scheduled_jobs 补充 session_id（关联提醒所属的 chat 会话）
    try {
      const jobCols = this.db.prepare('PRAGMA table_info(scheduled_jobs)').all() as { name: string }[];
      if (!jobCols.some((c) => c.name === 'session_id')) {
        this.db.exec('ALTER TABLE scheduled_jobs ADD COLUMN session_id TEXT');
      }
    } catch {
      /* 忽略 */
    }
    const scheduledColumns = this.db.prepare('PRAGMA table_info(scheduled_jobs)').all() as { name: string }[];
    if (!scheduledColumns.some(column => column.name === 'scope_json')) {
      this.db.exec('ALTER TABLE scheduled_jobs ADD COLUMN scope_json TEXT');
    }
    // 兼容旧库：为已有 chat_messages 表补充 images_json、attached_files_json 列
    try {
      const cols = this.db.prepare('PRAGMA table_info(chat_messages)').all() as { name: string }[];
      if (!cols.some((c) => c.name === 'images_json')) {
        this.db.exec('ALTER TABLE chat_messages ADD COLUMN images_json TEXT');
      }
      if (!cols.some((c) => c.name === 'attached_files_json')) {
        this.db.exec('ALTER TABLE chat_messages ADD COLUMN attached_files_json TEXT');
      }
      if (!cols.some((c) => c.name === 'reactions')) {
        this.db.exec('ALTER TABLE chat_messages ADD COLUMN reactions TEXT');
      }
      if (!cols.some((c) => c.name === 'bookmarked')) {
        this.db.exec('ALTER TABLE chat_messages ADD COLUMN bookmarked INTEGER DEFAULT 0');
      }
    } catch {
      /* 忽略 */
    }
    // 兼容旧库：servers 多租户隔离（user_id）
    try {
      const serverCols = this.db.prepare('PRAGMA table_info(servers)').all() as { name: string }[];
      if (!serverCols.some((c) => c.name === 'user_id')) {
        this.db.exec(`ALTER TABLE servers ADD COLUMN user_id TEXT NOT NULL DEFAULT ''`);
      }
      this.db.exec('CREATE INDEX IF NOT EXISTS idx_servers_user ON servers(user_id)');
    } catch {
      /* 忽略 */
    }
    // prompt_templates 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS prompt_templates (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        category TEXT,
        description TEXT,
        variables TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_prompt_templates_user ON prompt_templates(user_id);
      CREATE INDEX IF NOT EXISTS idx_prompt_templates_category ON prompt_templates(user_id, category);
    `);
    // system_prompts 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS system_prompts (
        id TEXT PRIMARY KEY,
        mode TEXT NOT NULL,
        content TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 0,
        created_by TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_system_prompts_mode ON system_prompts(mode);
    `);
    // notifications 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS notifications (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        type TEXT NOT NULL DEFAULT 'info',
        title TEXT NOT NULL,
        body TEXT,
        link TEXT,
        read INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        expires_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id);
      CREATE INDEX IF NOT EXISTS idx_notifications_created ON notifications(created_at DESC);
    `);
    // heartbeat_findings 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS heartbeat_findings (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        run_at TEXT NOT NULL,
        findings TEXT NOT NULL,
        summary TEXT,
        notification_sent INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_hb_findings_user ON heartbeat_findings(user_id);
      CREATE INDEX IF NOT EXISTS idx_hb_findings_run ON heartbeat_findings(user_id, run_at DESC);
    `);
    // heartbeat_checklist 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS heartbeat_checklist (
        user_id TEXT PRIMARY KEY,
        content TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
    // 插入默认检查清单
    this.db.exec(`
      INSERT OR IGNORE INTO heartbeat_checklist (user_id, content, updated_at) VALUES ('default', '# Heartbeat Checklist

<!--
保持此文件为空将跳过心跳检查。
在下方添加周期性检查任务，心跳服务会按配置间隔自动执行。
-->

## 每日任务
- [ ] 检查是否有未处理的提醒或待办事项
- [ ] 查看今日会话摘要，整理重要信息

## 每周任务（周一）
- [ ] 生成上周工作周报摘要

## 始终
- [ ] 如有重要发现，写入 heartbeat/latest.md
- [ ] 仅在发现可操作事项时通知用户
', datetime('now'));
    `);
    // decision_journals 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS decision_journals (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        context TEXT,
        decision_text TEXT NOT NULL,
        rationale TEXT,
        alternatives TEXT,
        outcome TEXT,
        outcome_positive INTEGER,
        tags TEXT,
        status TEXT NOT NULL DEFAULT 'open',
        follow_up_at TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_decision_journal_user ON decision_journals(user_id);
      CREATE INDEX IF NOT EXISTS idx_decision_journal_status ON decision_journals(user_id, status);
      CREATE INDEX IF NOT EXISTS idx_decision_journal_followup ON decision_journals(user_id, follow_up_at);
    `);
    // delegations 表
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS delegations (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT,
        delegated_to TEXT NOT NULL,
        due_at TEXT,
        last_checked_at TEXT,
        status TEXT NOT NULL DEFAULT 'waiting',
        follow_up_count INTEGER NOT NULL DEFAULT 0,
        notes TEXT,
        source TEXT,
        tags TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
      CREATE INDEX IF NOT EXISTS idx_delegations_user ON delegations(user_id);
      CREATE INDEX IF NOT EXISTS idx_delegations_status ON delegations(user_id, status);
      CREATE INDEX IF NOT EXISTS idx_delegations_due ON delegations(user_id, due_at);
    `);

    // weekly_plans 表
    this.db.exec(`
        CREATE TABLE IF NOT EXISTS weekly_plans (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          week_start TEXT NOT NULL,
          week_end TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active',
          goals TEXT,
          reflection TEXT,
          rating INTEGER,
          tags TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_weekly_plans_user ON weekly_plans(user_id);
        CREATE INDEX IF NOT EXISTS idx_weekly_plans_status ON weekly_plans(user_id, status);
        CREATE INDEX IF NOT EXISTS idx_weekly_plans_week ON weekly_plans(user_id, week_start);

        CREATE TABLE IF NOT EXISTS weekly_plan_entries (
          id TEXT PRIMARY KEY,
          plan_id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          date TEXT NOT NULL,
          completed INTEGER NOT NULL DEFAULT 0,
          notes TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now')),
          FOREIGN KEY (plan_id) REFERENCES weekly_plans(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_weekly_entries_plan ON weekly_plan_entries(plan_id);
        CREATE INDEX IF NOT EXISTS idx_weekly_entries_user ON weekly_plan_entries(user_id);
      `);

      // reading_list 表
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS reading_list (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          title TEXT NOT NULL,
          author TEXT,
          url TEXT,
          notes TEXT,
          priority TEXT NOT NULL DEFAULT 'medium',
          status TEXT NOT NULL DEFAULT 'unread',
          rating INTEGER,
          tags TEXT,
          source TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now')),
          updated_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_reading_list_user ON reading_list(user_id);
        CREATE INDEX IF NOT EXISTS idx_reading_list_status ON reading_list(user_id, status);
        CREATE INDEX IF NOT EXISTS idx_reading_list_priority ON reading_list(user_id, priority);
      `);

      // changelog 表
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS changelog (
          id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          version TEXT NOT NULL,
          title TEXT NOT NULL,
          title_en TEXT,
          content TEXT NOT NULL,
          content_en TEXT,
          tags TEXT,
          released_at TEXT,
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_changelog_user ON changelog(user_id);
        CREATE INDEX IF NOT EXISTS idx_changelog_version ON changelog(version DESC);
        CREATE INDEX IF NOT EXISTS idx_changelog_released ON changelog(released_at DESC);
      `);
  }

  // ── Users ──────────────────────────────────────────────────

  ensureUser(userId: string, displayName?: string): UserRow {
    const existing = this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
    if (existing) return existing;
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO users (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)').run(
      userId,
      displayName ?? null,
      now,
      now,
    );
    return { id: userId, display_name: displayName ?? null, created_at: now, updated_at: now };
  }

  updateUserDisplayName(userId: string, displayName: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE users SET display_name = ?, updated_at = ? WHERE id = ?').run(displayName, now, userId);
  }

  getUser(userId: string): UserRow | undefined {
    return this.db.prepare('SELECT * FROM users WHERE id = ?').get(userId) as UserRow | undefined;
  }

  // ── Auth (邮箱+密码账号，关联 users.id) ────────────────────────

  getUserIdByEmail(email: string): string | undefined {
    const row = this.db
      .prepare('SELECT user_id FROM auth_accounts WHERE email = ?')
      .get(email.toLowerCase().trim()) as { user_id: string } | undefined;
    return row?.user_id;
  }

  getPasswordHashByEmail(email: string): string | undefined {
    const row = this.db
      .prepare('SELECT password_hash FROM auth_accounts WHERE email = ?')
      .get(email.toLowerCase().trim()) as { password_hash: string } | undefined;
    return row?.password_hash;
  }

  createAuthAccount(email: string, passwordHash: string, userId: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO auth_accounts (email, password_hash, user_id, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(email.toLowerCase().trim(), passwordHash, userId, now);
  }

  /** 根据 user_id 查账号邮箱（有则已登录账号，无则为匿名） */
  getEmailByUserId(userId: string): string | undefined {
    const row = this.db
      .prepare('SELECT email FROM auth_accounts WHERE user_id = ?')
      .get(userId) as { email: string } | undefined;
    return row?.email;
  }

  /** 将 fromUserId 的所有数据合并到 toUserId（用于匿名用户登录/注册后关联） */
  mergeUserDataInto(fromUserId: string, toUserId: string): void {
    if (fromUserId === toUserId) return;
    this.ensureUser(toUserId);
    const run = (sql: string, ...params: unknown[]) => this.db.prepare(sql).run(...params);
    const fromConfigs = this.db.prepare('SELECT key, value, updated_at FROM user_config WHERE user_id = ?').all(fromUserId) as { key: string; value: string; updated_at: string }[];
    for (const row of fromConfigs) {
      const exists = this.db.prepare('SELECT 1 FROM user_config WHERE user_id = ? AND key = ?').get(toUserId, row.key);
      if (!exists) {
        this.db.prepare('INSERT INTO user_config (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)').run(toUserId, row.key, row.value, row.updated_at);
      }
    }
    run('DELETE FROM user_config WHERE user_id = ?', fromUserId);
    run('UPDATE chat_sessions SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE tasks SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE audit_log SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE scheduled_jobs SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE app_backend_kv SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE app_backend_queue SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE emails SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE whatsapp_messages SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
    run('UPDATE x_board_items SET user_id = ? WHERE user_id = ?', toUserId, fromUserId);
  }

  // ── User Config ────────────────────────────────────────────

  getConfig(userId: string, key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM user_config WHERE user_id = ? AND key = ?').get(userId, key) as
      | { value: string }
      | undefined;
    return row?.value;
  }

  getAllConfig(userId: string): Record<string, string> {
    const rows = this.db
      .prepare('SELECT key, value FROM user_config WHERE user_id = ?')
      .all(userId) as { key: string; value: string }[];
    const result: Record<string, string> = {};
    for (const r of rows) result[r.key] = r.value;
    return result;
  }

  setConfig(userId: string, key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO user_config (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(userId, key, value, now);
  }

  deleteConfig(userId: string, key: string): void {
    this.db.prepare('DELETE FROM user_config WHERE user_id = ? AND key = ?').run(userId, key);
  }

  /** Admin：列出用户（含邮箱、封禁状态），支持分页与搜索 */
  listAdminUsers(options: { limit?: number; offset?: number; search?: string }): { users: Array<{ id: string; displayName: string | null; email: string | null; createdAt: string; updatedAt: string; banned: boolean }>; total: number } {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    const search = typeof options.search === 'string' ? options.search.trim() : '';
    const likeArg = search ? `%${search}%` : '';

    const countSql = search
      ? `SELECT COUNT(*) as c FROM users u
         LEFT JOIN auth_accounts a ON a.user_id = u.id
         WHERE LOWER(COALESCE(a.email,'')) LIKE LOWER(?) OR LOWER(COALESCE(u.display_name,'')) LIKE LOWER(?)`
      : `SELECT COUNT(*) as c FROM users u`;
    const countParams = search ? [likeArg, likeArg] : [];
    const total = (this.db.prepare(countSql).get(...countParams) as { c: number }).c;

    const listSql = `SELECT u.id, u.display_name, u.created_at, u.updated_at, a.email,
      CASE WHEN uc.value = '1' THEN 1 ELSE 0 END as banned
      FROM users u
      LEFT JOIN auth_accounts a ON a.user_id = u.id
      LEFT JOIN user_config uc ON uc.user_id = u.id AND uc.key = 'admin_banned'
      ${search ? 'WHERE LOWER(COALESCE(a.email,\'\')) LIKE LOWER(?) OR LOWER(COALESCE(u.display_name,\'\')) LIKE LOWER(?)' : ''}
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?`;
    const listParams = search ? [likeArg, likeArg, limit, offset] : [limit, offset];
    const rows = this.db.prepare(listSql).all(...listParams) as Array<{
      id: string;
      display_name: string | null;
      created_at: string;
      updated_at: string;
      email: string | null;
      banned: number;
    }>;

    return {
      users: rows.map((r) => ({
        id: r.id,
        displayName: r.display_name,
        email: r.email,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        banned: r.banned === 1,
      })),
      total,
    };
  }

  /** 获取拥有指定配置项的所有 user_id（用于邮件检查等定时任务） */
  getUserIdsWithConfigKey(key: string): string[] {
    const rows = this.db
      .prepare("SELECT DISTINCT user_id FROM user_config WHERE key = ? AND value IS NOT NULL AND value != '' AND value != '{}'")
      .all(key) as { user_id: string }[];
    return rows.map((r) => r.user_id);
  }

  // ── Chat Sessions ──────────────────────────────────────────

  createSession(userId: string, title?: string, scene?: string | null): ChatSessionRow {
    const id = uuid();
    const now = new Date().toISOString();
    const sceneVal = scene ?? null;
    this.db
      .prepare('INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at, scene) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, userId, title ?? null, now, now, sceneVal);
    return { id, user_id: userId, title: title ?? null, created_at: now, updated_at: now, scene: sceneVal };
  }

  listSessions(userId: string, limit = 50, scene?: string | null, includeArchived = false): ChatSessionRow[] {
    const select = `SELECT s.*, (
      SELECT m.content
      FROM chat_messages m
      WHERE m.session_id = s.id AND m.role = 'user'
      ORDER BY m.created_at ASC
      LIMIT 1
    ) AS first_user_message FROM chat_sessions s`;
    const orderBy = 'ORDER BY s.is_pinned DESC, s.updated_at DESC';
    const archivedFilter = includeArchived ? '' : 'AND s.is_archived = 0';
    if (scene === 'x_direct') {
      return this.db
        .prepare(`${select} WHERE s.user_id = ? AND s.scene = ? ${archivedFilter} ${orderBy} LIMIT ?`)
        .all(userId, 'x_direct', limit) as ChatSessionRow[];
    }
    if (scene === 'normal_chat' || scene == null || scene === '') {
      return this.db
        .prepare(`${select} WHERE s.user_id = ? AND (s.scene IS NULL OR s.scene = ?) ${archivedFilter} ${orderBy} LIMIT ?`)
        .all(userId, 'normal_chat', limit) as ChatSessionRow[];
    }
    return this.db
      .prepare(`${select} WHERE s.user_id = ? ${archivedFilter} ${orderBy} LIMIT ?`)
      .all(userId, limit) as ChatSessionRow[];
  }

  getSession(sessionId: string): ChatSessionRow | undefined {
    return this.db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sessionId) as ChatSessionRow | undefined;
  }

  updateSessionTitle(sessionId: string, title: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET title = ?, updated_at = ? WHERE id = ?').run(title, now, sessionId);
  }

  updateSessionTags(sessionId: string, tags: string | null): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET tags = ?, updated_at = ? WHERE id = ?').run(tags, now, sessionId);
  }

  updateSessionPin(sessionId: string, pinned: boolean): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET is_pinned = ?, updated_at = ? WHERE id = ?').run(pinned ? 1 : 0, now, sessionId);
  }

  archiveSession(sessionId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET is_archived = 1, updated_at = ? WHERE id = ?').run(now, sessionId);
  }

  updateSessionSummary(sessionId: string, summary: string | null): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET summary = ?, updated_at = ? WHERE id = ?').run(summary, now, sessionId);
  }

  forkSession(parentId: string, newId: string, userId: string): ChatSessionRow {
    const now = new Date().toISOString();
    const parent = this.db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(parentId) as ChatSessionRow;
    if (!parent) throw new Error('Parent session not found');
    this.db.prepare(
      'INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at, tags, is_pinned, is_archived, summary, parent_session_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(newId, userId, parent.title ?? null, now, now, parent.tags ?? null, 0, 0, parent.summary ?? null, parentId);
    return this.db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(newId) as ChatSessionRow;
  }

  unarchiveSession(sessionId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET is_archived = 0, updated_at = ? WHERE id = ?').run(now, sessionId);
  }

  listArchivedSessions(userId: string, limit = 50): ChatSessionRow[] {
    return this.db
      .prepare('SELECT * FROM chat_sessions WHERE user_id = ? AND is_archived = 1 ORDER BY updated_at DESC LIMIT ?')
      .all(userId, limit) as ChatSessionRow[];
  }

  deleteSession(sessionId: string): void {
    this.db.prepare('DELETE FROM chat_messages WHERE session_id = ?').run(sessionId);
    this.db.prepare('DELETE FROM chat_sessions WHERE id = ?').run(sessionId);
  }

  touchSession(sessionId: string): void {
    const now = new Date().toISOString();
    this.db.prepare('UPDATE chat_sessions SET updated_at = ? WHERE id = ?').run(now, sessionId);
  }

  // ── Chat Messages ──────────────────────────────────────────

  addMessage(
    sessionId: string,
    role: string,
    content: string,
    toolCallsJson?: string,
    imagesJson?: string,
    attachedFilesJson?: string,
  ): ChatMessageRow {
    const id = uuid();
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO chat_messages (id, session_id, role, content, tool_calls_json, images_json, attached_files_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, sessionId, role, content, toolCallsJson ?? null, imagesJson ?? null, attachedFilesJson ?? null, now);
    this.touchSession(sessionId);
    return {
      id,
      session_id: sessionId,
      role,
      content,
      tool_calls_json: toolCallsJson ?? null,
      images_json: imagesJson ?? null,
      attached_files_json: attachedFilesJson ?? null,
      reactions: null,
      bookmarked: 0,
      created_at: now,
    };
  }

  /** 按运行分配的稳定 ID 保存消息；重试不新增记录，也不转移消息所属会话或角色。 */
  upsertRunMessage(
    sessionId: string,
    messageId: string,
    role: 'user' | 'assistant',
    content: string,
    toolCallsJson?: string,
    imagesJson?: string,
    attachedFilesJson?: string,
  ): ChatMessageRow {
    return this.db.transaction(() => {
      const existing = this.db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(messageId) as ChatMessageRow | undefined;
      if (existing && (existing.session_id !== sessionId || existing.role !== role)) {
        throw new Error('消息 ID 已属于其他会话或角色');
      }
      this.db.prepare(
        `INSERT INTO chat_messages (id, session_id, role, content, tool_calls_json, images_json, attached_files_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET content = excluded.content, tool_calls_json = excluded.tool_calls_json,
           images_json = COALESCE(excluded.images_json, chat_messages.images_json),
           attached_files_json = COALESCE(excluded.attached_files_json, chat_messages.attached_files_json)`,
      ).run(messageId, sessionId, role, content, toolCallsJson ?? null, imagesJson ?? null, attachedFilesJson ?? null, new Date().toISOString());
      this.touchSession(sessionId);
      return this.db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(messageId) as ChatMessageRow;
    })();
  }

  updateMessageReactions(messageId: string, reactions: string): void {
    this.db.prepare('UPDATE chat_messages SET reactions = ? WHERE id = ?').run(reactions, messageId);
  }

  updateMessage(messageId: string, content: string): void {
    this.db.prepare('UPDATE chat_messages SET content = ? WHERE id = ?').run(content, messageId);
  }

  updateMessageBookmark(messageId: string, bookmarked: boolean): void {
    this.db.prepare('UPDATE chat_messages SET bookmarked = ? WHERE id = ?').run(bookmarked ? 1 : 0, messageId);
  }

  getMessages(sessionId: string, limit = 200): ChatMessageRow[] {
    return this.db
      .prepare(
        "SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC, CASE WHEN role = 'user' THEN 0 ELSE 1 END ASC, rowid ASC LIMIT ?",
      )
      .all(sessionId, limit) as ChatMessageRow[];
  }

  /** 获取用户所有会话中被收藏的消息 */
  getBookmarkedMessages(userId: string, limit = 100): ChatMessageRow[] {
    return this.db
      .prepare(
        `SELECT m.* FROM chat_messages m
         JOIN chat_sessions s ON m.session_id = s.id
         WHERE s.user_id = ? AND m.bookmarked = 1
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(userId, limit) as ChatMessageRow[];
  }

  /** 跨会话全文搜索消息 */
  searchMessages(userId: string, q: string, limit = 50): Array<ChatMessageRow & { session_title: string | null }> {
    const like = `%${q}%`;
    return this.db
      .prepare(
        `SELECT m.*, s.title as session_title
         FROM chat_messages m
         JOIN chat_sessions s ON m.session_id = s.id
         WHERE s.user_id = ? AND m.content LIKE ? AND m.id != 'welcome'
         ORDER BY m.created_at DESC LIMIT ?`,
      )
      .all(userId, like, limit) as Array<ChatMessageRow & { session_title: string | null }>;
  }

  /** 分支会话：从指定消息开始复制后续消息到新会话 */
  branchSession(fromMessageId: string, userId: string): { id: string; title: string | null; created_at: string } | null {
    const sourceMsg = this.db.prepare('SELECT * FROM chat_messages WHERE id = ?').get(fromMessageId) as ChatMessageRow | undefined;
    if (!sourceMsg) return null;
    // Verify user owns this session
    const session = this.db.prepare('SELECT * FROM chat_sessions WHERE id = ?').get(sourceMsg.session_id) as { id: string; user_id: string; title: string | null } | undefined;
    if (!session || session.user_id !== userId) return null;
    // Create new session with "分支: 原标题" title
    const newSessionId = uuid();
    const now = new Date().toISOString();
    this.db.prepare('INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(
      newSessionId, userId, `分支: ${session.title || '新对话'}`, now, now,
    );
    // Copy this message and all subsequent messages
    const subsequentMsgs = this.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? AND created_at >= ? ORDER BY created_at ASC')
      .all(sourceMsg.session_id, sourceMsg.created_at) as ChatMessageRow[];
    for (const m of subsequentMsgs) {
      const newMsgId = uuid();
      this.db.prepare(
        `INSERT INTO chat_messages (id, session_id, role, content, tool_calls_json, images_json, attached_files_json, reactions, bookmarked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(newMsgId, newSessionId, m.role, m.content, m.tool_calls_json, m.images_json, m.attached_files_json, m.reactions, m.bookmarked ?? 0, m.created_at);
    }
    return { id: newSessionId, title: `分支: ${session.title || '新对话'}`, created_at: now };
  }

  deleteMessage(messageId: string): void {
    this.db.prepare('DELETE FROM chat_messages WHERE id = ?').run(messageId);
  }

  /** 获取会话最近 N 条消息（用于构建 LLM 上下文） */
  getRecentMessages(sessionId: string, limit = 20): ChatMessageRow[] {
    // 先降序取 N 条，再翻转为正序
    const rows = this.db
      .prepare('SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(sessionId, limit) as ChatMessageRow[];
    return rows.reverse();
  }

  // ── Tasks (C.4 持久化) ─────────────────────────────────────

  insertTask(task: {
    id: string;
    user_id: string;
    domain: string;
    title: string;
    description?: string;
    status: string;
    steps_json: string;
    result_json?: string;
    metadata_json?: string;
    created_at: number;
    updated_at: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO tasks (id, user_id, domain, title, description, status, steps_json, result_json, metadata_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           status = excluded.status,
           steps_json = excluded.steps_json,
           result_json = excluded.result_json,
           metadata_json = excluded.metadata_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        task.id,
        task.user_id,
        task.domain,
        task.title,
        task.description ?? null,
        task.status,
        task.steps_json,
        task.result_json ?? null,
        task.metadata_json ?? null,
        task.created_at,
        task.updated_at,
      );
  }

  updateTask(task: {
    id: string;
    status: string;
    steps_json: string;
    result_json?: string | null;
    metadata_json?: string | null;
    updated_at: number;
  }): void {
    this.db
      .prepare(
        `UPDATE tasks SET status = ?, steps_json = ?, result_json = ?, metadata_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        task.status,
        task.steps_json,
        task.result_json ?? null,
        task.metadata_json ?? null,
        task.updated_at,
        task.id,
      );
  }

  /** Update task execution tracking fields (duration, cost, tool executions). Idempotent. */
  updateTaskExecution(taskId: string, execution: {
    started_at?: number | null;
    completed_at?: number | null;
    duration_ms?: number | null;
    actual_cost?: number | null;
    tool_executions?: string | null;
  }): void {
    const sets: string[] = [];
    const vals: unknown[] = [];
    if (execution.started_at !== undefined) { sets.push('started_at = ?'); vals.push(execution.started_at); }
    if (execution.completed_at !== undefined) { sets.push('completed_at = ?'); vals.push(execution.completed_at); }
    if (execution.duration_ms !== undefined) { sets.push('duration_ms = ?'); vals.push(execution.duration_ms); }
    if (execution.actual_cost !== undefined) { sets.push('actual_cost = ?'); vals.push(execution.actual_cost); }
    if (execution.tool_executions !== undefined) { sets.push('tool_executions = ?'); vals.push(execution.tool_executions); }
    if (sets.length === 0) return;
    vals.push(taskId);
    try {
      this.db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...vals);
    } catch {
      // Columns may not exist if migration 014 hasn't run yet — skip silently
    }
  }

  listTasksByUser(userId: string, limit = 100): { id: string; status: string; title: string; updated_at: number; started_at: number | null; completed_at: number | null; duration_ms: number | null; actual_cost: number }[] {
    try {
      return this.db
        .prepare('SELECT id, status, title, updated_at, started_at, completed_at, duration_ms, actual_cost FROM tasks WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?')
        .all(userId, limit) as { id: string; status: string; title: string; updated_at: number; started_at: number | null; completed_at: number | null; duration_ms: number | null; actual_cost: number }[];
    } catch {
      // Fallback for databases without execution tracking columns
      return this.db
        .prepare('SELECT id, status, title, updated_at FROM tasks WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?')
        .all(userId, limit) as { id: string; status: string; title: string; updated_at: number; started_at: null; completed_at: null; duration_ms: null; actual_cost: 0 }[];
    }
  }

  /** 返回全部任务（完整行），供服务启动时加载到 orchestrator 内存 */
  getAllTasks(): {
    id: string;
    user_id: string;
    domain: string;
    title: string;
    description: string | null;
    status: string;
    steps_json: string | null;
    result_json: string | null;
    metadata_json: string | null;
    created_at: number;
    updated_at: number;
    started_at: number | null;
    completed_at: number | null;
    duration_ms: number | null;
    actual_cost: number;
    tool_executions: string | null;
  }[] {
    try {
      return this.db
        .prepare(
          'SELECT id, user_id, domain, title, description, status, steps_json, result_json, metadata_json, created_at, updated_at, started_at, completed_at, duration_ms, actual_cost, tool_executions FROM tasks ORDER BY updated_at DESC',
        )
        .all() as {
          id: string;
          user_id: string;
          domain: string;
          title: string;
          description: string | null;
          status: string;
          steps_json: string | null;
          result_json: string | null;
          metadata_json: string | null;
          created_at: number;
          updated_at: number;
          started_at: number | null;
          completed_at: number | null;
          duration_ms: number | null;
          actual_cost: number;
          tool_executions: string | null;
        }[];
    } catch {
      // Fallback for databases without execution tracking columns
      return this.db
        .prepare(
          'SELECT id, user_id, domain, title, description, status, steps_json, result_json, metadata_json, created_at, updated_at FROM tasks ORDER BY updated_at DESC',
        )
        .all() as {
          id: string;
          user_id: string;
          domain: string;
          title: string;
          description: string | null;
          status: string;
          steps_json: string | null;
          result_json: string | null;
          metadata_json: string | null;
          created_at: number;
          updated_at: number;
          started_at: null;
          completed_at: null;
          duration_ms: null;
          actual_cost: 0;
          tool_executions: null;
        }[];
    }
  }

  // ── Audit (C.4 持久化) ─────────────────────────────────────

  insertAudit(entry: {
    id: string;
    user_id: string | null;
    task_id: string;
    step_id?: string | null;
    type: string;
    intent?: string | null;
    action?: string | null;
    result?: string | null;
    risk_level?: string | null;
    metadata_json?: string | null;
    created_at: number;
  }): void {
    this.db
      .prepare(
        `INSERT INTO audit_log (id, user_id, task_id, step_id, type, intent, action, result, risk_level, metadata_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        entry.id,
        entry.user_id ?? null,
        entry.task_id,
        entry.step_id ?? null,
        entry.type,
        entry.intent ?? null,
        entry.action ?? null,
        entry.result ?? null,
        entry.risk_level ?? null,
        entry.metadata_json ?? null,
        entry.created_at,
      );
  }

  getAuditByUser(userId: string, limit = 200): unknown[] {
    return this.db
      .prepare('SELECT * FROM audit_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?')
      .all(userId, limit);
  }

  queryAudit(params: {
    userId?: string;
    taskId?: string;
    type?: string;
    riskLevel?: string;
    startTime?: number;
    endTime?: number;
    limit?: number;
    offset?: number;
  }): { rows: unknown[]; total: number } {
    const conditions: string[] = [];
    const args: (string | number)[] = [];

    if (params.userId) {
      conditions.push('user_id = ?');
      args.push(params.userId);
    }
    if (params.taskId) {
      conditions.push('task_id = ?');
      args.push(params.taskId);
    }
    if (params.type) {
      conditions.push('type = ?');
      args.push(params.type);
    }
    if (params.riskLevel) {
      conditions.push('risk_level = ?');
      args.push(params.riskLevel);
    }
    if (params.startTime) {
      conditions.push('created_at >= ?');
      args.push(params.startTime);
    }
    if (params.endTime) {
      conditions.push('created_at <= ?');
      args.push(params.endTime);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = params.limit ?? 100;
    const offset = params.offset ?? 0;

    const countRow = this.db
      .prepare(`SELECT COUNT(*) as cnt FROM audit_log ${where}`)
      .get(...args) as { cnt: number } | undefined;
    const total = countRow?.cnt ?? 0;

    const rows = this.db
      .prepare(`SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset);

    return { rows, total };
  }

  // ── Scheduled Jobs (X 主脑定时任务持久化) ─────────────────────

  insertScheduledJob(job: {
    id: string;
    user_id: string;
    name?: string | null;
    intent: string;
    run_at: number;
    cron: string | null;
    enabled?: boolean;
    next_run?: number | null;
    created_at: number;
    session_id?: string | null;
    scope_json?: string | null;
  }): void {
    this.db
      .prepare(
        'INSERT INTO scheduled_jobs (id, user_id, name, intent, run_at, cron, enabled, next_run, created_at, session_id, scope_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(job.id, job.user_id, job.name ?? null, job.intent, job.run_at, job.cron ?? null, job.enabled !== false ? 1 : 0, job.next_run ?? job.run_at, job.created_at, job.session_id ?? null, job.scope_json ?? null);
  }

  updateScheduledJobRunAt(id: string, runAt: number): void {
    this.db.prepare('UPDATE scheduled_jobs SET run_at = ?, next_run = ? WHERE id = ?').run(runAt, runAt, id);
  }

  deleteScheduledJob(id: string): void {
    this.db.prepare('DELETE FROM scheduled_jobs WHERE id = ?').run(id);
  }

  updateScheduledJob(id: string, fields: { name?: string; intent?: string; cron?: string | null; enabled?: boolean; next_run?: number | null }): void {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (fields.name !== undefined) { sets.push('name = ?'); params.push(fields.name); }
    if (fields.intent !== undefined) { sets.push('intent = ?'); params.push(fields.intent); }
    if (fields.cron !== undefined) { sets.push('cron = ?'); params.push(fields.cron ?? null); }
    if (fields.enabled !== undefined) { sets.push('enabled = ?'); params.push(fields.enabled ? 1 : 0); }
    if (fields.next_run !== undefined) { sets.push('next_run = ?'); params.push(fields.next_run); }
    if (sets.length === 0) return;
    params.push(id);
    this.db.prepare(`UPDATE scheduled_jobs SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  getAllScheduledJobs(): {
    id: string; user_id: string; name: string | null; intent: string;
    run_at: number; cron: string | null; enabled: number; next_run: number | null; created_at: number; session_id: string | null; scope_json: string | null;
  }[] {
    return this.db
      .prepare('SELECT id, user_id, COALESCE(name, intent) as name, intent, run_at, cron, enabled, next_run, created_at, session_id, scope_json FROM scheduled_jobs ORDER BY next_run ASC')
      .all() as any;
  }

  listScheduledJobsByUser(userId: string): {
    id: string; user_id: string; name: string | null; intent: string;
    run_at: number; cron: string | null; enabled: number; next_run: number | null; created_at: number; session_id: string | null;
  }[] {
    return this.db
      .prepare('SELECT id, user_id, COALESCE(name, intent) as name, intent, run_at, cron, enabled, next_run, created_at, session_id FROM scheduled_jobs WHERE user_id = ? ORDER BY next_run ASC')
      .all(userId) as any;
  }

  // ── Handled Events（已处理事件去重，避免定时/信号任务重复执行）────────────────

  /** 7 天内视为已处理，避免重复执行同一事件 */
  static HANDLED_EVENTS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

  hasHandledEvent(userId: string, fingerprint: string): boolean {
    const cutoff = Date.now() - SqliteAppDatabase.HANDLED_EVENTS_RETENTION_MS;
    const row = this.db
      .prepare('SELECT 1 FROM handled_events WHERE user_id = ? AND fingerprint = ? AND completed_at > ?')
      .get(userId, fingerprint, cutoff);
    return !!row;
  }

  insertHandledEvent(userId: string, fingerprint: string): void {
    const now = Date.now();
    this.db
      .prepare(
        'INSERT INTO handled_events (user_id, fingerprint, completed_at) VALUES (?, ?, ?) ON CONFLICT(user_id, fingerprint) DO UPDATE SET completed_at = excluded.completed_at',
      )
      .run(userId, fingerprint, now);
  }

  /** 清理过期记录，避免表无限增长 */
  pruneHandledEvents(): void {
    const cutoff = Date.now() - SqliteAppDatabase.HANDLED_EVENTS_RETENTION_MS;
    this.db.prepare('DELETE FROM handled_events WHERE completed_at < ?').run(cutoff);
  }

  // ── 小程序/小游戏后端存储（X 可创建，前端通过 API 读写）────────────────

  appBackendKvGet(userId: string, appId: string, key: string): string | undefined {
    const row = this.db
      .prepare('SELECT value FROM app_backend_kv WHERE user_id = ? AND app_id = ? AND key = ?')
      .get(userId, appId, key) as { value: string } | undefined;
    return row?.value;
  }

  appBackendKvSet(userId: string, appId: string, key: string, value: string): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO app_backend_kv (user_id, app_id, key, value, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id, app_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      )
      .run(userId, appId, key, value, now);
  }

  appBackendKvDelete(userId: string, appId: string, key: string): void {
    this.db.prepare('DELETE FROM app_backend_kv WHERE user_id = ? AND app_id = ? AND key = ?').run(userId, appId, key);
  }

  appBackendKvList(userId: string, appId: string, prefix?: string): string[] {
    const rows = prefix
      ? (this.db
          .prepare('SELECT key FROM app_backend_kv WHERE user_id = ? AND app_id = ? AND key LIKE ? ORDER BY key')
          .all(userId, appId, `${prefix}%`) as { key: string }[])
      : (this.db
          .prepare('SELECT key FROM app_backend_kv WHERE user_id = ? AND app_id = ? ORDER BY key')
          .all(userId, appId) as { key: string }[]);
    return rows.map((r) => r.key);
  }

  /**
   * 创建应用公开只读 Token（仅返回一次明文；库内只存 sha256）。
   * 目前无自动过期；可用 revokeAppPublicReadToken 撤销。后续可加 expires_at。
   */
  createAppPublicReadToken(userId: string, appId: string): string {
    const token = randomBytes(24).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO app_public_read_tokens (token, user_id, app_id, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(tokenHash, userId, appId, now);
    return token;
  }

  /** 校验 Token 并返回对应的 userId（仅当 token 属于该 appId 时）。 */
  resolveAppPublicReadToken(token: string, appId: string): string | null {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const row = this.db
      .prepare('SELECT user_id FROM app_public_read_tokens WHERE token = ? AND app_id = ?')
      .get(tokenHash, appId) as { user_id: string } | undefined;
    // 兼容升级前明文存储的旧 token（读到后可逐步轮换）
    if (row) return row.user_id;
    const legacy = this.db
      .prepare('SELECT user_id FROM app_public_read_tokens WHERE token = ? AND app_id = ?')
      .get(token, appId) as { user_id: string } | undefined;
    return legacy?.user_id ?? null;
  }

  /** 撤销某应用的公开只读 Token（可按明文 token 或撤销该 app 全部）。 */
  revokeAppPublicReadToken(userId: string, appId: string, token?: string): number {
    if (token) {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      const r1 = this.db.prepare('DELETE FROM app_public_read_tokens WHERE user_id = ? AND app_id = ? AND token = ?').run(userId, appId, tokenHash);
      const r2 = this.db.prepare('DELETE FROM app_public_read_tokens WHERE user_id = ? AND app_id = ? AND token = ?').run(userId, appId, token);
      return (r1.changes ?? 0) + (r2.changes ?? 0);
    }
    const r = this.db.prepare('DELETE FROM app_public_read_tokens WHERE user_id = ? AND app_id = ?').run(userId, appId);
    return r.changes ?? 0;
  }

  appBackendQueuePush(userId: string, appId: string, queueName: string, payload: string): void {
    const id = uuid();
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO app_backend_queue (id, user_id, app_id, queue_name, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, userId, appId, queueName, payload, now);
  }

  appBackendQueuePop(userId: string, appId: string, queueName: string): string | null {
    const row = this.db
      .prepare(
        'SELECT id, payload FROM app_backend_queue WHERE user_id = ? AND app_id = ? AND queue_name = ? ORDER BY created_at ASC LIMIT 1',
      )
      .get(userId, appId, queueName) as { id: string; payload: string } | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM app_backend_queue WHERE id = ?').run(row.id);
    return row.payload;
  }

  appBackendQueueLen(userId: string, appId: string, queueName: string): number {
    const row = this.db
      .prepare(
        'SELECT COUNT(*) AS c FROM app_backend_queue WHERE user_id = ? AND app_id = ? AND queue_name = ?',
      )
      .get(userId, appId, queueName) as { c: number };
    return row?.c ?? 0;
  }

  // ── Emails（IMAP 同步的收件箱，供前端读取）───────────────────────

  insertEmails(userId: string, emails: { uid: number; messageId?: string; from: string; to?: string; subject: string; date?: string; text?: string; unseen?: boolean }[]): void {
    const now = new Date().toISOString();
    const stmt = this.db.prepare(
      `INSERT OR REPLACE INTO emails (user_id, uid, message_id, from_addr, to_addr, subject, date, text, unseen, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const e of emails) {
      stmt.run(userId, e.uid, e.messageId ?? null, e.from, e.to ?? null, e.subject, e.date ?? null, e.text ?? null, e.unseen ? 1 : 0, now);
    }
  }

  getEmailsByUser(userId: string, limit = 50): { uid: number; messageId?: string; from: string; to?: string; subject: string; date?: string; text?: string; unseen: boolean }[] {
    const rows = this.db
      .prepare('SELECT uid, message_id, from_addr, to_addr, subject, date, text, unseen FROM emails WHERE user_id = ? ORDER BY date DESC NULLS LAST, uid DESC LIMIT ?')
      .all(userId, limit) as { uid: number; message_id: string | null; from_addr: string; to_addr: string | null; subject: string; date: string | null; text: string | null; unseen: number }[];
    return rows.map((r) => ({
      uid: r.uid,
      messageId: r.message_id ?? undefined,
      from: r.from_addr,
      to: r.to_addr ?? undefined,
      subject: r.subject,
      date: r.date ?? undefined,
      text: r.text ?? undefined,
      unseen: r.unseen === 1,
    }));
  }

  getEmailByUid(userId: string, uid: number): { uid: number; from: string; to?: string; subject: string; date?: string; text?: string; unseen: boolean } | null {
    const row = this.db
      .prepare('SELECT uid, from_addr, to_addr, subject, date, text, unseen FROM emails WHERE user_id = ? AND uid = ?')
      .get(userId, uid) as { uid: number; from_addr: string; to_addr: string | null; subject: string; date: string | null; text: string | null; unseen: number } | undefined;
    if (!row) return null;
    return {
      uid: row.uid,
      from: row.from_addr,
      to: row.to_addr ?? undefined,
      subject: row.subject,
      date: row.date ?? undefined,
      text: row.text ?? undefined,
      unseen: row.unseen === 1,
    };
  }

  // ── WhatsApp 消息（R052）────────────────────────────────────

  insertWhatsAppMessage(
    userId: string,
    msg: { id: string; messageId?: string; fromJid: string; toJid?: string; text?: string; timestamp?: number; isGroup?: boolean },
  ): void {
    this.db
      .prepare(
        `INSERT INTO whatsapp_messages (id, user_id, message_id, from_jid, to_jid, text, timestamp, is_group, unseen, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now')) ON CONFLICT(id) DO NOTHING`,
      )
      .run(
        msg.id,
        userId,
        msg.messageId ?? null,
        msg.fromJid,
        msg.toJid ?? null,
        msg.text ?? null,
        msg.timestamp ?? null,
        msg.isGroup ? 1 : 0,
      );
  }

  getWhatsAppMessagesByUser(
    userId: string,
    limit = 50,
  ): { id: string; messageId?: string; fromJid: string; toJid?: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }[] {
    const rows = this.db
      .prepare(
        'SELECT id, message_id, from_jid, to_jid, text, timestamp, is_group, unseen, created_at FROM whatsapp_messages WHERE user_id = ? ORDER BY timestamp DESC NULLS LAST, created_at DESC LIMIT ?',
      )
      .all(userId, limit) as {
        id: string;
        message_id: string | null;
        from_jid: string;
        to_jid: string | null;
        text: string | null;
        timestamp: number | null;
        is_group: number;
        unseen: number;
        created_at: string;
      }[];
    return rows.map((r) => ({
      id: r.id,
      messageId: r.message_id ?? undefined,
      fromJid: r.from_jid,
      toJid: r.to_jid ?? undefined,
      text: r.text ?? undefined,
      timestamp: r.timestamp ?? undefined,
      isGroup: r.is_group === 1,
      unseen: r.unseen === 1,
      createdAt: r.created_at,
    }));
  }

  // ── Channel Messages (Telegram / Discord / Slack 等) ─────

  insertChannelMessage(
    userId: string,
    msg: { id: string; channel: string; channelMessageId?: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup?: boolean },
  ): void {
    this.db
      .prepare(
        `INSERT INTO channel_messages (id, user_id, channel, channel_message_id, from_id, from_name, chat_id, text, timestamp, is_group, unseen, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, datetime('now')) ON CONFLICT(id) DO NOTHING`,
      )
      .run(msg.id, userId, msg.channel, msg.channelMessageId ?? null, msg.fromId, msg.fromName ?? null, msg.chatId ?? null, msg.text ?? null, msg.timestamp ?? null, msg.isGroup ? 1 : 0);
  }

  getChannelMessagesByUser(
    userId: string,
    channel: string,
    limit = 50,
  ): { id: string; channelMessageId?: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }[] {
    const rows = this.db
      .prepare(
        'SELECT id, channel_message_id, from_id, from_name, chat_id, text, timestamp, is_group, unseen, created_at FROM channel_messages WHERE user_id = ? AND channel = ? ORDER BY timestamp DESC NULLS LAST, created_at DESC LIMIT ?',
      )
      .all(userId, channel, limit) as {
        id: string; channel_message_id: string | null; from_id: string; from_name: string | null; chat_id: string | null; text: string | null; timestamp: number | null; is_group: number; unseen: number; created_at: string;
      }[];
    return rows.map((r) => ({
      id: r.id,
      channelMessageId: r.channel_message_id ?? undefined,
      fromId: r.from_id,
      fromName: r.from_name ?? undefined,
      chatId: r.chat_id ?? undefined,
      text: r.text ?? undefined,
      timestamp: r.timestamp ?? undefined,
      isGroup: r.is_group === 1,
      unseen: r.unseen === 1,
      createdAt: r.created_at,
    }));
  }

  // ── X Board (任务看板) ────────────────────────────────────

  listBoardItems(userId: string): { id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }[] {
    return this.db
      .prepare('SELECT * FROM x_board_items WHERE user_id = ? ORDER BY sort_order ASC, created_at DESC')
      .all(userId) as { id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }[];
  }

  getBoardItem(id: string): { id: string; user_id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string } | undefined {
    return this.db
      .prepare('SELECT * FROM x_board_items WHERE id = ?')
      .get(id) as { id: string; user_id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string } | undefined;
  }

  insertBoardItem(item: { id: string; user_id: string; title: string; description?: string; status: string; priority: string; sort_order?: number; source_id?: string }): void {
    const now = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO x_board_items (id, user_id, title, description, status, priority, sort_order, source_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(item.id, item.user_id, item.title, item.description ?? null, item.status, item.priority, item.sort_order ?? 0, item.source_id ?? null, now, now);
  }

  /** 按 source_id 查找看板项（如定时任务 jobId），用于任务完成后更新为 done */
  getBoardItemBySourceId(userId: string, sourceId: string): { id: string } | undefined {
    return this.db
      .prepare('SELECT id FROM x_board_items WHERE user_id = ? AND source_id = ?')
      .get(userId, sourceId) as { id: string } | undefined;
  }

  updateBoardItem(id: string, fields: { title?: string; description?: string; status?: string; priority?: string; sort_order?: number }): void {
    const now = new Date().toISOString();
    const sets: string[] = ['updated_at = ?'];
    const params: unknown[] = [now];
    if (fields.title !== undefined) { sets.push('title = ?'); params.push(fields.title); }
    if (fields.description !== undefined) { sets.push('description = ?'); params.push(fields.description); }
    if (fields.status !== undefined) { sets.push('status = ?'); params.push(fields.status); }
    if (fields.priority !== undefined) { sets.push('priority = ?'); params.push(fields.priority); }
    if (fields.sort_order !== undefined) { sets.push('sort_order = ?'); params.push(fields.sort_order); }
    params.push(id);
    this.db.prepare(`UPDATE x_board_items SET ${sets.join(', ')} WHERE id = ?`).run(...params);
  }

  deleteBoardItem(id: string): void {
    this.db.prepare('DELETE FROM x_board_items WHERE id = ?').run(id);
  }

  // ── Prompt Templates ────────────────────────────────────────

  insertPromptTemplate(template: {
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  }): void {
    this.db.prepare(
      'INSERT INTO prompt_templates (id, user_id, name, content, category, description, variables, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(template.id, template.user_id, template.name, template.content, template.category, template.description, template.variables, template.created_at, template.updated_at);
  }

  listPromptTemplatesByUser(userId: string): {
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  }[] {
    return this.db
      .prepare('SELECT * FROM prompt_templates WHERE user_id = ? ORDER BY updated_at DESC')
      .all(userId) as any;
  }

  getPromptTemplate(id: string, userId: string): {
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  } | undefined {
    return this.db
      .prepare('SELECT * FROM prompt_templates WHERE id = ? AND user_id = ?')
      .get(id, userId) as any;
  }

  updatePromptTemplate(id: string, userId: string, fields: {
    name?: string; content?: string; category?: string | null; description?: string | null; variables?: string | null;
  }): void {
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number | null)[] = [Date.now()];
    if (fields.name !== undefined) { sets.push('name = ?'); params.push(fields.name); }
    if (fields.content !== undefined) { sets.push('content = ?'); params.push(fields.content); }
    if (fields.category !== undefined) { sets.push('category = ?'); params.push(fields.category ?? null); }
    if (fields.description !== undefined) { sets.push('description = ?'); params.push(fields.description ?? null); }
    if (fields.variables !== undefined) { sets.push('variables = ?'); params.push(fields.variables ?? null); }
    params.push(id, userId);
    this.db.prepare(`UPDATE prompt_templates SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...params);
  }

  deletePromptTemplate(id: string, userId: string): void {
    this.db.prepare('DELETE FROM prompt_templates WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── System Prompts ────────────────────────────────────────

  upsertSystemPrompt(prompt: {
    id: string; mode: string; content: string; enabled: boolean; created_by: string | null; created_at: number; updated_at: number;
  }): void {
    this.db.prepare(
      'INSERT INTO system_prompts (id, mode, content, enabled, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET content=excluded.content, enabled=excluded.enabled, updated_at=excluded.updated_at',
    ).run(prompt.id, prompt.mode, prompt.content, prompt.enabled ? 1 : 0, prompt.created_by, prompt.created_at, prompt.updated_at);
  }

  listSystemPrompts(): {
    id: string; mode: string; content: string; enabled: number; created_by: string | null; created_at: number; updated_at: number;
  }[] {
    return this.db.prepare('SELECT * FROM system_prompts ORDER BY mode ASC').all() as any;
  }

  getSystemPromptByMode(mode: string): {
    id: string; mode: string; content: string; enabled: number; created_by: string | null; created_at: number; updated_at: number;
  } | undefined {
    return this.db.prepare('SELECT * FROM system_prompts WHERE mode = ?').get(mode) as any;
  }

  deleteSystemPrompt(id: string): void {
    this.db.prepare('DELETE FROM system_prompts WHERE id = ?').run(id);
  }

  // ── Notifications ─────────────────────────────────────────────

  createNotification(params: {
    id?: string;
    userId: string;
    type?: string;
    title: string;
    body?: string | null;
    link?: string | null;
    expiresAt?: number | null;
  }): NotificationRow {
    const id = params.id ?? uuid();
    const now = Date.now();
    this.db.prepare(
      'INSERT INTO notifications (id, user_id, type, title, body, link, read, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
    ).run(
      id,
      params.userId,
      params.type ?? 'info',
      params.title,
      params.body ?? null,
      params.link ?? null,
      now,
      params.expiresAt ?? null,
    );
    return this.db.prepare('SELECT * FROM notifications WHERE id = ?').get(id) as NotificationRow;
  }

  getNotifications(userId: string, options?: { limit?: number; includeRead?: boolean }): NotificationRow[] {
    const limit = options?.limit ?? 50;
    if (options?.includeRead) {
      return this.db.prepare(
        'SELECT * FROM notifications WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?',
      ).all(userId, Date.now(), limit) as NotificationRow[];
    }
    return this.db.prepare(
      'SELECT * FROM notifications WHERE user_id = ? AND read = 0 AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?',
    ).all(userId, Date.now(), limit) as NotificationRow[];
  }

  getUnreadNotificationCount(userId: string): number {
    const row = this.db.prepare(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND read = 0 AND (expires_at IS NULL OR expires_at > ?)',
    ).get(userId, Date.now()) as { count: number };
    return row.count;
  }

  markNotificationRead(id: string, userId: string): void {
    this.db.prepare('UPDATE notifications SET read = 1 WHERE id = ? AND user_id = ?').run(id, userId);
  }

  markAllNotificationsRead(userId: string): void {
    this.db.prepare('UPDATE notifications SET read = 1 WHERE user_id = ? AND read = 0').run(userId);
  }

  deleteNotification(id: string, userId: string): void {
    this.db.prepare('DELETE FROM notifications WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── Calendar Events ─────────────────────────────────────────────

  createCalendarEvent(params: {
    id?: string; userId: string; title: string; description?: string | null;
    startTime: number; endTime?: number | null; allDay?: boolean; color?: string;
  }): CalendarEventRow {
    const id = params.id ?? uuid();
    const color = params.color ?? '#6366f1';
    const allDay = params.allDay ? 1 : 0;
    this.db.prepare(
      `INSERT INTO calendar_events (id, user_id, title, description, start_time, end_time, all_day, color)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, params.userId, params.title, params.description ?? null, params.startTime, params.endTime ?? null, allDay, color);
    return this.db.prepare('SELECT * FROM calendar_events WHERE id = ?').get(id) as CalendarEventRow;
  }

  listCalendarEvents(userId: string, options?: { year?: number; month?: number; startTime?: number; endTime?: number }): CalendarEventRow[] {
    const conditions = ['user_id = ?'];
    const args: (string | number)[] = [userId];

    if (options?.year != null && options?.month != null) {
      const startOfMonth = new Date(options.year, options.month, 1).getTime();
      const endOfMonth = new Date(options.year, options.month + 1, 0, 23, 59, 59, 999).getTime();
      conditions.push('start_time >= ? AND start_time <= ?');
      args.push(startOfMonth, endOfMonth);
    } else if (options?.startTime != null && options?.endTime != null) {
      conditions.push('start_time >= ? AND start_time <= ?');
      args.push(options.startTime, options.endTime);
    }

    return this.db.prepare(
      `SELECT * FROM calendar_events WHERE ${conditions.join(' AND ')} ORDER BY start_time ASC`,
    ).all(...args) as CalendarEventRow[];
  }

  getCalendarEvent(id: string, userId: string): CalendarEventRow | undefined {
    return this.db.prepare('SELECT * FROM calendar_events WHERE id = ? AND user_id = ?').get(id, userId) as CalendarEventRow | undefined;
  }

  updateCalendarEvent(id: string, userId: string, fields: {
    title?: string; description?: string | null; startTime?: number; endTime?: number | null; allDay?: boolean; color?: string;
  }): CalendarEventRow | undefined {
    const sets: string[] = [];
    const args: (string | number | null)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.description !== undefined) { sets.push('description = ?'); args.push(fields.description ?? null); }
    if (fields.startTime !== undefined) { sets.push('start_time = ?'); args.push(fields.startTime); }
    if (fields.endTime !== undefined) { sets.push('end_time = ?'); args.push(fields.endTime ?? null); }
    if (fields.allDay !== undefined) { sets.push('all_day = ?'); args.push(fields.allDay ? 1 : 0); }
    if (fields.color !== undefined) { sets.push('color = ?'); args.push(fields.color); }
    if (sets.length === 0) return this.getCalendarEvent(id, userId);
    args.push(id, userId);
    this.db.prepare(`UPDATE calendar_events SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getCalendarEvent(id, userId);
  }

  deleteCalendarEvent(id: string, userId: string): void {
    this.db.prepare('DELETE FROM calendar_events WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── Quick Notes ────────────────────────────────────────────────

  createQuickNote(params: {
    id?: string; userId: string; title?: string; content?: string; color?: string; pinned?: boolean;
  }): { id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string } {
    const id = params.id ?? uuid();
    const title = params.title ?? '';
    const content = params.content ?? '';
    const color = params.color ?? '#fef3c7';
    const pinned = params.pinned ? 1 : 0;
    this.db.prepare(
      `INSERT INTO quick_notes (id, user_id, title, content, color, pinned) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(id, params.userId, title, content, color, pinned);
    return this.db.prepare('SELECT * FROM quick_notes WHERE id = ?').get(id) as any;
  }

  listQuickNotes(userId: string): { id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string }[] {
    return this.db.prepare(
      `SELECT * FROM quick_notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC`,
    ).all(userId) as any[];
  }

  updateQuickNote(id: string, userId: string, fields: {
    title?: string; content?: string; color?: string; pinned?: boolean;
  }): { id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string } | undefined {
    const sets: string[] = [];
    const args: (string | number)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.content !== undefined) { sets.push('content = ?'); args.push(fields.content); }
    if (fields.color !== undefined) { sets.push('color = ?'); args.push(fields.color); }
    if (fields.pinned !== undefined) { sets.push('pinned = ?'); args.push(fields.pinned ? 1 : 0); }
    if (sets.length === 0) return this.db.prepare('SELECT * FROM quick_notes WHERE id = ? AND user_id = ?').get(id, userId) as any;
    args.push(id, userId);
    this.db.prepare(`UPDATE quick_notes SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.db.prepare('SELECT * FROM quick_notes WHERE id = ? AND user_id = ?').get(id, userId) as any;
  }

  deleteQuickNote(id: string, userId: string): void {
    this.db.prepare('DELETE FROM quick_notes WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── Bookmarks ─────────────────────────────────────────────────

  createBookmark(params: {
    id?: string; userId: string; title: string; url: string; description?: string; folder?: string; tags?: string[]; favicon?: string;
  }): { id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } {
    const id = params.id ?? uuid();
    const tags = JSON.stringify(params.tags ?? []);
    this.db.prepare(
      `INSERT INTO bookmarks (id, user_id, title, url, description, folder, tags, favicon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, params.userId, params.title, params.url, params.description ?? null, params.folder ?? '/', tags, params.favicon ?? null);
    const row = this.db.prepare('SELECT * FROM bookmarks WHERE id = ?').get(id) as any;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  listBookmarks(userId: string, options?: { folder?: string; search?: string }): { id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string }[] {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.folder) { conditions.push('folder = ?'); args.push(options.folder); }
    if (options?.search) { conditions.push('(title LIKE ? OR url LIKE ?)'); const q = `%${options.search}%`; args.push(q, q); }
    const rows = this.db.prepare(`SELECT * FROM bookmarks WHERE ${conditions.join(' AND ')} ORDER BY title ASC`).all(...args) as any[];
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  getBookmark(id: string, userId: string): { id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } | undefined {
    const row = this.db.prepare('SELECT * FROM bookmarks WHERE id = ? AND user_id = ?').get(id, userId) as any;
    if (!row) return undefined;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  updateBookmark(id: string, userId: string, fields: {
    title?: string; url?: string; description?: string | null; folder?: string; tags?: string[]; favicon?: string | null;
  }): { id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } | undefined {
    const sets: string[] = [];
    const args: (string | null)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.url !== undefined) { sets.push('url = ?'); args.push(fields.url); }
    if (fields.description !== undefined) { sets.push('description = ?'); args.push(fields.description ?? null); }
    if (fields.folder !== undefined) { sets.push('folder = ?'); args.push(fields.folder); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    if (fields.favicon !== undefined) { sets.push('favicon = ?'); args.push(fields.favicon ?? null); }
    if (sets.length === 0) return this.getBookmark(id, userId);
    args.push(id, userId);
    this.db.prepare(`UPDATE bookmarks SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getBookmark(id, userId);
  }

  deleteBookmark(id: string, userId: string): void {
    this.db.prepare('DELETE FROM bookmarks WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── Heartbeat Findings ─────────────────────────────────────────

  createHeartbeatFinding(params: {
    id?: string; userId: string; runAt: string; findings: string; summary?: string;
  }): { id: string; user_id: string; run_at: string; findings: string; summary: string | null; notification_sent: number; created_at: string } {
    const id = params.id ?? uuid();
    this.db.prepare(
      'INSERT INTO heartbeat_findings (id, user_id, run_at, findings, summary, notification_sent) VALUES (?, ?, ?, ?, ?, 0)',
    ).run(id, params.userId, params.runAt, params.findings, params.summary ?? null);
    const row = this.db.prepare('SELECT * FROM heartbeat_findings WHERE id = ?').get(id) as any;
    return row;
  }

  listHeartbeatFindings(userId: string, limit = 20): { id: string; user_id: string; run_at: string; findings: string; summary: string | null; notification_sent: number; created_at: string }[] {
    return this.db.prepare(
      'SELECT * FROM heartbeat_findings WHERE user_id = ? ORDER BY run_at DESC LIMIT ?',
    ).all(userId, limit) as any[];
  }

  markHeartbeatFindingNotified(id: string): void {
    this.db.prepare('UPDATE heartbeat_findings SET notification_sent = 1 WHERE id = ?').run(id);
  }

  // ── Heartbeat Checklist ───────────────────────────────────────

  getHeartbeatChecklist(userId: string): { user_id: string; content: string; updated_at: string } | undefined {
    return this.db.prepare('SELECT * FROM heartbeat_checklist WHERE user_id = ?').get(userId) as any
      ?? this.db.prepare('SELECT * FROM heartbeat_checklist WHERE user_id = ?').get('default') as any
      ?? undefined;
  }

  setHeartbeatChecklist(userId: string, content: string): { user_id: string; content: string; updated_at: string } {
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO heartbeat_checklist (user_id, content, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(user_id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    ).run(userId, content, now);
    return { user_id: userId, content, updated_at: now };
  }

  // ── Decision Journals ─────────────────────────────────────────

  createDecisionJournal(params: {
    id?: string; userId: string; title: string; context?: string; decisionText: string;
    rationale?: string; alternatives?: string[]; tags?: string[]; followUpAt?: string;
  }): { id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } {
    const id = params.id ?? uuid();
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO decision_journals (id, user_id, title, context, decision_text, rationale, alternatives, tags, status, follow_up_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
    ).run(
      id, params.userId, params.title, params.context ?? null, params.decisionText,
      params.rationale ?? null, JSON.stringify(params.alternatives ?? []),
      JSON.stringify(params.tags ?? []), params.followUpAt ?? null, now, now,
    );
    return this.getDecisionJournal(id, params.userId)!;
  }

  listDecisionJournals(userId: string, options?: { status?: string; search?: string }): Array<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string }> {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.search) { conditions.push('(title LIKE ? OR decision_text LIKE ? OR rationale LIKE ?)'); const q = `%${options.search}%`; args.push(q, q, q); }
    const rows = this.db.prepare(`SELECT * FROM decision_journals WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`).all(...args) as any[];
    return rows.map(r => ({
      ...r,
      alternatives: r.alternatives ? JSON.parse(r.alternatives) : [],
      tags: r.tags ? JSON.parse(r.tags) : [],
      outcome_positive: r.outcome_positive,
    }));
  }

  getDecisionJournal(id: string, userId: string): { id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } | undefined {
    const row = this.db.prepare('SELECT * FROM decision_journals WHERE id = ? AND user_id = ?').get(id, userId) as any;
    if (!row) return undefined;
    return { ...row, alternatives: row.alternatives ? JSON.parse(row.alternatives) : [], tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  updateDecisionJournal(id: string, userId: string, fields: {
    title?: string; context?: string | null; decisionText?: string; rationale?: string | null;
    alternatives?: string[]; outcome?: string | null; outcomePositive?: boolean | null;
    tags?: string[]; status?: string; followUpAt?: string | null;
  }): { id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } | undefined {
    const sets: string[] = ['updated_at = ?'];
    const args: (string | null)[] = [new Date().toISOString()];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.context !== undefined) { sets.push('context = ?'); args.push(fields.context); }
    if (fields.decisionText !== undefined) { sets.push('decision_text = ?'); args.push(fields.decisionText); }
    if (fields.rationale !== undefined) { sets.push('rationale = ?'); args.push(fields.rationale); }
    if (fields.alternatives !== undefined) { sets.push('alternatives = ?'); args.push(JSON.stringify(fields.alternatives)); }
    if (fields.outcome !== undefined) { sets.push('outcome = ?'); args.push(fields.outcome); }
    if (fields.outcomePositive !== undefined) { sets.push('outcome_positive = ?'); args.push(fields.outcomePositive ? '1' : '0'); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    if (fields.status !== undefined) { sets.push('status = ?'); args.push(fields.status); }
    if (fields.followUpAt !== undefined) { sets.push('follow_up_at = ?'); args.push(fields.followUpAt); }
    args.push(id, userId);
    this.db.prepare(`UPDATE decision_journals SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getDecisionJournal(id, userId);
  }

  deleteDecisionJournal(id: string, userId: string): void {
    this.db.prepare('DELETE FROM decision_journals WHERE id = ? AND user_id = ?').run(id, userId);
  }

  getDecisionJournalsForFollowUp(userId: string): Array<{ id: string; title: string; follow_up_at: string | null; created_at: string }> {
    const now = new Date().toISOString();
    return this.db.prepare(
      `SELECT id, title, follow_up_at, created_at FROM decision_journals
       WHERE user_id = ? AND status = 'open' AND follow_up_at IS NOT NULL AND follow_up_at <= ?
       ORDER BY follow_up_at ASC`,
    ).all(userId, now) as any[];
  }

  close(): void {
    this.db.close();
  }

  // ── Delegations ──────────────────────────────────────────────

  createDelegation(params: {
    id?: string; userId: string; title: string; description?: string;
    delegatedTo: string; dueAt?: string; source?: string; tags?: string[];
  }): { id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } {
    const id = params.id ?? uuid();
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO delegations (id, user_id, title, description, delegated_to, due_at, last_checked_at, status, follow_up_count, notes, source, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'waiting', 0, NULL, ?, ?, ?, ?)`,
    ).run(id, params.userId, params.title, params.description ?? null, params.delegatedTo,
      params.dueAt ?? null, null, params.source ?? null, JSON.stringify(params.tags ?? []), now, now);
    return this.getDelegation(id, params.userId)!;
  }

  listDelegations(userId: string, options?: { status?: string; search?: string }): Array<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string }> {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.search) { conditions.push('(title LIKE ? OR delegated_to LIKE ? OR description LIKE ?)'); const q = `%${options.search}%`; args.push(q, q, q); }
    const rows = this.db.prepare(`SELECT * FROM delegations WHERE ${conditions.join(' AND ')} ORDER BY due_at ASC NULLS LAST, created_at DESC`).all(...args) as any[];
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  getDelegation(id: string, userId: string): { id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } | undefined {
    const row = this.db.prepare('SELECT * FROM delegations WHERE id = ? AND user_id = ?').get(id, userId) as any;
    if (!row) return undefined;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  updateDelegation(id: string, userId: string, fields: {
    title?: string; description?: string | null; delegatedTo?: string; dueAt?: string | null;
    status?: string; notes?: string | null; tags?: string[];
  }): { id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } | undefined {
    const sets: string[] = ['updated_at = ?'];
    const args: (string | null)[] = [new Date().toISOString()];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.description !== undefined) { sets.push('description = ?'); args.push(fields.description); }
    if (fields.delegatedTo !== undefined) { sets.push('delegated_to = ?'); args.push(fields.delegatedTo); }
    if (fields.dueAt !== undefined) { sets.push('due_at = ?'); args.push(fields.dueAt); }
    if (fields.status !== undefined) { sets.push('status = ?'); args.push(fields.status); }
    if (fields.notes !== undefined) { sets.push('notes = ?'); args.push(fields.notes); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    args.push(id, userId);
    this.db.prepare(`UPDATE delegations SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getDelegation(id, userId);
  }

  deleteDelegation(id: string, userId: string): void {
    this.db.prepare('DELETE FROM delegations WHERE id = ? AND user_id = ?').run(id, userId);
  }

  getDelegationsForFollowUp(userId: string): Array<{ id: string; title: string; delegated_to: string; due_at: string | null; created_at: string }> {
    const now = new Date().toISOString();
    return this.db.prepare(
      `SELECT id, title, delegated_to, due_at, created_at FROM delegations
       WHERE user_id = ? AND status = 'waiting' AND due_at IS NOT NULL AND due_at <= ?
       ORDER BY due_at ASC`,
    ).all(userId, now) as any[];
  }

  // ── Weekly Plans ────────────────────────────────────────────

  createWeeklyPlan(params: {
    userId: string; title: string; weekStart: string; weekEnd: string;
    goals?: string[]; tags?: string[];
  }): { id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO weekly_plans (id, user_id, title, week_start, week_end, status, goals, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)`
    ).run(id, params.userId, params.title, params.weekStart, params.weekEnd,
      params.goals ? JSON.stringify(params.goals) : null,
      params.tags ? JSON.stringify(params.tags) : null,
      now, now);
    return { id, user_id: params.userId, title: params.title, week_start: params.weekStart, week_end: params.weekEnd, status: 'active', goals: params.goals ?? [], reflection: null, rating: null, tags: params.tags ?? [], created_at: now, updated_at: now };
  }

  listWeeklyPlans(userId: string, options?: { status?: string; year?: number }): Array<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string }> {
    const conditions = ['user_id = ?'];
    const args: (string | number)[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.year) { conditions.push("strftime('%Y', week_start) = ?"); args.push(String(options.year)); }
    const rows = this.db.prepare(`SELECT * FROM weekly_plans WHERE ${conditions.join(' AND ')} ORDER BY week_start DESC`).all(...args) as any[];
    return rows.map(r => ({ ...r, goals: r.goals ? JSON.parse(r.goals) : [], tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  getWeeklyPlan(id: string, userId: string): { id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } | undefined {
    const row = this.db.prepare('SELECT * FROM weekly_plans WHERE id = ? AND user_id = ?').get(id, userId) as any;
    if (!row) return undefined;
    return { ...row, goals: row.goals ? JSON.parse(row.goals) : [], tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  updateWeeklyPlan(id: string, userId: string, fields: {
    title?: string; weekStart?: string; weekEnd?: string; status?: string;
    goals?: string[]; reflection?: string | null; rating?: number | null; tags?: string[];
  }): { id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } | undefined {
    const sets: string[] = ['updated_at = ?'];
    const args: (string | number | null)[] = [new Date().toISOString()];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.weekStart !== undefined) { sets.push('week_start = ?'); args.push(fields.weekStart); }
    if (fields.weekEnd !== undefined) { sets.push('week_end = ?'); args.push(fields.weekEnd); }
    if (fields.status !== undefined) { sets.push('status = ?'); args.push(fields.status); }
    if (fields.goals !== undefined) { sets.push('goals = ?'); args.push(JSON.stringify(fields.goals)); }
    if (fields.reflection !== undefined) { sets.push('reflection = ?'); args.push(fields.reflection); }
    if (fields.rating !== undefined) { sets.push('rating = ?'); args.push(fields.rating ?? null); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    args.push(id, userId);
    this.db.prepare(`UPDATE weekly_plans SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getWeeklyPlan(id, userId);
  }

  deleteWeeklyPlan(id: string, userId: string): void {
    this.db.prepare('DELETE FROM weekly_plan_entries WHERE plan_id = ?').run(id);
    this.db.prepare('DELETE FROM weekly_plans WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── Weekly Plan Entries ─────────────────────────────────────

  upsertWeeklyPlanEntry(params: {
    planId: string; userId: string; date: string; completed?: boolean; notes?: string;
  }): { id: string; plan_id: string; user_id: string; date: string; completed: boolean; notes: string | null; created_at: string; updated_at: string } {
    const existing = this.db.prepare('SELECT * FROM weekly_plan_entries WHERE plan_id = ? AND date = ?').get(params.planId, params.date) as any;
    const now = new Date().toISOString();
    if (existing) {
      const sets: string[] = ['updated_at = ?'];
      const args: (string | number)[] = [now];
      if (params.completed !== undefined) { sets.push('completed = ?'); args.push(params.completed ? 1 : 0); }
      if (params.notes !== undefined) { sets.push('notes = ?'); args.push(params.notes ?? null); }
      args.push(existing.id);
      this.db.prepare(`UPDATE weekly_plan_entries SET ${sets.join(', ')} WHERE id = ?`).run(...args);
      return { ...existing, completed: params.completed ?? !!existing.completed, notes: params.notes !== undefined ? (params.notes ?? null) : existing.notes, updated_at: now };
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    this.db.prepare(
      `INSERT INTO weekly_plan_entries (id, plan_id, user_id, date, completed, notes, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, params.planId, params.userId, params.date, params.completed ? 1 : 0, params.notes ?? null, now, now);
    return { id, plan_id: params.planId, user_id: params.userId, date: params.date, completed: !!params.completed, notes: params.notes ?? null, created_at: now, updated_at: now };
  }

  listWeeklyPlanEntries(planId: string): Array<{ id: string; plan_id: string; user_id: string; date: string; completed: boolean; notes: string | null; created_at: string; updated_at: string }> {
    const rows = this.db.prepare('SELECT * FROM weekly_plan_entries WHERE plan_id = ? ORDER BY date ASC').all(planId) as any[];
    return rows.map(r => ({ ...r, completed: !!r.completed }));
  }

  // ── Reading List ────────────────────────────────────────────

  createReadingItem(params: {
    userId: string; title: string; author?: string; url?: string; notes?: string;
    priority?: string; status?: string; rating?: number; tags?: string[]; source?: string;
  }): { id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO reading_list (id, user_id, title, author, url, notes, priority, status, rating, tags, source, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, params.userId, params.title,
      params.author ?? null, params.url ?? null, params.notes ?? null,
      params.priority ?? 'medium', params.status ?? 'unread',
      params.rating ?? null,
      params.tags ? JSON.stringify(params.tags) : null,
      params.source ?? null, now, now);
    return { id, user_id: params.userId, title: params.title, author: params.author ?? null, url: params.url ?? null, notes: params.notes ?? null, priority: params.priority ?? 'medium', status: params.status ?? 'unread', rating: params.rating ?? null, tags: params.tags ?? [], source: params.source ?? null, created_at: now, updated_at: now };
  }

  listReadingItems(userId: string, options?: { status?: string; search?: string }): Array<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string }> {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.search) { conditions.push('(title LIKE ? OR author LIKE ?)'); args.push(`%${options.search}%`, `%${options.search}%`); }
    const rows = this.db.prepare(`SELECT * FROM reading_list WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`).all(...args) as any[];
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  getReadingItem(id: string, userId: string): { id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } | undefined {
    const row = this.db.prepare('SELECT * FROM reading_list WHERE id = ? AND user_id = ?').get(id, userId) as any;
    if (!row) return undefined;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  updateReadingItem(id: string, userId: string, fields: {
    title?: string; author?: string | null; url?: string | null; notes?: string | null;
    priority?: string; status?: string; rating?: number | null; tags?: string[]; source?: string | null;
  }): { id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } | undefined {
    const sets: string[] = ['updated_at = ?'];
    const args: (string | number | null)[] = [new Date().toISOString()];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.author !== undefined) { sets.push('author = ?'); args.push(fields.author); }
    if (fields.url !== undefined) { sets.push('url = ?'); args.push(fields.url); }
    if (fields.notes !== undefined) { sets.push('notes = ?'); args.push(fields.notes); }
    if (fields.priority !== undefined) { sets.push('priority = ?'); args.push(fields.priority); }
    if (fields.status !== undefined) { sets.push('status = ?'); args.push(fields.status); }
    if (fields.rating !== undefined) { sets.push('rating = ?'); args.push(fields.rating ?? null); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    if (fields.source !== undefined) { sets.push('source = ?'); args.push(fields.source); }
    args.push(id, userId);
    this.db.prepare(`UPDATE reading_list SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getReadingItem(id, userId);
  }

  deleteReadingItem(id: string, userId: string): void {
    this.db.prepare('DELETE FROM reading_list WHERE id = ? AND user_id = ?').run(id, userId);
  }

  // ── Changelog ─────────────────────────────────────────────

  createChangelogEntry(params: {
    userId: string; version: string; title: string; titleEn?: string;
    content: string; contentEn?: string; tags?: string[]; releasedAt?: string;
  }): { id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const now = new Date().toISOString();
    this.db.prepare(
      `INSERT INTO changelog (id, user_id, version, title, title_en, content, content_en, tags, released_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(id, params.userId, params.version, params.title,
      params.titleEn ?? null, params.content, params.contentEn ?? null,
      params.tags ? JSON.stringify(params.tags) : null,
      params.releasedAt ?? null, now);
    return { id, user_id: params.userId, version: params.version, title: params.title, title_en: params.titleEn ?? null, content: params.content, content_en: params.contentEn ?? null, tags: params.tags ?? [], released_at: params.releasedAt ?? null, created_at: now };
  }

  listChangelogEntries(userId: string, options?: { year?: number }): Array<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string }> {
    const conditions = ['user_id = ?'];
    const args: (string | number)[] = [userId];
    if (options?.year) { conditions.push("strftime('%Y', released_at) = ?"); args.push(String(options.year)); }
    const rows = this.db.prepare(`SELECT * FROM changelog WHERE ${conditions.join(' AND ')} ORDER BY released_at DESC, version DESC`).all(...args) as any[];
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  getChangelogEntry(id: string, userId: string): { id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } | undefined {
    const row = this.db.prepare('SELECT * FROM changelog WHERE id = ? AND user_id = ?').get(id, userId) as any;
    if (!row) return undefined;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  updateChangelogEntry(id: string, userId: string, fields: {
    version?: string; title?: string; titleEn?: string | null;
    content?: string; contentEn?: string | null; tags?: string[]; releasedAt?: string | null;
  }): { id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } | undefined {
    const sets: string[] = [];
    const args: (string | null)[] = [];
    if (fields.version !== undefined) { sets.push('version = ?'); args.push(fields.version); }
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.titleEn !== undefined) { sets.push('title_en = ?'); args.push(fields.titleEn); }
    if (fields.content !== undefined) { sets.push('content = ?'); args.push(fields.content); }
    if (fields.contentEn !== undefined) { sets.push('content_en = ?'); args.push(fields.contentEn); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    if (fields.releasedAt !== undefined) { sets.push('released_at = ?'); args.push(fields.releasedAt); }
    if (sets.length === 0) return this.getChangelogEntry(id, userId);
    args.push(id, userId);
    this.db.prepare(`UPDATE changelog SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`).run(...args);
    return this.getChangelogEntry(id, userId);
  }

  deleteChangelogEntry(id: string, userId: string): void {
    this.db.prepare('DELETE FROM changelog WHERE id = ? AND user_id = ?').run(id, userId);
  }
}

/**
 * SQLite 的异步适配器，与 MysqlDatabase 统一为 Promise API，供 createDatabase 返回。
 */
export class SqliteDatabaseAdapter {
  constructor(private db: SqliteAppDatabase) {}

  getDialect(): 'sqlite' | 'mysql' {
    return 'sqlite';
  }
  exec(sql: string): Promise<void> {
    return this.db.execAsync(sql);
  }
  run(sql: string, params?: unknown[]): Promise<void> {
    return this.db.run(sql, params ?? []);
  }
  query<T = unknown>(sql: string, params?: unknown[]): Promise<T[]> {
    return this.db.query<T>(sql, params ?? []);
  }
  queryAll<T = unknown>(sql: string, params?: unknown[]): Promise<T[]> {
    return this.db.query<T>(sql, params ?? []);
  }
  queryOne<T = unknown>(sql: string, params?: unknown[]): Promise<T | undefined> {
    return this.db.queryOne<T>(sql, params ?? []);
  }
  queryAudit(params: {
    userId?: string; taskId?: string; type?: string; riskLevel?: string;
    startTime?: number; endTime?: number; limit?: number; offset?: number;
  }): Promise<{ rows: unknown[]; total: number }> {
    const conditions: string[] = [];
    const args: (string | number)[] = [];
    if (params.userId) { conditions.push('user_id = ?'); args.push(params.userId); }
    if (params.taskId) { conditions.push('task_id = ?'); args.push(params.taskId); }
    if (params.type) { conditions.push('type = ?'); args.push(params.type); }
    if (params.riskLevel) { conditions.push('risk_level = ?'); args.push(params.riskLevel); }
    if (params.startTime) { conditions.push('created_at >= ?'); args.push(params.startTime); }
    if (params.endTime) { conditions.push('created_at <= ?'); args.push(params.endTime); }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const limit = params.limit ?? 100;
    const offset = params.offset ?? 0;
    const stmt = this.db.prepare(`SELECT COUNT(*) as cnt FROM audit_log ${where}`);
    const countRow = stmt.get(...args) as { cnt: number } | undefined;
    const rows = this.db
      .prepare(`SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`)
      .all(...args, limit, offset);
    return Promise.resolve({ rows, total: countRow?.cnt ?? 0 });
  }

  ensureUser(userId: string, displayName?: string): Promise<UserRow> {
    return Promise.resolve(this.db.ensureUser(userId, displayName));
  }
  getUser(userId: string): Promise<UserRow | undefined> {
    return Promise.resolve(this.db.getUser(userId));
  }
  getUserIdByEmail(email: string): Promise<string | undefined> {
    return Promise.resolve(this.db.getUserIdByEmail(email));
  }
  getPasswordHashByEmail(email: string): Promise<string | undefined> {
    return Promise.resolve(this.db.getPasswordHashByEmail(email));
  }
  createAuthAccount(email: string, passwordHash: string, userId: string): Promise<void> {
    this.db.createAuthAccount(email, passwordHash, userId);
    return Promise.resolve();
  }
  getEmailByUserId(userId: string): Promise<string | undefined> {
    return Promise.resolve(this.db.getEmailByUserId(userId));
  }
  listAdminUsers(
    options: { limit?: number; offset?: number; search?: string },
  ): Promise<{ users: Array<{ id: string; displayName: string | null; email: string | null; createdAt: string; updatedAt: string; banned: boolean }>; total: number }> {
    return Promise.resolve(this.db.listAdminUsers(options));
  }
  mergeUserDataInto(fromUserId: string, toUserId: string): Promise<void> {
    this.db.mergeUserDataInto(fromUserId, toUserId);
    return Promise.resolve();
  }
  updateUserDisplayName(userId: string, displayName: string): Promise<void> {
    this.db.updateUserDisplayName(userId, displayName);
    return Promise.resolve();
  }
  getConfig(userId: string, key: string): Promise<string | undefined> {
    return Promise.resolve(this.db.getConfig(userId, key));
  }
  getAllConfig(userId: string): Promise<Record<string, string>> {
    return Promise.resolve(this.db.getAllConfig(userId));
  }
  setConfig(userId: string, key: string, value: string): Promise<void> {
    this.db.setConfig(userId, key, value);
    return Promise.resolve();
  }
  deleteConfig(userId: string, key: string): Promise<void> {
    this.db.deleteConfig(userId, key);
    return Promise.resolve();
  }
  getUserIdsWithConfigKey(key: string): Promise<string[]> {
    return Promise.resolve(this.db.getUserIdsWithConfigKey(key));
  }
  createSession(userId: string, title?: string, scene?: string | null): Promise<ChatSessionRow> {
    return Promise.resolve(this.db.createSession(userId, title, scene));
  }
  listSessions(userId: string, limit?: number, scene?: string | null, includeArchived?: boolean): Promise<ChatSessionRow[]> {
    return Promise.resolve(this.db.listSessions(userId, limit, scene, includeArchived));
  }
  getSession(sessionId: string): Promise<ChatSessionRow | undefined> {
    return Promise.resolve(this.db.getSession(sessionId));
  }
  updateSessionTitle(sessionId: string, title: string): Promise<void> {
    this.db.updateSessionTitle(sessionId, title);
    return Promise.resolve();
  }
  updateSessionTags(sessionId: string, tags: string | null): Promise<void> {
    this.db.updateSessionTags(sessionId, tags);
    return Promise.resolve();
  }

  updateSessionPin(sessionId: string, pinned: boolean): Promise<void> {
    this.db.updateSessionPin(sessionId, pinned);
    return Promise.resolve();
  }

  archiveSession(sessionId: string): Promise<void> {
    this.db.archiveSession(sessionId);
    return Promise.resolve();
  }

  updateSessionSummary(sessionId: string, summary: string | null): Promise<void> {
    this.db.updateSessionSummary(sessionId, summary);
    return Promise.resolve();
  }

  forkSession(parentId: string, newId: string, userId: string): Promise<ChatSessionRow> {
    return Promise.resolve(this.db.forkSession(parentId, newId, userId));
  }

  unarchiveSession(sessionId: string): Promise<void> {
    this.db.unarchiveSession(sessionId);
    return Promise.resolve();
  }

  listArchivedSessions(userId: string, limit = 50): Promise<ChatSessionRow[]> {
    return Promise.resolve(this.db.listArchivedSessions(userId, limit));
  }

  deleteSession(sessionId: string): Promise<void> {
    this.db.deleteSession(sessionId);
    return Promise.resolve();
  }
  touchSession(sessionId: string): Promise<void> {
    this.db.touchSession(sessionId);
    return Promise.resolve();
  }
  addMessage(
    sessionId: string,
    role: string,
    content: string,
    toolCallsJson?: string,
    imagesJson?: string,
    attachedFilesJson?: string,
  ): Promise<ChatMessageRow> {
    return Promise.resolve(
      this.db.addMessage(sessionId, role, content, toolCallsJson, imagesJson, attachedFilesJson),
    );
  }
  async upsertRunMessage(
    sessionId: string,
    messageId: string,
    role: 'user' | 'assistant',
    content: string,
    toolCallsJson?: string,
    imagesJson?: string,
    attachedFilesJson?: string,
  ): Promise<ChatMessageRow> {
    return this.db.upsertRunMessage(sessionId, messageId, role, content, toolCallsJson, imagesJson, attachedFilesJson);
  }
  getMessages(sessionId: string, limit?: number): Promise<ChatMessageRow[]> {
    return Promise.resolve(this.db.getMessages(sessionId, limit));
  }
  getBookmarkedMessages(userId: string, limit?: number): Promise<ChatMessageRow[]> {
    return Promise.resolve(this.db.getBookmarkedMessages(userId, limit));
  }
  searchMessages(userId: string, q: string, limit?: number): Promise<Array<ChatMessageRow & { session_title: string | null }>> {
    return Promise.resolve(this.db.searchMessages(userId, q, limit));
  }
  branchSession(fromMessageId: string, userId: string): Promise<{ id: string; title: string | null; created_at: string } | null> {
    return Promise.resolve(this.db.branchSession(fromMessageId, userId));
  }
  deleteMessage(messageId: string): Promise<void> {
    this.db.deleteMessage(messageId);
    return Promise.resolve();
  }
  updateMessageReactions(messageId: string, reactions: string): Promise<void> {
    this.db.updateMessageReactions(messageId, reactions);
    return Promise.resolve();
  }
  updateMessage(messageId: string, content: string): Promise<void> {
    this.db.updateMessage(messageId, content);
    return Promise.resolve();
  }
  updateMessageBookmark(messageId: string, bookmarked: boolean): Promise<void> {
    this.db.updateMessageBookmark(messageId, bookmarked);
    return Promise.resolve();
  }
  getRecentMessages(sessionId: string, limit?: number): Promise<ChatMessageRow[]> {
    return Promise.resolve(this.db.getRecentMessages(sessionId, limit));
  }
  insertTask(task: Parameters<SqliteAppDatabase['insertTask']>[0]): Promise<void> {
    this.db.insertTask(task);
    return Promise.resolve();
  }
  updateTask(task: Parameters<SqliteAppDatabase['updateTask']>[0]): Promise<void> {
    this.db.updateTask(task);
    return Promise.resolve();
  }
  updateTaskExecution(taskId: string, execution: Parameters<SqliteAppDatabase['updateTaskExecution']>[1]): Promise<void> {
    this.db.updateTaskExecution(taskId, execution);
    return Promise.resolve();
  }
  listTasksByUser(
    userId: string,
    limit?: number,
  ): Promise<{ id: string; status: string; title: string; updated_at: number; started_at: number | null; completed_at: number | null; duration_ms: number | null; actual_cost: number }[]> {
    return Promise.resolve(this.db.listTasksByUser(userId, limit));
  }
  getAllTasks(): Promise<
    {
      id: string;
      user_id: string;
      domain: string;
      title: string;
      description: string | null;
      status: string;
      steps_json: string | null;
      result_json: string | null;
      metadata_json: string | null;
      created_at: number;
      updated_at: number;
      started_at: number | null;
      completed_at: number | null;
      duration_ms: number | null;
      actual_cost: number;
      tool_executions: string | null;
    }[]
  > {
    return Promise.resolve(this.db.getAllTasks());
  }
  insertAudit(entry: Parameters<SqliteAppDatabase['insertAudit']>[0]): Promise<void> {
    this.db.insertAudit(entry);
    return Promise.resolve();
  }
  getAuditByUser(userId: string, limit?: number): Promise<unknown[]> {
    return Promise.resolve(this.db.getAuditByUser(userId, limit));
  }
  insertScheduledJob(job: Parameters<SqliteAppDatabase['insertScheduledJob']>[0]): Promise<void> {
    this.db.insertScheduledJob(job);
    return Promise.resolve();
  }
  updateScheduledJobRunAt(id: string, runAt: number): Promise<void> {
    this.db.updateScheduledJobRunAt(id, runAt);
    return Promise.resolve();
  }
  deleteScheduledJob(id: string): Promise<void> {
    this.db.deleteScheduledJob(id);
    return Promise.resolve();
  }
  getAllScheduledJobs(): Promise<
    { id: string; user_id: string; name: string | null; intent: string; run_at: number; cron: string | null; enabled: number; next_run: number | null; created_at: number; session_id: string | null; scope_json: string | null }[]
  > {
    return Promise.resolve(this.db.getAllScheduledJobs());
  }
  updateScheduledJob(id: string, fields: { name?: string; intent?: string; cron?: string | null; enabled?: boolean; next_run?: number | null }): Promise<void> {
    this.db.updateScheduledJob(id, fields);
    return Promise.resolve();
  }
  listScheduledJobsByUser(userId: string): Promise<
    { id: string; user_id: string; name: string | null; intent: string; run_at: number; cron: string | null; enabled: number; next_run: number | null; created_at: number }[]
  > {
    return Promise.resolve(this.db.listScheduledJobsByUser(userId));
  }
  hasHandledEvent(userId: string, fingerprint: string): Promise<boolean> {
    return Promise.resolve(this.db.hasHandledEvent(userId, fingerprint));
  }
  insertHandledEvent(userId: string, fingerprint: string): Promise<void> {
    this.db.insertHandledEvent(userId, fingerprint);
    return Promise.resolve();
  }
  pruneHandledEvents(): Promise<void> {
    this.db.pruneHandledEvents();
    return Promise.resolve();
  }
  appBackendKvGet(userId: string, appId: string, key: string): Promise<string | undefined> {
    return Promise.resolve(this.db.appBackendKvGet(userId, appId, key));
  }
  appBackendKvSet(userId: string, appId: string, key: string, value: string): Promise<void> {
    this.db.appBackendKvSet(userId, appId, key, value);
    return Promise.resolve();
  }
  appBackendKvDelete(userId: string, appId: string, key: string): Promise<void> {
    this.db.appBackendKvDelete(userId, appId, key);
    return Promise.resolve();
  }
  appBackendKvList(userId: string, appId: string, prefix?: string): Promise<string[]> {
    return Promise.resolve(this.db.appBackendKvList(userId, appId, prefix));
  }
  createAppPublicReadToken(userId: string, appId: string): Promise<string> {
    return Promise.resolve(this.db.createAppPublicReadToken(userId, appId));
  }
  resolveAppPublicReadToken(token: string, appId: string): Promise<string | null> {
    return Promise.resolve(this.db.resolveAppPublicReadToken(token, appId));
  }
  revokeAppPublicReadToken(userId: string, appId: string, token?: string): Promise<number> {
    return Promise.resolve(this.db.revokeAppPublicReadToken(userId, appId, token));
  }
  appBackendQueuePush(userId: string, appId: string, queueName: string, payload: string): Promise<void> {
    this.db.appBackendQueuePush(userId, appId, queueName, payload);
    return Promise.resolve();
  }
  appBackendQueuePop(userId: string, appId: string, queueName: string): Promise<string | null> {
    return Promise.resolve(this.db.appBackendQueuePop(userId, appId, queueName));
  }
  appBackendQueueLen(userId: string, appId: string, queueName: string): Promise<number> {
    return Promise.resolve(this.db.appBackendQueueLen(userId, appId, queueName));
  }
  insertEmails(
    userId: string,
    emails: { uid: number; messageId?: string; from: string; to?: string; subject: string; date?: string; text?: string; unseen?: boolean }[],
  ): Promise<void> {
    this.db.insertEmails(userId, emails);
    return Promise.resolve();
  }
  getEmailsByUser(
    userId: string,
    limit?: number,
  ): Promise<
    { uid: number; messageId?: string; from: string; to?: string; subject: string; date?: string; text?: string; unseen: boolean }[]
  > {
    return Promise.resolve(this.db.getEmailsByUser(userId, limit));
  }
  getEmailByUid(
    userId: string,
    uid: number,
  ): Promise<{ uid: number; from: string; to?: string; subject: string; date?: string; text?: string; unseen: boolean } | null> {
    return Promise.resolve(this.db.getEmailByUid(userId, uid));
  }
  insertWhatsAppMessage(
    userId: string,
    msg: { id: string; messageId?: string; fromJid: string; toJid?: string; text?: string; timestamp?: number; isGroup?: boolean },
  ): Promise<void> {
    this.db.insertWhatsAppMessage(userId, msg);
    return Promise.resolve();
  }
  getWhatsAppMessagesByUser(
    userId: string,
    limit?: number,
  ): Promise<
    { id: string; messageId?: string; fromJid: string; toJid?: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }[]
  > {
    return Promise.resolve(this.db.getWhatsAppMessagesByUser(userId, limit));
  }
  insertChannelMessage(
    userId: string,
    msg: { id: string; channel: string; channelMessageId?: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup?: boolean },
  ): Promise<void> {
    this.db.insertChannelMessage(userId, msg);
    return Promise.resolve();
  }
  getChannelMessagesByUser(
    userId: string,
    channel: string,
    limit?: number,
  ): Promise<
    { id: string; channelMessageId?: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }[]
  > {
    return Promise.resolve(this.db.getChannelMessagesByUser(userId, channel, limit));
  }
  listBoardItems(
    userId: string,
  ): Promise<
    { id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }[]
  > {
    return Promise.resolve(this.db.listBoardItems(userId));
  }
  getBoardItem(
    id: string,
  ): Promise<
    | { id: string; user_id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }
    | undefined
  > {
    return Promise.resolve(this.db.getBoardItem(id));
  }
  insertBoardItem(item: {
    id: string;
    user_id: string;
    title: string;
    description?: string;
    status: string;
    priority: string;
    sort_order?: number;
    source_id?: string;
  }): Promise<void> {
    this.db.insertBoardItem(item);
    return Promise.resolve();
  }
  getBoardItemBySourceId(userId: string, sourceId: string): Promise<{ id: string } | undefined> {
    return Promise.resolve(this.db.getBoardItemBySourceId(userId, sourceId));
  }
  updateBoardItem(
    id: string,
    fields: { title?: string; description?: string; status?: string; priority?: string; sort_order?: number },
  ): Promise<void> {
    this.db.updateBoardItem(id, fields);
    return Promise.resolve();
  }
  deleteBoardItem(id: string): Promise<void> {
    this.db.deleteBoardItem(id);
    return Promise.resolve();
  }
  insertPromptTemplate(template: {
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  }): Promise<void> {
    this.db.insertPromptTemplate(template);
    return Promise.resolve();
  }
  listPromptTemplatesByUser(userId: string): Promise<{
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  }[]> {
    return Promise.resolve(this.db.listPromptTemplatesByUser(userId));
  }
  getPromptTemplate(id: string, userId: string): Promise<{
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  } | undefined> {
    return Promise.resolve(this.db.getPromptTemplate(id, userId));
  }
  updatePromptTemplate(id: string, userId: string, fields: {
    name?: string; content?: string; category?: string | null; description?: string | null; variables?: string | null;
  }): Promise<void> {
    this.db.updatePromptTemplate(id, userId, fields);
    return Promise.resolve();
  }
  deletePromptTemplate(id: string, userId: string): Promise<void> {
    this.db.deletePromptTemplate(id, userId);
    return Promise.resolve();
  }
  upsertSystemPrompt(prompt: {
    id: string; mode: string; content: string; enabled: boolean; created_by: string | null; created_at: number; updated_at: number;
  }): Promise<void> {
    this.db.upsertSystemPrompt(prompt);
    return Promise.resolve();
  }
  listSystemPrompts(): Promise<{
    id: string; mode: string; content: string; enabled: number; created_by: string | null; created_at: number; updated_at: number;
  }[]> {
    return Promise.resolve(this.db.listSystemPrompts());
  }
  getSystemPromptByMode(mode: string): Promise<{
    id: string; mode: string; content: string; enabled: number; created_by: string | null; created_at: number; updated_at: number;
  } | undefined> {
    return Promise.resolve(this.db.getSystemPromptByMode(mode));
  }
  deleteSystemPrompt(id: string): Promise<void> {
    this.db.deleteSystemPrompt(id);
    return Promise.resolve();
  }
  createNotification(params: {
    id?: string;
    userId: string;
    type?: string;
    title: string;
    body?: string | null;
    link?: string | null;
    expiresAt?: number | null;
  }): Promise<NotificationRow> {
    return Promise.resolve(this.db.createNotification(params));
  }
  getNotifications(userId: string, options?: { limit?: number; includeRead?: boolean }): Promise<NotificationRow[]> {
    return Promise.resolve(this.db.getNotifications(userId, options));
  }
  getUnreadNotificationCount(userId: string): Promise<number> {
    return Promise.resolve(this.db.getUnreadNotificationCount(userId));
  }
  markNotificationRead(id: string, userId: string): Promise<void> {
    this.db.markNotificationRead(id, userId);
    return Promise.resolve();
  }
  markAllNotificationsRead(userId: string): Promise<void> {
    this.db.markAllNotificationsRead(userId);
    return Promise.resolve();
  }
  deleteNotification(id: string, userId: string): Promise<void> {
    this.db.deleteNotification(id, userId);
    return Promise.resolve();
  }
  createCalendarEvent(params: {
    id?: string; userId: string; title: string; description?: string | null;
    startTime: number; endTime?: number | null; allDay?: boolean; color?: string;
  }): Promise<CalendarEventRow> {
    return Promise.resolve(this.db.createCalendarEvent(params));
  }
  listCalendarEvents(userId: string, options?: { year?: number; month?: number; startTime?: number; endTime?: number }): Promise<CalendarEventRow[]> {
    return Promise.resolve(this.db.listCalendarEvents(userId, options));
  }
  getCalendarEvent(id: string, userId: string): Promise<CalendarEventRow | undefined> {
    return Promise.resolve(this.db.getCalendarEvent(id, userId));
  }
  updateCalendarEvent(id: string, userId: string, fields: {
    title?: string; description?: string | null; startTime?: number; endTime?: number | null; allDay?: boolean; color?: string;
  }): Promise<CalendarEventRow | undefined> {
    return Promise.resolve(this.db.updateCalendarEvent(id, userId, fields));
  }
  deleteCalendarEvent(id: string, userId: string): Promise<void> {
    this.db.deleteCalendarEvent(id, userId);
    return Promise.resolve();
  }
  createQuickNote(params: {
    id?: string; userId: string; title?: string; content?: string; color?: string; pinned?: boolean;
  }): Promise<{ id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.createQuickNote(params));
  }
  listQuickNotes(userId: string): Promise<{ id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string }[]> {
    return Promise.resolve(this.db.listQuickNotes(userId));
  }
  updateQuickNote(id: string, userId: string, fields: {
    title?: string; content?: string; color?: string; pinned?: boolean;
  }): Promise<{ id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.updateQuickNote(id, userId, fields));
  }
  deleteQuickNote(id: string, userId: string): Promise<void> {
    this.db.deleteQuickNote(id, userId);
    return Promise.resolve();
  }
  createBookmark(params: {
    id?: string; userId: string; title: string; url: string; description?: string; folder?: string; tags?: string[]; favicon?: string;
  }): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.createBookmark(params));
  }
  listBookmarks(userId: string, options?: { folder?: string; search?: string }): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string }[]> {
    return Promise.resolve(this.db.listBookmarks(userId, options));
  }
  getBookmark(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.getBookmark(id, userId));
  }
  updateBookmark(id: string, userId: string, fields: {
    title?: string; url?: string; description?: string | null; folder?: string; tags?: string[]; favicon?: string | null;
  }): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.updateBookmark(id, userId, fields));
  }
  deleteBookmark(id: string, userId: string): Promise<void> {
    this.db.deleteBookmark(id, userId);
    return Promise.resolve();
  }
  createHeartbeatFinding(params: {
    id?: string; userId: string; runAt: string; findings: string; summary?: string;
  }): Promise<{ id: string; user_id: string; run_at: string; findings: string; summary: string | null; notification_sent: number; created_at: string }> {
    return Promise.resolve(this.db.createHeartbeatFinding(params));
  }
  listHeartbeatFindings(userId: string, limit?: number): Promise<{ id: string; user_id: string; run_at: string; findings: string; summary: string | null; notification_sent: number; created_at: string }[]> {
    return Promise.resolve(this.db.listHeartbeatFindings(userId, limit));
  }
  markHeartbeatFindingNotified(id: string): Promise<void> {
    this.db.markHeartbeatFindingNotified(id);
    return Promise.resolve();
  }
  getHeartbeatChecklist(userId: string): Promise<{ user_id: string; content: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.getHeartbeatChecklist(userId));
  }
  setHeartbeatChecklist(userId: string, content: string): Promise<{ user_id: string; content: string; updated_at: string }> {
    return Promise.resolve(this.db.setHeartbeatChecklist(userId, content));
  }
  createDecisionJournal(params: {
    id?: string; userId: string; title: string; context?: string; decisionText: string;
    rationale?: string; alternatives?: string[]; tags?: string[]; followUpAt?: string;
  }): Promise<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.createDecisionJournal(params));
  }
  listDecisionJournals(userId: string, options?: { status?: string; search?: string }): Promise<Array<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string }>> {
    return Promise.resolve(this.db.listDecisionJournals(userId, options));
  }
  getDecisionJournal(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.getDecisionJournal(id, userId));
  }
  updateDecisionJournal(id: string, userId: string, fields: {
    title?: string; context?: string | null; decisionText?: string; rationale?: string | null;
    alternatives?: string[]; outcome?: string | null; outcomePositive?: boolean | null;
    tags?: string[]; status?: string; followUpAt?: string | null;
  }): Promise<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.updateDecisionJournal(id, userId, fields));
  }
  deleteDecisionJournal(id: string, userId: string): Promise<void> {
    this.db.deleteDecisionJournal(id, userId);
    return Promise.resolve();
  }
  getDecisionJournalsForFollowUp(userId: string): Promise<Array<{ id: string; title: string; follow_up_at: string | null; created_at: string }>> {
    return Promise.resolve(this.db.getDecisionJournalsForFollowUp(userId));
  }
  createDelegation(params: {
    id?: string; userId: string; title: string; description?: string;
    delegatedTo: string; dueAt?: string; source?: string; tags?: string[];
  }): Promise<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.createDelegation(params));
  }
  listDelegations(userId: string, options?: { status?: string; search?: string }): Promise<Array<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string }>> {
    return Promise.resolve(this.db.listDelegations(userId, options));
  }
  getDelegation(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.getDelegation(id, userId));
  }
  updateDelegation(id: string, userId: string, fields: {
    title?: string; description?: string | null; delegatedTo?: string; dueAt?: string | null;
    status?: string; notes?: string | null; tags?: string[];
  }): Promise<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.updateDelegation(id, userId, fields));
  }
  deleteDelegation(id: string, userId: string): Promise<void> {
    this.db.deleteDelegation(id, userId);
    return Promise.resolve();
  }
  getDelegationsForFollowUp(userId: string): Promise<Array<{ id: string; title: string; delegated_to: string; due_at: string | null; created_at: string }>> {
    return Promise.resolve(this.db.getDelegationsForFollowUp(userId));
  }
  createWeeklyPlan(params: { userId: string; title: string; weekStart: string; weekEnd: string; goals?: string[]; tags?: string[] }): Promise<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.createWeeklyPlan(params));
  }
  listWeeklyPlans(userId: string, options?: { status?: string; year?: number }): Promise<Array<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string }>> {
    return Promise.resolve(this.db.listWeeklyPlans(userId, options));
  }
  getWeeklyPlan(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.getWeeklyPlan(id, userId));
  }
  updateWeeklyPlan(id: string, userId: string, fields: { title?: string; weekStart?: string; weekEnd?: string; status?: string; goals?: string[]; reflection?: string | null; rating?: number | null; tags?: string[] }): Promise<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.updateWeeklyPlan(id, userId, fields));
  }
  deleteWeeklyPlan(id: string, userId: string): Promise<void> {
    this.db.deleteWeeklyPlan(id, userId);
    return Promise.resolve();
  }
  upsertWeeklyPlanEntry(params: { planId: string; userId: string; date: string; completed?: boolean; notes?: string }): Promise<{ id: string; plan_id: string; user_id: string; date: string; completed: boolean; notes: string | null; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.upsertWeeklyPlanEntry(params));
  }
  listWeeklyPlanEntries(planId: string): Promise<Array<{ id: string; plan_id: string; user_id: string; date: string; completed: boolean; notes: string | null; created_at: string; updated_at: string }>> {
    return Promise.resolve(this.db.listWeeklyPlanEntries(planId));
  }
  createReadingItem(params: { userId: string; title: string; author?: string; url?: string; notes?: string; priority?: string; status?: string; rating?: number; tags?: string[]; source?: string }): Promise<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string }> {
    return Promise.resolve(this.db.createReadingItem(params));
  }
  listReadingItems(userId: string, options?: { status?: string; search?: string }): Promise<Array<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string }>> {
    return Promise.resolve(this.db.listReadingItems(userId, options));
  }
  getReadingItem(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.getReadingItem(id, userId));
  }
  updateReadingItem(id: string, userId: string, fields: { title?: string; author?: string | null; url?: string | null; notes?: string | null; priority?: string; status?: string; rating?: number | null; tags?: string[]; source?: string | null }): Promise<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } | undefined> {
    return Promise.resolve(this.db.updateReadingItem(id, userId, fields));
  }
  deleteReadingItem(id: string, userId: string): Promise<void> {
    this.db.deleteReadingItem(id, userId);
    return Promise.resolve();
  }
  createChangelogEntry(params: { userId: string; version: string; title: string; titleEn?: string; content: string; contentEn?: string; tags?: string[]; releasedAt?: string }): Promise<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string }> {
    return Promise.resolve(this.db.createChangelogEntry(params));
  }
  listChangelogEntries(userId: string, options?: { year?: number }): Promise<Array<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string }>> {
    return Promise.resolve(this.db.listChangelogEntries(userId, options));
  }
  getChangelogEntry(id: string, userId: string): Promise<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } | undefined> {
    return Promise.resolve(this.db.getChangelogEntry(id, userId));
  }
  updateChangelogEntry(id: string, userId: string, fields: { version?: string; title?: string; titleEn?: string | null; content?: string; contentEn?: string | null; tags?: string[]; releasedAt?: string | null }): Promise<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } | undefined> {
    return Promise.resolve(this.db.updateChangelogEntry(id, userId, fields));
  }
  deleteChangelogEntry(id: string, userId: string): Promise<void> {
    this.db.deleteChangelogEntry(id, userId);
    return Promise.resolve();
  }
  close(): void {
    this.db.close();
  }
}

/** 统一异步数据库类型（SQLite 适配器或 MySQL），所有方法返回 Promise，调用方需 await */
export type AsyncDatabase = SqliteDatabaseAdapter | import('./database-mysql.js').MysqlDatabase;

/** 向后兼容：外部使用 AppDatabase 表示异步数据库接口 */
export type AppDatabase = AsyncDatabase;

export interface CreateDatabaseOptions {
  /** 数据库类型：不传时从环境变量 DATABASE_TYPE 读取，默认 sqlite */
  type?: 'sqlite' | 'mysql';
  /** MySQL 专用：跳过 initSchema，由迁移负责建表（避免重复建表冲突） */
  skipInit?: boolean;
}

/**
 * 创建数据库实例。根据 options.type 或 DATABASE_TYPE 环境变量选择 SQLite 或 MySQL。
 * 返回统一异步 API，调用方需 await 所有数据库方法。
 */
export async function createDatabase(
  basePath: string,
  options?: CreateDatabaseOptions
): Promise<AsyncDatabase> {
  const type = (options?.type ?? process.env.DATABASE_TYPE ?? 'sqlite').toLowerCase().trim();
  if (type === 'mysql') {
    const { MysqlDatabase } = await import('./database-mysql.js');
    const db = new MysqlDatabase(basePath, { skipInit: options?.skipInit ?? false });
    await db.init();
    return db;
  }
  return new SqliteDatabaseAdapter(new SqliteAppDatabase(basePath));
}
