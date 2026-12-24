/**
 * MySQL 数据库实现（开发中）：用户、配置、聊天、任务、审计等。
 * 使用 mysql2/promise（异步 API），完整接入需将 database.ts、routes、orchestrator 等改为 async。
 *
 * 环境变量：MYSQL_HOST、MYSQL_PORT、MYSQL_USER、MYSQL_PASSWORD、MYSQL_DATABASE
 *
 * @internal 当前未接入主流程，createDatabase 在 DATABASE_TYPE=mysql 时会抛错。
 */
import mysql from 'mysql2/promise';
import { v4 as uuid } from 'uuid';
import { createHash, randomBytes } from 'node:crypto';

// 本地类型与常量（与 database.ts 对齐，完整接入时统一）
interface UserRow { id: string; display_name: string | null; created_at: string; updated_at: string; }
interface ChatSessionRow { id: string; user_id: string; title: string | null; created_at: string; updated_at: string; scene?: string | null; tags?: string | null; is_pinned?: number; is_archived?: number; summary?: string | null; parent_session_id?: string | null; first_user_message?: string | null; }
interface ChatMessageRow { id: string; session_id: string; role: string; content: string; tool_calls_json: string | null; images_json: string | null; attached_files_json: string | null; reactions: string | null; bookmarked: number | null; created_at: string; }
interface NotificationRow { id: string; user_id: string; type: string; title: string; body: string | null; link: string | null; read: number; created_at: number; expires_at: number | null; }
interface QuickNoteRow { id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string; }
interface WeeklyPlanEntryRow { id: string; plan_id: string; user_id: string; date: string; completed: number; notes: string | null; created_at: string; updated_at: string; }
const HANDLED_EVENTS_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

type Pool = mysql.Pool;

function getPool(): Pool {
  const host = process.env.MYSQL_HOST ?? 'localhost';
  const port = parseInt(process.env.MYSQL_PORT ?? '3306', 10);
  const user = process.env.MYSQL_USER ?? 'root';
  const password = process.env.MYSQL_PASSWORD ?? '';
  const database = process.env.MYSQL_DATABASE ?? 'x_computer';
  return mysql.createPool({
    host,
    port,
    user,
    password,
    database,
    dateStrings: true,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    multipleStatements: true, // 迁移脚本可能包含多条 SQL
  });
}

export class MysqlDatabase {
  private pool: Pool;
  private readonly initPromise: Promise<void>;
  private readonly skipInit: boolean;

  constructor(_basePath: string, options?: { skipInit?: boolean }) {
    this.pool = getPool();
    this.skipInit = options?.skipInit ?? false;
    this.initPromise = this.skipInit ? Promise.resolve() : this.initSchema();
  }

  /** 初始化 schema，createDatabase 会 await 此方法 */
  async init(): Promise<void> {
    await this.initPromise;
  }

