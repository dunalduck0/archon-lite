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
  await assert.rejects(app.submit('101', input('unknown')), /Invalid/);
  for (const [repo, status, build, testResult] of [
    ['sample', 'finished', 'passed', 'passed'], ['broken-build', 'failed', 'failed', 'not-run'],
    ['broken-test', 'failed', 'passed', 'failed']
  ]) {
    const request = input(repo);
    const accepted = await app.submit('101', request);
    await app.claim('102', { sessionId: accepted.sessionId });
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
