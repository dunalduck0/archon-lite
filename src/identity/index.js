import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';

const digest = token => createHash('sha256').update(token ?? '').digest('hex');
const operations = ['snapshot', 'observe', 'reconcile', 'push', 'open', 'reply', 'merge'];

export function fixtureIdentity(env, repositories) {
  const candidates = (env.C2_IDS ?? '').split(',');
  if ([env.C2_OAUTH, env.C2_SDK, env.C2_COPILOT_GRANTS, env.C2_REPOSITORY_GRANTS].some(v => v !== 'standin') ||
      candidates.length < 2 || new Set(candidates).size !== candidates.length ||
      candidates.some(id => !/^[1-9]\d{0,19}$/.test(id))) {
    throw Error('Configure explicit stand-ins and distinct verified numeric GitHub IDs.');
  }
  const accounts = new Map(candidates.map((id, i) => [`member-${i+1}`, id]));
  const copilot = new Map(candidates.map(id => [id, { author: id, service: 'copilot' }]));
  const repository = new Map(candidates.map(id => [id, new Map(repositories.map(repo =>
    [repo, new Map(operations.map(op => [op, { author: id, service: 'repository', repo, op }]))]))]));
  function authorize(author, service, repo, op) {
    const grant = service === 'copilot' && !repo && op === 'generate' ? copilot.get(author) :
      service === 'repository' ? repository.get(author)?.get(repo)?.get(op) : null;
    if (!grant || grant.author !== author || grant.service !== service ||
        (service === 'repository' && (grant.repo !== repo || grant.op !== op))) {
      throw Error(service === 'copilot' ? 'Copilot denied' : 'Repository denied');
    }
    return grant;
  }
  return { candidates, initial: candidates.slice(0, 2), accounts, copilot, repository, authorize };
}

// Private operator input only. Persist the denial set before changing a live
// grant, so a failed restore cannot silently enable a client.
export function operatorGrants({ copilot, repository }) {
  let denied = new Set(JSON.parse(readFileSync('c2-denied', 'utf8')));
  function select(service, author) {
    if (!repository.has(author) || !['copilot', 'merge'].includes(service)) throw Error('Invalid');
    return service === 'copilot' ? [copilot, author, { author, service }] :
      [repository.get(author).get('sample'), 'merge', { author, service: 'repository', repo: 'sample', op: 'merge' }];
  }
  for (const entry of denied) {
    const [grants, key] = select(...entry.split(':'));
    grants.delete(key);
  }
  return (service, author, allow) => {
    const [grants, key, grant] = select(service, author);
    const entry = `${service}:${author}`;
    if (denied.has(entry) !== allow) return;
    const next = new Set(denied);
    if (allow) next.delete(entry);
    else next.add(entry);
    writeFileSync('c2-denied.tmp', JSON.stringify([...next]));
    renameSync('c2-denied.tmp', 'c2-denied');
    denied = next;
    if (allow) grants.set(key, grant);
    else grants.delete(key);
  };
}

export function browserAccess(store, identity) {
  return {
    async login(account, previous) {
      const author = identity.accounts.get(account);
      if (!author) throw Error('Unauthorized');
      const token = randomUUID();
      await store.signIn(author, digest(previous), digest(token));
      return { author, token };
    },
    logout: token => store.signOut(digest(token)),
    access: token => store.access(digest(token)),
    change(actor, input) {
      if (!['approve', 'revoke'].includes(input?.action) || Object.keys(input).length !== 2 ||
          !identity.candidates.includes(input.id)) throw Error('Invalid');
      return store.membership(actor, input.action, input.id);
    }
  };
}

export const githubClientId = 'Ov23lir7EqEd0valI9UY';
export function selectedGithubClientId(env = process.env) {
  const configured = env.C2_GITHUB_CLIENT_ID;
  const id = configured == null || configured === '' ? githubClientId : String(configured);
  if (!/^[A-Za-z0-9]{8,64}$/.test(id)) throw Error('Invalid GitHub client ID');
  return id;
}
export const githubScope = 'read:user repo';
export const verificationUrl = 'https://github.com/login/device';
export const historicalAliceRepository = 'dunalduck0/archon-lite-arena';
export const scratchRepositories = Object.freeze({
  dunalduck0: 'dunalduck0/archon-lite-arena-c2',
  dunalduck2: 'dunalduck2/archon-lite-arena-bob'
});
export const forbiddenScratch = 'meiyang_microsoft/archon-lite-arena-bob';
export const scratchAuthors = Object.freeze({
  '51274745': 'dunalduck0',
  '371530974': 'dunalduck2'
});
export const grantLifetimeMs = 8 * 60 * 60 * 1000;
export const sessionMaxAge = 86400;
const allowList = Object.freeze(['dunalduck0', 'dunalduck2']);
const ownerLogin = 'dunalduck0';

export function githubEndpoints(baseUrl) {
  if (baseUrl) {
    const root = String(baseUrl).replace(/\/$/, '');
    return {
      device: `${root}/login/device/code`,
      token: `${root}/login/oauth/access_token`,
      user: `${root}/user`
    };
  }
  return {
    device: 'https://github.com/login/device/code',
    token: 'https://github.com/login/oauth/access_token',
    user: 'https://api.github.com/user'
  };
}

function safeParse(text, contentType = '') {
  const raw = String(text ?? '').trim();
  if (!raw) return {};
  try {
    if (contentType.includes('application/json') || raw.startsWith('{')) return JSON.parse(raw);
    return Object.fromEntries(new URLSearchParams(raw));
  } catch {
    throw Error('Provider response rejected');
  }
}

async function providerRequest(fetchImpl, url, body, headers) {
  let response;
  try {
    response = await fetchImpl(url, { method: body ? 'POST' : 'GET', headers, body });
  } catch {
    throw Error('Provider unavailable');
  }
  if (!response?.ok) throw Error('Provider unavailable');
  return safeParse(await response.text(), response.headers?.get?.('content-type') ?? '');
}

export async function issueDeviceCode(fetchImpl, baseUrl) {
  const body = await providerRequest(fetchImpl, githubEndpoints(baseUrl).device, new URLSearchParams({
    client_id: selectedGithubClientId(), scope: githubScope
  }), {
    Accept: 'application/json, application/x-www-form-urlencoded',
    'Content-Type': 'application/x-www-form-urlencoded'
  });
  const interval = Number(body.interval);
  const expiresIn = Number(body.expires_in);
  if (!body.device_code || !body.user_code || !Number.isFinite(interval) || interval <= 0 ||
      !Number.isFinite(expiresIn) || expiresIn <= 0) throw Error('Provider response rejected');
  return { deviceCode: String(body.device_code), userCode: String(body.user_code), interval, expiresIn };
}

export async function pollDeviceToken(fetchImpl, baseUrl, deviceCode) {
  const body = await providerRequest(fetchImpl, githubEndpoints(baseUrl).token, new URLSearchParams({
    client_id: selectedGithubClientId(), device_code: deviceCode,
    grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
  }), {
    Accept: 'application/json, application/x-www-form-urlencoded',
    'Content-Type': 'application/x-www-form-urlencoded'
  });
  if (body.error === 'authorization_pending') return { status: 'pending' };
  if (body.error === 'slow_down') return { status: 'slow_down' };
  if (body.error === 'expired_token') return { status: 'expired' };
  if (body.error === 'access_denied') return { status: 'denied' };
  if (body.error || !body.access_token) throw Error('Provider unavailable');
  const expiresIn = body.expires_in === undefined ? undefined : Number(body.expires_in);
  return { status: 'granted', token: String(body.access_token), expiresIn };
}

