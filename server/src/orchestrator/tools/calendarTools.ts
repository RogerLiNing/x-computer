import type { ToolDefinition } from '@x-computer/shared';
import type { AppDatabase } from '../../db/database.js';
import type { ToolHandler } from './types.js';

function userOf(context: unknown): string {
  const userId = (context as { userId?: string } | undefined)?.userId;
  if (!userId || userId === 'anonymous') throw new Error('请先登录再查看日历');
  return userId;
}

function parseTime(value: unknown, label: string): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  throw new Error(`${label} 需要时间戳或可解析的时间`);
}

export const calendarToolDefinitions: ToolDefinition[] = [
  {
    name: 'calendar.list',
    displayName: '查看本地日程',
    domain: ['chat', 'agent'],
    riskLevel: 'low',
    requiredPermissions: [],
    description: '读取 X 自己保存的本地日程。这不是 Google 或 Outlook。可传 from、to，使用时间戳或 ISO 时间；都不传则返回今天前后各 7 天。',
    parameters: [
      { name: 'from', type: 'string', description: '开始时间', required: false },
      { name: 'to', type: 'string', description: '结束时间', required: false },
    ],
  },
  {
    name: 'calendar.create',
    displayName: '添加本地日程',
    domain: ['chat', 'agent'],
    riskLevel: 'low',
    requiredPermissions: [],
    description: '在 X 本地日历里新增一条日程。startTime 必填。不会同步到外部日历。',
    parameters: [
      { name: 'title', type: 'string', description: '日程标题', required: true },
      { name: 'startTime', type: 'string', description: '开始时间', required: true },
      { name: 'endTime', type: 'string', description: '结束时间', required: false },
      { name: 'description', type: 'string', description: '说明', required: false },
      { name: 'allDay', type: 'boolean', description: '是否全天', required: false },
    ],
  },
  {
    name: 'calendar.update',
    displayName: '修改本地日程',
    domain: ['chat', 'agent'],
    riskLevel: 'low',
    requiredPermissions: [],
    description: '修改 X 本地日历中已有日程。需要日程 id。不会改外部日历。',
    parameters: [
      { name: 'id', type: 'string', description: '日程编号', required: true },
      { name: 'title', type: 'string', description: '新标题', required: false },
      { name: 'startTime', type: 'string', description: '新的开始时间', required: false },
      { name: 'endTime', type: 'string', description: '新的结束时间', required: false },
      { name: 'description', type: 'string', description: '新说明', required: false },
    ],
  },
];

export function createCalendarToolHandlers(db: AppDatabase): Record<string, ToolHandler> {
  return {
    'calendar.list': async (input, context) => {
      const userId = userOf(context);
      const now = Date.now();
      const startTime = input.from == null || input.from === '' ? now - 7 * 86400_000 : parseTime(input.from, 'from');
      const endTime = input.to == null || input.to === '' ? now + 7 * 86400_000 : parseTime(input.to, 'to');
      const events = await db.listCalendarEvents(userId, { startTime, endTime });
      return {
        source: 'x-local-calendar',
        externalCalendar: false,
        events: events.map((event) => ({
          id: event.id,
          title: event.title,
          description: event.description,
          startTime: event.start_time,
          endTime: event.end_time,
          allDay: !!event.all_day,
        })),
      };
    },
    'calendar.create': async (input, context) => {
      const userId = userOf(context);
      const title = typeof input.title === 'string' ? input.title.trim() : '';
      if (!title) throw new Error('日程标题不能为空');
      await db.ensureUser(userId);
      const event = await db.createCalendarEvent({
        userId,
        title: title.slice(0, 200),
        description: typeof input.description === 'string' ? input.description.trim().slice(0, 2000) : null,
        startTime: parseTime(input.startTime, 'startTime'),
        endTime: input.endTime == null || input.endTime === '' ? null : parseTime(input.endTime, 'endTime'),
        allDay: input.allDay === true,
      });
      return { source: 'x-local-calendar', event: { id: event.id, title: event.title, startTime: event.start_time } };
    },
    'calendar.update': async (input, context) => {
      const userId = userOf(context);
      const id = typeof input.id === 'string' ? input.id.trim() : '';
      if (!id) throw new Error('缺少日程编号');
      const existing = await db.getCalendarEvent(id, userId);
      if (!existing) throw new Error('没有这条本地日程');
      const event = await db.updateCalendarEvent(id, userId, {
        ...(typeof input.title === 'string' ? { title: input.title.trim().slice(0, 200) } : {}),
        ...(input.description !== undefined ? { description: typeof input.description === 'string' ? input.description.trim().slice(0, 2000) : null } : {}),
        ...(input.startTime != null && input.startTime !== '' ? { startTime: parseTime(input.startTime, 'startTime') } : {}),
        ...(input.endTime != null && input.endTime !== '' ? { endTime: parseTime(input.endTime, 'endTime') } : {}),
      });
      return { source: 'x-local-calendar', event: event ? { id: event.id, title: event.title, startTime: event.start_time } : null };
    },
  };
}
