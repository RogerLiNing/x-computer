import { api } from '@/utils/api';
import { popFileUndo } from '@/utils/fileUndo';

export async function applyFileUndo(): Promise<boolean> {
  const op = popFileUndo();
  if (!op) return false;
  if (op.kind === 'rename') {
    for (const pair of [...op.pairs].reverse()) {
      await api.renameFile(pair.to, pair.from);
    }
  } else if (op.kind === 'trash') {
    await api.restoreTrash(op.ids);
  } else if (op.kind === 'restore') {
    await api.moveToTrash(op.paths);
  } else if (op.kind === 'copy') {
    if (op.created.length) await api.moveToTrash(op.created);
  }
  window.dispatchEvent(new Event('x:desktop-files-changed'));
  window.dispatchEvent(new Event('x:trash-changed'));
  window.dispatchEvent(new Event('x:fs-changed'));
  return true;
}