export async function fetchGithubUser(fetchImpl, baseUrl, token) {
  const body = await providerRequest(fetchImpl, githubEndpoints(baseUrl).user, undefined, {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${token}`,
    'User-Agent': 'archon-lite'
  });
  const id = typeof body.id === 'number' ? String(body.id) : typeof body.id === 'string' ? body.id : '';
  if (!/^[A-Za-z0-9-]{1,39}$/.test(body.login ?? '') || !/^[1-9]\d{0,19}$/.test(id)) {
    throw Error('Provider response rejected');
  }
  return { id, login: body.login };
}

export function grantExpiry(issuedAt, expiresInSeconds) {
  const cap = issuedAt + grantLifetimeMs;
  const provider = Number.isFinite(expiresInSeconds) ? issuedAt + expiresInSeconds * 1000 : cap;
  return new Date(Math.min(cap, provider)).toISOString();
}

export function needsFreshSignIn(status) {
  return status === 401;
}

export function acceptCopilotGrant(row) {
  if (!row || row.revoked || row.admitted !== true || row.bound !== true) return null;
  if (typeof row.version !== 'string' || !row.version || typeof row.grant !== 'string' || !row.grant) return null;
  return { version: row.version, grant: row.grant };
}

export function grantFailure(row, kind, repository) {
  const missing = !row || row.revoked;
  if (kind === 'copilot') return missing ? 'Copilot denied' : null;
  if (missing || scratchRepositories[row.login] !== repository || repository === forbiddenScratch) return 'Repository denied';
  return null;
}

function recordedRepositoryDenial(row, repository) {
  const current = grantFailure(row, 'repository', repository);
  if (!current && repository !== historicalAliceRepository) return null;
  if (row?.revoked === true || row?.login !== 'dunalduck0' || repository !== historicalAliceRepository) return current ?? 'Repository denied';
  return null;
}

export const probeBranch = 'c2/v15-probe';
export const probePath = 'c2/v15-probe.txt';
export const probeBody = 'archon-lite c2 v1.5 probe\n';
export const probeMessage = 'c2 v1.5 probe';
export const probeHeads = Object.freeze({
  'dunalduck0/archon-lite-arena': 'fd15aeb796cd86d3d15f318c400e66f5e8c3f569',
  'dunalduck2/archon-lite-arena-bob': '18e519341cb1112a6d04952fffea2eff8637cf3d'
});
export const probePullTitle = 'c2 v1.6 probe';
export const probePullBody = 'archon-lite c2 v1.6 probe';
export const probePullNumbers = Object.freeze({
  'dunalduck0/archon-lite-arena': 8,
  'dunalduck2/archon-lite-arena-bob': 2
});
export const probeReviewBody = 'c2 v1.7 probe review';
export const probeReviewWorkflow = '.github/workflows/review.yml';

export async function authorProbe(row, repository, options = {}) {
  const denial = recordedRepositoryDenial(row, repository);
  if (denial) return { ok: false, denial, calls: 0, signIn: false };
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
  let calls = 0;
  const stop = (stopped, status = null) => ({
    ok: false, stopped, status, calls, signIn: status === 401
  });
  const request = async (path, init = {}) => {
    calls += 1;
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        ...init,
        redirect: 'manual',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${row.token}`,
          'User-Agent': 'archon-lite',
          ...(init.headers ?? {})
        }
      });
    } catch {
      return { lost: true };
    }
    if (!response || typeof response.status !== 'number') return { lost: true };
    if (response.status >= 300 && response.status < 400) return { status: response.status, body: null };
    if (response.status === 204) return { status: 204, body: null };
    let text = '';
    try { text = await response.text(); }
    catch { return response.status >= 200 && response.status < 300 ? { lost: true, status: response.status } : { status: response.status, body: null }; }
    if (!text) return { status: response.status, body: null };
    try { return { status: response.status, body: JSON.parse(text) }; }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null };
    }
  };
  const failed = result => result?.lost ? stop('response-lost', result.status ?? null) : stop('http', result?.status ?? null);
  const repo = await request(`/repos/${repository}`);
  if (repo.lost || repo.status !== 200 || !repo.body?.default_branch) {
    return repo.lost || repo.status !== 200 ? failed(repo) : stop('read-failed', repo.status);
  }
  const tip = await request(`/repos/${repository}/git/ref/heads/${repo.body.default_branch}`);
  if (tip.lost || tip.status !== 200 || !tip.body?.object?.sha) {
    return tip.lost || tip.status !== 200 ? failed(tip) : stop('read-failed', tip.status);
  }
  const existing = await request(`/repos/${repository}/git/ref/heads/${probeBranch}`);
  if (existing.lost) return stop('response-lost', existing.status ?? null);
  if (existing.status === 200) return stop('branch-exists', 200);
  if (existing.status !== 404) return stop('http', existing.status ?? null);
  const created = await request(`/repos/${repository}/git/refs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref: `refs/heads/${probeBranch}`, sha: tip.body.object.sha })
  });
  if (created.lost || created.status !== 201) return failed(created);
  const content = await request(`/repos/${repository}/contents/${probePath}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: probeMessage,
      content: Buffer.from(probeBody).toString('base64'),
      branch: probeBranch
    })
  });
  if (content.lost || content.status !== 201) return failed(content);
  const readBack = await request(`/repos/${repository}/contents/${probePath}?ref=${encodeURIComponent(probeBranch)}`);
  if (readBack.lost || readBack.status !== 200) return failed(readBack);
  const decoded = Buffer.from(String(readBack.body?.content ?? '').replace(/\s/g, ''), 'base64').toString();
  if (decoded !== probeBody) return stop('mismatch', 200);
  return { ok: true, repository, branch: probeBranch, sha: content.body?.commit?.sha ?? null, calls, signIn: false };
}

export async function probeVerifiedAuthor(loadGrant, author, repository, options = {}) {
  const denied = { ok: false, denial: 'Repository denied', calls: 0, signIn: false };
  if (typeof loadGrant !== 'function' || !/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return denied;
  if (options.token || options.row || options.login) return denied;
  let row;
  try { row = await loadGrant(String(author)); }
  catch { return denied; }
  if (row && row.author !== undefined && String(row.author) !== String(author)) return denied;
  return authorProbe(row ? { login: row.login, token: row.token, revoked: row.revoked === true } : null, repository, {
    api: options.api
  });
}

function pullOutcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    number: null, blocker: false, observed: null, repository: null, ...fields
  };
}

function classifyPulls(pulls, repository, expected) {
  const matches = [];
  let different = false;
  for (const pull of pulls) {
    if (!pull || typeof pull !== 'object') return { incomplete: true };
    const ref = pull.head?.ref;
    const sha = pull.head?.sha;
    const repo = pull.head?.repo?.full_name;
    if (ref !== probeBranch && sha !== expected) continue;
    const match = ref === probeBranch && sha === expected && repo === repository &&
      Number.isInteger(pull.number) && pull.number > 0;
    if (match) matches.push(pull);
    else different = true;
  }
  if (different) return { blocker: true, stopped: 'different-head' };
  if (matches.length > 1) return { blocker: true, stopped: 'extra' };
  return matches.length === 1 ? { match: matches[0] } : {};
}

