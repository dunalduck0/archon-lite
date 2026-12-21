import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as ubuntu from '../scripts/ubuntu.js';
import { readFile } from 'node:fs/promises';
const { observationQuery, memoryObservationQuery } = ubuntu;

const a = '12345678-1234-4234-8234-123456789abc';
const b = '87654321-4321-4321-8321-cba987654321';

const followId = 'c5-78dc4bdcc6094e38b08bc9308f4ac5b0';
const mainSha = '1'.repeat(40);
const headSha = '2'.repeat(40);
const otherSha = '3'.repeat(40);
const alice = { id: '51274745', login: 'dunalduck0' };
const bob = { id: '371530974', login: 'dunalduck2' };
const aliceRepo = 'dunalduck0/archon-lite-arena-c5';
const bobRepo = 'dunalduck2/archon-lite-arena-bob';
const followInput = (account = 'alice', head = 'c5/new', sha = headSha) => ({ [`${account}`]: { head, sha } });
function githubFixture({ repository = aliceRepo, refs = [], history = {}, comparison = {}, status = {}, target = {}, accounts = {} } = {}) {
  const calls = [];
  const github = {
    async request(token, path, options = {}) {
      calls.push({ token, path, options });
      assert.equal(token, 'test-grant');
      assert.equal(options.read, true);
      assert.equal(options.method || 'GET', 'GET');
      const route = new URL(path, 'https://api.github.com');
      const pathname = route.pathname;
      const owner = repository.split('/')[0];
      if (pathname === `/repos/${repository}`) return { data: { full_name: repository, default_branch: 'main', owner: { login: owner }, ...target } };
      if (pathname === `/repos/${repository}/git/ref/heads/main`) return { data: { ref: 'refs/heads/main', object: { type: 'commit', sha: mainSha } } };
      if (pathname === `/repos/${repository}/git/matching-refs/heads/c5/`) return { data: refs, link: accounts.link };
      if (pathname.startsWith(`/repos/${repository}/git/ref/heads/`)) {
        const head = decodeURIComponent(pathname.slice(`/repos/${repository}/git/ref/heads/`.length));
        const value = refs.find(item => item.ref === `refs/heads/${head}`);
        if (!value) throw new Error('ref unavailable');
        return { data: value };
      }
      if (pathname.startsWith(`/repos/${repository}/compare/`)) return { data: { status: 'ahead', ahead_by: 2, behind_by: 0, ...comparison } };
      if (pathname === `/repos/${repository}/pulls`) {
        const head = route.searchParams.get('head').slice(owner.length + 1);
        return { data: history[head] || [] };
      }
      throw new Error(`Unexpected GitHub path ${pathname}`);
    },
    async status(value, exact) {
      calls.push({ status: value, exact });
      assert.equal(exact, true);
      return status[value.number] || { state: 'open', headSha: value.headSha, ci: repository === aliceRepo ? 'passing' : 'unknown', checks: repository === aliceRepo ? [{ name: 'test', state: 'passing', required: true, headSha: value.headSha }] : [], reviews: repository === aliceRepo ? [{ state: 'APPROVED', headSha: value.headSha }] : [], reviewRequests: [], gateBlockers: [], mergeable: true, mergeableState: 'clean' };
    }
  };
  return { github, calls };
}
const ref = (head = 'c5/new', sha = headSha) => ({ ref: `refs/heads/${head}`, object: { type: 'commit', sha } });
const pr = (number, head = 'c5/new', sha = headSha, repository = aliceRepo) => ({ number, state: 'open', html_url: `https://github.com/${repository}/pull/${number}`, head: { ref: head, sha, repo: { full_name: repository } }, base: { ref: 'main', repo: { full_name: repository } } });

