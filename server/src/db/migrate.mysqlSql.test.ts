import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const migrationsDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '../../migrations');

describe('MySQL migration SQL', () => {
  it('does not use JSON column defaults, which MySQL 5.7 rejects', async () => {
    const files = (await readdir(migrationsDir)).filter((file) => file.endsWith('.mysql.sql'));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const sql = await readFile(path.join(migrationsDir, file), 'utf8');
      expect(sql, file).not.toMatch(/\bJSON\b(?:\s+(?:NOT\s+)?NULL)?\s+DEFAULT\b/i);
    }
  });

  it('creates hooks.headers without a JSON default', async () => {
    const sql = await readFile(path.join(migrationsDir, '008_add_hooks.mysql.sql'), 'utf8');
    expect(sql).toMatch(/headers\s+JSON\b/);
    expect(sql).not.toMatch(/headers\s+JSON\b(?:\s+(?:NOT\s+)?NULL)?\s+DEFAULT\b/i);
  });
});
