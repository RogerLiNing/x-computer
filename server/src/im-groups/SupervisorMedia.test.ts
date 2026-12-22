import { it, expect, vi, afterEach } from 'vitest';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { SupervisorMedia } from './SupervisorMedia.js';
import { callLLMGenerateImage } from '../chat/chatService.js';

afterEach(()=>vi.unstubAllGlobals());
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
const uri = 'data:image/png;base64,'+image.toString('base64');
const config = {providerId:'openrouter',modelId:'qwen/qwen-image-2.1-turbo',baseUrl:'https://openrouter.ai/api/v1',apiKey:'fixture'};
const request = {...config,messages:[{role:'user' as const,content:'改为蓝色'}]};
it('sends edit references to the images endpoint and rejects an empty image response',async()=>{
  const fetch=vi.fn().mockResolvedValueOnce(Response.json({data:[{b64_json:image.toString('base64')}]}))
    .mockResolvedValueOnce(Response.json({data:[]}));
  vi.stubGlobal('fetch',fetch);
  expect((await callLLMGenerateImage({...request,referenceImageUrls:[uri]})).images).toEqual([uri]);
  expect(fetch.mock.calls[0][0]).toBe('https://openrouter.ai/api/v1/images');
  expect(JSON.parse(fetch.mock.calls[0][1].body).input_references[0].image_url.url).toBe(uri);
  await expect(callLLMGenerateImage(request)).rejects.toThrow();
});

async function fixture(){
  const fs=new SandboxFS(await realpath(await mkdtemp(join(tmpdir(),'qq-media-'))));
  const models=vi.fn(async()=>config);
  const media=new SupervisorMedia(async()=>fs,models);
  return {fs,models,media};
}

it('keeps the original, saves a distinct edit and passes the actual reference bytes',async()=>{
  const {fs,media}=await fixture();
  const source='QQ收到的文件/fixture.png';
  await fs.writeBinaryNew(source,image);
  const fetch=vi.fn(async (_url:string, _init:RequestInit)=>Response.json({data:[{b64_json:image.toString('base64')}]}));
  vi.stubGlobal('fetch',fetch);
  const out=await media.run('u','edit','改为绿色',[source]);
  expect(out.image).toEqual(image);
  expect(out.paths[0]).not.toBe(source);
  expect(await fs.readBinaryBounded(source)).toEqual(image);
  expect(JSON.parse(String(fetch.mock.calls[0][1].body)).input_references[0].image_url.url).toBe(uri);
});
it('never invents a reference or reads unrelated sandbox files',async()=>{
  const {media,models}=await fixture();
  for(const paths of [[],['secret.png'],['QQ收到的文件/../secret.png']]){
    expect((await media.run('u','edit','改图',paths)).image).toBeUndefined();
  }
  expect(models).not.toHaveBeenCalled();
});

it('isolates media per owner, strips temporary URLs, remembers an edit source and deduplicates requests',async()=>{
  const {QQSupervisor}=await import('./QQSupervisor.js');
  const cfg=new Map([['qq_config',JSON.stringify({dmPolicy:'allowlist',allowFrom:['me']})]]);
  const db={getConfig:async(_u:string,key:string)=>cfg.get(key),
    setConfig:async(_u:string,key:string,v:string)=>{cfg.set(key,v)}};
  const getGroup=vi.fn().mockResolvedValue({id:'g'});
  const inferQQIntent=vi.fn().mockResolvedValueOnce({action:'read'}).mockResolvedValueOnce({action:'edit'});
  const media={receive:vi.fn().mockResolvedValue(['QQ收到的文件/photo.png']),
    run:vi.fn().mockResolvedValueOnce({paths:[],text:'已识别'}).mockResolvedValueOnce({paths:['图片/主管/edit.png'],image,text:'副本'})};
  const sendImage=vi.fn().mockResolvedValue(true);
  const supervisor=new QQSupervisor(db,{getGroup,inferQQIntent,listGroups:async()=>[],createGroup:vi.fn(),answerQQQuestion:vi.fn(),postUserReply:vi.fn()},
    {validate:async()=>{},send:async()=>true,sendImage},media);
  const recv=(text:string,id:string,peer='me',attached=false)=>supervisor.handle('u',{
    messageType:'private',fromId:peer,chatId:peer,messageId:id,origin:{accountId:'bot',configDigest:'fixture'},text,
    attachments:attached ? [{kind:'image',url:'https://qpic.cn/private'}] : [],
  } as import('../qq/qqService.js').QQMessagePayload);
  await recv(await supervisor.issue('u','g'),'pair');
  expect(await recv('识图','foreign','other',true)).toBe(false);
  await recv('看看<image,url=https://qpic.cn/private>','in','me',true);
  expect(inferQQIntent.mock.calls[0][1]).toBe('看看');
  await Promise.all([recv('改为蓝色','edit'),recv('改为蓝色','edit')]);
  expect(media.receive).toHaveBeenCalledOnce();
  expect(media.run).toHaveBeenLastCalledWith('u','edit','改为蓝色',['QQ收到的文件/photo.png']);
  expect(sendImage).toHaveBeenCalledOnce();
  expect(cfg.get('im_qq_supervisor_v1')).not.toContain('qpic.cn');
});
