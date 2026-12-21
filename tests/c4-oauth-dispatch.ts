import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { test } from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { createOAuthPendingDispatch } from '../src/server/oauth-pending-dispatch.ts';
import { createOAuthPendingRequests, requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { githubAccount } from '../src/server/oauth-provider.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore } from '../src/server/oauth-validation-store.ts';
import { oauthRepositoryBinding } from '../src/server/start-oauth.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';

const frozenIdentity = '126 files: 85261eadd303dd68a8ad1e77178e3805dd7b3e5cdb9b84772aeeddc6698ae912';
const alice = 51274745;

test('cutover refuses old pending work and dispatches shared-target work to its original authors', { timeout: 5_000 }, async () => {
  const bob = 371530974;
  const target = { repositoryId: 1506026676, repository: 'dunalduck0/archon-lite-arena-c4' };
  const old = [
    { accountId: alice, repositoryId: 1504639944, repository: 'dunalduck0/archon-lite-arena' },
    { accountId: bob, repositoryId: 1504658988, repository: 'dunalduck2/archon-lite-arena-bob' },
  ];
  const rows = [...old, ...[alice, bob].map(accountId => ({ accountId, ...target }))].map((row, i) => ({
    ...row, ordinal: String(i + 1), sessionId: 'session', generation: randomUUID(), content: `synthetic ${row.accountId}`,
  }));
  const settled = Promise.withResolvers<void>();
  const phases: [string, boolean, string][] = [];
  const proofs: string[] = [];
  const sent: string[] = [];
  const worker = createOAuthPendingDispatch({
    binding: oauthRepositoryBinding,
    store: {
      async pendingReady() { return phases.length < rows.length; },
      async claimPending() {
        const row = rows[phases.length];
        return {
          attemptId: row.generation, claim: row,
          async intent() { return true; },
          async settle(intent, phase) {
            phases.push([row.ordinal, intent, phase]);
            if (phases.length === rows.length) settled.resolve();
            return true;
          },
        };
      },
    },
    grants: { async selectGeneration(id, generation) {
      assert.equal(rows[phases.length].accountId, id);
      assert.equal(rows[phases.length].generation, generation);
      return { token: `synthetic_${id}` };
    } },
    slot: { async runPending(_signal, work, finish) {
      const result = await work();
      assert.equal(await finish(result), true);
      return result;
    } },
    async account(token) {
      proofs.push(token);
      const id = [alice, bob].find(id => token === `synthetic_${id}`);
      return id ? { status: 'verified', id, login: `synthetic-${id}` } : { status: 'rejected' };
    },
    async isAllowed() { return true; },
    async prepare() {
      return { ready: true, async send(content) { sent.push(content); return 'completed'; }, async retire() { return true; } };
    },
  });
  const work = worker.start();
  try { await Promise.race([settled.promise, work]); } finally { await worker.close(); }
  assert.deepEqual(phases, [['1', false, 'refused'], ['2', false, 'refused'], ['3', true, 'complete'], ['4', true, 'complete']]);
  assert.deepEqual(proofs, [alice, alice, bob, bob].map(id => `synthetic_${id}`));
  assert.deepEqual(sent, [alice, bob].map(id => `synthetic ${id}`));
});

test('stopped-app dispatch installation and acknowledgment-loss recovery', { timeout: 150_000 }, async t => {
  const baseline = process.env.C4_DISPATCH_BASELINE;
  assert.ok(baseline && isAbsolute(baseline));
  const frozen = await realpath(baseline);
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const checkout = await realpath(process.cwd());
  const sub = relative(arena, frozen);
  assert.ok(sub && !sub.startsWith('..') && frozen !== checkout);
  const identity = () => spawnSync(process.execPath, ['tests/c4-candidate-id.ts'], {
    cwd: frozen, encoding: 'utf8', timeout: 8_000,
  });

  async function checkAcknowledgmentLoss(loss: 'intent' | 'settlement') {
      const db = await disposablePostgres();
      const key = randomBytes(32);
      const parent = dirname(db.settingsFile);
      const keyFile = join(parent, 'oauth.key');
      const token = 'synthetic_dispatch_ack_loss';
      const prompt = 'Synthetic acknowledgment loss request';
      let grants: Awaited<ReturnType<typeof openOAuthGrantStore>> | undefined;
      try {
        await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
        for (const args of [[], ['--upgrade-pending'], ['--upgrade-controls'], ['--install-memory'],
          ['--upgrade-memory'], ['--install-artifacts'], ['--install-dispatch']]) {
          const result = spawnSync(process.execPath, ['src/server/oauth-provision.ts', ...args], {
            env: { PATH: process.env.PATH, HOME: process.env.HOME, C4_DATABASE_FILE: db.settingsFile,
              C4_OAUTH_KEY_FILE: keyFile }, encoding: 'utf8', timeout: 12_000,
          });
          assert.equal(result.status, 0, `disposable provision failed at ${args[0] ?? 'base installation'}`);
        }
        const { id } = await sql(db.settings, async client => (await client.query<{ id: string }>(
          'SELECT id FROM public.c4_session')).rows[0]);
        const open = () => openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
        grants = await open();
        const { generation, secret } = await grants.commit(alice, token);
        const authority = { accountId: alice, generation, secret, id, fresh: () => true };
        assert.equal(await grants.claimSession(secret, alice, generation, id, authority.fresh), true);
        const requestId = randomUUID();
        const pending = createOAuthPendingRequests(grants, oauthRepositoryBinding, true);
        const submit = (id: string) => pending(authority, { kind: 'submit', input: { requestId: id, content: prompt } });
        assert.equal((await submit(requestId))?.value, 'pending');
        assert.equal((await submit(randomUUID()))?.value, 'pending');
        const store = createOAuthValidationStore(grants);
        let runs = 0;
        let sends = 0;
        let lost = 0;
        const makeWorker = (active: NonNullable<typeof grants>, activeStore: typeof store, slot: ReturnType<typeof createOAuthValidationSlot>) =>
          createOAuthPendingDispatch({
            store: activeStore, grants: active, slot, binding: oauthRepositoryBinding,
            isAllowed: async () => true,
            account: githubAccount(async (url, init) => {
              assert.ok(String(url) === 'https://api.github.com/user' &&
                new Headers(init?.headers).get('authorization') === `Bearer ${token}`);
              return Response.json({ id: alice, login: 'synthetic-alice' });
            }),
            async prepare() {
              runs++;
              return {
                ready: true,
                async send() { sends++; return 'ambiguous'; },
                async retire() { return true; },
              };
            },
          });
        const slot = createOAuthValidationSlot(parent, async () => ({ status: 'denied' }), store);
        const worker = makeWorker(grants, {
          ...store,
          async claimPending() {
            const attempt = await store.claimPending();
            if (!attempt) return;
            return {
              ...attempt,
              async intent() {
                const confirmed = await attempt.intent();
                if (loss === 'intent' && confirmed) { lost++; throw new Error('injected acknowledgment loss'); }
                return confirmed;
              },
              async settle(intent, status) {
                const confirmed = await attempt.settle(intent, status);
                if (loss === 'settlement' && confirmed) { lost++; throw new Error('injected acknowledgment loss'); }
                return confirmed;
              },
            };
          },
        }, slot);
        const runUntilFenced = async (target: typeof worker) => {
          const signal = AbortSignal.timeout(5_000);
          const deadline = Promise.withResolvers<never>();
          const expired = () => deadline.reject(new Error('worker deadline'));
          signal.addEventListener('abort', expired, { once: true });
          try { await Promise.race([target.start(), deadline.promise]); }
          finally {
            signal.removeEventListener('abort', expired);
            await target.close();
          }
        };
        await runUntilFenced(worker);
        assert.deepEqual([runs, sends, lost], [1, loss === 'intent' ? 0 : 1, 1]);
        const phases = () => sql(db.settings, async client => (await client.query<{ phase: string }>(
          'SELECT phase FROM c4_oauth_dispatch.attempt ORDER BY ordinal')).rows.map(row => row.phase));
        const expected = [loss === 'intent' ? 'send_intent' : 'ambiguous', 'eligible'];
        assert.deepEqual(await phases(), expected);
        await grants.close();
        grants = undefined;
        await db.restart();

        grants = await open();
        const restarted = createOAuthValidationStore(grants);
        const reopenedSlot = createOAuthValidationSlot(parent, async () => {
          assert.fail('fixed lane must not pass the retained fence');
        }, restarted);
        const restartedWorker = makeWorker(grants, restarted, reopenedSlot);
        try {
          // A later eligible request makes this a real admission attempt, not an idle poll.
          assert.equal(await restarted.pendingReady(), true);
          assert.equal(await restarted.clearToStart(), loss === 'settlement');
          const signal = AbortSignal.timeout(3000);
          const probe = { token, login: 'synthetic-alice', signal, isCurrent: async () => true };
          assert.deepEqual(await reopenedSlot.runProbe(probe), { status: 'fenced' });
          assert.deepEqual(await reopenedSlot.runValidation({ ...probe, confirmSendIntent: async () => true },
            async () => true), { status: 'fenced' });
          await runUntilFenced(restartedWorker);
          assert.deepEqual([runs, sends], [1, loss === 'intent' ? 0 : 1]);
          assert.deepEqual(await phases(), expected);
          assert.ok((await lstat(join(parent, 'copilot-access-ownership'))).isDirectory());
          db.assertQuiet([token, prompt]);
        } finally { await restartedWorker.close(); }
      } finally {
        key.fill(0);
        try { await grants?.close(); } finally { await db.close(); }
      }
  }
  const checkFrozen = () => {
    const result = identity();
    assert.equal(result.status, 0);
    assert.equal(result.stdout.trim(), frozenIdentity);
  };
  checkFrozen();
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  const key = randomBytes(32);
  const keyFile = join(dirname(db.settingsFile), 'oauth.key');
  const provision = (cwd: string, ...args: string[]) => {
    const result = spawnSync(process.execPath, ['src/server/oauth-provision.ts', ...args], {
      cwd, env: { PATH: process.env.PATH, HOME: process.env.HOME, C4_DATABASE_FILE: db.settingsFile,
        C4_OAUTH_KEY_FILE: keyFile }, encoding: 'utf8', timeout: 12_000,
    });
    return { status: result.status, stdout: result.stdout.trim(), stderr: result.stderr.trim() };
  };
  try {
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    for (const args of [[], ['--upgrade-pending'], ['--upgrade-controls'], ['--install-memory'],
      ['--upgrade-memory'], ['--install-artifacts']]) {
      assert.equal(provision(frozen, ...args).status, 0, 'frozen installation succeeded');
    }
    const sessions = await sql(db.settings, async client => (await client.query<{ id: string }>(
      'SELECT id FROM public.c4_session')).rows);
    assert.equal(sessions.length, 1);
    const grants = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
    try {
      const { generation, secret } = await grants.commit(alice, 'synthetic_dispatch_grant');
      const authority = { accountId: alice, generation, secret, id: sessions[0].id, fresh: () => true };
      assert.equal(await grants.claimSession(secret, alice, generation, authority.id, authority.fresh), true);
      const pending = createOAuthPendingRequests(grants, oauthRepositoryBinding);
      const result = await pending(authority, {
        kind: 'submit', input: { requestId: randomUUID(), content: '  synthetic request 🐈\n' },
      });
      assert.equal(result?.value, 'pending');
    } finally { await grants.close(); }
    const rows = () => sql(db.settings, async client => (await client.query(
      'SELECT to_jsonb(t) FROM public.c4_oauth_pending t ORDER BY t.ordinal')).rows);
    const before = await rows();
    assert.equal(before.length, 1);
    assert.deepEqual(provision(checkout, '--install-dispatch'), {
      status: 0, stdout: 'Private OAuth pending dispatch installation confirmed.', stderr: '',
    });
    assert.deepEqual(await rows(), before);
    assert.equal(provision(checkout, '--install-dispatch').status, 1, 'installer must not adopt existing storage');
    assert.deepEqual(await rows(), before);

    const installed = await openOAuthGrantStore(db.settings, key, requireOAuthControlsSchema);
    try {
      const { generation, secret } = await installed.commit(alice, 'synthetic_dispatch_replacement');
      const authority = { accountId: alice, generation, secret, id: sessions[0].id, fresh: () => true };
      const add = async (enabled: boolean) => {
        const requestId = randomUUID();
        const pending = createOAuthPendingRequests(installed, oauthRepositoryBinding, enabled);
        const result = await pending(authority, {
          kind: 'submit', input: { requestId, content: '  synthetic request 🐈\n' },
        });
        assert.equal(result?.value, 'pending');
        return requestId;
      };
      await add(false);
      const eligible = await add(true);
      const attempts = await sql(db.settings, async client => (await client.query(
        `SELECT p.request_id, d.generation, d.phase FROM c4_oauth_dispatch.attempt d
        JOIN public.c4_oauth_pending p USING (ordinal)`)).rows);
      assert.equal(attempts.length, 1);
      assert.ok(attempts[0].request_id === eligible && attempts[0].generation === generation &&
        attempts[0].phase === 'eligible', 'eligibility belongs only to the new authority');
      const peer = 371530974;
      const bob = await installed.commit(peer, 'synthetic_dispatch_peer');
      assert.ok(await installed.claimSession(bob.secret, peer, bob.generation, authority.id, authority.fresh));
      const pending = createOAuthPendingRequests(installed, oauthRepositoryBinding, true);
      const stopped = await pending(authority, { kind: 'stop', requestId: eligible, version: '1' });
      assert.deepEqual(stopped?.value, { status: 'stopped', version: '2' });
      const store = createOAuthValidationStore(installed);
      assert.equal(await store.pendingReady(), false);
      assert.equal((await pending(authority, { kind: 'resume', requestId: eligible, version: '1' }))?.value, 'conflict');
      assert.deepEqual((await pending(authority, { kind: 'resume', requestId: eligible, version: '2' }))?.value,
        { status: 'pending', version: '3' });

      const slot = createOAuthValidationSlot(dirname(db.settingsFile), async () => ({ status: 'denied' }), store);
      const browserAttempt = { token: 'synthetic_dispatch_peer', login: 'synthetic-peer',
        signal: AbortSignal.timeout(10_000), isCurrent: async () => true };
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      const occupied = createOAuthValidationSlot(dirname(db.settingsFile), async () => {
        entered.resolve();
        await release.promise;
        return { status: 'denied' };
      }, store);
      const probe = occupied.runProbe(browserAttempt);
      try {
        await entered.promise;
        assert.deepEqual(await slot.runPending(browserAttempt.signal, async () => {
          assert.fail('pending execution must not pass fixed ownership');
        }, async () => true), { status: 'fenced' });
        assert.equal(await store.pendingReady(), true);
      } finally {
        release.resolve();
        assert.deepEqual(await probe, { status: 'denied' });
      }
      let proofs = 0;
      let sends = 0;
      const account = githubAccount(async (url, init) => {
        assert.ok(String(url) === 'https://api.github.com/user' &&
          new Headers(init?.headers).get('authorization') === 'Bearer synthetic_dispatch_replacement');
        proofs++;
        return Response.json({ id: alice, login: 'synthetic-alice' });
      });
      const settled = Promise.withResolvers<void>();
      const worker = createOAuthPendingDispatch({
        store: {
          ...store,
          async claimPending() {
            const attempt = await store.claimPending();
            if (attempt) return { ...attempt, async settle(intent, status) {
              const confirmed = await attempt.settle(intent, status);
              settled.resolve();
              return confirmed;
            } };
          },
        },
        grants: installed, slot, account, binding: oauthRepositoryBinding,
        async isAllowed(accountId, sessionId) {
          const result = await sql(db.settings, client => client.query(`SELECT FROM public.c4_session s
            JOIN public.c4_membership m USING (workspace_id) WHERE s.id = $1 AND m.actor = $2`,
          [sessionId, `github-${accountId}`]));
          return result.rowCount === 1;
        },
        // Worker/storage check only, separate from joined runner qualification.
        async prepare(attemptId, signal) {
          assert.match(attemptId, /^[0-9a-f]{32}$/);
          assert.equal(await store.clearToStart(), false);
          assert.deepEqual((await pending(authority, { kind: 'status', requestId: eligible }))?.value, { status: 'claimed' });
          assert.equal((await pending(authority, { kind: 'stop', requestId: eligible, version: '3' }))?.value, 'conflict');
          assert.deepEqual(await slot.runProbe({
            token: 'synthetic_dispatch_replacement', login: 'synthetic-alice', signal, isCurrent: async () => true,
          }), { status: 'busy' });
          return {
            ready: true,
            async send(prompt) {
              assert.equal(prompt, '  synthetic request 🐈\n');
              assert.deepEqual((await pending(authority, { kind: 'status', requestId: eligible }))?.value,
                { status: 'send_unconfirmed' });
              sends++;
              return 'ambiguous';
            },
            async retire() { return true; },
          };
        },
      });
      void worker.start();
      try {
        const signal = AbortSignal.timeout(5000);
        await Promise.race([settled.promise, new Promise<never>((_, reject) =>
          signal.addEventListener('abort', () => reject(new Error('worker settlement deadline')), { once: true }))]);
        assert.equal(proofs, 2);
        assert.equal(sends, 1);
        assert.deepEqual((await pending(authority, { kind: 'status', requestId: eligible }))?.value, { status: 'ambiguous' });
        const memberList = await pending({ ...authority, accountId: peer, ...bob }, { kind: 'list' });
        assert.ok(Array.isArray(memberList?.value));
        assert.ok(memberList.value.some(row => row.status === 'ambiguous' && row.requestId === undefined && row.version === undefined));
        assert.equal(await store.clearToStart(), true);
      } finally { await worker.close(); }
      assert.equal(await store.pendingReady(), false);
      assert.equal(await store.claimPending(), undefined);
      await sql(db.settings, client => client.query(`COMMENT ON SCHEMA c4_oauth_dispatch IS 'old installation'`));
      await assert.rejects(store.clearToStart(), { message: 'Private OAuth storage unavailable' });
    } finally { await installed.close(); }
  } finally {
    key.fill(0);
    await db.close();
    checkFrozen();
  }
  for (const loss of ['intent', 'settlement'] as const) {
    await t.test(`committed ${loss} acknowledgment loss keeps the shared fence across restart`, { timeout: 40_000 },
      () => checkAcknowledgmentLoss(loss));
  }
});
