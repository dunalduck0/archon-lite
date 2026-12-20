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
  const running = await store.claim();
  assert.equal(running.requestId, 'one');
  assert.equal(await store.claim(), undefined);
  await store.close();
  store = await openStore();
  const interrupted = (await store.history(sessionId))[0];
  assert.equal(interrupted.status, 'blocked');
  assert.equal(await store.finish(running, { reply: 'late' }), false);
  assert.equal(await store.claim(), undefined);
  await store.close();
  store = await openStore();
  assert.deepEqual((await store.history(sessionId))[0], interrupted);
  const stopped = await store.control('101', { ...interrupted, action: 'stop' });
  await assert.rejects(store.control('101', { ...stopped, action: 'resume' }), /Conflict/);
  const second = await store.claim();
  assert.equal(second.requestId, 'two');
  assert.equal(await store.finish(second, { reply: 'answer' }), true);
  assert.equal(await store.finish(second, { error: 'late' }), false);
  assert.deepEqual(await store.context(sessionId), [{ text: 'second', reply: 'answer' }]);
  assert.equal(await store.claim(), undefined);
  assert.equal((await store.list())[0].title, 'first');
  await store.control('101', { ...stopped, action: 'resume' });
  const resumed = await store.claim();
  assert.ok(resumed.version > running.version);
  await store.dispatch(running, () => assert.fail('stale dispatch'));
  let started = false;
  await store.dispatch(resumed, () => { started = true; });
  assert.equal(started, true);
  assert.equal(await store.finish(running, { question: 'late' }), false);
  assert.equal(await store.finish(resumed, { reply: 'fresh' }), true);
});

test('legacy interrupted blocker stays detached from newer wait across startup', async t => {
  let store = await openStore();
  t.after(() => store.close());
  const { sessionId } = await store.accept({ requestId: 'legacy', text: 'old', author: '101' });
  await store.accept({ requestId: 'newer', sessionId, text: 'new', author: '101' });
  await store.close();
  const db = new pg.Client();
  await db.connect();
  try { await db.query("UPDATE runs SET status='interrupted' WHERE request_id='legacy'"); }
  finally { await db.end(); }
  store = await openStore();
  const run = await store.claim();
  assert.equal(run.requestId, 'newer');
  await store.finish(run, { question: 'detail?' });
  const before = await store.history(sessionId);
  await store.close();
  store = await openStore();
  assert.deepEqual(await store.history(sessionId), before);
  assert.equal(before[0].detached, true);
  assert.equal(before[0].status, 'blocked');
  assert.equal(before[1].status, 'waiting');
  for (const row of before) await store.control('101', { ...row, action: 'stop' });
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
  await store.finish(await store.claim(), { reply: 'ok' });
});
