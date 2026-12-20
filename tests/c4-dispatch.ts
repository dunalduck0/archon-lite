import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createWorkspaceConversation } from '../src/conversation/index.ts';
import { acquireWriter, type DatabaseSettings } from '../src/conversation/snapshot-store.ts';
import { installQueueSchema, openWorkspaceStore, workspaceState } from '../src/conversation/workspace-store.ts';
import { installNotes } from '../src/conversation/note-store.ts';
import { installArtifacts } from '../src/conversation/artifact-store.ts';
import { ModelCleanupFailed } from '../src/model/contract.ts';
import { createRestrictedProvider } from '../src/model/copilot.ts';
import { browserCookie, provisionBrowserIdentity } from '../src/server/identity-gate.ts';
import { offlineBrowserSecrets } from './c4-hosted-inputs.ts';
import { syntheticProvider } from './c4-hosted-model.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { withWriterAckFault } from './c4-postgres-ack.ts';
import { nativeId, seedReleased } from './c4-upgrade-v04.ts';

async function until<T>(check: () => Promise<T | undefined>, timeout = 3_000) {
  const limit = performance.now() + timeout;
  do {
    const value = await check();
    if (value !== undefined) return value;
    await delay(15);
  } while (performance.now() < limit);
  assert.fail('Expected committed dispatch checkpoint');
}

function checkpoint(event: Promise<void>) {
  return Promise.race([event, delay(3_000, undefined, { ref: false }).then(() => assert.fail('expected fixture event'))]);
}

type Workspace = ReturnType<typeof createWorkspaceConversation>;
type Store = Awaited<ReturnType<typeof openWorkspaceStore>>;
function fixture(name: string, run: (settings: DatabaseSettings, keep: (resource: Store | Workspace) => void) => Promise<void>) {
  test(name, { timeout: 30_000 }, async () => {
    const db = await disposablePostgres();
    let resource: Store | Workspace | undefined;
    try {
      await sql(db.settings, async client => {
        await seedReleased(client, false);
        await client.query("UPDATE public.c4_session SET claimant = 'alice' WHERE id = $1", [nativeId]);
      });
      const migration = await acquireWriter(db.settings);
      try {
        await migration.query('BEGIN');
        await workspaceState(migration, true);
        await installQueueSchema(migration, 'upgrade', randomUUID(), null);
        await installNotes(migration, 'upgrade', randomUUID());
        await installArtifacts(migration, 'upgrade', randomUUID());
        await migration.query('COMMIT');
      } finally {
        await migration.close();
      }
      await run(db.settings, current => { resource = current; });
      db.assertQuiet([db.settings.password, 'synthetic  e\u0301\nqueue', 'local synthetic content']);
    } finally {
      try { await resource?.close(); } finally { await db.close(); }
      await assertFree('127.0.0.1', 4435);
    }
  });
}

type Result = { state: string; send_intent: boolean; reply: string | null; failure: string | null };
async function result(settings: DatabaseSettings, id: string) {
  return sql(settings, async client => (await client.query<Result>(`SELECT a.state, a.send_intent, t.reply, t.failure
    FROM public.c4_attempt a JOIN public.c4_turn t USING (session_id, position) WHERE a.id = $1`, [id])).rows[0]);
}
const waitState = (settings: DatabaseSettings, id: string, state: string) => until(async () => {
  const row = await result(settings, id);
  return row?.state === state ? row : undefined;
});
async function runId(admission: ReturnType<Workspace['submit']> | ReturnType<Workspace['resume']>) {
  const row = await admission;
  assert.equal(typeof row, 'object');
  if (typeof row === 'object') return row.runId;
  assert.fail('expected committed admission');
}
async function create(workspace: Workspace, actor = 'alice') {
  const session = await workspace.create(actor);
  assert.ok(session);
  return session.id;
}