  private async initSchema(): Promise<void> {
    await this._run(`CREATE TABLE IF NOT EXISTS users (
      id VARCHAR(36) PRIMARY KEY,
      display_name VARCHAR(255),
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);
    await this._run(`CREATE TABLE IF NOT EXISTS user_config (
      user_id VARCHAR(36) NOT NULL,
      \`key\` VARCHAR(255) NOT NULL,
      value LONGTEXT NOT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, \`key\`)
    )`, [], true);
    await this._run(`CREATE TABLE IF NOT EXISTS chat_sessions (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      title VARCHAR(512),
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      scene VARCHAR(64),
      tags TEXT,
      is_pinned TINYINT(1) NOT NULL DEFAULT 0,
      is_archived TINYINT(1) NOT NULL DEFAULT 0
    )`, [], true);
    await this.ensureIndex('chat_sessions', 'idx_chat_sessions_user', 'CREATE INDEX idx_chat_sessions_user ON chat_sessions(user_id)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS chat_messages (
      id VARCHAR(36) PRIMARY KEY,
      session_id VARCHAR(36) NOT NULL,
      role VARCHAR(64) NOT NULL,
      content LONGTEXT NOT NULL,
      tool_calls_json LONGTEXT,
      images_json LONGTEXT,
      attached_files_json LONGTEXT,
      reactions TEXT,
      bookmarked TINYINT(1) DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex(
      'chat_messages',
      'idx_chat_messages_session',
      'CREATE INDEX idx_chat_messages_session ON chat_messages(session_id)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS tasks (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      domain VARCHAR(64) NOT NULL,
      title VARCHAR(512) NOT NULL,
      description TEXT,
      status VARCHAR(64) NOT NULL,
      steps_json LONGTEXT,
      result_json LONGTEXT,
      metadata_json LONGTEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`, [], true);
    await this.ensureIndex('tasks', 'idx_tasks_user', 'CREATE INDEX idx_tasks_user ON tasks(user_id)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS audit_log (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36),
      task_id VARCHAR(36) NOT NULL,
      step_id VARCHAR(36),
      type VARCHAR(64) NOT NULL,
      intent VARCHAR(512),
      action VARCHAR(512),
      result TEXT,
      risk_level VARCHAR(64),
      metadata_json LONGTEXT,
      created_at BIGINT NOT NULL
    )`, [], true);
    await this.ensureIndex('audit_log', 'idx_audit_user', 'CREATE INDEX idx_audit_user ON audit_log(user_id)', true);
    await this.ensureIndex('audit_log', 'idx_audit_task', 'CREATE INDEX idx_audit_task ON audit_log(task_id)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS scheduled_jobs (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      name VARCHAR(255),
      intent VARCHAR(512) NOT NULL,
      run_at BIGINT NOT NULL,
      cron VARCHAR(255),
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      next_run BIGINT,
      created_at BIGINT NOT NULL,
      session_id VARCHAR(36),
      scope_json TEXT
    )`, [], true);
    await this.ensureIndex(
      'scheduled_jobs',
      'idx_scheduled_jobs_user',
      'CREATE INDEX idx_scheduled_jobs_user ON scheduled_jobs(user_id)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS app_backend_kv (
      user_id VARCHAR(36) NOT NULL,
      app_id VARCHAR(64) NOT NULL,
      \`key\` VARCHAR(255) NOT NULL,
      value LONGTEXT NOT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, app_id, \`key\`)
    )`, [], true);
    await this.ensureIndex(
      'app_backend_kv',
      'idx_app_backend_kv_user_app',
      'CREATE INDEX idx_app_backend_kv_user_app ON app_backend_kv(user_id, app_id)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS app_backend_queue (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      app_id VARCHAR(64) NOT NULL,
      queue_name VARCHAR(64) NOT NULL,
      payload LONGTEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex(
      'app_backend_queue',
      'idx_app_backend_queue_user_app',
      'CREATE INDEX idx_app_backend_queue_user_app ON app_backend_queue(user_id, app_id, queue_name)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS app_public_read_tokens (
      token VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      app_id VARCHAR(64) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex(
      'app_public_read_tokens',
      'idx_app_public_read_tokens_user_app',
      'CREATE INDEX idx_app_public_read_tokens_user_app ON app_public_read_tokens(user_id, app_id)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS auth_accounts (
      email VARCHAR(255) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      user_id VARCHAR(36) NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (email)
    )`, [], true);
    await this.ensureIndex(
      'auth_accounts',
      'idx_auth_accounts_user',
      'CREATE INDEX idx_auth_accounts_user ON auth_accounts(user_id)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS emails (
      user_id VARCHAR(36) NOT NULL,
      uid INT NOT NULL,
      message_id VARCHAR(255),
      from_addr VARCHAR(512) NOT NULL,
      to_addr VARCHAR(512),
      subject TEXT NOT NULL,
      date VARCHAR(128),
      text LONGTEXT,
      unseen INT NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, uid)
    )`, [], true);
    await this.ensureIndex('emails', 'idx_emails_user_date', 'CREATE INDEX idx_emails_user_date ON emails(user_id, date)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS handled_events (
      user_id VARCHAR(36) NOT NULL,
      fingerprint VARCHAR(191) NOT NULL,
      completed_at BIGINT NOT NULL,
      PRIMARY KEY (user_id, fingerprint)
    )`, [], true);
    await this.ensureIndex(
      'handled_events',
      'idx_handled_events_completed',
      'CREATE INDEX idx_handled_events_completed ON handled_events(completed_at)',
      true,
    );

    await this._run(`CREATE TABLE IF NOT EXISTS x_board_items (
      id VARCHAR(36) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      title VARCHAR(500) NOT NULL,
      description TEXT,
      status VARCHAR(32) NOT NULL DEFAULT 'todo',
      priority VARCHAR(16) NOT NULL DEFAULT 'medium',
      sort_order INT NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('x_board_items', 'idx_x_board_items_user', 'CREATE INDEX idx_x_board_items_user ON x_board_items(user_id)', true);
    await this.ensureIndex('x_board_items', 'idx_x_board_items_status', 'CREATE INDEX idx_x_board_items_status ON x_board_items(user_id, status)', true);
    await this.ensureColumn('x_board_items', 'source_id', 'ALTER TABLE x_board_items ADD COLUMN source_id VARCHAR(64)', true);

    await this.ensureColumn('chat_sessions', 'scene', 'ALTER TABLE chat_sessions ADD COLUMN scene VARCHAR(64)', true);
    await this.ensureColumn('chat_sessions', 'tags', 'ALTER TABLE chat_sessions ADD COLUMN tags TEXT', true);
    await this.ensureColumn('chat_sessions', 'is_pinned', 'ALTER TABLE chat_sessions ADD COLUMN is_pinned TINYINT(1) NOT NULL DEFAULT 0', true);
    await this.ensureColumn('chat_sessions', 'is_archived', 'ALTER TABLE chat_sessions ADD COLUMN is_archived TINYINT(1) NOT NULL DEFAULT 0', true);
    await this.ensureColumn('chat_sessions', 'summary', 'ALTER TABLE chat_sessions ADD COLUMN summary TEXT', true);
    await this.ensureColumn('chat_sessions', 'parent_session_id', 'ALTER TABLE chat_sessions ADD COLUMN parent_session_id VARCHAR(36)', true);
    await this.ensureColumn('scheduled_jobs', 'session_id', 'ALTER TABLE scheduled_jobs ADD COLUMN session_id VARCHAR(36)', true);
    await this.ensureColumn('scheduled_jobs', 'scope_json', 'ALTER TABLE scheduled_jobs ADD COLUMN scope_json TEXT', true);
    await this.ensureColumn('chat_messages', 'images_json', 'ALTER TABLE chat_messages ADD COLUMN images_json LONGTEXT', true);
    await this.ensureColumn(
      'chat_messages',
      'attached_files_json',
      'ALTER TABLE chat_messages ADD COLUMN attached_files_json LONGTEXT',
      true,
    );
    await this.ensureColumn('chat_messages', 'reactions', 'ALTER TABLE chat_messages ADD COLUMN reactions TEXT', true);
    await this.ensureColumn('chat_messages', 'bookmarked', 'ALTER TABLE chat_messages ADD COLUMN bookmarked TINYINT(1) DEFAULT 0', true);

    await this._run(`CREATE TABLE IF NOT EXISTS servers (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      name VARCHAR(255) NOT NULL,
      host VARCHAR(255) NOT NULL,
      port INT NOT NULL DEFAULT 22,
      username VARCHAR(255) NOT NULL,
      auth_type VARCHAR(32) NOT NULL,
      password VARCHAR(512),
      private_key TEXT,
      passphrase VARCHAR(255),
      description TEXT,
      tags TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`, [], true);
    await this.ensureColumn('servers', 'user_id', "ALTER TABLE servers ADD COLUMN user_id VARCHAR(128) NOT NULL DEFAULT ''", true);
    await this.ensureIndex('servers', 'idx_servers_created_at', 'CREATE INDEX idx_servers_created_at ON servers(created_at)', true);
    await this.ensureIndex('servers', 'idx_servers_host', 'CREATE INDEX idx_servers_host ON servers(host)', true);
    await this.ensureIndex('servers', 'idx_servers_user', 'CREATE INDEX idx_servers_user ON servers(user_id)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      message_id VARCHAR(255),
      from_jid VARCHAR(255) NOT NULL,
      to_jid VARCHAR(255),
      text TEXT,
      timestamp BIGINT,
      is_group INT NOT NULL DEFAULT 0,
      unseen INT NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('whatsapp_messages', 'idx_whatsapp_messages_user', 'CREATE INDEX idx_whatsapp_messages_user ON whatsapp_messages(user_id)', true);
    await this.ensureIndex('whatsapp_messages', 'idx_whatsapp_messages_user_time', 'CREATE INDEX idx_whatsapp_messages_user_time ON whatsapp_messages(user_id, timestamp)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS channel_messages (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(36) NOT NULL,
      channel VARCHAR(64) NOT NULL,
      channel_message_id VARCHAR(255),
      from_id VARCHAR(255) NOT NULL,
      from_name VARCHAR(255),
      chat_id VARCHAR(255),
      text TEXT,
      timestamp BIGINT,
      is_group INT NOT NULL DEFAULT 0,
      unseen INT NOT NULL DEFAULT 1,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('channel_messages', 'idx_channel_messages_user', 'CREATE INDEX idx_channel_messages_user ON channel_messages(user_id, channel)', true);
    await this.ensureIndex('channel_messages', 'idx_channel_messages_user_time', 'CREATE INDEX idx_channel_messages_user_time ON channel_messages(user_id, channel, timestamp)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS prompt_templates (
      id VARCHAR(255) PRIMARY KEY,
      user_id VARCHAR(255) NOT NULL,
      name VARCHAR(255) NOT NULL,
      content TEXT NOT NULL,
      category VARCHAR(100),
      description TEXT,
      variables TEXT,
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`, [], true);
    await this.ensureIndex('prompt_templates', 'idx_prompt_templates_user', 'CREATE INDEX idx_prompt_templates_user ON prompt_templates(user_id)', true);
    await this.ensureIndex('prompt_templates', 'idx_prompt_templates_category', 'CREATE INDEX idx_prompt_templates_category ON prompt_templates(user_id, category)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS system_prompts (
      id VARCHAR(255) PRIMARY KEY,
      mode VARCHAR(64) NOT NULL,
      content TEXT NOT NULL,
      enabled INT NOT NULL DEFAULT 0,
      created_by VARCHAR(255),
      created_at BIGINT NOT NULL,
      updated_at BIGINT NOT NULL
    )`, [], true);
    await this.ensureIndex('system_prompts', 'idx_system_prompts_mode', 'CREATE INDEX idx_system_prompts_mode ON system_prompts(mode)', true);

    await this._run(`CREATE TABLE IF NOT EXISTS notifications (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      type VARCHAR(32) NOT NULL DEFAULT 'info',
      title VARCHAR(512) NOT NULL,
      body TEXT,
      link VARCHAR(1024),
      \`read\` TINYINT(1) NOT NULL DEFAULT 0,
      created_at BIGINT NOT NULL,
      expires_at BIGINT
    )`, [], true);
    await this.ensureIndex('notifications', 'idx_notifications_user', 'CREATE INDEX idx_notifications_user ON notifications(user_id)', true);
    await this.ensureIndex('notifications', 'idx_notifications_created', 'CREATE INDEX idx_notifications_created ON notifications(created_at DESC)', true);

    // heartbeat_findings 表
    await this._run(`CREATE TABLE IF NOT EXISTS heartbeat_findings (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      run_at DATETIME NOT NULL,
      findings TEXT NOT NULL,
      summary TEXT,
      notification_sent TINYINT(1) NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('heartbeat_findings', 'idx_hb_findings_user', 'CREATE INDEX idx_hb_findings_user ON heartbeat_findings(user_id)', true);
    await this.ensureIndex('heartbeat_findings', 'idx_hb_findings_run', 'CREATE INDEX idx_hb_findings_run ON heartbeat_findings(user_id, run_at DESC)', true);

    // heartbeat_checklist 表
    await this._run(`CREATE TABLE IF NOT EXISTS heartbeat_checklist (
      user_id VARCHAR(128) PRIMARY KEY,
      content TEXT NOT NULL,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);

    // 插入默认检查清单
    await this._run(`INSERT IGNORE INTO heartbeat_checklist (user_id, content, updated_at) VALUES ('default', ?, NOW())`, [
      `# Heartbeat Checklist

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
`], true);

    // decision_journals 表
    await this._run(`CREATE TABLE IF NOT EXISTS decision_journals (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      title TEXT NOT NULL,
      context TEXT,
      decision_text TEXT NOT NULL,
      rationale TEXT,
      alternatives TEXT,
      outcome TEXT,
      outcome_positive TINYINT(1),
      tags TEXT,
      status VARCHAR(32) NOT NULL DEFAULT 'open',
      follow_up_at DATETIME,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('decision_journals', 'idx_decision_journal_user', 'CREATE INDEX idx_decision_journal_user ON decision_journals(user_id)', true);
    await this.ensureIndex('decision_journals', 'idx_decision_journal_status', 'CREATE INDEX idx_decision_journal_status ON decision_journals(user_id, status)', true);
    await this.ensureIndex('decision_journals', 'idx_decision_journal_followup', 'CREATE INDEX idx_decision_journal_followup ON decision_journals(user_id, follow_up_at)', true);

    // delegations 表
    await this._run(`CREATE TABLE IF NOT EXISTS delegations (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      title TEXT NOT NULL,
      description TEXT,
      delegated_to VARCHAR(255) NOT NULL,
      due_at DATETIME,
      last_checked_at DATETIME,
      status VARCHAR(32) NOT NULL DEFAULT 'waiting',
      follow_up_count INT NOT NULL DEFAULT 0,
      notes TEXT,
      source TEXT,
      tags TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('delegations', 'idx_delegations_user', 'CREATE INDEX idx_delegations_user ON delegations(user_id)', true);
    await this.ensureIndex('delegations', 'idx_delegations_status', 'CREATE INDEX idx_delegations_status ON delegations(user_id, status)', true);
    await this.ensureIndex('delegations', 'idx_delegations_due', 'CREATE INDEX idx_delegations_due ON delegations(user_id, due_at)', true);

    // weekly_plans 表
    await this._run(`CREATE TABLE IF NOT EXISTS weekly_plans (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      title TEXT NOT NULL,
      week_start DATE NOT NULL,
      week_end DATE NOT NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'active',
      goals TEXT,
      reflection TEXT,
      rating INT,
      tags TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('weekly_plans', 'idx_weekly_plans_user', 'CREATE INDEX idx_weekly_plans_user ON weekly_plans(user_id)', true);
    await this.ensureIndex('weekly_plans', 'idx_weekly_plans_status', 'CREATE INDEX idx_weekly_plans_status ON weekly_plans(user_id, status)', true);
    await this.ensureIndex('weekly_plans', 'idx_weekly_plans_week', 'CREATE INDEX idx_weekly_plans_week ON weekly_plans(user_id, week_start)', true);

    // weekly_plan_entries 表
    await this._run(`CREATE TABLE IF NOT EXISTS weekly_plan_entries (
      id VARCHAR(64) PRIMARY KEY,
      plan_id VARCHAR(64) NOT NULL,
      user_id VARCHAR(128) NOT NULL,
      date DATE NOT NULL,
      completed TINYINT(1) NOT NULL DEFAULT 0,
      notes TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      FOREIGN KEY (plan_id) REFERENCES weekly_plans(id) ON DELETE CASCADE
    )`, [], true);
    await this.ensureIndex('weekly_plan_entries', 'idx_weekly_entries_plan', 'CREATE INDEX idx_weekly_entries_plan ON weekly_plan_entries(plan_id)', true);
    await this.ensureIndex('weekly_plan_entries', 'idx_weekly_entries_user', 'CREATE INDEX idx_weekly_entries_user ON weekly_plan_entries(user_id)', true);

    // reading_list 表
    await this._run(`CREATE TABLE IF NOT EXISTS reading_list (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      title TEXT NOT NULL,
      author TEXT,
      url TEXT,
      notes TEXT,
      priority VARCHAR(16) NOT NULL DEFAULT 'medium',
      status VARCHAR(16) NOT NULL DEFAULT 'unread',
      rating INT,
      tags TEXT,
      source TEXT,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('reading_list', 'idx_reading_list_user', 'CREATE INDEX idx_reading_list_user ON reading_list(user_id)', true);
    await this.ensureIndex('reading_list', 'idx_reading_list_status', 'CREATE INDEX idx_reading_list_status ON reading_list(user_id, status)', true);
    await this.ensureIndex('reading_list', 'idx_reading_list_priority', 'CREATE INDEX idx_reading_list_priority ON reading_list(user_id, priority)', true);

    // changelog 表
    await this._run(`CREATE TABLE IF NOT EXISTS changelog (
      id VARCHAR(64) PRIMARY KEY,
      user_id VARCHAR(128) NOT NULL,
      version VARCHAR(32) NOT NULL,
      title TEXT NOT NULL,
      title_en TEXT,
      content TEXT NOT NULL,
      content_en TEXT,
      tags TEXT,
      released_at DATE,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`, [], true);
    await this.ensureIndex('changelog', 'idx_changelog_user', 'CREATE INDEX idx_changelog_user ON changelog(user_id)', true);
    await this.ensureIndex('changelog', 'idx_changelog_version', 'CREATE INDEX idx_changelog_version ON changelog(version DESC)', true);
    await this.ensureIndex('changelog', 'idx_changelog_released', 'CREATE INDEX idx_changelog_released ON changelog(released_at DESC)', true);
  }

  private async waitForInit(): Promise<void> {
    await this.initPromise;
  }

  private async ensureIndex(table: string, indexName: string, createSql: string, skipInitWait = false): Promise<void> {
    const row = await this._queryOne<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM information_schema.statistics
       WHERE table_schema = DATABASE() AND table_name = ? AND index_name = ?`,
      [table, indexName],
      skipInitWait,
    );
    if ((row?.count ?? 0) === 0) {
      await this._run(createSql, [], skipInitWait);
    }
  }

  private async ensureColumn(table: string, column: string, alterSql: string, skipInitWait = false): Promise<void> {
    const row = await this._queryOne<{ count: number }>(
      `SELECT COUNT(*) AS count
       FROM information_schema.columns
       WHERE table_schema = DATABASE() AND table_name = ? AND column_name = ?`,
      [table, column],
      skipInitWait,
    );
    if ((row?.count ?? 0) === 0) {
      await this._run(alterSql, [], skipInitWait);
    }
  }

  /**
   * 规范化参数：MySQL 8.0.22+ 与 mysql2 的 prepared statement 对类型严格，
   * 易触发 "Incorrect arguments to mysqld_stmt_execute"。将 undefined→null、number→string 可规避。
   */
  private normalizeParams(params: (string | number | null | undefined)[]): (string | null)[] {
    return params.map((p) => {
      if (p === undefined) return null;
      if (typeof p === 'number') return String(p);
      return p;
    });
  }

  private async _query<T = unknown>(
    sql: string,
    params: (string | number | null)[] = [],
    skipInitWait = false,
  ): Promise<T[]> {
    if (!skipInitWait) await this.waitForInit();
    const normalized = this.normalizeParams(params);
    const [rows] = await this.pool.execute<mysql.RowDataPacket[]>(sql, normalized);
    return (rows ?? []) as T[];
  }

  private async _queryOne<T = unknown>(
    sql: string,
    params: (string | number | null)[] = [],
    skipInitWait = false,
  ): Promise<T | undefined> {
    const rows = await this._query<T>(sql, params, skipInitWait);
    return rows[0];
  }

  private async _run(sql: string, params: (string | number | null)[] = [], skipInitWait = false): Promise<void> {
    if (!skipInitWait) await this.waitForInit();
    await this.pool.execute(sql, this.normalizeParams(params));
  }

  /** 数据库类型，供迁移等区分 DDL */
  getDialect(): 'sqlite' | 'mysql' {
    return 'mysql';
  }

  /** 执行 DDL 或单条无参数 SQL（供迁移等） */
  async exec(sql: string): Promise<void> {
    await this.waitForInit();
    // 注意：mysql2 的 execute() 不支持多语句；迁移文件通常包含多条 SQL
    await this.pool.query(sql);
  }

  /** 执行无结果 SQL，参数化。供迁移、订阅等使用。 */
  async run(sql: string, params: (string | number | null)[] = []): Promise<void> {
    await this._run(sql, params);
  }

  /** 查询多行（公开 API，与 SQLite 适配器一致） */
  async query<T = unknown>(sql: string, params: (string | number | null)[] = []): Promise<T[]> {
    return this._query<T>(sql, params);
  }
  /** 查询多行（alias for query） */
  async queryAll<T = unknown>(sql: string, params: (string | number | null)[] = []): Promise<T[]> {
    return this._query<T>(sql, params);
  }

  /** 查询单行（公开 API） */
  async queryOne<T = unknown>(sql: string, params: (string | number | null)[] = []): Promise<T | undefined> {
    return this._queryOne<T>(sql, params);
  }

  ensureUser(userId: string, displayName?: string): Promise<UserRow> {
    return this.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [userId]).then(async (existing) => {
      if (existing) return existing;
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await this._run('INSERT INTO users (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        userId,
        displayName ?? null,
        now,
        now,
      ]);
      return { id: userId, display_name: displayName ?? null, created_at: now, updated_at: now };
    });
  }

  updateUserDisplayName(userId: string, displayName: string): Promise<void> {
    return this._run('UPDATE users SET display_name = ?, updated_at = NOW() WHERE id = ?', [displayName, userId]);
  }

  getUser(userId: string): Promise<UserRow | undefined> {
    return this.queryOne<UserRow>('SELECT * FROM users WHERE id = ?', [userId]);
  }

  getUserIdByEmail(email: string): Promise<string | undefined> {
    return this.queryOne<{ user_id: string }>(
      'SELECT user_id FROM auth_accounts WHERE email = ?',
      [email.toLowerCase().trim()],
    ).then((r) => r?.user_id);
  }

  getPasswordHashByEmail(email: string): Promise<string | undefined> {
    return this.queryOne<{ password_hash: string }>(
      'SELECT password_hash FROM auth_accounts WHERE email = ?',
      [email.toLowerCase().trim()],
    ).then((r) => r?.password_hash);
  }

  createAuthAccount(email: string, passwordHash: string, userId: string): Promise<void> {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    return this._run(
      'INSERT INTO auth_accounts (email, password_hash, user_id, created_at) VALUES (?, ?, ?, ?)',
      [email.toLowerCase().trim(), passwordHash, userId, now],
    );
  }

  getEmailByUserId(userId: string): Promise<string | undefined> {
    return this.queryOne<{ email: string }>('SELECT email FROM auth_accounts WHERE user_id = ?', [userId]).then(
      (r) => r?.email,
    );
  }

  async mergeUserDataInto(fromUserId: string, toUserId: string): Promise<void> {
    if (fromUserId === toUserId) return;
    const existing = await this._queryOne('SELECT 1 FROM users WHERE id = ?', [toUserId]);
    if (!existing) {
      const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
      await this._run('INSERT INTO users (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)', [
        toUserId,
        null,
        now,
        now,
      ]);
    }
    const fromConfigs = await this.query<{ key: string; value: string; updated_at: string }>(
      'SELECT `key`, value, updated_at FROM user_config WHERE user_id = ?',
      [fromUserId],
    );
    for (const row of fromConfigs) {
      const exists = await this._queryOne('SELECT 1 FROM user_config WHERE user_id = ? AND `key` = ?', [
        toUserId,
        row.key,
      ]);
      if (!exists) {
        await this._run(
          'INSERT INTO user_config (user_id, `key`, value, updated_at) VALUES (?, ?, ?, ?)',
          [toUserId, row.key, row.value, row.updated_at],
        );
      }
    }
    await this._run('DELETE FROM user_config WHERE user_id = ?', [fromUserId]);
    await this._run('UPDATE chat_sessions SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE tasks SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE audit_log SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE scheduled_jobs SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE app_backend_kv SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE app_backend_queue SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE emails SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE whatsapp_messages SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
    await this._run('UPDATE x_board_items SET user_id = ? WHERE user_id = ?', [toUserId, fromUserId]);
  }

  getConfig(userId: string, key: string): Promise<string | undefined> {
    return this.queryOne<{ value: string }>('SELECT value FROM user_config WHERE user_id = ? AND `key` = ?', [
      userId,
      key,
    ]).then((r) => r?.value);
  }

  async getAllConfig(userId: string): Promise<Record<string, string>> {
    const rows = await this.query<{ key: string; value: string }>('SELECT `key`, value FROM user_config WHERE user_id = ?', [userId]);
    const result: Record<string, string> = {};
    for (const r of rows) result[r.key] = r.value;
    return result;
  }

  setConfig(userId: string, key: string, value: string): Promise<void> {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    return this._run(
      `INSERT INTO user_config (user_id, \`key\`, value, updated_at) VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = VALUES(updated_at)`,
      [userId, key, value, now],
    );
  }

  deleteConfig(userId: string, key: string): Promise<void> {
    return this._run('DELETE FROM user_config WHERE user_id = ? AND `key` = ?', [userId, key]);
  }

  async listAdminUsers(options: {
    limit?: number;
    offset?: number;
    search?: string;
  }): Promise<{
    users: Array<{ id: string; displayName: string | null; email: string | null; createdAt: string; updatedAt: string; banned: boolean }>;
    total: number;
  }> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const offset = Math.max(options.offset ?? 0, 0);
    const search = typeof options.search === 'string' ? options.search.trim() : '';
    const likeArg = search ? `%${search}%` : '';

    const countRows = search
      ? await this.query<{ c: number }>(
          `SELECT COUNT(*) as c FROM users u
           LEFT JOIN auth_accounts a ON a.user_id = u.id
           WHERE LOWER(COALESCE(a.email,'')) LIKE LOWER(?) OR LOWER(COALESCE(u.display_name,'')) LIKE LOWER(?)`,
          [likeArg, likeArg],
        )
      : await this.query<{ c: number }>('SELECT COUNT(*) as c FROM users u');
    const total = countRows[0]?.c ?? 0;

    const listSql = `SELECT u.id, u.display_name, u.created_at, u.updated_at, a.email,
      CASE WHEN uc.value = '1' THEN 1 ELSE 0 END as banned
      FROM users u
      LEFT JOIN auth_accounts a ON a.user_id = u.id
      LEFT JOIN user_config uc ON uc.user_id = u.id AND uc.\`key\` = 'admin_banned'
      ${search ? 'WHERE LOWER(COALESCE(a.email,"")) LIKE LOWER(?) OR LOWER(COALESCE(u.display_name,"")) LIKE LOWER(?)' : ''}
      ORDER BY u.created_at DESC
      LIMIT ? OFFSET ?`;
    const listParams = search ? [likeArg, likeArg, limit, offset] : [limit, offset];
    const rows = await this.query<{
      id: string;
      display_name: string | null;
      created_at: string;
      updated_at: string;
      email: string | null;
      banned: number;
    }>(listSql, listParams);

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

  getUserIdsWithConfigKey(key: string): Promise<string[]> {
    return this.query<{ user_id: string }>(
      "SELECT DISTINCT user_id FROM user_config WHERE `key` = ? AND value IS NOT NULL AND value != '' AND value != '{}'",
      [key],
    ).then((rows) => rows.map((r) => r.user_id));
  }

  async createSession(userId: string, title?: string, scene?: string | null): Promise<ChatSessionRow> {
    const id = uuid();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const sceneVal = scene ?? null;
    await this._run(
      'INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at, scene) VALUES (?, ?, ?, ?, ?, ?)',
      [id, userId, title ?? null, now, now, sceneVal],
    );
    return { id, user_id: userId, title: title ?? null, created_at: now, updated_at: now, scene: sceneVal };
  }

  listSessions(userId: string, limit = 50, scene?: string | null, includeArchived = false): Promise<ChatSessionRow[]> {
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
      return this.query<ChatSessionRow>(
        `${select} WHERE s.user_id = ? AND s.scene = ? ${archivedFilter} ${orderBy} LIMIT ?`,
        [userId, 'x_direct', limit],
      );
    }
    if (scene === 'normal_chat' || scene == null || scene === '') {
      return this.query<ChatSessionRow>(
        `${select} WHERE s.user_id = ? AND (s.scene IS NULL OR s.scene = ?) ${archivedFilter} ${orderBy} LIMIT ?`,
        [userId, 'normal_chat', limit],
      );
    }
    return this.query<ChatSessionRow>(
      `${select} WHERE s.user_id = ? ${archivedFilter} ${orderBy} LIMIT ?`,
      [userId, limit],
    );
  }

  getSession(sessionId: string): Promise<ChatSessionRow | undefined> {
    return this.queryOne<ChatSessionRow>('SELECT * FROM chat_sessions WHERE id = ?', [sessionId]);
  }

  updateSessionTitle(sessionId: string, title: string): Promise<void> {
    return this._run('UPDATE chat_sessions SET title = ?, updated_at = NOW() WHERE id = ?', [title, sessionId]);
  }

  updateSessionTags(sessionId: string, tags: string | null): Promise<void> {
    return this._run('UPDATE chat_sessions SET tags = ?, updated_at = NOW() WHERE id = ?', [tags, sessionId]);
  }

  updateSessionPin(sessionId: string, pinned: boolean): Promise<void> {
    return this._run('UPDATE chat_sessions SET is_pinned = ?, updated_at = NOW() WHERE id = ?', [pinned ? 1 : 0, sessionId]);
  }

  archiveSession(sessionId: string): Promise<void> {
    return this._run('UPDATE chat_sessions SET is_archived = 1, updated_at = NOW() WHERE id = ?', [sessionId]);
  }

  updateSessionSummary(sessionId: string, summary: string | null): Promise<void> {
    return this._run('UPDATE chat_sessions SET summary = ?, updated_at = NOW() WHERE id = ?', [summary, sessionId]);
  }

  async forkSession(parentId: string, newId: string, userId: string): Promise<ChatSessionRow> {
    const parent = await this.queryOne<ChatSessionRow>(
      'SELECT * FROM chat_sessions WHERE id = ?',
      [parentId],
    );
    if (!parent) throw new Error('Parent session not found');
    await this._run(
      'INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at, tags, is_pinned, is_archived, summary, parent_session_id) VALUES (?, ?, ?, NOW(), NOW(), ?, 0, 0, ?, ?)',
      [newId, userId, parent.title ?? null, parent.tags ?? null, parent.summary ?? null, parentId],
    );
    const row = await this.queryOne<ChatSessionRow>('SELECT * FROM chat_sessions WHERE id = ?', [newId]);
    return row!;
  }

  unarchiveSession(sessionId: string): Promise<void> {
    return this._run('UPDATE chat_sessions SET is_archived = 0, updated_at = NOW() WHERE id = ?', [sessionId]);
  }

  listArchivedSessions(userId: string, limit = 50): Promise<ChatSessionRow[]> {
    return this.query<ChatSessionRow>(
      'SELECT * FROM chat_sessions WHERE user_id = ? AND is_archived = 1 ORDER BY updated_at DESC LIMIT ?',
      [userId, limit],
    );
  }

  deleteSession(sessionId: string): Promise<void> {
    return this._run('DELETE FROM chat_messages WHERE session_id = ?', [sessionId]).then(() =>
      this._run('DELETE FROM chat_sessions WHERE id = ?', [sessionId]),
    );
  }

  touchSession(sessionId: string): Promise<void> {
    return this._run('UPDATE chat_sessions SET updated_at = NOW() WHERE id = ?', [sessionId]);
  }

  async addMessage(
    sessionId: string,
    role: string,
    content: string,
    toolCallsJson?: string,
    imagesJson?: string,
    attachedFilesJson?: string,
  ): Promise<ChatMessageRow> {
    const id = uuid();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await this._run(
      'INSERT INTO chat_messages (id, session_id, role, content, tool_calls_json, images_json, attached_files_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, sessionId, role, content, toolCallsJson ?? null, imagesJson ?? null, attachedFilesJson ?? null, now],
    );
    await this.touchSession(sessionId);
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

  /** 按运行分配的稳定 ID 保存消息；冲突更新不会改变所属会话或角色。 */
  async upsertRunMessage(
    sessionId: string,
    messageId: string,
    role: 'user' | 'assistant',
    content: string,
    toolCallsJson?: string,
    imagesJson?: string,
    attachedFilesJson?: string,
  ): Promise<ChatMessageRow> {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await this._run(
      `INSERT INTO chat_messages (id, session_id, role, content, tool_calls_json, images_json, attached_files_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         content = IF(session_id = VALUES(session_id) AND role = VALUES(role), VALUES(content), content),
         tool_calls_json = IF(session_id = VALUES(session_id) AND role = VALUES(role), VALUES(tool_calls_json), tool_calls_json),
         images_json = IF(session_id = VALUES(session_id) AND role = VALUES(role), COALESCE(VALUES(images_json), images_json), images_json),
         attached_files_json = IF(session_id = VALUES(session_id) AND role = VALUES(role), COALESCE(VALUES(attached_files_json), attached_files_json), attached_files_json)`,
      [messageId, sessionId, role, content, toolCallsJson ?? null, imagesJson ?? null, attachedFilesJson ?? null, now],
    );
    const row = await this.queryOne<ChatMessageRow>('SELECT * FROM chat_messages WHERE id = ?', [messageId]);
    if (!row) throw new Error('运行消息保存失败');
    if (row.session_id !== sessionId || row.role !== role) throw new Error('消息 ID 已属于其他会话或角色');
    await this.touchSession(sessionId);
    return row;
  }

  updateMessageReactions(messageId: string, reactions: string): Promise<void> {
    return this._run('UPDATE chat_messages SET reactions = ? WHERE id = ?', [reactions, messageId]);
  }

  updateMessage(messageId: string, content: string): Promise<void> {
    return this._run('UPDATE chat_messages SET content = ? WHERE id = ?', [content, messageId]);
  }

  updateMessageBookmark(messageId: string, bookmarked: boolean): Promise<void> {
    return this._run('UPDATE chat_messages SET bookmarked = ? WHERE id = ?', [bookmarked ? 1 : 0, messageId]);
  }

  getMessages(sessionId: string, limit = 200): Promise<ChatMessageRow[]> {
    return this.query<ChatMessageRow>(
      "SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at ASC, CASE WHEN role = 'user' THEN 0 ELSE 1 END ASC, id ASC LIMIT ?",
      [sessionId, limit],
    );
  }

  /** 获取用户所有会话中被收藏的消息 */
  getBookmarkedMessages(userId: string, limit = 100): Promise<ChatMessageRow[]> {
    return this.query<ChatMessageRow>(
      `SELECT m.* FROM chat_messages m
       JOIN chat_sessions s ON m.session_id = s.id
       WHERE s.user_id = ? AND m.bookmarked = 1
       ORDER BY m.created_at DESC LIMIT ?`,
      [userId, limit],
    );
  }

  /** 跨会话全文搜索消息 */
  searchMessages(userId: string, q: string, limit = 50): Promise<Array<ChatMessageRow & { session_title: string | null }>> {
    const like = `%${q}%`;
    return this.query<ChatMessageRow & { session_title: string | null }>(
      `SELECT m.*, s.title as session_title
       FROM chat_messages m
       JOIN chat_sessions s ON m.session_id = s.id
       WHERE s.user_id = ? AND m.content LIKE ? AND m.id != 'welcome'
       ORDER BY m.created_at DESC LIMIT ?`,
      [userId, like, limit],
    );
  }

  /** 分支会话：从指定消息开始复制后续消息到新会话 */
  async branchSession(fromMessageId: string, userId: string): Promise<{ id: string; title: string | null; created_at: string } | null> {
    const [sourceMsg] = await this.query<ChatMessageRow>('SELECT * FROM chat_messages WHERE id = ?', [fromMessageId]);
    if (!sourceMsg) return null;
    const [session] = await this.query<{ id: string; user_id: string; title: string | null }>('SELECT * FROM chat_sessions WHERE id = ?', [sourceMsg.session_id]);
    if (!session || session.user_id !== userId) return null;
    const newSessionId = uuid();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await this._run(
      'INSERT INTO chat_sessions (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      [newSessionId, userId, `分支: ${session.title || '新对话'}`, now, now],
    );
    const msgs = await this.query<ChatMessageRow>(
      'SELECT * FROM chat_messages WHERE session_id = ? AND created_at >= ? ORDER BY created_at ASC',
      [sourceMsg.session_id, sourceMsg.created_at],
    );
    for (const m of msgs) {
      const newMsgId = uuid();
      await this._run(
        `INSERT INTO chat_messages (id, session_id, role, content, tool_calls_json, images_json, attached_files_json, reactions, bookmarked, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [newMsgId, newSessionId, m.role, m.content, m.tool_calls_json, m.images_json, m.attached_files_json, m.reactions, m.bookmarked ?? 0, m.created_at],
      );
    }
    return { id: newSessionId, title: `分支: ${session.title || '新对话'}`, created_at: now };
  }

  deleteMessage(messageId: string): Promise<void> {
    return this._run('DELETE FROM chat_messages WHERE id = ?', [messageId]);
  }

  getRecentMessages(sessionId: string, limit = 20): Promise<ChatMessageRow[]> {
    return this.query<ChatMessageRow>(
      'SELECT * FROM chat_messages WHERE session_id = ? ORDER BY created_at DESC LIMIT ?',
      [sessionId, limit],
    ).then((rows) => rows.reverse());
  }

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
  }): Promise<void> {
    return this._run(
      `INSERT INTO tasks (id, user_id, domain, title, description, status, steps_json, result_json, metadata_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         status = VALUES(status),
         steps_json = VALUES(steps_json),
         result_json = VALUES(result_json),
         metadata_json = VALUES(metadata_json),
         updated_at = VALUES(updated_at)`,
      [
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
      ],
    );
  }

  updateTask(task: {
    id: string;
    status: string;
    steps_json: string;
    result_json?: string | null;
    metadata_json?: string | null;
    updated_at: number;
  }): Promise<void> {
    return this._run(
      'UPDATE tasks SET status = ?, steps_json = ?, result_json = ?, metadata_json = ?, updated_at = ? WHERE id = ?',
      [
        task.status,
        task.steps_json,
        task.result_json ?? null,
        task.metadata_json ?? null,
        task.updated_at,
        task.id,
      ],
    );
  }

  /** Update task execution tracking fields (duration, cost, tool executions). Idempotent. */
  updateTaskExecution(taskId: string, execution: {
    started_at?: number | null;
    completed_at?: number | null;
    duration_ms?: number | null;
    actual_cost?: number | null;
    tool_executions?: string | null;
  }): Promise<void> {
    const sets: string[] = [];
    const vals: (string | number | null)[] = [];
    if (execution.started_at !== undefined) { sets.push('started_at = ?'); vals.push(execution.started_at); }
    if (execution.completed_at !== undefined) { sets.push('completed_at = ?'); vals.push(execution.completed_at); }
    if (execution.duration_ms !== undefined) { sets.push('duration_ms = ?'); vals.push(execution.duration_ms); }
    if (execution.actual_cost !== undefined) { sets.push('actual_cost = ?'); vals.push(execution.actual_cost); }
    if (execution.tool_executions !== undefined) { sets.push('tool_executions = ?'); vals.push(execution.tool_executions); }
    if (sets.length === 0) return Promise.resolve();
    vals.push(taskId);
    return this._run(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`, vals).catch(() => {
      // Columns may not exist if migration 014 hasn't run yet — skip silently
    });
  }

  listTasksByUser(
    userId: string,
    limit = 100,
  ): Promise<{ id: string; status: string; title: string; updated_at: number; started_at: number | null; completed_at: number | null; duration_ms: number | null; actual_cost: number }[]> {
    return this.query<{ id: string; status: string; title: string; updated_at: number; started_at: number | null; completed_at: number | null; duration_ms: number | null; actual_cost: number }>(
      'SELECT id, status, title, updated_at, started_at, completed_at, duration_ms, actual_cost FROM tasks WHERE user_id = ? ORDER BY updated_at DESC LIMIT ?',
      [userId, limit],
    );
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
    return this._query(
      'SELECT id, user_id, domain, title, description, status, steps_json, result_json, metadata_json, created_at, updated_at, started_at, completed_at, duration_ms, actual_cost, tool_executions FROM tasks ORDER BY updated_at DESC',
    );
  }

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
  }): Promise<void> {
    return this._run(
      `INSERT INTO audit_log (id, user_id, task_id, step_id, type, intent, action, result, risk_level, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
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
      ],
    );
  }

  getAuditByUser(userId: string, limit = 200): Promise<unknown[]> {
    return this._query('SELECT * FROM audit_log WHERE user_id = ? ORDER BY created_at DESC LIMIT ?', [
      userId,
      limit,
    ]);
  }

  async queryAudit(params: {
    userId?: string;
    taskId?: string;
    type?: string;
    riskLevel?: string;
    startTime?: number;
    endTime?: number;
    limit?: number;
    offset?: number;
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

    const [countRows, rows] = await Promise.all([
      this._query<Array<{ cnt: number }>>(`SELECT COUNT(*) as cnt FROM audit_log ${where}`, args),
      this._query(`SELECT * FROM audit_log ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`, [...args, limit, offset]),
    ]);
    return { rows, total: (countRows[0] as unknown as { cnt: number } | undefined)?.cnt ?? 0 };
  }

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
  }): Promise<void> {
    return this._run(
      'INSERT INTO scheduled_jobs (id, user_id, name, intent, run_at, cron, enabled, next_run, created_at, session_id, scope_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [job.id, job.user_id, job.name ?? null, job.intent, job.run_at, job.cron ?? null, job.enabled !== false ? 1 : 0, job.next_run ?? job.run_at, job.created_at, job.session_id ?? null, job.scope_json ?? null],
    );
  }

  updateScheduledJobRunAt(id: string, runAt: number): Promise<void> {
    return this._run('UPDATE scheduled_jobs SET run_at = ?, next_run = ? WHERE id = ?', [runAt, runAt, id]);
  }

  deleteScheduledJob(id: string): Promise<void> {
    return this._run('DELETE FROM scheduled_jobs WHERE id = ?', [id]);
  }

  updateScheduledJob(id: string, fields: { name?: string; intent?: string; cron?: string | null; enabled?: boolean; next_run?: number | null }): Promise<void> {
    const sets: string[] = [];
    const params: (string | number | null)[] = [];
    if (fields.name !== undefined) { sets.push('name = ?'); params.push(fields.name); }
    if (fields.intent !== undefined) { sets.push('intent = ?'); params.push(fields.intent); }
    if (fields.cron !== undefined) { sets.push('cron = ?'); params.push(fields.cron ?? null); }
    if (fields.enabled !== undefined) { sets.push('enabled = ?'); params.push(fields.enabled ? 1 : 0); }
    if (fields.next_run !== undefined) { sets.push('next_run = ?'); params.push(fields.next_run); }
    if (sets.length === 0) return Promise.resolve();
    params.push(id);
    return this._run(`UPDATE scheduled_jobs SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  getAllScheduledJobs(): Promise<
    { id: string; user_id: string; name: string | null; intent: string; run_at: number; cron: string | null; enabled: number; next_run: number | null; created_at: number; session_id: string | null; scope_json: string | null }[]
  > {
    return this._query(
      'SELECT id, user_id, COALESCE(name, intent) as name, intent, run_at, cron, enabled, next_run, created_at, session_id, scope_json FROM scheduled_jobs ORDER BY next_run ASC',
    );
  }

  listScheduledJobsByUser(userId: string): Promise<
    { id: string; user_id: string; name: string | null; intent: string; run_at: number; cron: string | null; enabled: number; next_run: number | null; created_at: number; session_id: string | null }[]
  > {
    return this._query(
      'SELECT id, user_id, COALESCE(name, intent) as name, intent, run_at, cron, enabled, next_run, created_at, session_id FROM scheduled_jobs WHERE user_id = ? ORDER BY next_run ASC',
      [userId],
    );
  }

  hasHandledEvent(userId: string, fingerprint: string): Promise<boolean> {
    const cutoff = Date.now() - HANDLED_EVENTS_RETENTION_MS;
    return this._queryOne(
      'SELECT 1 FROM handled_events WHERE user_id = ? AND fingerprint = ? AND completed_at > ?',
      [userId, fingerprint, cutoff],
    ).then((r) => !!r);
  }

  insertHandledEvent(userId: string, fingerprint: string): Promise<void> {
    const now = Date.now();
    return this._run(
      `INSERT INTO handled_events (user_id, fingerprint, completed_at) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE completed_at = VALUES(completed_at)`,
      [userId, fingerprint, now],
    );
  }

  pruneHandledEvents(): Promise<void> {
    const cutoff = Date.now() - HANDLED_EVENTS_RETENTION_MS;
    return this._run('DELETE FROM handled_events WHERE completed_at < ?', [cutoff]);
  }

  appBackendKvGet(userId: string, appId: string, key: string): Promise<string | undefined> {
    return this.queryOne<{ value: string }>(
      'SELECT value FROM app_backend_kv WHERE user_id = ? AND app_id = ? AND `key` = ?',
      [userId, appId, key],
    ).then((r) => r?.value);
  }

  appBackendKvSet(userId: string, appId: string, key: string, value: string): Promise<void> {
    return this._run(
      `INSERT INTO app_backend_kv (user_id, app_id, \`key\`, value, updated_at) VALUES (?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE value = VALUES(value), updated_at = NOW()`,
      [userId, appId, key, value],
    );
  }

  appBackendKvDelete(userId: string, appId: string, key: string): Promise<void> {
    return this._run('DELETE FROM app_backend_kv WHERE user_id = ? AND app_id = ? AND `key` = ?', [
      userId,
      appId,
      key,
    ]);
  }

  appBackendKvList(userId: string, appId: string, prefix?: string): Promise<string[]> {
    if (prefix) {
      return this.query<{ key: string }>(
        'SELECT `key` FROM app_backend_kv WHERE user_id = ? AND app_id = ? AND `key` LIKE ? ORDER BY `key`',
        [userId, appId, `${prefix}%`],
      ).then((rows) => rows.map((r) => r.key));
    }
    return this.query<{ key: string }>(
      'SELECT `key` FROM app_backend_kv WHERE user_id = ? AND app_id = ? ORDER BY `key`',
      [userId, appId],
    ).then((rows) => rows.map((r) => r.key));
  }

  /** 明文仅返回一次；库内存 sha256。无自动过期，可用 revokeAppPublicReadToken 撤销。 */
  async createAppPublicReadToken(userId: string, appId: string): Promise<string> {
    const token = randomBytes(24).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    await this._run(
      'INSERT INTO app_public_read_tokens (token, user_id, app_id, created_at) VALUES (?, ?, ?, NOW())',
      [tokenHash, userId, appId],
    );
    return token;
  }

  async resolveAppPublicReadToken(token: string, appId: string): Promise<string | null> {
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const row = await this.queryOne<{ user_id: string }>(
      'SELECT user_id FROM app_public_read_tokens WHERE token = ? AND BINARY app_id = BINARY ?',
      [tokenHash, appId],
    );
    if (row) return row.user_id;
    const legacy = await this.queryOne<{ user_id: string }>(
      'SELECT user_id FROM app_public_read_tokens WHERE token = ? AND BINARY app_id = BINARY ?',
      [token, appId],
    );
    return legacy?.user_id ?? null;
  }

  async revokeAppPublicReadToken(userId: string, appId: string, token?: string): Promise<number> {
    if (token) {
      const tokenHash = createHash('sha256').update(token).digest('hex');
      await this._run('DELETE FROM app_public_read_tokens WHERE user_id = ? AND app_id = ? AND token = ?', [userId, appId, tokenHash]);
      await this._run('DELETE FROM app_public_read_tokens WHERE user_id = ? AND app_id = ? AND token = ?', [userId, appId, token]);
      return 1;
    }
    await this._run('DELETE FROM app_public_read_tokens WHERE user_id = ? AND app_id = ?', [userId, appId]);
    return 1;
  }

  appBackendQueuePush(userId: string, appId: string, queueName: string, payload: string): Promise<void> {
    const id = uuid();
    return this._run(
      'INSERT INTO app_backend_queue (id, user_id, app_id, queue_name, payload, created_at) VALUES (?, ?, ?, ?, ?, NOW())',
      [id, userId, appId, queueName, payload],
    );
  }

  async appBackendQueuePop(userId: string, appId: string, queueName: string): Promise<string | null> {
    const row = await this.queryOne<{ id: string; payload: string }>(
      'SELECT id, payload FROM app_backend_queue WHERE user_id = ? AND app_id = ? AND queue_name = ? ORDER BY created_at ASC LIMIT 1',
      [userId, appId, queueName],
    );
    if (!row) return null;
    await this._run('DELETE FROM app_backend_queue WHERE id = ?', [row.id]);
    return row.payload;
  }

  appBackendQueueLen(userId: string, appId: string, queueName: string): Promise<number> {
    return this.queryOne<{ c: number }>(
      'SELECT COUNT(*) AS c FROM app_backend_queue WHERE user_id = ? AND app_id = ? AND queue_name = ?',
      [userId, appId, queueName],
    ).then((r) => r?.c ?? 0);
  }

  async insertEmails(
    userId: string,
    emails: {
      uid: number;
      messageId?: string;
      from: string;
      to?: string;
      subject: string;
      date?: string;
      text?: string;
      unseen?: boolean;
    }[],
  ): Promise<void> {
    for (const e of emails) {
      await this._run(
        `INSERT INTO emails (user_id, uid, message_id, from_addr, to_addr, subject, date, text, unseen, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
         ON DUPLICATE KEY UPDATE message_id = VALUES(message_id), from_addr = VALUES(from_addr), to_addr = VALUES(to_addr),
         subject = VALUES(subject), date = VALUES(date), text = VALUES(text), unseen = VALUES(unseen)`,
        [
          userId,
          e.uid,
          e.messageId ?? null,
          e.from,
          e.to ?? null,
          e.subject,
          e.date ?? null,
          e.text ?? null,
          e.unseen ? 1 : 0,
        ],
      );
    }
  }

  getEmailsByUser(
    userId: string,
    limit = 50,
  ): Promise<
    { uid: number; messageId?: string; from: string; to?: string; subject: string; date?: string; text?: string; unseen: boolean }[]
  > {
    return this.query<{
      uid: number;
      message_id: string | null;
      from_addr: string;
      to_addr: string | null;
      subject: string;
      date: string | null;
      text: string | null;
      unseen: number;
    }>(
      'SELECT uid, message_id, from_addr, to_addr, subject, date, text, unseen FROM emails WHERE user_id = ? ORDER BY date DESC, uid DESC LIMIT ?',
      [userId, limit],
    ).then((rows) =>
      rows.map((r) => ({
        uid: r.uid,
        messageId: r.message_id ?? undefined,
        from: r.from_addr,
        to: r.to_addr ?? undefined,
        subject: r.subject,
        date: r.date ?? undefined,
        text: r.text ?? undefined,
        unseen: r.unseen === 1,
      })),
    );
  }

  getEmailByUid(
    userId: string,
    uid: number,
  ): Promise<{ uid: number; from: string; to?: string; subject: string; date?: string; text?: string; unseen: boolean } | null> {
    return this.queryOne<{
      uid: number;
      from_addr: string;
      to_addr: string | null;
      subject: string;
      date: string | null;
      text: string | null;
      unseen: number;
    }>('SELECT uid, from_addr, to_addr, subject, date, text, unseen FROM emails WHERE user_id = ? AND uid = ?', [
      userId,
      uid,
    ]).then((row) =>
      row
        ? {
            uid: row.uid,
            from: row.from_addr,
            to: row.to_addr ?? undefined,
            subject: row.subject,
            date: row.date ?? undefined,
            text: row.text ?? undefined,
            unseen: row.unseen === 1,
          }
        : null,
    );
  }

  // ── WhatsApp 消息（R052）────────────────────────────────────

  insertWhatsAppMessage(
    userId: string,
    msg: { id: string; messageId?: string; fromJid: string; toJid?: string; text?: string; timestamp?: number; isGroup?: boolean },
  ): Promise<void> {
    return this._run(
      `INSERT INTO whatsapp_messages (id, user_id, message_id, from_jid, to_jid, text, timestamp, is_group, unseen, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NOW())
       ON DUPLICATE KEY UPDATE id = id`,
      [
        msg.id,
        userId,
        msg.messageId ?? null,
        msg.fromJid,
        msg.toJid ?? null,
        msg.text ?? null,
        msg.timestamp ?? null,
        msg.isGroup ? 1 : 0,
      ],
    );
  }

  getWhatsAppMessagesByUser(
    userId: string,
    limit = 50,
  ): Promise<{ id: string; messageId?: string; fromJid: string; toJid?: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }[]> {
    return this._query<{
      id: string;
      message_id: string | null;
      from_jid: string;
      to_jid: string | null;
      text: string | null;
      timestamp: number | null;
      is_group: number;
      unseen: number;
      created_at: string;
    }>(
      'SELECT id, message_id, from_jid, to_jid, text, timestamp, is_group, unseen, created_at FROM whatsapp_messages WHERE user_id = ? ORDER BY timestamp DESC, created_at DESC LIMIT ?',
      [userId, limit],
    ).then((rows) =>
      rows.map((r) => ({
        id: r.id,
        messageId: r.message_id ?? undefined,
        fromJid: r.from_jid,
        toJid: r.to_jid ?? undefined,
        text: r.text ?? undefined,
        timestamp: r.timestamp ?? undefined,
        isGroup: r.is_group === 1,
        unseen: r.unseen === 1,
        createdAt: r.created_at,
      })),
    );
  }

  // ── Channel Messages (Telegram / Discord / Slack 等) ─────

  async insertChannelMessage(
    userId: string,
    msg: { id: string; channel: string; channelMessageId?: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup?: boolean },
  ): Promise<void> {
    await this._run(
      `INSERT INTO channel_messages (id, user_id, channel, channel_message_id, from_id, from_name, chat_id, text, timestamp, is_group, unseen, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NOW())
       ON DUPLICATE KEY UPDATE id = id`,
      [msg.id, userId, msg.channel, msg.channelMessageId ?? null, msg.fromId, msg.fromName ?? null, msg.chatId ?? null, msg.text ?? null, msg.timestamp ?? null, msg.isGroup ? 1 : 0],
    );
  }

  async getChannelMessagesByUser(
    userId: string,
    channel: string,
    limit = 50,
  ): Promise<{ id: string; channelMessageId?: string; fromId: string; fromName?: string; chatId?: string; text?: string; timestamp?: number; isGroup: boolean; unseen: boolean; createdAt: string }[]> {
    return this._query<{
      id: string; channel_message_id: string | null; from_id: string; from_name: string | null; chat_id: string | null; text: string | null; timestamp: number | null; is_group: number; unseen: number; created_at: string;
    }>(
      'SELECT id, channel_message_id, from_id, from_name, chat_id, text, timestamp, is_group, unseen, created_at FROM channel_messages WHERE user_id = ? AND channel = ? ORDER BY timestamp DESC, created_at DESC LIMIT ?',
      [userId, channel, limit],
    ).then((rows) =>
      rows.map((r) => ({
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
      })),
    );
  }

  // ── X Board (任务看板) ────────────────────────────────────

  async listBoardItems(userId: string): Promise<{ id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }[]> {
    return this.query<{ id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }>(
      'SELECT id, title, description, status, priority, sort_order, created_at, updated_at FROM x_board_items WHERE user_id = ? ORDER BY sort_order ASC, created_at DESC',
      [userId],
    );
  }

  async getBoardItem(id: string): Promise<{ id: string; user_id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string } | undefined> {
    return this.queryOne<{ id: string; user_id: string; title: string; description: string | null; status: string; priority: string; sort_order: number; created_at: string; updated_at: string }>(
      'SELECT * FROM x_board_items WHERE id = ?',
      [id],
    ).then((r) => r ?? undefined);
  }

  async insertBoardItem(item: { id: string; user_id: string; title: string; description?: string; status: string; priority: string; sort_order?: number; source_id?: string }): Promise<void> {
    await this._run(
      'INSERT INTO x_board_items (id, user_id, title, description, status, priority, sort_order, source_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [item.id, item.user_id, item.title, item.description ?? null, item.status, item.priority, item.sort_order ?? 0, item.source_id ?? null],
    );
  }

  async getBoardItemBySourceId(userId: string, sourceId: string): Promise<{ id: string } | undefined> {
    return this.queryOne<{ id: string }>('SELECT id FROM x_board_items WHERE user_id = ? AND source_id = ?', [userId, sourceId]).then((r) => r ?? undefined);
  }

  async updateBoardItem(id: string, fields: { title?: string; description?: string; status?: string; priority?: string; sort_order?: number }): Promise<void> {
    const sets: string[] = ['updated_at = NOW()'];
    const params: (string | number | null)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); params.push(fields.title); }
    if (fields.description !== undefined) { sets.push('description = ?'); params.push(fields.description); }
    if (fields.status !== undefined) { sets.push('status = ?'); params.push(fields.status); }
    if (fields.priority !== undefined) { sets.push('priority = ?'); params.push(fields.priority); }
    if (fields.sort_order !== undefined) { sets.push('sort_order = ?'); params.push(fields.sort_order); }
    params.push(id);
    await this._run(`UPDATE x_board_items SET ${sets.join(', ')} WHERE id = ?`, params);
  }

  async deleteBoardItem(id: string): Promise<void> {
    await this._run('DELETE FROM x_board_items WHERE id = ?', [id]);
  }

  // ── Prompt Templates ────────────────────────────────────────

  async insertPromptTemplate(template: {
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  }): Promise<void> {
    await this._run(
      'INSERT INTO prompt_templates (id, user_id, name, content, category, description, variables, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [template.id, template.user_id, template.name, template.content, template.category, template.description, template.variables, template.created_at, template.updated_at],
    );
  }

  async listPromptTemplatesByUser(userId: string): Promise<{
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  }[]> {
    return await this._query(
      'SELECT * FROM prompt_templates WHERE user_id = ? ORDER BY updated_at DESC',
      [userId],
    );
  }

  async getPromptTemplate(id: string, userId: string): Promise<{
    id: string; user_id: string; name: string; content: string;
    category: string | null; description: string | null; variables: string | null; created_at: number; updated_at: number;
  } | undefined> {
    const rows = await this._query(
      'SELECT * FROM prompt_templates WHERE id = ? AND user_id = ?',
      [id, userId],
    );
    return rows[0] as any;
  }

  async updatePromptTemplate(id: string, userId: string, fields: {
    name?: string; content?: string; category?: string | null; description?: string | null; variables?: string | null;
  }): Promise<void> {
    const sets: string[] = ['updated_at = ?'];
    const params: (string | number | null)[] = [Date.now()];
    if (fields.name !== undefined) { sets.push('name = ?'); params.push(fields.name); }
    if (fields.content !== undefined) { sets.push('content = ?'); params.push(fields.content); }
    if (fields.category !== undefined) { sets.push('category = ?'); params.push(fields.category ?? null); }
    if (fields.description !== undefined) { sets.push('description = ?'); params.push(fields.description ?? null); }
    if (fields.variables !== undefined) { sets.push('variables = ?'); params.push(fields.variables ?? null); }
    params.push(id, userId);
    await this._run(`UPDATE prompt_templates SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, params);
  }

  async deletePromptTemplate(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM prompt_templates WHERE id = ? AND user_id = ?', [id, userId]);
  }

  // ── System Prompts ────────────────────────────────────────

  async upsertSystemPrompt(prompt: {
    id: string; mode: string; content: string; enabled: boolean; created_by: string | null; created_at: number; updated_at: number;
  }): Promise<void> {
    await this._run(
      `INSERT INTO system_prompts (id, mode, content, enabled, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE content=VALUES(content), enabled=VALUES(enabled), updated_at=VALUES(updated_at)`,
      [prompt.id, prompt.mode, prompt.content, prompt.enabled ? 1 : 0, prompt.created_by, prompt.created_at, prompt.updated_at],
    );
  }

  async listSystemPrompts(): Promise<{
    id: string; mode: string; content: string; enabled: number; created_by: string | null; created_at: number; updated_at: number;
  }[]> {
    return await this._query('SELECT * FROM system_prompts ORDER BY mode ASC');
  }

  async getSystemPromptByMode(mode: string): Promise<{
    id: string; mode: string; content: string; enabled: number; created_by: string | null; created_at: number; updated_at: number;
  } | undefined> {
    const rows = await this._query('SELECT * FROM system_prompts WHERE mode = ?', [mode]);
    return rows[0] as any;
  }

  async deleteSystemPrompt(id: string): Promise<void> {
    await this._run('DELETE FROM system_prompts WHERE id = ?', [id]);
  }

  // ── Notifications ─────────────────────────────────────────────

  async createNotification(params: {
    id?: string;
    userId: string;
    type?: string;
    title: string;
    body?: string | null;
    link?: string | null;
    expiresAt?: number | null;
  }): Promise<NotificationRow> {
    const id = params.id ?? uuid();
    const now = Date.now();
    await this._run(
      'INSERT INTO notifications (id, user_id, type, title, body, link, `read`, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)',
      [id, params.userId, params.type ?? 'info', params.title, params.body ?? null, params.link ?? null, now, params.expiresAt ?? null],
    );
    const rows = await this._query<NotificationRow>('SELECT * FROM notifications WHERE id = ?', [id]);
    return rows[0];
  }

  async getNotifications(userId: string, options?: { limit?: number; includeRead?: boolean }): Promise<NotificationRow[]> {
    const limit = options?.limit ?? 50;
    if (options?.includeRead) {
      return await this._query(
        'SELECT * FROM notifications WHERE user_id = ? AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?',
        [userId, Date.now(), limit],
      );
    }
    return await this._query(
      'SELECT * FROM notifications WHERE user_id = ? AND `read` = 0 AND (expires_at IS NULL OR expires_at > ?) ORDER BY created_at DESC LIMIT ?',
      [userId, Date.now(), limit],
    );
  }

  async getUnreadNotificationCount(userId: string): Promise<number> {
    const rows = await this._query<{ count: number }>(
      'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND `read` = 0 AND (expires_at IS NULL OR expires_at > ?)',
      [userId, Date.now()],
    );
    return rows[0]?.count ?? 0;
  }

  async markNotificationRead(id: string, userId: string): Promise<void> {
    await this._run('UPDATE notifications SET `read` = 1 WHERE id = ? AND user_id = ?', [id, userId]);
  }

  async markAllNotificationsRead(userId: string): Promise<void> {
    await this._run('UPDATE notifications SET `read` = 1 WHERE user_id = ? AND `read` = 0', [userId]);
  }

  async deleteNotification(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM notifications WHERE id = ? AND user_id = ?', [id, userId]);
  }

  // ── Calendar Events ─────────────────────────────────────────────

  async createCalendarEvent(params: {
    id?: string; userId: string; title: string; description?: string | null;
    startTime: number; endTime?: number | null; allDay?: boolean; color?: string;
  }): Promise<{
    id: string; user_id: string; title: string; description: string | null;
    start_time: number; end_time: number | null; all_day: number; color: string;
    created_at: string; updated_at: string;
  }> {
    const id = params.id ?? uuid();
    const color = params.color ?? '#6366f1';
    const allDay = params.allDay ? 1 : 0;
    await this._run(
      'INSERT INTO calendar_events (id, user_id, title, description, start_time, end_time, all_day, color) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, params.userId, params.title, params.description ?? null, params.startTime, params.endTime ?? null, allDay, color],
    );
    const rows = await this._query<{
      id: string; user_id: string; title: string; description: string | null;
      start_time: number; end_time: number | null; all_day: number; color: string;
      created_at: string; updated_at: string;
    }>('SELECT * FROM calendar_events WHERE id = ?', [id]);
    return rows[0];
  }

  async listCalendarEvents(userId: string, options?: { year?: number; month?: number; startTime?: number; endTime?: number }): Promise<{
    id: string; user_id: string; title: string; description: string | null;
    start_time: number; end_time: number | null; all_day: number; color: string;
    created_at: string; updated_at: string;
  }[]> {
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
    return this._query(
      `SELECT * FROM calendar_events WHERE ${conditions.join(' AND ')} ORDER BY start_time ASC`,
      args,
    );
  }

  async getCalendarEvent(id: string, userId: string): Promise<{
    id: string; user_id: string; title: string; description: string | null;
    start_time: number; end_time: number | null; all_day: number; color: string;
    created_at: string; updated_at: string;
  } | undefined> {
    const rows = await this._query(
      'SELECT * FROM calendar_events WHERE id = ? AND user_id = ?',
      [id, userId],
    );
    return rows[0] as any;
  }

  async updateCalendarEvent(id: string, userId: string, fields: {
    title?: string; description?: string | null; startTime?: number; endTime?: number | null; allDay?: boolean; color?: string;
  }): Promise<{
    id: string; user_id: string; title: string; description: string | null;
    start_time: number; end_time: number | null; all_day: number; color: string;
    created_at: string; updated_at: string;
  } | undefined> {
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
    await this._run(`UPDATE calendar_events SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    return this.getCalendarEvent(id, userId);
  }

  async deleteCalendarEvent(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM calendar_events WHERE id = ? AND user_id = ?', [id, userId]);
  }

  // ── Quick Notes ────────────────────────────────────────────────

  async createQuickNote(params: {
    id?: string; userId: string; title?: string; content?: string; color?: string; pinned?: boolean;
  }): Promise<{ id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string }> {
    const id = params.id ?? uuid();
    await this._run(
      'INSERT INTO quick_notes (id, user_id, title, content, color, pinned) VALUES (?, ?, ?, ?, ?, ?)',
      [id, params.userId, params.title ?? '', params.content ?? '', params.color ?? '#fef3c7', params.pinned ? 1 : 0],
    );
    const rows = await this._query<QuickNoteRow>('SELECT * FROM quick_notes WHERE id = ?', [id]);
    return rows[0];
  }

  async listQuickNotes(userId: string): Promise<{ id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string }[]> {
    return this._query<QuickNoteRow>('SELECT * FROM quick_notes WHERE user_id = ? ORDER BY pinned DESC, updated_at DESC', [userId]);
  }

  async updateQuickNote(id: string, userId: string, fields: {
    title?: string; content?: string; color?: string; pinned?: boolean;
  }): Promise<{ id: string; user_id: string; title: string; content: string; color: string; pinned: number; created_at: string; updated_at: string } | undefined> {
    const sets: string[] = [];
    const args: (string | number)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.content !== undefined) { sets.push('content = ?'); args.push(fields.content); }
    if (fields.color !== undefined) { sets.push('color = ?'); args.push(fields.color); }
    if (fields.pinned !== undefined) { sets.push('pinned = ?'); args.push(fields.pinned ? 1 : 0); }
    if (sets.length === 0) {
      const rows = await this._query<QuickNoteRow>('SELECT * FROM quick_notes WHERE id = ? AND user_id = ?', [id, userId]);
      return rows[0];
    }
    args.push(id, userId);
    await this._run(`UPDATE quick_notes SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    const rows = await this._query<QuickNoteRow>('SELECT * FROM quick_notes WHERE id = ? AND user_id = ?', [id, userId]);
    return rows[0];
  }

  async deleteQuickNote(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM quick_notes WHERE id = ? AND user_id = ?', [id, userId]);
  }

  // ── Bookmarks ───────────────────────────────────────────────

  async createBookmark(params: {
    id?: string; userId: string; title: string; url: string; description?: string; folder?: string; tags?: string[]; favicon?: string;
  }): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string }> {
    const id = params.id ?? uuid();
    await this._run(
      'INSERT INTO bookmarks (id, user_id, title, url, description, folder, tags, favicon) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [id, params.userId, params.title, params.url, params.description ?? null, params.folder ?? '/', JSON.stringify(params.tags ?? []), params.favicon ?? null],
    );
    const rows = await this._query('SELECT * FROM bookmarks WHERE id = ?', [id]);
    const row = rows[0] as any;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  async listBookmarks(userId: string, options?: { folder?: string; search?: string }): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string }[]> {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.folder) { conditions.push('folder = ?'); args.push(options.folder); }
    if (options?.search) { conditions.push('(title LIKE ? OR url LIKE ?)'); const q = `%${options.search}%`; args.push(q, q); }
    const rows = await this._query(`SELECT * FROM bookmarks WHERE ${conditions.join(' AND ')} ORDER BY title ASC`, args);
    return (rows as any[]).map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  async getBookmark(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } | undefined> {
    const rows = await this._query('SELECT * FROM bookmarks WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows[0]) return undefined;
    const row = rows[0] as any;
    return { ...row, tags: row.tags ? JSON.parse(row.tags) : [] };
  }

  async updateBookmark(id: string, userId: string, fields: {
    title?: string; url?: string; description?: string | null; folder?: string; tags?: string[]; favicon?: string | null;
  }): Promise<{ id: string; user_id: string; title: string; url: string; description: string | null; folder: string; tags: string[]; favicon: string | null; created_at: string; updated_at: string } | undefined> {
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
    await this._run(`UPDATE bookmarks SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    return this.getBookmark(id, userId);
  }

  async deleteBookmark(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM bookmarks WHERE id = ? AND user_id = ?', [id, userId]);
  }

  // ── Heartbeat Findings ─────────────────────────────────────────

  async createHeartbeatFinding(params: {
    id?: string; userId: string; runAt: string; findings: string; summary?: string;
  }): Promise<{ id: string; user_id: string; run_at: string; findings: string; summary: string | null; notification_sent: number; created_at: string }> {
    const id = params.id ?? uuid();
    await this._run(
      'INSERT INTO heartbeat_findings (id, user_id, run_at, findings, summary, notification_sent) VALUES (?, ?, ?, ?, ?, 0)',
      [id, params.userId, params.runAt, params.findings, params.summary ?? null],
    );
    const rows = await this._query('SELECT * FROM heartbeat_findings WHERE id = ?', [id]);
    return rows[0] as any;
  }

  async listHeartbeatFindings(userId: string, limit = 20): Promise<{ id: string; user_id: string; run_at: string; findings: string; summary: string | null; notification_sent: number; created_at: string }[]> {
    const rows = await this._query(
      'SELECT * FROM heartbeat_findings WHERE user_id = ? ORDER BY run_at DESC LIMIT ?',
      [userId, limit],
    );
    return rows as any[];
  }

  async markHeartbeatFindingNotified(id: string): Promise<void> {
    await this._run('UPDATE heartbeat_findings SET notification_sent = 1 WHERE id = ?', [id]);
  }

  // ── Heartbeat Checklist ───────────────────────────────────────

  async getHeartbeatChecklist(userId: string): Promise<{ user_id: string; content: string; updated_at: string } | undefined> {
    const rows = await this._query('SELECT * FROM heartbeat_checklist WHERE user_id = ?', [userId]);
    if (rows[0]) return rows[0] as any;
    const defaultRows = await this._query('SELECT * FROM heartbeat_checklist WHERE user_id = ?', ['default']);
    return defaultRows[0] as any;
  }

  async setHeartbeatChecklist(userId: string, content: string): Promise<{ user_id: string; content: string; updated_at: string }> {
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await this._run(
      `INSERT INTO heartbeat_checklist (user_id, content, updated_at) VALUES (?, ?, ?)
       ON DUPLICATE KEY UPDATE content = VALUES(content), updated_at = VALUES(updated_at)`,
      [userId, content, now],
    );
    return { user_id: userId, content, updated_at: now };
  }

  // ── Decision Journals ─────────────────────────────────────────

  async createDecisionJournal(params: {
    id?: string; userId: string; title: string; context?: string; decisionText: string;
    rationale?: string; alternatives?: string[]; tags?: string[]; followUpAt?: string;
  }): Promise<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string }> {
    const id = params.id ?? uuid();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await this._run(
      `INSERT INTO decision_journals (id, user_id, title, context, decision_text, rationale, alternatives, tags, status, follow_up_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?, ?, ?)`,
      [id, params.userId, params.title, params.context ?? null, params.decisionText,
        params.rationale ?? null, JSON.stringify(params.alternatives ?? []),
        JSON.stringify(params.tags ?? []), params.followUpAt ?? null, now, now],
    );
    return (await this.getDecisionJournal(id, params.userId))!;
  }

  async listDecisionJournals(userId: string, options?: { status?: string; search?: string }): Promise<Array<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string }>> {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.search) { conditions.push('(title LIKE ? OR decision_text LIKE ? OR rationale LIKE ?)'); const q = `%${options.search}%`; args.push(q, q, q); }
    const rows = await this._query(`SELECT * FROM decision_journals WHERE ${conditions.join(' AND ')} ORDER BY created_at DESC`, args);
    return (rows as any[]).map(r => ({
      ...r,
      alternatives: r.alternatives ? JSON.parse(r.alternatives) : [],
      tags: r.tags ? JSON.parse(r.tags) : [],
    }));
  }

  async getDecisionJournal(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } | undefined> {
    const rows = await this._query('SELECT * FROM decision_journals WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows[0]) return undefined;
    const r = rows[0] as any;
    return { ...r, alternatives: r.alternatives ? JSON.parse(r.alternatives) : [], tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async updateDecisionJournal(id: string, userId: string, fields: {
    title?: string; context?: string | null; decisionText?: string; rationale?: string | null;
    alternatives?: string[]; outcome?: string | null; outcomePositive?: boolean | null;
    tags?: string[]; status?: string; followUpAt?: string | null;
  }): Promise<{ id: string; user_id: string; title: string; context: string | null; decision_text: string; rationale: string | null; alternatives: string[]; outcome: string | null; outcome_positive: number | null; tags: string[]; status: string; follow_up_at: string | null; created_at: string; updated_at: string } | undefined> {
    const sets: string[] = ['updated_at = NOW()'];
    const args: (string | null)[] = [];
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
    await this._run(`UPDATE decision_journals SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    return this.getDecisionJournal(id, userId);
  }

  async deleteDecisionJournal(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM decision_journals WHERE id = ? AND user_id = ?', [id, userId]);
  }

  async getDecisionJournalsForFollowUp(userId: string): Promise<Array<{ id: string; title: string; follow_up_at: string | null; created_at: string }>> {
    const rows = await this._query(
      `SELECT id, title, follow_up_at, created_at FROM decision_journals
       WHERE user_id = ? AND status = 'open' AND follow_up_at IS NOT NULL AND follow_up_at <= NOW()
       ORDER BY follow_up_at ASC`,
      [userId],
    );
    return rows as any[];
  }

  // ── Delegations ──────────────────────────────────────────────

  async createDelegation(params: {
    id?: string; userId: string; title: string; description?: string;
    delegatedTo: string; dueAt?: string; source?: string; tags?: string[];
  }): Promise<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string }> {
    const id = params.id ?? uuid();
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    await this._run(
      `INSERT INTO delegations (id, user_id, title, description, delegated_to, due_at, last_checked_at, status, follow_up_count, notes, source, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, NULL, 'waiting', 0, NULL, ?, ?, ?, ?)`,
      [id, params.userId, params.title, params.description ?? null, params.delegatedTo,
        params.dueAt ?? null, params.source ?? null, JSON.stringify(params.tags ?? []), now, now],
    );
    return (await this.getDelegation(id, params.userId))!;
  }

  async listDelegations(userId: string, options?: { status?: string; search?: string }): Promise<Array<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string }>> {
    const conditions = ['user_id = ?'];
    const args: string[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.search) { conditions.push('(title LIKE ? OR delegated_to LIKE ? OR description LIKE ?)'); const q = `%${options.search}%`; args.push(q, q, q); }
    const rows = await this._query(`SELECT * FROM delegations WHERE ${conditions.join(' AND ')} ORDER BY due_at ASC, created_at DESC`, args);
    return (rows as any[]).map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  async getDelegation(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    const rows = await this._query('SELECT * FROM delegations WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows[0]) return undefined;
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async updateDelegation(id: string, userId: string, fields: {
    title?: string; description?: string | null; delegatedTo?: string; dueAt?: string | null;
    status?: string; notes?: string | null; tags?: string[];
  }): Promise<{ id: string; user_id: string; title: string; description: string | null; delegated_to: string; due_at: string | null; last_checked_at: string | null; status: string; follow_up_count: number; notes: string | null; source: string | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    const sets: string[] = ['updated_at = NOW()'];
    const args: (string | null)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.description !== undefined) { sets.push('description = ?'); args.push(fields.description); }
    if (fields.delegatedTo !== undefined) { sets.push('delegated_to = ?'); args.push(fields.delegatedTo); }
    if (fields.dueAt !== undefined) { sets.push('due_at = ?'); args.push(fields.dueAt); }
    if (fields.status !== undefined) { sets.push('status = ?'); args.push(fields.status); }
    if (fields.notes !== undefined) { sets.push('notes = ?'); args.push(fields.notes); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    args.push(id, userId);
    await this._run(`UPDATE delegations SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    return this.getDelegation(id, userId);
  }

  async deleteDelegation(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM delegations WHERE id = ? AND user_id = ?', [id, userId]);
  }

  async getDelegationsForFollowUp(userId: string): Promise<Array<{ id: string; title: string; delegated_to: string; due_at: string | null; created_at: string }>> {
    const rows = await this._query(
      `SELECT id, title, delegated_to, due_at, created_at FROM delegations
       WHERE user_id = ? AND status = 'waiting' AND due_at IS NOT NULL AND due_at <= NOW()
       ORDER BY due_at ASC`,
      [userId],
    );
    return rows as any[];
  }

  // ── Weekly Plans ────────────────────────────────────────────

  async createWeeklyPlan(params: {
    userId: string; title: string; weekStart: string; weekEnd: string;
    goals?: string[]; tags?: string[];
  }): Promise<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string }> {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await this._run(
      `INSERT INTO weekly_plans (id, user_id, title, week_start, week_end, status, goals, tags)
       VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`,
      [id, params.userId, params.title, params.weekStart, params.weekEnd,
       params.goals ? JSON.stringify(params.goals) : null,
       params.tags ? JSON.stringify(params.tags) : null],
    );
    const row = await this.getWeeklyPlan(id, params.userId);
    return row!;
  }

  async listWeeklyPlans(userId: string, options?: { status?: string; year?: number }): Promise<Array<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string }>> {
    const conditions = ['user_id = ?'];
    const args: (string | number)[] = [userId];
    if (options?.status) { conditions.push('status = ?'); args.push(options.status); }
    if (options?.year) { conditions.push('YEAR(week_start) = ?'); args.push(options.year); }
    const rows = await this._query(`SELECT * FROM weekly_plans WHERE ${conditions.join(' AND ')} ORDER BY week_start DESC`, args);
    return (rows as any[]).map(r => ({ ...r, goals: r.goals ? JSON.parse(r.goals) : [], tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  async getWeeklyPlan(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    const rows = await this._query('SELECT * FROM weekly_plans WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows[0]) return undefined;
    const r = rows[0] as any;
    return { ...r, goals: r.goals ? JSON.parse(r.goals) : [], tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async updateWeeklyPlan(id: string, userId: string, fields: {
    title?: string; weekStart?: string; weekEnd?: string; status?: string;
    goals?: string[]; reflection?: string | null; rating?: number | null; tags?: string[];
  }): Promise<{ id: string; user_id: string; title: string; week_start: string; week_end: string; status: string; goals: string[]; reflection: string | null; rating: number | null; tags: string[]; created_at: string; updated_at: string } | undefined> {
    const sets: string[] = ['updated_at = NOW()'];
    const args: (string | number | null)[] = [];
    if (fields.title !== undefined) { sets.push('title = ?'); args.push(fields.title); }
    if (fields.weekStart !== undefined) { sets.push('week_start = ?'); args.push(fields.weekStart); }
    if (fields.weekEnd !== undefined) { sets.push('week_end = ?'); args.push(fields.weekEnd); }
    if (fields.status !== undefined) { sets.push('status = ?'); args.push(fields.status); }
    if (fields.goals !== undefined) { sets.push('goals = ?'); args.push(JSON.stringify(fields.goals)); }
    if (fields.reflection !== undefined) { sets.push('reflection = ?'); args.push(fields.reflection); }
    if (fields.rating !== undefined) { sets.push('rating = ?'); args.push(fields.rating ?? null); }
    if (fields.tags !== undefined) { sets.push('tags = ?'); args.push(JSON.stringify(fields.tags)); }
    args.push(id, userId);
    await this._run(`UPDATE weekly_plans SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    return this.getWeeklyPlan(id, userId);
  }

  async deleteWeeklyPlan(id: string, userId: string): Promise<void> {
    await this._run('DELETE FROM weekly_plan_entries WHERE plan_id = ?', [id]);
    await this._run('DELETE FROM weekly_plans WHERE id = ? AND user_id = ?', [id, userId]);
  }

  async upsertWeeklyPlanEntry(params: {
    planId: string; userId: string; date: string; completed?: boolean; notes?: string;
  }): Promise<{ id: string; plan_id: string; user_id: string; date: string; completed: boolean; notes: string | null; created_at: string; updated_at: string }> {
    const existing = await this._query<WeeklyPlanEntryRow>('SELECT * FROM weekly_plan_entries WHERE plan_id = ? AND date = ?', [params.planId, params.date]);
    if (existing[0]) {
      const sets: string[] = ['updated_at = NOW()'];
      const args: (string | number | null)[] = [];
      if (params.completed !== undefined) { sets.push('completed = ?'); args.push(params.completed ? 1 : 0); }
      if (params.notes !== undefined) { sets.push('notes = ?'); args.push(params.notes ?? null); }
      args.push(existing[0].id);
      await this._run(`UPDATE weekly_plan_entries SET ${sets.join(', ')} WHERE id = ?`, args);
      return { ...existing[0], completed: params.completed ?? !!existing[0].completed, notes: params.notes !== undefined ? (params.notes ?? null) : existing[0].notes };
    }
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await this._run(
      `INSERT INTO weekly_plan_entries (id, plan_id, user_id, date, completed, notes) VALUES (?, ?, ?, ?, ?, ?)`,
      [id, params.planId, params.userId, params.date, params.completed ? 1 : 0, params.notes ?? null],
    );
    const rows = await this._query('SELECT * FROM weekly_plan_entries WHERE id = ?', [id]);
    const r = rows[0] as any;
    return { ...r, completed: !!r.completed };
  }

  async listWeeklyPlanEntries(planId: string): Promise<Array<{ id: string; plan_id: string; user_id: string; date: string; completed: boolean; notes: string | null; created_at: string; updated_at: string }>> {
    const rows = await this._query('SELECT * FROM weekly_plan_entries WHERE plan_id = ? ORDER BY date ASC', [planId]);
    return (rows as any[]).map(r => ({ ...r, completed: !!r.completed }));
  }

  // ── Reading List ───────────────────────────────────────────────────────────
  async createReadingItem(params: {
    userId: string; title: string; author?: string; url?: string;
    notes?: string; priority?: string; status?: string; rating?: number; tags?: string[]; source?: string;
  }): Promise<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string; status: string; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string }> {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await this._run(
      'INSERT INTO reading_list (id, user_id, title, author, url, notes, priority, status, rating, tags, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, params.userId, params.title, params.author ?? null, params.url ?? null, params.notes ?? null, params.priority ?? null, params.status ?? null, params.rating ?? null, params.tags ? JSON.stringify(params.tags) : null, params.source ?? null],
    );
    const rows = await this._query('SELECT * FROM reading_list WHERE id = ?', [id]);
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async listReadingItems(userId: string, _options?: { status?: string; search?: string }): Promise<Array<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string | null; status: string | null; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string }>> {
    let sql = 'SELECT * FROM reading_list WHERE user_id = ?';
    const args: any[] = [userId];
    if (_options?.status) { sql += ' AND status = ?'; args.push(_options.status); }
    sql += ' ORDER BY created_at DESC';
    const rows = await this._query(sql, args) as any[];
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  async getReadingItem(id: string, userId: string): Promise<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string | null; status: string | null; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } | null> {
    const rows = await this._query('SELECT * FROM reading_list WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows.length) return null;
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async updateReadingItem(id: string, userId: string, params: Partial<{
    title: string; author: string | null; url: string | null; notes: string | null;
    priority: string | null; status: string | null; rating: number | null; tags: string[]; source: string | null;
  }>): Promise<{ id: string; user_id: string; title: string; author: string | null; url: string | null; notes: string | null; priority: string | null; status: string | null; rating: number | null; tags: string[]; source: string | null; created_at: string; updated_at: string } | null> {
    const existing = await this._query('SELECT * FROM reading_list WHERE id = ? AND user_id = ?', [id, userId]);
    if (!existing.length) return null;
    const sets: string[] = []; const args: any[] = [];
    if (params.title !== undefined) { sets.push('title = ?'); args.push(params.title); }
    if (params.author !== undefined) { sets.push('author = ?'); args.push(params.author); }
    if (params.url !== undefined) { sets.push('url = ?'); args.push(params.url); }
    if (params.notes !== undefined) { sets.push('notes = ?'); args.push(params.notes); }
    if (params.priority !== undefined) { sets.push('priority = ?'); args.push(params.priority); }
    if (params.status !== undefined) { sets.push('status = ?'); args.push(params.status); }
    if (params.rating !== undefined) { sets.push('rating = ?'); args.push(params.rating); }
    if (params.tags !== undefined) { sets.push('tags = ?'); args.push(params.tags ? JSON.stringify(params.tags) : null); }
    if (params.source !== undefined) { sets.push('source = ?'); args.push(params.source); }
    if (sets.length > 0) {
      args.push(id, userId);
      await this._run(`UPDATE reading_list SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    }
    const rows = await this._query('SELECT * FROM reading_list WHERE id = ?', [id]);
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async deleteReadingItem(id: string, userId: string): Promise<boolean> {
    const existing = await this._queryOne<{ id: string }>(
      'SELECT id FROM reading_list WHERE id = ? AND user_id = ?',
      [id, userId],
    );
    if (!existing) return false;
    await this._run('DELETE FROM reading_list WHERE id = ? AND user_id = ?', [id, userId]);
    return true;
  }

  // ── Changelog ─────────────────────────────────────────────────────────────
  async createChangelogEntry(params: {
    userId: string; version: string; title: string; titleEn?: string;
    content: string; contentEn?: string; tags?: string[]; releasedAt?: string;
  }): Promise<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string }> {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    await this._run(
      'INSERT INTO changelog (id, user_id, version, title, title_en, content, content_en, tags, released_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [id, params.userId, params.version, params.title, params.titleEn ?? null, params.content, params.contentEn ?? null, params.tags ? JSON.stringify(params.tags) : null, params.releasedAt ?? null],
    );
    const rows = await this._query('SELECT * FROM changelog WHERE id = ?', [id]);
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async listChangelogEntries(userId: string, options?: { year?: number }): Promise<Array<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string }>> {
    let sql = 'SELECT * FROM changelog WHERE user_id = ?';
    const args: any[] = [userId];
    if (options?.year) { sql += ' AND strftime(\'%Y\', released_at) = ?'; args.push(String(options.year)); }
    sql += ' ORDER BY released_at DESC, created_at DESC';
    const rows = await this._query(sql, args) as any[];
    return rows.map(r => ({ ...r, tags: r.tags ? JSON.parse(r.tags) : [] }));
  }

  async getChangelogEntry(id: string, userId: string): Promise<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } | null> {
    const rows = await this._query('SELECT * FROM changelog WHERE id = ? AND user_id = ?', [id, userId]);
    if (!rows.length) return null;
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async updateChangelogEntry(id: string, userId: string, params: Partial<{
    version: string; title: string; titleEn: string | null; content: string; contentEn: string | null;
    tags: string[]; releasedAt: string | null;
  }>): Promise<{ id: string; user_id: string; version: string; title: string; title_en: string | null; content: string; content_en: string | null; tags: string[]; released_at: string | null; created_at: string } | null> {
    const existing = await this._query('SELECT * FROM changelog WHERE id = ? AND user_id = ?', [id, userId]);
    if (!existing.length) return null;
    const sets: string[] = []; const args: any[] = [];
    if (params.version !== undefined) { sets.push('version = ?'); args.push(params.version); }
    if (params.title !== undefined) { sets.push('title = ?'); args.push(params.title); }
    if (params.titleEn !== undefined) { sets.push('title_en = ?'); args.push(params.titleEn); }
    if (params.content !== undefined) { sets.push('content = ?'); args.push(params.content); }
    if (params.contentEn !== undefined) { sets.push('content_en = ?'); args.push(params.contentEn); }
    if (params.tags !== undefined) { sets.push('tags = ?'); args.push(params.tags ? JSON.stringify(params.tags) : null); }
    if (params.releasedAt !== undefined) { sets.push('released_at = ?'); args.push(params.releasedAt); }
    if (sets.length > 0) {
      args.push(id, userId);
      await this._run(`UPDATE changelog SET ${sets.join(', ')} WHERE id = ? AND user_id = ?`, args);
    }
    const rows = await this._query('SELECT * FROM changelog WHERE id = ?', [id]);
    const r = rows[0] as any;
    return { ...r, tags: r.tags ? JSON.parse(r.tags) : [] };
  }

  async deleteChangelogEntry(id: string, userId: string): Promise<boolean> {
    const existing = await this._queryOne<{ id: string }>(
      'SELECT id FROM changelog WHERE id = ? AND user_id = ?',
      [id, userId],
    );
    if (!existing) return false;
    await this._run('DELETE FROM changelog WHERE id = ? AND user_id = ?', [id, userId]);
    return true;
  }

  close(): void {
    this.pool.end();
  }
}
