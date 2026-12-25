import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { createFSRouter } from './fs.js';

async function makeApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fs-trash-'));
  const sandbox = new SandboxFS(root);
  await sandbox.init();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = 'alice';
    next();
  });
  app.use('/fs', createFSRouter(sandbox));
  return { app, sandbox };
}

describe('FS trash routes', () => {
  it('moves a desktop folder to trash, lists it, restores, and empties', async () => {
    const { app, sandbox } = await makeApp();
    const mk = await request(app).post('/fs/mkdir').send({ path: '/桌面/未命名文件夹' });
    expect(mk.status).toBe(200);

    const trash = await request(app).post('/fs/trash').send({ paths: ['/桌面/未命名文件夹'] });
    expect(trash.status).toBe(200);
    expect(trash.body.items).toHaveLength(1);
    expect(await sandbox.exists('/桌面/未命名文件夹')).toBe(false);

    const listed = await request(app).get('/fs/trash');
    expect(listed.status).toBe(200);
    expect(listed.body.items[0].name).toBe('未命名文件夹');

    const restore = await request(app).post('/fs/trash/restore').send({ ids: [listed.body.items[0].id] });
    expect(restore.status).toBe(200);
    expect(await sandbox.exists('/桌面/未命名文件夹')).toBe(true);

    await request(app).post('/fs/trash').send({ paths: ['/桌面/未命名文件夹'] });
    const emptied = await request(app).post('/fs/trash/empty').send({});
    expect(emptied.status).toBe(200);
    expect(emptied.body.count).toBe(1);

    const after = await request(app).get('/fs/trash');
    expect(after.body.items).toEqual([]);
  });

  it('rejects empty trash requests', async () => {
    const { app } = await makeApp();
    const res = await request(app).post('/fs/trash').send({ paths: [] });
    expect(res.status).toBe(400);
  });

  it('rejects trashing protected folders', async () => {
    const { app } = await makeApp();
    const res = await request(app).post('/fs/trash').send({ paths: ['/桌面'] });
    expect(res.status).toBe(400);
  });
});
