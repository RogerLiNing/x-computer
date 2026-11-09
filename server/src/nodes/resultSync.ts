import path from 'node:path/posix';

/** Folder in the user's sandbox that receives files produced by node tasks. */
export const NODE_RESULTS_DIR = '节点成果';
const DEFAULT_MAX_FILES = 20;
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024;

export interface TransferredFile { content: string; encoding?: 'utf8' | 'base64' }

export interface ResultSyncDeps {
  /** Reads one file from the node workspace (the gateway's fs/read). */
  readFile: (nodeId: string, filePath: string) => Promise<TransferredFile>;
  /** The owner's sandbox, or undefined when none is available. */
  sandboxFor: (userId: string) => Promise<{ writeBinary(filePath: string, data: Buffer): Promise<void> } | undefined>;
  maxFiles?: number;
  maxBytes?: number;
}

export interface ResultSyncTask { id: string; userId: string; nodeId: string; nodeName: string }
export interface SyncedFile { path: string; size: number }
export interface ResultSyncOutcome { synced: SyncedFile[]; failed: Array<{ path: string; error: string }> }

const safeSegment = (value: string): string => value.replace(/[\\/:*?"<>|]/g, '_').trim() || '_';

/** `tasks/<id>/report.md` on the node becomes `节点成果/<node>/<id>/report.md` in the sandbox. */
export function syncedPathFor(task: Pick<ResultSyncTask, 'id' | 'nodeName'>, filePath: string): string {
  const normalized = path.normalize(filePath.replace(/\\/g, '/')).replace(/^(\.\.\/)+|^\/+/g, '');
  const segments = normalized.split('/').filter((segment) => segment && segment !== '.' && segment !== '..');
  const taskPrefix = ['tasks', task.id.replace(/[^\w-]/g, '_')];
  const relative = segments[0] === taskPrefix[0] && segments[1] === taskPrefix[1] ? segments.slice(2) : segments;
  return [NODE_RESULTS_DIR, safeSegment(task.nodeName), safeSegment(task.id), ...relative].join('/');
}

function decode(file: TransferredFile): Buffer {
  return file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : Buffer.from(file.content, 'utf8');
}

/** Copies a finished task's files into the owner's sandbox; failures are reported per file, never thrown. */
export async function syncTaskFiles(deps: ResultSyncDeps, task: ResultSyncTask, files: ReadonlyArray<{ path: string; size: number }>): Promise<ResultSyncOutcome> {
  const maxFiles = deps.maxFiles ?? DEFAULT_MAX_FILES;
  const maxBytes = deps.maxBytes ?? DEFAULT_MAX_BYTES;
  const sandbox = await deps.sandboxFor(task.userId).catch(() => undefined);
  const outcome: ResultSyncOutcome = { synced: [], failed: [] };
  if (!sandbox) return { ...outcome, failed: files.map((file) => ({ path: syncedPathFor(task, file.path), error: '用户工作区不可用' })) };
  for (const file of files.slice(0, maxFiles)) {
    const target = syncedPathFor(task, file.path);
    if (file.size > maxBytes) { outcome.failed.push({ path: target, error: `文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB，留在节点上` }); continue; }
    try {
      const data = decode(await deps.readFile(task.nodeId, file.path));
      await sandbox.writeBinary(target, data);
      outcome.synced.push({ path: target, size: data.length });
    } catch (error: unknown) {
      outcome.failed.push({ path: target, error: error instanceof Error ? error.message : String(error) });
    }
  }
  for (const file of files.slice(maxFiles)) outcome.failed.push({ path: syncedPathFor(task, file.path), error: `超过 ${maxFiles} 个文件的回传上限，留在节点上` });
  return outcome;
}
