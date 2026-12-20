import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { privateDir, privateFile } from '../src/conversation/private-input.ts';
import { parseBrowserSecrets } from '../src/server/identity-gate.ts';
import { fixtureBlock, fixtureFirst, fixtureFollowUp, fixtureHold, fixtureQueued, offlineBrowserSecrets, offlineTitle } from './c4-hosted-inputs.ts';
import { http, launchHosted, origin, token } from './c4-hosted-support.ts';
import { assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';
import { fixtureText, nativeId, seedReleased } from './c4-upgrade-v04.ts';
import { noteCurrent, noteOriginal, noteRefused, noteTitle } from './c4-note-browser.ts';
import { artifactBody, artifactCapacityId, artifactOtherBody, artifactOtherTitle, artifactRefused, artifactTitle } from './c4-artifact-browser.ts';

const abort = new AbortController();
const execute = promisify(execFile);
const restart = Promise.withResolvers<void>();
const membership = Promise.withResolvers<void>();
const stop = () => abort.abort();
const checkpoint = () => restart.resolve();
const membershipCheckpoint = () => membership.resolve();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.on('SIGUSR1', checkpoint);
process.on('SIGUSR2', membershipCheckpoint);
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]);
let owned: Awaited<ReturnType<typeof launchHosted>> | undefined;
let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
let stage = 'private fixtures';
const confidential = [...Object.values(offlineBrowserSecrets), ...fixtureText, offlineTitle,
  fixtureFirst, fixtureFollowUp, fixtureHold, fixtureQueued, fixtureBlock,
  'Late reply must not be published', 'Late Bob reply must not be published',
  noteTitle, noteOriginal, noteCurrent, noteRefused,
  artifactTitle, artifactBody, artifactOtherTitle, artifactOtherBody, artifactRefused];

