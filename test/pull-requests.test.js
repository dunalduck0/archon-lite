import { test } from 'node:test';
import { fixtureStart } from './fixture.js';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { createAgentTools } from '../src/agent/tools/index.js';
import { createAdapter } from '../src/agent/index.js';
import { temporary, waitFor } from './helpers.js';
import { createPRSimulator } from './pr-simulator.js';
import { GitHubPR } from '../src/pull-requests/index.js';

const actor = { id: 'operator', login: 'Standalone operator' };
const alice = { id: 'alice', login: 'Alice' };
const bob = { id: 'bob', login: 'Bob' };
const sha = 'a'.repeat(40);
const args = (requestId = 'r', changes = {}) => ({ requestId, repository: 'owner/repo', base: 'main', head: 'feature', headSha: sha, title: 'Title', ...changes });
const match = (fields = args(), number = 1) => ({ repository: fields.repository, base: fields.base, head: fields.head, headSha: fields.headSha, title: fields.title, ...(Object.hasOwn(fields, 'body') ? { body: fields.body } : {}), number, url: `https://github.com/${fields.repository}/pull/${number}` });
const status = code => error => error.status === code;
const handlers = tools => Object.fromEntries(tools.map(tool => [tool.name, tool.handler]));
const controlled = () => ({ calls: [], select: () => ({ mode: 'fixture' }), start(task, cb, actor, tools) { this.calls.push({ tools }); return { cancel() {} }; } });
const setup = async (t, githubPR, shared = false) => {
  const directory = await temporary(t);
  const adapter = controlled();
  const sessions = new Sessions(new Store(directory), adapter, { githubPR, shared, ...(shared ? { identity: { admitted: async () => true }, policy: [{ id: 'alice', repository: 'owner/repo' }, { id: 'bob', repository: 'owner/repo' }] } : {}) });
  await sessions.init();
  const id = (await sessions.create(shared ? alice : undefined)).id;
  const run = await sessions.submit(id, 'task', undefined, shared ? alice : undefined);
  return { directory, adapter, sessions, id, run, tools: handlers(adapter.calls[0].tools) };
};
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const liveAccount = { id: '51274745', login: 'dunalduck0' };
const liveRepository = 'dunalduck0/archon-lite-arena-c5';
const liveURL = number => `https://github.com/${liveRepository}/pull/${number}`;
const liveValue = (changes = {}) => args('r', { repository: liveRepository, head: 'c5/test', actor: liveAccount, ...changes });
const livePR = (number = 3, changes = {}) => ({ number, title: 'Title', html_url: liveURL(number), base: { ref: 'main', repo: { full_name: liveRepository } }, head: { ref: 'c5/test', sha, repo: { full_name: liveRepository } }, ...changes });
const liveRef = (changes = {}) => ({ ref: 'refs/heads/c5/test', object: { type: 'commit', sha }, ...changes });
const liveFixture = (handler = () => undefined) => {
  const calls = [];
  const github = new GitHubPR({ identity: { credential: async id => ({ token: `token-${id}`, scopes: ['repo'] }) }, fetcher: async (url, options) => {
    calls.push([url, options]);
    const override = await handler(url, options);
    if (override !== undefined) return override;
    if (url.includes('/git/ref/heads/')) return { ok: true, status: 200, json: async () => liveRef() };
    if (url.includes('/check-runs')) return { ok: true, status: 200, json: async () => ({ check_runs: [{ name: 'test', head_sha: sha, status: 'completed', conclusion: 'success' }] }) };
    if (url.includes('/pulls?')) return { ok: true, status: 200, json: async () => [livePR()] };
    return { ok: true, status: 200, json: async () => livePR() };
  } });
  return { github, calls };
};
const liveResponse = (value, status = 200, headers = {}) => ({ ok: status >= 200 && status < 300, status, headers: { get: key => headers[key] }, json: async () => value });

