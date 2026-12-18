import { afterEach, describe, expect, it } from 'vitest';
import type { Request, Response } from 'express';
import { SessionAuth } from './sessionAuth.js';
import { ADMIN_BANNED_KEY } from '../config/adminConfig.js';

describe('SessionAuth ban + invalidateUser', () => {
  const originalEnv = { ...process.env };
  afterEach(() => {
    process.env = { ...originalEnv };
  });

  function memoryDb() {
    const records = new Map<string, string>();
    return {
      getConfig: async (user: string, key: string) => records.get(`${user}\0${key}`),
      setConfig: async (user: string, key: string, value: string) => {
        records.set(`${user}\0${key}`, value);
      },
      getAllConfig: async (user: string) => {
        const out: Record<string, string> = {};
        for (const [k, v] of records) {
          const [u, key] = k.split('\0');
          if (u === user) out[key] = v;
        }
        return out;
      },
      records,
    };
  }

  it('authenticate 在 admin_banned 时返回 null', async () => {
    const db = memoryDb();
    const sessions = new SessionAuth(db);
    const cookie = await sessions.createCookie('user-a');
    expect(await sessions.authenticate(cookie)).not.toBeNull();
    await db.setConfig('user-a', ADMIN_BANNED_KEY, '1');
    expect(await sessions.authenticate(cookie)).toBeNull();
  });

  it('invalidateUser 撤销全部会话并触发 credentials_changed', async () => {
    const db = memoryDb();
    const sessions = new SessionAuth(db);
    const changed: string[] = [];
    sessions.on('credentials_changed', (userId: string) => changed.push(userId));

    const cookie1 = await sessions.createCookie('user-b');
    const cookie2 = await sessions.createCookie('user-b');
    expect(await sessions.authenticate(cookie1)).not.toBeNull();
    expect(await sessions.authenticate(cookie2)).not.toBeNull();

    const revoked = await sessions.invalidateUser('user-b');
    expect(revoked).toBe(2);
    expect(changed).toEqual(['user-b']);
    expect(await sessions.authenticate(cookie1)).toBeNull();
    expect(await sessions.authenticate(cookie2)).toBeNull();
  });

  it('logout 仍会清除 cookie（即使会话已失效）', async () => {
    const db = memoryDb();
    const sessions = new SessionAuth(db);
    const emitted: string[] = [];
    await sessions.logout(
      { headers: {} } as Request,
      { append: (_k: string, v: string) => emitted.push(v) } as unknown as Response,
    );
    expect(emitted[0]).toMatch(/Max-Age=0/);
  });
});
