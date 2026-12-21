import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { selectHostedMode } from '../src/server/hosted-config.ts';
import { listenConversation } from '../src/server/http.ts';
import { oauthAdmission, oauthCookies } from '../src/server/oauth-admission.ts';
import { decodeArtifactRead, decodePRNumber, decodeSessionHolder } from '../src/server/oauth-http.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { checkRepositoryMetadata } from '../src/server/oauth-repository-metadata.ts';
import { observePullRequest } from '../src/server/oauth-pr-observation.ts';

const signal = new AbortController().signal;
const alice = 51274745;
const bob = 371530974;
const device = { userCode: 'TEST-CODE', deviceCode: 'fixture-only', interval: 1000, lifetime: 60_000 };
const synthetic = 'synthetic_oauth_response';

test('PR observation accepts a single bounded literal positive safe integer and is absent on loopback', async () => {
  for (const number of [1, Number.MAX_SAFE_INTEGER])
    assert.equal(decodePRNumber(Buffer.from(`{ "number": ${number} }`.padEnd(64))), number);
  for (const input of ['{"number":0}', '{"number":-1}', '{"number":1.0}', '{"number":1e1}', '{"number":"1"}',
    '{"number":9007199254740992}', '{"number":1,"number":2}', '{"number":1,"url":"https://example.invalid"}',
    '{"number":1,"repository":"x/y"}', '{"number":1,"account":1}', '{"number":1,"token":"synthetic"}',
    '{"number":1}'.padEnd(65), '{"number":1}\n!', '\ufeff{"number":1}', '[]', '{}', Buffer.from([0xc3, 0x28])])
    assert.equal(decodePRNumber(Buffer.from(input)), undefined);
  const app = await listenConversation();
  try {
    assert.doesNotMatch(await (await fetch(app.origin)).text(), /Check pull request status/);
    const response = await fetch(`${app.origin}/api/sessions/${'a'.repeat(24)}/pr-observation`, {
      method: 'POST', headers: { origin: app.origin, 'Content-Type': 'application/json' }, body: '{"number":1}',
    });
    assert.equal(response.status, 404);
  } finally { await app.close(); }
});

test('PR observation performs exactly one authenticated GET and projects verified coordinates only', async () => {
  const binding = { repositoryId: 123, repository: 'fixture/repo' };
  const repo = { id: 123, full_name: 'fixture/repo' };
  const matching = { number: 42, state: 'open', merged: false, base: { repo },
    html_url: 'javascript:privateSentinel()', url: 'https://other.invalid/private', title: '<private sentinel>' };
  const valid = [
    [matching, 'Open'], [{ ...matching, state: 'closed' }, 'Closed'], [{ ...matching, state: 'closed', merged: true }, 'Merged'],
  ];
  const invalid = [
    ...[undefined, 43, '42'].map(number => ({ ...matching, number })),
    ...[undefined, 'draft', 'OPEN'].map(state => ({ ...matching, state })),
    ...[undefined, 'false', true].map(merged => ({ ...matching, merged })),
    ...[{}, { repo: { ...repo, id: 321 } }, { repo: { ...repo, id: '123' } },
      { repo: { ...repo, full_name: 'Fixture/repo' } }, { repo: { id: 123 } }].map(base => ({ ...matching, base })),
  ];
  const cases = [
    ...valid.map(([body, status]) => [() => Response.json(body), { status, url: 'https://github.com/fixture/repo/pull/42' }]),
    ...[
      ...invalid.map(body => () => Response.json(body)),
      ...[404, 429].map(status => () => new Response('<private sentinel>', { status })),
      () => Response.redirect('https://other.invalid/private'),
      () => new Response(Buffer.from([0xc3, 0x28])),
      () => new Response('{private sentinel'),
      () => new Response(new ReadableStream({ pull: controller => controller.error(new Error('interrupted')) })),
      () => { throw new Error('private sentinel'); },
    ].map(reply => [reply, { status: 'Unavailable' }]),
  ];
  for (const [reply, expected] of cases) {
    const calls = [];
    const outcome = await observePullRequest(binding, 42, synthetic, signal, async (url, init) => {
      calls.push([url, init.method, init.redirect, init.cache, init.body, new Headers(init.headers).get('authorization')]);
      return reply();
    }, async () => () => true);
    assert.deepEqual(calls, [['https://api.github.com/repos/fixture/repo/pulls/42', 'GET', 'error', 'no-store',
      undefined, `Bearer ${synthetic}`]]);
    assert.deepEqual(outcome, expected);
  }
});

const observedSha = 'a'.repeat(40);
const observationBinding = { repositoryId: 123, repository: 'fixture/repo' };
const observedPR = { number: 42, state: 'open', merged: false, base: { repo: { id: 123, full_name: 'fixture/repo' } },
  head: { sha: observedSha, repo: { full_name: 'private/fork' } } };
const openPR = { status: 'Open', url: 'https://github.com/fixture/repo/pull/42' };
const runRow = (id, status, conclusion) => ({ id, status, conclusion, head_sha: observedSha,
  name: '<private sentinel>', html_url: 'https://elsewhere.invalid/private' });

test('PR observation reads one check-runs page only for the verified head', async () => {
  const calls = [];
  const outcome = await observePullRequest(observationBinding, 42, synthetic, signal, async (url, init) => {
    calls.push(url);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(new Headers(init.headers).get('authorization'), `Bearer ${synthetic}`);
    return Response.json(calls.length === 1 ? observedPR : {
      total_count: 21,
      check_runs: Array.from({ length: 20 }, (_, i) => i < 4 ? runRow(i + 1, 'queued', null)
        : i < 14 ? runRow(i + 1, 'completed', 'success') : runRow(i + 1, 'completed', 'failure')),
    });
  }, async () => () => true);
  assert.deepEqual(calls, [
    'https://api.github.com/repos/fixture/repo/pulls/42',
    `https://api.github.com/repos/fixture/repo/commits/${observedSha}/check-runs?filter=all&per_page=20`,
  ]);
  assert.deepEqual(outcome, { ...openPR, checks: { sha: observedSha, pending: 4, completedSuccess: 10, completedOther: 6 } });
});

test('PR observation accepts a complete bounded page or omits all checks evidence', async () => {
  const row = runRow(1, 'completed', 'success');
  const page = (total_count, check_runs = [row]) => ({ total_count, check_runs });
  const encoded = JSON.stringify(page(1));
  const cases = [
    [() => Response.json(page(0, [])), [0, 0, 0]],
    [() => new Response(encoded.padEnd(65_536)), [0, 1, 0]],
    [() => Response.json(page(20, Array.from({ length: 20 }, (_, i) => ({ ...row, id: i + 1 })))), [0, 20, 0]],
    ...['requested', 'waiting', 'pending', 'queued', 'in_progress'].map(status =>
      [() => Response.json(page(1, [runRow(1, status, null)])), [1, 0, 0]]),
    ...['failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required', 'startup_failure', 'stale'].map(conclusion =>
      [() => Response.json(page(1, [runRow(1, 'completed', conclusion)])), [0, 0, 1]]),
    ...[
      ...[null, -1, 1.5, '1', 2 ** 53].map(total => page(total)),
      page(0), page(21), page(1, []), page(1, [row, { ...row, id: 2 }]), page(2, [row, row]),
      ...[{ head_sha: 'b'.repeat(40) }, { status: 'new' }, { conclusion: 'new' }, { conclusion: null },
        { status: 'queued' }, { status: 'waiting', conclusion: undefined }, { id: 0 }, { id: 2 ** 53 }].map(override =>
        page(1, [{ ...row, ...override }])),
    ].map(data => [() => Response.json(data)]),
    [() => new Response(encoded.padEnd(65_537))], [() => new Response(Buffer.from([0xc3, 0x28]))],
    [() => new Response(`${encoded}!`)], [() => Response.redirect('https://elsewhere.invalid/private')],
    [() => new Response('<private sentinel>', { status: 503 })],
    [() => new Response(new ReadableStream({ pull: controller => controller.error(new Error('interrupted')) }))],
  ];
  for (const [evidence, expected] of cases) {
    let calls = 0;
    const outcome = await observePullRequest(observationBinding, 42, synthetic, signal,
      async () => ++calls === 1 ? Response.json(observedPR) : evidence(), async () => () => true);
    assert.equal(calls, 2);
    const [pending, completedSuccess, completedOther] = expected ?? [];
    assert.deepEqual(outcome, expected ? { ...openPR, checks: { sha: observedSha, pending, completedSuccess, completedOther } } : openPR);
  }
  for (const sha of [undefined, 'A'.repeat(40), 'a'.repeat(39), `${observedSha}\n`, `/${observedSha}`]) {
    let calls = 0;
    const outcome = await observePullRequest(observationBinding, 42, synthetic, signal,
      async () => { calls++; return Response.json({ ...observedPR, head: { sha } }); },
      async () => assert.fail('invalid head must not reach the second GET guard'));
    assert.equal(calls, 1);
    assert.deepEqual(outcome, openPR);
  }
});

