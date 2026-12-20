import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { parseBrowserSecrets } from '../src/server/identity-gate.ts';
import { BrowserSetupFailure, interruption, withBrowser } from './c4-browser-fixture.ts';
import { fixtureBlock, fixtureFirst, fixtureFollowUp, fixtureHold, fixtureQueued, offlineBrowserSecrets, offlineTitle } from './c4-hosted-inputs.ts';
import { fixtureText, nativeId } from './c4-upgrade-v04.ts';
import { exerciseNotes, noteRequest, showNote } from './c4-note-browser.ts';
import { artifactCapacityId, artifactRequest, exerciseArtifacts, showArtifact } from './c4-artifact-browser.ts';
import { statusRequest, verifyArenaDeliveryAbsent } from './c4-delivery-browser.ts';

declare global {
  interface Window {
    c4ReadProbe: { starts: number[]; timeouts: number[]; inflight: number; max: number; hold: boolean };
  }
}

const origin = `https://${hostedAddress}:${hostedPort}`;
const run = interruption();
const signal = AbortSignal.any([run.signal, AbortSignal.timeout(260_000)]);
const roots: string[] = [];
const offline = process.argv.includes('--offline');
let browserSecrets = offlineBrowserSecrets;
let stage = 'private inputs';
const ready = (page: Page) => page.getByText('Ready', { exact: true }).waitFor({ timeout: 7_000 });
const heading = (page: Page) => page.getByRole('heading', { name: 'Sign in to Archon-Lite' });
const clickLogin = async (page: Page, secret: string) => {
  await page.getByLabel('Operator secret').fill(secret);
  await page.getByRole('button', { name: 'Sign in' }).click();
};
async function login(page: Page, actor: keyof typeof offlineBrowserSecrets) {
  await heading(page).waitFor({ timeout: 7_000 });
  await clickLogin(page, browserSecrets[actor]);
  await ready(page);
}
const cookieStatus = (page: Page, id: string, submit = false) => page.evaluate(async ({ id, submit }) => {
  try {
    return (await fetch(`/api/sessions/${id}${submit ? '/turn' : ''}`, {
      ...(submit ? { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId: crypto.randomUUID(), prompt: 'synthetic stale send' }) } : {}),
      signal: AbortSignal.timeout(1_000),
    })).status;
  } catch { return 0; }
}, { id, submit }).catch(() => 0); // Automatic 401 navigation can replace the execution context.

