import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { ServiceError } from '../src/store/common.js';
import { discover, sessionMetadata } from '../src/store/discovery.js';
import { listen } from '../src/web/index.js';
import { temporary } from './helpers.js';

const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const adapter = () => ({ select: () => ({ mode: 'fixture', reason: 'explicit fixture' }), start() { return { cancel() {} }; } });
const identity = { async admitted(id) { return ['alice', 'bob'].includes(id); } };

const priority = ['active', 'queued', 'stopped', 'blocked', 'waiting', 'failed', 'interrupted', 'completed'];
const mixed = [
  ['completed', 'failed', 'interrupted', 'waiting', 'blocked', 'stopped', 'queued', 'active', 'waiting', 'blocked'],
  ['waiting', 'blocked', 'waiting', 'failed'],
  ['completed', 'waiting', 'completed'],
  ['interrupted', 'failed', 'interrupted'],
  ['completed', 'completed']
];

test('M-33 C-04 stored metadata prioritizes every boundary without sorting distinct states', () => {
  const value = states => ({ id: 'mixed', createdAt: '2020-01-01', runs: states.map(state => ({ state })) });
  assert.deepEqual(sessionMetadata(value([])).states, ['empty']);
  assert.equal(sessionMetadata(value([])).status, 'empty');
  for (let index = 0; index < priority.length; index++) {
    const states = priority.slice(index);
    for (const ordered of [states, [...states].reverse()]) {
      const row = sessionMetadata(value([...ordered, ...ordered]));
      assert.equal(row.status, priority[index]);
      assert.deepEqual(row.states, [...new Set(ordered)]);
    }
  }
  for (const ordered of mixed) {
    const row = sessionMetadata(value(ordered));
    assert.deepEqual(row.states, [...new Set(ordered)]);
    assert.equal(row.status, priority.find(state => ordered.includes(state)));
  }
  assert.deepEqual(discover([value(['waiting', 'blocked']), value(['completed'])], { status: 'blocked,waiting' }).map(row => row.states), [['waiting', 'blocked']]);
  assert.throws(() => discover([value(['waiting'])], { status: 'waiting,bogus' }), error => error.status === 400);
});

test('M-33 A-05 A-07 A-08 A-09 protected disk HTTP filters match all stored run states before pagination', async t => {
  const store = new Store(await temporary(t));
  const auth = { oauth: {}, async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value === 'outsider') throw new ServiceError(403, 'Not admitted.'); return [alice, bob].find(item => item.id === value); }, async roster() { return [alice, bob]; }, async admitted(id) { return ['alice', 'bob'].includes(id); } };
  const sessions = new Sessions(store, adapter(), { shared: true, identity: auth });
  const ids = [];
  for (const [index, states] of mixed.entries()) {
    const id = (await sessions.create(index === 2 ? bob : alice)).id; ids.push(id);
    await store.change(id, session => { session.runs = states.map((state, runIndex) => ({ id: `run-${id}-${runIndex}`, task: `M33 ${index} ${id}`, state, mode: 'fixture', createdAt: '2020-01-01T00:00:00.000Z', events: [] })); });
  }
  const empty = (await sessions.create(alice)).id;
  const checks = async (status, expected) => {
    const result = await sessions.list({ status, sort: 'title', direction: 'asc', limit: 1 }, alice);
    assert.deepEqual(result.map(item => item.id), expected);
    if (expected.length) {
      const index = ids.indexOf(expected[0]);
      assert.deepEqual(result[0].states, index < 0 ? ['empty'] : [...new Set(mixed[index])]);
      assert.equal(result[0].status, index < 0 ? 'empty' : priority.find(state => mixed[index].includes(state)));
    }
  };
  await checks('waiting', [ids[0]]);
  await checks('blocked', [ids[0]]);
  await checks('waiting,blocked', [ids[0]]);
  await checks('waiting,failed', [ids[0]]);
  await checks('completed', [ids[0]]);
  await checks('empty', [empty]);
  assert.deepEqual((await sessions.list({ status: 'waiting', creator: 'bob' }, alice)).map(item => item.id), [ids[2]]);
  assert.deepEqual((await sessions.list({ status: 'blocked', creator: 'bob' }, alice)).map(item => item.id), []);
  assert.deepEqual((await sessions.list({ status: 'waiting', search: ids[1] }, alice)).map(item => item.id), [ids[1]]);
  assert.deepEqual((await sessions.list({ status: 'blocked', search: ids[1] }, alice)).map(item => item.id), [ids[1]]);
  assert.deepEqual((await sessions.list({ status: 'waiting', offset: 1, sort: 'title', direction: 'asc' }, alice)).map(item => item.id), [ids[1], ids[2]]);
  await assert.rejects(sessions.list({ status: 'waiting,bogus' }, alice), error => error.status === 400);
  const server = await listen({ sessions, identity: auth, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (query, actor = 'alice') => fetch(`${origin}/api/sessions?${query}`, { headers: actor ? { cookie: `c5_session=${actor}` } : {} });
  for (const [status, expected] of [['waiting', ids[0]], ['blocked', ids[0]], ['waiting,blocked', ids[0]]]) {
    const response = await request(`status=${status}&limit=1&sort=title&direction=asc`);
    assert.equal(response.status, 200);
    const row = (await response.json()).sessions[0];
    assert.equal(row.id, expected);
    assert.deepEqual(row.states, [...new Set(mixed[0])]);
    assert.equal(row.status, 'active');
  }
  const combined = await request(`status=waiting,blocked&search=${ids[1]}`);
  assert.equal((await combined.json()).sessions[0].status, 'blocked');
  const invalid = await request('status=waiting,bogus');
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'Invalid discovery status.' });
  assert.equal((await request('status=waiting', '')).status, 401);
  assert.equal((await request('status=blocked', 'outsider')).status, 403);
});

