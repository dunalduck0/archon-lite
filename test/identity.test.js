import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { Identity, GitHubOAuth, identitySelection, grantCipher } from '../src/identity/index.js';
import { createStore } from '../src/store/index.js';
import { Sessions } from '../src/sessions/index.js';
import { listen } from '../src/web/index.js';
import { temporary, request } from './helpers.js';
import { StandInOAuth } from './standins.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const hash = token => createHash('sha256').update(token).digest('hex');
function memory() {
  const state = { accounts: new Map(), sessions: new Map(), states: new Map(), grants: new Map() };
  return {
    state,
    async roster() { return [...state.accounts.values()].filter(item => item.admitted); },
    async account(id) { return state.accounts.get(id); },
    async accountLogin(id, login) { if (state.accounts.has(id)) state.accounts.get(id).login = login; },
    async admit({ id, login }) { if (state.accounts.has(id)) { state.accounts.get(id).admitted = true; return; } if (state.accounts.size >= 10) return false; state.accounts.set(id, { id, login, admitted: true }); return true; },
    async revoke(id) { if (state.accounts.has(id)) state.accounts.get(id).admitted = false; },
    async browser(hash) { return state.sessions.get(hash); },
    async createBrowser(value) { state.sessions.set(value.hash, value); },
    async deleteBrowser(hash) { state.sessions.delete(hash); },
    async oauthState(value) { state.states.set(value.hash, value); },
    async peekOAuth(hash) { return state.states.get(hash); },
    async consumeOAuth(hash) { const value = state.states.get(hash); state.states.delete(hash); return value; },
    async saveGrant(account, encrypted) { state.grants.set(account, encrypted); },
    async grant(account) { return state.grants.get(account); },
    async updateGrant(account, expected, encrypted) { if (state.grants.get(account) !== expected) return false; state.grants.set(account, encrypted); return true; }
  };
}
function setup(t, options = {}) {
  const store = memory();
  const oauth = new StandInOAuth({ now: options.now });
  const identity = new Identity(store, { oauth, seed: [alice, bob], ...options });
  return { store, oauth, identity };
}
test('A-08 C-12/C-13 opaque browser hash, stable account, single-use state and safe failures', async () => {
  const { store, oauth, identity } = setup();
  await identity.init();
  const flow = await identity.begin('http://127.0.0.1:4500');
  assert.match(flow.url, /^http:\/\/127\.0\.0\.1:4500\/auth\/standin\?/);
  const params = new URL(flow.url).searchParams;
  assert.equal(params.get('state'), flow.state);
  assert.equal(params.get('code_challenge_method'), 'S256');
  assert.equal(params.get('code_challenge'), createHash('sha256').update(flow.verifier).digest('base64url'));
  oauth.exchange = async input => { assert.equal(input.verifier, flow.verifier); return { ...alice, login: 'Renamed' }; };
  const signed = await identity.callback(flow.state, 'code', 'http://127.0.0.1:4500', flow.state);
  assert.equal(signed.account.id, 'alice');
  assert.equal(signed.account.login, 'Renamed');
  assert.notEqual(signed.token, hash(signed.token));
  assert.equal(store.state.sessions.has(hash(signed.token)), true);
  assert.equal(store.state.sessions.has(signed.token), false);
  assert.equal(JSON.stringify([...store.state.sessions.values()]).includes(signed.token), false);
  assert.equal((await identity.actor(signed.token)).id, 'alice');
  await assert.rejects(identity.callback(flow.state, 'code', 'http://127.0.0.1:4500', flow.state), error => error.status === 403);
  assert.equal(store.state.accounts.get('alice').id, 'alice');
  await identity.logout(signed.token);
  await assert.rejects(identity.actor(signed.token), error => error.status === 401);
});

test('real device OAuth flow stores encrypted per-author grants across restart and rejects expired codes', async t => {
  const calls = [];
  const oauth = new GitHubOAuth({ device: true, clientId: 'public-client', fetcher: async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/device/code')) return { ok: true, json: async () => ({ device_code: 'private-device', user_code: 'ABCD-EFGH', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 }) };
    if (url.endsWith('/access_token')) return { ok: true, json: async () => ({ access_token: 'private-grant', scope: 'repo,read:user,workflow', token_type: 'bearer' }) };
    return { ok: true, json: async () => ({ id: 'alice', login: 'Alice' }) };
  } });
  const store = memory();
  const directory = await temporary(t);
  const cipher = await grantCipher(directory);
  const identity = new Identity(store, { oauth, seed: [alice], cipher });
  await identity.init();
  const origin = 'http://127.0.0.1:4500';
  const flow = await identity.begin(origin);
  assert.equal(flow.device.userCode, 'ABCD-EFGH');
  assert.equal((await identity.device(flow.state, origin, flow.state)).verificationUri, 'https://github.com/login/device');
  await assert.rejects(identity.device(flow.state, origin, 'wrong'), error => error.status === 403);
  const signed = await identity.devicePoll(flow.state, origin, flow.state);
  assert.equal(signed.account.id, 'alice');
  const stored = store.state.grants.get('alice');
  assert.equal(stored.includes('private-grant'), false);
  const restarted = new Identity(store, { oauth, cipher: await grantCipher(directory) });
  assert.equal((await restarted.credential('alice')).token, 'private-grant');
  assert.equal((await restarted.credential('alice')).expiryKnown, false);
  assert.equal((await restarted.credential('alice')).expiresAt, undefined);
  assert.deepEqual((await restarted.credential('alice')).scopes, ['repo', 'read:user', 'workflow']);
  assert.equal(calls[0].options.body.get('client_id'), 'public-client');
  assert.equal(calls[1].options.body.get('device_code'), 'private-device');
  await assert.rejects(identity.devicePoll(flow.state, origin, flow.state), error => error.status === 403);
  const expired = new Identity(store, { oauth, now: () => Date.now() + 1000000, cipher });
  const previous = await identity.begin(origin);
  await assert.rejects(expired.device(previous.state, origin, previous.state), error => error.status === 403);
});