test('production GitHub boundary binds Alice and Bob, exact head and safe failures', async () => {
  const calls = [];
  const account = { id: '51274745', login: 'dunalduck0' };
  const bobAccount = { id: '2', login: 'new-bob' };
  const identity = { credential: async id => ({ token: `token-${id}`, scopes: ['repo'] }) };
  const github = new GitHubPR({ identity, fetcher: async (url, options) => {
    calls.push([url, options]); const payload = url.includes('/git/ref/heads/') ? liveRef() : url.includes('check-runs') ? { check_runs: [{ head_sha: sha, status: 'completed', conclusion: 'success' }] } : url.includes('/pulls?') ? [livePR()] : livePR();
    return { ok: true, status: 200, json: async () => payload };
  } });
  const value = args('r', { repository: 'dunalduck0/archon-lite-arena-c5', head: 'c5/test', actor: account });
  assert.deepEqual(await github.open(value), { number: 3, url: 'https://github.com/dunalduck0/archon-lite-arena-c5/pull/3' });
  assert.equal(calls[0][1].headers.Authorization, 'Bearer token-51274745');
  assert.equal(calls[0][0], `https://api.github.com/repos/${liveRepository}/git/ref/heads/c5%2Ftest`);
  assert.equal(calls[0][1].method, 'GET');
  assert.equal(JSON.parse(calls[1][1].body).head, 'c5/test');
  assert.equal((await github.find(value)).matches[0].number, 3);
  assert.equal((await github.observe({ ...value, number: 3 })).state, 'passing');
  await assert.rejects(github.open({ ...value, headSha: 'b'.repeat(40) }), status(409));
  await assert.rejects(github.open({ ...value, repository: 'wrong/repo' }), status(403));
  await assert.rejects(github.open({ ...value, head: 'main' }), status(403));
  await assert.rejects(github.open({ ...value, base: 'other' }), status(403));
  await assert.rejects(github.find({ ...value, base: 'other' }), status(403));
  await assert.rejects(github.observe({ ...value, base: 'other', number: 3 }), status(403));
  await assert.rejects(github.open({ ...value, actor: bobAccount }), status(403));
  await assert.rejects(github.open({ ...value, actor: { id: 'bob', login: 'dunalduck2' } }), status(403));
  assert.equal(calls.length, 6);
});

test('production GitHub open verifies encoded head before POST and never opens on mismatch or failed verification', async () => {
  const head = 'c5/feature/nested';
  const value = liveValue({ head, headSha: 'd95a8b0abfcdd45d1154de1ee00b5a71e7d7b375' });
  const ref = liveRef({ ref: `refs/heads/${head}`, object: { type: 'commit', sha: value.headSha } });
  const good = liveFixture(url => url.includes('/git/ref/heads/') ? liveResponse(ref) : url.endsWith('/pulls') ? liveResponse(livePR(3, { head: { ref: head, sha: value.headSha } })) : undefined);
  assert.equal((await good.github.open(value)).number, 3);
  assert.deepEqual(good.calls.map(([url, options]) => [url, options.method]), [
    [`https://api.github.com/repos/${liveRepository}/git/ref/heads/c5%2Ffeature%2Fnested`, 'GET'],
    [`https://api.github.com/repos/${liveRepository}/pulls`, 'POST']
  ]);
  assert.equal(JSON.parse(good.calls[1][1].body).head, head);
  for (const [response, expected] of [
    [liveResponse(liveRef({ ref: `refs/heads/${head}`, object: { type: 'commit', sha: 'b'.repeat(40) } })), 409],
    [liveResponse(liveRef({ ref: 'refs/heads/c5/other', object: { type: 'commit', sha: value.headSha } })), 409],
    [liveResponse(liveRef({ ref: `refs/heads/${head}`, object: { type: 'tag', sha: value.headSha } })), 409],
    [liveResponse(liveRef({ object: {} })), 503],
    [liveResponse(null), 503],
    [liveResponse({ message: 'private' }, 404), 404],
    [liveResponse({ message: 'private' }, 503), 503],
    [liveResponse({ message: 'private' }, 302, { location: 'https://example.com/private' }), 503]
  ]) {
    const bad = liveFixture(url => url.includes('/git/ref/heads/') ? response : undefined);
    await assert.rejects(bad.github.open(value), error => error.status === expected && !error.message.includes('private'));
    assert.equal(bad.calls.length, 1);
  }
  const changed = liveFixture(url => url.endsWith('/pulls') ? liveResponse(livePR(3, { head: { sha: 'b'.repeat(40) } })) : undefined);
  await assert.rejects(changed.github.open(liveValue()), status(409));
  assert.equal(changed.calls.filter(([, options]) => options.method === 'POST').length, 1);
});

