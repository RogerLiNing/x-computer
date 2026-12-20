import { accountReader } from '../qq/qqAccounts.js';
import { randomBytes, createHash } from 'node:crypto';
import type { AppDatabase } from '../db/database.js';
import type { ChannelReplyAddress } from '../scheduler/ScheduledOccurrenceService.js';
import type { QQMessagePayload } from '../qq/qqService.js';
import type { WorkGroupService } from './WorkGroupService.js';
import type { WorkGroup } from './types.js';

type Transport = {
  validate(uid: string, address: ChannelReplyAddress): Promise<void>;
  send(uid: string, address: ChannelReplyAddress, text: string): Promise<boolean>;
};
type Binding = { groupId: string; peer: string; seen: string[] };
const key = 'im_qq_supervisor_v1';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

function progress(g: WorkGroup) {
  const states = { pending:'待执行', running:'执行中', done:'已完成', waiting_user:'等你拍板', failed:'失败' };
  return [g.title, ...g.plan.map(s => s.botName + ' · ' + states[s.status] + ' ' + s.task),
    g.pendingDecision?.question, g.pendingDecision?.options?.join(' / ')].filter(Boolean).join('\n');
}

export class QQSupervisor {
  private codes = new Map<string, { groupId: string; code: string; until: number }>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(private db: Pick<AppDatabase, 'getConfig'|'setConfig'>,
    private groups: Pick<WorkGroupService, 'getGroup'|'postUserReply'|'inferQQIntent'|'createGroup'>, private transport: Transport) {}

  private async binding(uid: string): Promise<Binding | null> {
    return JSON.parse(await this.db.getConfig(uid, key) || 'null');
  }

  async issue(uid: string, groupId: string) {
    if (!await this.groups.getGroup(uid, groupId)) throw new Error('项目群不存在');
    const code = randomBytes(8).toString('hex');
    this.codes.set(uid, { groupId, code, until: Date.now() + 300000 });
    return '主管绑定 ' + code;
  }

  revoke(uid: string, groupId: string) {
    return this.enqueue(uid, () => this.clear(uid, groupId));
  }

  private async clear(uid: string, groupId: string) {
    if (this.codes.get(uid)?.groupId === groupId) this.codes.delete(uid);
    if ((await this.binding(uid))?.groupId === groupId) await this.db.setConfig(uid, key, 'null');
  }

  async handle(uid: string, msg: QQMessagePayload): Promise<boolean> {
    const text = msg.text.trim();
    const pairing = text.startsWith('主管绑定');
    if (msg.messageType !== 'private') {
      if (this.codes.get(uid)?.code === text.slice(4).trim()) this.codes.delete(uid);
      return pairing;
    }
    if (!pairing && msg.attachments?.length) return false;
    return (await this.enqueue(uid, () => this.process(uid,msg,text))) !== false;
  }

  private enqueue<T>(uid: string, run: () => Promise<T>) {
    const job = (this.queues.get(uid) ?? Promise.resolve()).then(run);
    const tail = job.then(() => {}, () => {});
    this.queues.set(uid, tail);
    return job.finally(() => {
      if (this.queues.get(uid) === tail) this.queues.delete(uid);
    });
  }

