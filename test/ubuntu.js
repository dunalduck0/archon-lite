import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { edgeContext, temporary, waitFor } from './helpers.js';
import * as ubuntu from '../scripts/ubuntu.js';
import { morningOptions, morningProfile, morningTask } from '../scripts/morning.js';
const { cleanup, databaseAbsent, databaseCleanup, databaseRestart, databaseSql, databaseStart, databaseStatus, databaseStore, fresh, observe, observeArtifacts, observeMemory, observePostgres, observePostgresArtifacts, origin, ready, remoteExists, restart, start, status, stop, stopWeb } = ubuntu;

const forced = process.argv.includes('--force-failure');
const databaseOnly = process.argv.includes('--database-only');
const storeOnly = process.argv.includes('--store-only');
const https = process.argv.includes('--https');
const selectionCheck = process.argv.includes('--selection-check');
const sdkFlag = process.argv.includes('--sdk');
const liveStatusFlag = process.argv.includes('--live-status');
const followPreflightFlag = process.argv.includes('--follow-preflight');
const liveFollowFlag = process.argv.includes('--live-follow-bob') || process.argv.includes('--live-follow-alice');
const morningSigninFlag = process.argv.includes('--morning-signin');
const liveRequestFlag = process.argv.includes('--live-request');
const liveMergeFlag = process.argv.includes('--live-merge');
const morningMode = morningSigninFlag || liveRequestFlag || liveMergeFlag;
const backend = databaseOnly || storeOnly || selectionCheck || followPreflightFlag || liveFollowFlag || morningMode ? 'postgres' : ubuntu.backendSelection();
const identity = process.env.IDENTITY_MODE || 'shared';
const shared = identity === 'shared';
const options = { backend, identity, ...(shared ? { oauth: 'standin', seed: 'synthetic' } : {}) };
const delay = '12000';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const nonce = `c5-${fresh().slice(3)}`;
const ids = new Set();
const discovery = new Map();
let context;
let bobContext;
let anonymousContext;
let profileRoot;
let main;
let sdk;
let completed = false;
let originalDb;
let liveOwnedWeb = false;
let liveStartAttempted = false;
const close = async () => { if (context) await context.close().catch(() => {}); context = undefined; };
async function open() { context = await edgeContext(join(profileRoot, shared ? 'c5-edge-alice' : 'c5-edge')); return context.pages()[0] || await context.newPage(); }
async function openBob() { bobContext = await edgeContext(join(profileRoot, 'c5-edge-bob')); return bobContext.pages()[0] || await bobContext.newPage(); }
async function liveProfile() {
  if (process.env.C5_MORNING_PROFILE !== '1') return temporary();
  const { mkdir } = await import('node:fs/promises');
  const path = morningProfile();
  await mkdir(path, { recursive: true, mode: 0o700 });
  return path;
}
async function request(path, method = 'GET', body) {
  const result = await fetch(`${origin}${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  return { status: result.status, body: await result.json() };
}
async function browserRequest(page, path, method = 'GET', body) {
  return page.evaluate(async ({ path, method, body }) => {
    const response = await fetch(path, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { path, method, body });
}
async function denied(page, path = '/') {
  await page.goto(`${origin}${path}`);
  await page.getByRole('button', { name: 'Sign in with GitHub' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'New session' }).count(), 0);
  assert.equal(await page.getByText('Sessions', { exact: true }).count(), 0);
}
async function signIn(page, account) {
  await denied(page);
  if (account === 'bob') await page.route('**/auth/login*', route => route.continue({ url: `${origin}/auth/login?account=bob` }));
  const login = page.waitForResponse(value => value.url().includes('/auth/login') && value.request().isNavigationRequest());
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  assert.equal((await login).status(), 302);
  await page.waitForURL(`${origin}/`);
  if (account === 'bob') await page.unroute('**/auth/login*');
  const actor = await page.waitForFunction(async account => {
    const response = await fetch('/api/identity');
    return response.ok && (await response.json()).actor.id === account;
  }, account, { timeout: 10000 }).catch(async error => {
    const response = await browserRequest(page, '/api/identity');
    throw new Error(`Synthetic ${account} sign-in returned actor ${response.body.actor?.id || 'none'} (${response.status}).`, { cause: error });
  });
  assert.ok(actor);
  await page.getByText(`Actor: ${account === 'alice' ? 'Alice' : 'Bob'}`, { exact: true }).waitFor();
  await page.getByText('Admitted roster: Alice, Bob', { exact: true }).waitFor();
}
async function author(page, task, id) {
  const article = page.locator('article').filter({ hasText: task });
  await article.getByText(`Author: ${id}`, { exact: true }).waitFor();
  return article;
}
async function control(page, session, run, action, status = 200) {
  const value = await browserRequest(page, `/api/sessions/${session}/runs/${run}/${action}`, 'POST', {});
  assert.equal(value.status, status);
  return value.body;
}
async function claim(page, session, holder) {
  const value = await browserRequest(page, `/api/sessions/${session}/claim`, 'POST', {});
  assert.equal(value.status, 200); assert.equal(value.body.turnHolder.id, holder);
}
async function state(page, task, expected) {
  const article = page.locator('article').filter({ hasText: task });
  await article.getByText(expected, { exact: true }).waitFor({ timeout: 25000 });
  return article;
}
function validateRun(run, task, state) {
  assert.equal(run.task, task); assert.equal(run.state, state); assert.match(run.id, uuid);
}
async function sqlDiscovery(session) {
  assert.match(session, uuid);
  const metadata = await databaseSql(main.id, `SELECT jsonb_build_object('creator_id',s.creator_id,'creator_login',s.creator_login,'updated_at',s.updated_at,'participants',COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',p.actor_id,'login',p.actor_login)) ORDER BY p.ordinal,p.actor_id) FROM c5_session_participants p WHERE p.session_id=s.id),'[]'::jsonb)) FROM c5_sessions s WHERE s.id='${session}'`);
  assert.equal(metadata.rows.length, 1);
  return JSON.parse(metadata.rows[0]);
}
async function correlated(session, run) {
  let last;
  for (let attempt = 0; attempt < 8; attempt++) {
    const [value, postgres] = backend === 'postgres' ? await Promise.all([observe(main.id, session), observePostgres(main.id, session)]) : [await observe(main.id, session)];
    assert.equal(value.backend.id, session);
    const storage = backend === 'postgres' ? postgres : value.disk;
    assert.equal(storage.id, session);
    assert.equal(value.storage, backend);
    const storedRun = storage.runs.find(item => item.id === run);
    const httpRun = value.backend.runs.find(item => item.id === run);
    assert.ok(storedRun); assert.ok(httpRun);
    if (backend === 'postgres') {
      assert.match(session, uuid);
      const key = JSON.stringify([value.backend.creator, value.backend.participants]);
      const cached = discovery.get(session);
      let row = cached?.key === key ? cached.row : undefined;
      const fresh = !row;
      if (fresh) {
        row = await sqlDiscovery(session); discovery.set(session, { key, row });
      }
      if (row.creator_id) storage.creator = { id: row.creator_id, ...(row.creator_login ? { login: row.creator_login } : {}) };
      storage.participants = row.participants;
      if (row.updated_at) assert.ok(Number.isFinite(Date.parse(row.updated_at)));
      if (value.backend.updatedAt) assert.ok(Number.isFinite(Date.parse(value.backend.updatedAt)));
      if (fresh && row.updated_at && value.backend.updatedAt && !storage.runs.some(entry => entry.state === 'active')) assert.equal(new Date(row.updated_at).toISOString(), value.backend.updatedAt);
      delete value.backend.updatedAt;
    }
    if (isDeepStrictEqual(storage, value.backend)) return storedRun;
    last = { storage, backend: value.backend };
    const active = storage.runs.filter(entry => entry.state === 'active' && value.backend.runs.find(other => other.id === entry.id)?.state === 'active');
    if (attempt && active.length) {
      const withoutEvents = item => ({ ...item, runs: item.runs.map(entry => active.some(other => other.id === entry.id) ? { ...entry, events: [] } : entry) });
      const ordered = active.every(entry => {
        const other = value.backend.runs.find(item => item.id === entry.id);
        const common = Math.min(entry.events.length, other.events.length);
        return isDeepStrictEqual(entry.events.slice(0, common), other.events.slice(0, common));
      });
      if (isDeepStrictEqual(withoutEvents(storage), withoutEvents(value.backend)) && ordered) return storedRun;
    }
    // A live fixture can commit between separate SSH invocations; retry to observe
    // the same committed snapshot, never accept different ordered events as equal.
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.deepEqual(last.storage, last.backend);
}
async function submit(page, task, expectedTask = task) {
  await page.getByLabel('Task').fill(task);
  const response = page.waitForResponse(value => value.url().endsWith('/tasks') && value.request().method() === 'POST');
  await page.getByRole('button', { name: 'Submit task' }).click();
  const result = await response;
  assert.equal(result.status(), 201);
  const body = await result.json();
  assert.equal(body.task, expectedTask); assert.match(body.id, uuid);
  assert.match(result.request().postDataJSON().requestId, uuid);
  assert.equal(body.requestId, result.request().postDataJSON().requestId);
  return body;
}
async function assertClean(id) {
  const value = await cleanup(id);
  assert.equal(value.listener, false);
  assert.equal(await remoteExists(id), false);
  assert.equal(existsSync(join(tmpdir(), `c5-transfer-${id}`)), false);
}
async function assertDatabaseClean(id) {
  if (main?.id === id) assert.equal((await cleanup(id)).listener, false);
  else assert.equal((await databaseCleanup(id)).listener, false);
  const absent = await databaseAbsent(id);
  assert.deepEqual(absent, { container: false, volume: false, listener: false, staging: false });
  assert.equal(await remoteExists(id), false);
  assert.equal(existsSync(join(tmpdir(), `c5-transfer-${id}`)), false);
  if (main?.id === id) assert.equal(await ready(), false);
  if (forced) console.log(`Cleanup: ${id} / container=false / volume=false / listener=false / staging=false`);
}
async function retry(session, expected, page, task = expected.task) {
  const path = `/api/sessions/${session}/tasks`;
  const body = { task, requestId: expected.requestId };
  const value = page ? await browserRequest(page, path, 'POST', body) : await request(path, 'POST', body);
  assert.equal(value.status, 201); assert.deepEqual(value.body, expected);
  const history = await correlated(session, expected.id);
  assert.deepEqual(history, expected);
}
const fixtureTask = calls => `fixture:tools ${JSON.stringify(calls)}`;
const toolCall = (name, args = {}) => ({ name, args });
const toolResults = run => {
  const event = run.events.find(item => item.type === 'result');
  assert.ok(event?.text.startsWith('Fixture tools: '), 'Fixture tool result is unavailable.');
  return JSON.parse(event.text.slice('Fixture tools: '.length));
};
const toolValue = (run, name, index = 0) => toolResults(run).filter(item => item.name === name)[index]?.value;
async function fixtureRun(page, session, run) {
  const value = await waitFor(async () => {
    const current = (await browserRequest(page, `/api/sessions/${session}`)).body.runs.find(item => item.id === run.id);
    return current.state !== 'active' && current;
  }, 25000);
  assert.equal(value.state, 'completed', `Fixture tools failed: ${value.reason || ''}`);
  return value;
}
async function homeFlow(alice, bob, aliceSession, bobSession) {
  for (const [page, own, other] of [[alice, aliceSession, bobSession], [bob, bobSession, aliceSession]]) {
    await page.goto(`${origin}/?creator=me&sort=title&direction=asc`);
    await page.getByLabel('Creator').waitFor();
    assert.equal(await page.getByLabel('Creator').inputValue(), 'me');
    const data = await browserRequest(page, '/api/sessions?creator=me&sort=title&direction=asc');
    assert.equal(data.status, 200);
    assert.ok(data.body.sessions.some(item => item.id === own));
    assert.equal(data.body.sessions.some(item => item.id === other), false);
    await page.locator(`a[href="/sessions/${own}"]`).waitFor();
    await page.getByLabel('Participant').selectOption('me');
    await page.waitForURL(/participant=me/);
    const participants = await browserRequest(page, '/api/sessions?participant=me');
    assert.ok(participants.body.sessions.some(item => item.id === own));
  }
  for (const sort of ['activity', 'created', 'title']) for (const direction of ['asc', 'desc']) {
    await alice.goto(`${origin}/?sort=${sort}&direction=${direction}`);
    await alice.getByLabel('Sort').waitFor();
    assert.equal(await alice.getByLabel('Sort').inputValue(), sort);
    assert.equal(await alice.getByLabel('Direction').inputValue(), direction);
    const result = await browserRequest(alice, `/api/sessions?sort=${sort}&direction=${direction}`);
    const values = result.body.sessions;
    await alice.locator('li a').first().waitFor();
    const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const expected = [...values].sort((a, b) => {
      const left = sort === 'title' ? a.title : Date.parse(sort === 'created' ? a.createdAt : a.activityAt);
      const right = sort === 'title' ? b.title : Date.parse(sort === 'created' ? b.createdAt : b.activityAt);
      const primary = sort === 'title' ? left.localeCompare(right) : compare(left, right);
      return (direction === 'asc' ? primary : -primary) || (direction === 'asc' ? compare(a.id, b.id) : compare(b.id, a.id));
    });
    assert.deepEqual(values.map(item => item.id), expected.map(item => item.id));
    assert.deepEqual(await alice.locator('li a').evaluateAll(items => items.map(item => item.getAttribute('href'))), values.map(item => `/sessions/${item.id}`));
  }
  await alice.goto(`${origin}/?search=${nonce}&creator=me&sort=title&direction=asc`);
  await alice.getByLabel('Search').waitFor();
  assert.equal(await alice.getByLabel('Search').inputValue(), nonce);
  await alice.reload();
  assert.equal(await alice.getByLabel('Search').inputValue(), nonce);
  await alice.locator(`a[href="/sessions/${aliceSession}"]`).waitFor();
  const restored = await browserRequest(alice, `/api/sessions?search=${nonce}&creator=me&sort=title&direction=asc`);
  assert.ok(restored.body.sessions.some(item => item.id === aliceSession));
}
async function flow4(mainSession) {
  const alice = await context.newPage(); const bob = await bobContext.newPage();
  const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
  const decision = `decision-${nonce}`;
  const other = Array.from({ length: 3 }, (_, index) => `other-${fresh().slice(3)}-${index}`);
  const sanitized = text => text.replaceAll(secret, '[REDACTED]');
  const original = `decision ${nonce} ${secret}`;
  const updated = `decision ${nonce} Alice update`;
  const final = `decision ${nonce} Bob final`;
  const note = `note ${nonce} ${secret}`;
  try {
    for (const page of [alice, bob]) {
      await page.goto(origin);
      await page.getByRole('button', { name: 'New session' }).click();
      await page.waitForURL('**/sessions/*');
    }
    const aliceSession = alice.url().split('/').at(-1); const bobSession = bob.url().split('/').at(-1);
    assert.notEqual(aliceSession, bobSession);
    assert.notEqual(aliceSession, mainSession); assert.notEqual(bobSession, mainSession);
    const aliceTask = fixtureTask([
      toolCall('session_search', { search: nonce }), toolCall('session_query', { creator: 'me', status: 'completed', sort: 'title', direction: 'asc', limit: 100 }),
      toolCall('session_note', { requestId: 'note', text: note }), toolCall('session_note', { requestId: 'note', text: note }),
      ...other.map((id, index) => toolCall('memory_create', { id, requestId: `other-${index}`, text: `noise ${index}` })),
      toolCall('memory_create', { id: decision, requestId: 'create', text: original }),
      toolCall('memory_search', { search: nonce, limit: 1 }), toolCall('memory_query', { author: 'me', limit: 100 }),
      toolCall('memory_update', { id: decision, requestId: 'alice-update', text: updated }),
      toolCall('memory_create', { id: decision, requestId: 'create', text: original }),
      toolCall('session_read')
    ]);
    const aliceSubmission = await submit(alice, aliceTask, sanitized(aliceTask));
    const aliceRun = await fixtureRun(alice, aliceSession, aliceSubmission);
    assert.ok(toolValue(aliceRun, 'session_search').some(item => item.id === mainSession));
    assert.ok(toolValue(aliceRun, 'session_query').some(item => item.id === mainSession));
    assert.equal(toolValue(aliceRun, 'session_note').id, toolValue(aliceRun, 'session_note', 1).id);
    assert.equal(toolValue(aliceRun, 'session_note').author.id, 'alice');
    assert.equal(toolValue(aliceRun, 'memory_search')[0].id, decision);
    assert.ok(toolValue(aliceRun, 'memory_query').some(item => item.id === decision));
    assert.equal(toolValue(aliceRun, 'memory_create', 3).text, sanitized(original));
    assert.equal(toolValue(aliceRun, 'memory_create', 4).text, sanitized(original));
    assert.equal(toolValue(aliceRun, 'memory_update').text, updated);
    assert.equal(toolValue(aliceRun, 'session_read').notes[0].text, sanitized(note));
    await alice.locator('#notes').getByText(sanitized(note), { exact: true }).waitFor();
    assert.equal(await alice.getByText(secret, { exact: false }).count(), 0);
    const aliceHttp = await observe(main.id, aliceSession);
    const aliceSql = await observePostgres(main.id, aliceSession);
    assert.deepEqual(aliceSql.notes, aliceHttp.backend.notes);
    assert.equal(aliceSql.notes.length, 1); assert.equal(aliceSql.notes[0].author.id, 'alice');
    const initialMemory = await observeMemory(main.id, [aliceSession]);
    assert.equal(initialMemory.entries.length, 4);
    assert.equal(initialMemory.entries.find(item => item.id === decision).text, updated);
    assert.equal(initialMemory.requests.filter(item => item.entryId === decision).length, 2);
    assert.equal(initialMemory.requests.find(item => item.operation === 'create' && item.entryId === decision).result.text, sanitized(original));
    const bobTask = fixtureTask([
      toolCall('memory_search', { search: nonce, limit: 1 }), toolCall('memory_query', { author: 'alice', limit: 100 }),
      toolCall('memory_read', { id: decision }), toolCall('session_read', { sessionId: aliceSession }),
      toolCall('memory_update', { id: decision, requestId: 'bob-update', text: final }),
      toolCall('memory_update', { id: decision, requestId: 'bob-update', text: final }), toolCall('memory_read', { id: decision })
    ]);
    const bobSubmission = await submit(bob, bobTask);
    const bobRun = await fixtureRun(bob, bobSession, bobSubmission);
    assert.equal(toolValue(bobRun, 'memory_search')[0].id, decision);
    assert.ok(toolValue(bobRun, 'memory_query').some(item => item.id === decision));
    assert.equal(toolValue(bobRun, 'memory_read').text, updated);
    assert.equal(toolValue(bobRun, 'memory_read').author.id, 'alice');
    assert.equal(toolValue(bobRun, 'session_read').notes[0].text, sanitized(note));
    assert.equal(toolValue(bobRun, 'memory_update').author.id, 'bob');
    assert.equal(toolValue(bobRun, 'memory_update').sourceRunId, bobRun.id);
    assert.equal(toolValue(bobRun, 'memory_read', 1).text, final);
    assert.equal(toolValue(bobRun, 'memory_update').id, toolValue(bobRun, 'memory_update', 1).id);
    assert.equal(await bob.getByText(secret, { exact: false }).count(), 0);
    const bobHttp = await observe(main.id, bobSession);
    const bobSql = await observePostgres(main.id, bobSession);
    assert.deepEqual(bobSql.runs, bobHttp.backend.runs);
    assert.deepEqual(toolResults(bobHttp.backend.runs[0]), toolResults(bobRun));
    const memory = await observeMemory(main.id, [aliceSession, bobSession]);
    assert.equal(memory.entries.find(item => item.id === decision).author.id, 'bob');
    assert.equal(memory.entries.find(item => item.id === decision).sourceRunId, bobRun.id);
    assert.equal(memory.entries.find(item => item.id === decision).text, final);
    assert.equal(memory.requests.filter(item => item.entryId === decision).length, 3);
    assert.equal(memory.requests.filter(item => item.requestId === 'bob-update').length, 1);
    assert.equal(memory.requests.find(item => item.requestId === 'alice-update').result.author.id, 'alice');
    assert.equal(JSON.stringify(memory).includes(secret), false);
    await homeFlow(alice, bob, aliceSession, bobSession);
    anonymousContext = await edgeContext(join(profileRoot, 'c5-edge-flow-anonymous'));
    const anonymous = anonymousContext.pages()[0] || await anonymousContext.newPage();
    await denied(anonymous, `/sessions/${aliceSession}`);
    assert.equal((await browserRequest(anonymous, `/api/sessions?search=${nonce}`)).status, 401);
    const outsider = await anonymous.goto(`${origin}/auth/login?account=outsider`);
    assert.equal(outsider.status(), 403);
    await anonymous.getByText('Not admitted.', { exact: true }).waitFor();
    assert.equal((await browserRequest(anonymous, `/api/sessions/${aliceSession}`)).status, 401);
    await anonymousContext.close(); anonymousContext = undefined;
    return { aliceSession, bobSession, decision, aliceTask, bobTask, aliceRun, bobRun, secret, note: sanitized(note), final };
  } finally { await alice.close(); await bob.close(); }
}
async function flow4Recovery(flow) {
  const alice = await context.newPage(); const bob = await bobContext.newPage();
  try {
    await alice.goto(`${origin}/sessions/${flow.aliceSession}`);
    await bob.goto(`${origin}/sessions/${flow.bobSession}`);
    await retry(flow.aliceSession, flow.aliceRun, alice, flow.aliceTask);
    await retry(flow.bobSession, flow.bobRun, bob, flow.bobTask);
    const readTask = fixtureTask([toolCall('memory_read', { id: flow.decision }), toolCall('session_read', { sessionId: flow.aliceSession })]);
    const readSubmission = await submit(bob, readTask);
    const readRun = await fixtureRun(bob, flow.bobSession, readSubmission);
    assert.equal(toolValue(readRun, 'memory_read').text, flow.final);
    assert.equal(toolValue(readRun, 'session_read').notes[0].text, flow.note);
    const memory = await observeMemory(main.id, [flow.aliceSession, flow.bobSession]);
    assert.equal(memory.entries.find(item => item.id === flow.decision).text, flow.final);
    assert.equal(memory.requests.filter(item => item.entryId === flow.decision).length, 3);
    const notes = await observePostgres(main.id, flow.aliceSession);
    assert.equal(notes.notes.length, 1); assert.equal(notes.notes[0].text, flow.note);
    assert.deepEqual(notes.notes, (await observe(main.id, flow.aliceSession)).backend.notes);
    assert.equal(JSON.stringify(memory).includes(flow.secret), false);
    await bob.locator('#runs').getByText(flow.final, { exact: false }).first().waitFor();
  } finally { await alice.close(); await bob.close(); }
}
const artifactMetadata = entry => { const { content, ...metadata } = entry; return metadata; };
async function artifactsCorrelated(flow) {
  const [http, sql] = await Promise.all([observeArtifacts(main.id, flow.session), observePostgresArtifacts(main.id, flow.session)]);
  assert.deepEqual(http.artifacts, sql);
  assert.deepEqual(http.list, sql.map(artifactMetadata));
  assert.ok(http.list.every(item => item.content === undefined && item.contentHash === undefined && item.titleHash === undefined));
  return sql;
}
async function artifactBrowser(bob, flow) {
  const list = `${origin}/sessions/${flow.session}/artifacts`;
  const requests = [];
  const listener = request => requests.push({ url: request.url(), method: request.method() });
  bob.on('request', listener);
  try {
    await bob.goto(`${origin}/sessions/${flow.session}`);
    await bob.getByRole('link', { name: 'Artifacts', exact: true }).click();
    await bob.waitForURL(list);
    await bob.getByRole('link', { name: flow.title, exact: true }).waitFor();
    const tab = await bobContext.newPage();
    try {
      await tab.goto(`${list}/${flow.markdown}`);
      await tab.locator('#artifact-content h1').waitFor();
      await tab.getByText(/Actor: Alice/).waitFor();
      assert.match(await tab.locator('#artifact-content').textContent(), /<script>window\.c5Unsafe=true<\/script>/);
      assert.equal(await tab.locator('#artifact-content script,#artifact-content img,#artifact-content iframe,#artifact-content form').count(), 0);
      assert.deepEqual(await tab.locator('#artifact-content a').evaluateAll(nodes => nodes.map(node => node.getAttribute('href'))), ['https://example.test/allowed']);
      assert.equal(await tab.evaluate(() => window.c5Unsafe), undefined);
    } finally { await tab.close(); }
    await bob.getByRole('link', { name: flow.title, exact: true }).click();
    await bob.locator('#artifact-content h1').waitFor();
    await bob.reload();
    await bob.locator('#artifact-content h1').waitFor();
    await bob.goBack();
    await bob.getByRole('link', { name: 'Edge JSON', exact: true }).waitFor();
    await bob.getByRole('link', { name: 'Edge JSON', exact: true }).click();
    assert.equal(await bob.locator('#artifact-content pre').textContent(), flow.json);
    assert.equal(await bob.locator('#artifact-content img').count(), 0);
    await bob.getByRole('link', { name: 'Artifacts', exact: true }).click();
    await bob.getByRole('link', { name: flow.title, exact: true }).click();
    await bobContext.route('https://example.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<p>Allowed link</p>' }));
    await bob.getByRole('link', { name: 'safe', exact: true }).click();
    await bob.getByText('Allowed link', { exact: true }).waitFor();
    await bob.goBack();
    await bob.locator('#artifact-content h1').waitFor();
    await bobContext.unroute('https://example.test/**');
    assert.equal(requests.some(item => item.url.includes('hostile.invalid')), false);
    assert.equal(requests.some(item => item.url.includes('/artifacts') && item.method !== 'GET'), false);
    assert.equal(requests.some(item => item.url.endsWith('/tasks')), false);
  } finally { bob.off('request', listener); }
}
async function flow5() {
  const alice = await context.newPage(); const bob = await bobContext.newPage();
  const secret = 'ghp_1234567890abcdefghijklmnopqrstuvwxyz';
  const title = `Report ${nonce}`;
  const markdown = `# Edge ${nonce}\n\n<script>window.c5Unsafe=true</script>\n<img src="https://hostile.invalid/image" onerror="window.c5Unsafe=true">\n<iframe src="https://hostile.invalid/frame"></iframe>\n<form action="https://hostile.invalid/form"><input></form>\n[bad](javascript:alert(1)) [disguised](java&#x73;cript:alert(1)) [data](data:text/html,no) [relative](../relative) ![image](https://hostile.invalid/md) [safe](https://example.test/allowed)\n ${secret}`;
  const json = JSON.stringify({ nonce, html: '<img src=x onerror=alert(1)>', password: '[REDACTED]', safe: true });
  const jsonInput = JSON.stringify({ nonce, html: '<img src=x onerror=alert(1)>', password: secret, safe: true });
  const mdRequest = randomUUID(); const jsonRequest = randomUUID();
  const md = toolCall('artifact_create', { requestId: mdRequest, title, type: 'markdown', content: markdown });
  const js = toolCall('artifact_create', { requestId: jsonRequest, title: 'Edge JSON', type: 'json', content: jsonInput });
  const task = `fixture:pause ${JSON.stringify([md, js, md])}`;
  try {
    await bob.goto(origin);
    await alice.goto(origin);
    await alice.getByRole('button', { name: 'New session' }).click();
    await alice.waitForURL('**/sessions/*');
    const session = alice.url().split('/').at(-1); assert.match(session, uuid);
    assert.deepEqual(await observePostgresArtifacts(main.id, session), []);
    assert.deepEqual((await observeArtifacts(main.id, session)).list, []);
    anonymousContext = await edgeContext(join(profileRoot, 'c5-edge-artifact-anonymous'));
    const anonymous = anonymousContext.pages()[0] || await anonymousContext.newPage();
    await denied(anonymous, `/sessions/${session}/artifacts`);
    assert.equal((await browserRequest(anonymous, `/api/sessions/${session}/artifacts`)).status, 401);
    assert.equal((await browserRequest(anonymous, `/api/sessions/${session}/artifacts/${randomUUID()}`)).status, 401);
    const outsider = await anonymous.goto(`${origin}/auth/login?account=outsider`);
    assert.equal(outsider.status(), 403);
    await anonymous.getByText('Not admitted.', { exact: true }).waitFor();
    await anonymousContext.close(); anonymousContext = undefined;
    const submitted = await submit(alice, task, task.replaceAll(secret, '[REDACTED]'));
    await state(alice, submitted.task, 'active');
    await alice.getByText('Fixture paused after artifact create.', { exact: true }).waitFor();
    const current = (await browserRequest(alice, `/api/sessions/${session}`)).body.runs[0];
    assert.equal(current.state, 'active');
    const flow = { session, title, json, markdown: undefined, jsonId: undefined, mdRequest, jsonRequest, secret, submitted, task };
    const before = await artifactsCorrelated(flow);
    assert.equal(before.length, 2);
    flow.markdown = before[0].id; flow.jsonId = before[1].id;
    assert.match(flow.markdown, uuid); assert.match(flow.jsonId, uuid); assert.notEqual(flow.markdown, flow.jsonId);
    assert.deepEqual(before.map(item => [item.sessionId, item.runId, item.operation, item.requestId, item.actor.id, item.actor.login, item.type]), [[session, submitted.id, 'artifact_create', mdRequest, 'alice', 'Alice', 'markdown'], [session, submitted.id, 'artifact_create', jsonRequest, 'alice', 'Alice', 'json']]);
    assert.equal(before[0].title, title); assert.equal(before[0].content, markdown.replaceAll(secret, '[REDACTED]'));
    assert.equal(before[1].content, json);
    assert.equal(JSON.stringify(before).includes(secret), false);
    assert.equal((await browserRequest(bob, `/api/sessions/${session}/artifacts`)).status, 200);
    assert.equal((await browserRequest(bob, `/api/sessions/${session}/artifacts?limit=0`)).status, 400);
    assert.equal((await browserRequest(bob, `/api/sessions/${session}/artifacts?offset=-1`)).status, 400);
    assert.equal((await browserRequest(bob, `/api/sessions/${session}/artifacts?limit=1&offset=1`)).body.artifacts[0].id, flow.jsonId);
    assert.equal((await browserRequest(bob, `/api/sessions/${session}/artifacts/${randomUUID()}`)).status, 404);
    await artifactBrowser(bob, flow);
    await bob.goto(origin);
    await bob.getByRole('button', { name: 'New session' }).click();
    await bob.waitForURL('**/sessions/*');
    const foreign = bob.url().split('/').at(-1);
    assert.equal((await browserRequest(bob, `/api/sessions/${foreign}/artifacts/${flow.markdown}`)).status, 404);
    assert.equal((await bob.goto(`${origin}/sessions/${foreign}/artifacts/${flow.markdown}`)).status(), 404);
    await bob.goto(`${origin}/sessions/${session}`);
    await control(bob, session, submitted.id, 'stop', 403);
    await control(bob, session, submitted.id, 'resume', 403);
    await claim(bob, session, 'bob');
    await alice.getByRole('button', { name: 'Stop' }).click();
    await state(alice, submitted.task, 'stopped');
    const stopped = (await browserRequest(alice, `/api/sessions/${session}`)).body.runs[0];
    assert.equal(stopped.id, submitted.id);
    assert.deepEqual(stopped.author, { id: 'alice', login: 'Alice' });
    assert.equal((await browserRequest(alice, `/api/sessions/${session}/tasks`, 'POST', { task: flow.task, requestId: submitted.requestId })).body.id, submitted.id);
    const bobTask = fixtureTask([toolCall('artifact_list', {}), toolCall('artifact_read', { id: flow.markdown }), toolCall('artifact_read', { id: flow.jsonId }), toolCall('artifact_list', { limit: 1, offset: 1 })]);
    const bobSubmission = await submit(bob, bobTask);
    const bobRun = await fixtureRun(bob, session, bobSubmission);
    assert.deepEqual(toolValue(bobRun, 'artifact_list').map(item => item.id), [flow.markdown, flow.jsonId]);
    assert.equal(toolValue(bobRun, 'artifact_read').actor.id, 'alice');
    assert.equal(toolValue(bobRun, 'artifact_read').content, markdown.replaceAll(secret, '[REDACTED]'));
    assert.equal(toolValue(bobRun, 'artifact_read', 1).content, json);
    assert.deepEqual(toolValue(bobRun, 'artifact_list', 1).map(item => item.id), [flow.jsonId]);
    assert.deepEqual((await artifactsCorrelated(flow)).map(item => item.id), [flow.markdown, flow.jsonId]);
    assert.equal((await observeMemory(main.id, [session])).entries.length, 0);
    flow.bobRun = bobRun; flow.bobTask = bobTask; flow.before = before;
    console.log(`PASS: shared Edge artifacts / nonce ${nonce} / session ${session} / Alice run ${submitted.id} / Bob run ${bobRun.id} / request ${mdRequest} / artifact ${flow.markdown} / independent Bob HTTP+SQL`);
    return flow;
  } finally { await alice.close(); await bob.close(); }
}
async function flow5Recovery(flow, resume = false) {
  const alice = await context.newPage(); const bob = await bobContext.newPage();
  try {
    await alice.goto(`${origin}/sessions/${flow.session}`);
    await bob.goto(`${origin}/sessions/${flow.session}`);
    const retryValue = await browserRequest(alice, `/api/sessions/${flow.session}/tasks`, 'POST', { task: flow.task, requestId: flow.submitted.requestId });
    assert.equal(retryValue.status, 201); assert.equal(retryValue.body.id, flow.submitted.id);
    const bobRetry = await browserRequest(bob, `/api/sessions/${flow.session}/tasks`, 'POST', { task: flow.bobTask, requestId: flow.bobRun.requestId });
    assert.equal(bobRetry.status, 201); assert.equal(bobRetry.body.id, flow.bobRun.id);
    assert.deepEqual(await artifactsCorrelated(flow), flow.before);
    await artifactBrowser(bob, flow);
    if (resume) {
      await control(bob, flow.session, flow.submitted.id, 'resume', 403);
      const resumed = await control(alice, flow.session, flow.submitted.id, 'resume');
      assert.equal(resumed.id, flow.submitted.id); assert.equal(resumed.generation, 1);
      const run = await fixtureRun(alice, flow.session, resumed);
      assert.equal(run.id, flow.submitted.id); assert.equal(run.generation, 1);
      assert.deepEqual(toolResults(run).filter(item => item.name === 'artifact_create').map(item => item.value.id), [flow.markdown, flow.jsonId, flow.markdown]);
      assert.deepEqual(await artifactsCorrelated(flow), flow.before);
      assert.equal((await observeMemory(main.id, [flow.session])).entries.length, 0);
      assert.equal((await browserRequest(bob, `/api/sessions/${flow.session}/artifacts/${flow.markdown}`)).body.actor.id, 'alice');
      console.log(`PASS: shared artifact replay / session ${flow.session} / same Alice run ${run.id} / generation ${run.generation} / IDs ${flow.markdown},${flow.jsonId} / no duplicate or Memory`);
    }
  } finally { await alice.close(); await bob.close(); }
}
async function browserHistory(page, link, runs) {
  await page.goto(link); await page.reload();
  for (const run of runs) {
    const article = page.locator('article').filter({ hasText: run.task });
    await article.getByText(run.state, { exact: true }).waitFor();
    if (run.reason && run.state !== 'completed') await article.getByText(run.reason, { exact: true }).waitFor();
    for (const event of run.events) await article.getByText(event.text, { exact: true }).first().waitFor();
  }
}
async function cli(action, ...args) {
  const command = process.env.npm_execpath ? [process.env.npm_execpath, 'run', 'deploy:ubuntu', '--', action, ...args] : ['scripts/ubuntu.js', action, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, command, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let output = ''; let errors = '';
    child.stdout.on('data', chunk => { output = (output + chunk).slice(-16000); });
    child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); });
    child.once('error', reject);
    child.once('close', code => {
      if (code !== 0) { reject(new Error(errors || output)); return; }
      const line = output.split(/\r?\n/).findLast(value => value.startsWith('{'));
      try { if (!line) throw new Error('CLI returned no structured state.'); resolve(JSON.parse(line)); } catch (error) { reject(error); }
    });
  });
}
async function smoke() {
  const id = fresh(); ids.add(id);
  const value = await cli('start', '--id', id);
  assert.equal(value.id, id);
  assert.equal(value.backend, 'postgres'); assert.equal(value.health, true); assert.equal(value.windowsHealth, true);
  assert.equal(value.identity, identity);
  const current = await cli('status');
  assert.equal(current.id, value.id); assert.equal(current.pid, value.pid); assert.equal(current.listener, true);
  assert.equal(current.backend, 'postgres'); assert.equal(current.database.container, `c5-postgres-${value.id}`);
  assert.equal(current.database.volume, `c5-postgres-${value.id}-data`); assert.equal(current.database.ready, true);
  const stopped = await cli('stop');
  assert.equal(stopped.id, value.id); assert.equal(stopped.pid, value.pid); assert.equal(stopped.listener, false);
  assert.equal(stopped.database.listener, false); assert.equal(stopped.database.container, current.database.container);
  assert.equal(stopped.database.volume, current.database.volume); assert.equal(stopped.database.volumePresent, true);
  assert.equal((await databaseStatus(value.id)).volumePresent, true);
  assert.equal(await ready(), false);
  await assertDatabaseClean(value.id);
  ids.delete(value.id);
  console.log(`PASS: npm deploy:ubuntu start/status/stop / ${value.id} / owned Web+PostgreSQL / cleanup`);
}
async function mismatch() {
  const id = fresh(); ids.add(id);
  // No remote helper is present for this ID: only scoped cleanup is permitted, not takeover.
  await assert.rejects(start({ id, track: false, ...options }), /Port 4501 is occupied/);
  await assert.rejects(stop(id), /Port 4501 is occupied without owned metadata/);
  assert.equal(await ready(), true);
  const current = await status(main.id);
  assert.equal(current.pid, main.pid);
  assert.equal(current.listener, true);
  if (backend === 'postgres') { assert.equal(current.backend, 'postgres'); assert.equal(current.database.container, `c5-postgres-${main.id}`); assert.equal(current.database.ready, true); }
  await assertClean(id);
  ids.delete(id);
}
async function sdkAttempt() {
  const value = await restart(main.id, { mode: 'sdk', track: false, ...options });
  main = value;
  const session = (await request('/api/sessions', 'POST', {})).body.id;
  const submitted = await request(`/api/sessions/${session}/tasks`, 'POST', { task: 'Reply with hello only.', requestId: fresh() });
  assert.equal(submitted.status, 201);
  const run = submitted.body;
  const outcome = await waitFor(async () => {
    const current = (await request(`/api/sessions/${session}`)).body.runs.find(value => value.id === run.id);
    return current.state !== 'active' && current;
  }, 75000);
  const reason = outcome.reason;
  assert.equal(outcome.mode, 'sdk');
  assert.ok(['completed', 'failed'].includes(outcome.state));
  if (outcome.state === 'completed') assert.ok(outcome.events.some(event => event.type === 'result' && event.text.trim()));
  else assert.ok(reason && !/https?:|token|password|credential/i.test(reason) || /credentials were not found/.test(reason));
  sdk = { session, run: outcome.id, mode: outcome.mode, state: outcome.state, reason, result: outcome.state === 'completed' };
  console.log(`SDK Ubuntu: ${JSON.stringify(sdk)}`);
}
async function sharedFlow() {
  let page = await open();
  const bob = await openBob();
  await denied(page);
  for (const path of ['/api/sessions', '/api/identity']) assert.equal((await request(path)).status, 401);
  assert.equal((await request('/health')).status, 200);
  await signIn(page, 'alice');
  await signIn(bob, 'bob');
  await page.goto(origin);
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.equal(await page.evaluate(() => typeof crypto.randomUUID), 'undefined');
  assert.equal(await page.evaluate(() => typeof crypto.getRandomValues), 'function');
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL('**/sessions/*');
  const link = page.url(); const session = link.split('/').at(-1);
  assert.match(session, uuid);
  await page.getByText('Turn holder: Alice', { exact: true }).waitFor();
  await bob.goto(link);
  await bob.getByText('Turn holder: Alice', { exact: true }).waitFor();
  assert.equal(await bob.getByRole('button', { name: 'Submit task' }).isEnabled(), false);
  anonymousContext = await edgeContext(join(profileRoot, 'c5-edge-anonymous'));
  const anonymous = anonymousContext.pages()[0] || await anonymousContext.newPage();
  await denied(anonymous, `/sessions/${session}`);
  assert.equal((await browserRequest(anonymous, `/api/sessions/${session}`)).status, 401);
  await anonymousContext.close(); anonymousContext = undefined;
  const forbidden = await browserRequest(bob, `/api/sessions/${session}/tasks`, 'POST', { task: 'nonholder', requestId: fresh() });
  assert.equal(forbidden.status, 403);
  const first = await submit(page, nonce);
  assert.deepEqual(first.author, { id: 'alice', login: 'Alice' });
  assert.equal(first.mode, 'fixture'); assert.equal(first.state, 'active');
  assert.equal((await browserRequest(bob, `/api/sessions/${session}`)).body.runs[0].task, nonce);
  const active = await correlated(session, first.id);
  assert.equal(active.requestId, first.requestId); assert.equal(active.task, nonce);
  assert.deepEqual(active.author, first.author); assert.equal(active.state, 'active');
  if (forced) {
    const live = await status(main.id);
    assert.equal(live.listener, true); assert.equal(await ready(), true); assert.equal(live.database.ready, true);
    console.log(`Forced: ${main.id} / nonce ${nonce} / session ${session} / run ${first.id} / Edge+HTTP+postgres shared live`);
    throw new Error('Forced failure after shared Edge nonce submission with owned Web and database live.');
  }
  await author(page, nonce, 'Alice');
  await author(bob, nonce, 'Alice');
  assert.equal(await bob.getByRole('button', { name: 'Stop' }).count(), 0);
  await control(bob, session, first.id, 'stop', 403);
  await control(bob, session, first.id, 'resume', 403);
  await bob.getByRole('button', { name: 'Claim turn' }).click();
  await bob.getByText('Turn holder: Bob', { exact: true }).waitFor();
  await page.getByText('Turn holder: Bob', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Submit task' }).isEnabled(), false);
  const queued = await submit(bob, 'Bob queued');
  assert.deepEqual(queued.author, { id: 'bob', login: 'Bob' }); assert.equal(queued.state, 'queued');
  await author(page, 'Bob queued', 'Bob');
  await page.getByText('Queue: Bob', { exact: true }).waitFor();
  const afterClaim = await correlated(session, first.id);
  assert.deepEqual(afterClaim.author, first.author);
  const queueSql = await observePostgres(main.id, session);
  assert.deepEqual(queueSql.turnHolder, { id: 'bob', login: 'Bob' });
  assert.equal(queueSql.runs.find(run => run.id === queued.id).queueOrder, 1);
  assert.equal((await browserRequest(bob, `/api/sessions/${session}/tasks`, 'POST', { task: nonce, requestId: first.requestId })).status, 409);
  assert.equal((await browserRequest(page, `/api/sessions/${session}/tasks`, 'POST', { task: 'changed', requestId: first.requestId })).status, 409);
  const signedOutNavigation = page.waitForURL(`${origin}/`, { waitUntil: 'commit' });
  await page.getByRole('button', { name: 'Sign out' }).click();
  await signedOutNavigation;
  await page.getByRole('button', { name: 'Sign in with GitHub' }).waitFor();
  const signedOut = await correlated(session, first.id);
  assert.equal(signedOut.state, 'active');
  assert.equal((await browserRequest(page, `/api/sessions/${session}`)).status, 401);
  const reopened = await context.newPage();
  await denied(reopened, `/sessions/${session}`);
  assert.equal((await browserRequest(reopened, `/api/sessions/${session}`)).status, 401);
  await signIn(reopened, 'alice');
  await reopened.goto(link);
  await author(reopened, nonce, 'Alice');
  await author(reopened, 'Bob queued', 'Bob');
  await reopened.getByText('Turn holder: Bob', { exact: true }).waitFor();
  assert.equal((await browserRequest(reopened, `/api/sessions/${session}`)).body.runs.length, 2);
  page = reopened;
  await state(page, nonce, 'completed');
  await state(bob, 'Bob queued', 'active');
  const completedRun = await correlated(session, first.id);
  validateRun(completedRun, nonce, 'completed');
  assert.deepEqual(completedRun.author, first.author);
  assert.deepEqual(completedRun.events, [
    { seq: 1, type: 'progress', text: 'Fixture progress 1' }, { seq: 2, type: 'progress', text: 'Fixture progress 2' }, { seq: 3, type: 'result', text: `Fixture response: ${nonce}` }
  ]);
  await retry(session, completedRun, page);
  await state(bob, 'Bob queued', 'completed');
  const queuedRun = await correlated(session, queued.id);
  validateRun(queuedRun, 'Bob queued', 'completed');
  assert.deepEqual(queuedRun.author, queued.author);
  await retry(session, queuedRun, bob);
  await claim(page, session, 'alice');
  await page.getByText('Turn holder: Alice', { exact: true }).waitFor();
  const stopped = await submit(page, 'stop me');
  await state(page, 'stop me', 'active');
  await control(bob, session, stopped.id, 'stop', 403);
  await claim(bob, session, 'bob');
  const next = await submit(bob, 'Bob second');
  assert.equal(next.state, 'queued');
  await page.getByText('Queue: Bob', { exact: true }).waitFor();
  await state(page, 'stop me', 'active');
  await page.locator('article').filter({ hasText: 'stop me' }).getByRole('button', { name: 'Stop' }).click();
  await state(page, 'stop me', 'stopped');
  await state(bob, 'Bob second', 'active');
  assert.equal(await bob.locator('article').filter({ hasText: 'stop me' }).getByRole('button', { name: 'Resume' }).count(), 0);
  await control(bob, session, stopped.id, 'resume', 403);
  const stoppedRun = await correlated(session, stopped.id);
  validateRun(stoppedRun, 'stop me', 'stopped');
  assert.equal(stoppedRun.reason, 'Stopped by the author.');
  assert.deepEqual(stoppedRun.author, { id: 'alice', login: 'Alice' });
  await retry(session, stoppedRun, page);
  await page.locator('article').filter({ hasText: 'stop me' }).getByRole('button', { name: 'Resume' }).click();
  await state(page, 'stop me', 'queued');
  await bob.getByText('Queue: Alice', { exact: true }).waitFor();
  assert.equal((await control(page, session, stopped.id, 'resume')).id, stopped.id);
  const resumed = await correlated(session, stopped.id);
  assert.equal(resumed.generation, 1); assert.equal(resumed.state, 'queued');
  await bob.locator('article').filter({ hasText: 'Bob second' }).getByRole('button', { name: 'Stop' }).click();
  await state(bob, 'Bob second', 'stopped');
  await state(page, 'stop me', 'active');
  assert.equal((await control(page, session, stopped.id, 'resume')).id, stopped.id);
  await state(page, 'stop me', 'completed');
  const resumedRun = await correlated(session, stopped.id);
  validateRun(resumedRun, 'stop me', 'completed');
  assert.equal(resumedRun.generation, 1);
  assert.deepEqual(resumedRun.author, { id: 'alice', login: 'Alice' });
  assert.deepEqual(resumedRun.events, [
    ...stoppedRun.events, ...['Fixture progress 1', 'Fixture progress 2', 'Fixture response: stop me'].map((text, index) => ({ seq: stoppedRun.events.length + index + 1, type: index === 2 ? 'result' : 'progress', text }))
  ]);
  const secondRun = await correlated(session, next.id);
  validateRun(secondRun, 'Bob second', 'stopped');
  assert.deepEqual(secondRun.author, { id: 'bob', login: 'Bob' });
  assert.deepEqual(secondRun.events, [{ seq: 1, type: 'progress', text: 'Fixture progress 1' }].slice(0, secondRun.events.length));
  assert.ok(secondRun.events.length <= 1);
  await retry(session, resumedRun, page);
  await retry(session, secondRun, bob);
  const failedSubmission = await browserRequest(bob, `/api/sessions/${session}/tasks`, 'POST', { task: 'fail', requestId: fresh() });
  assert.equal(failedSubmission.status, 201);
  await state(bob, 'fail', 'failed');
  const failed = await correlated(session, failedSubmission.body.id);
  validateRun(failed, 'fail', 'failed');
  assert.equal(failed.reason, 'Agent execution failed. Please retry with a new task.');
  await retry(session, failed, bob);
  const flow = await flow4(session);
  const artifactFlow = await flow5();
  const interrupted = await submit(bob, 'interrupt me');
  await bob.locator('article').filter({ hasText: 'interrupt me' }).getByText('Fixture progress 1', { exact: true }).waitFor();
  const originalPid = main.pid;
  const web = await stopWeb(main.id);
  assert.equal(web.pid, originalPid); assert.equal(web.listener, false);
  const beforeRestart = (await observePostgres(main.id, session)).runs.find(run => run.id === interrupted.id);
  validateRun(beforeRestart, 'interrupt me', 'active');
  assert.equal(beforeRestart.events[0].seq, 1);
  main = await start({ id: main.id, mode: 'fixture', delay, fixture: 'fail', track: false, reuse: true, ...options });
  assert.notEqual(main.pid, originalPid); assert.equal(main.mode, 'fixture');
  const live = await status(main.id);
  assert.equal(live.database.containerId, originalDb.containerId); assert.equal(live.database.ready, true);
  const interruptedRun = await correlated(session, interrupted.id);
  validateRun(interruptedRun, 'interrupt me', 'interrupted');
  assert.equal(interruptedRun.reason, 'Service restarted while this run was active; it was not retried.');
  assert.deepEqual(interruptedRun.author, { id: 'bob', login: 'Bob' });
  const expected = [completedRun, queuedRun, resumedRun, secondRun, failed, interruptedRun];
  await browserHistory(page, link, expected);
  await browserHistory(bob, link, expected);
  for (const run of expected) await retry(session, run, run.author.id === 'alice' ? page : bob);
  await flow5Recovery(artifactFlow);
  const stoppedService = await stopWeb(main.id);
  assert.equal(stoppedService.pid, main.pid); assert.equal(stoppedService.exited, true); assert.equal(stoppedService.listener, false);
  assert.equal(await ready(), false);
  assert.equal((await databaseStatus(main.id)).ready, true);
  assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
  assert.deepEqual(await observePostgresArtifacts(main.id, artifactFlow.session), artifactFlow.before);
  const restarted = await databaseRestart(main.id);
  assert.equal(restarted.containerId, originalDb.containerId); assert.equal(restarted.volume, originalDb.volume); assert.equal(restarted.ready, true);
  assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
  assert.deepEqual(await observePostgresArtifacts(main.id, artifactFlow.session), artifactFlow.before);
  main = await start({ id: main.id, mode: 'fixture', delay, fixture: 'fail', track: false, reuse: true, ...options });
  assert.equal(main.windowsHealth, true); assert.equal(main.backend, 'postgres');
  assert.equal((await status(main.id)).database.containerId, originalDb.containerId);
  await browserHistory(page, link, expected);
  for (const run of expected) await retry(session, run, run.author.id === 'alice' ? page : bob);
  const history = await observe(main.id, session);
  assert.deepEqual(history.backend.runs, expected);
  const finalSql = await observePostgres(main.id, session);
  const finalMetadata = await sqlDiscovery(session);
  assert.deepEqual(history.backend.creator, { id: finalMetadata.creator_id, login: finalMetadata.creator_login });
  assert.deepEqual(history.backend.participants, finalMetadata.participants);
  assert.equal(history.backend.updatedAt, new Date(finalMetadata.updated_at).toISOString());
  const { creator, participants, updatedAt, ...backend } = history.backend;
  assert.deepEqual(finalSql, backend);
  assert.deepEqual(history.backend.turnHolder, { id: 'bob', login: 'Bob' });
  assert.equal(await page.getByRole('button', { name: 'Submit task' }).isEnabled(), false);
  assert.equal(await bob.getByRole('button', { name: 'Submit task' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Stop' }).count(), 0);
  assert.equal(await bob.getByRole('button', { name: 'Stop' }).count(), 0);
  await flow4Recovery(flow);
  await flow5Recovery(artifactFlow, true);
  const finalStop = await stop(main.id);
  assert.equal(finalStop.pid, main.pid); assert.equal(finalStop.exited, true); assert.equal(finalStop.listener, false);
  assert.equal(await ready(), false); assert.equal(finalStop.database.listener, false);
  assert.equal(finalStop.database.volumePresent, true);
  await assertDatabaseClean(main.id);
  ids.delete(main.id);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-alice')), true);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-bob')), true);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-anonymous')), true);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-artifact-anonymous')), true);
  completed = true;
  console.log(`PASS: shared Windows Edge Alice/Bob / Ubuntu nonce ${nonce} / session ${session} / run ${first.id} / independent SQL+HTTP / admission / claim / FIFO / forbidden controls / sign-out / no replay / restarts / cleanup`);
}
async function databaseCheck() {
  assert.equal(typeof databaseStart, 'function', 'database-only lifecycle is not implemented');
  const id = fresh(); ids.add(id);
  const value = await databaseStart({ id });
  assert.equal(value.id, id); assert.equal(value.container, `c5-postgres-${id}`);
  assert.equal(value.volume, `c5-postgres-${id}-data`); assert.equal(value.database, 'c5-postgres');
  assert.equal(value.version, 17); assert.equal(value.memory, 1073741824);
  assert.deepEqual(value.bindings, ['127.0.0.1:4502']);
  assert.equal(value.ready, true); assert.equal(value.authenticated, true);
  assert.equal(value.docker, '29'); assert.equal(value.rootless, true);
  assert.equal(value.image, 'sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325');
  assert.equal(JSON.stringify(value).includes('password'), false);
  const competitor = fresh(); ids.add(competitor);
  await assert.rejects(databaseStart({ id: competitor }), /Port 4502 is occupied/);
  await assert.rejects(databaseCleanup(id, competitor), /ownership mismatch/i);
  const current = await databaseStatus(id);
  assert.equal(current.containerId, value.containerId); assert.equal(current.volume, value.volume);
  assert.equal(current.ready, true);
  await assertClean(competitor); ids.delete(competitor);
  const authentication = await databaseSql(id, "SELECT address, auth_method FROM pg_hba_file_rules WHERE type='host' AND (address='127.0.0.1' OR address='all') ORDER BY line_number;");
  assert.ok(authentication.rows.includes('127.0.0.1|scram-sha-256'), `TCP authentication must require SCRAM: ${authentication.rows.join(',')}`);
  await assert.rejects(databaseSql(id, 'SELECT 1', true), /authentication failed/i);
  const table = 'c5_lifecycle';
  assert.equal((await databaseSql(id, `CREATE TABLE ${table} (nonce text NOT NULL); INSERT INTO ${table} VALUES ('${nonce}');`)).ok, true);
  assert.equal((await databaseSql(id, `SELECT nonce FROM ${table};`)).rows[0], nonce);
  if (forced) {
    console.log(`Forced: ${id} / nonce ${nonce} / database live`);
    throw new Error('Forced failure after independent SQL nonce with owned database live.');
  }
  const restarted = await databaseRestart(id);
  assert.equal(restarted.containerId, value.containerId);
  assert.equal(restarted.volume, value.volume);
  assert.equal(restarted.ready, true);
  assert.equal((await databaseSql(id, `SELECT nonce FROM ${table};`)).rows[0], nonce);
  const removal = await databaseCleanup(id);
  assert.equal(removal.removed, true); assert.equal(removal.listener, false);
  assert.equal(removal.container, false); assert.equal(removal.volume, false);
  assert.equal(await remoteExists(id), false);
  assert.deepEqual(await databaseAbsent(id), { container: false, volume: false, listener: false, staging: false });
  ids.delete(id);
  const timeout = fresh(); ids.add(timeout);
  await assert.rejects(databaseStart({ id: timeout, timeout: 1 }), /Timed out.*after allocation/i);
  const timed = await databaseStatus(timeout);
  assert.equal(timed.allocated, true);
  const timedCleanup = await databaseCleanup(timeout);
  assert.equal(timedCleanup.removed, true); assert.equal(timedCleanup.listener, false);
  assert.equal(timedCleanup.container, false); assert.equal(timedCleanup.volume, false);
  assert.equal(await remoteExists(timeout), false);
  assert.deepEqual(await databaseAbsent(timeout), { container: false, volume: false, listener: false, staging: false });
  ids.delete(timeout);
  console.log(`PASS: Ubuntu PostgreSQL ${nonce} / authenticated SQL / restart / competing allocation / mismatch / timeout / cleanup`);
}
async function storeCheck() {
  const id = fresh(); ids.add(id);
  const database = await databaseStart({ id });
  assert.equal(database.ready, true);
  const value = await databaseStore(id, https);
  assert.equal(value.passed, true);
  if (https) assert.equal(value.https, true);
  console.log(`PASS: Ubuntu real PostgreSQL Store${https ? ' / HTTPS' : ''} / ${value.evidence}`);
  for (const line of value.transcript || []) console.log(`PROOF: ${line}`);
  await assertDatabaseClean(id);
  ids.delete(id);
}
async function liveSignIn(page, expected) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'Sign in with GitHub' }).waitFor();
  await page.getByRole('button', { name: 'Sign in with GitHub' }).click();
  await page.waitForURL('**/auth/device?state=*');
  const code = (await page.locator('h2').textContent()).trim();
  assert.match(code, /^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
  console.log(`DEVICE ${expected.login}: authorize at https://github.com/login/device with ${code}`);
  await page.waitForURL(`${origin}/`, { timeout: liveStatusOptions.browserTimeout });
  const value = await browserRequest(page, '/api/identity');
  assert.equal(value.status, 200); assert.equal(value.body.actor.id, expected.id);
  assert.equal(value.body.actor.login.toLowerCase(), expected.login);
  assert.ok(value.body.roster.some(item => item.id === expected.id));
}
const liveAccounts = [{ id: '51274745', login: 'dunalduck0', repository: 'dunalduck0/archon-lite-arena-c5', automaticMerge: true, ineligibleReviewers: ['dunalduck2'] }, { id: '371530974', login: 'dunalduck2', repository: 'dunalduck2/archon-lite-arena-bob', checks: false }];
let liveStatusOptions;
async function liveBrowserSession(page) {
  await page.goto(origin);
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL('**/sessions/*');
  const session = page.url().split('/').at(-1); assert.match(session, uuid);
  return session;
}
async function liveTask(page, session, task) {
  await page.goto(`${origin}/sessions/${session}`);
  const claim = await browserRequest(page, `/api/sessions/${session}/claim`, 'POST', {});
  assert.equal(claim.status, 200);
  const run = await submit(page, task);
  assert.equal(run.mode, 'sdk');
  const value = await waitFor(async () => {
    const result = await browserRequest(page, `/api/sessions/${session}`);
    if (result.status !== 200) throw new Error('Live Edge session unavailable.');
    const current = result.body.runs.find(item => item.id === run.id);
    return current && !['active', 'queued', 'waiting'].includes(current.state) && current;
  }, 180000);
  assert.equal(value.state, 'completed', `Live SDK failed: ${value.reason || ''}`);
  assert.equal(value.mode, 'sdk');
  assert.equal(value.requestId, run.requestId);
  assert.ok(value.events.some(item => item.type === 'result'));
  return value;
}
async function livePRs(page, session) {
  const result = await browserRequest(page, `/api/sessions/${session}/pull-requests`);
  assert.equal(result.status, 200);
  return result.body.pullRequests;
}
function liveLinked(items, number) {
  const linked = items.filter(item => item.pr && (number === undefined || item.pr.number === number));
  assert.equal(linked.length, 1, 'Live session must resolve exactly one linked PR; provide --number when ambiguous.');
  return linked[0];
}
async function liveMenu(page, session, linked) {
  await page.goto(`${origin}/sessions/${session}`);
  await page.getByRole('button', { name: /PRs \(/ }).waitFor();
  const link = page.getByRole('link', { name: 'Open', exact: true }).filter({ has: page.getByText(linked.title, { exact: true }) });
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), linked.pr.url);
  assert.equal(await link.getAttribute('target'), '_blank');
  assert.equal(await link.getAttribute('rel'), 'noopener noreferrer');
  await page.reload();
  await link.waitFor();
  assert.equal(await link.getAttribute('href'), linked.pr.url);
}
async function liveCorrelation(session, runs, linked, account, waiting = false) {
  const http = await ubuntu.liveHttp(main.id, session);
  const sql = await ubuntu.observePostgresPullRequests(main.id, session);
  const independent = await ubuntu.liveGithub(main.id, account, linked.repository, linked.pr.number);
  const sqlLinked = sql.find(item => item.id === linked.id);
  assert.ok(sqlLinked);
  assert.equal(sqlLinked.runId, linked.runId); assert.equal(sqlLinked.requestId, linked.requestId);
  assert.equal(sqlLinked.actor.id, linked.actor.id); assert.equal(sqlLinked.headSha, linked.headSha);
  assert.equal(sqlLinked.pr.url, linked.pr.url);
  assert.equal(independent.url, linked.pr.url); assert.equal(independent.headSha, linked.headSha);
  if (linked.lifecycle) {
    assert.equal(linked.lifecycle.headSha, linked.headSha);
    if (waiting && linked.lifecycle.state === 'unknown') assert.equal(linked.lifecycle.ci, 'unknown');
    else { assert.equal(linked.lifecycle.state, independent.lifecycle.state); assert.equal(linked.lifecycle.ci, independent.lifecycle.ci); }
  } else if (!waiting) throw new Error('Live PR lifecycle is unavailable.');
  for (const reader of liveAccounts) {
    const observed = http[reader.login];
    assert.equal(observed.actor.id, reader.id); assert.equal(observed.session, session);
    const stored = observed.pullRequests.find(item => item.id === linked.id);
    assert.ok(stored); assert.equal(stored.headSha, linked.headSha); assert.equal(stored.pr.url, linked.pr.url);
    for (const run of runs) {
      const match = observed.runs.find(item => item.id === run.id);
      assert.ok(match); assert.equal(match.requestId, run.requestId); assert.equal(match.author.id, run.author.id); assert.equal(match.mode, 'sdk');
    }
  }
  if (account === 'bob') assert.equal(linked.lifecycle?.ci || linked.ci, 'unknown');
  else if (!waiting) {
    const check = linked.lifecycle.checks.find(item => item.required && /(?:^|[ /])test$/i.test(item.name));
    assert.ok(check, 'Alice configured test check must exist.');
    assert.equal(check.state, 'passing');
    assert.equal(linked.lifecycle.ci, 'passing');
    assert.ok(linked.lifecycle.reviews.some(item => item.state === 'APPROVED'));
    assert.equal(linked.lifecycle.gateBlockers.length, 0);
  }
  return { http, sql, independent };
}
async function liveStatus() {
  liveStatusOptions = ubuntu.liveStatusOptions(process.argv.slice(2));
  const supplied = liveStatusOptions;
  if (selectionCheck || databaseOnly || storeOnly || sdkFlag || forced || backend !== 'postgres' || identity !== 'shared') throw new Error('Live status requires shared PostgreSQL and cannot combine offline, forced or synthetic flags.');
  if (!await remoteExists(supplied.id)) throw new Error('Live status requires the existing owned PostgreSQL/grant deployment.');
  let deployment = await status(supplied.id);
  assert.equal(deployment.backend, 'postgres'); assert.equal(deployment.database.ready, true);
  if (supplied.refresh) {
    if (deployment.pid || deployment.listener) throw new Error('Stop the owned Web service before --refresh.');
    await ubuntu.liveRefresh(supplied.id);
  }
  const preflight = await ubuntu.livePreflight(supplied.id, supplied);
  assert.deepEqual(preflight.accounts.map(item => item.id), liveAccounts.map(item => item.id));
  if (!deployment.pid || supplied.restart) {
    if (deployment.pid) await stopWeb(supplied.id);
    assert.equal(await ready(), false, 'Port 4501 is occupied without owned Web metadata.');
    liveStartAttempted = true;
    main = await start({ id: supplied.id, mode: 'sdk', reuse: true, track: false, backend: 'postgres', identity: 'shared', oauth: 'github', clientId: process.env.GITHUB_CLIENT_ID || 'Ov23lir7EqEd0valI9UY', roster: JSON.stringify(liveAccounts), bobLogin: liveAccounts[1].login, bobRepository: 'dunalduck2/archon-lite-arena-bob' });
    liveOwnedWeb = true;
  } else {
    assert.equal(deployment.live, true); assert.equal(deployment.health, true); assert.equal(deployment.mode, 'sdk'); assert.equal(deployment.oauth, 'github');
    main = deployment;
  }
  profileRoot = await temporary();
  const alice = await open(); const bob = await openBob();
  for (const [page, account] of [[alice, liveAccounts[0]], [bob, liveAccounts[1]]]) await liveSignIn(page, account);
  anonymousContext = await edgeContext(join(profileRoot, 'c5-edge-anonymous'));
  const anonymous = anonymousContext.pages()[0] || await anonymousContext.newPage();
  await denied(anonymous);
  assert.equal((await browserRequest(anonymous, '/api/identity')).status, 401);
  const aliceSession = supplied.session || await liveBrowserSession(alice);
  if (supplied.number !== undefined) assert.ok((await livePRs(alice, aliceSession)).some(item => item.pr?.number === supplied.number), 'Operator-selected PR is not linked.');
  let linked;
  if (supplied.session) linked = liveLinked(await livePRs(alice, aliceSession), supplied.number);
  else {
    const fields = { requestId: randomUUID(), repository: 'dunalduck0/archon-lite-arena-c5', base: 'main', head: supplied.alice.head, headSha: supplied.alice.sha, title: `c5 live status ${nonce}` };
    await liveTask(alice, aliceSession, `Call pr_open exactly once with ${JSON.stringify(fields)}. Then return only the linked PR URL.`);
    linked = liveLinked(await livePRs(alice, aliceSession));
    assert.equal(linked.requestId, fields.requestId); assert.equal(linked.headSha, fields.headSha);
  }
  const runs = [];
  for (const [page, account] of [[alice, liveAccounts[0]], [bob, liveAccounts[1]]]) {
    const before = (await livePRs(page, aliceSession)).find(item => item.id === linked.id);
    const task = `Call pr_status exactly once with ${JSON.stringify({ intentId: linked.id })}. Then return only the linked PR URL. Nonce ${nonce}`;
    const run = await liveTask(page, aliceSession, task);
    assert.equal(run.author.id, account.id); assert.equal(run.task, task);
    runs.push(run);
    const after = (await livePRs(page, aliceSession)).find(item => item.id === linked.id);
    assert.ok(after.lifecycle);
    if (before.lifecycle?.observedAt) assert.ok(Date.parse(after.lifecycle.observedAt) > Date.parse(before.lifecycle.observedAt), 'Live SDK status did not refresh the persisted observation.');
  }
  linked = liveLinked(await livePRs(alice, aliceSession), linked.pr.number);
  await liveMenu(alice, aliceSession, linked); await liveMenu(bob, aliceSession, linked);
  const correlation = await liveCorrelation(aliceSession, runs, linked, linked.repository === 'dunalduck0/archon-lite-arena-c5' ? 'alice' : 'bob');
  const deniedSession = await liveBrowserSession(bob);
  assert.equal((await browserRequest(anonymous, `/api/sessions/${aliceSession}/pull-requests`)).status, 401);
  assert.equal((await browserRequest(anonymous, `/api/sessions/${deniedSession}/pull-requests`)).status, 401);
  let bobLinked;
  if (supplied.bob) {
    const fields = { requestId: randomUUID(), repository: 'dunalduck2/archon-lite-arena-bob', base: 'main', head: supplied.bob.head, headSha: supplied.bob.sha, title: `c5 live status ${nonce}` };
    const opened = await liveTask(bob, deniedSession, `Call pr_open exactly once with ${JSON.stringify(fields)}. Then return only the linked PR URL.`);
    bobLinked = liveLinked(await livePRs(bob, deniedSession));
    assert.equal(bobLinked.requestId, fields.requestId); assert.equal(bobLinked.headSha, fields.headSha);
    const task = `Call pr_status exactly once with ${JSON.stringify({ intentId: bobLinked.id })}. Then return only the linked PR URL. Nonce ${nonce}`;
    const statusRun = await liveTask(bob, deniedSession, task);
    assert.equal(statusRun.author.id, liveAccounts[1].id);
    bobLinked = liveLinked(await livePRs(bob, deniedSession));
    await liveMenu(bob, deniedSession, bobLinked);
    await liveCorrelation(deniedSession, [opened, statusRun], bobLinked, 'bob');
  }
  const current = await status(main.id);
  assert.equal(current.database.containerId, deployment.database.containerId);
  assert.equal(current.database.volume, deployment.database.volume);
  if (liveOwnedWeb) {
    await stopWeb(main.id); liveOwnedWeb = false;
    assert.equal(await ready(), false);
    assert.equal((await status(main.id)).database.ready, true);
    main = await start({ id: supplied.id, mode: 'sdk', reuse: true, track: false, backend: 'postgres', identity: 'shared', oauth: 'github', clientId: process.env.GITHUB_CLIENT_ID || 'Ov23lir7EqEd0valI9UY', roster: JSON.stringify(liveAccounts), bobLogin: liveAccounts[1].login, bobRepository: 'dunalduck2/archon-lite-arena-bob' });
    liveOwnedWeb = true;
    assert.equal((await status(main.id)).database.containerId, deployment.database.containerId);
    const reused = await ubuntu.livePreflight(main.id, supplied);
    assert.deepEqual(reused.accounts.map(item => item.id), liveAccounts.map(item => item.id));
    await liveMenu(alice, aliceSession, linked); await liveMenu(bob, aliceSession, linked);
    await liveCorrelation(aliceSession, runs, linked, linked.repository === 'dunalduck0/archon-lite-arena-c5' ? 'alice' : 'bob');
  }
  assert.equal(correlation.independent.headSha, linked.headSha);
  console.log(`PASS: live status nonce=${nonce} session=${aliceSession} runs=${runs.map(run => run.id).join(',')} intent=${linked.id} pr=${linked.pr.number} sha=${linked.headSha} bob=${bobLinked?.pr.number || 'reader'} independent=Edge/HTTP/SQL/GitHub`);
}
async function followPreflight() {
  if (selectionCheck || databaseOnly || storeOnly || sdkFlag || forced || liveStatusFlag) throw new Error('Follow preflight cannot combine with live status, offline, forced or synthetic flags.');
  const input = ubuntu.followPreflightOptions(process.argv.slice(2));
  if (!await remoteExists(input.id)) throw new Error('Follow preflight requires the existing owned PostgreSQL/grant deployment.');
  const result = await ubuntu.liveFollowPreflight(input.id, input);
  console.log(JSON.stringify(result));
  if (!result.ok) process.exitCode = result.failure === 'no_candidate' ? 2 : 1;
}
async function liveFollow() {
  const input = ubuntu.followRunOptions(process.argv.slice(2));
  liveStatusOptions = input;
  if (selectionCheck || databaseOnly || storeOnly || sdkFlag || forced || liveStatusFlag || followPreflightFlag || identity !== 'shared') throw new Error('Live follow requires shared PostgreSQL and cannot combine offline or synthetic modes.');
  if (!await remoteExists(input.id)) throw new Error('Live follow requires the existing owned PostgreSQL/grant deployment.');
  const deployment = await status(input.id);
  if (deployment.backend !== 'postgres' || !deployment.database.ready) throw new Error('Live follow requires owned ready PostgreSQL.');
  if (input.refresh) {
    if (deployment.pid || deployment.listener) throw new Error('Stop the owned Web service before --refresh.');
    await ubuntu.liveRefresh(input.id);
  }
  const preflight = await ubuntu.liveFollowPreflight(input.id, { id: input.id, account: input.account, ...(input.session ? {} : { [input.account]: { head: input.head, sha: input.sha } }) });
  if (!preflight.ok && !(input.session && preflight.failure === 'no_candidate')) throw new Error(`Live follow preflight refused: ${preflight.failure || 'unavailable'}.`);
  if (!input.session && !preflight.candidates.some(item => item.account === liveAccounts[input.account === 'alice' ? 0 : 1].login && item.head === input.head && item.sha.toLowerCase() === input.sha.toLowerCase())) throw new Error('Live follow preflight did not confirm the exact disposable head.');
  if (input.session && preflight.accounts.some(item => item.grant.state !== 'valid')) throw new Error('Live follow existing session requires a valid stored grant.');
  if (!deployment.pid || input.restart) {
    if (deployment.pid) await stopWeb(input.id);
    assert.equal(await ready(), false, 'Port 4501 is occupied without owned Web metadata.');
    liveStartAttempted = true;
    main = await start({ id: input.id, mode: 'sdk', reuse: true, track: false, backend: 'postgres', identity: 'shared', oauth: 'github', clientId: process.env.GITHUB_CLIENT_ID || 'Ov23lir7EqEd0valI9UY', roster: JSON.stringify(liveAccounts), bobLogin: liveAccounts[1].login, bobRepository: 'dunalduck2/archon-lite-arena-bob' });
    liveOwnedWeb = true;
  } else {
    assert.equal(deployment.live, true); assert.equal(deployment.health, true); assert.equal(deployment.mode, 'sdk'); assert.equal(deployment.oauth, 'github');
    main = deployment;
  }
  profileRoot = await liveProfile();
  const page = input.account === 'alice' ? await open() : await openBob();
  await page.goto(origin);
  if (await page.getByRole('button', { name: 'Sign in with GitHub' }).count()) {
    if (!input.signin) throw new Error('Live follow browser needs an authorized --signin; no new DEVICE flow was started.');
    await liveSignIn(page, liveAccounts[input.account === 'alice' ? 0 : 1]);
  }
  const identityValue = await browserRequest(page, '/api/identity');
  assert.equal(identityValue.status, 200); assert.equal(identityValue.body.actor.login, liveAccounts[input.account === 'alice' ? 0 : 1].login);
  const result = await ubuntu.followRunner({
    input, nonce,
    open: () => liveBrowserSession(page),
    submit: async (session, task) => { await page.goto(`${origin}/sessions/${session}`); const claim = await browserRequest(page, `/api/sessions/${session}/claim`, 'POST', {}); assert.equal(claim.status, 200); return submit(page, task); },
    list: session => livePRs(page, session),
    wait: async (session, intent) => waitFor(async () => {
      const items = await livePRs(page, session); const item = intent ? items.find(value => value.id === intent && value.follow) : items.find(value => value.pr && value.head === input.head && value.headSha?.toLowerCase() === input.sha?.toLowerCase());
      return item;
    }, 180000),
    observe: async (session, linked, run) => {
      if (run) assert.equal(run.author.id, liveAccounts[input.account === 'alice' ? 0 : 1].id);
      const value = await liveCorrelation(session, run ? [run] : [], linked, input.account, linked.follow.state === 'waiting');
      return { edge: true, http: true, sql: true, github: value.independent.url };
    },
    stop: async (session, run) => { const value = await control(page, session, run, 'stop'); assert.equal(value.state, 'stopped'); }
  });
  console.log(`PASS: live follow ${JSON.stringify(result)}`);
}
function morningArguments() {
  const mode = morningSigninFlag ? 'signin' : liveRequestFlag ? 'request' : 'merge';
  const args = process.argv.slice(2).filter(value => !['--morning-signin', '--live-request', '--live-merge'].includes(value));
  const flags = { action: mode, id: 'c5-78dc4bdcc6094e38b08bc9308f4ac5b0', browserTimeout: 180000 };
  if (mode === 'signin') flags.account = 'alice';
  const known = new Set(['--id', '--account', '--head', '--sha', '--session', '--number', '--reviewer', '--browser-timeout', '--refresh', '--restart']);
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (!known.has(flag)) throw new Error(`Unsupported morning live flag: ${flag}`);
    if (flag === '--refresh' || flag === '--restart') { flags[flag.slice(2)] = true; continue; }
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}.`);
    if (flag === '--browser-timeout') { if (!/^\d+$/.test(value) || Number(value) < 1000 || Number(value) > 900000) throw new Error('Invalid browser timeout.'); flags.browserTimeout = Number(value); }
    else if (flag === '--number') { if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) throw new Error('Invalid PR number.'); flags.number = Number(value); }
    else flags[flag.slice(2)] = value;
  }
  if (mode === 'signin' && !['alice', 'bob'].includes(flags.account)) throw new Error('Morning sign-in account must be alice or bob.');
  if (mode !== 'signin' && flags.account) throw new Error('Morning request and merge are Alice only.');
  if (mode === 'request' && (!flags.head || !flags.sha)) throw new Error('Morning request requires an unused --head and exact --sha.');
  if (mode === 'merge' && !flags.session) throw new Error('Morning merge requires --session from request.');
  if (flags.reviewer && !/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?(?:\[bot\])?$/.test(flags.reviewer)) throw new Error('Invalid GitHub reviewer.');
  const validation = morningOptions([mode, ...(mode === 'signin' ? [flags.account] : []), ...(flags.head ? ['--head', flags.head] : []), ...(flags.sha ? ['--sha', flags.sha] : []), ...(flags.session ? ['--session', flags.session] : []), ...(flags.number ? ['--number', String(flags.number)] : [])]);
  if (validation.action !== mode) throw new Error('Invalid morning mode.');
  return flags;
}
async function liveMorning() {
  const input = morningArguments();
  liveStatusOptions = input;
  if (selectionCheck || databaseOnly || storeOnly || sdkFlag || forced || liveStatusFlag || followPreflightFlag || identity !== 'shared') throw new Error('Morning live operations require shared PostgreSQL and cannot combine offline modes.');
  if (!await remoteExists(input.id)) throw new Error('Morning live operation requires an existing owned PostgreSQL/grant deployment.');
  const deployment = await status(input.id);
  if (deployment.backend !== 'postgres' || !deployment.database.ready) throw new Error('Morning live operation requires ready owned PostgreSQL.');
  if (input.refresh) {
    if (deployment.pid || deployment.listener) throw new Error('Stop the owned Web service before --refresh.');
    await ubuntu.liveRefresh(input.id);
  }
  if (input.action !== 'signin') {
    const preflight = await ubuntu.liveFollowPreflight(input.id, { id: input.id, account: 'alice', ...(input.action === 'request' ? { alice: { head: input.head, sha: input.sha } } : {}) });
    if (!preflight.ok && !(input.action === 'merge' && preflight.failure === 'no_candidate')) throw new Error(`Morning live preflight refused: ${preflight.failure || 'unavailable'}.`);
    if (input.action === 'request' && !preflight.candidates.some(item => item.account === liveAccounts[0].login && item.head === input.head && item.sha.toLowerCase() === input.sha.toLowerCase())) throw new Error('Morning request preflight did not confirm the exact disposable head.');
  }
  if (!deployment.pid || input.restart) {
    if (deployment.pid) await stopWeb(input.id);
    assert.equal(await ready(), false, 'Port 4501 is occupied without owned Web metadata.');
    liveStartAttempted = true;
    main = await start({ id: input.id, mode: 'sdk', reuse: true, track: false, backend: 'postgres', identity: 'shared', oauth: 'github', clientId: process.env.GITHUB_CLIENT_ID || 'Ov23lir7EqEd0valI9UY', roster: JSON.stringify(liveAccounts), bobLogin: liveAccounts[1].login, bobRepository: 'dunalduck2/archon-lite-arena-bob', ...(input.reviewer || input.action === 'request' ? { reviewer: input.reviewer || process.env.GITHUB_PR_REVIEWER || process.env.GITHUB_REVIEWER || 'github-actions[bot]' } : {}) });
    liveOwnedWeb = true;
  } else {
    assert.equal(deployment.live, true); assert.equal(deployment.health, true); assert.equal(deployment.mode, 'sdk'); assert.equal(deployment.oauth, 'github');
    const reviewer = input.reviewer || process.env.GITHUB_PR_REVIEWER || process.env.GITHUB_REVIEWER || 'github-actions[bot]';
    if (input.action === 'request' && deployment.reviewer !== reviewer) throw new Error('Reviewer is set when Web starts; use --restart to apply it.');
    main = deployment;
  }
  profileRoot = await liveProfile();
  const page = input.action === 'signin' && input.account === 'bob' ? await openBob() : await open();
  await page.goto(origin);
  if (input.action === 'signin') {
    const value = await browserRequest(page, '/api/identity');
    const expected = liveAccounts[input.account === 'alice' ? 0 : 1];
    if (value.status === 200 && value.body.actor.id === expected.id && value.body.actor.login.toLowerCase() === expected.login) console.log(`SIGNIN_REUSED ${expected.login}`);
    else if (value.status === 200) throw new Error(`Morning browser profile is signed in as ${value.body.actor.login}; use the matching account profile.`);
    else if (value.status === 401) await liveSignIn(page, expected);
    else throw new Error(`Morning browser identity unavailable (${value.status}).`);
    const verified = await browserRequest(page, '/api/identity');
    assert.equal(verified.status, 200); assert.equal(verified.body.actor.id, expected.id);
    assert.equal(verified.body.actor.login.toLowerCase(), expected.login);
    const preflight = await ubuntu.liveFollowPreflight(input.id, { id: input.id, account: input.account });
    const grant = preflight.accounts.find(item => item.id === expected.id);
    if (grant?.grant?.state !== 'valid' || grant.login !== expected.login) throw new Error(`Morning GitHub GET /user did not verify ${expected.login}.`);
    console.log(`SIGNIN_VERIFIED ${expected.login}`);
    return;
  }
  const actor = await browserRequest(page, '/api/identity');
  if (actor.status === 401) throw new Error('Morning browser needs an authorized sign-in; run morning signin alice first.');
  assert.equal(actor.status, 200); assert.equal(actor.body.actor.id, liveAccounts[0].id);
  if (input.action === 'request') {
    const session = await liveBrowserSession(page);
    const task = morningTask(input, nonce);
    const run = await submit(page, task.task);
    assert.equal(run.mode, 'sdk');
    const current = await waitFor(async () => {
      const result = await browserRequest(page, `/api/sessions/${session}`);
      if (result.status !== 200) throw new Error('Morning Edge session unavailable.');
      const value = result.body.runs.find(item => item.id === run.id);
      if (value?.state === 'failed') throw new Error(`Morning request SDK failed: ${value.reason || 'unknown'}`);
      return value?.state === 'waiting' && value.blocker === 'author_answer' && value.questions?.some(item => item.requestId === task.question.requestId && item.state === 'pending') && value;
    }, 180000);
    const linked = liveLinked(await livePRs(page, session));
    assert.equal(linked.runId, run.id); assert.equal(linked.head, input.head); assert.equal(linked.headSha.toLowerCase(), input.sha.toLowerCase());
    const sql = await ubuntu.observePostgresPullRequests(input.id, session);
    const review = sql.find(item => item.operation === 'pr_review_request' && item.intentId === linked.id && item.runId === run.id && item.requestId === task.review.requestId);
    assert.ok(review, 'Original SDK run must durably record the reviewer request.');
    const correlation = await liveCorrelation(session, [current], linked, 'alice', true);
    console.log(`PASS: morning request ${JSON.stringify({ session, run: run.id, intent: linked.id, pr: linked.pr.number, head: linked.head, headSha: linked.headSha, question: task.question.requestId, review: review.state, reviewer: review.reviewer || null, independent: { edge: true, http: true, sql: true, github: correlation.independent.url } })}`);
    return;
  }
  const items = await livePRs(page, input.session);
  const linked = liveLinked(items, input.number);
  const linkedId = linked.id;
  const data = await browserRequest(page, `/api/sessions/${input.session}`);
  assert.equal(data.status, 200);
  const run = data.body.runs.find(item => item.id === linked.runId);
  assert.ok(run); assert.equal(run.author.id, liveAccounts[0].id);
  if (linked.mergedSha) {
    const correlation = await liveCorrelation(input.session, [run], linked, 'alice', true);
    assert.equal(correlation.independent.lifecycle.state, 'merged');
    console.log(`PASS: morning merge already ${JSON.stringify({ session: input.session, run: run.id, intent: linked.id, pr: linked.pr.number, headSha: linked.headSha, mergedSha: linked.mergedSha })}`);
    return;
  }
  assert.equal(run.state, 'waiting', 'Explicit merge requires the same original run to remain waiting for an author answer.');
  assert.equal(run.blocker, 'author_answer');
  const question = run.questions?.find(item => item.state === 'pending');
  assert.ok(question);
  const answerId = randomUUID();
  const answer = `Call pr_merge exactly once on this original run with ${JSON.stringify({ intentId: linked.id, requestId: randomUUID(), headSha: linked.headSha })}. Return only the confirmed merged SHA. Do not open another PR or use pr_follow.`;
  const value = await browserRequest(page, `/api/sessions/${input.session}/runs/${run.id}/answer`, 'POST', { requestId: answerId, text: answer });
  assert.equal(value.status, 200);
  const merged = await waitFor(async () => {
    const current = await browserRequest(page, `/api/sessions/${input.session}`);
    if (current.status !== 200) throw new Error('Morning merge Edge session unavailable.');
    const latest = current.body.runs.find(item => item.id === run.id);
    if (latest?.state === 'failed') throw new Error(`Morning merge SDK failed: ${latest.reason || 'unknown'}`);
    const linked = (await livePRs(page, input.session)).find(item => item.id === linkedId && item.mergedSha);
    if (latest?.state === 'completed' && !linked) throw new Error('Morning merge SDK completed without a durable confirmed merge.');
    return linked;
  }, 180000);
  const correlation = await liveCorrelation(input.session, [run], merged, 'alice', true);
  assert.equal(correlation.independent.lifecycle.state, 'merged');
  const operation = correlation.sql.find(item => item.operation === 'pr_merge' && item.intentId === linked.id && item.runId === run.id && item.state === 'confirmed');
  assert.equal(operation?.mergedSha, merged.mergedSha);
  console.log(`PASS: morning merge ${JSON.stringify({ session: input.session, run: run.id, intent: linked.id, pr: linked.pr.number, headSha: linked.headSha, mergedSha: merged.mergedSha, independent: { edge: true, http: true, sql: true, github: correlation.independent.url } })}`);
}
function selectionChecks() {
  assert.equal(ubuntu.backendSelection(''), 'postgres');
  assert.equal(ubuntu.backendSelection('postgres'), 'postgres');
  assert.equal(ubuntu.backendSelection('disk', false, 'standalone'), 'disk');
  assert.throws(() => ubuntu.backendSelection('disk', false, 'shared'), /requires PostgreSQL/);
  assert.equal(ubuntu.backendSelection('postgres'), 'postgres');
  assert.equal(ubuntu.backendSelection('', true), 'postgres');
  assert.throws(() => ubuntu.backendSelection('disk', true), /conflicts/);
  assert.throws(() => ubuntu.backendSelection('unknown'), /STORE_BACKEND/);
  const id = '12345678-1234-4234-8234-123456789abc';
  const query = ubuntu.observationQuery(id);
  assert.ok(query.includes(id)); assert.ok(query.includes('c5_runs')); assert.ok(query.includes('c5_events')); assert.ok(!query.includes('nonce'));
  for (const field of ['turnHolder', 'author', 'queueOrder', 'generation']) assert.ok(query.includes(field), `Independent SQL must expose ${field}`);
  assert.throws(() => ubuntu.observationQuery("x' OR true"), /session ID/);
}
try {
  if (followPreflightFlag) {
    try { await followPreflight(); } catch (error) { console.error(error.message.replace(/(?:token|credential|password)[^\n]*/gi, '[redacted]')); process.exitCode = 1; }
  } else if (morningMode) {
    await liveMorning();
    completed = true;
  } else if (liveFollowFlag) {
    await liveFollow();
    completed = true;
  } else if (liveStatusFlag) {
    await liveStatus();
    completed = true;
  } else if (selectionCheck) {
    selectionChecks();
    console.log('PASS: Ubuntu backend selection / independent SQL session observation');
  } else if (storeOnly) {
    await storeCheck();
    completed = true;
  } else if (databaseOnly) {
    await databaseCheck();
    completed = true;
  } else {
  profileRoot = await temporary();
  assert.equal(await ready(), false, 'Port 4501 is already occupied before this test.');
  if (backend === 'postgres' && !forced) { await smoke(); await storeCheck(); }
  const incomplete = fresh(); ids.add(incomplete);
  await assert.rejects(start({ id: incomplete, track: false, incomplete: true, ...options }), /Incomplete transfer/);
  assert.equal(await ready(), false);
  assert.equal(await remoteExists(incomplete), false);
  ids.delete(incomplete);
  const mainId = fresh(); ids.add(mainId);
  main = await start({ id: mainId, mode: 'fixture', delay, fixture: 'fail', track: false, ...options });
  assert.equal(main.health, true); assert.equal(main.windowsHealth, true);
  assert.equal(main.bundledRuntime, true);
  assert.equal(main.identity, identity);
  assert.equal((await status(main.id)).pid, main.pid);
  if (backend === 'postgres') {
    assert.equal(main.backend, 'postgres');
    const live = await status(main.id);
    assert.equal(live.database.ready, true); assert.equal(live.database.volumePresent, true);
    assert.deepEqual(live.database.bindings, ['127.0.0.1:4502']);
    originalDb = live.database;
  }
  await mismatch();
  if (shared) {
    await sharedFlow();
  } else {
  let page = await open();
  await page.goto(origin);
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.equal(await page.evaluate(() => typeof crypto.randomUUID), 'undefined');
  assert.equal(await page.evaluate(() => typeof crypto.getRandomValues), 'function');
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL('**/sessions/*');
  const link = page.url(); const session = link.split('/').at(-1);
  assert.match(session, uuid);
  const first = await submit(page, nonce);
  const active = await correlated(session, first.id);
  assert.equal(active.requestId, first.requestId); assert.equal(active.task, nonce); assert.equal(active.mode, 'fixture');
  assert.equal(active.state, 'active');
  await page.getByText('Fixture mode', { exact: false }).first().waitFor();
  await page.getByText('Fixture progress 1', { exact: true }).waitFor();
  await page.getByText('Fixture progress 2', { exact: true }).waitFor();
  await page.getByText(`Fixture response: ${nonce}`, { exact: true }).waitFor();
  let independent = await correlated(session, first.id);
  validateRun(independent, nonce, 'completed');
  assert.equal(independent.requestId, first.requestId); assert.equal(independent.mode, 'fixture');
  assert.deepEqual(independent.events.map(({ seq, type, text }) => ({ seq, type, text })), [
    { seq: 1, type: 'progress', text: 'Fixture progress 1' }, { seq: 2, type: 'progress', text: 'Fixture progress 2' }, { seq: 3, type: 'result', text: `Fixture response: ${nonce}` }
  ]);
  const completedRun = independent;
  if (forced) {
    const live = await status(main.id);
    assert.equal(live.listener, true); assert.equal(await ready(), true);
    if (backend === 'postgres') assert.equal(live.database.ready, true);
    console.log(`Forced: ${main.id} / nonce ${nonce} / session ${session} / run ${first.id} / Edge+HTTP+${backend} live`);
    throw new Error('Forced failure after Edge nonce submission with owned resources live.');
  }
  await retry(session, completedRun);
  const stopped = await submit(page, 'stop me');
  const stoppedArticle = page.locator('article').filter({ hasText: 'stop me' });
  await stoppedArticle.getByText('Fixture progress 1', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByText('stopped', { exact: true }).waitFor();
  await new Promise(resolve => setTimeout(resolve, Number(delay) + 200));
  independent = await correlated(session, stopped.id);
  validateRun(independent, 'stop me', 'stopped');
  assert.equal(independent.events.length, 1);
  assert.equal(independent.events[0].seq, 1);
  assert.equal(independent.reason, 'Stopped by the operator.');
  const stoppedRun = independent;
  await retry(session, stoppedRun);
  const failed = await submit(page, 'fail');
  await page.getByText('failed', { exact: true }).waitFor();
  await page.getByText('Agent execution failed. Please retry with a new task.', { exact: true }).waitFor();
  independent = await correlated(session, failed.id);
  validateRun(independent, 'fail', 'failed');
  assert.equal(independent.mode, 'fixture');
  assert.equal(independent.reason, 'Agent execution failed. Please retry with a new task.');
  const failedRun = independent;
  await retry(session, failedRun);
  const interrupted = await submit(page, 'interrupt me');
  await page.locator('article').filter({ hasText: 'interrupt me' }).getByText('Fixture progress 1', { exact: true }).waitFor();
  const originalPid = main.pid;
  if (backend === 'postgres') {
    const web = await stopWeb(main.id);
    assert.equal(web.pid, originalPid); assert.equal(web.listener, false);
    independent = (await observePostgres(main.id, session)).runs.find(run => run.id === interrupted.id);
    validateRun(independent, 'interrupt me', 'active');
    assert.equal(independent.events[0].seq, 1);
    main = await start({ id: main.id, mode: 'fixture', delay, fixture: 'fail', track: false, reuse: true, backend });
  } else main = await restart(main.id, { mode: 'fixture', delay, fixture: 'fail', track: false, backend });
  assert.notEqual(main.pid, originalPid); assert.equal(main.mode, 'fixture');
  if (backend === 'postgres') {
    const live = await status(main.id);
    assert.equal(live.database.containerId, originalDb.containerId); assert.equal(live.database.ready, true);
  }
  independent = await correlated(session, interrupted.id);
  validateRun(independent, 'interrupt me', 'interrupted');
  assert.equal(independent.reason, 'Service restarted while this run was active; it was not retried.');
  const interruptedRun = independent;
  await close();
  assert.equal(existsSync(join(profileRoot, 'c5-edge')), true);
  page = await open();
  const expected = [completedRun, stoppedRun, failedRun, interruptedRun];
  await browserHistory(page, link, expected);
  for (const run of expected) await retry(session, run);
  if (backend === 'postgres') {
    const stoppedService = await stopWeb(main.id);
    assert.equal(stoppedService.pid, main.pid); assert.equal(stoppedService.exited, true); assert.equal(stoppedService.listener, false);
    assert.equal(await ready(), false);
    assert.equal((await databaseStatus(main.id)).ready, true);
    assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
    const restarted = await databaseRestart(main.id);
    assert.equal(restarted.containerId, originalDb.containerId); assert.equal(restarted.volume, originalDb.volume); assert.equal(restarted.ready, true);
    assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
    main = await start({ id: main.id, mode: 'fixture', delay, fixture: 'fail', track: false, reuse: true, backend });
    assert.equal(main.windowsHealth, true); assert.equal(main.backend, 'postgres');
    assert.equal((await status(main.id)).database.containerId, originalDb.containerId);
    await browserHistory(page, link, expected);
    for (const run of expected) await retry(session, run);
  }
  const history = await observe(main.id, session);
  assert.deepEqual(history.backend.runs, expected);
  if (backend === 'postgres') assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
  else assert.deepEqual(history.disk.runs, expected);
  assert.equal(await page.getByRole('button', { name: 'Submit task' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Stop' }).count(), 0);
  if (sdkFlag || backend === 'disk') await sdkAttempt();
  await close();
  const stoppedService = await stop(main.id);
  assert.equal(stoppedService.pid, main.pid); assert.equal(stoppedService.exited, true); assert.equal(stoppedService.listener, false);
  assert.equal(await ready(), false);
  if (backend === 'postgres') {
    assert.equal(stoppedService.database.listener, false);
    assert.equal(stoppedService.database.volume, `c5-postgres-${main.id}-data`);
    assert.equal(stoppedService.database.volumePresent, true);
    await assertDatabaseClean(main.id);
  } else await assertClean(main.id);
  ids.delete(main.id);
  assert.equal(existsSync(join(profileRoot, 'c5-edge')), true);
  completed = true;
  console.log(`PASS: Windows Edge / Ubuntu nonce ${nonce} / session ${session} / run ${first.id} / independent ${backend}+HTTP / Stop / failure / interruption / same-ID retries / restart / cleanup`);
  }
  }
} finally {
  await close();
  if (bobContext) await bobContext.close().catch(() => {});
  if (anonymousContext) await anonymousContext.close().catch(() => {});
  if ((liveStatusFlag || liveFollowFlag || morningMode) && (liveOwnedWeb || liveStartAttempted)) {
    try {
      const id = main?.id || liveStatusOptions?.id;
      if (id && (await status(id)).pid) await stopWeb(id);
      if (id) assert.equal(await ready(), false);
      liveOwnedWeb = false;
    } catch (error) { console.error(`Live Web cleanup failed: ${error.message}`); process.exitCode = 1; }
  }
  for (const id of ids) {
    try {
      if (databaseOnly || storeOnly || main?.id === id && backend === 'postgres') await assertDatabaseClean(id);
      else await assertClean(id);
    } catch (error) { console.error(`Cleanup failed for ${id}: ${error.message}`); process.exitCode = 1; }
  }
  if (profileRoot && process.env.C5_MORNING_PROFILE !== '1') await rm(profileRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  if (profileRoot && process.env.C5_MORNING_PROFILE !== '1' && existsSync(profileRoot)) { console.error('Disposable Edge profile cleanup failed.'); process.exitCode = 1; }
  if (main && (ids.has(main.id) || liveOwnedWeb) && await ready()) { console.error('Ubuntu listener remains after cleanup.'); process.exitCode = 1; }
  if (forced && profileRoot && !existsSync(profileRoot)) console.log('Cleanup: disposable Edge profiles=false');
  if (forced && completed) { console.error('Forced failure did not occur.'); process.exitCode = 1; }
}
