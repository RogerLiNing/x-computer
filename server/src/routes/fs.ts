import express, { Router, type Request, type Response } from 'express';
import multer from 'multer';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { SandboxFS } from '../tooling/SandboxFS.js';
import type { UserSandboxManager } from '../tooling/UserSandboxManager.js';
import { readDocx, readXlsx, readPptx, createDocx, createXlsx, type SheetData } from '../office/index.js';
import { readPdf } from '../office/pdf.js';
import { createHash } from 'node:crypto';
import { saveOfficeEdit } from '../office/edit.js';
import { withSpaceFolders } from '../spaces/SpaceAwareFS.js';
import type { SpaceDb } from '../spaces/SpaceStore.js';
import { resolveSandboxOwnerId } from '../middleware/sandboxOwner.js';
import { broadcastToUser } from '../wsBroadcast.js';
import { contentRangeHeader, parseByteRange } from '../tooling/httpRange.js';
import { getDownloadArchiveStore } from '../tooling/DownloadArchiveStore.js';
import { getUploadSessionStore } from '../tooling/UploadSessionStore.js';
import { clampTtlSeconds, getDirTtlInfo, TTL_PRESETS, writeTtlConfig } from '../tooling/ttlFolder.js';
import { deleteTrashItems, emptyTrash, listTrash, moveToTrash, restoreFromTrash } from '../tooling/trash.js';
import { copyPaths } from '../tooling/fileCopy.js';
import { copyFileTags, getFileTags, listFileTags, moveFileTags, setFileTags } from '../tooling/fileTags.js';
import {
  compressToZip,
  defaultCompressDest,
  defaultExtractDest,
  extractZip,
} from '../tooling/zipOps.js';

const upload = multer({ storage: multer.memoryStorage() });

const DOWNLOAD_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
  json: 'application/json',
  zip: 'application/zip',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  flac: 'audio/flac',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
};

