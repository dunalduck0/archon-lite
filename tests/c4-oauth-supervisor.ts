import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, X509Certificate } from 'node:crypto';
import { lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { privateFile } from '../src/conversation/private-input.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { http, origin } from './c4-hosted-support.ts';
import { arenaScratch, assertFree, disposablePostgres, sql } from './c4-postgres.ts';

// Ubuntu: node tests/c4-oauth-supervisor.ts --controlled "$C4_TLS_DIR"
// Use a staged candidate, private cert.pem/key.pem and free 4434/4435. Pass the
// printed run ID and SPKI to the matching Windows runner. Check both exit codes.
const command = promisify(execFile);
const [mode, tls, ...extra] = process.argv.slice(2);
const controlled = mode === '--controlled';
const cancel = new AbortController();
const stop = () => cancel.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(controlled ? 240_000 : 1_200_000)]);
const exists = async (path: string) => lstat(path).then(() => true, error => {
  if (error.code !== 'ENOENT') throw error;
  return false;
});
let root: string | undefined;
let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
let app: ReturnType<typeof launch> | undefined;
let stage = 'private inputs and exclusive ports';
let inspectLiveGrants: (() => Promise<boolean>) | undefined;
let retain = false;
const confidential: string[] = [];

function launch(args: string[], env: NodeJS.ProcessEnv) {
  signal.throwIfAborted();
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '';
  let oversized = false;
  const exit = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => {
    if (output.length + errors.length + chunk.length > 16_384) oversized = true;
    else if (stream === child.stdout) output += chunk;
    else errors += chunk;
  });
  const lines = () => {
    assert.ok(!oversized && !errors && confidential.every(value => !output.includes(value)));
    return output.split('\n').slice(0, -1).filter(line => line !== origin);
  };
  return {
    lines,
    bound: () => output.split('\n').slice(0, -1).includes(origin),
    exit,
    async close() {
      child.kill('SIGTERM');
      const result = await Promise.race([exit, delay(8_000, undefined, { ref: false }).then(() => undefined)]);
      if (result === undefined) {
        child.kill('SIGKILL');
        await exit;
      }
      assert.equal(result, 0);
      lines();
    },
  };
}

const accessStage = (stage: string) => `OAuth Copilot access: ${stage}`;
const proof = (account: number, count: number) => `Controlled OAuth identity ${account} ${count}.`;
const sdk = (stage: string, account: number) => `Controlled SDK ${stage} ${account}.`;
const [aliceID, bobID] = [51274745, 371530974];
const runtimeSequence = (account: number, complete: boolean) => [
  accessStage('account-verified'), sdk('started', account), ...(complete ? [sdk('sent', account)] : []),
  sdk('disposed', account), sdk('retired', account),
  accessStage(complete ? 'runtime-completed' : 'runtime-credential-source-unproven'),
];
const liveSequence = [accessStage('account-verified'), accessStage('runtime-completed')];
const checkpoints = ['ready', 'paused', 'paused-ok', 'admitted', 'restarted', 'recovered',
  'access-ready', 'access-alice', 'access-alice-ok', 'access-bob', 'access-bob-ok', 'done', 'abort'];

