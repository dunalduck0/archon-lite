import assert from 'node:assert/strict';
import { execFileSync, fork } from 'node:child_process';
import { once } from 'node:events';
import { access } from 'node:fs/promises';
import { dirname } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import type pg from 'pg';
import { disposableRecovery, type Outcome, type Probes, type Stage } from '../src/server/oauth-pr-recovery.ts';
import { binding, candidate, complete, reply, standIn, type CrashCut, type CrashInput } from './c4-pr-recovery-fixture.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { postgresAckFilter } from './c4-postgres-ack.ts';

const table = 'public.c4_pr_recovery_v1';
const blocked = { synthetic: true, status: 'blocked' };
const settled = { synthetic: true, status: 'settled', pr: { id: 501, number: 12 } };
const missing = async (path: string) => assert.rejects(access(path), { code: 'ENOENT' });
type Provision = Awaited<ReturnType<typeof disposablePostgres>>;

async function provision(t: TestContext) {
  const db = await disposablePostgres();
  t.after(async () => {
    await db.close();
    await missing(db.settingsFile);
    await missing(dirname(db.settingsFile));
    for (const [resource, all, format] of [['container', ['-a'], '{{.Names}}'], ['volume', [], '{{.Name}}']] as const) {
      assert.equal(execFileSync('docker', [resource, 'ls', ...all, '--format', format],
        { encoding: 'utf8', timeout: 10_000 }).split(/\s+/).includes(db.settings.database), false);
    }
    await assertFree('127.0.0.1', 4435);
  });
  return db;
}

function wire(client: pg.Client, tag: string) {
  const socket = client.connection.stream;
  const previous = socket.emit;
  let dropped = 0;
  const filter = postgresAckFilter(value => value === tag, frame => previous.call(socket, 'data', frame), () => {
    dropped++;
    socket.emit = previous;
    socket.destroy();
  });
  const wrapper = (event: string | symbol, ...values: unknown[]) => {
    if (event === 'data' && Buffer.isBuffer(values[0])) { filter(values[0]); return true; }
    return previous.call(socket, event, ...values);
  };
  socket.emit = wrapper;
  socket.once('close', () => { if (socket.emit === wrapper) socket.emit = previous; });
  return () => dropped;
}

function fault(stage: Stage, tag: 'BEGIN' | 'COMMIT') {
  let drops = () => 0;
  const probes: Probes = { wire(s, client) { if (s === stage) drops = wire(client, tag); } };
  return { probes, drops: () => drops() };
}

function barrier(stage: Stage, abort = false) {
  const reached = Promise.withResolvers<void>();
  const released = Promise.withResolvers<void>();
  return {
    reached: Promise.race([reached.promise, delay(4_000, undefined, { ref: false }).then(() => {
      throw new Error('writer did not reach pre-COMMIT barrier');
    })]),
    release: released.resolve,
    probes: { async beforeCommit(s: Stage) {
      if (s !== stage) return;
      reached.resolve();
      await Promise.race([released.promise, delay(5_000, undefined, { ref: false }).then(() => {
        throw new Error('pre-COMMIT barrier timed out');
      })]);
      if (abort) throw new Error('synthetic rollback');
    } },
  };
}

function ticketOf(result: Outcome) {
  assert.equal(result.status, 'unconfirmed');
  if (result.status !== 'unconfirmed') throw new Error('expected original intent');
  return result.ticket;
}
const inspect = (db: Provision) => sql(db.settings, async client => (await client.query(
  `SELECT run, version, correlation, binding, consumed, pr_id::float8 AS id, pr_number::float8 AS number
   FROM ${table} ORDER BY run`)).rows);
const noWriter = (db: Provision) => sql(db.settings, async client => {
  const { rows } = await client.query(`SELECT state FROM pg_stat_activity
    WHERE datname=current_database() AND application_name='c4-pr-recovery' AND xact_start IS NOT NULL`);
  assert.equal(rows.length, 0, 'transport writer has no open transaction');
});

