import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubQuotaFetch } from '../src/server/github-quota.ts';
import { githubOAuth } from '../src/server/oauth-provider.ts';
import { observePullRequest } from '../src/server/oauth-pr-observation.ts';

const user = 'https://api.github.com/user';
const binding = { repositoryId: 2, repository: 'fixture/repo' };
const headers = { Authorization: 'Bearer fixture_alice' };
const signal = new AbortController().signal;

test('exhausted primary quota stops identity and PR reads until reset without revoking the grant', async () => {
  let time = 10_000;
  const calls = [];
  const request = githubQuotaFetch(async (url, init) => {
    calls.push(url);
    if (new Headers(init.headers).get('authorization') === 'Bearer fixture_alice' && time < 40_000)
      return new Response(null, { status: 403, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '40' } });
    return Response.json({ id: 1, login: 'fixture' });
  }, () => time);
  const provider = githubOAuth(request);
  assert.deepEqual(await provider.account('fixture_alice', signal), { status: 'unavailable' });
  for (let i = 0; i < 10; i++) {
    assert.deepEqual(await provider.account('fixture_alice', signal), { status: 'unavailable' });
    assert.deepEqual(await observePullRequest(binding, 1, 'fixture_alice', signal, request, async () => () => true),
      { status: 'Unavailable' });
  }
  assert.deepEqual(calls, [user]);
  assert.equal((await provider.account('fixture_bob', signal)).status, 'verified');
  time = 39_999;
  assert.deepEqual(await provider.account('fixture_alice', signal), { status: 'unavailable' });
  assert.equal(calls.length, 2);
  time++;
  assert.equal((await provider.account('fixture_alice', signal)).status, 'verified');
  assert.equal(calls.length, 3);
});

test('successful last request still honors reset and a rate limit honors the longer Retry-After', async () => {
  let time = 10_000, calls = 0;
  const request = githubQuotaFetch(async () => {
    calls++;
    return calls === 1
      ? new Response(null, { headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '20' } })
      : new Response(null, { status: 429, headers: {
        'retry-after': new Date(80_000).toUTCString(), 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '40',
      } });
  }, () => time);
  assert.equal((await request(user, { headers })).status, 200);
  time = 19_999;
  await assert.rejects(() => request(user, { headers }));
  time++;
  assert.equal((await request(user, { headers })).status, 429);
  time = 79_999;
  await assert.rejects(() => request(user, { headers }));
  assert.equal(calls, 2);
  time++;
  assert.equal((await request(user, { headers })).status, 429);
});

test('headerless 429 backs off while unrelated 403 and unauthenticated device requests are not latched', async () => {
  let time = 10_000;
  const statuses = [403, 429, 200, 200];
  const request = githubQuotaFetch(async () => new Response(null, { status: statuses.shift() }), () => time);
  assert.equal((await request(user, { headers })).status, 403);
  assert.equal((await request(user, { headers })).status, 429);
  await assert.rejects(() => request(user, { headers }));
  assert.equal((await request('https://github.com/login/device/code')).status, 200);
  time = 70_000;
  assert.equal((await request(user, { headers })).status, 200);
});

test('parallel stale requests have a per-grant bound and a secondary 403 pauses later requests', async () => {
  let time = 10_000, calls = 0;
  const gate = Promise.withResolvers();
  const request = githubQuotaFetch(async () => {
    calls++;
    await gate.promise;
    return new Response(null, { status: 403, headers: { 'retry-after': '5' } });
  }, () => time);
  const active = Array.from({ length: 4 }, () => request(user, { headers }));
  try {
    await assert.rejects(() => request(user, { headers }));
    assert.equal(calls, 4);
  } finally {
    gate.resolve();
    await Promise.all(active);
  }
  time = 14_999;
  await assert.rejects(() => request(user, { headers }));
  time++;
  assert.equal((await request(user, { headers })).status, 403);
  assert.equal(calls, 5);
});