if (process.argv[2] === '--fixture') {
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  process.removeListener('SIGUSR1', checkpoint);
  process.removeListener('SIGUSR2', membershipCheckpoint);
  const { superviseFixture } = await import('./c4-identity-supervisor.ts');
  await superviseFixture(process.argv[3]);
} else try {
  const [mode, tls] = process.argv.slice(2);
  const offline = mode === '--offline';
  assert.ok((offline || mode === '--live') && tls && isAbsolute(tls), 'specify a mode and private TLS directory');
  process.env.C4_SUPERVISOR_TLS = tls;
  assert.equal(await privateDir('C4_SUPERVISOR_TLS'), tls);
  await assertFree(hostedAddress, hostedPort);
  process.env.C4_TLS_CERT_FILE = join(tls, 'cert.pem');
  process.env.C4_TLS_KEY_FILE = join(tls, 'key.pem');
  process.env.C4_BROWSER_IDENTITIES_FILE = join(tls, 'identities.json');
  const env: NodeJS.ProcessEnv = { ...process.env, C4_HOSTED_MODE: 'arena', C4_RETIREMENT_CONFIRMATION_FILE: undefined,
    C4_IMPORT_OWNER_FILE: undefined, C4_IMPORT_SOURCE_FILE: undefined };
  const cert = await privateFile('C4_TLS_CERT_FILE');
  await privateFile('C4_TLS_KEY_FILE');
  const spki = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const fixture = db = await disposablePostgres();
  confidential.push(fixture.settings.password);
  const runtime = offline ? undefined : await privateDir('C4_RUNTIME_DIR');
  const identities = offline ? offlineBrowserSecrets :
    parseBrowserSecrets((await privateFile('C4_BROWSER_IDENTITIES_FILE')).toString('utf8'));
  if (runtime) {
    assert.equal(env.C4_COPILOT_AUTH_SOURCE, 'arena-existing');
    assert.deepEqual(await readdir(runtime), []);
    confidential.push(identities.alice, identities.bob);
    stage = 'unauthenticated restriction and explicit authorized provider qualification';
    const qualification = await execute(process.execPath, ['tests/c4-restrictions.ts', '--authenticated'],
      { env, timeout: 100_000, signal });
    assert.equal(qualification.stderr, '');
    assert.match(qualification.stdout, /Explicit Linux operator login and authenticated restricted session preflight passed/);
    assert.ok(confidential.every(value => !qualification.stdout.includes(value)));
    assert.deepEqual(await readdir(runtime), []);
    console.log(qualification.stdout.trim());
  }
  const settings = fixture.settings;
  const launch = () => launchHosted(offline ? ['tests/c4-hosted-fixture.ts', tls] : ['src/server/start-hosted.ts'],
    { ...env, C4_DATABASE_FILE: fixture.settingsFile }, signal);
  stage = 'released schema, backup and explicit additive upgrade';
  await sql(settings, client => seedReleased(client, true));
  const initial = await inspectWorkspace(settings);
  fixture.backup();
  assert.deepEqual(await inspectWorkspace(fixture.restoreBackup()), initial);
  const upgrade = await execute(process.execPath, ['src/conversation/transcript-import.ts'],
    { env: { ...env, C4_DATABASE_FILE: fixture.settingsFile }, timeout: 12_000, signal });
  assert.equal(upgrade.stdout.trim(), 'Hosted workspace upgraded.');
  assert.equal(upgrade.stderr, '');
  assert.deepEqual(await inspectWorkspace(settings), initial);
  if (offline) {
    await sql(settings, async client => {
      await client.query(`INSERT INTO public.c4_session (id, workspace_id, title, claimant)
        SELECT 'c4Capacity' || lpad(n::text, 14, '0'), 1, 'Synthetic artifact capacity ' || n, 'alice'
        FROM generate_series(1, 19) AS n`);
      await client.query(`INSERT INTO public.c4_artifact (id, workspace_id, session_id, author, request_id, title, body)
        SELECT gen_random_uuid(), 1, s.id, 'alice', gen_random_uuid(), 'Capacity artifact', 'Synthetic capacity text'
        FROM public.c4_session s CROSS JOIN LATERAL generate_series(1,
          CASE WHEN s.title = 'Synthetic artifact capacity 19' THEN 48 ELSE 50 END)
        WHERE s.id = $1 OR left(s.id, 10) = 'c4Capacity'`, [nativeId]);
      await client.query(`UPDATE public.c4_artifact SET id = $1
        WHERE ordinal = (SELECT min(ordinal) FROM public.c4_artifact WHERE session_id = $2)`, [artifactCapacityId, nativeId]);
    });
  }
  const starting = await inspectWorkspace(settings);
  assert.equal(starting.sessions.length, initial.sessions.length + (offline ? 19 : 0));
  assert.deepEqual(starting.turns, initial.turns);
  assert.deepEqual(starting.sessions.filter(row => !row.id.startsWith('c4Capacity')), initial.sessions);
  const artifactState = () => sql(settings, async client => (await client.query<{ count: number; anchored: number; digest: string }>(
    `SELECT count(*)::int AS count,
      count(*) FILTER (WHERE session_id = $1 AND ((author, title, body) = ('alice', $2, $3)
        OR (author, title, body) = ('bob', $4, $5)))::int AS anchored,
      md5(coalesce(jsonb_agg(to_jsonb(a) ORDER BY ordinal)::text, '')) AS digest FROM public.c4_artifact a`,
    [sharedSession ?? null, artifactTitle, artifactBody, artifactOtherTitle, artifactOtherBody])).rows[0]);
  let sharedSession: string | undefined;
  assert.equal((await artifactState()).count, offline ? 998 : 0);
  const noteState = () => sql(settings, async client => (await client.query<{ count: number; revisions: number; anchored: boolean; digest: string }>(
    `SELECT (SELECT count(*)::int FROM public.c4_note) AS count,
      count(*) FILTER (WHERE r.actor = 'alice')::int AS revisions,
      EXISTS (SELECT FROM public.c4_note n JOIN public.c4_note_revision first ON (first.note_id, first.revision) = (n.id, 1)
        JOIN public.c4_note_revision current ON (current.note_id, current.revision) = (n.id, n.revision)
        WHERE n.creator = 'alice' AND n.revision = 50 AND first.title = $1 AND first.body = $2 AND current.body = $3
        AND current.actor = 'alice') AS anchored,
      md5(coalesce(jsonb_agg(jsonb_build_array(n, r) ORDER BY n.id, r.revision)::text, '')) AS digest
     FROM public.c4_note n JOIN public.c4_note_revision r ON r.note_id = n.id`, [noteTitle, noteOriginal, noteCurrent])).rows[0]);
  const attempts = () => sql(settings, async client => (await client.query(`SELECT id, session_id, position, author,
    request_id, predecessor_id, state, send_intent FROM public.c4_attempt ORDER BY id`)).rows);
  const execution = () => sql(settings, async client => (await client.query(
    'SELECT attempt_id, blocked, retirement_clean FROM public.c4_execution')).rows);
  assert.deepEqual(await attempts(), []);
  const call = http(cert, signal);
  const write = (path: string, body: object, cookie?: string) =>
    call(path, { method: 'POST', body: JSON.stringify(body), cookie });
  const sessions = '/api/sessions';
  const waitForStop = (label: string) => delay(300_000, undefined, { signal, ref: false }).then(() => { throw new Error(label); });
  async function authenticatedRead() {
    assert.equal((await call(sessions)).code, 401);
    const cookie = token(await write('/api/login', { secret: identities.alice }));
    confidential.push(cookie.slice('__Host-c4='.length));
    const result = await call(sessions, { cookie });
    assert.equal(result.code, 200);
    assert.equal((await write('/api/logout', {}, cookie)).code, 200);
    return JSON.parse(result.text).map(({ id, title, claimant, queue }: {
      id: string; title: string; claimant: string; queue: { waiting: number; active: string | null; blocked: boolean };
    }) => {
      assert.deepEqual(queue, { waiting: 0, active: null, blocked: false });
      return { id, title, claimant };
    });
  }

  stage = 'own initial bind and authenticated readiness';
  owned = await launch();
  assert.equal(initial.sessions.length, 2);
  assert.deepEqual(await authenticatedRead(), starting.sessions);
  // A disposable placeholder holds existing synthetic Bob foreign keys while
  // Bob's real membership row is absent. No schema, runtime or auth mock.
  const setBob = (present: boolean) => sql(settings, async client => {
    const [from, to] = present ? ['c4-fixture-bob', 'bob'] : ['bob', 'c4-fixture-bob'];
    await client.query('BEGIN');
    await client.query('INSERT INTO public.c4_membership VALUES (1, $1)', [to]);
    await client.query('UPDATE public.c4_session SET claimant = $2 WHERE claimant = $1', [from, to]);
    await client.query('UPDATE public.c4_turn SET author = $2 WHERE author = $1', [from, to]);
    await client.query('UPDATE public.c4_cutover SET owner = $2 WHERE owner = $1', [from, to]);
    assert.equal((await client.query('DELETE FROM public.c4_membership WHERE actor = $1', [from])).rowCount, 1);
    if (present) await client.query(`WITH added AS (
      INSERT INTO public.c4_note (workspace_id, creator, request_id, revision)
      SELECT 1, 'bob', gen_random_uuid(), 1 FROM generate_series(1, 999) RETURNING id
    ) INSERT INTO public.c4_note_revision (note_id, revision, actor, title, body)
      SELECT id, 1, 'bob', 'Synthetic capacity note', 'Synthetic capacity body' FROM added`);
    await client.query('COMMIT');
  });
  if (offline) await setBob(false);
  console.log(`${offline ? 'Offline' : 'Live'} direct HTTPS ready on ${origin}; SPKI ${spki}; supervisor PID ${process.pid}.`);
  if (offline) {
    stage = 'await real nonmember Edge checkpoint';
    await Promise.race([membership.promise, waitForStop('Membership checkpoint timeout')]);
    await setBob(true);
    assert.deepEqual(await inspectWorkspace(settings), starting);
  }
  stage = 'await browser checkpoint';
  await Promise.race([restart.promise, waitForStop('Checkpoint timeout')]);
  stage = 'independent relational checkpoint';
  const saved = await inspectWorkspace(fixture.settings);
  assert.equal(saved.sessions.length, 3 + (offline ? 19 : 0));
  const added = saved.sessions.find(row => !starting.sessions.some(earlier => row.id === earlier.id));
  assert.ok(added?.title === offlineTitle && added.claimant === 'bob');
  assert.deepEqual(saved.sessions.filter(row => row.id !== added.id), starting.sessions);
  assert.deepEqual(saved.turns.filter(turn => turn.session_id !== added.id), initial.turns);
  const turns = saved.turns.filter(turn => turn.session_id === added.id);
  const runs = await attempts();
  const notes = await noteState();
  sharedSession = added.id;
  const artifacts = await artifactState();
  assert.equal(artifacts.count, offline ? 1000 : 0);
  assert.equal(artifacts.anchored, offline ? 2 : 0);
  assert.equal(notes.count, offline ? 1000 : 0);
  assert.equal(notes.revisions, offline ? 50 : 0);
  assert.equal(notes.anchored, offline);
  assert.ok(runs.every(row => row.session_id === added.id && row.author === 'alice'));
  assert.deepEqual(runs.map(row => [row.state, row.send_intent]), offline
    ? [['complete', true], ['complete', true], ['stopped', true], ['stopped', false], ['complete', true]]
    : [['complete', true], ['complete', true]]);
  assert.ok(runs.slice(0, offline ? 4 : 2).every(row => /^[0-9a-f-]{36}$/.test(row.request_id) && row.predecessor_id === null));
  if (offline) {
    assert.equal(runs[4].predecessor_id, runs[2].id);
    assert.equal(runs[4].request_id, null);
    assert.deepEqual(turns.map(turn => [turn.position, turn.author, turn.status, turn.prompt, turn.reply]), [
      [1, 'alice', 'complete', fixtureFirst, 'alice accepted'],
      [2, 'alice', 'complete', fixtureFollowUp, `alice remembered ${fixtureFirst}`],
      [3, 'alice', 'failed', fixtureHold, null],
      [4, 'alice', 'failed', fixtureQueued, null],
      [5, 'alice', 'complete', fixtureHold, 'alice accepted'],
    ]);
  } else {
    assert.deepEqual(turns.map(turn => [turn.position, turn.author, turn.status]), [[1, 'alice', 'complete'], [2, 'alice', 'complete']]);
    const match = /^c4-[a-f0-9]{24}$/.exec(turns[0].reply ?? '');
    assert.ok(match);
    confidential.push(...turns.flatMap(turn => [turn.prompt, turn.reply ?? '']).filter(Boolean));
    assert.ok(turns[0].prompt.includes(match[0]) && !turns[1].prompt.includes(match[0]));
    assert.equal(turns[1].reply, match[0]);
    assert.ok(runtime);
    const files = await readdir(runtime, { recursive: true });
    console.log(`Scoped disposable CLI event logs: ${files.some(file => file.endsWith('.jsonl')) ? 'observed' : 'not observed'}.`);
  }

  stage = 'graceful app and PostgreSQL restart on same volume';
  await owned.close();
  if (runtime) assert.deepEqual(await readdir(runtime), []);
  owned.assertQuiet(confidential);
  owned = undefined;
  assert.deepEqual(await execution(), [{ attempt_id: null, blocked: false, retirement_clean: true }]);
  await assertFree(hostedAddress, hostedPort);
  await fixture.restart();
  assert.deepEqual(await inspectWorkspace(fixture.settings), saved);
  assert.deepEqual(await attempts(), runs);
  assert.deepEqual(await noteState(), notes);
  assert.deepEqual(await artifactState(), artifacts);
  if (runtime) assert.deepEqual(await readdir(runtime), []);
  owned = await launch();
  assert.deepEqual(await authenticatedRead(), saved.sessions);
  assert.deepEqual(await inspectWorkspace(fixture.settings), saved);
  assert.deepEqual(await attempts(), runs);
  assert.deepEqual(await noteState(), notes);
  assert.deepEqual(await artifactState(), artifacts);
  if (runtime) assert.deepEqual(await readdir(runtime), []);
  console.log('Restart bound; upgraded history, run keys, authors and claimant survived without replay. Stop after browser acceptance.');
  await waitForStop('Supervisor timeout').catch(error => {
    if (!abort.signal.aborted) throw error;
  });
  stage = 'final retirement and relational checkpoint';
  assert.deepEqual(await noteState(), notes);
  assert.deepEqual(await artifactState(), artifacts);
  if (offline) {
    const finalRuns = await attempts();
    const last = finalRuns.at(-1);
    assert.equal(finalRuns.length, runs.length + 1);
    assert.deepEqual(finalRuns.slice(0, -1), runs);
    assert.ok(last);
    assert.deepEqual([last.session_id, last.author, last.state, last.send_intent],
      [added.id, 'bob', 'stopping', true]);
    assert.deepEqual(await execution(), [{ attempt_id: last.id, blocked: true, retirement_clean: false }]);
    const final = await inspectWorkspace(settings);
    const blockTurn = final.turns.find(row => row.session_id === added.id && row.position === last.position);
    assert.deepEqual([blockTurn?.prompt, blockTurn?.reply], [fixtureBlock, null]);
    assert.deepEqual(final.turns.filter(row => row !== blockTurn), saved.turns);
    assert.deepEqual(final.sessions, saved.sessions);
  } else {
    assert.deepEqual(await inspectWorkspace(settings), saved);
    assert.deepEqual(await attempts(), runs);
  }
  // The offline fixture deliberately injects a negative retirement proof.
  // Verify that the real app shutdown refuses to report that proof as success.
  await owned.close(offline ? 1 : 0);
  owned.assertQuiet(confidential);
  owned = undefined;
  await assertFree(hostedAddress, hostedPort);
  if (runtime) {
    assert.deepEqual(await readdir(runtime), []);
    assert.deepEqual(await execution(), [{ attempt_id: null, blocked: false, retirement_clean: true }]);
  } else {
    console.log('Controlled missing retirement proof stayed blocked; no late reply or extra attempt was committed.');
  }
} catch {
  console.error(`Hosted supervisor stopped at ${stage}.`);
  process.exitCode = 1;
} finally {
  try {
    if (owned) {
      await owned.close();
      owned.assertQuiet(confidential);
      await assertFree(hostedAddress, hostedPort);
    }
  } catch {
    console.error('Hosted supervisor could not confirm graceful cleanup.');
    process.exitCode = 1;
  }
  try {
    if (db) {
      try { db.assertQuiet(confidential); } finally { await db.close(); }
      await assertFree('127.0.0.1', db.settings.port);
    }
  } catch {
    console.error('Hosted supervisor could not confirm disposable PostgreSQL cleanup.');
    process.exitCode = 1;
  }
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  process.removeListener('SIGUSR1', checkpoint);
  process.removeListener('SIGUSR2', membershipCheckpoint);
}
