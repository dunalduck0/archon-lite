import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { temporary, edgeContext } from './helpers.js';
import { fixture } from './tls-fixture.js';
import { transport } from '../src/web/tls.js';
import { listen } from '../src/web/index.js';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { ServiceError } from '../src/store/common.js';

const root = await temporary();
let context; let server; let options;
try {
  options = await fixture();
  const tls = await transport({ protocol: 'https', ...options });
  const actor = { id: 'alice', login: 'Alice' };
  const identity = { oauth: {}, actor: async token => { if (token !== 'alice') throw new ServiceError(401, 'Sign in required.'); return actor; }, roster: async () => [actor], admitted: async id => id === actor.id, logout: async () => {} };
  const sessions = new Sessions(new Store(join(root, 'store')), { select: () => ({ mode: 'fixture' }), start() { return { cancel() {} }; } }, { shared: true, identity });
  server = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true, tls });
  const origin = `https://127.0.0.1:${server.address().port}`;
  context = await edgeContext(join(root, 'edge'), { ignoreHTTPSErrors: true });
  const page = context.pages()[0] || await context.newPage();
  await page.goto(origin);
  await page.getByRole('button', { name: 'Sign in with GitHub', exact: true }).waitFor();
  await context.addCookies([{ name: 'c5_session', value: 'alice', url: origin, secure: true }]);
  await page.goto(origin);
  await page.getByText('Actor: Alice', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'New session' }).click();
  await page.waitForURL('**/sessions/*');
  await page.getByRole('heading', { name: 'Session', exact: true }).waitFor();
  assert.equal(new URL(page.url()).protocol, 'https:');
  console.log('PASS: disposable Edge HTTPS / protected navigation / secure cookie');
} finally {
  if (context) await context.close();
  if (server) { server.closeAllConnections?.(); await new Promise(resolve => server.close(resolve)); }
  if (options) await rm(options.root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
  await rm(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 100 });
}
