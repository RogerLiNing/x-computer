/**
 * Personal Agent 多端主动触达分发器：
 * - 网页桌面：写入专属 Chat 会话 + 持久通知 + WebSocket 实时推送（桌面卡片 & 浏览器通知 & Chat 实时刷新）
 * - 外部渠道：QQ / Telegram / WhatsApp / Email（复用现有渠道服务，支持自动回退到已配置白名单/发件邮箱）
 */

import type { AppDatabase } from '../db/database.js';
import { broadcastToUser } from '../wsBroadcast.js';
import { serverLogger } from '../observability/ServerLogger.js';
import { addMessage as addXProactiveMessage } from '../x/XProactiveMessages.js';
import { sendQQMessage } from '../qq/qqService.js';
import { sendTelegramMessage } from '../telegram/telegramService.js';
import { sendWhatsAppMessage } from '../whatsapp/whatsappService.js';
import { sendEmail } from '../email/emailService.js';
import {
  PERSONAL_AGENT_IM_SESSION_KEY,
  type OutreachKind,
  type OutreachPriority,
  type PersonalAgentConfig,
  type PersonalAgentState,
} from './types.js';

export type ConfigReader = (userId: string, key: string) => string | undefined | Promise<string | undefined>;

export interface ChannelSenders {
  sendQQ?: typeof sendQQMessage;
  sendTelegram?: typeof sendTelegramMessage;
  sendWhatsApp?: typeof sendWhatsAppMessage;
  sendEmail?: typeof sendEmail;
  broadcast?: typeof broadcastToUser;
  sendPush?: (userId: string, payload: { title: string; body: string; sessionId?: string }) => Promise<{ delivered: number; error?: string }>;
}

export interface DispatchOutreachInput {
  outreachId: string;
  userId: string;
  kind: OutreachKind;
  priority: OutreachPriority;
  title: string;
  content: string;
  followUpId?: string;
  createdAt: number;
  config: PersonalAgentConfig;
  state: PersonalAgentState;
}

export interface DispatchOutreachResult {
  sessionId?: string;
  channelsDelivered: string[];
  errors: Record<string, string>;
}

const KIND_BADGE: Record<OutreachKind, string> = {
  follow_up: '📌 跟进提醒',
  morning_briefing: '☀️ 晨间简报',
  evening_review: '🌙 晚间复盘',
  event_report: '⚡ 动态汇报',
  idle_care: '💬 主动关心',
  initiative: '🔎 主动帮忙',
};

function parseJsonSafe(raw: string | undefined): Record<string, unknown> | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function firstAllowFrom(cfg: Record<string, unknown> | null): string {
  if (!cfg || !Array.isArray(cfg.allowFrom)) return '';
  const first = cfg.allowFrom.find((x) => typeof x === 'string' && x.trim().length > 0);
  return typeof first === 'string' ? first.trim() : '';
}

export class OutreachDispatcher {
  private readonly db: AppDatabase;
  private readonly senders: Required<ChannelSenders>;

  constructor(db: AppDatabase, senders: ChannelSenders = {}) {
    this.db = db;
    this.senders = {
      sendQQ: senders.sendQQ ?? sendQQMessage,
      sendTelegram: senders.sendTelegram ?? sendTelegramMessage,
      sendWhatsApp: senders.sendWhatsApp ?? sendWhatsAppMessage,
      sendEmail: senders.sendEmail ?? sendEmail,
      broadcast: senders.broadcast ?? broadcastToUser,
      sendPush: senders.sendPush ?? (async () => ({ delivered: 0 })),
    };
  }

  private async ensureDedicatedSession(userId: string, state: PersonalAgentState): Promise<string> {
    const imSessionId = await this.db.getConfig(userId, PERSONAL_AGENT_IM_SESSION_KEY);
    if (imSessionId) {
      const imSession = await this.db.getSession(imSessionId);
      if (imSession && imSession.user_id === userId && !imSession.is_archived) {
        state.dedicatedSessionId = imSession.id;
        return imSession.id;
      }
    }
    if (state.dedicatedSessionId) {
      const existing = await this.db.getSession(state.dedicatedSessionId);
      if (existing && existing.user_id === userId && !existing.is_archived) {
        return existing.id;
      }
    }
    const created = await this.db.createSession(userId, '个人助理 · 主动消息', 'normal_chat');
    state.dedicatedSessionId = created.id;
    return created.id;
  }