fixture('startup and commit wake: stored author after claim/logout, FIFO, no fallback, reusable and fresh contexts', async (settings, keep) => {
  const store = await openWorkspaceStore(settings);
  keep(store);
  const held = Promise.withResolvers<string>();
  const sending = Promise.withResolvers<void>();
  const alice = syntheticProvider('alice', async (input, previous) => {
    if (input.startsWith('synthetic')) {
      sending.resolve();
      return held.promise;
    }
    return previous === undefined ? 'fresh alice' : 'contextual alice';
  });
  const bob = syntheticProvider('bob');
  const bindings = new Map([['alice', alice.provider], ['bob', bob.provider]]);
  await store.claim('alice', nativeId);
  const input = 'synthetic  e\u0301\nqueue';
  const initial = await runId(store.queue.submit('alice', nativeId, randomUUID(), ` ${input} `, true));
  const identity = provisionBrowserIdentity(offlineBrowserSecrets);
  const signedIn = identity.signIn(offlineBrowserSecrets.alice);
  if (signedIn.status !== 'ok') assert.fail('synthetic identity not established');
  const cookie = [browserCookie(signedIn.token).split(';')[0]];
  assert.equal(identity.actor(cookie), 'alice');
  identity.signOut(cookie);
  assert.equal(identity.actor(cookie), undefined);
  await store.claim('bob', nativeId);
  const workspace = createWorkspaceConversation(store, bindings);
  keep(workspace);
  try {
    await checkpoint(sending.promise);
    const second = await runId(workspace.submit('bob', nativeId, randomUUID(), 'local synthetic content'));
    const other = await create(workspace, 'bob');
    const third = await runId(workspace.submit('bob', other, randomUUID(), 'no fallback'));
    assert.equal((await result(settings, second)).state, 'queued');
    assert.equal((await result(settings, third)).state, 'queued');
    assert.equal(bob.events.length, 0);
    held.resolve('complete alice');
    assert.deepEqual(await waitState(settings, initial, 'complete'),
      { state: 'complete', send_intent: true, reply: 'complete alice', failure: null });
    assert.deepEqual(alice.events.filter(event => event.action === 'send').map(event => event.prompt), [input]);
    await waitState(settings, third, 'complete');
    assert.equal(alice.events.at(-1)?.action, 'retire');
    assert.deepEqual(bob.events.filter(event => event.action === 'send').map(event => event.prompt),
      ['local synthetic content', 'no fallback']);
    const follow = await runId(workspace.submit('bob', nativeId, randomUUID(), 'follow'));
    assert.equal((await waitState(settings, follow, 'complete')).reply, 'bob remembered local synthetic content');

    // Stop a queued attempt before it starts, then Resume into a fresh context
    // even when the same session and author have a reusable warm context.
    const gate = await create(workspace);
    const slow = Promise.withResolvers<string>();
    const entered = Promise.withResolvers<void>();
    const controlled = syntheticProvider('alice', async () => { entered.resolve(); return slow.promise; });
    bindings.set('alice', controlled.provider);
    const blocker = await runId(workspace.submit('alice', gate, randomUUID(), 'hold queue'));
    try {
      await checkpoint(entered.promise);
      const prior = await runId(workspace.submit('bob', nativeId, randomUUID(), 'fresh stored input'));
      const stopped = await workspace.stop('bob', nativeId, prior);
      assert.equal(typeof stopped === 'object' && stopped.state, 'stopped');
      const successor = await runId(workspace.resume('bob', nativeId, prior, true));
      const lost = await runId(workspace.submit('alice', gate, randomUUID(), 'missing binding'));
      bindings.delete('alice');
      slow.resolve('release queue');
      await waitState(settings, blocker, 'complete');
      assert.equal((await waitState(settings, successor, 'complete')).reply, 'bob accepted');
      assert.equal(bob.events.at(-1)?.prompt, 'fresh stored input');
      assert.deepEqual(await waitState(settings, lost, 'failed'),
        { state: 'failed', send_intent: false, reply: null, failure: 'model_unavailable' });
      assert.deepEqual(controlled.events.map(event => event.action), ['open', 'send', 'retire']);
    } finally { slow.resolve('finished'); }

    for (let i = 0; i < 2; i++) {
      const id = await create(workspace, 'bob');
      await waitState(settings, await runId(workspace.submit('bob', id, randomUUID(), `synthetic independent ${i}`)), 'complete');
    }
    assert.equal(bob.events.find(event => event.action === 'retire' && event.context === 2), undefined);
    const fifth = await create(workspace, 'bob');
    await waitState(settings, await runId(workspace.submit('bob', fifth, randomUUID(), 'eviction')), 'complete');
    assert.deepEqual(bob.events.slice(-3).map(event => [event.action, event.context]), [['retire', 2], ['open', 6], ['send', 6]]);
  } finally { held.resolve('finished'); }
});