test('A-08 standalone/ shared selection and protected HTTP denials, origin and browser-only logout', async t => {
  assert.deepEqual(identitySelection({}), { mode: 'shared', backend: 'postgres', agent: 'sdk' });
  assert.throws(() => identitySelection({ IDENTITY_MODE: 'shared', STORE_BACKEND: 'disk' }), /PostgreSQL/);
  assert.throws(() => identitySelection({ AGENT_MODE: 'auto' }), /auto/);
  assert.throws(() => identitySelection({ IDENTITY_MODE: 'shared', COPILOT_GITHUB_TOKEN: 'private' }), /global/);
  assert.deepEqual(identitySelection({ IDENTITY_MODE: 'standalone' }), { mode: 'standalone', backend: 'disk', agent: 'auto' });
  const { store, identity } = setup();
  await identity.init();
  const sessions = new Sessions(createStore({ directory: await temporary(t) }), { select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } }, { shared: true, identity });
  const server = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const anon = await fetch(`${origin}/`);
  assert.equal(anon.status, 401);
  assert.match(await anon.text(), /Sign in with GitHub/);
  for (const path of ['/sessions/missing', '/api/sessions', '/api/sessions/missing']) assert.equal((await fetch(`${origin}${path}`)).status, 401);
  const first = await identity.begin(origin);
  const result = await identity.callback(first.state, new URL(first.url).searchParams.get('code'), origin, first.state);
  const cookie = `c5_session=${result.token}`;
  const headers = { cookie, origin };
  const second = await identity.begin(origin, 'bob');
  const secondResult = await identity.callback(second.state, new URL(second.url).searchParams.get('code'), origin, second.state);
  const created = await fetch(`${origin}/api/sessions`, { method: 'POST', headers });
  assert.equal(created.status, 201);
  const id = (await created.json()).id;
  assert.equal((await fetch(`${origin}/api/sessions/${id}`, { headers })).status, 200);
  const cross = await fetch(`${origin}/api/sessions`, { method: 'POST', headers: { cookie, origin: 'https://evil.example' } });
  assert.equal(cross.status, 403);
  assert.equal((await fetch(`${origin}/api/sessions/${id}/tasks`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ task: 'x' }) })).status, 201);
  const roster = await (await fetch(`${origin}/api/identity`, { headers })).json();
  assert.deepEqual(roster.roster.map(item => item.id), ['alice', 'bob']);
  assert.equal(roster.actor.id, 'alice');
  await store.revoke('alice');
  assert.equal((await fetch(`${origin}/api/sessions/${id}`, { headers })).status, 403);
  const revoked = await (await fetch(`${origin}/api/sessions/${id}`, { headers })).json();
  assert.deepEqual(Object.keys(revoked), ['error']);
  assert.equal((await fetch(`${origin}/api/sessions/${id}`, { headers: { cookie: `c5_session=${secondResult.token}` } })).status, 200);
  await fetch(`${origin}/auth/logout`, { method: 'POST', headers: { cookie: `c5_session=${secondResult.token}`, origin } });
  assert.equal((await fetch(`${origin}/api/sessions/${id}`, { headers: { cookie: `c5_session=${secondResult.token}` } })).status, 401);
  assert.equal((await request(origin, '/health')).status, 200);
});

test('A-08 C-13 real OAuth boundary uses injected HTTP and never exposes tokens', async () => {
  const calls = [];
  const oauth = new GitHubOAuth({ clientId: 'client', clientSecret: 'private-client', fetcher: async (url, options) => {
    calls.push({ url, options });
    if (url.includes('access_token')) return { ok: true, json: async () => ({ access_token: 'private-access-token' }) };
    return { ok: true, json: async () => ({ id: 42, login: 'Verified' }) };
  } });
  const origin = 'https://trusted.example';
  const authorized = new URL(oauth.authorize(origin, 'state', 'verifier'));
  assert.equal(authorized.hostname, 'github.com');
  assert.equal(authorized.searchParams.get('redirect_uri'), `${origin}/auth/callback`);
  assert.equal(authorized.searchParams.get('state'), 'state');
  assert.equal(authorized.searchParams.get('code_challenge'), createHash('sha256').update('verifier').digest('base64url'));
  assert.deepEqual((({ grant, ...account }) => account)(await oauth.exchange({ code: 'code', verifier: 'verifier', origin })), { id: '42', login: 'Verified' });
  assert.equal(calls[0].options.body.get('code_verifier'), 'verifier');
  assert.equal(calls[1].options.headers.Authorization, 'Bearer private-access-token');
  assert.doesNotMatch(JSON.stringify(authorized), /private/);
  oauth.callback = 'https://trusted.example/auth/callback';
  assert.throws(() => oauth.configure('https://other.example'), error => error.status === 503);
  oauth.fetcher = async () => { throw new Error('private-client private-access-token https://private.example'); };
  await assert.rejects(oauth.exchange({ code: 'code', verifier: 'verifier', origin }), error => error.status === 403 && !/private/.test(error.message));
});