async function checkPolling(page: Page, reader: Page, id: string, link: string) {
  const api = '/api/sessions';
  const { list, detail } = await reader.evaluate(async ({ api, id }) => ({
    list: await (await fetch(api)).json(),
    detail: await (await fetch(`${api}/${id}`)).json(),
  }), { api, id });
  await page.clock.install();
  await page.addInitScript(({ api, list, detail }) => {
    const probe = { starts: [] as number[], timeouts: [] as number[], inflight: 0, max: 0, hold: false };
    window.c4ReadProbe = probe;
    // Isolate the UI scheduler from the real worker's independent 60 s limit.
    // Deliver synthetic read latency and timeout in the same virtual clock.
    const timeoutBySignal = new WeakMap<AbortSignal, number>();
    AbortSignal.timeout = milliseconds => {
      const abort = new AbortController();
      timeoutBySignal.set(abort.signal, milliseconds);
      setTimeout(() => abort.abort(), milliseconds);
      return abort.signal;
    };
    const original = window.fetch.bind(window);
    window.fetch = async (url, options) => {
      if (options?.method || (url !== api && url !== `${api}/${detail.id}`)) return original(url, options);
      probe.starts.push(performance.now());
      probe.timeouts.push((options?.signal && timeoutBySignal.get(options.signal)) ?? 0);
      probe.max = Math.max(probe.max, ++probe.inflight);
      try {
        if (probe.hold) await new Promise<never>((_, reject) => {
          options?.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true });
        });
        else if (probe.starts.length === 1) await new Promise(resolve => setTimeout(resolve, 3_000));
        // Avoid a real response stream competing with the virtual timer.
        const response = new Response();
        response.json = async () => url === api ? list : detail;
        return response;
      } finally {
        probe.inflight--;
      }
    };
  }, { api, list, detail });
  const probe = () => page.evaluate(() => window.c4ReadProbe);
  await page.goto(link, { timeout: 7_000 });
  await page.clock.runFor(66_000);
  await page.getByText('Automatic refresh ended. Use Refresh to check saved status.').waitFor({ timeout: 7_000 });
  const { starts, timeouts, max, inflight } = await probe();
  stage = `65-second window and serialized read cadence (${starts.length} reads)`;
  assert.equal(max, 1);
  assert.equal(inflight, 0);
  assert.ok(starts.length >= 60 && starts.length <= 65);
  assert.ok(starts[starts.length - 1] - starts[0] < 65_000);
  assert.ok(starts.slice(1).every((start, index) => start - starts[index] >= 1_000));
  assert.ok(timeouts.length === starts.length && timeouts.every(value => value === 5_000));
  await page.clock.runFor(5_000);
  assert.equal((await probe()).starts.length, starts.length);

  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  stage = 'manual refresh while a timed read is held';
  await page.evaluate(() => { window.c4ReadProbe.hold = true; });
  await refresh.click();
  await page.clock.runFor(100);
  assert.equal((await probe()).inflight, 1);
  assert.ok(await page.getByRole('button', { name: 'Claim session' }).isEnabled());
  await page.clock.runFor(5_000);
  await page.getByText('Read unavailable. Use Refresh to check saved status.').waitFor({ timeout: 7_000 });
  await page.evaluate(() => { window.c4ReadProbe.hold = false; });
  await refresh.click();
  await page.clock.runFor(7_000);
  assert.equal(await page.locator('#read-status').textContent(), '');
  assert.equal((await probe()).max, 1);
}

