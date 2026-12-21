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
const ok = { status: 0, stderr: '' };
const [alice, bob] = [51274745, 371530974];

test('explicit controls upgrade preserves populated v0.19 and gates no-CLI OAuth startup', { timeout: 90_000 }, async () => {
  const stage = process.env.C4_PENDING_CHECKOUT;
  assert.ok(stage && isAbsolute(stage));
  const frozen = await realpath(stage);
  const subpath = relative(await realpath(join(homedir(), 'arena/c4')), frozen);
  assert.ok(subpath && !subpath.startsWith('..') && frozen !== await realpath(process.cwd()));
  const checkFrozen = () => assert.equal(execFileSync(process.execPath, ['tests/c4-candidate-id.ts'], {
    cwd: frozen, encoding: 'utf8', timeout: 10_000,
  }).trim(), '113 files: 6c5d0b13ac819b7b2323d843098d8fb9643a02e11ad1ef4fe6790b1e3039e400');
  checkFrozen();
  await assertFree('0.0.0.0', 4434);
  const db = await disposablePostgres();
  const root = dirname(db.settingsFile);
  const key = randomBytes(32);
  const keyFile = join(root, 'oauth.key'), wrong = join(root, 'wrong.key');
  const cert = join(root, 'cert.pem'), tls = join(root, 'key.pem');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, C4_DATABASE_FILE: db.settingsFile, C4_OAUTH_KEY_FILE: keyFile };
  const hosted = { ...env, C4_HOSTED_MODE: 'oauth', C4_OAUTH_CLIENT_ID: 'C4SyntheticClient01',
    C4_TLS_CERT_FILE: cert, C4_TLS_KEY_FILE: tls };
  function provision(cwd: string, args: string[], file = keyFile) {
    const { status, stderr } = spawnSync(process.execPath, ['src/server/oauth-provision.ts', ...args], {
      cwd, env: { ...env, C4_OAUTH_KEY_FILE: file }, encoding: 'utf8', timeout: 12_000,
    });
    return { status, stderr };
  }
  const upgrade = (file = keyFile) => provision(process.cwd(), ['--upgrade-controls'], file);
  const query = (statement: string, values: unknown[] = []) => sql(db.settings, client => client.query(statement, values));
  const snapshot = () => sql(db.settings, async client => {
    await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
    const data = [];
    for (const name of ['workspace', 'session', 'turn', 'membership', 'oauth_provision', 'oauth_grant', 'oauth_recovery',
      'oauth_key_check', 'oauth_validation', 'oauth_pending']) {
      const projection = name === 'oauth_pending' ? "to_jsonb(t) - 'version'" : 'to_jsonb(t)';
      data.push((await client.query(`SELECT ${projection} FROM public.c4_${name} t ORDER BY 1`)).rows);
    }
    for (const name of ['validation', 'pending']) {
      data.push((await client.query(`SELECT last_value, is_called FROM public.c4_oauth_${name}_ordinal_seq`)).rows);
    }
    data.push((await client.query(`SELECT pg_get_indexdef('public.c4_one_oauth_validation_fence'::regclass)`)).rows);
    await client.query('COMMIT');
    return JSON.stringify(data);
  });
  const refuseStartup = async () => {
    const got = spawnSync(process.execPath, ['src/server/start-hosted.ts'], {
      env: hosted, encoding: 'utf8', timeout: 8_000, killSignal: 'SIGKILL',
    });
    assert.equal(got.status, 1, 'runtime refuses without listening or repairing');
    assert.equal(got.stdout, '');
    assert.equal(got.stderr, 'Hosted chat could not start (private inputs, storage, retirement confirmation, TLS or fixed LAN bind).\n');
    await assertFree('0.0.0.0', 4434);
  };
  async function checkRunning() {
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
        get(oauthOrigin, { ca, agent: false, signal: AbortSignal.timeout(4_000) },
          response => { response.resume(); response.on('end', () => resolve(response.statusCode)); }).on('error', reject);
      }), 200);
      assert.equal(errors, '');
    } finally {
      child.kill('SIGTERM');
      const result = await Promise.race([exit, delay(8_000, undefined, { ref: false })]);
      if (result === undefined) { child.kill('SIGKILL'); await exit; }
      assert.equal(result, 0, 'production OAuth process must stop cleanly');
      await assertFree('0.0.0.0', 4434);
    }
  }
  async function interruptUpgrade() {
    await sql(db.settings, async connection => {
      await connection.query('BEGIN');
      await connection.query('LOCK TABLE public.c4_oauth_pending IN ACCESS SHARE MODE');
      const child = spawn(process.execPath, ['src/server/oauth-provision.ts', '--upgrade-controls'], { env, stdio: 'ignore' });
      const exit = new Promise((resolve, reject) => { child.once('close', resolve); child.once('error', reject); });
      try {
        for (let attempt = 0; attempt < 75; attempt++) {
          const waiting = await connection.query(`SELECT FROM pg_stat_activity WHERE application_name = 'c4-transcript-writer'
            AND wait_event_type = 'Lock' AND query LIKE 'ALTER TABLE public.c4_oauth_pending%'`);
          if (waiting.rowCount === 1) return;
          await connection.query('SELECT pg_stat_clear_snapshot()');
          await delay(20);
        }
        assert.fail('Controls DDL did not reach its expected PostgreSQL lock wait');
      } finally {
        child.kill('SIGKILL');
        await exit;
        await connection.query('ROLLBACK');
      }
    });
  }
  try {
    await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
    await writeFile(wrong, randomBytes(32), { flag: 'wx', mode: 0o600 });
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
      '-subj', '/CN=controlled', '-addext', `subjectAltName=IP:${new URL(oauthOrigin).hostname}`,
      '-keyout', tls, '-out', cert], { timeout: 10_000, stdio: 'pipe' });
    await Promise.all([chmod(tls, 0o600), chmod(cert, 0o600)]);
    assert.deepEqual(upgrade(), refused, 'pristine is not v0.19');
    await query('CREATE TABLE public.c4_transcript (legacy text)');
    assert.deepEqual(upgrade(), refused, 'legacy is not v0.19');
    await query('DROP TABLE public.c4_transcript');
    assert.deepEqual(provision(frozen, []), ok);
    assert.deepEqual(upgrade(), refused, 'pending storage is missing');
    await query('CREATE TABLE public.c4_oauth_pending (partial boolean)');
    assert.deepEqual(upgrade(), refused, 'partial pending storage');
    await query('DROP TABLE public.c4_oauth_pending');
    assert.deepEqual(provision(frozen, ['--upgrade-pending']), ok);
    const first = (await inspectWorkspace(db.settings)).sessions[0].id;
    const second = 's'.repeat(24);
    await query(`INSERT INTO public.c4_session VALUES ($1,1,'Retained 🐈','github-51274745')`, [second]);
    const owner = await openOAuthGrantStore(db.settings, key);
    try {
      for (const [i, account] of [alice, bob].entries()) {
        const { secret, generation } = await owner.commit(account, `synthetic-controls-install-${i}`);
        const session = i ? first : second;
        const repo = i ? 'dunalduck2/archon-lite-arena-bob' : 'dunalduck0/archon-lite-arena';
        const repoId = i ? 1504658988 : 1504639944;
        assert.ok(await owner.claimSession(secret, account, generation, session, () => true));
        await query(`INSERT INTO public.c4_oauth_validation
          (account_id,request_id,session_id,generation,repository_id,repository,content,state)
          VALUES ($1,$2,$3,$4,$5,$6,'copilot-validation-v1',$7)`,
        [account, randomUUID(), session, generation, repoId, repo, i ? 'complete' : 'retirement_unconfirmed']);
        await query(`INSERT INTO public.c4_oauth_pending
          (account_id,request_id,session_id,repository_id,repository,content,state)
          VALUES ($1,$2,$3,$4,$5,$6,'pending')`, [account, randomUUID(), session, repoId, repo, `  literal ${i} 🐈\r\n `]);
      }
      assert.deepEqual(upgrade(), refused, 'writer contention refuses unchanged');
    } finally { await owner.close(); }
    await query(`INSERT INTO public.c4_turn VALUES (1,$1,1,'github-51274745','synthetic retained prompt',
      'synthetic retained reply','complete',NULL,NULL,false)`, [first]);
    const before = await snapshot();
    assert.deepEqual(upgrade(wrong), refused);
    await query('ALTER INDEX public.c4_one_oauth_validation_fence RENAME TO incompatible_fence');
    assert.deepEqual(upgrade(), refused);
    await query('ALTER INDEX public.incompatible_fence RENAME TO c4_one_oauth_validation_fence');
    await query('ALTER SEQUENCE public.c4_oauth_pending_ordinal_seq INCREMENT BY 2');
    assert.deepEqual(upgrade(), refused);
    await query('ALTER SEQUENCE public.c4_oauth_pending_ordinal_seq INCREMENT BY 1');
    await refuseStartup();
    await interruptUpgrade();
    assert.equal(await snapshot(), before);
    await refuseStartup();
    assert.deepEqual(upgrade(), ok, 'compatible populated v0.19 upgrades explicitly');
    assert.equal(await snapshot(), before, 'earlier bytes, ordinal, sequence and fences remain unchanged');
    assert.deepEqual((await query(`SELECT state, version::text FROM public.c4_oauth_pending ORDER BY ordinal`)).rows,
      [{ state: 'pending', version: '1' }, { state: 'pending', version: '1' }]);
    assert.deepEqual(upgrade(), refused, 'already upgraded');
    await checkRunning();
    await db.restart();
    await checkRunning();
    assert.equal(await snapshot(), before);
    const next = await query(`INSERT INTO public.c4_oauth_pending
      (account_id,request_id,session_id,repository_id,repository,content,state,version)
      VALUES ($1,$2,$3,1504639944,'dunalduck0/archon-lite-arena','next','pending',1)
      RETURNING ordinal::text`, [alice, randomUUID(), first]);
    assert.equal(next.rows[0].ordinal, '3');
    await query('ALTER TABLE public.c4_oauth_pending DROP CONSTRAINT c4_oauth_pending_version_check');
    await refuseStartup();
    assert.deepEqual(upgrade(), refused, 'a damaged controls schema is not repaired');
    checkFrozen();
  } finally { await db.close(); }
});
