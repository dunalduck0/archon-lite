import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm } from 'node:fs/promises';
import https from 'node:https';
import { edgeContext, waitFor } from '../test/helpers.js';

const [id, session, mode = 'menu', account = 'dunalduck2'] = process.argv.slice(2);
if (!/^c5-[a-f0-9]{32}$/.test(id || '') || !/^[0-9a-f-]{36}$/.test(session || '') || !['menu', 'files'].includes(mode)) throw new Error('Use owned ID, session and menu|files.');
const origin = 'https://192.168.1.55:4501';
const ssh = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', 'homeserver-dev'];
const root = `/home/copilot-dev/arena/c5/${id}`;
const command = action => `NODE_EXTRA_CA_CERTS=${root}-data/tls.crt node ${root}/source/scripts/live-gaps.js ${id} ${action}`;
const execute = promisify(execFile);
const ready = () => new Promise(resolve => { const request = https.get(`${origin}/health`, { rejectUnauthorized: false, timeout: 2000 }, response => { response.resume(); resolve(response.statusCode === 200); }); request.on('error', () => resolve(false)); request.on('timeout', () => request.destroy()); });
const browser = await execute('ssh', [...ssh, command(`cookie ${account}`)]);
const token = browser.stdout.trim().split(/\s+/).findLast(value => /^[A-Za-z0-9_-]{43}$/.test(value));
assert.ok(token, 'Stored product browser cookie unavailable.');
const profile = await mkdtemp(join(tmpdir(), 'c5-live-edge-'));
let server; let context; let pid;
try {
  server = spawn('ssh', [...ssh, command('serve')], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '';
  server.stdout.on('data', chunk => { output += chunk; const match = output.match(/pid=(\d+)/); if (match) pid = Number(match[1]); });
  server.stderr.on('data', chunk => { output += chunk; });
  await waitFor(ready, 30000);
  context = await edgeContext(profile, { ignoreHTTPSErrors: true });
  await context.addCookies([{ name: 'c5_session', value: token, url: origin, secure: true }]);
  const page = context.pages()[0] || await context.newPage();
  await page.goto(`${origin}/sessions/${session}`);
  if (mode === 'menu') {
    const toggle = page.getByRole('button', { name: 'PRs (3)', exact: true });
    await toggle.waitFor();
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    const status = await waitFor(async () => { const value = await page.locator('#pull-requests .pr-dot').getAttribute('data-status'); return ['failing', 'blocked'].includes(value) ? value : null; }, 90000);
    const links = page.locator('#pr-list a');
    assert.equal(await links.count(), 3);
    const urls = await links.evaluateAll(values => values.map(item => item.href));
    for (const url of urls) {
      const popup = context.waitForEvent('page');
      await page.locator(`#pr-list a[href="${url}"]`).click();
      const tab = await popup; await tab.waitForURL(url, { waitUntil: 'commit', timeout: 15000 });
      assert.equal(tab.url(), url); await tab.close();
    }
    console.log(`LIVE_EDGE menu ${JSON.stringify({ session, count: urls.length, status, urls })}`);
  } else {
    await page.getByRole('button', { name: 'Files', exact: true }).click();
    const files = page.locator('#files-panel a');
    await waitFor(async () => await files.count() >= 2, 30000);
    for (const directory of await page.locator('#files-panel details').all()) if (await directory.getAttribute('open') === null) await directory.locator('summary').click();
    const names = await files.evaluateAll(values => values.map(item => ({ text: item.textContent, href: item.href })));
    const file = names.find(item => /live-/.test(item.text));
    assert.ok(file, JSON.stringify(names)); console.log(`LIVE_EDGE file-links ${JSON.stringify(names)}`);
    const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 10000 }), page.locator('#files-panel a').filter({ hasText: file.text }).click({ timeout: 5000 })]);
    await tab.waitForURL(file.href, { waitUntil: 'domcontentloaded', timeout: 15000 });
    await tab.getByText('Real Alice SDK', { exact: true }).waitFor();
    console.log(`LIVE_EDGE files ${JSON.stringify({ session, reader: account, count: names.length, opened: file.href, author: 'dunalduck0' })}`);
    await tab.close();
  }
} finally {
  if (context) await context.close().catch(() => {});
  if (pid) await execute('ssh', [...ssh, `kill ${pid}`]).catch(() => {});
  if (server) server.kill();
  await rm(profile, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
