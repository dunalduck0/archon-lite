import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { privateDir, privateFile, readDatabaseSettings } from '../src/conversation/private-input.ts';
import { openOAuthWorkspaceReads } from '../src/conversation/workspace-store.ts';
import { readOAuthMemory } from '../src/conversation/note-store.ts';
import { requireOAuthArtifacts } from '../src/conversation/oauth-artifact-store.ts';
import { openOAuthGrantStore } from '../src/conversation/oauth-grant-store.ts';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { oauthAdmission } from '../src/server/oauth-admission.ts';
import { requireOAuthControlsSchema } from '../src/server/oauth-pending-requests.ts';
import { requireOAuthClientId } from '../src/server/oauth-provider.ts';
import { http, origin } from './c4-hosted-support.ts';
import { arenaScratch, assertFree, disposablePostgres, sql } from './c4-postgres.ts';
import { attachHostedLauncher, isolateHostedApp } from './runner/hosted.ts';

// Ubuntu: node tests/c4-oauth-supervisor.ts --controlled "$C4_TLS_DIR"
// Use a staged candidate, private cert.pem/key.pem and free 4434/4435. Pass the
// printed run ID and SPKI to the matching Windows runner. Check both exit codes.
const command = promisify(execFile);
const [mode, tls, ...extra] = process.argv.slice(2);
const controlled = mode === '--controlled';
const joined = mode === '--joined';
const prChecks = mode === '--pr-checks';
const existingOnly = mode === '--queue-existing';
const rehearsal = process.env.C4_OAUTH_REHEARSAL;
const profileReopen = rehearsal === 'profile-reopen' || rehearsal === 'profile-reopen-headed';
const dispatchReadbackId = '3746db30-1cc6-43a6-9245-2d55f2018595';
const cancel = new AbortController();
const stop = () => cancel.abort();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
const signal = AbortSignal.any([cancel.signal, AbortSignal.timeout(controlled || joined || prChecks ? 240_000 : 1_200_000)]);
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

function launch(args: string[], env: NodeJS.ProcessEnv, isolation?: {
  filter: string;
  mode: 'joined' | 'joined-ack';
  observe: Parameters<typeof attachHostedLauncher>[3];
}) {
  signal.throwIfAborted();
  const child = isolation ? spawn('/usr/bin/setpriv',
    ['--no-new-privs', '--seccomp-filter', isolation.filter, '--', process.execPath, ...args],
    { env, stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'ipc'] }) :
    spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '';
  let oversized = false;
  const exit = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(null));
    child.once('close', resolve);
  });
  const launcher = isolation && attachHostedLauncher(child, isolation.mode, signal, isolation.observe);
  assert.ok(child.stdout && child.stderr);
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
      if (launcher) await launcher();
      assert.equal(result, 0, 'Child did not exit cleanly');
      lines();
    },
  };
}

const accessStage = (stage: string) => `OAuth Copilot access: ${stage}`;
const [aliceID, bobID] = [51274745, 371530974];
const runtimeSequence = (path: 'queue' | 'probe', account: number) =>
  ['started', 'sent', 'disposed', 'retired'].map(stage => `Controlled SDK ${path} ${stage} ${account}.`);
const liveSequence = [accessStage('account-verified'), accessStage('runtime-completed')];
const checkpoints = ['ready', 'paused', 'paused-ok', 'admitted', 'restarted', 'recovered',
  'access-ready', 'access-alice', 'access-alice-ok', 'access-bob', 'access-bob-ok', 'done', 'abort'];

async function verifyPRGrantExpiry(settings: Awaited<ReturnType<typeof disposablePostgres>>['settings'],
  key: Buffer, isMember: (actor: string) => Promise<boolean>) {
  const grants = await openOAuthGrantStore(settings, key, requireOAuthControlsSchema).finally(() => key.fill(0));
  const token = 'synthetic-pr-expiry-only';
  let identities = 0, resources = 0;
  const identity = oauthAdmission({
    async begin() { throw new Error('Device start is not part of this fixture'); },
    async exchange() { throw new Error('Device exchange is not part of this fixture'); },
    async account(value) {
      assert.ok(value === token);
      identities++;
      return { status: 'verified', id: aliceID, login: 'synthetic' };
    },
  }, grants, [aliceID], isMember, undefined, undefined, {
    binding: () => ({ repositoryId: 14, repository: 'fixture/pr-expiry' }),
    async request() { resources++; throw new Error('An expired grant must not reach transport'); },
  });
  const row = () => sql(settings, async client => (await client.query<{
    grant: Record<string, unknown>; recovery: Record<string, unknown>; version: string;
  }>(`SELECT to_jsonb(g) AS grant, to_jsonb(r) AS recovery, g.xmin::text AS version
      FROM public.c4_oauth_grant g JOIN public.c4_oauth_recovery r USING (account_id)
      WHERE g.account_id = $1`, [aliceID])).rows[0]);
  const counters = () => sql(settings, async client => (await client.query<{ relname: string; ins: number; upd: number; del: number }>(
    `SELECT relname,n_tup_ins::int AS ins,n_tup_upd::int AS upd,n_tup_del::int AS del
     FROM pg_stat_user_tables
     WHERE schemaname = 'public' ORDER BY relname`)).rows);
  const realNow = Date.now;
  try {
    const expires = realNow() + 60_000;
    const { secret, expiresAt, generation } = await grants.commit(aliceID, token, expires);
    confidential.push(token, secret);
    assert.ok(expiresAt > expires);
    const browser = 'synthetic-expiry-browser';
    const session = await identity.recover(browser, secret);
    assert.equal(session.status, 'signed_in');
    assert.equal(identities, 1);
    const settledCounters = async () => {
      // Stats are flushed by the writer backend on activity/idle, not by
      // sleeping in the sampling connection. Wake it with a read-only check.
      await delay(1100, undefined, { signal });
      await grants.searchValidUntil(secret, aliceID, generation);
      return counters();
    };
    const initial = await row();
    const counts = await settledCounters();
    assert.equal(initial.grant.disabled, false);
    assert.ok(counts.some(count => count.relname === 'c4_oauth_grant' && count.ins === 1) &&
      counts.some(count => count.relname === 'c4_oauth_recovery' && count.ins === 1));
    // The clock is scoped to this disposable, pre-HTTPS phase; PostgreSQL and
    // the authenticated stored expiry values are not modified by the fixture.
    Date.now = () => expires;
    const denied = await identity.pullRequestObservation(browser, session.session, secret, 41, isMember, signal);
    assert.equal(denied, undefined);
    assert.equal(identities, 1);
    assert.equal(resources, 0);
    assert.ok(JSON.stringify(await row()) === JSON.stringify(initial), 'PR expiry changed grant or recovery bytes/version');
    assert.deepEqual(await settledCounters(), counts);
    assert.equal(await grants.recover(secret), undefined);
    const ordinary = await row();
    assert.ok(ordinary.grant.disabled === true && ordinary.grant.generation === initial.grant.generation &&
      ordinary.grant.ciphertext !== initial.grant.ciphertext && ordinary.version !== initial.version);
    assert.ok(JSON.stringify(ordinary.recovery) === JSON.stringify(initial.recovery));
    assert.deepEqual(await settledCounters(), counts.map(count =>
      count.relname === 'c4_oauth_grant' ? { ...count, upd: count.upd + 1 } : count));
    await grants.invalidate(secret);
    console.log('PostgreSQL expired PR grant: zero identity/resource calls, zero writes; ordinary recovery performed one lazy disable.');
  } finally {
    Date.now = realNow;
    await identity.close();
    await grants.close();
  }
}

