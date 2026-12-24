import { describe, expect, it } from 'vitest';
import { channelRunPolicy, CHANNEL_OWNER_TOOLS } from './channelRunPolicy.js';

describe('channelRunPolicy', () => {
  it('私聊是机器人主人本人，可以用空间和记忆工具', () => {
    const policy = channelRunPolicy({ channel: 'qq', targetType: 'private' });
    expect(policy.allowedToolNames).toEqual(CHANNEL_OWNER_TOOLS);
    expect(policy.allowedToolNames).toEqual(expect.arrayContaining(['web_fetch', 'web_search', 'x.space_create', 'x.space_join', 'memory_search', 'file.write', 'file.list']));
    expect(policy.systemPrompt).toContain('工具');
    expect(policy.systemPrompt).not.toContain('无权');
  });

  it('私聊可以查看节点和派节点任务，但不能直接在节点上执行命令', () => {
    const policy = channelRunPolicy({ channel: 'qq', targetType: 'private' });
    expect(policy.allowedToolNames).toEqual(expect.arrayContaining(['node.list', 'node.run', 'node.task_status', 'node.task_answer', 'node.task_cancel']));
    expect(policy.allowedToolNames).not.toContain('node.exec');
    expect(policy.systemPrompt).toContain('节点');
  });

  it('只给 QQ 私聊开放查信，不允许发信或配置邮箱', () => {
    const policy = channelRunPolicy({ channel: 'qq', targetType: 'private' });
    expect(policy.allowedToolNames.filter(name => name.includes('email'))).toEqual(['x.check_email']);
    expect(policy.systemPrompt).toContain('x.check_email');
    for (const channel of ['telegram', 'whatsapp', 'slack', 'discord'] as const) {
      expect(channelRunPolicy({ channel, targetType: 'private' }).allowedToolNames).not.toContain('x.check_email');
    }
  });

  it('QQ 私聊可以搜索、安装和加载技能，但不能删除技能', () => {
    const policy = channelRunPolicy({ channel: 'qq', targetType: 'private' });
    expect(policy.allowedToolNames).toEqual(expect.arrayContaining(['skill.list_remote', 'skill.install', 'skill.load']));
    expect(policy.allowedToolNames).not.toContain('skill.uninstall');
    expect(policy.systemPrompt).toContain('skill.install');
    expect(policy.systemPrompt).toContain('大白话');
    for (const channel of ['telegram', 'whatsapp', 'slack', 'discord'] as const) {
      expect(channelRunPolicy({ channel, targetType: 'private' }).allowedToolNames).not.toContain('skill.install');
    }
  });

  it('私聊也不开放高风险工具', () => {
    const tools = channelRunPolicy({ channel: 'qq', targetType: 'private' }).allowedToolNames;
    for (const risky of ['http_request', 'shell.run', 'node.exec', 'x.send_qq', 'x.send_email', 'capability.load', 'x.schedule_reminder', 'skill.uninstall']) {
      expect(tools).not.toContain(risky);
    }
  });

  it('群聊和频道仍然只能聊天', () => {
    for (const targetType of ['group', 'guild', undefined] as const) {
      const policy = channelRunPolicy({ channel: 'qq', targetType });
      expect(policy.allowedToolNames).toEqual([]);
      expect(policy.systemPrompt).toContain('无权');
    }
  });
});
