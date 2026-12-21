import assert from 'node:assert/strict';
import { fork, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { openOAuthGrantStore, readOAuthGrantKey } from '../src/conversation/oauth-grant-store.ts';
import { readDatabaseSettings } from '../src/conversation/private-input.ts';
import { oauthAccountActor, openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { createCopilotAccessRunner } from '../src/model/copilot-access.ts';
import { createOAuthValidationQueue } from '../src/server/oauth-validation-queue.ts';
import { createOAuthValidationSlot } from '../src/server/oauth-validation-slot.ts';
import { createOAuthValidationStore, fixedValidationContent } from '../src/server/oauth-validation-store.ts';
import { oauthMetadataOptions, oauthValidationRoutes } from '../src/server/start-oauth.ts';
import { arenaScratch, assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { withWriterAckFault } from './c4-postgres-ack.ts';

const repository = { repositoryId: 1506026676, repository: 'dunalduck0/archon-lite-arena-c4' };
const alice = { accountId: 51274745, ...repository };
const bob = { accountId: 371530974, ...repository };
const sessionId = 'abcdefghijklmnopqrstuvwx';
const binding = (author = alice) => ({
  ...author, sessionId, content: fixedValidationContent, generation: randomUUID(), requestId: randomUUID(),
});

const childMode = process.argv[2] === '--queue-crash';
if (!childMode) test('cutover submits both exact bindings and denies outsiders without touching storage', async () => {
  const submitted: Parameters<ReturnType<typeof createOAuthValidationQueue>['submit']>[0][] = [];
  const routes = oauthValidationRoutes({ async submit(row) { submitted.push(row); return { status: 'queued' }; } }, {
    async lookup() { return 'missing'; }, async status() { return []; },
  });
  const metadata = oauthMetadataOptions();
  for (const author of [alice, bob]) {
    const request = binding(author);
    const unsolicited = { ...request, repositoryId: 7, repository: 'wrong/target' };
    assert.deepEqual(await routes.submit(unsolicited), { status: 'queued' });
    assert.deepEqual(submitted.at(-1), request);
    assert.deepEqual(metadata.binding(author.accountId), repository);
  }
  assert.equal(await routes.submit({ ...binding(), accountId: 42 }), 'forbidden');
  assert.equal(metadata.binding(42), undefined);
  assert.equal(submitted.length, 2);
});

if (!childMode) test('cutover never dispatches old, partially matching, outsider or swapped-proof rows', async () => {
  const oldAlice = { repositoryId: 1504639944, repository: 'dunalduck0/archon-lite-arena' };
  const oldBob = { repositoryId: 1504658988, repository: 'dunalduck2/archon-lite-arena-bob' };
  const rows = [
    { ...binding(), ...oldAlice },
    { ...binding(bob), ...oldBob },
    { ...binding(), repositoryId: oldAlice.repositoryId },
    { ...binding(bob), repository: oldBob.repository },
    { ...binding(), accountId: 42 },
    binding(bob),
  ].map((row, i) => ({ ...row, ordinal: String(i + 1) }));
  const rejected: string[] = [];
  const disabled: [number, string][] = [];
  const proofs: string[] = [];
  const queue = createOAuthValidationQueue({
    store: {
      async next() { return rows[rejected.length]; },
      async reject(ordinal) { rejected.push(ordinal); return true; },
      async submit() { assert.fail('startup must not resubmit'); },
      async intent() { assert.fail('denied rows must not record a send intent'); },
    },
    grants: {
      async selectGeneration(id) { return { token: `synthetic_${id}` }; },
      async disable(id, generation) { disabled.push([id, generation]); return true; },
    },
    async account(token) {
      proofs.push(token);
      return { status: 'verified', id: alice.accountId, login: 'synthetic-alice' };
    },
    async isAllowed() { return true; },
    slot: { async runValidation() { assert.fail('denied rows must not reach the runner'); } },
  });
  try { await queue.start(); } finally { await queue.close(); }
  assert.deepEqual(rejected, rows.map(row => row.ordinal));
  assert.deepEqual(proofs, [`synthetic_${bob.accountId}`]);
  assert.deepEqual(disabled, [[bob.accountId, rows.at(-1)?.generation]]);
});

if (!childMode) test('startup and confirmed admission dispatch with no browser context', { timeout: 2_000 }, async () => {
  const first = { ...binding(), ordinal: '1' };
  const second = { ...binding(bob), ordinal: '2' };
  const rows = new Map([[first.ordinal, first]]);
  const order: string[] = [];
  const proofs: string[] = [];
  let busy = true;
  const admitted = Promise.withResolvers<void>();
  const queue = createOAuthValidationQueue({
    store: {
      async next() { return rows.values().next().value; },
      async submit(input) {
        assert.deepEqual(input, second);
        rows.set(second.ordinal, second);
        return { status: 'queued' };
      },
      async reject() { assert.fail('authorized work was rejected'); },
      async intent(ordinal) {
        assert.ok(rows.delete(ordinal));
        return { async settle(outcome) {
          assert.deepEqual(outcome, { replyReceived: true, retirementConfirmed: true });
          return true;
        } };
      },
    },
    grants: {
      async selectGeneration(id, generation) {
        const row = [first, second].find(row => row.accountId === id && row.generation === generation);
        return row && { token: `synthetic_${row.accountId}` };
      },
      async disable() { assert.fail('an authorized grant was disabled'); },
    },
    async account(token) {
      proofs.push(token);
      return { status: 'verified', id: Number(token.split('_')[1]), login: 'synthetic-user' };
    },
    async isAllowed() { return true; },
    slot: {
      async runValidation(attempt, finish) {
        if (busy) {
          busy = false;
          return { status: 'busy' };
        }
        assert.equal(await attempt.isCurrent(attempt.signal), true);
        assert.equal(await attempt.confirmSendIntent(attempt.signal), true);
        assert.equal(await attempt.isCurrent(attempt.signal), true);
        order.push(attempt.token);
        if (order.length === 2) admitted.resolve();
        const result = { status: 'completed', retirement: 'confirmed' } as const;
        assert.equal(await finish(result), true);
        return result;
      },
    },
  });
  try {
    await queue.start();
    assert.deepEqual(order, [`synthetic_${alice.accountId}`]);
    assert.deepEqual(await queue.submit(second), { status: 'queued' });
    await admitted.promise;
    assert.deepEqual(order, [`synthetic_${alice.accountId}`, `synthetic_${bob.accountId}`]);
    assert.deepEqual(proofs, order, 'waiting for the slot does not repeat provider calls');
  } finally { await queue.close(); }
});

  type Options = Parameters<typeof createOAuthValidationQueue>[0];
  type Runner = ReturnType<typeof createCopilotAccessRunner>;
  type Owner = Awaited<ReturnType<typeof openOAuthGrantStore>>;
  const token = (id: number) => `synthetic_${id}`;
  const login = 'fixture-author';
  const account: Options['account'] = async value => {
    const author = [alice, bob].find(author => token(author.accountId) === value);
    return author ? { status: 'verified', id: author.accountId, login } : { status: 'rejected' };
  };

  function controlledRunner(parent: string, controls: {
    send(): Promise<void>;
    start?(): Promise<void>;
    retire?(): Promise<void>;
    attemptMs?: number;
    source?: 'token' | 'oauth';
    missingReply?: boolean;
  }) {
    const authenticated = { host: 'https://github.com', login, isAuthenticated: true, authType: 'token' as const };
    return createCopilotAccessRunner(async () => ({
      parent, sdkVersion: '2.0.13-preview.3',
      async supervise(_control, _root, args) {
        return { path: '/synthetic/no-executable', args, retire: controls.retire ?? (async () => {}) };
      },
    }), options => ({
      async start() { await controls.start?.(); },
      async stop() { return []; },
      async getStatus() { return { version: '1.0.129', protocolVersion: 4 }; },
      async getAuthStatus() { return authenticated; },
      async createSession(session) {
        assert.deepEqual(options.github, { token: session.github?.token, useLoggedInUser: false });
        assert.ok([token(alice.accountId), token(bob.accountId)].some(value => value === session.github?.token));
        return {
          permissionModeResult: { success: true, mode: 'manual' },
          rpc: {
            gitHubAuth: { getStatus: async () => ({ ...authenticated, hasGitHubToken: true }) },
            account: { getActive: async () => ({
              ...authenticated, kind: 'gitHub', accountId: 'fixture', supportsInference: true,
              authSource: controls.source ?? 'token',
            }) },
            tools: { initializeAndValidate: async () => ({}), getCurrentMetadata: async () => ({ tools: [] }) },
            mcp: { list: async () => ({ servers: [] }), listConfigured: async () => ({ servers: [] }) },
            permissions: { getMode: async () => ({ mode: 'manual' }), getAllowAll: async () => ({
              active: false, autoApproval: false, storedAutoApproval: false,
              runtimeOverride: false, baseline: { tools: false, paths: false, urls: false },
            }) },
            metadata: {
              snapshot: async () => ({ workingDirectory: session.workingDirectory ?? '',
                sessionId: 'fixture', startTime: '', modifiedTime: '', alreadyInUse: false, isRemote: false,
                workspacePath: null, currentMode: 'interactive', sessionLimits: null }),
              getWorkingDirectoryContext: async ({ cwd }) => ({ cwd }),
            },
          },
          async sendAndWait({ prompt }) {
            await controls.send();
            assert.equal(prompt, 'Reply with the single word OK.');
            if (!controls.missingReply) return {
              id: 'reply', timestamp: '', parentId: null, type: 'assistant.message',
              data: { messageId: 'reply', content: 'private synthetic reply' },
            };
          },
        };
      },
    }), { attemptMs: controls.attemptMs ?? 8_000, retirementMs: 300 });
  }

  async function fixture(t: { after(clean: () => Promise<void>): void }) {
    await assertFree('0.0.0.0', 4434);
    const db = await disposablePostgres();
    t.after(async () => {
      await db.close();
      await assertFree('127.0.0.1', 4435);
      await assertFree('0.0.0.0', 4434);
    });
    const root = dirname(db.settingsFile);
    const key = randomBytes(32);
    const keyFile = join(root, 'key');
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    const env = { ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile };
    const run = spawnSync(process.execPath, ['src/server/oauth-provision.ts'], {
      timeout: 12_000, encoding: 'utf8', env,
    });
    assert.deepEqual([run.status, run.stdout, run.stderr], [0, 'Private OAuth provision confirmed.\n', '']);
    const query = (statement: string, values: unknown[] = []) => sql(db.settings, client => client.query(statement, values));
    const provisioned = (await query('SELECT id FROM public.c4_session')).rows[0]?.id;
    assert.ok(typeof provisioned === 'string');
    const open = () => openOAuthGrantStore(db.settings, key);
    const reads = await openOAuthWorkspaceReads(db.settings);
    const isAllowed: Options['isAllowed'] = async (id, session) => !!await reads.read(oauthAccountActor(id), session);
    const runtime = join(root, 'runtime');
    const slotRoot = join(root, 'shared');
    await mkdir(runtime, { mode: 0o700 });
    await mkdir(slotRoot, { mode: 0o700 });
    async function seed(owner: Owner, author = alice) {
      const grant = await owner.commit(author.accountId, token(author.accountId));
      const request = { ...binding(author), sessionId: provisioned, generation: grant.generation };
      assert.deepEqual(await createOAuthValidationStore(owner).submit(request), { status: 'queued' });
      await owner.invalidate(grant.secret);
      assert.equal(await owner.recover(grant.secret), undefined);
      return request;
    }
    function queue(owner: Owner, runner: Runner, overrides?: Partial<Options>) {
      const store = createOAuthValidationStore(owner);
      return createOAuthValidationQueue({
        store, grants: owner, account, isAllowed,
        slot: createOAuthValidationSlot(slotRoot, runner, store), ...overrides,
      });
    }
    const states = async () => (await query('SELECT state FROM public.c4_oauth_validation ORDER BY ordinal')).rows;
    return { db, env, query, open, seed, queue, states, runtime, slotRoot, isAllowed };
  }

  if (!childMode) test('on PostgreSQL, both original grants run after recovery loss and startup; reads do not dispatch', { timeout: 65_000 }, async t => {
    const f = await fixture(t);
    let owner = await f.open();
    try {
      const a = await f.seed(owner);
      const b = await f.seed(owner, bob);
      await owner.close();
      await f.db.restart();
      owner = await f.open();
      const calls: string[] = [];
      const runner = controlledRunner(f.runtime, { async send() {
        assert.equal((await f.states()).filter(row => row.state === 'send_intent').length, 1);
        calls.push('send');
      } });
      const tokens: string[] = [];
      const worker = f.queue(owner, attempt => { tokens.push(attempt.token); return runner(attempt); });
      try {
        const store = createOAuthValidationStore(owner);
        assert.deepEqual(await store.status(b.accountId, b.sessionId), [{ status: 'queued' }, { status: 'queued' }]);
        assert.equal(calls.length, 0);
        await worker.start();
        assert.deepEqual(tokens, [token(a.accountId), token(b.accountId)]);
        assert.deepEqual(calls, ['send', 'send']);
        assert.deepEqual(await store.status(b.accountId, b.sessionId), [{ status: 'complete' }, { status: 'complete' }]);
        await worker.start();
        assert.equal(calls.length, 2);
        f.db.assertQuiet([token(a.accountId), token(b.accountId), 'private synthetic reply']);
      } finally { await worker.close(); }
    } finally { await owner.close(); }
  });

  if (!childMode) test('dispatch refuses changed authority or source and distinguishes outage from exact rejection', { timeout: 80_000 }, async t => {
    const f = await fixture(t);
    const owner = await f.open();
    try {
      const store = createOAuthValidationStore(owner);
      async function check(request: Awaited<ReturnType<typeof f.seed>>, options?: Partial<Options>,
        source?: 'oauth') {
        let sends = 0;
        const worker = f.queue(owner, controlledRunner(f.runtime, { source, async send() { sends++; } }), options);
        try { await worker.start(); } finally { await worker.close(); }
        assert.equal(sends, 0);
        return store.lookup(request);
      }

      let request = await f.seed(owner);
      // Test the durable dispatch boundary, not the later HTTP input boundary.
      await f.query('UPDATE public.c4_oauth_validation SET repository_id = $1 WHERE request_id = $2',
        [1504658988, request.requestId]);
      assert.deepEqual(await check(request), { status: 'failed' });
      request = await f.seed(owner);
      await f.query('UPDATE public.c4_oauth_validation SET repository = $1 WHERE request_id = $2',
        ['dunalduck2/archon-lite-arena-bob', request.requestId]);
      assert.deepEqual(await check(request), { status: 'failed' });
      request = await f.seed(owner);
      assert.deepEqual(await check(request, { isAllowed: async () => false }), { status: 'failed' });
      request = await f.seed(owner, bob);
      const member = oauthAccountActor(request.accountId);
      await f.query('DELETE FROM public.c4_membership WHERE actor = $1', [member]);
      try {
        assert.equal(await check(request), 'forbidden');
        assert.equal((await f.states()).at(-1)?.state, 'failed');
      } finally {
        await f.query('INSERT INTO public.c4_membership (workspace_id, actor) VALUES (1, $1)', [member]);
      }
      request = await f.seed(owner);
      await owner.disable(request.accountId, request.generation);
      assert.deepEqual(await check(request), { status: 'failed' });
      request = await f.seed(owner);
      const replacement = await owner.commit(request.accountId, token(request.accountId));
      assert.deepEqual(await check(request), { status: 'failed' });
      assert.ok(await owner.selectGeneration(request.accountId, replacement.generation));

      const expiry = Date.now() + 60_000;
      const expiring = await owner.commit(alice.accountId, token(alice.accountId), expiry);
      request = { ...request, requestId: randomUUID(), generation: expiring.generation };
      assert.deepEqual(await store.submit(request), { status: 'queued' });
      const clock = Date.now;
      try {
        Date.now = () => expiry;
        assert.deepEqual(await check(request), { status: 'failed' });
      } finally { Date.now = clock; }

      request = await f.seed(owner);
      assert.deepEqual(await check(request, { account: async () => ({ status: 'unavailable' }) }), { status: 'queued' });
      assert.ok(await owner.selectGeneration(request.accountId, request.generation));
      assert.deepEqual(await check(request, { account: async () => ({
        status: 'verified', id: bob.accountId, login,
      }) }), { status: 'failed' });
      assert.equal(await owner.selectGeneration(request.accountId, request.generation), undefined);

      request = await f.seed(owner);
      const latest = Promise.withResolvers<string>();
      assert.deepEqual(await check(request, { account: async () => {
        latest.resolve((await owner.commit(alice.accountId, token(alice.accountId))).generation);
        return { status: 'rejected' };
      } }), { status: 'failed' });
      assert.ok(await owner.selectGeneration(request.accountId, await latest.promise));
      request = await f.seed(owner);
      assert.deepEqual(await check(request, undefined, 'oauth'), { status: 'failed' });

      request = await f.seed(owner);
      assert.deepEqual(await check(request, { store: {
        ...store,
        async intent(ordinal) {
          const intent = await store.intent(ordinal);
          assert.ok(intent);
          await owner.commit(alice.accountId, token(alice.accountId));
          return intent;
        },
      } }), { status: 'failed' }, 'rotation during the committed-intent gap prevents sending');
    } finally { await owner.close(); }
  });

  if (!childMode) test('shutdown drains the slot; missing reply or retirement never completes', { timeout: 65_000 }, async t => {
    const f = await fixture(t);
    let owner = await f.open();
    try {
      const request = await f.seed(owner);
      const sending = Promise.withResolvers<void>();
      const retire = Promise.withResolvers<void>();
      const slot = createOAuthValidationSlot(f.slotRoot, controlledRunner(f.runtime, {
        async send() { sending.resolve(); },
        missingReply: true,
        retire: () => retire.promise,
      }), createOAuthValidationStore(owner));
      const worker = f.queue(owner, controlledRunner(f.runtime, { async send() { assert.fail(); } }), { slot });
      const drain = worker.start();
      await sending.promise;
      assert.deepEqual(await slot.runProbe({
        token: token(alice.accountId), login, signal: new AbortController().signal, isCurrent: async () => true,
      }), { status: 'busy' });
      assert.deepEqual(await f.states(), [{ state: 'send_intent' }]);
      const closing = worker.close();
      retire.resolve();
      await Promise.all([closing, drain]);
      assert.deepEqual(await createOAuthValidationStore(owner).lookup(request), { status: 'failed' });

      await f.seed(owner);
      const follower = await f.seed(owner, bob);
      let sends = 0;
      const lateProof = Promise.withResolvers<void>();
      const unsafe = f.queue(owner, controlledRunner(f.runtime, {
        async send() { sends++; },
        retire: () => lateProof.promise,
      }));
      try { await unsafe.start(); } finally {
        lateProof.resolve(); // A retirement acknowledgment after the deadline is not safe proof.
        await unsafe.close();
      }
      assert.equal(sends, 1);
      const expected = [{ state: 'failed' }, { state: 'retirement_unconfirmed' }, { state: 'queued' }];
      assert.deepEqual(await f.states(), expected);
      await owner.close();
      await f.db.restart();
      owner = await f.open();
      const reopened = f.queue(owner, controlledRunner(f.runtime, { async send() { sends++; } }));
      try { await reopened.start(); } finally { await reopened.close(); }
      assert.equal(sends, 1);
      assert.deepEqual(await createOAuthValidationStore(owner).lookup(follower), { status: 'queued' });
      assert.deepEqual(await f.states(), expected);
      assert.ok((await stat(join(f.slotRoot, 'copilot-access-ownership'))).isDirectory());
    } finally { await owner.close(); }
  });

  const probe = { token: token(alice.accountId), login, signal: new AbortController().signal, isCurrent: async () => true };

  async function waitForLock(f: Awaited<ReturnType<typeof fixture>>, statement: string) {
    const deadline = AbortSignal.timeout(2_000);
    for (;;) {
      const { rowCount } = await f.query(`SELECT 1 FROM pg_stat_activity
        WHERE application_name = 'c4-transcript-writer' AND wait_event_type = 'Lock' AND query LIKE $1`, [statement]);
      if (rowCount === 1) return;
      await delay(20, undefined, { signal: deadline });
    }
  }

  if (!childMode) test('ownership precedes blocked clearance; unconfirmed and unreadable clearance never enter', {
    timeout: 65_000,
  }, async t => {
    const f = await fixture(t);
    const owner = await f.open();
    let entries = 0, starts = 0, sends = 0;
    const run = controlledRunner(f.runtime, { async start() { starts++; }, async send() { sends++; } });
    const runner: Runner = attempt => { entries++; return run(attempt); };
    const fence = join(f.slotRoot, 'copilot-access-ownership');
    try {
      const store = createOAuthValidationStore(owner);
      const slot = createOAuthValidationSlot(f.slotRoot, runner, store);
      const locked = Promise.withResolvers<void>();
      const unlock = Promise.withResolvers<void>();
      const lock = sql(f.db.settings, async connection => {
        await connection.query('BEGIN');
        await connection.query('LOCK TABLE public.c4_oauth_validation IN ACCESS EXCLUSIVE MODE');
        locked.resolve();
        await unlock.promise;
        await connection.query('COMMIT');
      });
      await Promise.race([locked.promise, lock]);
      const running = slot.runProbe(probe);
      try {
        await waitForLock(f, 'SELECT NOT EXISTS (%');
        assert.ok((await stat(fence)).isDirectory());
        assert.deepEqual({ entries, starts, sends }, { entries: 0, starts: 0, sends: 0 });
        const competitor = createOAuthValidationSlot(f.slotRoot, runner, store);
        assert.deepEqual(await competitor.runProbe(probe), { status: 'fenced' });
      } finally {
        unlock.resolve();
        await Promise.all([lock, running]);
      }
      assert.deepEqual(await running, { status: 'completed', retirement: 'confirmed' });
      assert.deepEqual({ entries, starts, sends }, { entries: 1, starts: 1, sends: 1 });
    } finally { await owner.close(); }
    const fault = await withWriterAckFault(f.open);
    try {
      const slot = createOAuthValidationSlot(f.slotRoot, runner, createOAuthValidationStore(fault.value));
      fault.arm();
      assert.deepEqual(await slot.runProbe(probe), { status: 'unavailable' });
      assert.equal(fault.dropped(), true);
      assert.deepEqual(await f.states(), []);
      assert.deepEqual(await readdir(f.slotRoot), []);
    } finally { await fault.value.close(); }
    const reopened = await f.open();
    try {
      await f.query('DROP INDEX public.c4_one_oauth_validation_fence');
      const slot = createOAuthValidationSlot(f.slotRoot, runner, createOAuthValidationStore(reopened));
      assert.deepEqual(await slot.runProbe(probe), { status: 'unavailable' });
      assert.deepEqual({ entries, starts, sends }, { entries: 1, starts: 1, sends: 1 });
      assert.deepEqual(await readdir(f.slotRoot), []);
    } finally { await reopened.close(); }
  });

  if (!childMode) test('timed-out runner keeps ownership through a real late intent and original settlement', {
    timeout: 65_000,
  }, async t => {
    const f = await fixture(t);
    const owner = await f.open();
    const request = await f.seed(owner);
    const locked = Promise.withResolvers<void>();
    const unlock = Promise.withResolvers<void>();
    const returned = Promise.withResolvers<void>();
    const settling = Promise.withResolvers<void>();
    const completeSettlement = Promise.withResolvers<void>();
    const lock = sql(f.db.settings, async connection => {
      await connection.query('BEGIN');
      await connection.query('SELECT ordinal FROM public.c4_oauth_validation FOR UPDATE');
      locked.resolve();
      await unlock.promise;
      await connection.query('COMMIT');
    });
    const store = createOAuthValidationStore(owner);
    let entries = 0, starts = 0, sends = 0, settlements = 0;
    const run = controlledRunner(f.runtime, { attemptMs: 1_000,
      async start() { starts++; }, async send() { sends++; } });
    const runner: Runner = async attempt => {
      entries++;
      const result = await run(attempt);
      returned.resolve();
      return result;
    };
    const slot = createOAuthValidationSlot(f.slotRoot, runner, store);
    const worker = f.queue(owner, runner, { slot, store: {
      ...store,
      async intent(ordinal) {
        const intent = await store.intent(ordinal);
        assert.ok(intent);
        return { async settle(outcome) {
          settlements++;
          assert.deepEqual(outcome, { replyReceived: false, retirementConfirmed: true });
          settling.resolve();
          await completeSettlement.promise;
          return intent.settle(outcome);
        } };
      },
    } });
    try {
      await Promise.race([locked.promise, lock]);
      const draining = worker.start();
      await waitForLock(f, "UPDATE public.c4_oauth_validation SET state = 'send_intent'%");
      await Promise.race([returned.promise, draining]);
      assert.deepEqual(await f.states(), [{ state: 'queued' }]);
      assert.deepEqual(await readdir(f.runtime), []);
      assert.deepEqual(await readdir(f.slotRoot), ['copilot-access-ownership']);
      assert.deepEqual(await slot.runProbe(probe), { status: 'busy' });
      assert.deepEqual({ entries, starts, sends, settlements }, { entries: 1, starts: 1, sends: 0, settlements: 0 });
      unlock.resolve();
      await Promise.all([lock, Promise.race([settling.promise, draining])]);
      assert.deepEqual(await f.states(), [{ state: 'send_intent' }]);
      assert.deepEqual(await readdir(f.slotRoot), ['copilot-access-ownership']);
      assert.deepEqual(await slot.runProbe(probe), { status: 'busy' });
      completeSettlement.resolve();
      await draining;
      assert.deepEqual(await store.lookup(request), { status: 'failed' });
      assert.deepEqual(await readdir(f.slotRoot), []);
      assert.deepEqual({ entries, starts, sends, settlements }, { entries: 1, starts: 1, sends: 0, settlements: 1 });
      assert.deepEqual(await slot.runProbe(probe), { status: 'completed', retirement: 'confirmed' });
      assert.deepEqual({ entries, starts, sends, settlements }, { entries: 2, starts: 2, sends: 1, settlements: 1 });
    } finally {
      unlock.resolve();
      completeSettlement.resolve();
      try { await Promise.all([lock, worker.close()]); } finally { await owner.close(); }
    }
  });

  if (!childMode) test('writer termination during retirement cannot settle or release ownership', {
    timeout: 65_000,
  }, async t => {
    const f = await fixture(t);
    const owner = await f.open();
    const retiring = Promise.withResolvers<void>();
    const retired = Promise.withResolvers<void>();
    let entries = 0, sends = 0;
    const run = controlledRunner(f.runtime, {
      async send() { sends++; },
      async retire() { retiring.resolve(); await retired.promise; },
    });
    const runner: Runner = attempt => { entries++; return run(attempt); };
    const worker = f.queue(owner, runner);
    try {
      await f.seed(owner);
      const draining = worker.start();
      await Promise.race([retiring.promise, draining]);
      assert.deepEqual(await f.states(), [{ state: 'send_intent' }]);
      assert.deepEqual((await f.query(`SELECT pg_terminate_backend(pid, 1000) AS terminated
        FROM pg_stat_activity WHERE datname = current_database() AND application_name = 'c4-transcript-writer'`)).rows,
      [{ terminated: true }]);
      retired.resolve();
      await draining;
      assert.deepEqual(await f.states(), [{ state: 'send_intent' }]);
      assert.deepEqual(await readdir(f.runtime), []);
      assert.deepEqual(await readdir(f.slotRoot), ['copilot-access-ownership']);
    } finally {
      retired.resolve();
      try { await worker.close(); } finally { await owner.close(); }
    }
    const reopened = await f.open();
    const newWorker = f.queue(reopened, runner);
    try {
      const slot = createOAuthValidationSlot(f.slotRoot, runner, createOAuthValidationStore(reopened));
      assert.deepEqual(await slot.runProbe(probe), { status: 'fenced' });
      await newWorker.start();
      assert.deepEqual({ entries, sends }, { entries: 1, sends: 1 });
    } finally {
      try { await newWorker.close(); } finally { await reopened.close(); }
    }
  });

  if (!childMode) for (const marker of ['send_intent', 'retirement_unconfirmed']) {
    test(`durable ${marker} alone stops both entries before the runner`, { timeout: 65_000 }, async t => {
      const f = await fixture(t);
      const owner = await f.open();
      try {
        await f.seed(owner);
        let entries = 0, starts = 0, sends = 0;
        const run = controlledRunner(f.runtime, { async start() { starts++; }, async send() { sends++; } });
        const runner: Runner = attempt => { entries++; return run(attempt); };
        const slot = createOAuthValidationSlot(f.slotRoot, runner, createOAuthValidationStore(owner));
        const worker = f.queue(owner, runner, { slot, async account(value, signal) {
          // A real next() already selected work before this competing marker appeared.
          assert.deepEqual(await readdir(f.slotRoot), []);
          assert.equal((await f.query('UPDATE public.c4_oauth_validation SET state = $1', [marker])).rowCount, 1);
          return account(value, signal);
        } });
        try { await worker.start(); } finally { await worker.close(); }
        assert.deepEqual(await readdir(f.slotRoot), []);
        assert.deepEqual(await slot.runProbe(probe), { status: 'fenced' });
        assert.deepEqual(await f.states(), [{ state: marker }]);
        assert.deepEqual({ entries, starts, sends }, { entries: 0, starts: 0, sends: 0 });
      } finally { await owner.close(); }
    });
  }

  const crashPoints = [
    { at: 'before-slot', state: 'queued', calls: 0, resumes: 2 },
    { at: 'before-intent', state: 'queued', calls: 0, resumes: 0 },
    { at: 'after-intent', state: 'send_intent', calls: 0, resumes: 0 },
    { at: 'after-intent-commit-lost', state: 'send_intent', calls: 0, resumes: 0 },
    { at: 'after-send', state: 'send_intent', calls: 1, resumes: 0 },
    { at: 'after-outcome-commit', state: 'complete', calls: 1, resumes: 0 },
  ];

  if (!childMode) for (const point of crashPoints) test(`SIGKILL ${point.at}: restart with same volume, never replay a possible send`, {
    timeout: 65_000,
  }, async t => {
    const f = await fixture(t);
    const seed = await f.open();
    try {
      await f.seed(seed);
      await f.seed(seed, bob);
    } finally { await seed.close(); }
    const child = fork(fileURLToPath(import.meta.url), ['--queue-crash', point.at], {
      env: f.env, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    const exited = once(child, 'exit');
    try {
      const [checkpoint] = await Promise.race([
        once(child, 'message', { signal: AbortSignal.timeout(12_000) }),
        exited.then(() => { throw new Error('Queue worker exited before crash checkpoint'); }),
      ]);
      assert.deepEqual(checkpoint, { at: point.at, calls: point.calls });
      assert.deepEqual(await f.states(), [{ state: point.state }, { state: 'queued' }]);
      if (point.at === 'after-outcome-commit') {
        assert.deepEqual(await readdir(f.slotRoot), ['copilot-access-ownership'],
          'settlement COMMIT acknowledgment was lost; ownership must remain');
      }
      assert.equal(child.kill('SIGKILL'), true);
      assert.deepEqual(await exited, [null, 'SIGKILL']);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
    await f.db.restart();
    const owner = await f.open();
    try {
      const newRuntime = join(dirname(f.runtime), 'fresh-runtime');
      await mkdir(newRuntime, { mode: 0o700 });
      const observed: string[] = [];
      let sends = 0;
      const runner = controlledRunner(newRuntime, { async send() { sends++; } });
      const observedRunner: Runner = attempt => { observed.push(attempt.token); return runner(attempt); };
      const slot = createOAuthValidationSlot(f.slotRoot, observedRunner, createOAuthValidationStore(owner));
      const worker = f.queue(owner, observedRunner, { slot });
      if (!point.resumes) assert.deepEqual(await slot.runProbe(probe), { status: 'fenced' });
      try { await worker.start(); } finally { await worker.close(); }
      assert.equal(sends, point.resumes);
      assert.deepEqual(observed, point.resumes === 2 ? [token(alice.accountId), token(bob.accountId)] : []);
      assert.deepEqual(await f.states(), point.resumes ?
        [{ state: 'complete' }, { state: 'complete' }] : [{ state: point.state }, { state: 'queued' }]);
    } finally { await owner.close(); }
  });

  if (childMode) {
    const at = process.argv[3];
    assert.ok(crashPoints.some(point => point.at === at) && process.send);
    const settings = await readDatabaseSettings();
    const key = await readOAuthGrantKey();
    const database = process.env.C4_DATABASE_FILE;
    assert.ok(database);
    const root = dirname(database);
    const reads = await openOAuthWorkspaceReads(settings);
    const fault = await withWriterAckFault(() => openOAuthGrantStore(settings, key));
    const owner = fault.value;
    const store = createOAuthValidationStore(owner);
    let calls = 0;
    async function checkpoint(point: string): Promise<void> {
      if (at !== point) return;
      process.send?.({ at, calls });
      // The test supervisor kills only this disposable worker at the checkpoint.
      await new Promise<void>(() => {});
    }
    const runner = controlledRunner(join(root, 'runtime'), {
      start: () => checkpoint('before-intent'),
      async send() { calls++; await checkpoint('after-send'); },
    });
    const worker = createOAuthValidationQueue({
      grants: owner,
      async account(value, signal) { await checkpoint('before-slot'); return account(value, signal); },
      async isAllowed(id, session) { return !!await reads.read(oauthAccountActor(id), session); },
      slot: createOAuthValidationSlot(join(root, 'shared'), runner, store),
      store: {
        ...store,
        async intent(ordinal) {
          if (at === 'after-intent-commit-lost') fault.arm();
          const intent = await store.intent(ordinal);
          assert.ok(intent);
          await checkpoint('after-intent');
          return { async settle(outcome) {
            if (at !== 'after-outcome-commit') return intent.settle(outcome);
            fault.arm();
            await assert.rejects(intent.settle(outcome), { message: 'Private OAuth storage unavailable' });
            assert.equal(fault.dropped(), true);
            await checkpoint('after-outcome-commit');
            return false;
          } };
        },
      },
    });
    // Keep the worker alive even after the fault closes its database connection.
    process.on('message', () => {});
    await worker.start();
    if (at === 'after-intent-commit-lost') {
      assert.equal(fault.dropped(), true);
      assert.deepEqual(await readdir(join(root, 'shared')), ['copilot-access-ownership']);
      await checkpoint(at);
    }
    await owner.close();
    process.disconnect?.();
    process.exitCode = 1;
  }
