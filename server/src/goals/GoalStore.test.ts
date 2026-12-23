import { describe, expect, it } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDatabase } from '../db/database.js';
import { GoalStore } from './GoalStore.js';

describe('GoalStore', () => {
  it('keeps a goal across reads and includes active goals in the prompt', async () => {
    const db = await createDatabase(await mkdtemp(path.join(os.tmpdir(), 'goals-')), { type: 'sqlite' });
    const store = new GoalStore(db);
    const created = await store.upsert('u1', { title: '准备搬家', nextStep: '列出要带走的东西' });
    expect((await store.list('u1'))[0]?.title).toBe('准备搬家');
    expect(await store.formatForPrompt('u1')).toContain('列出要带走的东西');
    await store.upsert('u1', { id: created.id, status: 'done' });
    expect(await store.formatForPrompt('u1')).toBe('');
    expect(await store.list('u2')).toEqual([]);
  });
});