test('PR observation shares the deadline through both bodies, separately from client cancellation', { timeout: 11_000 }, async () => {
  async function check(cancel) {
    const controller = new AbortController();
    const entered = Promise.withResolvers();
    let calls = 0, commonSignal, cancelled = false;
    const start = performance.now();
    const outcome = observePullRequest(observationBinding, 42, synthetic, controller.signal, async (_url, init) => {
      if (++calls === 1) {
        commonSignal = init.signal;
        if (cancel) return Response.json(observedPR);
        return new Response(new ReadableStream({ async pull(stream) {
          await new Promise(resolve => setTimeout(resolve, 2000));
          stream.enqueue(Buffer.from(JSON.stringify(observedPR)));
          stream.close();
        } }));
      }
      assert.equal(init.signal, commonSignal);
      return new Response(new ReadableStream({
        start() { entered.resolve(); },
        cancel() { cancelled = true; },
      }));
    }, async () => () => true);
    await entered.promise;
    if (cancel) controller.abort();
    assert.deepEqual(await outcome, cancel ? undefined : openPR);
    assert.equal(commonSignal.aborted, true);
    assert.equal(cancelled, true);
    assert.equal(calls, 2);
    if (!cancel) assert.ok(performance.now() - start < 9700, 'the PR body must consume the checks time budget');
  }
  const keepAlive = setTimeout(() => {}, 10_000);
  try { await Promise.all([check(false), check(true)]); }
  finally { clearTimeout(keepAlive); }
});

test('PR observation caps and cancels body reads on oversize, caller abort and deadline', { timeout: 12_000 }, async () => {
  const binding = { repositoryId: 123, repository: 'fixture/repo' };
  const check = async kind => {
    const request = new AbortController();
    const started = Promise.withResolvers();
    let cancelled = false;
    const result = observePullRequest(binding, 42, synthetic, request.signal, async () =>
      new Response(new ReadableStream({
        start(controller) {
          if (kind === 'oversized') controller.enqueue(new Uint8Array(64 * 1024 + 1));
          started.resolve();
        },
        cancel() { cancelled = true; },
      })), async () => () => true);
    await started.promise;
    if (kind === 'caller') request.abort();
    assert.deepEqual(await result, { status: 'Unavailable' });
    assert.equal(cancelled, true);
  };
  const keepAlive = setTimeout(() => {}, 10_000);
  try { await Promise.all(['oversized', 'caller', 'deadline'].map(check)); }
  finally { clearTimeout(keepAlive); }
});

test('OAuth document offers a native theme control and a prepaint script separate from admission', async () => {
  const html = await readFile(new URL('../src/web/oauth.html', import.meta.url), 'utf8');
  assert.ok(html.includes('<label for="theme">Theme</label>'), 'missing hosted OAuth theme control');
  assert.match(html, /<select\b[^>]*\bid="theme"[^>]*>\s*<option value="system">System<\/option>\s*<option value="light">Light<\/option>\s*<option value="dark">Dark<\/option>/);
  assert.match(html, /<link rel="stylesheet" href="\/oauth\.css">\s*<script src="\/oauth-theme\.js"><\/script>\s*<script src="\/oauth\.js" defer><\/script>/);
});

test('localhost does not serve the OAuth shell or expand its style policy', async () => {
  const app = await listenConversation();
  try {
    const page = await fetch(app.origin);
    assert.doesNotMatch(await page.text(), /oauth-theme|oauth\.css|id="session-rail"/);
    assert.doesNotMatch(page.headers.get('content-security-policy') ?? '', /style-src/);
    for (const asset of ['oauth.css', 'oauth-theme.js']) {
      assert.equal((await fetch(`${app.origin}/${asset}`)).status, 404);
    }
  } finally { await app.close(); }
});

test('Session holder envelope is one decoded JSON pair within 128 UTF-8 bytes', () => {
  const all = '{"holder":"all"}';
  for (const [body, scope] of [[all.padEnd(128), 'all'], [String.raw`{"ho\u006cder":"m\u0065"}`, 'me']])
    assert.equal(decodeSessionHolder(Buffer.from(body)), scope);
  for (const body of [all.padEnd(129), '\ufeff' + all, '{}', '[]', '{"holder":"peer"}', '{"holder":null}',
    '{"holder":"all","actor":"me"}', '{"holder":"all","holder":"me"}',
    String.raw`{"holder":"all","ho\u006cder":"me"}`, Buffer.from([0xc3, 0x28])])
    assert.equal(decodeSessionHolder(Buffer.from(body)), undefined);
});

test('localhost exposes neither the OAuth holder filter nor its endpoint', async () => {
  const app = await listenConversation();
  try {
    assert.doesNotMatch(await (await fetch(app.origin)).text(), /Filter Sessions by holder|session-holder-filter/);
    const response = await fetch(`${app.origin}/api/oauth/sessions/query`, {
      method: 'POST', headers: { origin: app.origin, 'Content-Type': 'application/json' }, body: '{"holder":"all"}',
    });
    assert.equal(response.status, 404);
  } finally { await app.close(); }
});

test('artifact envelopes admit only bounded decoded Session selectors', () => {
  const sessionId = 'a'.repeat(24);
  const id = '9c157a06-7ccc-4133-9377-df513a535830';
  const list = JSON.stringify({ sessionId, before: null });
  assert.deepEqual(decodeArtifactRead('list', Buffer.from(list.padEnd(256))), { kind: 'list', sessionId, before: null });
  assert.deepEqual(decodeArtifactRead('detail', Buffer.from(JSON.stringify({ id, sessionId }))), { kind: 'detail', sessionId, id });
  for (const body of [list.padEnd(257), '\ufeff' + list, Buffer.from([0xc3, 0x28]), '{}', '[]',
    `{"sessionId":"${sessionId}","sess\\u0069onId":"${sessionId}"}`, `{"sessionId":"${sessionId}","before":1}`,
    JSON.stringify({ sessionId, before: id.toUpperCase() }), JSON.stringify({ sessionId, id }),
    JSON.stringify({ sessionId: `${sessionId}\n` })]) assert.equal(decodeArtifactRead('list', Buffer.from(body)), undefined);
  for (const body of [list, JSON.stringify({ sessionId, id: `${id}\n` }), JSON.stringify({ id })])
    assert.equal(decodeArtifactRead('detail', Buffer.from(body)), undefined);
});

