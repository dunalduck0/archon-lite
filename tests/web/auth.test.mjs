import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { GitHubClient } from '../../dist/identity/github.js';
import { Identity } from '../../dist/identity/identity.js';
import { IdentityStore } from '../../dist/identity/store.js';
import { createWebHandler } from '../../dist/web/server.js';
import { listen, query, startFakeGitHub, temporaryDatabase, waitFor } from '../identity/helpers.mjs';

const session = '__Host-archon_session';
const signIn = '__Host-archon_signin';

/** A minimal browser: one cookie jar, no automatic redirects. */
class Browser {
  constructor(base) {
    this.base = base;
    this.cookies = new Map();
    this.lastSetCookies = [];
  }

  async request(path, init = {}) {
    const cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
    const response = await fetch(`${this.base}${path}`, { redirect: 'manual', ...init, headers: { ...(cookie ? { cookie } : {}), ...init.headers } });
    this.lastSetCookies = response.headers.getSetCookie();
    for (const header of this.lastSetCookies) {
      const [pair] = header.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      if (/Max-Age=0\b/.test(header)) this.cookies.delete(name);
      else this.cookies.set(name, pair.slice(index + 1));
    }
    return { status: response.status, location: response.headers.get('location'), headers: response.headers, body: await response.text() };
  }

  get(path, headers = {}) {
    return this.request(path, { headers });
  }

  post(path, form, headers = {}) {
    return this.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'sec-fetch-site': 'same-origin', origin: 'null', ...headers },
      body: new URLSearchParams(form).toString()
    });
  }
}

async function setup(t) {
  const config = await temporaryDatabase(t);
  const store = IdentityStore.fromConfig(config);
  t.after(() => store.close());
  const fake = await startFakeGitHub(t);
  const logs = [];
  const identity = new Identity({ store, github: new GitHubClient('test-client', fake.endpoints), log: line => logs.push(line) });
  const base = await listen(t, createWebHandler(() => identity));
  /** Runs the device flow in a browser, approving the code at the fake GitHub as the given account. */
  async function signInAs(browser, account) {
    const start = await browser.get('/auth/github');
    assert.equal(start.status, 303);
    assert.equal(start.location, '/auth/github/device');
    const pending = await browser.get('/auth/github/device');
    assert.equal(pending.status, 200);
    const userCode = pending.body.match(/<code class="user-code">([A-Z0-9-]+)<\/code>/)?.[1];
    assert.ok(userCode);
    fake.approve(userCode, account);
    return browser.get('/auth/github/device');
  }
  return { config, store, fake, logs, base, signInAs, browser: () => new Browser(base) };
}

function assertSignedOut(page) {
  assert.equal(page.status, 200);
  assert.equal((page.body.match(/Sign in with GitHub/g) ?? []).length, 1);
  assert.doesNotMatch(page.body, /Sign out|avatars\.githubusercontent|Signed in as/);
}

function csrf(page) {
  return page.body.match(/name="csrf" value="([^"]+)"/)?.[1];
}

test('a GitHub account that is not admitted sees only "not admitted" and gets no access', async t => {
  const { config, fake, logs, signInAs, browser } = await setup(t);
  const edge = browser();
  assertSignedOut(await edge.get('/'));

  const start = await edge.get('/auth/github');
  const cookie = start.headers.getSetCookie().find(header => header.startsWith(`${signIn}=`));
  assert.match(cookie, /; Path=\/; Max-Age=900; HttpOnly; Secure; SameSite=Lax$/);
  const pending = await edge.get('/auth/github/device');
  assert.match(pending.body, /href="https:\/\/github\.com\/login\/device" target="_blank" rel="noopener noreferrer"/);
  assert.match(pending.body, /<meta http-equiv="refresh" content="\d+">/);
  assert.match(pending.body, /ABCD-0001/);
  fake.approve('ABCD-0001', { id: 1001, login: 'outsider' });
  const denied = await edge.get('/auth/github/device');
  assert.equal(denied.status, 303);
  assert.equal(denied.location, '/not-admitted');
  assert.ok(!edge.cookies.has(session));
  assert.ok(!edge.cookies.has(signIn));

  const notAdmitted = await edge.get('/not-admitted');
  assert.match(notAdmitted.body, /<h1 id="title">Not admitted<\/h1>/);
  assert.doesNotMatch(notAdmitted.body, /outsider|1001|Sign out|avatar|Sign in with GitHub/);
  assertSignedOut(await edge.get('/'));
  assertSignedOut(await edge.get('/'));
  assert.match((await edge.get('/auth/github/device')).body, /Sign-in did not complete/);
  assert.equal((await query(config, 'SELECT count(*)::int AS count FROM identity_sessions')).rows[0].count, 0);
  assert.match(logs.join('\n'), /GitHub account 1001 is not admitted/);
  assert.ok(!fake.state.issued.some(token => logs.join('\n').includes(token)));
  assert.equal((await signInAs(edge, { id: 1001, login: 'outsider' })).location, '/not-admitted');
  assert.ok(!edge.cookies.has(session));
});

