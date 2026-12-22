import { expect, it } from 'vitest';
import { describeCall, summarizeCalls } from './toolPresentation';

const read = { id: 'a', toolName: 'file.read', status: 'completed' as const, input: { path: '/workspace/夏季.txt' } };
it('uses file names and localized actions for current and settled calls', () => {
  expect(describeCall(read)).toMatchObject({action: '已读取', target: '夏季.txt'});
  expect(describeCall({...read, toolName:'file.present',status:'running'}).action).toBe('正在交付');
  expect(describeCall({...read,output:{ok:false}}).action).toBe('读取失败');
  expect(summarizeCalls([read,read,{...read,toolName:'shell.run'}])).toBe('2 个文件，1 个命令');
});
it('keeps raw command lines and tool identifiers out of the activity text', () => {
  expect(describeCall({...read,toolName:'shell.run',input:{command:'sensitive'}}).target).toBe('命令');
  expect(describeCall({...read,toolName:'capability.load',input:{names:['file.read','file.present']}}).target).toBe('读取文件、交付文件');
});
