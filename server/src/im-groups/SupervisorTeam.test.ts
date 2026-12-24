import {it,expect,vi} from 'vitest';
import {WorkGroupService} from './WorkGroupService.js';
import {QQSupervisor} from './QQSupervisor.js';
import {editNotes,performTeam,planTeam} from './SupervisorTeam.js';
import {IM_WORK_GROUPS_CONFIG_KEY as key,type WorkGroup} from './types.js';
import type {AppDatabase} from '../db/database.js';
import type {QQMessagePayload} from '../qq/qqService.js';

const notes=[{text:'限两句',savedAt:1}];
const steps=[{group:1,agent:1,task:'提取主题'},{group:2,agent:1,task:'写开场白'}];
const results=[{steps},{output:'主题 A'},{safe:true},{question:'篇幅？'},{index:1},{output:'大家好。欢迎。'},{safe:true}];
function setup() {
  const groups=['资料','活动'].map((title,i)=>({
    id:'g'+i,title,userId:'u',goal:title,status:'completed',plan:[],updatedAt:1,createdAt:1,pendingDecision:null,
    members:[{kind:'bot',name:'成员'+i,id:'b'+i,role:title,avatar:'x'}],
    messages:[{id:'m'+i,type:'summary',groupId:'g'+i,senderName:'主管',senderAvatar:'x',senderId:'x',createdAt:1,content:'本地记录'+i,senderKind:'supervisor'}]
  })) as WorkGroup[];
  const data=new Map([[key,JSON.stringify(groups)],['qq_config',JSON.stringify({dmPolicy:'allowlist',allowFrom:['me']})]]);
  const db={getConfig:async (_u:string,k:string)=>data.get(k),setConfig:async (_u:string,k:string,v:string)=>{data.set(k,v);}} as AppDatabase;
  const queue:unknown[]=[];
  const ask=vi.fn(async (_arg:{userPrompt:string})=>JSON.stringify(queue.shift()));
  const service=new WorkGroupService({db,llmCall:ask,broadcast:vi.fn()});
  const send=vi.fn(async (_u:string,_a:unknown,_m:string)=>true);
  const bridge=()=>new QQSupervisor(db,service,{send,validate:async()=>{}});
  return {groups,data,service,queue,ask,bridge,send};
}

it('remembers only verbatim preferences, updates and forgets with a valid reference',async()=>{
  const save=async()=>({op:'save',quote:'限三句',replace:1});
  expect(await editNotes(save,'remember','无关',notes,2)).toBeUndefined();
  const changed=await editNotes(save,'remember','以后限三句',notes,2);
  expect(changed?.notes).toEqual([{text:'限三句',savedAt:2}]);
  expect((await editNotes(async()=>({op:'forget',index:1}),'forget','删除',notes,3))?.notes).toEqual([]);
});
it('restarts, recalls a preference, delegates once and hands off only reviewed output',async()=>{
  const {service,queue,bridge,send,ask}=setup();
  let qq=bridge();
  const receive=(text:string)=>qq.handle('u',{text,messageId:text,chatId:'me',fromId:'me',messageType:'private',
    origin:{accountId:'a',configDigest:'d'}} as QQMessagePayload);
  await receive(await qq.issue('u','g0'));
  queue.push({action:'remember'},{op:'save',quote:'限两句'},{action:'recall'},{action:'team'},...results);
  await receive('以后限两句');
  qq=bridge();
  await receive('之前怎么约定的');
  expect(send.mock.calls.at(-1)?.[2]).toContain('限两句');
  await Promise.all([receive('合办'),receive('合办')]);
  const [a,b]=await service.listGroups('u');
  expect(a.messages.at(-1)?.content).toContain('已交给');
  expect(b.messages.filter(m=>m.type==='assignment')).toHaveLength(1);
  expect(b.messages.at(-1)?.stepId).toBe(a.messages.at(-1)?.stepId);
  expect(send.mock.calls.at(-1)?.[2]).toContain('主管代答：限两句');
  const received=ask.mock.calls.map(([arg])=>arg.userPrompt).find(t=>t.includes('"incoming":"主题 A"'));
  expect(received).not.toContain('本地记录0');
  expect(received).toContain('本地记录1');
});
it('does not publish if a target changes before commit',async()=>{
  const {groups,service,queue,data}=setup();
  queue.push(...results);
  const response=await service.coordinate('u','合办',groups,notes,async()=>{
    data.set(key,JSON.stringify([groups[0]]));
  });
  expect(response.reply).toContain('状态变了');
  expect(JSON.parse(data.get(key)!)[0].messages).toHaveLength(1);
});
it('refuses unknown or duplicate groups, ungrounded answers and unsafe deliveries',async()=>{
  const {groups}=setup();
  for(const bad of [[steps[0],steps[0]],[{...steps[0],group:9}],[{...steps[0],agent:0}]])
    expect(await planTeam(async()=>({steps:bad}),'x',groups,notes)).toBeUndefined();
  const plan=await planTeam(async()=>({steps}),'x',groups,notes);
  const q=[{question:'能否批准？'},{index:99}];
  expect((await performTeam(async()=>q.shift()??{},'x',plan!,notes)).done).toBeUndefined();
  const unsafe=[{output:'x'},{safe:false}];
  expect((await performTeam(async()=>unsafe.shift()??{},'x',plan!,notes)).done).toBeUndefined();
});

it('resolves only the writing step against the stored quote and keeps it out of source material',async()=>{
  const {groups}=setup();
  const plan=await planTeam(async()=>({steps:[steps[0],{...steps[1],clarification:'开场白篇幅？'}]}),'开场白',groups,notes);
  const replies=[{output:'素材'},{safe:true},{index:1},{output:'大家好。你怎么看？'},{safe:true}];
  const ask=vi.fn(async(_prompt:string,_data:unknown)=>replies.shift()??{});
  const result=await performTeam(ask,'开场白',plan!,notes);
  expect(result.done?.[1].answer).toBe('限两句');
  expect(JSON.stringify(ask.mock.calls[0][1])).not.toContain('限两句');
  expect(ask.mock.calls[3][1]).toMatchObject({incoming:'素材',answer:'限两句'});
});