try {
  assert.ok(process.platform === 'linux' && (controlled || mode === '--live') && tls && !extra.length);
  assert.ok(!process.env.NODE_DEBUG);
  const cli = process.env.C4_OAUTH_ACCESS_CLI;
  assert.ok(controlled || (cli && isAbsolute(cli)));
  const env = {
    PATH: process.env.PATH, HOME: process.env.HOME, C4_HOSTED_MODE: 'oauth',
    C4_TLS_CERT_FILE: join(tls, 'cert.pem'), C4_TLS_KEY_FILE: join(tls, 'key.pem'),
  };
  // privateFile validates the original paths before the child inherits them.
  process.env.C4_TLS_CERT_FILE = env.C4_TLS_CERT_FILE;
  process.env.C4_TLS_KEY_FILE = env.C4_TLS_KEY_FILE;
  const [cert, tlsKey] = await Promise.all([privateFile('C4_TLS_CERT_FILE'), privateFile('C4_TLS_KEY_FILE')]);
  const spki = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  confidential.push(...tlsKey.toString().split(/\r?\n/).filter(line => /^[A-Za-z0-9+/=]{32,}$/.test(line)));
  await assertFree(hostedAddress, hostedPort);
  root = await arenaScratch('oauth-pair');
  const control = root;
  const runtime = join(control, 'runtime');
  if (!controlled) await mkdir(runtime, { mode: 0o700 });
  const put = (name: string, value = '') => writeFile(join(control, name), value, { flag: 'wx', mode: 0o600 });
  async function waitFor(name: string) {
    for (;;) {
      signal.throwIfAborted();
      assert.ok(!await exists(join(control, 'abort')));
      if (await exists(join(control, name))) return;
      await delay(250, undefined, { signal });
    }
  }
  const run = (file: string, childEnv: NodeJS.ProcessEnv = env) =>
    command(process.execPath, [file], { env: childEnv, signal, timeout: 12_000, maxBuffer: 8_192 });
  const candidate = async () => {
    const result = await run('tests/c4-candidate-id.ts');
    const digest = result.stdout.trim();
    assert.ok(!result.stderr && /^\d+ files: [0-9a-f]{64}$/.test(digest));
    return digest;
  };
  const digest = await candidate();
  stage = 'authenticated PostgreSQL and verified separate provision';
  const fixture = db = await disposablePostgres();
  const key = randomBytes(32);
  const keyFile = join(control, 'oauth.key');
  await writeFile(keyFile, key, { flag: 'wx', mode: 0o600 });
  confidential.push(fixture.settings.password, key.toString('hex'), key.toString('base64'));
  key.fill(0);
  const childEnv = { ...env, C4_DATABASE_FILE: fixture.settingsFile, C4_OAUTH_KEY_FILE: keyFile };
  const provision = await run('src/server/oauth-provision.ts', childEnv);
  assert.ok(provision.stdout === 'Private OAuth provision confirmed.\n' && !provision.stderr);
  const reads = await openOAuthWorkspaceReads(fixture.settings);
  const alice = await reads.list('github-51274745');
  const bob = await reads.list('github-371530974');
  assert.ok(alice?.length === 1 && bob?.length === 1 && alice[0].id === bob[0].id);
  const sessionId = alice[0].id;
  const snapshot = () => sql(fixture.settings, async client => {
    await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
    const rows = [];
    for (const table of ['workspace', 'membership', 'session', 'turn', 'oauth_provision']) {
      rows.push((await client.query(`SELECT to_jsonb(t) FROM public.c4_${table} t ORDER BY 1`)).rows);
    }
    await client.query('COMMIT');
    return JSON.stringify(rows);
  });
  const before = await snapshot();
  const grantState = () => sql(fixture.settings, async client => (await client.query<{
    accounts: string[]; active: boolean; bindings: number; generations: string[];
  }>(`SELECT array(SELECT g.account_id::text FROM public.c4_oauth_grant g ORDER BY g.account_id) AS accounts,
    NOT EXISTS (SELECT 1 FROM public.c4_oauth_grant WHERE disabled) AS active,
    (SELECT count(*)::int FROM public.c4_oauth_recovery) AS bindings,
    array(SELECT generation::text FROM public.c4_oauth_grant ORDER BY account_id) AS generations`)).rows[0]);
  if (!controlled) inspectLiveGrants = async () => (await grantState()).accounts.length > 0;
  async function begin(phase: string) {
    const child = app = launch(controlled ? ['tests/c4-oauth-controlled.ts', phase, runtime] : ['src/server/start-hosted.ts'],
      controlled ? childEnv : { ...childEnv, C4_OAUTH_ACCESS_CLI: cli, C4_OAUTH_ACCESS_DIR: runtime });
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
    while (!child.bound()) {
      const stopped = await Promise.race([child.exit.then(() => true), delay(100, false, { signal: bounded })]);
      assert.ok(!stopped);
    }
    return child;
  }
  async function ready() {
    const call = http(cert, signal);
    const login = await call('/login');
    assert.ok(login.code === 200 && login.text.includes('Sign in with GitHub'));
    assert.equal((await call(`/api/sessions/${sessionId}`)).code, 401);
    assert.equal((await call(`/api/sessions/${sessionId}/copilot-access`, { method: 'POST' })).code, 401);
  }

  stage = 'direct HTTPS readiness';
  app = await begin('before');
  await ready();
  await put('ready', `${mode}\n${digest}\n${spki}\n`);
  console.log(`OAuth direct HTTPS ready on ${origin}; ${digest}; run ID ${basename(control)}; SPKI ${spki}.`);
  stage = 'paired pause and admission';
  await waitFor('paused');
  assert.ok(app.lines().length === 0);
  assert.equal((await grantState()).accounts.length, 0);
  await put('paused-ok');
  await waitFor('admitted');
  stage = 'verify initial durable admissions';
  const admitted = await grantState();
  assert.deepEqual(admitted.accounts, ['51274745', '371530974']);
  assert.ok(admitted.active && admitted.bindings === 2);
  assert.ok(await snapshot() === before);
  stage = 'initial app shutdown';
  const expectedBefore = controlled ? [
    'Controlled OAuth begin 1.', 'Controlled OAuth begin 2.', 'Controlled OAuth exchange 1.', proof(aliceID, 1),
    'Controlled OAuth begin 3.', 'Controlled OAuth exchange 2.', proof(bobID, 1), proof(bobID, 2),
    ...runtimeSequence(bobID, false),
  ] : [];
  await app.close();
  assert.ok(JSON.stringify(app.lines()) === JSON.stringify(expectedBefore));
  app = undefined;

  stage = 'owned app and same-volume database restart';
  await fixture.restart();
  const stored = await grantState();
  assert.ok(JSON.stringify(stored) === JSON.stringify(admitted) && await snapshot() === before);
  app = await begin('after');
  await ready();
  await put('restarted');
  stage = 'recovery without implicit access';
  await waitFor('recovered');
  const expected = controlled ? [proof(aliceID, 1), proof(bobID, 1)] : [];
  const match = () => assert.ok(JSON.stringify(app?.lines()) === JSON.stringify(expected));
  match();
  await put('access-ready');
  for (const [label, account] of [['alice', aliceID], ['bob', bobID]] as const) {
    stage = `serial access and confirmed retirement for ${account}`;
    await waitFor(`access-${label}`);
    expected.push(...(controlled ? [proof(account, 2), ...runtimeSequence(account, true)] : liveSequence));
    match();
    assert.ok((await readdir(runtime)).length === 0);
    if (!controlled) console.log(`OAuth Copilot access ${account}: exact account, explicit-source gate, completed, locally retired.`);
    await put(`access-${label}-ok`);
  }
  stage = 'explicit recovery, peer continuity and browser logout';
  await waitFor('done');
  const signedOut = await grantState();
  assert.ok(signedOut.active && signedOut.bindings === 0 &&
    JSON.stringify(signedOut.accounts) === JSON.stringify(admitted.accounts) &&
    JSON.stringify(signedOut.generations) === JSON.stringify(admitted.generations));
  assert.ok(await snapshot() === before && await candidate() === digest);
  await app.close();
  match();
  app = undefined;
} catch (error) {
  const where = error instanceof Error ? /c4-(?:oauth-supervisor|hosted-support)\.ts:\d+/.exec(error.stack ?? '')?.[0] : undefined;
  console.error(`OAuth supervisor failed or stopped pending at ${stage}${where ? ` (${where})` : ''}.`);
  process.exitCode = 1;
} finally {
  try {
    if (app) {
      await app.close();
      await assertFree(hostedAddress, hostedPort);
    } else if (db) await assertFree(hostedAddress, hostedPort);
  } catch {
    console.error('OAuth owned app cleanup failed.');
    process.exitCode = 1;
  }
  try {
    if (db) {
      const { database } = db.settings;
      retain = inspectLiveGrants ? await inspectLiveGrants().catch(() => true) : false;
      if (retain) {
        assert.ok(root);
        try { db.assertQuiet(confidential); } finally { db.stop(); }
        const { stdout } = await command('docker', ['inspect', '--format', '{{.Id}} {{.State.Running}}', database], { timeout: 10_000 });
        assert.ok(/^[0-9a-f]{64} false$/.test(stdout.trim()));
        console.log('Live OAuth state retained privately with stopped PostgreSQL.');
      } else {
        try { db.assertQuiet(confidential); } finally { await db.close(); }
        for (const args of [['ps', '-a', '--format', '{{.Names}}'], ['volume', 'ls', '--format', '{{.Name}}']]) {
          const { stdout } = await command('docker', args, { timeout: 10_000 });
          assert.ok(!stdout.split(/\r?\n/).includes(database));
        }
      }
      await assertFree('127.0.0.1', 4435);
    }
  } catch {
    console.error('OAuth owned PostgreSQL cleanup failed.');
    process.exitCode = 1;
  }
  try {
    if (root && retain) {
      for (const file of checkpoints) {
        await rm(join(root, file), { force: true });
      }
    } else if (root) {
      await rm(root, { force: true, recursive: true });
      assert.ok(!await exists(root));
    }
  } catch {
    console.error('OAuth private run cleanup failed.');
    process.exitCode = 1;
  }
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
}
if (!process.exitCode) console.log(retain
  ? 'OAuth supervisor passed; app stopped and private grant state preserved on Ubuntu.'
  : 'OAuth supervisor passed; owned app, database, volume and private run removed.');
