import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { acquireWriter } from '../src/conversation/snapshot-store.ts';
import { installNotes } from '../src/conversation/note-store.ts';
import { installArtifacts } from '../src/conversation/artifact-store.ts';
import { installQueueSchema, openWorkspaceStore, workspaceState } from '../src/conversation/workspace-store.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { fixtureText, nativeId, seedReleased } from './c4-upgrade-v04.ts';

const text = 'synthetic  e\u0301\nqueue';

test('durable keyed queue on actual PostgreSQL', { timeout: 90_000 }, async t => {
  const db = await disposablePostgres();
  let store: Awaited<ReturnType<typeof openWorkspaceStore>> | undefined;
  const cancel = new AbortController();
  const abort = () => cancel.abort();
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    await sql(db.settings, client => seedReleased(client, false));
    const migration = await acquireWriter(db.settings);
    const migrationToken = randomUUID();
    try {
      await migration.query('BEGIN');
      await workspaceState(migration, true);
      await installQueueSchema(migration, 'upgrade', migrationToken, null);
      await installNotes(migration, 'upgrade', migrationToken);
      await installArtifacts(migration, 'upgrade', migrationToken);
      await migration.query('COMMIT');
    } finally {
      await migration.close();
    }
    store = await openWorkspaceStore(db.settings);
    const workspace = store;
    assert.equal(typeof workspace.queue?.submit, 'function', 'workspace accepts durable keyed submissions');
    const q = workspace.queue;
    await assert.rejects(() => openWorkspaceStore(db.settings), { message: 'Private workspace storage unavailable' });
    const create = async (actor = 'alice') => {
      const session = await workspace.create(actor);
      assert.ok(session);
      return session.id;
    };
    const submit = async (id: string, options: { actor?: string; requestId?: string; prompt?: string } = {}) => {
      cancel.signal.throwIfAborted();
      const result = await q.submit(options.actor ?? 'alice', id, options.requestId ?? randomUUID(),
        options.prompt ?? text, true);
      assert.ok(typeof result !== 'string', 'expected committed admission');
      return result;
    };
    const take = async (id: string) => {
      const right = await q.takeNext();
      assert.ok(right, 'expected an execution right');
      assert.equal(right.runId, id);
      return right;
    };
    const counts = () => sql(db.settings, async client => (await client.query(`SELECT
      (SELECT count(*) FROM public.c4_turn) AS turns, (SELECT count(*) FROM public.c4_attempt) AS attempts`)).rows[0]);

    await t.test('races claims and scoped submissions; exact retries precede claim, binding and capacity', async () => {
      assert.equal((await workspace.read('bob', nativeId))?.turns[2]?.failure, 'interrupted');
      assert.equal(await q.resume('bob', nativeId, '3', true, true), 'not_found');
      assert.equal(await q.takeNext(), undefined);
      const a = await create();
      const b = await create();
      const key = 'abcdef01-2345-4678-9abc-def012345678';
      for (const invalid of ['bad-id', key.toUpperCase(), key + '\n', key.replace('-4678-', '-5678-')]) {
        assert.equal(await q.submit('alice', a, invalid, text, true), 'invalid_input');
      }
      for (const invalid of [' \t', 'x\0', '\ud800']) {
        assert.equal(await q.submit('alice', a, key, invalid, true), 'invalid_input');
      }
      assert.equal(await q.submit('alice', a, key, text, false), 'model_unavailable');
      const [one, retry, conflict, claim] = await Promise.all([
        submit(a, { requestId: key, prompt: ` \t${text}\n` }),
        submit(a, { requestId: key }),
        q.submit('alice', a, key, text.normalize(), true),
        workspace.claim('bob', a),
      ]);
      assert.equal(retry.runId, one.runId);
      assert.equal(conflict, 'request_conflict');
      assert.equal(claim?.claimant, 'bob');
      assert.equal(await q.submit('mallory', a, key, text, true), 'forbidden');
      assert.equal(await q.submit('alice', a, randomUUID(), text, true), 'wrong_claimant');
      const bob = await submit(a, { actor: 'bob', requestId: key });
      const other = await submit(b, { requestId: key });
      assert.equal((await workspace.read('alice', a))?.turns.length, 2);
      const running = await take(one.runId);
      assert.equal(running.author, 'alice');
      assert.ok(running.prompt === text, 'exact normalized input retained');
      assert.equal(await q.takeNext(), undefined);
      const waiting = [bob, ...await Promise.all(Array.from({ length: 7 }, () => submit(a, { actor: 'bob' })))];
      const before = await counts();
      assert.equal(await q.submit('bob', a, randomUUID(), text, true), 'queue_full');
      assert.deepEqual(await counts(), before);
      assert.deepEqual((await workspace.list('alice'))?.find(s => s.id === a)?.queue,
        { waiting: 8, active: 'running', blocked: false });
      const existing = await q.submit('alice', a, key, text, false);
      assert.ok(typeof existing !== 'string' && existing.runId === one.runId && existing.state === 'running');
      assert.equal(await q.settle(running, { reply: 'synthetic reply' }), false, 'reply requires committed intent');
      assert.equal(await q.recordIntent({ ...running, fence: migrationToken }), false);
      assert.equal(await q.recordIntent({ ...running, runId: other.runId }), false);
      assert.equal(await q.recordIntent(running), true);
      assert.equal(await q.recordIntent(running), false, 'intent cannot authorize a second send');
      assert.equal(await q.settle(running, { reply: 'synthetic reply' }), true);
      const detail = await workspace.read('bob', a);
      const saved = detail?.turns[0];
      assert.deepEqual(saved?.run, { runId: one.runId, predecessorId: null, state: 'complete', unknownSend: false });
      assert.ok(saved?.reply === 'synthetic reply' && !JSON.stringify(detail).includes(running.fence),
        'detail exposes the committed reply but never the execution fence');
      assert.equal(await workspace.read('mallory', a), undefined);
      assert.equal(await q.stop('alice', a, one.runId), 'not_stoppable');
      for (const run of [bob, other, ...waiting.slice(1)]) {
        const right = await take(run.runId);
        assert.equal(await q.settle(right, { failure: 'model_unavailable', contextLost: false }), true);
      }
    });

    await t.test('global capacity, selection/Stop, settlement/Stop and one tail successor', async () => {
      const a = await create();
      const b = await create();
      const source = await submit(a);
      const [right, stopping] = await Promise.all([q.takeNext(), q.stop('alice', a, source.runId)]);
      assert.ok(right && right.runId === source.runId);
      assert.ok(typeof stopping !== 'string' && stopping.state === 'stopping');
      assert.equal(await q.stop('bob', a, source.runId), 'not_found');
      assert.equal(await q.recordIntent(right), false);
      assert.equal(await q.settle(right, { failure: 'timeout', contextLost: true }), false);
      assert.equal(await q.takeNext(), undefined);
      assert.equal(await q.finishStop({ ...right, fence: randomUUID() }), false);
      assert.equal(await q.finishStop(right), true);
      const queued = await submit(a);
      const [stopped, idle] = await Promise.all([q.stop('alice', a, queued.runId), q.takeNext()]);
      assert.ok(typeof stopped !== 'string' && stopped.state === 'stopped' && !stopped.unknownSend);
      assert.equal(idle, undefined);
      const first = await submit(b);
      await workspace.claim('bob', a);
      assert.equal(await q.resume('bob', a, source.runId, true, true), 'not_found');
      assert.equal(await q.resume('alice', b, source.runId, true, true), 'not_found');
      assert.equal(await q.resume('alice', a, source.runId, false, true), 'invalid_input');
      assert.equal(await q.resume('alice', a, source.runId, true, false), 'model_unavailable');
      const [successor, retry] = await Promise.all([
        q.resume('alice', a, source.runId, true, true), q.resume('alice', a, source.runId, true, false),
      ]);
      assert.ok(typeof successor !== 'string' && typeof retry !== 'string');
      assert.equal(successor.predecessorId, source.runId);
      assert.equal(successor.runId, retry.runId);
      const live = await take(first.runId);
      assert.equal(await q.recordIntent(live), true);
      const [stop, settlement] = await Promise.all([
        q.stop('alice', b, first.runId), q.settle(live, { reply: 'stale reply' }),
      ]);
      assert.ok(typeof stop !== 'string' && stop.state === 'stopping' && stop.unknownSend);
      assert.equal(settlement, false);
      assert.equal(await q.finishStop(live), true);
      const fresh = await take(successor.runId);
      assert.equal(fresh.predecessorId, source.runId);
      assert.equal(await q.finishStop(live), false, 'stale retirement cannot release the successor');
      assert.equal(await q.takeNext(), undefined);
      assert.equal(await q.recordIntent(fresh), true);
      assert.equal(await q.settle(fresh, { failure: 'timeout', contextLost: true }), true);
      assert.ok((await workspace.read('alice', a))?.turns.some(turn => turn.run?.runId === fresh.runId &&
        turn.run.state === 'interrupted' && turn.run.unknownSend && turn.failure === 'timeout'));

      const sessions = await Promise.all(Array.from({ length: 5 }, () => create()));
      const active = await take((await submit(sessions[4])).runId);
      const fullKey = randomUUID();
      const original = await submit(sessions[0], { requestId: fullKey });
      for (const id of sessions.slice(0, 4)) {
        await Promise.all(Array.from({ length: id === sessions[0] ? 7 : 8 }, () => submit(id)));
      }
      const before = await counts();
      assert.equal(await q.submit('alice', sessions[4], randomUUID(), text, true), 'queue_full');
      assert.deepEqual(await counts(), before);
      assert.deepEqual(await q.submit('alice', sessions[0], fullKey, text, false), original);
      assert.equal(await q.settle(active, { failure: 'model_unavailable', contextLost: false }), true);
    });

    await t.test('blocks survive reopen; only explicit predecessor retirement releases retained FIFO', async () => {
      const pending = await q.takeNext();
      assert.ok(pending);
      assert.equal(await q.recordIntent(pending), true);
      assert.equal(await q.block({ ...pending, fence: randomUUID() }), false);
      assert.equal(await q.block(pending), true);
      assert.equal(await q.recoveryState(), undefined);
      assert.equal(await q.settle(pending, { reply: 'late reply' }), false);
      assert.equal(await q.recoverRetired(pending, true), false, 'live callbacks cannot clear their own block');
      await workspace.close();
      store = await openWorkspaceStore(db.settings);
      const reopened = store.queue;
      assert.deepEqual(await reopened.recoveryState(), { runId: pending.runId, fence: pending.fence });
      assert.equal(await reopened.takeNext(), undefined);
      assert.equal((await store.list('bob'))?.find(s => s.id === pending.sessionId)?.queue.blocked, true);
      assert.equal(await reopened.submit('alice', pending.sessionId, randomUUID(), text, true), 'execution_blocked');
      assert.equal(await reopened.settle(pending, { reply: 'late reply' }), false);
      assert.equal(await reopened.recoverRetired({ ...pending, fence: migrationToken }, true), false);
      assert.equal(await reopened.recoverRetired(pending, false), false);
      assert.equal(await reopened.recoverRetired(pending, true), true);
      assert.equal(await reopened.recoverRetired(pending, true), false);
      assert.ok((await store.read('alice', pending.sessionId))?.turns.some(turn => turn.run?.runId === pending.runId &&
        turn.run.state === 'interrupted' && turn.run.unknownSend));
      const head = await reopened.takeNext();
      assert.ok(head && BigInt(head.runId) > BigInt(pending.runId));
      assert.equal(await reopened.stop(head.author, head.sessionId, head.runId).then(
        result => typeof result !== 'string' && result.state === 'stopping'), true);
      await store.close();
      store = await openWorkspaceStore(db.settings);
      assert.equal(await store.queue.takeNext(), undefined);
      assert.equal(await store.queue.finishStop(head), false);
      assert.equal(await store.queue.recoverRetired(head, true), true);
      assert.ok((await store.read('alice', head.sessionId))?.turns.some(turn => turn.run?.runId === head.runId &&
        turn.run.state === 'stopped' && !turn.run.unknownSend));
      const historical = (await store.read('bob', nativeId))?.turns[2];
      assert.equal(historical?.run, null);
      assert.equal(historical?.historicalDisposition, 'interrupted_unknown');
      db.assertQuiet([...fixtureText, text, 'synthetic reply', 'late reply']);
    });
  } finally {
    process.off('SIGINT', abort);
    process.off('SIGTERM', abort);
    try { await store?.close(); } finally {
      await db.close();
      await assertFree('127.0.0.1', 4435);
    }
  }
});
