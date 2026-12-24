import { describe, expect, it, vi } from 'vitest';
import { WorkGroupService } from './WorkGroupService.js';
import type { AppDatabase } from '../db/database.js';
import type { PersonalAgentService } from '../personal-agent/PersonalAgentService.js';

function createFakeDb() {
  const configs = new Map<string, string>();
  const keyOf = (u: string, k: string) => `${u}::${k}`;
  const db = {
    async getConfig(userId: string, key: string) {
      return configs.get(keyOf(userId, key));
    },
    async setConfig(userId: string, key: string, value: string) {
      configs.set(keyOf(userId, key), value);
    },
    async ensureUser() {},
  } as unknown as AppDatabase;
  return { db, configs };
}

describe('WorkGroupService supervisor orchestration', () => {
  it('handles bot Q&A with supervisor, pauses for user decision with QQ/Email notify, and resumes after user reply', async () => {
    const fake = createFakeDb();
    await fake.db.setConfig(
      'u1',
      'x_agents',
      JSON.stringify([
        {
          id: 'bot-research',
          name: '调研小王',
          avatar: '🕵️',
          role: '调研员',
          systemPrompt: '你是调研员',
          toolNames: [],
          createdAt: 1,
          updatedAt: 1,
        },
        {
          id: 'bot-dev',
          name: '研发老张',
          avatar: '🧑‍💻',
          role: '工程师',
          systemPrompt: '你是工程师',
          toolNames: [],
          createdAt: 1,
          updatedAt: 1,
        },
      ]),
    );

    const notifyEvent = vi.fn().mockResolvedValue({
      id: 'po-1',
      channelsDelivered: ['web_chat', 'qq', 'email'],
    });
    const personalAgentService = { notifyEvent } as unknown as PersonalAgentService;
    const broadcast = vi.fn();

    let callCount = 0;
    const llmCall = vi.fn(async ({ systemPrompt }: { systemPrompt: string; userPrompt: string }) => {
      callCount += 1;
      // 1. 主管分工
      if (systemPrompt.includes('正在给群里的 Bot 团队分工')) {
        return JSON.stringify({
          steps: [
            { botId: 'bot-research', task: '调研竞品定价方案' },
            { botId: 'bot-dev', task: '落地计费模块并确定上线策略' },
          ],
        });
      }
      // 2. 调研小王先问主管一个细节问题
      if (callCount === 2) {
        return JSON.stringify({
          status: 'ask_supervisor',
          question: '竞品范围需要覆盖海外 SaaS 吗？',
          message: '想确认调研范围',
        });
      }
      // 3. 主管直接代答
      if (systemPrompt.includes('你的下属 Bot 刚刚在群里向你提问')) {
        return JSON.stringify({
          action: 'answer',
          answer: '以国内主流竞品为主，顺带列出 2 家海外标杆即可。',
        });
      }
      // 4. 调研小王得到答复后完成任务
      if (callCount === 4) {
        return JSON.stringify({
          status: 'done',
          message: '竞品定价调研已完成：主流月费在 99~299 元之间。',
        });
      }
      // 5. 研发老张遇到商业定价决策，请求老板拍板
      if (callCount === 5) {
        return JSON.stringify({
          status: 'need_user_decision',
          question: '首月推广价定 99 元还是 199 元？',
          options: ['定 99 元快速获客', '定 199 元保毛利'],
          message: '需要老板拍板定价',
        });
      }
      // 6. 老板拍板后，研发老张完成交付
      if (callCount === 6) {
        return JSON.stringify({
          status: 'done',
          message: '已按老板拍板的 99 元首月方案完成计费配置。',
        });
      }
      // 7. 主管最终总结
      return '调研与计费落地已全部完成，按 99 元首月推广方案上线就绪。';
    });

    const service = new WorkGroupService({
      db: fake.db,
      personalAgentService,
      broadcast,
      llmCall,
    });

    const pausedGroup = await service.createGroup('u1', {
      goal: '制定并落地新版会员定价方案',
      awaitSettlement: true,
    });

    // 应当停在等待用户拍板状态
    expect(pausedGroup.status).toBe('waiting_user');
    expect(pausedGroup.pendingDecision?.question).toContain('99 元还是 199 元');
    expect(pausedGroup.pendingDecision?.options).toEqual(['定 99 元快速获客', '定 199 元保毛利']);
    expect(pausedGroup.pendingDecision?.selectionMode).toBe('single');
    expect(pausedGroup.pendingDecision?.notifiedChannels).toEqual(expect.arrayContaining(['web_group', 'qq', 'email']));
    // 确认发生了：Bot 提问主管 + 主管解答 + Bot1 完成 + 主管暂停请示用户
    expect(pausedGroup.messages.some((m) => m.type === 'question_to_supervisor')).toBe(true);
    expect(pausedGroup.messages.some((m) => m.type === 'supervisor_answer')).toBe(true);
    expect(pausedGroup.messages.some((m) => m.type === 'decision_request')).toBe(true);
    expect(notifyEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u1',
        priority: 'urgent',
        source: 'work_group_decision',
      }),
    );

    // 用户在群里回复拍板，群任务自动恢复直至完成
    const finishedGroup = await service.postUserReply('u1', pausedGroup.id, '定 99 元快速获客', {
      awaitSettlement: true,
    });
    expect(finishedGroup.status).toBe('completed');
    expect(finishedGroup.pendingDecision).toBeNull();
    expect(finishedGroup.plan.every((s) => s.status === 'done')).toBe(true);
    expect(finishedGroup.messages.some((m) => m.type === 'user_decision')).toBe(true);
    expect(finishedGroup.messages.some((m) => m.type === 'summary')).toBe(true);
  });

  it('reads public pages itself and does not ask the user when a bot cannot browse', async () => {
    const fake = createFakeDb();
    const fetchPage = vi.fn(async (url: string) => {
      if (url.includes('github.com/trending')) {
        return {
          url,
          text: 'Today trending: acme/rocket',
          html: '<h2><a href="/acme/rocket">acme / rocket</a></h2>',
        };
      }
      if (url.includes('raw.githubusercontent.com/acme/rocket')) {
        return { url, text: 'Rocket is a CLI for launching demos.' };
      }
      return { url, text: 'page' };
    });

    const llmCall = vi.fn(async ({ systemPrompt, userPrompt }: { systemPrompt: string; userPrompt: string }) => {
      if (systemPrompt.includes('正在给群里的 Bot 团队分工')) {
        return JSON.stringify({
          steps: [{ botId: 'virtual-researcher', task: '读取 GitHub Trending 并总结仓库内容' }],
        });
      }
      if (systemPrompt.includes('所有 Bot 成员已经完成各自任务')) {
        return '已根据 Trending 页面和仓库 README 完成今日总结。';
      }
      if (userPrompt.includes('Rocket is a CLI')) {
        return JSON.stringify({
          status: 'done',
          message: '今日 Trending 重点仓库是 acme/rocket，README 说明它是用来启动演示的 CLI。',
        });
      }
      return JSON.stringify({
        status: 'need_user_decision',
        question: '请提供今日 GitHub Trending 的原始 HTML或完整仓库清单，或开放只读网页访问权限',
        options: ['方案A：请老板提供清单', '方案B：开放网页访问'],
        message: '当前环境没有网页工具，无法抓取',
      });
    });

    const service = new WorkGroupService({
      db: fake.db,
      broadcast: vi.fn(),
      llmCall,
      fetchPage,
    });

    const group = await service.createGroup('u1', {
      goal: '每天总结 https://github.com/trending 上面的GitHub仓库，还需要进入仓库看具体内容。',
      awaitSettlement: true,
    });

    expect(fetchPage).toHaveBeenCalled();
    expect(group.status).toBe('completed');
    expect(group.pendingDecision).toBeNull();
    expect(group.messages.some((m) => m.type === 'decision_request')).toBe(false);
    expect(group.messages.some((m) => m.content.includes('acme/rocket'))).toBe(true);
  });

  it('treats a user complaint as an instruction and resumes without asking again', async () => {
    const fake = createFakeDb();
    await fake.db.setConfig(
      'u1',
      'im_work_groups_v1',
      JSON.stringify([
        {
          id: 'grp-stuck',
          userId: 'u1',
          title: '项目群 · 每天总结',
          goal: '每天总结 https://github.com/trending',
          status: 'waiting_user',
          members: [],
          plan: [
            {
              id: 'step-1',
              botId: 'virtual-researcher',
              botName: '情报调研员',
              botAvatar: '🕵️',
              botRole: '资料收集与分析',
              systemPrompt: '你是情报调研员',
              task: '抓取 GitHub Trending 并阅读仓库',
              status: 'waiting_user',
              qaRounds: 2,
            },
          ],
          messages: [],
          pendingDecision: {
            id: 'dec-1',
            stepId: 'step-1',
            question: '请将今日 GitHub Trending 采集转交给具备 HTTP/网页工具的方案执行官',
            notifiedChannels: ['web_group'],
            createdAt: 1,
          },
          createdAt: 1,
          updatedAt: 1,
        },
      ]),
    );

    const fetchPage = vi.fn(async (url: string) => ({
      url,
      text: url.includes('trending') ? 'trending list' : 'readme body',
      html: url.includes('trending') ? '<a href="/acme/rocket">rocket</a>' : undefined,
    }));
    const llmCall = vi.fn(async ({ systemPrompt, userPrompt }: { systemPrompt: string; userPrompt: string }) => {
      if (systemPrompt.includes('所有 Bot 成员已经完成各自任务')) return '总结完成';
      if (userPrompt.includes('readme body') || userPrompt.includes('trending list')) {
        return JSON.stringify({ status: 'done', message: '已自行读完 Trending 和仓库内容。' });
      }
      return JSON.stringify({
        status: 'ask_supervisor',
        question: '仍然没有网页工具，请老板提供页面内容',
        message: '无法访问页面',
      });
    });

    const service = new WorkGroupService({
      db: fake.db,
      broadcast: vi.fn(),
      llmCall,
      fetchPage,
    });

    const finished = await service.postUserReply(
      'u1',
      'grp-stuck',
      '主管啊，你要让他们自己去访问页面，读取内容啊，你让我做什么给你',
      { awaitSettlement: true },
    );

    expect(finished.status).toBe('completed');
    expect(finished.messages.some((m) => m.type === 'user_decision')).toBe(false);
    expect(finished.messages.some((m) => m.content.includes('收到你的要求'))).toBe(true);
    expect(finished.messages.filter((m) => m.type === 'decision_request')).toHaveLength(0);
  });

  it('always offers clickable options when a real decision has none', async () => {
    const fake = createFakeDb();
    const llmCall = vi.fn(async ({ systemPrompt }: { systemPrompt: string }) => {
      if (systemPrompt.includes('正在给群里的 Bot 团队分工')) {
        return JSON.stringify({
          steps: [{ botId: 'virtual-builder', task: '决定是否对外发布' }],
        });
      }
      if (systemPrompt.includes('多人协作群')) {
        return JSON.stringify({
          status: 'need_user_decision',
          question: '要不要对外发布这版方案？',
          message: '对外发布需要老板确认',
        });
      }
      return '不应走到总结';
    });

    const service = new WorkGroupService({
      db: fake.db,
      broadcast: vi.fn(),
      llmCall,
    });

    const paused = await service.createGroup('u1', {
      goal: '准备一版对外发布方案',
      awaitSettlement: true,
    });

    expect(paused.status).toBe('waiting_user');
    expect(paused.pendingDecision?.options?.length).toBeGreaterThanOrEqual(2);
    expect(paused.pendingDecision?.selectionMode).toBe('single');
  });
});

