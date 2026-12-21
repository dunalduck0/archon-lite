import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { chromium, type BrowserContext, type Page } from 'playwright';
import { interruption, withBrowser } from './c4-browser-fixture.ts';
import { origin } from './c4-hosted-support.ts';
import { admittedShell, armShellPaint, assertOnlyThemeStored, checkPaint, oauthShellAssets, rejectLateTheme,
  shellLayout, signedOutThemes, type Theme } from './c4-oauth-shell.ts';

// Windows, same candidate: set C4_OAUTH_RUN_ID and C4_TLS_SPKI from the
// supervisor's readiness line, then node tests/c4-oauth-edge.ts --controlled.
// For --live, verify the live prerequisites and get both humans' private
// approval first. At the pause the coordinator can type "continue both"; any
// other reply/EOF or Ctrl+C stops pending. Only the matching human may view the
// private local dialog and use their own separate GitHub session. No screen
// sharing, recording, transcript, copying codes into chat, or operator login.
const command = promisify(execFile);
const [mode, ...extra] = process.argv.slice(2);
const controlled = mode === '--controlled';
const joined = mode === '--joined';
const prChecks = mode === '--pr-checks';
const existingOnly = mode === '--queue-existing';
const rehearsal = process.env.C4_OAUTH_REHEARSAL;
const ownRun = process.env.C4_OAUTH_RUN_ID;
const spki = process.env.C4_TLS_SPKI;
const run = interruption();
const signal = AbortSignal.any([run.signal, AbortSignal.timeout(controlled || joined || prChecks ? 210_000 : 1_140_000)]);
const startPath = '/auth/device/start';
const recoverPath = '/auth/device/recover';
const dispatchReadbackId = '3746db30-1cc6-43a6-9245-2d55f2018595';
const start = (page: Page) => page.getByRole('button', { name: 'Sign in with GitHub', exact: true });
const recover = (page: Page) => page.getByRole('button', { name: 'Continue in this browser', exact: true });
const access = (page: Page) => page.getByRole('button', { name: 'Test Copilot access', exact: true });
const authCookies = ['browser', 'session', 'recovery'].map(part => `__Host-c4-oauth-${part}`);
const roots: string[] = [];
let stage = 'private run inputs';
let checkpoint = false;
let completed = false;

function remote(args: string, operation = signal, timeout = 15_000) {
  // The only shell interpolation is the strictly validated supervisor run ID.
  return command('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ClearAllForwardings=yes', '-o', 'ForwardAgent=no', '-o', 'ForwardX11=no', 'homeserver-dev',
    `cd "$HOME/arena/c4/${ownRun}" || exit 1; ${args}`], { timeout, maxBuffer: 2_048, signal: operation });
}
async function send(file: 'paused' | 'admitted' | 'recovered' | 'access-alice' | 'access-bob' | 'done' | 'abort' |
  'release-alice' | 'release-probe' | 'validations-complete' | 'age-eight' | 'age-day' |
  'seeded' | 'existing-absent' | 'existing-stop' | 'existing-authorized' | 'existing-result' | 'eligible' |
  'profile-authorize' | 'profile-closed' | 'profile-unauthorized' | 'release-metadata' | 'claim-transferred' | 'claim-returned' | 'control-stopped' |
  'memory-created' | 'memory-before' | 'memory-after' | 'memory-saved' | 'memory-query-checked' |
  'artifacts-empty' | 'artifacts-checked' | 'dispatch-claimed-read' | 'dispatch-ambiguous-read' |
  'pr-checked' | 'pr-wrong-proof' | 'pr-failed-proof' | 'release-pr' |
  'pr-checks-admitted' | 'pr-checks-read' | `pr-release-${47 | 48}` |
  'joined-complete' | 'joined-ambiguous' | `${'joined' | 'joined-ack'}-${'claimed' | 'send_intent'}-read`,
  operation?: AbortSignal) {
  try {
    await remote(`umask 077; set -C; : > ${file}; result=$?; test $result -eq 0`, operation);
  } catch {
    const observed = await remote(`test -f ${file} && test ! -s ${file}`, operation);
    assert.ok(!observed.stderr);
  }
}
async function waitFor(file: 'paused-ok' | 'restarted' | 'access-ready' | 'access-alice-ok' | 'access-bob-ok' |
  'alice-sending' | 'probe-sending' | 'metadata-sending' | 'absent-ok' | 'profile-recovery-ready' |
  'profile-recovery-ok' | 'claim-checked' | 'controls-checked' | 'pending-checked' |
  'memory-created-checked' | 'memory-before-checked' | 'memory-after-checked' | 'memory-saved-checked' |
  'memory-query-durable' | 'artifacts-seeded' | 'dispatch-claimed' | 'dispatch-ambiguous' |
  'dispatch-readback-checked' | 'pr-ready' | 'pr-verified' | 'pr-sending' |
  'pr-checks-ready' | 'pr-checks-stable' | `pr-hold-${47 | 48}` |
  'joined-next' | `${'joined' | 'joined-ack'}-${'claimed' | 'send_intent'}`, timeout: number) {
  const deadline = AbortSignal.timeout(timeout);
  const bounded = AbortSignal.any([signal, deadline]);
  try {
    // Poll in the owned run directory, not by opening a new SSH connection
    // for every sample. Bound both ends in case the connection is lost.
    const { stdout, stderr } = await remote(
      `timeout ${timeout / 1_000}s sh -c 'while test -d "$PWD" && test ! -f abort; do ` +
      `if test -f ${file}; then printf ready; exit 0; fi; sleep 0.1; done; exit 1'`,
      bounded, timeout);
    assert.ok(!stderr && stdout === 'ready');
  } catch (error) {
    const outcome = signal.aborted ? 'run deadline or interruption' : deadline.aborted ? 'checkpoint deadline'
      : error instanceof Error && error.name === 'AssertionError' ? 'unexpected status output' : 'SSH failed';
    throw new Error(`Checkpoint ${file}: ${outcome}.`);
  }
}

async function read(page: Page, path = '/api/sessions', method: 'GET' | 'POST' = 'GET') {
  return page.evaluate(async ({ path, method }) => {
    const response = await fetch(path, { method, redirect: 'error', signal: AbortSignal.timeout(4_000) });
    const body = await response.json();
    return { status: response.status, viewer: body.viewer as unknown, idle: body.status === 'idle',
      accessDenied: body.error?.code === 'access_denied',
      session: method === 'GET' && path.startsWith('/api/sessions')
        ? Array.isArray(body.data) && body.data.length === 1 ? body.data[0]?.id : body.data?.id : undefined };
  }, { path, method });
}
const visit = (page: Page, path = '/login') => page.goto(`${origin}${path}`, { timeout: 9_000, waitUntil: 'domcontentloaded' });
const visible = (page: Page, selector: string, timeout = 9_000) =>
  page.locator(selector).waitFor({ state: 'visible', timeout });
const signInPage = async (page: Page, path = '/login') => {
  assert.equal((await visit(page, path))?.status(), 200);
  await start(page).waitFor({ timeout: 9_000 });
};

type Gate = 'ready' | 'send';
const phrases = { ready: 'continue both', send: 'send once for each' };
async function authorize(gate: Gate, question: (message: string) => Promise<string>) {
  const context = gate === 'ready' ? 'After both humans explicitly confirm device readiness'
    : 'After both humans separately consent to one Copilot send each (Alice then Bob)';
  assert.ok(await question(`${context}, type "${phrases[gate]}": `) === phrases[gate]);
}
async function approveLive(gate: Gate) {
  assert.ok(process.stdin.isTTY && process.stdout.isTTY, 'live requires an interactive private workstation');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await authorize(gate, message => prompt.question(message,
      { signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) }));
  } finally {
    prompt.close();
  }
}

async function privateCode(page: Page, person: 'Alice' | 'Bob') {
  const code = await page.locator('#code').textContent();
  assert.ok(code && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code));
  assert.ok(process.env.SystemRoot);
  // No code in argv, environment, stdout, clipboard or files. The owned GUI
  // receives it only over its stdin and closes on interruption/deadline.
  const script = "Add-Type -AssemblyName System.Windows.Forms; " +
    `$code = [Console]::In.ReadLine(); if ($code -cnotmatch '^[A-Z0-9]{4}-[A-Z0-9]{4}$') { exit 1 }; ` +
    `[void][System.Windows.Forms.MessageBox]::Show("Enter $code privately at https://github.com/login/device with your own ${person} account.",` +
    `'Archon-Lite private step for ${person}')`;
  const child = spawn(join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-Command', script],
    { windowsHide: true, stdio: ['pipe', 'ignore', 'ignore'],
      signal: AbortSignal.any([signal, AbortSignal.timeout(240_000)]) });
  await new Promise<void>((resolve, reject) => {
    let failed = false;
    child.on('error', () => { failed = true; });
    child.stdin.on('error', () => { failed = true; });
    child.once('close', status => status === 0 && !failed ? resolve() : reject(new Error('Private dialog did not complete')));
    child.stdin.end(`${code}\n`);
  });
}

async function currentCookies(context: BrowserContext) {
  const result = (await context.cookies(origin)).filter(cookie => authCookies.includes(cookie.name));
  assert.ok(result.length === 3 && result.every(cookie => cookie.httpOnly && cookie.secure && cookie.sameSite === 'Strict' &&
    cookie.path === '/' && /^[A-Za-z0-9_-]{43}$/.test(cookie.value)));
  return result;
}

const queueButton = (page: Page) => page.getByRole('button', { name: 'Queue Copilot validation', exact: true });
const refreshButton = (page: Page) => page.getByRole('button', { name: 'Refresh validation status', exact: true });
const checkButton = (page: Page) => page.getByRole('button', { name: 'Check my submission', exact: true });

function matchingReady(stdout: string, stderr: string, digest: string) {
  assert.ok(!stderr && stdout === `${mode}\n${digest}\n${spki}\n${rehearsal ? `${rehearsal}\n` : ''}`,
    'Candidate, pin or rehearsal mismatch');
}

async function retainedProfile(path: string | undefined) {
  assert.ok(path && isAbsolute(path) && basename(path) === 'profile' &&
    /^c4-edge-[A-Za-z0-9]{6}$/.test(basename(dirname(path))), 'Existing arena profile required');
  assert.ok((await lstat(path)).isDirectory() && await realpath(path) === path);
  for (const file of ['Local State', 'Default/Network/Cookies']) assert.ok((await lstat(join(path, file))).isFile());
  return path;
}

async function existingEdge(aliceProfile: string, spki: string) {
  const context = await chromium.launchPersistentContext(aliceProfile, {
    channel: 'msedge', headless: true, timeout: 15_000, serviceWorkers: 'block',
    args: ['--disable-background-networking', '--no-first-run', '--no-proxy-server',
      `--ignore-certificate-errors-spki-list=${spki}`],
  });
  const close = () => { void context.close().catch(() => undefined); };
  signal.addEventListener('abort', close, { once: true });
  try {
    signal.throwIfAborted();
    let armed = false;
    let submissions = 0;
    await context.route('**/*', route => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin !== origin || (request.method() === 'POST' &&
          (url.pathname !== recoverPath && !(armed && url.pathname.endsWith('/copilot-validation') &&
            ++submissions === 1)))) return route.abort();
      return route.continue();
    });
    const recovery = (await context.cookies(origin)).find(cookie => cookie.name === authCookies[2]);
    assert.ok(recovery?.secure && recovery.httpOnly && recovery.sameSite === 'Strict' &&
      recovery.path === '/' && recovery.expires > Date.now() / 1000, 'Eligible recovery absent');
    await send('eligible');
    await waitFor('restarted', 70_000);
    stage = 'existing Alice browser recovery';
    const page = await context.newPage();
    await signInPage(page);
    await recover(page).click();
    await visible(page, '#viewer');
    const listed = await read(page);
    assert.ok(listed.status === 200 && listed.viewer === 'github-51274745' &&
      typeof listed.session === 'string' && /^[A-Za-z0-9_-]{24}$/.test(listed.session));
    const detail = `/sessions/${listed.session}`;
    await page.locator(`#sessions a[href="${detail}"]`).click();
    await queueButton(page).waitFor();
    stage = 'private approval for a single Alice queue submission';
    assert.ok(process.stdin.isTTY && process.stdout.isTTY);
    const prompt = createInterface({ input: process.stdin, output: process.stdout });
    try {
      assert.equal(await prompt.question('After Alice explicitly approves, type "send Alice once": ', { signal }),
        'send Alice once');
    } finally { prompt.close(); }
    await send('existing-authorized');
    armed = true;
    const api = `${origin}/api${detail}/copilot-validation`;
    const posted = page.waitForResponse(item => item.url() === api && item.request().method() === 'POST');
    const [accepted] = await Promise.all([posted, queueButton(page).click()]);
    assert.ok(accepted.status() === 202 && await accepted.text() === '{"status":"queued"}');
    stage = 'redacted Alice status and no retries';
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    for (;;) {
      const observed = await page.evaluate(async url => {
        const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(4_000) });
        return { status: response.status, text: await response.text() };
      }, api);
      assert.equal(observed.status, 200);
      if (observed.text === '{"validations":[{"status":"complete"}]}') break;
      assert.match(observed.text, /^\{"validations":\[\{"status":"(?:queued|send_unconfirmed)"\}\]\}$/);
      await delay(200, undefined, { signal: bounded });
    }
    assert.equal(submissions, 1);
  } finally {
    signal.removeEventListener('abort', close);
    await context.close();
  }
}

