import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { privateDir, privateFile } from '../src/conversation/private-input.ts';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { authority, http, launchHosted, origin } from './c4-hosted-support.ts';
import { assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { nativeId, seedReleased } from './c4-upgrade-v04.ts';

export const seedNote = 'Synthetic fixture history note';
export const seedArtifact = 'Synthetic fixture history artifact';

export async function superviseFixture(tls: string | undefined) {
  const abort = new AbortController();
  const restart = Promise.withResolvers<void>();
  const stop = () => abort.abort();
  const restartNow = () => restart.resolve();
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  process.once('SIGUSR1', restartNow);
  const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(240_000)]);
  let app: Awaited<ReturnType<typeof launchHosted>> | undefined;
  let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
  let stage = 'private inputs';
  const confidential: string[] = [];
  try {
    assert.equal(process.env.C4_HOSTED_MODE, 'fixture');
    assert.ok(tls);
    process.env.C4_FIXTURE_CERT = join(tls, 'cert.pem');
    const control = await privateDir('C4_FIXTURE_CONTROL_DIR');
    const released = await privateDir('C4_RELEASED_CHECKOUT');
    const cert = await privateFile('C4_FIXTURE_CERT');
    const spki = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
    await assertFree(hostedAddress, hostedPort);
    stage = 'owned PostgreSQL and released v4 schema';
    const fixture = db = await disposablePostgres();
    confidential.push(fixture.settings.password);
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME,
      C4_HOSTED_MODE: 'fixture', C4_DATABASE_FILE: fixture.settingsFile, C4_FIXTURE_CONTROL_DIR: control };
    const execute = promisify(execFile);
    const releaseId = await execute(process.execPath, ['tests/c4-candidate-id.ts'], { cwd: released, env, signal });
    assert.equal(releaseId.stdout.trim(), '64 files: c30697d3340a084ccd02879f6147e59584057110b19c7732a5691ee8ee48b055');
    await sql(fixture.settings, client => seedReleased(client, true));
    const migrated = await execute(process.execPath, ['src/conversation/transcript-import.ts'],
      { cwd: released, env, signal, timeout: 12_000 });
    assert.equal(migrated.stderr, '');
    assert.equal(migrated.stdout.trim(), 'Hosted workspace upgraded.');
    await sql(fixture.settings, async client => {
      await client.query('BEGIN');
      assert.equal((await client.query('SELECT version FROM public.c4_workspace')).rows[0]?.version, 4);
      const note = await client.query(`INSERT INTO public.c4_note (workspace_id, creator, request_id, revision)
        VALUES (1, 'alice', gen_random_uuid(), 1) RETURNING id`);
      await client.query(`INSERT INTO public.c4_note_revision (note_id, revision, actor, title, body)
        VALUES ($1, 1, 'alice', $2, 'Original synthetic note.')`, [note.rows[0].id, seedNote]);
      await client.query(`INSERT INTO public.c4_artifact (id, workspace_id, session_id, author, request_id, title, body)
        VALUES (gen_random_uuid(), 1, $1, 'bob', gen_random_uuid(), $2, 'Original synthetic artifact.')`, [nativeId, seedArtifact]);
      await client.query('COMMIT');
    });
    const snapshot = () => sql(fixture.settings, async client => {
      await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
      const values = [];
      const tables = ['membership', 'session', 'turn', 'attempt', 'note', 'note_revision', 'artifact',
        'queue_upgrade', 'notes_upgrade', 'artifact_upgrade'];
      for (const table of tables) {
        values.push((await client.query(`SELECT to_jsonb(t) AS row FROM public.c4_${table} t ORDER BY 1`)).rows);
      }
      values.push((await client.query('SELECT attempt_id, fence, blocked FROM public.c4_execution')).rows);
      await client.query('COMMIT');
      return values;
    });
    const before = await snapshot();
    const launch = (phase: string) => launchHosted(['tests/c4-hosted-fixture.ts', tls, phase], env, signal);
    async function readiness() {
      const call = http(cert, signal);
      assert.equal((await call('/api/sessions')).code, 401);
      const start = await call('/auth/fixture/start', { method: 'POST' });
      const location = start.headers.location;
      assert.ok(location && location.startsWith(`${origin}/auth/fixture/callback?`));
      const correlation = start.headers['set-cookie']?.[0]?.split(';')[0];
      assert.ok(correlation);
      const returned = await call(location.slice(origin.length), { cookie: correlation,
        headers: ['Host', authority, 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Dest', 'document'] });
      const session = returned.headers['set-cookie']?.[0]?.split(';')[0];
      assert.ok(returned.headers.location === '/' && session);
      const read = await call(`/api/sessions/${nativeId}`, { cookie: session });
      assert.equal(read.code, 200);
      assert.equal(JSON.parse(read.text).viewer, 'alice');
      assert.equal((await call('/api/logout', { method: 'POST', body: '{}', cookie: session })).code, 200);
    }
    stage = 'authenticated HTTPS readiness';
    app = await launch('identity-before');
    await readiness();
    console.log(`Fixture direct HTTPS ready on ${origin}; SPKI ${spki}; supervisor PID ${process.pid}.`);
    stage = 'first Edge checkpoints';
    await Promise.race([restart.promise, delay(210_000, undefined, { signal, ref: false }).then(() => {
      throw new Error('Restart checkpoint unavailable');
    })]);
    for (const step of ['exchange', 'timeout']) {
      for (const outcome of ['entered', 'cancelled', 'completed late']) {
        assert.ok(app.observed(`Fixture ${step} ${outcome}.`));
      }
    }
    await app.close();
    app.assertQuiet(confidential);
    app = undefined;
    assert.deepEqual(await snapshot(), before);
    stage = 'same-volume restart and authenticated readiness';
    await fixture.restart();
    await assertFree(hostedAddress, hostedPort);
    app = await launch('identity-after');
    await readiness();
    assert.deepEqual(await snapshot(), before);
    console.log('Fixture restart ready; preserved released rows and fences.');
    await delay(220_000, undefined, { signal, ref: false }).catch(() => {});
    stage = 'final persistence and cleanup';
    assert.equal(abort.signal.aborted, true, 'stop only after browser acceptance');
    assert.deepEqual(await snapshot(), before);
  } catch {
    console.error(`Fixture supervisor failed at ${stage}.`);
    process.exitCode = 1;
  } finally {
    try {
      if (app) await app.close();
      app?.assertQuiet(confidential);
      await assertFree(hostedAddress, hostedPort);
    } catch {
      console.error('Fixture app cleanup failed.');
      process.exitCode = 1;
    }
    try {
      if (db) {
        try { db.assertQuiet(confidential); } finally { await db.close(); }
        await assertFree('127.0.0.1', 4435);
      }
    } catch {
      console.error('Fixture PostgreSQL cleanup failed.');
      process.exitCode = 1;
    }
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    process.removeListener('SIGUSR1', restartNow);
  }
}