test('localhost exposes no OAuth artifact controls or endpoints', async () => {
  const app = await listenConversation();
  try {
    assert.doesNotMatch(await (await fetch(app.origin)).text(), /List artifacts|artifact-results/);
    for (const kind of ['list', 'detail']) {
      const response = await fetch(`${app.origin}/api/oauth/artifacts/${kind}`, {
        method: 'POST', headers: { origin: app.origin, 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(response.status, 404);
    }
  } finally { await app.close(); }
});

test('repository transport has one fixed GET and projects only the four permitted labels', async () => {
  const binding = { repositoryId: 123, repository: 'fixture/repo' };
  const matching = { id: 123, full_name: 'fixture/repo', description: '<private sentinel>' };
  const visible = 'Matching metadata visible';
  const cases = [
    [() => Response.json({ ...matching, permissions: { pull: true, push: true } }),
      `${visible}; GitHub reports pull permission`],
    [() => Response.json(matching), visible],
    ...[null, [], { pull: false }, { pull: 'true', push: true }, { admin: true }].map(permissions =>
      [() => Response.json({ ...matching, permissions }), visible]),
    [() => Response.json({ ...matching, id: 456 }), 'Not verified'],
    [() => Response.json({ ...matching, full_name: 'Fixture/repo' }), 'Not verified'],
    [() => new Response('private sentinel', { status: 404 }), 'Not verified'],
    ...[0, -1, 1.5, '123', Number.MAX_SAFE_INTEGER + 1].map(id =>
      [() => Response.json({ ...matching, id }), 'Unavailable']),
    [() => Response.json({ id: 123 }), 'Unavailable'],
    [() => new Response('{private sentinel'), 'Unavailable'],
    ...[401, 403, 429, 500].map(status => [() => new Response('private sentinel', { status }), 'Unavailable']),
    [() => Response.redirect('https://invalid.example/'), 'Unavailable'],
    [() => { throw new Error('private sentinel'); }, 'Unavailable'],
  ];
  for (const [reply, expected] of cases) {
    const calls = [];
    const outcome = await checkRepositoryMetadata(binding, synthetic, signal, async (url, init) => {
      calls.push({ url, method: init.method, redirect: init.redirect, body: init.body,
        authorization: new Headers(init.headers).get('authorization') });
      return reply();
    });
    assert.deepEqual(calls, [{ url: 'https://api.github.com/repos/fixture/repo', method: 'GET', redirect: 'error',
      body: undefined, authorization: `Bearer ${synthetic}` }]);
    assert.equal(outcome, expected);
  }
});

test('repository transport cancels oversized, interrupted and deadline-stalled bodies', { timeout: 12_000 }, async () => {
  const binding = { repositoryId: 123, repository: 'fixture/repo' };
  for (const mode of ['overflow', 'abort', 'deadline']) {
    const controller = new AbortController();
    const read = Promise.withResolvers();
    let cancelled = 0;
    const outcome = checkRepositoryMetadata(binding, synthetic, controller.signal, async () =>
      new Response(new ReadableStream({
        pull(stream) {
          if (mode === 'overflow') stream.enqueue(new Uint8Array(33 * 1024));
          read.resolve();
        },
        cancel() { cancelled++; },
      })));
    await read.promise;
    if (mode === 'abort') controller.abort();
    // Keep an independent ref'ed bound so a regression cannot leave the test pending.
    const keepAlive = setTimeout(() => controller.abort(), 10_000);
    try {
      assert.equal(await outcome, 'Unavailable');
      assert.equal(cancelled, 1);
      if (mode === 'deadline') assert.equal(controller.signal.aborted, false);
    } finally { clearTimeout(keepAlive); }
  }
});

test('OAuth mode has no invalid mixed-mode fallback or ambiguous cookies', () => {
  const env = { C4_HOSTED_MODE: 'oauth', C4_OAUTH_KEY_FILE: 'private' };
  assert.equal(selectHostedMode(env, false), 'oauth');
  for (const extra of [{ C4_BROWSER_IDENTITIES_FILE: 'legacy' }, { C4_COPILOT_LOGIN_DIR: 'legacy' },
    { C4_COPILOT_AUTH_SOURCE: 'arena-existing' }, { C4_FIXTURE_CONTROL_DIR: 'fixture' },
    { C4_OAUTH_KEY_FILE: undefined }]) {
    assert.throws(() => selectHostedMode({ ...env, ...extra }, false));
  }
  assert.throws(() => selectHostedMode(env, true));
  const cookie = `__Host-c4-oauth-browser=${'a'.repeat(43)}`;
  assert.equal(oauthCookies([cookie, cookie]), undefined);
  assert.equal(oauthCookies([cookie])?.browser, 'a'.repeat(43));
});

test('provider uses fixed HTTPS destinations and only the verified account ID, refusing broader scope', async () => {
  const calls = [];
  const script = [
    Response.json({ device_code: device.deviceCode, user_code: device.userCode, interval: 5, expires_in: 900,
      verification_uri: 'https://github.com/login/device' }),
    Response.json({ access_token: synthetic, token_type: 'bearer', scope: 'public_repo' }),
    Response.json({ access_token: synthetic, token_type: 'bearer', scope: '' }),
    Response.json({ id: bob, login: 'dunalduck0' }, { headers: { 'X-OAuth-Scopes': '' } }),
    new Response(null, { status: 401 }),
    new Response(null, { status: 503 }),
  ];
  const provider = githubOAuth('C4SyntheticClient01', async (url, init) => { calls.push([url, init]); return script.shift(); });
  assert.deepEqual(await provider.begin(signal), { ...device, interval: 5000, lifetime: 900_000 });
  assert.deepEqual(await provider.exchange(device.deviceCode, signal), { status: 'denied' });
  assert.equal((await provider.exchange(device.deviceCode, signal)).status, 'granted');
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'verified', id: bob, login: 'dunalduck0' });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'rejected' });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'unavailable' });
  assert.deepEqual(calls.map(([url]) => url), [
    'https://github.com/login/device/code', 'https://github.com/login/oauth/access_token',
    'https://github.com/login/oauth/access_token', ...Array(3).fill('https://api.github.com/user'),
  ]);
  assert.ok(calls.every(([, options]) => options.redirect === 'error'));
  assert.deepEqual([...calls[0][1].body], [['client_id', 'C4SyntheticClient01']]);
  for (const [, options] of calls.slice(1, 3)) {
    assert.deepEqual([...options.body], [
      ['client_id', 'C4SyntheticClient01'], ['device_code', device.deviceCode],
      ['grant_type', 'urn:ietf:params:oauth:grant-type:device_code'],
    ]);
  }
  assert.ok(calls.slice(0, 3).every(([, options]) => options.headers.Authorization === undefined));
  assert.ok(calls.slice(3).every(([, options]) => options.headers.Authorization === `Bearer ${synthetic}`));
});

test('a different explicit client is used by both device requests without adding form fields', async () => {
  const forms = [];
  const provider = githubOAuth('Iv1.C4SyntheticClient02', async (_url, init) => {
    forms.push([...init.body]);
    return Response.json({ error: 'authorization_pending' });
  });
  assert.equal(await provider.begin(signal), undefined);
  assert.equal((await provider.exchange(device.deviceCode, signal)).status, 'pending');
  assert.deepEqual(forms, [
    [['client_id', 'Iv1.C4SyntheticClient02']],
    [['client_id', 'Iv1.C4SyntheticClient02'], ['device_code', device.deviceCode],
      ['grant_type', 'urn:ietf:params:oauth:grant-type:device_code']],
  ]);
});

test('public-repository opt-in requests and verifies only public_repo', async () => {
  const calls = [];
  const responses = [
    Response.json({ device_code: device.deviceCode, user_code: device.userCode, interval: 5, expires_in: 900,
      verification_uri: 'https://github.com/login/device' }),
    ...['', 'repo', 'public_repo, user', 'public_repo'].map(scope =>
      Response.json({ access_token: synthetic, token_type: 'bearer', scope })),
    Response.json({ id: alice, login: 'dunalduck0' }),
    ...['', 'repo', 'public_repo'].map(scope =>
      Response.json({ id: alice, login: 'dunalduck0' }, { headers: { 'X-OAuth-Scopes': scope } })),
  ];
  const provider = githubOAuth('C4SyntheticClient01', async (url, init) => {
    calls.push([url, init]);
    return responses.shift();
  }, 'public_repo');
  assert.ok(await provider.begin(signal));
  assert.deepEqual([...calls[0][1].body], [['client_id', 'C4SyntheticClient01'], ['scope', 'public_repo']]);
  for (let i = 0; i < 3; i++)
    assert.deepEqual(await provider.exchange(device.deviceCode, signal), { status: 'denied' });
  assert.equal((await provider.exchange(device.deviceCode, signal)).status, 'granted');
  assert.ok(calls.slice(1, 5).every(([, options]) => !options.body.has('scope')));
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'unavailable' });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'rejected' });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'rejected' });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'verified', id: alice, login: 'dunalduck0' });
});