test('production GitHub restricts Bob to his personal scratch repository and main', async () => {
  const repository = 'dunalduck2/archon-lite-arena-bob';
  const account = { id: 'bob', login: 'dunalduck2' };
  const fixture = liveFixture(url => url.includes('/git/ref/heads/') ? liveResponse(liveRef()) : url.endsWith('/pulls') ? liveResponse({ number: 3, html_url: `https://github.com/${repository}/pull/3`, head: { sha } }) : undefined);
  assert.equal((await fixture.github.open(liveValue({ repository, actor: account }))).url, `https://github.com/${repository}/pull/3`);
  assert.equal(fixture.calls[0][1].headers.Authorization, 'Bearer token-bob');
  for (const changes of [{ repository: liveRepository }, { repository: 'dunalduck2/other' }, { base: 'release' }]) await assert.rejects(fixture.github.open(liveValue({ repository, actor: account, ...changes })), status(403));
  assert.equal(fixture.calls.length, 2);
  const custom = new GitHubPR({ policy: [{ id: 'new-bob', repository }] });
  assert.equal(custom.policy.repository({ id: 'new-bob' }), repository);
  assert.equal(custom.policy.allows({ id: 'new-bob' }, 'dunalduck2/other'), false);
});

test('production GitHub find refuses redirects, malformed or unsafe links and ambiguous matches without absence', async () => {
  for (const [response, expected] of [
    [liveResponse([livePR()], 302, { location: 'https://example.com/private' }), 503],
    [liveResponse([livePR()], 307, { location: 'https://api.github.com/redirected' }), 503],
    [liveResponse({ message: 'private' }, 503), 503],
    [liveResponse({ message: 'private' }, 404), 503],
    [liveResponse({ message: 'private' }), 503],
    [liveResponse([null]), 503],
    [liveResponse([livePR(3, { html_url: 'https://github.com.evil.test/dunalduck0/archon-lite-arena-c5/pull/3' })]), 409],
    [liveResponse([livePR(3, { html_url: `${liveURL(3)}?token=private` })]), 409],
    [liveResponse([livePR(3, { html_url: liveURL(4) })]), 409],
    [liveResponse([livePR(3, { number: '3' })]), 409],
    [liveResponse([livePR(3), livePR(4)]), 409],
    [liveResponse([livePR(3), livePR(3)]), 409],
    [liveResponse([livePR(3, { base: { ref: 'other' } })]), 409],
    [liveResponse([livePR(3, { head: { ref: 'c5/other', sha } })]), 409],
    [liveResponse([livePR(3, { base: { repo: { full_name: 'foreign/repo' } } })]), 409],
    [liveResponse([livePR(3, { head: { sha, repo: { full_name: 'foreign/repo' } } })]), 409],
    [liveResponse([livePR(3, { head: { sha: 'invalid' } })]), 503],
    [liveResponse([livePR(3, { title: 5 })]), 503],
    [liveResponse([], 200, { link: `<https://api.github.com/other>; rel="next"` }), 503]
  ]) {
    const fixture = liveFixture(url => url.includes('/pulls?') ? response : undefined);
    await assert.rejects(fixture.github.find(liveValue()), error => error.status === expected && !error.message.includes('private'));
    assert.equal(fixture.calls.length, 1);
  }
  const empty = liveFixture(url => url.includes('/pulls?') ? liveResponse([]) : undefined);
  assert.deepEqual(await empty.github.find(liveValue()), { matches: [] });
  assert.equal(empty.calls[0][1].redirect, 'manual');
  const exact = liveFixture(url => url.includes('/pulls?') ? liveResponse([livePR(3, { title: 'Other' }), livePR(4)]) : undefined);
  assert.deepEqual((await exact.github.find(liveValue())).matches.map(item => item.number), [4]);
  const absent = liveFixture(url => url.includes('/pulls?') ? liveResponse([livePR(3, { body: '' })]) : undefined);
  assert.equal((await absent.github.find(liveValue())).matches.length, 1);
  assert.equal((await absent.github.find(liveValue({ body: 'different' }))).matches.length, 0);
});

test('S8B GitHub status retains distinct review IDs and commits for current and stale feedback', async () => {
  let id = 2;
  const fixture = liveFixture(url => {
    if (url.includes('/reviews?')) return liveResponse([{ id, user: { login: 'reviewer' }, state: 'CHANGES_REQUESTED', commit_id: sha, body: 'same wording' }]);
    if (url.includes('/requested_reviewers')) return liveResponse({ users: [], teams: [] });
  });
  const first = await fixture.github.status(liveValue());
  assert.equal(first.reviews[0].id, '2'); assert.equal(first.reviews[0].headSha, sha);
  id = 3;
  const second = await fixture.github.status(liveValue());
  assert.equal(second.reviews[0].id, '3'); assert.equal(second.reviews[0].headSha, sha);
  assert.equal(first.reviews[0].id, '2');
});

