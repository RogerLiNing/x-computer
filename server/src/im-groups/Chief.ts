import type { WorkGroup } from './types.js';

export type Assessment = {
  phase: 'closed' | 'ongoing' | 'input' | 'blocked';
  verdict: 'pass' | 'revise' | 'unknown';
  note: string;
  hours: number;
};
export type Watch = { version: string; assessment: Assessment; due: number; pending?:boolean; notified?: boolean };
export type Register = Record<string,Watch>;

export function version(g: WorkGroup) {
  return JSON.stringify([2,g.status,g.pendingDecision?.id,g.messages.at(-1)?.id,g.plan.at(-1)?.id]);
}

export const reviewPrompt = `你是项目独立验收员，请结合完整上下文判断当前交付状态与长期进展，仅输出 JSON：
{"waitingForUser":false,"phase":"closed|ongoing|input|blocked","verdict":"pass|revise|unknown","note":"简明结论或下一步建议，70字内","hours":24}

判断原则：
- 合并时间顺序中所有的最新汇报与补充，以最终状态为准。
- 只有在确实缺少关键决策、且主动打扰用户有明显价值时，才设 waitingForUser=true、phase="input"；如果本轮已经给出了可执行的日常方案或建议，设为 ongoing 或 closed，避免反复催促用户。
- 诚实基于证据评价：有明确可修复缺陷标 revise，资料不足标 unknown，正常交付标 pass；按节奏自然设定 1~168 小时的复查间隔。`;

export function evidence(g: WorkGroup, draft?: string) {
  const summaries=g.messages.filter(m=>m.type==='summary');
  const last=summaries.at(-1);
  const delivered=last && !draft && g.status==='completed';
  const recent=delivered ? g.messages.slice(g.messages.indexOf(last)+1) : g.messages;
  return JSON.stringify({
    goal:g.goal.slice(0,800), status:g.status, question:g.pendingDecision?.question,
    work:delivered ? undefined : g.plan.slice(-8).map(s=>({task:s.task.slice(0,400),output:s.output?.slice(0,1400)})),
    reports:summaries.slice(-2).map(m=>({at:m.createdAt,report:m.content.slice(0,6000)})),
    recent:recent.slice(-8).map(m=>[m.senderKind,m.content.slice(0,500)]),
    draft:draft?.slice(0,2200)
  });
}

export function assessment(data: Record<string,unknown>|null): Assessment | undefined {
  if (!data) return;
  const {phase,verdict,note,hours}=data;
  if (phase!=='closed' && phase!=='input' && phase!=='ongoing' && phase!=='blocked') return;
  if (verdict!=='pass' && verdict!=='revise' && verdict!=='unknown') return;
  if (typeof note!=='string' || !note.trim()) return;
  return {phase:data.waitingForUser===true ? 'input' : phase,verdict,note:note.replace(/\s+/g,' ').trim().slice(0,120),
    hours:typeof hours==='number' && Number.isFinite(hours) ? Math.max(1,Math.min(168,hours)) : 24};
}

export const phases = {closed:'已结束',ongoing:'持续服务',input:'待你补充',blocked:'受阻'};
export const verdicts = {pass:'验收通过',revise:'需返工',unknown:'未核实'};

export function describe(a: Assessment) {
  return phases[a.phase]+' · '+verdicts[a.verdict]+'\n'+a.note;
}

export function needsAttention(a?: Assessment) {
  return a?.phase==='input'||a?.phase==='blocked'||a?.verdict==='revise';
}

// Track the exact evidence revision. A changed conversation invalidates old reminders.
export async function refresh(groups:WorkGroup[], prior:Register, now:number,
  inspect:(g:WorkGroup)=>Promise<Assessment|undefined>, force=false) {
  const next:Register=Object.create(null);
  for (const group of groups) {
    if (group.status==='running') continue;
    const old=prior[group.id];
    const current=old?.version===version(group) ? old : undefined;
    if (!force && current && current.due>now) {
      next[group.id]=current;
      continue;
    }
    const a=await inspect(group);
    if (!a) {
      next[group.id]={version:version(group),assessment:current?.assessment ??
        {phase:'ongoing',verdict:'unknown',note:'暂时无法复核，稍后重试',hours:1},due:now+3600000,
        notified:current?.notified};
      continue;
    }
    const unchanged=current?.assessment.phase===a.phase && current.assessment.verdict===a.verdict;
    next[group.id]={version:version(group),assessment:a,
      due:a.phase==='closed' && a.verdict==='pass' ? Number.MAX_SAFE_INTEGER : now+a.hours*3600000,
      pending:current?.pending || (current!==undefined && current.due<=now && !current.notified),
      notified:unchanged && current.notified};
  }
  return next;
}