it('reopens unresolved work, handles conversation, and retries a failed delivery', async () => {
  let offline = false;
  let route = '{"action":"resume"}';
  const llmCall = vi.fn(async ({ systemPrompt }: { systemPrompt: string }) => {
    if (offline && !systemPrompt.includes('用户反馈未解决')) return null;
    if (systemPrompt.includes('用户反馈未解决')) return route;
    if (systemPrompt.includes('多人协作群')) return '{"status":"done","message":"实际结果"}';
    return '总结';
  });
  const service = new WorkGroupService({ db: createFakeDb().db, broadcast: vi.fn(), llmCall });
  const group = await service.createGroup('u1', { goal: '输出计划', awaitSettlement: true });
  const reply = (text: string) => service.postUserReply('u1', group.id, text, { awaitSettlement: true });
  for (const text of ['所以，我什么都没看到啊', '问题还没解决啊']) {
    const result = await reply(text);
    expect(result.plan[0].task).toContain(text);
    expect(result.messages.at(-2)?.type).toBe('deliverable');
    expect(result.status).toBe('completed');
  }
  route='{"action":"reply","message":"见群内交付"}';
  expect((await reply('结果在哪里？')).messages.at(-1)?.content).toBe('见群内交付');
  llmCall.mockClear();
  await reply('谢谢！');
  expect(llmCall).toHaveBeenCalledTimes(1);
  offline = true;
  route='{"action":"resume"}';
  expect((await reply('重试')).status).toBe('failed');
  offline = false;
  expect((await reply('继续')).status).toBe('completed');
});