fixture('reopen without execution proof cannot start even with no active fence', async (settings, keep) => {
  const store = await openWorkspaceStore(settings);
  keep(store);
  const queued = await runId(store.queue.submit('alice', nativeId, randomUUID(), 'retained input', true));
  await store.close();
  const next = await openWorkspaceStore(settings);
  keep(next);
  const model = syntheticProvider('alice');
  const workspace = createWorkspaceConversation(next, new Map([['alice', model.provider]]));
  keep(workspace);
  assert.equal(await next.queue.recoveryState(), undefined);
  assert.equal((await workspace.read('bob', nativeId))?.queue.blocked, true);
  assert.equal(await workspace.submit('alice', nativeId, randomUUID(), 'new input'), 'execution_blocked');
  assert.equal((await result(settings, queued)).state, 'queued');
  assert.deepEqual(model.events, []);
});

fixture('stop while opening retains the slot; five-second failure persists through a late callback', async (settings, keep) => {
  const store = await openWorkspaceStore(settings);
  keep(store);
  const entered = Promise.withResolvers<void>();
  const finishOpen = Promise.withResolvers<void>();
  const finishRetire = Promise.withResolvers<void>();
  let lateSends = 0;
  let retired = false;
  const alice = createRestrictedProvider(async () => {
    entered.resolve();
    await finishOpen.promise;
    return {
      session: { async sendAndWait() { lateSends++; return { data: { content: 'late' } }; } },
      async retire() { await finishRetire.promise; retired = true; },
    };
  });
  const bob = syntheticProvider('bob');
  const workspace = createWorkspaceConversation(store, new Map([['alice', alice], ['bob', bob.provider]]));
  keep(store);
  try {
    const id = await runId(workspace.submit('alice', nativeId, randomUUID(), 'opening'));
    await checkpoint(entered.promise);
    await workspace.claim('bob', nativeId);
    assert.equal(await workspace.stop('bob', nativeId, id), 'not_found');
    const waiting = await runId(workspace.submit('bob', nativeId, randomUUID(), 'waiting'));
    const start = performance.now();
    assert.deepEqual(await workspace.stop('alice', nativeId, id),
      { runId: id, state: 'stopping', predecessorId: null, unknownSend: false });
    assert.deepEqual(await result(settings, id), { state: 'stopping', send_intent: false, reply: null, failure: null });
    finishOpen.resolve();
    await until(async () => (await workspace.list('alice'))?.some(session => session.queue.blocked) || undefined, 6_000);
    assert.ok(performance.now() - start >= 4_900);
    finishRetire.resolve();
    await until(async () => retired || undefined);
    assert.equal(lateSends, 0);
    assert.equal((await result(settings, waiting)).state, 'queued');
    assert.deepEqual(bob.events, []);
    assert.equal(await workspace.submit('bob', nativeId, randomUUID(), 'blocked'), 'execution_blocked');
    assert.equal((await sql(settings, client => client.query('SELECT blocked FROM public.c4_execution'))).rows[0].blocked, true);
  } finally {
    finishOpen.resolve();
    finishRetire.resolve();
    await assert.rejects(workspace.close(), ModelCleanupFailed);
  }
});