test('real fault primitive holds and rolls back an uncommitted write; drops real BEGIN and COMMIT ACKs', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  await sql(db.settings, client => client.query('CREATE TABLE primitive (id int)'));
  const count = () => sql(db.settings, async client => (await client.query('TABLE primitive')).rowCount);
  await sql(db.settings, async client => {
    await client.query('BEGIN');
    await client.query('INSERT INTO primitive VALUES (1)');
    assert.equal(await count(), 0);
    await client.query('ROLLBACK');
  });
  assert.equal(await count(), 0);
  for (const tag of ['BEGIN', 'COMMIT']) {
    let drops = () => 0;
    await assert.rejects(sql(db.settings, async client => {
      if (tag === 'BEGIN') drops = wire(client, tag);
      await client.query('BEGIN');
      await client.query('INSERT INTO primitive VALUES (1)');
      if (tag === 'COMMIT') drops = wire(client, tag);
      await client.query('COMMIT');
    }), /connection terminated/i);
    assert.equal(drops(), 1);
    assert.equal(await count(), tag === 'BEGIN' ? 0 : 1);
  }
});

test('real storage requires explicit fresh empty install, exact catalog and exact binding', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  const { transport, counts } = standIn({ open: async () => { throw Error('lost ACK'); } });
  const instance = disposableRecovery(db.settings, transport);
  assert.deepEqual(await instance.open(binding), blocked);
  assert.deepEqual(await instance.readback(binding), blocked);
  assert.deepEqual(counts, { open: 0, lookup: 0 });
  await sql(db.settings, client => client.query('CREATE TABLE unrelated (id int)'));
  assert.equal(await instance.install(), false, 'must not adopt an existing database');
  await sql(db.settings, client => client.query('DROP TABLE unrelated'));
  assert.equal(await instance.install(), true, 'explicit empty durable install');
  assert.deepEqual(await inspect(db), []);
  assert.equal(await instance.install(), false, 'never adopt or reinstall');
  const original = ticketOf(await instance.open(binding));
  assert.notEqual(original.version, original.correlation);
  for (const change of [
    { attempt: 'synthetic-attempt-other' }, { session: 'synthetic-session-other' }, { author: 102 },
    { repositoryId: 302 }, { repository: 'c4-fixture/other' }, { source: 'refs/heads/other' },
    { base: 'refs/heads/other' }, { head: 'b'.repeat(40) }, { run: 'synthetic-run-other' },
  ]) {
    assert.deepEqual(await instance.recover({ ...binding, ...change }, original), blocked);
    assert.deepEqual(await instance.readback({ ...binding, ...change }), blocked);
  }
  assert.deepEqual(await instance.recover(binding, { ...original, version: original.correlation }), blocked);
  assert.deepEqual(await instance.recover(binding, { ...original, correlation: original.version }), blocked);
  assert.deepEqual(await instance.open({ ...binding, session: 'synthetic-session-other' }), blocked);
  const before = await inspect(db);
  assert.equal(before[0].consumed, false);
  await sql(db.settings, client => client.query(`ALTER TABLE ${table} ADD COLUMN incompatible text`));
  assert.deepEqual(await instance.open(binding), blocked);
  assert.deepEqual(await instance.recover(binding, original), blocked);
  assert.deepEqual(await instance.readback(binding), blocked);
  assert.equal(await instance.install(), false);
  assert.deepEqual(await inspect(db), before);
  assert.equal(await sql(db.settings, async client => (await client.query(
    "SELECT attname FROM pg_attribute WHERE attrelid=$1::regclass AND attname='incompatible'", [table])).rowCount), 1);
  assert.deepEqual(counts, { open: 1, lookup: 0 });
});

