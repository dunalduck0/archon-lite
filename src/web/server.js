import { resolve, join } from 'node:path';
import { mkdir } from 'node:fs/promises';
import { createSessions } from '../sessions/index.js';
import { listen, validateListener } from './index.js';
import { GitHubOAuth, Identity, identitySelection, operatorRoster, operatorCredentials, grantCipher } from '../identity/index.js';
import { createWorktree } from '../agent/worktree.js';
import { publicOrigin, transport } from './tls.js';

const config = validateListener(process.env.HOST || '127.0.0.1', process.env.PORT === undefined ? 4500 : process.env.PORT);
const protocol = process.env.WEB_PROTOCOL || 'http';
const tls = await transport({ protocol, cert: process.env.TLS_CERT_FILE, key: process.env.TLS_KEY_FILE });
const host = config.host === '::1' ? '[::1]' : config.host;
const origin = publicOrigin(protocol, process.env.PUBLIC_ORIGIN);
const selection = identitySelection();
const data = resolve(process.env.DATA_DIR || 'c5-data');
if (data === process.cwd() || (data.startsWith(`${process.cwd()}${process.platform === 'win32' ? '\\' : '/'}`) && !data.split(process.platform === 'win32' ? '\\' : '/').at(-1).startsWith('c5-'))) throw new Error('DATA_DIR must be outside source control or a c5- directory.');
const backend = selection.backend;
if (backend === 'disk') await mkdir(data, { recursive: true });
const sessions = createSessions({ backend, url: process.env.DATABASE_URL, directory: data, shared: selection.mode === 'shared', agent: { mode: selection.agent, baseDirectory: join(data, 'sdk'), fixtureDelay: Number(process.env.FIXTURE_DELAY || 900), fixtureFail: process.env.FIXTURE_FAIL || '' }, ...(process.env.WORKTREE_SOURCES ? { worktree: createWorktree() } : {}) });
const oauthMode = process.env.GITHUB_OAUTH_MODE || 'github';
if (!['github', 'standin'].includes(oauthMode)) throw new Error('GITHUB_OAUTH_MODE must be github or explicit standin.');
const oauth = new GitHubOAuth({ standIn: oauthMode === 'standin', device: oauthMode === 'github', clientId: process.env.GITHUB_CLIENT_ID, clientSecret: process.env.GITHUB_CLIENT_SECRET, callback: process.env.GITHUB_CALLBACK_URL });
const seed = operatorRoster(process.env.IDENTITY_ROSTER);
const identity = selection.mode === 'shared' ? new Identity(sessions.store, { oauth, seed, origin: origin || `${protocol}://${host}:${config.port}`, credentials: operatorCredentials(process.env.IDENTITY_CREDENTIALS), cipher: await grantCipher(data) }) : undefined;
if (identity) sessions.attachIdentity(identity);
if (selection.mode === 'shared' && seed.length === 0 && oauthMode === 'standin' && process.env.IDENTITY_SEED === 'synthetic') identity.seed = (await import('../identity/index.js')).syntheticRoster;
try { await sessions.init(); await identity?.init(); } catch (error) { await sessions.close(); throw error; }
if (identity) sessions.startPolling();
let server;
try { server = await listen({ sessions, identity, ...config, tls }); } catch (error) { await sessions.close(); throw error; }
console.log(`Archon-Lite listening on ${protocol}://${host}:${server.address().port}/ pid=${process.pid}`);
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
