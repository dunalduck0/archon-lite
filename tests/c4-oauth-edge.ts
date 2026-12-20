import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import type { BrowserContext, Page } from 'playwright';
import { interruption, withBrowser } from './c4-browser-fixture.ts';
import { origin } from './c4-hosted-support.ts';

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
const coordinatorRelay = mode === '--live' && process.env.C4_OAUTH_COORDINATOR_READY === 'both';
const ownRun = process.env.C4_OAUTH_RUN_ID;
const spki = process.env.C4_TLS_SPKI;
const run = interruption();
const signal = AbortSignal.any([run.signal, AbortSignal.timeout(controlled ? 210_000 : 1_140_000)]);
const startPath = '/auth/device/start';
const recoverPath = '/auth/device/recover';
const start = (page: Page) => page.getByRole('button', { name: 'Sign in with GitHub', exact: true });
const recover = (page: Page) => page.getByRole('button', { name: 'Continue in this browser', exact: true });
const authCookies = ['browser', 'session', 'recovery'].map(part => `__Host-c4-oauth-${part}`);
const roots: string[] = [];
let stage = 'private run inputs';
let checkpoint = false;
let completed = false;

function remote(args: string, operation = signal) {
  // The only shell interpolation is the strictly validated supervisor run ID.
  return command('ssh', ['-T', '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
    '-o', 'ClearAllForwardings=yes', 'homeserver-dev',
    `cd "$HOME/arena/c4/${ownRun}" || exit 1; ${args}`], { timeout: 15_000, maxBuffer: 2_048, signal: operation });
}
async function send(file: 'paused' | 'admitted' | 'done' | 'abort', operation?: AbortSignal) {
  try {
    await remote(`umask 077; set -C; : > ${file}; result=$?; test $result -eq 0`, operation);
  } catch {
    const observed = await remote(`test -f ${file} && test ! -s ${file}`, operation);
    assert.ok(!observed.stderr);
  }
}
async function waitFor(file: 'paused-ok' | 'restarted', timeout: number) {
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);
  for (;;) {
    const result = await remote(`if test -f ${file}; then printf ready; fi`, bounded);
    if (result.stdout === 'ready') return;
    await delay(700, undefined, { signal: bounded });
  }
}

