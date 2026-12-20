import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { watch } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { request } from 'node:https';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { hostedConfig } from '../src/server/hosted-config.ts';
import { hostedAddress, hostedPort } from '../src/server/http.ts';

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
let stage = 'private fixtures';
let restarted = false;

async function launch() {
  signal.throwIfAborted();
  const child = spawn(process.execPath, ['src/server/start-hosted.ts'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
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
    return { close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    output.close();
  }
}

try {
  const { cert, directory, runtime, secret } = await hostedConfig();
  assert.deepEqual(await readdir(directory), [], 'supervisor only accepts disposable empty state');
  assert.deepEqual(await readdir(runtime), [], 'supervisor only accepts disposable empty runtime');
  const history = join(directory, 'transcript.json');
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
  stage = 'independent settled disk inspection';
  const saved = await readFile(history);
  const state = JSON.parse(saved.toString('utf8'));
  assert.deepEqual(state.messages.map((entry: { role: unknown }) => entry.role), ['user', 'assistant', 'user', 'assistant']);
  assert.equal(state.pending, false);
  assert.equal(state.error, null);
  const files = await readdir(runtime, { recursive: true });
  console.log(`Scoped disposable runtime contained CLI event logs: ${files.some(file => file.endsWith('.jsonl')) ? 'yes' : 'not observed'}. External retention unknown.`);
  stage = 'graceful listener shutdown and CLI cleanup';
  await owned.close();
  owned = undefined;
  assert.deepEqual(await readdir(runtime), [], 'retired session should remove its disposable runtime');

  stage = 'restart and no replay';
  let activity = false;
  const observation = watch(runtime, () => { activity = true; });
  try {
    owned = await launch();
    assert.equal((await call('/api/conversation')).code, 401);
    await delay(750, undefined, { signal });
    assert.deepEqual(await readFile(history), saved);
    assert.deepEqual(await readdir(runtime), []);
    assert.equal(activity, false, 'startup must not open a runtime or replay a message');
  } finally {
    observation.close();
  }
  // Do not mint another access token while the retained browser signs in.
  console.log('Restart bound again; settled disk bytes survived, no startup runtime was created. Stop after the browser acceptance completes.');
  restarted = true;
  await delay(300_000, undefined, { signal });
  throw new Error('Supervisor timeout');
} catch {
  if (!abort.signal.aborted || !restarted) {
    console.error(`Hosted supervisor stopped at ${stage}.`);
    process.exitCode = 1;
  }
} finally {
  try { await owned?.close(); } catch {
    console.error('Hosted supervisor could not confirm graceful cleanup.');
    process.exitCode = 1;
  }
  process.removeListener('SIGINT', stop);
  process.removeListener('SIGTERM', stop);
  process.removeListener('SIGUSR1', checkpoint);
}
