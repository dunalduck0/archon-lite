import assert from 'node:assert/strict';
import test from 'node:test';
import * as content from '../src/sessions/content.js';
import { runCheck } from '../src/sessions/container.js';
import { readFileSync } from 'node:fs';
import { sessions, utc, marks } from '../src/web/home.js';
import { view } from '../src/web/render.js';
import * as store from '../src/store/index.js';

test('overlaps are covered in full and matching redactions do not authorize retry', () => {
  const { check, fingerprint } = content.contentPolicy({
    C2_FINGERPRINT_KEY: 'c'.repeat(64), C2_LITERALS: '["peach","achpit","anana"]'
  });
  assert.equal(check('before peachpit ananana after'), 'before [redacted] [redacted] after');
  const intent = value => ({ author: 'live', text: check(value), fingerprint: fingerprint(value) });
  const prior = intent('token=melon');
  assert.equal(prior.text, intent('token=plum').text);
  assert.equal(store.retry(prior, intent('token=melon')).text, prior.text);
  assert.throws(() => store.retry(prior, intent('token=plum')), /Conflict/);
});

test('acceptance lookup never turns unavailable or changed author into absence', () => {
  const row = { author: 'live', sessionId: 's', requestId: 'r', text: 'private' };
  assert.deepEqual(store.acceptance(row, 'live'), { sessionId: 's', requestId: 'r' });
  assert.equal(store.acceptance(null, 'live'), null);
  assert.throws(() => store.acceptance(undefined, 'live'), /Unavailable/);
  assert.throws(() => store.acceptance(row, 'other'), /Not author/);
  const prior = { ...row, requested_session: null, fingerprint: 'original' };
  const intent = { author: 'live', sessionId: null, fingerprint: 'original' };
  assert.deepEqual(store.retry(prior, intent), row);
  for (const change of [{ author: 'other' }, { sessionId: 's' }, { fingerprint: 'changed' }]) {
    assert.throws(() => store.retry(prior, { ...intent, ...change }), /Conflict/);
  }
});

test('controls require the same author and attempt; only finished pairs enter context', () => {
  const row = { author: 'live', version: 3, text: 'question', reply: 'answer', questions: [] };
  assert.doesNotThrow(() => store.authorizeControl(row, 'live', 3));
  assert.throws(() => store.authorizeControl(row, 'other', 3), /Not author/);
  assert.throws(() => store.authorizeControl(row, 'live', 1), /Conflict/);
  const states = ['queued', 'running', 'waiting', 'stopped', 'blocked', 'failed', 'finished'];
  assert.deepEqual(store.successes(states.map(status => ({ ...row, status }))),
    [{ text: 'question', reply: 'answer' }]);
});

test('protected artifact keeps sidebar navigation outside inert content', () => {
  const page = view('report.html', '/sessions/s-1/files/report.html',
    { text: '<script>bad()</script>', extension: 'html' }, '101');
  assert.match(page, /<aside>[\s\S]*href="\/"[\s\S]*href="\/#s-1"[\s\S]*<\/aside>[\s\S]*<main>/);
  assert.match(page, /<script src="\/theme.js"><\/script>[\s\S]*<link rel="stylesheet"/);
  assert.match(page, /<iframe [^>]*sandbox="allow-popups allow-popups-to-escape-sandbox"/);
  assert.doesNotMatch(page, /bad\(\)<\/script>/);
});