  async dispatch(input: DispatchOutreachInput): Promise<DispatchOutreachResult> {
    const { outreachId, userId, kind, priority, title, content, followUpId, createdAt, config, state } = input;
    const channelsDelivered: string[] = [];
    const errors: Record<string, string> = {};
    const badge = KIND_BADGE[kind] ?? '💬 个人助理';
    const chatFormatted = `**${badge} · ${title}**\n\n${content}`;
    const externalText = `【${badge}】${title}\n\n${content}`;

    let sessionId: string | undefined;

    // 1. 网页桌面：写入 Chat 专属会话 + 持久通知 + WebSocket 实时推送
    if (config.channels.webChat) {
      try {
        sessionId = await this.ensureDedicatedSession(userId, state);
        const msgRow = await this.db.addMessage(sessionId, 'assistant', chatFormatted);
        const notice = await this.db.createNotification({
          userId,
          type: priority === 'urgent' ? 'warning' : 'info',
          title: `${badge} · ${title}`.slice(0, 120),
          body: content.slice(0, 2000),
          link: `app:chat-session:${sessionId}`,
        });

        addXProactiveMessage(userId, `${title}\n${content}`, 'info');

        // 通知 ChatApp 实时插入消息（如果用户正打开该会话）
        this.senders.broadcast(userId, {
          type: 'notification_created',
          data: {
            id: notice.id,
            sessionId,
            message: {
              id: msgRow.id,
              content: chatFormatted,
              timestamp: createdAt,
            },
          },
        });

        channelsDelivered.push('web_chat');
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.web_chat = msg;
        serverLogger.warn('personal-agent', '网页桌面触达失败', `userId=${userId} err=${msg}`);
      }

      try {
        const pushed = await this.senders.sendPush(userId, {
          title: `${badge} · ${title}`.slice(0, 80),
          body: content.slice(0, 180),
          sessionId,
        });
        if (pushed.delivered > 0) channelsDelivered.push('web_push');
        else if (pushed.error) errors.web_push = pushed.error;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.web_push = msg;
        serverLogger.warn('personal-agent', '浏览器推送失败', `userId=${userId} err=${msg}`);
      }
    }

    const getConfig: ConfigReader = (uid, key) => this.db.getConfig(uid, key);

    // 2. QQ 渠道
    if (config.channels.qq.enabled) {
      try {
        const qqCfg = parseJsonSafe(await getConfig(userId, 'qq_config'));
        const targetId = config.channels.qq.targetId || firstAllowFrom(qqCfg);
        if (qqCfg?.enabled === true && targetId) {
          const res = await this.senders.sendQQ(
            getConfig,
            userId,
            { type: config.channels.qq.targetType, id: targetId },
            externalText,
          );
          if (res.ok) channelsDelivered.push('qq');
          else if (res.error) errors.qq = res.error;
        }
      } catch (err) {
        errors.qq = err instanceof Error ? err.message : String(err);
      }
    }

    // 3. Telegram 渠道
    if (config.channels.telegram.enabled) {
      try {
        const tgCfg = parseJsonSafe(await getConfig(userId, 'telegram_config'));
        const chatId = config.channels.telegram.chatId || firstAllowFrom(tgCfg);
        if (tgCfg?.enabled === true && chatId) {
          const res = await this.senders.sendTelegram(getConfig, userId, chatId, externalText);
          if (res.ok) channelsDelivered.push('telegram');
          else if (res.error) errors.telegram = res.error;
        }
      } catch (err) {
        errors.telegram = err instanceof Error ? err.message : String(err);
      }
    }

    // 4. WhatsApp 渠道
    if (config.channels.whatsapp.enabled) {
      try {
        const waCfg = parseJsonSafe(await getConfig(userId, 'whatsapp_config'));
        const target = config.channels.whatsapp.target || firstAllowFrom(waCfg);
        if (waCfg?.enabled === true && target) {
          const res = await this.senders.sendWhatsApp(getConfig, userId, target, externalText);
          if (res.ok) channelsDelivered.push('whatsapp');
          else if (res.error) errors.whatsapp = res.error;
        }
      } catch (err) {
        errors.whatsapp = err instanceof Error ? err.message : String(err);
      }
    }

    // 5. Email 渠道
    if (config.channels.email.enabled) {
      try {
        const smtpCfg = parseJsonSafe(await getConfig(userId, 'email_smtp_config'));
        const to =
          config.channels.email.to ||
          (typeof smtpCfg?.user === 'string' ? smtpCfg.user.trim() : '');
        if (smtpCfg && to) {
          const res = await this.senders.sendEmail(getConfig, userId, {
            to,
            subject: `[个人助理] ${title}`,
            body: content,
          });
          if (res.ok) channelsDelivered.push('email');
          else if (res.error) errors.email = res.error;
        }
      } catch (err) {
        errors.email = err instanceof Error ? err.message : String(err);
      }
    }

    // 广播 Personal Agent 专属实时事件，供前端弹出可交互卡片 + 触发浏览器原生 Notification
    if (config.channels.webChat) {
      this.senders.broadcast(userId, {
        type: 'personal_agent_outreach',
        data: {
          id: outreachId,
          kind,
          priority,
          title,
          content,
          sessionId,
          followUpId,
          channelsDelivered,
          createdAt,
        },
      });
    }

    return { sessionId, channelsDelivered, errors };
  }
}