async function read(page: Page, path = '/api/sessions', method: 'GET' | 'POST' = 'GET') {
  return page.evaluate(async ({ path, method }) => {
    const response = await fetch(path, { method, redirect: 'error', signal: AbortSignal.timeout(4_000) });
    const body = await response.json();
    return { status: response.status, viewer: body.viewer as unknown, idle: body.status === 'idle',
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

async function approveLive() {
  assert.ok(process.stdin.isTTY && process.stdout.isTTY, 'live requires an interactive private workstation');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const approval = await prompt.question('After both humans explicitly agree, type "continue both": ',
      { signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]) });
    assert.ok(approval === 'continue both');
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

try {
  assert.ok(process.platform === 'win32' && (controlled || mode === '--live') && !extra.length);
  assert.ok(ownRun && /^c4-oauth-pair-[A-Za-z0-9]{6}$/.test(ownRun) && spki && /^[A-Za-z0-9+/]{43}=$/.test(spki));
  assert.ok(!process.env.DEBUG && !process.env.PWDEBUG && !process.env.NODE_DEBUG);
  const candidate = async () => {
    const result = await command(process.execPath, ['tests/c4-candidate-id.ts'], { timeout: 12_000, signal, maxBuffer: 2_048 });
    assert.ok(!result.stderr && /^\d+ files: [0-9a-f]{64}$/.test(result.stdout.trim()));
    return result.stdout.trim();
  };
  const digest = await candidate();
  const ready = await remote('cat ready');
  assert.ok(!ready.stderr && ready.stdout === `${mode}\n${digest}\n${spki}\n`);
  checkpoint = true;
  const options = { origin, spki };
  // The released helper uses os.tmpdir(); confine the disposable profiles to
  // this worktree for this runner and let the helper verify/clean each launch.
  const { TEMP, TMP } = process.env;
  process.env.TEMP = process.cwd();
  process.env.TMP = process.cwd();
  stage = 'two fresh SPKI-pinned sign-in pages';
  try {
    await withBrowser(signal, async ({ context: aContext, root }) => {
      roots.push(root);
      await withBrowser(signal, async ({ context: bContext, root: other }) => {
        roots.push(other);
        assert.ok(root !== other);
        const [a, b] = [aContext.pages()[0], bContext.pages()[0]];
        const people = [{ page: a, context: aContext, label: 'Alice', actor: 'github-51274745' },
          { page: b, context: bContext, label: 'Bob', actor: 'github-371530974' }] as const;
        const counts = people.map(() => ({ starts: 0, recovers: 0 }));
        let external = false;
        for (const [i, { context, page }] of people.entries()) {
          context.on('request', request => {
            if (!request.url().startsWith(`${origin}/`)) external = true;
          });
          context.on('response', response => {
            if (!response.ok() || response.request().method() !== 'POST') return;
            if (response.url() === `${origin}${startPath}`) counts[i].starts++;
            if (response.url() === `${origin}${recoverPath}`) counts[i].recovers++;
          });
          await signInPage(page);
          assert.equal((await read(page)).status, 401);
        }

        stage = 'pre-POST pause and controlled stop';
        const startUrl = `${origin}${startPath}`;
        if (controlled) {
          let stopped = 0;
          await aContext.route(startUrl, async route => { stopped++; await route.abort(); }, { times: 1 });
          await start(a).click();
          await a.getByText('Could not confirm sign-in. Reload before trying again.', { exact: true }).waitFor();
          assert.equal(stopped, 1);
          await signInPage(a);
        }
        assert.deepEqual(counts, [{ starts: 0, recovers: 0 }, { starts: 0, recovers: 0 }]);
        await send('paused');
        await waitFor('paused-ok', 12_000);
        console.log('Both disposable Edge profiles are paused before device issuance.');
        if (!controlled && !coordinatorRelay) await approveLive();

        stage = 'explicit start and cancellation';
        if (controlled) {
          await start(a).click();
          await visible(a, '#device');
          await a.getByRole('button', { name: 'Cancel', exact: true }).click();
          await a.getByText('Sign-in cancelled.', { exact: true }).waitFor();
          assert.equal((await read(a)).status, 401);
          assert.ok((await read(a, '/auth/device/status')).idle && !await a.locator('#device').isVisible());
        }
        stage = 'both explicit admissions and the same read-only Session';
        async function session(page: Page, actor: string, expected?: string) {
          await visible(page, '#viewer');
          assert.ok((await page.locator('#viewer').textContent()) === `Signed in as ${actor}`);
          const listed = await read(page);
          const id: unknown = listed.session;
          assert.ok(listed.status === 200 && listed.viewer === actor && typeof id === 'string' &&
            /^[A-Za-z0-9_-]{24}$/.test(id) && (!expected || expected === id));
          const path = `/sessions/${id}`;
          await page.locator(`#sessions a[href="${path}"]`).click();
          await visible(page, '#viewer');
          const opened = await read(page, `/api${path}`);
          assert.ok(new URL(page.url()).pathname === path && opened.status === 200 && opened.viewer === actor &&
            opened.session === id && await page.locator('#title').textContent());
          return id;
        }
        let id: string | undefined;
        if (coordinatorRelay) {
          await Promise.all(people.map(async ({ page, label }) => {
            await start(page).click();
            await visible(page, '#device', 15_000);
            const code = await page.locator('#code').textContent();
            assert.ok(code && /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code));
            console.log(`${label} user code for https://github.com/login/device: ${code}`);
          }));
        }
        for (const { page, label, actor } of people) {
          if (!coordinatorRelay) await start(page).click();
          if (!controlled && !coordinatorRelay) {
            await visible(page, '#device', 15_000);
            await privateCode(page, label);
          }
          if (!controlled) await visible(page, '#viewer', 840_000);
          id = await session(page, actor, id);
        }
        assert.ok(id);
        const detail = `/api/sessions/${id}`;
        const initial = await Promise.all(people.map(({ context }) => currentCookies(context)));
        assert.ok(initial[0].every(cookie => initial[1].some(other => other.name === cookie.name && other.value !== cookie.value)));
        const startCounts = [controlled ? 2 : 1, 1];
        assert.ok(counts.every(({ starts, recovers }, i) => starts === startCounts[i] && recovers === 0));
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
        assert.ok(counts.every(({ starts, recovers }, i) => starts === startCounts[i] && recovers === 0));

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
        assert.ok(counts.every(({ starts, recovers }, i) => starts === startCounts[i] && recovers === 1));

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
        assert.ok(!external && counts.every(({ starts, recovers }, i) => starts === startCounts[i] && recovers === 2));
      }, undefined, options);
    }, undefined, options);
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
} catch (error) {
  const where = error instanceof Error ? /c4-oauth-edge\.ts:\d+/.exec(error.stack ?? '')?.[0] : undefined;
  console.error(`OAuth Edge pair failed or stopped pending at ${stage}${where ? ` (${where})` : ''}.`);
  process.exitCode = 1;
} finally {
  if (checkpoint && !completed) {
    try { await send('abort', AbortSignal.timeout(8_000)); }
    catch { console.error('Ubuntu abort checkpoint unconfirmed; verify the owned supervisor exit.'); }
  }
  run.dispose();
}
