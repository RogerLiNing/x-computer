export type FileUndoOp =
  | { kind: 'rename'; pairs: Array<{ from: string; to: string }> }
  | { kind: 'trash'; ids: string[] }
  | { kind: 'restore'; paths: string[] }
  | { kind: 'copy'; created: string[] };

const stack: FileUndoOp[] = [];
const listeners = new Set<() => void>();

export function pushFileUndo(op: FileUndoOp): void {
  stack.push(op);
  if (stack.length > 50) stack.shift();
  listeners.forEach((fn) => fn());
}

export function popFileUndo(): FileUndoOp | undefined {
  const op = stack.pop();
  listeners.forEach((fn) => fn());
  return op;
}

export function peekFileUndo(): FileUndoOp | undefined {
  return stack[stack.length - 1];
}

export function subscribeFileUndo(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
