import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, readFile, realpath, writeFile } from 'node:fs/promises';
import { get } from 'node:https';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { oauthOrigin } from '../src/server/oauth-http.ts';
import { assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';

const refused = { status: 1, stderr: 'Private OAuth provision could not be confirmed.\n' };
const accounts = [51274745, 371530974];

test('explicit pending installation upgrades the frozen OAuth provision', { timeout: 90_000 }, async () => {
  const stage = process.env.C4_CLAIM_CHECKOUT;
  assert.ok(stage && isAbsolute(stage));
  const released = await realpath(stage);
  const arena = await realpath(join(homedir(), 'arena/c4'));
  const path = relative(arena, released);
  assert.ok(path && !path.startsWith('..') && released !== await realpath(process.cwd()));
  const checkReleased = () => assert.equal(execFileSync(process.execPath, ['tests/c4-candidate-id.ts'], {
    cwd: released, encoding: 'utf8', timeout: 10_000,
  }).trim(), '111 files: aaac59fb04d6ee69bc373eb40e563d1e127dc3de25e080bde340740f9be8f5e5');
  checkReleased();
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  const root = dirname(db.settingsFile);
  const key = randomBytes(32);
  const keyFile = join(root, 'oauth.key');
  const wrongKey = join(root, 'wrong.key');
  const cert = join(root, 'cert.pem'), tls = join(root, 'key.pem');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile };
  const hosted = { ...env, C4_HOSTED_MODE: 'oauth', C4_OAUTH_CLIENT_ID: 'C4SyntheticClient01',
    C4_TLS_CERT_FILE: cert, C4_TLS_KEY_FILE: tls };
  const provision = (cwd: string, file: string, ...args: string[]) => {
    const { status, stderr } = spawnSync(process.execPath, ['src/server/oauth-provision.ts', ...args], {
      cwd, env: { ...env, C4_OAUTH_KEY_FILE: file }, encoding: 'utf8', timeout: 12_000,
    });
    return { status, stderr };
  };
  const upgrade = (file = keyFile) => provision(process.cwd(), file, '--upgrade-pending');
  const query = (statement: string, values: unknown[] = []) => sql(db.settings, client => client.query(statement, values));
  const snapshot = () => sql(db.settings, async client => {
    await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
    const data = [];
    for (const name of ['workspace', 'session', 'turn', 'membership', 'oauth_provision', 'oauth_grant', 'oauth_recovery',
      'oauth_key_check', 'oauth_validation']) {
      data.push((await client.query(`SELECT to_jsonb(t) FROM public.c4_${name} t ORDER BY 1`)).rows);
    }
    data.push((await client.query('SELECT last_value, is_called FROM public.c4_oauth_validation_ordinal_seq')).rows);
    await client.query('COMMIT');
    return JSON.stringify(data);
  });
  const absent = async () => assert.equal((await query("SELECT to_regclass('public.c4_oauth_pending') AS found")).rows[0].found, null);
  const refusedStartup = async () => {
    const got = spawnSync(process.execPath, ['src/server/start-hosted.ts'], {
      env: hosted, encoding: 'utf8', timeout: 8_000, killSignal: 'SIGKILL',
    });
    assert.equal(got.status, 1, 'runtime must refuse to listen');
    assert.equal(got.stdout, '');
    assert.equal(got.stderr, 'Hosted chat could not start (private inputs, storage, retirement confirmation, TLS or fixed LAN bind).\n');
    await assertFree('0.0.0.0', 4434);
  };
  const checkRunning = async () => {
    const child = spawn(process.execPath, ['src/server/start-hosted.ts'], { env: hosted, stdio: ['ignore', 'pipe', 'pipe'] });
    const exit = new Promise<number | null>(resolve => {
      child.once('error', () => resolve(null));
      child.once('close', resolve);
    });
    const ready = Promise.withResolvers<string>();
    let output = '', errors = '';
    child.stdout.setEncoding('utf8').on('data', chunk => {
      output += chunk;
      if (output.includes('\n')) ready.resolve(output.trim());
    });
    child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
    try {
      assert.equal(await Promise.race([ready.promise, exit, delay(8_000, undefined, { ref: false })]), oauthOrigin);
      const ca = await readFile(cert);
      assert.equal(await new Promise<number | undefined>((resolve, reject) => {
        const request = get(oauthOrigin, { ca, agent: false, signal: AbortSignal.timeout(4_000) },
          response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
        request.on('error', reject);
      }), 200);
      assert.equal(errors, '');
    } finally {
      child.kill('SIGTERM');
      const result = await Promise.race([exit, delay(8_000, undefined, { ref: false })]);
      if (result === undefined) { child.kill('SIGKILL'); await exit; }
      assert.equal(result, 0, 'production OAuth process must stop cleanly');
      await assertFree('0.0.0.0', 4434);
    }
  };
  try {
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    await writeFile(wrongKey, randomBytes(32), { flag: 'wx', mode: 0o600 });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=controlled', '-addext', `subjectAltName=IP:${new URL(oauthOrigin).hostname}`,
      '-keyout', tls, '-out', cert], { timeout: 10_000, stdio: 'pipe' });
    await Promise.all([chmod(tls, 0o600), chmod(cert, 0o600)]);
    assert.deepEqual(upgrade(), refused, 'pristine is not an upgrade source');
    await query('CREATE TABLE public.c4_transcript (legacy text)');
    assert.deepEqual(upgrade(), refused, 'legacy is not an upgrade source');
    await query('DROP TABLE public.c4_transcript');
    assert.deepEqual(provision(released, keyFile), { status: 0, stderr: '' });
    const sessionId: string = (await inspectWorkspace(db.settings)).sessions[0].id;
    const owner = await openOAuthGrantStore(db.settings, key);
    try {
      const alice = await owner.commit(accounts[0], 'synthetic-alice-pending-install');
      const bob = await owner.commit(accounts[1], 'synthetic-bob-pending-install');
      assert.ok(await owner.claimSession(bob.secret, accounts[1], bob.generation, sessionId, () => true));
      await query(`INSERT INTO public.c4_turn VALUES (1,$1,1,'github-51274745','synthetic retained prompt',
        'synthetic retained reply','complete',NULL,NULL,false)`, [sessionId]);
      await query(`INSERT INTO public.c4_oauth_validation
        (account_id, request_id, session_id, generation, repository_id, repository, content, state)
        VALUES ($1,$2,$3,$4,1504639944,'dunalduck0/archon-lite-arena','copilot-validation-v1','retirement_unconfirmed')`,
      [accounts[0], randomUUID(), sessionId, alice.generation]);
      assert.deepEqual(upgrade(), refused, 'another writer cannot be displaced');
    } finally { await owner.close(); }
    const retained = await snapshot();
    assert.deepEqual(upgrade(wrongKey), refused);
    await refusedStartup();
    await absent();
    await query('CREATE TABLE public.c4_oauth_pending (partial boolean)');
    assert.deepEqual(upgrade(), refused);
    await refusedStartup();
    assert.equal((await query(`SELECT count(*)::int AS columns FROM pg_attribute
      WHERE attrelid = 'public.c4_oauth_pending'::regclass AND attnum > 0`)).rows[0].columns, 1);
    await query('DROP TABLE public.c4_oauth_pending');
    await query('ALTER TABLE public.c4_oauth_provision RENAME TO invalid_oauth_mode');
    assert.deepEqual(upgrade(), refused);
    await query('ALTER TABLE public.invalid_oauth_mode RENAME TO c4_oauth_provision');
    await query('ALTER INDEX public.c4_one_oauth_validation_fence RENAME TO incompatible_fence');
    assert.deepEqual(upgrade(), refused);
    await query('ALTER INDEX public.incompatible_fence RENAME TO c4_one_oauth_validation_fence');
    await sql(db.settings, async client => {
      await client.query('BEGIN');
      await client.query('LOCK TABLE public.c4_session IN SHARE MODE');
      const child = spawn(process.execPath, ['src/server/oauth-provision.ts', '--upgrade-pending'], { env, stdio: 'ignore' });
      const exit = new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
      try {
        for (let attempt = 0; attempt < 75; attempt++) {
          const waiting = await client.query(`SELECT FROM pg_stat_activity WHERE application_name = 'c4-transcript-writer'
            AND wait_event_type = 'Lock' AND query LIKE 'CREATE TABLE public.c4_oauth_pending%'`);
          if (waiting.rowCount === 1) return;
          await client.query('SELECT pg_stat_clear_snapshot()');
          await delay(20);
        }
        assert.fail('Migration DDL did not reach its expected PostgreSQL lock wait');
      } finally {
        child.kill('SIGKILL');
        await exit;
        await client.query('ROLLBACK');
      }
    });
    await absent();
    assert.ok(await snapshot() === retained);
    assert.deepEqual(upgrade(), { status: 0, stderr: '' });
    assert.deepEqual(upgrade(), refused, 'already installed');
    assert.deepEqual((await query('SELECT * FROM public.c4_oauth_pending')).rows, []);
    assert.ok(await snapshot() === retained, 'all earlier values and validation fences are unchanged');
    await refusedStartup();
    assert.deepEqual(provision(process.cwd(), keyFile, '--upgrade-controls'), { status: 0, stderr: '' });
    await checkRunning();
    await db.restart();
    await checkRunning();
    await query('ALTER TABLE public.c4_oauth_pending DROP CONSTRAINT c4_oauth_pending_account_id_request_id_key');
    await refusedStartup();
    assert.deepEqual(upgrade(), refused, 'damaged installation is not repaired');
    assert.equal((await query(`SELECT count(*)::int AS matches FROM pg_constraint
      WHERE conrelid = 'public.c4_oauth_pending'::regclass AND contype = 'u'`)).rows[0].matches, 0);
    assert.ok(await snapshot() === retained);
    checkReleased();
  } finally { await db.close(); }
});
