import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { openStore } from '../src/store/index.js';

assert.match(process.env.C2_DISPOSABLE, /^c2-[a-f0-9-]{36}$/);
assert.equal(process.env.PGDATABASE, process.env.C2_DISPOSABLE);

test('Store holds the PostgreSQL session lock until shutdown', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const held = async () => (await db.query('SELECT pg_try_advisory_lock(4201) AS held')).rows[0].held;
  const store = await openStore();
  try {
    assert.equal(await held(), false);
  } finally { await store.close(); }
  await t.waitFor(async () => assert.equal(await held(), true));
});
