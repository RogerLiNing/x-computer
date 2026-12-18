import type { Router } from 'express';
import type { AppDatabase } from '../../db/database.js';
import { accountsKey, extraAccounts, type QQAccount } from '../../qq/qqAccounts.js';
import { getQQConnection, disconnectQQ, parseQQConfig } from '../../qq/qqService.js';

export function registerAccounts(router: Router, db: AppDatabase) {
  const read = db.getConfig.bind(db);
  const saving = new Set<string>();
  router.use('/qq', async (req, res, next) => {
    const uid = req.userId;
    if (!uid || uid === 'anonymous') {
      res.status(401).json({ error: '需要登录' });
      return;
    }
    const id = req.query.qqId ?? '';
    if (
      typeof id !== 'string' ||
      (id && (!/^\d{1,32}$/.test(id) || !(await extraAccounts(read, uid)).some((a) => a.appId === id)))
    ) {
      res.status(404).json({ error: 'QQ 渠道不存在' });
      return;
    }
    res.locals.qqId = id;
    next();
  });
  router.get('/qq/accounts', async (req, res) => {
    const uid = req.userId;
    const main = parseQQConfig(await read(uid, 'qq_config')) as QQAccount | null;
    const list = [...(main?.appId ? [main] : []), ...(await extraAccounts(read, uid))];
    res.json({
      accounts: list.map((a) => {
        const id = a === main ? '' : a.appId;
        const conn = getQQConnection(uid, read, id);
        return {
          id,
          appId: a.appId,
          name: a.name || conn.getBotInfo()?.username || 'QQ ' + a.appId,
          description: a.description || '',
          avatar: a.avatar || '🐧',
          enabled: !!a.enabled,
          sandbox: !!a.sandbox,
          status: conn.getStatus(),
        };
      }),
    });
  });
  router.post('/qq/accounts', async (req, res) => {
    const uid = req.userId;
    if (saving.has(uid)) {
      res.status(409).json({ error: '正在保存，请稍后重试' });
      return;
    }
    saving.add(uid);
    try {
      const body = req.body ?? {};
      const field = (k: string) => (typeof body[k] === 'string' ? (body[k].trim() as string) : '');
      const appId = field('appId'),
        name = field('name'),
        description = field('description'),
        avatar = field('avatar');
      const main = parseQQConfig(await read(uid, 'qq_config'));
      const list = await extraAccounts(read, uid);
      const old = body.edit === true ? [main, ...list].find((a) => a?.appId === appId) : undefined;
      if (body.edit === true && !old) {
        res.status(404).json({ error: '渠道已变更，请刷新' });
        return;
      }
      if (!old && (main?.appId === appId || list.some((a) => a.appId === appId))) {
        res.status(409).json({ error: '此 AppID 已添加' });
        return;
      }
      const secret = field('secret') || old?.secret;
      if (
        !/^\d{1,32}$/.test(appId) ||
        !name ||
        !secret ||
        secret.length > 512 ||
        name.length > 40 ||
        description.length > 200 ||
        avatar.length > 512 ||
        (avatar.length > 16 && !/^https:\/\//.test(avatar))
      ) {
        res.status(400).json({ error: '请检查数字 AppID、AppSecret、名称和头像' });
        return;
      }
      const account: QQAccount = {
        dmPolicy: 'open',
        groupPolicy: 'disabled',
        ...old,
        appId,
        secret,
        name,
        description,
        avatar,
        enabled: body.enabled === true,
        sandbox: body.sandbox === true,
      };
      const primary = old ? old === main : !main?.appId && !main?.secret;
      const id = primary ? '' : appId;
      if (primary) await db.setConfig(uid, 'qq_config', JSON.stringify(account));
      else
        await db.setConfig(
          uid,
          accountsKey,
          JSON.stringify(old ? list.map((a) => (a === old ? account : a)) : [...list, account]),
        );
      disconnectQQ(uid, id);
      res.json({ ok: true, id });
    } finally {
      saving.delete(uid);
    }
  });
}