async function rehearseExisting(alice: BrowserContext, bob: BrowserContext) {
  const [a, b] = [alice.pages()[0], bob.pages()[0]];
  let submissions = 0, forbidden = 0, lookups = 0;
  for (const context of [alice, bob]) {
    await context.route(`${origin}/**`, async route => {
      const request = route.request();
      if (request.method() === 'POST') {
        const path = new URL(request.url()).pathname;
        if (path === startPath || path.endsWith('/copilot-access') ||
            (path.endsWith('/copilot-validation') && (context === bob || ++submissions !== 1))) {
          forbidden++;
          await route.abort();
          return;
        }
        if (path.endsWith('/copilot-validation/reconcile')) lookups++;
      }
      await route.continue();
    });
  }
  stage = 'one-use synthetic setup in the same Alice browser';
  const ticket = await remote('cat seed-ticket');
  assert.ok(!ticket.stderr && /^[A-Za-z0-9_-]{43}$/.test(ticket.stdout));
  assert.equal((await visit(a, '/'))?.status(), 200);
  assert.equal(await a.evaluate(async value => (await fetch('/fixture/retain', {
    method: 'POST', headers: { 'X-C4-Fixture': value }, signal: AbortSignal.timeout(4_000),
  })).status, ticket.stdout), 204);
  await send('seeded');
  await waitFor('restarted', 70_000);
  stage = 'absent recovery and Bob absence before provider proof';
  await signInPage(b);
  assert.equal((await read(b)).status, 401);
  assert.ok((await bob.cookies(origin)).every(cookie => cookie.name !== authCookies[2]));
  await recover(b).click();
  await b.getByText('Not admitted.', { exact: true }).waitFor();
  assert.equal(await queueButton(b).count(), 0);
  assert.equal(submissions, 0);
  await send('existing-absent');
  await waitFor('absent-ok', 12_000);
  if (rehearsal === 'existing-abort') {
    assert.equal(forbidden + submissions + lookups, 0);
    await send('existing-stop');
    return;
  }
  stage = 'explicit Alice recovery without a new device or copied cookie';
  await signInPage(a);
  assert.equal((await read(a)).status, 401);
  assert.ok((await alice.cookies(origin)).some(cookie => cookie.name === authCookies[2] &&
    cookie.secure && cookie.httpOnly && cookie.sameSite === 'Strict'));
  await recover(a).click();
  await visible(a, '#viewer');
  const listed = await read(a);
  assert.ok(listed.status === 200 && listed.viewer === 'github-51274745' &&
    typeof listed.session === 'string' && /^[A-Za-z0-9_-]{24}$/.test(listed.session));
  const detail = `/sessions/${listed.session}`;
  await a.locator(`#sessions a[href="${detail}"]`).click();
  await queueButton(a).waitFor();
  const api = `${origin}/api${detail}/copilot-validation`;
  assert.equal(await b.evaluate(async url => (await fetch(url)).status, api), 401);
  const projection = () => a.evaluate(async url => {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(4_000) });
    return { status: response.status, text: await response.text() };
  }, api);
  assert.deepEqual(await projection(), { status: 200, text: '{"validations":[]}' });
  await send('existing-authorized');
  stage = 'one explicit Alice submission; withheld committed acknowledgment';
  const cdp = await alice.newCDPSession(a);
  let withheld = false;
  cdp.on('Fetch.requestPaused', async event => {
    try {
      if (event.request.method === 'POST' && event.responseStatusCode === 202) {
        const { body, base64Encoded } = await cdp.send('Fetch.getResponseBody', { requestId: event.requestId });
        withheld = (base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body) === '{"status":"queued"}';
        await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
      } else await cdp.send('Fetch.continueRequest', { requestId: event.requestId });
    } catch { withheld = false; }
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: api, requestStage: 'Response' }] });
  try {
    await queueButton(a).click();
    await waitFor('alice-sending', 12_000);
    await a.getByText('Submission not confirmed. Check this submission; do not send it again.', { exact: true }).waitFor();
    assert.ok(withheld && await queueButton(a).isDisabled());
  } finally { await cdp.detach(); }
  await checkButton(a).click();
  await a.getByText('Original submission found.', { exact: true }).waitFor();
  await send('release-alice');
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
  for (;;) {
    const observed = await projection();
    assert.equal(observed.status, 200);
    if (observed.text === '{"validations":[{"status":"complete"}]}') break;
    await delay(150, undefined, { signal: bounded });
  }
  assert.deepEqual({ forbidden, submissions, lookups }, { forbidden: 0, submissions: 1, lookups: 1 });
  await send('existing-result');
}

