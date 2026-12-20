import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { BrowserContext, Page } from 'playwright';
import { fixtureCallback } from '../src/server/identity-gate.ts';
import { withBrowser } from './c4-browser-fixture.ts';
import { seedArtifact, seedNote } from './c4-identity-supervisor.ts';
import { nativeId } from './c4-upgrade-v04.ts';
import { artifactRequest } from './c4-artifact-browser.ts';
import { noteRequest } from './c4-note-browser.ts';
import { deliveryPath, verifyDelivery } from './c4-delivery-browser.ts';

export async function verifyFixture(origin: string, spki: string, signal: AbortSignal) {
  const runId = process.env.C4_FIXTURE_RUN_ID;
  assert.ok(runId && /^c4-[a-z0-9-]{1,55}$/.test(runId), 'require a scoped run ID');
  const execute = promisify(execFile);
  const options = { origin, spki };
  const roots: string[] = [];
  const login = `${origin}/login`;
  const startUrl = `${origin}/auth/fixture/start`;
  const button = (page: Page) => page.getByRole('button', { name: 'Start fixture sign-in' });
  const clearSession = (context: BrowserContext) => context.clearCookies({ name: '__Host-c4' });
  const clearFlow = (context: BrowserContext) => context.clearCookies({ name: '__Host-c4-flow' });
  const known = `/api/sessions/${nativeId}`;
  const captureSession = async (context: BrowserContext) => {
    const cookie = (await context.cookies(origin)).find(item => item.name === '__Host-c4');
    assert.ok(cookie?.secure && cookie.httpOnly && cookie.sameSite === 'Strict' && cookie.path === '/');
    return cookie;
  };
  const accessSession = (page: Page, path = known) => page.evaluate(async path => {
    const response = await fetch(path, { signal: AbortSignal.timeout(1_000) });
    return { status: response.status, data: await response.json() };
  }, path);
  const logout = (page: Page) => page.evaluate(async () => (await fetch('/api/logout', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: AbortSignal.timeout(1_000),
  })).status);
  const success = (page: Page) => page.waitForURL(`${origin}/`, { timeout: 7_000 });
  const refused = async (page: Page) => {
    await page.waitForURL(`${login}?failed`, { timeout: 7_000 });
    await page.getByText('Sign-in failed. Start again.', { exact: true }).waitFor({ timeout: 7_000 });
  };
  const start = async (page: Page) => {
    await page.goto(login, { timeout: 7_000 });
    await page.getByRole('heading', { name: 'GitHub sign-in fixture — no GitHub connection.' }).waitFor({ timeout: 7_000 });
    await button(page).click({ timeout: 7_000 });
  };
  const stopped = async (page: Page) => {
    const cdp = await page.context().newCDPSession(page);
    const held = Promise.withResolvers<string>();
    void held.promise.catch(() => {});
    try {
      // Pause the real POST response before Chromium follows its redirect.
      // Deliver its Set-Cookie unchanged; the test can then navigate the return.
      cdp.on('Fetch.requestPaused', event => {
        void (async () => {
          const headers = event.responseHeaders ?? [];
          const target = headers.find(header => header.name.toLowerCase() === 'location')?.value;
          assert.ok(event.responseStatusCode === 303 && target && target.startsWith(`${fixtureCallback}?`),
            'expected a paused top-level return');
          await cdp.send('Fetch.fulfillRequest', {
            requestId: event.requestId,
            responseCode: 200,
            responseHeaders: headers.filter(header => !['location', 'content-length'].includes(header.name.toLowerCase())),
            body: '',
          });
          held.resolve(target);
        })().catch(held.reject);
      });
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: startUrl, requestStage: 'Response' }] });
      await start(page);
      return await Promise.race([held.promise, delay(2_000, undefined, { signal, ref: false }).then(() => {
        throw new Error('Paused start response not observed');
      })]);
    } finally {
      await cdp.send('Fetch.disable');
      await cdp.detach();
    }
  };
  const returned = (page: Page, target: string) => page.goto(target, { timeout: 7_000 });
  let stage = 'disposable Edge setup';
  try {
    await withBrowser(signal, async ({ context: aContext, root, version }) => {
      roots.push(root);
      await withBrowser(signal, async ({ context: bContext, root: other }) => {
        roots.push(other);
        assert.notEqual(other, root);
        const a = aContext.pages()[0];
        const b = bContext.pages()[0];
        const control = await aContext.newPage();
        let external = false;
        let callbackLeak = false;
        let startStatus = 0;
        let returnStatus = 0;
        for (const context of [aContext, bContext]) {
          context.on('request', request => {
            if (!request.url().startsWith(`${origin}/`)) external = true;
            if (request.headers().referer?.startsWith(fixtureCallback)) callbackLeak = true;
          });
          context.on('response', response => {
            if (response.url() === startUrl) startStatus = response.status();
            if (response.url().startsWith(`${fixtureCallback}?`)) returnStatus = response.status();
          });
        }
        const original = async () => {
          for (const [page, actor] of [[a, 'alice'], [b, 'bob']] as const) {
            const { status, data } = await accessSession(page);
            assert.equal(status, 200);
            assert.equal(data.viewer, actor);
            assert.deepEqual(data.turns.map((turn: { author: string }) => turn.author), ['alice', 'bob', 'bob']);
            const note = await noteRequest(page, 'list', { query: seedNote });
            assert.equal(note.code, 200);
            assert.ok(JSON.stringify(note.data).includes(seedNote) && JSON.stringify(note.data).includes('alice'));
            const artifact = await artifactRequest(page, 'list', { sessionId: nativeId });
            assert.equal(artifact.code, 200);
            assert.ok(JSON.stringify(artifact.data).includes(seedArtifact) && JSON.stringify(artifact.data).includes('bob'));
            assert.deepEqual(await page.evaluate(() => [document.cookie, localStorage.length, sessionStorage.length]), ['', 0, 0]);
          }
        };

        stage = 'direct pinned independent admission and shared attribution';
        const posted = a.waitForRequest(request => request.url() === startUrl, { timeout: 7_000 });
        void posted.catch(() => {});
        await start(a);
        stage = `first form navigation (start ${startStatus}, return ${returnStatus})`;
        const firstRequest = await posted;
        assert.ok(firstRequest.isNavigationRequest() &&
          (await firstRequest.headerValue('origin')) === origin, 'only exact-origin document POST');
        await success(a);
        stage = 'second form navigation';
        await start(b);
        await success(b);
        stage = 'shared original attribution';
        await original();
        stage = 'fixture status, explicit owner confirmation and manual reconciliation';
        const confirmed = await verifyDelivery(a, b, origin);
        assert.ok(confirmed);

        stage = 'rotation, replay and cross-browser binding';
        const prior = await captureSession(aContext);
        await start(a);
        await success(a);
        const fresh = await captureSession(aContext);
        assert.notEqual(prior.value, fresh.value);
        await aContext.addCookies([prior]);
        await a.goto(login);
        assert.equal((await accessSession(a)).status, 401);
        assert.equal((await accessSession(a, deliveryPath(nativeId))).status, 401);
        await aContext.addCookies([fresh]);
        const cross = await stopped(a);
        const flow = (await aContext.cookies(origin)).find(item => item.name === '__Host-c4-flow');
        assert.ok(flow?.secure && flow.httpOnly && flow.sameSite === 'Lax');
        await returned(b, cross);
        await refused(b);
        assert.equal((await accessSession(b)).data.viewer, 'bob');
        await returned(a, cross);
        await success(a);
        await returned(a, cross);
        await refused(a);
        assert.equal((await accessSession(a)).data.viewer, 'alice');

        stage = 'unknown, abandoned and expired returns';
        await start(a);
        await refused(a);
        const abandoned = await stopped(a);
        const expired = await stopped(a);
        await returned(a, abandoned);
        await refused(a);
        await delay(500, undefined, { signal });
        await returned(a, expired);
        await refused(a);

        stage = 'logout during exchange and late timeout';
        await control.goto(login);
        await a.goto(login);
        const redirected = a.waitForRequest(request => request.url().startsWith(`${fixtureCallback}?`), { timeout: 7_000 });
        const clicking = button(a).click({ timeout: 7_000 });
        void clicking.catch(() => {});
        await redirected;
        const deadline = performance.now() + 1_500;
        while (true) {
          try {
            await execute('ssh', ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
              '-o', 'ClearAllForwardings=yes', 'homeserver-dev',
              `test -f "$HOME/arena/c4/${runId}/control/exchange"`], { timeout: 1_000, signal });
            break;
          } catch {
            assert.ok(performance.now() < deadline, 'exchange did not enter');
            await delay(30, undefined, { signal });
          }
        }
        assert.equal(await logout(control), 200);
        await clicking;
        await refused(a);
        assert.equal((await accessSession(a)).status, 401);
        await start(a);
        await refused(a);
        assert.equal((await accessSession(a)).status, 401);
        await delay(300, undefined, { signal });

        stage = 'challenge and session capacity';
        for (let index = 0; index < 16; index++) {
          await clearFlow(aContext);
          await stopped(a);
        }
        const lastFlow = (await aContext.cookies(origin)).find(item => item.name === '__Host-c4-flow');
        assert.ok(lastFlow);
        await clearFlow(aContext);
        await start(a);
        await refused(a);
        await aContext.addCookies([lastFlow]);
        await control.goto(login);
        assert.equal(await logout(control), 200);
        for (let index = 0; index < 15; index++) {
          await clearSession(aContext);
          // Free the previous correlation slot by consuming a successful return.
          await start(a);
          await success(a);
        }
        const current = await captureSession(aContext);
        await clearSession(aContext);
        await start(a);
        await refused(a);
        assert.equal((await accessSession(a)).status, 401);
        await aContext.addCookies([current]);
        await start(a);
        await success(a);
        assert.notEqual((await captureSession(aContext)).value, current.value);
        await original();

        stage = 'app and database restart with pending return and active sessions';
        const stale = await stopped(a);
        const aSession = await captureSession(aContext);
        const bSession = await captureSession(bContext);
        console.log(`Headless Edge ${version}: controlled fixture lifecycle passed. Fixture restart checkpoint now.`);
        await a.goto(login);
        const restartDeadline = performance.now() + 35_000;
        while (true) {
          try {
            await a.goto(login, { timeout: 1_000 });
            if ((await accessSession(a)).status === 401) break;
          } catch { /* bounded outage */ }
          assert.ok(performance.now() < restartDeadline, 'fixture restart unavailable');
          await delay(250, undefined, { signal });
        }
        await b.goto(login);
        assert.equal((await accessSession(b)).status, 401);
        assert.equal((await accessSession(b, deliveryPath(nativeId))).status, 401);
        await returned(a, stale);
        await refused(a);
        assert.equal((await accessSession(a)).status, 401);
        assert.equal((await captureSession(aContext)).value, aSession.value);
        assert.equal((await captureSession(bContext)).value, bSession.value);
        await start(a);
        await success(a);
        await start(b);
        await success(b);
        await original();
        stage = 'receipt and reference invalidation across same-volume restart';
        await verifyDelivery(a, b, origin, confirmed);
        assert.ok(!external && !callbackLeak, 'only the fixed origin, and no callback referrer');
      }, undefined, options);
    }, undefined, options);
    for (const path of roots) await assert.rejects(access(path), { code: 'ENOENT' });
    console.log('Fixture restart proofs passed; both disposable profiles removed.');
  } catch (error) {
    const location = error instanceof Error ? /c4-(?:identity|delivery)-browser\.ts:\d+/.exec(error.stack ?? '')?.[0] : undefined;
    throw new Error(`Fixture Edge failed at ${stage}${location ? ` (${location})` : ''}.`);
  }
}