if (process.argv[2] === '--fixture') {
  try {
    const pin = process.env.C4_TLS_SPKI;
    assert.ok(pin && /^[A-Za-z0-9+/]{43}=$/.test(pin), 'require a disposable SHA-256 SPKI pin');
    const { verifyFixture } = await import('./c4-identity-browser.ts');
    await verifyFixture(origin, pin, signal);
  } catch (error) {
    console.error(error instanceof Error && error.message.startsWith('Fixture Edge failed at ') ?
      error.message : 'Fixture Edge setup failed.');
    process.exitCode = 1;
  } finally {
    run.dispose();
  }
} else try {
  const pin = process.env.C4_TLS_SPKI;
  assert.ok(pin && /^[A-Za-z0-9+/]{43}=$/.test(pin));
  if (!offline) {
    const file = process.env.C4_BROWSER_IDENTITIES_FILE;
    assert.ok(file);
    browserSecrets = parseBrowserSecrets(await readFile(file, 'utf8'));
  }
  const hosted = { origin, spki: pin };
  stage = 'wrong pin rejection';
  await withBrowser(signal, async ({ context, root }) => {
    roots.push(root);
    await assert.rejects(context.pages()[0].goto(origin, { timeout: 7_000 }), /net::ERR_CERT_/);
  }, undefined, { origin, spki: randomBytes(32).toString('base64') });

  await withBrowser(signal, async ({ context: alice, root, version }) => {
    roots.push(root);
    await withBrowser(signal, async ({ context: bob, root: other }) => {
      roots.push(other);
      assert.notEqual(root, other);
      const a = alice.pages()[0];
      const b = bob.pages()[0];
      let deliveryRequests = 0;
      for (const page of [a, b]) page.on('request', request => { if (statusRequest(request)) deliveryRequests++; });
      if (offline) {
        stage = 'authenticated nonmember Edge refusal against real membership';
        await b.goto(origin, { timeout: 7_000 });
        await clickLogin(b, browserSecrets.bob);
        await b.getByRole('heading', { name: 'Sessions', exact: true }).waitFor({ timeout: 7_000 });
        const listArtifacts = () => artifactRequest(b, 'list', { sessionId: nativeId });
        assert.equal((await listArtifacts()).code, 403);
        assert.equal((await artifactRequest(b, 'detail', { sessionId: nativeId, id: artifactCapacityId })).code, 403);
        assert.equal((await artifactRequest(b, 'create', { sessionId: nativeId })).code, 403);
        console.log('Nonmember artifact checks passed. Membership checkpoint now.');
        const deadline = Date.now() + 12_000;
        while ((await listArtifacts()).code === 403) {
          assert.ok(Date.now() < deadline, 'fixture membership was not restored');
          await delay(250, undefined, { signal });
        }
        assert.equal((await listArtifacts()).code, 200);
        await b.getByRole('button', { name: 'Sign out' }).click();
        await heading(b).waitFor({ timeout: 7_000 });
      }
      stage = 'direct pinned login and creation';
      const home = await a.goto(origin, { timeout: 7_000 });
      assert.equal(home?.headers()['cache-control'], 'no-store');
      assert.equal(home?.headers()['x-frame-options'], 'DENY');
      await clickLogin(a, 'disposable-invalid-login');
      await a.getByText('Sign-in failed.', { exact: true }).waitFor({ timeout: 7_000 });
      await login(a, 'alice');
      await a.getByRole('link', { name: '<Renamed imported history>' }).waitFor({ timeout: 7_000 });
      let notes: { id: number; history: string } | undefined;
      if (offline) {
        stage = 'controlled workspace notes, explicit reconciliation and attributed history';
        await b.goto(origin, { timeout: 7_000 });
        await login(b, 'bob');
        const id = await exerciseNotes(a, b);
        notes = { id, history: await showNote(b) };
        assert.equal(await b.getByRole('button', { name: 'Edit note' }).count(), 0);
        let reloadWrites = 0;
        const countWrite = (request: import('playwright').Request) => {
          if (/\/api\/notes\/(?:create|edit)$/.test(request.url())) reloadWrites++;
        };
        a.on('request', countWrite);
        await a.reload({ timeout: 7_000 });
        await ready(a);
        await a.locator('#note-list > li').first().waitFor({ timeout: 7_000 });
        a.off('request', countWrite);
        assert.equal(reloadWrites, 0);
        assert.equal(await a.getByRole('button', { name: 'Resend same note' }).isVisible(), false);
        for (const page of [a, b]) assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
        await b.getByRole('button', { name: 'Sign out' }).click();
        await heading(b).waitFor({ timeout: 7_000 });
        stage = 'shared chat after notes';
      }
      await a.getByRole('button', { name: 'New session' }).click();
      await a.getByRole('heading', { name: 'Untitled' }).waitFor({ timeout: 7_000 });
      assert.equal(await a.locator('#claimant').textContent(), 'alice');
      await a.getByLabel('Session title').fill(offlineTitle);
      await a.getByRole('button', { name: 'Rename' }).click();
      await a.getByRole('heading', { name: offlineTitle }).waitFor({ timeout: 7_000 });
      assert.equal(await a.locator('img').count(), 0);
      const link = await a.getByLabel('Session link').inputValue();
      assert.equal(link, a.url());
      const id = new URL(link).pathname.split('/').at(-1);
      assert.ok(id && /^[\w-]{24}$/.test(id));
      stage = 'arena has no status UI, automatic read or authenticated endpoint';
      assert.equal(deliveryRequests, 0);
      await verifyArenaDeliveryAbsent(a, id);
      assert.equal(deliveryRequests, 2);
      await a.getByRole('button', { name: 'Copy link' }).click();
      await a.getByText(/^(Link copied\.|Select and copy the session link\.)$/).waitFor({ timeout: 7_000 });
      const send = async (page: Page, prompt: string) => {
        await page.getByLabel('Message', { exact: true }).fill(prompt);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
      };
      const marker = `c4-${randomBytes(12).toString('hex')}`;
      await send(a, offline ? fixtureFirst : `Remember this synthetic label for the next turn: ${marker}. Reply only with the label.`);
      await a.waitForFunction(expected => document.querySelectorAll('#messages li pre')[1]?.textContent === expected,
        offline ? 'alice accepted' : marker, { timeout: offline ? 7_000 : 65_000 });
      await send(a, offline ? fixtureFollowUp : 'Use the synthetic label I asked you to remember. Reply only with that label again.');
      await a.waitForFunction(expected => document.querySelectorAll('#messages li pre')[3]?.textContent === expected,
        offline ? `alice remembered ${fixtureFirst}` : marker, { timeout: offline ? 7_000 : 65_000 });
      stage = 'share, independent logout, claim and imported transcript';
      await b.goto(link, { timeout: 7_000 });
      assert.equal(await cookieStatus(b, id), 401);
      if (offline) assert.equal((await artifactRequest(b, 'list', { sessionId: id })).code, 401);
      assert.deepEqual(await bob.cookies(origin), []);
      await login(b, 'bob');
      await b.getByRole('heading', { name: offlineTitle }).waitFor({ timeout: 7_000 });
      assert.deepEqual(await b.locator('#messages li pre').allTextContents(), await a.locator('#messages li pre').allTextContents());
      const [aCookie] = await alice.cookies(origin);
      const [bCookie] = await bob.cookies(origin);
      assert.ok(aCookie.httpOnly && bCookie.httpOnly && aCookie.value !== bCookie.value);
      assert.equal(await b.locator('#claimant').textContent(), 'alice');
      assert.equal(deliveryRequests, 2);
      await verifyArenaDeliveryAbsent(b, id);
      assert.equal(deliveryRequests, 4);
      const claimBob = async () => {
        await b.getByRole('button', { name: 'Claim session' }).click();
        await b.locator('#claimant').getByText('bob', { exact: true }).waitFor({ timeout: 7_000 });
      };
      let artifact: string | undefined;
      if (offline) {
        stage = 'controlled session artifacts, receipt reconciliation and literal preview';
        artifact = await exerciseArtifacts(a, b, id, claimBob);
        await a.getByRole('button', { name: 'Claim session' }).click();
        await a.locator('#claimant').getByText('alice', { exact: true }).waitFor({ timeout: 7_000 });
      }
      if (offline) {
        stage = 'controlled held send, lost acknowledgement and explicit same-key resend';
        const row = (prompt: string) => a.locator('#messages li').filter({ has: a.getByText(prompt, { exact: true }) });
        const runRow = row(fixtureHold);
        const queued = row(fixtureQueued);
        await send(a, fixtureHold);
        await runRow.getByText('Running.', { exact: true }).waitFor({ timeout: 7_000 });
        const writes: string[] = [];
        a.on('request', request => {
          if (request.method() === 'POST' && request.url() === `${origin}/api/sessions/${id}/turn`) {
            writes.push(request.postData() ?? '');
          }
        });
        // Let the real TLS POST commit, then hide only its first response from the UI.
        await a.evaluate(() => {
          const original = window.fetch.bind(window);
          let drop = true;
          window.fetch = async (url, options) => {
            const result = await original(url, options);
            if (drop && typeof url === 'string' && url.endsWith('/turn') && options?.method === 'POST' && result.status === 202) {
              drop = false;
              throw new TypeError('Controlled missing response');
            }
            return result;
          };
        });
        await send(a, fixtureQueued);
        await a.locator('#unconfirmed').waitFor({ timeout: 7_000 });
        await queued.getByText('Queued.', { exact: true }).waitFor({ timeout: 7_000 });
        assert.equal(writes.length, 1);
        assert.match(await a.locator('#queue').textContent() ?? '', /1 queued · running/);
        assert.match(await a.locator('#sessions li').filter({ hasText: offlineTitle }).textContent() ?? '', /1 queued · running/);
        await a.getByRole('button', { name: 'Resend same request' }).click();
        await a.locator('#unconfirmed').waitFor({ state: 'hidden', timeout: 7_000 });
        assert.deepEqual(writes, [writes[0], writes[0]]);
        await a.reload({ timeout: 7_000 });
        await queued.getByText('Queued.', { exact: true }).waitFor({ timeout: 7_000 });
        assert.equal(await queued.count(), 1);
        assert.equal(writes.length, 2);

        stage = 'claim transfer, queued Stop, running retirement and confirmed fresh Resume';
        await claimBob();
        await b.getByText('Running.', { exact: true }).waitFor({ timeout: 7_000 });
        assert.equal(await b.getByRole('button', { name: 'Stop', exact: true }).count(), 0);
        await a.locator('#claimant').getByText('bob', { exact: true }).waitFor({ timeout: 7_000 });
        await queued.getByRole('button', { name: 'Stop' }).click();
        await queued.getByText('Stopped.', { exact: true }).waitFor({ timeout: 7_000 });
        await runRow.getByRole('button', { name: 'Stop' }).click();
        await runRow.getByText('Stopping; waiting for retirement. Outcome unknown.', { exact: true }).waitFor({ timeout: 7_000 });
        await runRow.getByText('Stopped. Outcome unknown.', { exact: true }).waitFor({ timeout: 7_000 });
        const resume = runRow.getByRole('button', { name: 'Resume' });
        const requestPath = new RegExp(`/api/sessions/${id}/runs/[0-9]+/resume$`);
        let resumes = 0;
        a.on('request', request => { if (requestPath.test(request.url())) resumes++; });
        let confirmation = '';
        a.once('dialog', async dialog => { confirmation = dialog.message(); await dialog.dismiss(); });
        await resume.click();
        assert.match(confirmation, /Prior context is lost.*may have reached/);
        assert.equal(resumes, 0);
        a.once('dialog', dialog => dialog.accept());
        await resume.click();
        await a.waitForFunction(() => document.querySelectorAll('#messages li pre').length === 8,
          undefined, { timeout: 7_000 });
        assert.equal(resumes, 1);
        assert.equal(await a.locator('#messages li pre').last().textContent(), 'alice accepted');
        assert.equal(await queued.count(), 1);
        await b.getByRole('button', { name: 'Refresh', exact: true }).click();
        await b.getByText('Stopped. Outcome unknown.', { exact: true }).waitFor({ timeout: 7_000 });
        assert.equal(await b.getByRole('button', { name: 'Resume' }).count(), 0);
      } else {
        await claimBob();
        await send(b, 'Synthetic unbound refusal');
        await b.getByText('No model is available for this author. Nothing was sent.', { exact: true }).waitFor({ timeout: 7_000 });
        assert.ok(!await b.locator('#history-only').isVisible());
      }
      const rowsBefore = await a.locator('#messages li pre').allTextContents();
      if (!offline) assert.deepEqual(await b.locator('#messages li pre').allTextContents(), rowsBefore);
      await a.reload({ timeout: 7_000 });
      await ready(a);
      assert.equal(await a.locator('#claimant').textContent(), 'bob');
      await b.getByRole('button', { name: 'Sign out' }).click();
      await heading(b).waitFor({ timeout: 7_000 });
      assert.equal(await cookieStatus(b, id), 401);
      if (artifact) assert.equal((await artifactRequest(b, 'detail', { sessionId: id, id: artifact })).code, 401);
      assert.equal(await cookieStatus(a, id), 200);
      await login(b, 'bob');
      const showImported = async (page: Page) => {
        await page.getByRole('link', { name: '<Renamed imported history>' }).click();
        await ready(page);
        await page.getByText('Interrupted. Outcome unknown.', { exact: true }).waitFor({ timeout: 7_000 });
        const rows = await page.locator('#messages li pre').allTextContents();
        assert.deepEqual(rows, fixtureText);
        assert.equal(await page.getByRole('button', { name: 'Resume' }).count(), 0);
        assert.equal(await page.locator('img').count(), 0);
        assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
      };
      await Promise.all([showImported(a), showImported(b)]);
      // Preserve the old cookies on a same-origin document without the app's
      // automatic 401 reload racing this explicit restart/navigation check.
      const detailUrl = `${origin}/api/sessions/${id}`;
      const probeDocuments = await Promise.all([a.goto(detailUrl, { timeout: 7_000 }), b.goto(detailUrl, { timeout: 7_000 })]);
      assert.ok(probeDocuments.every(response => response?.status() === 200));
      console.log(`Headless Edge ${version}: direct pin, independent profiles, shared link, claim and inert history passed. Restart checkpoint now.`);

      stage = 'invalidate both old sessions after restart';
      const deadline = Date.now() + 70_000;
      while (true) {
        signal.throwIfAborted();
        assert.ok(Date.now() < deadline, 'restart was not observed');
        const statuses = await Promise.all([cookieStatus(a, id), cookieStatus(b, id)]);
        if (statuses.every(status => status === 401)) break;
        await delay(250, undefined, { signal });
      }
      for (const page of [a, b]) assert.equal(await cookieStatus(page, id, true), 401);
      if (notes) {
        for (const page of [a, b]) assert.equal((await noteRequest(page, 'history', { id: notes.id })).code, 401);
      }
      if (artifact) {
        for (const page of [a, b]) assert.equal((await artifactRequest(page, 'detail', { sessionId: id, id: artifact })).code, 401);
      }
      await Promise.all([a.goto(link, { timeout: 7_000 }), b.goto(link, { timeout: 7_000 })]);
      await Promise.all([login(a, 'alice'), login(b, 'bob')]);
      for (const page of [a, b]) {
        assert.equal(page.url(), link);
        assert.equal(await page.locator('#claimant').textContent(), 'bob');
        assert.equal(await page.getByRole('heading', { name: offlineTitle }).count(), 1);
        assert.deepEqual(await page.locator('#messages li pre').allTextContents(), rowsBefore);
        assert.ok(await page.locator('#history-only').isVisible());
        if (artifact) await showArtifact(page);
      }
      await Promise.all([showImported(a), showImported(b)]);
      if (offline) {
        if (notes) {
          stage = 'identical note history after same-volume restart';
          const page = await bob.newPage();
          try {
            await page.goto(origin, { timeout: 7_000 });
            assert.equal(await showNote(page), notes.history);
          } finally { await page.close(); }
        }
        stage = 'bounded browser reads, timeout and manual refresh';
        const polling = await alice.newPage();
        try { await checkPolling(polling, a, id, link); } finally { await polling.close(); }
        stage = 'durable missing retirement proof and blocked controls';
        await Promise.all([a.goto(link, { timeout: 7_000 }), b.goto(link, { timeout: 7_000 })]);
        await Promise.all([ready(a), ready(b)]);
        await send(b, fixtureBlock);
        const blocked = b.locator('#messages li').filter({ has: b.getByText(fixtureBlock, { exact: true }) });
        await blocked.getByText('Running.', { exact: true }).waitFor({ timeout: 7_000 });
        await blocked.getByRole('button', { name: 'Stop' }).click();
        for (const page of [a, b]) {
          await page.locator('#queue').getByText(/execution blocked/).waitFor({ timeout: 7_000 });
          assert.equal(await page.getByRole('button', { name: 'Resume' }).count(), 0);
        }
        assert.equal(await blocked.getByText('Stopping; waiting for retirement. Outcome unknown.', { exact: true }).count(), 1);
        await send(b, 'Synthetic blocked refusal');
        await b.getByText('Execution is blocked pending verified retirement.', { exact: true }).waitFor({ timeout: 7_000 });
      }
      assert.equal(deliveryRequests, 4, 'only the four explicit GET/POST denial probes');
    }, undefined, hosted);
  }, undefined, hosted);
  for (const path of roots) await assert.rejects(access(path), { code: 'ENOENT' });
  console.log('Both stale sessions rejected; reauthentication restored history and claimant; disposable profiles removed.');
} catch (error) {
  const category = error instanceof BrowserSetupFailure ? error.message :
    error instanceof assert.AssertionError ? 'unexpected result' : 'runner unavailable';
  const location = error instanceof Error ? /(c4-(?:verify-hosted|note-browser|artifact-browser|delivery-browser)\.ts:\d+):\d+/.exec(error.stack ?? '')?.[1] : undefined;
  console.error(`Hosted browser acceptance failed at ${stage} (${category}${location ? `, runner line ${location}` : ''}).`);
  process.exitCode = 1;
} finally {
  run.dispose();
}
