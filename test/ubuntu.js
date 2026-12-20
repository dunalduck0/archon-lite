import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { edgeContext, temporary, waitFor } from './helpers.js';
import * as ubuntu from '../scripts/ubuntu.js';
const { cleanup, databaseAbsent, databaseCleanup, databaseRestart, databaseSql, databaseStart, databaseStatus, databaseStore, fresh, observe, observePostgres, origin, ready, remoteExists, restart, start, status, stop, stopWeb } = ubuntu;

const forced = process.argv.includes('--force-failure');
const databaseOnly = process.argv.includes('--database-only');
const storeOnly = process.argv.includes('--store-only');
const selectionCheck = process.argv.includes('--selection-check');
const sdkFlag = process.argv.includes('--sdk');
const backend = databaseOnly || storeOnly || selectionCheck ? 'postgres' : ubuntu.backendSelection();
const identity = process.env.IDENTITY_MODE || 'shared';
const shared = identity === 'shared';
const options = { backend, identity, ...(shared ? { oauth: 'standin', seed: 'synthetic' } : {}) };
const delay = '12000';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const nonce = `c5-${fresh().slice(3)}`;
const ids = new Set();
let context;
let bobContext;
let anonymousContext;
let profileRoot;
let main;
let sdk;
let completed = false;
let originalDb;
const close = async () => { if (context) await context.close().catch(() => {}); context = undefined; };
async function open() { context = await edgeContext(join(profileRoot, shared ? 'c5-edge-alice' : 'c5-edge')); return context.pages()[0] || await context.newPage(); }
async function openBob() { bobContext = await edgeContext(join(profileRoot, 'c5-edge-bob')); return bobContext.pages()[0] || await bobContext.newPage(); }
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
async function submit(page, task) {
  await page.getByLabel('Task').fill(task);
  const response = page.waitForResponse(value => value.url().endsWith('/tasks') && value.request().method() === 'POST');
  await page.getByRole('button', { name: 'Submit task' }).click();
  const result = await response;
  assert.equal(result.status(), 201);
  const body = await result.json();
  assert.equal(body.task, task); assert.match(body.id, uuid);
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
async function retry(session, expected, page) {
  const path = `/api/sessions/${session}/tasks`;
  const body = { task: expected.task, requestId: expected.requestId };
  const value = page ? await browserRequest(page, path, 'POST', body) : await request(path, 'POST', body);
  assert.equal(value.status, 201); assert.deepEqual(value.body, expected);
  const history = await correlated(session, expected.id);
  assert.deepEqual(history, expected);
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
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForURL(`${origin}/`);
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
  const stoppedService = await stopWeb(main.id);
  assert.equal(stoppedService.pid, main.pid); assert.equal(stoppedService.exited, true); assert.equal(stoppedService.listener, false);
  assert.equal(await ready(), false);
  assert.equal((await databaseStatus(main.id)).ready, true);
  assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
  const restarted = await databaseRestart(main.id);
  assert.equal(restarted.containerId, originalDb.containerId); assert.equal(restarted.volume, originalDb.volume); assert.equal(restarted.ready, true);
  assert.deepEqual((await observePostgres(main.id, session)).runs, expected);
  main = await start({ id: main.id, mode: 'fixture', delay, fixture: 'fail', track: false, reuse: true, ...options });
  assert.equal(main.windowsHealth, true); assert.equal(main.backend, 'postgres');
  assert.equal((await status(main.id)).database.containerId, originalDb.containerId);
  await browserHistory(page, link, expected);
  for (const run of expected) await retry(session, run, run.author.id === 'alice' ? page : bob);
  const history = await observe(main.id, session);
  assert.deepEqual(history.backend.runs, expected);
  assert.deepEqual((await observePostgres(main.id, session)), history.backend);
  assert.deepEqual(history.backend.turnHolder, { id: 'bob', login: 'Bob' });
  assert.equal(await page.getByRole('button', { name: 'Submit task' }).isEnabled(), false);
  assert.equal(await bob.getByRole('button', { name: 'Submit task' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Stop' }).count(), 0);
  assert.equal(await bob.getByRole('button', { name: 'Stop' }).count(), 0);
  const finalStop = await stop(main.id);
  assert.equal(finalStop.pid, main.pid); assert.equal(finalStop.exited, true); assert.equal(finalStop.listener, false);
  assert.equal(await ready(), false); assert.equal(finalStop.database.listener, false);
  assert.equal(finalStop.database.volumePresent, true);
  await assertDatabaseClean(main.id);
  ids.delete(main.id);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-alice')), true);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-bob')), true);
  assert.equal(existsSync(join(profileRoot, 'c5-edge-anonymous')), true);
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
  const value = await databaseStore(id);
  assert.equal(value.passed, true);
  console.log(`PASS: Ubuntu real PostgreSQL Store / ${value.evidence}`);
  await assertDatabaseClean(id);
  ids.delete(id);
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
  if (selectionCheck) {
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
  for (const id of ids) {
    try {
      if (databaseOnly || storeOnly || main?.id === id && backend === 'postgres') await assertDatabaseClean(id);
      else await assertClean(id);
    } catch (error) { console.error(`Cleanup failed for ${id}: ${error.message}`); process.exitCode = 1; }
  }
  if (profileRoot) await rm(profileRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  if (profileRoot && existsSync(profileRoot)) { console.error('Disposable Edge profile cleanup failed.'); process.exitCode = 1; }
  if (main && await ready()) { console.error('Ubuntu listener remains after cleanup.'); process.exitCode = 1; }
  if (forced && profileRoot && !existsSync(profileRoot)) console.log('Cleanup: disposable Edge profiles=false');
  if (forced && completed) { console.error('Forced failure did not occur.'); process.exitCode = 1; }
}
