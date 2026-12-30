import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SandboxFS } from '../tooling/SandboxFS.js';
import { setBroadcastToUser } from '../wsBroadcast.js';
import { createFSRouter } from './fs.js';

afterEach(() => {
  setBroadcastToUser(() => {});
});

function createTestApp(sandbox: SandboxFS) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const hdr = req.headers['x-test-user'];
    req.userId = typeof hdr === 'string' ? hdr : 'alice';
    next();
  });
  app.use('/fs', createFSRouter(sandbox));
  return app;
}

describe('fs chunked upload', () => {
  it('uploads a multi-chunk file, supports chunk retry, writes exact bytes, and broadcasts fs_changed', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fs-chunk-upload-'));
    const sandbox = new SandboxFS(root);
    await sandbox.init();

    const broadcast = vi.fn();
    setBroadcastToUser(broadcast);
    const app = createTestApp(sandbox);

    const chunkSize = 256 * 1024; // 256 KB (MIN_UPLOAD_CHUNK_SIZE)
    const payload = randomBytes(chunkSize * 2 + 12345);

    const initRes = await request(app)
      .post('/fs/upload/init')
      .send({ path: '桌面/large-video.bin', size: payload.length, chunkSize });
    expect(initRes.status).toBe(200);
    expect(initRes.body.totalChunks).toBe(3);
    expect(initRes.body.chunkSize).toBe(chunkSize);
    const uploadId = initRes.body.uploadId as string;

    // Upload chunk 1 first, then chunk 0, then retry chunk 1, then chunk 2
    const c0 = payload.subarray(0, chunkSize);
    const c1 = payload.subarray(chunkSize, chunkSize * 2);
    const c2 = payload.subarray(chunkSize * 2);

    const put1 = await request(app)
      .put(`/fs/upload/${uploadId}/chunk?index=1`)
      .set('Content-Type', 'application/octet-stream')
      .send(c1);
    expect(put1.status).toBe(200);
    expect(put1.body.receivedChunks).toBe(1);

    const put0 = await request(app)
      .put(`/fs/upload/${uploadId}/chunk?index=0`)
      .set('Content-Type', 'application/octet-stream')
      .send(c0);
    expect(put0.status).toBe(200);
    expect(put0.body.receivedChunks).toBe(2);

    // Retry chunk 1 (idempotent overwrite at offset)
    const retry1 = await request(app)
      .put(`/fs/upload/${uploadId}/chunk?index=1`)
      .set('Content-Type', 'application/octet-stream')
      .send(c1);
    expect(retry1.status).toBe(200);
    expect(retry1.body.receivedChunks).toBe(2);

    // Completing before all chunks arrive fails
    const earlyComplete = await request(app).post(`/fs/upload/${uploadId}/complete`);
    expect(earlyComplete.status).toBe(400);

    // Upload final chunk
    const put2 = await request(app)
      .put(`/fs/upload/${uploadId}/chunk?index=2`)
      .set('Content-Type', 'application/octet-stream')
      .send(c2);
    expect(put2.status).toBe(200);
    expect(put2.body.receivedChunks).toBe(3);

    // Another user cannot complete alice's upload
    const hijacked = await request(app)
      .post(`/fs/upload/${uploadId}/complete`)
      .set('x-test-user', 'bob');
    expect(hijacked.status).toBe(400);

    // Complete as alice
    const done = await request(app).post(`/fs/upload/${uploadId}/complete`);
    expect(done.status).toBe(200);
    expect(done.body).toEqual({
      success: true,
      path: '桌面/large-video.bin',
      fileName: 'large-video.bin',
      size: payload.length,
    });

    const saved = await sandbox.readBinary('桌面/large-video.bin');
    expect(saved.equals(payload)).toBe(true);
    expect(broadcast).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({
        type: 'fs_changed',
        data: expect.objectContaining({ path: '桌面/large-video.bin', action: 'upload' }),
      }),
    );
  });

  it('rejects path traversal, wrong chunk length, and cleans up on abort', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'fs-chunk-abort-'));
    const sandbox = new SandboxFS(root);
    await sandbox.init();
    const app = createTestApp(sandbox);

    const badPath = await request(app)
      .post('/fs/upload/init')
      .send({ path: '../escape.bin', size: 1024 });
    expect(badPath.status).toBe(400);

    const initRes = await request(app)
      .post('/fs/upload/init')
      .send({ path: '桌面/cancel-me.bin', size: 1024 });
    expect(initRes.status).toBe(200);
    const uploadId = initRes.body.uploadId as string;

    // Wrong chunk length (500 instead of 1024)
    const badChunk = await request(app)
      .put(`/fs/upload/${uploadId}/chunk?index=0`)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(500));
    expect(badChunk.status).toBe(400);

    // Abort cleans up session
    const del = await request(app).delete(`/fs/upload/${uploadId}`);
    expect(del.status).toBe(200);

    const afterAbort = await request(app).post(`/fs/upload/${uploadId}/complete`);
    expect(afterAbort.status).toBe(400);
  });
});
