import { expect, it, vi } from 'vitest';
import { QQSupervisor } from './QQSupervisor.js';
import type { QQMessagePayload } from '../qq/qqService.js';
import type { WorkGroup } from './types.js';

it('restricts project access to a paired private peer and handles retries once', async () => {
  let binding = '';
  const group = { id: 'g', title: '项目', plan: [{ botName: '小王', status: 'done', task: '调查' }],
    messages: [{ senderKind: 'supervisor', content: '结论' }] } as unknown as WorkGroup;
  const postUserReply = vi.fn(async () => group);
  const send = vi.fn(async (_uid: string, _address: unknown, text: string) => !!text);
  const bridge = new QQSupervisor({
    getConfig: async (_,k) => k === 'qq_config' ? JSON.stringify({dmPolicy:'allowlist',allowFrom:['me']}) : binding, setConfig: async (_, __, value) => { binding = value; },
  }, { answerQQQuestion:vi.fn(),listGroups:async()=>[group], getGroup: async () => group, postUserReply, createGroup:vi.fn(),
    inferQQIntent:async (_,text)=>text==='你好'?{action:'chat'}:({groupId:'g',resumePending:false,action:text==='主管 复查'?'reply':text==='主管 结果'?'result':'progress'}) }, { validate: async () => {}, send });
  const receive = (text: string, fromId = 'me', messageType = 'private') =>
    bridge.handle('u', { text, fromId, chatId: fromId, messageId: text, messageType,
      origin: { accountId: 'bot', configDigest: 'digest' } } as QQMessagePayload);
  expect(await receive('你好')).toBe(false);
  const leaked = await bridge.issue('u', 'g');
  await receive(leaked, 'me', 'group');
  await receive(leaked);
  expect(binding).toBe('');
  const code = await bridge.issue('u', 'g');
  await receive(code);
  await receive(code, 'other');
  const before = send.mock.calls.length;
  expect(await receive('主管 进度','other')).toBe(false);
  expect(send.mock.calls.length).toBe(before);
  await receive('主管 进度');
  expect(send.mock.calls.at(-1)?.[2]).toContain('小王');
  await Promise.all([receive('主管 复查'), receive('主管 复查')]);
  expect(postUserReply).toHaveBeenCalledTimes(1);
  expect(send.mock.calls.at(-1)?.[2]).toContain('结论');
  await receive('主管 解绑');
  await receive('主管 结果');
  expect(send.mock.calls.at(-1)?.[2]).toContain('请先');
});

it('checks back, respects quiet hours, sends one morning brief across restarts and stops after cancellation',async()=>{
  vi.useFakeTimers();
  try {
    let binding='', owner=true;
    const db={getConfig:async (_:string,k:string)=>k==='qq_config'?JSON.stringify({dmPolicy:'allowlist',allowFrom:owner?['me']:['other']}):binding,
      setConfig:async (_:string,_k:string,v:string)=>{binding=v;}};
    const g={id:'g',title:'长期项目',status:'completed',plan:[],messages:[]} as unknown as WorkGroup;
    const inspectProject=vi.fn().mockResolvedValue({phase:'input',verdict:'pass',note:'验收失败，需返工',hours:2});
    const inferQQIntent=vi.fn().mockResolvedValueOnce({action:'subscribe'}).mockResolvedValueOnce({action:'unsubscribe'});
    const send=vi.fn(async(_u:string,_a:unknown,_m:string)=>true);
    const writeUpdates=vi.fn().mockResolvedValueOnce(['你希望哪天开始？']).mockResolvedValueOnce(['验收失败，需返工']);
    const make=()=>new QQSupervisor(db,{writeUpdates,inspectProject,inferQQIntent,getGroup:async()=>g,listGroups:async()=>[g],
      createGroup:vi.fn(),postUserReply:vi.fn(),answerQQQuestion:vi.fn()},{validate:async()=>{},send});
    const bridge=make();
    bridge.start('u');
    const receive=(text:string)=>bridge.handle('u',{text,messageType:'private',fromId:'me',chatId:'me',messageId:text,
      origin:{accountId:'bot',configDigest:'digest'}} as QQMessagePayload);
    await receive(await bridge.issue('u','g'));
    await receive('订阅');
    send.mockClear();
    const t=Date.parse('2026-12-20T19:00:00+08:00');
    await bridge.tick('u',t);
    expect(send.mock.calls[0][2]).toContain('主管跟进');
    expect(send.mock.calls[0][2]).toContain('你希望哪天开始？');
    await bridge.tick('u',t+3600000);
    expect(inspectProject).toHaveBeenCalledTimes(1);
    await bridge.tick('u',t+3*3600000);
    expect(inspectProject).toHaveBeenCalledTimes(2);
    expect(send).toHaveBeenCalledTimes(1);
    const morning=Date.parse('2026-12-21T08:00:00+08:00');
    owner=false;
    await bridge.tick('u',morning);
    expect(send).toHaveBeenCalledTimes(1);
    owner=true;
    await bridge.tick('u',morning);
    await make().tick('u',morning+60000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[1][2]).toContain('主管晨报');
    expect(send.mock.calls[1][2]).not.toMatch(/验收|失败|返工/);
    await receive('取消');
    await make().tick('u',morning+86400000);
    expect(send).toHaveBeenCalledTimes(3);
  } finally {vi.clearAllTimers();vi.useRealTimers();}
});