fixture('Stop waits for committed intent and synchronous send initiation, then holds through retirement', async (settings, keep) => {
  const store = await openWorkspaceStore(settings);
  keep(store);
  const entered = Promise.withResolvers<void>();
  const ready = Promise.withResolvers<void>();
  const retired = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<string>();
  const events: string[] = [];
  const alice = createRestrictedProvider(async () => {
    entered.resolve();
    await ready.promise;
    return {
      session: {
        async sendAndWait() {
          events.push('send');
          return { data: { content: await reply.promise } };
        },
      },
      async retire() { await retired.promise; events.push('retired'); },
    };
  });
  const bob = syntheticProvider('bob');
  const workspace = createWorkspaceConversation(store, new Map([['alice', alice], ['bob', bob.provider]]));
  keep(workspace);
  try {
    const active = await runId(workspace.submit('alice', nativeId, randomUUID(), 'intent first'));
    await checkpoint(entered.promise);
    const queued = await runId(workspace.submit('bob', await create(workspace, 'bob'), randomUUID(), 'after retirement'));
    const stopped = await sql(settings, async lock => {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE public.c4_attempt IN ACCESS EXCLUSIVE MODE');
      try {
        ready.resolve();
        await until(() => sql(settings, async reader => (await reader.query(`SELECT 1 FROM pg_stat_activity
          WHERE application_name = 'c4-transcript-writer' AND wait_event_type = 'Lock'
          AND query LIKE '%sendIntent%'`)).rowCount === 1 || undefined));
        assert.equal(events.length, 0, 'no send without intent acknowledgement');
        const stop = workspace.stop('alice', nativeId, active);
        await lock.query('COMMIT');
        return await stop;
      } finally {
        await lock.query('ROLLBACK');
      }
    });
    assert.equal(typeof stopped === 'object' && stopped.unknownSend, true);
    assert.deepEqual(events, ['send']);
    assert.equal((await result(settings, active)).state, 'stopping');
    assert.equal((await result(settings, queued)).state, 'queued');
    assert.equal(bob.events.length, 0);
    retired.resolve();
    await waitState(settings, active, 'stopped');
    await waitState(settings, queued, 'complete');
    reply.resolve('late result');
    assert.equal((await result(settings, active)).reply, null);
    assert.deepEqual(events, ['send', 'retired']);
  } finally {
    ready.resolve();
    retired.resolve();
    reply.resolve('finished');
  }
});

fixture('timeout and model failure after intent stay unknown; post-send Stop fences late completion', async (settings, keep) => {
  const store = await openWorkspaceStore(settings);
  keep(store);
  let expire: (() => void) | undefined;
  const timeoutReply = Promise.withResolvers<string>();
  const stopReply = Promise.withResolvers<string>();
  const alice = syntheticProvider('alice', async input => {
    if (input === 'timeout') return timeoutReply.promise;
    if (input === 'stop') return stopReply.promise;
    if (input === 'fail') throw new Error('local synthetic content');
    return 'settled';
  });
  const workspace = createWorkspaceConversation(store, new Map([['alice', alice.provider]]), action => {
    expire = action;
    return () => { expire = undefined; };
  });
  keep(workspace);
  try {
    const timed = await runId(workspace.submit('alice', nativeId, randomUUID(), 'timeout'));
    await until(async () => alice.events.some(event => event.prompt === 'timeout') || undefined);
    assert.ok(expire);
    expire();
    assert.deepEqual(await waitState(settings, timed, 'interrupted'),
      { state: 'interrupted', send_intent: true, reply: null, failure: 'timeout' });
    timeoutReply.resolve('late timed reply');
    const failed = await runId(workspace.submit('alice', nativeId, randomUUID(), 'fail'));
    assert.deepEqual(await waitState(settings, failed, 'interrupted'),
      { state: 'interrupted', send_intent: true, reply: null, failure: 'model_failure' });
    const stopped = await runId(workspace.submit('alice', nativeId, randomUUID(), 'stop'));
    await until(async () => alice.events.some(event => event.prompt === 'stop') || undefined);
    const stop = await workspace.stop('alice', nativeId, stopped);
    assert.equal(typeof stop === 'object' && stop.unknownSend, true);
    await waitState(settings, stopped, 'stopped');
    stopReply.resolve('late stopped reply');
    const won = await runId(workspace.submit('alice', nativeId, randomUUID(), 'wins'));
    await waitState(settings, won, 'complete');
    assert.equal(await workspace.stop('alice', nativeId, won), 'not_stoppable');
    assert.equal((await result(settings, stopped)).reply, null);
    const snapshot = await workspace.read('alice', nativeId);
    assert.deepEqual(snapshot?.turns.slice(-4).map(turn => turn.run?.unknownSend), [true, true, true, false]);
  } finally {
    timeoutReply.resolve('finished');
    stopReply.resolve('finished');
  }
});

