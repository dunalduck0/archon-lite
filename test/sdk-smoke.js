import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { temporary, service, waitFor, port } from './helpers.js';

const edge = process.env.EDGE_PATH || ['C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', '/usr/bin/microsoft-edge', '/opt/microsoft/msedge/msedge'].find(existsSync);
assert.ok(edge, 'Microsoft Edge executable not found; set EDGE_PATH');
const root = await temporary();
const data = join(root, 'data');
const profile = join(root, 'c5-edge');
let app;
let context;
try {
  // npm start defaults to auto. This smoke does not select Fixture.
  const env = { ...process.env }; delete env.AGENT_MODE;
  app = service({ port: await port(), data, npm: true, extra: env });
  await app.ready();
  context = await chromium.launchPersistentContext(profile, { executablePath: edge, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking', `--profile-directory=c5-${basename(root)}`], timeout: 15000 });
  const page = context.pages()[0] || await context.newPage();
  await page.goto(app.origin);
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL('**/sessions/*');
  await page.getByLabel('Task').fill('Reply with exactly: hello');
  await page.getByRole('button', { name: 'Submit task' }).click();
  await page.locator('article').waitFor({ timeout: 30000 });
  const id = page.url().split('/').at(-1);
  const state = await waitFor(async () => {
    const data = await (await fetch(`${app.origin}/api/sessions/${id}`)).json();
    const run = data.runs[0];
    return run && ['completed', 'failed', 'stopped', 'interrupted'].includes(run.state) ? run : false;
  }, 75000);
  console.log(JSON.stringify({ mode: state.mode, state: state.state, reason: state.reason || null, progress: state.events.filter(event => event.type === 'progress').map(event => event.text), result: state.events.find(event => event.type === 'result')?.text || null }));
} finally {
  if (context) await context.close().catch(() => {});
  if (app) await app.stop();
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  assert.equal(existsSync(root), false);
}