async function controlledPair(aContext: BrowserContext, bContext: BrowserContext) {
  let a = aContext.pages()[0];
  const b = bContext.pages()[0];
  const people = [
    { page: a, context: aContext, fixture: 'alice-fixture', actor: 'github-51274745' },
    { page: b, context: bContext, fixture: 'bob-fixture', actor: 'github-371530974' },
  ] as const;
  const counts = people.map(() => ({ starts: 0, submits: 0, recovers: 0, external: 0, metadata: 0, searches: 0 }));
  const claims = people.map(() => ({ posts: 0, reads: 0 }));
  const searchPath = '/api/sessions/search';
  const sessionQueryPath = '/api/oauth/sessions/query';
  const metadataButton = (page: Page) => page.getByRole('button', { name: 'Check repository metadata', exact: true });
  const metadataResult = (page: Page) => page.locator('#metadata-result');
  let id: string | undefined;
  stage = 'OAuth shell deliberately late paint calibration';
  await rejectLateTheme(a);
  stage = 'OAuth shell signed-out first paint and cross-tab themes';
  await signedOutThemes(a, b);
  await oauthShellAssets(a);
  async function recoverAs(page: Page, actor: string, theme?: Theme) {
    if (theme) {
      await checkPaint(page, async () => {
        await Promise.all([page.waitForURL(`${origin}/`, { waitUntil: 'commit', timeout: 8_000 }), recover(page).click()]);
      }, theme);
    } else await recover(page).click();
    await visible(page, '#viewer');
    const listed = await read(page);
    assert.ok(listed.status === 200 && listed.viewer === actor && typeof listed.session === 'string' &&
      /^[A-Za-z0-9_-]{24}$/.test(listed.session) && (!id || id === listed.session));
    id = listed.session;
    if (new URL(page.url()).pathname === '/') {
      assert.equal(await queueButton(page).count(), 0);
      assert.equal(await checkButton(page).count(), 0);
      assert.equal(await metadataButton(page).count(), 0);
      const session = page.locator(`#sessions a[href="/sessions/${id}"]`);
      if (theme) {
        await checkPaint(page, async () => {
          await Promise.all([page.waitForURL(`${origin}/sessions/${id}`, { waitUntil: 'commit', timeout: 8_000 }),
            session.press('Enter')]);
        }, theme);
      } else await session.click();
    }
    await visible(page, '#viewer');
    assert.equal((await read(page, `/api/sessions/${id}`)).viewer, actor);
  }

  stage = 'fresh and synthetic browser admissions (no device start)';
  for (const [i, { page, context, fixture, actor }] of people.entries()) {
    context.on('request', request => {
      if (!request.url().startsWith(`${origin}/`)) counts[i].external++;
      const path = new URL(request.url()).pathname;
      if (path.endsWith('/oauth-holder') && request.method() === 'GET') claims[i].reads++;
      if (request.method() !== 'POST') return;
      if (path.endsWith('/oauth-claim')) claims[i].posts++;
      if (path === searchPath) counts[i].searches++;
      if (path === startPath) counts[i].starts++;
      if (path === recoverPath) counts[i].recovers++;
      if (path.endsWith('/copilot-validation')) counts[i].submits++;
      if (path.endsWith('/repository-metadata')) counts[i].metadata++;
    });
    await signInPage(page);
    assert.equal((await read(page)).status, 401);
    assert.equal(await queueButton(page).count(), 0);
    assert.equal(await metadataButton(page).count(), 0);
    await recover(page).click();
    await page.getByText('Not admitted.', { exact: true }).waitFor();
    assert.ok(!await page.locator('#device').isVisible());
    if (i === 0) {
      stage = 'OAuth shell signed-out keyboard, visible error and layout';
      await shellLayout(page, 'sign-in');
      stage = 'fresh and synthetic browser admissions (no device start)';
    }
    const { stdout: value, stderr } = await remote(`cat ${fixture}`);
    assert.ok(!stderr && /^[A-Za-z0-9_-]{43}$/.test(value));
    await context.addCookies([{ name: authCookies[2], value, domain: new URL(origin).hostname, path: '/',
      secure: true, httpOnly: true, sameSite: 'Strict' }]);
    await signInPage(page);
    await recoverAs(page, actor, i === 0 ? 'dark' : 'light');
    await currentCookies(context);
  }
  assert.ok(id);
  const detail = `/sessions/${id}`;
  stage = 'OAuth shell admitted reload, native links and responsive layout';
  await admittedShell(a, detail, 'dark');
  await checkPaint(b, () => b.reload({ waitUntil: 'commit', timeout: 8_000 }), 'light');
  const api = `/api${detail}/copilot-validation`;
  const probe = `${origin}/api${detail}/copilot-access`;
  const metadata = `${origin}/api${detail}/repository-metadata`;
  const observationPath = `/api${detail}/pr-observation`;
  const prUrl = `${origin}${observationPath}`;
  const prButton = (page: Page) => page.getByRole('button', { name: 'Check pull request status', exact: true });
  const prStatus = (page: Page) => page.locator('#pr-result');
  const prLabel = (page: Page, status: string) => prStatus(page).and(page.getByText(status, { exact: true }));
  const prLink = (page: Page) => page.locator('#pr-link a');
  const enterPR = (page: Page, number: number) => page.getByLabel('Pull request number').fill(String(number));
  const prCounts = [0, 0];
  for (const [i, { page }] of people.entries()) page.on('request', request => {
    if (request.url() === prUrl && request.method() === 'POST') prCounts[i]++;
  });
  const validation = (page: Page, body?: string, lookup = false) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, {
      cache: 'no-store', signal: AbortSignal.timeout(4_000), ...(body === undefined ? {} : {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      }),
    });
    return { status: response.status, text: await response.text() };
  }, { path: lookup ? `${api}/reconcile` : api, body });
  const result = (page: Page, text: string) =>
    page.getByText(text, { exact: true }).waitFor({ timeout: 8_000 });
  const projection = (statuses: string[]) => JSON.stringify({ validations: statuses.map(status => ({ status })) });
  const waitForComplete = async (count: number) => {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(8_000)]);
    for (;;) {
      bounded.throwIfAborted();
      const observed = await validation(a);
      assert.equal(observed.status, 200);
      if (observed.text === projection(Array<string>(count).fill('complete'))) return;
      await delay(150, undefined, { signal: bounded });
    }
  };
  const refresh = async (page: Page, statuses: string[], labels: string[]) => {
    const response = page.waitForResponse(item => item.url() === `${origin}${api}` &&
      item.request().method() === 'GET' && item.request().resourceType() === 'fetch');
    const [got] = await Promise.all([response, refreshButton(page).click()]);
    const text = await got.text();
    const sanitized = /^\{"validations":\[(?:\{"status":"(?:queued|send_unconfirmed|complete|failed|blocked)"\},?){0,2}\]\}$/.test(text)
      ? text : 'unexpected shape';
    assert.ok(got.status() === 200 && text === projection(statuses),
      `Shared validation status HTTP ${got.status()}: ${sanitized}.`);
    for (const label of labels) await page.locator('#validation-results').getByText(label, { exact: true }).first().waitFor();
    assert.deepEqual(await page.locator('#validation-results li').allTextContents(), labels);
  };
  const revoke = async (page: Page) => {
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url() === `${origin}/api/logout` && item.request().method() === 'POST',
        { timeout: 8_000 }),
      page.getByRole('button', { name: 'Sign out', exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
  };
  const verifySignedOut = async (page: Page, context: BrowserContext, saved: Awaited<ReturnType<typeof currentCookies>>) => {
    await page.waitForURL(`${origin}/login`);
    await start(page).waitFor();
    assert.equal((await validation(page)).status, 401);
    await context.addCookies(saved);
    assert.equal((await validation(page)).status, 401);
    await recover(page).click();
    await result(page, 'Not admitted.');
    assert.ok(!await page.locator('#device').isVisible());
    await context.clearCookies();
  };
  const signOut = async (page: Page, context: BrowserContext, theme?: Theme) => {
    const saved = await currentCookies(context);
    if (theme) {
      await checkPaint(page, async () => {
        await Promise.all([page.waitForURL(`${origin}/login`, { waitUntil: 'commit', timeout: 8_000 }), revoke(page)]);
      }, theme);
    } else await revoke(page);
    await verifySignedOut(page, context, saved);
  };

  stage = 'explicit requester-only retained Session search and protected navigation';
  const searchBox = (page: Page) => page.getByLabel('Search retained Sessions', { exact: true });
  const hits = (page: Page) => page.locator('#search-results a');
  const submitSearch = async (page: Page, query: string, excerpts: string[]) => {
    await searchBox(page).fill(query);
    assert.deepEqual(await hits(page).allTextContents(), []);
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url() === `${origin}${searchPath}`, { timeout: 8_000 }),
      page.getByRole('button', { name: 'Search', exact: true }).click(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(response.request().method(), 'POST');
    assert.equal(response.request().postData(), query);
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    assert.deepEqual(await response.json(), { results: excerpts.map(excerpt => ({ href: detail, excerpt })) });
    await result(page, excerpts.length ? 'Search complete.' : 'No matches.');
    assert.deepEqual(await hits(page).allTextContents(), excerpts);
    assert.equal(await page.locator('#search-results b').count(), 0);
    assert.equal(page.url(), `${origin}/`);
  };
  await Promise.all([visit(a, '/'), visit(b, '/')]);
  await Promise.all([searchBox(a).waitFor(), searchBox(b).waitFor()]);
  const filterTitle = 'Shared Sessions <b>literal</b> 🐈';
  const filterPanel = (page: Page) => page.locator('#session-query');
  const filterOpen = (page: Page) => page.getByRole('button', { name: 'Filter Sessions by holder', exact: true });
  const filterClose = (page: Page) => page.getByRole('button', { name: 'Close Session filter', exact: true });
  const filterScope = (page: Page) => page.getByLabel('Holder', { exact: true });
  const filterApply = (page: Page) => page.getByRole('button', { name: 'Apply Session filter', exact: true });
  const filterLinks = (page: Page) => page.locator('#session-query-results a');
  const filterRequests = people.map(() => [] as unknown[]);
  for (const [i, { context }] of people.entries()) context.on('request', request => {
    if (request.url() === `${origin}${sessionQueryPath}`) filterRequests[i].push(request.postDataJSON());
  });
  const applyFilter = async (page: Page, scope: 'all' | 'me', matches: boolean) => {
    if (await filterScope(page).inputValue() !== scope) {
      await filterScope(page).selectOption(scope);
      assert.equal(await filterLinks(page).count(), 0);
    }
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url() === `${origin}${sessionQueryPath}`, { timeout: 8_000 }),
      filterApply(page).click(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    assert.equal(response.request().method(), 'POST');
    assert.deepEqual(response.request().postDataJSON(), { holder: scope });
    assert.deepEqual(await response.json(), { results: matches ? [{ title: filterTitle, href: detail }] : [] });
    await result(page, matches ? 'Session filter applied.' : 'No Sessions match.');
    assert.deepEqual(await filterLinks(page).allTextContents(), matches ? [filterTitle] : []);
    assert.equal(await filterLinks(page).locator('b').count(), 0);
    assert.equal(page.url(), `${origin}/`);
  };
  stage = 'explicit holder filters separate from literal search';
  await Promise.all([filterOpen(a).click(), filterOpen(b).click()]);
  assert.deepEqual(filterRequests, [[], []]);
  await Promise.all([applyFilter(a, 'all', true), applyFilter(b, 'all', true)]);
  await searchBox(a).fill('Shared passage');
  assert.ok(counts.every(count => count.searches === 0));
  assert.equal(await searchBox(b).inputValue(), '');
  const literal = 'Shared passage [.*] <b>literal</b> 🐈';
  await submitSearch(a, 'Shared passage', [literal, 'Shared passage reply']);
  assert.equal(await hits(b).count(), 0);
  await submitSearch(b, '[.*]', [literal]);
  assert.deepEqual(await filterLinks(a).allTextContents(), [filterTitle]);
  assert.deepEqual(await filterLinks(b).allTextContents(), [filterTitle]);
  assert.equal(await searchBox(a).inputValue(), 'Shared passage');
  assert.deepEqual(await hits(a).allTextContents(), [literal, 'Shared passage reply']);
  await submitSearch(a, 'shared passage', []);
  await filterLinks(b).first().click();
  await b.waitForURL(`${origin}${detail}`);
  assert.equal((await read(b, `/api${detail}`)).viewer, people[1].actor);
  assert.ok(!await filterOpen(b).isVisible());
  await visit(a, detail);
  await visible(a, '#viewer');

  stage = 'explicit validation button on authorized detail';
  for (const { page } of people) {
    await queueButton(page).waitFor({ timeout: 5_000 });
    assert.equal(await checkButton(page).count(), 0);
    await refresh(page, [], []);
  }
  assert.ok(counts.every(count => count.submits === 0));
  await send('admitted');
  stage = 'explicit empty, paged and literal artifact previews';
  const artifactPrefix = `${origin}/api/oauth/artifacts/`;
  const artifactRequests: string[][] = [[], []];
  for (const [i, { context }] of people.entries()) context.on('request', request => {
    if (request.url().startsWith(artifactPrefix)) {
      const kind = request.url().slice(artifactPrefix.length);
      artifactRequests[i].push(request.method() === 'POST' && ['list', 'detail'].includes(kind) ? kind : 'unexpected');
    }
    if (new URL(request.url()).pathname === '/artifact-must-not-fetch') artifactRequests[i].push('unexpected');
  });
  const artifactButton = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  const listArtifact = async (page: Page, notice: string) => {
    await artifactButton(page, 'List artifacts').click();
    await result(page, notice);
  };
  const artifactItems = (page: Page) => page.locator('#artifact-results li');
  const literalPreview = async (page: Page, suffix: number) => {
    await artifactItems(page).first().getByRole('button', { name: 'Preview', exact: true }).click();
    await result(page, 'Artifact preview loaded.');
    assert.equal(await page.locator('#artifact-title').textContent(), `Artifact <b>literal</b> ${suffix}`);
    assert.equal(await page.locator('#artifact-author').textContent(), people[0].actor);
    assert.equal(await page.locator('#artifact-body').textContent(),
      '<img src="/artifact-must-not-fetch">\thttps://example.invalid/path\n/absolute/path');
    assert.equal(await page.locator('#artifact-preview :is(a, img, b, iframe, script, [download])').count(), 0);
    assert.equal(page.url(), `${origin}${detail}`);
    await assertOnlyThemeStored(page);
  };
  await Promise.all([listArtifact(a, 'No artifacts.'), listArtifact(b, 'No artifacts.')]);
  assert.deepEqual(artifactRequests, [['list'], ['list']]);
  await send('artifacts-empty');
  await waitFor('artifacts-seeded', 12_000);
  await listArtifact(a, 'Artifacts listed.');
  assert.equal(await artifactItems(a).count(), 20);
  await literalPreview(a, 21);
  await shellLayout(a, 'detail');
  assert.equal(await a.locator('#artifact-body').textContent(),
    '<img src="/artifact-must-not-fetch">\thttps://example.invalid/path\n/absolute/path');
  await artifactButton(a, 'Next artifacts').click();
  await result(a, 'Artifacts listed.');
  assert.equal(await artifactItems(a).count(), 1);
  await literalPreview(a, 1);
  await listArtifact(b, 'Artifacts listed.');
  await literalPreview(b, 21); // The nonholder sees the original author's literal bytes.
  for (const page of [a, b]) {
    await artifactButton(page, 'Close artifacts').click();
    assert.equal(await artifactItems(page).count(), 0);
    assert.equal(await page.locator('#artifact-body').textContent(), '');
  }
  const previewArtifact = (page: Page) =>
    artifactItems(page).first().getByRole('button', { name: 'Preview', exact: true }).click();
  const clearedArtifacts = async (page: Page, status?: string) => {
    assert.equal(await artifactItems(page).count(), 0);
    for (const id of ['title', 'author', 'body'])
      assert.equal(await page.locator(`#artifact-${id}`).textContent(), '');
    assert.equal(await page.locator('#artifact-status').textContent(), status ?? '');
    assert.ok(!await page.locator('#next-artifacts').isVisible());
  };
  // Hold an actual product response; transport failure does not fabricate a product payload.
  const pauseArtifact = async (page: Page, kind: 'list' | 'detail', action: () => Promise<void>, drop = false) => {
    const cdp = await page.context().newCDPSession(page);
    const held = Promise.withResolvers<string>();
    let response: string | undefined;
    cdp.on('Fetch.requestPaused', async event => {
      if (!response && event.request.method === 'POST' && event.responseStatusCode === 200) {
        response = event.requestId;
        held.resolve(event.requestId);
      } else await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
    });
    try {
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${artifactPrefix}${kind}`, requestStage: 'Response' }] });
      await (kind === 'list' ? artifactButton(page, 'List artifacts').click() : previewArtifact(page));
      await Promise.race([held.promise, delay(4_000, undefined, { ref: false })
        .then(() => assert.fail('Artifact response was not held'))]);
      await action();
      if (drop) await cdp.send('Fetch.failRequest', { requestId: response!, errorReason: 'Failed' });
    } finally {
      if (response && !drop) await cdp.send('Fetch.continueRequest', { requestId: response }).catch(() => {});
      await cdp.detach();
    }
  };
  await pauseArtifact(b, 'list', () => artifactButton(b, 'Close artifacts').click());
  await clearedArtifacts(b);
  stage = 'artifact missing, denied and unavailable clear existing results without navigation';
  const detailUrl = `${artifactPrefix}detail`;
  await listArtifact(b, 'Artifacts listed.');
  await literalPreview(b, 21);
  await b.route(detailUrl, route => route.continue({
    postData: { ...route.request().postDataJSON(), id: 'b98d6534-380f-4fa9-9279-53eeca495752' },
  }), { times: 1 });
  const missingResponse = b.waitForResponse(item => item.url() === detailUrl);
  await previewArtifact(b);
  assert.equal((await missingResponse).status(), 404);
  await result(b, 'Artifact not found.');
  await clearedArtifacts(b, 'Artifact not found.');
  await listArtifact(b, 'Artifacts listed.');
  await literalPreview(b, 21);
  const savedArtifactCookies = await currentCookies(bContext);
  await bContext.clearCookies();
  try {
    const deniedResponse = b.waitForResponse(item => item.url() === detailUrl);
    await previewArtifact(b);
    assert.equal((await deniedResponse).status(), 401);
    await result(b, 'Artifact access denied.');
    await clearedArtifacts(b, 'Artifact access denied.');
  } finally { await bContext.addCookies(savedArtifactCookies); }
  await listArtifact(b, 'Artifacts listed.');
  await literalPreview(b, 21);
  const unavailableResponse = b.waitForResponse(item => item.url() === detailUrl);
  await artifactItems(b).nth(1).getByRole('button', { name: 'Preview', exact: true }).click();
  assert.equal((await unavailableResponse).status(), 503);
  await result(b, 'Artifacts unavailable.');
  await clearedArtifacts(b, 'Artifacts unavailable.');
  await listArtifact(b, 'Artifacts listed.');
  await literalPreview(b, 21);
  await pauseArtifact(b, 'detail', async () => {}, true);
  await result(b, 'Artifacts unavailable.');
  await clearedArtifacts(b, 'Artifacts unavailable.');
  stage = 'Session change and back navigation discard a real delayed preview without implicit replay';
  await listArtifact(b, 'Artifacts listed.');
  const beforeNavigation = artifactRequests[1].length;
  await pauseArtifact(b, 'detail', async () => {
    await visit(b, '/sessions/artifactFixtureSession02');
    await artifactButton(b, 'List artifacts').waitFor();
    await clearedArtifacts(b);
    await b.goBack({ waitUntil: 'domcontentloaded' });
    await artifactButton(b, 'List artifacts').waitFor();
  });
  assert.equal(b.url(), `${origin}${detail}`);
  await clearedArtifacts(b);
  assert.deepEqual(artifactRequests[1].slice(beforeNavigation), ['detail']);
  assert.ok(artifactRequests.flat().every(kind => kind === 'list' || kind === 'detail'));
  await send('artifacts-checked');
  await waitFor('access-ready', 12_000);

  const memoryBase = `${origin}/api/oauth/memory/`;
  const memorySaves: string[] = [];
  for (const [i, { context }] of people.entries()) context.on('request', req => {
    if (req.method() !== 'POST' || !req.url().startsWith(memoryBase)) return;
    const operation = req.url().slice(memoryBase.length);
    if (['create', 'revise', 'reconcile'].includes(operation)) memorySaves.push(`${i}:${operation}`);
  });
  const memoryButton = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
  const openMemory = async (page: Page) => {
    await visit(page, '/');
    await memoryButton(page, 'Open Workspace Memory').click();
    await result(page, 'Memory read complete.');
  };
  const fillNote = async (page: Page, title: string, body: string) => {
    await page.getByLabel('Note title', { exact: true }).fill(title);
    await page.getByLabel('Note text', { exact: true }).fill(body);
  };
  const openOriginal = async (page: Page) => {
    await openMemory(page);
    await page.locator('#memory-results article').filter({ hasText: 'Synthetic Memory head' })
      .getByRole('button', { name: 'Read note', exact: true }).click();
    await result(page, 'Memory read complete.');
  };
  stage = 'explicit browser Memory Create';
  const creator = await aContext.newPage();
  try {
    await openMemory(creator);
    await memoryButton(creator, 'Create note').click();
    await fillNote(creator, 'Synthetic browser note', 'Created <b>literal</b> 🐈');
    await memoryButton(creator, 'Save note').click();
    await result(creator, 'Note saved.');
    assert.deepEqual(memorySaves, ['0:create']);
  } finally { await creator.close(); }
  await send('memory-created');
  await waitFor('memory-created-checked', 8_000);

  const memoryReads = async (phase: 'before' | 'after') => {
    stage = `explicit nonholder and holder Memory views ${phase} Claim`;
    const inspect = async (page: Page, index: number) => {
      const paths: string[] = [];
      const base = `${origin}/api/oauth/memory/`;
      page.on('request', req => {
        if (req.url().startsWith(base)) paths.push(req.url().slice(base.length));
      });
      await visit(page, '/');
      const open = page.getByRole('button', { name: 'Open Workspace Memory', exact: true });
      const panel = page.locator('#workspace-memory');
      const results = panel.locator('#memory-results');
      const choose = async (name: string, operation: string, body: object) => {
        const [response] = await Promise.all([
          page.waitForResponse(item => item.url() === `${base}${operation}`, { timeout: 8_000 }),
          page.getByRole('button', { name, exact: true }).click(),
        ]);
        assert.ok(response.status() === 200 && response.headers()['cache-control'] === 'private, no-store');
        assert.equal(response.request().method(), 'POST');
        assert.deepEqual(response.request().postDataJSON(), body);
        const complete = await response.text();
        assert.ok(!/requestId|request_id|sessionId/.test(complete));
        if (operation !== 'detail') assert.ok(!complete.includes('canEdit'));
        await result(page, 'Memory read complete.');
        return complete;
      };
      await open.waitFor();
      assert.deepEqual(paths, []);
      const list = await choose('Open Workspace Memory', 'list', { author: 'all' });
      const observedNote = page.waitForResponse(item => item.url() === `${base}detail`, { timeout: 8_000 });
      await results.locator('article').filter({ hasText: 'Synthetic Memory head' })
        .getByRole('button', { name: 'Read note', exact: true }).click();
      const detailResponse = await observedNote;
      assert.equal(detailResponse.status(), 200);
      assert.equal(detailResponse.headers()['cache-control'], 'private, no-store');
      assert.deepEqual(detailResponse.request().postDataJSON(), { id: 1 });
      await result(page, 'Memory read complete.');
      const detailBody = await detailResponse.text();
      assert.ok(!/requestId|request_id|sessionId/.test(detailBody));
      const { note: { canEdit, ...sharedNote } } = JSON.parse(detailBody);
      assert.equal(canEdit, index === 0);
      assert.equal(await memoryButton(page, 'Revise note').count(), index === 0 ? 1 : 0);
      const history = await choose('Read revision history', 'history', { id: 1 });
      assert.deepEqual(await results.locator('pre').allTextContents(), ['Current <b>literal</b> 🐈', 'Old <b>literal</b> 🐈']);
      assert.equal(await results.locator('b').count(), 0);
      assert.equal(await panel.locator('textarea:visible, [contenteditable]:visible').count(), 0);
      assert.equal(await memoryButton(page, 'Revise note').count(), 0);
      await assertOnlyThemeStored(page);
      assert.deepEqual(paths, ['list', 'detail', 'history']);
      if (phase === 'after') {
        const read = `${base}list`;
        await page.route(read, route => route.abort());
        await panel.getByRole('button', { name: 'Apply filters', exact: true }).click();
        await result(page, 'Memory unavailable.');
        assert.equal(await results.textContent(), '');
        await page.unroute(read);
        const held = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        await page.route(read, async route => {
          held.resolve();
          await release.promise;
          await route.fulfill({ contentType: 'application/json', body: list }).catch(error => {
            if (!(error instanceof Error) || !/abort|closed|invalid interception/i.test(error.message)) throw error;
          });
        });
        await panel.getByRole('button', { name: 'Apply filters', exact: true }).click();
        await Promise.race([held.promise, delay(4_000, undefined, { ref: false }).then(() => assert.fail('Memory request did not start'))]);
        try {
          await panel.getByRole('button', { name: 'Close Memory', exact: true }).click();
          assert.equal(await results.textContent(), '');
        } finally { release.resolve(); }
        await page.unrouteAll({ behavior: 'wait' });
        assert.equal(await results.textContent(), '');
      } else {
        await panel.getByRole('button', { name: 'Close Memory', exact: true }).click();
        assert.equal(await results.textContent(), '');
      }
      await visit(page, detail);
      assert.equal(await panel.isVisible(), false);
      assert.equal(await results.textContent(), '');
      return [list, sharedNote, history];
    };
    const pages = await Promise.all([aContext.newPage(), bContext.newPage()]);
    try {
      const [left, right] = await Promise.all(pages.map(inspect));
      assert.ok(JSON.stringify(left) === JSON.stringify(right), 'both members must see the same Memory projection');
      return left;
    } finally { await Promise.all(pages.map(page => page.close())); }
  };
  const filterPages = await Promise.all([aContext.newPage(), bContext.newPage()]);
  stage = 'snapshot-relative holder filters before Claim';
  await Promise.all(filterPages.map(async (page, index) => {
    await visit(page, '/');
    await filterOpen(page).click();
    await applyFilter(page, 'me', index === 0);
  }));
  const beforeMemory = await memoryReads('before');
  await send('memory-before');
  await waitFor('memory-before-checked', 8_000);

  stage = 'explicit transfer, withheld HTTP response, current holder and explicit return';
  const claimPath = `/api${detail}/oauth-claim`;
  const holderPath = `/api${detail}/oauth-holder`;
  const claimButton = (page: Page) => page.getByRole('button', { name: 'Claim', exact: true });
  const holderText = (page: Page, actor: string) => result(page, `Current holder: ${actor}`);
  const holderProjection = async (response: Awaited<ReturnType<Page['waitForResponse']>>, actor: string) => {
    assert.ok(response.status() === 200 && response.headers()['cache-control'] === 'private, no-store');
    assert.ok(await response.text() === JSON.stringify({ claimant: actor }), 'holder response must be redacted');
  };
  const checkHolder = async (page: Page, actor: string) => {
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url() === `${origin}${holderPath}` && item.request().method() === 'GET',
        { timeout: 8_000 }),
      page.getByRole('button', { name: 'Check current holder', exact: true }).click(),
    ]);
    await holderProjection(response, actor);
    await holderText(page, actor);
  };
  await Promise.all([holderText(a, people[0].actor), holderText(b, people[0].actor)]);
  assert.deepEqual(claims, [{ posts: 0, reads: 0 }, { posts: 0, reads: 0 }]);
  const pendingPath = `/api${detail}/pending-requests`;
  const pendingText = 'Pending <b>literal</b> 🐈';
  const record = (page: Page) => page.getByRole('button', { name: 'Record pending request', exact: true });
  const controlButton = (page: Page, name: 'Stop' | 'Resume') =>
    page.locator('#pending-list').getByRole('button', { name, exact: true });
  const checkStatus = (page: Page) => page.getByRole('button', { name: 'Check request status', exact: true });
  const refreshRequests = (page: Page) => page.getByRole('button', { name: 'Refresh pending requests', exact: true }).click();
  const sharedState = (page: Page, text: string) =>
    page.locator('#pending-list').getByText(`${text} — not dispatched`, { exact: true }).waitFor();
  const pendingPosts: string[] = [];
  let requestId: string | undefined;
  for (const [i, { context }] of people.entries()) context.on('request', request => {
    if (request.method() !== 'POST' || !request.url().startsWith(`${origin}${pendingPath}`)) return;
    const operation = new URL(request.url()).pathname.slice(pendingPath.length + 1);
    pendingPosts.push(`${i}:${operation || 'record'}`);
    if (!operation && i === 0) requestId = request.postDataJSON()?.requestId;
  });
  assert.ok(await record(b).isDisabled());
  const pendingCdp = await aContext.newCDPSession(a);
  let pendingResponseLost = false;
  pendingCdp.on('Fetch.requestPaused', async event => {
    try {
      pendingResponseLost = event.request.method === 'POST' && event.responseStatusCode === 201 && !!event.request.hasPostData;
      await pendingCdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
    } catch { pendingResponseLost = false; }
  });
  await pendingCdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}${pendingPath}`, requestStage: 'Response' }] });
  try {
    await a.getByLabel('Request text (1–512 UTF-8 bytes)', { exact: true }).fill(pendingText);
    await record(a).click();
    await result(a, 'Pending request not confirmed. Check my pending request; do not resend.');
  } finally { await pendingCdp.detach(); }
  assert.ok(pendingResponseLost && await record(a).isDisabled());
  for (const { page } of people) {
    await refreshRequests(page);
    await page.locator('#pending-list').getByText(`${people[0].actor}: ${pendingText}`, { exact: true }).waitFor();
    await sharedState(page, 'Pending');
    assert.equal(await page.locator('#pending-list b').count(), 0);
  }
  assert.ok(await controlButton(a, 'Stop').isEnabled());
  assert.equal(await controlButton(b, 'Stop').count(), 0);
  assert.deepEqual(pendingPosts, ['0:record'], 'seeing the list does not acknowledge the submission');
  const claimCdp = await bContext.newCDPSession(b);
  let claimResponseLost = false;
  claimCdp.on('Fetch.requestPaused', async event => {
    try {
      claimResponseLost = event.request.method === 'POST' && event.responseStatusCode === 200 &&
        !event.request.hasPostData;
      await claimCdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
    } catch { claimResponseLost = false; }
  });
  await claimCdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}${claimPath}`, requestStage: 'Response' }] });
  try {
    await claimButton(b).click();
    await result(b, 'Claim not confirmed. Check current holder; do not resend.');
  } finally { await claimCdp.detach(); }
  assert.ok(claimResponseLost && await claimButton(b).isDisabled());
  await holderText(b, 'unknown');
  await checkHolder(b, people[1].actor);
  await checkHolder(a, people[1].actor);
  assert.ok(await record(a).isDisabled() && !await record(b).isDisabled());
  assert.deepEqual(claims, [{ posts: 0, reads: 1 }, { posts: 1, reads: 1 }], 'readback must not resend');
  await send('claim-transferred');
  await waitFor('claim-checked', 8_000);
  stage = 'Claim handoff and explicit holder reapplication';
  const [aliceFilter, bobFilter] = filterPages;
  assert.deepEqual(await aliceFilter.locator('#session-query-results a').allTextContents(), [filterTitle]);
  assert.equal(await bobFilter.locator('#session-query-results a').count(), 0);
  assert.deepEqual(filterRequests, [[{ holder: 'all' }, { holder: 'me' }], [{ holder: 'all' }, { holder: 'me' }]]);
  await Promise.all([applyFilter(aliceFilter, 'me', false), applyFilter(bobFilter, 'me', true)]);
  await Promise.all([applyFilter(aliceFilter, 'all', true), applyFilter(bobFilter, 'all', true)]);
  stage = 'delayed Sessions response cannot repopulate changed or closed filters';
  const pauseSessionResponse = async (page: Page, action: () => Promise<void>, drop = false) => {
    const cdp = await page.context().newCDPSession(page);
    const held = Promise.withResolvers<string>();
    let requestId: string | undefined;
    cdp.on('Fetch.requestPaused', async event => {
      if (!requestId && event.request.method === 'POST' && event.responseStatusCode === 200) {
        requestId = event.requestId;
        held.resolve(requestId);
      } else {
        await cdp.send('Fetch.continueRequest', { requestId: event.requestId }).catch(() => {});
      }
    });
    try {
      await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}${sessionQueryPath}`, requestStage: 'Response' }] });
      await filterApply(page).click();
      const request = await Promise.race([held.promise,
        delay(4_000, undefined, { ref: false }).then(() => assert.fail('Sessions response was not held'))]);
      if (drop) await cdp.send('Fetch.failRequest', { requestId: request, errorReason: 'Failed' });
      await action();
    } finally {
      if (requestId && !drop) await cdp.send('Fetch.continueRequest', { requestId }).catch(() => {});
      await cdp.detach();
    }
  };
  await pauseSessionResponse(aliceFilter, () => applyFilter(aliceFilter, 'me', false));
  assert.equal(await filterLinks(aliceFilter).count(), 0);
  await pauseSessionResponse(bobFilter, () => filterClose(bobFilter).click());
  assert.ok(!await filterPanel(bobFilter).isVisible());
  assert.equal(await filterLinks(bobFilter).count(), 0);
  await filterOpen(bobFilter).click();
  assert.equal(await filterScope(bobFilter).inputValue(), 'all');
  await pauseSessionResponse(bobFilter, async () => {
    await result(bobFilter, 'Session filter unavailable.');
    assert.equal(await filterLinks(bobFilter).count(), 0);
  }, true);
  for (const page of filterPages) {
    await assertOnlyThemeStored(page);
    await page.close();
  }
  assert.ok(JSON.stringify(await memoryReads('after')) === JSON.stringify(beforeMemory));
  await send('memory-after');
  await waitFor('memory-after-checked', 8_000);

  stage = 'nonholder Memory Revise, stale tab and explicit lost-response check';
  const [writer, stale] = await Promise.all([aContext.newPage(), aContext.newPage()]);
  try {
    await Promise.all([openOriginal(writer), openOriginal(stale)]);
    await Promise.all([memoryButton(writer, 'Revise note').click(), memoryButton(stale, 'Revise note').click()]);
    await fillNote(writer, 'Synthetic revision three', 'Nonholder <i>literal</i> 🐈');
    await fillNote(stale, 'Synthetic stale revision', 'Must never be saved');
    await memoryButton(writer, 'Save note').click();
    await result(writer, 'Note saved.');
    await memoryButton(stale, 'Save note').click();
    await result(stale, 'Save conflicted. Review the current note before revising again.');
    await memoryButton(stale, 'Review current note').click();
    await result(stale, 'Memory read complete.');
    assert.deepEqual(await stale.locator('#memory-results pre').allTextContents(), ['Nonholder <i>literal</i> 🐈']);
    await memoryButton(stale, 'Revise note').click();
    await fillNote(stale, 'Synthetic revision four', 'Acknowledgment lost');
    const cdp = await aContext.newCDPSession(stale);
    let dropped = false;
    cdp.on('Fetch.requestPaused', async event => {
      try {
        dropped = event.request.method === 'POST' && event.responseStatusCode === 200;
        await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
      } catch { dropped = false; }
    });
    await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${memoryBase}revise`, requestStage: 'Response' }] });
    try {
      await memoryButton(stale, 'Save note').click();
      await result(stale, 'Save not confirmed. Check my save; do not resend.');
    } finally { await cdp.detach(); }
    assert.ok(dropped);
    assert.deepEqual(memorySaves, ['0:create', '0:revise', '0:revise', '0:revise']);
    assert.equal(await stale.locator('#memory-title').inputValue(), '');
    assert.equal(await stale.locator('#memory-body').inputValue(), '');
    await memoryButton(stale, 'Check my save').click();
    await result(stale, 'Original save confirmed.');
    assert.deepEqual(memorySaves, ['0:create', '0:revise', '0:revise', '0:revise', '0:reconcile']);
    await assertOnlyThemeStored(stale);
    await memoryButton(stale, 'Close Memory').click();
    assert.equal(await memoryButton(stale, 'Check my save').isVisible(), false);
    assert.equal(await stale.locator('#memory-results').textContent(), '');
  } finally { await Promise.all([writer.close(), stale.close()]); }
  await send('memory-saved');
  await waitFor('memory-saved-checked', 8_000);
  stage = 'explicit Memory scopes, literal filters and filter-bound pagination';
  const queryPages = await Promise.all([aContext.newPage(), bContext.newPage()]);
  try {
    await Promise.all(queryPages.map(async (page, index) => {
      const path = `${memoryBase}list`;
      const requests: object[] = [];
      page.on('request', req => {
        if (req.url().startsWith(memoryBase)) {
          assert.equal(req.url(), path);
          requests.push(req.postDataJSON());
        }
      });
      await visit(page, '/');
      const scope = page.getByLabel('Author', { exact: true });
      const text = page.getByLabel('Literal text (optional)', { exact: true });
      const rows = page.locator('#memory-results article');
      const apply = memoryButton(page, 'Apply filters');
      const next = memoryButton(page, 'Next page');
      const own = people[index].actor;
      const peer = people[1 - index].actor;
      const verifyOnlyMine = async () => {
        const cards = await rows.allTextContents();
        assert.ok(cards.length && cards.every(card => card.includes(own) && !card.includes(peer)));
      };
      await memoryButton(page, 'Open Workspace Memory').waitFor();
      assert.deepEqual(requests, []);
      await memoryButton(page, 'Open Workspace Memory').click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests, [{ author: 'all' }]);
      await apply.click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests[1], { author: 'all' });
      await scope.selectOption('me');
      await result(page, 'Apply filters to read Memory.');
      assert.equal(requests.length, 2);
      assert.equal(await next.count(), 0);
      await apply.click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests[2], { author: 'me' });
      await verifyOnlyMine();
      await scope.selectOption('all');
      await text.fill(' [.*] ');
      assert.equal(requests.length, 3);
      await apply.click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests[3], { author: 'all', text: ' [.*] ' });
      assert.equal(await rows.count(), 20);
      const first = await rows.locator('h4').allTextContents();
      const cursor = Number(first.at(-1)?.split(' ').at(-1));
      await next.click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests[4], { author: 'all', text: ' [.*] ', before: cursor });
      assert.equal(await rows.count(), 7);
      assert.ok((await rows.locator('h4').allTextContents()).every(title => !first.includes(title)));
      await scope.selectOption('me');
      await apply.click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests[5], { author: 'me', text: ' [.*] ' });
      await verifyOnlyMine();
      const held = Promise.withResolvers<string>();
      const cdp = await page.context().newCDPSession(page);
      let heldId: string | undefined;
      cdp.on('Fetch.requestPaused', async event => {
        if (!heldId && event.request.method === 'POST' && event.responseStatusCode === 200) {
          heldId = event.requestId;
          held.resolve(heldId);
        } else {
          try { await cdp.send('Fetch.continueRequest', { requestId: event.requestId }); }
          catch { /* The browser may already have cancelled this read. */ }
        }
      });
      try {
        await cdp.send('Fetch.enable', { patterns: [{ urlPattern: path, requestStage: 'Response' }] });
        await apply.click();
        await Promise.race([held.promise, delay(4_000, undefined, { ref: false }).then(() => assert.fail('Memory response was not held'))]);
        await text.fill('exact');
        await apply.click();
        await result(page, 'No notes.');
        assert.deepEqual(requests.at(-1), { author: 'me', text: 'exact' });
      } finally {
        if (heldId) await cdp.send('Fetch.continueRequest', { requestId: heldId }).catch(() => {});
        await cdp.detach();
      }
      await result(page, 'No notes.');
      assert.equal(await rows.count(), 0);
      await memoryButton(page, 'Close Memory').click();
      await memoryButton(page, 'Open Workspace Memory').click();
      await result(page, 'Memory read complete.');
      assert.deepEqual(requests.at(-1), { author: 'all' });
      assert.equal(await text.inputValue(), '');
      await assertOnlyThemeStored(page);
    }));
  } finally { await Promise.all(queryPages.map(page => page.close())); }
  await send('memory-query-checked');
  await waitFor('memory-query-durable', 8_000);
  stage = 'lost nonholder Stop acknowledgment, shared stopped status and protected readback';
  assert.ok(requestId && /^[a-f0-9-]{36}$/.test(requestId));
  assert.equal(await controlButton(b, 'Stop').count(), 0);
  const stopCDP = await aContext.newCDPSession(a);
  let stopResponseLost = false;
  stopCDP.on('Fetch.requestPaused', async event => {
    try {
      stopResponseLost = event.request.method === 'POST' && event.responseStatusCode === 200 && !!event.request.hasPostData;
      await stopCDP.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
    } catch { stopResponseLost = false; }
  });
  await stopCDP.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}${pendingPath}/stop`, requestStage: 'Response' }] });
  try {
    await controlButton(a, 'Stop').click();
    await result(a, 'Change not confirmed. Check request status; do not resend.');
  } finally { await stopCDP.detach(); }
  assert.ok(stopResponseLost && await controlButton(a, 'Stop').isDisabled());
  // Both readers can verify the committed Stop independently. Neither may
  // reconcile or Resume until both the durable and UI checks have completed.
  await send('control-stopped');
  await Promise.all([waitFor('controls-checked', 8_000), ...people.map(async ({ page }) => {
    await refreshRequests(page);
    await sharedState(page, 'Stopped');
  })]);
  assert.ok(await controlButton(a, 'Resume').isDisabled());
  assert.equal(await controlButton(b, 'Resume').count(), 0);
  assert.ok(await checkStatus(a).isVisible() && !await checkStatus(b).isVisible());
  assert.deepEqual(pendingPosts, ['0:record', '0:stop']);
  const protectedCheck = async (page: Page, state: string, version: string) => {
    const [response] = await Promise.all([
      page.waitForResponse(item => item.url() === `${origin}${pendingPath}/status`, { timeout: 8_000 }),
      checkStatus(page).click(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    assert.deepEqual(await response.json(), { status: state, version });
    await checkStatus(page).waitFor({ state: 'hidden' });
  };
  await protectedCheck(a, 'stopped', '2');
  await a.getByRole('button', { name: 'Check my pending request', exact: true }).click();
  await result(a, 'Pending request recorded.');
  assert.ok(await record(a).isDisabled());
  await controlButton(a, 'Resume').click();
  await sharedState(a, 'Pending');
  assert.deepEqual(pendingPosts, ['0:record', '0:stop', '0:status', '0:reconcile', '0:resume']);
  const [returned] = await Promise.all([
    a.waitForResponse(item => item.url() === `${origin}${claimPath}`, { timeout: 8_000 }),
    claimButton(a).click(),
  ]);
  await holderProjection(returned, people[0].actor);
  await holderText(a, people[0].actor);
  await checkHolder(b, people[0].actor);
  await send('claim-returned');
  await waitFor('pending-checked', 8_000);

  stage = 'redacted claimed and ambiguous request readback without controls or replay';
  const dispatchRow = (page: Page) => page.locator('#pending-list li').filter({
    hasText: 'Synthetic dispatch projection',
  });
  const dispatchStatus = (page: Page) => page.evaluate(async ({ path, id }) => {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId: id }), signal: AbortSignal.timeout(4_000) });
    return { status: response.status, cache: response.headers.get('cache-control'), text: await response.text() };
  }, { path: `${pendingPath}/status`, id: dispatchReadbackId });
  for (const [phase, label] of [['claimed', 'Claimed for execution'],
    ['ambiguous', 'Outcome uncertain — do not resend']] as const) {
    await waitFor(`dispatch-${phase}`, 8_000);
    for (const page of [a, b]) {
      const [list] = await Promise.all([
        page.waitForResponse(item => item.url() === `${origin}${pendingPath}` && item.request().method() === 'GET'),
        refreshRequests(page),
      ]);
      assert.equal(list.status(), 200);
      assert.equal(list.headers()['cache-control'], 'private, no-store');
      const { requests } = await list.json();
      assert.deepEqual(requests.filter((row: { status: string }) => row.status === phase),
        [{ author: people[0].actor, content: 'Synthetic dispatch projection', status: phase }]);
      await dispatchRow(page).getByText(label, { exact: true }).waitFor();
      assert.equal(await dispatchRow(page).getByRole('button').count(), 0);
    }
    assert.deepEqual(await dispatchStatus(a), {
      status: 200, cache: 'private, no-store', text: JSON.stringify({ status: phase }),
    });
    const peer = await dispatchStatus(b);
    assert.equal(peer.status, 404);
    assert.equal(peer.cache, 'private, no-store');
    assert.ok(!peer.text.includes(phase) && !peer.text.includes(dispatchReadbackId));
    await send(`dispatch-${phase}-read`);
  }
  await waitFor('dispatch-readback-checked', 8_000);

  stage = 'explicit requester-only PR observation and exact denial';
  await waitFor('pr-ready', 8_000);
  const storage = () => Promise.all(people.map(({ context }) => context.storageState({ indexedDB: true })));
  const beforeObservation = await storage();
  const prResponse = (page: Page) => page.waitForResponse(item =>
    item.url() === prUrl && item.request().method() === 'POST', { timeout: 8_000 });
  const verifyPR = async (page: Page, number: number, status: string, repository?: string) => {
    await enterPR(page, number);
    const [response] = await Promise.all([prResponse(page), page.getByLabel('Pull request number').press('Enter')]);
    const url = repository && `https://github.com/${repository}/pull/${number}`;
    assert.equal(response.status(), 200);
    assert.equal(response.request().postData(), JSON.stringify({ number }));
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    assert.ok(await response.text() === JSON.stringify(url ? { status, url } : { status }));
    await prLabel(page, status).waitFor();
    assert.equal(await prLink(page).count(), url ? 1 : 0);
    if (url) {
      assert.equal(await prLink(page).getAttribute('href'), url);
      assert.equal(await prLink(page).getAttribute('rel'), 'noopener noreferrer');
      assert.equal(await prLink(page).getAttribute('referrerpolicy'), 'no-referrer');
      assert.equal(await prLink(page).getAttribute('target'), '_blank');
    }
  };
  await verifyPR(a, 41, 'Open', 'dunalduck0/archon-lite-arena');
  assert.equal(await prStatus(b).textContent(), '');
  assert.equal(await prLink(b).count(), 0);
  await verifyPR(b, 42, 'Closed', 'dunalduck2/archon-lite-arena-bob');
  assert.equal(await prStatus(a).textContent(), 'Open');
  await verifyPR(a, 43, 'Merged', 'dunalduck0/archon-lite-arena');
  await verifyPR(a, 44, 'Unavailable');
  assert.equal(await prStatus(b).textContent(), 'Closed');
  const postPR = (page: Page, body: string, path = observationPath) => page.evaluate(async ({ path, body }) => {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body, signal: AbortSignal.timeout(4_000) });
    return { status: response.status, cache: response.headers.get('cache-control'), text: await response.text() };
  }, { path, body });
  assert.deepEqual(await postPR(a, '{"number":41,"repository":"elsewhere/private"}'), {
    status: 400, cache: 'private, no-store', text: '{"error":{"code":"invalid_request"}}',
  });
  assert.deepEqual(await postPR(a, '{"number":41}', '/api/sessions/absentFixtureSession0001/pr-observation'), {
    status: 403, cache: 'private, no-store', text: '{"error":{"code":"observation_denied"}}',
  });
  const aCookies = await currentCookies(aContext);
  const bCookies = await currentCookies(bContext);
  await aContext.addCookies([bCookies.find(cookie => cookie.name === authCookies[1])!]);
  try {
    assert.deepEqual(await postPR(a, '{"number":41}'), {
      status: 403, cache: 'private, no-store', text: '{"error":{"code":"observation_denied"}}',
    });
  } finally { await aContext.addCookies(aCookies); }

  stage = 'held PR response discarded across navigation and history';
  const prCDP = await aContext.newCDPSession(a);
  const prHeld = Promise.withResolvers<string>();
  prCDP.on('Fetch.requestPaused', event => { prHeld.resolve(event.requestId); });
  try {
    await prCDP.send('Fetch.enable', { patterns: [{ urlPattern: prUrl, requestStage: 'Response' }] });
    await enterPR(a, 45);
    await prButton(a).click();
    const paused = await Promise.race([prHeld.promise, delay(4_000, undefined, { ref: false })
      .then(() => assert.fail('PR response was not held'))]);
    await visit(a, '/');
    await prCDP.send('Fetch.continueRequest', { requestId: paused }).catch(() => undefined);
    assert.equal(await prButton(a).count(), 0);
    await a.goBack({ waitUntil: 'domcontentloaded' });
    await prButton(a).waitFor();
    assert.equal(await prStatus(a).textContent(), '');
    assert.equal(await prLink(a).count(), 0);
  } finally { await prCDP.detach(); }
  for (const checkpoint of ['pr-wrong-proof', 'pr-failed-proof'] as const) {
    await send(checkpoint);
    await enterPR(a, 41);
    const [response] = await Promise.all([prResponse(a), prButton(a).click()]);
    assert.ok(response.status() === 403 && await response.text() === '{"error":{"code":"observation_denied"}}');
    await prLabel(a, 'Unavailable').waitFor();
    assert.equal(await prLink(a).count(), 0);
    await visit(a, detail);
  }
  assert.deepEqual(await storage(), beforeObservation);
  assert.deepEqual(prCounts, [8, 1]);
  await send('pr-checked');
  await waitFor('pr-verified', 8_000);

  stage = 'explicit requester-only metadata, reload and independent failure';
  const checkMetadata = async (requester: Page, peer: Page, expected: string) => {
    const [response] = await Promise.all([
      requester.waitForResponse(item => item.url() === metadata, { timeout: 10_000 }),
      metadataButton(requester).click(),
    ]);
    assert.equal(response.status(), 200);
    assert.equal(response.request().method(), 'POST');
    assert.equal(response.request().postData(), null);
    assert.equal(response.headers()['cache-control'], 'private, no-store');
    assert.ok(await response.text() === JSON.stringify({ status: expected }), 'metadata response must be redacted');
    await result(requester, expected);
    await refresh(peer, [], []);
    assert.equal(await metadataResult(peer).textContent(), '');
    await visit(requester, detail);
    await metadataButton(requester).waitFor();
    assert.equal(await metadataResult(requester).textContent(), '');
  };
  await checkMetadata(a, b, 'Matching metadata visible; GitHub reports pull permission');
  await checkMetadata(b, a, 'Matching metadata visible');
  await checkMetadata(a, b, 'Unavailable');

  stage = 'redacted one-shot source refusal without any SDK send';
  const refusal = b.waitForResponse(item => item.url() === probe);
  const [refused] = await Promise.all([refusal, access(b).click()]);
  assert.ok(refused.status() === 503 && await refused.text() === '{"error":{"code":"access_unavailable"}}');
  await result(b, 'Copilot access is unavailable or could not be confirmed.');

  stage = 'Alice committed acknowledgment withheld; exact author-only reconciliation';
  let withheld = false;
  const submitted = a.waitForRequest(item => item.url() === `${origin}${api}` && item.method() === 'POST');
  const cdp = await aContext.newCDPSession(a);
  cdp.on('Fetch.requestPaused', async event => {
    try {
      withheld = event.request.method === 'POST' && event.responseStatusCode === 202;
      await cdp.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
    } catch { withheld = false; }
  });
  await cdp.send('Fetch.enable', { patterns: [{ urlPattern: `${origin}${api}`, requestStage: 'Response' }] });
  try {
    await queueButton(a).click();
    await result(a, 'Submission not confirmed. Check this submission; do not send it again.');
  } finally { await cdp.detach(); }
  function exactInput(value: string | null): string {
    assert.ok(withheld && value && /^{"requestId":"[0-9a-f-]{36}","content":"copilot-validation-v1"}$/.test(value));
    return value;
  }
  const original = exactInput((await submitted).postData());
  assert.ok(await queueButton(a).isDisabled() && await checkButton(a).isVisible());
  await waitFor('alice-sending', 12_000);
  await refresh(b, ['send_unconfirmed'], ['Send not yet confirmed']);
  assert.equal((await validation(b, original, true)).status, 404);
  assert.equal((await validation(a, original.replace('validation-v1', 'validation-v2'), true)).status, 409);
  assert.equal(await checkButton(b).count(), 0);
  const checked = a.waitForResponse(item => item.url() === `${origin}${api}/reconcile`);
  const [lookup] = await Promise.all([checked, checkButton(a).click()]);
  assert.ok(lookup.status() === 200 && lookup.request().postData() === original);
  await result(a, 'Original submission found.');
  assert.equal(counts[0].submits, 1);
  const blocked = b.waitForResponse(response => response.url() === probe);
  const [busy] = await Promise.all([blocked, access(b).click()]);
  assert.ok(busy.status() === 409 && await busy.text() === '{"error":{"code":"access_busy"}}');
  const replacement = await aContext.newPage();
  await a.close();
  await refresh(b, ['send_unconfirmed'], ['Send not yet confirmed']);
  await send('release-alice');
  a = replacement;
  await visit(a, detail);
  await access(a).waitFor();
  await waitForComplete(1);

  stage = 'Bob accepts behind active probe, logs out, then completes';
  const probeCDP = await aContext.newCDPSession(a);
  let probeWithheld = false;
  probeCDP.on('Fetch.requestPaused', async event => {
    try {
      if (event.request.method === 'POST' && event.responseStatusCode === 200) {
        const { body, base64Encoded } = await probeCDP.send('Fetch.getResponseBody', { requestId: event.requestId });
        probeWithheld = (base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body) === '{"status":"completed"}';
      }
      await probeCDP.send('Fetch.failRequest', { requestId: event.requestId, errorReason: 'Failed' });
    } catch { probeWithheld = false; }
  });
  await probeCDP.send('Fetch.enable', { patterns: [{ urlPattern: probe, requestStage: 'Response' }] });
  try {
    await access(a).click();
    await waitFor('probe-sending', 12_000);
    const posted = b.waitForResponse(response => response.url() === `${origin}${api}` && response.request().method() === 'POST');
    const [accepted] = await Promise.all([posted, queueButton(b).click()]);
    assert.ok(accepted.status() === 202 && await accepted.text() === '{"status":"queued"}');
    await result(b, 'Validation accepted.');
    await refresh(a, ['complete', 'queued'], ['Complete', 'Queued']);
    stage = 'held repository result withheld after Bob signs out from a second tab';
    const other = await bContext.newPage();
    await visit(other, detail);
    await metadataButton(other).waitFor();
    const saved = await currentCookies(bContext);
    const late = b.waitForResponse(item => item.url() === metadata, { timeout: 10_000 });
    void late.catch(() => undefined);
    const latePR = prResponse(b);
    void latePR.catch(() => undefined);
    try {
      await enterPR(b, 46);
      await Promise.all([waitFor('pr-sending', 5_000), prButton(b).click()]);
      stage = 'held repository result: await the controlled provider barrier';
      await Promise.all([waitFor('metadata-sending', 5_000), metadataButton(b).click()]);
      stage = 'held repository result: confirm second-tab revocation before release';
      await revoke(other);
      await send('release-pr');
      const refusedPR = await latePR;
      assert.ok(refusedPR.status() === 403 && await refusedPR.text() === '{"error":{"code":"observation_denied"}}');
      await prLabel(b, 'Unavailable').waitFor();
      assert.equal(await prLink(b).count(), 0);
      await send('release-metadata');
      stage = 'held repository result: verify redacted denial and stale-cookie rejection';
      const refused = await late;
      assert.ok(refused.status() === 403 && await refused.text() === '{"error":{"code":"metadata_denied"}}');
      await metadataButton(b).waitFor({ state: 'hidden' });
      assert.equal(await metadataResult(b).textContent(), '');
      assert.equal(await metadataResult(a).textContent(), '');
      await verifySignedOut(other, bContext, saved);
    } finally { await other.close(); }
    stage = 'Bob completes after logout and probe retirement';
    await send('release-probe');
    await result(a, 'Could not confirm Copilot access. Reload before trying again.');
    assert.ok(probeWithheld && await access(a).isDisabled());
  } finally { await probeCDP.detach(); }
  await waitForComplete(2);
  await refresh(a, ['complete', 'complete'], ['Complete', 'Complete']);
  await send('validations-complete');

  stage = 'restart and separate eight-hour and 24-hour recovery';
  await waitFor('restarted', 70_000);
  for (const age of [undefined, 'age-eight', 'age-day'] as const) {
    const prior = await currentCookies(aContext);
    if (age) await send(age);
    assert.equal((await validation(a)).status, 401);
    assert.equal((await validation(a, original, true)).status, 401);
    if (age) {
      await refreshButton(a).click();
      await result(a, 'Reload to check your sign-in and Session access.');
      assert.equal(await queueButton(a).count(), 0);
      assert.deepEqual(await a.locator('#validation-results li').allTextContents(), []);
    }
    await signInPage(a, detail);
    assert.equal(await queueButton(a).count(), 0);
    assert.equal(await checkButton(a).count(), 0);
    assert.ok(!await a.locator('#device').isVisible());
    await recoverAs(a, people[0].actor);
    if (!age) {
      await listArtifact(a, 'Artifacts listed.');
      await literalPreview(a, 21);
      await artifactButton(a, 'Close artifacts').click();
    }
    const rotated = await currentCookies(aContext);
    assert.ok(rotated.every(cookie => prior.some(old => old.name === cookie.name &&
      (old.value !== cookie.value) === (cookie.name === authCookies[1]))));
    await refresh(a, ['complete', 'complete'], ['Complete', 'Complete']);
  }
  await signInPage(b, detail);
  assert.equal((await validation(b)).status, 401);
  assert.equal(await queueButton(b).count(), 0);
  assert.equal(await claimButton(b).count(), 0);
  assert.equal(await record(b).count(), 0);
  for (const [url, method] of [[holderPath, 'GET'], [claimPath, 'POST'], [pendingPath, 'GET']]) {
    assert.equal(await b.evaluate(async ({ url, method }) =>
      (await fetch(url, { method, signal: AbortSignal.timeout(4_000) })).status, { url, method }), 401);
  }
  assert.deepEqual(claims, [{ posts: 1, reads: 1 }, { posts: 2, reads: 3 }]);
  assert.equal(await b.evaluate(async url => (await fetch(url, {
    method: 'POST', headers: { 'Content-Type': 'text/plain; charset=utf-8' }, body: 'Shared passage',
    signal: AbortSignal.timeout(4_000),
  })).status, searchPath), 401);
  stage = 'independent same-account recovery and logout isolation';
  const { stdout: independent, stderr } = await remote('cat alice-independent-fixture');
  assert.ok(!stderr && /^[A-Za-z0-9_-]{43}$/.test(independent));
  assert.ok((await currentCookies(aContext)).every(cookie => cookie.value !== independent));
  await bContext.addCookies([{ name: authCookies[2], value: independent, domain: new URL(origin).hostname,
    path: '/', secure: true, httpOnly: true, sameSite: 'Strict' }]);
  await recoverAs(b, people[0].actor);
  const firstBrowser = await currentCookies(aContext);
  assert.ok((await currentCookies(bContext)).every(cookie => firstBrowser.every(old => old.value !== cookie.value)));
  assert.equal((await validation(a)).status, 200);
  const statusRequest = (page: Page) => page.evaluate(async ({ path, requestId }) => {
    const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ requestId }), signal: AbortSignal.timeout(4_000) });
    return { status: response.status, text: await response.text() };
  }, { path: `${pendingPath}/status`, requestId });
  assert.deepEqual(await statusRequest(b), { status: 200, text: '{"status":"pending","version":"3"}' });
  await controlButton(a, 'Stop').waitFor();
  await controlButton(b, 'Stop').click();
  await sharedState(b, 'Stopped');
  await controlButton(a, 'Stop').click();
  await result(a, 'Change not confirmed. Check request status; do not resend.');
  await protectedCheck(a, 'stopped', '4');
  await dispatchRow(a).getByText('Outcome uncertain — do not resend', { exact: true }).waitFor();
  stage = 'logout clears a delayed Sessions query and denies stale navigation';
  const [logoutFilter, staleFilter] = await Promise.all([aContext.newPage(), aContext.newPage()]);
  try {
    await armShellPaint(logoutFilter);
    await Promise.all([logoutFilter, staleFilter].map(async page => {
      await visit(page, '/');
      await filterOpen(page).click();
      await applyFilter(page, 'all', true);
    }));
    await pauseSessionResponse(logoutFilter, () => signOut(logoutFilter, aContext, 'dark'));
    assert.ok(!await filterOpen(logoutFilter).isVisible());
    assert.equal(await filterLinks(logoutFilter).count(), 0);
    await filterApply(staleFilter).click();
    await result(staleFilter, 'Session filter denied.');
    assert.equal(await filterLinks(staleFilter).count(), 0);
    await signInPage(staleFilter, detail);
    assert.equal((await read(staleFilter, `/api${detail}`)).status, 401);
  } finally { await Promise.all([logoutFilter, staleFilter].map(page => page.close())); }
  assert.equal(await searchBox(a).isVisible(), false);
  await refreshRequests(a);
  await dispatchRow(a).waitFor({ state: 'detached' });
  assert.equal((await statusRequest(a)).status, 401);
  assert.deepEqual(await statusRequest(b), { status: 200, text: '{"status":"stopped","version":"4"}' });
  assert.equal((await validation(b)).status, 200);
  stage = 'logout discards a real delayed artifact preview';
  await visit(b, detail);
  await listArtifact(b, 'Artifacts listed.');
  const beforeLogout = artifactRequests[1].length;
  await pauseArtifact(b, 'detail', () => signOut(b, bContext, 'light'));
  assert.equal(b.url(), `${origin}/login`);
  await clearedArtifacts(b);
  assert.ok(!await b.locator('#session-artifacts').isVisible());
  assert.deepEqual(artifactRequests[1].slice(beforeLogout), ['detail']);
  assert.equal((await validation(a)).status, 401);
  assert.deepEqual(pendingPosts, ['0:record', '0:stop', '0:status', '0:reconcile', '0:resume',
    '0:status', '1:status', '0:status', '1:status',
    '1:status', '1:stop', '0:stop', '0:status', '0:status', '1:status']);
  assert.deepEqual(counts, [{ starts: 0, submits: 1, recovers: 6, external: 0, metadata: 2, searches: 2 },
    { starts: 0, submits: 1, recovers: 5, external: 0, metadata: 2, searches: 2 }]);
  assert.deepEqual(prCounts, [8, 2]);
}

