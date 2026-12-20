import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { hostedAddress, hostedPort } from '../src/server/http.ts';
import { BrowserSetupFailure, interruption, withBrowser } from './c4-browser-fixture.ts';

const origin = `https://${hostedAddress}:${hostedPort}`;
const run = interruption();
let stage = 'private inputs';
try {
  const pin = process.env.C4_TLS_SPKI;
  const file = process.env.C4_OPERATOR_SECRET_FILE;
  assert.ok(pin && /^[A-Za-z0-9+/]{43}=$/.test(pin) && file && isAbsolute(file));
  const secret = (await readFile(file, 'utf8')).replace(/\r?\n$/, '');
  assert.match(secret, /^[!-~]{32,512}$/);
  const wrong = randomBytes(32).toString('base64');
  stage = 'wrong pin rejection';
  await withBrowser(run.signal, async ({ context }) => {
    await assert.rejects(context.pages()[0].goto(origin, { timeout: 7_000 }), /net::ERR_CERT_/);
  }, undefined, { origin, spki: wrong });
  await withBrowser(run.signal, async ({ context, version }) => {
    const page = context.pages()[0];
    const heading = page.getByRole('heading', { name: 'Sign in to Archon-Lite' });
    const credential = page.getByLabel('Operator secret');
    const login = async (input: string) => {
      await credential.fill(input);
      await page.getByRole('button', { name: 'Sign in' }).click();
    };
    const status = page.locator('#status');
    const rows = page.locator('#messages li pre');
    const ready = () => page.getByText('Ready', { exact: true }).waitFor({ timeout: 7_000 });
    stage = 'direct pinned login';
    await page.goto(origin, { timeout: 7_000 });
    await heading.waitFor({ timeout: 7_000 });
    await login('disposable-invalid-login');
    await page.getByText('Sign-in failed.', { exact: true }).waitFor({ timeout: 7_000 });
    await login(secret);
    await ready();
    assert.equal(await rows.count(), 0, 'start on a disposable empty transcript');

    const offline = process.argv.includes('--offline');
    if (offline) {
      stage = 'offline inert reply';
      assert.equal(secret, 'offline-fixture-secret-not-for-deployment');
      await page.getByLabel('Message').fill('synthetic fixture request');
      await page.getByRole('button', { name: 'Send' }).click();
      assert.equal(await rows.nth(1).textContent({ timeout: 7_000 }), '<img src=x onerror=alert(1)>');
      assert.equal(await page.locator('#messages img').count(), 0);
      await ready();
      console.log(`Headless Edge ${version}: direct pinned offline HTTPS, wrong pin and login rejection, and inert reply passed.`);
    } else {
      const marker = `c4-${randomBytes(12).toString('hex')}`;
      const send = async (prompt: string, index: number) => {
        await page.getByLabel('Message').fill(prompt);
        await page.getByRole('button', { name: 'Send' }).click();
        const reply = rows.nth(index);
        await reply.or(status.filter({ hasText: /unavailable|timed out|could not/ })).first().waitFor({ timeout: 65_000 });
        assert.equal(await reply.textContent({ timeout: 2_000 }), marker);
        await ready();
      };
      stage = 'first synthetic reply';
      await send(`Remember this synthetic label for the next turn: ${marker}. Reply with only the label, nothing else.`, 1);
      stage = 'contextual follow-up';
      await send('Use the synthetic label I asked you to remember. Reply with only that label again.', 3);
      console.log(`Headless Edge ${version}: direct pinned HTTPS, wrong pin and login rejection, complete synthetic replies passed.`);
    }
    const before = await rows.allTextContents();
    assert.equal(before.length, offline ? 2 : 4);
    console.log('Restart checkpoint: signal the Ubuntu supervisor locally now.');

    stage = 'same browser after restart';
    const check = () => page.evaluate(async () => {
      try { return (await fetch('/api/conversation', { signal: AbortSignal.timeout(1_000) })).status; }
      catch { return 0; }
    });
    const deadline = Date.now() + 90_000;
    let invalidated = false;
    while (Date.now() < deadline) {
      run.signal.throwIfAborted();
      if (await check() === 401) { invalidated = true; break; }
      await delay(250, undefined, { signal: run.signal });
    }
    assert.ok(invalidated, 'prior session must be invalidated');
    const denied = await page.evaluate(async () => (await fetch('/api/turn', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ prompt: 'synthetic stale session rejection' }),
      signal: AbortSignal.timeout(5_000),
    })).status);
    assert.equal(denied, 401);
    await page.reload({ timeout: 7_000 });
    await heading.waitFor({ timeout: 7_000 });
    await login(secret);
    await ready();
    await page.locator('#history-only').waitFor({ timeout: 7_000 });
    assert.deepEqual(await rows.allTextContents(), before);
    stage = 'explicit logout and reauthentication';
    await page.getByRole('button', { name: 'Sign out' }).click();
    await heading.waitFor({ timeout: 7_000 });
    assert.equal(await check(), 401);
    await login(secret);
    await ready();
    assert.deepEqual(await rows.allTextContents(), before);
    console.log('Stale session read/send rejection, sign-out, reauthentication and ordered history-only recovery passed.');
  }, undefined, { origin, spki: pin });
} catch (error) {
  const category = error instanceof BrowserSetupFailure ? error.message :
    error instanceof assert.AssertionError ? 'unexpected result' : 'runner unavailable';
  console.error(`Hosted browser acceptance failed at ${stage} (${category}).`);
  process.exitCode = 1;
} finally {
  run.dispose();
}