test('production GitHub observation only uses the linked exact SHA and never carries stale green', async () => {
  const value = { ...liveValue(), number: 3 };
  for (const [runs, expected] of [
    [[{ head_sha: sha, status: 'completed', conclusion: 'success' }], 'passing'],
    [[{ head_sha: sha, status: 'in_progress', conclusion: null }], 'pending'],
    [[{ head_sha: sha, status: 'completed', conclusion: 'failure' }], 'failing'],
    [[{ head_sha: sha, status: 'completed', conclusion: 'success' }, { head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'failure' }], 'passing'],
    [[{ head_sha: 'b'.repeat(40), status: 'completed', conclusion: 'success' }], 'unknown'],
    [[{ head_sha: sha, status: 'completed', conclusion: null }], 'unknown'],
    [[{ head_sha: sha, status: 'completed', conclusion: 'unexpected' }], 'unknown'],
    [[{ head_sha: sha, status: 'completed', conclusion: 'success' }, { head_sha: sha, status: 'queued', conclusion: null }], 'pending'],
    [[], 'unknown']
  ]) {
    const fixture = liveFixture(url => url.includes('/check-runs') ? liveResponse({ check_runs: runs }) : undefined);
    assert.deepEqual(await fixture.github.observe(value), { state: expected, ci: expected, headSha: sha });
    assert.equal(fixture.calls[1][0], `https://api.github.com/repos/${liveRepository}/commits/${sha}/check-runs?per_page=100`);
  }
  let changed = false;
  const changing = liveFixture(url => url.endsWith('/pulls/3') ? liveResponse(livePR(3, changed ? { head: { sha: 'b'.repeat(40) } } : {})) : undefined);
  assert.equal((await changing.github.observe(value)).ci, 'passing');
  changed = true;
  assert.deepEqual(await changing.github.observe(value), { state: 'head_changed', headSha: 'b'.repeat(40) });
  assert.equal(changing.calls.filter(([url]) => url.includes('/check-runs')).length, 1);
  for (const payload of [{}, { check_runs: null }, { check_runs: [null] }]) {
    const fixture = liveFixture(url => url.includes('/check-runs') ? liveResponse(payload) : undefined);
    await assert.rejects(fixture.github.observe(value), status(503));
  }
});

test('M-08 real GitHub Bob no-CI stays unknown and missing grant/API/redaction are safe', async t => {
  const repository = 'dunalduck2/archon-lite-arena-bob';
  const account = { id: 'bob', login: 'dunalduck2' };
  const calls = [];
  const github = new GitHubPR({ identity: { credential: async id => id === 'missing' ? undefined : { token: `token-${id}`, scopes: ['repo'] } }, fetcher: async (url, options) => {
    calls.push([url, options]);
    if (url.endsWith('/pulls/3')) return liveResponse({ state: 'open', head: { sha } });
    if (url.includes('/reviews')) return liveResponse([]);
    if (url.includes('/requested_reviewers')) return liveResponse({ users: [], teams: [] });
    if (url.includes('/check-runs')) return liveResponse({ check_runs: [{ name: 'test', head_sha: sha, status: 'completed', conclusion: 'success' }] });
    throw new Error(url);
  } });
  const value = liveValue({ repository, actor: account, number: 3 });
  assert.deepEqual(await github.observe(value), { state: 'unknown', ci: 'unknown', headSha: sha });
  assert.equal((await github.status(value)).ci, 'unknown');
  assert.equal((await github.status(value)).checks.length, 0);
  assert.equal(calls.some(([url]) => url.includes('/check-runs')), false);
  assert.ok(calls.every(([, options]) => options.headers.Authorization === 'Bearer token-bob'));
  await assert.rejects(github.status({ ...value, actor: { id: 'missing', login: 'dunalduck2' } }), error => error.status === 503 && !error.message.includes('token'));
  const c = await setup(t, { open: async fields => match(fields), status: async () => ({ state: 'open', headSha: sha, ci: 'passing', checks: [{ name: 'private failure', state: 'passing' }] }) });
  const linked = await c.tools.pr_open(args());
  c.sessions.redactor = async text => { if (text === 'private failure') throw new Error('private token'); return text; };
  await assert.rejects(c.tools.pr_status({ intentId: linked.id }), error => error.status === 503 && error.message === 'Content redaction unavailable.');
  assert.equal((await c.sessions.store.prRead(c.id))[0].lifecycle, undefined);
  c.sessions.redactor = undefined; c.sessions.store.redactor = undefined;
  await assert.rejects(c.tools.pr_status({ intentId: 'missing' }), status(404));
});

