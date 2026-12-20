import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { GitHubOAuth, Identity, grantCipher } from '../src/identity/index.js';
import { createStore } from '../src/store/index.js';
import { createAdapter } from '../src/agent/index.js';
import { pullRequestsIntegration } from '../test/identity-postgres.js';
import { GitHubPR } from '../src/pull-requests/index.js';
import { Sessions } from '../src/sessions/index.js';

const [root, clientId] = process.argv.slice(2);
if (!root || !clientId) throw new Error('Deployment root and public GitHub client ID are required.');
const db = JSON.parse(await readFile(join(root, 'database.json'), 'utf8'));
const password = JSON.parse(await readFile(join(root, 'database.secret'), 'utf8')).password;
const url = `postgresql://${db.database}:${password}@127.0.0.1:4502/${db.database}`;
if (process.argv.includes('--web')) {
  const child = spawn(process.execPath, [join(root, 'source', 'src', 'web', 'server.js')], { cwd: join(root, 'source'), stdio: 'inherit', env: { ...process.env, DATABASE_URL: url, HOST: '192.168.1.55', PORT: '4501', DATA_DIR: join(root, '..', `${basename(root)}-data`), STORE_BACKEND: 'postgres', IDENTITY_MODE: 'shared', AGENT_MODE: 'sdk', GITHUB_OAUTH_MODE: 'github', GITHUB_CLIENT_ID: clientId, IDENTITY_ROSTER: JSON.stringify([{ id: '51274745', login: 'dunalduck0' }, { id: '371530974', login: 'dunalduck2' }]), GITHUB_BOB_LOGIN: 'dunalduck2', GITHUB_BOB_REPOSITORY: 'dunalduck2/archon-lite-arena-bob' } });
  child.on('exit', code => { process.exitCode = code || 0; });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
} else {
const store = createStore({ backend: 'postgres', url });
await store.init();
const oauth = new GitHubOAuth({ device: true, clientId });
const identity = new Identity(store, { oauth, seed: [{ id: '51274745', login: 'dunalduck0' }, { id: '371530974', login: 'dunalduck2' }], cipher: await grantCipher(join(root, '..', `${basename(root)}-data`)) });
await identity.init();
if (process.argv.includes('--api')) {
  const id = process.argv[process.argv.indexOf('--api') + 1];
  for (const account of [{ id: '51274745', login: 'dunalduck0' }, { id: '371530974', login: 'dunalduck2' }]) {
    const browser = await identity.finish(account);
    const response = await fetch(`http://192.168.1.55:4501/api/sessions/${id}/pull-requests`, { headers: { cookie: `c5_session=${browser.token}` } });
    const value = await response.json();
    if (!response.ok || value.pullRequests?.[0]?.pr?.number !== 3) throw new Error(`Protected PR API failed for ${account.login}.`);
    console.log(`PR_API ${account.login} ${response.status} ${value.pullRequests[0].pr.url} sha=${value.pullRequests[0].headSha}`);
  }
  await store.close();
} else
if (process.argv.includes('--inspect')) {
  const value = await store.raw(process.argv[process.argv.indexOf('--inspect') + 1]);
  console.log(JSON.stringify(value.runs.map(run => ({ state: run.state, reason: run.reason, events: run.events }))));
  await store.close();
} else
if (process.argv.includes('--pr-sql')) {
  await pullRequestsIntegration(url);
  console.log('PR_SQL verified: lost response, one association, independent reader and revocation');
  await store.close();
} else
if (process.argv.includes('--pr-live')) {
  const account = { id: '51274745', login: 'dunalduck0' };
  const github = new GitHubPR({ identity });
  const token = await github.credential(account);
  const repo = 'dunalduck0/archon-lite-arena';
  const request = async (path, method = 'GET', body) => {
    const response = await github.request(token, `/repos/${repo}${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    return response.data ?? response;
  };
  const main = (await request('/git/ref/heads/main')).object.sha;
  const base = (await request(`/git/commits/${main}`)).tree.sha;
  const supplied = process.argv.includes('--branch') ? process.argv[process.argv.indexOf('--branch') + 1] : undefined;
  const branch = supplied || `c5/v07-live-${randomUUID().slice(0, 8)}`;
  if (!/^c5\/[a-z0-9-]+$/.test(branch)) throw new Error('Invalid owned scratch branch.');
  let commit;
  if (supplied) commit = (await request(`/git/ref/heads/${branch}`)).object;
  else {
    const tree = await request('/git/trees', 'POST', { base_tree: base, tree: [{ path: 'c5-v07-live-proof.md', mode: '100644', type: 'blob', content: `v0.7 live PR proof ${branch}\n` }] });
    commit = await request('/git/commits', 'POST', { message: `c5 v0.7 live PR proof ${branch}`, tree: tree.sha, parents: [main] });
    await request('/git/refs', 'POST', { ref: `refs/heads/${branch}`, sha: commit.sha });
  }
  console.log(`PR_LIVE branch=${branch} sha=${commit.sha}`);
  const adapter = createAdapter({ mode: 'sdk', shared: true, identity, baseDirectory: join(root, '..', `${basename(root)}-data`, 'sdk') });
  const sessions = new Sessions(store, adapter, { shared: true, identity, githubPR: github });
  const id = (await sessions.create(account)).id;
  const input = { requestId: randomUUID(), repository: repo, base: 'main', head: branch, headSha: commit.sha, title: `c5 v0.7 live proof ${branch}`, body: 'Live v0.7 PR delivery proof from Archon-Lite.' };
  await sessions.submit(id, `Call pr_open exactly once with these fields: ${JSON.stringify(input)}. Then return only the linked PR URL.`, input.requestId, account);
  let linked;
  for (let i = 0; i < 100; i++) {
    const current = await sessions.load(id);
    linked = (await sessions.listPullRequests(id, {}, account))[0];
    if (linked?.pr || ['completed', 'failed'].includes(current.runs[0].state)) break;
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  if (!linked?.pr) {
    const run = (await sessions.load(id)).runs[0];
    console.log(`PR_LIVE incomplete session=${id} state=${run.state} reason=${run.reason || ''}`);
  } else {
    console.log(`PR_LIVE linked ${linked.pr.url} sha=${linked.headSha} session=${id}`);
    const observed = await github.observe({ ...input, number: linked.pr.number, actor: account });
    console.log(`PR_LIVE observed ${observed.state} sha=${observed.headSha}`);
  }
  await sessions.close();
} else
if (process.argv.includes('--sdk')) {
  const adapter = createAdapter({ mode: 'sdk', shared: true, identity, baseDirectory: join(root, '..', `${basename(root)}-data`, 'sdk') });
  const account = { id: '371530974', login: 'dunalduck2' };
  const timer = setTimeout(() => { console.log('SDK dunalduck2 timed out'); process.exit(1); }, 75000);
  adapter.start('Reply with exactly LIVE.', async event => {
    if (event.type === 'failure' || event.type === 'result') {
      clearTimeout(timer);
      console.log(`SDK dunalduck2 ${event.type}: ${event.text}`);
      await adapter.close();
      await store.close();
    }
  }, account, []);
} else {
const accounts = ['dunalduck0', 'dunalduck2'];
const flows = await Promise.all(accounts.map(async login => ({ login, flow: await oauth.deviceStart('http://192.168.1.55:4501') })));
for (const { login, flow } of flows) console.log(`SIGNIN ${login} ${flow.verificationUri} ${flow.userCode}`);
await Promise.all(flows.map(async ({ login, flow }) => {
  let interval = Math.max(5, flow.interval);
  while (Date.now() < new Date(flow.expires).getTime()) {
    await new Promise(resolve => setTimeout(resolve, interval * 1000));
    let grant;
    try { grant = await oauth.devicePoll(flow.deviceCode); }
    catch (error) { if (error.status === 403) { console.log(`SIGNIN_FAILED ${login} expired or denied`); return; } console.log(`SIGNIN_RETRY ${login}`); continue; }
    if (grant.pending) { interval = Math.max(5, grant.interval || interval); continue; }
    const verified = await oauth.account(grant);
    if (verified.login.toLowerCase() !== login) { console.log(`SIGNIN_FAILED ${login} returned different login ${verified.login}`); return; }
    const saved = await identity.finish(verified, grant);
    const lookup = await identity.credential(saved.account.id);
    const confirmation = await oauth.account(lookup);
    if (confirmation.login.toLowerCase() !== login) throw new Error(`Stored grant failed for ${login}.`);
    console.log(`SIGNIN_VERIFIED ${login} GET /user ${confirmation.login} persisted`);
    return;
  }
  console.log(`SIGNIN_FAILED ${login} timed out`);
}));
await store.close();
}
}
