import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { acquireWriter } from '../src/conversation/snapshot-store.ts';
import { installQueueSchema, openWorkspaceStore } from '../src/conversation/workspace-store.ts';
import { arenaScratch, assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { fixtureText, importedId, nativeId, seedReleased } from './c4-upgrade-v04.ts';

const refused = 'Hosted workspace operation could not be confirmed (private inputs or destination).';
const lateText = 'post-upgrade history c4🦔';
const equalPrivate = (actual: unknown, expected: unknown, context: string) =>
  assert.ok(JSON.stringify(actual) === JSON.stringify(expected), context);

test('explicit workspace initialization and upgrade on actual PostgreSQL', { timeout: 120_000 }, async t => {
  const root = await arenaScratch('upgrade');
  const interrupt = new AbortController();
  const cancel = () => interrupt.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const signal = AbortSignal.any([interrupt.signal, t.signal]);
  let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
  try {
    const fixture = db = await disposablePostgres();
    const { settings, settingsFile } = fixture;
    const query = (statement: string, values?: unknown[]) => sql(settings, client => client.query(statement, values));
    const run = (args: string[] = [], loseAck = false, override?: NodeJS.ProcessEnv) =>
      new Promise<{ code: number | string | null | undefined; stdout: string; stderr: string }>(
      resolve => execFile('npm', ['run', 'import:hosted', '--', ...args], { encoding: 'utf8', timeout: 12_000, signal,
        env: { ...process.env, C4_IMPORT_OWNER_FILE: undefined, C4_IMPORT_SOURCE_FILE: undefined,
          NODE_OPTIONS: loseAck ? `--import=${new URL('./c4-postgres-ack-preload.ts', import.meta.url).href}` : undefined,
          C4_DATABASE_FILE: settingsFile, npm_config_cache: join(root, 'npm-cache'),
          npm_config_update_notifier: 'false', npm_config_loglevel: 'silent', ...override },
      }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout: stdout.trim(), stderr: stderr.trim() })));
    const expect = async (output: string | null, args?: string[], loseAck = false, override?: NodeJS.ProcessEnv) => {
      const result = await run(args, loseAck, override);
      assert.equal(result.code, output === null ? 1 : 0, 'CLI exit status');
      assert.ok(result.stdout === (output === null ? '' : `Hosted workspace ${output}.`) &&
        result.stderr === (output === null ? refused : ''), 'CLI emits only the expected coarse diagnostic');
    };
    const reset = () => query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
    const seed = async (imported: boolean) => {
      await reset();
      await sql(settings, client => seedReleased(client, imported));
    };
    const history = async (target = settings) => sql(target, async client => {
      await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
      const read = async (statement: string) => (await client.query(statement)).rows;
      return {
        members: await read('SELECT * FROM public.c4_membership ORDER BY actor'),
        sessions: await read('SELECT * FROM public.c4_session ORDER BY id'),
        turns: await read('SELECT * FROM public.c4_turn ORDER BY session_id, position'),
        cutover: await read('SELECT * FROM public.c4_cutover ORDER BY workspace_id'),
        source: (await read(`SELECT to_regclass('public.c4_transcript') IS NOT NULL AS present`))[0].present ?
          await read('SELECT * FROM public.c4_transcript') : [],
      };
    });
    const shape = async (target = settings) => sql(target, async client => (await client.query(`SELECT c.relname, c.relkind,
      ARRAY(SELECT pg_get_constraintdef(k.oid, true) FROM pg_constraint k WHERE k.conrelid = c.oid ORDER BY k.conname) AS constraints
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND left(c.relname, 3) = 'c4_' ORDER BY c.relname`)).rows);
    const version = async (target = settings) =>
      sql(target, async client => (await client.query('SELECT version FROM public.c4_workspace')).rows[0].version);
    const refuseStartup = () => assert.rejects(async () => {
      const store = await openWorkspaceStore(settings);
      await store.close();
    }, { message: 'Private workspace storage unavailable' });

    await t.test('explicitly upgrades a released workspace with already recovered history', async () => {
      await seed(true);
      await query(`UPDATE public.c4_turn SET status = 'failed', failure = 'interrupted', context_lost = true
        WHERE status = 'pending'`);
      const before = await history();
      await expect('upgraded');
      assert.equal(await version(), 3);
      equalPrivate(await history(), before, 'previously recovered history remains unchanged');
      assert.deepEqual((await query('SELECT pending_session, pending_position FROM public.c4_queue_upgrade')).rows,
        [{ pending_session: null, pending_position: null }]);
    });

    await t.test('only explicit init may prepare a pristine database', async () => {
      await reset();
      await refuseStartup();
      await expect(null);
      await expect(null, ['--wrong']);
      await expect(null, ['--init'], false, { C4_DATABASE_FILE: undefined });
      await expect(null, ['--init'], false, { C4_IMPORT_OWNER_FILE: 'synthetic-private-path' });
      assert.deepEqual(await shape(), []);
      await query('CREATE TABLE public.unrelated (id integer)');
      await expect(null, ['--init']);
      assert.deepEqual(await shape(), []);
      await query('DROP TABLE public.unrelated');
      await expect('initialized', ['--init']);
      assert.equal(await version(), 3);
      const before = await history();
      await expect(null, ['--init']);
      await expect('already at version 3');
      equalPrivate(await history(), before, 'no repeat changes');
      const store = await openWorkspaceStore(settings);
      try {
        assert.deepEqual(await store.list('bob'), []);
        assert.equal(await store.list('mallory'), undefined);
      } finally { await store.close(); }
    });

    await t.test('rejects a non-v0.4 source, wrong version, corrupted rows and mismatching cutover', async () => {
      await reset();
      await query('CREATE TABLE public.c4_transcript (singleton boolean)');
      const legacyOnly = await shape();
      await expect(null);
      await expect(null, ['--init']);
      equalPrivate(await shape(), legacyOnly, 'old source shape intact');

      for (const malformed of [
        `ALTER TABLE public.c4_workspace DROP CONSTRAINT c4_workspace_version_check;
          UPDATE public.c4_workspace SET version = 30`,
        `ALTER TABLE public.c4_turn DROP CONSTRAINT c4_turn_position_check`,
        `DELETE FROM public.c4_turn WHERE position = 2 AND NOT legacy`,
        `INSERT INTO public.c4_membership VALUES (1, 'mallory')`,
        `DELETE FROM public.c4_cutover`,
        `UPDATE public.c4_cutover SET source_digest = repeat('b', 64)`,
        `UPDATE public.c4_transcript SET payload = jsonb_set(payload, '{pending}', 'false')`,
        `UPDATE public.c4_turn SET author = 'alice' WHERE legacy AND position = 2`,
      ]) {
        await seed(true);
        await query(malformed);
        const before = [await version(), await history(), await shape()];
        await expect(null);
        await refuseStartup();
        equalPrivate([await version(), await history(), await shape()], before, 'invalid v1 state left untouched');
      }
    });

    await t.test('native pending history survives failed and successful upgrade, restart, and restore', async () => {
      await seed(false);
      const originalShape = await shape();
      const before = await history();
      await refuseStartup();
      await expect(null, ['--init']);
      await sql(settings, async client => {
        await client.query('SELECT pg_advisory_lock(961610034, 1)');
        await expect(null);
      });
      fixture.backup();
      await query(`CREATE TABLE public.upgrade_probe (id integer);
        CREATE FUNCTION public.deny_upgrade() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN RAISE EXCEPTION 'synthetic commit refusal'; END $$;
        CREATE CONSTRAINT TRIGGER deny_upgrade AFTER INSERT ON public.upgrade_probe
          DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.deny_upgrade();
        CREATE FUNCTION public.add_abort() RETURNS event_trigger LANGUAGE plpgsql AS $$
          BEGIN IF to_regclass('public.c4_execution') IS NOT NULL THEN
            INSERT INTO public.upgrade_probe VALUES (1);
          END IF; END $$;
        CREATE EVENT TRIGGER add_abort ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
          EXECUTE FUNCTION public.add_abort()`);
      await expect(null);
      assert.equal(await version(), 1);
      assert.equal((await query('SELECT count(*)::int AS count FROM public.upgrade_probe')).rows[0].count, 0);
      equalPrivate(await shape(), originalShape, 'no partially committed schema');
      equalPrivate(await history(), before, 'abort left history unchanged');
      await query('DROP EVENT TRIGGER add_abort; DROP TABLE public.upgrade_probe; DROP FUNCTION public.add_abort(), public.deny_upgrade()');
      await expect('upgraded');
      assert.equal(await version(), 3);
      equalPrivate(await history(), before, 'native history is unchanged');
      assert.deepEqual((await query(`SELECT origin, cutover_digest, pending_session, pending_position FROM public.c4_queue_upgrade`)).rows,
        [{ origin: 'upgrade', cutover_digest: null, pending_session: nativeId, pending_position: 3 }]);
      assert.deepEqual((await query('SELECT attempt_id, fence, blocked FROM public.c4_execution')).rows,
        [{ attempt_id: null, fence: null, blocked: false }]);
      assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_attempt')).rows[0].count, 0);
      await fixture.restart();
      const store = await openWorkspaceStore(settings);
      try {
        const turn = (await store.read('alice', nativeId))?.turns.at(-1);
        assert.equal(turn?.status, 'failed');
        assert.equal(turn?.failure, 'interrupted');
        assert.equal(turn?.contextLost, true);
        assert.equal(turn?.author, 'bob');
        const admission = await store.admit('bob', nativeId, lateText, () => assert.fail('unkeyed request checked a binding'));
        assert.equal(admission, 'model_unavailable');
      } finally { await store.close(); }
      equalPrivate(await history(), before, 'read/restart cannot rewrite pending history');
      await query(`INSERT INTO public.c4_turn (workspace_id, session_id, position, author, prompt, reply, status)
        VALUES (1, $1, 4, 'alice', $2, 'new reply c4', 'complete')`, [nativeId, lateText]);
      const advanced = await history();
      const marker = (await query('SELECT * FROM public.c4_queue_upgrade')).rows;
      await expect('already at version 3');
      equalPrivate(await history(), advanced, 'repeat left added history unchanged');
      equalPrivate((await query('SELECT * FROM public.c4_queue_upgrade')).rows, marker, 'repeat left original marker unchanged');
      const restored = fixture.restoreBackup();
      assert.equal(await version(restored), 1);
      assert.deepEqual(await shape(restored), originalShape, 'restored schema is v0.4');
      equalPrivate(await history(restored), before, 'isolated restore excludes post-upgrade history');
      const restoredFile = join(root, 'restored.json');
      await writeFile(restoredFile, JSON.stringify(restored), { mode: 0o600, flag: 'wx' });
      await expect('upgraded', [], false, { C4_DATABASE_FILE: restoredFile });
      equalPrivate(await history(restored), before, 'validation accepts and preserves a restored v0.4 database');
    });

    await t.test('confirms a lost commit response on reacquisition, preserves imported history and refuses corrupt storage', async () => {
      await seed(true);
      const writer = await acquireWriter(settings);
      try {
        await writer.query('BEGIN');
        const digest = (await writer.query<{ source_digest: string }>('SELECT source_digest FROM public.c4_cutover')).rows[0].source_digest;
        // Use the released v0.5 DDL (unchanged), not the current initializer.
        await installQueueSchema(writer, 'upgrade', randomUUID(), digest);
        await writer.query('COMMIT');
      } finally { await writer.close(); }
      await query(`INSERT INTO public.c4_turn (workspace_id, session_id, position, author, prompt, status)
        VALUES (1, '${importedId}', 4, 'alice', 'synthetic running', 'pending'),
          (1, '${importedId}', 5, 'bob', 'synthetic waiting', 'pending');
        INSERT INTO public.c4_attempt (session_id, position, author, request_id, state, send_intent, fence)
        VALUES ('${importedId}', 4, 'alice', gen_random_uuid(), 'running', true, gen_random_uuid()),
          ('${importedId}', 5, 'bob', gen_random_uuid(), 'queued', false, NULL);
        UPDATE public.c4_execution SET (attempt_id, fence, retirement_epoch) =
          (SELECT id, fence, gen_random_uuid() FROM public.c4_attempt WHERE state = 'running')`);
      assert.equal(await version(), 2);
      await refuseStartup();
      const before = await history();
      const queue = async () => sql(settings, async client => {
        await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
        return (await client.query(`SELECT jsonb_build_array(
          (SELECT jsonb_agg(a ORDER BY id) FROM public.c4_attempt a),
          (SELECT to_jsonb(e) FROM public.c4_execution e),
          (SELECT to_jsonb(m) FROM public.c4_queue_upgrade m)) AS snapshot`)).rows;
      });
      const savedQueue = await queue();
      await expect('change confirmed', [], true);
      assert.equal(await version(), 3);
      equalPrivate(await history(), before, 'imported attribution, changed claim, legacy content and source preserved');
      equalPrivate(await queue(), savedQueue, 'FIFO, fences and retirement epoch preserved');
      const markers = (await query(`SELECT cutover_digest = (SELECT source_digest FROM public.c4_cutover) AS anchored,
        pending_session, pending_position FROM public.c4_queue_upgrade`)).rows;
      assert.deepEqual(markers, [{ anchored: true, pending_session: importedId, pending_position: 3 }]);
      const store = await openWorkspaceStore(settings);
      try {
        assert.equal(typeof await store.notes.execute('alice', 'create',
          { requestId: randomUUID(), title: 'Synthetic migration note', body: 'Synthetic content' }, () => true), 'object');
      } finally { await store.close(); }
      await expect('already at version 3');
      equalPrivate(await queue(), savedQueue, 'repeat left queue and retirement epoch unchanged');
      assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_note')).rows[0].count, 1);
      await query('DELETE FROM public.c4_notes_upgrade');
      await expect(null);
      await refuseStartup();
      assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_note')).rows[0].count, 1);
      await query(`INSERT INTO public.c4_notes_upgrade VALUES (1, 'upgrade', gen_random_uuid())`);
      await query('DROP INDEX public.c4_fifo');
      const partial = await shape();
      await expect(null);
      await refuseStartup();
      assert.deepEqual(await shape(), partial, 'v3 refuses partial schema without repairing it');
      await query(`CREATE INDEX c4_fifo ON public.c4_attempt (id) WHERE state = 'queued'`);
      await query(`UPDATE public.c4_queue_upgrade SET cutover_digest = repeat('b', 64)`);
      await expect(null);
      await refuseStartup();
      assert.equal((await query(`SELECT cutover_digest = repeat('b', 64) AS unchanged FROM public.c4_queue_upgrade`)).rows[0].unchanged, true);
      await query('DELETE FROM public.c4_queue_upgrade');
      await expect(null);
      await refuseStartup();
      assert.equal((await query('SELECT count(*)::int AS count FROM public.c4_queue_upgrade')).rows[0].count, 0);
      equalPrivate(await history(), before, 'invalid marker must not change history');
    });
    fixture.assertQuiet([...fixtureText, lateText]);
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    try {
      if (db) {
        await db.close();
        await assertFree('127.0.0.1', 4435);
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  }
});