try {
  assert.ok(process.platform === 'linux' && (joined || controlled || prChecks || existingOnly || mode === '--live') && tls && !extra.length);
  if (prChecks) assert.ok(isAbsolute(tls));
  assert.ok(rehearsal === undefined || (controlled && (profileReopen || rehearsal === 'existing' || rehearsal === 'existing-abort')));
  assert.ok(!process.env.NODE_DEBUG);
  const clientId = mode === '--live' ? requireOAuthClientId(process.env.C4_OAUTH_CLIENT_ID) : undefined;
  const cli = process.env.C4_OAUTH_ACCESS_CLI;
  assert.ok(joined || controlled || prChecks || (cli && isAbsolute(cli)));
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
  if (!joined && !controlled && !prChecks && !existingOnly) await mkdir(runtime, { mode: 0o700 });
  const put = (name: string, value = '') => writeFile(join(control, name), value, { flag: 'wx', mode: 0o600 });
  async function waitFor(name: string) {
    for (;;) {
      signal.throwIfAborted();
      assert.ok(!await exists(join(control, 'abort')));
      if (await exists(join(control, name))) return;
      await delay(250, undefined, { signal });
    }
  }
  const run = (file: string, childEnv: NodeJS.ProcessEnv = env, ...args: string[]) =>
    command(process.execPath, [file, ...args], { env: childEnv, signal, timeout: 12_000, maxBuffer: 8_192 });
  const candidate = async () => {
    const result = await run('tests/c4-candidate-id.ts');
    const digest = result.stdout.trim();
    assert.ok(!result.stderr && /^\d+ files: [0-9a-f]{64}$/.test(digest));
    return digest;
  };
  const digest = await candidate();
  async function bound(child: ReturnType<typeof launch>) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
    while (!child.bound()) {
      const stopped = await Promise.race([child.exit.then(() => true), delay(100, false, { signal: bounded })]);
      assert.ok(!stopped);
    }
    return child;
  }
  if (existingOnly) {
    stage = 'approved digest and retained browser eligibility';
    assert.ok(process.env.C4_OAUTH_EXPECTED_CANDIDATE === digest);
    await put('ready', `${mode}\n${digest}\n${spki}\n`);
    console.log(`OAuth existing browser preflight; ${digest}; run ID ${basename(control)}; SPKI ${spki}.`);
    await waitFor('eligible');
    stage = 'start existing-only service without provisioning';
    assert.equal(await candidate(), digest);
    const originalRuntime = await privateDir('C4_OAUTH_ACCESS_DIR');
    const settings = await readDatabaseSettings([originalRuntime, control]);
    assert.equal(settings.port, 4435);
    confidential.push(settings.password);
    const reads = await openOAuthWorkspaceReads(settings);
    const sessions = await reads.list('github-51274745');
    assert.ok(sessions?.length === 1);
    const childEnv = { ...env, C4_DATABASE_FILE: process.env.C4_DATABASE_FILE,
      C4_OAUTH_KEY_FILE: process.env.C4_OAUTH_KEY_FILE, C4_OAUTH_ACCESS_DIR: originalRuntime,
      C4_OAUTH_ACCESS_CLI: cli, C4_OAUTH_EXISTING_CONTROL_DIR: control };
    app = launch(['tests/c4-oauth-controlled.ts', 'queue-existing', originalRuntime], childEnv);
    await bound(app);
    await put('restarted');
    console.log('OAuth direct HTTPS ready for same-browser recovery only.');
    stage = 'one confirmed Alice validation, exact binding and retirement';
    await waitFor('done');
    await app.close();
    assert.deepEqual(app.lines(), ['Existing-state runtime completed.']);
    app = undefined;
    await assertFree(hostedAddress, hostedPort);
    const rows = await sql(settings, async connection => (await connection.query(
      `SELECT account_id::text, session_id, repository_id::text, repository, content, state
       FROM public.c4_oauth_validation ORDER BY ordinal`)).rows);
    assert.deepEqual(rows, [{
      account_id: String(aliceID), session_id: sessions[0].id, repository_id: '1506026676',
      repository: 'dunalduck0/archon-lite-arena-c4', content: 'copilot-validation-v1', state: 'complete',
    }]);
    assert.ok(await candidate() === digest);
  } else {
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
  const pendingUpgrade = await run('src/server/oauth-provision.ts', childEnv, '--upgrade-pending');
  assert.ok(pendingUpgrade.stdout === 'Private OAuth pending upgrade confirmed.\n' && !pendingUpgrade.stderr);
  const controlsUpgrade = await run('src/server/oauth-provision.ts', childEnv, '--upgrade-controls');
  assert.ok(controlsUpgrade.stdout === 'Private OAuth controls upgrade confirmed.\n' && !controlsUpgrade.stderr);
  const reads = await openOAuthWorkspaceReads(fixture.settings);
  const alice = await reads.list('github-51274745');
  const bob = await reads.list('github-371530974');
  assert.ok(alice?.length === 1 && bob?.length === 1 && alice[0].id === bob[0].id);
  const sessionId = alice[0].id;
  if (prChecks) {
    stage = 'read-only PR grant expiry and ordinary lazy disable';
    await verifyPRGrantExpiry(fixture.settings, await readFile(keyFile), reads.isMember);
  }
  if ((controlled || joined) && !rehearsal) {
    const installed = await run('src/server/oauth-provision.ts', childEnv, '--install-memory');
    assert.ok(installed.stdout === 'Private OAuth Memory installation confirmed.\n' && !installed.stderr);
    const empty = await sql(fixture.settings, async connection => {
      await connection.query('BEGIN READ ONLY; SET LOCAL search_path = pg_catalog');
      return readOAuthMemory(connection, { kind: 'list', creator: null, before: null }, `github-${aliceID}`);
    });
    assert.deepEqual(empty, { items: [], next: null });
    const upgraded = await run('src/server/oauth-provision.ts', childEnv, '--upgrade-memory');
    assert.ok(upgraded.stdout === 'Private OAuth Memory receipt upgrade confirmed.\n' && !upgraded.stderr);
    const artifacts = await run('src/server/oauth-provision.ts', childEnv, '--install-artifacts');
    assert.ok(artifacts.stdout === 'Private OAuth artifact installation confirmed.\n' && !artifacts.stderr);
    const dispatch = await run('src/server/oauth-provision.ts', childEnv, '--install-dispatch');
    assert.ok(dispatch.stdout === 'Private OAuth pending dispatch installation confirmed.\n' && !dispatch.stderr);
    await sql(fixture.settings, async client => {
      await client.query('BEGIN');
      await client.query('UPDATE public.c4_session SET title = $2 WHERE id = $1',
        [sessionId, 'Shared Sessions <b>literal</b> 🐈']);
      await client.query(`INSERT INTO public.c4_turn VALUES (1,$1,1,$2,$3,$4,'complete',NULL,NULL,false)`,
        [sessionId, 'github-51274745', 'Shared passage [.*] <b>literal</b> 🐈', 'Shared passage reply']);
      await client.query(`INSERT INTO c4_oauth_memory.c4_note (workspace_id, creator, request_id, revision)
        VALUES (1,$1,'5ecf2df4-3258-41dd-bf1c-f4dc32eb1f24',2)`, [`github-${aliceID}`]);
      await client.query(`INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
        VALUES (1,1,$1,'Synthetic Memory history','Old <b>literal</b> 🐈'),
          (1,2,$1,'Synthetic Memory head','Current <b>literal</b> 🐈')`, [`github-${aliceID}`]);
      await client.query('COMMIT');
    });
  }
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
  if (!joined && !controlled && !prChecks) inspectLiveGrants = async () => (await grantState()).accounts.length > 0;
  const filter = joined ? await isolateHostedApp(control) : undefined;
  const dispatchPhases = () => sql(fixture.settings, async client => (await client.query<{ phase: string }>(
    'SELECT phase FROM c4_oauth_dispatch.attempt ORDER BY ordinal')).rows.map(row => row.phase));
  async function beginJoined(phase: 'joined' | 'joined-ack', replay = false) {
    assert.ok(filter);
    const child = app = launch(['tests/c4-oauth-controlled.ts', phase, runtime], childEnv, {
      filter, mode: phase,
      async observe(expected, id, operation) {
        assert.ok(!replay);
        const readPhase = () => sql(fixture.settings, async client => (await client.query<{ phase: string }>(
          'SELECT phase FROM c4_oauth_dispatch.attempt WHERE attempt_id = $1', [id])).rows[0]?.phase);
        assert.equal(await readPhase(), expected);
        await put(`${phase}-${expected}`);
        const deadline = AbortSignal.any([operation, AbortSignal.timeout(6_000)]);
        while (!await exists(join(control, `${phase}-${expected}-read`))) await delay(50, undefined, { signal: deadline });
        assert.equal(await readPhase(), expected);
      },
    });
    return bound(child);
  }
  async function begin(phase: string) {
    const child = app = launch(controlled || prChecks ? ['tests/c4-oauth-controlled.ts', phase, runtime] : ['src/server/start-hosted.ts'],
      controlled || prChecks ? childEnv : { ...childEnv, C4_OAUTH_CLIENT_ID: clientId,
        C4_OAUTH_ACCESS_CLI: cli, C4_OAUTH_ACCESS_DIR: runtime });
    return bound(child);
  }
  async function ready() {
    const call = http(cert, signal);
    const login = await call('/login');
    assert.ok(login.code === 200 && login.text.includes('Sign in with GitHub'));
    assert.equal((await call(`/api/sessions/${sessionId}`)).code, 401);
    assert.equal((await call(`/api/sessions/${sessionId}/copilot-access`, { method: 'POST' })).code, 401);
    const pr = `/api/sessions/${sessionId}/pr-observation`;
    const anonymous = await call(pr, { method: 'POST', body: '{"number":41}' });
    assert.equal(anonymous.code, 401);
    assert.equal(anonymous.headers['cache-control'], 'private, no-store');
    assert.equal(anonymous.text, '{"error":{"code":"unauthorized"}}');
    assert.equal((await call(pr)).code, 404);
  }

  stage = 'direct HTTPS readiness';
  app = joined ? await beginJoined('joined') :
    await begin(prChecks ? 'pr-checks' : profileReopen ? 'profile-sign-in' : rehearsal ? 'existing-seed' : 'before');
  if (!rehearsal || profileReopen) await ready();
  if (rehearsal && !profileReopen) {
    const ticket = await readFile(join(control, 'seed-ticket'), 'utf8');
    assert.match(ticket, /^[A-Za-z0-9_-]{43}$/);
    confidential.push(ticket);
  } else if ((joined || controlled || prChecks) && !profileReopen) {
    for (const name of prChecks ? ['alice-fixture', 'bob-fixture'] : ['alice-fixture', 'bob-fixture', 'alice-independent-fixture']) {
      const secret = await readFile(join(control, name), 'utf8');
      assert.match(secret, /^[A-Za-z0-9_-]{43}$/);
      confidential.push(secret);
    }
  }
  await put('ready', `${mode}\n${digest}\n${spki}\n${rehearsal ? `${rehearsal}\n` : ''}`);
  console.log(`OAuth direct HTTPS ready on ${origin}; ${digest}; run ID ${basename(control)}; SPKI ${spki}.`);
  if (prChecks) {
    const state = () => sql(fixture.settings, async client => {
      await client.query('BEGIN READ ONLY ISOLATION LEVEL REPEATABLE READ');
      const tables = ['workspace', 'membership', 'session', 'turn', 'cutover', 'oauth_provision',
        'oauth_grant', 'oauth_key_check', 'oauth_recovery', 'oauth_validation', 'oauth_pending'];
      const rows = [];
      for (const name of tables) rows.push((await client.query(
        `SELECT to_jsonb(t) FROM public.c4_${name} t ORDER BY 1`)).rows);
      const counters = (await client.query(`SELECT relname,n_tup_ins,n_tup_upd,n_tup_del
        FROM pg_stat_user_tables WHERE schemaname = 'public' ORDER BY relname`)).rows;
      assert.equal(counters.length, tables.length);
      await client.query('COMMIT');
      return JSON.stringify([rows, counters]);
    });
    const admissions = [aliceID, bobID].map(account => `PR checks admission ${account}.`);
    const verify = (through: number, lines: string[]) => {
      assert.deepEqual(lines.filter(line => admissions.includes(line)).sort(), [...admissions].sort());
      const actions = lines.filter(line => !admissions.includes(line));
      let total = 0;
      for (let number = 41; number <= through; number++) {
        const account = [43, 48].includes(number) ? bobID : aliceID;
        const expected = ['proof', 'PR', ...([41, 42, 43, 46, 48].includes(number) ? ['checks'] : [])]
          .map(kind => `PR checks ${number} ${kind} ${account}.`);
        assert.deepEqual(actions.filter(line => line.startsWith(`PR checks ${number} `)), expected);
        total += expected.length;
      }
      assert.equal(actions.length, total);
    };
    stage = 'stable PR observation rows and counters';
    await waitFor('pr-checks-admitted');
    await delay(1100, undefined, { signal });
    const initial = await state();
    verify(40, app.lines());
    await put('pr-checks-ready');
    await waitFor('pr-checks-read');
    await delay(1100, undefined, { signal });
    assert.ok(await state() === initial, 'Stable observations changed rows or PostgreSQL write counters');
    verify(46, app.lines());
    await put('pr-checks-stable');
    stage = 'observe held PR and checks across requester logout';
    await waitFor('done');
    assert.ok(await exists(join(control, 'pr-released-47')) && await exists(join(control, 'pr-released-48')));
    const signedOut = await grantState();
    assert.ok(signedOut.active && signedOut.bindings === 0 && signedOut.accounts.length === 2);
    assert.ok(await snapshot() === before && await candidate() === digest);
    await app.close();
    verify(48, app.lines());
    app = undefined;
    console.log('PR checks gate: 6 stable reads, 2 withheld, 8 account proofs, 8 PR GETs, 5 checks GETs; no extra activity or stable writes.');
  } else if (joined) {
    stage = 'joined success and positive runtime retirement';
    await waitFor('joined-complete');
    assert.deepEqual(await dispatchPhases(), ['complete']);
    assert.ok(!await exists(join(control, 'copilot-access-ownership')));
    await app.close();
    app = undefined;
    await fixture.restart();
    app = await beginJoined('joined-ack');
    await ready();
    await put('joined-next');
    stage = 'joined lost SDK ACK and positive runtime retirement';
    await waitFor('joined-ambiguous');
    assert.deepEqual(await dispatchPhases(), ['complete', 'ambiguous']);
    assert.ok(!await exists(join(control, 'copilot-access-ownership')));
    assert.ok(app);
    await app.close();
    app = undefined;
    await fixture.restart();
    await beginJoined('joined-ack', true);
    await ready();
    await put('restarted');
    stage = 'protected joined readback with no replay';
    await waitFor('done');
    assert.deepEqual(await dispatchPhases(), ['complete', 'ambiguous']);
    assert.ok(!await exists(join(control, 'copilot-access-ownership')) && await candidate() === digest);
  } else if (profileReopen) {
    const counts = () => sql(fixture.settings, async client => (await client.query(
      `SELECT (SELECT count(*)::int FROM public.c4_oauth_grant WHERE NOT disabled) AS grants,
        (SELECT count(*)::int FROM public.c4_oauth_recovery WHERE expires_ms > $1) AS valid,
        (SELECT count(*)::int FROM public.c4_oauth_validation) AS validations`, [Date.now()])).rows[0]);
    stage = 'product sign-in, persistent recovery issuance and browser exit';
    await waitFor('profile-closed');
    await app.close();
    assert.deepEqual(app.lines().filter(line => line !== 'Profile membership allowed.'), [
      'Profile device started.', 'Profile device exchanged.', `Controlled OAuth identity ${aliceID} 1.`,
    ]);
    app = undefined;
    const stored = { grants: 1, valid: 1, validations: 0 };
    assert.deepEqual(await counts(), stored);
    console.log('Product sign-in issued one active grant and one unexpired recovery; browser closed.');
    stage = 'restart against same provision and refuse implicit admission';
    app = await begin('profile-reopened');
    await ready();
    assert.deepEqual(await counts(), stored);
    await put('restarted');
    await waitFor('profile-unauthorized');
    assert.deepEqual(app.lines(), []);
    await put('profile-recovery-ready');
    stage = 'explicit recovery with fresh account and membership proof';
    await waitFor('recovered');
    const lines = app.lines();
    const membership = 'Profile membership allowed.';
    assert.deepEqual(lines.slice(0, 3), [membership, `Controlled OAuth identity ${aliceID} 1.`, membership]);
    assert.ok(lines.slice(3).every(line => line === membership));
    assert.deepEqual(await counts(), stored);
    console.log('Explicit recovery reached fresh account proof and allowed membership; zero validations or sends.');
    await put('profile-recovery-ok');
    await waitFor('done');
    await app.close();
    assert.ok(app.lines().slice(3).every(line => line === membership));
    app = undefined;
    assert.deepEqual(await counts(), { grants: 1, valid: 0, validations: 0 });
    assert.equal(await snapshot(), before);
    assert.equal(await candidate(), digest);
  } else if (rehearsal) {
    const rows = () => sql(fixture.settings, async connection => (await connection.query(
      `SELECT account_id::text, session_id, generation::text, repository_id::text, repository, content, state
       FROM public.c4_oauth_validation ORDER BY ordinal`)).rows);
    stage = 'retain only Alice synthetic recovery and restart the same provision';
    await waitFor('seeded');
    await app.close();
    assert.deepEqual(app.lines(), []);
    app = undefined;
    await rm(join(control, 'seed-ticket'));
    const stored = await grantState();
    assert.deepEqual(stored.accounts, [String(aliceID)]);
    assert.ok(stored.active && stored.bindings === 1);
    await fixture.restart();
    assert.deepEqual(await grantState(), stored);
    assert.deepEqual(await rows(), []);
    app = await begin('existing');
    await ready();
    await put('restarted');
    stage = 'verify absent recovery did not dispatch to the provider';
    await waitFor('existing-absent');
    assert.deepEqual(app.lines(), []);
    assert.deepEqual(await rows(), []);
    await put('absent-ok');
    if (rehearsal === 'existing-abort') {
      await waitFor('existing-stop');
      assert.deepEqual(app.lines(), []);
      assert.deepEqual(await rows(), []);
    } else {
      stage = 'one explicit Alice submission with an ambiguous acknowledgment';
      await waitFor('existing-result');
      assert.deepEqual(await rows(), [{
        account_id: String(aliceID), session_id: sessionId, generation: stored.generations[0],
        repository_id: '1506026676', repository: 'dunalduck0/archon-lite-arena-c4',
        content: 'copilot-validation-v1', state: 'complete',
      }]);
      assert.deepEqual(app.lines().filter(line => line.startsWith('Controlled SDK ')), runtimeSequence('queue', aliceID));
      assert.ok(app.lines().every(line => runtimeSequence('queue', aliceID).includes(line) ||
        /^Controlled OAuth identity 51274745 [1-9]\d*\.$/.test(line)));
    }
    await waitFor('done');
    await app.close();
    app = undefined;
    assert.deepEqual(await grantState(), stored);
    assert.ok(await snapshot() === before && await candidate() === digest);
    assert.ok(!await exists(join(control, 'copilot-access-ownership')));
    console.log(rehearsal === 'existing-abort' ? 'Existing-state abort: zero provider calls, validation rows and sends.'
      : 'Existing-state rehearsal: absent recovery made zero provider calls; one Alice row, send and retirement; Bob absent.');
  } else if (controlled) {
    const accounts = [String(aliceID), String(bobID)];
    const sdkLines = (lines: string[]) => lines.filter(line => line.startsWith('Controlled SDK '));
    const repositoryLines = (lines: string[]) => lines.filter(line => line.startsWith('Controlled OAuth repository '));
    const prLines = (lines: string[]) => lines.filter(line => line.startsWith('Controlled OAuth PR '));
    const onlyExpectedCalls = (lines: string[]) => assert.ok(lines.every(line =>
      /^Controlled (?:OAuth (?:identity|repository) (?:51274745|371530974) [1-9]\d*|SDK (?:queue|probe) (?:started|sent|disposed|retired) \d+)\.$/.test(line) ||
      /^Controlled OAuth PR (?:51274745|371530974) [1-4] 4[1-6] proof [1-9]\d*\.$/.test(line) ||
      /^Controlled fixed (?:queue select|queue slot|probe slot)\.$/.test(line) ||
      ['account-verified', 'runtime-completed', 'runtime-credential-source-unproven'].some(state => line === accessStage(state))));
    const verifyMetadata = (lines: string[]) => {
      assert.deepEqual(repositoryLines(lines), [[aliceID, 1], [bobID, 1], [aliceID, 2], [bobID, 2]]
        .map(([account, count]) => `Controlled OAuth repository ${account} ${count}.`));
      for (const [i, line] of lines.entries()) {
        const match = /^Controlled OAuth repository (\d+) \d+\.$/.exec(line);
        if (match) assert.match(lines[i - 1], new RegExp(`^Controlled OAuth identity ${match[1]} [1-9]\\d*\\.$`));
      }
    };
    const validations = () => sql(fixture.settings, async connection => (await connection.query(
      `SELECT account_id::text, session_id, generation::text, repository_id::text, repository, content, state
       FROM public.c4_oauth_validation ORDER BY ordinal`)).rows);
    stage = 'synthetic browser admission with no implicit send';
    await waitFor('admitted');
    const admitted = await grantState();
    assert.deepEqual(admitted.accounts, accounts);
    assert.ok(admitted.active && admitted.bindings === 3);
    assert.deepEqual(await validations(), []);
    assert.deepEqual(sdkLines(app.lines()), []);
    assert.deepEqual(repositoryLines(app.lines()), []);
    const recoveryLifetimes = await sql(fixture.settings, async connection => (await connection.query<{ remaining: number }>(
      'SELECT (expires_ms - $1)::float8 AS remaining FROM public.c4_oauth_recovery', [Date.now()])).rows);
    assert.ok(recoveryLifetimes.length === 3 && recoveryLifetimes.every(({ remaining }) =>
      remaining <= 7 * 86_400_000 && remaining > 7 * 86_400_000 - 240_000));
    await Promise.all(['alice-fixture', 'bob-fixture'].map(name => rm(join(control, name))));
    const pending = () => sql(fixture.settings, async connection => (await connection.query(
      `SELECT account_id::text, session_id, repository_id::text, repository, content, state, ordinal::text, version::text
       FROM public.c4_oauth_pending WHERE request_id <> $1 ORDER BY ordinal`, [dispatchReadbackId])).rows);
    const expectedPending = (state: string, version: string) => [{
      account_id: String(aliceID), session_id: sessionId, repository_id: '1506026676',
      repository: 'dunalduck0/archon-lite-arena-c4', content: 'Pending <b>literal</b> 🐈', ordinal: '1', state, version,
    }];
    const admissionCalls = app.lines();
    assert.deepEqual(admissionCalls, ['Controlled fixed queue select.',
      ...[aliceID, bobID].map(account => `Controlled OAuth identity ${account} 1.`)]);
    assert.deepEqual(await pending(), []);
    const memoryState = () => sql(fixture.settings, async connection => {
      const state = [];
      for (const table of ['c4_note', 'c4_note_revision']) {
        state.push((await connection.query(`SELECT to_jsonb(t) FROM c4_oauth_memory.${table} t ORDER BY 1`)).rows);
      }
      state.push((await connection.query('SELECT last_value, is_called FROM c4_oauth_memory.c4_note_id_seq')).rows);
      state.push((await connection.query('SELECT encode(digest, \'hex\'), account_id, expires_ms FROM public.c4_oauth_recovery ORDER BY digest')).rows);
      return JSON.stringify(state);
    });
    const memoryOriginal = await memoryState();
    const assertMemoryOnly = async (pendingState: unknown, unchanged: string) => {
      assert.ok(await memoryState() === unchanged);
      assert.deepEqual(await grantState(), admitted);
      assert.deepEqual(await pending(), pendingState);
      assert.deepEqual(await validations(), []);
      assert.deepEqual(app?.lines(), admissionCalls);
      assert.ok((await readdir(runtime)).length === 0 && !await exists(join(control, 'copilot-access-ownership')));
    };
    const artifactState = () => sql(fixture.settings, async connection => {
      await connection.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL search_path = pg_catalog');
      await requireOAuthArtifacts(connection);
      const { rows } = await connection.query(`SELECT to_jsonb(a) AS row
        FROM c4_oauth_artifacts.c4_artifact a ORDER BY ordinal`);
      const sequence = await connection.query('SELECT last_value, is_called FROM c4_oauth_artifacts.c4_artifact_ordinal_seq');
      await connection.query('COMMIT');
      return { rows, sequence: sequence.rows };
    });
    stage = 'artifact empty proof, fixture-only seed and explicit member reads';
    await waitFor('artifacts-empty');
    assert.deepEqual(await artifactState(), { rows: [], sequence: [{ last_value: '1', is_called: false }] });
    await assertMemoryOnly([], memoryOriginal);
    const secondArtifactSession = 'artifactFixtureSession02';
    const literalArtifact = '<img src="/artifact-must-not-fetch">\thttps://example.invalid/path\n/absolute/path';
    const unsafeArtifact = 'ghp_' + 'f'.repeat(24);
    confidential.push(literalArtifact, unsafeArtifact, 'Artifact <b>literal</b>');
    const artifactDiagnosticsSince = new Date().toISOString();
    await sql(fixture.settings, async connection => {
      await connection.query('INSERT INTO public.c4_session VALUES ($1,1,$2,$3)',
        [secondArtifactSession, 'Disposable artifact navigation', `github-${aliceID}`]);
      await connection.query(`INSERT INTO c4_oauth_artifacts.c4_artifact (workspace_id, session_id, id, author, title, body)
        SELECT 1, $1, ('13d016bf-3781-48cb-8452-' || lpad(i::text, 12, '0'))::uuid,
          $2, 'Artifact <b>literal</b> ' || i, CASE WHEN i = 20 THEN $4 ELSE $3 END
        FROM generate_series(1,21) AS i ORDER BY i`, [sessionId, `github-${aliceID}`, literalArtifact, unsafeArtifact]);
    });
    const seededArtifacts = await artifactState();
    const seededWorkspace = await snapshot();
    assert.equal(seededArtifacts.rows.length, 21);
    await put('artifacts-seeded');
    await waitFor('artifacts-checked');
    assert.deepEqual(await artifactState(), seededArtifacts);
    assert.ok(await snapshot() === seededWorkspace);
    await assertMemoryOnly([], memoryOriginal);
    const artifactDiagnostics = fixture.diagnostics(artifactDiagnosticsSince);
    assert.ok(confidential.every(value => !artifactDiagnostics.includes(value)));
    await sql(fixture.settings, connection =>
      connection.query('DELETE FROM public.c4_session WHERE id = $1', [secondArtifactSession]));
    assert.ok(await snapshot() === before);
    const memoryRows = () => sql(fixture.settings, async connection => (await connection.query(
      `SELECT n.id, n.creator, n.revision AS head, r.revision, r.title, r.body, r.request_id IS NOT NULL AS receipt
        FROM c4_oauth_memory.c4_note n JOIN c4_oauth_memory.c4_note_revision r ON n.id = r.note_id
        ORDER BY n.id, r.revision`)).rows);
    const originalRows = await memoryRows();
    const createRow = { id: 2, creator: `github-${aliceID}`, head: 1, revision: 1,
      title: 'Synthetic browser note', body: 'Created <b>literal</b> 🐈', receipt: false };
    await put('access-ready');
    stage = 'explicit browser Create without provider or execution effects';
    await waitFor('memory-created');
    const memoryBefore = await memoryState();
    assert.notEqual(memoryBefore, memoryOriginal);
    assert.deepEqual(await memoryRows(), [...originalRows, createRow]);
    assert.ok(await snapshot() === before);
    await assertMemoryOnly([], memoryBefore);
    await put('memory-created-checked');
    stage = 'explicit member Sessions and Memory reads before the Claim';
    await waitFor('memory-before');
    assert.ok(await snapshot() === before);
    await assertMemoryOnly([], memoryBefore);
    await put('memory-before-checked');
    stage = 'pending acknowledgment loss, claim transfer and author-only readback';
    await waitFor('claim-transferred');
    assert.equal((await reads.read(alice[0].claimant, sessionId))?.claimant, `github-${bobID}`);
    assert.deepEqual(await grantState(), admitted);
    assert.deepEqual(await validations(), []);
    assert.deepEqual(await pending(), expectedPending('pending', '1'));
    assert.deepEqual(app.lines(), admissionCalls);
    stage = 'explicit member Sessions and Memory reads after the Claim';
    const afterClaim = await snapshot();
    await put('claim-checked');
    await waitFor('memory-after');
    assert.ok(await snapshot() === afterClaim);
    await assertMemoryOnly(expectedPending('pending', '1'), memoryBefore);
    await put('memory-after-checked');
    stage = 'nonholder revision, stale conflict and confirmed original receipt';
    await waitFor('memory-saved');
    const memoryAfter = await memoryState();
    assert.deepEqual(await memoryRows(), [
      ...originalRows.map(row => ({ ...row, head: 4 })),
      { id: 1, creator: `github-${aliceID}`, head: 4, revision: 3,
        title: 'Synthetic revision three', body: 'Nonholder <i>literal</i> 🐈', receipt: true },
      { id: 1, creator: `github-${aliceID}`, head: 4, revision: 4,
        title: 'Synthetic revision four', body: 'Acknowledgment lost', receipt: true },
      createRow,
    ]);
    assert.ok(await snapshot() === afterClaim && memoryAfter !== memoryBefore);
    await assertMemoryOnly(expectedPending('pending', '1'), memoryAfter);
    await sql(fixture.settings, client => client.query(`WITH fixture AS (
      INSERT INTO c4_oauth_memory.c4_note (workspace_id, creator, request_id, revision)
        SELECT 1, CASE WHEN n % 6 = 0 THEN $1 ELSE $2 END, gen_random_uuid(), 1
        FROM generate_series(1,27) n RETURNING id, creator)
      INSERT INTO c4_oauth_memory.c4_note_revision (note_id, revision, actor, title, body)
        SELECT id, 1, creator, 'Paired query ' || id, 'Exact [.*] 🐈' FROM fixture`,
    [`github-${aliceID}`, `github-${bobID}`]));
    const queryFixture = await memoryState();
    await put('memory-saved-checked');
    stage = 'explicit filtered Memory pagination and retirement of obsolete browser reads';
    await waitFor('memory-query-checked');
    assert.ok(await snapshot() === afterClaim);
    await assertMemoryOnly(expectedPending('pending', '1'), queryFixture);
    await put('memory-query-durable');
    stage = 'one confirmed Stop with dropped HTTP response and no external effects';
    await waitFor('control-stopped');
    stage = 'verify durable Stop, unchanged ownership and no external effects before acknowledging';
    assert.deepEqual(await pending(), expectedPending('stopped', '2'));
    assert.equal((await reads.read(alice[0].claimant, sessionId))?.claimant, `github-${bobID}`);
    assert.deepEqual(await grantState(), admitted);
    assert.deepEqual(await validations(), []);
    assert.deepEqual(app.lines(), admissionCalls);
    await put('controls-checked');
    stage = 'confirmed Stop readback, Resume and return of the original claim';
    await waitFor('claim-returned');
    assert.ok(await snapshot() === before);
    assert.deepEqual(await grantState(), admitted);
    assert.deepEqual(await validations(), []);
    assert.deepEqual(await pending(), expectedPending('pending', '3'));
    assert.deepEqual(app.lines(), admissionCalls);
    await put('pending-checked');
    stage = 'redacted browser readback from seeded dispatch phases';
    const attemptId = randomUUID();
    // Projection fixture only: no worker, send intent or author runtime is started.
    await sql(fixture.settings, async connection => {
      const { rowCount } = await connection.query(`WITH fixture AS (
        INSERT INTO public.c4_oauth_pending
          (account_id, request_id, session_id, repository_id, repository, content, state, version)
        SELECT account_id, $1::uuid, session_id, repository_id, repository, 'Synthetic dispatch projection', 'pending', 1
        FROM public.c4_oauth_pending WHERE ordinal = 1 RETURNING ordinal)
        INSERT INTO c4_oauth_dispatch.attempt (ordinal, generation, phase, attempt_id)
        SELECT ordinal, $2::uuid, 'claimed', $3::uuid FROM fixture`, [dispatchReadbackId, admitted.generations[0], attemptId]);
      assert.equal(rowCount, 1);
    });
    await put('dispatch-claimed');
    await waitFor('dispatch-claimed-read');
    await sql(fixture.settings, async connection => {
      assert.equal((await connection.query(`UPDATE c4_oauth_dispatch.attempt SET phase = 'ambiguous'
        WHERE attempt_id = $1 AND phase = 'claimed'`, [attemptId])).rowCount, 1);
    });
    await put('dispatch-ambiguous');
    await waitFor('dispatch-ambiguous-read');
    assert.deepEqual(await validations(), []);
    assert.deepEqual(app.lines(), admissionCalls);
    await put('dispatch-readback-checked');
    const dispatchPhase = () => sql(fixture.settings, async connection => (await connection.query<{ phase: string }>(
      'SELECT phase FROM c4_oauth_dispatch.attempt WHERE attempt_id = $1', [attemptId])).rows.map(row => row.phase));
    stage = 'explicit PR observations isolated from metadata, grant changes and fixed sends';
    const prState = async () => {
      const store = await sql(fixture.settings, async connection => (await connection.query(
        `SELECT 'grant' AS kind, to_jsonb(g) AS row FROM public.c4_oauth_grant g
         UNION ALL SELECT 'recovery', to_jsonb(r) FROM public.c4_oauth_recovery r
         UNION ALL SELECT 'dispatch', to_jsonb(d) FROM c4_oauth_dispatch.attempt d ORDER BY 1, 2`)).rows);
      return JSON.stringify([await snapshot(), await memoryState(), await artifactState(),
        await pending(), await validations(), store]);
    };
    const writes = () => sql(fixture.settings, async connection => JSON.stringify((await connection.query(
      `SELECT schemaname, relname, n_tup_ins, n_tup_upd, n_tup_del FROM pg_stat_user_tables ORDER BY 1, 2`)).rows));
    await delay(1100, undefined, { signal });
    const [beforePR, beforePRWrites] = await Promise.all([prState(), writes()]);
    await put('pr-ready');
    await waitFor('pr-checked');
    await delay(1100, undefined, { signal });
    assert.ok(await prState() === beforePR, 'Observation changed product rows');
    assert.ok(await writes() === beforePRWrites, 'Observation changed write counters');
    const expectedPR = [[aliceID, 1, 41, 2], [bobID, 1, 42, 2], [aliceID, 2, 43, 3], [aliceID, 3, 44, 4],
      [aliceID, 4, 45, 5]].map(([account, count, number, proof]) => `Controlled OAuth PR ${account} ${count} ${number} proof ${proof}.`);
    const observation = app.lines().slice(admissionCalls.length);
    const identity = (account: number, count: number) => `Controlled OAuth identity ${account} ${count}.`;
    assert.deepEqual(observation, [
      identity(aliceID, 2), expectedPR[0], identity(bobID, 2), expectedPR[1], identity(aliceID, 3), expectedPR[2],
      identity(aliceID, 4), expectedPR[3], identity(aliceID, 5), expectedPR[4], identity(aliceID, 6), identity(aliceID, 7),
    ]);
    assert.ok(await exists(join(control, 'pr-wrong-proof-used')) && await exists(join(control, 'pr-failed-proof-used')));
    console.log('PR observation: five admitted reads, two rejected account proofs, zero changes to product rows or write counters.');
    await put('pr-verified');
    stage = 'both accepted bindings, probe exclusion and confirmed retirement';
    await waitFor('validations-complete');
    const expected = [aliceID, bobID].map((account, i) => ({
      account_id: String(account), session_id: sessionId, generation: admitted.generations[i],
      repository_id: '1506026676', repository: 'dunalduck0/archon-lite-arena-c4',
      content: 'copilot-validation-v1', state: 'complete',
    }));
    assert.deepEqual(await validations(), expected);
    const calls = [...runtimeSequence('probe', bobID).filter(line => !line.includes(' sent ')),
      ...runtimeSequence('queue', aliceID), ...runtimeSequence('probe', aliceID),
      ...runtimeSequence('queue', bobID)];
    assert.deepEqual(sdkLines(app.lines()), calls);
    assert.ok(app.lines().includes('Controlled fixed queue slot.') && app.lines().includes('Controlled fixed probe slot.'));
    assert.ok(await exists(join(control, 'metadata-released')), 'Held metadata did not reach provider release');
    assert.ok(await exists(join(control, 'pr-released')), 'Held PR did not reach provider release');
    const trace = app.lines();
    const lastPR = prLines(trace).at(-1);
    const heldProof = new RegExp(`^Controlled OAuth PR ${bobID} 2 46 proof ([1-9]\\d*)\\.$`).exec(lastPR ?? '');
    assert.ok(heldProof && lastPR, 'Held PR GET did not follow one verified account proof in its own request');
    assert.deepEqual(prLines(trace), [...expectedPR, lastPR]);
    const heldPRIndex = trace.indexOf(lastPR);
    const proofIndex = trace.indexOf(identity(bobID, Number(heldProof[1])));
    assert.ok(proofIndex >= 0 && proofIndex < heldPRIndex);
    onlyExpectedCalls(app.lines());
    verifyMetadata(app.lines());
    const intervening = trace.slice(proofIndex + 1, heldPRIndex);
    const queueSelections = intervening.filter(line => line === 'Controlled fixed queue select.').length;
    console.log(`Held PR observation: one correlated Bob proof before GET; ${intervening.length} intervening lines (${queueSelections} queue selections).`);
    assert.ok((await readdir(runtime)).length === 0 && !await exists(join(control, 'copilot-access-ownership')));
    await app.close();
    assert.deepEqual(sdkLines(app.lines()), calls);
    onlyExpectedCalls(app.lines());
    verifyMetadata(app.lines());
    app = undefined;

    stage = 'same-volume PostgreSQL and application restart';
    await fixture.restart();
    assert.deepEqual(await validations(), expected);
    assert.deepEqual(await dispatchPhase(), ['ambiguous']);
    assert.deepEqual(await pending(), expectedPending('pending', '3'));
    assert.deepEqual(await artifactState(), seededArtifacts);
    app = await begin('after');
    await ready();
    await put('restarted');
    stage = 'recovery at restart, eight hours and 24 hours, with no replay';
    await waitFor('done');
    assert.deepEqual(await artifactState(), seededArtifacts);
    const recoveryCalls = [1, 2, 3, 4].map(count => `Controlled OAuth identity ${aliceID} ${count}.`);
    assert.deepEqual(app.lines(), recoveryCalls);
    assert.deepEqual(await validations(), expected);
    assert.deepEqual(await pending(), expectedPending('stopped', '4'));
    assert.deepEqual(await dispatchPhase(), ['ambiguous']);
    const signedOut = await grantState();
    assert.deepEqual(signedOut, { ...admitted, bindings: 0 });
    assert.ok(await snapshot() === before && await candidate() === digest);
    await app.close();
    assert.deepEqual(app.lines(), recoveryCalls);
    app = undefined;
  } else {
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
    await app.close();
    assert.deepEqual(app.lines(), []);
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
    const expected: string[] = [];
    const match = () => assert.ok(JSON.stringify(app?.lines()) === JSON.stringify(expected));
    match();
    await put('access-ready');
    for (const [label, account] of [['alice', aliceID], ['bob', bobID]] as const) {
      stage = `serial access and confirmed retirement for ${account}`;
      await waitFor(`access-${label}`);
      expected.push(...liveSequence);
      match();
      assert.ok((await readdir(runtime)).length === 0);
      console.log(`OAuth Copilot access ${account}: exact account, explicit-source gate, completed, locally retired.`);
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
  }
  }
} catch (error) {
  const where = error instanceof Error ? /c4-(?:oauth-supervisor|hosted-support)\.ts:\d+/.exec(error.stack ?? '')?.[0] : undefined;
  const reason = error instanceof Error && error.message === 'Child did not exit cleanly' ? ' Child did not exit cleanly.' : '';
  console.error(`OAuth supervisor failed or stopped pending at ${stage}${where ? ` (${where})` : ''}.${reason}`);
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
    } else if (root && (controlled || joined) && await exists(join(root, 'copilot-access-ownership'))) {
      console.error('OAuth controlled ownership remains fenced; private run retained.');
      process.exitCode = 1;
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
if (!process.exitCode) console.log(existingOnly ? 'OAuth existing-only supervisor passed; original PostgreSQL and recovery preserved.' : retain
  ? 'OAuth supervisor passed; app stopped and private grant state preserved on Ubuntu.'
  : 'OAuth supervisor passed; owned app, database, volume and private run removed.');
