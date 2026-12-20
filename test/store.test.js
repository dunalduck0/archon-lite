import test from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { openStore } from '../src/store/index.js';

assert.match(process.env.C2_DISPOSABLE, /^c2-[a-f0-9-]{36}$/);
assert.equal(process.env.PGDATABASE, process.env.C2_DISPOSABLE);

test('commit identity and ordered runs, recover once, reject late writes', async t => {
  let store = await openStore();
  t.after(() => store.close());
  const request = { requestId: 'one', text: 'first', author: '101' };
  const first = await store.accept(request);
  assert.equal(first.status, 'queued');
  const { sessionId } = first;
  assert.deepEqual(await store.accept(request), first);
  await assert.rejects(store.accept({ ...request, text: 'changed' }), /Conflict/);
  await assert.rejects(store.accept({ ...request, sessionId }), /Conflict/);
  await assert.rejects(store.accept({ requestId: 'bad', sessionId: 'missing', text: 'x' }), /Missing/);
  await store.transfer(sessionId, '102');
  assert.deepEqual(await store.accept(request), first);
  await assert.rejects(store.accept({ ...request, author: '102' }), /Conflict/);
  await assert.rejects(store.accept({ ...request, requestId: 'stale', sessionId }), /Not holder/);
  await store.accept({ requestId: 'two', text: 'second', sessionId, author: '102' });
  assert.equal((await store.claim()).requestId, 'one');
  assert.equal(await store.claim(), undefined);
  await store.close();
  store = await openStore();
  const interrupted = (await store.history(sessionId))[0];
  assert.equal(interrupted.status, 'interrupted');
  assert.equal(await store.finish('one', { reply: 'late' }), false);
  assert.equal((await store.claim()).requestId, 'two');
  assert.equal(await store.finish('two', { reply: 'answer' }), true);
  assert.equal(await store.finish('two', { error: 'late' }), false);
  await store.close();
  store = await openStore();
  assert.deepEqual((await store.history(sessionId))[0], interrupted);
  assert.deepEqual(await store.context(sessionId), [{ text: 'second', reply: 'answer' }]);
  assert.equal(await store.claim(), undefined);
  assert.equal((await store.list())[0].title, 'first');
});

test('failed database write rolls back acceptance', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const store = await openStore();
  t.after(() => store.close());
  const before = await store.list();
  await db.query(`ALTER TABLE runs ADD CONSTRAINT simulated_failure CHECK (text <> 'blocked')`);
  const request = { requestId: 'rollback', text: 'blocked', author: '101' };
  await assert.rejects(store.accept(request), /simulated_failure/);
  assert.deepEqual(await store.list(), before);
  await db.query('ALTER TABLE runs DROP CONSTRAINT simulated_failure');
  assert.equal((await store.accept(request)).status, 'queued');
  await store.claim();
  await store.finish(request.requestId, { reply: 'ok' });
});
