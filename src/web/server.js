import { resolve, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { Store } from '../store/index.js';
import { Sessions } from '../sessions/index.js';
import { createAdapter } from '../agent/index.js';
import { listen, validateListener } from './index.js';

const config = validateListener(process.env.HOST || '127.0.0.1', process.env.PORT === undefined ? 4500 : Number(process.env.PORT));
const data = resolve(process.env.DATA_DIR || 'c5-data');
if (data === process.cwd() || (data.startsWith(`${process.cwd()}${process.platform === 'win32' ? '\\' : '/'}`) && !data.split(process.platform === 'win32' ? '\\' : '/').at(-1).startsWith('c5-'))) throw new Error('DATA_DIR must be outside source control or a c5- directory.');
await mkdir(data, { recursive: true });
const adapter = createAdapter({ mode: process.env.AGENT_MODE || 'auto', baseDirectory: join(data, 'sdk'), fixtureDelay: Number(process.env.FIXTURE_DELAY || 900), fixtureFail: process.env.FIXTURE_FAIL || '' });
const sessions = new Sessions(new Store(data), adapter);
await sessions.init();
const server = await listen({ sessions, ...config });
console.log(`Archon-Lite listening on http://${config.host}:${server.address().port}/ pid=${process.pid}`);
let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  server.close();
  server.closeAllConnections?.();
  await sessions.close();
}
process.on('SIGINT', () => { shutdown().finally(() => process.exit()); });
process.on('SIGTERM', () => { shutdown().finally(() => process.exit()); });
