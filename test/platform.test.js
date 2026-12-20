import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('SQLite survives reopen', t => {
  const root = mkdtempSync(join(tmpdir(), 'c2-store-'));
  const path = join(root, 'probe.db');
  let db = new DatabaseSync(path);
  t.after(() => {
    if (db.isOpen) db.close();
    rmSync(root, { recursive: true });
  });
  db.exec('CREATE TABLE probe(n INTEGER); INSERT INTO probe VALUES(42)');
  db.close();
  db = new DatabaseSync(path);
  assert.equal(db.prepare('SELECT n FROM probe').get().n, 42);
});
