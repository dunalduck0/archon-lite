import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import test from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import * as validation from '../src/server/oauth-validation-store.ts';
import { assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';
import { withWriterAckFault } from './c4-postgres-ack.ts';

const releasedDigest = '103 files: 6736c79209ca516c9a571ea2562c11362c7f35f55ba86a478552e25e6610e092';
const refused = { status: 1, stdout: '', stderr: 'Private OAuth provision could not be confirmed.\n' };
const accounts = [51274745, 371530974];
const unavailable = { message: 'Private OAuth storage unavailable' };

test('upgrades a verified v0.14 provision, retaining its original workspace, grants and recovery', { timeout: 90_000 }, async t => {
  const stage = process.env.C4_RELEASED_CHECKOUT;
  assert.ok(stage, 'C4_RELEASED_CHECKOUT must name the private installed v0.14 checkout');
  const released = await realpath(stage);
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const path = relative(arena, released);
  assert.ok(path && !path.startsWith('..') && released !== await realpath(process.cwd()));
  const checkReleased = () => assert.equal(execFileSync(process.execPath, ['tests/c4-candidate-id.ts'], {
    cwd: released, encoding: 'utf8', timeout: 10_000,
  }).trim(), releasedDigest);
  checkReleased();
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  const query = (statement: string) => sql(db.settings, client => client.query(statement));
  const provision = (cwd: string, keyFile: string, ...args: string[]) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, ['src/server/oauth-provision.ts', ...args], {
      cwd, encoding: 'utf8', timeout: 12_000,
      env: { ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile },
    });
    return { status, stdout, stderr };
  };
  const key = randomBytes(32);
  const keyFile = join(dirname(db.settingsFile), 'oauth.key');
  const wrongKey = join(dirname(db.settingsFile), 'wrong.key');
  const upgrade = (file = keyFile) => provision(process.cwd(), file, '--upgrade-validation');
  try {
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    await writeFile(wrongKey, randomBytes(32), { flag: 'wx', mode: 0o600 });
    assert.deepEqual(upgrade(), refused, 'pristine is not an upgrade source');
    assert.deepEqual(provision(released, keyFile), { status: 0, stdout: 'Private OAuth provision confirmed.\n', stderr: '' });
    const before = await inspectWorkspace(db.settings);
    const grantState = async () => (await query(`SELECT jsonb_build_array(
      (SELECT jsonb_agg(g ORDER BY account_id) FROM public.c4_oauth_grant g),
      (SELECT jsonb_agg(r ORDER BY digest) FROM public.c4_oauth_recovery r),
      (SELECT jsonb_agg(m ORDER BY actor) FROM public.c4_membership m)
    )::text AS state`)).rows[0].state;
    const store = await openOAuthGrantStore(db.settings, key);
    const tokens = accounts.map(() => `synthetic-${randomBytes(18).toString('hex')}`);
    const bindings: Awaited<ReturnType<typeof store.commit>>[] = [];
    try {
      for (const [i, id] of accounts.entries()) bindings.push(await store.commit(id, tokens[i]));
      assert.deepEqual(upgrade(), refused, 'offline upgrade cannot displace the runtime writer');
    } finally { await store.close(); }
    const retained = await grantState();
    assert.deepEqual(upgrade(wrongKey), refused);
    await query('CREATE TABLE public.c4_oauth_validation (partial boolean)');
    assert.deepEqual(upgrade(), refused, 'a partial upgrade must not be repaired');
    await query('DROP TABLE public.c4_oauth_validation');
    await query('ALTER TABLE public.c4_oauth_recovery RENAME TO c4_oauth_recovery_fixture');
    assert.deepEqual(upgrade(), refused, 'incomplete released storage must not be upgraded');
    await query('ALTER TABLE public.c4_oauth_recovery_fixture RENAME TO c4_oauth_recovery');
    await query('ALTER TABLE public.c4_turn RENAME COLUMN reply TO partial_reply');
    assert.deepEqual(upgrade(), refused, 'a damaged workspace layout must not be upgraded');
    await query('ALTER TABLE public.c4_turn RENAME COLUMN partial_reply TO reply');
    assert.deepEqual(upgrade(), { status: 0, stdout: 'Private OAuth validation upgrade confirmed.\n', stderr: '' });
    assert.deepEqual(upgrade(), refused);
    assert.deepEqual(provision(process.cwd(), keyFile), refused, 'fresh provision remains pristine-only');
    assert.deepEqual(await inspectWorkspace(db.settings), before);
    assert.ok(await grantState() === retained, 'upgrade retains original encrypted values');
    await db.restart();
    const reopened = await openOAuthGrantStore(db.settings, key);
    try {
      for (const [i, binding] of bindings.entries()) {
        const found = await reopened.recover(binding.secret);
        assert.ok(found?.accountId === accounts[i] && found.token === tokens[i] && found.generation === binding.generation);
      }
    } finally { await reopened.close(); }
    assert.ok(await grantState() === retained, 'restart retains original encrypted values');
    db.assertQuiet([...tokens, ...bindings.map(binding => binding.secret), key.toString('hex')]);
    checkReleased();

    await t.test('the shared writer admits exactly once, fences generations and projects only status', async t => {
      assert.ok('createOAuthValidationStore' in validation, 'validation storage must be available on the existing writer');
      const sessionId: string = before.sessions[0].id;
      const alice = {
        accountId: accounts[0], generation: bindings[0].generation, sessionId, requestId: randomUUID(),
        repositoryId: 1504639944, repository: 'dunalduck0/archon-lite-arena', content: validation.fixedValidationContent,
      };
      const bob = {
        ...alice, accountId: accounts[1], generation: bindings[1].generation,
        repositoryId: 1504658988, repository: 'dunalduck2/archon-lite-arena-bob',
      };
      const missing = { ...alice, requestId: randomUUID() };
      const accepted = { status: 'queued' };
      const open = () => openOAuthGrantStore(db.settings, key);
      let owner = await open();
      let queue = validation.createOAuthValidationStore(owner);
      try {
        await assert.rejects(open(), unavailable);
        assert.ok((await owner.selectGeneration(alice.accountId, alice.generation))?.token === tokens[0]);
        assert.equal(await owner.selectGeneration(alice.accountId, bob.generation), undefined);
        assert.equal(await queue.lookup(missing), 'missing');
        assert.deepEqual(await queue.status(bob.accountId, sessionId), []);
        assert.equal(await queue.submit({ ...missing, content: 'not-the-fixed-action' }), 'invalid');
        assert.equal(await queue.submit({ ...missing, requestId: 'not-an-id' }), 'invalid');
        assert.equal(await queue.submit({ ...missing, sessionId: 'abcdefghijklmnopqrstuvwx' }), 'forbidden');
        assert.equal(await queue.submit({ ...missing, generation: bob.generation }), 'forbidden');
        assert.equal(await queue.submit({ ...missing, accountId: 42 }), 'forbidden');
        assert.deepEqual(await Promise.all([queue.submit(alice), queue.submit(alice)]), [accepted, accepted]);
        assert.equal(await queue.lookup(bob), 'missing', 'peer cannot reconcile the original author’s request ID');
        assert.equal(await queue.submit({ ...alice, content: 'different' }), 'conflict');
        assert.equal(await queue.lookup({ ...alice, content: 'different' }), 'conflict');
        assert.deepEqual(await queue.status(bob.accountId, sessionId), [accepted]);
        assert.equal(await queue.status(42, sessionId), 'forbidden');
        assert.equal(await queue.status(bob.accountId, 'abcdefghijklmnopqrstuvwx'), 'forbidden');
        assert.deepEqual(await queue.submit(bob), accepted, 'the same request ID is scoped to its original author');
        const row = await queue.next();
        assert.ok(row);
        const intent = await queue.intent(row.ordinal);
        assert.ok(intent);
        assert.equal(await queue.intent(row.ordinal), undefined);
        assert.equal(await queue.next(), undefined);
        assert.equal(await queue.reject(row.ordinal), false);
        assert.equal(await intent.settle({ replyReceived: true, retirementConfirmed: true }), true);
        assert.equal(await intent.settle({ replyReceived: true, retirementConfirmed: true }), false);
        assert.deepEqual(await queue.status(bob.accountId, sessionId), [{ status: 'complete' }, accepted]);
        await owner.invalidate(bindings[0].secret);
        assert.equal(await owner.recover(bindings[0].secret), undefined);
        assert.ok((await owner.selectGeneration(alice.accountId, alice.generation))?.token === tokens[0]);
        const refreshed = await owner.commit(alice.accountId, 'synthetic-rotated');
        assert.equal(await owner.selectGeneration(alice.accountId, alice.generation), undefined);
        assert.deepEqual(await queue.submit({ ...alice, generation: refreshed.generation }), { status: 'complete' });
        const original = await query('SELECT generation, repository, repository_id, content FROM public.c4_oauth_validation ORDER BY ordinal');
        assert.deepEqual(original.rows[0], {
          generation: alice.generation, repository: alice.repository, repository_id: String(alice.repositoryId), content: alice.content,
        });
        const expires = Date.now() + 60_000;
        const expiring = await owner.commit(819, 'synthetic-expiring', expires);
        const clock = t.mock.method(Date, 'now', () => expires);
        try { assert.equal(await owner.selectGeneration(819, expiring.generation), undefined); }
        finally { clock.mock.restore(); }
        assert.equal(await owner.disable(819, expiring.generation), false, 'expiry disabled only the exact generation');
        assert.equal(await queue.lookup(missing), 'missing');

        await t.test('current membership and exact generation gate intent; no reply cannot complete', async () => {
          const peer = await queue.next();
          assert.ok(peer && peer.accountId === bob.accountId);
          await query(`DELETE FROM public.c4_membership WHERE actor = 'github-${bob.accountId}'`);
          try {
            assert.equal(await queue.intent(peer.ordinal), undefined);
            assert.equal(await queue.lookup(bob), 'forbidden');
            assert.equal(await queue.status(bob.accountId, sessionId), 'forbidden');
          } finally { await query(`INSERT INTO public.c4_membership VALUES (1, 'github-${bob.accountId}')`); }
          const noReply = await queue.intent(peer.ordinal);
          assert.ok(noReply);
          assert.equal(await noReply.settle({ replyReceived: false, retirementConfirmed: true }), true);
          assert.deepEqual(await queue.lookup(bob), { status: 'failed' });
          const stale = { ...bob, requestId: randomUUID() };
          assert.deepEqual(await queue.submit(stale), accepted);
          assert.equal(await owner.disable(bob.accountId, bob.generation), true);
          assert.equal(await owner.selectGeneration(bob.accountId, bob.generation), undefined);
          const staleRow = await queue.next();
          assert.ok(staleRow);
          assert.equal(await queue.intent(staleRow.ordinal), undefined);
          assert.equal(await queue.reject(staleRow.ordinal), true);
        });

        await t.test('real lost COMMIT response denies acceptance and lookup until restart', async () => {
          await owner.close();
          const fault = await withWriterAckFault(open);
          owner = fault.value;
          queue = validation.createOAuthValidationStore(owner);
          const uncertain = { ...missing, generation: refreshed.generation };
          fault.arm();
          await assert.rejects(queue.submit(uncertain), unavailable);
          assert.ok(fault.dropped());
          await assert.rejects(queue.lookup(uncertain), unavailable);
          await assert.rejects(owner.selectGeneration(alice.accountId, refreshed.generation), unavailable);
          assert.equal((await query('SELECT count(*)::int AS n FROM public.c4_oauth_validation')).rows[0].n, 4);
          await db.restart();
          await owner.close();
          owner = await open();
          queue = validation.createOAuthValidationStore(owner);
          assert.deepEqual(await queue.lookup(uncertain), accepted);
          assert.equal(await queue.lookup({ ...uncertain, requestId: randomUUID() }), 'missing');
          const next = await queue.next();
          assert.ok(next);
          const uncertainRetirement = await queue.intent(next.ordinal);
          assert.ok(uncertainRetirement);
          assert.equal(await uncertainRetirement.settle({ replyReceived: true, retirementConfirmed: false }), true);
          await db.restart();
          await assert.rejects(queue.status(alice.accountId, sessionId), unavailable);
          await owner.close();
          owner = await open();
          queue = validation.createOAuthValidationStore(owner);
          assert.deepEqual(await queue.lookup(uncertain), { status: 'blocked' });
          assert.deepEqual(await queue.submit({ ...uncertain, requestId: randomUUID() }), accepted);
          assert.equal(await queue.next(), undefined, 'restart cannot release unconfirmed retirement');
          await assert.rejects(uncertainRetirement.settle({ replyReceived: true, retirementConfirmed: true }), unavailable);
        });
        const queueState = (await query('SELECT to_jsonb(v)::text AS row FROM public.c4_oauth_validation v')).rows;
        assert.ok(![...tokens, 'synthetic-rotated', ...bindings.map(binding => binding.secret)].some(secret =>
          JSON.stringify(queueState).includes(secret)), 'no credentials in queue rows');
      } finally { await owner.close(); }
      assert.deepEqual(await inspectWorkspace(db.settings), before);
      db.assertQuiet([...tokens, ...bindings.map(binding => binding.secret), 'synthetic-rotated', key.toString('hex')]);
    });
  } finally {
    await db.close();
    for (const args of [['ps', '-a', '--format', '{{.Names}}'], ['volume', 'ls', '--format', '{{.Name}}']]) {
      assert.ok(!execFileSync('docker', args, { encoding: 'utf8', timeout: 10_000 })
        .split(/\r?\n/).includes(db.settings.database), 'owned PostgreSQL resource removed');
    }
    await assertFree('127.0.0.1', 4435);
    await assertFree('0.0.0.0', 4434);
  }
});
