import fs from 'fs/promises';
import path from 'path';
import os from 'os';
import {constants, createReadStream, createWriteStream} from 'node:fs';
import {pipeline} from 'node:stream/promises';
import type {Readable} from 'node:stream';
import type { SubscriptionService } from '../subscription/SubscriptionService.js';
import { enrichListWithTtl, markFileEntered, onPathRenamed } from './ttlFolder.js';

/**
 * SandboxFS — a sandboxed file system that confines all operations to a workspace directory.
 * Prevents path traversal and ensures isolation from the host system.
 */

/** 若内容像 HTML 实体编码（如 LLM/API 返回的 &lt; &gt;），解码为原始 HTML，避免写入后无法渲染 */
function decodeHtmlEntitiesIfNeeded(content: string): string {
  const t = content.trimStart();
  if (!t.startsWith('&lt;') || !t.includes('&gt;')) return content;
  return content
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/gi, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

export interface FSEntry {
  name: string;
  type: 'file' | 'directory';
  size: number;
  /** 修改时间，ISO 字符串精确到秒 */
  modified: string;
  /** 创建时间，ISO 字符串精确到秒（部分系统无 birthtime 则与 modified 一致） */
  created: string;
  permissions: string;
  /** 若为 TTL 安全文件夹，或其位于 TTL 文件夹内，则为存活秒数 */
  ttlSeconds?: number;
  /** 位于 TTL 文件夹内的文件：预计自动删除时间（ISO） */
  expiresAt?: string;
}

export class SandboxFS {
  private root: string;
  private userId?: string;
  private subscriptionService?: SubscriptionService;

  constructor(workspaceRoot?: string, options?: {
    userId?: string;
    subscriptionService?: SubscriptionService;
  }) {
    this.root = workspaceRoot || path.join(os.tmpdir(), 'x-computer-workspace');
    this.userId = options?.userId;
    this.subscriptionService = options?.subscriptionService;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.root, { recursive: true });

    // Create default directory structure（含 memory 供主脑记忆与向量索引）
    const dirs = ['文档', '下载', '项目', '图片', '桌面', 'memory', '文档/周报', '文档/合同', '项目/x-computer'];
    for (const dir of dirs) {
      await fs.mkdir(path.join(this.root, dir), { recursive: true });
    }

    // 主脑/助手提示词文件：初始为空，首次组装提示词时由 MemoryService.ensure* 写入默认内容
    const memoryPromptFiles: Record<string, string> = {
      'memory/BASE_PROMPT.md': '',
      'memory/ASSISTANT_PROMPT.md': '',
      'memory/EVOLVED_CORE_PROMPT.md': '',
    };
    for (const [filePath, content] of Object.entries(memoryPromptFiles)) {
      const full = path.join(this.root, filePath);
      try {
        await fs.access(full);
      } catch {
        await fs.writeFile(full, content, 'utf-8');
      }
    }

    // Create sample files if they don't exist
    const sampleFiles: Record<string, string> = {
      '备忘录.txt': '这是 X-Computer 的备忘录文件。\n\n可以在这里记录重要事项。\n\n创建于 2026-02-10',
      '工作计划.md': `# 工作计划\n\n## 本周目标\n\n1. 完成 AI 自主电脑系统 MVP\n2. 实现桌面壳层\n3. 打通 AI 编排核心\n\n## 备注\n\n- 前端: React + TypeScript\n- 后端: Node.js + Express\n`,
      '文档/产品需求文档.md': `# 产品需求文档\n\n## 概述\n\nX-Computer 是一台 AI 驱动的自主电脑系统。\n\n## 功能需求\n\n### 1. 桌面界面\n- 窗口管理\n- 任务栏\n- 通知中心\n\n### 2. AI 能力\n- 聊天协作\n- 编程开发\n- 智能体任务\n- 办公自动化\n`,
      '文档/会议纪要.md': `# 会议纪要\n\n**日期**: 2026-02-10\n**参会人**: 全体\n\n## 议题\n\n1. Q1 产品路线图\n2. AI 功能集成方案\n3. 市场反馈汇总\n\n## 决议\n\n- 确认采用混合隔离策略\n- 优先实现办公电脑基线\n`,
      '项目/x-computer/README.md': `# X-Computer\n\nAI 自主电脑系统\n\n## 快速开始\n\nnpm install\nnpm run dev\n`,
      '项目/x-computer/package.json': '{\n  "name": "x-computer",\n  "version": "0.1.0"\n}\n',
    };

    for (const [filePath, content] of Object.entries(sampleFiles)) {
      const full = path.join(this.root, filePath);
      try {
        await fs.access(full);
      } catch {
        await fs.writeFile(full, content, 'utf-8');
      }
    }
  }

  getRoot(): string {
    return this.root;
  }

  /**
   * Resolve and validate a path within the sandbox.
   */
  private async resolve(userPath: string): Promise<string> {
    const root = await fs.realpath(this.root);
    const resolved = path.resolve(root, userPath.replace(/^\//, ''));
    const relative = path.relative(root,resolved);
    if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative))throw new Error('Path traversal detected — access denied');
    if (relative === '.web-push-vapid.json' || relative === 'x-computer.db' || relative.startsWith('x-computer.db-')) {
      throw new Error('Path traversal detected — access denied');
    }
    let ancestor=resolved;
    while(true) {
      try {
        const actual=await fs.realpath(ancestor);
        const actualRel = path.relative(root, actual);
        if(actual!==root&&(actualRel==='..'||actualRel.startsWith('..'+path.sep)||path.isAbsolute(actualRel))) {
          throw new Error('Symlink traversal detected — access denied');
        }
        return resolved;
      } catch(error) {
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
        // A dangling symlink is not a safe location for a new output file.
        try {if((await fs.lstat(ancestor)).isSymbolicLink())throw new Error('Dangling symlink — access denied');}
        catch(check){if((check as NodeJS.ErrnoException).code!=='ENOENT')throw check;}
        if(ancestor===root)throw error;
        ancestor=path.dirname(ancestor);
      }
    }
  }

  /** Public sandbox path resolution for callers that need an absolute host path. */
  async resolvePath(userPath: string): Promise<string> {
    return this.resolve(userPath);
  }

  /**
   * 解析可执行/可读文件的真实路径，并确保 realpath 后仍在沙箱根内（禁止 symlink 逃逸）。
   */
  async resolveWithinRoot(userPath: string): Promise<{ path: string; root: string }> {
    const root = await fs.realpath(this.root);
    const logical = await this.resolve(userPath);
    let absPath: string;
    try {
      absPath = await fs.realpath(logical);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error('Path not found within sandbox');
      }
      throw error;
    }
    const relative = path.relative(root, absPath);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      throw new Error('Symlink traversal detected — access denied');
    }
    return { path: absPath, root };
  }

  async list(dirPath: string): Promise<FSEntry[]> {
    const resolved = await this.resolve(dirPath);
    const entries = await fs.readdir(resolved, { withFileTypes: true });

    const results: FSEntry[] = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue; // skip hidden files
      const fullPath = path.join(resolved, entry.name);
      try {
        const stat = await fs.lstat(fullPath);
        const created =
          stat.birthtime && stat.birthtime.getTime() > 0 ? stat.birthtime.toISOString() : stat.mtime.toISOString();
        results.push({
          name: entry.name,
          type: entry.isDirectory() ? 'directory' : 'file',
          size: stat.size,
          modified: stat.mtime.toISOString(),
          created,
          permissions: this.formatPermissions(stat.mode),
        });
      } catch {
        // Skip inaccessible files
      }
    }

    // Sort: directories first, then by name
    results.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    return enrichListWithTtl(this, dirPath, results);
  }

  async read(filePath: string): Promise<string> {
    const resolved = await this.resolve(filePath);
    return fs.readFile(resolved, 'utf-8');
  }

  /** 读取二进制文件（如图片），供图片查看器等使用 */
  async readBinary(filePath: string): Promise<Buffer> {
    const resolved = await this.resolve(filePath);
    return fs.readFile(resolved);
  }
  /** Bounded regular-file reads for parsers and snapshots, with no symlink aliases. */
  async readBinaryBounded(filePath:string,maxBytes=16*1024*1024):Promise<Buffer>{
    if(!Number.isSafeInteger(maxBytes)||maxBytes<0)throw new Error('读取大小限制无效');
    const target=await this.resolve(filePath);if(await fs.realpath(target)!==target)throw new Error('读取路径不能使用符号链接');
    const file=await fs.open(target,constants.O_RDONLY|constants.O_NOFOLLOW);
    try{
      const before=await file.stat();if(!before.isFile()||before.size>maxBytes)throw new Error(`文件须为不超过 ${maxBytes} 字节的普通文件`);
      const chunks:Buffer[]=[];let size=0;
      for await(const part of file.createReadStream({autoClose:false})){size+=part.length;if(size>maxBytes)throw new Error('文件超过读取限制');chunks.push(Buffer.from(part));}
      const after=await file.stat(),current=await fs.stat(target);
      if(await fs.realpath(target)!==target||before.ino!==current.ino||before.dev!==current.dev||before.size!==size||after.mtimeMs!==before.mtimeMs||current.mtimeMs!==before.mtimeMs)throw new Error('文件正在变化，请稍后重试');
      return Buffer.concat(chunks);
    }finally{await file.close();}
  }

  /** 写入文本：若文件已存在则追加（前加换行），否则创建并写入。内容若为 HTML 实体编码则先解码。 */
  async write(filePath: string, content: string): Promise<void> {
    const decoded = decodeHtmlEntitiesIfNeeded(content);
    const resolved = await this.resolve(filePath);
    const dir = path.dirname(resolved);
    await fs.mkdir(dir, { recursive: true });
    
    let oldSize = 0;
    try {
      const stat = await fs.stat(resolved);
      if (stat.isFile()) {
        oldSize = stat.size;
        await fs.appendFile(resolved, '\n' + decoded, 'utf-8');
        const newStat = await fs.stat(resolved);
        this.recordStorageChange(newStat.size - oldSize);
        await this.trackTtlEntry(filePath);
        return;
      }
    } catch {
      // 文件不存在，走创建逻辑
    }
    await fs.writeFile(resolved, decoded, 'utf-8');
    const newStat = await fs.stat(resolved);
    this.recordStorageChange(newStat.size - oldSize);
    await this.trackTtlEntry(filePath);
  }

  /** 覆写文件内容（不追加）；用于需要整体替换的文件。内容若为 HTML 实体编码则先解码。 */
  async writeOverwrite(filePath: string, content: string): Promise<void> {
    const decoded = decodeHtmlEntitiesIfNeeded(content);
    const resolved = await this.resolve(filePath);
    const dir = path.dirname(resolved);
    await fs.mkdir(dir, { recursive: true });
    
    let oldSize = 0;
    try {
      const stat = await fs.stat(resolved);
      oldSize = stat.size;
    } catch {
      // 文件不存在
    }
    
    await fs.writeFile(resolved, decoded, 'utf-8');
    const newStat = await fs.stat(resolved);
    this.recordStorageChange(newStat.size - oldSize);
    await this.trackTtlEntry(filePath);
  }

  /** 写入二进制内容（如图片）到沙箱路径 */
  async writeBinary(filePath: string, data: Buffer): Promise<void> {
    const resolved = await this.resolve(filePath);
    const dir = path.dirname(resolved);
    await fs.mkdir(dir, { recursive: true });
    
    let oldSize = 0;
    try {
      const stat = await fs.stat(resolved);
      oldSize = stat.size;
    } catch {
      // 文件不存在
    }
    
    await fs.writeFile(resolved, data);
    this.recordStorageChange(data.length - oldSize);
    await this.trackTtlEntry(filePath);
  }

  /** 校验路径在当前沙箱中是否合法可写（不实际创建文件） */
  async validateWritablePath(filePath: string): Promise<void> {
    await this.resolve(filePath);
  }

  /** 将宿主机临时文件流式落盘到沙箱目标路径（避免大文件整份读入内存） */
  async writeFromFile(filePath: string, sourceAbsPath: string): Promise<number> {
    const resolved = await this.resolve(filePath);
    const dir = path.dirname(resolved);
    await fs.mkdir(dir, { recursive: true });

    let oldSize = 0;
    try {
      const stat = await fs.stat(resolved);
      oldSize = stat.size;
    } catch {
      // 文件不存在
    }

    try {
      await fs.rename(sourceAbsPath, resolved);
    } catch (err: any) {
      if (err?.code !== 'EXDEV') throw err;
      await pipeline(createReadStream(sourceAbsPath), createWriteStream(resolved));
      await fs.unlink(sourceAbsPath).catch(() => {});
    }

    const newStat = await fs.stat(resolved);
    this.recordStorageChange(newStat.size - oldSize);
    await this.trackTtlEntry(filePath);
    return newStat.size;
  }

  /** Publish a new version without overwriting an existing file or following its links. */
  async writeBinaryNew(filePath: string, data: Buffer): Promise<void> {
    const resolved = await this.resolve(filePath), directory = path.dirname(resolved);
    await fs.mkdir(directory, { recursive: true });
    if (await fs.realpath(directory) !== directory) throw new Error('新文件目录不能使用符号链接');
    const file = await fs.open(resolved, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await file.writeFile(data); await file.sync(); }
    finally { await file.close(); }
    this.recordStorageChange(data.length);
    await this.trackTtlEntry(filePath);
  }

  async mkdir(dirPath: string): Promise<void> {
    const resolved = await this.resolve(dirPath);
    await fs.mkdir(resolved, { recursive: true });
  }

  async delete(targetPath: string): Promise<void> {
    const resolved = await this.resolve(targetPath);
    const stat = await fs.stat(resolved);
    const sizeToDelete = stat.isDirectory() ? await this.getDirectorySize(resolved) : stat.size;
    
    if (stat.isDirectory()) {
      await fs.rm(resolved, { recursive: true });
    } else {
      await fs.unlink(resolved);
    }
    
    this.recordStorageChange(-sizeToDelete);
  }

  async rename(oldPath: string, newPath: string): Promise<void> {
    const resolvedOld = await this.resolve(oldPath);
    const resolvedNew = await this.resolve(newPath);
    await fs.rename(resolvedOld, resolvedNew);
    try {
      await onPathRenamed(this, oldPath, newPath);
    } catch {
      /* TTL 追踪失败不影响移动本身 */
    }
  }

  /** 进入 TTL 安全文件夹时登记进入时间（已有记录不重置） */
  private async trackTtlEntry(filePath: string): Promise<void> {
    try {
      await markFileEntered(this, filePath);
    } catch {
      /* TTL 追踪失败不影响写入本身 */
    }
  }

  async stat(filePath: string): Promise<{ size: number; modified: string; isDirectory: boolean }> {
    const resolved = await this.resolve(filePath);
    const s = await fs.stat(resolved);
    return {
      size: s.size,
      modified: s.mtime.toISOString(),
      isDirectory: s.isDirectory(),
    };
  }

  /**
   * 打开只读文件流，供下载 Range / 打包读取。
   * end 为 inclusive（与 Node createReadStream 一致）。
   */
  async openReadStream(
    filePath: string,
    options?: { start?: number; end?: number },
  ): Promise<{ stream: Readable; size: number; modified: string }> {
    const resolved = await this.resolve(filePath);
    const s = await fs.stat(resolved);
    if (!s.isFile()) throw new Error('不是可下载的普通文件');
    const start = options?.start ?? 0;
    const end = options?.end ?? Math.max(0, s.size - 1);
    if (s.size === 0) {
      const { Readable } = await import('node:stream');
      return {
        stream: Readable.from([]),
        size: 0,
        modified: s.mtime.toISOString(),
      };
    }
    if (start < 0 || end < start || start >= s.size) throw new Error('无效的字节范围');
    const stream = createReadStream(resolved, { start, end: Math.min(end, s.size - 1) });
    return { stream, size: s.size, modified: s.mtime.toISOString() };
  }

  async exists(filePath: string): Promise<boolean> {
    try {
      const resolved = await this.resolve(filePath);
      await fs.access(resolved);
      return true;
    } catch {
      return false;
    }
  }

  private formatPermissions(mode: number): string {
    const perms = (mode & 0o777).toString(8);
    return perms.padStart(3, '0');
  }

  /**
   * Human-readable file size.
   */
  static formatSize(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
  }

  /**
   * 记录存储变化（正数表示增加，负数表示减少）
   */
  /** Services that publish files atomically use the same storage ledger as normal writes. */
  recordStorageChange(bytes: number): void {
    if (!this.userId || !this.subscriptionService || bytes === 0) {
      return;
    }

    void this.subscriptionService.recordUsage(
      this.userId,
      'storage',
      bytes,
      { operation: 'file_write', timestamp: Date.now() }
    ).catch(() => {});
  }

  /**
   * 计算目录总大小（递归）
   */
  private async getDirectorySize(dirPath: string): Promise<number> {
    let totalSize = 0;
    try {
      const entries = await fs.readdir(dirPath, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        if (entry.isDirectory()) {
          totalSize += await this.getDirectorySize(fullPath);
        } else {
          const stat = await fs.lstat(fullPath);
          totalSize += stat.size;
        }
      }
    } catch {
      // 忽略错误
    }
    return totalSize;
  }
}
