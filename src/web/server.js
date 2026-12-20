import { resolve, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createSessions } from '../sessions/index.js';
import { listen, validateListener } from './index.js';

const config = validateListener(process.env.HOST || '127.0.0.1', process.env.PORT === undefined ? 4500 : process.env.PORT);
const data = resolve(process.env.DATA_DIR || 'c5-data');
if (data === process.cwd() || (data.startsWith(`${process.cwd()}${process.platform === 'win32' ? '\\' : '/'}`) && !data.split(process.platform === 'win32' ? '\\' : '/').at(-1).startsWith('c5-'))) throw new Error('DATA_DIR must be outside source control or a c5- directory.');
const backend = process.env.STORE_BACKEND === undefined ? 'disk' : process.env.STORE_BACKEND;
if (backend === 'disk') await mkdir(data, { recursive: true });
const sessions = createSessions({ backend, url: process.env.DATABASE_URL, directory: data, agent: { mode: process.env.AGENT_MODE || 'auto', baseDirectory: join(data, 'sdk'), fixtureDelay: Number(process.env.FIXTURE_DELAY || 900), fixtureFail: process.env.FIXTURE_FAIL || '' } });
try { await sessions.init(); } catch (error) { await sessions.close(); throw error; }
let server;
try { server = await listen({ sessions, ...config }); } catch (error) { await sessions.close(); throw error; }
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