test('T-16 standalone lost response commits pending before dispatch and reconciles exact match once', async t => {
  let opened = 0; let found = 0; let lose = true;
  const calls = [];
  let sessions;
  const githubPR = {
    async open(fields) {
      opened++; calls.push(['open', fields]);
      const raw = await sessions.store.prRead(sessions.id);
      assert.equal(raw[0].state, 'pending');
      assert.equal(raw[0].id, fields.intentId);
      if (lose) { lose = false; throw new Error('private response lost'); }
      return match(fields);
    },
    async find(fields) { found++; calls.push(['find', fields]); return { matches: [match(fields)] }; }
  };
  const context = await setup(t, githubPR); sessions = context.sessions; sessions.id = context.id;
  assert.equal(context.adapter.calls[0].tools.some(tool => tool.name === 'pr_open'), true);
  const first = await context.tools.pr_open(args());
  assert.equal(first.state, 'pending'); assert.equal(first.pr, undefined);
  assert.equal((await sessions.load(context.id)).pullRequests, undefined);
  const disk = await readFile(join(context.directory, 'sessions', `${context.id}.json`), 'utf8');
  assert.equal(disk.includes('private response lost'), false);
  const [a, b] = await Promise.all([context.tools.pr_open(args()), context.tools.pr_open(args())]);
  assert.equal(a.id, b.id); assert.equal(a.id, first.id); assert.equal(a.state, 'linked');
  assert.equal(a.pr.number, 1); assert.equal(a.pr.url, 'https://github.com/owner/repo/pull/1');
  assert.equal(opened, 1); assert.equal(found, 1); assert.deepEqual(a.actor, actor);
  assert.equal(a.runId, context.run.id); assert.equal(a.headSha, sha);
  assert.deepEqual(calls.map(call => call[0]), ['open', 'find']);
  const restored = new Sessions(new Store(context.directory), controlled(), { githubPR });
  await restored.init(); restored.id = context.id;
  const fresh = handlers(createAgentTools({ sessions: restored, sessionId: context.id, runId: context.run.id, actor }));
  assert.equal((await fresh.pr_open(args())).id, a.id);
  assert.equal((await fresh.pr_open(args())).pr.number, 1);
  assert.equal(opened, 1); assert.equal(found, 1);
});

test('T-16 absence retries explicitly, lookup ambiguity/conflicts and owned association never blind-open', async t => {
  let mode = 'lost'; let opens = 0; let finds = 0;
  const githubPR = {
    async open(fields) { opens++; if (mode === 'lost') throw new Error('lost'); return match(fields, fields.requestId === 'different' ? 2 : 1); },
    async find(fields) {
      finds++;
      if (mode === 'missing') return { matches: [] };
      if (mode === 'multiple') return { matches: [match(fields), match(fields, 2)] };
      if (mode === 'disagree') return { matches: [match(fields, 1), match({ ...fields, title: 'different' }, 2)] };
      if (mode === 'unavailable') throw new Error('private');
      if (mode === 'invalid') return { matches: [match(fields, 1)] };
      return { matches: [match(fields)] };
    }
  };
  const c = await setup(t, githubPR);
  assert.equal((await c.tools.pr_open(args())).state, 'pending');
  mode = 'unavailable';
  await assert.rejects(c.tools.pr_open(args()), status(503));
  mode = 'multiple';
  await assert.rejects(c.tools.pr_open(args()), status(409));
  assert.equal((await c.sessions.store.prRead(c.id))[0].state, 'blocked');
  mode = 'disagree';
  await assert.rejects(c.tools.pr_open(args()), status(409));
  mode = 'missing';
  assert.equal((await c.tools.pr_open(args())).state, 'linked');
  assert.equal(opens, 2); assert.equal(finds, 4);
  const other = args('other', { head: 'different' });
  mode = 'invalid';
  await assert.rejects(c.tools.pr_open(other), status(409));
  assert.equal((await c.sessions.store.prRead(c.id)).length, 2);
  assert.equal((await c.sessions.store.prRead(c.id))[1].pr, undefined);
  mode = 'normal';
  const independent = await c.tools.pr_open(args('different', { head: 'another' }));
  assert.equal(independent.state, 'linked');
  assert.equal((await c.tools.pr_open(args())).pr.number, 1);
});