function harness(overrides = {}, access, metadata) {
  let time = 0;
  const waiting = [];
  const records = new Map(), generations = new Map();
  const observed = [];
  const recoveryReads = [];
  const recover = secret => {
    const row = records.get(secret);
    return row?.generation === generations.get(row?.accountId) ? row : undefined;
  };
  const grants = {
    async commit(accountId, token) {
      const generation = `${accountId}:${records.size}`, secret = `fixture:${records.size}`;
      const expiresAt = 900_000;
      const record = { accountId, token, generation, secret, expiresAt };
      records.set(secret, record);
      generations.set(accountId, generation);
      observed.push('committed');
      return record;
    },
    async recover(secret) {
      recoveryReads.push('ordinary');
      return recover(secret);
    },
    async recoverForPR(secret, accountId, generation) {
      recoveryReads.push('pr');
      const row = recover(secret);
      if (row?.accountId === accountId && row.generation === generation && time < row.expiresAt) return row;
    },
    async disable(id, generation) {
      if (generations.get(id) !== generation) return false;
      generations.delete(id);
      return true;
    },
    async invalidate(secret) { records.delete(secret); },
  };
  let answer = { status: 'verified', id: alice, login: 'test-author' };
  let admitted = true;
  const provider = {
    async begin() { return device; },
    async exchange() { return { status: 'granted', token: synthetic }; },
    async account() { return answer; },
    ...overrides,
  };
  const create = () => oauthAdmission(provider, grants, [alice, bob], async () => admitted, {
    now: () => time,
    pause: (ms, abort) => new Promise((resolve, reject) => {
      waiting.push({ ms, resume: () => { time += ms; resolve(); } });
      abort.addEventListener('abort', () => reject(new Error('cancelled')), { once: true });
    }),
  }, access, metadata);
  return {
    create, observed, waiting, grants, recoveryReads, advance: ms => { time += ms; },
    expireAfter(secret, ms) { records.set(secret, { ...records.get(secret), expiresAt: time + ms }); },
    replaceToken(secret) { records.set(secret, { ...records.get(secret), token: 'different_fixture_token' }); },
    answer: value => { answer = value; }, revokeMember: () => { admitted = false; },
    tick: async ms => {
      const next = waiting.shift();
      assert.equal(next?.ms, ms);
      next.resume();
      await setImmediate();
    },
  };
}

test('PR admission requires the exact browser, Session membership, binding, grant and fresh numeric author', async () => {
  let binding = { repositoryId: 123, repository: 'fixture/repo' };
  let proof = { status: 'verified', id: alice };
  let member = true, held, fetchStarted;
  const calls = [];
  const lab = harness({ async account() { calls.push('proof'); return proof; } }, undefined, {
    binding: () => binding,
    async request() {
      calls.push('pr');
      fetchStarted?.resolve();
      if (held) await held.promise;
      return Response.json({ number: 42, state: 'open', merged: false,
        base: { repo: { id: 123, full_name: 'fixture/repo' } } });
    },
  });
  const admission = lab.create();
  try {
    await admission.start('author');
    await lab.tick(1000);
    const signed = admission.status('author');
    assert.equal(signed.status, 'signed_in');
    calls.length = 0;
    const check = ({ browser = 'author', session = signed.session, recovery = signed.recovery } = {}) =>
      admission.pullRequestObservation(browser, session, recovery, 42, async actor => member && actor === `github-${alice}`, signal);
    for (const bad of [{ browser: 'peer' }, { session: 'missing' }, { recovery: 'wrong' }])
      assert.equal(await check(bad), undefined);
    member = false;
    assert.equal(await check(), undefined);
    member = true;
    const original = binding;
    binding = undefined;
    assert.equal(await check(), undefined);
    binding = original;
    assert.deepEqual(calls, []);
    for (proof of [{ status: 'verified', id: bob }, { status: 'verified', id: String(alice) }, { status: 'unavailable' }])
      assert.equal(await check(), undefined);
    assert.deepEqual(calls.splice(0), ['proof', 'proof', 'proof']);
    proof = { status: 'verified', id: alice };
    lab.advance(5 * 60_000); // The explicit action gets its own fresh proof.
    const observed = await check();
    assert.deepEqual(observed.outcome, { status: 'Open', url: 'https://github.com/fixture/repo/pull/42' });
    assert.equal(observed.current(), true);
    assert.equal((await admission.authorizeSearch('author', signed.session, signed.recovery, signal)), undefined);
    assert.deepEqual(calls.splice(0), ['proof', 'pr']);
    for (const loseAuthority of [
      () => { binding = { ...original, repositoryId: 321 }; },
      () => { member = false; },
      () => lab.advance(5 * 60_000),
      () => lab.grants.disable(alice, `${alice}:0`),
    ]) {
      held = Promise.withResolvers();
      fetchStarted = Promise.withResolvers();
      const read = check();
      await fetchStarted.promise;
      await loseAuthority();
      held.resolve();
      assert.equal(await read, undefined);
      assert.deepEqual(calls.splice(0), ['proof', 'pr']);
      binding = original;
      member = true;
    }
  } finally { held?.resolve(); await admission.close(); }
});

test('PR admission withholds the entire result when exact authority changes during either GET', async () => {
  for (const boundary of ['pr', 'checks']) {
    for (const change of ['membership', 'binding', 'recovery', 'generation', 'token', 'age', 'request']) {
      const request = new AbortController();
      const calls = [];
      let member = true, binding = observationBinding;
      const entered = Promise.withResolvers(), release = Promise.withResolvers();
      const lab = harness({ async account() { calls.push('proof'); return { status: 'verified', id: alice }; } },
        undefined, { binding: () => binding, async request(url) {
          const resource = url.includes('/pulls/') ? 'pr' : 'checks';
          calls.push(resource);
          if (resource === boundary) {
            entered.resolve();
            await release.promise;
          }
          return resource === 'pr' ? Response.json(observedPR) : new Response('private failure', { status: 503 });
        } });
      const admission = lab.create();
      try {
        await admission.start('author');
        await lab.tick(1000);
        const signed = admission.status('author');
        assert.equal(signed.status, 'signed_in');
        calls.length = 0;
        const observed = admission.pullRequestObservation('author', signed.session, signed.recovery, 42,
          async () => member, request.signal);
        await entered.promise;
        switch (change) {
          case 'membership': member = false; break;
          case 'binding': binding = { ...binding, repository: 'fixture/new' }; break;
          case 'recovery': await lab.grants.invalidate(signed.recovery); break;
          case 'generation': await lab.grants.commit(alice, synthetic); break;
          case 'token': lab.replaceToken(signed.recovery); break;
          case 'age': lab.advance(5 * 60_000); break;
          case 'request': request.abort(); break;
        }
        release.resolve();
        assert.equal(await observed, undefined, `${change} at ${boundary}`);
        assert.deepEqual(calls, ['proof', 'pr', ...(boundary === 'checks' ? ['checks'] : [])]);
      } finally {
        release.resolve();
        await admission.close();
      }
    }
  }
});

