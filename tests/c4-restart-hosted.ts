import assert from 'node:assert/strict';
import { createHash, X509Certificate } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { fixtureFirst, fixtureFollowUp, offlineBrowserSecrets, offlinePrompt, offlineTitle } from './c4-hosted-inputs.ts';
import { http, importPending, launchHosted, origin, seedPending, token } from './c4-hosted-support.ts';
import { assertFree, disposablePostgres, inspectWorkspace } from './c4-postgres.ts';

const abort = new AbortController();
const restart = Promise.withResolvers<void>();
const stop = () => abort.abort();
const checkpoint = () => restart.resolve();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.on('SIGUSR1', checkpoint);
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]);
let owned: Awaited<ReturnType<typeof launchHosted>> | undefined;
let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
let stage = 'private fixtures';
let restarted = false;
const confidential = [...Object.values(offlineBrowserSecrets), offlinePrompt, offlineTitle, fixtureFirst, fixtureFollowUp];

try {
  const [mode, tls] = process.argv.slice(2);
  const offline = mode === '--offline';
  assert.ok((offline || mode === '--live') && tls && isAbsolute(tls), 'specify a mode and private TLS directory');
  await assertFree(hostedAddress, hostedPort);
  const cert = await readFile(join(tls, 'cert.pem'));
  const spki = createHash('sha256').update(new X509Certificate(cert).publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const fixture = db = await disposablePostgres();
  confidential.push(fixture.settings.password);
  const runtime = process.env.C4_RUNTIME_DIR;
  const identities = offline ? offlineBrowserSecrets :
    JSON.parse(await readFile(join(tls, 'identities.json'), 'utf8')) as { alice: string; bob: string };
  if (!offline) {
    assert.ok(runtime && isAbsolute(runtime) && process.env.C4_COPILOT_AUTH_SOURCE === 'arena-existing');
    assert.deepEqual(await readdir(runtime), []);
    confidential.push(identities.alice, identities.bob);
  }
  const launch = () => launchHosted(offline ? ['tests/c4-hosted-fixture.ts', tls] : ['src/server/start-hosted.ts'],
    { ...process.env, C4_DATABASE_FILE: fixture.settingsFile, C4_TLS_CERT_FILE: join(tls, 'cert.pem'),
      C4_TLS_KEY_FILE: join(tls, 'key.pem'), C4_BROWSER_IDENTITIES_FILE: join(tls, 'identities.json') }, signal);
  await seedPending(fixture);
  await importPending(fixture, tls, signal);
  const call = http(cert, signal);
  const write = (path: string, body: object, cookie?: string) =>
    call(path, { method: 'POST', body: JSON.stringify(body), cookie });
  const sessions = '/api/sessions';
  async function authenticatedRead() {
    assert.equal((await call(sessions)).code, 401);
    const cookie = token(await write('/api/login', { secret: identities.alice }));
    confidential.push(cookie.slice('__Host-c4='.length));
    const result = await call(sessions, { cookie });
    assert.equal(result.code, 200);
    assert.equal((await write('/api/logout', {}, cookie)).code, 200);
    return JSON.parse(result.text);
  }

  stage = 'own initial bind and authenticated readiness';
  owned = await launch();
  const initial = await inspectWorkspace(fixture.settings);
  assert.equal(initial.sessions.length, 1);
  assert.deepEqual(initial.turns.map(turn => turn.status), ['complete', 'failed']);
  assert.equal(initial.turns[1].failure, 'interrupted');
  assert.deepEqual(await authenticatedRead(), initial.sessions);
  console.log(`${offline ? 'Offline' : 'Live'} direct HTTPS ready on ${origin}; SPKI ${spki}; supervisor PID ${process.pid}.`);
  stage = 'await browser checkpoint';
  const waitForStop = (label: string) => delay(300_000, undefined, { signal, ref: false }).then(() => { throw new Error(label); });
  await Promise.race([restart.promise, waitForStop('Checkpoint timeout')]);
  stage = 'independent relational checkpoint';
  const saved = await inspectWorkspace(fixture.settings);
  assert.equal(saved.sessions.length, 2);
  assert.deepEqual(saved.sessions.find(row => row.id === initial.sessions[0].id), initial.sessions[0]);
  const added = saved.sessions.find(row => row.id !== initial.sessions[0].id);
  assert.ok(added?.title === offlineTitle && added.claimant === 'bob');
  assert.deepEqual(saved.turns.filter(turn => turn.session_id !== added.id), initial.turns);
  const turns = saved.turns.filter(turn => turn.session_id === added.id);
  if (offline) assert.deepEqual(turns.map(turn =>
    [turn.position, turn.author, turn.status, turn.prompt, turn.reply]), [
    [1, 'alice', 'complete', fixtureFirst, 'alice accepted'],
    [2, 'alice', 'complete', fixtureFollowUp, `alice remembered ${fixtureFirst}`],
  ]);
  else {
    assert.deepEqual(turns.map(turn => [turn.position, turn.author, turn.status]), [[1, 'alice', 'complete'], [2, 'alice', 'complete']]);
    const match = /^c4-[a-f0-9]{24}$/.exec(turns[0].reply ?? '');
    assert.ok(match);
    confidential.push(...turns.flatMap(turn => [turn.prompt, turn.reply ?? '']).filter(Boolean));
    assert.ok(turns[0].prompt.includes(match[0]) && !turns[1].prompt.includes(match[0]));
    assert.equal(turns[1].reply, match[0]);
    const files = await readdir(runtime!, { recursive: true });
    console.log(`Scoped disposable CLI event logs: ${files.some(file => file.endsWith('.jsonl')) ? 'observed' : 'not observed'}.`);
  }

  stage = 'graceful app and PostgreSQL restart on same volume';
  await owned.close();
  if (!offline) assert.deepEqual(await readdir(runtime!), []);
  owned.assertQuiet(confidential);
  owned = undefined;
  await assertFree(hostedAddress, hostedPort);
  await fixture.restart();
  assert.deepEqual(await inspectWorkspace(fixture.settings), saved);
  if (!offline) assert.deepEqual(await readdir(runtime!), []);
  owned = await launch();
  assert.deepEqual(await authenticatedRead(), saved.sessions);
  assert.deepEqual(await inspectWorkspace(fixture.settings), saved);
  restarted = true;
  console.log('Restart bound; two sessions, imported ordered history and claimant survived. Stop after browser acceptance.');
  await waitForStop('Supervisor timeout');
} catch {
  if (!abort.signal.aborted || !restarted) {
    console.error(`Hosted supervisor stopped at ${stage}.`);
    process.exitCode = 1;
  }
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
    try { db?.assertQuiet(confidential); } finally { await db?.close(); }
  } catch {
    console.error('Hosted supervisor could not confirm disposable PostgreSQL cleanup.');
    process.exitCode = 1;
  }
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  process.removeListener('SIGUSR1', checkpoint);
}
