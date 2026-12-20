import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { BrowserSetupFailure, interruption, withBrowser } from './c4-browser-fixture.ts';
import { fixtureFirst, fixtureFollowUp, offlineBrowserSecrets, offlinePrompt, offlineTitle } from './c4-hosted-inputs.ts';

const origin = `https://${hostedAddress}:${hostedPort}`;
const run = interruption();
const signal = AbortSignal.any([run.signal, AbortSignal.timeout(135_000)]);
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
        body: JSON.stringify({ prompt: 'synthetic stale send' }) } : {}),
      signal: AbortSignal.timeout(1_000),
    })).status;
  } catch { return 0; }
}, { id, submit });

try {
  const pin = process.env.C4_TLS_SPKI;
  assert.ok(pin && /^[A-Za-z0-9+/]{43}=$/.test(pin));
  if (!offline) {
    const file = process.env.C4_BROWSER_IDENTITIES_FILE;
    assert.ok(file);
    const config = JSON.parse(await readFile(file, 'utf8'));
    assert.ok(typeof config.alice === 'string' && typeof config.bob === 'string' && config.alice !== config.bob);
    browserSecrets = config;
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
      stage = 'direct pinned login and creation';
      await a.goto(origin, { timeout: 7_000 });
      await clickLogin(a, 'disposable-invalid-login');
      await a.getByText('Sign-in failed.', { exact: true }).waitFor({ timeout: 7_000 });
      await login(a, 'alice');
      await a.getByRole('link', { name: 'Imported transcript' }).waitFor({ timeout: 7_000 });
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
      await a.getByRole('button', { name: 'Copy link' }).click();
      await a.getByText(/^(Link copied\.|Select and copy the session link\.)$/).waitFor({ timeout: 7_000 });
      const send = async (page: Page, prompt: string) => {
        await page.getByLabel('Message', { exact: true }).fill(prompt);
        await page.getByRole('button', { name: 'Send', exact: true }).click();
      };
      const marker = `c4-${randomBytes(12).toString('hex')}`;
      await send(a, offline ? fixtureFirst : `Remember this synthetic label for the next turn: ${marker}. Reply only with the label.`);
      if (offline) {
        await a.getByText('Waiting for the turn…', { exact: true }).waitFor({ timeout: 7_000 });
        // See committed admission before dropping the POST response on navigation.
        await a.waitForFunction(async session => (await (await fetch(`/api/sessions/${session}`)).json())
          .turns?.[0]?.status === 'pending', id, { timeout: 7_000 });
        await a.reload({ timeout: 7_000 });
      }
      await a.waitForFunction(expected => document.querySelectorAll('#messages li pre')[1]?.textContent === expected,
        offline ? 'alice accepted' : marker, { timeout: offline ? 7_000 : 65_000 });
      await send(a, offline ? fixtureFollowUp : 'Use the synthetic label I asked you to remember. Reply only with that label again.');
      await a.waitForFunction(expected => document.querySelectorAll('#messages li pre')[3]?.textContent === expected,
        offline ? `alice remembered ${fixtureFirst}` : marker, { timeout: offline ? 7_000 : 65_000 });
      const rowsBefore = await a.locator('#messages li pre').allTextContents();

      stage = 'share, independent logout, claim and imported transcript';
      await b.goto(link, { timeout: 7_000 });
      assert.equal(await cookieStatus(b, id), 401);
      assert.deepEqual(await bob.cookies(origin), []);
      await login(b, 'bob');
      await b.getByRole('heading', { name: offlineTitle }).waitFor({ timeout: 7_000 });
      assert.deepEqual(await b.locator('#messages li pre').allTextContents(), rowsBefore);
      const [aCookie] = await alice.cookies(origin);
      const [bCookie] = await bob.cookies(origin);
      assert.ok(aCookie.httpOnly && bCookie.httpOnly && aCookie.value !== bCookie.value);
      assert.equal(await b.locator('#claimant').textContent(), 'alice');
      await b.getByRole('button', { name: 'Claim session' }).click();
      await b.locator('#claimant').getByText('bob', { exact: true }).waitFor({ timeout: 7_000 });
      await send(b, 'Synthetic unbound refusal');
      await b.getByText('No model is available for this author. Nothing was sent.', { exact: true }).waitFor({ timeout: 7_000 });
      assert.deepEqual(await b.locator('#messages li pre').allTextContents(), rowsBefore);
      assert.ok(!await b.locator('#history-only').isVisible());
      await a.reload({ timeout: 7_000 });
      await ready(a);
      assert.equal(await a.locator('#claimant').textContent(), 'bob');
      await b.getByRole('button', { name: 'Sign out' }).click();
      await heading(b).waitFor({ timeout: 7_000 });
      assert.equal(await cookieStatus(b, id), 401);
      assert.equal(await cookieStatus(a, id), 200);
      await login(b, 'bob');
      const showImported = async (page: Page) => {
        await page.getByRole('link', { name: 'Imported transcript' }).click();
        await ready(page);
        await page.getByText('Interrupted. Outcome unknown.', { exact: true }).waitFor({ timeout: 7_000 });
        const rows = await page.locator('#messages li pre').allTextContents();
        assert.ok(rows.length === 4 && rows[1] === offlineTitle && rows[2] === offlinePrompt && !await page.locator('img').count());
        assert.deepEqual(await page.evaluate(() => [localStorage.length, sessionStorage.length]), [0, 0]);
      };
      await Promise.all([showImported(a), showImported(b)]);
      await Promise.all([a.goto(link, { timeout: 7_000 }), b.goto(link, { timeout: 7_000 })]);
      await Promise.all([ready(a), ready(b)]);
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
      await Promise.all([a.reload({ timeout: 7_000 }), b.reload({ timeout: 7_000 })]);
      await Promise.all([login(a, 'alice'), login(b, 'bob')]);
      for (const page of [a, b]) {
        assert.equal(page.url(), link);
        assert.equal(await page.locator('#claimant').textContent(), 'bob');
        assert.equal(await page.getByRole('heading', { name: offlineTitle }).count(), 1);
        assert.deepEqual(await page.locator('#messages li pre').allTextContents(), rowsBefore);
        assert.ok(await page.locator('#history-only').isVisible());
      }
      await Promise.all([showImported(a), showImported(b)]);
    }, undefined, hosted);
  }, undefined, hosted);
  for (const path of roots) await assert.rejects(access(path), { code: 'ENOENT' });
  console.log('Both stale sessions rejected; reauthentication restored history and claimant; disposable profiles removed.');
} catch (error) {
  const category = error instanceof BrowserSetupFailure ? error.message :
    error instanceof assert.AssertionError ? 'unexpected result' : 'runner unavailable';
  console.error(`Hosted browser acceptance failed at ${stage} (${category}).`);
  process.exitCode = 1;
} finally {
  run.dispose();
}