test('PR admission uses only exact read-only recovery at each boundary and denies expiry before upstream', async () => {
  const calls = [];
  const lab = harness({ async account() { calls.push('proof'); return { status: 'verified', id: alice }; } },
    undefined, { binding: () => observationBinding, async request(url) {
      calls.push(url.includes('/pulls/') ? 'pr' : url.includes('/check-runs?') ? 'checks' : 'metadata');
      return Response.json(calls.at(-1) === 'pr' ? observedPR : { total_count: 0, check_runs: [] });
    } });
  const admission = lab.create();
  try {
    await admission.start('browser');
    await lab.tick(1000);
    const session = admission.status('browser');
    assert.equal(session.status, 'signed_in');
    lab.expireAfter(session.recovery, 1000);
    calls.length = 0;
    const observe = () => admission.pullRequestObservation('browser', session.session, session.recovery, 42,
      async actor => actor === `github-${alice}`, signal);
    const observed = await observe();
    assert.equal(observed.current(), true);
    assert.deepEqual(calls.splice(0), ['proof', 'pr', 'checks']);
    assert.deepEqual(lab.recoveryReads.splice(0), ['pr', 'pr', 'pr', 'pr']);
    await admission.repositoryMetadata('browser', session.session, async () => true, signal);
    assert.deepEqual(calls.splice(0), ['proof', 'metadata']);
    assert.deepEqual(lab.recoveryReads.splice(0), ['ordinary', 'ordinary', 'ordinary']);
    lab.advance(1000);
    assert.equal(observed.current(), false);
    assert.equal(await observe(), undefined);
    assert.deepEqual(calls, []);
    assert.deepEqual(lab.recoveryReads, ['pr']);
  } finally { await admission.close(); }
});

test('access proves the exact grant again and logout cancels the active attempt before returning', async () => {
  const proofs = [];
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const lab = harness({ async account(token) {
    proofs.push(token);
    return { status: 'verified', id: alice, login: 'test-author' };
  } }, { slot: { async runProbe(attempt) {
    entered.resolve(attempt);
    await release.promise;
    return { status: 'completed', retirement: 'confirmed' };
  } } });
  const gate = lab.create();
  try {
    await gate.start('a');
    await lab.tick(1000);
    const signedIn = gate.status('a');
    assert.equal(signedIn.status, 'signed_in');
    assert.equal(typeof gate.testAccess, 'function', 'admission owns the access action');
    const running = gate.testAccess('a', signedIn.session, async () => true, signal);
    const attempt = await entered.promise;
    assert.equal(proofs.length, 2);
    assert.ok(proofs.every(token => token === attempt.token));
    assert.equal(attempt.login, 'test-author');
    assert.equal(await attempt.isCurrent(signal), true);
    await gate.signOut('a', signedIn.recovery);
    assert.equal(attempt.signal.aborted, true);
    assert.equal(await attempt.isCurrent(signal), false);
    release.resolve();
    assert.equal((await running).status, 'denied');
  } finally {
    release.resolve();
    await gate.close();
  }
});

test('authorization grants a server binding only while membership and provider proof stay current', async () => {
  let afterProof = () => {};
  const f = harness({ async account() {
    afterProof();
    return { status: 'verified', id: alice, login: 'test-author' };
  } });
  const gate = f.create();
  try {
    await gate.start('a');
    await f.tick(1000);
    const signed = gate.status('a');
    assert.equal(signed.status, 'signed_in');
    const verified = await gate.authorize('a', signed.session, signal);
    assert.deepEqual(verified.binding, { accountId: alice, generation: `${alice}:0` });
    f.advance(5 * 60_000);
    assert.equal(verified.current(), false);
    afterProof = f.revokeMember;
    assert.equal((await gate.authorize('a', signed.session, signal)).status, 'denied');
  } finally {
    await gate.close();
  }
});