test('M-20 follow preflight flags are explicit, owned and independent of M-13 live status', () => {
  assert.throws(() => ubuntu.followPreflightOptions([]), /--id/);
  assert.throws(() => ubuntu.followPreflightOptions(['--id', 'other']), /deployment ID/);
  assert.deepEqual(ubuntu.followPreflightOptions(['--follow-preflight', '--id', followId]), { id: followId });
  assert.deepEqual(ubuntu.followPreflightOptions(['--id', followId, '--bob-head', 'c5/existing/nested', '--bob-sha', headSha]), { id: followId, bob: { head: 'c5/existing/nested', sha: headSha } });
  for (const args of [['--alice-head', 'main', '--alice-sha', headSha], ['--bob-head', 'c5/no-sha'], ['--alice-head', 'c5/x', '--alice-sha', 'bad'], ['--refresh'], ['--restart'], ['--session', a], ['--browser-timeout', '1000']]) assert.throws(() => ubuntu.followPreflightOptions(['--id', followId, ...args]), /head|SHA|Unsupported/);
});

test('M-20 stored DEVICE expiry is explicit per account, read-only and never leaked', () => {
  const now = Date.parse('2026-12-21T03:30:00Z');
  const grants = new Map([[alice.id, { expiryKnown: true, expiresAt: '2026-12-21T03:23:26.969Z', token: 'secret-alice' }], [bob.id, { expiryKnown: true, expiresAt: '2026-12-21T03:24:30.221Z', token: 'secret-bob' }]]);
  const cipher = { open: encrypted => { assert.ok(grants.has(encrypted)); return grants.get(encrypted); } };
  const values = [alice, bob].map(account => ubuntu.followGrantState(account.id, cipher, now));
  assert.deepEqual(values, [{ state: 'expired', expiresAt: '2026-12-21T03:23:26.969Z' }, { state: 'expired', expiresAt: '2026-12-21T03:24:30.221Z' }]);
  assert.equal(ubuntu.followGrantState(null, cipher, now).state, 'missing');
  assert.equal(ubuntu.followGrantState('invalid', cipher, now).state, 'invalid');
  assert.equal(ubuntu.followGrantState(alice.id, cipher, Date.parse('2026-12-21T03:00:00Z')).state, 'valid');
  assert.doesNotMatch(JSON.stringify(values), /secret|token/);
  const valid = ubuntu.followGrantState(alice.id, cipher, Date.parse('2026-12-21T03:00:00Z'));
  assert.equal(ubuntu.followGrantFailure(valid, { status: 503 }, now).state, 'expired');
  assert.equal(ubuntu.followGrantFailure(valid, { status: 403, message: 'GitHub authorization expired; sign in again.' }, Date.parse('2026-12-21T03:00:00Z')).state, 'expired');
  assert.equal(ubuntu.followGrantFailure(valid, { status: 503 }, Date.parse('2026-12-21T03:00:00Z')).state, 'unavailable');
  grants.set(alice.id, { expiresAt: '2026-12-21T03:23:26.969Z', token: 'secret-alice' });
  assert.deepEqual(ubuntu.followGrantState(alice.id, cipher, now), { state: 'valid' });
  assert.deepEqual(ubuntu.followGrantFailure({ state: 'valid' }, { status: 401 }), { state: 'rejected', status: 401 });
});

test('M-20 explicit heads are existing exact SHA, ahead of main and unused without a PR', async () => {
  const fixture = githubFixture({ refs: [ref()] });
  const result = await ubuntu.followScratch({ github: fixture.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false });
  assert.equal(result.main, mainSha);
  assert.deepEqual(result.heads, [{ head: 'c5/new', sha: headSha, aheadBy: 2, behindBy: 0, history: [], policy: { required: true, state: 'unused', ci: 'unknown', blockers: [] }, eligible: true }]);
  assert.ok(fixture.calls.some(item => item.path?.includes('/compare/')));
  assert.ok(!fixture.calls.some(item => item.path?.includes('/matching-refs')));
  assert.ok(!fixture.calls.some(item => item.status));
});

