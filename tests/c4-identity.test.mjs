import assert from 'node:assert/strict';
import test from 'node:test';
import * as identity from '../src/server/identity-gate.ts';
import * as config from '../src/server/hosted-config.ts';
import { scriptedProvider } from './c4-identity-provider.ts';

test('fixture callbacks are browser-bound, consumed before exchange and fenced by logout', async () => {
  const delayed = Promise.withResolvers();
  let calls = 0;
  const gate = identity.provisionFixtureIdentity({
    authorize: () => 'a'.repeat(43),
    exchange: () => { calls++; return delayed.promise; },
  });
  const start = gate.begin([]);
  const cookies = [`__Host-c4-flow=${start.correlation}`];
  assert.equal(Buffer.from(start.state, 'base64url').length, 32);
  assert.equal(Buffer.from(start.correlation, 'base64url').length, 32);
  assert.notEqual(start.state, start.correlation);
  const finish = (headers = cookies) => gate.finish(headers, start.state, start.code,
    new AbortController().signal, async () => true);
  assert.equal(await finish([]), undefined);
  const pending = finish();
  assert.equal(await finish(), undefined);
  assert.equal(calls, 1);
  gate.signOut(cookies);
  delayed.resolve('fixture-alice');
  assert.equal(await pending, undefined);
});

  test('hosted mode selection has no default or cross-mode fallback', () => {
    const select = (values, injected = false) => config.selectHostedMode(values, injected);
    assert.equal(select({ C4_HOSTED_MODE: 'arena', C4_BROWSER_IDENTITIES_FILE: '/private' }), 'arena');
    assert.equal(select({ C4_HOSTED_MODE: 'fixture' }, true), 'fixture');
    for (const [values, injected] of [
      [{}, false], [{ C4_HOSTED_MODE: 'unknown' }, false], [{ C4_HOSTED_MODE: 'arena' }, false],
      [{ C4_HOSTED_MODE: 'fixture' }, false], [{ C4_HOSTED_MODE: 'arena', C4_BROWSER_IDENTITIES_FILE: '/private' }, true],
      [{ C4_HOSTED_MODE: 'fixture', C4_BROWSER_IDENTITIES_FILE: '' }, true],
      [{ C4_HOSTED_MODE: 'fixture', C4_COPILOT_AUTH_SOURCE: 'arena-existing' }, true],
      [{ C4_HOSTED_MODE: 'fixture', C4_COPILOT_LOGIN_DIR: '' }, true],
    ]) assert.throws(() => select(values, injected), /selection/i);
  });

  test('replacement, code binding, challenge capacity and expiry do not evict rightful returns', async () => {
    let now = 0;
    const { provider, outstanding } = scriptedProvider(() => ({ subject: 'fixture-alice' }));
    const gate = identity.provisionFixtureIdentity(provider, () => now);
    const cookie = challenge => [`__Host-c4-flow=${challenge.correlation}`];
    const finish = (challenge, code = challenge.code, headers = cookie(challenge)) =>
      gate.finish(headers, challenge.state, code, new AbortController().signal, async () => true);
    const first = gate.begin([]);
    const replacement = gate.begin(cookie(first));
    assert.equal(replacement.correlation, first.correlation);
    assert.notEqual(replacement.state, first.state);
    assert.equal(await finish(first), undefined);
    const separate = gate.begin([]);
    assert.equal(await finish(replacement, separate.code), undefined);
    assert.ok(await finish(separate));
    const challenges = Array.from({ length: 16 }, () => gate.begin([]));
    assert.ok(challenges.every(Boolean));
    assert.equal(outstanding(), 16);
    assert.equal(gate.begin([]), undefined);
    assert.ok(await finish(challenges[0]));
    assert.equal(outstanding(), 15);
    assert.ok(gate.begin([]));
    now = 300_000;
    assert.equal(await finish(challenges[1]), undefined);
    assert.equal(outstanding(), 0);
    assert.ok(gate.begin([]));
  });

  test('session capacity permits rotation without eviction and enforces eight-hour expiry', async () => {
    let now = 0;
    const { provider } = scriptedProvider(() => ({ subject: 'fixture-bob' }));
    const gate = identity.provisionFixtureIdentity(provider, () => now);
    const cookie = token => `__Host-c4=${token}`;
    const attempt = (previous = '') => {
      const challenge = gate.begin([]);
      const headers = [`__Host-c4-flow=${challenge.correlation}${previous ? `; ${cookie(previous)}` : ''}`];
      return gate.finish(headers, challenge.state, challenge.code, new AbortController().signal, async () => true);
    };
    const existing = [];
    for (let index = 0; index < 16; index++) existing.push(await attempt());
    assert.equal(new Set(existing).size, 16);
    assert.equal(await attempt(), undefined);
    const rotation = await attempt(existing[0]);
    assert.ok(rotation);
    assert.notEqual(rotation, existing[0]);
    assert.equal(gate.actor([cookie(existing[0])]), undefined);
    assert.equal(gate.actor([cookie(rotation)]), 'bob');
    for (const token of existing.slice(1)) assert.equal(gate.actor([cookie(token)]), 'bob');
    now = 8 * 60 * 60_000;
    assert.equal(gate.actor([cookie(rotation)]), undefined);
    assert.ok(await attempt());
  });

  test('disconnect, expiry while waiting for membership, and timeout fence late completions', async () => {
    let now = 0;
    const exchange = Promise.withResolvers();
    let hold = false;
    const { provider } = scriptedProvider(() => ({ subject: 'fixture-alice', pause: hold ? () => exchange.promise : undefined }));
    const gate = identity.provisionFixtureIdentity(provider, () => now);
    const begin = () => {
      const challenge = gate.begin([]);
      return { ...challenge, headers: [`__Host-c4-flow=${challenge.correlation}`] };
    };
    const request = new AbortController();
    const run = (challenge, signal, member = async () => true) =>
      gate.finish(challenge.headers, challenge.state, challenge.code, signal, member);
    const entered = Promise.withResolvers();
    const member = Promise.withResolvers();
    let lateAllowed;
    const waiting = run(begin(), request.signal, async (_actor, allowed) => {
      lateAllowed = allowed;
      entered.resolve();
      return member.promise;
    });
    await entered.promise;
    now += 300_000;
    assert.equal(lateAllowed(), false);
    member.resolve(true);
    assert.equal(await waiting, undefined);
    hold = true;
    const cancelled = run(begin(), request.signal);
    request.abort();
    assert.equal(await cancelled, undefined);
    const timer = setTimeout(() => exchange.resolve(), 2_200);
    try {
      const challenge = begin();
      assert.equal(await run(challenge, new AbortController().signal), undefined);
      assert.equal(await run(challenge, new AbortController().signal), undefined);
    } finally {
      clearTimeout(timer);
      exchange.resolve();
    }
  });