test('only an authorized detail exposes the opt-in action and the browser discards a late result on logout', async () => {
  const script = await readFile(new URL('../src/web/oauth.js', import.meta.url), 'utf8');
  const id = 'abcdefghijklmnopqrstuvwx';
  const detail = `/sessions/${id}`;
  async function page(pathname, authorized, claimant = 'github-2', requests = []) {
    const fields = new Map(), calls = [], events = new Map();
    const node = () => ({ hidden: true, disabled: false, value: '', children: [],
      get textContent() { return this.text ?? ''; },
      set textContent(value) { this.text = value; this.children.length = 0; },
      append(...children) { this.children.push(...children); },
      replaceChildren(...children) { this.children = children; },
      addEventListener(_name, listen) { this.click = listen; } });
    const field = id => {
      if (!fields.has(id)) {
        const element = node();
        if (id === 'memory-author') element.value = 'all';
        fields.set(id, element);
      }
      return fields.get(id);
    };
    const reply = Promise.withResolvers();
    const holder = Promise.withResolvers();
    const logout = Promise.withResolvers();
    const memoryWrite = Promise.withResolvers();
    const pendingLookup = Promise.withResolvers();
    const controlReplies = [];
    const location = { pathname, replace() {}, reload() {} };
    runInNewContext(script, {
      document: { getElementById: field, createElement: node, createDocumentFragment: node }, location,
      addEventListener(name, callback) { events.set(name, callback); },
      AbortController, TextEncoder, crypto, setTimeout, clearTimeout,
      async fetch(path, options) {
        if (path.endsWith('/pending-requests') && options.method !== 'POST')
          return typeof requests === 'function' ? requests() : Response.json({ requests });
        calls.push({ path, options });
        if (path === '/api/logout') return logout.promise;
        if (path === '/api/oauth/memory/create') return memoryWrite.promise;
        if (path.endsWith('/oauth-holder')) return holder.promise;
        if (path.endsWith('/pending-requests/reconcile')) return pendingLookup.promise;
        if (/\/pending-requests\/(?:status|stop|resume)$/.test(path)) {
          const next = Promise.withResolvers();
          controlReplies.push(next);
          return next.promise;
        }
        if (options.method === 'POST') return reply.promise;
        return authorized ? Response.json({ viewer: 'github-1',
          data: pathname === '/' ? [] : { title: 'Session', claimant, turns: [] } })
          : new Response('{}', { status: 401 });
      },
    });
    await setImmediate();
    return { button: field('copilot-access'), metadata: field('repository-metadata'),
      prForm: field('pr-observation'), prNumber: field('pr-number'), prResult: field('pr-result'),
      prLink: field('pr-link'), navigate: () => events.get('pagehide')(),
      search: field('session-search'), query: field('search-query'), results: field('search-results'),
      searchStatus: field('search-status'),
      sessionQueryOpen: field('open-session-query'), sessionQuery: field('session-query'),
      sessionQueryResults: field('session-query-results'), sessionQueryForm: field('session-query-form'),
      sessionQueryClose: field('close-session-query'), sessionQueryFilter: field('session-holder-filter'),
      openMemory: field('open-memory'), memoryPanel: field('workspace-memory'), memoryStatus: field('memory-status'),
      memoryResults: field('memory-results'), memoryCreate: field('memory-create'), memoryForm: field('memory-edit'),
      memoryTitle: field('memory-title'), memoryBody: field('memory-body'), memoryWrite,
      claim: field('claim-session'), claimPanel: field('session-claim'), holder: field('session-holder'),
      readHolder: field('read-holder'), claimStatus: field('claim-status'), holderReply: holder,
      pendingPanel: field('pending-requests'), record: field('record-pending'),
      pendingContent: field('pending-content'), pendingNotice: field('pending-notice'),
      pendingCheck: field('check-pending'), pendingLookup, pendingList: field('pending-list'),
      listArtifacts: field('list-artifacts'), artifactStatus: field('artifact-status'),
      artifactResults: field('artifact-results'), closeArtifacts: field('close-artifacts'),
      controlStatus: field('check-request-status'), controlNotice: field('request-control-notice'),
      refreshPending: field('refresh-pending'), controlReplies,
      metadataResult: field('metadata-result'), signOut: field('logout'), status: field('status'), calls, reply, logout };
  }
  for (const [path, authorized] of [['/', true], [detail, false]]) {
    const view = await page(path, authorized);
    assert.equal(view.button.hidden, true);
    await view.button.click();
    assert.equal(view.metadata.hidden, true);
    assert.equal(view.prForm.hidden, true);
    assert.equal(view.claimPanel.hidden, true);
    assert.equal(view.pendingPanel.hidden, true);
    assert.equal(view.calls.length, 1);
  }
  const view = await page(detail, true);
  assert.equal(view.prForm.hidden, false, 'authorized Session detail must expose an explicit PR check');
  assert.equal(view.calls.some(call => call.path.endsWith('/pr-observation')), false);
  const checks = { sha: observedSha, pending: 4, completedSuccess: 10, completedOther: 6, name: '<private>' };
  const displayed = await page(detail, true);
  displayed.prNumber.value = '42';
  const displaying = displayed.prForm.click({ preventDefault() {} });
  displayed.reply.resolve(Response.json({ ...openPR, checks }));
  await displaying;
  assert.equal(displayed.prResult.textContent, `Open — Partial check runs for observed head; head may have changed: ${observedSha}; Pending: 4; Completed-success: 10; Completed-other: 6.`);
  assert.equal(displayed.prLink.children[0].href, openPR.url);
  displayed.navigate();
  assert.equal(displayed.prResult.textContent, '');
  assert.deepEqual(displayed.prLink.children, []);
  const navigated = await page(detail, true);
  navigated.prNumber.value = '42';
  const late = navigated.prForm.click({ preventDefault() {} });
  navigated.navigate();
  navigated.reply.resolve(Response.json({ ...openPR, checks }));
  await late;
  assert.equal(navigated.prResult.textContent, '');
  const observation = await page(detail, true);
  observation.prNumber.value = '42';
  const observing = observation.prForm.click({ preventDefault() {} });
  await observation.prForm.click({ preventDefault() {} });
  const prCalls = observation.calls.filter(call => call.path === `/api${detail}/pr-observation`);
  assert.equal(prCalls.length, 1);
  assert.equal(prCalls[0].options.method, 'POST');
  assert.equal(prCalls[0].options.body, '{"number":42}');
  const observationLogout = observation.signOut.click();
  assert.equal(prCalls[0].options.signal.aborted, true);
  observation.reply.resolve(Response.json({ ...openPR, checks }));
  await observing;
  assert.equal(observation.prResult.textContent, '');
  observation.logout.resolve(Response.json({ ok: true }));
  await observationLogout;
  assert.equal(view.listArtifacts.hidden, false, 'authorized Session detail must expose an explicit List action');
  assert.equal(view.calls.some(call => call.path.includes('/artifacts/')), false);
  const artifacts = await page(detail, true);
  artifacts.listArtifacts.click();
  const artifactRead = artifacts.calls.at(-1);
  assert.equal(artifactRead.path, '/api/oauth/artifacts/list');
  assert.deepEqual(JSON.parse(artifactRead.options.body), { sessionId: id, before: null });
  artifacts.closeArtifacts.click();
  assert.equal(artifactRead.options.signal.aborted, true);
  artifacts.reply.resolve(Response.json({ items: [], next: null }));
  await setImmediate();
  assert.equal(artifacts.artifactStatus.textContent, '');
  assert.deepEqual(artifacts.artifactResults.children, []);
  assert.equal(view.openMemory.hidden, true);
  assert.equal(view.pendingPanel.hidden, false, 'authorized members see the pending list');
  assert.equal(view.record.disabled, true, 'nonholder cannot submit');
  const memory = await page('/', true);
  assert.equal(memory.openMemory.hidden, false);
  assert.deepEqual(memory.calls.map(call => call.path), ['/api/sessions']);
  await memory.openMemory.click();
  assert.equal(memory.memoryPanel.hidden, false);
  const memoryRead = memory.calls.at(-1);
  assert.equal(memoryRead.path, '/api/oauth/memory/list');
  assert.equal(memoryRead.options.method, 'POST');
  assert.equal(memoryRead.options.body, '{"author":"all"}');
  const leavingMemory = memory.signOut.click();
  assert.equal(memoryRead.options.signal.aborted, true);
  assert.equal(memory.memoryPanel.hidden, true);
  memory.reply.resolve(Response.json({ items: [{ id: 1, title: '<b>private</b>', body: 'private' }], next: null }));
  memory.logout.resolve(Response.json({ ok: true }));
  await leavingMemory;
  await setImmediate();
  assert.deepEqual(memory.memoryResults.children, []);
  assert.equal(memory.memoryStatus.textContent, '');
  const editor = await page('/', true);
  editor.openMemory.click();
  editor.reply.resolve(Response.json({ items: [], next: null }));
  await setImmediate();
  assert.equal(editor.memoryCreate.hidden, false);
  editor.memoryCreate.click();
  editor.memoryTitle.value = 'Synthetic note';
  editor.memoryBody.value = 'Synthetic body';
  editor.memoryForm.click({ preventDefault() {} });
  const saving = editor.calls.at(-1);
  assert.equal(saving.path, '/api/oauth/memory/create');
  const leavingEditor = editor.signOut.click();
  assert.ok(saving.options.signal.aborted);
  editor.memoryWrite.resolve(Response.json({ id: 1, revision: 1 }));
  editor.logout.resolve(Response.json({ ok: true }));
  await leavingEditor;
  await setImmediate();
  assert.equal(editor.memoryTitle.value, '');
  assert.equal(editor.memoryBody.value, '');
  assert.equal(editor.memoryStatus.textContent, '');
  assert.equal(editor.calls.filter(call => call.path === '/api/oauth/memory/create').length, 1);
  const nonholder = await page(detail, true, 'github-2', [
    { author: 'github-1', content: 'literal 🐈', status: 'pending', requestId: '01234567-abcd-4567-8abc-012345678901', version: '1' },
    { author: 'github-2', content: 'peer', status: 'stopped' },
  ]);
  assert.equal(nonholder.record.disabled, true);
  assert.ok(nonholder.pendingList.children[0]?.children.some(child => child.textContent === 'Stop'),
    'the original author can Stop after handoff');
  assert.ok(!nonholder.pendingList.children[1]?.children.some(child => child.textContent === 'Resume'),
    'peer status is read-only');
  const row = { author: 'github-1', content: 'literal 🐈', status: 'pending',
    requestId: '01234567-abcd-4567-8abc-012345678901', version: '1' };
  let visibleRows = Response.json({ requests: [row] });
  const controls = await page(detail, true, 'github-2', () => visibleRows);
  const button = () => controls.pendingList.children[0]?.children.find(child => child.click);
  const stop = button();
  const changing = stop.click();
  await stop.click();
  controls.controlReplies[0].reject(new Error('committed response lost'));
  await changing;
  assert.equal(controls.calls.length, 2);
  assert.equal(controls.calls[1].path, `/api${detail}/pending-requests/stop`);
  assert.deepEqual(JSON.parse(controls.calls[1].options.body), { requestId: row.requestId, version: '1' });
  assert.equal(stop.disabled, true);
  assert.equal(controls.controlStatus.hidden, false);
  visibleRows = Response.json({ requests: [{ ...row, status: 'stopped', version: '2' }] });
  await controls.refreshPending.click();
  assert.equal(button().textContent, 'Resume');
  assert.equal(button().disabled, true, 'shared stopped state cannot resolve the loss');
  await button().click();
  assert.equal(controls.calls.length, 2);
  const staleList = Promise.withResolvers();
  visibleRows = staleList.promise;
  const refreshing = controls.refreshPending.click();
  const failed = controls.controlStatus.click();
  controls.controlReplies[1].resolve(Response.json({}, { status: 503 }));
  await failed;
  assert.equal(controls.controlStatus.hidden, false);
  assert.equal(controls.controlNotice.textContent, 'Request status could not be verified.');
  const checked = controls.controlStatus.click();
  assert.deepEqual(JSON.parse(controls.calls[3].options.body), { requestId: row.requestId });
  visibleRows = Response.json({ requests: [{ ...row, status: 'stopped', version: '2' }] });
  controls.controlReplies[2].resolve(Response.json({ status: 'stopped', version: '2' }));
  await checked;
  await setImmediate();
  staleList.resolve(Response.json({ requests: [row] }));
  await refreshing;
  assert.equal(controls.controlStatus.hidden, true);
  assert.equal(button().textContent, 'Resume');
  assert.equal(button().disabled, false);
  const resumed = button().click();
  assert.deepEqual(JSON.parse(controls.calls[4].options.body), { requestId: row.requestId, version: '2' });
  const leavingControls = controls.signOut.click();
  controls.controlReplies[3].resolve(Response.json({ status: 'pending', version: '3' }));
  await resumed;
  assert.equal(controls.controlNotice.textContent, '');
  assert.equal(controls.pendingList.children.length, 0);
  assert.equal(controls.controlStatus.hidden, true);
  controls.logout.resolve(Response.json({ ok: true }));
  await leavingControls;
  assert.equal((await page(detail, true, 'github-1')).record.disabled, false, 'holder can submit');
  for (const outcome of [404, 409, 'logout']) {
    const draft = await page(detail, true, 'github-1');
    draft.pendingContent.value = '  literal 🐈\r\n';
    const inFlight = draft.record.click();
    await draft.record.click();
    draft.reply.reject(new Error('synthetic dropped response'));
    await inFlight;
    assert.match(draft.pendingNotice.textContent, /do not resend/);
    await draft.record.click();
    assert.equal(draft.calls.length, 2, 'one original write only');
    draft.pendingContent.value = 'not the original';
    const lookup = draft.pendingCheck.click();
    await draft.pendingCheck.click();
    const [submission, reconciliation] = draft.calls.slice(1);
    assert.equal(submission.options.body, reconciliation.options.body);
    assert.equal(JSON.parse(submission.options.body).content, '  literal 🐈\r\n');
    assert.equal(reconciliation.path, `/api${detail}/pending-requests/reconcile`);
    if (outcome === 'logout') {
      const leaving = draft.signOut.click();
      draft.pendingLookup.resolve(Response.json({ status: 'pending' }));
      draft.logout.resolve(Response.json({ ok: true }));
      await Promise.all([lookup, leaving]);
      assert.equal(draft.pendingPanel.hidden, true);
      assert.equal(draft.pendingContent.value, '');
      assert.equal(draft.pendingNotice.textContent, '');
    } else {
      draft.pendingLookup.resolve(Response.json({}, { status: outcome }));
      await lookup;
      assert.equal(draft.record.disabled, true);
      assert.match(draft.pendingNotice.textContent, /not confirmed/);
    }
  }
  assert.equal(view.claimPanel.hidden, false, 'authorized detail must expose the current holder and Claim');
  assert.equal(view.holder.textContent, 'Current holder: github-2');
  const ambiguous = await page(detail, true);
  const pending = ambiguous.claim.click();
  await ambiguous.claim.click();
  await ambiguous.readHolder.click();
  assert.equal(ambiguous.calls.length, 2, 'only one in-flight request');
  assert.equal(ambiguous.calls[1].path, `/api${detail}/oauth-claim`);
  assert.equal(ambiguous.calls[1].options.method, 'POST');
  assert.equal(ambiguous.calls[1].options.body, undefined);
  ambiguous.reply.reject(new Error('response lost'));
  await pending;
  assert.equal(ambiguous.holder.textContent, 'Current holder: unknown');
  assert.match(ambiguous.claimStatus.textContent, /Check current holder; do not resend/);
  await ambiguous.claim.click();
  assert.equal(ambiguous.calls.length, 2);
  const reading = ambiguous.readHolder.click();
  assert.equal(ambiguous.calls[2].path, `/api${detail}/oauth-holder`);
  assert.equal(ambiguous.calls[2].options.method, undefined);
  ambiguous.holderReply.resolve(Response.json({ claimant: 'github-1' }));
  await reading;
  assert.equal(ambiguous.holder.textContent, 'Current holder: github-1');
  assert.equal(ambiguous.claimStatus.textContent, '');
  assert.equal(ambiguous.claim.disabled, false);
  assert.equal(ambiguous.calls.length, 3);

  const denied = await page(detail, true);
  const checkingHolder = denied.readHolder.click();
  denied.holderReply.resolve(Response.json({ error: { code: 'claim_denied' } }, { status: 403 }));
  await checkingHolder;
  assert.equal(denied.claimPanel.hidden, true);
  assert.equal(denied.holder.textContent, '');

  for (const action of ['claim', 'readHolder']) {
    const late = await page(detail, true);
    const outstanding = late[action].click();
    const leaving = late.signOut.click();
    assert.equal(late.calls[1].options.signal.aborted, true);
    (action === 'claim' ? late.reply : late.holderReply).resolve(Response.json({ claimant: 'github-1' }));
    await outstanding;
    assert.equal(late.claimPanel.hidden, true);
    assert.equal(late.holder.textContent, '');
    late.logout.resolve(Response.json({ ok: true }));
    await leaving;
  }
  assert.equal(view.button.hidden, false);
  assert.equal(view.calls.length, 1);
  const click = view.button.click();
  await view.button.click();
  assert.equal(view.calls.length, 2);
  assert.equal(view.calls[1].path, `/api${detail}/copilot-access`);
  assert.equal(view.calls[1].options.method, 'POST');
  assert.equal(view.calls[1].options.body, undefined);
  const leave = view.signOut.click();
  assert.equal(view.calls[1].options.signal.aborted, true);
  view.reply.resolve(Response.json({ status: 'completed' }));
  await click;
  assert.equal(view.button.hidden, true);
  assert.notEqual(view.status.textContent, 'Copilot access confirmed.');
  view.logout.resolve(Response.json({ ok: true }));
  await leave;

  const metadataView = await page(detail, true);
  assert.equal(metadataView.metadata.hidden, false, 'authorized detail must expose the metadata action');
  assert.equal(metadataView.calls.length, 1);
  const checking = metadataView.metadata.click();
  await metadataView.metadata.click();
  assert.equal(metadataView.calls.length, 2);
  assert.equal(metadataView.calls[1].path, `/api${detail}/repository-metadata`);
  assert.equal(metadataView.calls[1].options.method, 'POST');
  assert.equal(metadataView.calls[1].options.body, undefined);
  const leaving = metadataView.signOut.click();
  assert.equal(metadataView.calls[1].options.signal.aborted, true);
  metadataView.reply.resolve(Response.json({ status: 'Matching metadata visible' }));
  await checking;
  assert.equal(metadataView.metadataResult.textContent, '');
  metadataView.logout.resolve(Response.json({ ok: true }));
  await leaving;

  const searchView = await page('/', true);
  assert.equal(searchView.search.hidden, false, 'authorized Session list must expose explicit search');
  assert.equal(searchView.calls.length, 1, 'opening the list must not search');
  searchView.query.value = 'literal [.*] 🐈';
  const searching = searchView.search.click({ preventDefault() {} });
  assert.equal(searchView.calls[1].path, '/api/sessions/search');
  assert.equal(searchView.calls[1].options.method, 'POST');
  assert.equal(searchView.calls[1].options.body, searchView.query.value);
  const signingOut = searchView.signOut.click();
  assert.equal(searchView.calls[1].options.signal.aborted, true);
  searchView.reply.resolve(Response.json({ results: [{ excerpt: 'late result', href: detail }] }));
  await searching;
  assert.equal(searchView.results.textContent, '');
  assert.equal(searchView.searchStatus.textContent, '');
  searchView.logout.resolve(Response.json({ ok: true }));
  await signingOut;

  const holderView = await page('/', true);
  assert.equal(view.sessionQueryOpen.hidden, true);
  assert.equal(holderView.sessionQueryOpen.hidden, false);
  holderView.sessionQueryOpen.click();
  assert.deepEqual(holderView.calls.map(call => call.path), ['/api/sessions']);
  holderView.sessionQueryFilter.value = 'all';
  const applying = holderView.sessionQueryForm.click({ preventDefault() {} });
  assert.deepEqual(holderView.calls.map(call => call.path), ['/api/sessions', '/api/oauth/sessions/query']);
  assert.equal(holderView.calls[1].options.body, '{"holder":"all"}');
  holderView.sessionQueryFilter.value = 'me';
  holderView.sessionQueryFilter.click();
  holderView.reply.resolve(Response.json({ results: [{ title: 'obsolete', href: detail }] }));
  await applying;
  assert.equal(holderView.calls[1].options.signal.aborted, true);
  assert.deepEqual(holderView.sessionQueryResults.children, []);
  holderView.sessionQueryClose.click();
  assert.equal(holderView.sessionQuery.hidden, true);
  assert.equal(holderView.sessionQueryFilter.value, 'all');
});

