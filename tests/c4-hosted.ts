import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { createHostedWorkspace } from '../src/conversation/index.ts';
import { createRestrictedProvider } from '../src/model/copilot.ts';
import { hostedAddress, hostedPort, listenHosted } from '../src/server/http.ts';
import { fixtureCallback, provisionBrowserIdentity, provisionFixtureIdentity } from '../src/server/identity-gate.ts';
import { offlineBrowserSecrets, offlinePrompt, offlineTitle } from './c4-hosted-inputs.ts';
import { syntheticProvider } from './c4-hosted-model.ts';
import { authority, generateCert, http, launchHosted, origin, token } from './c4-hosted-support.ts';
import { arenaScratch, assertFree, disposablePostgres, inspectWorkspace, sql } from './c4-postgres.ts';
import { fixtureText, importedId, nativeId, seedReleased } from './c4-upgrade-v04.ts';
import { scriptedProvider, type FixtureResult } from './c4-identity-provider.ts';
import { deliverySlots, readyDeliveryRow } from './c4-delivery-fixture.ts';

test('Linux fixture HTTPS checks navigation, ambiguity and actual membership before issuing', { timeout: 60_000 }, async t => {
  const root = await arenaScratch('identity-test');
  const tls = await generateCert(root);
  const db = await disposablePostgres();
  try {
    await sql(db.settings, client => seedReleased(client, true));
    const migration = spawnSync(process.execPath, ['src/conversation/transcript-import.ts'], {
      env: { ...process.env, C4_DATABASE_FILE: db.settingsFile, C4_IMPORT_SOURCE_FILE: undefined,
        C4_IMPORT_OWNER_FILE: undefined }, encoding: 'utf8', timeout: 12_000,
    });
    assert.equal(migration.status, 0, 'initialize the released schema');
    const model = syntheticProvider('alice');
    const workspace = await createHostedWorkspace(db.settings, new Map([['alice', model.provider]]));
    let server;
    try {
      let next: FixtureResult | undefined;
      let time = Date.now();
      let throwing = false;
      let snapshot: unknown = { rows: [{ id: 'demo-pr-1', state: 'draft', checks: [{ name: 'test', state: 'pending' }] }] };
      const reads: string[][] = [];
      const lookups: string[][] = [];
      let hold: (() => Promise<void>) | undefined;
      const { provider } = scriptedProvider(() => next);
      const inputs = { cert: tls, key: await readFile(join(root, 'key.pem')),
        identity: provisionFixtureIdentity(provider, () => time),
        deliverySlots,
        delivery: (...args: string[]) => {
          reads.push(args);
          if (throwing) throw new Error('synthetic fixture diagnostics');
          return snapshot;
        } };
      server = await listenHosted({ ...workspace, async read(actor, id) {
        lookups.push([actor, id]);
        const result = await workspace.read(actor, id);
        await hold?.();
        return result;
      } }, inputs);
      const call = http(tls, t.signal);
      const startPath = '/auth/fixture/start';
      const sessions = `/api/sessions/${nativeId}`;
      const form = { method: 'POST' };
      const navigation = ['Host', authority, 'Sec-Fetch-Mode', 'navigate', 'Sec-Fetch-Dest', 'document'];
      const getReturn = (path: string, cookie?: string, headers = navigation) => call(path, { cookie, headers });
      const cookieFrom = (response: Awaited<ReturnType<typeof call>>) => response.headers['set-cookie']?.[0]?.split(';')[0];
      const start = async (result: FixtureResult, cookie?: string) => {
        next = result;
        const response = await call(startPath, { ...form, cookie });
        assert.equal(response.code, 303);
        const location = response.headers.location;
        assert.ok(location && location.startsWith(`${fixtureCallback}?`), 'uses fixed callback');
        assert.ok(/^__Host-c4-flow=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Lax$/.test(
          response.headers['set-cookie']?.[0] ?? ''), 'host-only Lax correlation');
        const correlation = cookieFrom(response);
        assert.ok(correlation);
        return { path: location.slice(origin.length), correlation };
      };
      const refused = (response: Awaited<ReturnType<typeof call>>) => {
        assert.equal(response.code, 303);
        assert.equal(response.headers.location, '/login?failed');
        assert.equal(response.text, '');
        assert.equal(response.headers['set-cookie'], undefined);
      };
      assert.equal((await call('/api/login', { ...form, body: '{}' })).code, 404);
      assert.equal((await call(startPath)).code, 404);
      assert.equal((await call(startPath, { ...form, body: '{"actor":"bob","return":"/other"}' })).code, 400);
      for (const headers of [
        ['Host', authority],
        ['Host', authority, 'Host', authority, 'Origin', origin],
        ['Host', authority, 'Origin', origin, 'Origin', origin],
        ['Host', authority, 'Origin', 'https://example.invalid'],
        ['Host', authority, 'Origin', origin, 'Forwarded', `host=${authority}`],
      ]) assert.equal((await call(startPath, { ...form, headers })).code, 403);
      const a = await start({ subject: 'fixture-alice' });
      for (const path of [`${a.path}&state=${'x'.repeat(43)}`, `${a.path}&x=y`, `${a.path}${'x'.repeat(500)}`]) {
        refused(await getReturn(path, a.correlation));
      }
      refused(await getReturn(a.path));
      refused(await getReturn(a.path, `${a.correlation}; ${a.correlation}`));
      refused(await call(a.path, { cookie: a.correlation }));
      assert.equal((await call(a.path, form)).code, 404);
      const good = await getReturn(a.path, a.correlation);
      assert.equal(good.code, 303);
      assert.equal(good.headers.location, '/');
      assert.equal(good.headers['cache-control'], 'no-store');
      assert.equal(good.headers['referrer-policy'], 'no-referrer');
      assert.equal(good.headers['x-frame-options'], 'DENY');
      assert.match(good.headers['set-cookie']?.[0] ?? '', /^__Host-c4=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
      const auth = cookieFrom(good);
      assert.ok(auth);
      assert.equal((await call(sessions, { cookie: auth })).code, 200);
      assert.doesNotMatch((await call(`/sessions/${nativeId}`, { cookie: auth })).text,
        /session-search|Search retained Sessions|session-claim|Current holder|Check request status/);
      assert.equal((await call('/api/sessions/search', { ...form, cookie: auth, body: 'synthetic search' })).code, 404);
      assert.equal((await call(`/api/sessions/${nativeId}/oauth-claim`, { ...form, cookie: auth })).code, 404);
      assert.equal((await call(`/api/sessions/${nativeId}/pending-requests`, { cookie: auth })).code, 404);
      for (const control of ['stop', 'resume', 'status'])
        assert.equal((await call(`/api/sessions/${nativeId}/pending-requests/${control}`, { ...form, cookie: auth })).code, 404);
      assert.equal((await call(`/api/sessions/${nativeId}/oauth-holder`, { cookie: auth })).code, 404);
      const delivery = `${sessions}/delivery-status`;
      const simulation = `${sessions}/delivery-simulation`;
      const postSimulation = (cookie: string | undefined, body: string, path = simulation,
        beforeEnd?: () => Promise<void>) => call(path, { ...form, cookie, body, beforeEnd });
      const status = () => call(delivery, { cookie: auth });
      lookups.length = 0;
      const before = await inspectWorkspace(db.settings);
      const valid = await status();
      assert.equal(valid.code, 200, 'authenticated member can read injected status');
      assert.equal(valid.headers['cache-control'], 'no-store');
      assert.deepEqual(JSON.parse(valid.text), snapshot);
      assert.deepEqual(lookups, [['alice', nativeId]]);
      assert.deepEqual(reads, [[nativeId]]);
      snapshot = { rows: [...(JSON.parse(valid.text).rows), { id: '<synthetic bad row>' }] };
      const invalid = await status();
      assert.equal(invalid.code, 503);
      assert.deepEqual(JSON.parse(invalid.text), { error: { code: 'delivery_unavailable' } });
      assert.deepEqual(await inspectWorkspace(db.settings), before);
      snapshot = undefined;
      assert.equal((await status()).text, invalid.text);
      throwing = true;
      assert.equal((await status()).text, invalid.text);
      throwing = false;
      const bStart = await start({ subject: 'fixture-bob' });
      const bobAuth = cookieFrom(await getReturn(bStart.path, bStart.correlation));
      assert.ok(bobAuth);
      const expires = await start({ subject: 'fixture-alice' });
      const expiryCookie = cookieFrom(await getReturn(expires.path, expires.correlation));
      assert.ok(expiryCookie);
      const unknownStatus = await call(`/api/sessions/${'x'.repeat(24)}/delivery-status`, { cookie: auth });
      assert.equal(unknownStatus.code, 403);
      snapshot = { rows: [readyDeliveryRow()] };
      const ownerView = await status();
      assert.equal(ownerView.code, 200);
      const { id: rowId, evidence: { head }, reference } = JSON.parse(ownerView.text).rows[0];
      assert.match(reference, /^[A-Za-z0-9_-]{43}$/);
      const tuple = { rowId, head, reference };
      const body = JSON.stringify(tuple);
      const bobView = await call(delivery, { cookie: bobAuth });
      assert.equal(JSON.parse(bobView.text).rows[0].reference, undefined);
      assert.equal(JSON.parse((await call(sessions, { cookie: bobAuth })).text).claimant, 'bob');
      const unknownSimulation = await postSimulation(auth, body, `/api/sessions/${'x'.repeat(24)}/delivery-simulation`);
      assert.equal(unknownSimulation.code, 403);
      assert.equal((await postSimulation(auth, body, `/api/sessions/${importedId}/delivery-simulation`)).code, 409);
      assert.equal((await postSimulation(auth, JSON.stringify({ ...tuple, rowId: 'demo-pr-34' }))).code, 409);
      const deniedOwner = await postSimulation(bobAuth, body);
      assert.deepEqual([deniedOwner.code, JSON.parse(deniedOwner.text)], [409, { error: { code: 'delivery_refused' } }]);
      assert.equal(JSON.parse((await status()).text).rows[0].receipt, undefined);
      snapshot = { rows: [readyDeliveryRow(13)] };
      assert.equal((await postSimulation(auth, body)).code, 409, 'stale ready head');
      const latest = JSON.parse((await status()).text).rows[0];
      const latestBody = JSON.stringify({ rowId, head: latest.evidence.head, reference: latest.reference });
      snapshot = { rows: [{ ...readyDeliveryRow(13), evidence: { ...readyDeliveryRow(13).evidence, generation: 14 } }] };
      assert.equal((await postSimulation(auth, latestBody)).code, 409, 'generation changes even at the same head');
      const live = JSON.parse((await status()).text).rows[0];
      const liveBody = JSON.stringify({ rowId, head: live.evidence.head, reference: live.reference });
      const expected = { sessionId: nativeId, rowId, head: live.evidence.head,
        message: 'Simulated delivery recorded — no actual PR updated.' };
      for (const result of [...await Promise.all([postSimulation(auth, liveBody), postSimulation(auth, liveBody)]),
        await postSimulation(auth, liveBody)]) {
        assert.equal(result.code, 200);
        assert.equal(result.headers['cache-control'], 'no-store');
        assert.deepEqual(JSON.parse(result.text), expected);
      }
      const memberRow = JSON.parse((await call(delivery, { cookie: bobAuth })).text).rows[0];
      assert.deepEqual(memberRow.receipt, expected);
      assert.equal(memberRow.reference, undefined);
      snapshot = { rows: [readyDeliveryRow(15)] };
      assert.equal((await postSimulation(auth, liveBody)).code, 409, 'recorded but stale duplicate');
      const replaced = JSON.parse((await status()).text).rows[0];
      assert.deepEqual(replaced.receipt, expected);
      assert.equal(replaced.reference, undefined);
      assert.deepEqual(await inspectWorkspace(db.settings), before);
      reads.length = lookups.length = 0;
      const rejected: [string, NonNullable<Parameters<typeof call>[1]>, number][] = [
        [delivery, {}, 401],
        [delivery, { cookie: auth, method: 'POST' }, 404],
        [delivery, { cookie: auth, method: 'HEAD' }, 404],
        [delivery, { cookie: auth, body: 'synthetic' }, 400],
        [delivery, { cookie: auth, headers: ['Host', authority, 'Transfer-Encoding', 'chunked'] }, 400],
        [`${delivery}?synthetic=input`, { cookie: auth }, 404],
        [`${delivery}/extra`, { cookie: auth }, 404],
        ['/api/sessions/invalid/delivery-status', { cookie: auth }, 404],
        [delivery, { cookie: auth, headers: ['Host', 'invalid'] }, 403],
        [delivery, { cookie: auth, headers: ['Host', authority, 'Host', authority] }, 403],
        [delivery, { cookie: auth, headers: ['Host', authority, 'Origin', 'https://example.invalid'] }, 403],
        [delivery, { cookie: auth, headers: ['Host', authority, 'Origin', origin, 'Origin', origin] }, 403],
        [delivery, { cookie: auth, headers: ['Host', authority, 'X-Forwarded-Host', authority] }, 403],
        [simulation, { ...form, body }, 401],
        [simulation, { cookie: auth }, 404],
        [simulation, { ...form, cookie: auth }, 415],
        [`${simulation}?synthetic=input`, { ...form, cookie: auth, body }, 404],
        [`${simulation}/extra`, { ...form, cookie: auth, body }, 404],
        ['/api/sessions/invalid/delivery-simulation', { ...form, cookie: auth, body }, 404],
        [simulation, { ...form, cookie: auth, body, headers: ['Host', authority] }, 403],
        [simulation, { ...form, cookie: auth, body, headers: ['Host', 'invalid', 'Origin', origin] }, 403],
        [simulation, { ...form, cookie: auth, body, headers: ['Host', authority, 'Origin', 'https://example.invalid'] }, 403],
        ...['{', '[]', '{}', body + ' '.repeat(256), JSON.stringify({ ...tuple, extra: 'synthetic' }),
          body.replace('}', ',"head":"demo-head-12"}'), JSON.stringify({ ...tuple, reference: 'unbounded' }),
          JSON.stringify({ ...tuple, head: 'demo-head-123456789' })].map(
          (body): [string, NonNullable<Parameters<typeof call>[1]>, number] => [simulation, { ...form, cookie: auth, body }, 400]),
      ];
      for (const [path, options, code] of rejected) {
        const result = await call(path, options);
        assert.equal(result.code, code);
        assert.equal(result.headers['cache-control'], 'no-store');
        assert.ok(!result.text.includes('synthetic'));
      }
      assert.deepEqual(lookups, []);
      assert.deepEqual(reads, []);
      time += 8 * 60 * 60 * 1000;
      assert.equal((await call(delivery, { cookie: expiryCookie })).code, 401);
      assert.equal((await postSimulation(expiryCookie, body)).code, 401);
      time -= 8 * 60 * 60 * 1000;
      assert.equal((await call('/api/logout', { ...form, cookie: `${auth}; ${auth}`, body: '{}' })).code, 401);
      const entered = Promise.withResolvers<void>();
      const release = Promise.withResolvers<void>();
      hold = async () => { entered.resolve(); await release.promise; };
      const delayed = postSimulation(auth, liveBody);
      void delayed.catch(() => {});
      const bodyEntered = Promise.withResolvers<void>();
      const bodyRelease = Promise.withResolvers<void>();
      const partial = postSimulation(auth, liveBody, simulation, async () => {
        bodyEntered.resolve();
        await bodyRelease.promise;
      });
      void partial.catch(() => {});
      await Promise.race([Promise.all([entered.promise, bodyEntered.promise]), delay(2_000, undefined, { signal: t.signal }).then(() => {
        throw new Error('Session lookup did not enter');
      })]);
      const logout = await call('/api/logout', { ...form, cookie: auth, body: '{}' });
      release.resolve();
      bodyRelease.resolve();
      hold = undefined;
      assert.equal(logout.code, 200);
      assert.deepEqual(logout.headers['set-cookie']?.map(value => value.split(';')[0]), ['__Host-c4=', '__Host-c4-flow=']);
      assert.equal((await call(sessions, { cookie: auth })).code, 401);
      assert.equal((await delayed).code, 401);
      assert.equal((await partial).code, 401);
      assert.equal((await status()).code, 401);
      assert.equal((await postSimulation(auth, liveBody)).code, 401);
      assert.deepEqual(reads, []);
      refused(await getReturn(a.path, a.correlation));
      const unknown = await start({ subject: 'not-rostered' });
      refused(await getReturn(unknown.path, unknown.correlation));

      // Preserve foreign keys, but remove the real Bob row from this disposable DB.
      await sql(db.settings, client => client.query(`
        INSERT INTO public.c4_membership VALUES (1, 'c4-placeholder');
        UPDATE public.c4_session SET claimant = 'c4-placeholder' WHERE claimant = 'bob';
        UPDATE public.c4_turn SET author = 'c4-placeholder' WHERE author = 'bob';
        UPDATE public.c4_cutover SET owner = 'c4-placeholder' WHERE owner = 'bob';
        DELETE FROM public.c4_membership WHERE actor = 'bob'`));
      const b = await start({ subject: 'fixture-bob' });
      refused(await getReturn(b.path, b.correlation));
      const nonmember = await call(delivery, { cookie: bobAuth });
      assert.deepEqual([nonmember.code, nonmember.text], [unknownStatus.code, unknownStatus.text]);
      const deniedSimulation = await postSimulation(bobAuth, liveBody);
      assert.deepEqual([deniedSimulation.code, deniedSimulation.text], [unknownSimulation.code, unknownSimulation.text]);
      assert.deepEqual(reads, []);
      const writerAuthStart = await start({ subject: 'fixture-alice' });
      const writerAuth = cookieFrom(await getReturn(writerAuthStart.path, writerAuthStart.correlation));
      assert.ok(writerAuth);
      const lookup = Promise.withResolvers<void>();
      const resumeLookup = Promise.withResolvers<void>();
      const lost = Promise.withResolvers<void>();
      workspace.onLoss(lost.resolve);
      hold = async () => { lookup.resolve(); await resumeLookup.promise; };
      const duringLoss = postSimulation(writerAuth, liveBody);
      void duringLoss.catch(() => {});
      const wait = (promise: Promise<void>) => Promise.race([promise, delay(2_000, undefined, {
        signal: t.signal, ref: false,
      }).then(() => { throw new Error('Status fence checkpoint unavailable'); })]);
      try {
        await wait(lookup.promise);
        db.stop();
        await wait(lost.promise);
      } finally {
        resumeLookup.resolve();
        hold = undefined;
      }
      const blocked = await duringLoss;
      assert.equal(blocked.code, 503);
      assert.deepEqual(JSON.parse(blocked.text), { error: { code: 'storage_unavailable' } });
      assert.deepEqual(reads, []);
      assert.deepEqual(model.events, []);
    } finally {
      if (server) await server.close();
      else await workspace.close();
    }
  } finally {
    await db.close();
    await rm(root, { recursive: true, force: true });
    await assertFree(hostedAddress, hostedPort);
    await assertFree('127.0.0.1', 4435);
  }
});

test('Linux LAN HTTPS: private provisioning, preserved history, delayed authorization and writer loss', { timeout: 120_000 }, async t => {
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
    const call = http(await generateCert(root), signal);
    const env = { ...process.env, C4_DATABASE_FILE: settingsFile,
      C4_TLS_CERT_FILE: join(root, 'cert.pem'), C4_TLS_KEY_FILE: join(root, 'key.pem'),
      C4_RUNTIME_DIR: runtime, C4_HOSTED_MODE: 'arena', C4_COPILOT_LOGIN_DIR: undefined, C4_COPILOT_AUTH_SOURCE: undefined,
      C4_BROWSER_IDENTITIES_FILE: browserFile, C4_RETIREMENT_CONFIRMATION_FILE: undefined };
    const launch = (expect = true, override?: NodeJS.ProcessEnv) =>
      launchHosted(['src/server/start-hosted.ts'], { ...env, ...override }, signal, expect);
    const path = '/api/sessions';
    const read = `${path}/${nativeId}`;
    const post = (url: string, cookie: string | undefined, body: object) =>
      call(url, { method: 'POST', cookie, body: JSON.stringify(body) });
    const login = (secret: string) => post('/api/login', undefined, { secret });
    const get = (url: string, cookie?: string) => call(url, { cookie });
    const query = (statement: string) => sql(settings, client => client.query(statement));
    const noLeak = [settings.password, ...Object.values(offlineBrowserSecrets), offlinePrompt, offlineTitle, ...fixtureText];
    const close = async () => {
      await app?.close();
      app?.assertQuiet(noLeak);
      await assertFree(hostedAddress, hostedPort);
      app = undefined;
    };
    const queue = { waiting: 0, active: null, blocked: false };

    await t.test('invalid provisioning, absent, old and partial schema refuse bind', async () => {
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
      await launch(false);
      fixture.stop();
      await launch(false);
      await fixture.start();
      await sql(settings, async client => {
        await seedReleased(client, false);
        // Bob must be removable for the nonmember-cookie check. Seed all
        // historical ownership as Alice before recording the upgrade baseline.
        await client.query("UPDATE public.c4_session SET claimant = 'alice'");
        await client.query("UPDATE public.c4_turn SET author = 'alice'");
      });
      await launch(false);
      const before = await inspectWorkspace(settings);
      assert.equal(before.turns.at(-1)?.status, 'pending');
      const upgrade = spawnSync(process.execPath, ['src/conversation/transcript-import.ts'], {
        env: { ...env, C4_IMPORT_OWNER_FILE: undefined, C4_IMPORT_SOURCE_FILE: undefined }, encoding: 'utf8', timeout: 12_000,
      });
      assert.equal(upgrade.status, 0, 'explicit upgrade');
      assert.equal(upgrade.stdout.trim(), 'Hosted workspace upgraded.');
      assert.equal(upgrade.stderr, '');
      await query('ALTER TABLE public.c4_session RENAME TO c4_session_hidden');
      try { await launch(false); } finally { await query('ALTER TABLE public.c4_session_hidden RENAME TO c4_session'); }
      app = await launch();
      await launch(false);
      assert.deepEqual(await inspectWorkspace(settings), before, 'startup preserves the released pending row');
    });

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
    assert.doesNotMatch((await get(`/sessions/${nativeId}`, alice)).text,
      /session-search|Search retained Sessions|session-claim|Current holder|Check request status/);
    assert.equal((await post('/api/sessions/search', alice, { text: 'synthetic search' })).code, 404);
    assert.equal((await call(`/api/sessions/${nativeId}/oauth-claim`, { method: 'POST', cookie: alice })).code, 404);
    assert.equal((await call(`/api/sessions/${nativeId}/pending-requests`, { cookie: alice })).code, 404);
    for (const control of ['stop', 'resume', 'status'])
      assert.equal((await post(`/api/sessions/${nativeId}/pending-requests/${control}`, alice, {})).code, 404);
    assert.equal((await get(`/api/sessions/${nativeId}/oauth-holder`, alice)).code, 404);
    const inactiveDelivery = await get(`${read}/delivery-status`, alice);
    assert.equal(inactiveDelivery.code, 404);
    assert.deepEqual(JSON.parse(inactiveDelivery.text), { error: { code: 'invalid_request' } });
    const inactiveSimulation = await post(`${read}/delivery-simulation`, alice, {});
    assert.equal(inactiveSimulation.code, 404);
    assert.equal(inactiveSimulation.text, inactiveDelivery.text);
    assert.equal(JSON.parse((await get(read, alice)).text).deliveryStatus, undefined);
    await t.test('member-only operations, historical disposition and keyed-only hosted writer', async () => {
      const before = await inspectWorkspace(settings);
      assert.match((await get(`/sessions/${nativeId}`)).text, /Sign in to Archon-Lite/);
      const blocked = async (cookie: string | undefined, expected: number) => {
        for (const url of [path, read]) assert.equal((await get(url, cookie)).code, expected);
        for (const [url, body] of [[path, {}], [`${read}/rename`, { title: 'denied' }],
          [`${read}/claim`, {}], [`${read}/turn`, { prompt: 'denied', requestId: randomUUID() }],
          [`${read}/runs/1/stop`, {}], [`${read}/runs/1/resume`, { confirmed: true }]] as const) {
          assert.equal((await post(url, cookie, body)).code, expected);
        }
      };
      await blocked(undefined, 401);
      await query("DELETE FROM public.c4_membership WHERE actor = 'bob'");
      try { await blocked(bob, 403); } finally { await query("INSERT INTO public.c4_membership VALUES (1, 'bob')"); }
      assert.deepEqual(await inspectWorkspace(settings), before);
      const list = await get(path, alice);
      assert.equal(list.headers['x-frame-options'], 'DENY');
      assert.equal(list.headers['cache-control'], 'no-store');
      assert.match(String(list.headers['content-security-policy'] ?? ''), /frame-ancestors 'none'/);
      assert.deepEqual(JSON.parse(list.text), before.sessions.map(session => ({ ...session, queue })));
      const last = JSON.parse((await get(read, bob)).text).turns.at(-1);
      assert.equal(last.historicalDisposition, 'interrupted_unknown');
      assert.equal(last.run, null);
      assert.equal((await post(`${read}/runs/1/resume`, alice, { confirmed: true })).code, 404);
      const made = await post(path, alice, {});
      assert.equal(made.code, 201);
      const { id } = JSON.parse(made.text);
      assert.match(id, /^[A-Za-z0-9_-]{24}$/);
      const session = `${path}/${id}`;
      assert.match((await get(`/sessions/${id}`, bob)).text, /<h1>Sessions<\/h1>/);
      assert.deepEqual(JSON.parse((await get(session, bob)).text),
        { id, title: 'Untitled', claimant: 'alice', queue, turns: [], historyOnly: false, viewer: 'bob' });
      const title = offlineTitle + '🦔'.repeat(120 - offlineTitle.length);
      for (const bad of [' ', title + 'x', '\0', 'x'.repeat(65_536)]) {
        assert.equal((await post(`${session}/rename`, bob, { title: bad })).code, 400);
      }
      assert.equal((await post(`${session}/rename`, bob, { title })).code, 200);
      const claims = await Promise.all([post(`${session}/claim`, bob, {}), post(`${session}/claim`, alice, {})]);
      assert.deepEqual(claims.map(r => [r.code, JSON.parse(r.text).claimant]), [[200, 'bob'], [200, 'alice']]);
      assert.equal((await post(`${session}/claim`, bob, {})).code, 200);
      assert.equal((await post(`${session}/turn`, alice, { prompt: 'synthetic wrong claimant', requestId: randomUUID() })).code, 403);
      for (const [payload, status] of [
        [{ prompt: offlinePrompt }, 400],
        [{ prompt: offlinePrompt, requestId: randomUUID() }, 503],
      ] as const) {
        const refused = await post(`${session}/turn`, bob, payload);
        assert.equal(refused.code, status);
        assert.ok(!refused.text.includes(offlinePrompt));
      }
      assert.equal((await get('/api/conversation', bob)).code, 404);
      assert.equal((await post('/api/turn', alice, { prompt: 'legacy bypass' })).code, 404);
      assert.equal((await query('SELECT 1 FROM public.c4_attempt')).rowCount, 0);
      assert.deepEqual((await inspectWorkspace(settings)).turns, before.turns);
    });

    await t.test('member notes use browser authority, not claims or submitted attribution', async () => {
      const before = await inspectWorkspace(settings);
      const create = '/api/notes/create';
      const payload = { requestId: randomUUID(), title: 'Example note', body: '<script>inert text</script>' };
      assert.equal((await post(create, undefined, payload)).code, 401);
      for (const headers of [
        ['Host', authority],
        ['Host', authority, 'Origin', 'https://example.invalid'],
        ['Host', authority, 'Origin', origin, 'Origin', origin],
        ['Host', authority, 'Host', authority, 'Origin', origin],
        ['Host', authority, 'Origin', origin, 'X-Forwarded-Host', authority],
      ]) {
        assert.equal((await call(create, { cookie: alice, method: 'POST', headers, body: JSON.stringify(payload) })).code, 403);
      }
      const created = await post(create, alice, payload);
      assert.equal(created.code, 201);
      const { id } = JSON.parse(created.text);
      assert.ok(Number.isInteger(id));
      const readNote = '/api/notes/read';
      const edit = '/api/notes/edit';
      const list = '/api/notes/list';
      const history = '/api/notes/history';
      const revision = { id, prior: 1, title: payload.title, body: 'New synthetic content' };
      await query(`UPDATE public.c4_session SET claimant = 'alice' WHERE claimant = 'bob';
        DELETE FROM public.c4_membership WHERE actor = 'bob'`);
      try {
        for (const [path, body] of [[readNote, { id }], [edit, revision], [history, { id }], [list, {}]] as const) {
          assert.equal((await post(path, bob, body)).code, 403);
          assert.equal((await post(path, undefined, body)).code, 401);
        }
      } finally {
        await query("INSERT INTO public.c4_membership VALUES (1, 'bob')");
        await sql(settings, async client => {
          for (const session of before.sessions.filter(row => row.claimant === 'bob')) {
            await client.query("UPDATE public.c4_session SET claimant = 'bob' WHERE id = $1", [session.id]);
          }
        });
      }
      assert.equal((await post(`${read}/claim`, bob, {})).code, 200);
      assert.equal(JSON.parse((await post(readNote, bob, { id })).text).canEdit, false);
      assert.equal((await post(edit, bob, revision)).code, 403);
      assert.equal((await post(create, alice, { ...payload, creator: 'bob' })).code, 400);
      assert.equal((await post(create, alice, { ...payload, requestId: payload.requestId.toUpperCase() })).code, 400);
      for (const variation of [{ title: 'four' }, { title: 'x'.repeat(121) },
        { body: '' }, { body: 'x'.repeat(4097) }, { body: '\0' }, { body: '\uD800' }]) {
        assert.equal((await post(create, alice, { ...payload, requestId: randomUUID(), ...variation })).code, 400);
      }
      const make = await post(create, alice, { requestId: randomUUID(), title: '🦔'.repeat(120), body: '🦔'.repeat(4096) });
      assert.equal(make.code, 201);
      for (const [search, expected] of [['', 400], ['x', 200], ['x'.repeat(120), 200], ['x'.repeat(121), 400]] as const) {
        assert.equal((await post(list, bob, { query: search })).code, expected);
      }
      const synthetic = ['ghp_' + 'S'.repeat(36), '-----BEGIN OPENSSH PRIVATE KEY-----', 'https://synthetic:placeholder@example.invalid'];
      noLeak.push(...synthetic, payload.body, revision.body);
      for (const text of synthetic) {
        for (const refused of [await post(create, alice, { ...payload, body: text }),
          await post(edit, alice, { ...revision, body: text }), await post(list, bob, { query: text })]) {
          assert.equal(refused.code, 400);
          assert.deepEqual(JSON.parse(refused.text), { error: { code: 'note_text_refused' } });
        }
      }
      const awaitOnly = token(await login(offlineBrowserSecrets.alice));
      const revoked = await call(edit, { cookie: awaitOnly, method: 'POST', body: JSON.stringify(revision),
        beforeEnd: async () => { assert.equal((await post('/api/logout', awaitOnly, {})).code, 200); } });
      assert.equal(revoked.code, 401);
      const blockedRead = token(await login(offlineBrowserSecrets.bob));
      const blockedEdit = token(await login(offlineBrowserSecrets.alice));
      await sql(settings, async lock => {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE public.c4_note IN ACCESS EXCLUSIVE MODE');
        const pendingRead = post(readNote, blockedRead, { id });
        let pendingEdit: ReturnType<typeof post> | undefined;
        try {
          let waiting = false;
          for (let i = 0; i < 30 && !waiting; ++i) {
            waiting = (await query(`SELECT 1 FROM pg_stat_activity
              WHERE application_name = 'c4-transcript-writer' AND wait_event_type = 'Lock' AND query LIKE '%c4_note%'`)).rowCount === 1;
            if (!waiting) await delay(25, undefined, { signal });
          }
          assert.ok(waiting, 'note read is waiting inside its transaction');
          pendingEdit = post(edit, blockedEdit, revision);
          await delay(100, undefined, { signal });
          for (const cookie of [blockedRead, blockedEdit]) assert.equal((await post('/api/logout', cookie, {})).code, 200);
        } finally { await lock.query('ROLLBACK'); }
        assert.equal((await pendingRead).code, 401);
        assert.equal((await pendingEdit)?.code, 401);
      });
      assert.equal(JSON.parse((await post(readNote, alice, { id })).text).revision, 1);
      assert.equal((await post(edit, alice, revision)).code, 200);
      await sql(settings, client => client.query('UPDATE public.c4_note_revision SET body = $2 WHERE note_id = $1 AND revision = 1',
        [id, synthetic[0]]));
      assert.equal((await post(readNote, alice, { id })).code, 200, 'clean current text remains readable');
      const hidden = await post(history, bob, { id });
      assert.equal(hidden.code, 400);
      assert.deepEqual(JSON.parse(hidden.text), { error: { code: 'note_text_refused' } });
      await sql(settings, client => client.query('UPDATE public.c4_note_revision SET body = $2 WHERE note_id = $1 AND revision = 2',
        [id, synthetic[1]]));
      for (const result of [await post(readNote, bob, { id }), await post(list, bob, {})]) {
        assert.equal(result.code, 400);
        assert.deepEqual(JSON.parse(result.text), { error: { code: 'note_text_refused' } });
      }
      assert.deepEqual((await inspectWorkspace(settings)).turns, before.turns);
    });

    await t.test('artifact POSTs authorize the linked session and refuse unsafe or revoked requests', async () => {
      const route = (action: string) => `/api/artifacts/${action}`;
      const send = (action: string, cookie: string | undefined, fields: object) =>
        post(route(action), cookie, { sessionId: nativeId, ...fields });
      const payload = { requestId: randomUUID(), title: '🦔'.repeat(30), body: '\t' + '🦔'.repeat(2047) + '  \n' };
      const saved = await send('create', alice, payload);
      assert.equal(saved.code, 201);
      assert.equal(saved.headers['cache-control'], 'no-store');
      assert.equal(saved.headers['x-frame-options'], 'DENY');
      const receipt = JSON.parse(saved.text);
      const { id } = receipt;
      assert.equal(receipt.author, 'alice');
      assert.ok(!Object.hasOwn(receipt, 'body'));
      const readArtifact = (cookie?: string, fields: object = {}) => send('detail', cookie, { id, ...fields });
      const result = await readArtifact(bob);
      assert.equal(result.code, 200);
      assert.ok(JSON.parse(result.text).body === payload.body, 'exact UTF-8 edge body is preserved');
      noLeak.push(payload.body);
      for (const headers of [
        ['Host', authority], ['Host', authority, 'Origin', 'https://example.invalid'],
        ['Host', authority, 'Origin', origin, 'Origin', origin], ['Host', authority, 'Host', authority, 'Origin', origin],
        ['Host', authority, 'Origin', origin, 'X-Forwarded-Host', authority],
      ]) {
        assert.equal((await call(route('list'), { method: 'POST', cookie: alice, headers, body: '{}' })).code, 403);
      }
      const other = JSON.parse((await post(path, alice, {})).text).id;
      assert.equal((await readArtifact(bob, { sessionId: other })).code, 404);
      assert.equal((await send('list', bob, { sessionId: other, before: id })).code, 400);
      const noncanonical = 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
      assert.equal((await send('list', bob, { before: noncanonical })).code, 400);
      assert.equal((await readArtifact(bob, { id: noncanonical })).code, 400);
      assert.equal((await readArtifact()).code, 401);
      assert.equal((await get(route('detail'), bob)).code, 404);
      for (const action of ['edit', 'delete', 'import']) assert.equal((await send(action, alice, { id })).code, 404);
      const minimal = JSON.stringify({ sessionId: nativeId });
      const padded = minimal.padEnd(65_536);
      assert.equal((await call(route('list'), { method: 'POST', cookie: bob, body: padded })).code, 200);
      assert.equal((await call(route('list'), { method: 'POST', cookie: bob, body: padded + ' ' })).code, 400);
      const fields = JSON.stringify({ sessionId: nativeId, requestId: randomUUID(), title: 'Synthetic boundary' }).slice(0, -1);
      const invalidUtf8 = Buffer.concat([Buffer.from(`${fields},"body":"`), Buffer.from([0xff]), Buffer.from('"}')]);
      assert.equal((await call(route('create'), { method: 'POST', cookie: alice, body: invalidUtf8 })).code, 400);
      for (const fields of [
        { author: 'bob' }, { sessionId: 'N'.repeat(23) }, { sessionId: '.'.repeat(24) },
        { requestId: noncanonical }, { requestId: '00000000-0000-0000-0000-000000000000' },
        { title: payload.title + 'x' }, { title: 'a\tb' }, { body: payload.body + 'x' },
        { body: ' \t\n' }, { body: 'x\r' }, { body: '\uD800' }, { body: '\u0085' }, { body: '\0' },
        { body: 'x'.repeat(65_536) },
      ]) assert.equal((await send('create', alice, { ...payload, ...fields })).code, 400);
      for (const synthetic of ['ghp_' + 'S'.repeat(36), '-----BEGIN OPENSSH PRIVATE KEY-----', 'https://synthetic:placeholder@example.invalid']) {
        noLeak.push(synthetic);
        const refused = await send('create', alice, { ...payload, body: synthetic });
        assert.equal(refused.code, 400);
        assert.deepEqual(JSON.parse(refused.text), { error: { code: 'artifact_text_refused' } });
      }
      const before = await inspectWorkspace(settings);
      await query(`UPDATE public.c4_session SET claimant = 'alice' WHERE claimant = 'bob';
        DELETE FROM public.c4_membership WHERE actor = 'bob'`);
      try {
        for (const [action, fields] of [['detail', { id }], ['list', {}], ['create', payload]] as const) {
          assert.equal((await send(action, bob, fields)).code, 403);
          assert.equal((await send(action, undefined, fields)).code, 401);
        }
      } finally {
        await sql(settings, async client => {
          await client.query("INSERT INTO public.c4_membership VALUES (1, 'bob')");
          for (const session of before.sessions.filter(row => row.claimant === 'bob')) {
            await client.query("UPDATE public.c4_session SET claimant = 'bob' WHERE id = $1", [session.id]);
          }
        });
      }
      const revoked = token(await login(offlineBrowserSecrets.alice));
      const delayedBody = await call(route('create'), { cookie: revoked, method: 'POST',
        body: JSON.stringify({ ...payload, sessionId: nativeId, requestId: randomUUID() }),
        beforeEnd: async () => { assert.equal((await post('/api/logout', revoked, {})).code, 200); } });
      assert.equal(delayedBody.code, 401);
      const blockedRead = token(await login(offlineBrowserSecrets.bob));
      const blockedSave = token(await login(offlineBrowserSecrets.alice));
      await sql(settings, async lock => {
        await lock.query('BEGIN');
        await lock.query('LOCK TABLE public.c4_artifact IN ACCESS EXCLUSIVE MODE');
        const pendingRead = readArtifact(blockedRead);
        let pendingSave: ReturnType<typeof send> | undefined;
        try {
          let waiting = false;
          for (let i = 0; i < 30 && !waiting; ++i) {
            waiting = (await query(`SELECT 1 FROM pg_stat_activity WHERE application_name = 'c4-transcript-writer'
              AND wait_event_type = 'Lock' AND query LIKE '%c4_artifact%'`)).rowCount === 1;
            if (!waiting) await delay(25, undefined, { signal });
          }
          assert.ok(waiting, 'protected read is delayed inside its transaction');
          pendingSave = send('create', blockedSave, { ...payload, requestId: randomUUID() });
          await delay(100, undefined, { signal });
          for (const cookie of [blockedRead, blockedSave]) assert.equal((await post('/api/logout', cookie, {})).code, 200);
        } finally { await lock.query('ROLLBACK'); }
        assert.equal((await pendingRead).code, 401);
        assert.equal((await pendingSave)?.code, 401);
      });
      assert.equal((await query('SELECT 1 FROM public.c4_artifact')).rowCount, 1);
      assert.deepEqual(await inspectWorkspace(settings), before);
    });

    await t.test('logout during body read and delayed PostgreSQL read prevents stale access', async () => {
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
      assert.ok(!blocked.text.includes(nativeId));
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
    assert.deepEqual(JSON.parse((await get(path, after)).text), saved.sessions.map(session => ({ ...session, queue })));
    fixture.stop();
    assert.equal((await get(path, after)).code, 503);
    await fixture.start();
    assert.equal((await get(path, after)).code, 503, 'loss requires explicit app restart');
    fixture.assertQuiet(noLeak);
    await close();
    app = await launch();
    const blockedCookie = token(await login(offlineBrowserSecrets.bob));
    assert.deepEqual(JSON.parse((await get(path, blockedCookie)).text),
      saved.sessions.map(session => ({ ...session, queue: { ...queue, blocked: true } })));
    await close();
    const challenge = (await query('SELECT retirement_epoch FROM public.c4_execution WHERE workspace_id = 1')).rows[0].retirement_epoch;
    assert.equal(typeof challenge, 'string');
    const confirmation = join(root, 'retirement-confirmation');
    await writeFile(confirmation, `${challenge}\n`, { mode: 0o600, flag: 'wx' });
    app = await launch(true, { C4_RETIREMENT_CONFIRMATION_FILE: confirmation });
    const recoveredCookie = token(await login(offlineBrowserSecrets.bob));
    assert.deepEqual(JSON.parse((await get(path, recoveredCookie)).text), saved.sessions.map(session => ({ ...session, queue })));
    app.assertQuiet([...noLeak, challenge]);
    await close();
    await launch(false, { C4_RETIREMENT_CONFIRMATION_FILE: confirmation });
  } finally {
    try { await app?.close(); } finally {
      try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
    }
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
  }
});

test('Linux LAN HTTPS: committed keyed admission and author-only Stop and fresh Resume', { timeout: 60_000 }, async t => {
  await assertFree(hostedAddress, hostedPort);
  const root = await arenaScratch('hosted-controls');
  const interrupt = new AbortController();
  const cancel = () => interrupt.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const signal = AbortSignal.any([interrupt.signal, t.signal]);
  const late = Promise.withResolvers<void>();
  const retiring = Promise.withResolvers<void>();
  const releaseRetirement = Promise.withResolvers<void>();
  const sent = Promise.withResolvers<void>();
  let contexts = 0;
  const sends: { context: number; prompt: string }[] = [];
  const normalized = 'synthetic  e\u0301\nqueue';
  const aliceModel = createRestrictedProvider(async () => {
    const context = ++contexts;
    return {
      session: {
        async sendAndWait({ prompt }) {
          sends.push({ context, prompt });
          if (context === 1 && prompt === normalized) {
            sent.resolve();
            await late.promise;
          }
          return { data: { content: 'synthetic reply' } };
        },
      },
      async retire() {
        if (context === 1) {
          retiring.resolve();
          await releaseRetirement.promise;
        }
      },
    };
  });
  const bobModel = syntheticProvider('bob');
  const bindings = new Map([['alice', aliceModel], ['bob', bobModel.provider]]);
  let db: Awaited<ReturnType<typeof disposablePostgres>> | undefined;
  let workspace: Awaited<ReturnType<typeof createHostedWorkspace>> | undefined;
  let server: Awaited<ReturnType<typeof listenHosted>> | undefined;
  try {
    const fixture = db = await disposablePostgres();
    const init = spawnSync(process.execPath, ['src/conversation/transcript-import.ts', '--init'], {
      env: { ...process.env, C4_DATABASE_FILE: fixture.settingsFile, C4_IMPORT_OWNER_FILE: undefined,
        C4_IMPORT_SOURCE_FILE: undefined }, encoding: 'utf8', timeout: 12_000,
    });
    assert.equal(init.status, 0, 'explicit pristine init');
    const cert = await generateCert(root);
    workspace = await createHostedWorkspace(fixture.settings, bindings);
    server = await listenHosted(workspace, { cert, key: await readFile(join(root, 'key.pem')),
      identity: provisionBrowserIdentity(offlineBrowserSecrets) });
    const call = http(cert, signal);
    const post = (path: string, cookie: string | undefined, body: object) =>
      call(path, { method: 'POST', cookie, body: JSON.stringify(body) });
    const login = async (actor: keyof typeof offlineBrowserSecrets) =>
      token(await post('/api/login', undefined, { secret: offlineBrowserSecrets[actor] }));
    const alice = await login('alice');
    const bob = await login('bob');
    const create = async () => {
      const result = await post('/api/sessions', alice, {});
      assert.equal(result.code, 201);
      return `/api/sessions/${JSON.parse(result.text).id}`;
    };
    const session = await create();
    const other = await create();
    const get = (cookie = bob) => call(session, { cookie });
    const key = randomUUID();
    const submit = (prompt: string, requestId: string = randomUUID(), cookie = alice) =>
      post(`${session}/turn`, cookie, { prompt, requestId });
    const stop = (runId: string, cookie = alice) => post(`${session}/runs/${runId}/stop`, cookie, {});
    const resume = (runId: string, body: object = { confirmed: true }, cookie = alice) =>
      post(`${session}/runs/${runId}/resume`, cookie, body);
    const assertError = (response: Awaited<ReturnType<typeof call>>, code: number, error: string) => {
      assert.equal(response.code, code);
      assert.deepEqual(JSON.parse(response.text), { error: { code: error } });
    };
    const accepted = (response: Awaited<ReturnType<typeof call>>, code = 202) => {
      assert.equal(response.code, code);
      const value = JSON.parse(response.text);
      assert.deepEqual(Object.keys(value).sort(), ['predecessorId', 'runId', 'state', 'unknownSend']);
      assert.match(value.runId, /^[1-9]\d*$/);
      return value;
    };
    const rows = () => sql(fixture.settings, async client => (await client.query(
      `SELECT a.id::text AS id, a.state, a.send_intent, a.predecessor_id::text, t.author, t.prompt, t.reply
       FROM public.c4_attempt a JOIN public.c4_turn t USING (session_id, position) ORDER BY a.id`,
    )).rows);
    const waitFor = async (id: string, state: string) => {
      const until = performance.now() + 3_000;
      do {
        const row = (await rows()).find(item => item.id === id);
        if (row?.state === state) return row;
        await delay(25, undefined, { signal });
      } while (performance.now() < until);
      assert.fail(`Run did not reach ${state}`);
    };
    const checkpoint = (event: Promise<void>) => Promise.race([
      event, delay(3_000, undefined, { ref: false }).then(() => assert.fail('expected controlled model event')),
    ]);

    assert.equal((await get()).code, 200);
    for (const [prompt, requestId] of [
      [' ', key], ['\0', key], ['\ud800', key], ['ok', 'not-a-uuid'],
      ['ok', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'.toUpperCase()], ['x'.repeat(65_536), key],
    ]) assert.equal((await submit(prompt, requestId)).code, 400);
    assert.equal((await call(`${session}/turn`, { method: 'POST', cookie: alice, body: '{' })).code, 400);
    assert.equal(contexts, 0);
    assert.deepEqual(bobModel.events, []);
    assert.deepEqual(await rows(), []);
    const active = accepted(await submit(` \t${normalized} \n`, key));
    assert.equal(active.state, 'queued');
    assert.equal((await rows())[0].prompt, normalized);
    await checkpoint(sent.promise);
    assert.deepEqual((await rows()).map(({ state, reply }) => [state, reply]), [['running', null]]);
    const queued = accepted(await submit('queued for Stop'));
    assert.equal((await post(`${session}/claim`, bob, {})).code, 200);
    assertError(await stop(active.runId, bob), 404, 'not_found');
    assertError(await resume(queued.runId, { confirmed: true }, bob), 404, 'not_found');
    assertError(await post(`${other}/runs/${active.runId}/stop`, alice, {}), 404, 'not_found');
    const revoked = await login('alice');
    const invalidated = await call(`${session}/runs/${active.runId}/stop`, {
      method: 'POST', cookie: revoked, body: '{}', beforeEnd: async () => {
        assert.equal((await post('/api/logout', revoked, {})).code, 200);
      },
    });
    assertError(invalidated, 401, 'unauthorized');
    assert.equal((await rows())[0].state, 'running');
    assert.deepEqual(accepted(await submit(normalized, key)), { ...active, state: 'running' });
    assertError(await submit(normalized.normalize('NFC'), key), 409, 'request_conflict');
    assertError(await submit('new without claim'), 403, 'wrong_claimant');
    const bobBackup = await login('bob');
    const delayedKey = randomUUID();
    const delayed = await sql(fixture.settings, async lock => {
      await lock.query('BEGIN');
      await lock.query('LOCK TABLE public.c4_attempt IN ACCESS EXCLUSIVE MODE');
      const pending = submit('Bob queued ahead', delayedKey, bobBackup);
      // Attach a rejection handler while SQL still holds the response.
      void pending.catch(() => {});
      try {
        let waiting = false;
        for (let i = 0; i < 30 && !waiting; i++) {
          waiting = (await lock.query(`SELECT 1 FROM pg_locks
            WHERE relation = 'public.c4_attempt'::regclass AND NOT granted`)).rowCount === 1;
          if (!waiting) await delay(25, undefined, { signal });
        }
        assert.ok(waiting, 'keyed submit is in flight before logout');
        assert.equal((await post('/api/logout', bobBackup, {})).code, 200);
      } finally {
        await lock.query('ROLLBACK');
      }
      return pending;
    });
    assertError(delayed, 401, 'unauthorized');
    const ahead = accepted(await submit('Bob queued ahead', delayedKey, bob));
    assert.equal(accepted(await stop(queued.runId), 200).state, 'stopped');
    assertError(await resume(queued.runId, { confirmed: false }), 400, 'invalid_request');
    assertError(await resume(queued.runId, { confirmed: true, prompt: 'override' }), 400, 'invalid_request');
    bindings.delete('alice');
    assertError(await resume(queued.runId), 503, 'model_unavailable');
    assert.equal(accepted(await submit(normalized, key)).runId, active.runId);
    bindings.set('alice', aliceModel);
    const fill = [];
    for (let i = 0; i < 7; i++) fill.push(accepted(await submit(`queued bound ${i}`, randomUUID(), bob)));
    assertError(await resume(queued.runId), 409, 'queue_full');
    assert.equal(accepted(await submit('Bob queued ahead', delayedKey, bob)).runId, ahead.runId);
    assert.equal((await rows()).length, 10);
    for (const waiting of fill) assert.equal(accepted(await stop(waiting.runId, bob), 200).state, 'stopped');

    assert.deepEqual(accepted(await stop(active.runId), 200), { ...active, state: 'stopping', unknownSend: true });
    await checkpoint(retiring.promise);
    const during = await get();
    assert.equal(JSON.parse(during.text).queue.active, 'stopping');
    assert.deepEqual(bobModel.events, []);
    assertError(await resume(active.runId), 409, 'not_resumable');
    const tail = accepted(await resume(queued.runId));
    assert.equal(tail.predecessorId, queued.runId);
    assert.deepEqual((await rows()).filter(row => row.state === 'queued').map(row => row.id), [ahead.runId, tail.runId]);
    late.resolve();
    assert.equal((await rows())[0].reply, null);
    releaseRetirement.resolve();
    await waitFor(active.runId, 'stopped');
    await waitFor(ahead.runId, 'complete');
    await waitFor(tail.runId, 'complete');
    assertError(await stop(ahead.runId, bob), 409, 'not_stoppable');
    const successors = (await Promise.all([resume(active.runId), resume(active.runId)])).map(response => accepted(response));
    assert.equal(successors[0].runId, successors[1].runId);
    assert.equal(successors[0].predecessorId, active.runId);
    assert.ok(BigInt(successors[0].runId) > BigInt(ahead.runId));
    const fresh = await waitFor(successors[0].runId, 'complete');
    assert.equal(fresh.prompt, normalized);
    assert.equal(fresh.author, 'alice');
    assert.deepEqual(sends, [
      { context: 1, prompt: normalized }, { context: 2, prompt: 'queued for Stop' }, { context: 3, prompt: normalized },
    ]);
    assert.equal((await rows()).filter(row => row.predecessor_id === active.runId).length, 1);
    assert.deepEqual(await waitFor(active.runId, 'stopped'), {
      id: active.runId, state: 'stopped', send_intent: true, predecessor_id: null, author: 'alice', prompt: normalized, reply: null,
    });
    const epoch = await sql(fixture.settings, async client => (await client.query(
      'SELECT retirement_epoch FROM public.c4_execution WHERE workspace_id = 1',
    )).rows[0].retirement_epoch);
    const response = await get();
    assert.doesNotMatch(response.text, /retirement|confirmation|sendIntent|fence/i);
    assert.ok(typeof epoch === 'string' && !response.text.includes(epoch));
    await server.close();
    server = undefined;
    // Represent an inherited unconfirmed lifetime in this disposable fixture;
    // the separate recovery suite exercises actual crashes and retirement proof.
    await sql(fixture.settings, client => client.query(
      'UPDATE public.c4_execution SET retirement_clean = false, retirement_epoch = $1 WHERE workspace_id = 1', [epoch],
    ));
    workspace = await createHostedWorkspace(fixture.settings, bindings);
    server = await listenHosted(workspace, { cert, key: await readFile(join(root, 'key.pem')),
      identity: provisionBrowserIdentity(offlineBrowserSecrets) });
    const author = await login('alice');
    assert.equal(JSON.parse((await get(author)).text).queue.blocked, true);
    assertError(await submit('blocked submit', randomUUID(), author), 403, 'wrong_claimant');
    assert.equal((await post(`${session}/claim`, author, {})).code, 200);
    assertError(await submit('blocked submit', randomUUID(), author), 503, 'execution_blocked');
    const count = (await rows()).length;
    assertError(await resume(fill[0].runId, { confirmed: true }, author), 404, 'not_found');
    const blockedBob = await login('bob');
    assertError(await resume(fill[0].runId, { confirmed: true }, blockedBob), 503, 'execution_blocked');
    assertError(await resume(fill[0].runId, { confirmed: true, retirementConfirmation: epoch }, blockedBob), 400, 'invalid_request');
    assert.equal((await rows()).length, count);
    assert.equal(sends.length, 3);
    fixture.assertQuiet([fixture.settings.password, normalized, epoch, 'synthetic reply', ...Object.values(offlineBrowserSecrets)]);
  } finally {
    late.resolve();
    releaseRetirement.resolve();
    try { await (server ? server.close() : workspace?.close()); } finally {
      try { await db?.close(); } finally { await rm(root, { recursive: true, force: true }); }
    }
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    await assertFree(hostedAddress, hostedPort);
    await assertFree('127.0.0.1', 4435);
  }
});
