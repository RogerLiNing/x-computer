import { expect, it } from 'vitest';
import { prepareBatch, planningTools, type PlanStep } from './executionPlan.js';

it('names each delivery even when the model repeats a generic step', () => {
  const tools = [{name:'file.present', description:'交付文件', parameters:{required:['path']}}];
  const plan: PlanStep[] = [{tool:'file.present',title:'交付文件'}];
  const calls = ['夏季.txt','冬季.txt'].map(path => ({id:path,name:'file.present',arguments:{path:'docs/'+path}}));
  prepareBatch(plan,calls,tools);
  expect(plan.map(step=>step.title)).toEqual(['交付 夏季.txt','交付 冬季.txt']);
  expect(planningTools(tools,true)[0].parameters.required).toEqual(['path','_executionPlan']);
  expect(planningTools(tools,false)[0].parameters.required).toEqual(['path']);
});
