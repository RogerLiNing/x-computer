import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { setBroadcastToUser } from '../wsBroadcast.js';
import { createFSRouter } from './fs.js';

afterEach(() => {
  setBroadcastToUser(() => {});
});

describe('fs real-time multi-browser sync broadcasts', () => {
  it('broadcasts fs_changed on upload, mkdir, rename, and delete', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fs-sync-test-'));
    const sandbox = new SandboxFS(root);
    await sandbox.init();

    const broadcast = vi.fn();
    setBroadcastToUser(broadcast);

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      req.userId = 'alice';
      next();
    });
    app.use('/fs', createFSRouter(sandbox));

    const up = await request(app)
      .post('/fs/upload')
      .field('path', '桌面/test.txt')
      .attach('file', Buffer.from('hello sync'), 'test.txt');
    expect(up.status).toBe(200);
    expect(broadcast).toHaveBeenCalledWith('alice', expect.objectContaining({
      type: 'fs_changed',
      data: expect.objectContaining({ path: '桌面/test.txt', action: 'upload' }),
    }));

    const mk = await request(app).post('/fs/mkdir').send({ path: '桌面/docs' });
    expect(mk.status).toBe(200);
    expect(broadcast).toHaveBeenCalledWith('alice', expect.objectContaining({
      type: 'fs_changed',
      data: expect.objectContaining({ path: '桌面/docs', action: 'mkdir' }),
    }));

    const rn = await request(app).post('/fs/rename').send({ oldPath: '桌面/test.txt', newPath: '桌面/renamed.txt' });
    expect(rn.status).toBe(200);
    expect(broadcast).toHaveBeenCalledWith('alice', expect.objectContaining({
      type: 'fs_changed',
      data: expect.objectContaining({ path: '桌面/renamed.txt', action: 'rename' }),
    }));

    const del = await request(app).post('/fs/delete').send({ path: '桌面/renamed.txt' });
    expect(del.status).toBe(200);
    expect(broadcast).toHaveBeenCalledWith('alice', expect.objectContaining({
      type: 'fs_changed',
      data: expect.objectContaining({ path: '桌面/renamed.txt', action: 'delete' }),
    }));
  });
});