test('an admitted account signs in, stays signed in across refresh and tabs, and other browsers get nothing', async t => {
  const { store, signInAs, browser } = await setup(t);
  await store.admit(583231, 2);
  const edge = browser();
  const done = await signInAs(edge, { id: 583231, login: 'octocat' });
  assert.equal(done.status, 303);
  assert.equal(done.location, '/');
  const cookie = done.headers.getSetCookie().find(header => header.startsWith(`${session}=`));
  assert.match(cookie, /^__Host-archon_session=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/);
  assert.ok(!edge.cookies.has(signIn));

  for (let tab = 0; tab < 2; tab += 1) {
    const page = await edge.get('/');
    assert.equal(page.status, 200);
    assert.match(page.body, /<img src="https:\/\/avatars\.githubusercontent\.com\/u\/583231\?s=64&amp;v=4"/);
    assert.match(page.body, /<span>octocat<\/span>/);
    assert.match(page.body, /<form method="post" action="\/auth\/sign-out"><input type="hidden" name="csrf" value="[A-Za-z0-9_-]{43}"><button type="submit">Sign out<\/button>/);
    assert.doesNotMatch(page.body, /Sign in with GitHub/);
    assert.match(page.headers.get('content-security-policy'), /img-src 'self' https:\/\/avatars\.githubusercontent\.com;/);
    assert.match(page.headers.get('content-security-policy'), /script-src 'none'/);
  }
  assert.deepEqual(await store.members(), [{ githubId: 583231, login: 'octocat' }]);

  const other = browser();
  const unauthenticated = await other.get('/');
  assertSignedOut(unauthenticated);
  assert.doesNotMatch(unauthenticated.body, /octocat/);
  other.cookies.set(session, 'A'.repeat(43));
  assertSignedOut(await other.get('/'));
  assert.ok(!other.cookies.has(session), 'an unknown session cookie is cleared');
});

test('protected requests recheck admission', async t => {
  const { config, store, signInAs, browser } = await setup(t);
  await store.admit(583231, 2);
  const edge = browser();
  await signInAs(edge, { id: 583231, login: 'octocat' });
  assert.match((await edge.get('/')).body, /Sign out/);
  await query(config, 'DELETE FROM identity_members WHERE github_id = 583231');
  assertSignedOut(await edge.get('/'));
  await store.admit(583231, 2);
  assertSignedOut(await edge.get('/'));
  assert.equal((await signInAs(edge, { id: 583231, login: 'octocat' })).location, '/');
  assert.match((await edge.get('/')).body, /Sign out/);
});