it('separates unanswered requests from completed work and ignores obsolete plans after newer reports', async()=>{
  const {assessment,evidence}=await import('./Chief.js');
  expect(assessment({waitingForUser:true,phase:'ongoing',verdict:'pass',note:'需要反馈',hours:6})?.phase).toBe('input');
  const group={status:'completed',goal:'每日报告',plan:[{task:'旧任务',output:'旧缺口'}],
    messages:[{type:'summary',content:'主报告'},{type:'summary',content:'补充报告'}]} as WorkGroup;
  expect(evidence(group)).not.toContain('旧缺口');
  expect(evidence(group)).toContain('补充报告');
  expect(evidence(group,'当前草稿')).toContain('旧缺口');
});

it('preserves a legacy subscription when another bot creates a group, re-pairs and unbinds',async()=>{
  vi.useFakeTimers();
  try {
    const storage=new Map<string,string>();
    const config={dmPolicy:'allowlist',allowFrom:['me']};
    storage.set('qq_config',JSON.stringify(config));
    storage.set('qq_accounts_private',JSON.stringify([{...config,appId:'life'}]));
    const db={getConfig:async (_:string,k:string)=>storage.get(k),setConfig:async (_:string,k:string,v:string)=>{storage.set(k,v)}};
    const key='im_qq_supervisor_v1';
    const group={id:'g',title:'群',status:'completed',plan:[],messages:[]} as unknown as WorkGroup;
    const inferQQIntent=vi.fn().mockResolvedValueOnce({action:'subscribe'}).mockResolvedValueOnce({action:'create'})
      .mockResolvedValue({action:'subscription_status'});
    const createGroup=vi.fn(async (_:string,options:{onCreated:(g:WorkGroup)=>Promise<void>})=>{
      await options.onCreated(group);
      return group;
    });
    const send=vi.fn(async(_u:string,_a:unknown,_m:string)=>true);
    const make=()=>{
      const bridge=new QQSupervisor(db,{getGroup:async()=>group,listGroups:async()=>[group],inferQQIntent,
        createGroup: createGroup as unknown as import('./WorkGroupService.js').WorkGroupService['createGroup'],
        inspectProject:vi.fn().mockResolvedValue({phase:'closed',verdict:'pass',note:'完成',hours:24}),
        answerQQQuestion:vi.fn(),postUserReply:vi.fn()},{validate:async()=>{},send});
      bridge.start('u');
      return bridge;
    };
    let bridge=make();
    const receive=(text:string,qqId?:string)=>bridge.handle('u',{text,qqId,fromId:'me',chatId:'me',messageId:text,
      messageType:'private',origin:{accountId:qqId||'primary',configDigest:'digest'}} as QQMessagePayload);
    await receive(await bridge.issue('u','g'),'life');
    await receive('启用','life');
    const legacy=JSON.parse(storage.get(key)!).bindings[0];
    expect(legacy.service).toBeDefined();
    storage.set(key,JSON.stringify(legacy));
    await receive('建群');
    expect(JSON.parse(storage.get(key)!).bindings).toHaveLength(2);
    await receive('查询');
    expect(send.mock.calls.at(-1)?.[2]).toContain('未开启');
    await receive(await bridge.issue('u','g'),'life');
    await receive('主管 解绑');
    bridge=make();
    await receive('查询','life');
    expect(send.mock.calls.at(-1)?.[2]).toContain('已开启');
    send.mockClear();
    await bridge.tick('u',Date.parse('2026-12-21T08:00:00+08:00'));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toMatchObject({accountId:'life'});
    const previous = JSON.parse(storage.get(key)!).bindings[0].service;
    await receive(await bridge.issue('u','g'));
    inferQQIntent.mockResolvedValueOnce({action:'subscribe'}).mockResolvedValueOnce({action:'move_subscription'});
    await receive('也开通');
    expect(send.mock.calls.at(-1)?.[2]).toContain('避免重复');
    await receive('迁到这里');
    const active = JSON.parse(storage.get(key)!).bindings.filter((b:{service?:unknown})=>b.service);
    expect(active).toHaveLength(1);
    expect(active[0].service).toEqual({...previous,qqId:undefined,address:{...previous.address,accountId:'primary'}});
    bridge=make();
    send.mockClear();
    await bridge.tick('u',Date.parse('2026-12-21T08:01:00+08:00'));
    expect(send).not.toHaveBeenCalled();
    await bridge.tick('u',Date.parse('2026-12-22T08:00:00+08:00'));
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][1]).toMatchObject({accountId:'primary'});
    expect(send.mock.calls[0][2]).toContain('晨报');
  } finally {vi.clearAllTimers();vi.useRealTimers();}
});

