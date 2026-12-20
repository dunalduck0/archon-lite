import assert from 'node:assert/strict';
import test, { describe } from 'node:test';
import pg from 'pg';
import { readFileSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { basename } from 'node:path';
import { sessions, shared } from '../src/sessions/index.js';
import { fake } from './fake.js';

assert.match(process.env.C2_DISPOSABLE, /^c2-[a-f0-9-]{36}$/);
assert.equal(process.env.PGDATABASE, process.env.C2_DISPOSABLE);
const input = repositoryId => ({ requestId: `check-${repositoryId}`, repositoryId, text: 'verify' });
const config = reply => shared({ ...process.env, C2_TOOLS: 'fixture', C2_REPOSITORIES: 'fixture' },
  () => fake(reply));
async function saved(db, requestId) {
  return (await db.query(`SELECT *, (SELECT count(*)::int FROM receipts WHERE request_id=$1) AS calls
    FROM runs WHERE request_id=$1`, [requestId])).rows[0];
}
const retained = target => `c2-${target.workspace}/${target.revision}/value.txt`;
const containers = (...args) => execFileSync('docker', ['ps', '-q', ...args,
  '--filter', `label=c2.stage=${basename(process.cwd())}`], { encoding: 'utf8' }).trim();

describe('workspace fencing', () => {
  for (const event of ['stop', 'loss']) {
    test(`${event} fences concurrent edit and active build; no stale result or next dispatch`, async t => {
      const db = new pg.Client();
      await db.connect();
      t.after(() => db.end());
      const hold = Promise.withResolvers();
      let late;
      const options = config(async (_, emit, invoke, sdk, repo) => {
        if (repo === 'sample') {
          late = invoke;
          await hold.promise;
        } else await invoke('edit', 'workspace.edit', { path: 'value.txt', text: 'ready' });
        return 'success';
      });
      options.catalog.get('broken-build')['build.js'] = 'setTimeout(()=>{}, 3500)';
      const lost = Promise.withResolvers();
      const app = await sessions(options, lost.resolve);
      t.after(async () => { hold.resolve(); await app.close(); });
      const ids = [`edit-${event}`, `build-${event}`];
      await app.submit('101', { ...input('sample'), requestId: ids[0] });
      await app.submit('101', { ...input('broken-build'), requestId: ids[1] });
      await t.waitFor(() => assert.ok(late && containers()), { timeout: 10000 });
      const before = await saved(db, ids[1]);
      assert.equal(before.target.phase, 'build');
      if (event === 'loss') {
        const killed = await db.query(`SELECT pg_terminate_backend(pid) FROM pg_locks
          WHERE locktype='advisory' AND objid=4201 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
        assert.equal(killed.rowCount, 1);
        await lost.promise;
      } else {
        for (const requestId of ids) {
          const stop = { requestId, version: 1, action: 'stop' };
          await assert.rejects(app.control('102', stop), /Not author/);
          await app.control('101', stop);
        }
      }
      await assert.rejects(late('late', 'workspace.edit', { path: 'value.txt', text: 'late' }));
      hold.resolve();
      await t.waitFor(() => assert.equal(containers('-a'), ''));
      await app.close();
      const restored = await sessions(options);
      t.after(() => restored.close());
      for (const requestId of ids) {
        const row = await saved(db, requestId);
        assert.equal(row.status, event === 'loss' ? 'blocked' : 'stopped');
        assert.equal(row.calls, requestId === ids[0] ? 0 : 1);
        assert.equal(row.target.build, 'not-run');
        assert.equal(row.target.test, 'not-run');
        assert.equal(row.reply, null);
        if (requestId === ids[1]) assert.deepEqual(row.target, before.target);
      }
      if (event === 'stop') {
        await restored.control('101', { requestId: ids[1], version: 2, action: 'resume' });
        await t.waitFor(async () => assert.equal((await saved(db, ids[1])).status, 'finished'), { timeout: 12000 });
        const row = await saved(db, ids[1]);
        assert.equal(row.calls, 1);
        assert.equal(row.target.revision, before.target.revision);
        assert.ok(row.target.fence > before.target.fence);
      }
    });
  }

  test('missing, linked and altered confirmed files block edit and Resume without reseeding', async t => {
    const db = new pg.Client();
    await db.connect();
    t.after(() => db.end());
    let release, ready;
    const app = await sessions(config(async (_, emit, invoke) => {
      ready.resolve();
      await release.promise;
      await invoke('edit', 'workspace.edit', { path: 'value.txt', text: 'ready' });
      return 'success';
    }));
    t.after(() => app.close());
    for (const type of ['missing', 'linked', 'altered']) {
      ready = Promise.withResolvers();
      release = Promise.withResolvers();
      const requestId = `corrupt-${type}`;
      await app.submit('101', { ...input('sample'), requestId });
      await ready.promise;
      const { target } = await saved(db, requestId);
      const file = retained(target);
      unlinkSync(file);
      if (type === 'linked') symlinkSync('test.js', file);
      if (type === 'altered') writeFileSync(file, 'other');
      release.resolve();
      await t.waitFor(async () => assert.equal((await saved(db, requestId)).status, 'blocked'));
      await app.control('101', { requestId, action: 'stop', version: 2 });
      await app.control('101', { requestId, action: 'resume', version: 3 });
      await t.waitFor(async () => assert.equal((await saved(db, requestId)).status, 'blocked'));
      const row = await saved(db, requestId);
      assert.deepEqual(row.target, target);
      assert.equal(row.calls, 0);
      assert.equal(containers('-a'), '');
    }
  });
});

test('catalog binding, checked receipts and real build/test exits override fixture claims', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const disabled = await sessions(shared());
  try { await assert.rejects(disabled.submit('101', input('sample')), /Invalid/); }
  finally { await disabled.close(); }
  const calls = [];
  const options = config(async (_, emit, invoke) => {
    const edit = (path, text = 'ready\npassword=privateCanary') => invoke('change', 'workspace.edit', { path, text });
    calls.push(await edit('../escape'), await edit('value.txt', '\0'));
    const first = await edit('value.txt');
    calls.push(first, await edit('value.txt'), await edit('value.txt', 'changed'));
    return 'All checks passed!';
  });
  const app = await sessions(options);
  t.after(() => app.close());
  options.identity.repository.delete('102');
  await assert.rejects(app.submit('102', input('sample')), /Repository denied/);
  await assert.rejects(app.submit('101', input('unknown')), /Invalid/);
  await assert.rejects(app.submit('101', { ...input('sample'), delivery: true }), /Invalid/);
  for (const [repo, status, build, testResult] of [
    ['sample', 'finished', 'passed', 'passed'], ['broken-build', 'failed', 'failed', 'not-run'],
    ['broken-test', 'failed', 'passed', 'failed']
  ]) {
    const request = input(repo);
    const accepted = await app.submit('101', request);
    await app.claim('102', { sessionId: accepted.sessionId });
    assert.equal((await app.history('102', accepted.sessionId))[0].target.snapshot, accepted.target.snapshot);
    options.catalog.delete(repo);
    assert.equal((await app.submit('101', request)).target.snapshot, accepted.target.snapshot);
    await assert.rejects(app.submit('101', { ...request, repositoryId: 'unknown' }), /Conflict/);
    await assert.rejects(app.submit('101', { ...request, repositoryId: undefined }), /Conflict/);
    await t.waitFor(async () => assert.equal((await saved(db, request.requestId)).status, status), { timeout: 15000 });
    const row = await saved(db, request.requestId);
    assert.equal(row.author, '101');
    assert.equal(row.calls, 1);
    assert.deepEqual(row.target.paths, ['value.txt']);
    assert.equal(row.target.build, build);
    assert.equal(row.target.test, testResult);
    assert.equal(readFileSync(retained(row.target), 'utf8'), 'ready\npassword=[redacted]');
    assert.ok(!JSON.stringify(row).includes('privateCanary'));
    assert.deepEqual(await app.files('102', accepted.sessionId), []);
    if (status === 'failed') {
      assert.equal(row.reply, null);
      assert.match(row.error, /submit again/);
    }
    const [escape, unchecked, first, retry, conflict] = calls.splice(0);
    assert.equal(escape.error, 'Invalid');
    assert.equal(unchecked.error, 'Content withheld');
    assert.deepEqual(first, retry);
    assert.equal(conflict.error, 'Conflict');
  }
});

test('delivery waits survive restart, group repairs for original author and merge only after approval', async t => {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const calls = [];
  const options = shared({ ...process.env, C2_TOOLS: 'fixture', C2_REPOSITORIES: 'fixture', C2_DELIVERY: 'fixture' },
    author => fake(async ({ repair }, emit, invoke, sdk, repo) => {
      if (!repo) return 'other';
      calls.push([author, repair]);
      const pass = repair?.attempt ?? 0;
      await invoke(`edit-${pass}`, 'workspace.edit', { path: 'value.txt', text: `ready ${pass}` });
      return 'changed';
    }));
  let app = await sessions(options);
  t.after(() => app.close());
  const requestId = 'deliver';
  const request = { ...input('sample'), requestId, delivery: true };
  const { sessionId } = await app.submit('101', request);
  options.clients.delete('103');
  await assert.rejects(app.submit('103', { ...request, requestId: 'delivery-no-client' }), /Invalid/);
  await assert.rejects(app.submit('101', { ...request, delivery: undefined }), /Conflict/);
  await app.claim('102', { sessionId });
  await app.submit('102', { sessionId, requestId: 'behind', text: 'later' });
  const current = () => saved(db, requestId);
  async function waiting(attempts) {
    await t.waitFor(async () => {
      const row = await current();
      assert.equal(row.status, 'waiting');
      assert.equal(row.target.delivery.attempts, attempts);
    }, { timeout: 16000 });
    const { target } = await current();
    assert.equal(target.test, 'passed');
    assert.equal(target.delivery.pr.head, target.digest);
    return target.digest;
  }
  let head = await waiting(0);
  const event = () => ({ head, open: true, draft: false, rules: true, ci: 'passed', review: 'pending', threads: [] });
  await app.close();
  app = await sessions(options);
  await app.submit('102', { requestId: 'free', text: 'other' });
  await t.waitFor(async () => assert.equal((await saved(db, 'free')).status, 'finished'));
  assert.equal((await saved(db, 'behind')).status, 'queued');
  const send = patch => app.observe(requestId, { ...event(), ...patch });
  await send({ threads: [{ kind: 'question', text: 'why? token=feedbackCanary' }] });
  const effects = async operation => (await db.query(`SELECT body FROM effects WHERE body->>'run'=$1
    AND body->>'operation'=$2`, [requestId, operation])).rows;
  await t.waitFor(async () => assert.equal((await effects('reply')).length, 1));
  await send({ threads: [{ kind: 'question', text: 'why? token=feedbackCanary' }] });
  await t.waitFor(async () => assert.equal((await current()).status, 'waiting'));
  const repeated = (await db.query('SELECT state FROM simulated WHERE request_id=$1', [requestId])).rows[0];
  assert.deepEqual(repeated.state.evidence.threads, []);
  assert.equal((await current()).calls, 1);
  const initial = head;
  for (let pass = 1; pass <= 3; pass++) {
    const findings = { ci: 'failed', review: 'changes', threads: [{ kind: 'change', text: 'fix token=feedbackCanary' }] };
    await send(findings);
    await send(findings);
    head = await waiting(pass);
    assert.notEqual(head, initial);
    if (pass === 1) {
      const control = async action => app.control('101', { requestId, action, version: (await current()).version });
      await control('stop');
      await t.waitFor(async () => assert.equal((await saved(db, 'behind')).status, 'finished'));
      await control('resume');
      await waiting(pass);
      await app.close();
      app = await sessions(options);
    }
  }
  assert.deepEqual(calls.map(([author, repair]) => [author, repair?.attempt]), [['101', undefined], ['101', 1], ['101', 2], ['101', 3]]);
  assert.ok(!JSON.stringify([calls, await current(), await effects('reply')]).includes('feedbackCanary'));
  await assert.rejects(send({ head: initial, review: 'approved' }));
  await send({ review: 'approved' });
  await t.waitFor(async () => assert.equal((await current()).status, 'finished'));
  assert.equal((await current()).status, 'finished');
  assert.equal((await effects('open')).length, 1);
  assert.equal((await effects('reply')).length, 1);
  assert.equal((await effects('push')).length, 4);
  assert.deepEqual((await effects('merge')).map(e => e.body.head), [head]);
  for (const table of ['intents', 'effects', 'simulated', 'receipts', 'runs']) {
    assert.equal((await db.query(`SELECT 1 FROM ${table} t WHERE to_jsonb(t)::text LIKE '%feedbackCanary%'`)).rowCount, 0);
  }
});

async function deliveryFixture(t, requestId, hook, repo = 'sample') {
  const db = new pg.Client();
  await db.connect();
  t.after(() => db.end());
  const options = shared({ ...process.env, C2_TOOLS: 'fixture', C2_REPOSITORIES: 'fixture', C2_DELIVERY: 'fixture' },
    () => fake(async ({ repair }, emit, invoke) => {
      const pass = repair?.attempt ?? 0;
      await invoke(`edit-${pass}`, 'workspace.edit', { path: 'value.txt', text: `ready ${requestId} ${pass}` });
      return 'done';
    }));
  const lost = Promise.withResolvers();
  const row = () => saved(db, requestId);
  let app;
  const control = async action => app.control('101', { requestId, action, version: (await row()).version });
  const observe = async patch => app.observe(requestId, { head: (await row()).target.digest,
    open: true, draft: false, rules: true, ci: 'passed', review: 'approved', threads: [], ...patch });
  const status = async (value, attempts) => {
    await t.waitFor(async () => {
      const current = await row();
      assert.equal(current.status, value);
      if (attempts !== undefined) assert.equal(current.target.delivery.attempts, attempts);
    }, { timeout: 15000 });
    return row();
  };
  const effects = async () => (await db.query(`SELECT body->>'operation' AS op, outcome
    FROM intents WHERE body->>'run'=$1 ORDER BY op,outcome`, [requestId])).rows;
  const restart = async () => {
    await app.close();
    app = await sessions(options);
  };
  const tools = { db, control, status, observe, effects, restart, lost: lost.promise, row, options,
    claim: async () => app.claim('102', { sessionId: (await row()).session_id }) };
  options.effectHook = (phase, step) => hook?.(phase, step, tools);
  app = await sessions(options, lost.resolve);
  t.after(() => app.close());
  await app.submit('101', { ...input(repo), requestId, delivery: true });
  return tools;
}

test('denied reconciliation retains an uncertain push; observation loss blocks only its wait', async t => {
  let grant;
  const f = await deliveryFixture(t, 'denied-reconcile', (phase, step, { options }) => {
    if (phase === 'committed' && step.operation === 'push') {
      const scopes = options.identity.repository.get('101').get('sample');
      grant = scopes.get('reconcile');
      scopes.delete('reconcile');
    }
  });
  assert.match((await f.status('blocked')).error, /Repository denied/);
  await f.restart();
  assert.deepEqual(await f.effects(), [{ op: 'push', outcome: null }]);
  const scopes = f.options.identity.repository.get('101').get('sample');
  scopes.set('reconcile', grant);
  await f.control('stop');
  await f.control('resume');
  await f.status('waiting');
  scopes.delete('observe');
  assert.match((await f.status('blocked')).error, /Repository denied/);
  assert.deepEqual(await f.effects(), [{ op: 'open', outcome: 'confirmed' }, { op: 'push', outcome: 'confirmed' }]);
});

test('saved-author merge grant rechecked between intent and dispatch, independent of holder', async t => {
  const f = await deliveryFixture(t, 'denied-merge', (phase, step, { options }) => {
    const scopes = options.identity.repository.get('101').get('sample');
    if (phase === 'prepared' && step.operation === 'push') scopes.set('push', { ...scopes.get('push') });
    if (phase === 'prepared' && step.operation === 'merge') scopes.delete('merge');
  });
  await f.status('waiting');
  await f.claim();
  await f.observe({});
  assert.match((await f.status('blocked', 0)).error, /Repository.*Restore/);
  assert.equal((await f.db.query(`SELECT FROM effects WHERE body->>'run'='denied-merge'
    AND body->>'operation'='merge'`)).rowCount, 0);
  await f.control('stop');
  await f.control('resume');
  await f.status('blocked', 0);
});

test('no publication after failed verification; ambiguous push never opens a PR', async t => {
  await t.test('failed test', async t => {
    const f = await deliveryFixture(t, 'no-push', null, 'broken-test');
    assert.equal((await f.status('blocked')).target.test, 'failed');
    assert.deepEqual(await f.effects(), []);
  });
  await t.test('duplicate remote evidence', async t => {
    const f = await deliveryFixture(t, 'ambiguous', async (phase, step, { db }) => {
      if (phase === 'committed' && step.operation === 'push')
        await db.query('INSERT INTO effects SELECT * FROM effects WHERE id=$1', [step.id]);
    });
    assert.match((await f.status('blocked')).error, /Ambiguous/);
    assert.deepEqual(await f.effects(), [{ op: 'push', outcome: 'ambiguous' }]);
  });
});

test('Stop before push and after open: only proven miss retries; stale approval loses at merge', async t => {
  let pause = true, race = true;
  const f = await deliveryFixture(t, 'delivery-race', async (phase, { operation }, { control, observe }) => {
    if (phase === 'prepared' && operation === 'push' && pause) {
      pause = false;
      await control('stop');
    } else if (phase === 'committed' && operation === 'open') await control('stop');
    else if (phase === 'prepared' && operation === 'merge' && race) {
      race = false;
      await observe({ draft: true });
    }
  });
  await f.status('stopped');
  await f.control('resume');
  await f.status('stopped');
  await t.waitFor(async () => assert.ok((await f.row()).target.delivery.pr));
  assert.deepEqual(await f.effects(), [{ op: 'open', outcome: 'confirmed' },
    { op: 'push', outcome: 'confirmed' }, { op: 'push', outcome: 'miss' }]);
  await f.control('resume');
  await f.status('waiting');
  await f.observe({});
  await t.waitFor(async () => assert.ok((await f.row()).target.delivery.pr.evidence.draft));
  assert.equal((await f.effects())[0].outcome, 'miss');
  await f.observe({});
  await f.status('finished');
  assert.deepEqual((await f.effects()).filter(r => r.op === 'merge').map(r => r.outcome), ['confirmed', 'miss']);
});

test('ownership loss after reply retains exactly one effect, without stale advancement', async t => {
  const f = await deliveryFixture(t, 'reply-loss', async (phase, step, { db, lost }) => {
    if (phase === 'committed' && step.operation === 'reply') {
      await db.query(`SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype='advisory'
        AND objid=4201 AND database=(SELECT oid FROM pg_database WHERE datname=current_database())`);
      await lost;
    }
  });
  await f.status('waiting');
  await f.observe({ threads: [{ kind: 'question', text: 'Which checks?' }] });
  await f.lost;
  await f.restart();
  await f.status('blocked');
  assert.deepEqual((await f.effects()).map(r => r.op), ['open', 'push', 'reply']);
  await f.control('stop');
  await f.control('resume');
  await f.status('finished');
  assert.equal((await f.effects()).length, 4);
});

test('known branch movement requires real recheck, fourth repair and unknown head block', async t => {
  const f = await deliveryFixture(t, 'budget');
  const initial = (await f.status('waiting')).target;
  for (let i = 1; i <= 3; i++) {
    await f.observe(i === 2 ? { review: 'changes' } : { ci: 'failed' });
    await f.status('waiting', i);
  }
  const move = head => f.db.query(`UPDATE simulated SET state=jsonb_set(state,'{head}',to_jsonb($1::text))
    WHERE request_id='budget'`, [head]);
  await move(initial.digest);
  await t.waitFor(async () => {
    const row = await f.row();
    assert.equal(row.status, 'waiting');
    assert.equal(row.target.digest, initial.digest);
    assert.ok(row.target.fence > initial.fence);
    assert.equal(row.target.test, 'passed');
  }, { timeout: 12000 });
  await f.observe({ ci: 'failed' });
  assert.match((await f.status('blocked', 3)).error, /exhausted/);
  assert.equal((await f.row()).calls, 4);
  await f.control('stop');
  await move('c'.repeat(64));
  await f.control('resume');
  assert.match((await f.status('blocked', 3)).error, /Unknown/);
});

test('replacement PR cannot inherit approval; unresolved threads block without spending a pass', async t => {
  const f = await deliveryFixture(t, 'replacement');
  await f.status('waiting');
  await f.observe({ threads: [{ kind: 'unresolved', text: 'Needs clarification' }] });
  assert.match((await f.status('blocked', 0)).error, /Clarify/);
  await f.control('stop');
  await f.db.query(`UPDATE simulated SET state=jsonb_set(state,'{number}','9999') WHERE request_id='replacement'`);
  await f.observe({});
  await f.control('resume');
  assert.match((await f.status('blocked', 0)).error, /identity/);
  assert.equal((await f.effects()).length, 2);
});