test('sign-out ends only this browser and another site cannot trigger it', async t => {
  const { store, fake, signInAs, browser } = await setup(t);
  await store.admit(583231, 2);
  const first = browser();
  const second = browser();
  // Another tab of `first` started a sign-in before this browser signed in.
  await first.get('/auth/github');
  const pendingCookie = first.cookies.get(signIn);
  const pendingCode = (await first.get('/auth/github/device')).body.match(/<code class="user-code">([A-Z0-9-]+)<\/code>/)?.[1];
  assert.ok(pendingCookie && pendingCode);
  first.cookies.delete(signIn);
  await signInAs(first, { id: 583231, login: 'octocat' });
  await signInAs(second, { id: 583231, login: 'octocat' });
  const firstToken = csrf(await first.get('/'));
  const secondToken = csrf(await second.get('/'));
  assert.ok(firstToken && secondToken && firstToken !== secondToken);

  const rejected = [
    await first.post('/auth/sign-out', { csrf: firstToken }, { 'sec-fetch-site': 'cross-site' }),
    await first.post('/auth/sign-out', { csrf: firstToken }, { 'sec-fetch-site': 'same-site' }),
    await first.post('/auth/sign-out', { csrf: firstToken }, { origin: 'https://attacker.example' }),
    await first.post('/auth/sign-out', { csrf: secondToken }),
    await first.post('/auth/sign-out', {}),
    await first.request('/auth/sign-out', { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `csrf=${firstToken}` }),
    await browser().post('/auth/sign-out', { csrf: firstToken })
  ];
  for (const response of rejected) assert.equal(response.status, 403);
  assert.match((await first.get('/')).body, /Sign out/);
  const get = await first.get('/auth/sign-out');
  assert.equal(get.status, 405);
  assert.equal(get.headers.get('allow'), 'POST');

  // That earlier sign-in, approved before signing out, cannot complete afterwards.
  first.cookies.set(signIn, pendingCookie);
  fake.approve(pendingCode, { id: 583231, login: 'octocat' });

  const oldCookie = first.cookies.get(session);
  const signedOut = await first.post('/auth/sign-out', { csrf: firstToken }, { origin: new URL(first.base).origin });
  assert.equal(signedOut.status, 303);
  assert.equal(signedOut.location, '/');
  assert.ok(!first.cookies.has(session));
  assert.ok(!first.cookies.has(signIn));
  assertSignedOut(await first.get('/'));
  first.cookies.set(session, oldCookie);
  assertSignedOut(await first.get('/'));
  first.cookies.set(signIn, pendingCookie);
  assert.match((await first.get('/auth/github/device')).body, /Sign-in did not complete/);
  assert.ok(!first.cookies.has(session));
  assertSignedOut(await first.get('/'));
  assert.match((await second.get('/')).body, /Sign out/);
});

test('a signed-in browser starts no new sign-in, and sign-out stops one still saving its session', async t => {
  const { config, store, fake, signInAs, browser } = await setup(t);
  await store.admit(583231, 2);
  const octocat = { id: 583231, login: 'octocat' };
  const codeOn = page => page.body.match(/<code class="user-code">([A-Z0-9-]+)<\/code>/)?.[1];

  // Signed in, "Sign in with GitHub" only returns home: nothing is started that could outlast sign-out.
  const other = browser();
  await signInAs(other, octocat);
  const startsBefore = fake.requestsTo('/login/device/code').length;
  const again = await other.get('/auth/github');
  assert.equal(again.status, 303);
  assert.equal(again.location, '/');
  assert.equal(fake.requestsTo('/login/device/code').length, startsBefore);
  assert.ok(!other.cookies.has(signIn));
  assert.match((await other.get('/')).body, /Sign out/);

  // Two tabs start sign-in before either has the pending cookie; the second finishes first, then the
  // first tab's approved sign-in is still saving its session when the browser signs out.
  const edge = browser();
  await edge.get('/auth/github');
  const firstTab = edge.cookies.get(signIn);
  const userCode = codeOn(await edge.get('/auth/github/device'));
  assert.ok(firstTab && userCode);
  edge.cookies.delete(signIn);
  assert.equal((await signInAs(edge, octocat)).location, '/');
  edge.cookies.set(signIn, firstTab);
  fake.approve(userCode, octocat);
  const token = csrf(await edge.get('/'));
  assert.ok(token);
  const lock = new pg.Client(config);
  await lock.connect();
  let finishing, signingOut;
  try {
    await lock.query('BEGIN');
    await lock.query('LOCK TABLE identity_sessions IN ACCESS EXCLUSIVE MODE');
    const waiting = async count => {
      for (const deadline = Date.now() + 5_000; ; await new Promise(resolve => setTimeout(resolve, 5))) {
        const { rows } = await lock.query('SELECT count(*)::int AS n FROM pg_locks WHERE NOT granted AND relation = \'identity_sessions\'::regclass');
        if (rows[0].n >= count) return;
        if (Date.now() > deadline) throw new Error('timed out waiting for blocked session writes');
      }
    };
    finishing = edge.get('/auth/github/device');
    await waiting(1);
    signingOut = edge.post('/auth/sign-out', { csrf: token });
    await waiting(2);
    await lock.query('COMMIT');
  } finally {
    await lock.end(); // before the test database is dropped
  }
  const [finished, signedOut] = await Promise.all([finishing, signingOut]);
  assert.equal(signedOut.status, 303);
  assert.ok(!finished.headers.getSetCookie().some(header => header.startsWith(`${session}=`) && !/Max-Age=0\b/.test(header)));
  assert.equal((await query(config, 'SELECT count(*)::int AS n FROM identity_sessions')).rows[0].n, 1); // only the other browser's
  assertSignedOut(await edge.get('/'));
  assert.match((await other.get('/')).body, /Sign out/);
});