  private async process(uid: string, msg: QQMessagePayload, text: string) {
    const origin = msg.origin;
    if (!origin?.accountId || !msg.fromId || msg.chatId !== msg.fromId || !msg.messageId) return;
    const address: ChannelReplyAddress = { channel: 'qq', targetType: 'private', target: msg.fromId,
      accountId: origin.accountId, configDigest: origin.configDigest };
    await this.transport.validate(uid, address);
    const send = async (value: string) => {
      if (!await this.transport.send(uid, address, value.slice(0, 1600))) throw new Error('QQ 回复未确认');
    };
    const peer = hash(JSON.stringify([origin.accountId, msg.qqId, msg.fromId, origin.configDigest]));
    const id = hash(msg.messageId);
    if (text.startsWith('主管绑定')) {
      const pending = this.codes.get(uid);
      if (!pending || pending.until <= Date.now() || text.slice(4).trim() !== pending.code)
        return send('口令无效或已过期，请在项目群的「QQ 主管」重新获取。');
      this.codes.delete(uid);
      const group = await this.groups.getGroup(uid, pending.groupId);
      if (!group) return send('项目群已不存在。');
      await this.db.setConfig(uid, key, JSON.stringify({ groupId: group.id, peer, seen: [id] }));
      return send('已绑定「' + group.title + '」。发送“主管 进度”“主管 结果”或“主管 你的要求”。发送“主管 解绑”退出。');
    }
    const link = await this.binding(uid);
    const bound = link?.peer === peer ? link : null;
    if (bound?.seen.includes(id)) return;
    if (text === '主管 解绑' && bound) {
      await this.clear(uid,bound.groupId);
      return send('已解除主管绑定。');
    }
    const cfg = JSON.parse(await accountReader(this.db.getConfig.bind(this.db),msg.qqId || '')(uid,'qq_config') || 'null');
    const owner = cfg?.dmPolicy === 'allowlist' && cfg.allowFrom?.length === 1 && cfg.allowFrom[0] === msg.fromId;
    if (!owner && !bound) return false;
    const current = bound ? await this.groups.getGroup(uid,bound.groupId) : null;
    const intent = await this.groups.inferQQIntent(uid,text,current);
    if (!intent) return send('暂时无法确认你的意图，未执行操作，请稍后重试。');
    if (intent.action === 'chat') return false;
    if (intent.action === 'clarify') return send('你想组建 AI 协作群，还是创建共享文件空间？');
    const seen = [...(bound?.seen ?? []).slice(-63),id];
    if (intent.action === 'create') {
      if (!owner) return send('请先将此机器人私聊白名单设为仅你本人。');
      let created = false;
      try {
        await this.transport.validate(uid,address);
        const group = await this.groups.createGroup(uid,{title:intent.title,goal:text,qqTeam:intent.team,
          awaitSettlement:true,onCreated:async g=>{
            created = true;
            await this.db.setConfig(uid,key,JSON.stringify({groupId:g.id,peer,seen}));
            this.codes.delete(uid);
            await send('已创建并切换到 IM 群「'+g.title+'」\nX 主管正在组织协作：\n'+
              g.plan.map(s=>s.botName+' · '+s.task).join('\n')).catch(()=>console.warn('[QQ] group receipt unavailable'));
          }});
        if (group.status !== 'completed') return send(progress(group));
        const summary = [...group.messages].reverse().find(m=>m.type==='summary');
        return send('「'+group.title+'」协作完成\n'+group.plan.map(s=>'✓ '+s.botName).join('  ')+
          '\n'+(summary?.content || progress(group)).replace(/\*\*/g,''));
      } catch {
        return send(created ? '群已创建，协作中断，请查看 IM 群进度。' : '暂时无法确认建群结果，请在 IM 项目群中核对。');
      }
    }
    if (!bound || !current) return send('请先在项目群点击「QQ 主管」，用此机器人私聊绑定。');
    bound.seen = seen;
    await this.db.setConfig(uid,key,JSON.stringify(bound));
    let group = current;
    if (intent.action === 'progress') return send(progress(group));
    if (intent.action === 'reply') {
      if (group.status === 'running') return send(progress(group) + '\n执行中，未提交新要求。请待本轮结束后再发。');
      group = await this.groups.postUserReply(uid, group.id, text, { awaitSettlement: true });
    }
    if ((await this.binding(uid))?.peer !== peer) return;
    if (group.pendingDecision || group.status === 'running') return send(progress(group));
    const answer = [...group.messages].reverse().find(m => m.senderKind === 'supervisor' || m.senderKind === 'system');
    return send(group.title + '\n' + (answer?.content || progress(group)));
  }
}
