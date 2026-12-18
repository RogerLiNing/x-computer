import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { SqliteAppDatabase, SqliteDatabaseAdapter } from '../db/database.js';
import { SandboxFS } from '../tooling/SandboxFS.js';
import {
  ServerManager,
  setServerManagerForTests,
  toPublicServer,
} from './ServerManager.js';
import { encryptCredential, decryptCredential } from './credentialsCrypto.js';
import {
  createServerUploadHandler,
  createServerDownloadHandler,
  createServerListHandler,
  createServerExecHandler,
} from '../orchestrator/tools/server/manage.js';

const raw = new SqliteAppDatabase(fs.mkdtempSync(path.join(os.tmpdir(), 'x-ssh-iso-')));
const db = new SqliteDatabaseAdapter(raw);
afterAll(() => raw.close());

describe('ServerManager multi-tenant isolation (C1)', () => {
  let manager: ServerManager;

  beforeEach(async () => {
    await db.run('DELETE FROM servers');
    manager = new ServerManager(db);
    setServerManagerForTests(manager);
  });

  afterAll(() => {
    setServerManagerForTests(null);
  });

  it('listServers only returns the current user servers', async () => {
    const alice = await manager.addServer('alice', {
      name: 'Alice Box',
      host: '10.0.0.1',
      port: 22,
      username: 'alice',
      authType: 'password',
      password: 'alice-secret',
    });
    await manager.addServer('bob', {
      name: 'Bob Box',
      host: '10.0.0.2',
      port: 22,
      username: 'bob',
      authType: 'password',
      password: 'bob-secret',
    });

    const aliceList = await manager.listServers('alice');
    const bobList = await manager.listServers('bob');

    expect(aliceList.map((s) => s.id)).toEqual([alice.id]);
    expect(bobList).toHaveLength(1);
    expect(bobList[0].name).toBe('Bob Box');
    expect(aliceList[0].password).toBe('alice-secret');
  });

  it('get/update/delete/exec refuse cross-user access', async () => {
    const alice = await manager.addServer('alice', {
      name: 'Alice Box',
      host: '10.0.0.1',
      port: 22,
      username: 'alice',
      authType: 'password',
      password: 'alice-secret',
    });

    expect(await manager.getServer(alice.id, 'bob')).toBeNull();
    await expect(manager.updateServer(alice.id, 'bob', { name: 'Hijacked' })).rejects.toThrow(
      /不存在或无权访问/,
    );
    await expect(manager.removeServer(alice.id, 'bob')).rejects.toThrow(/不存在或无权访问/);
    await expect(manager.executeCommand(alice.id, 'bob', 'whoami')).rejects.toThrow(
      /不存在或无权访问/,
    );
    await expect(manager.connect(alice.id, 'bob')).rejects.toThrow(/不存在或无权访问/);
    await expect(manager.testConnection(alice.id, 'bob')).resolves.toMatchObject({
      success: false,
    });

    const stillThere = await manager.getServer(alice.id, 'alice');
    expect(stillThere?.name).toBe('Alice Box');
  });

  it('toPublicServer strips credentials and list tool never exposes secrets', async () => {
    const server = await manager.addServer('alice', {
      name: 'Secret Box',
      host: '10.0.0.9',
      port: 22,
      username: 'root',
      authType: 'password',
      password: 'super-secret-password',
      privateKey: 'PRIVATE-KEY-MATERIAL',
      passphrase: 'key-pass',
    });

    const pub = toPublicServer(server);
    expect(pub).not.toHaveProperty('password');
    expect(pub).not.toHaveProperty('privateKey');
    expect(pub).not.toHaveProperty('passphrase');

    const list = createServerListHandler({
      resolveFS: async () => undefined,
      simulateDelay: async () => {},
      getZhipuApiKey: () => undefined,
      getDashScopeApiKey: () => undefined,
    });
    const result = (await list({}, { userId: 'alice' })) as {
      servers: Array<Record<string, unknown>>;
    };
    expect(result.servers).toHaveLength(1);
    const row = result.servers[0];
    expect(row).not.toHaveProperty('password');
    expect(row).not.toHaveProperty('privateKey');
    expect(row).not.toHaveProperty('passphrase');
    expect(JSON.stringify(result)).not.toContain('super-secret-password');
    expect(JSON.stringify(result)).not.toContain('PRIVATE-KEY-MATERIAL');
  });

  it('agent exec tool cannot target another user server', async () => {
    const alice = await manager.addServer('alice', {
      name: 'Alice Box',
      host: '10.0.0.1',
      port: 22,
      username: 'alice',
      authType: 'password',
      password: 'alice-secret',
    });
    const exec = createServerExecHandler({
      resolveFS: async () => undefined,
      simulateDelay: async () => {},
      getZhipuApiKey: () => undefined,
      getDashScopeApiKey: () => undefined,
    });
    await expect(exec({ serverId: alice.id, command: 'id' }, { userId: 'bob' })).rejects.toThrow(
      /不存在或无权访问/,
    );
  });
});