test('OAuth code copy follows the visible code and never lets stale results replace the current notice', async () => {
  const [script, html] = await Promise.all(['js', 'html'].map(ext =>
    readFile(new URL(`../src/web/oauth.${ext}`, import.meta.url), 'utf8')));
  const demo = ['ABCD-EFGH', 'IJKL-MNOP'];
  const setup = async writeText => {
    const fields = new Map(), timers = new Map();
    const field = id => {
      if (!fields.has(id)) fields.set(id, { hidden: true, disabled: false, textContent: '',
        addEventListener(_name, listen) { this.click = listen; } });
      return fields.get(id);
    };
    let response = { status: 'pending', code: demo[0] };
    let nextTimer = 0;
    runInNewContext(script, {
      document: { getElementById: field }, location: { pathname: '/', replace() {} }, addEventListener() {},
      navigator: writeText ? { clipboard: { writeText } } : {}, AbortController,
      setTimeout(run) { timers.set(++nextTimer, run); return nextTimer; },
      clearTimeout(id) { timers.delete(id); },
      async fetch(path) {
        if (path === '/api/sessions') return new Response('{}', { status: 401 });
        return Response.json(response);
      },
    });
    await setImmediate();
    return { field, async start() { field('start').click(); await setImmediate(); },
      async poll(next = response) {
        response = next;
        const [id, run] = timers.entries().next().value;
        timers.delete(id);
        run();
        await setImmediate();
      } };
  };
  const writes = [];
  const page = await setup(code => {
    const result = Promise.withResolvers();
    writes.push({ code, ...result });
    return result.promise;
  });
  await page.start();
  assert.deepEqual(writes.map(item => item.code), [demo[0]], 'auto-copy must happen on first display');
  assert.match(html, /<button id="copy-code" type="button">Copy code<\/button>/);
  await page.poll();
  assert.equal(writes.length, 1, 'polling must not copy again');
  page.field('copy-code').click();
  assert.deepEqual(writes.map(item => item.code), [demo[0], demo[0]]);
  writes[1].resolve();
  await setImmediate();
  assert.match(page.field('copy-status').textContent, /copied/i);
  writes[0].reject(new Error('clipboard denied'));
  await setImmediate();
  assert.match(page.field('copy-status').textContent, /copied/i);
  await page.poll({ status: 'pending', code: demo[1] });
  assert.deepEqual(writes.map(item => item.code), [demo[0], demo[0], demo[1]]);
  await page.field('cancel').click();
  writes[2].resolve();
  await setImmediate();
  page.field('copy-code').click();
  assert.equal(writes.length, 3);
  assert.equal(page.field('copy-status').textContent, '');
  assert.equal(page.field('code').textContent, '');
  const allowed = await setup(async () => {});
  await allowed.start();
  assert.equal(allowed.field('copy-status').textContent, 'Code copied.');
  for (const clipboard of [undefined, async () => { throw new Error('clipboard denied'); }]) {
    const denied = await setup(clipboard);
    await denied.start();
    assert.match(denied.field('copy-status').textContent, /manually/i);
    assert.equal(denied.field('code').textContent, demo[0]);
    await denied.poll({ status: 'expired' });
    assert.equal(denied.field('code').textContent, '');
    assert.equal(denied.field('copy-status').textContent, '');
  }
});

