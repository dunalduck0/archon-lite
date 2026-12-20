import assert from 'node:assert/strict';
import { execFile, spawn, spawnSync } from 'node:child_process';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { sql, type disposablePostgres } from './c4-postgres.ts';
import { offlinePrompt, offlineTitle } from './c4-hosted-inputs.ts';

export const authority = `${hostedAddress}:${hostedPort}`;
export const origin = `https://${authority}`;
type Database = Awaited<ReturnType<typeof disposablePostgres>>;

export async function generateCert(root: string) {
  const key = join(root, 'key.pem');
  const cert = join(root, 'cert.pem');
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc',
    '-days', '1', '-subj', `/CN=${hostedAddress}`, '-addext', `subjectAltName=IP:${hostedAddress}`,
    '-keyout', key, '-out', cert], { stdio: 'ignore', timeout: 10_000 });
  assert.equal(result.status, 0, 'disposable TLS generation');
  await Promise.all([chmod(key, 0o600), chmod(cert, 0o600)]);
  return readFile(cert);
}

export async function seedPending(db: Database) {
  await sql(db.settings, async client => {
    await client.query(`CREATE TABLE public.c4_transcript (
      singleton boolean PRIMARY KEY CHECK (singleton), version integer NOT NULL, payload jsonb NOT NULL, source_digest text)`);
    await client.query(`INSERT INTO public.c4_transcript VALUES (true, 1, $1, NULL)`, [JSON.stringify({
      messages: [{ role: 'user', text: 'synthetic earlier prompt' }, { role: 'assistant', text: offlineTitle },
        { role: 'user', text: offlinePrompt }], pending: true, error: null,
    })]);
  });
}

export async function importPending(db: Database, root: string, signal: AbortSignal) {
  const owner = join(root, 'owner');
  await writeFile(owner, 'alice\n', { flag: 'wx', mode: 0o600 });
  await new Promise<void>((resolve, reject) => {
    execFile('npm', ['run', 'import:hosted'], { timeout: 12_000, signal, env: {
      ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_IMPORT_OWNER_FILE: owner, C4_IMPORT_SOURCE_FILE: undefined,
      npm_config_cache: join(root, 'npm-cache'), npm_config_update_notifier: 'false', npm_config_loglevel: 'silent',
    } }, (error, stdout, stderr) => {
      if (error || stdout.trim() !== 'Hosted transcript imported.' || stderr !== '') reject(new Error('Cutover did not succeed'));
      else resolve();
    });
  });
}

export function http(ca: Buffer, signal: AbortSignal) {
  return (path: string, options: {
    method?: string; headers?: string[]; cookie?: string; body?: string; beforeEnd?: () => Promise<void>;
  } = {}) => new Promise<{ code: number; text: string; headers: import('node:http').IncomingHttpHeaders }>((resolve, reject) => {
    const { method = 'GET', body, cookie, beforeEnd } = options;
    const headers = [
      ...(options.headers ?? ['Host', authority, ...(method === 'POST' ? ['Origin', origin] : [])]),
      ...(cookie ? ['Cookie', cookie] : []),
      ...(body === undefined ? [] : ['Content-Type', 'application/json', 'Content-Length', String(Buffer.byteLength(body))]),
    ];
    const req = request(`${origin}${path}`, { ca, headers, method,
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]), agent: false }, res => {
      const chunks: Buffer[] = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({ code: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'), headers: res.headers }));
    });
    req.on('error', reject);
    if (!beforeEnd || !body) req.end(body);
    else req.write(body.slice(0, 1), error => {
      if (error) return reject(error);
      void beforeEnd().then(() => req.end(body.slice(1)), cause => req.destroy(cause));
    });
  });
}

export function token(response: Awaited<ReturnType<ReturnType<typeof http>>>) {
  assert.equal(response.code, 200);
  const cookie = response.headers['set-cookie']?.[0] ?? '';
  assert.ok(/^__Host-c4=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/.test(cookie));
  return cookie.split(';')[0];
}

export async function launchHosted(
  argv: string[], env: NodeJS.ProcessEnv, signal: AbortSignal, expectBind = true,
) {
  signal.throwIfAborted();
  const child = spawn(process.execPath, argv, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let diagnostics = '';
  let oversized = false;
  const bound = Promise.withResolvers<boolean>();
  const exit = new Promise<number | null>(resolve => {
    child.once('error', () => resolve(null));
    child.once('close', code => resolve(code));
  });
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', chunk => {
    if (diagnostics.length + chunk.length > 64 * 1024) oversized = true;
    else diagnostics += chunk;
    if (diagnostics.split(/\r?\n/).slice(0, -1).includes(origin)) bound.resolve(true);
  });
  const stopped = async () => {
    child.kill('SIGTERM');
    const result = await Promise.race([exit.then(code => ({ code })), delay(8_000, undefined, { ref: false })]);
    if (!result) {
      child.kill('SIGKILL');
      await exit;
      throw new Error('Hosted child required forced cleanup');
    }
    return result.code;
  };
  const assertQuiet = (values: string[]) => {
    assert.ok(!oversized && values.every(value => value && !diagnostics.includes(value)),
      'App diagnostics must not contain secrets or transcript text');
  };
  try {
    const ready = await Promise.race([bound.promise, exit.then(() => false),
      delay(8_000, undefined, { signal, ref: false }).then(() => { throw new Error('Bind deadline'); })]);
    assert.equal(ready, expectBind, 'expected hosted bind outcome');
    if (!expectBind) assert.equal(await exit, 1);
    return {
      async close() { assert.equal(await stopped(), expectBind ? 0 : 1); },
      async killFixture() {
        assert.equal(argv[0], 'tests/c4-hosted-fixture.ts');
        assert.ok(child.kill('SIGKILL'));
        assert.equal(await exit, null);
      },
      assertQuiet,
    };
  } catch (error) {
    await stopped();
    throw error;
  }
}
