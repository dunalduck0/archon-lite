import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { openWorkspaceStore } from '../src/conversation/workspace-store.ts';
import type { Snapshot } from '../src/conversation/index.ts';
import { arenaScratch, disposablePostgres, inspectTranscript, sql } from './c4-postgres.ts';

type LegacyState = Pick<Snapshot, 'messages' | 'pending' | 'error'>;
const same = (observed: unknown, expected: unknown, assertion: string) =>
  assert.ok(isDeepStrictEqual(observed, expected), assertion);
const empty: LegacyState = { messages: [], pending: false, error: null };
const abandoned = { role: 'user', text: 'abandoned earlier prompt c4ǽ' } as const;
const prompt = { role: 'user', text: 'ordered prompt c4🦔' } as const;
const reply = { role: 'assistant', text: 'full preserved answer c4\nline 2' } as const;
const pending = { role: 'user', text: 'later unsettled prompt c4' } as const;
const later = 'new relational prompt c4';

test('explicit singleton cutover on actual PostgreSQL', { timeout: 120_000 }, async t => {
  const root = await arenaScratch('cutover');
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
    const ownerFile = join(root, 'owner');
    const bobFile = join(root, 'other-owner');
    const badOwnerFile = join(root, 'not-admitted');
    const cutover = (owner: string | undefined, expected: number, loseAck = false) =>
      new Promise<string>((resolve, reject) => {
        execFile('npm', ['run', 'import:hosted'], { encoding: 'utf8', timeout: 12_000, signal,
          env: { ...process.env, C4_IMPORT_OWNER_FILE: owner, C4_IMPORT_SOURCE_FILE: undefined,
            NODE_OPTIONS: loseAck ? `--import=${new URL('./c4-postgres-ack-preload.ts', import.meta.url).href}` : undefined,
            C4_DATABASE_FILE: settingsFile, npm_config_cache: join(root, 'npm-cache'),
            npm_config_update_notifier: 'false', npm_config_loglevel: 'silent' },
        }, (error, stdout, stderr) => {
          const code = error ? error.code : 0;
          const safe = expected === 1 ? stderr.trim() ===
            'Hosted transcript import could not be confirmed (private inputs or destination).' && stdout === '' :
            stderr === '' && /^Hosted transcript (imported|import confirmed|already imported)\.$/.test(stdout.trim());
          if (code !== expected || !safe) {
            reject(new Error(`Cutover exit ${code}, expected ${expected}; coarse output matched: ${safe}`));
          } else resolve(stdout);
        });
      });
    const seed = async (state: unknown, version = 1, realSchema = true) => {
      await query(`CREATE TABLE public.c4_transcript (
        singleton boolean ${realSchema ? 'PRIMARY KEY CHECK (singleton)' : 'NOT NULL'},
        version integer NOT NULL, payload jsonb NOT NULL, source_digest text)`);
      await query(`INSERT INTO public.c4_transcript VALUES (true, $2, $1, $3)`,
        [JSON.stringify(state), version, 'a'.repeat(64)]);
    };
    const dropWorkspace = () => query(`DROP TABLE public.c4_cutover, public.c4_turn, public.c4_session,
      public.c4_membership, public.c4_workspace`);
    const dropLegacy = () => query('DROP TABLE public.c4_transcript');
    const noWorkspace = async (target = settings) => {
      const leftovers = await sql(target, client => client.query(`SELECT count(*)::int AS count
        FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1::text[])`,
        [['c4_workspace', 'c4_membership', 'c4_session', 'c4_turn', 'c4_cutover', 'c4_one_pending_turn']]));
      assert.equal(leftovers.rows[0].count, 0);
    };
    const rawLegacy = async () => (await query('SELECT * FROM public.c4_transcript')).rows;
    const turns = async () => (await query(`SELECT position, author, prompt, reply, status, failure, context_lost, legacy
      FROM public.c4_turn ORDER BY position`)).rows;
    const refuseStartup = async () => assert.rejects(async () => {
      const store = await openWorkspaceStore(settings);
      await store.close();
    }, { message: 'Private workspace storage unavailable' });

    for (const [path, value] of [[ownerFile, 'alice\n'], [bobFile, 'bob\n'], [badOwnerFile, 'mallory']]) {
      await writeFile(path, value, { mode: 0o600, flag: 'wx' });
    }
    await t.test('missing or invalid source and owner never initialize a workspace', async () => {
      await cutover(ownerFile, 1);
      await noWorkspace();
      for (const [state, version, realSchema] of [
        [empty, 9, true], [{ ...empty, pending: true }, 1, true], [empty, 1, false],
      ] as const) {
        await seed(state, version, realSchema);
        const before = await rawLegacy();
        await cutover(ownerFile, 1);
        same(await rawLegacy(), before, 'invalid legacy row unchanged');
        await noWorkspace();
        await dropLegacy();
      }
      await seed(empty);
      const before = await rawLegacy();
      await cutover(undefined, 1);
      await cutover(badOwnerFile, 1);
      await refuseStartup();
      await sql(settings, async client => {
        await client.query('SELECT pg_advisory_lock(961610034, 1)');
        await cutover(ownerFile, 1);
      });
      same(await rawLegacy(), before, 'ownership refusals leave source unchanged');
      await noWorkspace();
      await dropLegacy();
    });
    await t.test('initialized unmarked workspace refuses cutover and a now-unmigrated source', async () => {
      const pristine = await openWorkspaceStore(settings);
      try {
        assert.deepEqual(await pristine.list('bob'), []);
        assert.equal(await pristine.list('mallory'), undefined);
      } finally {
        await pristine.close();
      }
      await seed(empty);
      const old = await rawLegacy();
      await cutover(ownerFile, 1);
      await refuseStartup();
      const counts = (await query(`SELECT (SELECT count(*)::int FROM public.c4_session) AS sessions,
        (SELECT count(*)::int FROM public.c4_cutover) AS markers`)).rows[0];
      assert.deepEqual(counts, { sessions: 0, markers: 0 });
      same(await rawLegacy(), old, 'existing destination refusal leaves legacy unchanged');
      await dropWorkspace();
      await dropLegacy();
    });
    const settled = { messages: [abandoned, prompt, reply], pending: false, error: null };
    const failed = { ...settled, messages: [...settled.messages, pending],
      error: { code: 'model_unavailable', contextLost: false } } satisfies LegacyState;
    for (const [label, state, statuses] of [
      ['empty', empty, []],
      ['settled', settled, ['legacy_unanswered', 'complete']],
      ['failed', failed, ['legacy_unanswered', 'complete', 'failed']],
      ['pending', { ...failed, pending: true, error: null }, ['legacy_unanswered', 'complete', 'pending']],
    ] as const) {
      await t.test(`preserves ${label} singleton and metadata`, async () => {
        await seed(state);
        const before = await inspectTranscript(settings);
        if (label === 'pending') {
          fixture.backup();
          await query(`CREATE FUNCTION public.c4_deny_marker() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'synthetic commit refusal'; END $$;
            CREATE FUNCTION public.c4_add_abort() RETURNS event_trigger LANGUAGE plpgsql AS $$
            BEGIN
              IF to_regclass('public.c4_cutover') IS NOT NULL THEN
                CREATE CONSTRAINT TRIGGER c4_abort_cutover AFTER INSERT ON public.c4_cutover
                DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.c4_deny_marker();
              END IF;
            END $$;
            CREATE EVENT TRIGGER c4_add_abort ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
            EXECUTE FUNCTION public.c4_add_abort()`);
          try {
            await cutover(ownerFile, 1);
            await noWorkspace();
            same(await inspectTranscript(settings), before, 'transaction abort preserves singleton');
          } finally {
            await query(`DROP EVENT TRIGGER c4_add_abort; DROP FUNCTION public.c4_add_abort(), public.c4_deny_marker()`);
          }
        }
        const owner = label === 'failed' ? 'bob' : 'alice';
        const outcome = await cutover(owner === 'bob' ? bobFile : ownerFile, 0, label === 'pending');
        assert.ok(outcome.includes(label === 'pending' ? 'import confirmed.' : 'imported.'), 'expected cutover outcome');
        same(await inspectTranscript(settings), before, 'cutover preserves the entire singleton row');
        const members = (await query('SELECT actor FROM public.c4_membership ORDER BY actor')).rows;
        assert.deepEqual(members, [{ actor: 'alice' }, { actor: 'bob' }]);
        const sessions = (await query('SELECT id, claimant FROM public.c4_session')).rows;
        assert.equal(sessions.length, 1);
        const { id, claimant } = sessions[0];
        assert.equal(claimant, owner);
        assert.match(id, /^[A-Za-z0-9_-]{24}$/);
        const markers = (await query('SELECT owner, session_id, source_digest FROM public.c4_cutover')).rows;
        assert.equal(markers.length, 1);
        assert.equal(markers[0].owner, owner);
        assert.equal(markers[0].session_id, id);
        assert.match(markers[0].source_digest, /^[0-9a-f]{64}$/);
        const migrated = await turns();
        assert.deepEqual(migrated.map(row => row.status), statuses);
        const messages = migrated.flatMap(row => [{ role: 'user', text: row.prompt },
          ...(row.reply === null ? [] : [{ role: 'assistant', text: row.reply }])]);
        same(messages, state.messages, 'migration preserves ordered Unicode message text');
        assert.ok(migrated.every((row, index) => row.position === index + 1 && row.legacy && row.author === owner),
          'ordered, explicitly attributed legacy turns');
        assert.equal(migrated.at(-1)?.failure ?? null, state.error?.code ?? null);
        assert.equal(migrated.at(-1)?.context_lost ?? null, state.error?.contextLost ?? null);

        if (label === 'pending') {
          await query(`CREATE FUNCTION public.c4_deny_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'synthetic recovery refusal'; END $$;
            CREATE TRIGGER c4_deny_recovery BEFORE UPDATE ON public.c4_turn
            FOR EACH ROW EXECUTE FUNCTION public.c4_deny_recovery()`);
          await refuseStartup();
          same(await turns(), migrated, 'failed recovery does not partially settle history');
          await query(`DROP TRIGGER c4_deny_recovery ON public.c4_turn; DROP FUNCTION public.c4_deny_recovery()`);
          const store = await openWorkspaceStore(settings);
          try {
            await refuseStartup();
            await cutover(ownerFile, 1);
            const recovered = await store.read('bob', id);
            assert.equal(recovered?.turns.at(-1)?.failure, 'interrupted');
            assert.equal(recovered?.turns.at(-1)?.contextLost, true);
            assert.equal(recovered?.turns.at(-1)?.author, owner);
            same(recovered?.turns.at(-1)?.prompt, pending.text, 'interruption preserves pending prompt');
            assert.equal(await store.read('mallory', id), undefined);
            assert.equal(await store.create('mallory'), undefined);
            assert.equal(await store.rename('mallory', id, 'denied'), undefined);
            assert.equal(await store.claim('mallory', id), undefined);
            assert.equal(await store.rename('bob', id, ' '.repeat(20)), undefined);
            assert.equal(await store.rename('bob', id, 'x'.repeat(121)), undefined);
            assert.equal((await store.rename('bob', id, '<' + 'x'.repeat(119)))?.title.length, 120);
            assert.equal((await store.create('alice'))?.title, 'Untitled');
            assert.equal((await store.claim('bob', id))?.claimant, 'bob');
            assert.equal((await store.read('alice', id))?.turns.at(-1)?.author, 'alice');
          } finally {
            await store.close();
          }
          await query(`INSERT INTO public.c4_turn (workspace_id, session_id, position, author, prompt, reply, status)
            VALUES (1, $1, 4, 'bob', $2, 'new relational reply c4', 'complete')`, [id, later]);
          const advanced = await turns();
          await fixture.restart();
          const reopened = await openWorkspaceStore(settings);
          await reopened.close();
          assert.ok((await cutover(ownerFile, 0)).includes('already imported.'), 'retry confirms original marker');
          await cutover(bobFile, 1);
          await query('UPDATE public.c4_transcript SET payload = $1', [JSON.stringify(empty)]);
          const changedSource = await rawLegacy();
          await cutover(ownerFile, 1);
          same(await rawLegacy(), changedSource, 'conflicting source untouched');
          same(await turns(), advanced, 'retry and conflicts never rewrite advanced history');
          same((await query('SELECT owner, session_id, source_digest FROM public.c4_cutover')).rows, markers, 'marker unchanged');
          assert.equal((await query('SELECT claimant FROM public.c4_session WHERE id = $1', [id])).rows[0].claimant, 'bob');
          const restored = fixture.restoreBackup();
          same(await inspectTranscript(restored), before, 'isolated rollback has only pre-cutover source');
          await noWorkspace(restored);
        }
        await dropWorkspace();
        await dropLegacy();
      });
    }
    fixture.assertQuiet([abandoned.text, prompt.text, reply.text, pending.text, later]);
  } finally {
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
  }
});
