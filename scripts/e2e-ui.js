import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { edgeContext } from '../test/helpers.js';

const [mode = 'main'] = process.argv.slice(2);
const id = 'c5-78dc4bdcc6094e38b08bc9308f4ac5b0';
const origin = 'https://192.168.1.55:4501';
const root = `/home/copilot-dev/arena/c5/${id}`;
const ssh = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', 'homeserver-dev'];
const execute = promisify(execFile);
const command = action => `NODE_EXTRA_CA_CERTS=${root}-data/tls.crt node ${root}/source/scripts/live-gaps.js ${id} ${action}`;
const evidence = join(process.cwd(), 'docs', 'versions', 'evidence', 'e2e');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let nonce = randomUUID().slice(0, 8);
let records = {};
const wait = async (fn, ms = 240000) => { const until = Date.now() + ms; let last; while (Date.now() < until) { try { const value = await fn(); if (value) return value; } catch (error) { last = error; } await delay(350); } throw last || new Error('E2E state timeout'); };
async function shot(page, scenario, step, name) {
  const folder = join(evidence, scenario); await mkdir(folder, { recursive: true });
  const path = join(folder, `${String(step).padStart(2, '0')}-${name}.png`);
  await page.screenshot({ path, fullPage: true, animations: 'disabled' });
  console.log(`E2E ${scenario}/${String(step).padStart(2, '0')}-${name}.png`);
}
async function browser(account) {
  const result = await execute('ssh', [...ssh, command(`cookie ${account}`)]);
  const token = result.stdout.trim().split(/\s+/).findLast(item => /^[A-Za-z0-9_-]{43}$/.test(item));
  assert.ok(token, `${account} stored product browser cookie unavailable`);
  const profile = await mkdtemp(join(tmpdir(), 'c5-e2e-'));
  const context = await edgeContext(profile, { ignoreHTTPSErrors: true, viewport: { width: 1280, height: 900 } });
  await context.addCookies([{ name: 'c5_session', value: token, url: origin, secure: true }]);
  const page = context.pages()[0] || await context.newPage();
  return { context, page, profile };
}
async function get(page, path) { return page.evaluate(async path => { const response = await fetch(path); return { status: response.status, value: await response.json() }; }, path); }
async function run(page, session, task) {
  await page.goto(`${origin}/sessions/${session}`);
  await page.locator('#task').fill(task);
  await page.locator('#submit').click();
  await wait(async () => (await get(page, `/api/sessions/${session}`)).value.runs?.some(item => item.task === task));
  const data = await get(page, `/api/sessions/${session}`);
  return data.value.runs.find(item => item.task === task);
}
async function state(page, session, id, states) {
  return wait(async () => { const value = (await get(page, `/api/sessions/${session}`)).value.runs.find(item => item.id === id); return states.includes(value?.state) ? value : null; });
}
async function create(page) {
  await page.goto(`${origin}/`);
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/);
  return page.url().split('/').at(-1);
}
async function claim(page, session) {
  await page.goto(`${origin}/sessions/${session}`);
  const button = page.getByRole('button', { name: 'Claim turn' });
  if (await button.isEnabled()) await button.click();
  await wait(async () => (await get(page, `/api/sessions/${session}`)).value.turnHolder?.login === (page === alice.page ? 'dunalduck0' : 'dunalduck2'));
}
let alice; let bob;
async function main() {
  alice = await browser('dunalduck0'); bob = await browser('dunalduck2');
  const publicPage = await alice.context.newPage(); await publicPage.goto(`${origin}/health`); await shot(publicPage, '01-shared', 1, 'health'); await publicPage.close();
  await alice.page.goto(`${origin}/`);
  await alice.page.getByRole('heading', { name: 'Sessions' }).waitFor();
  await shot(alice.page, '01-shared', 2, 'alice-home');
  const session = await create(alice.page); records.shared = session;
  await shot(alice.page, '01-shared', 3, 'new-session');
  const task = `Use session_note with requestId e2e-note-${nonce} and text "e2e shared ${nonce}". Then call session_question with requestId e2e-question-${nonce} and text "Which next action for ${nonce}?" and wait for my answer.`;
  const ar = await run(alice.page, session, task);
  await state(alice.page, session, ar.id, ['waiting']);
  await shot(alice.page, '01-shared', 4, 'alice-question');
  await bob.page.goto(`${origin}/sessions/${session}`);
  await bob.page.getByText(task, { exact: true }).waitFor();
  await shot(bob.page, '01-shared', 5, 'bob-same-history');
  await claim(bob.page, session);
  await shot(bob.page, '02-claim', 1, 'bob-claim');
  const bobTask = `Call session_note with requestId e2e-bob-${nonce} and text "Bob queued ${nonce}". Return the note ID.`;
  const br = await run(bob.page, session, bobTask);
  assert.equal(br.state, 'queued');
  await shot(bob.page, '02-claim', 2, 'bob-submitted');
  const forbidden = await bob.page.evaluate(async ({ session, id }) => { const r = await fetch(`/api/sessions/${session}/runs/${id}/stop`, { method: 'POST', headers: { Origin: location.origin } }); return r.status; }, { session, id: ar.id });
  assert.equal(forbidden, 403);
  await alice.page.reload();
  await alice.page.locator('article').filter({ hasText: task }).getByRole('button', { name: 'Stop' }).click();
  await state(alice.page, session, ar.id, ['stopped']);
  await state(bob.page, session, br.id, ['completed']);
  await shot(alice.page, '03-stop', 1, 'alice-stopped');
  await bob.page.reload(); await shot(bob.page, '03-stop', 2, 'bob-completed');
  await alice.page.locator('article').filter({ hasText: task }).getByRole('button', { name: 'Resume' }).click();
  await state(alice.page, session, ar.id, ['waiting']);
  await shot(alice.page, '03-stop', 3, 'alice-resumed');
  const question = alice.page.locator('article').filter({ hasText: task }).getByRole('textbox', { name: 'Author answer' });
  await question.fill('Continue and return the question and answer.');
  await alice.page.locator('article').filter({ hasText: task }).getByRole('button', { name: 'Answer' }).click();
  await state(alice.page, session, ar.id, ['completed']);
  await shot(alice.page, '03-stop', 4, 'alice-answered');
  await queued();
  await memory();
  await files();
  await historical();
}
async function queued() {
  const session = await create(alice.page);
  const task = `Use session_note three times with requestIds queue-one-${nonce}, queue-two-${nonce}, queue-three-${nonce}, each text "e2e queue ${nonce}". Then call session_question with requestId queue-question-${nonce} and text "Queue question ${nonce}?" and wait.`;
  const ar = await run(alice.page, session, task);
  assert.equal(ar.state, 'active');
  await claim(bob.page, session);
  const bobTask = `Call session_note with requestId queue-bob-${nonce} and text "queued Bob ${nonce}". Return the note ID.`;
  const br = await run(bob.page, session, bobTask);
  assert.equal(br.state, 'queued');
  await shot(bob.page, '02-claim', 3, 'bob-queued-while-alice-active');
  const denied = await bob.page.evaluate(async ({ session, id }) => { const r = await fetch(`/api/sessions/${session}/runs/${id}/stop`, { method: 'POST', headers: { Origin: location.origin } }); return r.status; }, { session, id: ar.id });
  assert.equal(denied, 403);
  await shot(bob.page, '02-claim', 4, 'bob-cannot-stop');
  await state(alice.page, session, ar.id, ['waiting']);
  assert.equal((await get(bob.page, `/api/sessions/${session}`)).value.runs.find(item => item.id === br.id).state, 'queued');
  await shot(bob.page, '02-claim', 5, 'bob-still-queued-during-question');
  await alice.page.locator('article').filter({ hasText: task }).getByRole('button', { name: 'Stop' }).click();
  await state(bob.page, session, br.id, ['completed']);
  await shot(bob.page, '02-claim', 6, 'bob-started-after-stop');
  records.queued = session;
}
async function memory() {
  const session = await create(alice.page);
  const task = `Use session_search with search "e2e shared ${nonce}". Call session_query with creator "51274745" and no search term. Call session_read with id "${session}". Use memory_search with search "c5 decision". Use memory_query with author "51274745" and no search term. Call memory_read with id "eec3bf30-fb58-4088-98f0-2b0500e96cd3". Call session_note with requestId e2e-memory-${nonce} and text "e2e recorded decision ${nonce}"; retry that exact request and return the same note ID. Call memory_create with requestId e2e-memory-write-${nonce} and text "e2e memory ${nonce}". Return search/query/read IDs and note ID.`;
  const value = await run(alice.page, session, task);
  await state(alice.page, session, value.id, ['completed']);
  await alice.page.reload(); await alice.page.locator('#notes').getByText(`e2e recorded decision ${nonce}`, { exact: true }).waitFor();
  await shot(alice.page, '05-memory', 1, 'search-query-note');
  await alice.page.goto(`${origin}/?search=${encodeURIComponent(`e2e recorded decision ${nonce}`)}`);
  await alice.page.getByRole('link', { name: task }).waitFor();
  await shot(alice.page, '05-memory', 2, 'home-search');
  records.memory = session;
  const bobSession = await create(bob.page);
  const update = `Call memory_read with id "eec3bf30-fb58-4088-98f0-2b0500e96cd3". Call memory_update with id "eec3bf30-fb58-4088-98f0-2b0500e96cd3", requestId "e2e-memory-update-${nonce}", and text "e2e ${nonce}: Bob updated Alice's existing entry for the authorized live proof". Return the entry ID, acting author and source run.`;
  const bobRun = await run(bob.page, bobSession, update);
  await state(bob.page, bobSession, bobRun.id, ['completed']);
  await bob.page.reload(); await shot(bob.page, '05-memory', 3, 'bob-updates-alice-entry');
  records.memoryUpdate = { session: bobSession, run: bobRun.id, entry: 'eec3bf30-fb58-4088-98f0-2b0500e96cd3' };
}
async function files() {
  const session = '652d665d-2291-422a-95d5-10e90a106640';
  await bob.page.goto(`${origin}/sessions/${session}`);
  await bob.page.getByRole('button', { name: 'Files', exact: true }).click();
  const directory = bob.page.locator('#files-panel details').first();
  if (await directory.getAttribute('open') === null) await directory.locator('summary').click();
  await bob.page.locator('#files-panel a').filter({ hasText: 'live-fdec3bde.md' }).waitFor();
  await shot(bob.page, '07-files', 1, 'merged-sdk-files');
  const [tab] = await Promise.all([bob.context.waitForEvent('page'), bob.page.locator('#files-panel a').filter({ hasText: 'live-fdec3bde.md' }).click()]);
  await tab.getByText('Real Alice SDK', { exact: true }).waitFor();
  await shot(tab, '07-files', 2, 'alice-markdown');
  await tab.close();
  records.files = session;
}
async function historical() {
  const bobSession = 'e32f6d6e-b3a4-43ee-a7c5-26a13a92a98b';
  await bob.page.goto(`${origin}/sessions/${bobSession}`);
  const prs = bob.page.getByRole('button', { name: /PRs \(/ });
  await prs.waitFor(); await shot(bob.page, '08-pr', 1, 'bob-pr-menu');
  if (await prs.getAttribute('aria-expanded') === 'false') await prs.click();
  const link = bob.page.locator('#pr-list li').filter({ hasText: 'dunalduck2/archon-lite-arena-bob#4' }).locator('a');
  await link.waitFor(); await shot(bob.page, '08-pr', 2, 'bob-pr-details');
  const [tab] = await Promise.all([bob.context.waitForEvent('page'), link.click()]);
  await tab.waitForURL(/github\.com\/dunalduck2\/archon-lite-arena-bob\/pull\/4/, { waitUntil: 'commit' });
  await shot(tab, '08-pr', 3, 'github-bob-pr');
  await tab.close();
  records.bobPR = { session: bobSession, url: 'https://github.com/dunalduck2/archon-lite-arena-bob/pull/4' };
  const blocked = bob.page.locator('#pr-list li').filter({ hasText: 'dunalduck2/archon-lite-arena-bob#7' });
  await blocked.getByText('Last confirmed step:', { exact: true }).waitFor();
  await shot(bob.page, '08-pr', 5, 'bob-blocked-last-step');
  records.bobBlocked = { session: bobSession, url: 'https://github.com/dunalduck2/archon-lite-arena-bob/pull/7', text: await blocked.innerText() };
  if (mode === 'bob-historical') return;
  const aliceSession = 'bb93abff-ad29-4055-b6ba-86dce042d9e9';
  await alice.page.goto(`${origin}/sessions/${aliceSession}`);
  const alicePRs = alice.page.getByRole('button', { name: /PRs \(/ });
  await alicePRs.waitFor();
  if (await alicePRs.getAttribute('aria-expanded') === 'false') await alicePRs.click();
  await alice.page.locator('#pr-list').waitFor();
  await shot(alice.page, '08-pr', 4, 'alice-historical-pr');
  records.alicePR = { session: aliceSession, url: 'https://github.com/dunalduck0/archon-lite-arena/pull/24' };
  await alice.page.goto(`${origin}/`);
  await alice.page.getByRole('button', { name: 'Account: dunalduck0' }).click();
  await shot(alice.page, '10-account', 1, 'account-menu');
}
try {
  if (mode === 'historical' || mode === 'bob-historical') {
    const saved = JSON.parse(await readFile(join(evidence, 'state.json'), 'utf8')); nonce = saved.nonce; records = saved; delete records.nonce;
    if (mode === 'historical') alice = await browser('dunalduck0'); bob = await browser('dunalduck2'); await historical();
  }
  if (mode === 'main') await main();
  else if (!['historical', 'bob-historical'].includes(mode)) throw new Error(`Unknown mode ${mode}`);
} finally {
  await mkdir(evidence, { recursive: true });
  await writeFile(join(evidence, 'state.json'), JSON.stringify({ nonce, ...records }, null, 2));
  if (alice) { await alice.context.close().catch(() => {}); await rm(alice.profile, { recursive: true, force: true }); }
  if (bob) { await bob.context.close().catch(() => {}); await rm(bob.profile, { recursive: true, force: true }); }
}