test('one committed intent wins concurrent openers; transport sees exact durable binding', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  const { transport, counts } = standIn({ async open(b, ticket) {
    await noWriter(db);
    assert.deepEqual(await inspect(db), [{
      run: b.run, binding: b, ...ticket, consumed: false, id: null, number: null,
    }]);
    return reply(candidate(b, ticket));
  } });
  const ordinary = disposableRecovery(db.settings, transport);
  assert.equal(await ordinary.install(), true);
  const held = barrier('intent');
  const winner = disposableRecovery(db.settings, transport, held.probes).open(binding);
  try {
    await held.reached;
    assert.deepEqual(await inspect(db), []);
    assert.deepEqual(await ordinary.open(binding), blocked);
    assert.deepEqual(counts, { open: 0, lookup: 0 });
  } finally { held.release(); await winner; }
  assert.deepEqual(await winner, settled);
  await db.restart();
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await disposableRecovery(db.settings, transport).readback(binding), settled);
  }
  assert.deepEqual(counts, { open: 1, lookup: 0 });
});

test('direct settlement with lost COMMIT ACK is readable only from local durable state', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  const { transport, counts } = standIn();
  const ack = fault('settle', 'COMMIT');
  const caller = () => disposableRecovery(db.settings, transport);
  assert.equal(await caller().install(), true);
  assert.deepEqual(await disposableRecovery(db.settings, transport, ack.probes).open(binding), blocked);
  assert.equal(ack.drops(), 1);
  const [row] = await inspect(db);
  assert.equal(row.consumed, false);
  assert.equal(row.id, 501);
  assert.equal(row.number, 12);
  await db.restart();
  const restarted = caller();
  assert.deepEqual(await restarted.readback(binding), settled);
  assert.deepEqual(await restarted.readback(binding), settled);
  assert.deepEqual(await restarted.open(binding), blocked);
  assert.deepEqual(await restarted.recover(binding, { version: row.version, correlation: row.correlation }), blocked);
  assert.deepEqual(counts, { open: 1, lookup: 0 });
});

function lostOpen(db: Provision, evidence?: () => unknown) {
  let created: ReturnType<typeof candidate> | undefined;
  const { transport, counts } = standIn({
    async open(b, t) {
      await noWriter(db);
      assert.deepEqual((await inspect(db)).find(row => row.run === b.run), {
        run: b.run, binding: b, ...t, consumed: false, id: null, number: null,
      });
      created = candidate(b, t);
      throw new Error('lost open ACK');
    },
    async lookup(b, t) {
      await noWriter(db);
      assert.deepEqual((await inspect(db)).find(row => row.run === b.run), {
        run: b.run, binding: b, ...t, consumed: true, id: null, number: null,
      });
      return reply(evidence ? evidence() : complete(created ? [created] : []));
    },
  });
  return { caller: (probes?: Probes) => disposableRecovery(db.settings, transport, probes), counts };
}

test('one committed consumption wins recovering callers after lost open ACK and restart', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  const { caller, counts } = lostOpen(db);
  assert.equal(await caller().install(), true);
  const ticket = ticketOf(await caller().open(binding));
  assert.deepEqual(counts, { open: 1, lookup: 0 });
  await db.restart();
  assert.deepEqual(ticketOf(await caller().readback(binding)), ticket);
  assert.deepEqual(await caller().open(binding), blocked);
  const held = barrier('consume');
  const winner = caller(held.probes).recover(binding, ticket);
  try {
    await held.reached;
    assert.equal((await inspect(db))[0].consumed, false);
    assert.deepEqual(await caller().recover(binding, ticket), blocked);
    assert.deepEqual(counts, { open: 1, lookup: 0 });
  } finally { held.release(); await winner; }
  assert.deepEqual(await winner, settled);
  await db.restart();
  for (let i = 0; i < 2; i++) assert.deepEqual(await caller().readback(binding), settled);
  assert.deepEqual(await caller().recover(binding, ticket), blocked);
  assert.deepEqual(await caller().open(binding), blocked);
  assert.deepEqual(counts, { open: 1, lookup: 1 });
});

