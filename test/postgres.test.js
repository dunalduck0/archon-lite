import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createStore, Store } from '../src/store/index.js';
import { Sessions } from '../src/sessions/index.js';
import { temporary, service, port } from './helpers.js';

test('A-07 explicit selection never falls back and exposes a live health check', async t => {
  assert.throws(() => createStore({ backend: 'unknown' }), /STORE_BACKEND/);
  assert.throws(() => createStore({ backend: 'postgres' }), /DATABASE_URL/);
  assert.throws(() => createStore({ backend: 'postgres', url: 'not-a-url' }), /DATABASE_URL/);
  const disk = createStore({ directory: await temporary(t) });
  assert.ok(disk instanceof Store);
  await disk.health();
  const fake = { select: () => ({ mode: 'fixture' }), start: () => { throw new Error('must not dispatch'); } };
  const postgres = createStore({ backend: 'postgres', url: 'postgres://invalid:invalid@127.0.0.1:1/c5-postgres', timeout: 100 });
  const sessions = new Sessions(postgres, fake);
  await assert.rejects(sessions.init(), error => error.status === 503 && !/invalid|127/.test(error.message));
  await assert.rejects(postgres.health(), error => error.status === 503);
  await postgres.close();
});

test('A-07 invalid PostgreSQL startup fails without readiness or leaked credentials', async t => {
  const p = await port();
  const dir = await temporary(t);
  const app = service({ port: p, data: dir, extra: { STORE_BACKEND: 'postgres', DATABASE_URL: 'postgres://private-user:private-password@127.0.0.1:1/private-db' } });
  t.after(() => app.stop());
  const timer = setTimeout(() => app.child.kill('SIGKILL'), 10000);
  try {
    const [code] = await once(app.child, 'exit');
    assert.notEqual(code, 0);
    assert.match(app.output(), /Storage unavailable/);
    assert.doesNotMatch(app.output(), /private-user|private-password|private-db|127\.0\.0\.1:1/);
    await assert.rejects(fetch(`${app.origin}/health`, { signal: AbortSignal.timeout(1000) }));
  } finally { clearTimeout(timer); }
});
