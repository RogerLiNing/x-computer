import { describe, expect, it } from 'vitest';
import { peekFileUndo, popFileUndo, pushFileUndo } from './fileUndo';

describe('fileUndo', () => {
  it('pushes and pops the latest file operation', () => {
    pushFileUndo({ kind: 'copy', created: ['/a 副本.txt'] });
    expect(peekFileUndo()).toEqual({ kind: 'copy', created: ['/a 副本.txt'] });
    expect(popFileUndo()).toEqual({ kind: 'copy', created: ['/a 副本.txt'] });
  });
});
