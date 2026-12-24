import type { SupervisorMedia, RecentMedia, MediaAction } from './SupervisorMedia.js';
import type { Note } from './SupervisorTeam.js';
import { refresh, phases, describe, needsAttention, version, type Register } from './Chief.js';
import { accountReader } from '../qq/qqAccounts.js';
import { randomBytes, createHash } from 'node:crypto';
import type { AppDatabase } from '../db/database.js';
import type { ChannelReplyAddress } from '../scheduler/ScheduledOccurrenceService.js';
import type { QQMessagePayload } from '../qq/qqService.js';
import type { WorkGroupService } from './WorkGroupService.js';
import type { WorkGroup } from './types.js';

type Transport = {
  sendImage?(uid:string,address:ChannelReplyAddress,image:Buffer,messageId:string): Promise<boolean>;
  validate(uid: string, address: ChannelReplyAddress): Promise<void>;
  send(uid: string, address: ChannelReplyAddress, text: string): Promise<boolean>;
};
type Binding = {
  media?: RecentMedia;
  service?: {address:ChannelReplyAddress; qqId?:string; records:Register; day?:string};
 groupId: string; recentId?: string; brief?: { until: number; rows: BriefRow[] }; peer: string; seen: string[] };
const key = 'im_qq_supervisor_v1';
const hash = (s: string) => createHash('sha256').update(s).digest('hex');

type BriefRow = { id: string; decision?: string };
const priority = { waiting_user: 0, failed: 1, running: 2, completed: 3 };
const labels = { waiting_user: '等你决定', failed: '失败', running: '执行中', completed: '已完成' };