it('falls back to main AI chat instead of swallowing task instructions when remember does not match a preference', async () => {
  let binding = '';
  const db = {
    getConfig: async (_: string, k: string) =>
      k === 'qq_config' ? JSON.stringify({ dmPolicy: 'allowlist', allowFrom: ['me'] }) : binding,
    setConfig: async (_: string, __: string, value: string) => {
      binding = value;
    },
  };
  const group = { id: 'g', title: '健康群', status: 'completed', plan: [], messages: [] } as unknown as WorkGroup;
  const send = vi.fn(async () => true);
  const inferQQIntent = vi.fn().mockResolvedValueOnce({ action: 'remember' }).mockResolvedValueOnce(null);
  const manageNotes = vi.fn().mockResolvedValue(undefined);
  const bridge = new QQSupervisor(
    db,
    {
      getGroup: async () => group,
      listGroups: async () => [group],
      inferQQIntent,
      manageNotes,
      createGroup: vi.fn(),
      answerQQQuestion: vi.fn(),
      postUserReply: vi.fn(),
    },
    { validate: async () => {}, send },
  );
  const receive = (text: string) =>
    bridge.handle('u', {
      text,
      fromId: 'me',
      chatId: 'me',
      messageId: text,
      messageType: 'private',
      origin: { accountId: 'bot', configDigest: 'digest' },
    } as QQMessagePayload);
  await receive(await bridge.issue('u', 'g'));
  send.mockClear();

  // 即使路由误判成 remember 且 manageNotes 返回空，也应返回 false 放行给主 AI，绝不回"未修改工作记忆"
  expect(await receive('请每天结合最近发展区理论为我写一篇拓展认知边界的文章')).toBe(false);
  // 路由返回 null 时同样直接放行给主 AI
  expect(await receive('帮我查一下最近的新闻')).toBe(false);
  expect(send).not.toHaveBeenCalled();
});
