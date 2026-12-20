import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { edgeContext, temporary, waitFor } from './helpers.js';
import { cleanup, fresh, observe, origin, ready, remoteExists, restart, start, status, stop } from '../scripts/ubuntu.js';

const forced = process.argv.includes('--force-failure');
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const nonce = `c5-${fresh().slice(3)}`;
const ids = new Set();
let context;
let profileRoot;
let main;
let sdk;
let completed = false;
const close = async () => { if (context) await context.close().catch(() => {}); context = undefined; };
async function open() { context = await edgeContext(join(profileRoot, 'c5-edge')); return context.pages()[0] || await context.newPage(); }
async function request(path, method = 'GET', body) {
  const result = await fetch(`${origin}${path}`, { method, headers: body === undefined ? {} : { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(10000) });
  return { status: result.status, body: await result.json() };
}
function validateRun(run, task, state) {
  assert.equal(run.task, task); assert.equal(run.state, state); assert.match(run.id, uuid);
}
async function correlated(session, run) {
  const value = await observe(main.id, session);
  assert.equal(value.disk.id, session); assert.equal(value.backend.id, session);
  assert.deepEqual(value.disk, value.backend);
  const diskRun = value.disk.runs.find(item => item.id === run);
  const apiRun = value.backend.runs.find(item => item.id === run);
  assert.ok(diskRun); assert.ok(apiRun); assert.deepEqual(diskRun, apiRun);
  return diskRun;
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
  await cleanup(id);
  assert.equal(await remoteExists(id), false);
}
async function mismatch() {
  const id = fresh(); ids.add(id);
  // No remote helper is present for this ID: only scoped cleanup is permitted, not takeover.
  await assert.rejects(start({ id, track: false }), /Port 4501 is occupied/);
  await assert.rejects(stop(id), /Port 4501 is occupied without owned metadata/);
  assert.equal(await ready(), true);
  const current = await status(main.id);
  assert.equal(current.pid, main.pid);
  assert.equal(current.listener, true);
  await assertClean(id);
  ids.delete(id);
}
async function sdkAttempt() {
  const value = await restart(main.id, { mode: 'sdk', track: false });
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
try {
  profileRoot = await temporary();
  assert.equal(await ready(), false, 'Port 4501 is already occupied before this test.');
  const incomplete = fresh(); ids.add(incomplete);
  await assert.rejects(start({ id: incomplete, track: false, incomplete: true }), /Incomplete transfer/);
  assert.equal(await ready(), false);
  assert.equal(await remoteExists(incomplete), false);
  ids.delete(incomplete);
  main = await start({ mode: 'fixture', delay: '3000', track: false });
  ids.add(main.id);
  assert.equal(main.health, true); assert.equal(main.windowsHealth, true);
  assert.equal(main.bundledRuntime, true);
  assert.equal((await status(main.id)).pid, main.pid);
  await mismatch();
  const page = await open();
  await page.goto(origin);
  assert.equal(await page.evaluate(() => isSecureContext), false);
  assert.equal(await page.evaluate(() => typeof crypto.randomUUID), 'undefined');
  assert.equal(await page.evaluate(() => typeof crypto.getRandomValues), 'function');
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL('**/sessions/*');
  const link = page.url(); const session = link.split('/').at(-1);
  assert.match(session, uuid);
  const first = await submit(page, nonce);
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
  if (forced) throw new Error('Forced failure after Edge nonce submission with owned resources live.');
  const stopped = await submit(page, 'stop me');
  const stoppedArticle = page.locator('article').filter({ hasText: 'stop me' });
  await stoppedArticle.getByText('Fixture progress 1', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Stop' }).click();
  await page.getByText('stopped', { exact: true }).waitFor();
  await new Promise(resolve => setTimeout(resolve, 3200));
  independent = await correlated(session, stopped.id);
  validateRun(independent, 'stop me', 'stopped');
  assert.equal(independent.events.length, 1);
  assert.equal(independent.events[0].seq, 1);
  assert.equal(independent.reason, 'Stopped by the operator.');
  await sdkAttempt();
  main = await restart(main.id, { mode: 'fixture', delay: '3000', fixture: 'fail', track: false });
  assert.equal(main.mode, 'fixture');
  await page.goto(link);
  await page.reload();
  await page.getByText(`Fixture response: ${nonce}`, { exact: true }).waitFor();
  await page.getByText('stopped', { exact: true }).waitFor();
  assert.equal((await correlated(session, first.id)).state, 'completed');
  assert.equal((await correlated(session, stopped.id)).state, 'stopped');
  const failed = await submit(page, 'fail');
  await page.getByText('failed', { exact: true }).waitFor();
  await page.getByText('Agent execution failed. Please retry with a new task.', { exact: true }).waitFor();
  independent = await correlated(session, failed.id);
  validateRun(independent, 'fail', 'failed');
  assert.equal(independent.mode, 'fixture');
  assert.equal(independent.reason, 'Agent execution failed. Please retry with a new task.');
  const history = await observe(main.id, session);
  assert.equal(history.disk.runs.length, 3);
  assert.deepEqual(history.disk.runs.map(run => run.state), ['completed', 'stopped', 'failed']);
  assert.equal(history.disk.runs[0].task, nonce);
  assert.equal(await page.getByRole('button', { name: 'Submit task' }).isEnabled(), true);
  assert.equal(await page.getByRole('button', { name: 'Stop' }).count(), 0);
  await close();
  const stoppedService = await stop(main.id);
  assert.equal(stoppedService.pid, main.pid); assert.equal(stoppedService.exited, true); assert.equal(stoppedService.listener, false);
  assert.equal(await ready(), false);
  await assertClean(main.id);
  ids.delete(main.id);
  assert.equal(existsSync(join(profileRoot, 'c5-edge')), true);
  completed = true;
  console.log(`PASS: Windows Edge / Ubuntu nonce ${nonce} / session ${session} / run ${first.id} / independent disk+backend / restart / Stop / fixture failure / cleanup`);
} finally {
  await close();
  for (const id of ids) {
    try { await assertClean(id); } catch (error) { console.error(`Cleanup failed for ${id}: ${error.message}`); process.exitCode = 1; }
  }
  if (profileRoot) await rm(profileRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  if (profileRoot && existsSync(profileRoot)) { console.error('Disposable Edge profile cleanup failed.'); process.exitCode = 1; }
  if (main && await ready()) { console.error('Ubuntu listener remains after cleanup.'); process.exitCode = 1; }
  if (forced && completed) { console.error('Forced failure did not occur.'); process.exitCode = 1; }
}
