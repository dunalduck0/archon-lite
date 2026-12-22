import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GitHubClient, GitHubError } from '../../dist/identity/github.js';
import { Identity, identityFromEnvironment } from '../../dist/identity/identity.js';
import { redact, redactedLogger, RedactionError } from '../../dist/identity/redaction.js';
import { IdentityStore, RosterFullError, githubAccountId, identityDatabaseConfig, rosterLimit } from '../../dist/identity/store.js';
import { query, startFakeGitHub, temporaryDatabase, waitFor } from './helpers.mjs';

const githubToken = `gho_${'a1B2'.repeat(9)}`;

async function storeFor(t, config) {
  const store = IdentityStore.fromConfig(config);
  t.after(() => store.close());
  return store;
}


test('redaction removes credentials and fails closed when content cannot be checked', () => {
  const text = [
    `token ${githubToken} and github_pat_${'x'.repeat(30)}`,
    'Authorization: Bearer abc.def-ghi',
    'access_token=secret1&device_code=secret2&client_secret=secret3',
    '{"password":"secret4","code":"secret5"}',
    `password="alpha secret8" token='beta secret9' "client_secret": "gamma \\" secretA" code="delta secretB`,
    'Cookie: __Host-archon_session=secret6',
    '-----BEGIN PRIVATE KEY-----\nsecret7\n-----END PRIVATE KEY-----',
    'configured value known-secret-value'
  ].join('\n');
  const result = redact(text, ['known-secret-value']);
  for (const secret of [githubToken, 'github_pat_', 'abc.def', 'secret1', 'secret2', 'secret3', 'secret4', 'secret5', 'secret6', 'secret7', 'secret8', 'secret9', 'secretA', 'secretB', 'known-secret-value']) {
    assert.ok(!result.includes(secret), secret);
  }
  // Compound key names, and quoted values with a backslash-newline or ending in a lone backslash.
  const escaped = redact('PGPASSWORD=secretC session_token=secretD\npassword="secretE\\\\" token="secretF\\\nsecretG"\npassword="secretH\\');
  for (const secret of ['secretC', 'secretD', 'secretE', 'secretF', 'secretG', 'secretH']) assert.ok(!escaped.includes(secret), secret);
  assert.match(result, /\[REDACTED\]/);
  assert.equal(redact('GitHub account 12345 is not admitted'), 'GitHub account 12345 is not admitted');
  assert.throws(() => redact('x'.repeat(20_000)), RedactionError);
  assert.throws(() => redact(undefined), RedactionError);

  const lines = [];
  const log = redactedLogger(line => lines.push(line));
  log(`failed with ${githubToken}`);
  log(`huge ${githubToken} ${'y'.repeat(20_000)}`);
  assert.equal(lines.length, 2);
  assert.ok(!lines.join('\n').includes(githubToken));
  assert.match(lines[1], /withheld/);
  assert.ok(!lines[1].includes('yyyy'));
});

test('roster limit starts at two and can never exceed ten accounts', () => {
  assert.equal(rosterLimit(undefined), 2);
  assert.equal(rosterLimit('10'), 10);
  for (const value of ['11', '0', '-1', '2.5', 'ten', '']) assert.throws(() => rosterLimit(value), /ROSTER_LIMIT/, value);
  assert.equal(githubAccountId('583231'), 583231);
  assert.equal(githubAccountId(1), 1);
  for (const value of ['0', '-5', '1.5', 'octocat', '99999999999999999', 0, 1.5, 2 ** 53]) {
    assert.throws(() => githubAccountId(value), /GitHub account ID/, String(value));
  }
});

test('identity database settings accept a private socket directory and reject unsafe values', () => {
  const env = { PGUSER: 'archon', PGDATABASE: 'archon' };
  assert.equal(identityDatabaseConfig({ ...env, PGHOST: '/run/postgresql' }).host, '/run/postgresql');
  assert.equal(identityDatabaseConfig({ ...env, PGHOST: 'postgres' }).host, 'postgres');
  assert.throws(() => identityDatabaseConfig({ ...env, PGHOST: '/run/post gres' }), /PGHOST/);
  assert.throws(() => identityDatabaseConfig({ ...env, PGHOST: 'not a host' }), /PGHOST/);
  assert.throws(() => identityFromEnvironment({ ...env, PGHOST: '/run/postgresql' }), /GITHUB_CLIENT_ID_FILE is required/);
  assert.throws(() => identityFromEnvironment({ ...env, GITHUB_CLIENT_ID_FILE: '/missing/client-id' }), /GITHUB_CLIENT_ID_FILE is unavailable/);
});