it('keeps calls on the correct member after reload, including shared page reuse', async () => {
  const db = createFakeDb().db;
  const service = new WorkGroupService({
    db, broadcast: vi.fn(),
    fetchPage: async url => ({ url, text: 'example text' }),
    llmCall: async () => JSON.stringify({ status: 'done', message: '交付' }),
  });
  const group = await service.createGroup('test', { goal: '查看 https://example.com/', awaitSettlement: true });
  const saved = await service.getGroup('test', group.id);
  const deliveries = saved!.messages.filter(message => message.type === 'deliverable');
  expect(deliveries.map(m => m.senderId)).toEqual(['virtual-researcher', 'virtual-builder']);
  expect(deliveries.map(m => m.stepId)).toEqual(group.plan.map(s => s.id));
  expect(deliveries.map(m => m.toolCalls?.map(c => c.toolName))).toEqual([
    ['group.web', 'group.context', 'group.generate'], ['group.context', 'group.generate'],
  ]);
  const calls = deliveries.flatMap(m => m.toolCalls ?? []);
  expect(new Set(calls.map(call => call.id)).size).toBe(calls.length);
  expect(calls.every(call => call.status === 'completed')).toBe(true);
});

it('routes private QQ by model intent, recruits specialists and handles the same event only once',async()=>{
  const {QQSupervisor}=await import('./QQSupervisor.js');
  const {db}=createFakeDb();
  await db.setConfig('u','qq_config',JSON.stringify({dmPolicy:'allowlist',allowFrom:['me']}));
  const ask=vi.fn()
    .mockResolvedValueOnce('{"action":"chat"}')
    .mockResolvedValueOnce('{"action":"create","title":"读书群","team":[{"name":"选书员","role":"选书"},{"name":"主持人","role":"主持"}]}')
    .mockResolvedValueOnce('{"steps":[]}')
    .mockResolvedValueOnce('{"status":"done","message":"选书完成"}')
    .mockResolvedValueOnce('{"status":"done","message":"准备讨论"}')
    .mockResolvedValueOnce('已安排讨论');
  const service=new WorkGroupService({db,llmCall:ask,broadcast:vi.fn()});
  const send=vi.fn(async()=>true);
  const bridge=new QQSupervisor(db,service,{validate:async()=>{},send});
  const receive=(text:string)=>bridge.handle('u',{text,messageType:'private',fromId:'me',chatId:'me',messageId:text,
    origin:{accountId:'bot',configDigest:'digest'}} as import('../qq/qqService.js').QQMessagePayload);
  expect(await receive('主管，不要创建群，只是问问')).toBe(false);
  const request='想要一个能帮我选书和主持讨论的团队';
  await Promise.all([receive(request),receive(request)]);
  const groups=await service.listGroups('u');
  expect(groups).toHaveLength(1);
  expect(groups[0].plan.map(s=>[s.botName,s.status])).toEqual([['选书员','done'],['主持人','done']]);
  expect(send).toHaveBeenCalledTimes(2);
});