test('M-34 A-04 A-05 A-07 A-08 A-09 disk and protected HTTP intersect stored run repositories before limits', async t => {
  const store = new Store(await temporary(t));
  const auth = { oauth: {}, async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value === 'outsider') throw new ServiceError(403, 'Not admitted.'); return [alice, bob].find(item => item.id === value); }, async roster() { return [alice, bob]; }, async admitted(id) { return ['alice', 'bob'].includes(id); } };
  const sessions = new Sessions(store, adapter(), { shared: true, identity: auth });
  const ids = [];
  for (const [index, runs] of [
    [[undefined, 'completed', 'legacy needle'], ['Other/Repo', 'completed', 'other']],
    [['Other/Repo', 'completed', 'earlier'], ['Example-Org/Repo.Name_1', 'waiting', 'needle'], ['example-org/repo.name_1', 'blocked', 'repeat']],
    [['Example-Org/Repo.Name_1', 'completed', 'needle']],
    [['elsewhere/other', 'waiting', 'needle']]
  ].entries()) {
    const id = (await sessions.create(index === 1 ? bob : alice)).id; ids.push(id);
    await store.change(id, session => { session.runs = runs.map(([repository, state, task], ordinal) => ({ id: `m34-${id}-${ordinal}`, ...(repository ? { repository } : {}), state, task: `M34 ${index} ${task}`, mode: 'fixture', createdAt: '2020-01-01T00:00:00.000Z', events: [] })); });
  }
  const empty = (await sessions.create(alice)).id; ids.push(empty);
  const legacy = (await store.create({ id: 'legacy' })).id; ids.push(legacy);
  await store.change(legacy, session => { session.runs.push({ id: 'legacy-run', task: 'M34 legacy needle Example-Org/Repo.Name_1', state: 'waiting', events: [] }); session.creator = alice; });
  const base = { search: 'M34', sort: 'title', direction: 'asc' };
  const list = (options = {}) => sessions.list({ ...base, ...options }, alice);
  const repository = 'eXample-Org/rEPO.nAME_1';
  const unchanged = await list({ search: ids[1] });
  const match = await list({ repository, search: ids[1] });
  assert.deepEqual(match, unchanged);
  assert.deepEqual(match[0].states, ['completed', 'waiting', 'blocked']);
  assert.equal(match[0].status, 'blocked');
  assert.deepEqual((await list({ repository })).map(row => row.id), [ids[1], ids[2]]);
  assert.deepEqual((await list({ repository, search: 'needle', participant: 'bob', status: 'waiting,blocked', limit: 1, offset: 0 })).map(row => row.id), [ids[1]]);
  assert.deepEqual((await list({ repository, search: 'needle', status: 'waiting', limit: 1, offset: 1 })), []);
  assert.deepEqual((await list({ repository, search: 'needle', status: 'completed', limit: 1, offset: 1 })).map(row => row.id), [ids[2]]);
  assert.ok((await list({ repository, search: 'needle' }))[0].matches.length);
  for (const value of ['Example-Org/Repo', 'Example-Org/Repo.Name_10', 'Nobody-Else/No.Hits']) assert.deepEqual(await list({ repository: value }), []);
  for (const value of ['', '   ']) assert.deepEqual(await list({ repository: value }), await list());
  for (const value of ['bad', 'Repo.Name_1', 'https://github.com/owner/repo', 'owner/repo/path', 'owner/../repo', 'owner/.', 'owner/..', 'owner/repo name', ' owner/repo', 'owner/repo ', 'owner/\nrepo', 'owner_/repo', '-owner/repo', 'owner-/repo', 'owner--name/repo', 'a'.repeat(40) + '/repo', 'owner/' + 'a'.repeat(101), 1, {}, ['owner/repo']]) await assert.rejects(list({ repository: value }), error => error.status === 400 && error.message === 'Invalid discovery repository.');
  for (const value of ['Owner/Repo', 'a/.github', 'owner/.hidden', 'a-b/repo_name', 'owner/' + 'a'.repeat(100)]) assert.deepEqual(await list({ repository: value }), []);
  const server = await listen({ sessions, identity: auth, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = (params, actor = 'alice') => fetch(`${origin}/api/sessions?${new URLSearchParams(params)}`, { headers: actor ? { cookie: `c5_session=${actor}` } : {} });
  const http = await request({ ...base, repository, search: ids[1] });
  assert.equal(http.status, 200);
  assert.deepEqual((await http.json()).sessions, match);
  assert.deepEqual((await (await request({ ...base, repository: '  ' })).json()).sessions, await list());
  const invalid = await request({ ...base, repository: 'owner/repo/path' });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'Invalid discovery repository.' });
  assert.equal((await request({ repository }, '')).status, 401);
  assert.equal((await request({ repository }, 'outsider')).status, 403);
  await assert.rejects(sessions.submit(ids[0], 'scratch', 'scratch', alice, 'Other/Repo'), error => error.status === 403);
});

