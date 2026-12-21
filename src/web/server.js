import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { createSessions } from '../sessions/index.js';
import { listen, validateListener } from './index.js';
import { GitHubOAuth, Identity, identitySelection, operatorRoster, grantCipher } from '../identity/index.js';
import { createWorktree } from '../agent/worktree.js';
import { publicOrigin, transport, webProtocol } from './tls.js';
import { repositoryPolicy } from '../identity/repositories.js';

export async function startServer({ env = process.env, agent = {}, oauth, seed = [], credentials } = {}) {
  const config = validateListener(env.HOST || '127.0.0.1', env.PORT === undefined ? 4500 : env.PORT);
  const selection = identitySelection(env, { fixture: typeof agent.fixture === 'function' });
  const oauthMode = env.GITHUB_OAUTH_MODE || 'github';
  const protocol = webProtocol({ shared: selection.mode === 'shared', oauth: oauthMode, protocol: env.WEB_PROTOCOL });
  const tls = await transport({ protocol, cert: env.TLS_CERT_FILE, key: env.TLS_KEY_FILE });
  const host = config.host === '::1' ? '[::1]' : config.host;
  const origin = publicOrigin(protocol, env.PUBLIC_ORIGIN);
  const data = resolve(env.DATA_DIR || 'c5-data');
  if (data === process.cwd() || (data.startsWith(`${process.cwd()}${process.platform === 'win32' ? '\\' : '/'}`) && !data.split(process.platform === 'win32' ? '\\' : '/').at(-1).startsWith('c5-'))) throw new Error('DATA_DIR must be outside source control or a c5- directory.');
  const backend = selection.backend;
  if (backend === 'disk') await mkdir(data, { recursive: true });
  const policy = repositoryPolicy(env.GITHUB_REPOSITORIES || env.IDENTITY_ROSTER || []);
  const sessions = createSessions({ backend, url: env.DATABASE_URL, directory: data, shared: selection.mode === 'shared', policy, agent: { mode: selection.agent, baseDirectory: join(data, 'sdk'), fixtureDelay: Number(env.FIXTURE_DELAY || 900), fixtureFail: env.FIXTURE_FAIL || '', ...agent } });
  if (env.WORKTREE_SOURCES) sessions.worktree = createWorktree({ store: sessions.store, policy: sessions.policy });
  if (oauthMode !== 'github' && (oauthMode !== 'standin' || !oauth)) throw new Error('GITHUB_OAUTH_MODE must be github; stand-in requires test injection.');
  oauth ||= new GitHubOAuth({ device: true, clientId: env.GITHUB_CLIENT_ID, clientSecret: env.GITHUB_CLIENT_SECRET, callback: env.GITHUB_CALLBACK_URL });
  const roster = operatorRoster(env.IDENTITY_ROSTER);
  if (roster.length) seed = roster;
  const identity = selection.mode === 'shared' ? new Identity(sessions.store, { oauth, seed, origin: origin || `${protocol}://${host}:${config.port}`, credentials, cipher: await grantCipher(data), policy }) : undefined;
  if (identity) sessions.attachIdentity(identity);
  try { await sessions.init(); await identity?.init(); } catch (error) { await sessions.close(); throw error; }
  if (identity) sessions.startPolling();
  let previousMetrics = '';
  const metrics = setInterval(() => {
    const values = sessions.pullRequests.githubPR?.stats?.() || [];
    const snapshot = JSON.stringify(values);
    if (snapshot !== previousMetrics && values.length) { console.log(`GitHub API requests ${snapshot}`); previousMetrics = snapshot; }
  }, 60000);
  metrics.unref?.();
  let server;
  try { server = await listen({ sessions, identity, ...config, tls }); } catch (error) { clearInterval(metrics); await sessions.close(); throw error; }
  console.log(`Archon-Lite listening on ${protocol}://${host}:${server.address().port}/ pid=${process.pid}`);
  let closing = false;
  return { sessions, identity, server, async close() {
    if (closing) return;
    closing = true;
    clearInterval(metrics);
    server.close();
    server.closeAllConnections?.();
    await sessions.close();
  } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = await startServer();
  process.on('SIGINT', () => { service.close().finally(() => process.exit()); });
  process.on('SIGTERM', () => { service.close().finally(() => process.exit()); });
}