test('M-20 enumerates owned c5 heads only, rejects wrong owner/main and stale supplied SHA', async () => {
  const fixture = githubFixture({ repository: bobRepo, refs: [ref(), ref('c5/second', otherSha), ref('other/foreign', otherSha)] });
  const result = await ubuntu.followScratch({ github: fixture.github, token: 'test-grant', account: bob, repository: bobRepo, enumerate: true });
  assert.deepEqual(result.heads.map(item => item.head), ['c5/new', 'c5/second']);
  assert.ok(result.heads.every(item => item.eligible && item.policy.ci === 'unknown'));
  await assert.rejects(ubuntu.followScratch({ github: fixture.github, token: 'test-grant', account: bob, repository: bobRepo, supplied: { head: 'c5/new', sha: otherSha }, enumerate: false }), /SHA mismatch/);
  for (const target of [{ owner: { login: 'wrong' } }, { default_branch: 'master' }, { full_name: 'wrong/repo' }]) {
    const wrong = githubFixture({ repository: bobRepo, target });
    await assert.rejects(ubuntu.followScratch({ github: wrong.github, token: 'test-grant', account: bob, repository: bobRepo, enumerate: false }), /scratch target/);
  }
});

test('M-20 PR history excludes #3/#5 and consumed heads while Alice gates and Bob no-CI stay distinct', async () => {
  const historical = 'dunalduck0/archon-lite-arena';
  const fixture = githubFixture({ repository: historical, refs: [ref()], history: { 'c5/new': [pr(3, 'c5/new', headSha, historical), pr(5, 'c5/new', headSha, historical)] } });
  const legacy = await ubuntu.followScratch({ github: fixture.github, token: 'test-grant', account: alice, repository: historical, supplied: followInput().alice, enumerate: false, legacy: true });
  assert.equal(legacy.heads[0].eligible, false);
  assert.deepEqual(legacy.heads[0].history, [{ number: 3, state: 'open', legacy: true }, { number: 5, state: 'open', legacy: true }]);
  assert.equal(fixture.calls.some(item => item.status), false);
  const failing = githubFixture({ refs: [ref()], history: { 'c5/new': [pr(7)] }, status: { 7: { state: 'open', headSha, ci: 'failing', checks: [{ name: 'test', state: 'failing', required: true, headSha }], reviews: [{ state: 'COMMENTED', headSha }], reviewRequests: [], gateBlockers: ['checks_failing', 'review_unknown', 'branch_behind'], mergeable: true, mergeableState: 'behind' } } });
  const result = await ubuntu.followScratch({ github: failing.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false });
  assert.equal(result.heads[0].eligible, false);
  assert.equal(result.heads[0].consumed, true);
  assert.deepEqual(result.heads[0].policy.blockers, ['checks_failing', 'review_unknown', 'branch_behind']);
  const passing = githubFixture({ refs: [ref()], history: { 'c5/new': [pr(8)] } });
  const pass = await ubuntu.followScratch({ github: passing.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false });
  assert.deepEqual(pass.heads[0].policy.blockers, []);
  assert.equal(pass.heads[0].policy.state, 'open');
  const bobFixture = githubFixture({ repository: bobRepo, refs: [ref()], history: { 'c5/new': [pr(3, 'c5/new', headSha, bobRepo)] } });
  const bobResult = await ubuntu.followScratch({ github: bobFixture.github, token: 'test-grant', account: bob, repository: bobRepo, supplied: followInput('bob').bob, enumerate: false });
  assert.equal(bobResult.heads[0].policy.ci, 'unknown');
  assert.deepEqual(bobResult.heads[0].policy.blockers, []);
  assert.equal(bobResult.heads[0].history[0].legacy, false);
  assert.equal(bobResult.heads[0].consumed, true);
});

test('M-20 no candidate, main-only heads, changed PR SHA and incomplete history fail closed', async () => {
  const empty = githubFixture({ refs: [] });
  assert.deepEqual((await ubuntu.followScratch({ github: empty.github, token: 'test-grant', account: alice, repository: aliceRepo, enumerate: true })).heads, []);
  const same = githubFixture({ refs: [ref()], comparison: { status: 'identical', ahead_by: 0, behind_by: 0 } });
  const result = await ubuntu.followScratch({ github: same.github, token: 'test-grant', account: alice, repository: aliceRepo, enumerate: true });
  assert.equal(result.heads[0].eligible, false);
  assert.equal(result.heads[0].reason, 'not_ahead');
  const changed = githubFixture({ refs: [ref()], history: { 'c5/new': [pr(8, 'c5/new', otherSha)] }, status: { 8: { state: 'head_changed', headSha: otherSha } } });
  const stale = await ubuntu.followScratch({ github: changed.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false });
  assert.deepEqual(stale.heads[0].policy.blockers, ['head_changed']);
  const ambiguous = githubFixture({ refs: [ref()], history: { 'c5/new': [pr(8, 'c5/foreign')] } });
  await assert.rejects(ubuntu.followScratch({ github: ambiguous.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false }), /PR history/);
});

