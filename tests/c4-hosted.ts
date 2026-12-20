import assert from 'node:assert/strict';
import { chmod, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test, { type TestContext } from 'node:test';
import { createHostedWorkspace } from '../src/conversation/index.ts';
import { hostedAddress, hostedPort, listenHosted } from '../src/server/http.ts';
import { provisionBrowserIdentity } from '../src/server/identity-gate.ts';
import { fixtureHold, offlineBrowserSecrets, offlinePrompt, offlineTitle } from './c4-hosted-inputs.ts';
import { authority, generateCert, http, importPending, launchHosted, origin, seedPending, token } from './c4-hosted-support.ts';
import { arenaScratch, assertFree, disposablePostgres, inspectTranscript, inspectWorkspace, sql } from './c4-postgres.ts';
import { syntheticProvider } from './c4-hosted-model.ts';
import { withWriterAckFault } from './c4-postgres-ack.ts';

test('production Linux HTTPS: private provisioning, member sessions, delayed authorization and startup recovery', { timeout: 120_000 }, async t => {
  await assertFree(hostedAddress, hostedPort);
  const root = await arenaScratch('hosted-test');
  const interrupt = new AbortController();
  const cancel = () => interrupt.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const signal = AbortSignal.any([interrupt.signal, t.signal]);
  let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
  let app: Awaited<ReturnType<typeof launchHosted>> | undefined;
  try {
    const fixture = db = await disposablePostgres();
    const { settings, settingsFile } = fixture;
    const browserFile = join(root, 'identities.json');
    const runtime = join(root, 'runtime');
    await mkdir(runtime, { mode: 0o700 });
    const ca = await generateCert(root);
    const call = http(ca, signal);
    const env = { ...process.env, C4_DATABASE_FILE: settingsFile,
      C4_TLS_CERT_FILE: join(root, 'cert.pem'), C4_TLS_KEY_FILE: join(root, 'key.pem'),
      C4_RUNTIME_DIR: runtime, C4_COPILOT_LOGIN_DIR: undefined, C4_COPILOT_AUTH_SOURCE: undefined,
      C4_BROWSER_IDENTITIES_FILE: browserFile };
    const launch = (expect = true, override?: NodeJS.ProcessEnv) =>
      launchHosted(['src/server/start-hosted.ts'], { ...env, ...override }, signal, expect);
    const path = '/api/sessions';
    const post = (url: string, cookie: string | undefined, body: object) =>
      call(url, { method: 'POST', cookie, body: JSON.stringify(body) });
    const login = (secret: string) => post('/api/login', undefined, { secret });
    const get = (url: string, cookie?: string) => call(url, { cookie });
    const query = (statement: string, values?: unknown[]) => sql(settings, client => client.query(statement, values));
    const noLeak = [settings.password, ...Object.values(offlineBrowserSecrets), offlinePrompt, offlineTitle];
    const close = async () => {
      await app?.close();
      app?.assertQuiet(noLeak);
      await assertFree(hostedAddress, hostedPort);
      app = undefined;
    };

    await t.test('invalid provisioning, absent database and unmigrated legacy refuse bind', async () => {
      await launch(false);
      await writeFile(browserFile, JSON.stringify({ alice: offlineBrowserSecrets.alice, bob: offlineBrowserSecrets.alice }),
        { mode: 0o600, flag: 'wx' });
      await launch(false);
      await writeFile(browserFile, JSON.stringify(offlineBrowserSecrets));
      await chmod(browserFile, 0o644);
      await launch(false);
      await chmod(browserFile, 0o600);
      await launch(false, { C4_COPILOT_AUTH_SOURCE: 'unknown' });
      await launch(false, { C4_COPILOT_AUTH_SOURCE: 'arena-existing', C4_COPILOT_LOGIN_DIR: runtime });
      fixture.stop();
      await launch(false);
      await fixture.start();
      await seedPending(fixture);
      const legacy = await inspectTranscript(settings);
      await launch(false);
      assert.deepEqual(await inspectTranscript(settings), legacy);
    });

    const authorBoundTurns = async (t: TestContext) => {
      await assertFree(hostedAddress, hostedPort);
      const root = await arenaScratch('hosted-turns');
      const interrupt = new AbortController();
      const cancel = () => interrupt.abort();
      process.once('SIGINT', cancel);
      process.once('SIGTERM', cancel);
      const signal = AbortSignal.any([interrupt.signal, t.signal]);
      let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
      let close: (() => Promise<void>) | undefined;
      try {
        const fixture = db = await disposablePostgres();
        const cert = await generateCert(root);
        const key = await readFile(join(root, 'key.pem'));
        const call = http(cert, signal);
        const path = '/api/sessions';
        const post = (url: string, cookie: string | undefined, body: object) =>
          call(url, { method: 'POST', cookie, body: JSON.stringify(body) });
        const login = async (actor: keyof typeof offlineBrowserSecrets) =>
          token(await post('/api/login', undefined, { secret: offlineBrowserSecrets[actor] }));
        const create = async (cookie: string) => {
          const made = await post(path, cookie, {});
          assert.equal(made.code, 201);
          return `${path}/${JSON.parse(made.text).id}`;
        };
        const submit = (url: string, cookie: string, prompt: string) => post(`${url}/turn`, cookie, { prompt });
        const read = async (url: string, cookie: string) => {
          const result = await call(url, { cookie });
          assert.equal(result.code, 200);
          return JSON.parse(result.text);
        };
        let pause = Promise.withResolvers<string>();
        let sending = Promise.withResolvers<void>();
        let expire: (() => void) | undefined;
        const alice = syntheticProvider('alice', async (prompt, previous) => {
          if (prompt.startsWith('hold:')) {
            sending.resolve();
            return pause.promise;
          }
          return previous === undefined ? 'alice first' : `alice follow-up: ${previous}`;
        });
        const bob = syntheticProvider('bob');
        const bindings = new Map([['alice', alice.provider], ['bob', bob.provider]]);
        async function launch() {
          const fault = await withWriterAckFault(() => createHostedWorkspace(fixture.settings, bindings, action => {
            expire = action;
            return () => { expire = undefined; };
          }));
          close = fault.value.close;
          const app = await listenHosted(fault.value, { cert, key, identity: provisionBrowserIdentity(offlineBrowserSecrets) });
          close = app.close;
          return fault;
        }
        const checkpoint = () => inspectWorkspace(fixture.settings);
        const pendingWork = <T>(work: Promise<T>) => {
          void work.catch(() => {});
          return work;
        };
        const waitForSend = (work: ReturnType<typeof submit>) => Promise.race([
          sending.promise,
          work.then(response => { throw new Error(`Turn returned ${response.code} before reaching the synthetic provider`); }),
        ]);
        let fault = await launch();
        let a = await login('alice');
        let b = await login('bob');
        const first = await create(a);
        const competing = await create(a);
        assert.equal((await submit(first, b, 'wrong claimant ignored')).code, 403);
        assert.equal(bob.events.length, 0);
        const original = pendingWork(submit(first, a, 'hold: accepted author'));
        await waitForSend(original);
        const committedPending = (await checkpoint()).turns;
        assert.deepEqual(committedPending.map(turn => [turn.author, turn.status]), [['alice', 'pending']]);
        assert.equal((await post(`${first}/claim`, b, {})).code, 200);
        assert.equal((await submit(first, b, 'same-session busy')).code, 409);
        assert.equal((await submit(competing, a, 'cross-session busy')).code, 409);
        assert.deepEqual((await checkpoint()).turns, committedPending);
        assert.equal(bob.events.length, 0);
        assert.equal((await post('/api/logout', a, {})).code, 200);
        assert.equal((await read(first, b)).turns[0].status, 'pending');
        pause.resolve('original author reply');
        const revoked = await original;
        assert.equal(revoked.code, 401);
        assert.ok(!revoked.text.includes('original author reply'));
        assert.deepEqual((await read(first, b)).turns.map((turn: { author: string; reply: string }) =>
          [turn.author, turn.reply]), [['alice', 'original author reply']]);

        assert.equal((await submit(first, b, 'bob own input')).code, 200);
        assert.equal(alice.events.at(-1)?.action, 'retire');
        assert.equal((await submit(first, b, 'bob follow-up')).code, 200);
        assert.deepEqual(bob.events.map(({ action, context, prompt }) => [action, context, prompt]),
          [['open', 1, undefined], ['send', 1, 'bob own input'], ['send', 1, 'bob follow-up']]);
        assert.equal((await read(first, b)).turns[2].reply, 'bob remembered bob own input');
        assert.equal((await read(first, b)).historyOnly, true);
        a = await login('alice');
        for (const session of [competing, await create(a), await create(a)]) {
          assert.equal((await submit(session, a, 'independent input')).code, 200);
        }
        assert.equal(bob.events.at(-1)?.action, 'send', 'fourth live context keeps the oldest');
        const fifth = await create(a);
        assert.equal((await submit(fifth, a, 'fifth live context')).code, 200);
        assert.equal(bob.events.at(-1)?.action, 'retire');
        assert.equal((await read(first, a)).historyOnly, true);

        sending = Promise.withResolvers();
        pause = Promise.withResolvers();
        const timed = pendingWork(submit(fifth, a, 'hold: controlled deadline'));
        await waitForSend(timed);
        assert.ok(expire);
        expire();
        assert.equal((await timed).code, 200);
        pause.resolve('late result that must not persist');
        assert.equal((await read(fifth, a)).turns.at(-1).failure, 'timeout');
        assert.equal((await read(fifth, a)).turns.at(-1).reply, null);
        assert.equal((await submit(fifth, a, 'fresh explicit recovery')).code, 200);
        assert.equal((await read(fifth, a)).turns.at(-1).reply, 'alice first');

        const beforeLoss = alice.events.length;
        fault.arm();
        assert.equal((await submit(fifth, a, 'admission ack deliberately lost')).code, 503);
        assert.ok(fault.dropped());
        assert.equal(alice.events.slice(beforeLoss).filter(event => event.action !== 'retire').length, 0);
        assert.equal(alice.events.slice(beforeLoss).filter(event => event.action === 'retire').length, 4);
        assert.equal((await call(fifth, { cookie: a })).code, 503);
        assert.equal((await checkpoint()).turns.find(turn => turn.prompt === 'admission ack deliberately lost')?.status, 'pending');
        await close?.();
        fault = await launch();
        a = await login('alice');
        assert.equal((await read(fifth, a)).turns.at(-1).failure, 'interrupted');
        sending = Promise.withResolvers();
        pause = Promise.withResolvers();
        const settling = pendingWork(submit(fifth, a, 'hold: settlement ack deliberately lost'));
        await waitForSend(settling);
        fault.arm();
        pause.resolve('committed but unconfirmed reply');
        const uncertain = await settling;
        assert.equal(uncertain.code, 503);
        assert.ok(!uncertain.text.includes('committed but unconfirmed reply') && fault.dropped());
        assert.equal((await call(fifth, { cookie: a })).code, 503);
        assert.equal((await checkpoint()).turns.find(turn => turn.prompt === 'hold: settlement ack deliberately lost')?.status, 'complete');
        await close?.();
        await launch();
        a = await login('alice');
        assert.equal((await submit(fifth, a, 'warm before idle writer loss')).code, 200);
        const beforeIdleLoss = alice.events.length;
        await sql(fixture.settings, client => client.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity
          WHERE application_name = 'c4-transcript-writer' AND datname = current_database()`));
        for (let i = 0; i < 30 && alice.events.length === beforeIdleLoss; i++) await delay(25, undefined, { signal });
        assert.deepEqual(alice.events.slice(beforeIdleLoss).map(event => event.action), ['retire']);
        assert.equal((await call(path, { cookie: a })).code, 503);
        await close?.();
        close = undefined;

        const launchFixture = () => launchHosted(['tests/c4-hosted-fixture.ts', root],
          { ...process.env, C4_DATABASE_FILE: fixture.settingsFile }, signal);
        let child = await launchFixture();
        close = child.close;
        a = await login('alice');
        const interrupted = pendingWork(submit(fifth, a, fixtureHold));
        let saved = await checkpoint();
        for (let i = 0; i < 30 && !saved.turns.some(turn => turn.prompt === fixtureHold); i++) {
          await delay(25, undefined, { signal });
          saved = await checkpoint();
        }
        assert.equal(saved.turns.find(turn => turn.prompt === fixtureHold)?.status, 'pending');
        await child.killFixture();
        close = undefined;
        await assert.rejects(interrupted);
        await assertFree(hostedAddress, hostedPort);
        await fixture.restart();
        assert.deepEqual(await checkpoint(), saved);
        child = await launchFixture();
        close = child.close;
        assert.equal((await call(fifth, { cookie: a })).code, 401);
        b = await login('bob');
        const recovered = await read(fifth, b);
        assert.equal(recovered.historyOnly, true);
        assert.equal(recovered.turns.at(-1).author, 'alice');
        assert.equal(recovered.turns.at(-1).failure, 'interrupted');
        assert.deepEqual((await checkpoint()).turns, saved.turns.map(turn => turn.prompt === fixtureHold
          ? { ...turn, status: 'failed', failure: 'interrupted', context_lost: true } : turn));
        child.assertQuiet([fixtureHold, ...Object.values(offlineBrowserSecrets)]);
        fixture.assertQuiet([fixtureHold, ...Object.values(offlineBrowserSecrets)]);
      } finally {
        try { await close?.(); } finally {
          try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
        }
        process.removeListener('SIGINT', cancel);
        process.removeListener('SIGTERM', cancel);
      }
    };
    await importPending(fixture, root, signal);
    const before = await inspectWorkspace(settings);
    await t.test('partial schema and failed recovery refuse bind without changing legacy history', async () => {
      const legacy = await inspectTranscript(settings);
      await query('ALTER TABLE public.c4_session RENAME TO c4_session_hidden');
      await launch(false);
      await query('ALTER TABLE public.c4_session_hidden RENAME TO c4_session');
      await query(`CREATE FUNCTION public.c4_refuse_recovery() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN RAISE EXCEPTION 'synthetic recovery refusal'; END $$;
        CREATE TRIGGER c4_refuse_recovery BEFORE UPDATE ON public.c4_turn
        FOR EACH ROW EXECUTE FUNCTION public.c4_refuse_recovery()`);
      await launch(false);
      assert.deepEqual(await inspectWorkspace(settings), before);
      assert.deepEqual(await inspectTranscript(settings), legacy);
      await query('DROP FUNCTION public.c4_refuse_recovery() CASCADE');
    });
    app = await launch();
    await launch(false);
    const recovered = await inspectWorkspace(settings);
    assert.deepEqual(recovered.turns.map(turn => [turn.author, turn.status, turn.failure, turn.legacy]),
      [['alice', 'complete', null, true], ['alice', 'failed', 'interrupted', true]]);
    const importedId = recovered.sessions[0].id;
    assert.equal(recovered.turns[1].prompt, offlinePrompt);
    await t.test('exact transport and authority; independent host-only sessions and cap', async () => {
      await new Promise<void>((resolve, reject) => {
        const socket = connect(hostedPort, hostedAddress, () => socket.write(`GET / HTTP/1.1\r\nHost: ${authority}\r\n\r\n`));
        socket.setTimeout(1_000, () => socket.destroy(new Error('plaintext connection did not close')));
        socket.on('data', () => reject(new Error('plaintext response')));
        socket.on('error', error => { if ('code' in error && error.code === 'ECONNRESET') resolve(); else reject(error); });
        socket.on('close', () => resolve());
      });
      for (const headers of [
        ['Host', authority, 'Host', authority, 'Origin', origin], ['Host', 'other', 'Origin', origin],
        ['Host', authority, 'Origin', origin, 'Origin', origin], ['Host', authority, 'Origin', 'https://example.invalid'],
        ['Host', authority], ['Host', authority, 'Origin', origin, 'Forwarded', `host=${authority};proto=https`],
        ['Host', authority, 'Origin', origin, 'X-Forwarded-Host', authority],
      ]) {
        assert.equal((await call('/api/login', { headers, method: 'POST', body: '{}' })).code, 403);
      }
      assert.equal((await login('synthetic bad credential')).code, 403);
      assert.equal((await login('x'.repeat(65_536))).code, 400);
      assert.equal((await call('/api/login', { method: 'POST' })).code, 415);
      const cookies = [];
      for (let i = 0; i < 16; i++) cookies.push(token(await login(i % 2 ? offlineBrowserSecrets.alice : offlineBrowserSecrets.bob)));
      assert.equal(new Set(cookies).size, 16);
      assert.equal((await login(offlineBrowserSecrets.bob)).code, 429);
      assert.equal((await get(path, cookies[0])).code, 200);
      assert.equal((await post('/api/logout', cookies[0], {})).headers['set-cookie']?.[0]?.endsWith('Max-Age=0'), true);
      assert.equal((await get(path, cookies[0])).code, 401);
      assert.equal((await get(path, cookies[1])).code, 200);
      cookies.push(token(await login(offlineBrowserSecrets.bob)));
      for (const cookie of cookies.slice(1)) assert.equal((await post('/api/logout', cookie, {})).code, 200);
    });

    const alice = token(await login(offlineBrowserSecrets.alice));
    const bob = token(await login(offlineBrowserSecrets.bob));
    let createdId: string;
    await t.test('member-only list, direct ID, create, rename and atomic claim', async () => {
      assert.match((await get(`/sessions/${importedId}`)).text, /Sign in to Archon-Lite/);
      const blocked = async (cookie: string | undefined, expected: number) => {
        for (const url of [path, `${path}/${importedId}`]) assert.equal((await get(url, cookie)).code, expected);
        for (const [url, body] of [[path, {}], [`${path}/${importedId}/rename`, { title: 'denied' }],
          [`${path}/${importedId}/claim`, {}], [`${path}/${importedId}/turn`, { prompt: 'denied' }]] as const) {
          assert.equal((await post(url, cookie, body)).code, expected);
        }
      };
      await blocked(undefined, 401);
      await query("DELETE FROM public.c4_membership WHERE actor = 'bob'");
      await blocked(bob, 403);
      assert.deepEqual(await inspectWorkspace(settings), recovered);
      await query("INSERT INTO public.c4_membership VALUES (1, 'bob')");
      const list = await get(path, alice);
      assert.equal(list.headers['x-frame-options'], 'DENY');
      assert.equal(list.headers['cache-control'], 'no-store');
      assert.match(String(list.headers['content-security-policy'] ?? ''), /frame-ancestors 'none'/);
      assert.deepEqual(JSON.parse(list.text), recovered.sessions);
      const create = await post(path, alice, {});
      assert.equal(create.code, 201);
      const session = JSON.parse(create.text);
      assert.match(session.id, /^[A-Za-z0-9_-]{24}$/);
      createdId = session.id;
      assert.deepEqual(session, { id: createdId, title: 'Untitled', claimant: 'alice' });
      const read = `${path}/${createdId}`;
      assert.match((await get(`/sessions/${createdId}`, bob)).text, /<h1>Sessions<\/h1>/);
      assert.deepEqual(JSON.parse((await get(read, bob)).text), { ...session, turns: [], historyOnly: false });
      const title = offlineTitle + '🦔'.repeat(120 - offlineTitle.length);
      for (const bad of [' ', title + 'x', '\0', 'x'.repeat(65_536)]) {
        assert.equal((await post(`${read}/rename`, bob, { title: bad })).code, 400);
      }
      assert.equal((await post(`${read}/rename`, bob, { title })).code, 200);
      const claims = await Promise.all([post(`${read}/claim`, bob, {}), post(`${read}/claim`, alice, {})]);
      assert.deepEqual(claims.map(r => [r.code, JSON.parse(r.text).claimant]), [[200, 'bob'], [200, 'alice']]);
      assert.equal((await post(`${read}/claim`, bob, {})).code, 200);
      assert.deepEqual(JSON.parse((await get(read, alice)).text), { id: createdId, title, claimant: 'bob', turns: [], historyOnly: false });
      assert.equal((await post(`${read}/turn`, bob, { prompt: 'synthetic refused send' })).code, 503);
      assert.equal((await get('/api/conversation', bob)).code, 404);
      assert.equal((await post('/api/turn', alice, { prompt: 'legacy bypass' })).code, 404);
      assert.deepEqual((await inspectWorkspace(settings)).turns, recovered.turns);
    });
    await t.test('logout during body read and delayed PostgreSQL read prevents stale access', async () => {
      const read = `${path}/${createdId}`;
      const mutation = await call(`${read}/rename`, { cookie: alice, method: 'POST',
        body: JSON.stringify({ title: 'synthetic revoked edit' }), beforeEnd: async () => {
          assert.equal((await post('/api/logout', alice, {})).code, 200);
        } });
      assert.equal(mutation.code, 401);
      assert.notEqual(JSON.parse((await get(read, bob)).text).title, 'synthetic revoked edit');
      const blocked = await sql(settings, async lock => {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE public.c4_session IN ACCESS EXCLUSIVE MODE');
        const pending = get(read, bob);
        try {
          let waiting = false;
          for (let i = 0; i < 30 && !waiting; i++) {
            waiting = (await query(`SELECT 1 FROM pg_stat_activity
              WHERE application_name = 'c4-transcript-writer' AND wait_event_type = 'Lock' AND query LIKE '%c4_session%'`)).rowCount === 1;
            if (!waiting) await delay(25, undefined, { signal });
          }
          assert.ok(waiting, 'protected read is in flight before logout');
          assert.equal((await post('/api/logout', bob, {})).code, 200);
        } finally {
          await lock.query('ROLLBACK');
        }
        return pending;
      });
      assert.equal(blocked.code, 401);
      assert.ok(!blocked.text.includes(createdId));
    });
    const saved = await inspectWorkspace(settings);
    const currentCookie = token(await login(offlineBrowserSecrets.alice));
    await close();
    await fixture.restart();
    app = await launch();
    assert.equal((await get(path, currentCookie)).code, 401);
    assert.deepEqual(await inspectWorkspace(settings), saved);
    assert.deepEqual(await readdir(runtime), []);
    const after = token(await login(offlineBrowserSecrets.bob));
    assert.deepEqual(JSON.parse((await get(path, after)).text), saved.sessions);
    fixture.stop();
    assert.equal((await get(path, after)).code, 503);
    await fixture.start();
    assert.equal((await get(path, after)).code, 503, 'loss requires explicit app restart');
    fixture.assertQuiet(noLeak);
    await close();
    await fixture.close();
    await t.test('author-bound turns, browser revocation, uncertainty and killed-child recovery', authorBoundTurns);
  } finally {
    try { await app?.close(); } finally {
      try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
    }
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
});