test('Sessions orders use instants; Me combines creator and submitter, never holder', () => {
  const rows = [
    { title: 'Beta', creator: '1', holder: '2', participants: ['1'],
      created: '2026-01-01T02:00Z', activity: '2026-01-01T11:00+03:00' },
    { title: 'Alpha', creator: '2', holder: '1', participants: ['2', '1'],
      created: '2026-01-01T00:00Z', activity: '2026-01-01T10:00Z' },
    { title: 'Gamma', creator: '1', holder: '1', participants: ['1', '2'],
      created: '2026-01-01T01:00Z', activity: '2026-01-01T09:00Z' }
  ];
  const titles = (...options) => sessions(rows, '2', ...options).map(row => row.title);
  for (const [field, ascending] of Object.entries({
    activity: ['Beta','Gamma','Alpha'], created: ['Alpha','Gamma','Beta'], title: ['Alpha','Beta','Gamma']
  })) {
    assert.deepEqual(titles(field + '-asc'), ascending);
    assert.deepEqual(titles(field + '-desc'), ascending.toReversed());
  }
  assert.deepEqual(titles(), ['Alpha','Gamma','Beta']);
  assert.deepEqual(titles(undefined, '', 'me'), ['Alpha','Gamma']);
  assert.deepEqual(titles(undefined, '1', 'me'), ['Gamma']);
  assert.deepEqual(titles(undefined, 'me', 'me'), ['Alpha']);
  assert.deepEqual(titles(undefined, 'me', '1'), ['Alpha']);
  assert.deepEqual(titles(undefined, '1', '3'), []);
});

test('UTC display normalizes offsets once, including date changes', () => {
  for (const time of ['2026-01-02T01:00:00.123+02:00','2026-01-01T23:00:00.123Z','2026-01-01T18:00:00.123-05:00'])
    assert.equal(utc(time), '2026-01-01 23:00:00.123 UTC');
});