async function profileReopen(fixture: Parameters<Parameters<typeof withBrowser>[1]>[0], freshContext: BrowserContext) {
  const first = fixture.context.pages()[0];
  const fresh = freshContext.pages()[0];
  // Keep the OS clipboard out of acceptance. The page exercises both
  // Clipboard API outcomes against an isolated sink with synthetic data.
  let copies = 0;
  let allowCopy = false;
  await first.exposeFunction('c4SyntheticCopy', (value: unknown) => {
    assert.ok(value === 'C4SY-TEST', 'Clipboard write did not target the displayed user code');
    ++copies;
    if (!allowCopy) throw new Error('Synthetic clipboard denial');
  });
  await first.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: Object.getOwnPropertyDescriptor(window, 'c4SyntheticCopy')?.value },
    });
  });
  const recoveryPresent = async (context: BrowserContext) => (await context.cookies(origin)).some(
    ({ name, expires, httpOnly, secure }) => name === authCookies[2] && expires > Date.now() / 1000 && httpOnly && secure);
  let starts = 0;
  const count = (page: Page) => page.on('request', request => {
    if (request.method() === 'POST' && request.url() === `${origin}${startPath}`) ++starts;
  });
  count(first);
  count(fresh);
  stage = 'product sign-in with synthetic transport';
  await signInPage(first);
  await start(first).click();
  await visible(first, '#device');
  assert.ok(await first.locator('#code').textContent() === 'C4SY-TEST');
  await first.getByText('Could not copy. Select and copy the code manually.', { exact: true })
    .waitFor({ timeout: 9_000 });
  assert.ok(await first.locator('#code').evaluate(code => {
    if (getComputedStyle(code).userSelect === 'none') return false;
    const selection = getSelection();
    if (!selection) return false;
    selection.selectAllChildren(code);
    const selectable = selection.toString() === code.textContent;
    selection.removeAllRanges();
    return selectable;
  }));
  await first.waitForResponse(item => item.url() === `${origin}/auth/device/status`, { timeout: 9_000 });
  assert.equal(copies, 1);
  allowCopy = true;
  await first.getByRole('button', { name: 'Copy code', exact: true }).click();
  await first.getByText('Code copied.', { exact: true }).waitFor({ timeout: 9_000 });
  assert.equal(copies, 2);
  await send('profile-authorize');
  await visible(first, '#workspace');
  const signedIn = await read(first);
  assert.ok(signedIn.status === 200 && signedIn.viewer === 'github-51274745' && signedIn.session);
  const issued = await recoveryPresent(fixture.context);
  stage = 'close and attest relaunch of the same Edge profile';
  await fixture.closeBrowser();
  await send('profile-closed');
  await waitFor('restarted', 70_000);
  const context = await fixture.reopenBrowser();
  const persisted = await recoveryPresent(context);
  const reopened = context.pages()[0];
  count(reopened);
  await signInPage(reopened);
  assert.equal((await read(reopened)).status, 401);
  await signInPage(fresh);
  await recover(fresh).click();
  await fresh.getByText('Not admitted.', { exact: true }).waitFor({ timeout: 9_000 });
  await send('profile-unauthorized');
  await waitFor('profile-recovery-ready', 12_000);
  stage = 'explicit recovery request and original Sessions access';
  const [response] = await Promise.all([
    reopened.waitForResponse(item => item.url() === `${origin}${recoverPath}` &&
      item.request().method() === 'POST', { timeout: 9_000 }),
    recover(reopened).click(),
  ]);
  const supplied = (await response.request().headerValue('cookie'))?.split(';')
    .some(pair => pair.trimStart().startsWith(`${authCookies[2]}=`)) ?? false;
  console.log(`Recovery request: issued=${issued}; persisted=${persisted}; sent=${supplied}; HTTP=${response.status()}.`);
  assert.ok(issued && persisted && supplied && response.status() === 200);
  // The actual sign-in script navigates on success; Edge can discard the
  // response body before Playwright reads it. Confirm admission in Sessions.
  await visible(reopened, '#workspace');
  assert.deepEqual(await read(reopened), signedIn);
  console.log('Original Sessions accessible after explicit recovery.');
  await send('recovered');
  await waitFor('profile-recovery-ok', 12_000);
  stage = 'logged-out profile denial';
  await reopened.getByRole('button', { name: 'Sign out', exact: true }).click();
  await reopened.waitForURL(`${origin}/login`);
  await start(reopened).waitFor({ timeout: 9_000 });
  await recover(reopened).click();
  await reopened.getByText('Not admitted.', { exact: true }).waitFor({ timeout: 9_000 });
  assert.equal((await read(reopened)).status, 401);
  assert.equal(starts, 1);
}

