import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../../db/database.js';
import { createCalendarToolHandlers } from './calendarTools.js';

describe('calendar tools', () => {
  it('creates and lists only the current user local events', async () => {
    const db = await createDatabase(await mkdtemp(path.join(os.tmpdir(), 'cal-')), { type: 'sqlite' });
    await db.exec(await readFile(new URL('../../../migrations/017_add_calendar_events.sql', import.meta.url), 'utf8'));
    const tools = createCalendarToolHandlers(db);
    const start = Date.now() + 3600_000;
    const created = await tools['calendar.create']!({ title: '牙医', startTime: start }, { userId: 'u1' }) as { event: { id: string } };
    const listed = await tools['calendar.list']!({ from: start - 1000, to: start + 1000 }, { userId: 'u1' }) as { events: Array<{ title: string }>; externalCalendar: boolean };
    expect(listed.externalCalendar).toBe(false);
    expect(listed.events.map((event) => event.title)).toContain('牙医');
    const other = await tools['calendar.list']!({ from: start - 1000, to: start + 1000 }, { userId: 'u2' }) as { events: unknown[] };
    expect(other.events).toEqual([]);
    await tools['calendar.update']!({ id: created.event.id, title: '牙医复查' }, { userId: 'u1' });
    const updated = await tools['calendar.list']!({ from: start - 1000, to: start + 1000 }, { userId: 'u1' }) as { events: Array<{ title: string }> };
    expect(updated.events[0]?.title).toBe('牙医复查');
  });
});