test('M-20 aggregation reports explicit no-candidate and per-account expiry without a mutation', async () => {
  const account = (item, grant = { state: 'valid' }) => ({ ...item, repository: item.id === alice.id ? aliceRepo : bobRepo, grant });
  assert.deepEqual(ubuntu.followPreflightResult([account(alice), account(bob)]), { ok: false, failure: 'no_candidate', accounts: [account(alice), account(bob)], candidates: [] });
  const expiry = { state: 'expired', expiresAt: '2026-12-21T03:23:26.969Z' };
  const result = ubuntu.followPreflightResult([account(alice, expiry), { ...account(bob), heads: [{ head: 'c5/bob', sha: headSha, eligible: true }] }]);
  assert.equal(result.ok, false); assert.equal(result.failure, 'grant_unavailable');
  assert.deepEqual(result.accounts[0].grant, expiry);
  assert.deepEqual(result.candidates, [{ account: bob.login, repository: bobRepo, head: 'c5/bob', sha: headSha }]);
  const candidate = ubuntu.followPreflightResult([{ ...account(alice), heads: [{ head: 'c5/alice', sha: headSha, eligible: true }] }, account(bob)]);
  assert.equal(candidate.ok, true); assert.equal(candidate.failure, undefined);
  const scripts = await readFile(new URL('../scripts/ubuntu.js', import.meta.url), 'utf8');
  const remote = await readFile(new URL('../scripts/ubuntu-remote.js', import.meta.url), 'utf8');
  const integration = await readFile(new URL('./ubuntu.js', import.meta.url), 'utf8');
  const follow = remote.slice(remote.indexOf('async function followPreflight()'), remote.indexOf('async function liveHttp()'));
  assert.doesNotMatch(follow, /identity\.init|store\.init|grantCipher\(data\)|browser|sdk|method: 'POST'|method: 'PUT'|cleanup|git ref|refs\/heads\/.*POST/i);
  assert.match(remote, /if \(!readOnly\) await store\.init\(\)/);
  assert.match(remote, /if \(!readOnly\) await identity\.init\(\)/);
  assert.match(remote, /Port 4501 is occupied without owned metadata/);
  assert.match(remote, /Follow preflight requires owned ready PostgreSQL and its preserved volume/);
  assert.match(scripts, /export async function liveFollowPreflight/);
  assert.match(integration, /process\.exitCode = result\.failure === 'no_candidate' \? 2 : 1/);
  assert.match(integration, /if \(followPreflightFlag\)/);
});

test('M-20 Alice rejects stale approval, missing test and behind branch; Bob never requires CI', async () => {
  for (const status of [
    { state: 'open', headSha, ci: 'passing', checks: [], reviews: [{ state: 'APPROVED', headSha }], reviewRequests: [], mergeable: true, mergeableState: 'clean' },
    { state: 'open', headSha, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true, headSha }], reviews: [{ state: 'APPROVED', headSha: otherSha }], reviewRequests: [], mergeable: true, mergeableState: 'clean' },
    { state: 'open', headSha, ci: 'passing', checks: [{ name: 'test', state: 'passing', required: true, headSha }], reviews: [{ state: 'APPROVED', headSha }], reviewRequests: [], mergeable: false, mergeableState: 'behind' }
  ]) {
    const fixture = githubFixture({ refs: [ref()], history: { 'c5/new': [pr(8)] }, status: { 8: status } });
    const result = await ubuntu.followScratch({ github: fixture.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false });
    assert.ok(result.heads[0].policy.blockers.length);
  }
  const behind = githubFixture({ refs: [ref()], comparison: { status: 'diverged', ahead_by: 2, behind_by: 3 } });
  const result = await ubuntu.followScratch({ github: behind.github, token: 'test-grant', account: alice, repository: aliceRepo, supplied: followInput().alice, enumerate: false });
  assert.equal(result.heads[0].eligible, false); assert.equal(result.heads[0].reason, 'behind_main');
  const bobFixture = githubFixture({ repository: bobRepo, refs: [ref()] });
  const bobResult = await ubuntu.followScratch({ github: bobFixture.github, token: 'test-grant', account: bob, repository: bobRepo, enumerate: true });
  assert.equal(bobResult.heads[0].eligible, true); assert.equal(bobResult.heads[0].policy.ci, 'unknown');
  assert.equal(bobFixture.calls.some(item => item.path?.includes('check-runs')), false);
});

