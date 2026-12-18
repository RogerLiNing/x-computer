/**
 * 远程服务器管理
 * 让 X 可以连接和管理远程服务器（按 userId 多租户隔离）
 */

import { Client, ConnectConfig } from 'ssh2';
import { serverLogger } from '../observability/ServerLogger.js';
import type { AsyncDatabase } from '../db/database.js';
import { decryptCredential, encryptCredential } from './credentialsCrypto.js';

export interface ServerConfig {
  id: string;
  userId: string;
  name: string;
  host: string;
  port: number;
  username: string;
  authType: 'password' | 'privateKey';
  password?: string;
  privateKey?: string;
  passphrase?: string;
  description?: string;
  tags?: string[];
  createdAt: number;
  updatedAt: number;
}

export type ServerPublicView = Omit<ServerConfig, 'password' | 'privateKey' | 'passphrase'>;

export interface CommandResult {
  command: string;
  stdout: string;
  stderr: string;
  exitCode: number;
  duration: number;
}

export interface ServerConnection {
  serverId: string;
  userId: string;
  client: Client;
  connected: boolean;
  connectedAt: number;
}

type ServerRow = {
  id: string;
  user_id: string;
  name: string;
  host: string;
  port: number;
  username: string;
  auth_type: string;
  password?: string | null;
  private_key?: string | null;
  passphrase?: string | null;
  description?: string | null;
  tags?: string | null;
  created_at: number;
  updated_at: number;
};

function requireUserId(userId: string | undefined | null): string {
  const id = typeof userId === 'string' ? userId.trim() : '';
  if (!id || id === 'anonymous') {
    throw new Error('需要登录用户才能管理远程服务器');
  }
  return id;
}