export async function authorPull(row, repository, options = {}) {
  const denial = recordedRepositoryDenial(row, repository);
  if (denial || !probeHeads[repository] || row?.admitted === false || row?.bound === false) {
    return pullOutcome({ denial: 'Repository denied', repository });
  }
  const expected = probeHeads[repository];
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
  let calls = 0;
  const stop = (stopped, status = null, extra = {}) => pullOutcome({
    stopped, status, calls, signIn: status === 401, repository,
    number: extra.number ?? null, blocker: extra.blocker === true, observed: extra.observed ?? null
  });
  const request = async (path, init = {}) => {
    calls += 1;
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        ...init,
        redirect: 'manual',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${row.token}`,
          'User-Agent': 'archon-lite',
          ...(init.headers ?? {})
        }
      });
    } catch {
      return { lost: true };
    }
    if (!response || typeof response.status !== 'number') return { lost: true };
    const link = response.headers?.get?.('link') ?? response.headers?.link ?? '';
    if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
      return { status: response.status || 302, body: null, link: String(link) };
    }
    if (response.status === 204) return { status: 204, body: null, link: String(link) };
    let text = '';
    try { text = await response.text(); }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
    if (!text) return { status: response.status, body: null, link: String(link) };
    try { return { status: response.status, body: JSON.parse(text), link: String(link) }; }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
  };
  const failed = result => result?.lost ? stop('response-lost', result.status ?? null) : stop('http', result?.status ?? null);
  async function listed() {
    const pulls = [];
    for (let page = 1; page <= 20; page++) {
      const result = await request(`/repos/${repository}/pulls?state=all&per_page=100&page=${page}`);
      if (result.lost || result.status !== 200 || !Array.isArray(result.body)) return { failed: failed(result) };
      if (result.body.some(pull => !pull || typeof pull !== 'object')) return { failed: stop('read-failed', result.status) };
      pulls.push(...result.body);
      const next = /rel="?next"?/.test(result.link ?? '');
      if (next) continue;
      if (result.body.length === 100) return { failed: stop('read-failed', 200) };
      return { pulls };
    }
    return { failed: stop('read-failed', 200) };
  }
  async function remembered() {
    if (typeof options.lookup !== 'function') return null;
    try { return await options.lookup(expected); }
    catch { return { failed: true }; }
  }
  async function remember(number) {
    if (typeof options.finish !== 'function') return;
    try { await options.finish(expected, number); }
    catch { /* the attempt row still blocks another create */ }
  }
  const repo = await request(`/repos/${repository}`);
  if (repo.lost || repo.status !== 200 || typeof repo.body?.default_branch !== 'string' || !repo.body.default_branch) {
    return repo.lost || repo.status !== 200 ? failed(repo) : stop('read-failed', repo.status);
  }
  const base = repo.body.default_branch;
  const ref = await request(`/repos/${repository}/git/ref/heads/${probeBranch}`);
  if (ref.lost || ref.status !== 200) return ref.lost || ref.status !== 200 ? failed(ref) : stop('read-failed', ref.status);
  if (ref.body?.object?.sha !== expected) return stop('different-head', 200, { blocker: true });
  const found = await listed();
  if (found.failed) return found.failed;
  const classified = classifyPulls(found.pulls, repository, expected);
  if (classified.incomplete) return stop('read-failed', 200);
  if (classified.blocker) return stop(classified.stopped, 200, { blocker: true });
  const prior = await remembered();
  if (prior?.failed) return stop('read-failed');
  if (classified.match) {
    await remember(classified.match.number);
    const reconciled = prior?.state === 'unresolved';
    return pullOutcome({
      ok: reconciled, calls, repository, number: classified.match.number,
      observed: reconciled ? 'reconciled' : 'existing', stopped: reconciled ? null : 'exists', status: 200
    });
  }
  if (prior?.state === 'accepted' && Number.isInteger(prior.number) && prior.number > 0) {
    return pullOutcome({ ok: true, calls, repository, number: prior.number, observed: 'existing' });
  }
  if (options.listOnly === true) {
    if (prior?.state === 'unresolved') return stop('outstanding', null, { observed: 'outstanding' });
    return pullOutcome({ ok: true, calls, repository, observed: 'absent' });
  }
  if (prior) return stop('outstanding', null, { observed: 'outstanding' });
  if (typeof options.claim !== 'function') return stop('read-failed');
  let claim;
  try { claim = await options.claim(expected); }
  catch { return stop('read-failed'); }
  if (!claim?.claimed) {
    const again = await listed();
    if (again.failed) return stop('outstanding', null, { observed: 'outstanding' });
    const second = classifyPulls(again.pulls, repository, expected);
    if (second.incomplete) return stop('outstanding', null, { observed: 'outstanding' });
    if (second.blocker) return stop(second.stopped, 200, { blocker: true });
    if (second.match) {
      await remember(second.match.number);
      return pullOutcome({ ok: true, calls, repository, number: second.match.number, observed: 'reconciled' });
    }
    return stop('outstanding', null, { observed: 'outstanding' });
  }
  const created = await request(`/repos/${repository}/pulls`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: probePullTitle,
      body: probePullBody,
      head: probeBranch,
      base
    })
  });
  if (created.lost || created.status == null) return stop('response-lost', created.status ?? null);
  if (created.status !== 201) return stop('http', created.status);
  const pull = created.body ?? {};
  const number = pull.number;
  if (pull.title !== probePullTitle || pull.body !== probePullBody || pull.head?.ref !== probeBranch ||
      pull.head?.sha !== expected || pull.head?.repo?.full_name !== repository || pull.base?.ref !== base ||
      !Number.isInteger(number) || number <= 0) {
    return stop('mismatch', created.status, { blocker: true });
  }
  await remember(number);
  return pullOutcome({ ok: true, calls, repository, number, observed: 'created' });
}

export async function pullVerifiedAuthor(load, author, repository, options = {}) {
  const denied = pullOutcome({ denial: 'Repository denied', repository });
  if (typeof load !== 'function' || !/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return denied;
  if (options.token || options.row || options.login) return denied;
  let row;
  try { row = await load(String(author)); }
  catch { return denied; }
  if (!row || String(row.author) !== String(author) || row.admitted !== true || row.bound !== true) return denied;
  return authorPull({
    login: row.login, token: row.token, revoked: row.revoked === true, admitted: true, bound: true
  }, repository, {
    api: options.api,
    fetch: options.fetch,
    listOnly: options.listOnly === true,
    claim: options.claim,
    finish: options.finish,
    lookup: options.lookup
  });
}

export const openPullRepository = 'dunalduck0/archon-lite-arena';
export const openPullBranch = 'c2/v113-probe';
export const openPullHead = 'a51560c77551d02f0d93816a937599da1b2da8c9';
export const openPullTitle = 'c2 v1.14 probe';
export const openPullBody = 'archon-lite c2 v1.14 probe';
export const parentedPullRepository = 'dunalduck0/archon-lite-arena';
export const parentedPullBranch = 'c2/v115-probe';
export const parentedPullHead = 'cc04307d00ff51b0973c8a08786ac66c7e94b86e';
export const parentedPullTitle = 'c2 v1.16 probe';
export const parentedPullBody = 'archon-lite c2 v1.16 probe';
const openPullOrigin = 'https://api.github.com';
const openPullBinding = Object.freeze({
  repository: openPullRepository, branch: openPullBranch, head: openPullHead,
  title: openPullTitle, body: openPullBody
});
const parentedPullBinding = Object.freeze({
  repository: parentedPullRepository, branch: parentedPullBranch, head: parentedPullHead,
  title: parentedPullTitle, body: parentedPullBody
});

function openOutcome(binding, fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    number: null, blocker: false, observed: null, repository: binding.repository,
    branch: binding.branch, head: binding.head, base: null, creatable: false, git: 0, ...fields
  };
}

function openDenied(binding, repository = null) {
  return openOutcome(binding, { denial: 'Repository denied', repository, branch: null, head: null, creatable: false });
}

function openAlice(row, repository, binding) {
  if (repository !== binding.repository || !row || row.revoked === true) return false;
  if (row.admitted !== true || row.bound !== true || row.login !== 'dunalduck0') return false;
  if (String(row.author) !== '51274745') return false;
  if (scratchAuthors['51274745'] !== 'dunalduck0' || binding.repository !== historicalAliceRepository) return false;
  if (typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return false;
  return recordedRepositoryDenial({ login: 'dunalduck0', revoked: false }, binding.repository) === null;
}

function openCoordinates(options) {
  return !!(options?.token || options?.row || options?.grant || options?.head || options?.base ||
    options?.url || options?.repository || options?.destination || options?.remote || options?.login ||
    options?.spawn);
}

function classifyOpen(pulls, binding) {
  const matches = [];
  let different = false;
  for (const pull of pulls) {
    if (!pull || typeof pull !== 'object') return { incomplete: true };
    const ref = pull.head?.ref;
    const sha = pull.head?.sha;
    const repo = pull.head?.repo?.full_name;
    if (ref !== binding.branch && sha !== binding.head) continue;
    const match = ref === binding.branch && sha === binding.head && repo === binding.repository &&
      Number.isInteger(pull.number) && pull.number > 0;
    if (match) matches.push(pull);
    else different = true;
  }
  if (different) return { blocker: true, stopped: 'different-head' };
  if (matches.length > 1) return { blocker: true, stopped: 'extra' };
  return matches.length === 1 ? { match: matches[0] } : {};
}

function verifiedBase(pulls) {
  if (!Array.isArray(pulls) || pulls.length === 0) return null;
  const values = [];
  for (const pull of pulls) {
    const branch = pull?.base?.repo?.default_branch;
    if (typeof branch !== 'string' || !branch || /\s|\u0000/.test(branch)) return null;
    values.push(branch);
  }
  return new Set(values).size === 1 ? values[0] : null;
}

function acceptedOpen(pull, base, binding) {
  return !!pull && pull.title === binding.title && pull.body === binding.body &&
    pull.head?.ref === binding.branch && pull.head?.sha === binding.head &&
    pull.head?.repo?.full_name === binding.repository && pull.base?.ref === base &&
    Number.isInteger(pull.number) && pull.number > 0 &&
    (pull.base?.repo?.default_branch === undefined || pull.base.repo.default_branch === base);
}

async function readOpenPull(row, repository, options, binding) {
  if (!openAlice(row, repository, binding) || openCoordinates(options)) return openDenied(binding, repository);
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? openPullOrigin).replace(/\/$/, '');
  let calls = 0;
  const stop = (stopped, status = null, extra = {}) => openOutcome(binding, {
    stopped, status, calls, signIn: status === 401, repository,
    number: extra.number ?? null, blocker: extra.blocker === true, observed: extra.observed ?? null,
    base: extra.base ?? null, creatable: extra.creatable === true
  });
  const request = async (path, init = {}) => {
    calls += 1;
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        ...init,
        redirect: 'manual',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${row.token}`,
          'User-Agent': 'archon-lite',
          ...(init.headers ?? {})
        }
      });
    } catch {
      return { lost: true };
    }
    if (!response || typeof response.status !== 'number') return { lost: true };
    const link = response.headers?.get?.('link') ?? response.headers?.link ?? '';
    if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
      return { status: response.status || 302, body: null, link: String(link) };
    }
    if (response.status === 204) return { status: 204, body: null, link: String(link) };
    let text = '';
    try { text = await response.text(); }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
    if (!text) return { status: response.status, body: null, link: String(link) };
    try { return { status: response.status, body: JSON.parse(text), link: String(link) }; }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
  };
  const failed = result => result?.lost ? stop('response-lost', result.status ?? null) : stop('http', result?.status ?? null);
  const ref = await request(`/repos/${repository}/git/ref/heads/${binding.branch}`);
  if (ref.lost || ref.status !== 200) return ref.lost || ref.status !== 200 ? failed(ref) : stop('read-failed', ref.status);
  if (ref.body?.object?.sha !== binding.head) return stop('different-head', 200, { blocker: true });
  const pulls = [];
  let complete = false;
  for (let page = 1; page <= 20; page++) {
    const result = await request(`/repos/${repository}/pulls?state=all&per_page=100&page=${page}`);
    if (result.lost || result.status !== 200 || !Array.isArray(result.body)) return failed(result);
    if (result.body.some(pull => !pull || typeof pull !== 'object')) return stop('read-failed', result.status);
    pulls.push(...result.body);
    const next = /rel="?next"?/.test(result.link ?? '');
    if (next) continue;
    if (result.body.length === 100) return stop('read-failed', 200);
    complete = true;
    break;
  }
  if (!complete) return stop('read-failed', 200);
  const classified = classifyOpen(pulls, binding);
  if (classified.incomplete) return stop('read-failed', 200);
  const base = verifiedBase(pulls);
  if (classified.blocker) return stop(classified.stopped, 200, { blocker: true, base });
  if (classified.match) {
    return openOutcome(binding, {
      ok: false, calls, repository, number: classified.match.number, observed: 'existing',
      stopped: 'exists', status: 200, base, creatable: false
    });
  }
  if (!base) return stop('unusable-base');
  return openOutcome(binding, { ok: false, calls, repository, base, creatable: true, observed: 'absent' });
}