test('A-05 A-07 A-09 A-10 T-08 protected discovery filters before limits and persists creator/participants', async t => {
  const store = new Store(await temporary(t));
  const sessions = new Sessions(store, adapter(), { shared: true, identity });
  const first = (await sessions.create(alice)).id;
  const second = (await sessions.create(bob)).id;
  const empty = (await sessions.create(alice)).id;
  await sessions.submit(first, 'Zulu decision ghp_1234567890abcdefghijklmnopqrstuvwxyz', 'first', alice);
  await sessions.claim(first, bob);
  await sessions.submit(first, 'Bob transcript', 'second', bob);
  await sessions.submit(second, 'Alpha plan', 'third', bob);
  await store.change(first, value => { value.runs[0].events.push({ seq: 1, type: 'progress', text: 'needle-in-transcript' }); });
  const title = (await sessions.list({ search: 'Zulu' }, alice))[0];
  assert.equal(title.id, first);
  assert.equal(title.title, 'Zulu decision [REDACTED]');
  assert.deepEqual(title.creator, alice);
  assert.deepEqual(title.participants, [alice, bob]);
  assert.equal(title.status, 'active');
  assert.equal((await sessions.load(first)).creator.id, 'alice');
  assert.equal((await sessions.list({ creator: 'me' }, bob))[0].id, second);
  assert.deepEqual((await sessions.list({ participant: 'me' }, alice)).map(item => item.id).sort(), [first, empty].sort());
  assert.deepEqual((await sessions.list({ participant: 'me' }, bob)).map(item => item.id).sort(), [first, second].sort());
  assert.equal((await sessions.list({ search: 'needle-in-transcript', limit: 1 }, alice))[0].id, first);
  assert.equal((await sessions.list({ search: 'ghp_', limit: 1 }, alice)).length, 0);
  assert.equal((await sessions.list({ status: 'queued', limit: 1 }, alice))[0].id, first);
  assert.equal((await sessions.list({ status: 'empty', limit: 1 }, alice))[0].id, empty);
  assert.equal((await sessions.list({ status: 'empty' }, alice))[0].title, empty);
  assert.equal((await sessions.list({ from: '2999-01-01' }, alice)).length, 0);
  assert.equal((await sessions.list({ to: '2000-01-01' }, alice)).length, 0);
  assert.equal((await sessions.list({ from: '2000-01-01', to: '2999-01-01' }, alice)).length, 3);
  const ordered = await sessions.list({ sort: 'title', direction: 'asc' }, alice);
  assert.deepEqual(ordered.map(item => item.title).sort((a, b) => a.localeCompare(b)), ordered.map(item => item.title));
  assert.deepEqual((await sessions.list({ sort: 'title', direction: 'desc' }, alice)).map(item => item.id), ordered.map(item => item.id).reverse());
  assert.equal((await sessions.search('needle', { limit: 1 }, alice))[0].id, first);
  assert.equal((await sessions.query({ creator: 'bob' }, alice))[0].id, second);
  await assert.rejects(sessions.list({ sort: 'bad' }, alice), error => error.status === 400);
  await assert.rejects(sessions.list({ limit: 0 }, alice), error => error.status === 400);
  await assert.rejects(sessions.list({ creator: 'me' }), error => error.status === 403);
  await assert.rejects(sessions.search('needle', {}, { id: 'outsider' }), error => error.status === 403);
  await assert.rejects(sessions.query({ participant: 'me' }), error => error.status === 403);
  for (const options of [{ creator: ['alice', 'bob'] }, { participant: { id: 'alice' } }, { search: ['needle'] }, { status: ['active', {}] }]) await assert.rejects(sessions.list(options, alice), error => error.status === 400);
});