test('status does not poll; provider cadence, slowdown and backoff precede atomic admission', async () => {
  const sequence = [{ status: 'pending' }, { status: 'slow' }, { status: 'unavailable', delay: 15000 },
    { status: 'granted', token: synthetic }];
  const lab = harness({ async exchange() { return sequence.shift(); } });
  const gate = lab.create();
  try {
    assert.deepEqual(await gate.start('a'), { status: 'pending', code: 'TEST-CODE', url: 'https://github.com/login/device' });
    assert.equal(gate.status('b').status, 'idle');
    assert.equal(gate.status('a').status, 'pending');
    assert.equal(sequence.length, 4);
    await lab.tick(1000);
    await lab.tick(1000);
    await lab.tick(6000);
    await lab.tick(15000);
    assert.deepEqual(lab.observed, ['committed']);
    const result = gate.status('a');
    assert.equal(result.status, 'signed_in');
    assert.equal((await gate.authorize('b', result.session, signal)).status, 'denied');
    assert.equal((await gate.authorize('a', result.session, signal)).actor, `github-${alice}`);
    lab.revokeMember();
    assert.equal((await gate.authorize('a', result.session, signal)).status, 'denied');
  } finally { gate.close(); }
});

test('global attempt bound and cancelled late exchange cannot write a grant', async () => {
  const reply = Promise.withResolvers();
  const lab = harness({ exchange: () => reply.promise });
  const gate = lab.create();
  try {
    for (let index = 0; index < 16; index++) assert.equal((await gate.start(`browser:${index}`)).status, 'pending');
    assert.equal((await gate.start('extra')).status, 'limited');
    await lab.tick(1000);
    await gate.signOut('browser:0');
    reply.resolve({ status: 'granted', token: synthetic });
    await setImmediate();
    assert.equal(gate.status('browser:0').status, 'idle');
    assert.deepEqual(lab.observed, []);
  } finally { gate.close(); }
});

test('a late token and an unlisted verified ID never gain authority', async () => {
  const exchange = Promise.withResolvers();
  const timed = harness({ exchange: () => exchange.promise });
  const listed = timed.create();
  const unlisted = harness();
  const denied = unlisted.create();
  try {
    await listed.start('a');
    await timed.tick(1000);
    timed.advance(60_000);
    exchange.resolve({ status: 'granted', token: synthetic });
    await setImmediate();
    assert.notEqual(listed.status('a').status, 'signed_in');
    assert.deepEqual(timed.observed, []);

    unlisted.answer({ status: 'verified', id: 700 });
    await denied.start('b');
    await unlisted.tick(1000);
    assert.equal(denied.status('b').status, 'denied');
    assert.deepEqual(unlisted.observed, []);
  } finally { listed.close(); denied.close(); }
});

test('cancellation during storage commit leaves no usable late grant', async () => {
  const lab = harness();
  const allowCommit = Promise.withResolvers();
  const commit = lab.grants.commit;
  lab.grants.commit = async (...args) => {
    await allowCommit.promise;
    return commit(...args);
  };
  const gate = lab.create();
  try {
    await gate.start('a');
    await lab.tick(1000);
    await gate.signOut('a');
    allowCommit.resolve();
    await setImmediate();
    assert.deepEqual(lab.observed, ['committed']);
    assert.equal(await lab.grants.recover('fixture:0'), undefined);
    assert.equal(gate.status('a').status, 'idle');
  } finally { gate.close(); }
});

test('restart needs explicit browser recovery and outages do not revoke the grant', async () => {
  const stages = [];
  const lab = harness({}, { observeRecovery: stage => stages.push(stage) });
  const first = lab.create();
  const restarted = lab.create();
  try {
    await first.start('a');
    await lab.tick(1000);
    const session = first.status('a');
    first.close();
    assert.equal(session.status, 'signed_in');
    assert.equal((await restarted.authorize('a', session.session, signal)).status, 'denied');
    assert.equal((await restarted.recover('a', undefined)).status, 'denied');
    assert.equal((await restarted.recover('a', 'unknown')).status, 'denied');
    lab.answer({ status: 'unavailable' });
    assert.equal((await restarted.recover('a', session.recovery)).status, 'unavailable');
    assert.equal((await lab.grants.recover(session.recovery)).accountId, alice);
    lab.answer({ status: 'verified', id: alice });
    const replacement = await restarted.recover('a', session.recovery);
    assert.equal(replacement.status, 'signed_in');
    assert.deepEqual(stages, ['missing-recovery-cookie', 'recovery-record-unavailable', 'provider-unavailable', 'session-issued']);
    lab.advance(300_000);
    lab.answer({ status: 'rejected' });
    assert.equal((await restarted.authorize('a', replacement.session, signal)).status, 'denied');
    assert.equal(await lab.grants.recover(session.recovery), undefined);
  } finally { first.close(); restarted.close(); }
});