test('migrations create Identity tables once on real PostgreSQL 17', async t => {
  const config = await temporaryDatabase(t);
  const first = await storeFor(t, config);
  const second = await storeFor(t, config);
  await Promise.all([first.ready(), second.ready(), first.ready()]);
  const versions = await query(config, 'SELECT version FROM identity_migrations ORDER BY version');
  assert.deepEqual(versions.rows, [{ version: 1 }, { version: 2 }]);
  const tables = await query(config, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename");
  assert.deepEqual(tables.rows.map(row => row.tablename), ['identity_members', 'identity_migrations', 'identity_sessions']);
  const version = await query(config, "SELECT current_setting('server_version_num')::int AS version");
  assert.ok(version.rows[0].version >= 170000 && version.rows[0].version < 180000);
});

test('concurrent admissions never exceed the roster limit', async t => {
  const config = await temporaryDatabase(t);
  const stores = [await storeFor(t, config), await storeFor(t, config), await storeFor(t, config)];
  await stores[0].ready();
  const results = await Promise.allSettled([101, 102, 103, 104, 105, 106].map((id, index) => stores[index % 3].admit(id, 2)));
  assert.equal(results.filter(result => result.status === 'fulfilled' && result.value === 'admitted').length, 2);
  const rejected = results.filter(result => result.status === 'rejected');
  assert.equal(rejected.length, 4);
  for (const result of rejected) assert.ok(result.reason instanceof RosterFullError);
  const members = await stores[0].members();
  assert.equal(members.length, 2);
  assert.equal(await stores[1].admit(members[0].githubId, 2), 'already-admitted');
  await assert.rejects(stores[0].admit(107, 11), /ROSTER_LIMIT/);
  await assert.rejects(stores[0].admit(0, 2), /GitHub account ID/);
});

test('two admissions racing for the tenth place admit exactly one', async t => {
  const config = await temporaryDatabase(t);
  const a = await storeFor(t, config);
  const b = await storeFor(t, config);
  for (let id = 1; id <= 9; id += 1) assert.equal(await a.admit(id, 10), 'admitted');
  const results = await Promise.allSettled([a.admit(201, 10), b.admit(202, 10)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected' && result.reason instanceof RosterFullError).length, 1);
  assert.equal((await a.members()).length, 10);
  await assert.rejects(a.admit(203, 10), RosterFullError);
});

test('GitHub client uses the device flow without a client secret or scopes', async t => {
  const fake = await startFakeGitHub(t);
  const github = new GitHubClient('Iv1.test-client', fake.endpoints);
  const device = await github.startDeviceFlow();
  assert.equal(device.userCode, 'ABCD-0001');
  assert.equal(device.verificationUri, 'https://github.com/login/device');
  const start = new URLSearchParams(fake.requestsTo('/login/device/code')[0].body);
  assert.deepEqual([...start.keys()], ['client_id']);
  assert.equal(start.get('client_id'), 'Iv1.test-client');

  assert.deepEqual(await github.pollToken(device.deviceCode), { status: 'pending' });
  const poll = new URLSearchParams(fake.requestsTo('/login/oauth/access_token')[0].body);
  assert.equal(poll.get('grant_type'), 'urn:ietf:params:oauth:grant-type:device_code');
  assert.equal(poll.get('client_secret'), null);
  fake.state.tokenReplies.push({ error: 'slow_down', interval: 10 }, { error: 'access_denied' }, { error: 'expired_token' }, { error: 'incorrect_client_credentials', error_description: githubToken });
  assert.deepEqual(await github.pollToken(device.deviceCode), { status: 'slow-down', interval: 10 });
  assert.deepEqual(await github.pollToken(device.deviceCode), { status: 'denied' });
  assert.deepEqual(await github.pollToken(device.deviceCode), { status: 'expired' });
  await assert.rejects(github.pollToken(device.deviceCode), error => error instanceof GitHubError && !error.message.includes(githubToken));

  fake.approve('ABCD-0001', { id: 583231, login: 'octocat' });
  const token = await github.pollToken(device.deviceCode);
  assert.equal(token.status, 'token');
  assert.deepEqual(await github.account(token.token), { id: 583231, login: 'octocat' });
  await assert.rejects(github.account('gho_unknown'), /HTTP 401/);
  fake.state.userReplies.push([200, { id: '583231', login: 'octocat' }], [200, { id: 1, login: '<script>' }]);
  await assert.rejects(github.account(token.token), /invalid/);
  await assert.rejects(github.account(token.token), /invalid/);
});

test('sign-in polls GitHub no faster than its interval and stores no credentials', async t => {
  const config = await temporaryDatabase(t);
  const store = await storeFor(t, config);
  const fake = await startFakeGitHub(t);
  fake.state.interval = 5;
  let now = 1_000_000;
  const identity = new Identity({ store, github: new GitHubClient('client', fake.endpoints), log: () => undefined, now: () => now });
  await store.admit(583231, 2);
  const { browserToken } = await identity.beginSignIn();
  assert.equal((await identity.continueSignIn(browserToken)).status, 'pending');
  assert.equal((await identity.continueSignIn(browserToken)).status, 'pending');
  assert.equal(fake.requestsTo('/login/oauth/access_token').length, 1);
  now += 5_000;
  fake.state.tokenReplies.push({ error: 'slow_down', interval: 10 });
  assert.equal((await identity.continueSignIn(browserToken)).refreshSeconds, 10);
  now += 5_000;
  fake.approve('ABCD-0001', { id: 583231, login: 'octocat' });
  assert.equal((await identity.continueSignIn(browserToken)).status, 'pending');
  assert.equal(fake.requestsTo('/login/oauth/access_token').length, 2);
  now += 5_000;
  const progress = await identity.continueSignIn(browserToken);
  assert.equal(progress.status, 'signed-in');
  assert.deepEqual(await identity.authenticate(progress.sessionToken), { githubId: 583231, login: 'octocat' });
  assert.equal((await identity.continueSignIn(browserToken)).status, 'failed');

  const dump = JSON.stringify((await query(config, `SELECT (SELECT json_agg(m) FROM identity_members m) AS members,
    (SELECT json_agg(json_build_object('hash', encode(s.token_hash, 'hex'), 'id', s.github_id)) FROM identity_sessions s) AS sessions`)).rows);
  for (const secret of [...fake.state.issued, progress.sessionToken, browserToken, ...fake.state.devices.keys()]) {
    assert.ok(!dump.includes(secret), 'credential stored in PostgreSQL');
  }

  const expired = await identity.beginSignIn();
  now += 901_000;
  assert.equal((await identity.continueSignIn(expired.browserToken)).status, 'failed');
  assert.equal((await identity.continueSignIn('not-a-token')).status, 'failed');
});

test('a refresh while GitHub confirms the account joins the same sign-in', async t => {
  const config = await temporaryDatabase(t);
  const store = await storeFor(t, config);
  const fake = await startFakeGitHub(t);
  const identity = new Identity({ store, github: new GitHubClient('client', fake.endpoints), log: () => undefined });
  await store.admit(583231, 2);
  const { browserToken } = await identity.beginSignIn();
  fake.approve('ABCD-0001', { id: 583231, login: 'octocat' });
  const release = fake.hold('/user');
  const first = identity.continueSignIn(browserToken);
  await waitFor(() => fake.requestsTo('/user').length === 1);
  const refresh = identity.continueSignIn(browserToken);
  release();
  const [original, refreshed] = await Promise.all([first, refresh]);
  assert.equal(original.status, 'signed-in');
  assert.deepEqual(refreshed, original);
  assert.equal(fake.requestsTo('/user').length, 1);
  assert.equal((await query(config, 'SELECT count(*)::int AS count FROM identity_sessions')).rows[0].count, 1);
  assert.equal((await identity.continueSignIn(browserToken)).status, 'failed');
});

test('pending sign-ins stay bounded when starts overlap, and a new start replaces the browser\'s previous one', async t => {
  const config = await temporaryDatabase(t);
  const store = await storeFor(t, config);
  const fake = await startFakeGitHub(t);
  const identity = new Identity({ store, github: new GitHubClient('client', fake.endpoints), log: () => undefined });
  let browserToken = (await identity.beginSignIn()).browserToken;
  for (let restart = 0; restart < 120; restart += 1) {
    const previous = browserToken;
    browserToken = (await identity.beginSignIn(previous)).browserToken;
    assert.equal((await identity.continueSignIn(previous)).status, 'failed');
  }
  assert.equal((await identity.continueSignIn(browserToken)).status, 'pending');
  for (let other = 0; other < 98; other += 1) await identity.beginSignIn();

  const before = fake.requestsTo('/login/device/code').length;
  const release = fake.hold('/login/device/code');
  const racing = Promise.allSettled([identity.beginSignIn(), identity.beginSignIn()]);
  await waitFor(() => fake.requestsTo('/login/device/code').length > before);
  release();
  const results = await racing;
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal(results.filter(result => result.status === 'rejected').length, 1);
  assert.equal(fake.requestsTo('/login/device/code').length, before + 1);
  await assert.rejects(identity.beginSignIn(), /too many pending sign-ins/);
  assert.equal((await identity.continueSignIn(browserToken)).status, 'pending');
});

test('sign-in failures are logged only after redaction, or withheld', async t => {
  const config = await temporaryDatabase(t);
  const store = await storeFor(t, config);
  await store.ready();
  const lines = [];
  let failure = new Error(`GitHub said access_token=${githubToken} with Bearer ${githubToken}`);
  const github = {
    startDeviceFlow: async () => ({ deviceCode: 'device-secret-value', userCode: 'WXYZ-1234', verificationUri: 'https://github.com/login/device', expiresIn: 900, interval: 0 }),
    pollToken: async () => ({ status: 'token', token: 'opaque-token-value' }),
    account: async () => { throw failure; }
  };
  const identity = new Identity({ store, github, log: line => lines.push(line) });
  const first = await identity.beginSignIn();
  assert.equal((await identity.continueSignIn(first.browserToken)).status, 'failed');
  failure = new Error(`opaque-token-value device-secret-value ${'z'.repeat(20_000)}`);
  const second = await identity.beginSignIn();
  assert.equal((await identity.continueSignIn(second.browserToken)).status, 'failed');
  const output = lines.join('\n');
  for (const secret of [githubToken, 'opaque-token-value', 'device-secret-value', 'zzzz']) assert.ok(!output.includes(secret), secret);
  assert.match(lines[0], /sign-in failed: .*\[REDACTED\]/);
  assert.match(lines[1], /withheld/);
  assert.equal((await query(config, 'SELECT count(*)::int AS count FROM identity_sessions')).rows[0].count, 0);
});
