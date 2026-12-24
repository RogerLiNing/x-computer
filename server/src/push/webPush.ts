/**
 * 浏览器 Web Push：页面关掉以后，个人助理的主动消息仍能送到已授权的设备。
 * VAPID 私钥写在工作区根目录，并拒绝通过沙箱文件接口读出。
 */

import fs from 'node:fs/promises';
import path from 'node:path';
import * as webpush from 'web-push';
import type { AppDatabase } from '../db/database.js';
import { serverLogger } from '../observability/ServerLogger.js';

export const WEB_PUSH_CONFIG_KEY = 'web_push_subscriptions';
const MAX_SUBSCRIPTIONS = 8;

export interface PushSubscriptionRecord {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  updatedAt: number;
}

export interface PushPayload {
  title: string;
  body: string;
  sessionId?: string;
}

export type PushSender = (
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
) => Promise<void>;

interface VapidKeys {
  publicKey: string;
  privateKey: string;
}

function isHttpsEndpoint(endpoint: string): boolean {
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && endpoint.length <= 2048;
  } catch {
    return false;
  }
}

export function parsePushSubscription(input: unknown): PushSubscriptionRecord | null {
  if (!input || typeof input !== 'object') return null;
  const raw = input as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } };
  const endpoint = typeof raw.endpoint === 'string' ? raw.endpoint.trim() : '';
  const p256dh = typeof raw.keys?.p256dh === 'string' ? raw.keys.p256dh.trim() : '';
  const auth = typeof raw.keys?.auth === 'string' ? raw.keys.auth.trim() : '';
  if (!isHttpsEndpoint(endpoint) || !p256dh || !auth || p256dh.length > 256 || auth.length > 256) return null;
  return { endpoint, keys: { p256dh, auth }, updatedAt: Date.now() };
}

export function clipPushText(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

async function readOrCreateVapid(filePath: string): Promise<VapidKeys> {
  const envPublic = process.env.WEB_PUSH_PUBLIC_KEY?.trim();
  const envPrivate = process.env.WEB_PUSH_PRIVATE_KEY?.trim();
  if (envPublic && envPrivate) return { publicKey: envPublic, privateKey: envPrivate };
  try {
    const parsed = JSON.parse(await fs.readFile(filePath, 'utf8')) as Partial<VapidKeys>;
    if (parsed.publicKey && parsed.privateKey) return { publicKey: parsed.publicKey, privateKey: parsed.privateKey };
  } catch {
    /* 第一次启动时生成 */
  }
  const generated = webpush.generateVAPIDKeys();
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(generated), { mode: 0o600 });
  return generated;
}

export class WebPushService {
  private vapid: Promise<VapidKeys> | null = null;
  private readonly send: PushSender;

  constructor(
    private readonly db: AppDatabase,
    private readonly vapidPath: string,
    send?: PushSender,
  ) {
    this.send = send ?? (async (subscription, payload) => {
      const keys = await this.keys();
      webpush.setVapidDetails(
        process.env.WEB_PUSH_SUBJECT?.trim() || 'mailto:noreply@x-computer.local',
        keys.publicKey,
        keys.privateKey,
      );
      await webpush.sendNotification(subscription, payload);
    });
  }

  private keys(): Promise<VapidKeys> {
    this.vapid ??= readOrCreateVapid(this.vapidPath);
    return this.vapid;
  }

  async publicKey(): Promise<string> {
    return (await this.keys()).publicKey;
  }

  private async readSubscriptions(userId: string): Promise<PushSubscriptionRecord[]> {
    const raw = await this.db.getConfig(userId, WEB_PUSH_CONFIG_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      return parsed.flatMap((item) => {
        const sub = parsePushSubscription(item);
        return sub ? [{ ...sub, updatedAt: typeof (item as { updatedAt?: unknown }).updatedAt === 'number' ? (item as { updatedAt: number }).updatedAt : sub.updatedAt }] : [];
      });
    } catch {
      return [];
    }
  }

  private async writeSubscriptions(userId: string, subscriptions: PushSubscriptionRecord[]): Promise<void> {
    await this.db.setConfig(userId, WEB_PUSH_CONFIG_KEY, JSON.stringify(subscriptions.slice(-MAX_SUBSCRIPTIONS)));
  }

  async subscribe(userId: string, input: unknown): Promise<void> {
    const next = parsePushSubscription(input);
    if (!next) throw new Error('推送订阅无效');
    const current = (await this.readSubscriptions(userId)).filter((item) => item.endpoint !== next.endpoint);
    current.push(next);
    await this.writeSubscriptions(userId, current);
  }

  async unsubscribe(userId: string, endpoint: unknown): Promise<void> {
    if (typeof endpoint !== 'string' || !endpoint.trim()) throw new Error('缺少推送地址');
    const current = await this.readSubscriptions(userId);
    await this.writeSubscriptions(userId, current.filter((item) => item.endpoint !== endpoint.trim()));
  }

  async subscriptionCount(userId: string): Promise<number> {
    return (await this.readSubscriptions(userId)).length;
  }

  async sendToUser(userId: string, payload: PushPayload): Promise<{ delivered: number; error?: string }> {
    const subscriptions = await this.readSubscriptions(userId);
    if (subscriptions.length === 0) return { delivered: 0 };
    const body = JSON.stringify({
      title: clipPushText(payload.title, 80) || '个人助理',
      body: clipPushText(payload.body, 180),
      sessionId: payload.sessionId,
    });
    let delivered = 0;
    const kept: PushSubscriptionRecord[] = [];
    let lastError: string | undefined;
    for (const subscription of subscriptions) {
      try {
        await this.send({ endpoint: subscription.endpoint, keys: subscription.keys }, body);
        delivered += 1;
        kept.push(subscription);
      } catch (err) {
        const status = typeof err === 'object' && err && 'statusCode' in err ? Number((err as { statusCode?: number }).statusCode) : 0;
        if (status === 404 || status === 410) continue;
        kept.push(subscription);
        lastError = err instanceof Error ? err.message : String(err);
        serverLogger.warn('web-push', '推送失败', `userId=${userId} err=${lastError}`);
      }
    }
    if (kept.length !== subscriptions.length) await this.writeSubscriptions(userId, kept);
    return { delivered, ...(lastError ? { error: lastError } : {}) };
  }
}