test('T-16 validates exact fields, original digest, scope, actor and stale generation', async t => {
  const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
  const secret2 = 'ghp_abcdefghijklmnopqrstuvwxyz1234567890';
  let number = 0;
  const c = await setup(t, { open: async fields => match(fields, ++number) });
  for (const change of [{ headSha: 'a'.repeat(39) }, { headSha: 'g'.repeat(40) }, { headSha: 42 }, { repository: 'bad' }, { base: '' }, { head: 'a b' }, { title: '' }, { title: 'x'.repeat(121) }, { body: 3 }, { requestId: 'bad id' }]) await assert.rejects(c.tools.pr_open(args('r', change)), status(400));
  for (const key of ['actor', 'author', 'actorId', 'sessionId', 'runId', 'generation', 'operation', 'sql']) await assert.rejects(c.tools.pr_open({ ...args(), [key]: 'foreign' }), status(403));
  const first = await c.tools.pr_open(args('r', { title: `Title ${secret}`, body: secret }));
  assert.equal(first.title, 'Title [REDACTED]'); assert.equal(first.body, '[REDACTED]');
  assert.equal(first.fieldsHash, undefined);
  assert.equal(JSON.stringify(await c.sessions.store.prRead(c.id)).includes(secret), false);
  for (const change of [{ title: `Title ${secret2}`, body: secret }, { title: `Title ${secret}`, body: secret2 }, { title: `Title ${secret}` }, { title: `Title ${secret}`, body: '' }]) await assert.rejects(c.tools.pr_open(args('r', change)), status(409));
  const absent = await c.tools.pr_open(args('absent'));
  await assert.rejects(c.tools.pr_open(args('absent', { body: '' })), status(409));
  assert.equal(absent.body, undefined);
  const empty = await c.tools.pr_open(args('empty', { body: '' }));
  await assert.rejects(c.tools.pr_open(args('empty')), status(409));
  assert.equal(empty.body, '');
  await c.sessions.stop(c.id, c.run.id);
  await assert.rejects(c.tools.pr_open(args('stale')), status(409));
  await c.sessions.resume(c.id, c.run.id);
  const resumed = handlers(c.adapter.calls[1].tools);
  assert.equal((await resumed.pr_open(args('r', { title: `Title ${secret}`, body: secret }))).id, first.id);
  await assert.rejects(c.tools.pr_open(args('r', { title: `Title ${secret}`, body: secret })), status(409));
});

test('T-16 locks across dispatch, fences late responses and safely handles adapter/redaction/storage failures', async t => {
  const waiting = deferred(); const entered = deferred(); let calls = 0;
  const githubPR = { async open(fields) { calls++; entered.resolve(); await waiting.promise; return match(fields); }, async find() { return []; } };
  const c = await setup(t, githubPR);
  const first = c.tools.pr_open(args());
  await entered.promise;
  const second = c.tools.pr_open(args());
  await c.sessions.stop(c.id, c.run.id);
  waiting.resolve();
  await assert.rejects(first, status(409)); await assert.rejects(second, status(409));
  assert.equal(calls, 1);
  assert.equal((await c.sessions.store.prRead(c.id))[0].state, 'pending');
  await c.sessions.resume(c.id, c.run.id);
  const resumed = handlers(c.adapter.calls[1].tools);
  assert.equal((await resumed.pr_open(args())).state, 'linked');
  const empty = await setup(t);
  await assert.rejects(empty.tools.pr_open(args()), status(503));
  assert.equal((await empty.sessions.store.prRead(empty.id)).length, 0);
  const redacted = await setup(t, { open: async fields => match(fields) });
  redacted.sessions.redactor = async text => { if (text === 'private') throw new Error('private'); return text; };
  redacted.sessions.store.redactor = redacted.sessions.redactor;
  await assert.rejects(redacted.tools.pr_open(args('redact', { title: 'private' })), error => error.status === 503 && !error.message.includes('private'));
  redacted.sessions.redactor = undefined; redacted.sessions.store.redactor = undefined;
  const write = redacted.sessions.store.io.writeFile;
  redacted.sessions.store.io.writeFile = async () => { throw new Error('private'); };
  await assert.rejects(redacted.tools.pr_open(args('write')), error => error.status === 503 && !error.message.includes('private'));
  redacted.sessions.store.io.writeFile = write;
  assert.equal((await redacted.sessions.store.prRead(redacted.id)).length, 0);
});