describe('credentials AES-GCM (C1)', () => {
  it('round-trips with SERVER_CREDENTIALS_KEY and refuses plaintext in production without key', () => {
    vi.stubEnv('SERVER_CREDENTIALS_KEY', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
    const sealed = encryptCredential('my-password');
    expect(sealed).toMatch(/^enc:v1:/);
    expect(decryptCredential(sealed)).toBe('my-password');
    vi.unstubAllEnvs();

    vi.stubEnv('NODE_ENV', 'production');
    delete process.env.SERVER_CREDENTIALS_KEY;
    delete process.env.SESSION_SECRET;
    delete process.env.AUTH_SESSION_SECRET;
    expect(() => encryptCredential('plain')).toThrow(/生产环境禁止明文/);
    vi.unstubAllEnvs();
  });
});

describe('server.upload/download localPath sandbox (C5)', () => {
  let workspace: string;
  let sandbox: SandboxFS;
  let manager: ServerManager;

  beforeEach(async () => {
    await db.run('DELETE FROM servers');
    manager = new ServerManager(db);
    setServerManagerForTests(manager);
    workspace = await mkdtemp(path.join(os.tmpdir(), 'x-ssh-path-'));
    await mkdir(path.join(workspace, 'docs'), { recursive: true });
    await writeFile(path.join(workspace, 'docs', 'inside.txt'), 'safe');
    sandbox = new SandboxFS(workspace);
  });

  it('rejects path traversal before touching the remote server', async () => {
    const server = await manager.addServer('alice', {
      name: 'Alice Box',
      host: '10.0.0.1',
      port: 22,
      username: 'alice',
      authType: 'password',
      password: 'alice-secret',
    });

    const uploadSpy = vi.spyOn(manager, 'uploadFile').mockResolvedValue();
    const downloadSpy = vi.spyOn(manager, 'downloadFile').mockResolvedValue();

    const deps = {
      resolveFS: async () => sandbox,
      simulateDelay: async () => {},
      getZhipuApiKey: () => undefined,
      getDashScopeApiKey: () => undefined,
    };

    const upload = createServerUploadHandler(deps);
    const download = createServerDownloadHandler(deps);

    await expect(
      upload(
        { serverId: server.id, localPath: '../outside.txt', remotePath: '/tmp/x' },
        { userId: 'alice' },
      ),
    ).rejects.toThrow(/Path traversal|access denied|失败/);

    await expect(
      download(
        { serverId: server.id, remotePath: '/tmp/x', localPath: '../../etc/passwd' },
        { userId: 'alice' },
      ),
    ).rejects.toThrow(/Path traversal|access denied|失败/);

    expect(uploadSpy).not.toHaveBeenCalled();
    expect(downloadSpy).not.toHaveBeenCalled();
  });

  it('resolves in-sandbox paths to absolute host paths under the workspace', async () => {
    const resolved = await sandbox.resolvePath('docs/inside.txt');
    expect(resolved.startsWith(await fs.promises.realpath(workspace))).toBe(true);
    expect(resolved.endsWith(`${path.sep}docs${path.sep}inside.txt`)).toBe(true);
  });
});
