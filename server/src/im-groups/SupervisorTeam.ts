import type {WorkGroup, WorkGroupMember} from './types.js';

export type Note = {text:string; savedAt:number};
type Ask = (system:string, data:unknown)=>Promise<Record<string,unknown>|null>;
export type TeamStep = {group:WorkGroup; agent:WorkGroupMember; task:string; clarification?:string};
export type Delivery = TeamStep & {output:string; answer?:string; question?:string};

export const teamPrompt = `工作约定与跨群协作引导原则：
- 当用户只是明确想保存、查看或删除一条简短的跨群工作风格偏好时，返回 {"action":"remember"} / {"action":"recall"} / {"action":"forget"}。如果用户是在下达写作、调研、学习陪伴、定时推送等具体任务，直接交给主 AI（{"action":"chat"}），不要当作记偏好拦截。
- 当用户的目标需要多个现有项目群接力协作（把一个群的产出交给另一个群加工）时，返回 {"action":"team"}。`;

export async function editNotes(ask:Ask,action:'remember'|'forget',text:string,notes:Note[],now:number) {
  const decision=await ask(`你是用户的记忆整理助手。根据用户当前原话，判断是否需要保存或删除一条简短的跨群工作约定。
原则：只保存真正简洁、适合长期沿用的表达/格式/工作约定；如果用户实际上是在下达写作、分析、定时执行等具体任务，或者涉及隐私/敏感信息，直接返回 {} 让主 AI 正常承接。
保存时输出 {"op":"save","quote":"原话中核心约定片段","replace":0}（若替换旧条则填对应序号）；删除时输出 {"op":"forget","index":序号}；否则返回 {}。`,
    {text,notes:notes.map((n,i)=>[i+1,n.text])});
  if (action==='forget' && decision?.op==='forget') {
    const n=decision.index;
    if (typeof n==='number' && Number.isInteger(n) && notes[n-1])
      return {notes:notes.filter((_,i)=>i!==n-1),reply:'已删除该条工作记忆。'};
  }
  if (action!=='remember'||decision?.op!=='save') return;
  const quote=typeof decision.quote==='string'?decision.quote.trim():'';
  const n=decision.replace??0;
  if (!quote||quote.length>240||!text.includes(quote)||typeof n!=='number'||!Number.isInteger(n)||n<0||n>notes.length) return;
  const kept=notes.filter((note,i)=>i!==n-1 && note.text!==quote);
  if (kept.length>=24) return;
  return {notes:[...kept,{text:quote,savedAt:now}],reply:'已记住工作约定：'+quote+'\n可随时查看、纠正或删除。'};
}

export async function planTeam(ask:Ask,text:string,groups:WorkGroup[],notes:Note[], retry=false): Promise<TeamStep[]|undefined> {
  const roster=groups.map(g=>g.members.filter(m=>m.kind==='bot'));
  const plan=await ask(`你是项目主管，请用最精简、自然的跨群分工完成用户的请求。
原则：
- 按各项目群的真实目标和成员角色挑选最合适的最少步骤（通常 1~3 步，每个群只出现一次，用整数编号 group / agent）。
- 上游群提供已有成果，下游目标群完成最终整合交付。
- 如果存在已保存的工作约定（hasPreferences=true），只在真正需要确认下游写作格式或项目约定的步骤填写简洁的 clarification；前置提供素材的步骤保持专注，不追问下游格式。
- 尊重边界，涉及需用户本人拍板或敏感隐私时返回 {}。
输出 JSON：{"steps":[{"group":项目序号,"agent":该群成员序号,"task":"给该成员的子任务","clarification":"需主管代答的单一问题，无则空串"}]}。`,
    {text,correction:retry?"上次分配的群或成员编号超出范围或重复，请按提供的编号重新规划最简方案。":undefined,projects:groups.map((g,i)=>({group:i+1,title:g.title,goal:g.goal.slice(0,260),agents:roster[i].map((m,j)=>({agent:j+1,name:m.name,role:m.role?.slice(0,120)}))})),
      hasPreferences:notes.length>0});
  if (!Array.isArray(plan?.steps)||!plan.steps.length||plan.steps.length>3) return;
  const result:TeamStep[]=[];
  for (const step of plan.steps) {
    if (!Number.isInteger(step?.group)||!Number.isInteger(step?.agent)||typeof step.task!=='string') return;
    const group=groups[step.group-1],agent=roster[step.group-1]?.[step.agent-1];
    const task=step.task.trim();
    if (!task||task.length>400) return;
    if (!group||!agent||result.some(s=>s.group.id===group.id))
      return retry ? undefined : planTeam(ask,text,groups,notes,true);
    const clarification=typeof step.clarification==='string'?step.clarification.trim().slice(0,200):undefined;
    result.push({group,agent,task,clarification});
  }
  return result;
}