test('T-16 exclusive PR ownership across runs/sessions and shared original actor; no live imports', async t => {
  let calls = 0;
  const githubPR = { async open(fields) { calls++; return match(fields); } };
  const c = await setup(t, githubPR, true);
  assert.deepEqual((await c.tools.pr_open(args())).actor, alice);
  const foreign = (await c.sessions.create(bob)).id;
  const bobRun = await c.sessions.submit(foreign, 'foreign', undefined, bob);
  const bobTools = handlers(c.adapter.calls[1].tools);
  await assert.rejects(bobTools.pr_open(args('same')), status(409));
  assert.equal(calls, 1);
  await c.sessions.claim(c.id, bob);
  const next = await c.sessions.submit(c.id, 'queued', undefined, bob);
  assert.equal(next.state, 'queued');
  await c.sessions.stop(c.id, c.run.id, alice);
  const nextTools = handlers(c.adapter.calls[2].tools);
  await assert.rejects(nextTools.pr_open(args('r')), status(409));
  assert.equal(bobRun.author.id, 'bob');
  const source = await readFile(new URL('../src/pull-requests/index.js', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /@github|https\.request/);
  assert.match(source, /fetcher = fetch/);
});

test('T-16 Fixture and SDK register pr_open, ordinary runs do not invoke it', async t => {
  let config; let calls = 0;
  const sdk = { async start() {}, async createSession(value) { config = value; return { async sendAndWait() {
    const tools = handlers(config.tools);
    const result = await tools.pr_open(args());
    return { data: { content: result.state } };
  } }; } };
  const githubPR = { async open(fields) { calls++; return match(fields); } };
  const sessions = new Sessions(new Store(await temporary(t)), createAdapter({ mode: 'sdk', sdk }), { githubPR });
  const id = (await sessions.create()).id; await sessions.submit(id, 'ordinary');
  await waitFor(async () => ['completed', 'failed'].includes((await sessions.load(id)).runs[0].state), 15000);
  assert.equal((await sessions.load(id)).runs[0].state, 'completed', (await sessions.load(id)).runs[0].reason);
  assert.equal(config.availableTools.includes('custom:pr_open'), true); assert.equal(calls, 1);
  assert.deepEqual(config.onPermissionRequest({ kind: 'custom-tool', toolName: 'pr_open' }), { kind: 'approve-once' });
  assert.deepEqual(config.onPermissionRequest({ kind: 'custom-tool', toolName: 'shell' }), { kind: 'reject' });
  const fixture = new Sessions(new Store(await temporary(t)), createAdapter({ mode: 'fixture', fixture: fixtureStart, fixtureDelay: 60 }), { githubPR });
  const fid = (await fixture.create()).id;
  await fixture.submit(fid, `fixture:tools [{"name":"pr_open","args":${JSON.stringify(args())}}]`);
  await waitFor(async () => ['completed', 'failed'].includes((await fixture.load(fid)).runs[0].state), 15000);
  assert.equal((await fixture.load(fid)).runs[0].state, 'completed', (await fixture.load(fid)).runs[0].reason); assert.equal(calls, 2);
  assert.equal((await fixture.load(fid)).runs[0].events.at(-1).text.includes('linked'), true);
});

test('T-16 independent simulator survives disk recovery, reconciles only pending, and never restarts execution', async t => {
  const simulator = createPRSimulator();
  simulator.state.loss = true;
  const c = await setup(t, simulator);
  assert.equal((await c.tools.pr_open(args())).state, 'pending');
  assert.equal(simulator.state.calls.length, 1);
  simulator.state.lookup = 'unavailable';
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: simulator });
  await restored.init();
  assert.equal((await restored.store.prRead(c.id))[0].state, 'pending');
  assert.equal((await restored.load(c.id)).runs[0].state, 'interrupted');
  assert.equal(restored.adapter.calls.length, 0);
  simulator.state.lookup = 'absence';
  await restored.init();
  assert.equal(simulator.state.calls.filter(call => call.operation === 'open').length, 1);
  assert.equal((await restored.store.prRead(c.id))[0].state, 'pending');
  simulator.state.lookup = 'normal';
  await restored.init();
  assert.equal((await restored.store.prRead(c.id))[0].state, 'linked');
  assert.equal(simulator.state.calls.filter(call => call.operation === 'open').length, 1);
  assert.equal(restored.adapter.calls.length, 0);
  const fresh = handlers(createAgentTools({ sessions: restored, sessionId: c.id, runId: c.run.id, actor }));
  assert.equal((await fresh.pr_open(args())).pr.number, 1);
});