test('sign-out stops every sign-in the browser started in other tabs, even one whose cookie it no longer holds', async t => {
  const { config, store, fake, signInAs, browser } = await setup(t);
  await store.admit(583231, 2);
  const octocat = { id: 583231, login: 'octocat' };
  const codeOn = page => page.body.match(/<code class="user-code">([A-Z0-9-]+)<\/code>/)?.[1];
  const other = browser();
  await signInAs(other, octocat);

  // Tabs A and C started before either had the pending cookie; tab B's later sign-in then cleared it.
  const edge = browser();
  await edge.get('/');
  assert.ok(edge.cookies.has('__Host-archon_browser'));
  const tabs = [];
  for (let tab = 0; tab < 2; tab += 1) {
    await edge.get('/auth/github');
    const cookie = edge.cookies.get(signIn);
    const code = codeOn(await edge.get('/auth/github/device'));
    assert.ok(cookie && code);
    fake.approve(code, octocat);
    tabs.push(`__Host-archon_browser=${edge.cookies.get('__Host-archon_browser')}; ${signIn}=${cookie}`);
    edge.cookies.delete(signIn);
  }
  const [tabA, tabC] = tabs;
  assert.equal((await signInAs(edge, octocat)).location, '/');
  assert.ok(!edge.cookies.has(signIn));

  // Tab C finished just before sign-out; its response, carrying a new session, is still on its way.
  const inTransit = await fetch(`${edge.base}/auth/github/device`, { redirect: 'manual', headers: { cookie: tabC } });
  const late = inTransit.headers.getSetCookie().find(header => header.startsWith(`${session}=`))?.split(';')[0].split('=')[1];
  assert.ok(late);

  // Tab A is still asking GitHub who approved it when the browser signs out.
  const release = fake.hold('/user');
  const lookups = fake.requestsTo('/user').length;
  const finishing = edge.request('/auth/github/device', { headers: { cookie: tabA } });
  await waitFor(() => fake.requestsTo('/user').length > lookups);
  const signedOut = await edge.post('/auth/sign-out', { csrf: csrf(await edge.get('/')) });
  assert.equal(signedOut.status, 303);
  release();
  const finished = await finishing;
  assert.ok(!finished.headers.getSetCookie().some(header => header.startsWith(`${session}=`) && !/Max-Age=0\b/.test(header)));
  assertSignedOut(await edge.get('/'));
  edge.cookies.set(session, late);
  assertSignedOut(await edge.get('/'));
  assert.equal((await query(config, 'SELECT count(*)::int AS n FROM identity_sessions')).rows[0].n, 1); // only the other browser's
  assert.match((await other.get('/')).body, /Sign out/);
});

test('refused, failed or unavailable sign-in grants nothing and leaks no credentials', async t => {
  const { fake, logs, browser } = await setup(t);
  const edge = browser();
  await edge.get('/auth/github');
  await edge.get('/auth/github/device');
  fake.deny('ABCD-0001');
  const refused = await edge.get('/auth/github/device');
  assert.match(refused.body, /Sign-in did not complete/);
  assert.match(refused.body, /href="\/auth\/github"/);
  assert.ok(!edge.cookies.has(session));

  await edge.get('/auth/github');
  fake.state.tokenReplies.push({ access_token: 'gho_tokenUnknownToTheUserApi0000', token_type: 'bearer' });
  const failed = await edge.get('/auth/github/device');
  assert.match(failed.body, /Sign-in did not complete/);
  assert.ok(!edge.cookies.has(session));
  assert.match(logs.join('\n'), /sign-in failed: .*HTTP 401/);
  assert.doesNotMatch(logs.join('\n'), /gho_tokenUnknown|device-\d/);
  assertSignedOut(await edge.get('/'));

  fake.state.deviceReplies.push([503, { message: 'unavailable' }]);
  const unreachable = browser();
  const down = await unreachable.get('/auth/github');
  assert.equal(down.status, 503);
  assert.match(down.body, /Sign-in did not complete/);
  assert.match(down.body, /href="\/auth\/github"/);
  assert.ok(!unreachable.cookies.has(signIn));
  assert.doesNotMatch(logs.join('\n'), /unavailable/);

  const offline = new Browser(await listen(t, createWebHandler(() => null)));
  assert.equal((await offline.get('/auth/github')).status, 503);
  offline.cookies.set(session, 'A'.repeat(43));
  assertSignedOut(await offline.get('/'));
  assert.equal((await offline.post('/auth/sign-out', { csrf: 'x' })).status, 403);
});