for (const stage of ['intent', 'consume', 'settle'] as const) {
  for (const mode of ['BEGIN ACK', 'COMMIT ACK', 'abort', 'release'] as const) {
    test(`${stage}: ${mode} on the real writer cannot confer uncommitted authority`, { timeout: 45_000 }, async t => {
      const db = await provision(t);
      const { caller, counts } = lostOpen(db);
      assert.equal(await caller().install(), true);
      const ticket = stage === 'intent' ? undefined : ticketOf(await caller().open(binding));
      const ack = mode === 'BEGIN ACK' || mode === 'COMMIT ACK'
        ? fault(stage, mode === 'BEGIN ACK' ? 'BEGIN' : 'COMMIT') : undefined;
      const held = ack ? undefined : barrier(stage, mode === 'abort');
      const runner = caller(ack?.probes ?? held?.probes);
      const action = ticket ? runner.recover(binding, ticket) : runner.open(binding);
      try {
        if (held) {
          await held.reached;
          const visible = await inspect(db);
          if (stage === 'intent') assert.deepEqual(visible, []);
          else {
            assert.equal(visible.length, 1);
            assert.equal(visible[0].consumed, stage === 'settle');
            assert.equal(visible[0].id, null);
            assert.equal(visible[0].number, null);
          }
          assert.deepEqual(counts, { open: stage === 'intent' ? 0 : 1, lookup: stage === 'settle' ? 1 : 0 });
        }
      } finally { held?.release(); await action; }
      if (ack) assert.equal(ack.drops(), 1, 'drop successful exact wire acknowledgment');
      if (mode === 'release') {
        if (stage === 'intent') ticketOf(await action);
        else assert.deepEqual(await action, settled);
      } else assert.deepEqual(await action, blocked);
      const committed = mode === 'COMMIT ACK' || mode === 'release';
      const rows = await inspect(db);
      assert.equal(rows.length, stage === 'intent' && !committed ? 0 : 1);
      if (rows.length) {
        assert.equal(rows[0].consumed, stage === 'settle' || (stage === 'consume' && committed));
        const attached = stage === 'settle' ? committed : stage === 'consume' && mode === 'release';
        assert.equal(rows[0].id, attached ? 501 : null);
        assert.equal(rows[0].number, attached ? 12 : null);
      }
      await noWriter(db);
      await db.restart();
      const restarted = caller();
      const readback = await restarted.readback(binding);
      if (rows[0]?.id) assert.deepEqual(readback, settled);
      else if (rows[0] && !rows[0].consumed) {
        assert.deepEqual(ticketOf(readback), { version: rows[0].version, correlation: rows[0].correlation });
      } else assert.deepEqual(readback, blocked);
      if (rows.length) assert.deepEqual(await restarted.open(binding), blocked);
      if (rows[0]?.consumed && ticket) assert.deepEqual(await restarted.recover(binding, ticket), blocked);
      assert.deepEqual(counts, {
        open: stage === 'intent' ? Number(mode === 'release') : 1,
        lookup: stage === 'settle' || (stage === 'consume' && mode === 'release') ? 1 : 0,
      });
    });
  }
}

async function crashCaller(cut: CrashCut, input: CrashInput, counts: { open: number; lookup: number }) {
  const child = fork(new URL('./c4-pr-recovery-fixture.ts', import.meta.url), ['--recovery-crash-child', cut], {
    env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
  });
  const closed = once(child, 'close');
  let badMessage = false;
  child.on('message', value => {
    if (value === 'open' || value === 'lookup') counts[value]++;
    else badMessage = true;
  });
  try {
    await new Promise<void>((resolve, reject) => child.send(input, error => error ? reject(error) : resolve()));
    assert.deepEqual(await Promise.race([closed, delay(8_000, undefined, { ref: false }).then(() => {
      throw new Error('crash child did not reach its cut');
    })]), [null, 'SIGKILL']);
    assert.equal(badMessage, false);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await closed;
  }
}