function mapRow(row: ServerRow, decryptSecrets = true): ServerConfig {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    host: row.host,
    port: row.port,
    username: row.username,
    authType: row.auth_type as 'password' | 'privateKey',
    password: decryptSecrets ? decryptCredential(row.password) : undefined,
    privateKey: decryptSecrets ? decryptCredential(row.private_key) : undefined,
    passphrase: decryptSecrets ? decryptCredential(row.passphrase) : undefined,
    description: row.description ?? undefined,
    tags: row.tags ? JSON.parse(row.tags) : [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function toPublicServer(server: ServerConfig): ServerPublicView {
  const { password: _p, privateKey: _k, passphrase: _ph, ...publicView } = server;
  return publicView;
}

/**
 * 远程服务器管理器
 */
export class ServerManager {
  private connections: Map<string, ServerConnection> = new Map();
  private db: AsyncDatabase;

  constructor(db: AsyncDatabase) {
    this.db = db;
  }

  private connectionKey(userId: string, serverId: string): string {
    return `${userId}::${serverId}`;
  }

  /**
   * 添加服务器配置（必须归属 userId）
   */
  async addServer(
    userId: string,
    config: Omit<ServerConfig, 'id' | 'userId' | 'createdAt' | 'updatedAt'>,
  ): Promise<ServerConfig> {
    const ownerId = requireUserId(userId);
    const id = `srv_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
    const now = Date.now();

    const serverConfig: ServerConfig = {
      id,
      userId: ownerId,
      ...config,
      createdAt: now,
      updatedAt: now,
    };

    await this.db.run(
      `INSERT INTO servers (id, user_id, name, host, port, username, auth_type, password, private_key, passphrase, description, tags, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        serverConfig.id,
        serverConfig.userId,
        serverConfig.name,
        serverConfig.host,
        serverConfig.port,
        serverConfig.username,
        serverConfig.authType,
        encryptCredential(serverConfig.password),
        encryptCredential(serverConfig.privateKey),
        encryptCredential(serverConfig.passphrase),
        serverConfig.description || null,
        serverConfig.tags ? JSON.stringify(serverConfig.tags) : null,
        serverConfig.createdAt,
        serverConfig.updatedAt,
      ],
    );

    serverLogger.info('server-manager', `服务器已添加: ${serverConfig.name} (${serverConfig.host}) user=${ownerId}`);
    return serverConfig;
  }

  /**
   * 列出当前用户的服务器（强制 WHERE user_id=?）
   */
  async listServers(userId: string): Promise<ServerConfig[]> {
    const ownerId = requireUserId(userId);
    const rows = await this.db.query<ServerRow>(
      `SELECT * FROM servers WHERE user_id = ? ORDER BY created_at DESC`,
      [ownerId],
    );
    return rows.map((row) => mapRow(row, true));
  }

  /**
   * 获取服务器配置（校验归属）
   */
  async getServer(serverId: string, userId: string): Promise<ServerConfig | null> {
    const ownerId = requireUserId(userId);
    const row = await this.db.queryOne<ServerRow>(
      `SELECT * FROM servers WHERE id = ? AND user_id = ?`,
      [serverId, ownerId],
    );
    if (!row) return null;
    return mapRow(row, true);
  }

  private async requireOwnedServer(serverId: string, userId: string): Promise<ServerConfig> {
    const server = await this.getServer(serverId, userId);
    if (!server) {
      throw new Error(`服务器不存在或无权访问: ${serverId}`);
    }
    return server;
  }

  /**
   * 更新服务器配置（校验归属）
   */
  async updateServer(
    serverId: string,
    userId: string,
    updates: Partial<Omit<ServerConfig, 'id' | 'userId' | 'createdAt' | 'updatedAt'>>,
  ): Promise<void> {
    await this.requireOwnedServer(serverId, userId);
    const now = Date.now();
    const fields: string[] = [];
    const values: (string | number | null)[] = [];

    if (updates.name !== undefined) {
      fields.push('name = ?');
      values.push(updates.name);
    }
    if (updates.host !== undefined) {
      fields.push('host = ?');
      values.push(updates.host);
    }
    if (updates.port !== undefined) {
      fields.push('port = ?');
      values.push(updates.port);
    }
    if (updates.username !== undefined) {
      fields.push('username = ?');
      values.push(updates.username);
    }
    if (updates.authType !== undefined) {
      fields.push('auth_type = ?');
      values.push(updates.authType);
    }
    if (updates.password !== undefined) {
      fields.push('password = ?');
      values.push(encryptCredential(updates.password));
    }
    if (updates.privateKey !== undefined) {
      fields.push('private_key = ?');
      values.push(encryptCredential(updates.privateKey));
    }
    if (updates.passphrase !== undefined) {
      fields.push('passphrase = ?');
      values.push(encryptCredential(updates.passphrase));
    }
    if (updates.description !== undefined) {
      fields.push('description = ?');
      values.push(updates.description);
    }
    if (updates.tags !== undefined) {
      fields.push('tags = ?');
      values.push(JSON.stringify(updates.tags));
    }

    if (fields.length === 0) return;

    fields.push('updated_at = ?');
    values.push(now, serverId, requireUserId(userId));

    await this.db.run(`UPDATE servers SET ${fields.join(', ')} WHERE id = ? AND user_id = ?`, values);
    serverLogger.info('server-manager', `服务器已更新: ${serverId}`);
  }

  /**
   * 删除服务器配置（校验归属）
   */
  async removeServer(serverId: string, userId: string): Promise<void> {
    await this.requireOwnedServer(serverId, userId);
    await this.disconnect(serverId, userId);
    await this.db.run(`DELETE FROM servers WHERE id = ? AND user_id = ?`, [
      serverId,
      requireUserId(userId),
    ]);
    serverLogger.info('server-manager', `服务器已删除: ${serverId}`);
  }

  /**
   * 连接到服务器（校验归属）
   */
  async connect(serverId: string, userId: string): Promise<void> {
    const ownerId = requireUserId(userId);
    const config = await this.requireOwnedServer(serverId, ownerId);
    const key = this.connectionKey(ownerId, serverId);

    if (this.connections.has(key)) {
      await this.disconnect(serverId, ownerId);
    }

    return new Promise((resolve, reject) => {
      const client = new Client();

      const sshConfig: ConnectConfig = {
        host: config.host,
        port: config.port,
        username: config.username,
        readyTimeout: 30000,
      };

      if (config.authType === 'password' && config.password) {
        sshConfig.password = config.password;
      } else if (config.authType === 'privateKey' && config.privateKey) {
        sshConfig.privateKey = config.privateKey;
        if (config.passphrase) {
          sshConfig.passphrase = config.passphrase;
        }
      } else {
        reject(new Error('无效的认证配置'));
        return;
      }

      client.on('ready', () => {
        this.connections.set(key, {
          serverId,
          userId: ownerId,
          client,
          connected: true,
          connectedAt: Date.now(),
        });

        serverLogger.info('server-manager', `已连接到服务器: ${config.name} (${config.host})`);
        resolve();
      });

      client.on('error', (error) => {
        serverLogger.error('server-manager', `连接失败: ${config.name}`, error.message);
        reject(new Error(`连接失败: ${error.message}`));
      });

      client.on('close', () => {
        this.connections.delete(key);
        serverLogger.info('server-manager', `连接已关闭: ${config.name}`);
      });

      client.connect(sshConfig);
    });
  }

  /**
   * 断开服务器连接（校验归属）
   */
  async disconnect(serverId: string, userId: string): Promise<void> {
    const ownerId = requireUserId(userId);
    await this.requireOwnedServer(serverId, ownerId);
    const key = this.connectionKey(ownerId, serverId);
    const connection = this.connections.get(key);
    if (connection) {
      connection.client.end();
      this.connections.delete(key);
      serverLogger.info('server-manager', `已断开连接: ${serverId}`);
    }
  }

  /**
   * 执行命令（校验归属）
   */
  async executeCommand(
    serverId: string,
    userId: string,
    command: string,
    timeoutMs: number = 30000,
  ): Promise<CommandResult> {
    const ownerId = requireUserId(userId);
    await this.requireOwnedServer(serverId, ownerId);
    const key = this.connectionKey(ownerId, serverId);
    let connection = this.connections.get(key);

    if (!connection || !connection.connected) {
      await this.connect(serverId, ownerId);
      connection = this.connections.get(key);
    }

    if (!connection) {
      throw new Error(`无法连接到服务器: ${serverId}`);
    }

    const startTime = Date.now();

    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let exitCode = 0;

      const timeout = setTimeout(() => {
        reject(new Error(`命令超时 (${timeoutMs}ms): ${command}`));
      }, timeoutMs);

      connection!.client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timeout);
          reject(new Error(`执行失败: ${err.message}`));
          return;
        }

        stream.on('data', (data: Buffer) => {
          stdout += data.toString();
        });

        stream.stderr.on('data', (data: Buffer) => {
          stderr += data.toString();
        });

        stream.on('close', (code: number) => {
          clearTimeout(timeout);
          exitCode = code;

          const duration = Date.now() - startTime;

          const result: CommandResult = {
            command,
            stdout,
            stderr,
            exitCode,
            duration,
          };

          serverLogger.debug(
            'server-manager',
            `命令执行完成: ${command}`,
            JSON.stringify({
              serverId,
              exitCode,
              duration,
              stdoutLength: stdout.length,
              stderrLength: stderr.length,
            }),
          );

          resolve(result);
        });

        stream.on('error', (error: Error) => {
          clearTimeout(timeout);
          reject(new Error(`流错误: ${error.message}`));
        });
      });
    });
  }

  /**
   * 上传文件（校验归属；localPath 须为已沙箱解析的绝对路径）
   */
  async uploadFile(
    serverId: string,
    userId: string,
    localPath: string,
    remotePath: string,
  ): Promise<void> {
    const ownerId = requireUserId(userId);
    await this.requireOwnedServer(serverId, ownerId);
    const key = this.connectionKey(ownerId, serverId);
    let connection = this.connections.get(key);

    if (!connection || !connection.connected) {
      await this.connect(serverId, ownerId);
      connection = this.connections.get(key);
    }

    if (!connection) {
      throw new Error(`无法连接到服务器: ${serverId}`);
    }

    return new Promise((resolve, reject) => {
      connection!.client.sftp((err, sftp) => {
        if (err) {
          reject(new Error(`SFTP 连接失败: ${err.message}`));
          return;
        }

        sftp.fastPut(localPath, remotePath, (error) => {
          if (error) {
            reject(new Error(`上传失败: ${error.message}`));
          } else {
            serverLogger.info('server-manager', `文件已上传: ${localPath} -> ${remotePath}`);
            resolve();
          }
        });
      });
    });
  }

  /**
   * 下载文件（校验归属；localPath 须为已沙箱解析的绝对路径）
   */
  async downloadFile(
    serverId: string,
    userId: string,
    remotePath: string,
    localPath: string,
  ): Promise<void> {
    const ownerId = requireUserId(userId);
    await this.requireOwnedServer(serverId, ownerId);
    const key = this.connectionKey(ownerId, serverId);
    let connection = this.connections.get(key);

    if (!connection || !connection.connected) {
      await this.connect(serverId, ownerId);
      connection = this.connections.get(key);
    }

    if (!connection) {
      throw new Error(`无法连接到服务器: ${serverId}`);
    }

    return new Promise((resolve, reject) => {
      connection!.client.sftp((err, sftp) => {
        if (err) {
          reject(new Error(`SFTP 连接失败: ${err.message}`));
          return;
        }

        sftp.fastGet(remotePath, localPath, (error) => {
          if (error) {
            reject(new Error(`下载失败: ${error.message}`));
          } else {
            serverLogger.info('server-manager', `文件已下载: ${remotePath} -> ${localPath}`);
            resolve();
          }
        });
      });
    });
  }

  /**
   * 列出所有连接
   */
  listConnections(): Array<{ serverId: string; userId: string; connected: boolean; connectedAt: number }> {
    return Array.from(this.connections.values()).map((conn) => ({
      serverId: conn.serverId,
      userId: conn.userId,
      connected: conn.connected,
      connectedAt: conn.connectedAt,
    }));
  }

  /**
   * 断开所有连接
   */
  async disconnectAll(): Promise<void> {
    const keys = Array.from(this.connections.keys());
    for (const key of keys) {
      const conn = this.connections.get(key);
      if (conn) {
        conn.client.end();
        this.connections.delete(key);
      }
    }
    serverLogger.info('server-manager', `所有连接已断开 (${keys.length} 个)`);
  }

  /**
   * 测试服务器连接（校验归属）
   */
  async testConnection(
    serverId: string,
    userId: string,
  ): Promise<{ success: boolean; message: string; duration: number }> {
    const startTime = Date.now();

    try {
      await this.connect(serverId, userId);
      const result = await this.executeCommand(serverId, userId, 'echo "connection test"', 5000);
      const duration = Date.now() - startTime;

      if (result.exitCode === 0 && result.stdout.includes('connection test')) {
        return {
          success: true,
          message: '连接成功',
          duration,
        };
      } else {
        return {
          success: false,
          message: '连接测试失败',
          duration,
        };
      }
    } catch (error) {
      const duration = Date.now() - startTime;
      const msg = error instanceof Error ? error.message : String(error);
      return {
        success: false,
        message: msg,
        duration,
      };
    }
  }
}

// 全局服务器管理器实例（在 index.ts 中初始化）
let globalServerManager: ServerManager | null = null;

export function initServerManager(db: AsyncDatabase): ServerManager {
  globalServerManager = new ServerManager(db);
  return globalServerManager;
}

export function getServerManager(): ServerManager {
  if (!globalServerManager) {
    throw new Error('ServerManager not initialized');
  }
  return globalServerManager;
}

/** Test helper: replace or clear the singleton. */
export function setServerManagerForTests(manager: ServerManager | null): void {
  globalServerManager = manager;
}
