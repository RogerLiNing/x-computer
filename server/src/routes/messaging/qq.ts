import { registerAccounts } from './qqAccounts.js';
import { accountReader, qqChannel } from '../../qq/qqAccounts.js';
import { channelProcessedKey } from '../../messaging/channelIdentity.js';
import { Router } from 'express';
import type { AppDatabase } from '../../db/database.js';
import { getQQConnection, disconnectQQ, reconnectQQ, parseQQConfig, sendQQMessage } from '../../qq/qqService.js';
import { broadcastToUser } from '../../wsBroadcast.js';

export function createQQRouter(db: AppDatabase): Router {
  const router = Router();
  registerAccounts(router,db);
  const selfId = async(uid:string,id:string) => {
    const scope=getQQConnection(uid,db.getConfig.bind(db),id).getSendIdentity()?.accountId;
    const scoped=scope && await db.getConfig(uid,channelProcessedKey('qq_self_openid',scope));
    return scoped || (!id ? await db.getConfig(uid,'qq_self_openid') : undefined);
  };

  router.get('/qq/status', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') { res.status(401).json({ ok: false, error: '需要登录' }); return; }
      if (!db) { res.status(503).json({ ok: false, error: '服务不可用' }); return; }
      const config = parseQQConfig(await accountReader(db.getConfig.bind(db),res.locals.qqId)(userId, 'qq_config'));
      const conn = getQQConnection(userId, db.getConfig.bind(db), res.locals.qqId);
      const selfOpenid = await selfId(userId,res.locals.qqId);
      res.json({ ok: true, enabled: config?.enabled ?? false, status: conn.getStatus(), botInfo: conn.getBotInfo(), dmPolicy: config?.dmPolicy ?? 'open', groupPolicy: config?.groupPolicy ?? 'open', selfOpenid: selfOpenid ?? null });
    } catch (err: any) { res.status(500).json({ ok: false, error: err?.message ?? '获取失败' }); }
  });

  router.post('/qq/connect', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') { res.status(401).json({ ok: false, error: '需要登录' }); return; }
      if (!db) { res.status(503).json({ ok: false, error: '服务不可用' }); return; }
      const config = parseQQConfig(await accountReader(db.getConfig.bind(db),res.locals.qqId)(userId, 'qq_config'));
      if (!config?.enabled || !config.appId || !config.secret) { res.status(400).json({ ok: false, error: '请先启用并填写 AppID 和 Secret' }); return; }
      disconnectQQ(userId,res.locals.qqId);
      const conn = getQQConnection(userId, db.getConfig.bind(db), res.locals.qqId);
      const result = await conn.connect(config.appId, config.secret, config.sandbox);
      if (result.ok) res.json({ ok: true });
      else res.status(400).json({ ok: false, error: result.error });
    } catch (err: any) { res.status(500).json({ ok: false, error: err?.message ?? '连接失败' }); }
  });

  router.post('/qq/disconnect', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') { res.status(401).json({ ok: false, error: '需要登录' }); return; }
      disconnectQQ(userId,res.locals.qqId);
      res.json({ ok: true, message: '已断开' });
    } catch (err: any) { res.status(500).json({ ok: false, error: err?.message ?? '断开失败' }); }
  });

  /** 手动重连 QQ Bot（清除自动重连计数并重新连接） */
  router.post('/qq/reconnect', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') { res.status(401).json({ ok: false, error: '需要登录' }); return; }
      if (!db) { res.status(503).json({ ok: false, error: '服务不可用' }); return; }
      const result = await reconnectQQ(userId, db.getConfig.bind(db), res.locals.qqId);
      if (result.ok) res.json({ ok: true, message: '重连成功' });
      else res.status(400).json({ ok: false, error: result.error });
    } catch (err: any) { res.status(500).json({ ok: false, error: err?.message ?? '重连失败' }); }
  });

  router.get('/qq/inbox', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') { res.status(401).json({ ok: false, error: '需要登录' }); return; }
      if (!db) { res.status(503).json({ ok: false, error: '服务不可用' }); return; }
      const limit = Math.min(50, Math.max(1, parseInt(String(req.query?.limit)) || 20));
      const rows = await db.getChannelMessagesByUser(userId, qqChannel(res.locals.qqId), limit);
      res.json({ ok: true, messages: rows });
    } catch (err: any) { res.status(500).json({ ok: false, error: err?.message ?? '读取失败', messages: [] }); }
  });

  /** 从桌面好友窗口直接通过 QQ 机器人发出一条真实的 QQ 消息 */
  router.post('/qq/send', async (req, res) => {
    try {
      const userId = (req as { userId?: string }).userId;
      if (!userId || userId === 'anonymous') { res.status(401).json({ ok: false, error: '需要登录' }); return; }
      if (!db) { res.status(503).json({ ok: false, error: '服务不可用' }); return; }
      const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      if (!text) { res.status(400).json({ ok: false, error: '消息内容不能为空' }); return; }

      const config = parseQQConfig(await accountReader(db.getConfig.bind(db),res.locals.qqId)(userId, 'qq_config'));
      const selfOpenid = await selfId(userId,res.locals.qqId);
      const targetType: 'private' | 'group' = req.body?.targetType === 'group' ? 'group' : 'private';
      const targetId =
        (typeof req.body?.targetId === 'string' && req.body.targetId.trim()) ||
        (selfOpenid && selfOpenid.trim()) ||
        (Array.isArray(config?.allowFrom) ? config!.allowFrom.find((x) => typeof x === 'string' && x.trim()) : '') ||
        '';
      if (!targetId) {
        res.status(400).json({ ok: false, error: '未找到接收人 OpenID，请先在手机 QQ 给机器人发一条私聊消息，或在上方填写目标 OpenID' });
        return;
      }

      const result = await sendQQMessage(db.getConfig.bind(db), userId, { type: targetType, id: targetId }, text, undefined, res.locals.qqId);
      if (!result.ok) {
        res.status(400).json({ ok: false, error: result.error ?? 'QQ 发送失败' });
        return;
      }

      const now = Date.now();
      const msgId = `qq-out-${now}-${Math.random().toString(36).slice(2, 8)}`;
      await db.insertChannelMessage(userId, {
        id: msgId,
        channel: qqChannel(res.locals.qqId),
        channelMessageId: msgId,
        fromId: 'self',
        fromName: '我',
        chatId: targetId,
        text,
        timestamp: now,
        isGroup: targetType === 'group',
      });

      const payload = {
        qqId: res.locals.qqId,
        id: msgId,
        fromId: 'self',
        fromName: '我',
        chatId: targetId,
        text,
        timestamp: now,
        isGroup: targetType === 'group',
      };
      broadcastToUser(userId, { type: 'qq_channel_message', data: payload });
      res.json({ ok: true, message: payload });
    } catch (err: any) {
      res.status(500).json({ ok: false, error: err?.message ?? '发送失败' });
    }
  });

  return router;
}