test('per-author refresh rotates encrypted grants, coalesces races and preserves failures', async t => {
  const store = memory(); const cipher = await grantCipher(await temporary(t)); const calls = [];
  let now = Date.now(); let response = { access_token: 'next', refresh_token: 'refresh-next', expires_in: 3600, refresh_token_expires_in: 7200 };
  const oauth = new GitHubOAuth({ clientId: 'public', clientSecret: 'secret', now: () => now, fetcher: async (url, options) => {
    calls.push({ url, options }); await new Promise(resolve => setTimeout(resolve, 15)); return { ok: true, status: 200, json: async () => response };
  } });
  const identity = new Identity(store, { oauth, seed: [alice], cipher, now: () => now }); await identity.init();
  const old = { token: 'old', refreshToken: 'refresh-old', expiresAt: new Date(now + 1000).toISOString() };
  await store.saveGrant('alice', cipher.seal(old));
  const values = await Promise.all([identity.credential('alice'), identity.credential('alice')]);
  assert.equal(values[0].token, 'next'); assert.equal(values[1].token, 'next'); assert.equal(calls.length, 1);
  assert.equal(calls[0].options.body.get('grant_type'), 'refresh_token'); assert.equal(calls[0].options.body.get('refresh_token'), 'refresh-old');
  assert.equal(calls[0].options.body.get('client_secret'), 'secret');
  assert.equal(store.state.grants.get('alice').includes('refresh-next'), false);
  const restarted = new Identity(store, { oauth, cipher, now: () => now });
  assert.equal((await restarted.credential('alice')).token, 'next');
  assert.equal((await restarted.credential('alice', { rejected: 'old' })).token, 'next');
  response = { error: 'bad_refresh_token' };
  await assert.rejects(restarted.credential('alice', { rejected: 'next' }), error => error.status === 403 && /sign in again/.test(error.message));
  assert.equal((await restarted.credential('alice')).token, 'next');
  const expired = new Identity(store, { oauth, cipher, now: () => now + 7200000 });
  await assert.rejects(expired.credential('alice'), error => error.status === 403);
});

test('legacy stored non-expiring DEVICE grants ignore self-imposed expiry and use GitHub 401', async t => {
  const store = memory(); const cipher = await grantCipher(await temporary(t)); const oauth = new GitHubOAuth({ fetcher: async () => ({ ok: false, status: 401, json: async () => ({}) }) });
  const identity = new Identity(store, { oauth, seed: [alice], cipher }); await identity.init();
  await store.saveGrant('alice', cipher.seal({ token: 'classic', expiresAt: new Date(Date.now() - 100000).toISOString() }));
  assert.equal((await identity.credential('alice')).token, 'classic');
  await assert.rejects(oauth.account({ token: 'classic' }), error => error.status === 401);
});

test('refresh retries a compare-and-swap race, propagates temporary failure and never falls back to a host token', async t => {
  const store = memory(); const cipher = await grantCipher(await temporary(t)); let count = 0;
  const oauth = { async refresh(grant) { count++; return { token: `new-${count}`, refreshToken: 'rotated', expiresAt: new Date(Date.now() + 3600000).toISOString() }; } };
  const identity = new Identity(store, { oauth, seed: [alice], cipher, credentials: () => 'host' }); await identity.init();
  await store.saveGrant('alice', cipher.seal({ token: 'old', refreshToken: 'old-refresh', expiresAt: new Date(Date.now() - 1000).toISOString() }));
  const update = store.updateGrant;
  store.updateGrant = async (id, expected, encrypted) => { if (count === 1) await store.saveGrant(id, cipher.seal({ token: 'winner', refreshToken: 'winner-refresh', expiresAt: new Date(Date.now() + 3600000).toISOString() })); return update(id, expected, encrypted); };
  assert.equal((await identity.credential('alice')).token, 'winner');
  assert.equal(count, 1);
  const broken = new Identity(store, { oauth: { async refresh() { throw new Error('network'); } }, seed: [alice], cipher, credentials: () => 'host' });
  await store.saveGrant('alice', cipher.seal({ token: 'old', refreshToken: 'refresh', expiresAt: new Date(Date.now() - 1000).toISOString() }));
  await assert.rejects(broken.credential('alice'), error => error.status === 503);
  assert.equal((await store.grant('alice')).includes('host'), false);
});
