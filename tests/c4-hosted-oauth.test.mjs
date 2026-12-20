import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { selectHostedMode } from '../src/server/hosted-config.ts';
import { oauthAdmission, oauthCookies } from '../src/server/oauth-admission.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';

const signal = new AbortController().signal;
const alice = 51274745;
const bob = 371530974;
const device = { userCode: 'TEST-CODE', deviceCode: 'fixture-only', interval: 1000, lifetime: 60_000 };
const synthetic = 'synthetic_oauth_response';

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
  const provider = githubOAuth(async (url, init) => { calls.push([url, init]); return script.shift(); });
  assert.deepEqual(await provider.begin(signal), { ...device, interval: 5000, lifetime: 900_000 });
  assert.deepEqual(await provider.exchange(device.deviceCode, signal), { status: 'denied' });
  assert.equal((await provider.exchange(device.deviceCode, signal)).status, 'granted');
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'verified', id: bob });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'rejected' });
  assert.deepEqual(await provider.account(synthetic, signal), { status: 'unavailable' });
  assert.deepEqual(calls.map(([url]) => url), [
    'https://github.com/login/device/code', 'https://github.com/login/oauth/access_token',
    'https://github.com/login/oauth/access_token', ...Array(3).fill('https://api.github.com/user'),
  ]);
  assert.ok(calls.every(([, options]) => options.redirect === 'error'));
  assert.equal(calls[0][1].body.has('scope'), false);
  assert.ok(calls.slice(0, 3).every(([, options]) => options.headers.Authorization === undefined));
  assert.ok(calls.slice(3).every(([, options]) => options.headers.Authorization === `Bearer ${synthetic}`));
});

function harness(overrides = {}) {
  let time = 0;
  const waiting = [];
  const records = new Map(), generations = new Map();
  const observed = [];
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
      const row = records.get(secret);
      return row?.generation === generations.get(row?.accountId) ? row : undefined;
    },
    async disable(id, generation) {
      if (generations.get(id) !== generation) return false;
      generations.delete(id);
      return true;
    },
    async invalidate(secret) { records.delete(secret); },
  };
  let answer = { status: 'verified', id: alice };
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
  });
  return {
    create, observed, waiting, grants, advance: ms => { time += ms; },
    answer: value => { answer = value; }, revokeMember: () => { admitted = false; },
    tick: async ms => {
      const next = waiting.shift();
      assert.equal(next?.ms, ms);
      next.resume();
      await setImmediate();
    },
  };
}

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
  const lab = harness();
  const first = lab.create();
  const restarted = lab.create();
  try {
    await first.start('a');
    await lab.tick(1000);
    const session = first.status('a');
    first.close();
    assert.equal(session.status, 'signed_in');
    assert.equal((await restarted.authorize('a', session.session, signal)).status, 'denied');
    lab.answer({ status: 'unavailable' });
    assert.equal((await restarted.recover('a', session.recovery)).status, 'unavailable');
    assert.equal((await lab.grants.recover(session.recovery)).accountId, alice);
    lab.answer({ status: 'verified', id: alice });
    const replacement = await restarted.recover('a', session.recovery);
    assert.equal(replacement.status, 'signed_in');
    lab.advance(300_000);
    lab.answer({ status: 'rejected' });
    assert.equal((await restarted.authorize('a', replacement.session, signal)).status, 'denied');
    assert.equal(await lab.grants.recover(session.recovery), undefined);
  } finally { first.close(); restarted.close(); }
});