for (const cut of ['intent', 'consume', 'after lookup'] as const) {
  test(`restart after crash cut: ${cut} never replays transport`, { timeout: 45_000 }, async t => {
    const db = await provision(t);
    const { caller, counts } = lostOpen(db);
    assert.equal(await caller().install(), true);
    const original = cut === 'intent' ? undefined : ticketOf(await caller().open(binding));
    await crashCaller(cut, { settings: db.settings, ticket: original }, counts);
    await noWriter(db);
    await db.restart();
    const restarted = caller();
    assert.deepEqual(await restarted.open(binding), blocked);
    const [row] = await inspect(db);
    assert.equal(row.consumed, cut !== 'intent');
    assert.equal(row.id, null);
    if (cut === 'intent') ticketOf(await restarted.readback(binding));
    else {
      assert.deepEqual(await restarted.readback(binding), blocked);
      assert.deepEqual(await restarted.recover(binding, { version: row.version, correlation: row.correlation }), blocked);
    }
    assert.deepEqual(counts, { open: cut === 'intent' ? 0 : 1, lookup: cut === 'after lookup' ? 1 : 0 });
  });
}

test('late direct ACK cannot overwrite recovered result; two runs cannot attach one PR', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  const sent = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const other = { ...binding, run: 'synthetic-run-other', attempt: 'synthetic-attempt-other' };
  const { transport, counts } = standIn({
    async open(b, ticket) {
      if (b.run === binding.run) {
        sent.resolve();
        await release.promise;
        return reply({ ...candidate(b, ticket), id: 700, number: 42 });
      }
      return reply(candidate(b, ticket));
    },
  });
  const caller = () => disposableRecovery(db.settings, transport);
  assert.equal(await caller().install(), true);
  const late = caller().open(binding);
  try {
    await Promise.race([sent.promise, delay(4_000, undefined, { ref: false }).then(() => {
      throw new Error('did not enter open');
    })]);
    const ticket = ticketOf(await caller().readback(binding));
    const held = barrier('settle');
    const recovering = disposableRecovery(db.settings, transport, held.probes).recover(binding, ticket);
    try {
      await held.reached;
      assert.deepEqual(await caller().open(other), blocked);
      assert.equal((await inspect(db)).filter(row => row.id !== null).length, 0);
    } finally { held.release(); await recovering; }
    assert.deepEqual(await recovering, settled);
    // Both the global ID and the per-repository number remain exclusive after release.
    const dupes = standIn({ open: async (b, t) => reply({ ...candidate(b, t), id: 900 }) });
    assert.deepEqual(await disposableRecovery(db.settings, dupes.transport).open({
      ...binding, run: 'synthetic-run-dupe',
    }), blocked);
    assert.deepEqual(dupes.counts, { open: 1, lookup: 0 });
  } finally { release.resolve(); await late; }
  assert.deepEqual(await late, blocked);
  assert.deepEqual(await caller().readback(binding), settled);
  assert.deepEqual((await inspect(db)).filter(row => row.id !== null).map(row => row.run), [binding.run]);
  assert.deepEqual(counts, { open: 2, lookup: 1 });
});

test('failed evidence leaves the allowance spent across restart', { timeout: 45_000 }, async t => {
  const db = await provision(t);
  const { caller, counts } = lostOpen(db, () => ({ complete: false, state: 'all', candidates: [] }));
  assert.equal(await caller().install(), true);
  const ticket = ticketOf(await caller().open(binding));
  assert.deepEqual(await caller().recover(binding, ticket), blocked);
  const before = await inspect(db);
  assert.equal(before[0].consumed, true);
  await db.restart();
  assert.deepEqual(await caller().recover(binding, ticket), blocked);
  assert.deepEqual(await caller().readback(binding), blocked);
  assert.deepEqual(await inspect(db), before);
  assert.deepEqual(counts, { open: 1, lookup: 1 });
});
