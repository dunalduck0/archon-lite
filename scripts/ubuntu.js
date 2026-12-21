import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { cp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { aliceRepository, bobRepository, legacyAliceRepository } from './scratch.js';

const worktree = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const host = 'homeserver-dev';
const origin = process.env.C5_ORIGIN || 'http://192.168.1.55:4501';
const base = '$HOME/arena/c5';
const currentDir = join(tmpdir(), `c5-ubuntu-${createHash('sha256').update(worktree).digest('hex').slice(0, 16)}`);
const currentPath = join(currentDir, 'current.json');
const valid = id => /^c5-[a-f0-9]{32}$/.test(id || '');
const sessionId = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
const fresh = () => `c5-${randomUUID().replaceAll('-', '')}`;
const quote = value => `'${String(value).replaceAll("'", "'\\''")}'`;
const sshOptions = ['-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes', '-o', 'ClearAllForwardings=yes', '-o', 'ConnectTimeout=10', '-o', 'PasswordAuthentication=no'];
const safe = value => String(value || '').replace(/https?:\/\/[^\s]+/g, '[redacted]').replace(/(?:token|credential|password)[^\n]*/gi, '[redacted]');
const isDatabase = action => action.startsWith('db-');
export function liveStatusOptions(args = []) {
  const result = { refresh: false, browserTimeout: 180000 };
  const known = new Set(['--id', '--session', '--number', '--alice-head', '--alice-sha', '--bob-head', '--bob-sha', '--browser-timeout', '--refresh', '--restart']);
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--live-status') continue;
    if (!known.has(flag)) throw new Error(`Unsupported live status flag: ${flag}`);
    if (flag === '--refresh') { result.refresh = true; continue; }
    if (flag === '--restart') { result.restart = true; continue; }
    const value = args[++index];
    if (!value || value.startsWith('--')) throw new Error(`Missing value for ${flag}.`);
    if (flag === '--id') { if (!valid(value)) throw new Error('Invalid deployment ID.'); result.id = value; }
    if (flag === '--session') { if (!sessionId(value)) throw new Error('Invalid observed session ID.'); result.session = value; }
    if (flag === '--number') { if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw new Error('Invalid PR number.'); result.number = Number(value); }
    if (flag === '--browser-timeout') { if (!/^\d+$/.test(value) || Number(value) < 1000 || Number(value) > 900000) throw new Error('Invalid browser timeout.'); result.browserTimeout = Number(value); }
    if (flag.endsWith('-head') || flag.endsWith('-sha')) {
      const author = flag.includes('alice') ? 'alice' : 'bob'; const field = flag.endsWith('-head') ? 'head' : 'sha';
      if (field === 'head' && (!/^c5\/[A-Za-z0-9_.-]+$/.test(value) || value.length > 255 || value.split('/').some(part => part.startsWith('.') || part.endsWith('.lock')) || value.includes('..'))) throw new Error('Invalid scratch head; use an existing c5/ branch.');
      if (field === 'sha' && !/^[a-fA-F0-9]{40}$/.test(value)) throw new Error('Invalid head SHA.');
      (result[author] ||= {})[field] = value;
    }
  }
  if (!result.id) throw new Error('Live status requires --id for the owned PostgreSQL/grant deployment.');
  if (!result.session && (!result.alice || !result.bob)) throw new Error('Live status requires --session or both --alice-head/--alice-sha and --bob-head/--bob-sha.');
  for (const author of ['alice', 'bob']) if (result[author] && (!result[author].head || !result[author].sha)) throw new Error(`Live ${author} head requires its exact SHA.`);
  if (result.number !== undefined && !result.session) throw new Error('--number requires --session.');
  return result;
}
const followHead = value => typeof value === 'string' && value.startsWith('c5/') && value.length <= 255 && !value.endsWith('/') && !value.endsWith('.') && !value.includes('..') && !value.includes('@{') && !/[\s\x00-\x20\x7f~^:?*[\]\\]/.test(value) && !value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'));
const followSha = value => typeof value === 'string' && /^[a-fA-F0-9]{40}$/.test(value);
const sameFollowSha = (left, right) => followSha(left) && followSha(right) && left.toLowerCase() === right.toLowerCase();
const followFailure = message => { throw new Error(message); };
export function followPreflightOptions(args = []) {
  const result = {}; const known = new Set(['--id', '--account', '--alice-head', '--alice-sha', '--bob-head', '--bob-sha']);
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flag === '--follow-preflight') continue;
    if (!known.has(flag)) followFailure(`Unsupported follow preflight flag: ${flag}`);
    const value = args[++index];
    if (!value || value.startsWith('--')) followFailure(`Missing value for ${flag}.`);
    if (flag === '--id') { if (!valid(value)) followFailure('Invalid deployment ID.'); if (result.id) followFailure('Duplicate deployment ID.'); result.id = value; continue; }
    if (flag === '--account') { if (!['alice', 'bob'].includes(value)) followFailure('Invalid follow account.'); if (result.account) followFailure('Duplicate follow account.'); result.account = value; continue; }
    const account = flag.includes('alice') ? 'alice' : 'bob'; const field = flag.endsWith('-head') ? 'head' : 'sha';
    if (field === 'head' && !followHead(value)) followFailure('Invalid scratch head; use an existing c5/ branch.');
    if (field === 'sha' && !followSha(value)) followFailure('Invalid head SHA.');
    (result[account] ||= {});
    if (result[account][field]) followFailure(`Duplicate ${flag}.`);
    result[account][field] = value;
  }
  if (!result.id) followFailure('Follow preflight requires --id for the owned PostgreSQL/grant deployment.');
  for (const account of ['alice', 'bob']) if (result[account] && (!result[account].head || !result[account].sha)) followFailure(`Follow ${account} head requires its exact SHA.`);
  if (result.account && result[result.account === 'alice' ? 'bob' : 'alice']) followFailure('Follow account conflicts with supplied scratch head.');
  return result;
}
export function followRunOptions(args = []) {
  const result = { browserTimeout: 180000 };
  const flags = args.filter(value => value === '--live-follow-bob' || value === '--live-follow-alice');
  if (flags.length !== 1) followFailure('Follow runner requires exactly one author mode.');
  result.account = flags[0] === '--live-follow-bob' ? 'bob' : 'alice';
  const known = new Set(['--id', '--head', '--sha', '--session', '--browser-timeout', '--refresh', '--restart', '--stop', '--signin']);
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (flags.includes(flag)) continue;
    if (!known.has(flag)) followFailure(`Unsupported live follow flag: ${flag}`);
    if (flag === '--refresh' || flag === '--restart' || flag === '--stop' || flag === '--signin') {
      const field = flag.slice(2);
      if (result[field]) followFailure(`Duplicate ${flag}.`);
      if (field === 'stop' && result.account !== 'bob') followFailure('Only Bob follow can explicitly stop in this runner.');
      result[field] = true; continue;
    }
    const value = args[++index];
    if (!value || value.startsWith('--')) followFailure(`Missing value for ${flag}.`);
    const field = flag.slice(2);
    if (result[field] !== undefined && field !== 'browserTimeout') followFailure(`Duplicate ${flag}.`);
    if (field === 'id') { if (!valid(value)) followFailure('Invalid deployment ID.'); result.id = value; }
    if (field === 'head') { if (!followHead(value)) followFailure('Invalid scratch head; use an existing c5/ branch.'); result.head = value; }
    if (field === 'sha') { if (!followSha(value)) followFailure('Invalid head SHA.'); result.sha = value; }
    if (field === 'session') { if (!sessionId(value)) followFailure('Invalid observed session ID.'); result.session = value; }
    if (flag === '--browser-timeout') { if (!/^\d+$/.test(value) || Number(value) < 1000 || Number(value) > 900000 || result.browserTimeout !== 180000) followFailure('Invalid browser timeout.'); result.browserTimeout = Number(value); }
  }
  if (!result.id) followFailure('Live follow requires --id for the owned PostgreSQL/grant deployment.');
  if (!result.session && (!result.head || !result.sha)) followFailure('Live follow requires an unused --head and exact --sha, or an existing --session.');
  if (result.session && (result.head || result.sha)) followFailure('Live follow cannot combine an existing session with a new scratch head.');
  if (result.stop && !result.session) followFailure('Stopping Bob follow requires an existing --session.');
  return result;
}
export function followTask({ repository, head, headSha, requestId, nonce }) {
  if (!requestId || !followHead(head) || !followSha(headSha) || !nonce) followFailure('Invalid SDK follow task inputs.');
  if (![aliceRepository, bobRepository].includes(repository)) followFailure('Invalid SDK follow repository.');
  const open = { requestId, repository, base: 'main', head, headSha, title: `c5 live follow ${nonce}` };
  return `Use pr_open exactly once with ${JSON.stringify(open)}. When it returns a linked intent, immediately call pr_follow exactly once on that same run with its intentId and a distinct requestId "${requestId}-follow". Return only the linked PR URL. Nonce ${nonce}`;
}
export function followLinked(items, input) {
  if (!Array.isArray(items)) followFailure('Live follow PR list is unavailable.');
  const matches = items.filter(item => item.pr && item.state !== 'pending' && (input.head ? item.head === input.head && sameFollowSha(item.headSha, input.sha) : item.follow));
  if (matches.length !== 1) followFailure('Live follow must resolve exactly one linked PR.');
  const linked = matches[0];
  if (linked.follow && linked.follow.state === 'blocked') followFailure('Live follow is blocked.');
  if (linked.follow && linked.follow.state === 'cancelled') followFailure('Live follow was stopped.');
  return linked;
}
export async function followRunner({ open, submit, list, wait, observe, stop, input, nonce }) {
  if (typeof open !== 'function' || typeof submit !== 'function' || typeof list !== 'function' || typeof wait !== 'function' || typeof observe !== 'function') followFailure('Live follow runner surfaces are unavailable.');
  const repository = input.account === 'alice' ? aliceRepository : bobRepository;
  let session = input.session; let run; let linked;
  if (!session) {
    session = await open();
    if (!sessionId(session)) followFailure('Live follow session is unavailable.');
    const requestId = randomUUID();
    run = await submit(session, followTask({ repository, head: input.head, headSha: input.sha, requestId, nonce }));
    if (run?.mode !== 'sdk' || run.state === 'failed') followFailure('Live follow SDK did not accept the task.');
  }
  let items = await list(session);
  if (!session || !Array.isArray(items)) followFailure('Live follow PR list is unavailable.');
  if (run && !items.some(item => item.pr && item.head === input.head && sameFollowSha(item.headSha, input.sha))) items = [await wait(session)];
  linked = followLinked(items, input);
  if (run && linked.runId !== run.id) followFailure('Live follow and PR open must share the original SDK run.');
  if (linked.repository !== repository || input.account === 'bob' && linked.mergedSha) followFailure('Live follow repository or Bob merge policy mismatch.');
  if (!linked.follow) {
    linked = await wait(session, linked.id);
    linked = followLinked([linked], { head: linked.head, sha: linked.headSha });
  }
  if (linked.follow?.state !== 'waiting' && linked.follow?.state !== 'merged') followFailure('Live follow is not durably waiting or merged.');
  if (run && linked.follow?.runId && linked.follow.runId !== run.id) followFailure('Live follow and PR open must share the original SDK run.');
  if (input.account === 'bob' && linked.follow?.state !== 'waiting') followFailure('Bob follow must remain read-only and waiting.');
  if (input.account === 'alice' && linked.follow?.state === 'merged' && !linked.mergedSha) followFailure('Alice durable merge lacks a confirmed SHA.');
  const observation = await observe(session, linked, run);
  if (input.stop) {
    if (typeof stop !== 'function') followFailure('Bob follow stop is unavailable.');
    await stop(session, linked.runId);
  }
  return { account: input.account, session, run: run?.id || linked.runId, intent: linked.id, pr: linked.pr.number, head: linked.head, headSha: linked.headSha, follow: linked.follow.state, ...(linked.mergedSha ? { mergedSha: linked.mergedSha } : {}), observation };
}
export function followGrantState(encrypted, cipher, now = Date.now()) {
  if (!encrypted) return { state: 'missing' };
  let grant;
  try {
    grant = cipher.open(encrypted);
    if (typeof grant?.token !== 'string' || !grant.token) return { state: 'invalid' };
    if (grant.expiresAt !== undefined && (typeof grant.expiresAt !== 'string' || !Number.isFinite(Date.parse(grant.expiresAt)))) return { state: 'invalid' };
  } catch { return { state: 'invalid' }; }
  const known = grant.expiryKnown === true || grant.expiryKnown === undefined && !!grant.refreshToken;
  if (known && grant.expiresAt && Date.parse(grant.expiresAt) <= now) return { state: 'expired', expiresAt: grant.expiresAt };
  return { state: 'valid', ...(known && grant.expiresAt ? { expiresAt: grant.expiresAt } : {}) };
}
export function followGrantFailure(grant, error, now = Date.now()) {
  if (error?.status === 401) return { ...grant, state: 'rejected', status: 401 };
  if (grant?.state === 'valid' && (grant.expiresAt && Date.parse(grant.expiresAt) <= now || error?.status === 403 && /authorization expired/i.test(error.message || ''))) return { ...grant, state: 'expired' };
  return { ...grant, state: 'unavailable' };
}
const followRef = (value, head) => {
  if (value?.ref !== `refs/heads/${head}` || value.object?.type !== 'commit' || !followSha(value.object.sha)) followFailure('Independent GitHub scratch head is unavailable.');
  return value.object.sha;
};
const followPage = (value, path) => {
  if (!Array.isArray(value?.data)) followFailure('Independent GitHub scratch inventory is unavailable.');
  if (value.link !== undefined && value.link !== null && typeof value.link !== 'string') followFailure('Independent GitHub scratch inventory pagination is unavailable.');
  if (typeof value.link === 'string' && /(?:^|[;,])\s*rel\s*=\s*"?next"?/i.test(value.link)) {
    const next = value.link.split(',').map(item => item.trim()).find(item => /(?:^|;)\s*rel\s*=\s*"?next"?/i.test(item));
    const url = next?.match(/^<([^>]+)>/)?.[1];
    try {
      const target = new URL(url);
      const route = new URL(path, 'https://api.github.com').pathname;
      if (target.origin !== 'https://api.github.com' || target.pathname !== route && !target.pathname.startsWith('/repositories/') || target.pathname.startsWith('/repositories/') && !route.endsWith(target.pathname.split('/').slice(3).join('/'))) followFailure();
    } catch { followFailure('Independent GitHub scratch inventory pagination is unavailable.'); }
    return true;
  }
  return false;
};
async function followPages(github, token, path) {
  const values = []; let next = false;
  for (let index = 1; index <= 10; index++) {
    const response = await github.request(token, `${path}${path.includes('?') ? '&' : '?'}per_page=100${index > 1 ? `&page=${index}` : ''}`, { read: true });
    next = followPage(response, path);
    if (response.data.length > 100) followFailure('Independent GitHub scratch inventory is unavailable.');
    values.push(...response.data);
    if (!next) return values;
    if (index === 10 || response.data.length === 0) followFailure('Independent GitHub scratch inventory pagination is unavailable.');
  }
  return values;
}
function followPR(value, repository, head) {
  if (!Number.isSafeInteger(value?.number) || value.number < 1 || !['open', 'closed'].includes(value.state) || value.base?.ref !== 'main' || value.head?.ref !== head || value.base?.repo?.full_name && value.base.repo.full_name.toLowerCase() !== repository || value.head?.repo?.full_name && value.head.repo.full_name.toLowerCase() !== repository || value.html_url !== `https://github.com/${repository}/pull/${value.number}`) followFailure('Independent GitHub PR history identity mismatch.');
  if (!followSha(value.head?.sha)) followFailure('Independent GitHub PR history head SHA is unavailable.');
  return { number: value.number, state: value.merged === true || value.merged_at ? 'merged' : value.state, legacy: repository === legacyAliceRepository && [3, 5].includes(value.number) };
}
function followPolicy(account, status, headSha) {
  if (account.login !== 'dunalduck0') return { required: false, state: status.state, ci: 'unknown', blockers: status.state === 'head_changed' || !sameFollowSha(status.headSha, headSha) ? ['head_changed'] : [] };
  const blockers = new Set();
  if (status.state === 'head_changed' || !sameFollowSha(status.headSha, headSha)) return { required: true, state: 'head_changed', ci: 'unknown', blockers: ['head_changed'] };
  if (status.state !== 'open') blockers.add('pr_not_open');
  const checks = Array.isArray(status.checks) ? status.checks.filter(check => check?.required === true || /(?:^|[ /])test$/i.test(check?.name || '')) : [];
  if (!checks.some(check => /(?:^|[ /])test$/i.test(check.name || ''))) blockers.add('checks_unknown');
  else if (checks.some(check => check.state === 'failing')) blockers.add('checks_failing');
  else if (checks.some(check => check.state === 'pending')) blockers.add('checks_pending');
  else if (checks.some(check => check.state !== 'passing' || !sameFollowSha(check.headSha, headSha))) blockers.add('checks_unknown');
  const reviews = Array.isArray(status.reviews) ? status.reviews : [];
  if (reviews.some(review => review?.state === 'CHANGES_REQUESTED')) blockers.add('changes_requested');
  else if (!reviews.some(review => review?.state === 'APPROVED' && sameFollowSha(review.headSha, headSha))) blockers.add('review_unknown');
  if (status.reviewRequests?.length) blockers.add('review_requested');
  if (status.mergeable !== true || status.mergeableState !== 'clean') blockers.add(status.mergeableState === 'behind' ? 'branch_behind' : ['blocked', 'dirty', 'unstable'].includes(status.mergeableState) ? 'branch_blocked' : 'branch_unknown');
  if (Array.isArray(status.gateBlockers)) for (const item of status.gateBlockers) if (typeof item === 'string' && item !== 'pr_not_open') blockers.add(item);
  return { required: true, state: status.state, ci: status.ci === 'passing' && !blockers.has('checks_unknown') && !blockers.has('checks_failing') && !blockers.has('checks_pending') ? 'passing' : ['pending', 'failing'].includes(status.ci) ? status.ci : 'unknown', blockers: [...blockers] };
}
export async function followScratch({ github, token, account, repository, supplied, enumerate = false, legacy = false }) {
  if (!token || !['dunalduck0', 'dunalduck2'].includes(account?.login) || repository !== (account.login === 'dunalduck0' ? (legacy && repository === legacyAliceRepository ? legacyAliceRepository : aliceRepository) : bobRepository)) followFailure('Independent GitHub scratch target mismatch.');
  const owner = repository.split('/')[0];
  const target = (await github.request(token, `/repos/${repository}`, { read: true })).data;
  if (target?.full_name?.toLowerCase() !== repository || target.default_branch !== 'main' || target.owner?.login?.toLowerCase() !== owner) followFailure('Independent GitHub scratch target mismatch.');
  const main = followRef((await github.request(token, `/repos/${repository}/git/ref/heads/main`, { read: true })).data, 'main');
  const heads = [];
  if (supplied) {
    if (!followHead(supplied.head) || !followSha(supplied.sha)) followFailure('Invalid explicit scratch head or SHA.');
    const sha = followRef((await github.request(token, `/repos/${repository}/git/ref/heads/${encodeURIComponent(supplied.head)}`, { read: true })).data, supplied.head);
    if (!sameFollowSha(sha, supplied.sha)) followFailure('Independent GitHub scratch head SHA mismatch.');
    heads.push({ head: supplied.head, sha });
  } else if (enumerate) {
    const refs = await followPages(github, token, `/repos/${repository}/git/matching-refs/heads/c5/`);
    for (const value of refs) {
      if (typeof value?.ref !== 'string' || !value.ref.startsWith('refs/heads/')) followFailure('Independent GitHub scratch inventory ref is unavailable.');
      const head = value.ref.slice('refs/heads/'.length);
      if (head.startsWith('c5/') && !followHead(head)) followFailure('Independent GitHub scratch inventory head is invalid.');
      if (!followHead(head)) continue;
      heads.push({ head, sha: followRef(value, head) });
    }
    heads.sort((a, b) => a.head.localeCompare(b.head));
  }
  const result = [];
  for (const candidate of heads) {
    if (result.some(item => item.head === candidate.head)) followFailure('Independent GitHub scratch inventory has a duplicate head.');
    const comparison = (await github.request(token, `/repos/${repository}/compare/${main}...${candidate.sha}`, { read: true })).data;
    if (!Number.isSafeInteger(comparison?.ahead_by) || comparison.ahead_by < 0 || !Number.isSafeInteger(comparison.behind_by) || comparison.behind_by < 0 || !['ahead', 'behind', 'diverged', 'identical'].includes(comparison.status) || comparison.status === 'identical' && (comparison.ahead_by !== 0 || comparison.behind_by !== 0) || comparison.status === 'ahead' && (comparison.ahead_by === 0 || comparison.behind_by !== 0) || comparison.status === 'behind' && (comparison.ahead_by !== 0 || comparison.behind_by === 0) || comparison.status === 'diverged' && (!comparison.ahead_by || !comparison.behind_by)) followFailure('Independent GitHub comparison to main is unavailable.');
    const history = (await followPages(github, token, `/repos/${repository}/pulls?state=all&base=main&head=${encodeURIComponent(`${owner}:${candidate.head}`)}`)).map(value => followPR(value, repository, candidate.head));
    const policies = [];
    for (const item of history.filter(item => !item.legacy)) {
      const status = await github.status({ repository, base: 'main', head: candidate.head, headSha: candidate.sha, number: item.number, actor: account }, true);
      if (!status || typeof status.state !== 'string') followFailure('Independent GitHub PR policy is unavailable.');
      policies.push(followPolicy(account, status, candidate.sha));
    }
    const consumed = history.length > 0;
    const policy = policies.length ? { ...policies[0], blockers: [...new Set(policies.flatMap(item => item.blockers))] } : { required: account.login === 'dunalduck0', state: 'unused', ci: 'unknown', blockers: [] };
    const reason = consumed ? 'consumed' : comparison.ahead_by === 0 ? 'not_ahead' : comparison.behind_by ? 'behind_main' : undefined;
    result.push({ ...candidate, aheadBy: comparison.ahead_by, behindBy: comparison.behind_by, history, ...(consumed ? { consumed: true } : {}), policy, eligible: !reason && policy.blockers.length === 0, ...(reason ? { reason } : {}) });
  }
  return { repository, main, heads: result };
}
export function followPreflightResult(accounts) {
  const grants = accounts.filter(account => account.grant?.state !== 'valid');
  const candidates = accounts.flatMap(account => (account.heads || []).filter(head => head.eligible).map(head => ({ account: account.login, repository: account.repository, head: head.head, sha: head.sha })));
  return { ok: !grants.length && candidates.length > 0, ...(grants.length ? { failure: 'grant_unavailable' } : !candidates.length ? { failure: 'no_candidate' } : {}), accounts, candidates };
}
export function pullRequestObservationQuery(session) {
  if (!sessionId(session)) throw new Error('Invalid observed session ID.');
  return `SELECT COALESCE(jsonb_agg(jsonb_build_object('id',p.id,'sessionId',p.session_id,'runId',p.run_id,'requestId',p.request_id,'operation',p.operation,'state',p.state,'actor',p.data->'actor','repository',p.data->'repository','base',p.data->'base','head',p.data->'head','headSha',p.data->'headSha','pr',p.data->'pr','lifecycle',p.data->'lifecycle','intentId',p.data->'intentId','reviewer',p.data->'reviewer','mergedSha',p.data->'mergedSha') ORDER BY p.created_at,p.id),'[]'::jsonb) FROM c5_pull_requests p WHERE p.session_id='${session}';`;
}
export function backendSelection(value = process.env.STORE_BACKEND, database = false, identity = process.env.IDENTITY_MODE || 'shared') {
  if (value !== undefined && value !== '' && !['disk', 'postgres'].includes(value)) throw new Error('STORE_BACKEND must be disk or postgres.');
  if (database && value === 'disk') throw new Error('STORE_BACKEND=disk conflicts with --database.');
  if (value === 'disk' && identity !== 'standalone') throw new Error('Shared identity requires PostgreSQL; explicitly select IDENTITY_MODE=standalone for disk.');
  return database ? 'postgres' : value || 'postgres';
}
export function observationQuery(session) {
  if (!sessionId(session)) throw new Error('Invalid observed session ID.');
  return `SELECT jsonb_strip_nulls(jsonb_build_object('id',s.id,'createdAt',to_char(s.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'turnHolder',CASE WHEN s.turn_id IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object('id',s.turn_id,'login',s.turn_login)) END,'runs',COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',r.id,'requestId',r.request_id,'task',r.task,'state',r.state,'mode',r.mode,'reason',r.reason,'createdAt',to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'author',CASE WHEN r.author_id IS NOT NULL THEN jsonb_strip_nulls(jsonb_build_object('id',r.author_id,'login',r.author_login)) END,'queueOrder',r.queue_order,'generation',NULLIF(r.generation,0),'events',COALESCE((SELECT jsonb_agg(jsonb_build_object('seq',e.seq,'type',e.type,'text',e.text) ORDER BY e.seq) FROM c5_events e WHERE e.run_id=r.id),'[]'::jsonb))) ORDER BY r.ordinal) FROM c5_runs r WHERE r.session_id=s.id),'[]'::jsonb),'notes',CASE WHEN EXISTS (SELECT 1 FROM c5_session_notes n WHERE n.session_id=s.id) THEN (SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',n.id,'runId',n.run_id,'operation',n.operation,'requestId',n.request_id,'author',jsonb_strip_nulls(jsonb_build_object('id',n.author_id,'login',n.author_login)),'text',n.text,'createdAt',to_char(n.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) ORDER BY n.ordinal) FROM c5_session_notes n WHERE n.session_id=s.id) END)) FROM c5_sessions s WHERE s.id='${session}';`;
}
export function memoryObservationQuery(sessions) {
  if (!Array.isArray(sessions) || !sessions.length || sessions.length > 10 || sessions.some(id => !sessionId(id))) throw new Error('Invalid observed session IDs.');
  const ids = [...new Set(sessions)].map(id => `'${id}'`).join(',');
  return `SELECT jsonb_build_object('entries',COALESCE((SELECT jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',e.id,'text',e.text,'author',jsonb_strip_nulls(jsonb_build_object('id',e.author_id,'login',e.author_login)),'sourceRunId',e.source_run_id,'createdAt',to_char(e.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'updatedAt',to_char(e.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) ORDER BY e.id) FROM c5_memory_entries e WHERE e.source_run_id IN (SELECT id FROM c5_runs WHERE session_id IN (${ids}))),'[]'::jsonb),'requests',COALESCE((SELECT jsonb_agg(jsonb_build_object('runId',q.run_id,'operation',q.operation,'requestId',q.request_id,'actorId',q.actor_id,'entryId',q.entry_id,'result',q.result) ORDER BY q.run_id,q.operation,q.request_id) FROM c5_memory_requests q WHERE q.run_id IN (SELECT id FROM c5_runs WHERE session_id IN (${ids}))),'[]'::jsonb));`;
}
export function artifactObservationQuery(session) {
  if (!sessionId(session)) throw new Error('Invalid observed session ID.');
  return `SELECT COALESCE(jsonb_agg(jsonb_strip_nulls(jsonb_build_object('id',a.id,'sessionId',a.session_id,'runId',a.run_id,'operation',a.operation,'requestId',a.request_id,'actor',jsonb_strip_nulls(jsonb_build_object('id',a.actor_id,'login',a.actor_login)),'title',a.title,'type',a.type,'content',a.content,'createdAt',to_char(a.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))) ORDER BY a.ordinal),'[]'::jsonb) FROM c5_artifacts a WHERE a.session_id='${session}';`;
}
function command(executable, args, timeout = 30000, input) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = ''; let stderr = '';
    const capture = (value, chunk) => (value + chunk).slice(-1000000);
    child.stdout.on('data', chunk => { stdout = capture(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = capture(stderr, chunk); });
    const timer = setTimeout(() => { child.kill(); reject(new Error('Ubuntu transport timed out.')); }, timeout);
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); if (code === 0) resolve(stdout); else reject(new Error(safe(stderr.trim() || stdout.trim() || 'Ubuntu command failed.'))); });
    if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
  });
}
const ssh = (text, timeout, input) => command('ssh', [...sshOptions, '-T', host, text], timeout, input);
const scp = (local, remote) => command('scp', [...sshOptions, '-B', '-q', '-r', local, `${host}:${remote}`], 60000);
const remote = (id, action, ...args) => `${process.env.C5_TLS_CA ? `NODE_EXTRA_CA_CERTS=${quote(process.env.C5_TLS_CA)} ` : ''}node ${base}/${id}/source/scripts/ubuntu-remote.js ${quote(action)} ${quote(id)}${args.map(value => ` ${quote(value)}`).join('')}`;
function parse(output) {
  const line = output.split(/\r?\n/).findLast(value => value.startsWith('C5_JSON:'));
  if (!line) throw new Error('Ubuntu returned no structured state.');
  return JSON.parse(line.slice(8));
}
async function invoke(id, action, ...args) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  try { return parse(await ssh(remote(id, action, ...args), action === 'install' ? 150000 : action === 'store-check' ? 110000 : isDatabase(action) ? 90000 : action === 'start' ? 65000 : 40000)); }
  catch (error) { throw new Error(`Ubuntu ${action}: ${error.message}`); }
}
export async function remoteExists(id) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  const output = await ssh(`if [ ! -e ${base}/${id} ] && [ ! -e ${base}/${id}-data ]; then printf absent; else printf present; fi`);
  return output.trim() === 'present';
}
async function remember(id) {
  await mkdir(currentDir, { recursive: true });
  await writeFile(currentPath, JSON.stringify({ id }), { mode: 0o600 });
}
async function current() {
  try { return JSON.parse(await readFile(currentPath, 'utf8')).id; } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
}
async function forget(id) {
  if (await current() === id) await rm(currentPath, { force: true });
}
async function snapshot(id) {
  const local = await mkdir(join(tmpdir(), `c5-transfer-${id}`), { recursive: true, mode: 0o700 });
  const root = join(tmpdir(), `c5-transfer-${id}`, 'source');
  await mkdir(root, { recursive: true });
  const files = [];
  for (const name of ['package.json', 'package-lock.json']) { await cp(join(worktree, name), join(root, name)); files.push(name); }
  for (const name of ['src', 'web', 'scripts', 'test']) {
    for (const entry of await readdir(join(worktree, name), { recursive: true })) {
      const normalized = entry.replaceAll('\\', '/');
      if (!/\.(?:js|html|css)$/.test(normalized) || normalized.split('/').some(part => part.startsWith('.'))) continue;
      const path = `${name}/${normalized}`;
      await mkdir(dirname(join(root, path)), { recursive: true });
      await cp(join(worktree, path), join(root, path));
      files.push(path);
    }
  }
  files.sort();
  const hashes = await Promise.all(files.map(async path => ({ path, hash: createHash('sha256').update(await readFile(join(root, path))).digest('hex') })));
  await writeFile(join(root, 'c5-manifest.json'), JSON.stringify({ id, files: hashes }));
  return { local: dirname(root), root };
}
async function localHealth() {
  try { const response = await fetch(`${origin}/health`, { signal: AbortSignal.timeout(2500) }); return response.ok && (await response.json()).ok === true; } catch { return false; }
}
async function wait(check, timeout = 15000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await check()) return; await new Promise(resolve => setTimeout(resolve, 150)); }
  throw new Error('Timed out waiting for Windows LAN readiness.');
}
async function transfer(id, remoteRoot) {
  const local = await snapshot(id);
  try { await scp(local.root, `${remoteRoot}/`); }
  finally { await rm(local.local, { recursive: true, force: true }); }
}
export async function refreshSource(id) {
  if (!valid(id) || !await remoteExists(id)) throw new Error('Source refresh requires an existing owned deployment.');
  const state = await status(id);
  if (state.pid) throw new Error('Stop the owned Web process before refreshing source.');
  await transfer(id, `/home/copilot-dev/arena/c5/${id}`);
  return invoke(id, 'verify');
}
async function preflight(id, kind) {
  const helper = join(worktree, 'scripts', 'ubuntu-remote.js');
  const text = await readFile(helper, 'utf8');
  return parse(await ssh(`set -e; mkdir -p ${base}; node - preflight ${id}${kind ? ` ${quote(kind)}` : ''}`, 30000, text));
}
async function prepare(id, kind, incomplete = false, onStaged = () => {}) {
  if (await remoteExists(id)) throw new Error('Deployment ID already exists.');
  const stagedRoot = await preflight(id, kind);
  onStaged();
  if (incomplete) {
    const local = join(tmpdir(), `c5-transfer-${id}`);
    await mkdir(join(local, 'source', 'scripts'), { recursive: true });
    try {
      await cp(join(worktree, 'scripts', 'ubuntu-remote.js'), join(local, 'source', 'scripts', 'ubuntu-remote.js'));
      await scp(join(local, 'source'), `${stagedRoot.root}/`);
    } finally { await rm(local, { recursive: true, force: true }); }
  } else await transfer(id, stagedRoot.root);
}
export async function start({ id = fresh(), mode = 'sdk', delay = '900', fixture = '', track = true, reuse = false, incomplete = false, database = false, backend, identity = process.env.IDENTITY_MODE || 'shared', oauth = process.env.GITHUB_OAUTH_MODE, seed = process.env.IDENTITY_SEED, clientId = process.env.GITHUB_CLIENT_ID, roster = process.env.IDENTITY_ROSTER, bobLogin = process.env.GITHUB_BOB_LOGIN, bobRepository = process.env.GITHUB_BOB_REPOSITORY, reviewer = process.env.GITHUB_PR_REVIEWER || process.env.GITHUB_REVIEWER, repositories = process.env.GITHUB_REPOSITORIES, tlsCert = process.env.TLS_CERT_FILE, tlsKey = process.env.TLS_KEY_FILE, publicOrigin = process.env.PUBLIC_ORIGIN } = {}) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  const selection = backendSelection(backend, database, identity);
  database = selection === 'postgres';
  if (!['shared', 'standalone'].includes(identity)) throw new Error('IDENTITY_MODE must be shared or standalone.');
  if (identity === 'shared' && mode === 'auto') throw new Error('Shared identity rejects AGENT_MODE=auto.');
  let staged = false;
  try {
    if (reuse) {
      if (!await remoteExists(id)) throw new Error('Deployment to restart does not exist.');
    } else {
      // Strict preflight checks occupancy before transfer; on conflict it never creates resources.
      await prepare(id, database ? 'database' : undefined, incomplete, () => { staged = true; });
      if (!incomplete) {
        const installed = await invoke(id, 'install');
        if (!installed.bundledRuntime) throw new Error('Ubuntu bundled SDK runtime not verified.');
      }
    }
    if (database) {
      if (reuse) {
        if (!(await invoke(id, 'database-present')).present) throw new Error('Database ownership metadata missing for Web restart.');
        if (!(await invoke(id, 'db-status')).ready) throw new Error('Owned PostgreSQL is not ready for Web restart.');
      } else await invoke(id, 'db-start');
    }
    const result = await invoke(id, 'start', mode, delay, fixture, database ? 'postgres' : 'disk', identity, oauth || 'github', seed || '', clientId || '', roster || '', bobLogin || '', bobRepository || '', reviewer || '', repositories || '', tlsCert || '', tlsKey || '', publicOrigin || '');
    await wait(localHealth);
    if (track) await remember(id);
    return { ...result, windowsHealth: true, bundledRuntime: true, origin };
  } catch (error) {
    if (staged) {
      await cleanup(id).catch(cleanupError => { throw new Error(`${error.message} Cleanup failed: ${cleanupError.message}`); });
      await rm(join(tmpdir(), `c5-transfer-${id}`), { recursive: true, force: true });
    }
    throw error;
  }
}
export async function stopWeb(id = null) {
  id ||= await current();
  if (!valid(id)) throw new Error('No owned deployment ID; use --id.');
  if (!await remoteExists(id)) {
    const occupied = (await ssh(`ss -H -ltnp 'sport = :4501'`)).trim();
    if (occupied) throw new Error('Port 4501 is occupied without owned metadata.');
    throw new Error('Deployment metadata not found.');
  }
  const result = await invoke(id, 'stop');
  if (await localHealth()) throw new Error('LAN listener remains after owned stop.');
  return result;
}
export async function stop(id = null) {
  id ||= await current();
  if (!valid(id)) throw new Error('No owned deployment ID; use --id.');
  const result = await stopWeb(id);
  const database = await invoke(id, 'database-present');
  if (database.present) {
    const stopped = await invoke(id, 'db-stop');
    if (stopped.listener) throw new Error('Database listener remains after owned stop.');
    result.database = { ...stopped, container: `c5-postgres-${id}`, volume: `c5-postgres-${id}-data`, volumePresent: stopped.volume };
  }
  await forget(id);
  return result;
}
export async function restart(id, options = {}) {
  const tracked = await current() === id;
  const value = await status(id);
  if (value.backend === 'postgres') await stopWeb(id);
  else await stop(id);
  if (value.backend) options = { backend: value.backend, identity: value.identity, oauth: value.oauth, seed: value.seed, ...options };
  return start({ ...options, id, reuse: true, track: tracked });
}
export async function status(id) {
  const value = await invoke(id, 'status');
  if ((await invoke(id, 'database-present')).present) return { ...value, backend: 'postgres', database: await invoke(id, 'db-status') };
  return value;
}
export async function observe(id, session) { return invoke(id, 'observe', session); }
export async function observePostgres(id, session) {
  const result = await databaseSql(id, observationQuery(session));
  if (result.rows.length !== 1) throw new Error('Independent PostgreSQL session was not found.');
  return JSON.parse(result.rows[0]);
}
export async function observeMemory(id, sessions) {
  const result = await databaseSql(id, memoryObservationQuery(sessions));
  if (result.rows.length !== 1) throw new Error('Independent PostgreSQL Memory was not found.');
  return JSON.parse(result.rows[0]);
}
export async function observeArtifacts(id, session) {
  if (!sessionId(session)) throw new Error('Invalid observed session ID.');
  return invoke(id, 'observe-artifacts', session);
}
export async function observePostgresArtifacts(id, session) {
  const result = await databaseSql(id, artifactObservationQuery(session));
  if (result.rows.length !== 1) throw new Error('Independent PostgreSQL artifacts were not found.');
  return JSON.parse(result.rows[0]);
}
export async function observePostgresPullRequests(id, session) {
  const result = await databaseSql(id, pullRequestObservationQuery(session));
  if (result.rows.length !== 1) throw new Error('Independent PostgreSQL pull requests were not found.');
  return JSON.parse(result.rows[0]);
}
export async function livePreflight(id, options) { return invoke(id, 'live-preflight', JSON.stringify(options)); }
export async function liveSdkProbe(id) { return invoke(id, 'live-sdk-probe'); }
export async function liveFollowPreflight(id, options) { return invoke(id, 'follow-preflight', JSON.stringify(options)); }
export async function liveGithub(id, account, repository, number) {
  if (!['alice', 'bob'].includes(account) || ![aliceRepository, bobRepository, ...(account === 'alice' && [3, 5].includes(number) ? [legacyAliceRepository] : [])].includes(repository) || !Number.isSafeInteger(number) || number < 1) throw new Error('Invalid live GitHub observation.');
  return invoke(id, 'live-github', JSON.stringify({ account, repository, number }));
}
export async function liveHttp(id, session) {
  if (!sessionId(session)) throw new Error('Invalid observed session ID.');
  return invoke(id, 'live-http', session);
}
export async function liveRefresh(id) {
  if (!valid(id) || !await remoteExists(id)) throw new Error('Live refresh requires an owned deployment ID.');
  const value = await status(id);
  if (value.pid || value.listener) throw new Error('Stop the owned Web service before refreshing live source.');
  if (value.backend !== 'postgres' || !value.database?.ready) throw new Error('Live refresh requires the owned, ready PostgreSQL database.');
  const staged = `/home/copilot-dev/arena/c5/${id}/source-refresh`;
  await ssh(`set -e; if [ -e ${staged} ]; then exit 1; fi; mkdir -m 700 ${staged}`);
  try {
    await transfer(id, staged);
    await ssh(`set -e; mv ${base}/${id}/source ${base}/${id}/source-previous; mv ${staged}/source ${base}/${id}/source; rm -rf -- ${base}/${id}/source-previous ${staged}`);
  } finally { await ssh(`rm -rf -- ${staged}`).catch(() => {}); }
  return invoke(id, 'install');
}
export async function databaseStart({ id = fresh(), timeout = 30000 } = {}) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  let staged = false;
  try {
    if (await remoteExists(id)) throw new Error('Deployment ID already exists.');
    await prepare(id, 'database-only', false, () => { staged = true; });
    const files = await invoke(id, 'verify');
    if (!files.files) throw new Error('Incomplete database transfer.');
    return await invoke(id, 'db-start', String(timeout));
  } catch (error) {
    if (staged && !/after allocation/i.test(error.message)) {
      await databaseCleanup(id).catch(() => {});
      await rm(join(tmpdir(), `c5-transfer-${id}`), { recursive: true, force: true });
    }
    throw error;
  }
}
export async function databaseStatus(id, owner) { return invoke(id, 'db-status', ...(owner ? [owner] : [])); }
export async function databaseRestart(id) { return invoke(id, 'db-restart'); }
export async function databaseSql(id, query, wrong = false) { return invoke(id, 'db-sql', query, ...(wrong ? ['wrong'] : [])); }
export async function databaseStore(id, https = false) {
  const installed = await invoke(id, 'install');
  if (!installed.bundledRuntime) throw new Error('Ubuntu bundled SDK runtime not verified.');
  return invoke(id, 'store-check', ...(https ? ['https'] : []));
}
export async function databaseCleanup(id, owner) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  if (!await remoteExists(id)) {
    const absent = await databaseAbsent(id);
    if (absent.container || absent.volume) throw new Error('Database allocation ownership mismatch; no takeover.');
    return { id, removed: true, listener: absent.listener, container: false, volume: false };
  }
  const value = await invoke(id, 'db-cleanup', ...(owner ? [owner] : []));
  if (owner && owner !== id) throw new Error('Database ownership mismatch.');
  await cleanup(id);
  const absent = await databaseAbsent(id);
  if (absent.container || absent.volume || absent.staging || (value.listener === false && absent.listener)) throw new Error('Owned database cleanup incomplete.');
  return value;
}
export async function databaseAbsent(id) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  const name = `c5-postgres-${id}`;
  const resource = (kind, target) => `out=$(docker ${kind} inspect ${quote(target)} 2>&1); code=$?; if [ "$code" -eq 0 ]; then ${kind}=true; elif printf '%s' "$out" | grep -qi 'No such'; then ${kind}=false; else printf 'Cannot inspect owned database resource.\\n' >&2; exit 1; fi`;
  const text = `${resource('container', name)}; ${resource('volume', `${name}-data`)}; out=$(ss -H -ltn 'sport = :4502') || exit 1; if printf '%s' "$out" | grep -q .; then listener=true; else listener=false; fi; if [ -e ${base}/${id} ] || [ -e ${base}/${id}-data ]; then staging=true; else staging=false; fi; printf 'C5_JSON:{"container":%s,"volume":%s,"listener":%s,"staging":%s}\\n' "$container" "$volume" "$listener" "$staging"`;
  return parse(await ssh(text));
}
export async function cleanup(id) {
  if (!valid(id)) throw new Error('Invalid deployment ID.');
  const root = `${base}/${id}`;
  const data = `${root}-data`;
  const text = `if [ -f ${root}/source/scripts/ubuntu-remote.js ]; then node ${root}/source/scripts/ubuntu-remote.js cleanup ${id}; else if [ -e ${root}/state.json ] || [ -e ${root}/database.json ]; then printf 'Owned state exists without its helper.\\n' >&2; exit 1; fi; if [ -e ${root} ] && [ ! -O ${root} ]; then exit 1; fi; if [ -e ${data} ] && [ ! -O ${data} ]; then exit 1; fi; rm -rf -- ${root} ${data}; if [ -e ${root} ] || [ -e ${data} ]; then exit 1; fi; printf 'C5_JSON:{"id":"${id}","removed":true,"listener":false}\\n'; fi`;
  const result = parse(await ssh(text));
  if (await remoteExists(id)) throw new Error('Owned Ubuntu cleanup incomplete.');
  await forget(id);
  return result;
}
export async function ready() { return localHealth(); }
export { origin, fresh };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const [action, ...args] = process.argv.slice(2);
  const index = args.indexOf('--id');
  const id = index >= 0 ? args[index + 1] : undefined;
  const mode = args.includes('--mode') ? args[args.indexOf('--mode') + 1] : undefined;
  const database = args.includes('--database');
  try {
    if (action === 'start') console.log(JSON.stringify(await start({ id, mode, database })));
    else if (action === 'database-start') console.log(JSON.stringify(await databaseStart({ id })));
    else if (action === 'database-status') console.log(JSON.stringify(await databaseStatus(id)));
    else if (action === 'database-restart') console.log(JSON.stringify(await databaseRestart(id)));
    else if (action === 'database-stop') console.log(JSON.stringify(await invoke(id, 'db-stop')));
    else if (action === 'database-cleanup') console.log(JSON.stringify(await databaseCleanup(id)));
    else if (action === 'stop') console.log(JSON.stringify(await stop(id)));
    else if (action === 'status') console.log(JSON.stringify(await status(id || await current())));
    else throw new Error('Use start, stop, status or database-start/status/restart/stop/cleanup (optional --id, --mode fixture|sdk or --database; IDENTITY_MODE=shared|standalone; STORE_BACKEND=disk|postgres).');
  } catch (error) { console.error(safe(error.message)); process.exitCode = 1; }
}