test('M-13 live status flags require an owned ID and never default to a PR, branch or synthetic mode', () => {
  assert.equal(typeof ubuntu.liveStatusOptions, 'function');
  assert.throws(() => ubuntu.liveStatusOptions([]), /--id/);
  assert.throws(() => ubuntu.liveStatusOptions(['--id', 'other']), /deployment ID/);
  const id = 'c5-78dc4bdcc6094e38b08bc9308f4ac5b0';
  assert.throws(() => ubuntu.liveStatusOptions(['--id', id]), /--session|--alice-head/);
  assert.throws(() => ubuntu.liveStatusOptions(['--id', id, '--session', a, '--number', '0']), /PR number/);
  assert.throws(() => ubuntu.liveStatusOptions(['--id', id, '--session', a, '--mode', 'fixture']), /--mode|unsupported/);
  assert.throws(() => ubuntu.liveStatusOptions(['--id', id, '--session', a, '--alice-head', 'c5/existing']), /SHA/);
  assert.throws(() => ubuntu.liveStatusOptions(['--id', id, '--session', a, '--bob-head', 'main']), /scratch head/);
  assert.deepEqual(ubuntu.liveStatusOptions(['--id', id, '--session', a]), { id, session: a, refresh: false, browserTimeout: 180000 });
  assert.deepEqual(ubuntu.liveStatusOptions(['--id', id, '--session', a, '--number', '3', '--refresh']), { id, session: a, number: 3, refresh: true, browserTimeout: 180000 });
  assert.deepEqual(ubuntu.liveStatusOptions(['--id', id, '--session', a, '--restart']), { id, session: a, refresh: false, restart: true, browserTimeout: 180000 });
  const sha = 'd95a8b0abfcdd45d1154de1ee00b5a71e7d7b375';
  assert.deepEqual(ubuntu.liveStatusOptions(['--id', id, '--alice-head', 'c5/alice', '--alice-sha', sha, '--bob-head', 'c5/bob', '--bob-sha', sha]), { id, alice: { head: 'c5/alice', sha }, bob: { head: 'c5/bob', sha }, refresh: false, browserTimeout: 180000 });
});

test('M-13 independent live SQL and HTTP select only safe session IDs and never a nonce or credentials', async () => {
  assert.equal(typeof ubuntu.pullRequestObservationQuery, 'function');
  const query = ubuntu.pullRequestObservationQuery(a);
  assert.match(query, /c5_pull_requests/);
  assert.match(query, /session_id/);
  assert.match(query, /run_id/);
  assert.match(query, /request_id/);
  assert.match(query, /actor/);
  assert.match(query, /headSha/);
  assert.match(query, /lifecycle/);
  assert.doesNotMatch(query, /nonce|encrypted|token|cookie|password|fieldsHash/);
  assert.throws(() => ubuntu.pullRequestObservationQuery("x' OR true"), /session/);
  const remote = await readFile(new URL('../scripts/ubuntu-remote.js', import.meta.url), 'utf8');
  const scripts = await readFile(new URL('../scripts/ubuntu.js', import.meta.url), 'utf8');
  const integration = await readFile(new URL('./ubuntu.js', import.meta.url), 'utf8');
  assert.match(remote, /live-preflight/);
  assert.match(remote, /live-http/);
  assert.match(remote, /finally \{ await observerLogout\(`c5_session=\$\{browser\}`\); \}/);
  assert.match(remote, /value\.identity !== 'shared' \|\| value\.backend !== 'postgres' \|\| value\.oauth !== 'github' \|\| value\.mode !== 'sdk'/);
  assert.match(remote, /verified\.id !== account\.id/);
  assert.match(remote, /base: pr\.base\?\.ref, head: pr\.head\?\.ref/);
  assert.match(scripts, /livePreflight/);
  assert.match(scripts, /liveHttp/);
  assert.match(integration, /--live-status/);
  assert.match(integration, /liveStatus/);
  assert.match(integration, /liveOwnedWeb/);
  assert.match(integration, /await stopWeb\(main\.id\)/);
  assert.match(integration, /await ubuntu\.liveGithub/);
  assert.match(integration, /await ubuntu\.observePostgresPullRequests/);
  assert.match(integration, /roster\.some\(item => item\.id === expected\.id\)/);
  assert.doesNotMatch(integration, /randomUUID\(\)\.slice\(0, 8\)|c5\/v07-live|--pr-live/);
});