test('S5 Sessions creator and participant filters match real GitHub logins and IDs', async t => {
  const store = new Store(await temporary(t));
  const actor = { id: '51274745', login: 'dunalduck0' };
  const sessions = new Sessions(store, adapter(), { shared: true, identity: { admitted: async () => true } });
  const id = (await sessions.create(actor)).id;
  for (const value of ['dunalduck0', 'DUNALDUCK0', '51274745', 'me']) {
    assert.deepEqual((await sessions.query({ creator: value }, actor)).map(item => item.id), [id]);
    assert.deepEqual((await sessions.query({ participant: value }, actor)).map(item => item.id), [id]);
  }
  assert.deepEqual(await sessions.query({ creator: 'different' }, actor), []);
});

test('A-05 A-08 A-10 T-08 protected HTTP search never exposes titles to denied actors', async t => {
  const store = new Store(await temporary(t));
  const roster = [alice, bob];
  const auth = { oauth: {}, async actor(value) { if (!value) throw new ServiceError(401, 'Sign in to continue.'); if (value === 'outsider') throw new ServiceError(403, 'Not admitted.'); return roster.find(item => item.id === value); }, async roster() { return roster; }, async admitted(id) { return roster.some(item => item.id === id); } };
  const sessions = new Sessions(store, adapter(), { shared: true, identity: auth });
  const server = await listen({ sessions, identity: auth, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => server.close());
  const origin = `http://127.0.0.1:${server.address().port}`;
  const id = (await sessions.create(alice)).id;
  await sessions.submit(id, 'private-title-marker', 'r', alice);
  for (const cookie of ['', 'outsider']) {
    const response = await fetch(`${origin}/api/sessions?search=private-title-marker&creator=me`, { headers: cookie ? { cookie: `c5_session=${cookie}` } : {} });
    assert.equal(response.status, cookie ? 403 : 401);
    assert.doesNotMatch(await response.text(), /private-title-marker|sessions/);
  }
  const response = await fetch(`${origin}/api/sessions?search=private-title-marker&creator=me`, { headers: { cookie: 'c5_session=alice' } });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).sessions[0].id, id);
  assert.equal((await fetch(`${origin}/api/sessions?sort=bad`, { headers: { cookie: 'c5_session=alice' } })).status, 400);
});

test('A-05 A-07 A-09 T-08 activity/creation ordering and legacy ownership never infer from claims', async t => {
  const store = new Store(await temporary(t));
  const sessions = new Sessions(store, adapter(), { shared: true, identity });
  const a = (await sessions.create(alice)).id;
  const b = (await sessions.create(bob)).id;
  await store.change(a, value => { value.createdAt = '2020-01-01T00:00:00.000Z'; value.updatedAt = '2024-01-01T00:00:00.000Z'; });
  await store.change(b, value => { value.createdAt = '2021-01-01T00:00:00.000Z'; value.updatedAt = '2023-01-01T00:00:00.000Z'; });
  assert.deepEqual((await sessions.list({ sort: 'created', direction: 'asc' }, alice)).map(item => item.id), [a, b]);
  assert.deepEqual((await sessions.list({ sort: 'created', direction: 'desc' }, alice)).map(item => item.id), [b, a]);
  assert.deepEqual((await sessions.list({ sort: 'activity', direction: 'asc' }, alice)).map(item => item.id), [b, a]);
  assert.deepEqual((await sessions.list({ sort: 'activity', direction: 'desc' }, alice)).map(item => item.id), [a, b]);
  const legacy = (await store.create({ id: 'legacy' })).id;
  await store.change(legacy, value => { value.turnHolder = bob; value.runs.push({ id: 'old-run', task: 'legacy', state: 'stopped', events: [], mode: 'fixture', createdAt: '2022-01-01T00:00:00.000Z' }); });
  const restored = new Sessions(store, adapter(), { shared: true, identity });
  assert.equal((await restored.load(legacy)).creator, undefined);
  assert.deepEqual((await restored.list({ search: 'legacy' }, alice))[0].participants, []);
  assert.equal((await restored.list({ creator: 'bob' }, alice)).some(item => item.id === legacy), false);
});