test('T-16 standalone recovery uses private digest for redacted originals and refuses unsafe links', async t => {
  const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
  const simulator = createPRSimulator();
  simulator.state.loss = true;
  const c = await setup(t, simulator);
  assert.equal((await c.tools.pr_open(args('s', { title: secret, body: secret }))).state, 'pending');
  const restored = new Sessions(new Store(c.directory), controlled(), { githubPR: simulator });
  await restored.init();
  const entry = (await restored.store.prRead(c.id))[0];
  assert.equal(entry.state, 'linked'); assert.equal(entry.title, '[REDACTED]'); assert.equal(entry.body, '[REDACTED]');
  assert.equal(simulator.state.calls.filter(call => call.operation === 'open').length, 1);
  assert.equal(JSON.stringify(simulator.state.calls).includes(secret), false);
  assert.equal(JSON.stringify(simulator.state.entries).includes(secret), false);
  assert.equal(JSON.stringify([...simulator.state.entries.values()]).includes(secret), false);
  const unsafe = await setup(t, { open: async () => ({ number: 1, url: 'https://github.com/owner/repo/pull/1?token=private' }) });
  await assert.rejects(unsafe.tools.pr_open(args()), status(409));
  assert.equal((await unsafe.sessions.store.prRead(unsafe.id))[0].pr, undefined);
});

test('T-16 redacts external inputs and legacy reads and fences revocation before retry', async t => {
  const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
  let external; let lose = true; let admitted = true;
  const githubPR = { async open(fields) { external = fields; if (lose) { lose = false; throw new Error('lost'); } return match(fields); }, async find(fields) { external = fields; admitted = false; return []; } };
  const c = await setup(t, githubPR, true);
  c.sessions.identity.admitted = async () => admitted;
  const first = await c.tools.pr_open(args('secret', { title: secret, body: secret }));
  assert.equal(first.state, 'pending');
  assert.equal(external.title, '[REDACTED]'); assert.equal(external.body, '[REDACTED]');
  assert.equal(external.fieldsHash, undefined);
  await assert.rejects(c.tools.pr_open(args('secret', { title: secret, body: secret })), status(403));
  assert.equal(external.fieldsHash, undefined);
  const other = await setup(t, { open: async fields => match(fields) });
  await assert.rejects(other.tools.pr_open(args('dot', { repository: 'owner/..' })), status(400));
  await assert.rejects(other.tools.pr_open(args('dot', { repository: 'owner/.' })), status(400));
  await assert.rejects(other.tools.pr_open(args('dot', { repository: 'owner/.repo' })), status(400));
  assert.equal((await other.tools.pr_open(args('special', { repository: 'owner/.github' }))).repository, 'owner/.github');
  const store = other.sessions.store;
  await store.io.writeFile(store.prPath(), JSON.stringify([{ sessionId: other.id, title: secret, body: secret }]));
  const read = await store.prRead(other.id);
  assert.equal(read[0].title, '[REDACTED]'); assert.equal(read[0].body, '[REDACTED]');
  assert.equal(read[0].fieldsHash, undefined);
  await store.io.writeFile(store.prPath(), '{}');
  await assert.rejects(store.prRead(other.id), status(503));
});

test('T-16 pending ownership prevents another session from claiming a lost PR', async t => {
  const simulator = createPRSimulator();
  simulator.state.loss = true;
  const c = await setup(t, simulator, true);
  assert.equal((await c.tools.pr_open(args())).state, 'pending');
  const foreign = (await c.sessions.create(bob)).id;
  await c.sessions.submit(foreign, 'foreign', undefined, bob);
  const bobTools = handlers(c.adapter.calls[1].tools);
  await assert.rejects(bobTools.pr_open(args('foreign')), status(409));
  assert.equal(simulator.state.calls.filter(call => call.operation === 'open').length, 1);
  assert.equal((await c.sessions.store.prRead(c.id))[0].pr, undefined);
});