async function joinedPair(a: BrowserContext, b: BrowserContext) {
  const people = [{ context: a, fixture: 'alice-fixture', actor: 'github-51274745' },
    { context: b, fixture: 'bob-fixture', actor: 'github-371530974' }] as const;
  const content = 'Synthetic joined request 🐈';
  let detail = '';
  let external = 0;
  for (const { context, fixture } of people) {
    context.on('request', request => { if (!request.url().startsWith(`${origin}/`)) external++; });
    const { stdout: value, stderr } = await remote(`cat ${fixture}`);
    assert.ok(!stderr && /^[A-Za-z0-9_-]{43}$/.test(value));
    await context.addCookies([{ name: authCookies[2], value, domain: new URL(origin).hostname, path: '/',
      secure: true, httpOnly: true, sameSite: 'Strict' }]);
  }
  async function recoverJoined() {
    for (const { context, actor } of people) {
      const page = context.pages()[0];
      await signInPage(page);
      await recover(page).click();
      await visible(page, '#viewer');
      const listed = await read(page);
      assert.ok(listed.status === 200 && listed.viewer === actor && listed.session);
      const path = `/sessions/${listed.session}`;
      assert.ok(!detail || detail === path);
      detail = path;
      await page.locator(`#sessions a[href="${detail}"]`).click();
      await visible(page, '#viewer');
    }
  }
  const inspect = async (label: string, outcome: string, id: string) => {
    for (const [i, { context }] of people.entries()) {
      const page = context.pages()[0];
      const path = `/api${detail}/pending-requests`;
      const [list] = await Promise.all([
        page.waitForResponse(item => item.url() === `${origin}${path}` && item.request().method() === 'GET', { timeout: 5_000 }),
        page.getByRole('button', { name: 'Refresh pending requests', exact: true }).click(),
      ]);
      assert.ok(list.status() === 200 && list.headers()['cache-control'] === 'private, no-store');
      const { requests } = await list.json();
      assert.deepEqual(requests.filter((entry: { status: string }) => entry.status === outcome),
        [{ author: people[0].actor, content, status: outcome }]);
      const row = page.locator('#pending-list li').filter({ has: page.getByText(label, { exact: true }) });
      await row.waitFor({ timeout: 4_000 });
      assert.equal(await row.getByRole('button').count(), 0);
      const result = await page.evaluate(async ({ path, id }) => {
        const response = await fetch(`${path}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: id }), signal: AbortSignal.timeout(3_000) });
        return { status: response.status, cache: response.headers.get('cache-control'), text: await response.text() };
      }, { path, id });
      assert.equal(result.cache, 'private, no-store');
      if (i === 0) assert.ok(result.status === 200 && result.text === JSON.stringify({ status: outcome }));
      else assert.ok(result.status === 404 && !result.text.includes(id) && !result.text.includes(outcome));
    }
  };
  await recoverJoined();
  const ids: string[] = [];
  for (const phase of ['joined', 'joined-ack'] as const) {
    stage = `${phase} exact protected prompt submission`;
    const page = a.pages()[0];
    const record = (context: BrowserContext) => context.pages()[0].getByRole('button',
      { name: 'Record pending request', exact: true });
    assert.ok(await record(b).isDisabled());
    await page.getByLabel('Request text (1–512 UTF-8 bytes)', { exact: true }).fill(content);
    const [post] = await Promise.all([
      page.waitForResponse(item => item.url() === `${origin}/api${detail}/pending-requests` &&
        item.request().method() === 'POST', { timeout: 5_000 }),
      record(a).click(),
    ]);
    assert.ok(post.status() === 201, 'pending admission not confirmed');
    const { requestId } = post.request().postDataJSON();
    assert.ok(typeof requestId === 'string' && /^[a-f0-9-]{36}$/.test(requestId));
    ids.push(requestId);
    for (const [store, status, label] of [['claimed', 'claimed', 'Claimed for execution'],
      ['send_intent', 'send_unconfirmed', 'Send not confirmed — do not resend']] as const) {
      stage = `${phase} protected ${status}`;
      await waitFor(`${phase}-${store}`, 12_000);
      await inspect(label, status, requestId);
      await send(`${phase}-${store}-read`);
    }
    const [label, outcome] = phase === 'joined'
      ? ['Completion confirmed', 'complete'] : ['Outcome uncertain — do not resend', 'ambiguous'];
    const settle = AbortSignal.any([signal, AbortSignal.timeout(26_000)]);
    for (;;) {
      const confirmed = await page.evaluate(async ({ path, id, outcome }) => {
        const response = await fetch(`${path}/status`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ requestId: id }), signal: AbortSignal.timeout(3_000) });
        return response.status === 200 && await response.text() === JSON.stringify({ status: outcome });
      }, { path: `/api${detail}/pending-requests`, id: requestId, outcome });
      if (confirmed) break;
      await delay(50, undefined, { signal: settle });
    }
    await inspect(label, outcome, requestId);
    await send(phase === 'joined' ? 'joined-complete' : 'joined-ambiguous');
    await waitFor(phase === 'joined' ? 'joined-next' : 'restarted', 22_000);
    await recoverJoined();
  }
  stage = 'joined same-attempt redacted readback after restart';
  await inspect('Completion confirmed', 'complete', ids[0]);
  await inspect('Outcome uncertain — do not resend', 'ambiguous', ids[1]);
  assert.equal(external, 0);
}

async function prChecksPair(alice: BrowserContext, bob: BrowserContext) {
  const [a, b] = [alice.pages()[0], bob.pages()[0]];
  const people = [{ page: a, context: alice, name: 'alice', actor: 'github-51274745', repo: 'dunalduck0/archon-lite-arena' },
    { page: b, context: bob, name: 'bob', actor: 'github-371530974', repo: 'dunalduck2/archon-lite-arena-bob' }] as const;
  const forbidden: string[] = [];
  const posted: (string | null)[] = [];
  let detail = '';
  const result = (page: Page) => page.locator('#pr-result');
  const link = (page: Page) => page.locator('#pr-link a');
  const numberInput = (page: Page) => page.getByLabel('Pull request number', { exact: true });
  const button = (page: Page) => page.locator('#check-pr');
  stage = 'synthetic-only PR checks admission';
  for (const { page, context, name, actor } of people) {
    stage = `synthetic-only PR checks admission (${name})`;
    await context.route('**/*', route => {
      const request = route.request();
      const { origin: target, pathname: path, search } = new URL(request.url());
      const method = request.method();
      if (target === origin && !search) {
        if (method === 'GET' && (['/', '/login', '/favicon.ico', '/oauth.js', '/oauth-theme.js', '/oauth.css',
          '/api/sessions'].includes(path) || (detail && [detail, `/api${detail}`, `/api${detail}/pending-requests`].includes(path))))
          return route.continue();
        if (method === 'POST' && (path === recoverPath || path === '/api/logout')) return route.continue();
        if (method === 'POST' && detail && path === `/api${detail}/pr-observation`) {
          posted.push(request.postData());
          return route.continue();
        }
      }
      forbidden.push(method);
      return route.abort();
    });
    await signInPage(page);
    assert.equal((await read(page)).status, 401);
    const { stdout: value, stderr } = await remote(`cat ${name}-fixture`);
    assert.ok(!stderr && /^[A-Za-z0-9_-]{43}$/.test(value));
    await context.addCookies([{ name: authCookies[2], value, domain: new URL(origin).hostname, path: '/',
      secure: true, httpOnly: true, sameSite: 'Strict' }]);
    await recover(page).click();
    await visible(page, '#viewer');
    const listed = await read(page);
    assert.ok(listed.status === 200 && listed.viewer === actor && typeof listed.session === 'string' &&
      /^[A-Za-z0-9_-]{24}$/.test(listed.session));
    if (!detail) detail = `/sessions/${listed.session}`;
    assert.equal(detail, `/sessions/${listed.session}`);
    stage = `PR checks protected detail (${name})`;
    assert.equal((await visit(page, detail))?.status(), 200);
    assert.equal((await read(page, `/api${detail}`)).status, 200);
    assert.equal((await read(page, `/api${detail}/pending-requests`)).status, 200, 'Fixture must retain protected pending readback');
    await button(page).waitFor({ timeout: 5_000 });
    await page.locator('#theme').selectOption('light');
  }
  assert.equal(await b.locator('#session-holder').textContent(), 'Current holder: github-51274745');
  assert.deepEqual(posted, []);
  await send('pr-checks-admitted');
  await waitFor('pr-checks-ready', 10_000);
  const path = `/api${detail}/pr-observation`;
  const sha = 'a'.repeat(40);
  const response = (page: Page) => page.waitForResponse(item =>
    item.url() === `${origin}${path}` && item.request().method() === 'POST', { timeout: 10_000 });
  const storage = () => Promise.all(people.map(async ({ page, context }) => [
    await context.storageState({ indexedDB: true }),
    await page.evaluate(() => JSON.stringify(sessionStorage)),
  ]));
  const saved = await storage();
  const cleared = async (page: Page, notice = '') => {
    await page.waitForFunction(text => document.querySelector('#pr-result')?.textContent === text, notice, { timeout: 4_000 });
    assert.equal(await link(page).count(), 0);
  };
  await cleared(a);
  await cleared(b);
  const verify = async ({ page, repo }: typeof people[number], number: number, status: string, counts?: [number, number, number]) => {
    stage = `stable explicit PR checks observation ${number}`;
    await numberInput(page).fill(String(number));
    const [reply] = await Promise.all([response(page), numberInput(page).press('Enter')]);
    const url = status === 'Unavailable' ? undefined : `https://github.com/${repo}/pull/${number}`;
    const checks = counts && { sha, pending: counts[0], completedSuccess: counts[1], completedOther: counts[2] };
    const text = checks ? `${status} — Partial check runs for observed head; head may have changed: ${sha}; Pending: ${counts[0]}; Completed-success: ${counts[1]}; Completed-other: ${counts[2]}.`
      : status;
    assert.equal(reply.status(), 200);
    assert.equal(reply.headers()['cache-control'], 'private, no-store');
    assert.ok(await reply.text() === JSON.stringify({ status, url, checks }), 'Observation included unexpected data');
    await page.getByText(text, { exact: true }).waitFor({ timeout: 4_000 });
    assert.equal(await result(page).textContent(), text);
    assert.equal(await link(page).count(), url ? 1 : 0);
    if (url) {
      assert.equal(await link(page).getAttribute('href'), url);
      assert.equal(await link(page).getAttribute('rel'), 'noopener noreferrer');
      assert.equal(await link(page).getAttribute('referrerpolicy'), 'no-referrer');
      assert.equal(await link(page).getAttribute('target'), '_blank');
    }
  };
  await verify(people[0], 41, 'Open', [4, 10, 6]);
  await cleared(b);
  stage = 'PR checks keyboard, AA themes and 360px layout';
  await shellLayout(a, 'detail');
  await verify(people[0], 42, 'Open');
  await verify(people[1], 43, 'Closed', [0, 0, 0]);
  assert.equal(await result(a).textContent(), 'Open');
  const peer = await result(b).textContent();
  await verify(people[0], 44, 'Merged');
  await verify(people[0], 45, 'Unavailable');
  await verify(people[0], 46, 'Open');
  assert.equal(await result(b).textContent(), peer);

  stage = 'PR checks malformed and wrong-browser denial';
  const denied = (body: string) => a.evaluate(async ({ path, body }) => {
    const reply = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
      signal: AbortSignal.timeout(4_000) });
    return [reply.status, reply.headers.get('cache-control'), await reply.text()];
  }, { path, body });
  assert.deepEqual(await denied('{"number":41,"head":"synthetic"}'),
    [400, 'private, no-store', '{"error":{"code":"invalid_request"}}']);
  const cookies = await currentCookies(alice);
  const peerSession = (await currentCookies(bob)).find(cookie => cookie.name === authCookies[1]);
  assert.ok(peerSession);
  await alice.addCookies([peerSession]);
  try {
    assert.deepEqual(await denied('{"number":41}'), [403, 'private, no-store', '{"error":{"code":"observation_denied"}}']);
  } finally { await alice.addCookies(cookies); }
  assert.ok(JSON.stringify(await storage()) === JSON.stringify(saved), 'Stable PR observations changed browser storage');
  await send('pr-checks-read');
  await waitFor('pr-checks-stable', 10_000);

  stage = 'PR evidence cleared on navigation without automatic read';
  const prior = posted.length;
  await visit(a, '/');
  await a.goBack({ waitUntil: 'domcontentloaded', timeout: 8_000 });
  await button(a).waitFor();
  await cleared(a);
  assert.equal(posted.length, prior);
  for (const [person, number] of [[people[0], 47], [people[1], 48]] as const) {
    const { page, context } = person;
    stage = `held PR checks observation ${number} across second-tab logout`;
    const tab = await context.newPage();
    await visit(tab, detail);
    const signOut = tab.getByRole('button', { name: 'Sign out', exact: true });
    await signOut.waitFor({ timeout: 4_000 });
    await numberInput(page).fill(String(number));
    const reply = response(page);
    const release = async () => {
      await numberInput(page).press('Enter');
      await waitFor(`pr-hold-${number}`, 5_000);
      await cleared(page);
      await signOut.click();
      await tab.waitForURL(`${origin}/login`, { timeout: 4_000 });
      await send(`pr-release-${number}`);
    };
    const [held] = await Promise.all([reply, release()]);
    assert.equal(held.status(), 403);
    assert.ok(await held.text() === '{"error":{"code":"observation_denied"}}');
    await cleared(page, 'Unavailable');
    assert.equal((await read(tab)).status, 401);
    await tab.close();
  }
  assert.deepEqual(forbidden, []);
  assert.deepEqual(posted, [41, 42, 43, 44, 45, 46].map(number => JSON.stringify({ number }))
    .concat('{"number":41,"head":"synthetic"}', '{"number":41}', '{"number":47}', '{"number":48}'));
  console.log('Edge PR checks: 6 stable reads, 2 logout withholdings, 2 browser denials, no automatic or external requests.');
}

async function pair() {
  assert.ok(process.platform === 'win32' && (joined || controlled || prChecks || existingOnly || mode === '--live') && !extra.length);
  assert.ok(rehearsal === undefined || (controlled &&
    ['existing', 'existing-abort', 'profile-reopen', 'profile-reopen-headed'].includes(rehearsal)));
  assert.ok(ownRun && /^c4-oauth-pair-[A-Za-z0-9]{6}$/.test(ownRun) && spki && /^[A-Za-z0-9+/]{43}=$/.test(spki));
  assert.ok(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
  const profile = existingOnly ? await retainedProfile(process.env.C4_OAUTH_EXISTING_PROFILE) : undefined;
  const candidate = async () => {
    const result = await command(process.execPath, ['tests/c4-candidate-id.ts'], { timeout: 12_000, signal, maxBuffer: 2_048 });
    assert.ok(!result.stderr && /^\d+ files: [0-9a-f]{64}$/.test(result.stdout.trim()));
    return result.stdout.trim();
  };
  const digest = await candidate();
  if (existingOnly) assert.equal(process.env.C4_OAUTH_EXPECTED_CANDIDATE, digest);
  const ready = await remote('cat ready');
  matchingReady(ready.stdout, ready.stderr, digest);
  if (rehearsal) assert.throws(() => matchingReady(ready.stdout, ready.stderr, `${digest}-mismatch`),
    { message: 'Candidate, pin or rehearsal mismatch' });
  checkpoint = true;
  if (profile) {
    await existingEdge(profile, spki);
    assert.ok(await candidate() === digest);
    await send('done');
    completed = true;
    console.log(`OAuth existing Alice browser passed and was preserved; Bob not exercised; ${digest}.`);
    return;
  }
  const options = { origin, spki };
  // The released helper uses os.tmpdir(); confine the disposable profiles to
  // this worktree for this runner and let the helper verify/clean each launch.
  const { TEMP, TMP } = process.env;
  process.env.TEMP = process.cwd();
  process.env.TMP = process.cwd();
  stage = 'two fresh SPKI-pinned sign-in pages';
  try {
    await withBrowser(signal, async fixture => {
      const { context: aContext, root } = fixture;
      roots.push(root);
      await withBrowser(signal, async ({ context: bContext, root: other }) => {
        roots.push(other);
        assert.ok(root !== other);
        if (rehearsal === 'profile-reopen' || rehearsal === 'profile-reopen-headed') return profileReopen(fixture, bContext);
        if (rehearsal) return rehearseExisting(aContext, bContext);
        if (controlled) return controlledPair(aContext, bContext);
        if (joined) return joinedPair(aContext, bContext);
        if (prChecks) return prChecksPair(aContext, bContext);
        const [a, b] = [aContext.pages()[0], bContext.pages()[0]];
        const people = [{ page: a, context: aContext, label: 'Alice', actor: 'github-51274745' },
          { page: b, context: bContext, label: 'Bob', actor: 'github-371530974' }] as const;
        const counts = people.map(() => ({ starts: 0, recovers: 0, accesses: 0 }));
        let external = false;
        for (const [i, { context, page }] of people.entries()) {
          context.on('request', request => {
            if (!request.url().startsWith(`${origin}/`)) external = true;
            if (request.method() === 'POST' && new URL(request.url()).pathname.endsWith('/copilot-access')) counts[i].accesses++;
          });
          context.on('response', response => {
            if (!response.ok() || response.request().method() !== 'POST') return;
            if (response.url() === `${origin}${startPath}`) counts[i].starts++;
            if (response.url() === `${origin}${recoverPath}`) counts[i].recovers++;
          });
          await signInPage(page);
          assert.equal((await read(page)).status, 401);
          assert.equal(await access(page).count(), 0);
        }

        stage = 'pre-POST pause';
        assert.ok(counts.every(count => count.starts === 0 && count.recovers === 0 && count.accesses === 0));
        await send('paused');
        await waitFor('paused-ok', 12_000);
        console.log('Both disposable Edge profiles are paused before device issuance.');
        await approveLive('ready');
        stage = 'both explicit admissions and the same read-only Session';
        async function session(page: Page, actor: string, expected?: string) {
          await visible(page, '#viewer');
          assert.ok((await page.locator('#viewer').textContent()) === `Signed in as ${actor}`);
          const listed = await read(page);
          const id: unknown = listed.session;
          assert.ok(listed.status === 200 && listed.viewer === actor && typeof id === 'string' &&
            /^[A-Za-z0-9_-]{24}$/.test(id) && (!expected || expected === id));
          const path = `/sessions/${id}`;
          assert.equal(await access(page).count(), 0);
          await page.locator(`#sessions a[href="${path}"]`).click();
          await visible(page, '#viewer');
          const opened = await read(page, `/api${path}`);
          assert.ok(new URL(page.url()).pathname === path && opened.status === 200 && opened.viewer === actor &&
            opened.session === id && await page.locator('#title').textContent());
          await access(page).waitFor();
          assert.equal(await access(page).count(), 1);
          return id;
        }
        let id: string | undefined;
        for (const { page, label, actor } of people) {
          await start(page).click();
          await visible(page, '#device', 15_000);
          await privateCode(page, label);
          await visible(page, '#viewer', 840_000);
          id = await session(page, actor, id);
        }
        assert.ok(id);
        const detail = `/api/sessions/${id}`;
        const actionUrl = `${origin}${detail}/copilot-access`;
        async function clickAccess(page: Page) {
          const response = page.waitForResponse(item => item.url() === actionUrl && item.request().method() === 'POST',
            { timeout: 90_000 });
          const [result] = await Promise.all([response, access(page).click()]);
          assert.ok(result.status() === 200 && await result.text() === '{"status":"completed"}');
          await page.getByText('Copilot access confirmed.', { exact: true }).waitFor();
        }
        const initial = await Promise.all(people.map(({ context }) => currentCookies(context)));
        assert.ok(initial[0].every(cookie => initial[1].some(other => other.name === cookie.name && other.value !== cookie.value)));
        assert.ok(counts.every(({ starts, recovers, accesses }) => starts === 1 && recovers === 0 && accesses === 0));
        stage = 'signal both admissions';
        await send('admitted');

        stage = 'app/database restart and retained-cookie denial';
        await waitFor('restarted', 70_000);
        for (const [i, { page, context }] of people.entries()) {
          await signInPage(page);
          const stale = await currentCookies(context);
          assert.ok(stale.every(cookie => initial[i].some(prior => prior.name === cookie.name && prior.value === cookie.value)));
          assert.equal((await read(page)).status, 401);
          assert.equal((await read(page, detail)).status, 401);
          const state = await read(page, '/auth/device/status');
          assert.ok(state.status === 200 && state.idle);
        }
        assert.ok(counts.every(({ starts, recovers }) => starts === 1 && recovers === 0));

        stage = 'explicit recovery with rotation and no new starts';
        for (const [i, { page, context, actor }] of people.entries()) {
          await recover(page).click();
          await session(page, actor, id);
          const fresh = await currentCookies(context);
          const oldSession = initial[i].find(cookie => cookie.name === authCookies[1]);
          assert.ok(oldSession && fresh.some(cookie => cookie.name === oldSession.name && cookie.value !== oldSession.value));
          await context.addCookies([oldSession]);
          assert.equal((await read(page, detail)).status, 401);
          await context.addCookies(fresh);
          assert.ok((await read(page, detail)).viewer === actor);
        }
        assert.ok(counts.every(({ starts, recovers }) => starts === 1 && recovers === 1));

        stage = 'recovered pair with no access before separate send consent';
        assert.ok(counts.every(({ accesses }) => accesses === 0));
        stage = 'signal both recovered browsers';
        await send('recovered');
        stage = 'confirm supervisor access readiness';
        await waitFor('access-ready', 25_000);
        await approveLive('send');

        stage = 'serial explicit access';
        for (const [i, { page, actor }] of people.entries()) {
          await clickAccess(page);
          assert.ok((await read(page, detail)).viewer === actor && counts[i].accesses === 1);
          const author = i === 0 ? 'alice' : 'bob';
          await send(`access-${author}`);
          await waitFor(`access-${author}-ok`, 12_000);
        }

        stage = 'browser-only logout and peer continuity';
        for (const [i, { page, context }] of people.entries()) {
          const saved = await currentCookies(context);
          await page.getByRole('button', { name: 'Sign out', exact: true }).click();
          await page.waitForURL(`${origin}/login`);
          await start(page).waitFor();
          assert.ok((await context.cookies(origin)).every(cookie => !authCookies.slice(1).includes(cookie.name)));
          assert.equal((await read(page, detail)).status, 401);
          await context.addCookies(saved);
          assert.equal((await read(page, detail)).status, 401);
          await recover(page).click();
          await page.getByText('Not admitted.', { exact: true }).waitFor();
          await context.clearCookies();
          if (i === 0) {
            const peer = await read(b, detail);
            assert.ok(peer.status === 200 && peer.viewer === people[1].actor && peer.session === id);
          }
        }
        assert.ok(!external && counts.every(({ starts, recovers, accesses }) =>
          starts === 1 && recovers === 2 && accesses === 1));
      }, undefined, options);
    }, undefined, { ...options, headed: rehearsal === 'profile-reopen-headed' });
  } finally {
    if (TEMP === undefined) delete process.env.TEMP; else process.env.TEMP = TEMP;
    if (TMP === undefined) delete process.env.TMP; else process.env.TMP = TMP;
  }
  stage = 'cleanup and byte-identical candidate';
  for (const root of roots) await assert.rejects(lstat(root), { code: 'ENOENT' });
  assert.ok(await candidate() === digest);
  await send('done');
  completed = true;
  console.log(`OAuth Edge pair passed; both disposable profiles removed; ${digest}.`);
}

try {
  if (mode === '--check-gates' && !extra.length) {
    // Offline rehearsal: a pre-set relay must not grant either approval.
    assert.ok(process.env.C4_OAUTH_COORDINATOR_READY === 'both');
    const prompts: string[] = [];
    for (const gate of ['ready', 'send'] as const) {
      await assert.rejects(authorize(gate, async () => ''));
      await assert.rejects(authorize(gate, async () => phrases[gate === 'ready' ? 'send' : 'ready']));
      await assert.rejects(authorize(gate, async () => { throw new Error('interrupted'); }));
      await authorize(gate, async message => { prompts.push(message); return phrases[gate]; });
    }
    assert.ok(prompts[0].includes('device readiness') && prompts[1].includes('one Copilot send each'));
    console.log('Both independent approval gates passed the offline rehearsal.');
  } else await pair();
} catch (error) {
  const where = error instanceof Error ? /c4-oauth-(?:edge|shell)\.ts:\d+/.exec(error.stack ?? '')?.[0] : undefined;
  const checkpointFailure = error instanceof Error &&
    /^Checkpoint [a-z-]+: (?:deadline or interruption|unexpected status output|SSH failed)\.$/.test(error.message)
    ? ` ${error.message}` : '';
  const statusFailure = error instanceof Error && error.name === 'AssertionError' &&
    error.message.startsWith('Shared validation status HTTP ')     ? ` ${error.message}` : '';
  const gateFailure = error instanceof Error && ['Candidate, pin or rehearsal mismatch', 'Eligible recovery absent',
    'Existing arena profile required', 'Wrong rendered palette at first paint or FCP',
    'Missing frame evidence around first paint and FCP', 'Missing paint trace',
    'Deferred admission was not held during paint', 'Deferred admission request did not resume'
  ].includes(error.message) ? ` ${error.message}.` : '';
  console.error(`OAuth Edge pair failed or stopped pending at ${stage}${where ? ` (${where})` : ''}.${checkpointFailure}${statusFailure}${gateFailure}`);
  process.exitCode = 1;
} finally {
  if (checkpoint && !completed) {
    try { await send('abort', AbortSignal.timeout(8_000)); }
    catch { console.error('Ubuntu abort checkpoint unconfirmed; verify the owned supervisor exit.'); }
  }
  for (const root of roots) {
    try { await assert.rejects(lstat(root), { code: 'ENOENT' }); }
    catch { console.error('OAuth Edge owned profile removal unconfirmed.'); process.exitCode = 1; }
  }
  run.dispose();
}