async function sendRangedDownload(
  req: Request,
  res: Response,
  options: {
    fileName: string;
    contentType: string;
    size: number;
    modified?: string;
    open: (range: { start: number; end: number } | null) => Readable | Promise<Readable>;
  },
): Promise<void> {
  const { fileName, contentType, size, modified, open } = options;
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`);
  if (modified) res.setHeader('Last-Modified', new Date(modified).toUTCString());

  if (req.method === 'HEAD') {
    res.setHeader('Content-Length', String(size));
    res.status(200).end();
    return;
  }

  const range = parseByteRange(req.headers.range, size);
  if (range === 'invalid') {
    res.setHeader('Content-Range', `bytes */${size}`);
    res.status(416).end();
    return;
  }

  if (range) {
    const length = range.end - range.start + 1;
    res.status(206);
    res.setHeader('Content-Range', contentRangeHeader(range, size));
    res.setHeader('Content-Length', String(length));
    const stream = await open(range);
    await pipeline(stream, res);
    return;
  }

  res.status(200);
  res.setHeader('Content-Length', String(size));
  const stream = await open(null);
  await pipeline(stream, res);
}

/**
 * 获取当前请求对应的 SandboxFS：
 * - 若有 userSandboxManager 且 userId 存在，返回用户专属沙箱
 * - 否则返回默认（全局）沙箱
 */
async function getUserFS(
  req: Express.Request,
  defaultFS: SandboxFS,
  manager?: UserSandboxManager,
  db?: SpaceDb,
): Promise<SandboxFS> {
  const owner = resolveSandboxOwnerId(req);
  if (manager && owner) {
    const sandbox = await manager.getForUser(owner);
    // 匿名会话不挂载跨用户 Space 文件夹
    if (req.userId === 'anonymous') return sandbox.sandboxFS;
    return withSpaceFolders(sandbox.sandboxFS, owner, db, manager.getBasePath());
  }
  // 无独立身份时不回落共享全局 sandbox（避免匿名串数据）
  if (req.userId === 'anonymous') {
    throw new Error('匿名会话缺少独立沙箱，请刷新页面后重试');
  }
  return defaultFS;
}

export function createFSRouter(sandboxFS: SandboxFS, userSandboxManager?: UserSandboxManager, db?: SpaceDb): Router {
  const router = Router();

  const notifyFsChanged = (req: Request, targetPath: string, action: string) => {
    const owner = resolveSandboxOwnerId(req) || req.userId;
    if (!owner || owner === 'anonymous') return;
    const norm = targetPath.replace(/\\/g, '/').replace(/^\/+/, '');
    broadcastToUser(owner, {
      type: 'fs_changed',
      data: { path: norm, action, at: Date.now() },
    });
  };

  /** 获取当前用户沙箱在宿主机上的绝对路径（供用户查看、在终端中打开） */
  router.get('/workspace-path', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const path = fs.getRoot();
      res.json({ path });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** List directory contents（含 TTL 安全文件夹的 ttlSeconds / expiresAt） */
  router.get('/', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const dirPath = (req.query.path as string) || '/';
      const entries = await fs.list(dirPath);
      const ttl = await getDirTtlInfo(fs, dirPath);
      const tagMap = await listFileTags(fs);
      const tagged = entries.map((entry) => {
        const full = dirPath === '/' ? `/${entry.name}` : `${dirPath.replace(/\/$/, '')}/${entry.name}`;
        const tags = tagMap[full];
        return tags?.length ? { ...entry, tags } : entry;
      });
      res.json({ path: dirPath, entries: tagged, ...(ttl ? { ttl } : {}) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** TTL 预设（前端创建安全文件夹用） */
  router.get('/ttl-presets', (_req, res) => {
    res.json({
      presets: TTL_PRESETS.map((p) => ({ seconds: p.seconds, label: p.label })),
      minSeconds: 60,
      maxSeconds: 86400,
    });
  });

  /** 读取二进制文件并按原样返回（用于图片查看等），Content-Type 按扩展名设置 */
  router.get('/read-binary', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = req.query.path as string;
      if (!filePath) {
        res.status(400).json({ error: 'Missing path parameter' });
        return;
      }
      const ext = filePath.replace(/^.*\./, '').toLowerCase();
      const mime: Record<string, string> = {
        png: 'image/png',
        jpg: 'image/jpeg',
        jpeg: 'image/jpeg',
        gif: 'image/gif',
        webp: 'image/webp',
        bmp: 'image/bmp',
        svg: 'image/svg+xml',
        ico: 'image/x-icon',
        // 通用音频
        mp3: 'audio/mpeg',
        wav: 'audio/wav',
        ogg: 'audio/ogg',
        m4a: 'audio/mp4',
        aac: 'audio/aac',
        flac: 'audio/flac',
        // 通用视频（webm/ogg 可为音或视，此处按视频以便 <video> 播放）
        mp4: 'video/mp4',
        webm: 'video/webm',
        mov: 'video/quicktime',
      };
      const contentType = mime[ext] || 'application/octet-stream';
      const buffer = await fs.readBinary(filePath);
      res.set('Content-Type', contentType);
      res.send(buffer);
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 下载文件：支持 Accept-Ranges / Range 断点续传（含 HEAD） */
  const handleFileDownload = async (req: Request, res: Response) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = req.query.path as string;
      if (!filePath) {
        res.status(400).json({ error: 'Missing path parameter' });
        return;
      }
      const fileName = filePath.split('/').pop() || 'download';
      const st = await fs.stat(filePath);
      if (st.isDirectory) {
        res.status(400).json({ error: '文件夹请使用打包下载' });
        return;
      }
      const ext = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
      const contentType = DOWNLOAD_MIME[ext] || 'application/octet-stream';
      await sendRangedDownload(req, res, {
        fileName,
        contentType,
        size: st.size,
        modified: st.modified,
        open: async (range) => {
          const opened = await fs.openReadStream(
            filePath,
            range ? { start: range.start, end: range.end } : undefined,
          );
          return opened.stream;
        },
      });
    } catch (err: any) {
      if (!res.headersSent) res.status(400).json({ error: err.message });
    }
  };
  router.get('/download', handleFileDownload);
  router.head('/download', handleFileDownload);

  /** 批量打包：将多选路径打成 zip，返回 archiveId 供后续带 Range 下载 */
  router.post('/archive', async (req, res) => {
    try {
      const owner = resolveSandboxOwnerId(req);
      if (!owner) {
        res.status(401).json({ error: '缺少下载身份' });
        return;
      }
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const paths = Array.isArray(req.body?.paths) ? (req.body.paths as unknown[]).map(String) : [];
      const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName : undefined;
      const store = getDownloadArchiveStore();
      const meta = await store.createArchive(owner, fs, paths, fileName);
      res.json({
        id: meta.id,
        fileName: meta.fileName,
        size: meta.size,
        entryCount: meta.entryCount,
        expiresAt: new Date(meta.expiresAt).toISOString(),
        downloadPath: `/api/fs/archive/${meta.id}`,
      });
    } catch (err: any) {
      res.status(400).json({ error: err.message || '打包失败' });
    }
  });

  /** 沙箱内压缩：将选中路径打成 .zip 文件写入工作区 */
  router.post('/compress', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const paths = Array.isArray(req.body?.paths) ? (req.body.paths as unknown[]).map(String) : [];
      const dest =
        typeof req.body?.dest === 'string' && req.body.dest.trim()
          ? req.body.dest
          : defaultCompressDest(paths);
      const overwrite = req.body?.overwrite === true;
      const result = await compressToZip(fs, paths, dest, { overwrite });
      notifyFsChanged(req, result.path || dest, 'compress');
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(err?.code === 'EEXIST' ? 409 : 400).json({ error: err.message || '压缩失败' });
    }
  });

  /** 沙箱内解压：将 .zip 解压到目标目录 */
  router.post('/extract', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const archive = typeof req.body?.archive === 'string' ? req.body.archive : '';
      if (!archive) {
        res.status(400).json({ error: 'Missing archive' });
        return;
      }
      const dest =
        typeof req.body?.dest === 'string' && req.body.dest.trim()
          ? req.body.dest
          : defaultExtractDest(archive);
      const overwrite = req.body?.overwrite === true;
      const result = await extractZip(fs, archive, dest, { overwrite });
      notifyFsChanged(req, result.dest || dest, 'extract');
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message || '解压失败' });
    }
  });

  /** 下载已打包的 zip（支持 Range / HEAD） */
  const handleArchiveDownload = async (req: Request, res: Response) => {
    try {
      const owner = resolveSandboxOwnerId(req);
      if (!owner) {
        res.status(401).json({ error: '缺少下载身份' });
        return;
      }
      const store = getDownloadArchiveStore();
      const meta = store.get(String(req.params.id || ''), owner);
      if (!meta) {
        res.status(404).json({ error: '打包文件不存在或已过期，请重新打包' });
        return;
      }
      await sendRangedDownload(req, res, {
        fileName: meta.fileName,
        contentType: 'application/zip',
        size: meta.size,
        modified: new Date(meta.createdAt).toISOString(),
        open: (range) => store.openStream(meta, range ?? undefined),
      });
    } catch (err: any) {
      if (!res.headersSent) res.status(400).json({ error: err.message });
    }
  };
  router.get('/archive/:id', handleArchiveDownload);
  router.head('/archive/:id', handleArchiveDownload);

  /** 读取办公文档内容；PPTX 按实际页序返回文字，不还原版式。 */
  router.get('/read-office', async (req, res) => {
    const controller = new AbortController();
    const disconnected = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', disconnected);
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = (req.query.path as string)?.replace(/^\//, '') || '';
      if (!filePath || filePath.includes('..')) {
        res.status(400).json({ error: 'Missing or invalid path' });
        return;
      }
      const ext = filePath.split('.').pop()?.toLowerCase() || '';
      if (req.query.ocr !== undefined && req.query.ocr !== 'true' && req.query.ocr !== 'false') {
        res.status(400).json({ error: '识别选项无效' }); return;
      }
      const ocr = req.query.ocr === 'true', expectedSha = req.query.expected_sha256;
      if (ocr && ext !== 'pdf') { res.status(400).json({ error: '扫描文字识别仅支持 PDF' }); return; }
      if ((ocr || expectedSha !== undefined) && (typeof expectedSha !== 'string' || !/^[a-f0-9]{64}$/i.test(expectedSha))) {
        res.status(400).json({ error: '请先打开文件，再识别扫描文字' }); return;
      }
      const buf = await fs.readBinaryBounded(filePath);
      const sha256 = createHash('sha256').update(buf).digest('hex');
      if (typeof expectedSha === 'string' && expectedSha.toLowerCase() !== sha256) {
        res.status(409).json({ error: '文件已变化，请重新打开后再识别' }); return;
      }
      if (ext === 'pdf') {
        res.json({ type: 'pdf', path: filePath, sha256, ...await readPdf(buf, controller.signal, ocr) });
        return;
      }
      if (ext === 'docx') {
        const text = await readDocx(buf);
        res.json({ type: 'docx', path: filePath, text, sha256 });
        return;
      }
      if (ext === 'xlsx') {
        const sheets = readXlsx(buf);
        res.json({ type: 'xlsx', path: filePath, sheets, sha256 });
        return;
      }
      if (ext === 'pptx') {
        res.json({ type: 'pptx', path: filePath, sha256, slides: await readPptx(buf) });
        return;
      }
      res.status(400).json({ error: '支持 PDF、DOCX、XLSX 和 PPTX 文件' });
    } catch (err: any) {
      if (!controller.signal.aborted) res.status(400).json({ error: /^PDF OCR (不可用|缺少|当前需要)/.test(err.message ?? '')
        ? '文字识别还没准备好，请联系管理员配置。' : err.message || String(err) });
    } finally {
      res.removeListener('close', disconnected);
    }
  });

  router.post('/edit-office', async (req, res) => {
    try {
      const body = req.body;
      if (!body || typeof body.path !== 'string' || !body.path || body.path.includes('..') || !body.content || typeof body.content !== 'object' || Array.isArray(body.content)) {
        res.status(400).json({ error: '文件路径或修改内容无效' }); return;
      }
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const saved = await saveOfficeEdit(fs, body.path, body.expectedSha256, body.content);
      notifyFsChanged(req, body.path, 'edit-office');
      res.json(saved);
    } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : '修改未保存，请检查后重试' }); }
  });

  /** 保存办公文档：docx 传 { text, title? }，xlsx 传 { sheets: [{ name, rows }] } */
  router.post('/write-office', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const { path: filePath, type: officeType, content } = req.body as {
        path: string;
        type: 'docx' | 'xlsx';
        content: { text?: string; title?: string; sheets?: SheetData[] };
      };
      if (!filePath || filePath.includes('..') || !officeType || !content) {
        res.status(400).json({ error: 'Missing path, type or content' });
        return;
      }
      const pathNorm = filePath.replace(/^\//, '');
      if (!['docx', 'xlsx'].includes(officeType) || !pathNorm.toLowerCase().endsWith('.' + officeType)) { res.status(400).json({ error: '文件扩展名与类型不一致' }); return; }
      if (officeType === 'docx') {
        const text = typeof content.text === 'string' ? content.text : '';
        const title = typeof content.title === 'string' ? content.title : undefined;
        const buf = await createDocx(text, title);
        await fs.writeBinaryNew(pathNorm, buf);
        notifyFsChanged(req, pathNorm, 'write-office');
        res.json({ success: true, path: pathNorm });
        return;
      }
      if (officeType === 'xlsx') {
        const sheets = Array.isArray(content.sheets) ? content.sheets as SheetData[] : [];
        const buf = createXlsx(sheets);
        await fs.writeBinaryNew(pathNorm, buf);
        notifyFsChanged(req, pathNorm, 'write-office');
        res.json({ success: true, path: pathNorm });
        return;
      }
      res.status(400).json({ error: 'Unsupported type. Use docx or xlsx' });
    } catch (err: any) {
      res.status(err.code === 'EEXIST' ? 409 : 400).json({ error: err.code === 'EEXIST' ? '原文件会保留，请使用修改副本功能或另选文件名' : err.message || String(err) });
    }
  });

  /** Read file content */
  router.get('/read', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = req.query.path as string;
      if (!filePath) {
        res.status(400).json({ error: 'Missing path parameter' });
        return;
      }
      const content = await fs.read(filePath);
      const stat = await fs.stat(filePath);
      res.json({ path: filePath, content, size: stat.size, modified: stat.modified });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** Write file content */
  router.post('/write', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const { path: filePath, content } = req.body;
      if (!filePath || content === undefined) {
        res.status(400).json({ error: 'Missing path or content' });
        return;
      }
      await fs.writeOverwrite(filePath, content);
      notifyFsChanged(req, String(filePath), 'write');
      res.json({ success: true, path: filePath });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 写入二进制文件到沙箱（如图片）：body 为 { path, contentBase64 } */
  router.post('/write-binary', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const { path: filePath, contentBase64 } = req.body;
      if (!filePath || typeof contentBase64 !== 'string') {
        res.status(400).json({ error: 'Missing path or contentBase64' });
        return;
      }
      const buf = Buffer.from(contentBase64, 'base64');
      await fs.writeBinary(filePath, buf);
      notifyFsChanged(req, String(filePath), 'write-binary');
      res.json({ success: true, path: filePath });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 分片上传（大文件）：1. 初始化上传会话 */
  router.post('/upload/init', async (req, res) => {
    try {
      const owner = resolveSandboxOwnerId(req);
      if (!owner) {
        res.status(401).json({ error: '缺少上传身份，请先登录' });
        return;
      }
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const targetPath = typeof req.body?.path === 'string' ? req.body.path.trim() : '';
      const size = Number(req.body?.size);
      const chunkSize = req.body?.chunkSize !== undefined ? Number(req.body.chunkSize) : undefined;
      if (!targetPath || targetPath.includes('..')) {
        res.status(400).json({ error: 'Invalid path' });
        return;
      }
      const pathNorm = targetPath.replace(/^\/+/, '');
      await fs.validateWritablePath(pathNorm);
      const store = getUploadSessionStore();
      const session = await store.init({
        ownerKey: owner,
        targetPath: pathNorm,
        totalSize: size,
        chunkSize,
      });
      res.json(session);
    } catch (err: any) {
      res.status(400).json({ error: err.message || '初始化分片上传失败' });
    }
  });

  /** 分片上传（大文件）：2. 上传单个分片（application/octet-stream） */
  router.put(
    '/upload/:id/chunk',
    express.raw({ type: 'application/octet-stream', limit: '20mb' }),
    async (req, res) => {
      try {
        const owner = resolveSandboxOwnerId(req);
        if (!owner) {
          res.status(401).json({ error: '缺少上传身份，请先登录' });
          return;
        }
        const id = String(req.params.id || '');
        const rawIndex = req.query.index ?? req.headers['x-chunk-index'];
        const chunkIndex = Number(rawIndex);
        if (!Buffer.isBuffer(req.body)) {
          res.status(400).json({ error: '分片数据无效，请使用 application/octet-stream' });
          return;
        }
        const store = getUploadSessionStore();
        const result = await store.writeChunk(id, owner, chunkIndex, req.body);
        res.json({ success: true, ...result });
      } catch (err: any) {
        res.status(400).json({ error: err.message || '分片上传失败' });
      }
    },
  );

  /** 分片上传（大文件）：3. 合并落盘到用户沙箱 */
  router.post('/upload/:id/complete', async (req, res) => {
    try {
      const owner = resolveSandboxOwnerId(req);
      if (!owner) {
        res.status(401).json({ error: '缺少上传身份，请先登录' });
        return;
      }
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const id = String(req.params.id || '');
      const store = getUploadSessionStore();
      const result = await store.complete(id, owner, fs);
      notifyFsChanged(req, result.path, 'upload');
      res.json({ success: true, ...result });
    } catch (err: any) {
      res.status(400).json({ error: err.message || '完成上传失败' });
    }
  });

  /** 分片上传（大文件）：取消并清理临时文件 */
  router.delete('/upload/:id', async (req, res) => {
    try {
      const owner = resolveSandboxOwnerId(req);
      if (!owner) {
        res.status(401).json({ error: '缺少上传身份' });
        return;
      }
      const id = String(req.params.id || '');
      const store = getUploadSessionStore();
      await store.abort(id, owner);
      res.json({ success: true });
    } catch (err: any) {
      res.status(400).json({ error: err.message || '取消上传失败' });
    }
  });

  /** 上传文件到沙箱：multipart/form-data，字段名 file，可选 path（目标路径，默认使用文件名） */
  router.post('/upload', upload.single('file'), async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const file = req.file;
      if (!file) {
        res.status(400).json({ error: 'No file uploaded' });
        return;
      }
      const targetPath = (req.body?.path as string)?.trim() || file.originalname;
      if (!targetPath || targetPath.includes('..')) {
        res.status(400).json({ error: 'Invalid path' });
        return;
      }
      const pathNorm = targetPath.replace(/^\//, '');
      await fs.writeBinary(pathNorm, file.buffer);
      notifyFsChanged(req, pathNorm, 'upload');
      res.json({ success: true, path: pathNorm, fileName: file.originalname, size: file.size });
    } catch (err: any) {
      res.status(400).json({ error: err.message || 'Upload failed' });
    }
  });

  /** Create directory；可选 ttlSeconds 创建 TTL 安全文件夹（进入的文件到期自动删除） */
  router.post('/mkdir', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const { path: dirPath, ttlSeconds } = req.body as { path?: string; ttlSeconds?: unknown };
      if (!dirPath) {
        res.status(400).json({ error: 'Missing path' });
        return;
      }
      if (ttlSeconds !== undefined && ttlSeconds !== null && ttlSeconds !== '') {
        const sec = clampTtlSeconds(ttlSeconds);
        const config = await writeTtlConfig(fs, dirPath, sec);
        notifyFsChanged(req, dirPath, 'mkdir');
        res.json({ success: true, path: dirPath, ttl: { ttlSeconds: config.ttlSeconds, createdAt: config.createdAt } });
        return;
      }
      await fs.mkdir(dirPath);
      notifyFsChanged(req, dirPath, 'mkdir');
      res.json({ success: true, path: dirPath });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 废纸篓列表 */
  router.get('/trash', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const items = await listTrash(fs);
      res.json({ items });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 移到废纸篓（可批量） */
  router.post('/trash', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const paths = Array.isArray(req.body?.paths)
        ? req.body.paths
        : typeof req.body?.path === 'string'
          ? [req.body.path]
          : [];
      const items = await moveToTrash(fs, paths);
      for (const item of items) notifyFsChanged(req, item.originalPath, 'trash');
      res.json({ success: true, items });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 从废纸篓放回原处 */
  router.post('/trash/restore', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const restored = await restoreFromTrash(fs, ids);
      for (const item of restored) notifyFsChanged(req, item.path, 'restore');
      res.json({ success: true, restored });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 清空废纸篓 */
  router.post('/trash/empty', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const count = await emptyTrash(fs);
      notifyFsChanged(req, '.Trash', 'empty-trash');
      res.json({ success: true, count });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** 彻底删除废纸篓中的指定项目 */
  router.post('/trash/delete', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
      const count = await deleteTrashItems(fs, ids);
      notifyFsChanged(req, '.Trash', 'delete-trash');
      res.json({ success: true, count });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** Delete file or directory */
  router.post('/delete', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const { path: targetPath } = req.body;
      if (!targetPath) {
        res.status(400).json({ error: 'Missing path' });
        return;
      }
      await fs.delete(targetPath);
      notifyFsChanged(req, String(targetPath), 'delete');
      res.json({ success: true, path: targetPath });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** Copy files or folders. duplicate=true 时在原目录制作「副本」。 */
  router.post('/copy', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const paths = Array.isArray(req.body?.paths)
        ? req.body.paths
        : typeof req.body?.path === 'string'
          ? [req.body.path]
          : [];
      const duplicate = Boolean(req.body?.duplicate);
      const destDir = typeof req.body?.destDir === 'string' ? req.body.destDir : '/';
      const copied = await copyPaths(fs, paths, destDir, duplicate);
      for (const item of copied) {
        await copyFileTags(fs, item.from, item.to);
        notifyFsChanged(req, item.to, 'copy');
      }
      res.json({ success: true, copied });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.get('/tags', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = typeof req.query.path === 'string' ? req.query.path : '';
      if (filePath) {
        res.json({ path: filePath, tags: await getFileTags(fs, filePath) });
        return;
      }
      res.json({ tags: await listFileTags(fs) });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  router.post('/tags', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = typeof req.body?.path === 'string' ? req.body.path : '';
      const tags = Array.isArray(req.body?.tags) ? req.body.tags.map(String) : [];
      if (!filePath) {
        res.status(400).json({ error: 'Missing path' });
        return;
      }
      const next = await setFileTags(fs, filePath, tags);
      notifyFsChanged(req, filePath, 'tags');
      res.json({ success: true, path: filePath, tags: next });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** Rename / move file */
  router.post('/rename', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const { oldPath, newPath } = req.body;
      if (!oldPath || !newPath) {
        res.status(400).json({ error: 'Missing oldPath or newPath' });
        return;
      }
      await fs.rename(oldPath, newPath);
      await moveFileTags(fs, String(oldPath), String(newPath));
      notifyFsChanged(req, String(oldPath), 'rename');
      notifyFsChanged(req, String(newPath), 'rename');
      res.json({ success: true, oldPath, newPath });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  /** Get file/directory info */
  router.get('/stat', async (req, res) => {
    try {
      const fs = await getUserFS(req, sandboxFS, userSandboxManager, db);
      const filePath = req.query.path as string;
      if (!filePath) {
        res.status(400).json({ error: 'Missing path parameter' });
        return;
      }
      const stat = await fs.stat(filePath);
      const tags = await getFileTags(fs, filePath);
      res.json({ path: filePath, ...stat, tags });
    } catch (err: any) {
      res.status(400).json({ error: err.message });
    }
  });

  return router;
}