test('A-06 A-10 T-11 independent SQL observes notes and Memory with session IDs only', () => {
  const session = observationQuery(a);
  assert.match(session, /c5_session_notes/);
  assert.match(session, /ordinal/);
  assert.match(session, /author/);
  assert.doesNotMatch(session, /content_hash|nonce/);
  const memory = memoryObservationQuery([a, b]);
  assert.match(memory, /c5_memory_entries/);
  assert.match(memory, /c5_memory_requests/);
  assert.match(memory, /source_run_id/);
  assert.match(memory, /result/);
  assert.ok(memory.includes(a) && memory.includes(b));
  assert.doesNotMatch(memory, /nonce|content_hash/);
  assert.throws(() => memoryObservationQuery([]), /session/);
  assert.throws(() => memoryObservationQuery([a, "x' OR true"]), /session/);
});

test('A-06 A-10 A-11 T-15 independent artifact SQL and Bob HTTP never receive Edge nonce or expected IDs', async () => {
  assert.equal(typeof ubuntu.artifactObservationQuery, 'function', 'session-only artifact SQL observation is missing');
  const query = ubuntu.artifactObservationQuery(a);
  assert.ok(query.includes(a));
  for (const field of ['c5_artifacts', 'session_id', 'run_id', 'request_id', 'actor_id', 'actor_login', 'title', 'type', 'content', 'created_at', 'ordinal']) assert.ok(query.includes(field), field);
  assert.doesNotMatch(query, /nonce|content_hash|title_hash|c5_memory/);
  assert.throws(() => ubuntu.artifactObservationQuery("x' OR true"), /session/);
  assert.throws(() => ubuntu.artifactObservationQuery([a]), /session/);
  assert.equal(typeof ubuntu.observeArtifacts, 'function');
  assert.equal(typeof ubuntu.observePostgresArtifacts, 'function');
  const scripts = await readFile(new URL('../scripts/ubuntu.js', import.meta.url), 'utf8');
  const remote = await readFile(new URL('../scripts/ubuntu-remote.js', import.meta.url), 'utf8');
  assert.match(scripts, /observe-artifacts/);
  assert.match(remote, /\/api\/sessions\/\$\{session\}\/artifacts/);
  assert.match(remote, /observerCookie/);
  assert.match(remote, /account=bob/);
  const artifactObserver = remote.slice(remote.indexOf('async function observeArtifacts()'), remote.indexOf('const liveAccounts'));
  assert.doesNotMatch(artifactObserver, /nonce|expected artifact/i);
  assert.match(artifactObserver, /observerLogout/);
  const integration = await readFile(new URL('./ubuntu.js', import.meta.url), 'utf8');
  assert.match(integration, /await flow5\(\)/);
  assert.match(integration, /await flow5Recovery\(artifactFlow\)/);
  assert.match(integration, /await flow5Recovery\(artifactFlow, true\)/);
  assert.match(integration, /await observePostgresArtifacts\(main\.id, artifactFlow\.session\)/);
  assert.match(integration, /hostile\.invalid/);
  assert.match(integration, /\/api\/sessions\/\$\{session\}\/artifacts/);
});