it('selects a project by model choice, retains context and refuses ambiguous or unknown targets',async()=>{
  const {db}=createFakeDb();
  const {QQSupervisor}=await import('./QQSupervisor.js');
  const {IM_WORK_GROUPS_CONFIG_KEY}=await import('./types.js');
  await db.setConfig('u','qq_config',JSON.stringify({dmPolicy:'allowlist',allowFrom:['me']}));
  const groups=['建筑','绘画'].map((title,i)=>({id:String(i),title,goal:title,status:'completed',plan:[],members:[],messages:[],updatedAt:2-i}));
  await db.setConfig('u',IM_WORK_GROUPS_CONFIG_KEY,JSON.stringify(groups));
  const model=vi.fn().mockResolvedValueOnce('{"action":"progress","number":2}')
    .mockResolvedValueOnce('{"action":"reply","number":999}')
    .mockResolvedValueOnce('{"action":"reply","number":1,"resumePending":true}');
  const service=new WorkGroupService({db,llmCall:model,broadcast:vi.fn()});
  const post=vi.spyOn(service,'postUserReply').mockImplementation(async(uid,id)=> (await service.getGroup(uid,id))!);
  const send=vi.fn(async (_u:string,_a:unknown,_m:string)=>true);
  const bridge=new QQSupervisor(db,service,{validate:async()=>{},send});
  const receive=(text:string)=>bridge.handle('u',{text,messageType:'private',fromId:'me',chatId:'me',messageId:text,
    origin:{accountId:'bot',configDigest:'digest'}} as import('../qq/qqService.js').QQMessagePayload);
  await receive(await bridge.issue('u','0'));
  await receive('画布那边进展如何');
  expect(send.mock.calls.at(-1)?.[2]).toContain('绘画');
  await receive('再设计一个');
  expect(post).not.toHaveBeenCalled();
  expect(JSON.parse(model.mock.calls[1][0].userPrompt).projects[1].recent).toBe(true);
  await receive('说的是建筑');
  expect(post).toHaveBeenCalledWith('u','0',expect.stringContaining('再设计一个'),expect.objectContaining({awaitSettlement:true,skipNotify:true}));
});

