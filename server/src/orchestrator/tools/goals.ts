import type { ToolDefinition } from '@x-computer/shared';
import type { AppDatabase } from '../../db/database.js';
import { GoalStore } from '../../goals/GoalStore.js';
import type { ToolHandler } from './types.js';

function userOf(context: unknown): string {
  const userId = (context as { userId?: string } | undefined)?.userId;
  if (!userId || userId === 'anonymous') throw new Error('请先登录再管理目标');
  return userId;
}

export const goalToolDefinitions: ToolDefinition[] = [
  {
    name: 'goal.list',
    displayName: '查看持续目标',
    domain: ['chat', 'agent'],
    riskLevel: 'low',
    requiredPermissions: [],
    description: '列出当前用户保存的持续目标。可按 status 过滤：active、paused、done、dropped。',
    parameters: [{ name: 'status', type: 'string', description: '可选状态过滤', required: false }],
  },
  {
    name: 'goal.upsert',
    displayName: '保存持续目标',
    domain: ['chat', 'agent'],
    riskLevel: 'low',
    requiredPermissions: [],
    description: '新建或更新一个跨对话的持续目标。更新时传入已有 id。status 可为 active、paused、done、dropped。',
    parameters: [
      { name: 'id', type: 'string', description: '已有目标编号，新建时省略', required: false },
      { name: 'title', type: 'string', description: '目标标题', required: false },
      { name: 'detail', type: 'string', description: '目标说明', required: false },
      { name: 'nextStep', type: 'string', description: '下一步', required: false },
      { name: 'status', type: 'string', description: 'active、paused、done 或 dropped', required: false },
    ],
  },
];

export function createGoalToolHandlers(db: AppDatabase): Record<string, ToolHandler> {
  const store = new GoalStore(db);
  return {
    'goal.list': async (input, context) => {
      const goals = await store.list(userOf(context));
      const status = typeof input.status === 'string' ? input.status : '';
      return { goals: status ? goals.filter((goal) => goal.status === status) : goals };
    },
    'goal.upsert': async (input, context) => {
      const goal = await store.upsert(userOf(context), input);
      return { goal };
    },
  };
}