export async function matchNote(ask:Ask,text:string,task:string,question:string,notes:Note[]) {
  if (!notes.length) return;
  const pick=await ask(`你是主管，请从用户已保存的工作约定中挑选能直接回答当前提问的条目。
原则：有明确对应就输出 {"index":整数编号}；不确定或涉及需本人决定的事项返回 {}。`,
    {request:text,task,question,notes:notes.map((n,i)=>({index:i+1,quote:n.text}))});
  const n=pick?.index;
  return typeof n==='number' && Number.isInteger(n) ? notes[n-1]?.text : undefined;
}

export async function performTeam(ask:Ask,text:string,steps:TeamStep[],notes:Note[]) {
  const done:Delivery[]=[];
  for (const step of steps) {
    const {group,agent,task}=step;
    const input={role:agent.role,name:agent.name,task,
      incoming:done.at(-1)?.output,
      localReports:group.messages.filter(m=>m.type==='summary'||m.type==='deliverable').slice(-3).map(m=>m.content.slice(0,2200))};
    const act=(answer?:string)=>ask(`你是所列 IM 群成员，请结合本群最新成果与上游交接内容，诚实、准确地完成这一步。
原则：以真实成果为依据，不虚构信息，保护个人隐私；若主管已提供既定约定（answer），自然遵照其风格与要求直接交付成品；若确实需要确认用户的既定偏好，可先输出 {"question":"需确认的问题"}。
输出 JSON：{"output":"可直接交接的成品内容"}。`,
      {...input,answer});
    let response=step.clarification ? {question:step.clarification} as Record<string,unknown> : await act();
    const question=typeof response?.question==='string'?response.question.trim().slice(0,200):undefined;
    let answer:string|undefined;
    if (question) {
      answer=await matchNote(ask,text,task,question,notes);
      if (!answer) return {error:'第'+(done.length+1)+'步需要你确认一下：'+question};
      response=await act(answer);
    }
    const output=typeof response?.output==='string'?response.output.trim():'';
    if (!output||output.length>1500||response?.question) return {error:'成员尚未形成可交接的成果，本轮未写入群聊。'};
    const check=await ask(`你是协作质量把关人，请快速确认当前步骤的产出是否真实有据、贴合用户请求与约定、且不泄露隐私或越权承诺。
通过输出 {"safe":true}，若存在明显问题输出 {"safe":false,"reason":"scope|privacy|evidence|quality"}。`,
      {request:text,task,question,answer,output,incoming:input.incoming,source:input.localReports,
       stage:done.length+1,total:steps.length,final:done.length+1===steps.length,
       recipient:steps[done.length+1]?.group.title});
    if (check?.safe!==true) {
      const why=check?.reason==='privacy'?'涉及不适合共享的信息':check?.reason==='scope'?'超出委托范围':
        check?.reason==='evidence'?'依据不足':check?.reason==='quality'?'交付还不够贴合要求':'暂未通过复核';
      return {error:'第'+(done.length+1)+'步（'+agent.name+'）'+why+'，未向群聊写入内容。'};
    }
    done.push({...step,question,answer,output});
  }
  return {done};
}