function buildBrief(groups: WorkGroup[], attention: boolean, records:Register={}, heading?:string) {
  const rank=(g:WorkGroup)=>needsAttention(records[g.id]?.assessment) ? 0 : priority[g.status];
  const sorted = groups.filter(g => !attention || rank(g)<=1)
    .sort((a,b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  const rows: BriefRow[] = [];
  const clip = (value: string, limit: number) => {
    const line = value.replace(/\s+/g,' ').trim();
    return line.length > limit ? line.slice(0,limit)+'…' : line;
  };
  let text = heading || (attention ? '需要你处理' : '项目简报');
  for (const g of sorted) {
    const step = g.plan.find(s => s.status === 'failed' || s.status === 'running') ??
      g.plan.find(s => s.status === 'pending');
    const review = records[g.id]?.assessment;
    const detail = g.pendingDecision?.question ||
      (step && step.botName+' · '+step.task) ||
      [...g.messages].reverse().find(m=>m.type==='summary')?.content || g.goal;
    const body = review && g.status==='completed' ? (heading === '主管复核' ? describe(review) : phases[review.phase]+'\n'+clip(review.note,110))
      : labels[g.status]+'\n'+clip(g.pendingDecision?.question || review?.note || detail,110);
    const line = '\n'+(rows.length+1)+'. '+clip(g.title,40)+' · '+body;
    if (text.length + line.length > 1500) break;
    text += line;
    rows.push({id:g.id,decision:g.pendingDecision?.id});
  }
  if (!sorted.length) text = attention ? '目前没有待决定或失败的项目。' : '暂无关联项目。';
  if (attention && Object.values(records).some(r=>r.assessment.verdict==='unknown'))
    text += '\n部分项目尚未核实，请查看完整简报。';
  if (rows.length < sorted.length) text += '\n另有 '+(sorted.length-rows.length)+' 个项目，请在 IM 查看。';
  return { text, rows };
}

function progress(g: WorkGroup) {
  const states = { pending:'待执行', running:'执行中', done:'已完成', waiting_user:'等你拍板', failed:'失败' };
  return [g.title, ...g.plan.map(s => s.botName + ' · ' + states[s.status] + ' ' + s.task),
    g.pendingDecision?.question, g.pendingDecision?.options?.join(' / ')].filter(Boolean).join('\n');
}

export class QQSupervisor {
  private pending = new Map<string,{text:string;until:number}>();
  private codes = new Map<string, { groupId: string; code: string; until: number }>();
  private queues = new Map<string, Promise<unknown>>();

  constructor(private db: Pick<AppDatabase, 'getConfig'|'setConfig'>,
    private groups: Pick<WorkGroupService, 'getGroup'|'listGroups'|'answerQQQuestion'|'postUserReply'|'inferQQIntent'|'createGroup'> & Partial<Pick<WorkGroupService,'writeUpdates'|'inspectProject'|'coordinate'|'manageNotes'>>, private transport: Transport,
    private media?: Pick<SupervisorMedia,'run'|'receive'>) {}

  private ownerId?:string;

  start(uid:string) {
    if (!uid || this.ownerId) return;
    this.ownerId=uid;
    let busy=false;
    const run=async()=>{
      if (busy) return;
      busy=true;
      try { await this.tick(uid); }
      catch { console.warn('[QQ] 主管巡查失败'); }
      finally { busy=false; }
    };
    setInterval(()=>void run(),60000).unref();
    setTimeout(()=>void run(),15000).unref();
  }

  private async assess(uid:string, groups:WorkGroup[], link:Binding, now:number, force=false) {
    const inspect=this.groups.inspectProject;
    if (!inspect || !link.service) return {};
    return refresh(groups,link.service.records,now,g=>inspect.call(this.groups,uid,g),force);
  }

  private async personalBrief(uid:string, groups:WorkGroup[], records:Register, heading:string, morning:boolean) {
    const rank=(g:WorkGroup)=>needsAttention(records[g.id]?.assessment) ? 0 : priority[g.status];
    const ordered=[...groups].sort((a,b)=>rank(a)-rank(b)||b.updatedAt-a.updatedAt);
    const rows:BriefRow[]=[];
    if (!ordered.length) return {text:heading+'\n目前没有需要跟进的事。',rows};
    const batch=ordered.slice(0,12);
    const updates=await this.groups.writeUpdates?.(uid,batch,records,morning).catch(()=>[]) ?? [];
    // Never fall back to raw review notes, including old cached assessments.
    const safe=(s?:string)=>s && s.length<=300 && !/验收|返工|占位|交付|失败|请用户|待你补充|未核实|需修订|复核|审核意见|verdict|\*\*|[{}]/i.test(s);
    let text=heading;
    for (const [i,g] of batch.entries()) {
      const question=g.pendingDecision?.question;
      const topic=safe(g.title) && !/https?:/i.test(g.title) ? '「'+g.title.slice(0,40)+'」' : '这件事';
      const fallback=safe(question) ? topic+'想请你定一下，'+question :
        g.status==='running' ? topic+'还在进行中。' : '';
      const body = safe(updates[i]) ? updates[i].trim() : fallback;
      if (!body) continue;
      const withTopic = !morning && topic !== '这件事' && !body.includes(g.title.slice(0, 8))
        ? `${topic}：${body}`
        : body;
      const line='\n\n'+(ordered.length>1 ? (rows.length+1)+'. ' : '')+withTopic;
      if (text.length+line.length>1500) break;
      text+=line;
      rows.push({id:g.id,decision:g.pendingDecision?.id});
    }
    if (!rows.length) return {text:heading+'\n这次没能整理出最新进展，你可以稍后再问我。',rows};
    if (rows.length<ordered.length) text+='\n其余事项可以在群里查看。';
    return {text,rows};
  }

  tick(uid:string,now=Date.now()) {
    return this.enqueue(uid,async()=>{
      for (const link of await this.bindings(uid)) {
        if (!link.service) continue;
        try { await this.tickBinding(uid,link,now); }
        catch { console.warn('[QQ] 单个主管订阅巡查失败'); }
      }
    });
  }

  private async tickBinding(uid:string,link:Binding,now:number) {
    if (!link.service) return;
    const service=link.service;
    const {address,qqId,records}=service;
    const cfg=JSON.parse(await accountReader(this.db.getConfig.bind(this.db),qqId || '')(uid,'qq_config') || 'null');
    if (cfg?.dmPolicy!=='allowlist'||cfg.allowFrom?.length!==1||cfg.allowFrom[0]!==address.target ||
      address.channel!=='qq'||address.targetType!=='private'||
      hash(JSON.stringify([address.accountId,qqId,address.target,address.configDigest]))!==link.peer) return;
    const local=new Date(now+8*3600000).toISOString();
    const day=local.slice(0,10);
    const hour=Number(local.slice(11,13));
    const morning=hour>=8 && hour<12 && service.day!==day;
    const groups=await this.groups.listGroups(uid);
    if (!groups.length) return;
    const changed=groups.some(g=>g.status!=='running' &&
      (records[g.id]?.version!==version(g)||records[g.id]?.due<=now));
    const daytime=hour>=8 && hour<21;
    const pending=groups.some(g=>records[g.id]?.pending && !records[g.id]?.notified);
    if (!morning && !changed && !(daytime && pending)) return;
    await this.transport.validate(uid,address);
    const next=await this.assess(uid,groups,link,now);
    const fresh=await this.groups.listGroups(uid);
    if (fresh.length!==groups.length || fresh.some(g=>!groups.some(old=>old.id===g.id && version(old)===version(g)))) return;
    const reminders=groups.filter(g=>{
      const row=next[g.id];
      if (!row || row.notified) return false;

      return g.status==='failed'||g.status==='waiting_user'||needsAttention(row.assessment)||
        (row.pending && row.assessment.phase==='ongoing');
    });
    service.records=next;
    for (const group of reminders) next[group.id].pending=true;
    let message='';
    if (morning || (daytime && reminders.length)) {
      const brief=await this.personalBrief(uid,morning ? groups : reminders,next,morning?'主管晨报 · '+day:'主管跟进',morning);
      const latest=await this.groups.listGroups(uid);
      if (latest.length!==groups.length || latest.some(g=>!groups.some(old=>old.id===g.id && version(old)===version(g)))) return;
      link.brief={rows:brief.rows,until:now+300000};
      for (const row of brief.rows) if (next[row.id]) {
        next[row.id].notified=true;
        next[row.id].pending=false;
      }
      if (morning) service.day=day;
      message=brief.text;
    }
    // Claim before sending, including across restarts with ambiguous receipts.
    await this.save(uid,link);
    if (message) {
      await this.transport.validate(uid,address);
      if (!await this.transport.send(uid,address,message)) throw Error('QQ 回执未确认');
    }
  }

  // Reads accept the legacy single record. Writes are serialized per uid by enqueue.
  private async bindings(uid:string):Promise<Binding[]> {
    const data=JSON.parse(await this.db.getConfig(uid,key) || 'null');
    if (data===null) return [];
    if (data.version===2 && Array.isArray(data.bindings)) return data.bindings;
    if (typeof data.peer==='string' && Array.isArray(data.seen)) return [data];
    throw Error('未知主管绑定格式，拒绝覆盖');
  }

  private async binding(uid:string,peer:string) {
    return (await this.bindings(uid)).find(b=>b.peer===peer);
  }

  private async save(uid:string,link:Binding) {
    const entries=await this.bindings(uid);
    const bindings=entries.filter(b=>b.peer!==link.peer);
    bindings.push(link);
    await this.db.setConfig(uid,key,JSON.stringify({version:2,bindings}));
  }

  private async switchGroup(uid:string,peer:string,groupId:string,id:string) {
    const existing=await this.binding(uid,peer);
    await this.save(uid,{groupId,peer,seen:[...(existing?.seen??[]).slice(-63),id],service:existing?.service});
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

  private async clear(uid: string, groupId: string, peer?:string) {
    if (!peer && this.codes.get(uid)?.groupId === groupId) this.codes.delete(uid);
    const all=await this.bindings(uid);
    const bindings=all.filter(b=>b.groupId!==groupId || (peer!==undefined && b.peer!==peer));
    if (bindings.length!==all.length) await this.db.setConfig(uid,key,JSON.stringify({version:2,bindings}));
  }

  async handle(uid: string, msg: QQMessagePayload): Promise<boolean> {
    const text = msg.text.trim();
    const pairing = text.startsWith('主管绑定');
    if (msg.messageType !== 'private') {
      if (this.codes.get(uid)?.code === text.slice(4).trim()) this.codes.delete(uid);
      return pairing;
    }
    if (msg.attachments?.length && (!this.media || pairing || msg.attachments.some(a=>a.kind!=='file' && a.kind!=='image'))) return false;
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
      for (let offset = 0; offset < value.length; offset += 1600) {
        if (!await this.transport.send(uid, address, value.slice(offset, offset + 1600))) throw new Error('QQ 回复未确认');
      }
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
      await this.switchGroup(uid,peer,group.id,id);
      return send('已绑定「' + group.title + '」。可以直接问各群进展、待办事项，或描述要交办的工作。发送“主管 解绑”退出。');
    }
    const link = await this.binding(uid,peer);
    const bound = link?.peer === peer ? link : null;
    if (bound?.seen.includes(id)) return;
    if (msg.attachments?.length && !bound) return false;
    if (text === '主管 解绑' && bound) {
      this.pending.delete(uid + ':' + peer);
      await this.clear(uid,bound.groupId,peer);
      return send('已解除主管绑定。');
    }
    const cfg = JSON.parse(await accountReader(this.db.getConfig.bind(this.db),msg.qqId || '')(uid,'qq_config') || 'null');
    const owner = cfg?.dmPolicy === 'allowlist' && cfg.allowFrom?.length === 1 && cfg.allowFrom[0] === msg.fromId;
    if (!owner && (!bound || msg.attachments?.length)) return false;
    // A pairing alone grants one project. Cross-project routing also requires the sole allowed sender.
    const candidates = bound ? (await this.groups.listGroups(uid)).filter(g=>owner || g.id===bound.groupId) : [];
    const contextKey = uid + ':' + peer;
    const pending = this.pending.get(contextKey);
    const previous = pending && pending.until > Date.now() ? pending.text : undefined;
    const rows = bound?.brief && bound.brief.until > Date.now() ? bound.brief.rows : [];
    const incoming = msg.attachments ?? [];
    const recent = bound?.media && bound.media.until > Date.now() ? bound.media.paths : [];
    // Strip ephemeral QQ download credentials and attachment names before routing.
    const instruction = incoming.length ? text.replace(/<(?:file|image|application|text),[^>]*>/g,'').trim() : text;
    const media = incoming.length ? {current:true,types:incoming.map(a=>a.kind)}
      : recent.length ? {current:false,types:recent.map(p=>p.split('.').at(-1) ?? '')} : undefined;
    const intent = !instruction && incoming.length ? {action:'read' as const}
      : await this.groups.inferQQIntent(uid,instruction,candidates,bound?.recentId ?? bound?.groupId,previous,rows.map(r=>r.id),media);
    if (incoming.length || intent?.action==='generate' || intent?.action==='edit' || intent?.action==='read') {
      if (!owner || !bound || !this.media) return false;
      const action: MediaAction = intent?.action==='edit' || intent?.action==='generate' ? intent.action : 'read';
      if (!incoming.length && !recent.length && action==='read') return false;
      bound.seen = [...bound.seen.slice(-63),id];
      if (incoming.length) bound.media = undefined;
      await this.save(uid,bound);
      this.pending.delete(contextKey);
      let output;
      try {
        const paths = incoming.length ? await this.media.receive(uid,incoming) : recent;
        if (incoming.length && paths.length !== incoming.length) return send('有附件未能保存，请重新发送。');
        if (incoming.length) {
          bound.media = {paths,until:Date.now()+3600000};
          await this.save(uid,bound);
        }
        await this.transport.validate(uid,address);
        output = await this.media.run(uid,action,instruction,paths);
      } catch {
        return send(action==='read' ? '附件读取失败，请检查文件格式、大小或稍后重试。' : '这次没有拿到可用图片，原图未改动。请稍后重试。');
      }
      if ((await this.binding(uid,peer))?.peer !== peer) return;
      if (output.image) {
        bound.media = {paths:output.paths,until:Date.now()+3600000};
        await this.save(uid,bound);
        if (await this.transport.sendImage?.(uid,address,output.image,msg.messageId)) return;
        return send('图片回执未确认，未重复发送。'+output.text);
      }
      return send(output.text);
    }
    // 路由不确定时，直接放行给完整 AI 助手处理，绝不拦截吞掉用户消息
    if (!intent) return false;
    this.pending.delete(contextKey);
    if (intent.action === 'chat') return false;
    if (intent.action === 'clarify') {
      if (!candidates.length) return false;
      this.pending.set(contextKey,{text:previous ?? text,until:Date.now()+300000});
      return send('这件事交给哪个群？请回复群名或说明主题。\n'+candidates.map(g=>g.title).join('\n'));
    }
    const seen = [...(bound?.seen ?? []).slice(-63),id];
    const memoryKey='im_qq_notes_v1_'+peer;
    const stored=owner && bound ? JSON.parse(await this.db.getConfig(uid,memoryKey) || '[]') : [];
    const notes:Note[]=Array.isArray(stored) ? stored : [];
    if (intent.action==='remember'||intent.action==='forget'||intent.action==='recall'||intent.action==='team') {
      if (!owner || !bound) return false;
      if (intent.action==='recall') return send(notes.length ?
        '已保存的工作约定\n'+notes.map((n,i)=>(i+1)+'. '+n.text).join('\n') : '目前没有保存的工作约定。');
      if (intent.action!=='team') {
        const change=await this.groups.manageNotes?.(uid,intent.action,text,notes);
        // 若模型判断这句话并不是在修改工作偏好（例如是写作/定时/学习任务），直接放行给主 AI 助手执行
        if (!change) {
          if (intent.action === 'forget') return send('未找到要删除的工作约定条目，可以发“查看已保存约定”确认序号。');
          return false;
        }
        await this.db.setConfig(uid,memoryKey,JSON.stringify(change.notes));
        bound.seen=seen;
        await this.save(uid,bound);
        return send(change.reply);
      }
      if (!this.groups.coordinate) return send('协作暂不可用。');
      bound.seen=seen;
      await this.save(uid,bound);
      const verify=async()=>{
        await this.transport.validate(uid,address);
        if ((await this.binding(uid,peer))?.peer!==peer) throw Error('QQ binding changed');
      };
      const result=await this.groups.coordinate(uid,text,candidates,notes,verify);
      if (result.groupId) {
        bound.recentId=result.groupId;
        await this.save(uid,bound);
      }
      return send(result.reply);
    }
    if (intent.action==='subscription_status') {
      if (!owner || !bound?.service || uid!==this.ownerId) return send('当前机器人未开启主管晨报和主动跟进。');
      return send('当前机器人已开启主管晨报和主动跟进。北京时间每天 08:00 发送晨报，08:00 至 21:00 有需要处理的变化时提醒。');
    }
    if (intent.action==='subscribe'||intent.action==='unsubscribe'||intent.action==='move_subscription') {
      if (!bound || !owner || uid!==this.ownerId) return send('仅已配置的主管账号本人可开关主动服务。');
      if (intent.action==='unsubscribe') delete bound.service;
      else {
        const bindings = await this.bindings(uid);
        const others = bindings.filter(b => b.peer !== peer && b.service);
        if (others.length && intent.action !== 'move_subscription')
          return send('另一个机器人已经在发晨报和主动跟进了。为避免重复，这里没有开启。需要的话，可以让我把订阅迁到这里。');
        if (intent.action === 'move_subscription') {
          if (!others.length) return send(bound.service ? '已经只有这里在接收晨报和主动跟进了。' : '没有找到可迁移的订阅，设置未变。');
          if (others.length !== 1 || bound.service) return send('有多份订阅，暂时无法确定要迁移哪一份，设置未变。');
          const source = others[0];
          const target = bindings.find(b => b.peer === peer);
          if (!target || !source.service) return send('绑定已变化，设置未变。');
          // Preserve claimed reminders and morning day, never reuse the other bot's address.
          target.service = { ...source.service, address, qqId: msg.qqId };
          target.seen = seen;
          delete source.service;
          await this.db.setConfig(uid,key,JSON.stringify({version:2,bindings}));
          return send('迁好了，晨报和主动跟进以后只发到这里。原来的机器人已停止这两项推送。');
        }
        bound.service ??= {address,qqId:msg.qqId,records:{}};
      }
      bound.seen=seen;
      await this.save(uid,bound);
      return send(bound.service ? '已开启主管跟进和每日晨报。北京时间每天 8 点汇报，白天有需要处理的变化再提醒。' : '已停止主管主动跟进和晨报。');
    }
    if (intent.action === 'brief'||intent.action==='audit'||intent.action==='morning') {
      if (!bound) return send('请先在项目群关联 QQ 主管。');
      const now=Date.now();
      const records=await refresh(candidates,owner ? bound.service?.records ?? {} : {},now,
        g=>this.groups.inspectProject?.(uid,g) ?? Promise.resolve(undefined),intent.action==='audit');
      if (owner && bound.service) bound.service.records=records;
      const brief = intent.action==='morning' ? await this.personalBrief(uid,candidates,records,'主管晨报 · 即时查看',true)
        : buildBrief(candidates,intent.action==='brief' && intent.attention,records,
        intent.action==='audit'?'主管复核':undefined);
      await send(brief.text);
      for (const row of brief.rows) if (records[row.id] && needsAttention(records[row.id].assessment)) {
        records[row.id].notified=true;
        records[row.id].pending=false;
      }
      bound.brief = { rows: brief.rows, until: Date.now()+300000 };
      bound.seen = seen;
      await this.save(uid,bound);
      return;
    }
    if (intent.action === 'create') {
      if (!owner) return send('请先将此机器人私聊白名单设为仅你本人。');
      let created = false;
      try {
        await this.transport.validate(uid,address);
        const group = await this.groups.createGroup(uid,{title:intent.title,goal:text,qqTeam:intent.team,
          awaitSettlement:true,onCreated:async g=>{
            created = true;
            await this.switchGroup(uid,peer,g.id,id);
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
    const current = candidates.find(g=>g.id===intent.groupId);
    if (!bound || !current) return send('请先在项目群点击「QQ 主管」，用此机器人私聊绑定。');
    if (intent.action === 'reply' && intent.item !== undefined) {
      const row = rows[intent.item-1];
      const fresh = await this.groups.getGroup(uid,current.id);
      if (!fresh || row?.id !== current.id || row.decision !== fresh.pendingDecision?.id)
        return send('该项已变化，请重新查看简报后再决定。本次未提交。');
    }
    bound.recentId = current.id;
    bound.seen = seen;
    await this.save(uid,bound);
    let group = current;
    if (intent.action === 'progress') return send(progress(group));
    const request = intent.resumePending && previous ? previous + '\n补充说明：' + text : text;
    if (intent.action === 'question') {
      const answer = await this.groups.answerQQQuestion(uid,group.id,request,notes,'query' in intent ? intent.query : undefined);
      return send(answer);
    }
    if (intent.action === 'reply') {
      if (group.status === 'running') return send(progress(group) + '\n执行中，未提交新要求。请待本轮结束后再发。');
      group = await this.groups.postUserReply(uid, group.id, request, { awaitSettlement: true, skipNotify: true, ...(notes.length ? {notes} : {}) });
    }
    if ((await this.binding(uid,peer))?.peer !== peer) return;
    if (group.pendingDecision || group.status === 'running') return send(progress(group));
    const history = [...group.messages].reverse();
    const answer = (intent.action === 'result' && history.find(m=>m.type==='summary'||m.type==='deliverable')) ||
      history.find(m => m.senderKind === 'supervisor' || m.senderKind === 'system');
    return send((intent.action === 'result' ? '「' + group.title + '」\n' : '') + (answer?.content || progress(group)).replace(/\*\*/g,''));
  }
}
