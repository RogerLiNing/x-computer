import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { createFSRouter } from './fs.js';

async function makeApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'fs-copy-'));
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

describe('FS copy and tags routes', () => {
  it('copies, duplicates, and keeps tags', async () => {
    const { app, sandbox } = await makeApp();
    await request(app).post('/fs/mkdir').send({ path: '/docs' });
    await request(app).post('/fs/write').send({ path: '/docs/note.txt', content: 'hello' });
    const tagged = await request(app).post('/fs/tags').send({ path: '/docs/note.txt', tags: ['red'] });
    expect(tagged.status).toBe(200);

    const copy = await request(app).post('/fs/copy').send({ paths: ['/docs/note.txt'], destDir: '/' });
    expect(copy.status).toBe(200);
    expect(copy.body.copied[0].to).toBe('/note.txt');
    expect(await sandbox.exists('/note.txt')).toBe(true);

    const dup = await request(app).post('/fs/copy').send({ paths: ['/docs/note.txt'], duplicate: true });
    expect(dup.status).toBe(200);
    expect(dup.body.copied[0].to).toBe('/docs/note 副本.txt');

    const listed = await request(app).get('/fs').query({ path: '/docs' });
    const names = listed.body.entries.map((entry: { name: string; tags?: string[] }) => [entry.name, entry.tags]);
    expect(names).toEqual(expect.arrayContaining([['note.txt', ['red']]]));
  });

  it('rejects empty copy requests', async () => {
    const { app } = await makeApp();
    const res = await request(app).post('/fs/copy').send({ paths: [] });
    expect(res.status).toBe(400);
  });
});
