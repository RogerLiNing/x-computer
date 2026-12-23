/**
 * 持续目标：跨对话保存用户交出的长期事项。
 * 存在当前用户配置里，不另建执行器。
 */

import { randomUUID } from 'node:crypto';
import type { AppDatabase } from '../db/database.js';

export const GOALS_CONFIG_KEY = 'assistant_goals';
const MAX_GOALS = 40;

export type GoalStatus = 'active' | 'paused' | 'done' | 'dropped';

export interface AssistantGoal {
  id: string;
  title: string;
  detail: string;
  nextStep: string;
  status: GoalStatus;
  createdAt: number;
  updatedAt: number;
}

const STATUSES = new Set<GoalStatus>(['active', 'paused', 'done', 'dropped']);

function clip(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

export function parseGoals(raw: string | undefined): AssistantGoal[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const row = item as Partial<AssistantGoal>;
      if (typeof row.id !== 'string' || typeof row.title !== 'string' || !STATUSES.has(row.status as GoalStatus)) return [];
      return [{
        id: row.id,
        title: row.title,
        detail: typeof row.detail === 'string' ? row.detail : '',
        nextStep: typeof row.nextStep === 'string' ? row.nextStep : '',
        status: row.status as GoalStatus,
        createdAt: typeof row.createdAt === 'number' ? row.createdAt : 0,
        updatedAt: typeof row.updatedAt === 'number' ? row.updatedAt : 0,
      }];
    });
  } catch {
    return [];
  }
}

export class GoalStore {
  constructor(private readonly db: AppDatabase) {}

  async list(userId: string): Promise<AssistantGoal[]> {
    return parseGoals(await this.db.getConfig(userId, GOALS_CONFIG_KEY));
  }

  private async save(userId: string, goals: AssistantGoal[]): Promise<void> {
    await this.db.setConfig(userId, GOALS_CONFIG_KEY, JSON.stringify(goals.slice(0, MAX_GOALS)));
  }

  async upsert(userId: string, input: { id?: string; title?: unknown; detail?: unknown; nextStep?: unknown; status?: unknown }): Promise<AssistantGoal> {
    const title = clip(input.title, 120);
    if (!input.id && !title) throw new Error('目标标题不能为空');
    const goals = await this.list(userId);
    const now = Date.now();
    const status = STATUSES.has(input.status as GoalStatus) ? input.status as GoalStatus : undefined;
    if (input.id) {
      const index = goals.findIndex((goal) => goal.id === input.id);
      if (index < 0) throw new Error('没有这个目标');
      const current = goals[index]!;
      const next: AssistantGoal = {
        ...current,
        title: title || current.title,
        detail: input.detail === undefined ? current.detail : clip(input.detail, 1000),
        nextStep: input.nextStep === undefined ? current.nextStep : clip(input.nextStep, 300),
        status: status ?? current.status,
        updatedAt: now,
      };
      goals[index] = next;
      await this.save(userId, goals);
      return next;
    }
    if (goals.length >= MAX_GOALS) throw new Error(`目标最多 ${MAX_GOALS} 个`);
    const created: AssistantGoal = {
      id: `goal-${randomUUID().slice(0, 12)}`,
      title,
      detail: clip(input.detail, 1000),
      nextStep: clip(input.nextStep, 300),
      status: status ?? 'active',
      createdAt: now,
      updatedAt: now,
    };
    goals.unshift(created);
    await this.save(userId, goals);
    return created;
  }

  async formatForPrompt(userId: string): Promise<string> {
    const active = (await this.list(userId)).filter((goal) => goal.status === 'active' || goal.status === 'paused').slice(0, 8);
    if (active.length === 0) return '';
    const lines = active.map((goal) => {
      const step = goal.nextStep ? `；下一步：${goal.nextStep}` : '';
      const paused = goal.status === 'paused' ? '（已暂停）' : '';
      return `- ${goal.title}${paused}${step}`;
    });
    return `仍在推进的目标：\n${lines.join('\n')}`;
  }
}