for (const point of ['admission', 'intent', 'settlement', 'idle writer', 'active writer'] as const) {
  fixture(`writer loss at ${point} drains and cannot silently reacquire`, async (settings, keep) => {
    const fault = await withWriterAckFault(() => openWorkspaceStore(settings));
    keep(fault.value);
    const reply = Promise.withResolvers<string>();
    const entered = Promise.withResolvers<void>();
    const model = syntheticProvider('alice', async () => { entered.resolve(); return reply.promise; });
    const base = model.provider;
    const guarded = point === 'intent' ? {
      ...base,
      beginOpen(signal: AbortSignal) {
        // Opening is called only after takeNext commits and before recordIntent.
        fault.arm();
        return base.beginOpen(signal);
      },
    } : base;
    const workspace = createWorkspaceConversation(fault.value, new Map([['alice', guarded]]));
    keep(workspace);
    const lost = Promise.withResolvers<void>();
    workspace.onLoss(lost.resolve);
    const terminate = () => sql(settings, client => client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
      WHERE application_name = 'c4-transcript-writer' AND datname = current_database()`));
    try {
      const first = await runId(workspace.submit('alice', nativeId, randomUUID(), 'guarded input'));
      if (point !== 'intent') await checkpoint(entered.promise);
      let admissionKey: string | undefined;
      if (point === 'admission') {
        admissionKey = randomUUID();
        fault.arm();
        await assert.rejects(workspace.submit('alice', nativeId, admissionKey, 'Unacknowledged'),
          { message: 'Private workspace storage unavailable' });
      } else if (point === 'settlement') {
        fault.arm();
        reply.resolve('unacknowledged reply');
      } else if (point === 'idle writer') {
        reply.resolve('confirmed reply');
        await waitState(settings, first, 'complete');
        await terminate();
      } else if (point === 'active writer') {
        await terminate();
      }
      await checkpoint(lost.promise);
      await assert.rejects(workspace.read('alice', nativeId), { message: 'Private workspace storage unavailable' });
      await assert.rejects(workspace.list('bob'), { message: 'Private workspace storage unavailable' });
      reply.resolve('late reply');
      await workspace.close();
      const row = await result(settings, first);
      assert.equal(row.send_intent, true);
      assert.deepEqual(model.events.map(event => event.action),
        point === 'intent' ? ['open', 'retire'] : ['open', 'send', 'retire']);
      assert.equal(fault.dropped(), !point.endsWith('writer'));
      if (point === 'settlement') assert.equal(row.reply, 'unacknowledged reply');
      else if (point === 'idle writer') assert.equal(row.reply, 'confirmed reply');
      else assert.equal(row.reply, null);
      if (admissionKey) {
        assert.equal((await sql(settings, client => client.query('SELECT state FROM public.c4_attempt WHERE request_id = $1',
          [admissionKey]))).rows[0].state, 'queued');
      }
      await assert.rejects(workspace.list('alice'), { message: 'Private workspace storage unavailable' });
    } finally { reply.resolve('finished'); }
  });
}
