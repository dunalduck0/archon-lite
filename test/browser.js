import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { start } from '../src/web/index.js';
import { withEdge } from './profile.js';

const url = 'http://127.0.0.1:4201';
const live = process.argv[2] === 'live';
const root = mkdtempSync(join(tmpdir(), 'c2-app-'));
const path = join(root, 'data.sqlite');
let stage = 'bind', child, close;

async function launchFixture() {
  child = fork(new URL('./fixture.js', import.meta.url), [path], {
    stdio: 'ignore', env: { ...process.env, TEMP: root, TMP: root }
  });
  const exited = once(child, 'exit');
  close = async () => {
    if (child.exitCode === null && !child.signalCode) child.kill();
    await exited;
  };
  const [msg] = await Promise.race([once(child, 'message'), exited]);
  assert.equal(msg, 'ready');
}

async function open(page) {
  stage = 'Sessions readiness';
  const response = await page.goto(url);
  assert.equal(response.status(), 200);
  await page.getByRole('heading', { name: 'Sessions', exact: true }).waitFor();
}

async function submit(page, text) {
  await page.locator('textarea').fill(text);
  const response = page.waitForResponse(r => r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Send' }).click();
  assert.equal((await response).status(), 202);
  await page.locator('article .prompt').filter({ hasText: text }).last().waitFor();
}

async function answer(page, count) {
  const turn = page.locator('article').nth(count - 1);
  await turn.locator('.reply, .error').waitFor({ timeout: 110000 });
  if (await turn.locator('.error').count()) {
    const message = await turn.locator('.error').textContent();
    stage += message.includes('tools') ? ': unsafe tools' :
      message.includes('sign-in') ? ': check Copilot access' : ': generation failed';
    throw Error();
  }
  return turn.locator('.reply').textContent();
}

async function demonstrate(context, page) {
  await open(page);
  if (process.argv.includes('--force-failure')) {
    stage = 'forced cleanup';
    throw Error();
  }
  if (live) {
    const token = 'mint-' + randomUUID().slice(0, 8);
    stage = 'SDK first reply';
    await submit(page, `Remember the synthetic label ${token}. Reply with only OK.`);
    assert.ok((await answer(page, 1)).trim());
    console.log('SDK first reply: pass');
    stage = 'SDK recall';
    await submit(page, 'What synthetic label did I give you? Reply with the label alone.');
    assert.ok((await answer(page, 2)).includes(token));
    return;
  }
  stage = 'literal task and status';
  const title = '<i>first</i>';
  await submit(page, title);
  await page.getByText('running', { exact: true }).first().waitFor();
  await page.locator('nav time').waitFor();
  assert.equal(await page.locator('article i').count(), 0);
  await page.close();
  child.send('release');
  stage = 'completion with no page open';
  const deadline = Date.now() + 10000;
  while ((await (await fetch(url + '/runs')).json())[0]?.status !== 'finished') {
    assert.ok(Date.now() < deadline);
    await wait(50);
  }
  page = await context.newPage();
  await open(page);
  stage = 'return to saved reply';
  await page.getByRole('link', { name: title }).click();
  assert.equal(await answer(page, 1), '<b>saved</b>');
  assert.equal(await page.locator('article b').count(), 0);
  stage = 'running and queued';
  await submit(page, 'pause');
  await page.locator('article').nth(1).getByText('running').waitFor();
  await submit(page, 'queued turn');
  await page.locator('article').nth(2).getByText('queued', { exact: true }).waitFor();
  await page.close();
  await close();
  stage = 'restart';
  await launchFixture();
  page = await context.newPage();
  await open(page);
  stage = 'drain and deliberate retry';
  await page.getByRole('link', { name: title }).click();
  assert.equal(await answer(page, 3), 'queued turn: 1 after <b>saved</b>');
  await submit(page, 'fresh');
  assert.equal(await answer(page, 4), 'fresh: 2 after queued turn: 1 after <b>saved</b>');
  assert.equal(await page.getByText('interrupted', { exact: true }).count(), 1);
  assert.equal(await page.locator('article').count(), 4);
}

try {
  try {
    if (live) close = await start(path);
    else await launchFixture();
    stage = 'disposable profile';
    await withEdge(demonstrate);
  } finally {
    try { await close?.(); }
    finally { rmSync(root, { recursive: true, maxRetries: 10 }); }
  }
  console.log(live ? 'SDK recall: pass' : 'Edge return and recovery: pass');
} catch {
  console.error(`${stage}: failed`);
  process.exitCode = 1;
}