it('uses the full tool-capable runAgent in answerQQQuestion so the supervisor acts instead of making excuses', async () => {
  const { db } = createFakeDb();
  const runAgent = vi.fn(async () => ({
    content: '已读取仓库源码，HAR 捕获在 capture.py，请求解析在 parser.py。',
    toolCalls: [{ id: 'tc1', toolName: 'http.request', status: 'completed' as const, duration: 120 }],
  }));
  const service = new WorkGroupService({
    db,
    broadcast: vi.fn(),
    runAgent,
    llmCall: vi.fn(async () => 'fallback'),
  });
  const group = await service.createGroup('u', { goal: 'GitHub 日报', awaitSettlement: true });
  runAgent.mockClear();
  const reply = await service.answerQQQuestion('u', group.id, '帮我读一下第 17 个仓库的源码实现');
  expect(runAgent).toHaveBeenCalledTimes(1);
  expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({
    systemPrompt: expect.stringContaining('supervisor.equip_bot'),
  }));
  expect(reply).toContain('HAR 捕获');
  expect(reply).toContain('parser.py');
});

it('keeps QQ brief references stable and rejects changed decisions and invisible rows', async () => {
  const {db}=createFakeDb();
  const {QQSupervisor}=await import('./QQSupervisor.js');
  const {IM_WORK_GROUPS_CONFIG_KEY}=await import('./types.js');
  await db.setConfig('u','qq_config',JSON.stringify({dmPolicy:'allowlist',allowFrom:['me']}));
  const groups=['已交付','采购','排期'].map((title,i)=>({
    id:String(i),title,goal:title,status:['completed','failed','waiting_user'][i],
    plan:[],members:[],messages:[],updatedAt:10-i,
    pendingDecision:i===2 ? {id:'old',question:'周几开始？'} : null
  }));
  const save=()=>db.setConfig('u',IM_WORK_GROUPS_CONFIG_KEY,JSON.stringify(groups));
  await save();
  const model=vi.fn().mockResolvedValueOnce('{"action":"brief","attention":true}')
    .mockResolvedValueOnce('{"action":"progress","item":1}')
    .mockResolvedValueOnce('{"action":"reply","item":1}')
    .mockResolvedValueOnce('{"action":"reply","item":3}');
  const service=new WorkGroupService({db,llmCall:model,broadcast:vi.fn()});
  vi.spyOn(service,'inspectProject').mockResolvedValue(undefined);
  const post=vi.spyOn(service,'postUserReply');
  const send=vi.fn(async (_u:string,_a:unknown,_m:string)=>true);
  const bridge=new QQSupervisor(db,service,{validate:async()=>{},send});
  const receive=(text:string)=>bridge.handle('u',{text,messageType:'private',fromId:'me',chatId:'me',messageId:text,
    origin:{accountId:'bot',configDigest:'digest'}} as import('../qq/qqService.js').QQMessagePayload);
  await receive(await bridge.issue('u','0'));
  await receive('哪些事情需要我出面？');
  const last=()=>send.mock.calls.at(-1)?.[2];
  expect(last()).toMatch(/1\. 排期.*周几开始？.*2\. 采购/s);
  expect(last()).not.toContain('已交付');
  groups[1].updatedAt=99;
  await save();
  await receive('简报第一项的进度呢');
  expect(last()).toContain('排期');
  groups[2].pendingDecision!.id='new';
  await save();
  await receive('第一项周一开始');
  expect(last()).toContain('未提交');
  await receive('第三项继续');
  expect(last()).toContain('哪个群');
  expect(post).not.toHaveBeenCalled();
});

