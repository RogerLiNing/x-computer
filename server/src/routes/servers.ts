/**
 * 服务器管理 API 路由（按登录用户隔离，响应永不返回明文凭证）
 */

import { Router } from 'express';
import { getServerManager, toPublicServer } from '../server/ServerManager.js';
import { serverLogger } from '../observability/ServerLogger.js';

function requireUser(req: { userId?: string }): string {
  const userId = typeof req.userId === 'string' ? req.userId.trim() : '';
  if (!userId || userId === 'anonymous') {
    const err = new Error('请先登录') as Error & { status?: number };
    err.status = 401;
    throw err;
  }
  return userId;
}

function publicServerPayload(server: ReturnType<typeof toPublicServer>) {
  return {
    serverId: server.id,
    name: server.name,
    host: server.host,
    port: server.port,
    username: server.username,
    authType: server.authType,
    description: server.description,
    tags: server.tags,
    createdAt: new Date(server.createdAt).toISOString(),
    updatedAt: new Date(server.updatedAt).toISOString(),
  };
}

export function createServerRouter() {
  const router = Router();

  // 列出当前用户的服务器（脱敏）
  router.get('/', async (req, res) => {
    try {
      const userId = requireUser(req);
      const manager = getServerManager();
      const servers = await manager.listServers(userId);

      res.json({
        count: servers.length,
        servers: servers.map((s) => publicServerPayload(toPublicServer(s))),
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const status = (error as { status?: number })?.status ?? 500;
      if (status >= 500) serverLogger.error('server-api', 'Failed to list servers', msg);
      res.status(status).json({ error: msg });
    }
  });

  // 获取单台服务器（归属校验 + 脱敏）
  router.get('/:serverId', async (req, res) => {
    try {
      const userId = requireUser(req);
      const { serverId } = req.params;
      const manager = getServerManager();
      const server = await manager.getServer(serverId, userId);
      if (!server) {
        return res.status(404).json({ error: '服务器不存在或无权访问' });
      }
      res.json(publicServerPayload(toPublicServer(server)));
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const status = (error as { status?: number })?.status ?? 500;
      if (status >= 500) serverLogger.error('server-api', 'Failed to get server', msg);
      res.status(status).json({ error: msg });
    }
  });

  // 添加服务器
  router.post('/', async (req, res) => {
    try {
      const userId = requireUser(req);
      const { name, host, port, username, authType, password, privateKey, passphrase, description, tags } =
        req.body;

      if (!name || !host || !username || !authType) {
        return res.status(400).json({ error: 'Missing required fields: name, host, username, authType' });
      }

      if (!['password', 'privateKey'].includes(authType)) {
        return res.status(400).json({ error: 'authType must be "password" or "privateKey"' });
      }

      if (authType === 'password' && !password) {
        return res.status(400).json({ error: 'password is required when authType is "password"' });
      }

      if (authType === 'privateKey' && !privateKey) {
        return res.status(400).json({ error: 'privateKey is required when authType is "privateKey"' });
      }

      const manager = getServerManager();
      const server = await manager.addServer(userId, {
        name,
        host,
        port: port || 22,
        username,
        authType,
        password,
        privateKey,
        passphrase,
        description,
        tags,
      });

      res.json({
        ...publicServerPayload(toPublicServer(server)),
        message: `服务器已添加: ${server.name} (${server.host})`,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const status = (error as { status?: number })?.status ?? 500;
      if (status >= 500) serverLogger.error('server-api', 'Failed to add server', msg);
      res.status(status).json({ error: msg });
    }
  });

  // 更新服务器
  router.put('/:serverId', async (req, res) => {
    try {
      const userId = requireUser(req);
      const { serverId } = req.params;
      const updates = { ...req.body };
      // Never allow client to reassign ownership
      delete updates.userId;
      delete updates.user_id;
      delete updates.id;

      const manager = getServerManager();
      await manager.updateServer(serverId, userId, updates);

      res.json({ success: true });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      let status = (error as { status?: number })?.status ?? 500;
      if (/不存在或无权访问/.test(msg)) status = 404;
      if (status >= 500) serverLogger.error('server-api', 'Failed to update server', msg);
      res.status(status).json({ error: msg });
    }
  });

  // 删除服务器
  router.delete('/:serverId', async (req, res) => {
    try {
      const userId = requireUser(req);
      const { serverId } = req.params;

      const manager = getServerManager();
      await manager.removeServer(serverId, userId);

      res.json({ success: true });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      let status = (error as { status?: number })?.status ?? 500;
      if (/不存在或无权访问/.test(msg)) status = 404;
      if (status >= 500) serverLogger.error('server-api', 'Failed to delete server', msg);
      res.status(status).json({ error: msg });
    }
  });

  // 测试连接
  router.post('/:serverId/test', async (req, res) => {
    try {
      const userId = requireUser(req);
      const { serverId } = req.params;

      const manager = getServerManager();
      const result = await manager.testConnection(serverId, userId);

      res.json({
        serverId,
        success: result.success,
        message: result.message,
        duration: result.duration,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const status = (error as { status?: number })?.status ?? 500;
      if (status >= 500) serverLogger.error('server-api', 'Failed to test connection', msg);
      res.status(status).json({ error: msg });
    }
  });

  // 在远程服务器执行命令（归属校验）
  router.post('/:serverId/exec', async (req, res) => {
    try {
      const userId = requireUser(req);
      const { serverId } = req.params;
      const command = typeof req.body?.command === 'string' ? req.body.command.trim() : '';
      if (!command) {
        return res.status(400).json({ error: 'command is required' });
      }
      const timeout = Math.min(300000, Math.max(5000, Number(req.body?.timeout) || 30000));
      const manager = getServerManager();
      const result = await manager.executeCommand(serverId, userId, command, timeout);
      res.json({
        command: result.command,
        stdout: result.stdout.slice(0, 50000),
        stderr: result.stderr.slice(0, 10000),
        exitCode: result.exitCode,
        duration: result.duration,
        success: result.exitCode === 0,
      });
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      let status = (error as { status?: number })?.status ?? 500;
      if (/不存在或无权访问/.test(msg)) status = 404;
      if (status >= 500) serverLogger.error('server-api', 'Failed to exec on server', msg);
      res.status(status).json({ error: msg });
    }
  });

  return router;
}
