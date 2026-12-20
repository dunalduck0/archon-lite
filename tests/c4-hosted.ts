import assert from 'node:assert/strict';
import { execFile, fork, spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { request } from 'node:https';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { arenaScratch, assertFree, disposablePostgres, inspectTranscript, sql } from './c4-postgres.ts';
import { postgresAckFault } from './c4-postgres-ack.ts';

const authority = `${hostedAddress}:${hostedPort}`;
const origin = `https://${authority}`;
const fixtureSecret = 'offline-fixture-secret-not-for-deployment';

function generateCert(root: string) {
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-noenc',
    '-days', '1', '-subj', `/CN=${hostedAddress}`, '-addext', `subjectAltName=IP:${hostedAddress}`,
    '-keyout', join(root, 'key.pem'), '-out', join(root, 'cert.pem')], { stdio: 'ignore', timeout: 10_000 });
  assert.equal(result.status, 0, 'disposable TLS generation');
}

test('real Linux HTTPS and PostgreSQL: boundaries, persistence, storage faults, and import', { timeout: 120_000 }, async t => {
  await assertFree(hostedAddress, hostedPort);
  const root = await arenaScratch('hosted-test');
  const sourceFile = join(root, 'transcript.json');
  const foreignFile = join(root, 'foreign.json');
  const proxySettings = join(root, 'proxy.json');
  const cache = join(root, 'npm-cache');
  let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
  let proxy: Awaited<ReturnType<typeof postgresAckFault>> | undefined;
  const children = new Set<ReturnType<typeof fork>>();
  const interrupt = new AbortController();
  const cancel = () => interrupt.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const signal = AbortSignal.any([interrupt.signal, t.signal]);
  const waitDelay = (ms: number) => delay(ms, undefined, { signal });
  async function launch(expectBind = true, settingsFile = db?.settingsFile) {
    signal.throwIfAborted();
    const events: unknown[] = [];
    const child = fork(new URL('./c4-hosted-fixture.ts', import.meta.url), [root], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env: { ...process.env, C4_DATABASE_FILE: settingsFile },
      signal, killSignal: 'SIGKILL',
    });
    children.add(child);
    child.on('message', message => events.push(message));
    const exit = new Promise<number | null>(resolve => {
      child.once('error', () => resolve(null));
      child.once('exit', code => { children.delete(child); resolve(code); });
    });
    const wait = async (event: object) => {
      for (let i = 0; i < 100; i++) {
        if (events.some(item => JSON.stringify(event) === JSON.stringify(item))) return;
        if (child.exitCode !== null || child.signalCode !== null) break;
        await waitDelay(25);
      }
      assert.fail('expected fixture transition not observed');
    };
    if (expectBind) await wait({ event: 'bound', origin });
    else assert.equal(await exit, 1);
    return { child, exit, events, wait, async stop(signal: NodeJS.Signals = 'SIGTERM') {
      child.kill(signal);
      await exit;
    } };
  }
  try {
    await mkdir(cache, { mode: 0o700 });
    await writeFile(foreignFile, '{"messages":[],"pending":false,"error":null}', { mode: 0o600, flag: 'wx' });
    db = await disposablePostgres(4435, foreignFile);
    assert.notEqual((await stat(foreignFile)).uid, process.getuid?.());
    signal.throwIfAborted();
    const { settings, settingsFile } = db;
    console.log('Qualified PostgreSQL 17: rootless, authenticated loopback only, private volume, effective 512 MiB cap.');
    const query = (statement: string, values?: unknown[]) => sql(settings, client => client.query(statement, values));
    const inspected = () => inspectTranscript(settings);
    const committed = async () => {
      const current = await inspected();
      assert.ok(current);
      return current.payload;
    };
    const drop = () => query('DROP TABLE public.c4_transcript');
    const rejectWrite = async () => {
      await query(`CREATE FUNCTION public.c4_refuse_update() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic write refusal'; END $$;
        CREATE TRIGGER c4_refuse_update BEFORE UPDATE ON public.c4_transcript
        FOR EACH ROW EXECUTE FUNCTION public.c4_refuse_update()`);
    };
    const permitWrite = () => query('DROP FUNCTION public.c4_refuse_update() CASCADE');
    const importLegacy = async (expected: number, input = sourceFile, database = settingsFile) => {
      signal.throwIfAborted();
      return new Promise<string>((resolve, reject) => {
        execFile('npm', ['run', 'import:hosted'], { encoding: 'utf8', timeout: 12_000, signal,
          env: { ...process.env, npm_config_cache: cache, C4_IMPORT_SOURCE_FILE: input, C4_DATABASE_FILE: database },
        }, (error, stdout, stderr) => {
          const code = error ? error.code : 0;
          if (code !== expected || (expected !== 0 && !stderr.includes('Hosted transcript import could not be confirmed'))) {
            reject(new Error(`Import command did not produce expected exit ${expected}`));
          } else resolve(stdout);
        });
      });
    };
    generateCert(root);
    const ca = await readFile(join(root, 'cert.pem'));
    function http(path: string, headers: string[], method = 'GET', body?: string) {
      return new Promise<{ code: number; text: string; cookie?: string; framing?: string; cache?: string }>((resolve, reject) => {
        const req = request(`${origin}${path}`, { ca, headers, method, signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]), agent: false }, res => {
          const chunks: Buffer[] = [];
          res.on('data', chunk => chunks.push(chunk));
          res.on('error', reject);
          res.on('end', () => resolve({ code: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8'),
            cookie: res.headersDistinct['set-cookie']?.[0], framing: res.headersDistinct['x-frame-options']?.[0],
            cache: res.headersDistinct['cache-control']?.[0] }));
        });
        req.on('error', reject);
        req.end(body);
      });
    }
    const host = ['Host', authority];
    const same = ['Origin', origin];
    const json = ['Content-Type', 'application/json'];
    const login = (secret = fixtureSecret) => http('/api/login', [...host, ...same, ...json], 'POST', JSON.stringify({ secret }));
    let cookie = '';
    const auth = () => [...host, 'Cookie', cookie];
    const turn = (prompt: string) => http('/api/turn', [...auth(), ...same, ...json], 'POST', JSON.stringify({ prompt }));
    const read = () => http('/api/conversation', auth());
    assert.equal(await inspected(), undefined);
    db.stop();
    await launch(false);
    await db.start();
    assert.equal(await inspected(), undefined);
    let fixture = await launch();
    await launch(false); // Competing writer while the same state is owned.
    await new Promise<void>((resolve, reject) => {
      const socket = connect(hostedPort, hostedAddress, () => socket.write(`GET / HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
      socket.setTimeout(1_000, () => socket.destroy(new Error('plaintext connection did not close')));
      socket.on('data', () => reject(new Error('plaintext response')));
      socket.on('error', error => { if ('code' in error && error.code === 'ECONNRESET') resolve(); else reject(error); });
      socket.on('close', () => resolve());
    });
    assert.match((await http('/', host)).text, /Sign in/);
    assert.equal((await http('/chat.js', host)).code, 401);
    assert.equal((await read()).code, 401);
    assert.equal((await turn('unauthenticated')).code, 401);
    assert.equal((await login('wrong')).code, 403);
    assert.equal((await http('/api/login?secret=synthetic', [...host, ...same, ...json], 'POST', '{}')).code, 401);
    const logged = await login();
    assert.equal(logged.code, 200);
    assert.match(logged.cookie ?? '', /^__Host-c4=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
    cookie = logged.cookie?.split(';')[0] ?? '';
    const empty = await read();
    assert.equal(empty.framing, 'DENY');
    assert.equal(empty.cache, 'no-store');
    assert.deepEqual(JSON.parse(empty.text).messages, []);
    for (const headers of [
      [...auth(), 'Host', authority, ...same], [...auth().slice(2), 'Host', 'other', ...same],
      [...auth(), ...same, ...same], [...auth(), 'Origin', 'https://example.invalid'],
      auth(), [...auth(), ...same, 'Forwarded', `host=${authority};proto=https`],
      [...auth(), ...same, 'X-Forwarded-Host', authority],
    ]) {
      assert.equal((await http('/api/turn', [...headers, ...json], 'POST', '{"prompt":"rejected"}')).code, 403);
    }
    assert.equal((await http('/api/turn', [...auth(), ...same], 'POST', '{}')).code, 415);
    assert.equal((await http('/api/turn', [...auth(), ...same, ...json], 'POST', '{"prompt":" "}')).code, 400);
    assert.equal((await turn('invalid\0text')).code, 400);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);

    await rejectWrite();
    const notAdmitted = JSON.parse((await turn('unsaved admission')).text);
    assert.equal(notAdmitted.error.code, 'storage_failure');
    assert.equal(notAdmitted.messages.length, 0);
    assert.equal(fixture.events.length, 1);
    await permitWrite();
    assert.equal(JSON.parse((await turn('not retried')).text).storageBlocked, true);
    assert.deepEqual((await committed()).messages, []);
    await fixture.stop();
    fixture = await launch();
    cookie = (await login()).cookie?.split(';')[0] ?? '';

    const dropped = turn('hold after durable admission').then(() => false, () => true);
    await fixture.wait({ event: 'send', prompt: 'hold after durable admission' });
    const savedPending = await committed();
    assert.equal(savedPending.pending, true);
    assert.equal(JSON.parse((await read()).text).pending, true);
    assert.equal((await turn('busy')).code, 409);
    await fixture.stop('SIGKILL');
    assert.equal(await dropped, true);
    await db.restart();
    assert.deepEqual(await committed(), savedPending);
    await rejectWrite();
    await launch(false);
    assert.deepEqual(await committed(), savedPending);
    await permitWrite();

    const oldCookie = cookie;
    fixture = await launch();
    assert.equal((await read()).code, 401);
    assert.equal((await turn('stale session')).code, 401);
    const recovered = await committed();
    assert.equal(recovered.pending, false);
    assert.equal(recovered.error?.code, 'interrupted');
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    assert.notEqual(cookie, oldCookie);
    const visible = JSON.parse((await read()).text);
    assert.equal(visible.historyOnly, true);
    assert.deepEqual(visible.messages, [{ role: 'user', text: 'hold after durable admission' }]);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    const unnegotiated = connect(hostedPort, hostedAddress);
    const disconnected = new Promise<void>((resolve, reject) => {
      unnegotiated.once('close', () => resolve());
      unnegotiated.once('error', reject);
    });
    await new Promise<void>(resolve => unnegotiated.once('connect', resolve));
    try {
      await Promise.race([fixture.stop(), delay(2_000, undefined, { ref: false }).then(() => {
        throw new Error('Shutdown did not close an unfinished TLS handshake');
      })]);
      await disconnected;
    } finally {
      unnegotiated.destroy();
    }
    fixture = await launch();
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const fresh = JSON.parse((await turn('explicit new request')).text);
    assert.equal(fresh.messages.at(-1).text, '<img src=x onerror=alert(1)>');
    assert.deepEqual(fixture.events.filter(event => JSON.stringify(event).includes('"send"')),
      [{ event: 'send', prompt: 'explicit new request' }]);

    const slow = turn('hold timeout');
    await fixture.wait({ event: 'send', prompt: 'hold timeout' });
    fixture.child.send('expire');
    assert.equal(JSON.parse((await slow).text).error.code, 'timeout');
    fixture.child.send('reply');
    await waitDelay(50);
    assert.equal((await committed()).error?.code, 'timeout');
    assert.doesNotMatch((await read()).text, /unsaved reply/);
    await fixture.stop();
    const settled = await committed();
    await db.restart();
    assert.deepEqual(await committed(), settled);
    fixture = await launch();
    assert.equal((await committed()).error?.code, 'timeout');
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const settlement = turn('hold failed settlement');
    await fixture.wait({ event: 'send', prompt: 'hold failed settlement' });
    const pending = await committed();
    db.stop();
    fixture.child.send('reply');
    const readers = await Promise.all([settlement, read(), read()]);
    assert.ok(readers.every(result => !result.text.includes('unsaved reply')));
    assert.equal(JSON.parse(readers[0].text).storageBlocked, true);
    await fixture.wait({ event: 'retire' });
    await db.start();
    assert.equal(JSON.parse((await turn('must remain blocked')).text).storageBlocked, true);
    assert.deepEqual(await committed(), pending);
    await fixture.stop();
    fixture = await launch();
    assert.equal((await committed()).error?.code, 'interrupted');
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const counts = new Set<number>();
    const sample = async () => {
      const current = await committed();
      assert.ok(Array.isArray(current.messages) && typeof current.pending === 'boolean');
      counts.add(current.messages.length);
    };
    const initialCount = (await committed()).messages.length;
    let reading = true;
    const observer = (async () => { while (reading) await sample(); })();
    try {
      for (let index = 0; index < 8; index++) assert.equal((await turn(`atomic synthetic ${index}`)).code, 200);
    } finally {
      reading = false;
      await observer;
    }
    await sample();
    assert.equal(Math.max(...counts), initialCount + 16);
    assert.ok(counts.size > 2, 'observed multiple whole snapshots across replacement');
    const beforeIdleLoss = await committed();
    db.stop();
    await fixture.wait({ event: 'retire' });
    const blocked = JSON.parse((await read()).text);
    assert.equal(blocked.storageBlocked, true);
    assert.deepEqual(blocked.messages, beforeIdleLoss.messages);
    await db.start();
    assert.equal(JSON.parse((await turn('blocked after idle ownership loss')).text).storageBlocked, true);
    assert.deepEqual(await committed(), beforeIdleLoss);
    await fixture.stop();

    await query('UPDATE public.c4_transcript SET version=2');
    await launch(false);
    assert.equal((await query('SELECT version FROM public.c4_transcript')).rows[0].version, 2);
    await query("UPDATE public.c4_transcript SET version=1, payload='{}'");
    await launch(false);
    assert.deepEqual((await query('SELECT payload FROM public.c4_transcript')).rows[0].payload, {});
    await query('DELETE FROM public.c4_transcript');
    await launch(false);
    assert.equal((await query('SELECT 1 FROM public.c4_transcript')).rowCount, 0);
    await drop();
    assert.deepEqual((await readdir(root)).sort(), ['cert.pem', 'foreign.json', 'key.pem', 'npm-cache']);

    const legacy = { messages: [{ role: 'user', text: 'synthetic legacy prompt' }], pending: true, error: null };
    const legacyBytes = Buffer.from(JSON.stringify(legacy));
    const alternate = { messages: [
      { role: 'user', text: 'different synthetic prompt' }, { role: 'assistant', text: 'synthetic legacy reply' },
    ], pending: false, error: null };
    await writeFile(sourceFile, legacyBytes, { mode: 0o600, flag: 'wx' });
    await chmod(sourceFile, 0o644);
    await importLegacy(1);
    await chmod(sourceFile, 0o600);
    const alias = join(root, 'alias.json');
    await symlink(sourceFile, alias);
    await importLegacy(1, alias);
    await importLegacy(1, cache);
    await importLegacy(1, foreignFile);
    for (const bad of [Buffer.from([0xff]), Buffer.from('not JSON'), Buffer.from('{}'),
      Buffer.from(JSON.stringify({ ...legacy, messages: [{ role: 'assistant', text: 'out of order' }] }))]) {
      await writeFile(sourceFile, bad);
      await importLegacy(1);
    }
    assert.equal(await inspected(), undefined);
    await writeFile(sourceFile, legacyBytes);
    fixture = await launch();
    await importLegacy(1); // Share the exact writer lock while the app owns it.
    await fixture.stop();
    await importLegacy(1); // Initialized but unmarked is not unused.
    await drop();
    await query(`CREATE FUNCTION public.c4_refuse_import_commit() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'synthetic import transaction abort'; END $$;
      CREATE FUNCTION public.c4_refuse_create() RETURNS event_trigger LANGUAGE plpgsql AS $$
      BEGIN
        CREATE CONSTRAINT TRIGGER c4_import_commit AFTER INSERT ON public.c4_transcript
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.c4_refuse_import_commit();
      END $$;
      CREATE EVENT TRIGGER c4_refuse_create ON ddl_command_end WHEN TAG IN ('CREATE TABLE')
      EXECUTE FUNCTION public.c4_refuse_create()`);
    await importLegacy(1);
    assert.equal(await inspected(), undefined);
    await query(`DROP EVENT TRIGGER c4_refuse_create; DROP FUNCTION public.c4_refuse_create();
      DROP FUNCTION public.c4_refuse_import_commit()`);

    await writeFile(sourceFile, JSON.stringify(alternate));
    assert.match(await importLegacy(0), /transcript imported/);
    assert.deepEqual((await inspected())?.payload, alternate);
    fixture = await launch();
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    assert.equal(JSON.parse((await read()).text).historyOnly, true);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    await fixture.stop();
    await drop();
    await writeFile(sourceFile, legacyBytes);
    proxy = await postgresAckFault(settings.port);
    await writeFile(proxySettings, JSON.stringify({ ...settings, port: proxy.port }), { mode: 0o600, flag: 'wx' });
    proxy.arm('COMMIT');
    const digest = createHash('sha256').update(legacyBytes).digest('hex');
    assert.ok((await importLegacy(0, sourceFile, proxySettings)).includes(`import confirmed; source SHA-256 ${digest}`));
    assert.equal(proxy.drops(), 1);
    assert.deepEqual(await inspected(), { version: 1, payload: legacy, source_digest: digest });
    assert.deepEqual(await readFile(sourceFile), legacyBytes);
    fixture = await launch(true, proxySettings);
    assert.equal((await committed()).error?.code, 'interrupted');
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    const uncertain = turn('hold uncertain settlement');
    await fixture.wait({ event: 'send', prompt: 'hold uncertain settlement' });
    proxy.arm('UPDATE 1');
    fixture.child.send('reply');
    const response = JSON.parse((await uncertain).text);
    assert.equal(response.storageBlocked, true);
    assert.equal(response.error.code, 'storage_failure');
    assert.ok(response.messages.every((message: { text: string }) => !message.text.includes('unsaved reply')));
    assert.equal(proxy.drops(), 2);
    await fixture.wait({ event: 'retire' });
    const advanced = await inspected();
    assert.equal(advanced?.payload.messages.at(-1)?.role, 'assistant');
    assert.equal(JSON.parse((await turn('no blind retry')).text).storageBlocked, true);
    await fixture.stop();
    assert.match(await importLegacy(0), /already imported/);
    assert.deepEqual(await inspected(), advanced);
    assert.deepEqual(await readFile(sourceFile), legacyBytes);
    await writeFile(alias + '.other', JSON.stringify(alternate), { mode: 0o600, flag: 'wx' });
    await importLegacy(1, alias + '.other');
    assert.deepEqual(await inspected(), advanced);
    fixture = await launch();
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    assert.deepEqual(JSON.parse((await read()).text).messages, advanced?.payload.messages);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    await fixture.stop();
    fixture = await launch(true, proxySettings);
    cookie = (await login()).cookie?.split(';')[0] ?? '';
    proxy.arm('UPDATE 1');
    const uncertainAdmission = JSON.parse((await turn('uncertain admission must not send')).text);
    assert.equal(uncertainAdmission.storageBlocked, true);
    assert.deepEqual(uncertainAdmission.messages, advanced?.payload.messages);
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    assert.equal(proxy.drops(), 3);
    assert.equal((await committed()).pending, true);
    await fixture.stop();
    fixture = await launch();
    assert.equal((await committed()).error?.code, 'interrupted');
    assert.deepEqual(fixture.events, [{ event: 'bound', origin }]);
    await fixture.stop();
    db.assertQuiet([fixtureSecret, 'synthetic legacy prompt', 'hold uncertain settlement', 'unsaved reply', 'uncertain admission must not send']);
    await assertFree(hostedAddress, hostedPort);
  } finally {
    await Promise.all([...children].map(child => new Promise<void>(resolve => {
      child.once('exit', () => resolve());
      child.kill('SIGKILL');
    })));
    try { await proxy?.close(); } finally {
      try { await db?.close(); } finally {
        await rm(root, { recursive: true, force: true });
        process.removeListener('SIGINT', cancel);
        process.removeListener('SIGTERM', cancel);
      }
    }
  }
});