it.each([null, 'We need answer strict JSON only', '{"status":"done","message":"截断', '{"status":"done","message":"【报告信息】…【意见】…"}'])('recovers invalid generation %s and rechecks privately',async invalid=>{
  const {db}=createFakeDb();
  let generation=0, reviews=0;
  const service=new WorkGroupService({db,broadcast:vi.fn(),llmCall:async ({systemPrompt})=>{
    if (systemPrompt.includes('正在给群里的 Bot 团队分工')) return '{"steps":[{"botId":"virtual-builder","task":"拟方案"}]}';
    if (systemPrompt.includes('多人协作群')) return ++generation===1 ? invalid : '{"status":"done","message":"群内接龙"}';
    if (systemPrompt.includes('独立验收员')) return JSON.stringify({phase:'input',verdict:'pass',note:'等待反馈',hours:3,
      ...(++reviews===1 ? {phase:'ongoing',verdict:'revise',note:'补上互动方式'}:{})});
    if (systemPrompt.includes('交付修订员')) return '修订稿：群内接龙';
    return '初稿';
  }});
  const g=await service.createGroup('u',{goal:'拟方案',awaitSettlement:true});
  expect(g.plan[0].toolCalls?.filter(c=>c.toolName==='group.generate').map(c=>c.status)).toEqual(['failed','completed']);
  expect(reviews).toBe(2);
  expect(g.messages.at(-1)?.content).not.toContain('验收通过');
  expect(g.messages.at(-1)?.content).toContain('修订稿');
});