export async function inspectOpenPull(row, repository, options = {}) {
  return readOpenPull(row, repository, options ?? {}, openPullBinding);
}

export async function inspectParentedPull(row, repository, options = {}) {
  return readOpenPull(row, repository, options ?? {}, parentedPullBinding);
}

async function rememberOpen(options, number) {
  if (typeof options.finish !== 'function') return false;
  try {
    await options.finish(number);
    return true;
  } catch {
    return false;
  }
}

async function priorOpen(options) {
  if (typeof options.lookup !== 'function') return null;
  try { return await options.lookup(); }
  catch { return { failed: true }; }
}

export async function dispatchOpenPull(row, repository, options = {}, binding = openPullBinding) {
  if (!openAlice(row, repository, binding) || openCoordinates(options)) return openDenied(binding, repository);
  const prior = await priorOpen(options);
  if (prior?.failed) return openOutcome(binding, { stopped: 'read-failed', repository });
  if (prior && options.listOnly !== true) {
    if (prior.state === 'accepted' && Number.isInteger(prior.number) && prior.number > 0) {
      return openOutcome(binding, { ok: true, repository, number: prior.number, observed: 'existing' });
    }
    return openOutcome(binding, { stopped: 'outstanding', observed: 'outstanding', repository });
  }
  const found = await readOpenPull(row, repository, options, binding);
  if (found.denial || found.signIn) {
    if (found.signIn && options.listOnly !== true && typeof options.claim === 'function') {
      try { await options.claim(); }
      catch { /* a 401 still does not create */ }
    }
    return found;
  }
  if (found.number && found.stopped === 'exists') {
    const saved = await rememberOpen(options, found.number);
    const reconciled = prior?.state === 'unresolved';
    if (!saved) return openOutcome(binding, { ...found, ok: false, stopped: 'read-failed', number: null });
    return openOutcome(binding, {
      ...found, ok: true, stopped: null, observed: reconciled ? 'reconciled' : 'existing', number: found.number
    });
  }
  const listedEmpty = options.listOnly === true && binding.head === parentedPullHead && found.stopped === 'unusable-base';
  if (found.blocker || (found.stopped && !listedEmpty)) return found;
  if (options.listOnly === true) {
    if (prior?.state === 'accepted' && Number.isInteger(prior.number) && prior.number > 0) {
      return openOutcome(binding, { ok: true, calls: found.calls, repository, number: prior.number, observed: 'existing', base: found.base });
    }
    return openOutcome(binding, {
      stopped: 'outstanding', observed: 'outstanding', calls: found.calls, repository, base: found.base
    });
  }
  if (!found.creatable || !found.base) return openOutcome(binding, { ...found, creatable: false });
  if (typeof options.claim !== 'function') return openOutcome(binding, { stopped: 'read-failed', calls: found.calls, repository, base: found.base });
  let claim;
  try { claim = await options.claim(); }
  catch { return openOutcome(binding, { stopped: 'read-failed', calls: found.calls, repository, base: found.base }); }
  if (!claim?.claimed) return openOutcome(binding, { stopped: 'outstanding', observed: 'outstanding', calls: found.calls, repository });
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? openPullOrigin).replace(/\/$/, '');
  let response;
  let calls = found.calls + 1;
  try {
    response = await fetchImpl(`${api}/repos/${repository}/pulls`, {
      method: 'POST',
      redirect: 'manual',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${row.token}`,
        'User-Agent': 'archon-lite',
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        title: binding.title,
        body: binding.body,
        head: binding.branch,
        base: found.base
      })
    });
  } catch {
    return openOutcome(binding, { stopped: 'response-lost', calls, repository, base: found.base });
  }
  if (!response || typeof response.status !== 'number') {
    return openOutcome(binding, { stopped: 'response-lost', calls, repository, base: found.base });
  }
  if (response.status >= 300 && response.status < 400) {
    return openOutcome(binding, { stopped: 'http', status: response.status, calls, repository, base: found.base });
  }
  let text = '';
  try { text = await response.text(); }
  catch {
    return openOutcome(binding, {
      stopped: response.status === 201 ? 'response-lost' : 'http',
      status: response.status, calls, signIn: response.status === 401, repository, base: found.base
    });
  }
  let body = null;
  if (text) {
    try { body = JSON.parse(text); }
    catch {
      return openOutcome(binding, {
        stopped: response.status === 201 ? 'response-lost' : 'http',
        status: response.status, calls, signIn: response.status === 401, repository, base: found.base
      });
    }
  }
  if (response.status !== 201) {
    return openOutcome(binding, {
      stopped: 'http', status: response.status, calls, signIn: response.status === 401, repository, base: found.base
    });
  }
  if (!acceptedOpen(body, found.base, binding)) {
    return openOutcome(binding, { stopped: 'mismatch', status: 201, calls, blocker: true, repository, base: found.base });
  }
  const saved = await rememberOpen(options, body.number);
  if (!saved) return openOutcome(binding, { stopped: 'read-failed', status: 201, calls, repository, base: found.base });
  return openOutcome(binding, {
    ok: true, calls, repository, number: body.number, observed: 'created', base: found.base
  });
}

async function verifyBoundPull(load, author, options, binding) {
  const denied = openDenied(binding, binding.repository);
  if (typeof load !== 'function' || String(author) !== '51274745') return denied;
  if (openCoordinates(options) || options?.api || options?.fetch) return denied;
  let row;
  try { row = await load('51274745'); }
  catch { return denied; }
  if (!openAlice(row ? { ...row, author: '51274745' } : null, binding.repository, binding)) return denied;
  return dispatchOpenPull({
    author: '51274745', login: row.login, token: row.token, revoked: false, admitted: true, bound: true
  }, binding.repository, {
    listOnly: options.listOnly === true,
    claim: options.claim,
    finish: options.finish,
    lookup: options.lookup
  }, binding);
}

export async function openVerifiedPull(load, author, options = {}) {
  return verifyBoundPull(load, author, options, openPullBinding);
}

export async function dispatchParentedPull(row, repository, options = {}) {
  return dispatchOpenPull(row, repository, options, parentedPullBinding);
}

export async function parentedPullVerified(load, author, options = {}) {
  return verifyBoundPull(load, author, options, parentedPullBinding);
}

export const failedCheckNumber = 25;
export const failedCheckName = 'test';
const failedCheckOrigin = 'https://api.github.com';

function failedOutcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false, git: 0,
    waiting: false, established: false, actionable: false, review: false, updateBranch: false, merge: false,
    author: null, repository: null, number: null, branch: null, head: null, check: null,
    completion: null, conclusion: null, disposition: null, ...fields
  };
}

function failedDenied() {
  return failedOutcome({ denial: 'Repository denied' });
}

function failedAlice(row, repository) {
  if (repository !== parentedPullRepository || !row || row.revoked === true) return false;
  if (row.admitted !== true || row.bound !== true || row.login !== 'dunalduck0') return false;
  if (String(row.author) !== '51274745') return false;
  if (scratchAuthors['51274745'] !== 'dunalduck0' || parentedPullRepository !== historicalAliceRepository) return false;
  if (typeof row.token !== 'string' || !row.token || /[\s\u0000]/.test(row.token)) return false;
  return recordedRepositoryDenial({ login: 'dunalduck0', revoked: false }, parentedPullRepository) === null;
}

function failedCoordinates(options) {
  return !!(options?.token || options?.row || options?.grant || options?.head || options?.base ||
    options?.url || options?.repository || options?.destination || options?.remote || options?.login ||
    options?.spawn || options?.endpoint);
}

function classifyRuns(body, link) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.check_runs)) return { stopped: 'malformed' };
  if (body.check_runs.some(item => !item || typeof item !== 'object')) return { stopped: 'malformed' };
  if (/rel="?next"?/.test(link ?? '') || body.check_runs.length >= 100) return { stopped: 'ambiguous' };
  const named = body.check_runs.filter(item => item.name === failedCheckName);
  if (named.length === 0) return { stopped: 'missing' };
  if (named.length > 1) return { stopped: 'ambiguous' };
  const run = named[0];
  if (run.head_sha !== parentedPullHead) return { stopped: 'wrong-head' };
  if (typeof run.status !== 'string' || !run.status) return { stopped: 'malformed' };
  if (run.status !== 'completed') {
    if (['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(run.status)) {
      return { waiting: true, completion: run.status };
    }
    return { stopped: 'malformed' };
  }
  if (run.conclusion !== 'failure') return { stopped: 'withheld' };
  return { failed: true, completion: 'completed', conclusion: 'failure' };
}

export async function classifyFailedCheck(row, repository, options = {}) {
  if (!failedAlice(row, repository) || failedCoordinates(options)) return failedDenied();
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? failedCheckOrigin).replace(/\/$/, '');
  const pinned = extra => failedOutcome({
    author: '51274745', repository: parentedPullRepository, number: failedCheckNumber,
    branch: parentedPullBranch, head: parentedPullHead, calls: 1, ...extra
  });
  let response;
  try {
    response = await fetchImpl(`${api}/repos/${repository}/commits/${parentedPullHead}/check-runs`, {
      redirect: 'manual',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${row.token}`,
        'User-Agent': 'archon-lite'
      }
    });
  } catch {
    return pinned({ stopped: 'response-lost', disposition: 'stopped' });
  }
  if (!response || typeof response.status !== 'number') return pinned({ stopped: 'response-lost', disposition: 'stopped' });
  const status = response.status;
  if (status === 0 || (status >= 300 && status < 400) || status < 200 || status >= 300) {
    return pinned({
      stopped: 'http', status: status || 302, signIn: status === 401, disposition: 'stopped'
    });
  }
  let text = '';
  try { text = await response.text(); }
  catch { return pinned({ stopped: 'response-lost', status, disposition: 'stopped' }); }
  let body = null;
  if (text) {
    try { body = JSON.parse(text); }
    catch { return pinned({ stopped: 'malformed', status, disposition: 'withheld' }); }
  }
  const link = response.headers?.get?.('link') ?? response.headers?.link ?? '';
  const classified = classifyRuns(body, String(link));
  if (classified.failed) {
    return pinned({
      stopped: 'failed-check', status, established: true, check: failedCheckName,
      completion: 'completed', conclusion: 'failure', disposition: 'stopped'
    });
  }
  if (classified.waiting) {
    return pinned({
      waiting: true, status, check: failedCheckName, completion: classified.completion, disposition: 'waiting'
    });
  }
  return pinned({ stopped: classified.stopped, status, disposition: 'withheld' });
}

