import { describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createAdminRouter } from './admin.js';
import { ADMIN_BANNED_KEY } from '../config/adminConfig.js';

vi.mock('../middleware/requireAdmin.js', () => ({
  createRequireAdmin: () => (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
}));

describe('admin ban kicks sessions', () => {
  it('封禁时调用 sessions.invalidateUser', async () => {
    const setConfig = vi.fn(async () => {});
    const getUser = vi.fn(async () => ({ id: 'victim', display_name: 'v', created_at: '', updated_at: '' }));
    const db = {
      setConfig,
      getUser,
      getEmailByUserId: async () => 'admin@example.com',
      listAdminUsers: async () => ({ users: [], total: 0 }),
      deleteConfig: vi.fn(),
    } as any;

    const invalidateUser = vi.fn(async () => 3);
    const app = express();
    app.locals.sessions = { invalidateUser };
    app.use((req, _res, next) => {
      req.userId = 'admin-user';
      next();
    });
    app.use('/admin', createAdminRouter(db));

    const res = await request(app).post('/admin/users/victim/ban');
    expect(res.status).toBe(200);
    expect(res.body.banned).toBe(true);
    expect(res.body.sessionsRevoked).toBe(3);
    expect(setConfig).toHaveBeenCalledWith('victim', ADMIN_BANNED_KEY, '1');
    expect(invalidateUser).toHaveBeenCalledWith('victim');
  });
});