test('PR marks pair state text with failure, success and progress colours', () => {
  const css = readFileSync(new URL('../src/web/style.css', import.meta.url), 'utf8');
  assert.deepEqual(marks({ status: 'running', prs: ['failed', 'merged'] }), [
    { text: 'running', className: 'mark running' },
    { text: 'PR · failed', className: 'mark failed' },
    { text: 'PR · merged', className: 'mark merged' }
  ]);
  assert.match(css, /\.mark\.failed[^{]*\{\s*background: #902b34;/);
  assert.match(css, /\.mark\.merged[^{]*\{\s*background: #146345;/);
  assert.match(css, /\.mark\.running[^{]*\{\s*background: #804800;/);
});

const policy = content.contentPolicy({ C2_FINGERPRINT_KEY: '4'.repeat(64) });
test('delivery feedback is bounded checked data and every merge prerequisite is mandatory', async () => {
  assert.equal(typeof content.feedback, 'function');
  const head = 'a'.repeat(64);
  const event = { head, ci: 'passed', review: 'approved', threads: [], draft: false, rules: true, open: true };
  const checked = value => content.feedback(policy.check, value);
  assert.equal(content.eligible(checked(event), head), true);
  for (const change of [{ head: 'b'.repeat(64) }, { ci: 'pending' }, { review: 'pending' },
    { threads: [{ kind: 'unresolved', text: 'fix' }] }, { draft: true }, { rules: false }, { open: false }]) {
    assert.equal(content.eligible(checked({ ...event, ...change }), head), false);
  }
  const question = text => checked({ ...event, threads: [{ kind: 'question', text }] });
  assert.equal(question('password=secret').threads[0].text, 'password=[redacted]');
  for (const text of ['\0', null, 'x'.repeat(4097), '']) assert.throws(() => question(text));
  for (const change of [{ ci: 'yes' }, { rules: 1 }, { command: 'merge' }, { head: 'unknown' }])
    assert.throws(() => checked({ ...event, ...change }));
});

  test('device flow reaches admitted identity without leaking tokens or retrying a refused endpoint', async () => {
    const identity = await import('../src/identity/index.js');
    const { deviceDouble } = await import('./device.js');
    assert.equal(typeof identity.githubSignIn, 'function');
    assert.equal(identity.verificationUrl, 'https://github.com/login/device');
    assert.equal(identity.scratchRepositories.dunalduck2, 'dunalduck2/archon-lite-arena-bob');
    assert.notEqual(identity.scratchRepositories.dunalduck0, 'meiyang_microsoft/archon-lite-arena-bob');
    const issuedAt = Date.parse('2026-01-01T00:00:00Z');
    const eight = identity.grantExpiry(issuedAt);
    assert.equal(Date.parse(eight) - issuedAt, 8 * 60 * 60 * 1000);
    assert.equal(Date.parse(identity.grantExpiry(issuedAt, 60)) - issuedAt, 60000);
    assert.equal(Date.parse(identity.grantExpiry(issuedAt, 999999)) - issuedAt, 8 * 60 * 60 * 1000);
    const alice = { login: 'dunalduck0', expiresAt: eight, revoked: false };
    assert.equal(identity.grantFailure(alice, 'copilot', null, issuedAt), null);
    assert.equal(identity.grantFailure(alice, 'copilot', null, Date.parse(eight)), null);
    assert.equal(identity.needsFreshSignIn(401), true);
    assert.equal(identity.needsFreshSignIn(403), false);
    assert.equal(identity.sessionMaxAge, 86400);
    assert.equal(identity.grantFailure(null, 'copilot', null, issuedAt), 'Copilot denied');
    assert.equal(identity.grantFailure({ ...alice, revoked: true }, 'repository', identity.scratchRepositories.dunalduck0, issuedAt), 'Repository denied');
    assert.equal(identity.grantFailure(alice, 'repository', identity.scratchRepositories.dunalduck2, issuedAt), 'Repository denied');
    assert.equal(identity.grantFailure(alice, 'repository', 'meiyang_microsoft/archon-lite-arena-bob', issuedAt), 'Repository denied');
    assert.equal(identity.grantFailure(alice, 'repository', identity.scratchRepositories.dunalduck0, issuedAt), null);
    assert.equal(identity.decideAdmission({ login: 'stranger', id: '9', members: [], denials: [], bindings: [], count: 0 }).admit, false);
    assert.equal(identity.decideAdmission({ login: 'dunalduck2', id: '8', members: [], denials: [], bindings: [], count: 0 }).admit, true);
    assert.equal(identity.decideAdmission({ login: 'dunalduck0', id: '7', members: [], denials: [], bindings: [], count: 0 }).owner, true);
    assert.equal(identity.decideAdmission({ login: 'dunalduck0', id: '7', members: [], denials: [], bindings: [], count: 10 }).admit, false);
    assert.equal(identity.decideAdmission({ login: 'other', id: '6', members: ['6'], denials: [], bindings: [], count: 10 }).admit, true);
    assert.equal(identity.decideAdmission({ login: 'dunalduck0', id: '7', members: [], denials: ['7'], bindings: [], count: 0 }).admit, false);
    let retired = false;
    await assert.rejects(() => identity.revokeThenRetire(async () => { throw Error('disk'); }, async () => { retired = true; }));
    assert.equal(retired, false);
    assert.deepEqual(await identity.revokeThenRetire(async () => {}, async () => ({ id: '5250', action: 'revoke' })),
      { id: '5250', action: 'revoke' });
    const seen = [];
    await assert.rejects(() => identity.issueDeviceCode(async url => {
      seen.push(new URL(url).host);
      if (String(url).includes('github.com')) throw Error('external retry');
      throw Error('connect ECONNREFUSED');
    }, 'http://127.0.0.1:9'), /Provider unavailable/);
    assert.deepEqual(seen, ['127.0.0.1:9']);
    const accessToken = 'gho_deviceflowsecret';
    let tokenCalls = 0;
    const doubled = deviceDouble(({ method, url, body }) => {
      assert.equal(body.includes('client_secret'), false);
      assert.equal(body.includes('refresh_token'), false);
      if (method === 'POST' && url === '/login/device/code') {
        assert.match(body, /client_id=Ov23lir7EqEd0valI9UY/);
        assert.match(body, /scope=read%3Auser\+repo|scope=read:user\+repo|scope=read:user%20repo/);
        return { body: JSON.stringify({ device_code: 'dc-1', user_code: 'ABCD-1234', expires_in: 900, interval: 5, access_token: accessToken }) };
      }
      if (method === 'POST' && url === '/login/oauth/access_token') {
        tokenCalls++;
        assert.match(body, /grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code|grant_type=urn:ietf:params:oauth:grant-type:device_code/);
        if (tokenCalls === 1) return { type: 'application/json', body: JSON.stringify({ error: 'authorization_pending' }) };
        if (tokenCalls === 2) return { type: 'application/x-www-form-urlencoded', body: 'error=slow_down' };
        return { type: 'application/x-www-form-urlencoded', body: `access_token=${accessToken}&token_type=bearer&scope=read%3Auser+repo` };
      }
      if (method === 'GET' && url === '/user') return { body: JSON.stringify({ login: 'dunalduck2', id: 5150 }) };
      return { status: 404, body: 'access_token=hidden' };
    });
    const baseUrl = await doubled.listen();
    const grants = new Map();
    const sessions = new Set();
    const store = {
      async admitGithub(input) {
        assert.equal(JSON.stringify(input).includes(accessToken), true);
        const decision = identity.decideAdmission({
          login: input.login, id: input.id, members: [...grants.keys()], denials: [],
          bindings: [...grants.values()].map(grant => ({ login: grant.login, id: grant.author })), count: grants.size
        });
        if (!decision.admit) return null;
        grants.set(input.id, { author: input.id, login: input.login, version: input.sessionDigest, expiresAt: input.expiresAt });
        sessions.add(input.sessionDigest);
        return { author: input.id };
      }
    };
    let time = 1_000_000;
    const flow = identity.githubSignIn(store, { baseUrl, now: () => time });
    const started = await flow.begin();
    assert.equal(started.userCode, 'ABCD-1234');
    assert.equal(started.verificationUri, 'https://github.com/login/device');
    assert.equal(JSON.stringify(started).includes(accessToken), false);
    assert.equal(JSON.stringify(started).includes('dc-1'), false);
    const early = await flow.poll(started.flowId);
    assert.equal(early.status, 'pending');
    assert.equal(tokenCalls, 0);
    assert.equal(Object.hasOwn(early, 'userCode'), false);
    time += 5000;
    assert.equal((await flow.poll(started.flowId)).status, 'pending');
    assert.equal(tokenCalls, 1);
    time += 5000;
    const slowed = await flow.poll(started.flowId);
    assert.equal(slowed.interval, 10);
    time += 5000;
    assert.equal(tokenCalls, 2);
    await flow.poll(started.flowId);
    time += 5000;
    const granted = await flow.poll(started.flowId);
    assert.equal(granted.status, 'granted');
    assert.equal(granted.author, '5150');
    assert.equal(JSON.stringify(identity.publicDeviceStatus(granted)).includes(accessToken), false);
    assert.equal(JSON.stringify(identity.publicDeviceStatus(granted)).includes(granted.sessionToken), false);
    assert.equal(grants.size, 1);
    const callsAfter = tokenCalls;
    assert.equal((await flow.poll(started.flowId)).status, 'expired');
    assert.equal(tokenCalls, callsAfter);
    await doubled.close();
    const stopped = deviceDouble(() => ({ status: 500, body: `access_token=${accessToken}` }));
    const stoppedUrl = await stopped.listen();
    const failing = identity.githubSignIn({ async admitGithub() { throw Error('should not admit'); } }, { baseUrl: stoppedUrl, now: () => 0 });
    const issued = await failing.begin().catch(error => error);
    assert.equal(issued instanceof Error, true);
    assert.equal(String(issued).includes(accessToken), false);
    await stopped.close();
    const denied = deviceDouble(({ url }) => url.endsWith('/user')
      ? { body: JSON.stringify({ login: 'stranger', id: 9 }) }
      : url.endsWith('/access_token')
        ? { body: JSON.stringify({ access_token: accessToken }) }
        : { body: JSON.stringify({ device_code: 'dc-2', user_code: 'WXYZ-9999', expires_in: 30, interval: 1 }) });
    const deniedUrl = await denied.listen();
    let now = 10_000;
    const outsider = identity.githubSignIn(store, { baseUrl: deniedUrl, now: () => now });
    const second = await outsider.begin();
    now += 1000;
    const refusal = await outsider.poll(second.flowId);
    assert.equal(refusal.status, 'denied');
    assert.equal(refusal.sessionToken, undefined);
    assert.equal(grants.has('9'), false);
    await denied.close();
    for (const error of ['expired_token', 'access_denied']) {
      const terminal = deviceDouble(({ url }) => url.endsWith('/access_token')
        ? { body: JSON.stringify({ error, access_token: accessToken }) }
        : { body: JSON.stringify({ device_code: 'dc-3', user_code: 'QQQQ-1111', expires_in: 30, interval: 1 }) });
      const terminalUrl = await terminal.listen();
      let clock = 50_000;
      let admitted = false;
      const attempt = identity.githubSignIn({
        async admitGithub() { admitted = true; return { author: '1' }; }
      }, { baseUrl: terminalUrl, now: () => clock });
      const begun = await attempt.begin();
      clock += 1000;
      const outcome = await attempt.poll(begun.flowId);
      assert.equal(outcome.status, error === 'access_denied' ? 'denied' : 'expired');
      assert.equal(admitted, false);
      assert.equal(JSON.stringify(outcome).includes(accessToken), false);
      clock += 1000;
      assert.equal((await attempt.poll(begun.flowId)).status, 'expired');
      await terminal.close();
    }
  });

  test('product sign-in does not use fixture accounts or a live fake', async () => {
    const { readFileSync } = await import('node:fs');
    const identity = readFileSync(new URL('../src/identity/index.js', import.meta.url), 'utf8');
    const start = readFileSync(new URL('../src/web/start.js', import.meta.url), 'utf8');
    const page = readFileSync(new URL('../src/web/app.js', import.meta.url), 'utf8');
    const web = readFileSync(new URL('../src/web/index.js', import.meta.url), 'utf8');
    const access = readFileSync(new URL('../src/store/access.js', import.meta.url), 'utf8');
    assert.match(web, /Max-Age=\$\{sessionMaxAge\}/);
    assert.match(access, /if \(!policy\?\.github\) await db\.query\('DELETE FROM browsers'\)/);
    assert.equal(identity.includes('client_secret'), false);
    assert.equal(identity.includes('refresh_token'), false);
    assert.equal(identity.includes('useLoggedInUser'), false);
    assert.equal(identity.includes('COPILOT_GH_ACCOUNT'), false);
    assert.match(start, /standin \? shared\(\) : githubProduct\(\)/);
    assert.equal(page.includes('github.com/login/oauth'), false);
    assert.equal(page.includes('api.github.com'), false);
    const previous = process.env.C2_FINGERPRINT_KEY;
    process.env.C2_FINGERPRINT_KEY = 'ab'.repeat(32);
    process.env.C2_DEVICE_BASE = 'http://127.0.0.1:9';
    const { githubProduct } = await import('../src/sessions/index.js');
    const config = githubProduct();
    assert.equal(config.identity, undefined);
    assert.equal(config.github.baseUrl, undefined);
    assert.deepEqual(config.github.allow, ['dunalduck0', 'dunalduck2']);
    if (previous === undefined) delete process.env.C2_FINGERPRINT_KEY;
    else process.env.C2_FINGERPRINT_KEY = previous;
    delete process.env.C2_DEVICE_BASE;
  });
test('repository input rejected before storage', () => {
  assert.equal(content.validRepository('sample', policy.check), true);
  for (const repositoryId of [null, {}, '', '../bad', 'ghp_hidden']) {
    assert.equal(content.validRepository(repositoryId, policy.check), false);
  }
});
test('confined checked edit policy and fixed commands', async () => {
  const edit = args => content.parseCall(policy, 'one', 'workspace.edit', args);
  assert.equal(edit({ path: 'value.txt', text: 'password=private' }).args.text, 'password=[redacted]');
  for (const path of ['../escape', '/etc/passwd', 'a\\b', '.', 'ghp_hidden']) {
    assert.throws(() => edit({ path, text: 'x' }));
  }
  assert.throws(() => edit({ path: 'value.txt', text: 'x'.repeat(4096) }));
  assert.throws(() => edit({ path: 'value.txt', text: 'x', command: 'build' }));
  await assert.rejects(runCheck('c2-ab', 'override'), /Invalid/);
});
