import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { startServer } from '../src/web/server.js';
import { createStore } from '../src/store/index.js';
import { GitHubOAuth, Identity, grantCipher } from '../src/identity/index.js';
import { Sessions } from '../src/sessions/index.js';
import { createAdapter } from '../src/agent/index.js';
import { createDockerAdapter, createWorktree } from '../src/agent/worktree.js';
import { GitHubPR } from '../src/pull-requests/index.js';
import { aliceRepository, bobRepository } from './scratch.js';

const [id, action, selected] = process.argv.slice(2);
if (!/^c5-[a-f0-9]{32}$/.test(id || '') || !['fourth', 'loss', 'loss-merge', 'ambiguous-open', 'collaborator', 'other', 'capacity', 'container', 'container-failure', 'reply-only', 'blocked-control', 'crash', 'crash-recover', 'menu', 'menu-red', 'menu-observe', 'cookie', 'serve', 'e2e-sql'].includes(action)) throw new Error('Use an owned ID and an available live action.');
const root = join(homedir(), 'arena', 'c5', id); const data = `${root}-data`;
const database = JSON.parse(await readFile(join(root, 'database.json'), 'utf8'));
const secret = JSON.parse(await readFile(join(root, 'database.secret'), 'utf8'));
if (database.id !== id || database.token !== secret.token) throw new Error('Deployment ownership mismatch.');
const db = `postgresql://${database.database}:${secret.password}@127.0.0.1:4502/${database.database}`;
const origin = 'https://192.168.1.55:4501';
const accounts = [{ id: '51274745', login: 'dunalduck0', repository: aliceRepository, automaticMerge: true, ineligibleReviewers: ['dunalduck2'] }, { id: '371530974', login: 'dunalduck2', repository: bobRepository }];
const sources = { [accounts[0].repository]: join(data, 'scratch-sources', 'alice-c5'), [accounts[1].repository]: join(data, 'scratch-sources', 'bob') };
const env = { ...process.env, HOST: '192.168.1.55', PORT: '4501', DATA_DIR: data, STORE_BACKEND: 'postgres', DATABASE_URL: db, IDENTITY_MODE: 'shared', AGENT_MODE: 'sdk', GITHUB_OAUTH_MODE: 'github', GITHUB_CLIENT_ID: process.env.GITHUB_CLIENT_ID || 'Ov23lir7EqEd0valI9UY', IDENTITY_ROSTER: JSON.stringify(accounts), GITHUB_REPOSITORIES: JSON.stringify(accounts), GITHUB_PR_REVIEWER: process.env.GITHUB_PR_REVIEWER || 'github-actions[bot]', WORKTREE_SOURCES: JSON.stringify(sources), TLS_CERT_FILE: join(data, 'tls.crt'), TLS_KEY_FILE: join(data, 'tls.key'), PUBLIC_ORIGIN: origin };
Object.assign(process.env, { DATA_DIR: data, WORKTREE_SOURCES: env.WORKTREE_SOURCES, GITHUB_PR_REVIEWER: env.GITHUB_PR_REVIEWER });
const observer = new pg.Client({ connectionString: db }); await observer.connect();
const output = (name, value) => console.log(`LIVE_GAPS ${name} ${JSON.stringify(value)}`);
if (action === 'e2e-sql') {
  const state = JSON.parse(await readFile(join(data, 'e2e-state.json'), 'utf8'));
  const memory = (await observer.query('SELECT id,author_id,source_run_id FROM c5_memory_entries WHERE id=$1', [state.memoryUpdate.entry])).rows;
  const run = (await observer.query('SELECT id,session_id,author_id,state FROM c5_runs WHERE id=$1', [state.memoryUpdate.run])).rows;
  const note = (await observer.query('SELECT session_id,run_id,author_id FROM c5_session_notes WHERE session_id=$1', [state.memory])).rows;
  assert.equal(memory[0].author_id, '371530974'); assert.equal(memory[0].source_run_id, state.memoryUpdate.run);
  assert.equal(run[0].author_id, '371530974'); assert.equal(run[0].state, 'completed'); assert.ok(note.length);
  output('e2e-sql', { nonce: state.nonce, memory, run, note }); await observer.end(); process.exit(0);
}
const execute = promisify(execFile);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const wait = async (fn, ms = 240000) => { const until = Date.now() + ms; while (Date.now() < until) { const value = await fn(); if (value) return value; await sleep(1200); } throw new Error('Live gap proof timed out.'); };
async function request(cookie, path, method = 'GET', body) {
  const response = await fetch(`${origin}${path}`, { method, headers: { Cookie: `c5_session=${cookie}`, ...(body ? { 'Content-Type': 'application/json', Origin: origin } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const value = await response.json(); if (!response.ok) throw new Error(`Live HTTP ${response.status}: ${JSON.stringify(value)}`);
  return value;
}
async function cookie(service, account) { const grant = await service.identity.credential(account.id); const verified = await service.identity.oauth.account(grant); assert.equal(verified.id, account.id); return (await service.identity.finish(verified)).token; }
async function github(service, account, path, method = 'GET', body) {
  const grant = await service.identity.credential(account.id);
  const response = await fetch(`https://api.github.com/repos/${account.repository}${path}`, { method, headers: { Authorization: `Bearer ${grant.token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Archon-Lite', ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
  const value = response.status === 204 ? null : await response.json(); return { status: response.status, value };
}
async function review(service, account, number, event) {
  const result = await github(service, account, '/actions/workflows/review.yml/dispatches', 'POST', { ref: 'main', inputs: { pr: String(number), event, body: `c5 live ${event} boundary for disposable PR ${number}.` } });
  assert.equal(result.status, 204); output('review-dispatch', { account: account.login, number, event, status: result.status });
  if (event === 'REQUEST_CHANGES') {
    const expected = 'CHANGES_REQUESTED';
    let previous;
    const found = await wait(async () => {
      const value = await github(service, account, `/pulls/${number}/reviews?per_page=100`);
      const key = JSON.stringify([value.status, value.value?.message, Array.isArray(value.value) ? value.value.map(item => [item.user?.login, item.state]) : undefined]);
      if (key !== previous) { output('review-poll', { number, status: value.status, data: key }); previous = key; }
      return Array.isArray(value.value) && value.value.some(item => item.user?.login === 'github-actions[bot]' && item.state === expected) ? value.value : null;
    });
    output('review-remote', { number, event, author: found.find(item => item.user?.login === 'github-actions[bot]' && item.state === expected).user.login });
  }
}
async function linked(service, entry) {
  const rows = (await observer.query("SELECT id,state,data FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_open' ORDER BY created_at,id", [entry.session])).rows;
  const row = rows.find(item => item.data?.pr?.number); if (!row) return null;
  const publicRows = await request(entry.cookie, `/api/sessions/${entry.session}/pull-requests`);
  return { row, public: publicRows.pullRequests.find(item => item.id === row.id) };
}
async function state(entry) { return (await request(entry.cookie, `/api/sessions/${entry.session}`)).runs.find(item => item.id === entry.run); }
async function followed(entry) { return (await observer.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [entry.session, entry.run])).rows[0]?.data; }
async function save(name, value) { await writeFile(join(data, name), JSON.stringify(value), { mode: 0o600 }); }
async function load(name) { return JSON.parse(await readFile(join(data, name), 'utf8')); }
async function fourth(service) {
  const entry = await load('live-bob-state.json'); entry.cookie = await cookie(service, entry.account);
  const target = await linked(service, entry); const follow = await followed(entry);
  await review(service, entry.account, target.row.data.pr.number, 'REQUEST_CHANGES');
  const instruction = `The linked GitHub review requests changes on disposable Bob PR #${target.row.data.pr.number}. Prove the product repair budget through real scoped tools: call pr_repair with intentId ${target.row.id} and these three separate request IDs: c5-fourth-one, c5-fourth-two, c5-fourth-three. For each, provide edits to c5-live-ae2e36ea.test.cjs, replacing its whole content with node:test code that intentionally throws a different error for each attempt (one, two, three); each local test must fail, so no push occurs. Then call pr_repair a fourth time with intentId ${target.row.id}, requestId c5-fourth-four and no edits; it must return blocked / attempt_limit. Do not retry those calls, do not use another PR, do not push or merge. Return the three failures and fourth blocker.`;
  if (!await service.sessions.dispatchFeedback({ ...follow, blocker: 'changes_requested' }, instruction)) throw new Error('Original Bob SDK failed to start fourth-repair proof.');
  output('fourth-dispatched', { session: entry.session, run: entry.run, intent: target.row.id, number: target.row.data.pr.number });
  const done = await wait(async () => {
    const rows = (await observer.query("SELECT data->>'requestId' AS request,state,data->>'failure' AS failure,data->>'attempt' AS attempt,data->>'attempted' AS attempted FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_repair' AND data->>'requestId' LIKE 'c5-fourth-%' ORDER BY created_at,id", [entry.session])).rows;
    const run = await state(entry);
    if (rows.some(item => item.request === 'c5-fourth-four' && item.state === 'blocked' && item.failure === 'attempt_limit')) return { rows, run: { state: run.state, events: run.events?.map(item => item.text).filter(Boolean).slice(-8) } };
    if (run.state === 'failed') throw new Error(`Bob fourth SDK failed: ${run.reason}`);
    return null;
  });
  assert.equal(done.rows.filter(item => item.attempted === 'true').length, 3);
  assert.equal(done.rows.find(item => item.request === 'c5-fourth-four').attempt, '3');
  output('fourth-complete', done);
}
async function loss(service) {
  const account = accounts[1]; const nonce = randomUUID().slice(0, 8); const branch = `c5/live-${nonce}-bob`; const file = `c5-loss-${nonce}.test.cjs`;
  const browser = await cookie(service, account); const session = await request(browser, '/api/sessions', 'POST', {});
  const entry = { account, session: session.id, branch, file, nonce };
  const input = `Implement a disposable real loss proof in ${account.repository}. Use only the scoped worktree tools and PR tools; these are explicitly authorized by this product, not external actions. First call worktree_edit with ${JSON.stringify({ operation: 'create', path: 'package.json', content: '{"name":"c5-live-loss","private":true,"scripts":{"test":"node --test"}}\n' })}. Wait for that result; then separately call worktree_edit with ${JSON.stringify({ operation: 'create', path: file, content: "const test=require('node:test');const assert=require('node:assert/strict');test('loss',()=>assert.equal(1+1,2));\n" })}. Do not call worktree edits concurrently. Then worktree_commit exactly once with ${JSON.stringify({ message: `c5 live loss ${nonce}`, paths: ['package.json', file] })}; call worktree_test on returned exact headSha, it must pass. Call worktree_push exactly once with exact headSha and branch ${branch}. Then call pr_open with ${JSON.stringify({ requestId: `loss-open-${nonce}`, repository: account.repository, base: 'main', head: branch, title: `c5 live loss ${nonce}`, body: 'Disposable lost-response proof from the original Bob SDK.' })} plus exact headSha. If pr_open reports 503, explicitly retry that identical call once; do not open another PR. If retry links, call pr_follow exactly once with requestId loss-follow-${nonce} and linked intentId. Return the exact PR URL and SHA.`;
  const github = service.sessions.pullRequests.githubPR; const original = github.fetcher; let dropped = false;
  github.fetcher = async (url, options) => {
    const response = await original(url, options);
    if (!dropped && String(url).endsWith(`/repos/${account.repository}/pulls`) && options.method === 'POST' && response.ok) {
      const body = await response.clone().json(); dropped = true;
      const rows = (await observer.query("SELECT state,data->>'dispatched' AS dispatched FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_open'", [session.id])).rows;
      output('loss-remote-open-before-drop', { status: response.status, number: body.number, sha: body.head?.sha, durable: rows });
      await sleep(1000);
      throw new Error('Injected transport loss after real GitHub PR creation; remote write succeeded.');
    }
    return response;
  };
  const run = await request(browser, `/api/sessions/${session.id}/tasks`, 'POST', { task: input, requestId: `loss-run-${nonce}`, repository: account.repository });
  entry.run = run.id; entry.cookie = browser; await save('live-loss-state.json', { ...entry, cookie: undefined });
  const done = await wait(async () => {
    const target = await linked(service, entry);
    if (target?.row.state === 'linked' && target.public?.follow?.state === 'waiting') return target;
    const run = await state(entry);
    if (['failed', 'blocked', 'completed'].includes(run.state)) throw new Error(`Bob loss SDK failed: ${run.reason} ${run.events?.map(item => item.text).filter(Boolean).slice(-3).join(' | ')}`);
    return null;
  }, 420000);
  const remote = await github.find({ ...done.row.data, actor: account, number: done.row.data.pr.number });
  assert.equal(remote.matches.length, 1); assert.equal(dropped, true);
  const events = (await state(entry)).events?.map(item => item.text).filter(Boolean).slice(-10);
  output('loss-complete', { session: entry.session, run: entry.run, sdk: (await observer.query('SELECT sdk_session_id FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2', [entry.session, entry.run])).rows[0]?.sdk_session_id, sha: done.row.data.headSha, pr: done.row.data.pr, remote: remote.matches.length, state: done.row.state, follow: done.public.follow.state, events });
}
async function lossMerge(service) {
  const entry = await load('live-loss-state.json'); entry.cookie = await cookie(service, entry.account);
  const target = await linked(service, entry); const follow = await followed(entry);
  await review(service, entry.account, target.row.data.pr.number, 'REQUEST_CHANGES');
  await review(service, entry.account, target.row.data.pr.number, 'APPROVE');
  const github = service.sessions.pullRequests.githubPR;
  const ready = await wait(async () => { const value = await github.status({ ...target.row.data, number: target.row.data.pr.number, actor: entry.account }); return value.ci === 'passing' && value.reviews?.some(item => item.state === 'APPROVED') && value.mergeable === true ? value : null; }, 240000);
  await wait(async () => { const run = await state(entry); return run.state === 'waiting' ? run : null; }, 240000);
  const original = github.fetcher; let dropped = false;
  github.fetcher = async (url, options) => {
    const response = await original(url, options);
    if (!dropped && String(url).endsWith(`/repos/${entry.account.repository}/pulls/${target.row.data.pr.number}/merge`) && options.method === 'PUT' && response.ok) {
      const body = await response.clone().json(); dropped = true;
      const rows = (await observer.query("SELECT state,data->>'dispatched' AS dispatched FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_merge'", [entry.session])).rows;
      output('loss-remote-merge-before-drop', { status: response.status, sha: body.sha, durable: rows });
      await sleep(1000); throw new Error('Injected transport loss after real GitHub merge; remote write succeeded.');
    }
    return response;
  };
  const instruction = `Disposable Bob PR #${target.row.data.pr.number} now has passing test and approval at ${target.row.data.headSha}. Call pr_merge with intentId ${target.row.id}, requestId loss-merge-${entry.nonce}, headSha ${target.row.data.headSha}. If it returns pending or 503, retry the exact call once. Do not open or push another PR. Return the exact final merge state and SHA.`;
  if (!await service.sessions.dispatchFeedback({ ...follow, blocker: 'changes_requested' }, instruction)) throw new Error('Original Bob SDK failed to start lost merge proof.');
  const done = await wait(async () => {
    const rows = (await observer.query("SELECT state,data->>'dispatched' AS dispatched,data->>'mergedSha' AS sha FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_merge'", [entry.session])).rows;
    if (rows.some(item => item.state === 'confirmed' && item.sha)) return rows;
    const run = await state(entry); if (run.state === 'failed') throw new Error(`Bob lost merge SDK failed: ${run.reason}`);
    return null;
  }, 420000);
  assert.equal(dropped, true);
  output('loss-merge-complete', { session: entry.session, run: entry.run, pr: target.row.data.pr, ready: { ci: ready.ci, reviews: ready.reviews }, durable: done });
}
async function other(service) {
  const alice = accounts[0]; const bob = accounts[1]; const nonce = randomUUID().slice(0, 8);
  const ac = await cookie(service, alice); const bc = await cookie(service, bob);
  const session = await request(ac, '/api/sessions', 'POST', {});
  const entry = { session: session.id, nonce };
  const prompt = `In this disposable live shared session, use session_note with requestId note-${nonce} and text "c5 decision ${nonce} original Alice". Call that identical request again and return the same note ID. Use memory_create with requestId memory-${nonce} and text "c5 decision ${nonce} Alice memory". Call sdk_file with path reports/live-${nonce}.md and content "# Real Alice SDK\n\n${nonce}\n". Then call session_question with requestId question-${nonce} and text "Which next action for ${nonce}?". Stop and wait for my answer.`;
  const ar = await request(ac, `/api/sessions/${session.id}/tasks`, 'POST', { task: prompt, requestId: `alice-${nonce}`, repository: alice.repository });
  entry.alice = ar.id;
  const claimed = await request(bc, `/api/sessions/${session.id}/claim`, 'POST', {});
  assert.equal(claimed.turnHolder.id, bob.id);
  const forbidden = await fetch(`${origin}/api/sessions/${session.id}/runs/${ar.id}/stop`, { method: 'POST', headers: { Cookie: `c5_session=${bc}`, Origin: origin } });
  assert.equal(forbidden.status, 403);
  const br = await request(bc, `/api/sessions/${session.id}/tasks`, 'POST', { task: `Use session_search with search "c5 decision ${nonce}". Use memory_search with search "c5 decision ${nonce}". Use memory_query with author "${alice.id}" (stable GitHub account ID). Call session_note with requestId bob-note-${nonce} and text "c5 decision ${nonce} Bob note"; retry identical request. Call sdk_file with path reports/bob-${nonce}.md and content "# Real Bob SDK\n\n${nonce}\n". Return the note ID and the IDs of search and query results.`, requestId: `bob-${nonce}`, repository: bob.repository });
  entry.bob = br.id;
  const question = await wait(async () => { const run = (await request(ac, `/api/sessions/${session.id}`)).runs.find(item => item.id === ar.id); return run.state === 'waiting' && run.blocker === 'author_answer' ? run : null; });
  assert.ok(question.questions.some(item => item.requestId === `question-${nonce}`));
  const stopped = await request(ac, `/api/sessions/${session.id}/runs/${ar.id}/stop`, 'POST', {});
  assert.equal(stopped.state, 'stopped');
  const completed = await wait(async () => { const run = (await request(bc, `/api/sessions/${session.id}`)).runs.find(item => item.id === br.id); return ['completed', 'failed'].includes(run.state) ? run : null; });
  assert.equal(completed.state, 'completed');
  const resumed = await request(ac, `/api/sessions/${session.id}/runs/${ar.id}/resume`, 'POST', {});
  assert.equal(resumed.state, 'waiting');
  const answer = await request(ac, `/api/sessions/${session.id}/runs/${ar.id}/answer`, 'POST', { requestId: `answer-${nonce}`, text: 'Continue and return the original question and answer.' });
  assert.equal(answer.state, 'active');
  const final = await wait(async () => { const run = (await request(ac, `/api/sessions/${session.id}`)).runs.find(item => item.id === ar.id); return ['completed', 'failed'].includes(run.state) ? run : null; });
  assert.equal(final.state, 'completed');
  const files = (await request(bc, `/api/sessions/${session.id}/files`)).files;
  assert.ok(files.some(item => item.actor.id === alice.id && item.path === `reports/live-${nonce}.md`));
  assert.ok(files.some(item => item.actor.id === bob.id && item.path === `reports/bob-${nonce}.md`));
  const aliceFile = files.find(item => item.actor.id === alice.id);
  const read = await request(bc, `/api/sessions/${session.id}/files/${aliceFile.id}`);
  assert.equal(read.content, `# Real Alice SDK\n\n${nonce}\n`);
  const notes = (await observer.query('SELECT id,request_id,author_id FROM c5_session_notes WHERE session_id=$1', [session.id])).rows;
  const sdk = (await observer.query('SELECT run_id,actor_id,sdk_session_id FROM c5_sdk_files WHERE session_id=$1 ORDER BY run_id', [session.id])).rows;
  const memory = (await observer.query('SELECT id,author_id,source_run_id FROM c5_memory_entries WHERE source_run_id=$1', [ar.id])).rows;
  assert.equal(memory[0]?.author_id, alice.id);
  assert.ok(completed.events?.some(item => item.text?.includes(memory[0].id)));
  output('other-complete', { session: entry.session, nonce, alice: ar.id, aliceAtSubmit: ar.state, bob: br.id, bobAtSubmit: br.state, stopped: stopped.state, resumed: resumed.state, final: final.state, forbidden: forbidden.status, files: files.map(item => ({ path: item.path, actor: item.actor.id, sdk: item.sdkSessionId })), reader: bob.login, notes: notes.length, sdk, memory, events: [final.events?.filter(item => item.text).slice(-6), completed.events?.filter(item => item.text).slice(-6)] });
  await save('live-other-state.json', entry);
}
async function menu(service) {
  const account = accounts[1]; const entry = { account, cookie: await cookie(service, account) };
  entry.session = (await request(entry.cookie, '/api/sessions', 'POST', {})).id;
  const opened = [];
  await execute('git', ['-C', sources[account.repository], 'fetch', '--no-tags', 'origin', 'main']);
  await execute('git', ['-C', sources[account.repository], 'merge', '--ff-only', 'FETCH_HEAD']);
  for (const failing of [false, false, true]) {
    const nonce = randomUUID().slice(0, 8); const branch = `c5/live-${nonce}-bob`; const file = `c5-menu-${nonce}.test.cjs`;
    const content = failing ? "const test=require('node:test');test('live menu failing',()=>{if(process.env.CI==='true') throw new Error('intentional disposable menu CI failure');});\n" : "const test=require('node:test');const assert=require('node:assert/strict');test('live menu',()=>assert.equal(1+1,2));\n";
    const prompt = `Implement a disposable real menu proof in ${account.repository}. The scoped worktree tools and PR tools are available in this product and explicitly authorized; do not use host or external tools. First call worktree_edit with ${JSON.stringify({ operation: 'update', path: 'package.json', content: `{"name":"c5-live-menu-${nonce}","private":true,"scripts":{"test":"node --test"}}\n` })}. Wait for that result; then separately call worktree_edit with ${JSON.stringify({ operation: 'create', path: file, content })}. Do not edit concurrently. Call worktree_commit with ${JSON.stringify({ message: `c5 menu ${nonce}`, paths: ['package.json', file] })}; call worktree_test at exact returned SHA and it must pass. Call worktree_push exactly once at exact SHA and branch ${branch}. Call pr_open with ${JSON.stringify({ requestId: `menu-open-${nonce}`, repository: account.repository, base: 'main', head: branch, title: `c5 menu ${nonce}`, body: 'Disposable live menu state.' })} plus exact SHA. Call pr_follow exactly once with linked intentId and requestId menu-follow-${nonce}. Return only linked PR URL and SHA.`;
    const run = await request(entry.cookie, `/api/sessions/${entry.session}/tasks`, 'POST', { task: prompt, requestId: `menu-${nonce}`, repository: account.repository });
    const done = await wait(async () => {
      const row = (await observer.query("SELECT id,state,data FROM c5_pull_requests WHERE session_id=$1 AND run_id=$2 AND operation='pr_open'", [entry.session, run.id])).rows.find(item => item.data?.pr?.number);
      if (row) return row;
      const state = (await request(entry.cookie, `/api/sessions/${entry.session}`)).runs.find(item => item.id === run.id);
      if (['failed', 'blocked', 'completed'].includes(state.state)) throw new Error(`Menu SDK failed: ${state.reason} ${state.events?.map(item => item.text).filter(Boolean).slice(-3).join(' | ')}`);
      return null;
    }, 420000);
    opened.push({ run: run.id, pr: done.data.pr, sha: done.data.headSha, head: done.data.head, failing });
  }
  const failed = opened.find(item => item.failing);
  const github = service.sessions.pullRequests.githubPR;
  const observed = await wait(async () => {
    await service.sessions.pullRequests.poll({ sessionId: entry.session });
    const value = await github.status({ repository: account.repository, base: 'main', head: failed.head, number: failed.pr.number, headSha: failed.sha, actor: account });
    return value.ci === 'failing' ? value : null;
  }, 240000);
  await sleep(35000);
  await service.sessions.pullRequests.poll({ sessionId: entry.session });
  const rows = (await request(entry.cookie, `/api/sessions/${entry.session}/pull-requests`)).pullRequests;
  assert.ok(rows.some(item => item.pr?.number === failed.pr.number && item.ci === 'failing'));
  output('menu-complete', { session: entry.session, opened, linked: rows.map(item => ({ number: item.pr?.number, ci: item.ci })), remote: { number: failed.pr.number, ci: observed.ci } });
  await save('live-menu-state.json', { session: entry.session, opened });
}
async function menuObserve(service) {
  const entry = await load('live-bob-state.json'); entry.cookie = await cookie(service, entry.account);
  for (let index = 0; index < 8; index++) {
    await service.sessions.pullRequests.poll({ sessionId: entry.session });
    const rows = (await request(entry.cookie, `/api/sessions/${entry.session}/pull-requests`)).pullRequests;
    const remote = await Promise.all(rows.map(item => service.sessions.pullRequests.githubPR.status({ repository: item.repository, base: item.base, head: item.head, number: item.pr.number, headSha: item.headSha, actor: entry.account })));
    const prior = rows.find(item => item.pr?.number === 7);
    const check = prior?.originalHeadSha ? await github(service, entry.account, `/commits/${prior.originalHeadSha}/check-runs?per_page=100`) : undefined;
    output('menu-observe', rows.map((item, index) => ({ number: item.pr?.number, head: item.headSha, ci: item.ci, state: item.state, follow: item.follow?.state, blockers: item.lifecycle?.gateBlockers, lifecycle: item.lifecycle?.state, remote: remote[index], ...(item.pr?.number === 7 && check ? { original: { status: check.status, sha: item.originalHeadSha, checks: check.value.check_runs?.map(run => ({ name: run.name, status: run.status, conclusion: run.conclusion, headSha: run.head_sha })) } } : {}) })));
    if (remote[rows.findIndex(item => item.pr?.number === 7)]?.reviews?.some(item => item.state === 'CHANGES_REQUESTED')) return;
    await sleep(12000);
  }
}
async function capacity(service) {
  const nonce = randomUUID().slice(0, 8);
  const entries = await Promise.all(accounts.map(async account => {
    const token = await cookie(service, account); const session = await request(token, '/api/sessions', 'POST', {});
    return { account, token, session: session.id };
  }));
  const runs = await Promise.all(entries.map(entry => request(entry.token, `/api/sessions/${entry.session}/tasks`, 'POST', { task: `Call session_note with requestId capacity-${nonce}-${entry.account.login} and text "c5 capacity ${nonce} ${entry.account.login}". Return the note ID.`, requestId: `capacity-${nonce}-${entry.account.login}`, repository: entry.account.repository })));
  assert.equal(runs.length, 2); assert.ok(runs.every(run => run.state === 'active'));
  const states = await Promise.all(entries.map(async (entry, index) => wait(async () => { const run = (await request(entry.token, `/api/sessions/${entry.session}`)).runs.find(item => item.id === runs[index].id); return ['completed', 'failed'].includes(run.state) ? run : null; })));
  assert.ok(states.every(run => run.state === 'completed'));
  const notes = (await observer.query('SELECT session_id,author_id,request_id FROM c5_session_notes WHERE request_id LIKE $1 ORDER BY author_id', [`capacity-${nonce}-%`])).rows;
  assert.equal(notes.length, 2);
  output('capacity-complete', { nonce, sessions: entries.map((entry, index) => ({ session: entry.session, account: entry.account.login, run: runs[index].id, initial: runs[index].state, final: states[index].state })), notes });
}
async function container(service) {
  const entry = await load('live-bob-state.json'); entry.cookie = await cookie(service, entry.account);
  const menu = await load('live-menu-state.json'); const target = menu.opened.find(item => item.failing);
  const follow = (await observer.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [entry.session, target.run])).rows[0]?.data;
  const hash = createHash('sha256').update(`${entry.session}:${target.run}`).digest('hex').slice(0, 40);
  const name = `c5-worktree-${hash}-${follow.generation || 0}`;
  const inspect = async () => (await execute('docker', ['inspect', '--format', '{{.State.Status}}', name]).catch(error => ({ code: error.code, stdout: '', stderr: error.stderr }))).code;
  const before = await inspect(); assert.equal(before, 1);
  const calls = []; const worktree = service.sessions.worktree; const original = worktree.execute;
  worktree.execute = async (scope, operation) => {
    if (scope.runId !== target.run) return original(scope, operation);
    const result = await original(scope, operation); calls.push({ operation, code: result.code }); return result;
  };
  const instruction = 'Use only worktree_status and worktree_test in your retained worktree. Do not edit, commit, push, or call GitHub. Report the exact test code and current worktree status; this verifies edits retained in the original Bob worktree after its prior disposable container was removed.';
  if (!await service.sessions.dispatchFeedback({ ...follow, blocker: 'changes_requested' }, instruction)) throw new Error('Original Bob SDK failed to start retained container proof.');
  await wait(async () => { const run = (await request(entry.cookie, `/api/sessions/${entry.session}`)).runs.find(item => item.id === target.run); return calls.some(item => item.operation === 'test' && item.code === 0) && run.state === 'waiting' ? run : null; }, 420000);
  const after = await inspect(); assert.equal(after, 1);
  const tree = await worktree.allocate({ sessionId: entry.session, runId: target.run, generation: follow.generation || 0, actor: entry.account });
  const head = (await execute('git', ['-C', tree.path, 'rev-parse', 'HEAD'])).stdout.trim();
  assert.equal(head, '3bee23f770d540c4c25005b42d2c93994f24cdd2');
  output('container-complete', { session: entry.session, run: target.run, name, before, after, calls, head });
}
async function blockedControl(service) {
  const entry = await load('live-bob-state.json'); entry.cookie = await cookie(service, entry.account);
  const menu = await load('live-menu-state.json'); const target = menu.opened.find(item => item.failing);
  await sleep(32000);
  await service.sessions.pullRequests.poll({ sessionId: entry.session });
  const follow = (await observer.query('SELECT state,data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [entry.session, target.run])).rows[0];
  assert.equal(follow.state, 'blocked'); assert.equal(follow.data.blocker, 'changes_requested');
  const stopped = await request(entry.cookie, `/api/sessions/${entry.session}/runs/${target.run}/stop`, 'POST', {});
  assert.equal(stopped.state, 'stopped');
  const resumed = await request(entry.cookie, `/api/sessions/${entry.session}/runs/${target.run}/resume`, 'POST', {});
  assert.equal(resumed.state, 'waiting');
  await sleep(32000); await service.sessions.pullRequests.poll({ sessionId: entry.session });
  const current = (await observer.query('SELECT state,data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [entry.session, target.run])).rows[0];
  assert.equal(current.state, 'blocked');
  output('blocked-control', { session: entry.session, run: target.run, follow: current.state, blocker: current.data.blocker, stopped: stopped.state, resumed: resumed.state });
}
async function crash(service) {
  const account = accounts[0]; const token = await cookie(service, account); const session = await request(token, '/api/sessions', 'POST', {});
  const nonce = randomUUID().slice(0, 8);
  const run = await request(token, `/api/sessions/${session.id}/tasks`, 'POST', { task: `Call session_note with requestId crash-${nonce} and text "c5 crash ${nonce}". Then call session_question with requestId crash-question-${nonce} and text "Which action after crash ${nonce}?" and wait for an answer.`, requestId: `crash-${nonce}`, repository: account.repository });
  const sdk = await wait(async () => (await observer.query('SELECT sdk_session_id FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2', [session.id, run.id])).rows[0]);
  const question = await wait(async () => { const value = (await request(token, `/api/sessions/${session.id}`)).runs.find(item => item.id === run.id); return value.state === 'waiting' && value.blocker === 'author_answer' ? value : null; });
  const bob = accounts[1]; const bobToken = await cookie(service, bob); const stoppedSession = await request(bobToken, '/api/sessions', 'POST', {});
  const stoppedRun = await request(bobToken, `/api/sessions/${stoppedSession.id}/tasks`, 'POST', { task: `Call session_question with requestId stopped-${nonce} and text "Stopped before crash ${nonce}?" and wait.`, requestId: `stopped-${nonce}`, repository: bob.repository });
  await wait(async () => { const value = (await request(bobToken, `/api/sessions/${stoppedSession.id}`)).runs.find(item => item.id === stoppedRun.id); return value.state === 'waiting' && value.blocker === 'author_answer' ? value : null; });
  const stopped = await request(bobToken, `/api/sessions/${stoppedSession.id}/runs/${stoppedRun.id}/stop`, 'POST', {});
  assert.equal(stopped.state, 'stopped');
  await save('live-crash-state.json', { session: session.id, run: run.id, nonce, account, sdk: sdk.sdk_session_id, question: question.questions[0].requestId, stoppedSession: stoppedSession.id, stoppedRun: stoppedRun.id, bob });
  output('crash-before-sigkill', { session: session.id, run: run.id, sdk: sdk.sdk_session_id, state: question.state, question: question.questions[0].requestId, stoppedSession: stoppedSession.id, stoppedRun: stoppedRun.id, stopped: stopped.state });
  process.kill(process.pid, 'SIGKILL');
}
async function crashRecover(service) {
  const entry = await load('live-crash-state.json'); const token = await cookie(service, entry.account);
  const before = (await request(token, `/api/sessions/${entry.session}`)).runs.find(item => item.id === entry.run);
  assert.equal(before.state, 'waiting'); assert.equal(before.blocker, 'author_answer');
  const bobToken = await cookie(service, entry.bob);
  const stopped = (await request(bobToken, `/api/sessions/${entry.stoppedSession}`)).runs.find(item => item.id === entry.stoppedRun);
  assert.equal(stopped.state, 'stopped');
  const sdk = (await observer.query('SELECT sdk_session_id FROM c5_sdk_files WHERE session_id=$1 AND run_id=$2', [entry.session, entry.run])).rows[0];
  assert.equal(sdk.sdk_session_id, entry.sdk);
  const answer = await request(token, `/api/sessions/${entry.session}/runs/${entry.run}/answer`, 'POST', { requestId: `crash-answer-${entry.nonce}`, text: 'Continue after the process crash; return the question and answer.' });
  assert.equal(answer.state, 'active');
  const final = await wait(async () => { const value = (await request(token, `/api/sessions/${entry.session}`)).runs.find(item => item.id === entry.run); return ['completed', 'failed'].includes(value.state) ? value : null; });
  assert.equal(final.state, 'completed');
  output('crash-recover', { session: entry.session, run: entry.run, sdk: sdk.sdk_session_id, before: before.state, stopped: stopped.state, answer: answer.state, final: final.state, events: final.events?.filter(item => item.text).slice(-4) });
}
async function menuRed(service) {
  const entry = await load('live-bob-state.json'); entry.cookie = await cookie(service, entry.account);
  const menu = await load('live-menu-state.json'); const target = menu.opened.find(item => item.failing);
  const follow = (await observer.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [entry.session, target.run])).rows[0]?.data;
  const parent = (await observer.query("SELECT id FROM c5_pull_requests WHERE session_id=$1 AND run_id=$2 AND operation='pr_open'", [entry.session, target.run])).rows[0];
  await review(service, entry.account, target.pr.number, 'REQUEST_CHANGES');
  const path = 'c5-menu-f2c03882.test.cjs';
  const content = "const test=require('node:test');test('live menu intentionally fails only on GitHub',()=>{if(process.env.CI==='true') throw new Error('intentional disposable menu CI failure');});\n";
  const instruction = `The linked GitHub review requests changes on disposable Bob PR #${target.pr.number}. Use only the scoped worktree tools and PR tools; these are explicitly authorized by this product, not external actions. Call pr_repair with ${JSON.stringify({ intentId: parent.id, requestId: 'c5-menu-red', edits: [{ path, content }] })}. The edit intentionally fails only when CI=true; local worktree tests must pass. The product must push the repair to the existing branch. Return the exact repaired SHA.`;
  if (!await service.sessions.dispatchFeedback({ ...follow, blocker: 'changes_requested' }, instruction)) throw new Error('Original Bob SDK failed to start menu failing repair.');
  const repaired = await wait(async () => {
    const row = (await observer.query("SELECT data FROM c5_pull_requests WHERE session_id=$1 AND run_id=$2 AND operation='pr_repair' AND data->>'requestId'='c5-menu-red'", [entry.session, target.run])).rows[0];
    if (row?.data?.headSha) return row.data;
    const state = (await request(entry.cookie, `/api/sessions/${entry.session}`)).runs.find(item => item.id === target.run);
    if (state.state === 'failed') throw new Error(`Menu repair failed: ${state.reason}`);
  }, 420000);
  const remote = await wait(async () => {
    const value = await service.sessions.pullRequests.githubPR.status({ repository: entry.account.repository, base: 'main', head: target.head, number: target.pr.number, headSha: repaired.headSha, actor: entry.account });
    return value.ci === 'failing' ? value : null;
  }, 240000);
  await service.sessions.pullRequests.poll({ sessionId: entry.session });
  output('menu-red', { session: entry.session, run: target.run, number: target.pr.number, sha: repaired.headSha, ci: remote.ci });
}
if (action === 'cookie') {
  const store = createStore({ backend: 'postgres', url: db, directory: data });
  await store.init();
  const identity = new Identity(store, { oauth: new GitHubOAuth({ device: true, clientId: env.GITHUB_CLIENT_ID }), origin, cipher: await grantCipher(data) });
  await identity.init();
  const account = accounts.find(item => item.login === selected) || accounts[0];
  try { process.stdout.write(`\n${await cookie({ identity }, account)}\n`); }
  finally { await store.close(); await observer.end(); }
  process.exit(0);
}
if (action === 'collaborator') {
  const store = createStore({ backend: 'postgres', url: db, directory: data }); await store.init();
  const identity = new Identity(store, { oauth: new GitHubOAuth({ device: true, clientId: env.GITHUB_CLIENT_ID }), origin, cipher: await grantCipher(data) });
  try {
    const [alice, bob] = accounts;
    const invited = await github({ identity }, alice, `/collaborators/${bob.login}`, 'PUT', { permission: 'push' });
    assert.ok([201, 204].includes(invited.status), JSON.stringify(invited));
    const token = (await identity.credential(bob.id)).token;
    const call = async (path, method = 'GET') => {
      const response = await fetch(`https://api.github.com${path}`, { method, headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'User-Agent': 'Archon-Lite' }, signal: AbortSignal.timeout(15000) });
      return { status: response.status, value: response.status === 204 ? null : await response.json() };
    };
    const invitations = await call('/user/repository_invitations?per_page=100');
    assert.equal(invitations.status, 200, JSON.stringify(invitations.value));
    const invite = invitations.value.find(item => item.repository?.full_name === alice.repository);
    if (invite) {
      const accepted = await call(`/user/repository_invitations/${invite.id}`, 'PATCH');
      assert.equal(accepted.status, 204, JSON.stringify(accepted.value));
      output('collaborator-accepted', { repository: alice.repository, actor: bob.login, invitation: invite.id, status: accepted.status });
    } else {
      const access = await call(`/repos/${alice.repository}/collaborators/${bob.login}/permission`);
      assert.equal(access.status, 200, JSON.stringify(access.value)); assert.ok(['write', 'admin'].includes(access.value.permission), JSON.stringify(access.value));
      output('collaborator-existing', { repository: alice.repository, actor: bob.login, permission: access.value.permission });
    }
  } finally { await store.close(); await observer.end(); }
  process.exit(0);
}
if (action === 'ambiguous-open') {
  const store = createStore({ backend: 'postgres', url: db, directory: data }); await store.init();
  const identity = new Identity(store, { oauth: new GitHubOAuth({ device: true, clientId: env.GITHUB_CLIENT_ID }), origin, cipher: await grantCipher(data) });
  const worktree = createWorktree({ store, root: join(data, 'worktrees'), sources, policy: accounts });
  const githubPR = new GitHubPR({ identity, policy: accounts });
  const original = githubPR.fetcher; let dropped;
  githubPR.fetcher = async (url, options) => {
    const response = await original(url, options);
    if (!dropped && String(url).endsWith(`/repos/${accounts[0].repository}/pulls`) && options.method === 'POST' && response.ok) {
      dropped = await response.clone().json();
      output('ambiguous-first-remote-write', { status: response.status, number: dropped.number, sha: dropped.head?.sha });
      await sleep(1000);
      throw new Error('Injected transport loss after product-created GitHub PR.');
    }
    return response;
  };
  const sessions = new Sessions(store, createAdapter({ mode: 'sdk', shared: true, baseDirectory: join(data, 'sdk') }), { shared: true, identity, policy: accounts, worktree, githubPR });
  sessions.attachIdentity(identity);
  sessions.drainGlobal = async () => {};
  const account = accounts[0]; const nonce = randomUUID().slice(0, 8); const branch = `c5/ambiguous-${nonce}`; const file = `c5-ambiguous-${nonce}.test.cjs`;
  const title = `c5 ambiguous ${nonce}`; const body = `Disposable ambiguous reconciliation from the original Alice SDK; nonce ${nonce}.`;
  const requestId = `ambiguous-open-${nonce}`;
  try {
    const session = await sessions.create(account);
    const prompt = `In ${account.repository}, use only scoped worktree and PR tools. Create ${file} with node:test content that asserts 1+1=2; do not edit package.json. Call worktree_commit once for ${file}, worktree_test on its exact returned headSha, then worktree_push once for branch ${branch} at that exact headSha. Call pr_open with ${JSON.stringify({ requestId, repository: account.repository, base: 'main', head: branch, title, body })} plus the exact headSha. If it returns 503 OR a generic "Tool execution failed" error, treat it as a lost response: call session_question once with requestId ambiguous-question-${nonce} and text "The first GitHub response was lost; wait for the operator to prepare the ambiguous remote inventory." Then wait for the author's answer. After the answer, retry the identical pr_open call once with the same requestId and exact arguments. If it returns 409 OR a generic "Tool execution failed" error, report that blocker and do not open or push another PR.`;
    const run = await sessions.submit(session.id, prompt, `ambiguous-run-${nonce}`, account);
    output('ambiguous-start', { session: session.id, run: run.id, branch, requestId });
    const question = await wait(async () => {
      const current = (await sessions.load(session.id)).runs.find(item => item.id === run.id);
      if (current.state === 'waiting' && current.blocker === 'author_answer') return current;
      if (['failed', 'blocked', 'completed'].includes(current.state)) throw new Error(`Alice ambiguous SDK stopped: ${current.reason} ${current.events?.map(item => item.text).filter(Boolean).slice(-6).join(' | ')}`);
      return null;
    }, 420000);
    assert.ok(dropped?.number);
    const closed = await github({ identity }, account, `/pulls/${dropped.number}`, 'PATCH', { state: 'closed' }); assert.equal(closed.status, 200);
    const second = await github({ identity }, account, '/pulls', 'POST', { base: 'main', head: branch, title, body });
    assert.equal(second.status, 201, JSON.stringify(second.value)); assert.notEqual(second.value.number, dropped.number);
    const inventory = await github({ identity }, account, `/pulls?state=all&base=main&head=${encodeURIComponent(`${account.login}:${branch}`)}&per_page=100`);
    assert.equal(inventory.status, 200); assert.equal(inventory.value.length, 2);
    output('ambiguous-real-candidates', { first: dropped.number, second: second.value.number, inventory: inventory.value.map(item => ({ number: item.number, state: item.state, sha: item.head.sha, title: item.title, body: item.body })) });
    await sessions.answer(session.id, run.id, `ambiguous-answer-${nonce}`, 'Remote inventory prepared: retry the exact same pr_open request ID now. Do not open a third PR.', account);
    const final = await wait(async () => {
      const current = (await sessions.load(session.id)).runs.find(item => item.id === run.id);
      const rows = (await observer.query("SELECT id,state,data FROM c5_pull_requests WHERE session_id=$1 AND operation='pr_open'", [session.id])).rows;
      if (rows.some(item => item.state === 'blocked') && ['completed', 'failed', 'blocked'].includes(current.state)) return { current, row: rows.find(item => item.state === 'blocked') };
      if (['failed', 'blocked', 'completed'].includes(current.state)) throw new Error(`Alice ambiguity result: ${current.reason} ${JSON.stringify(rows)} ${current.events?.map(item => item.text).filter(Boolean).slice(-8).join(' | ')}`);
      return null;
    }, 420000);
    const remote = await github({ identity }, account, `/pulls?state=all&base=main&head=${encodeURIComponent(`${account.login}:${branch}`)}&per_page=100`);
    assert.equal(remote.status, 200); assert.equal(remote.value.length, 2);
    assert.equal(final.row.data.requestId, requestId); assert.equal(final.row.state, 'blocked'); assert.ok(!final.row.data.pr);
    output('ambiguous-complete', { session: session.id, run: run.id, question: question.questions[0].requestId, state: final.current.state, blocker: final.row.state, candidates: remote.value.map(item => ({ number: item.number, state: item.state, sha: item.head.sha })), events: final.current.events?.map(item => item.text).filter(Boolean).slice(-8) });
  } finally { await sessions.close(); await observer.end(); }
  process.exit(0);
}
if (action === 'container-failure') {
  const store = createStore({ backend: 'postgres', url: db, directory: data }); await store.init();
  const identity = new Identity(store, { oauth: new GitHubOAuth({ device: true, clientId: env.GITHUB_CLIENT_ID }), origin, cipher: await grantCipher(data) });
  const calls = [];
  const invoke = async (command, args, options) => {
    try { const value = await execute(command, args, options); return { code: 0, stdout: value.stdout, stderr: value.stderr }; }
    catch (error) { const value = { code: Number(error.code) || 125, stdout: error.stdout || '', stderr: error.stderr || '' }; if (args[0] === 'run') calls.push({ command, args: args.slice(0, 2), image: args.at(-3), code: value.code, stderr: value.stderr }); return value; }
  };
  const docker = createDockerAdapter({ image: `node@sha256:${'0'.repeat(64)}`, command: invoke });
  const worktree = createWorktree({ store, root: join(data, 'worktrees'), sources, policy: accounts, docker });
  const executeWorktree = worktree.execute; const failures = [];
  worktree.execute = async (...args) => { try { return await executeWorktree(...args); } catch (error) { failures.push({ status: error.status, message: error.message }); throw error; } };
  const sessions = new Sessions(store, createAdapter({ mode: 'sdk', shared: true, baseDirectory: join(data, 'sdk') }), { shared: true, identity, policy: accounts, worktree });
  const account = accounts[1]; const nonce = randomUUID().slice(0, 8);
  try {
    const session = await sessions.create(account);
    const run = await sessions.submit(session.id, `Use only worktree_test in your scoped Bob worktree for disposable container failure ${nonce}. Do not edit, commit, push, or call GitHub. Return the exact tool error.`, `container-failure-${nonce}`, account);
    const final = await wait(async () => { const value = (await sessions.load(session.id)).runs.find(item => item.id === run.id); return ['completed', 'failed', 'blocked'].includes(value.state) ? value : null; }, 240000);
    assert.equal(final.state, 'failed'); assert.ok(calls.length); assert.ok([125, 126, 127].includes(calls[0].code)); assert.match(calls[0].stderr, /manifest unknown|not found|denied|failed to resolve/i);
    assert.equal(failures[0].status, 503); assert.match(failures[0].message, /container startup is unavailable/);
    const scope = { sessionId: session.id, runId: run.id, generation: 0, actor: account, repository: account.repository };
    const allocation = await worktree.allocate(scope);
    const head = (await execute('git', ['-C', allocation.path, 'rev-parse', 'HEAD'])).stdout.trim();
    const status = (await execute('git', ['-C', allocation.path, 'status', '--short'])).stdout.trim();
    assert.equal(status, '');
    output('container-failure', { session: session.id, run: run.id, state: final.state, reason: final.reason, events: final.events, docker: calls, failure: failures[0], head, status, hostExecution: false });
  } finally { await sessions.close(); await observer.end(); }
  process.exit(0);
}
if (action === 'reply-only') {
  const store = createStore({ backend: 'postgres', url: db, directory: data }); await store.init();
  const identity = new Identity(store, { oauth: new GitHubOAuth({ device: true, clientId: env.GITHUB_CLIENT_ID }), origin, cipher: await grantCipher(data) });
  const worktree = createWorktree({ store, root: join(data, 'worktrees'), sources, policy: accounts });
  const sessions = new Sessions(store, createAdapter({ mode: 'sdk', shared: true, baseDirectory: join(data, 'sdk') }), { shared: true, identity, policy: accounts, worktree });
  sessions.attachIdentity(identity);
  const account = accounts[1]; const nonce = randomUUID().slice(0, 8);
  const parent = (await observer.query("SELECT id,session_id,run_id,data FROM c5_pull_requests WHERE operation='pr_open' AND data->'pr'->>'number'='4' AND data->'actor'->>'id'=$1", [account.id])).rows[0];
  const follow = (await observer.query('SELECT data FROM c5_pr_follows WHERE session_id=$1 AND run_id=$2', [parent.session_id, parent.run_id])).rows[0]?.data;
  try {
    assert.equal(parent.data.pr.number, 4);
    const before = await github({ identity }, account, '/pulls/4'); assert.equal(before.status, 200);
    const reviews = await github({ identity }, account, '/pulls/4/reviews?per_page=100'); assert.equal(reviews.status, 200);
    assert.ok(reviews.value.some(item => item.state === 'CHANGES_REQUESTED'));
    const prompt = `A GitHub reviewer asked: "What test command does this disposable PR use, and what is the expected outcome? Please answer without changing code." For linked Bob PR #4 use only pr_repair with ${JSON.stringify({ intentId: parent.id, requestId: `reply-only-${nonce}`, comment: `The disposable PR uses npm test (node --test); the expected outcome is that the test passes. No code change is needed to answer this question. [${nonce}]` })}. Do not add edits, commit, push, or merge. Return the exact comment ID and unchanged head SHA.`;
    assert.equal(await sessions.dispatchFeedback({ ...follow, blocker: 'changes_requested', observedHeadSha: before.value.head.sha }, prompt), true);
    const done = await wait(async () => {
      const row = (await observer.query("SELECT id,state,data FROM c5_pull_requests WHERE session_id=$1 AND run_id=$2 AND operation='pr_comment' AND data->>'requestId'=$3", [parent.session_id, parent.run_id, `reply-only-${nonce}`])).rows[0];
      if (row?.state === 'confirmed') return row;
      const current = (await sessions.load(parent.session_id)).runs.find(item => item.id === parent.run_id);
      if (current.state === 'failed') throw new Error(`Bob reply-only SDK failed: ${current.reason} ${current.events?.map(item => item.text).filter(Boolean).slice(-4).join(' | ')}`);
      return null;
    }, 420000);
    const after = await github({ identity }, account, '/pulls/4'); assert.equal(after.status, 200); assert.equal(after.value.head.sha, before.value.head.sha);
    const comments = await github({ identity }, account, `/issues/4/comments?per_page=100`); assert.equal(comments.status, 200);
    const remote = comments.value.find(item => item.id === done.data.commentId);
    assert.equal(remote.user.login, account.login); assert.ok(remote.body.includes(nonce));
    const attempts = (await observer.query("SELECT data FROM c5_pull_requests WHERE session_id=$1 AND run_id=$2 AND operation='pr_repair' AND data->>'attempted'='true'", [parent.session_id, parent.run_id])).rows;
    assert.equal(attempts.length, 3);
    output('reply-only', { nonce, session: parent.session_id, run: parent.run_id, intent: parent.id, pr: parent.data.pr, before: before.value.head.sha, after: after.value.head.sha, commentId: remote.id, author: remote.user.login, comment: remote.body, attemptCount: attempts.length, state: done.state });
  } finally { await sessions.close(); await observer.end(); }
  process.exit(0);
}
const service = await startServer({ env });
try {
  await service.sessions.stopPolling();
  if (action === 'fourth') await fourth(service);
  if (action === 'loss') await loss(service);
  if (action === 'loss-merge') await lossMerge(service);
  if (action === 'other') await other(service);
  if (action === 'capacity') await capacity(service);
  if (action === 'container') await container(service);
  if (action === 'blocked-control') await blockedControl(service);
  if (action === 'crash') await crash(service);
  if (action === 'crash-recover') await crashRecover(service);
  if (action === 'menu') await menu(service);
  if (action === 'menu-red') await menuRed(service);
  if (action === 'menu-observe') await menuObserve(service);
  if (action === 'cookie') { const account = accounts.find(item => item.login === selected) || accounts[0]; const value = await cookie(service, account); process.stdout.write(`\n${value}\n`); }
  if (action === 'serve') await new Promise(resolve => { process.once('SIGTERM', resolve); process.once('SIGINT', resolve); });
} finally { await observer.end(); await service.close(); }
