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
});