it('keeps other updates in order when one project cannot generate text',async()=>{
  const {db}=createFakeDb();
  const llmCall=vi.fn().mockResolvedValueOnce('可以开始了。').mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce('你想选哪天？');
  const service=new WorkGroupService({db,llmCall,broadcast:vi.fn()});
  const groups=['a','b','c'].map(id=>({id,title:id,messages:[]} as unknown as import('./types.js').WorkGroup));
  expect(await service.writeUpdates('u',groups,{},true)).toEqual(['可以开始了。','','你想选哪天？']);
});

describe('supervisor public search', () => {
  const result = {query:'declaude 新闻',total:1,results:[
    {title:'新闻报道',url:'https://news.example/story',snippet:'可核对的摘要'},
  ]};
  async function setup() {
    const {db}=createFakeDb();
    await db.setConfig('u','im_work_groups_v1',JSON.stringify([{
      id:'g',title:'旧日报',goal:'查看 https://github.com/trending',status:'completed',plan:[],members:[],
      messages:[{senderKind:'user',content:'帮我看看 declaude',senderName:'我'}],
    }]));
    const search=vi.fn().mockResolvedValue(result);
    const llmCall=vi.fn().mockResolvedValueOnce('{"action":"search","query":"declaude 新闻"}')
      .mockResolvedValue('据报道，出现了相关讨论。');
    const service=new WorkGroupService({db,broadcast:vi.fn(),llmCall,search});
    return {service,search,llmCall};
  }

  it('answers a correction using search evidence without reopening the old project',async()=>{
    const {service,search,llmCall}=await setup();
    const answer=await service.answerQQQuestion('u','g','不是仓库，是新闻');
    expect(search.mock.calls[0][0]).toEqual({query:'declaude 新闻'});
    expect(llmCall.mock.calls[1][0].userPrompt).toContain('可核对的摘要');
    expect(answer).toContain('https://news.example/story');
    const group=await service.getGroup('u','g');
    expect(group?.status).toBe('completed');
    expect(group?.messages.at(-1)?.toolCalls?.[0]).toMatchObject({toolName:'web.search',status:'completed'});
  });

  it('uses a routed query once, resolves citations and ignores invented URLs',async()=>{
    const {service,search,llmCall}=await setup();
    llmCall.mockReset().mockResolvedValue('新闻摘要 [1] https://fake.example/');
    const answer=await service.answerQQQuestion('u','g','查一下最新新闻',[],'declaude 新闻');
    expect(search).toHaveBeenCalledTimes(1);
    expect(llmCall).toHaveBeenCalledTimes(1);
    expect(answer).toContain('检索于');
    expect(answer).toContain('https://news.example/story');
    expect(answer).not.toContain('fake.example');
  });

  it('retains the news constraint when the router only extracts the name',async()=>{
    const {service,search}=await setup();
    await service.answerQQQuestion('u','g','不是仓库，是新闻',[],'declaude');
    expect(search.mock.calls[0][0]).toEqual({query:'declaude 新闻'});
  });

  it('prevents off-topic searches and respects an explicit offline instruction',async()=>{
    const {service,search}=await setup();
    await service.answerQQQuestion('u','g','不要联网，复述旧消息',[],'declaude 新闻');
    await service.answerQQQuestion('u','g','查一下最新新闻',[],'unrelated 新闻');
    expect(search.mock.calls.map(call=>call[0])).toEqual([{query:'查一下最新新闻'}]);
  });

  it('answers 看热门仓库 by reading trending READMEs instead of asking for keywords',async()=>{
    const {db}=createFakeDb();
    await db.setConfig('u','im_work_groups_v1',JSON.stringify([{
      id:'g',title:'日报',goal:'每天总结热门仓库',status:'completed',plan:[],members:[],messages:[],
    }]));
    const search=vi.fn();
    const llmCall=vi.fn().mockResolvedValue('{"acme/rocket":"这是一个用来启动演示的命令行工具。"}');
    const service=new WorkGroupService({
      db,broadcast:vi.fn(),llmCall,search,
      fetchPage:async url=>({
        url,
        text:url.includes('README') ? 'usage '.repeat(40) : 'trending list',
        html:url.endsWith('/trending')
          ? '<article><h2><a href="/acme/rocket">rocket</a></h2></article>'
          : '<article class="markdown-body">'+'usage '.repeat(40)+'</article>',
      }),
    });
    const answer=await service.answerQQQuestion('u','g','看热门仓库',[],'GitHub Trending');
    expect(search).not.toHaveBeenCalled();
    expect(answer).toContain('acme/rocket');
    expect(answer).toContain('启动演示');
    expect(answer).not.toContain('没有提取到安全的公开关键词');
    expect(answer).not.toContain('可公开检索的主题');
  });

  it('also handles an IM follow-up with no plan, without fetching the stale URL',async()=>{
    const {service}=await setup();
    const group=await service.postUserReply('u','g','查一下 declaude 新闻');
    expect(group.messages.at(-1)?.content).toContain('https://news.example/story');
  });

  it('does not send credentials to search or invent results when the provider fails',async()=>{
    const {service,llmCall,search}=await setup();
    search.mockRejectedValue(new Error('private details'));
    const answer=await service.answerQQQuestion('u','g','查一下 declaude 新闻');
    expect(answer).toContain('搜索失败');
    expect(answer).not.toContain('private details');
    llmCall.mockResolvedValueOnce('{"action":"search","query":"secret@example.org"}');
    await service.answerQQQuestion('u','g','查 secret@example.org');
    expect(search).toHaveBeenCalledTimes(1);
  });

  it('lets a member search and carries the source into the final summary',async()=>{
    const search=vi.fn().mockResolvedValue(result);
    const llmCall=vi.fn().mockResolvedValueOnce('{"steps":[{"botId":"virtual-builder","task":"查新闻"}]}')
      .mockResolvedValueOnce('{"status":"need_search","query":"declaude 新闻"}')
      .mockResolvedValueOnce('{"status":"done","message":"已核对摘要"}')
      .mockResolvedValueOnce('新闻要点').mockResolvedValue(null);
    const service=new WorkGroupService({db:createFakeDb().db,broadcast:vi.fn(),llmCall,search});
    const group=await service.createGroup('u',{goal:'请查 declaude 新闻',awaitSettlement:true});
    expect(search).toHaveBeenCalledTimes(1);
    expect(llmCall.mock.calls[2][0].userPrompt).toContain('可核对的摘要');
    expect(group.plan[0].toolCalls?.find(c=>c.toolName==='web.search')?.status).toBe('completed');
    expect(group.messages.at(-1)?.content).toContain('https://news.example/story');
  });

  it('executes group bot steps with runAgent and botId when available', async () => {
    const runAgent = vi.fn().mockResolvedValue({
      content: '已使用工具查到完整仓库源码结构。',
      toolCalls: [
        { id: 'tc-1', toolName: 'http.request', output: { status: 200 }, duration: 120, status: 'completed' as const },
      ],
    });
    const llmCall = vi.fn()
      .mockResolvedValueOnce('{"steps":[{"botId":"virtual-builder","task":"分析仓库源码结构"}]}')
      .mockResolvedValueOnce('已完成仓库源码分析。')
      .mockResolvedValueOnce('{"verdict":"pass","note":"结果完整"}');
    const service = new WorkGroupService({
      db: createFakeDb().db,
      broadcast: vi.fn(),
      llmCall,
      runAgent,
    });
    const group = await service.createGroup('u', { goal: '分析某开源仓库源码', awaitSettlement: true });
    expect(runAgent).toHaveBeenCalledWith(expect.objectContaining({
      userId: 'u',
      botId: 'virtual-builder',
      question: '分析仓库源码结构',
    }));
    expect(group.plan[0].status).toBe('done');
    expect(group.plan[0].toolCalls?.some((c) => c.toolName === 'http.request')).toBe(true);
    expect(group.status).toBe('completed');
  });
});
