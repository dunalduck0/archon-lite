import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { startServer } from '../src/web/server.js';

const [id, action = 'open'] = process.argv.slice(2);
if (!/^c5-[a-f0-9]{32}$/.test(id || '') || !['open', 'observe', 'watch'].includes(action)) throw new Error('Live product proof requires an owned deployment and open|observe|watch.');
const root = join(homedir(), 'arena', 'c5', id); const data = `${root}-data`;
const database = JSON.parse(await readFile(join(root, 'database.json'), 'utf8'));
const secret = JSON.parse(await readFile(join(root, 'database.secret'), 'utf8'));
if (database.id !== id || database.token !== secret.token) throw new Error('Live product database ownership mismatch.');
const url = `postgresql://${database.database}:${secret.password}@127.0.0.1:4502/${database.database}`;
const origin = 'https://192.168.1.55:4501';
const accounts = [
  { id: '51274745', login: 'dunalduck0', repository: 'dunalduck0/archon-lite-arena', automaticMerge: true, ineligibleReviewers: ['dunalduck2'] },
  { id: '371530974', login: 'dunalduck2', repository: 'dunalduck2/archon-lite-arena-bob', checks: false }
];
const sources = { [accounts[0].repository]: join(data, 'scratch-sources', 'alice'), [accounts[1].repository]: join(data, 'scratch-sources', 'bob') };
const env = { ...process.env, HOST: '192.168.1.55', PORT: '4501', DATA_DIR: data, STORE_BACKEND: 'postgres', DATABASE_URL: url, IDENTITY_MODE: 'shared', AGENT_MODE: 'sdk', GITHUB_OAUTH_MODE: 'github', GITHUB_CLIENT_ID: 'Ov23lir7EqEd0valI9UY', IDENTITY_ROSTER: JSON.stringify(accounts), GITHUB_REPOSITORIES: JSON.stringify(accounts), GITHUB_PR_REVIEWER: 'github-actions[bot]', WORKTREE_SOURCES: JSON.stringify(sources), TLS_CERT_FILE: join(data, 'tls.crt'), TLS_KEY_FILE: join(data, 'tls.key'), PUBLIC_ORIGIN: origin };
Object.assign(process.env, { DATA_DIR: data, WORKTREE_SOURCES: env.WORKTREE_SOURCES, GITHUB_PR_REVIEWER: env.GITHUB_PR_REVIEWER });
const observer = new pg.Client({ connectionString: url }); await observer.connect();
const output = (name, value) => console.log(`LIVE_PRODUCT ${name} ${JSON.stringify(value)}`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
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
const service = await startServer({ env });
try {
  const statePath = join(data, 'live-product-state.json');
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
      const polled = await service.sessions.pollFollows();
      const target = await linked(service, alice);
      const github = service.sessions.pullRequests.githubPR;
      const repairs = (await observer.query("SELECT state,data->>'failure' AS failure,data->>'headSha' AS head,data->>'confirmedAt' AS confirmed FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_repair' ORDER BY created_at,id", [alice.session])).rows;
      const repairedHead = repairs.filter(item => item.state === 'confirmed' && item.head).at(-1)?.head || target.row.data.repairedHeadSha;
      const effective = repairedHead || target.row.data.headSha;
      const observed = await github.status({ ...target.row.data, headSha: effective, number: target.row.data.pr.number, actor: alice.account });
      const state = await summary(service, alice);
      const key = JSON.stringify([effective, observed.ci, observed.gateBlockers, state.state, repairs]);
      if (key !== last) { output('watch', { pr: target.row.data.pr, head: effective, original: initial, ci: observed.ci, checks: observed.checks, blockers: observed.gateBlockers, reviews: observed.reviews, requests: observed.reviewRequests, run: state.state, events: state.events, repairs, polled: polled.map(item => ({ id: item.id, blocker: item.blocker, state: item.state })) }); last = key; }
      if (effective !== initial && repairs.some(item => item.state === 'confirmed') && observed.ci === 'passing' && (target.public?.repairedHeadSha === effective || target.row.data.repairedHeadSha === effective) && target.public?.ci === 'passing') { repaired = true; break; }
      if (observed.state === 'merged') break;
      await sleep(15000);
    }
    const latest = await request(bob.cookie, `/api/sessions/${alice.session}/pull-requests`);
    const reader = latest.pullRequests.find(item => item.pr?.number);
    output('repaired-reader', { reader: bob.account.login, author: alice.account.login, sha: reader?.headSha, original: reader?.originalHeadSha, ci: reader?.ci, state: reader?.prState, follow: reader?.follow?.state });
    output('watch-end', { repaired, alice: await summary(service, alice), bob: await summary(service, bob) });
  }
  await sleep(1000);
} finally {
  await observer.end();
  await service.close();
}
