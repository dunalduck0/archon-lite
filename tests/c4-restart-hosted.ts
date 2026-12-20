import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { watch } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { request } from 'node:https';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { hostedConfig } from '../src/server/hosted-config.ts';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { assertFree, disposablePostgres, inspectTranscript } from './c4-postgres.ts';

const origin = `https://${hostedAddress}:${hostedPort}`;
const abort = new AbortController();
const restart = Promise.withResolvers<void>();
const stop = () => abort.abort();
const checkpoint = () => restart.resolve();
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
process.on('SIGUSR1', checkpoint);
const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(300_000)]);
let owned: Awaited<ReturnType<typeof launch>> | undefined;
let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
let stage = 'private fixtures';
let restarted = false;
let confidential: string[] = [];

async function launch() {
  signal.throwIfAborted();
  const child = spawn(process.execPath, ['src/server/start-hosted.ts'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostics = '';
  let oversized = false;
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => {
    if (diagnostics.length + chunk.length > 64 * 1024) oversized = true;
    else diagnostics += chunk;
  });
  const childExit = Promise.withResolvers<number | null>();
  child.once('error', () => childExit.resolve(null));
  child.once('exit', code => childExit.resolve(code));
  const output = createInterface({ input: child.stdout });
  const bound = Promise.withResolvers<void>();
  output.on('line', line => { if (line === origin) bound.resolve(); });
  const kill = (kind: NodeJS.Signals) => {
    if (!child.pid) return;
    try { process.kill(-child.pid, kind); } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'ESRCH') throw error;
    }
  };
  const close = async () => {
    child.kill('SIGTERM');
    const outcome = await Promise.race([childExit.promise.then(code => ({ code })), delay(20_000, undefined, { ref: false })]);
    if (!outcome) {
      kill('SIGKILL');
      await childExit.promise;
      throw new Error('Server required forced termination');
    }
    if (outcome.code !== 0) throw new Error('Server did not exit cleanly');
  };
  try {
    await Promise.race([
      bound.promise,
      childExit.promise.then(() => { throw new Error('Server exited before bind'); }),
      delay(8_000, undefined, { signal, ref: false }).then(() => { throw new Error('Bind deadline'); }),
    ]);
    return { close, assertQuiet(values: string[]) {
      assert.ok(!oversized && values.every(value => value && !diagnostics.includes(value)),
        'App diagnostics must not contain secrets or transcript text');
    } };
  } catch (error) {
    await close();
    throw error;
  } finally {
    output.close();
  }
}

try {
  await assertFree(hostedAddress, hostedPort);
  db = await disposablePostgres();
  process.env.C4_DATABASE_FILE = db.settingsFile;
  const { cert, database, runtime, secret } = await hostedConfig();
  confidential = [secret, database.password];
  assert.equal(await inspectTranscript(database), undefined, 'supervisor only accepts a fresh disposable database');
  assert.deepEqual(await readdir(runtime), [], 'supervisor only accepts disposable empty runtime');
  console.log('Qualified PostgreSQL 17: rootless, authenticated loopback only, private volume, effective 512 MiB cap.');
  function call(path: string, method: 'GET' | 'POST' = 'GET', cookie?: string) {
    return new Promise<{ code: number; body: string; cookie?: string }>((resolve, reject) => {
      const body = method === 'POST' ? JSON.stringify({ secret }) : undefined;
      const req = request(`${origin}${path}`, {
        method, ca: cert, agent: false, signal: AbortSignal.any([signal, AbortSignal.timeout(3_000)]),
        headers: {
          ...(body ? { Origin: origin, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
          ...(cookie ? { Cookie: cookie } : {}),
        },
      }, res => {
        const chunks: Buffer[] = [];
        res.on('data', chunk => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () => resolve({ code: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8'),
          cookie: res.headers['set-cookie']?.[0]?.split(';')[0] }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }
  async function authenticatedRead() {
    const loginPage = await call('/');
    assert.equal(loginPage.code, 200);
    assert.match(loginPage.body, /Sign in to Archon-Lite/);
    assert.equal((await call('/api/conversation')).code, 401);
    const login = await call('/api/login', 'POST');
    assert.equal(login.code, 200);
    assert.ok(login.cookie);
    const read = await call('/api/conversation', 'GET', login.cookie);
    assert.equal(read.code, 200);
    return JSON.parse(read.body);
  }

  stage = 'own initial bind and authenticated readiness';
  owned = await launch();
  // Bootstrap authentication precedes browser login: there is only one active
  // token and the browser obtains its own as the next operator.
  assert.deepEqual((await authenticatedRead()).messages, []);
  console.log(`Hosted acceptance ready on ${origin}. At the browser checkpoint signal this supervisor with SIGUSR1 (PID ${process.pid}).`);
  stage = 'wait for restart signal';
  await Promise.race([restart.promise, delay(300_000, undefined, { signal, ref: false }).then(() => { throw new Error('Checkpoint timeout'); })]);
  stage = 'independent settled PostgreSQL inspection';
  const saved = await inspectTranscript(database);
  assert.ok(saved);
  assert.deepEqual(saved.payload.messages.map(entry => entry.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(saved.payload.pending, false);
  assert.equal(saved.payload.error, null);
  assert.equal(saved.source_digest, null);
  confidential.push(...saved.payload.messages.map(entry => entry.text));
  const digest = createHash('sha256').update(JSON.stringify(saved)).digest('hex');
  console.log(`PostgreSQL checkpoint: ${saved.payload.messages.length} committed messages, SHA-256 ${digest}.`);
  const files = await readdir(runtime, { recursive: true });
  console.log(`Scoped disposable runtime contained CLI event logs: ${files.some(file => file.endsWith('.jsonl')) ? 'yes' : 'not observed'}. External retention unknown.`);
  stage = 'graceful listener shutdown and CLI cleanup';
  await owned.close();
  owned.assertQuiet(confidential);
  owned = undefined;
  assert.deepEqual(await readdir(runtime), [], 'retired session should remove its disposable runtime');

  stage = 'restart PostgreSQL on the same volume';
  await db.restart();
  assert.deepEqual(await inspectTranscript(database), saved);
  stage = 'restart app and verify no replay';
  let activity = false;
  const observation = watch(runtime, () => { activity = true; });
  try {
    owned = await launch();
    assert.equal((await call('/api/conversation')).code, 401);
    await delay(750, undefined, { signal });
    assert.deepEqual(await inspectTranscript(database), saved);
    assert.deepEqual(await readdir(runtime), []);
    assert.equal(activity, false, 'startup must not open a runtime or replay a message');
  } finally {
    observation.close();
  }
  // Do not mint another access token while the retained browser signs in.
  console.log('Restart bound again; settled PostgreSQL contents survived both restarts, no startup runtime was created. Stop after browser acceptance.');
  restarted = true;
  await delay(300_000, undefined, { signal });
  throw new Error('Supervisor timeout');
} catch {
  if (!abort.signal.aborted || !restarted) {
    console.error(`Hosted supervisor stopped at ${stage}.`);
    process.exitCode = 1;
  }
} finally {
  try {
    await owned?.close();
    owned?.assertQuiet(confidential);
    if (owned) await assertFree(hostedAddress, hostedPort);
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
