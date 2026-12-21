import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { startServer } from '../src/web/server.js';
import { aliceRepository, bobRepository } from './scratch.js';

const [id, action = 'open'] = process.argv.slice(2);
if (!/^c5-[a-f0-9]{32}$/.test(id || '') || !['open', 'observe', 'watch', 'thread', 'thread-main', 'setup-bob', 'bob-open', 'bob-observe', 'bob-review', 'bob-permission'].includes(action)) throw new Error('Live product proof requires an owned deployment and open|observe|watch|thread|thread-main|setup-bob|bob-open|bob-observe|bob-review|bob-permission.');
const root = join(homedir(), 'arena', 'c5', id); const data = `${root}-data`;
const database = JSON.parse(await readFile(join(root, 'database.json'), 'utf8'));
const secret = JSON.parse(await readFile(join(root, 'database.secret'), 'utf8'));
if (database.id !== id || database.token !== secret.token) throw new Error('Live product database ownership mismatch.');
const url = `postgresql://${database.database}:${secret.password}@127.0.0.1:4502/${database.database}`;
const origin = 'https://192.168.1.55:4501';
const accounts = [
  { id: '51274745', login: 'dunalduck0', repository: aliceRepository, automaticMerge: true, ineligibleReviewers: ['dunalduck2'] },
  { id: '371530974', login: 'dunalduck2', repository: bobRepository }
];
const sources = { [accounts[0].repository]: join(data, 'scratch-sources', 'alice-c5'), [accounts[1].repository]: join(data, 'scratch-sources', 'bob') };
const env = { ...process.env, HOST: '192.168.1.55', PORT: '4501', DATA_DIR: data, STORE_BACKEND: 'postgres', DATABASE_URL: url, IDENTITY_MODE: 'shared', AGENT_MODE: 'sdk', GITHUB_OAUTH_MODE: 'github', GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID || 'Ov23lir7EqEd0valI9UY', IDENTITY_ROSTER: JSON.stringify(accounts), GITHUB_REPOSITORIES: JSON.stringify(accounts), GITHUB_PR_REVIEWER: process.env.GITHUB_PR_REVIEWER || 'github-actions[bot]', WORKTREE_SOURCES: JSON.stringify(sources), TLS_CERT_FILE: join(data, 'tls.crt'), TLS_KEY_FILE: join(data, 'tls.key'), PUBLIC_ORIGIN: origin };
Object.assign(process.env, { DATA_DIR: data, WORKTREE_SOURCES: env.WORKTREE_SOURCES, GITHUB_PR_REVIEWER: env.GITHUB_PR_REVIEWER });
const observer = new pg.Client({ connectionString: url }); await observer.connect();
const output = (name, value) => console.log(`LIVE_PRODUCT ${name} ${JSON.stringify(value)}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const execute = promisify(execFile);
const ciWorkflow = 'name: test\non:\n  pull_request:\n  push:\n    branches: [main]\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-node@v4\n        with:\n          node-version: 24\n      - run: |\n          if [ -f package.json ]; then npm test; else echo "No package on base; test is a required no-op until package exists"; fi\n';
const reviewWorkflow = 'name: review\non:\n  workflow_dispatch:\n    inputs:\n      pr:\n        description: Pull request number\n        required: true\n      event:\n        description: APPROVE, REQUEST_CHANGES or COMMENT\n        required: true\n        default: REQUEST_CHANGES\n      body:\n        description: Review text\n        required: true\n        default: Please address this before merge.\npermissions:\n  pull-requests: write\njobs:\n  review:\n    runs-on: ubuntu-latest\n    steps:\n      - env:\n          GH_TOKEN: ${{ github.token }}\n          PR: ${{ inputs.pr }}\n          EVENT: ${{ inputs.event }}\n          BODY: ${{ inputs.body }}\n        run: |\n          case "$EVENT" in APPROVE) flag=--approve;; REQUEST_CHANGES) flag=--request-changes;; COMMENT) flag=--comment;; *) exit 1;; esac\n          gh pr review "$PR" --repo "$GITHUB_REPOSITORY" $flag --body "$BODY"\n';
async function setupBob(service) {
  const account = accounts[1]; const grant = await service.identity.credential(account.id);
  const request = async (path, method = 'GET', body) => {
    const response = await fetch(`https://api.github.com/repos/${account.repository}${path}`, { method, headers: { Authorization: `Bearer ${grant.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Archon-Lite', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    const data = await response.json().catch(() => ({})); return { status: response.status, data };
  };
  for (const [name, content] of [['ci.yml', ciWorkflow], ['review.yml', reviewWorkflow]]) {
    const path = `/contents/.github/workflows/${name}`;
    const old = await request(path);
    if (old.status === 200) { output('bob-workflow', { name, status: 'present' }); continue; }
    if (old.status !== 404) throw new Error(`Bob workflow lookup ${name}: ${old.status}`);
    const result = await request(path, 'PUT', { message: `c5 disposable ${name}`, content: Buffer.from(content).toString('base64'), branch: 'main' });
    if (result.status !== 201) throw new Error(`Bob workflow write ${name}: ${result.status} ${result.data.message || ''}`);
    output('bob-workflow', { name, status: 'created', sha: result.data.commit?.sha });
  }
  const state = JSON.parse(await readFile(join(data, 'live-product-state.json'), 'utf8').catch(() => '[]'));
  const branch = state.find(item => item.account?.id === account.id)?.branch;
  if (branch) {
    const path = `/contents/.github/workflows/ci.yml?ref=${encodeURIComponent(branch)}`;
    const old = await request(path);
    if (old.status === 404) {
      const result = await request('/contents/.github/workflows/ci.yml', 'PUT', { message: 'c5 disposable required test workflow', content: Buffer.from(ciWorkflow).toString('base64'), branch });
      if (result.status !== 201) throw new Error(`Bob PR workflow write: ${result.status} ${result.data.message || ''}`);
      output('bob-workflow', { name: 'ci.yml', branch, status: 'created', sha: result.data.commit?.sha });
    } else if (old.status !== 200) throw new Error(`Bob PR workflow lookup: ${old.status}`);
  }
  const current = await request('/branches/main/protection');
  if (current.status !== 200 && current.status !== 404) throw new Error(`Bob branch protection lookup: ${current.status}`);
  if (current.status === 200 && current.data.required_status_checks?.contexts?.includes('test')) { output('bob-protection', { status: 'present', check: 'test' }); return; }
  const old = current.status === 200 ? current.data : {};
  const payload = { required_status_checks: { strict: old.required_status_checks?.strict || false, contexts: [...new Set([...(old.required_status_checks?.contexts || []), 'test'])] }, enforce_admins: old.enforce_admins?.enabled || false, required_pull_request_reviews: old.required_pull_request_reviews || null, restrictions: old.restrictions ? { users: old.restrictions.users.map(user => user.login), teams: old.restrictions.teams.map(team => team.slug), apps: old.restrictions.apps.map(app => app.slug) } : null };
  const result = await request('/branches/main/protection', 'PUT', payload);
  if (result.status !== 200) throw new Error(`Bob branch protection write: ${result.status} ${result.data.message || ''}`);
  output('bob-protection', { status: 'created', check: 'test' });
}
async function wait(check, timeout = 240000) {
  const until = Date.now() + timeout;
  while (Date.now() < until) { const value = await check(); if (value) return value; await sleep(1500); }
  throw new Error('Live product proof timed out.');
}
function task(account, nonce) {
  const branch = `c5/live-${nonce}-${account.id === accounts[0].id ? 'alice' : 'bob'}`;
  const file = `c5-live-${nonce}.test.cjs`;
  const alice = account.id === accounts[0].id;
  const content = alice ? "const test = require('node:test'); const assert = require('node:assert/strict'); test('c5 live repair probe', () => { assert.notEqual(process.env.CI, 'true', 'intentional c5 live repair probe'); });\n" : "const test = require('node:test'); const assert = require('node:assert/strict'); test('c5 Bob live proof', () => { assert.equal(1 + 1, 2); });\n";
  const files = alice ? [{ path: file, content }] : [{ path: 'package.json', content: '{"name":"c5-live-bob","private":true,"scripts":{"test":"node --test"}}\n' }, { path: file, content }];
  return { branch, file, content, prompt: `Implement a disposable live product proof in ${account.repository}. Use only the scoped worktree tools and PR tools. ${files.map(item => `Call worktree_edit with ${JSON.stringify({ operation: 'create', ...item })}.`).join(' ')} Then call worktree_commit exactly once with ${JSON.stringify({ message: `c5 live product ${nonce}`, paths: files.map(item => item.path) })}. Use the returned exact headSha for worktree_test; it must pass. Then call worktree_push exactly once with that exact headSha and branch ${branch}. Then call pr_open exactly once with ${JSON.stringify({ requestId: `open-${nonce}`, repository: account.repository, base: 'main', head: branch, title: `c5 live product ${nonce}`, body: 'Disposable live product proof from the original author SDK run.' })} plus the exact headSha. Use the returned linked intentId for pr_follow exactly once with ${JSON.stringify({ requestId: `follow-${nonce}` })}. Then return only the linked PR URL and exact head SHA. ${alice ? 'If later GitHub CI reports the intentional CI-only assertion, the repair must remove that assertion while retaining the test; use pr_repair with model-selected edits, not a new PR.' : 'Do not merge; Bob observes his linked PR.'}` };
}
async function request(cookie, path, method = 'GET', body) {
  const response = await fetch(`${origin}${path}`, { method, headers: { Cookie: `c5_session=${cookie}`, ...(body ? { 'Content-Type': 'application/json', Origin: origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const value = await response.json();
  if (!response.ok) throw new Error(`Live product HTTP ${response.status}: ${value.error || 'unknown'}`);
  return value;
}
async function linked(service, entry) {
  const rows = (await observer.query('SELECT id,state,data FROM c5_pull_requests WHERE session_id=$1 AND operation=$2 ORDER BY id', [entry.session, 'pr_open'])).rows;
  const row = rows.find(item => item.data?.pr?.number);
  if (!row) return null;
  const prs = await request(entry.cookie, `/api/sessions/${entry.session}/pull-requests`);
  return { row, public: prs.pullRequests.find(item => item.id === row.id) };
}
async function summary(service, entry) {
  const run = (await request(entry.cookie, `/api/sessions/${entry.session}`)).runs.find(item => item.id === entry.run);
  const sdk = (await observer.query('SELECT sdk_session_id FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2', [entry.session, entry.run])).rows;
  const value = await linked(service, entry);
  return { account: entry.account.login, session: entry.session, run: entry.run, sdk: sdk[0]?.sdk_session_id, state: run?.state, blocker: run?.blocker, reason: run?.reason, events: run?.events?.map(item => item.text).filter(Boolean).slice(-8), pr: value?.row.data.pr, head: value?.row.data.head, sha: value?.row.data.repairedHeadSha || value?.row.data.headSha, original: value?.row.data.headSha, follow: value?.public?.follow };
}
async function bobOpen(service) {
  const account = accounts[1]; const nonce = randomUUID().slice(0, 8);
  const source = sources[account.repository];
  await execute('git', ['-C', source, 'fetch', '--no-tags', 'origin', 'main']);
  await execute('git', ['-C', source, 'merge', '--ff-only', 'FETCH_HEAD']);
  const grant = await service.identity.credential(account.id);
  const verified = await service.identity.oauth.account(grant);
  assert.equal(verified.id, account.id);
  const cookie = (await service.identity.finish(verified)).token;
  const created = await request(cookie, '/api/sessions', 'POST', {});
  const input = task(account, nonce);
  const run = await request(cookie, `/api/sessions/${created.id}/tasks`, 'POST', { task: input.prompt, requestId: `run-${nonce}-${account.id}`, repository: account.repository });
  const entry = { account, cookie, session: created.id, run: run.id, branch: input.branch, file: input.file };
  await writeFile(join(data, 'live-bob-state.json'), JSON.stringify({ ...entry, cookie: undefined }), { mode: 0o600 });
  output('bob-submitted', { session: entry.session, run: entry.run, branch: entry.branch });
  const linkedEntry = await wait(async () => {
    const state = await summary(service, entry);
    if (state.pr) return state;
    if (state.state === 'failed' || state.state === 'stopped') throw new Error(`Bob live product failed: ${state.reason || state.events?.join(' | ')}`);
    return null;
  });
  output('bob-linked', linkedEntry);
  const target = await linked(service, entry);
  const github = service.sessions.pullRequests.githubPR;
  const result = await wait(async () => {
    await service.sessions.pollFollows({ sessionId: entry.session });
    const value = await github.status({ ...target.row.data, number: target.row.data.pr.number, actor: account });
    const state = await summary(service, entry);
    if (value.ci === 'passing' && state.follow?.state === 'waiting' && state.follow.observedAt && !state.follow.blocker) return { value, state };
    if (value.ci === 'failing') throw new Error(`Bob exact-SHA test failed: ${value.headSha}`);
    return null;
  }, 420000);
  const aliceGrant = await service.identity.credential(accounts[0].id);
  const aliceVerified = await service.identity.oauth.account(aliceGrant);
  const aliceCookie = (await service.identity.finish(aliceVerified)).token;
  const reader = (await request(aliceCookie, `/api/sessions/${entry.session}/pull-requests`)).pullRequests.find(item => item.pr?.number);
  output('bob-exact-reader', { reader: accounts[0].login, author: account.login, sha: reader.headSha, ci: reader.ci, follow: reader.follow?.state, github: result.value.checks, state: result.state });
}
async function bobObserve(service) {
  const entry = JSON.parse(await readFile(join(data, 'live-bob-state.json'), 'utf8'));
  const grant = await service.identity.credential(entry.account.id);
  const verified = await service.identity.oauth.account(grant);
  entry.cookie = (await service.identity.finish(verified)).token;
  const target = await linked(service, entry);
  const github = service.sessions.pullRequests.githubPR;
  const state = await wait(async () => {
    await service.sessions.pollFollows({ sessionId: entry.session });
    const remote = await github.status({ ...target.row.data, number: target.row.data.pr.number, actor: entry.account });
    const value = await summary(service, entry);
    if (remote.ci === 'passing' && value.follow?.observedAt && !value.follow.blocker) return { remote, value };
    return null;
  }, 120000);
  const aliceGrant = await service.identity.credential(accounts[0].id);
  const aliceVerified = await service.identity.oauth.account(aliceGrant);
  const aliceCookie = (await service.identity.finish(aliceVerified)).token;
  const reader = (await request(aliceCookie, `/api/sessions/${entry.session}/pull-requests`)).pullRequests.find(item => item.pr?.number);
  output('bob-exact-reader', { reader: accounts[0].login, author: entry.account.login, sha: reader.headSha, ci: reader.ci, follow: reader.follow?.state, github: state.remote.checks, state: state.value });
}
async function bobReview(service) {
  const entry = JSON.parse(await readFile(join(data, 'live-bob-state.json'), 'utf8'));
  const grant = await service.identity.credential(entry.account.id);
  const verified = await service.identity.oauth.account(grant);
  entry.cookie = (await service.identity.finish(verified)).token;
  const target = await linked(service, entry);
  const response = await fetch(`https://api.github.com/repos/${entry.account.repository}/actions/workflows/review.yml/dispatches`, { method: 'POST', headers: { Authorization: `Bearer ${grant.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Archon-Lite', 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: 'main', inputs: { pr: String(target.row.data.pr.number), event: 'APPROVE', body: `c5 Bob disposable exact head ${target.row.data.headSha} has passing test; approval for read-only follow convergence.` } }), signal: AbortSignal.timeout(15000) });
  if (response.status !== 204) throw new Error(`Bob reviewer dispatch: ${response.status}`);
  output('bob-review', { pr: target.row.data.pr.number, sha: target.row.data.headSha, status: response.status });
}
async function bobPermission(service) {
  const account = accounts[1]; const grant = await service.identity.credential(account.id);
  const response = await fetch(`https://api.github.com/repos/${account.repository}/actions/permissions/workflow`, { headers: { Authorization: `Bearer ${grant.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Archon-Lite' }, signal: AbortSignal.timeout(15000) });
  const value = await response.json();
  if (!response.ok) { output('bob-permission', { status: response.status, message: value.message }); return; }
  if (value.can_approve_pull_request_reviews !== true) {
    const update = await fetch(`https://api.github.com/repos/${account.repository}/actions/permissions/workflow`, { method: 'PUT', headers: { Authorization: `Bearer ${grant.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Archon-Lite', 'Content-Type': 'application/json' }, body: JSON.stringify({ default_workflow_permissions: value.default_workflow_permissions, can_approve_pull_request_reviews: true }), signal: AbortSignal.timeout(15000) });
    if (!update.ok) throw new Error(`Bob Actions approval setting: ${update.status} ${await update.text()}`);
    output('bob-permission', { status: update.status, can_approve_pull_request_reviews: true });
  } else output('bob-permission', { status: response.status, can_approve_pull_request_reviews: true });
}
const service = await startServer({ env });
try {
  const statePath = join(data, 'live-product-state.json');
  if (action === 'setup-bob') { await setupBob(service); } else if (action === 'bob-open') { await bobOpen(service); } else if (action === 'bob-observe') { await bobObserve(service); } else if (action === 'bob-review') { await bobReview(service); } else if (action === 'bob-permission') { await bobPermission(service); } else {
  let entries;
  if (action === 'open') {
    const nonce = randomUUID().slice(0, 8);
    entries = [];
    for (const account of accounts) {
      const grant = await service.identity.credential(account.id);
      const verified = await service.identity.oauth.account(grant);
      assert.equal(verified.id, account.id); assert.equal(verified.login.toLowerCase(), account.login);
      const browser = await service.identity.finish(verified);
      const created = await request(browser.token, '/api/sessions', 'POST', {});
      const input = task(account, nonce);
      const run = await request(browser.token, `/api/sessions/${created.id}/tasks`, 'POST', { task: input.prompt, requestId: `run-${nonce}-${account.id}`, repository: account.repository });
      entries.push({ account, cookie: browser.token, session: created.id, run: run.id, branch: input.branch, file: input.file });
      output('submitted', { account: account.login, session: created.id, run: run.id, mode: run.mode, branch: input.branch });
    }
    await writeFile(statePath, JSON.stringify(entries.map(({ cookie, ...entry }) => entry)), { mode: 0o600 });
  } else {
    entries = JSON.parse(await readFile(statePath, 'utf8'));
    for (const entry of entries) {
      const grant = await service.identity.credential(entry.account.id);
      const verified = await service.identity.oauth.account(grant);
      assert.equal(verified.id, entry.account.id);
      entry.cookie = (await service.identity.finish(verified)).token;
    }
  }
  for (const entry of entries) {
    const result = await wait(async () => {
      const value = await summary(service, entry);
      if (value.pr) return value;
      if (value.state === 'failed' || value.state === 'stopped') throw new Error(`Live product ${entry.account.login} failed: ${value.reason || value.events?.join(' | ')}`);
      return null;
    });
    output('linked', result);
  }
  for (const entry of entries) {
    const other = entries.find(item => item !== entry);
    const value = await request(other.cookie, `/api/sessions/${entry.session}/pull-requests`);
    const linked = value.pullRequests.find(item => item.pr?.number);
    assert.ok(linked);
    output('reader', { reader: other.account.login, author: entry.account.login, session: entry.session, pr: linked.pr.url, sha: linked.headSha, follow: linked.follow?.state });
  }
  const alice = entries.find(entry => entry.account.id === accounts[0].id);
  const bob = entries.find(entry => entry.account.id === accounts[1].id);
  if (action === 'thread' || action === 'thread-main') {
    const target = await linked(service, alice);
    const follow = (await observer.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 AND intent_id=$2', [alice.session, target.row.id])).rows[0]?.data;
    if (!follow) throw new Error('Alice original follow is not linked.');
    const main = action === 'thread-main'; const thread = main ? 'PRRT_kwDOWa77yM7HEjbO' : 'PRRT_kwDOWa77yM7HDfmu';
    const repair = main ? 'thread-main-code-15fba013' : 'thread-code-15fba013'; const reply = main ? 'thread-main-reply-15fba013' : 'thread-reply-15fba013';
    const instruction = main ? `The new linked Copilot thread ${thread} (comment 5003705175) flags a real post-merge main regression in your previous repair: the c5 branch assertion fails when GitHub Actions runs push to main. Fix ${alice.file} so the c5 branch assertion is enforced only when GITHUB_EVENT_NAME is pull_request (or when a local non-detached branch exists and GITHUB_EVENT_NAME is absent); on push to main assert branch is main instead, and keep Git HEAD and health-contract checks. The optional C5_LIVE_PRODUCT_URL probe remains unchanged. Use pr_repair with edits, intentId ${target.row.id}, requestId ${repair}, threadId ${thread}, and continuationOf thread-code-15fba013 (one continuation of the same repair, not a fourth distinct attempt). After confirmation, call pr_repair with intentId ${target.row.id}, requestId ${reply}, threadId ${thread}, resolve true and a substantive comment with exact SHA and local/GitHub verification. End the comment with <sub>🤖 AI-authored reply via <a href="https://eng.ms/docs/agency/cli/agency-finish-pr">Agency Finish PR</a>.</sub>` : `The linked open Copilot thread is ${thread} (comment 5003251166): the disposable test currently asserts true and proves nothing. Replace that assertion with a real behavior check; keep the disposable test. Use a small offline test that checks Git HEAD and the c5 branch plus a health contract, and an optional live HTTP probe gated by C5_LIVE_PRODUCT_URL (GET /health must return {ok:true}); do not access the private host from GitHub CI. Call pr_repair with edits for ${alice.file}, intentId ${target.row.id}, requestId ${repair}, and threadId ${thread}. Use worktree_edit if needed to inspect, but the code change must use pr_repair so it tests, commits and pushes the exact same branch. Once it is confirmed, call pr_repair with intentId ${target.row.id}, requestId ${reply}, threadId ${thread}, resolve true, and a substantive comment explaining the offline and live probe, the exact head SHA and verification. End the comment with <sub>🤖 AI-authored reply via <a href="https://eng.ms/docs/agency/cli/agency-finish-pr">Agency Finish PR</a>.</sub> Do not claim live HTTP verification unless this service actually ran it; report that the live probe is opt-in and the committed test ran offline.`;
    const already = (await observer.query("SELECT state FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_comment' AND data->>'threadId'=$2", [alice.session, thread])).rows.some(item => item.state === 'confirmed');
    if (!already) {
      if (!(await service.sessions.dispatchFeedback({ ...follow, blocker: 'blocking_threads' }, instruction))) throw new Error('Original SDK thread continuation could not start.');
      output('thread-dispatched', { session: alice.session, run: alice.run, intent: target.row.id, thread });
    }
    const done = await wait(async () => {
      const state = await summary(service, alice);
      if (state.state === 'failed' || state.state === 'stopped') throw new Error(`Original SDK thread continuation failed: ${state.reason || state.events?.join(' | ')}`);
      const repairs = (await observer.query("SELECT operation,state,data->>'headSha' AS head,data->>'threadId' AS thread FROM c5_pull_requests WHERE session_id=$1 AND operation IN ('pr_repair','pr_comment') ORDER BY created_at,id", [alice.session])).rows;
      if (repairs.some(item => item.operation === 'pr_comment' && item.thread === thread && item.state === 'confirmed') && state.state === 'waiting') return { state, repairs };
      return null;
    }, 420000);
    output('thread-complete', done);
    const allocation = createHash('sha256').update(`${alice.session}:${alice.run}`).digest('hex').slice(0, 40);
    const path = join(data, 'worktrees', 'allocations', allocation, 'tree');
    const probe = await execute(process.execPath, ['--test', join(path, alice.file)], { cwd: path, env: { ...process.env, C5_LIVE_PRODUCT_URL: origin, NODE_EXTRA_CA_CERTS: join(data, 'tls.crt') } });
    output('thread-live-probe', { stdout: probe.stdout, stderr: probe.stderr });
  }
  if (action === 'observe') {
    const target = await linked(service, alice);
    const github = service.sessions.githubPR || service.sessions.pullRequests.githubPR;
    const observed = await github.status({ ...target.row.data, number: target.row.data.pr.number, actor: alice.account });
    output('alice-github', { number: target.row.data.pr.number, head: target.row.data.head, sha: target.row.data.headSha, state: observed.state, ci: observed.ci, blockers: observed.gateBlockers, reviews: observed.reviews, requests: observed.reviewRequests });
    output('bob-reader', await summary(service, bob));
  }
  if (action === 'watch') {
    const initial = (await linked(service, alice)).row.data.headSha;
    const until = Date.now() + 420000; let last = ''; let repaired = false;
    while (Date.now() < until) {
      const polled = await service.sessions.pollFollows({ sessionId: alice.session });
      const target = await linked(service, alice);
      const github = service.sessions.pullRequests.githubPR;
      const repairs = (await observer.query("SELECT state,data->>'failure' AS failure,data->>'headSha' AS head,data->>'confirmedAt' AS confirmed FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_repair' ORDER BY created_at,id", [alice.session])).rows;
      const repairedHead = repairs.filter(item => item.state === 'confirmed' && item.head).at(-1)?.head || target.row.data.repairedHeadSha;
      const effective = repairedHead || target.row.data.headSha;
      const observed = await github.status({ ...target.row.data, headSha: effective, number: target.row.data.pr.number, actor: alice.account });
      const state = await summary(service, alice);
      const key = JSON.stringify([effective, observed.ci, observed.gateBlockers, state.state, repairs]);
      if (key !== last) { output('watch', { pr: target.row.data.pr, head: effective, original: initial, ci: observed.ci, checks: observed.checks, blockers: observed.gateBlockers, reviews: observed.reviews, requests: observed.reviewRequests, run: state.state, events: state.events, repairs, polled: polled.map(item => ({ id: item.id, blocker: item.blocker, state: item.state })) }); last = key; }
      if (effective !== initial && repairs.some(item => item.state === 'confirmed') && observed.ci === 'passing') repaired = true;
      if (observed.state === 'merged' && target.public?.follow?.state === 'merged') { repaired = true; break; }
      await sleep(15000);
    }
    const latest = await request(bob.cookie, `/api/sessions/${alice.session}/pull-requests`);
    const reader = latest.pullRequests.find(item => item.pr?.number);
    output('repaired-reader', { reader: bob.account.login, author: alice.account.login, sha: reader?.headSha, original: reader?.originalHeadSha, ci: reader?.ci, state: reader?.prState, follow: reader?.follow?.state });
    output('watch-end', { repaired, alice: await summary(service, alice), bob: await summary(service, bob) });
  }
  await sleep(1000);
  }
} finally {
  await observer.end();
  await service.close();
}