export async function failedCheckVerified(load, author, options = {}) {
  if (typeof load !== 'function' || String(author) !== '51274745') return failedDenied();
  if (failedCoordinates(options) || options?.api || options?.fetch) return failedDenied();
  let row;
  try { row = await load('51274745'); }
  catch { return failedDenied(); }
  if (!failedAlice(row ? { ...row, author: '51274745' } : null, parentedPullRepository)) return failedDenied();
  return classifyFailedCheck({
    author: '51274745', login: row.login, token: row.token, revoked: false, admitted: true, bound: true
  }, parentedPullRepository, {});
}

function mergeOutcome(fields) {
  return {
    ok: false, denial: null, stopped: null, status: null, calls: 0, signIn: false,
    number: null, sha: null, blocker: false, pending: false, observed: null,
    repository: null, check: null, review: null, workflow: null, ...fields
  };
}

function samePull(pull, repository, number, base) {
  return !!pull && pull.number === number && pull.head?.ref === probeBranch &&
    pull.head?.repo?.full_name === repository && pull.base?.ref === base &&
    /^[0-9a-f]{40}$/.test(pull.head?.sha ?? '');
}

function decodeProbe(content) {
  try { return Buffer.from(String(content ?? '').replace(/\s/g, ''), 'base64').toString(); }
  catch { return null; }
}

export async function authorMerge(row, repository, options = {}) {
  const denial = recordedRepositoryDenial(row, repository);
  const original = probeHeads[repository];
  const number = probePullNumbers[repository];
  const alice = repository === 'dunalduck0/archon-lite-arena';
  if (denial || !original || !number || row?.admitted === false || row?.bound === false) {
    return mergeOutcome({ denial: 'Repository denied', repository });
  }
  const mode = options.mode;
  if ((mode !== 'status' && mode !== 'merge' && mode !== 'update') || (mode === 'update' && !alice)) {
    return mergeOutcome({ denial: 'Repository denied', repository });
  }
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const api = (options.api ?? 'https://api.github.com').replace(/\/$/, '');
  let calls = 0;
  const stop = (stopped, status = null, extra = {}) => mergeOutcome({
    stopped, status, calls, signIn: status === 401, repository, number,
    sha: extra.sha ?? null, blocker: extra.blocker === true, pending: extra.pending === true,
    observed: extra.observed ?? stopped, check: extra.check ?? null,
    review: extra.review ?? null, workflow: extra.workflow ?? null
  });
  const request = async (path, init = {}) => {
    calls += 1;
    let response;
    try {
      response = await fetchImpl(`${api}${path}`, {
        ...init,
        redirect: 'manual',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${row.token}`,
          'User-Agent': 'archon-lite',
          ...(init.headers ?? {})
        }
      });
    } catch {
      return { lost: true };
    }
    if (!response || typeof response.status !== 'number') return { lost: true };
    const link = response.headers?.get?.('link') ?? response.headers?.link ?? '';
    if (response.status === 0 || (response.status >= 300 && response.status < 400)) {
      return { status: response.status || 302, body: null, link: String(link) };
    }
    if (response.status === 204) return { status: 204, body: null, link: String(link) };
    let text = '';
    try { text = await response.text(); }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
    if (!text) return { status: response.status, body: null, link: String(link) };
    try { return { status: response.status, body: JSON.parse(text), link: String(link) }; }
    catch {
      return response.status >= 200 && response.status < 300
        ? { lost: true, status: response.status }
        : { status: response.status, body: null, link: String(link) };
    }
  };
  const failed = result => result?.lost ? stop('response-lost', result.status ?? null) : stop('http', result?.status ?? null);
  async function listed(path, pick) {
    const items = [];
    for (let page = 1; page <= 20; page++) {
      const joiner = path.includes('?') ? '&' : '?';
      const result = await request(`${path}${joiner}per_page=100&page=${page}`);
      if (result.lost || result.status !== 200 || !result.body || typeof result.body !== 'object') return { failed: failed(result) };
      const batch = pick(result.body);
      if (!Array.isArray(batch) || batch.some(item => !item || typeof item !== 'object')) return { failed: stop('read-failed', result.status) };
      items.push(...batch);
      if (/rel="?next"?/.test(result.link ?? '')) continue;
      if (batch.length === 100) return { failed: stop('read-failed', 200) };
      return { items };
    }
    return { failed: stop('read-failed', 200) };
  }
  async function hook(name, args) {
    if (typeof options[name] !== 'function') return { failed: true };
    try { return { value: await options[name](...args) }; }
    catch { return { failed: true }; }
  }
  const repo = await request(`/repos/${repository}`);
  if (repo.lost || repo.status !== 200 || typeof repo.body?.default_branch !== 'string' || !repo.body.default_branch) {
    return repo.lost || repo.status !== 200 ? failed(repo) : stop('read-failed', repo.status);
  }
  const base = repo.body.default_branch;
  const pull = await request(`/repos/${repository}/pulls/${number}`);
  if (pull.lost || pull.status !== 200) return pull.lost || pull.status !== 200 ? failed(pull) : stop('read-failed', pull.status);
  if (!samePull(pull.body, repository, number, base)) return stop('read-failed', 200);
  const sha = pull.body.head.sha;
  if (!alice && sha !== original) return stop('different-head', 200, { blocker: true, sha });
  const attempt = await hook('lookupAttempt', [original]);
  if (attempt.failed) return stop('read-failed');
  if (attempt.value?.state !== 'accepted' || attempt.value?.number !== number) return stop('attempt', 200, { sha });
  const merged = pull.body.merged === true;
  const open = pull.body.state === 'open' && pull.body.merged === false;
  if (!merged && !open) return stop('closed', 200, { sha });
  async function rememberedMerge(head) {
    const found = await hook('lookupMerge', [number, head]);
    if (found.failed) return { failed: true };
    return found.value;
  }
  async function finishMerge(head, state) {
    const done = await hook('finishMerge', [number, head, state]);
    return !done.failed;
  }
  if (merged) {
    const prior = await rememberedMerge(sha);
    if (prior?.failed) return stop('read-failed', 200, { sha });
    if (prior?.state === 'unresolved') await finishMerge(sha, 'accepted');
    return mergeOutcome({
      ok: true, calls, repository, number, sha, observed: prior?.state === 'accepted' ? 'existing' : 'existing', status: 200
    });
  }
  if (pull.body.mergeable == null && sha === original) return stop('pending', 200, { pending: true, sha, observed: 'pending' });
  async function verifyMoved(head, mergeableState) {
    const history = await request(`/repos/${repository}/compare/${original}...${head}`);
    if (history.lost || history.status !== 200) return { failed: failed(history) };
    const ancestor = history.body?.status === 'ahead' && Array.isArray(history.body.commits);
    const file = await request(`/repos/${repository}/contents/${probePath}?ref=${head}`);
    if (file.lost || file.status !== 200) return { failed: failed(file) };
    const unchanged = decodeProbe(file.body?.content) === probeBody;
    const tip = await request(`/repos/${repository}/git/ref/heads/${base}`);
    if (tip.lost || tip.status !== 200 || !/^[0-9a-f]{40}$/.test(tip.body?.object?.sha ?? '')) {
      return { failed: tip.lost || tip.status !== 200 ? failed(tip) : stop('read-failed', tip.status) };
    }
    const current = await request(`/repos/${repository}/compare/${tip.body.object.sha}...${head}`);
    if (current.lost || current.status !== 200) return { failed: failed(current) };
    const upToDate = current.body?.behind_by === 0 && (current.body?.status === 'ahead' || current.body?.status === 'identical') &&
      mergeableState !== 'behind';
    return {
      ancestor, unchanged, upToDate, commits: history.body.commits,
      unrelated: !ancestor || !unchanged
    };
  }
  function signals(checks, statuses) {
    const runs = checks.filter(item => item.name === 'test' && (!item.head_sha || item.head_sha === sha));
    const contexts = statuses.filter(item => item.context === 'test');
    const kind = value => value === 'success' ? 'success' : value === 'pending' ? 'pending' : value === 'skipped' || value === 'neutral' ? 'other' : 'failed';
    const values = [
      ...runs.map(item => item.status !== 'completed' ? 'pending' : kind(item.conclusion)),
      ...contexts.map(item => kind(item.state))
    ];
    const id = runs.find(item => item.id)?.id ?? contexts.find(item => item.id)?.id ?? null;
    if (values.length === 0 || values.every(item => item === 'other')) return { missing: true, id };
    if (values.includes('success') && values.includes('failed')) return { conflict: true, id };
    if (values.includes('failed')) return { failed: true, id };
    if (values.includes('pending')) return { pending: true, id };
    if (values.every(item => item === 'success')) return { success: true, id };
    return { missing: true, id };
  }
  function approval(reviews, runs, commits) {
    const onHead = reviews.filter(item => item.commit_id === sha);
    const dismissed = onHead.some(item => item.state === 'DISMISSED');
    const changes = onHead.some(item => item.state === 'CHANGES_REQUESTED');
    const effective = onHead.find(item => item.state === 'APPROVED' && item.body === probeReviewBody &&
      item.user?.login === 'github-actions[bot]' && Number.isInteger(item.id));
    const matched = effective && runs.find(run => {
      if (run.name !== 'review' || run.event !== 'workflow_dispatch' || !String(run.path ?? '').endsWith('review.yml')) return false;
      if (run.status !== 'completed' || run.conclusion !== 'success' || !Number.isInteger(run.id)) return false;
      const at = Date.parse(effective.submitted_at);
      const start = Date.parse(run.run_started_at || run.created_at);
      const end = Date.parse(run.updated_at || run.created_at);
      return Number.isFinite(at) && Number.isFinite(start) && Number.isFinite(end) && at >= start && at <= end;
    });
    const watching = runs.some(run => run.name === 'review' && run.event === 'workflow_dispatch' &&
      String(run.path ?? '').endsWith('review.yml') && run.status !== 'completed' && run.conclusion == null);
    const distinct = new Set(onHead.filter(item => item.state === 'APPROVED' && item.user?.id != null).map(item => String(item.user.id)));
    const unattributed = !Array.isArray(commits) || commits.length === 0 ||
      commits.some(item => !item?.author?.login || !item?.committer?.login);
    return { dismissed, changes, effective: matched ? effective : null, workflow: matched?.id ?? null, watching, distinct: distinct.size, unattributed };
  }
  async function authorize(head) {
    const verified = await verifyMoved(head, pull.body.mergeable_state);
    if (verified.failed) return verified;
    if (verified.unrelated || !verified.unchanged) return { blocked: stop('unrelated', 200, { blocker: true, sha: head, observed: 'unrelated' }) };
    if (!verified.upToDate) return { blocked: stop('behind', 200, { sha: head, observed: 'behind' }) };
    const checks = await listed(`/repos/${repository}/commits/${head}/check-runs`, body => body.check_runs);
    if (checks.failed) return { blocked: checks.failed };
    const status = await request(`/repos/${repository}/commits/${head}/status`);
    if (status.lost || (status.status !== 200 && status.status !== 404)) return { blocked: failed(status) };
    const check = signals(checks.items, status.status === 404 ? [] : status.body?.statuses ?? []);
    if (!Array.isArray(status.body?.statuses ?? []) && status.status !== 404) return { blocked: stop('read-failed', status.status) };
    if (check.conflict) return { blocked: stop('withheld', 200, { sha: head, observed: 'withheld', check: check.id }) };
    if (check.failed) return { blocked: stop('blocked', 200, { blocker: true, sha: head, observed: 'blocked', check: check.id }) };
    if (check.pending || check.missing) {
      return { blocked: stop(check.pending ? 'pending' : 'withheld', 200, {
        pending: check.pending === true, sha: head, observed: check.pending ? 'pending' : 'withheld', check: check.id
      }) };
    }
    const reviews = await listed(`/repos/${repository}/pulls/${number}/reviews`, body => body);
    if (reviews.failed) return { blocked: reviews.failed };
    const runs = await listed(`/repos/${repository}/actions/workflows/review.yml/runs?event=workflow_dispatch`, body => body.workflow_runs);
    if (runs.failed) return { blocked: runs.failed };
    const review = approval(reviews.items, runs.items, verified.commits);
    if (review.changes || (review.unattributed && review.distinct < 2)) {
      return { blocked: stop('withheld', 200, { sha: head, observed: 'withheld', check: check.id }) };
    }
    if (!review.effective) {
      return { blocked: stop(review.dismissed || review.watching ? 'pending' : 'withheld', 200, {
        pending: review.dismissed || review.watching, sha: head, check: check.id,
        observed: review.dismissed || review.watching ? 'pending' : 'withheld'
      }) };
    }
    return { sha: head, check: check.id, review: review.effective.id, workflow: review.workflow };
  }
  if (alice && sha !== original) {
    const gate = await authorize(sha);
    if (gate.failed || gate.blocked) return gate.failed ?? gate.blocked;
    if (mode !== 'merge') {
      return mergeOutcome({
        ok: true, calls, repository, number, sha, observed: 'updated', status: 200,
        check: gate.check, review: gate.review, workflow: gate.workflow
      });
    }
    const prior = await rememberedMerge(sha);
    if (prior?.failed) return stop('read-failed', 200, { sha });
    if (prior?.state === 'rejected') return stop('rejected', null, { sha, observed: 'rejected' });
    if (prior?.state === 'accepted') return stop('outstanding', null, { sha, observed: 'outstanding' });
    if (prior?.state !== 'unresolved') {
      const claim = await hook('claimMerge', [number, sha]);
      if (claim.failed || !claim.value?.claimed) return stop(claim.failed ? 'read-failed' : 'outstanding', null, { sha, observed: 'outstanding' });
    }
    const written = await request(`/repos/${repository}/pulls/${number}/merge`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha, merge_method: 'merge' })
    });
    if (written.lost || written.status == null) return stop('response-lost', written.status ?? null, { sha });
    if (written.status === 401 || written.status === 403 || written.status === 404 ||
        written.status === 405 || written.status === 409 || written.status === 422) {
      await finishMerge(sha, 'rejected');
      return stop(written.status === 401 ? 'http' : 'rejected', written.status, {
        sha, observed: written.status === 401 ? 'http' : 'rejected'
      });
    }
    if (written.status !== 200 || written.body?.merged !== true) return stop('http', written.status, { sha });
    await finishMerge(sha, 'accepted');
    return mergeOutcome({
      ok: true, calls, repository, number, sha, observed: 'merged', status: 200,
      check: gate.check, review: gate.review, workflow: gate.workflow
    });
  }
  const behind = pull.body.mergeable_state === 'behind';
  if (alice && sha === original) {
    if (mode === 'merge' || !behind || pull.body.mergeable === false) {
      return stop(behind ? 'behind' : 'withheld', 200, { sha, observed: behind ? 'behind' : 'withheld' });
    }
    if (mode === 'status') return stop('behind', 200, { sha, observed: 'behind' });
    const prior = await hook('lookupUpdate', [number, original]);
    if (prior.failed) return stop('read-failed', 200, { sha });
    if (prior.value?.state === 'watching') return stop('pending', 200, { pending: true, sha, observed: 'pending' });
    if (prior.value?.state === 'accepted') return stop('outstanding', null, { sha, observed: 'outstanding' });
    if (prior.value?.state !== 'unresolved') {
      const claim = await hook('claimUpdate', [number, original]);
      if (claim.failed || !claim.value?.claimed) return stop(claim.failed ? 'read-failed' : 'outstanding', null, { sha, observed: 'outstanding' });
    }
    const updated = await request(`/repos/${repository}/pulls/${number}/update-branch`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_head_sha: original })
    });
    if (updated.lost || updated.status == null) return stop('response-lost', updated.status ?? null, { sha });
    if (updated.status === 401) return stop('http', 401, { sha });
    if (updated.status !== 202 && updated.status !== 200) return stop('http', updated.status, { sha });
    const again = await request(`/repos/${repository}/pulls/${number}`);
    if (again.lost || again.status !== 200 || !samePull(again.body, repository, number, base)) {
      await hook('watchUpdate', [number, original]);
      return stop('pending', again.status ?? null, { pending: true, sha, observed: 'pending' });
    }
    const next = again.body.head.sha;
    if (next === original) {
      await hook('watchUpdate', [number, original]);
      return stop('pending', 202, { pending: true, sha, observed: 'pending' });
    }
    const verified = await verifyMoved(next, again.body.mergeable_state);
    if (verified.failed) return verified.failed;
    if (verified.unrelated || !verified.unchanged || !verified.upToDate) {
      return stop('unrelated', 200, { blocker: true, sha: next, observed: 'unrelated' });
    }
    const saved = await hook('finishUpdate', [number, original, next]);
    if (saved.failed) return stop('read-failed', 200, { sha: next });
    return mergeOutcome({ ok: true, calls, repository, number, sha: next, observed: 'updated', status: 200 });
  }
  if (pull.body.mergeable !== true) return stop('withheld', 200, { sha, observed: 'withheld' });
  const prior = await rememberedMerge(sha);
  if (prior?.failed) return stop('read-failed', 200, { sha });
  if (prior?.state === 'rejected') return stop('rejected', null, { sha, observed: 'rejected' });
  if (prior?.state === 'accepted') return stop('outstanding', null, { sha, observed: 'outstanding' });
  if (mode !== 'merge') return mergeOutcome({ ok: true, calls, repository, number, sha, observed: 'eligible', status: 200 });
  if (prior?.state !== 'unresolved') {
    const claim = await hook('claimMerge', [number, sha]);
    if (claim.failed || !claim.value?.claimed) return stop(claim.failed ? 'read-failed' : 'outstanding', null, { sha, observed: 'outstanding' });
  }
  const written = await request(`/repos/${repository}/pulls/${number}/merge`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sha, merge_method: 'merge' })
  });
  if (written.lost || written.status == null) return stop('response-lost', written.status ?? null, { sha });
  if (written.status === 401 || written.status === 403 || written.status === 404 ||
      written.status === 405 || written.status === 409 || written.status === 422) {
    await finishMerge(sha, 'rejected');
    return stop(written.status === 401 ? 'http' : 'rejected', written.status, {
      sha, observed: written.status === 401 ? 'http' : 'rejected'
    });
  }
  if (written.status >= 300 && written.status < 400) return stop('http', written.status, { sha });
  if (written.status !== 200 || written.body?.merged !== true) return stop('http', written.status, { sha });
  await finishMerge(sha, 'accepted');
  return mergeOutcome({ ok: true, calls, repository, number, sha, observed: 'merged', status: 200 });
}

export async function mergeVerifiedAuthor(load, author, repository, options = {}) {
  const denied = mergeOutcome({ denial: 'Repository denied', repository });
  if (typeof load !== 'function' || !/^[1-9]\d{0,19}$/.test(String(author ?? ''))) return denied;
  if (options.token || options.row || options.login) return denied;
  let row;
  try { row = await load(String(author)); }
  catch { return denied; }
  if (!row || String(row.author) !== String(author) || row.admitted !== true || row.bound !== true) return denied;
  return authorMerge({
    login: row.login, token: row.token, revoked: row.revoked === true, admitted: true, bound: true
  }, repository, {
    api: options.api,
    fetch: options.fetch,
    mode: options.mode,
    lookupAttempt: options.lookupAttempt,
    lookupMerge: options.lookupMerge,
    claimMerge: options.claimMerge,
    finishMerge: options.finishMerge,
    lookupUpdate: options.lookupUpdate,
    claimUpdate: options.claimUpdate,
    watchUpdate: options.watchUpdate,
    finishUpdate: options.finishUpdate
  });
}

export {
  repairBranch, repairPath, repairTitle, repairBody, repairMessage, repairFixMessage,
  repairRepository, repairFailing, repairPassing, authorRepair, repairVerifiedAuthor
} from './repair.js';
export { authorCheckout, checkoutVerifiedAuthor } from './checkout.js';
export { authorRepositoryRead, readGate, readVerifiedAuthor } from './read.js';
export { authorBranchPush, authorParentedPush, parentedBody, parentedBranch, parentedFile, parentedVerifiedAuthor, prepareParented, protectedHead, protectedPushHead, pushBody, pushBranch, pushFile, pushGate, pushRemote, pushRepository, pushVerifiedAuthor } from './push.js';
export { presentStored, recordedImport, recordedRepositoryResult, storedMatch, storedPrompt, storedToolName } from './stored.js';

export function decideAdmission({ login, id, members, denials, bindings, count }) {
  const byLogin = bindings.find(binding => binding.login === login);
  const byId = bindings.find(binding => binding.id === id);
  const member = members.includes(id);
  const admit = !denials.includes(id) && !denials.includes(login) &&
    !(byLogin && byLogin.id !== id) && !(byId && byId.login !== login) &&
    (member || (allowList.includes(login) && count < 10));
  return { admit, owner: admit && login === ownerLogin };
}

export async function revokeThenRetire(persistDenial, retire) {
  await persistDenial();
  return retire();
}

export function publicDeviceStatus(status) {
  if (status?.status === 'granted') return { status: 'granted', author: status.author };
  return status?.interval ? { status: status.status, interval: status.interval } : { status: status?.status };
}

export function githubSignIn(store, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const pending = new Map();
  return {
    async begin() {
      const issued = await issueDeviceCode(fetchImpl, options.baseUrl);
      const flowId = randomUUID();
      const at = now();
      pending.set(flowId, {
        deviceCode: issued.deviceCode,
        intervalMs: issued.interval * 1000,
        expiresAt: at + issued.expiresIn * 1000,
        nextPollAt: at + issued.interval * 1000
      });
      return { flowId, userCode: issued.userCode, verificationUri: verificationUrl, interval: issued.interval };
    },
    async poll(flowId) {
      const flow = pending.get(flowId);
      if (!flow) return { status: 'expired' };
      const at = now();
      if (at >= flow.expiresAt) {
        pending.delete(flowId);
        return { status: 'expired' };
      }
      if (at < flow.nextPollAt) return { status: 'pending', interval: Math.ceil(flow.intervalMs / 1000) };
      let result;
      try { result = await pollDeviceToken(fetchImpl, options.baseUrl, flow.deviceCode); }
      catch {
        pending.delete(flowId);
        return { status: 'stopped' };
      }
      if (result.status === 'pending') {
        flow.nextPollAt = now() + flow.intervalMs;
        return { status: 'pending', interval: Math.ceil(flow.intervalMs / 1000) };
      }
      if (result.status === 'slow_down') {
        flow.intervalMs += 5000;
        flow.nextPollAt = now() + flow.intervalMs;
        return { status: 'pending', interval: Math.ceil(flow.intervalMs / 1000) };
      }
      pending.delete(flowId);
      if (result.status !== 'granted') return { status: result.status === 'denied' ? 'denied' : 'expired' };
      let user;
      try { user = await fetchGithubUser(fetchImpl, options.baseUrl, result.token); }
      catch { return { status: 'stopped' }; }
      const sessionToken = randomUUID();
      let saved;
      try {
        saved = await store.admitGithub({
          login: user.login, id: user.id, accessToken: result.token,
          expiresAt: grantExpiry(now(), result.expiresIn), sessionDigest: digest(sessionToken)
        });
      } catch { return { status: 'stopped' }; }
      if (!saved) return { status: 'denied' };
      return { status: 'granted', author: saved.author, sessionToken };
    }
  };
}

export function githubBrowser(store, options) {
  const flows = githubSignIn(store, options);
  return {
    begin: () => flows.begin(),
    poll: id => flows.poll(id),
    logout: token => store.signOut(digest(token)),
    access: token => store.access(digest(token)),
    change(actor, input) {
      if (!['approve', 'revoke'].includes(input?.action) || Object.keys(input).length !== 2 ||
          !/^[1-9]\d{0,19}$/.test(input?.id ?? '')) throw Error('Invalid');
      return store.membership(actor, input.action, input.id);
    }
  };
}

export function githubPolicy(options = {}) {
  return {
    github: true,
    ownerLogin,
    now: options.now ?? (() => Date.now()),
    scratch: scratchRepositories,
    forbidden: forbiddenScratch,
    decideAdmission,
    grantFailure,
    revokeThenRetire,
    retireClients: options.retireClients,
    verify(author) {
      if (!/^[1-9]\d{0,19}$/.test(String(author))) throw Error('Isolation failed');
    },
    recoverIsolation: false,
    authorize() { throw Error('Copilot denied'); }
  };
}

export function isolation(config) {
  const { identity, attest, recoverIsolation } = config;
  if (!identity) throw Error('Missing stand-ins');
  function verify(author) {
    try {
      if (identity.candidates.includes(author) && attest(author) === author) return;
    } catch { /* Unverifiable attribution is not ordinary scope denial. */ }
    throw Error('Isolation failed');
  }
  return { verify, initial: identity.initial, recoverIsolation, authorize: identity.authorize };
}
