import { randomUUID } from 'node:crypto';
import { ServiceError, redact, sanitized, taskHash, validId } from '../store/common.js';

const failure = (status, message) => new ServiceError(status, message);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const actor = value => value?.id ? { id: value.id, ...(value.login ? { login: value.login } : {}) } : undefined;
const fields = ['repository', 'base', 'head', 'headSha', 'title', 'body'];
const owned = (entry, scope) => entry.sessionId === scope.sessionId && entry.runId === scope.runId && entry.operation === 'pr_open';
const hash = value => taskHash(JSON.stringify(fields.map(key => Object.hasOwn(value, key) ? [key, value[key]] : [key])));
const unavailable = () => failure(503, 'GitHub PR adapter unavailable.');
const conflict = () => failure(409, 'Pull request intent conflicts with another request or association.');
const stale = () => failure(409, 'Agent tool scope is stale.');
const ref = value => typeof value === 'string' && value.length <= 255 && !value.startsWith('/') && !value.endsWith('/') && !value.endsWith('.') && !value.includes('..') && !value.includes('@{') && !/[\s\x00-\x20\x7f~^:?*[\]\\]/.test(value) && !value.split('/').some(part => !part || part.startsWith('.') || part.endsWith('.lock'));
const repository = value => typeof value === 'string' && value.length <= 200 && /^[A-Za-z0-9](?:[A-Za-z0-9_-]{0,38})\/[A-Za-z0-9_.-]{1,100}$/.test(value) && (!value.split('/')[1].startsWith('.') || value.split('/')[1] === '.github');
const text = (value, max) => typeof value === 'string' && value.length <= max && (max !== 120 || !!value.trim());
const sha = value => typeof value === 'string' && /^[a-fA-F0-9]{40}$/.test(value);
const sameSha = (left, right) => sha(left) && sha(right) && left.toLowerCase() === right.toLowerCase();
const ciStates = ['pending', 'passing', 'failing', 'unknown'];
const observationStates = [...ciStates, 'head_changed'];
const observation = (value, headSha) => {
  if (!object(value)) return undefined;
  const state = observationStates.includes(value.state) ? value.state : undefined;
  const ci = ciStates.includes(value.ci) && state !== 'head_changed' && state !== 'unknown' ? value.ci : 'unknown';
  const timestamp = typeof value.observedAt === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.observedAt) ? { observedAt: value.observedAt } : {};
  if (sha(value.headSha) && sha(headSha) && value.headSha !== headSha) return { state: 'head_changed', ci: 'unknown', headSha, observedHeadSha: value.headSha, ...timestamp };
  if (ci !== 'unknown' && (!sha(value.headSha) || value.headSha !== headSha)) return { state: 'unknown', ci: 'unknown', ...(sha(headSha) ? { headSha } : {}), ...timestamp };
  return { state: state || ci, ci, ...(sha(value.headSha) ? { headSha: value.headSha } : {}), ...(sha(value.observedHeadSha) ? { observedHeadSha: value.observedHeadSha } : {}), ...timestamp };
};

function argumentsFor(args) {
  if (!object(args)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(args).some(key => /sql|history|control|impersonat/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope cannot be changed.');
  if (Object.keys(args).some(key => !['requestId', ...fields].includes(key))) throw failure(400, 'Invalid pull request arguments.');
  if (!validId(args.requestId) || !repository(args.repository) || !ref(args.base) || !ref(args.head) || !sha(args.headSha) || !text(args.title, 120) || Object.hasOwn(args, 'body') && !text(args.body, 32000)) throw failure(400, 'Invalid pull request fields or head SHA.');
  return Object.fromEntries(fields.filter(key => Object.hasOwn(args, key)).map(key => [key, args[key]]));
}
export async function protectPR(value, redactor = redact) {
  if (!value) return value;
  const entry = structuredClone(value);
  if (entry.actor) entry.actor = actor(entry.actor);
  for (const key of ['title', 'body']) if (typeof entry[key] === 'string') entry[key] = await sanitized(entry[key], redactor);
  if (entry.pr) {
    const pr = entry.pr;
    entry.pr = { number: pr.number, url: pr.url };
  }
  if (entry.observation) entry.observation = observation(entry.observation, entry.headSha);
  return entry;
}
const publicPR = (entry, observed = false) => {
  const { fieldsHash, dispatched, ...value } = entry;
  const current = entry.observation;
  return { ...value, ci: current?.ci || 'unknown', ...(current?.observedHeadSha ? { observedHeadSha: current.observedHeadSha } : {}), ...(observed && current?.state === 'head_changed' ? { state: 'head_changed' } : {}) };
};
const metadata = entry => { const { body, ...value } = publicPR(entry); return value; };
const options = input => {
  if (!object(input) || Object.keys(input).some(key => !['limit', 'offset'].includes(key))) throw failure(400, 'Invalid pull request limit or offset.');
  const number = (key, fallback, maximum, minimum) => {
    if (input[key] === undefined) return fallback;
    if (!Number.isSafeInteger(input[key]) || input[key] < minimum || input[key] > maximum) throw failure(400, 'Invalid pull request limit or offset.');
    return input[key];
  };
  return { limit: number('limit', 20, 100, 1), offset: number('offset', 0, 1000000, 0) };
};
const observeArguments = input => {
  if (!object(input)) throw failure(400, 'Invalid pull request arguments.');
  if (Object.keys(input).some(key => /sql|history|control|impersonat/i.test(key) || ['sessionId', 'runId', 'generation', 'actor', 'author', 'actorId', 'authorId', 'operation'].includes(key))) throw failure(403, 'Pull request runtime scope cannot be changed.');
  if (Object.keys(input).some(key => key !== 'intentId') || !validId(input.intentId)) throw failure(400, 'Invalid pull request intent ID.');
  return input.intentId;
};
const remoteObservation = (value, headSha) => {
  if (!object(value)) return { state: 'unknown', ci: 'unknown', headSha };
  const current = sha(value.headSha) ? value.headSha : undefined;
  const status = ciStates.includes(value.ci) ? value.ci : ciStates.includes(value.state) ? value.state : ciStates.includes(value.status) ? value.status : 'unknown';
  if (value.state === 'head_changed' || value.headChanged === true || current && current !== headSha) return { state: 'head_changed', ci: 'unknown', headSha, ...(current && current !== headSha ? { observedHeadSha: current } : {}) };
  if (!current || current !== headSha) return { state: 'unknown', ci: 'unknown', headSha };
  return { state: status, ci: status, headSha };
};
const association = async (value, expected, open = false, redactor, original) => {
  if (!object(value)) throw conflict();
  if (original && fields.some(key => Object.hasOwn(value, key) && value[key] !== original[key] && value[key] !== expected[key])) throw conflict();
  const safe = await protectPR(value, redactor);
  if (open ? fields.some(key => Object.hasOwn(safe, key) && (safe[key] !== expected[key] || !Object.hasOwn(expected, key))) : fields.some(key => Object.hasOwn(safe, key) !== Object.hasOwn(expected, key) || safe[key] !== expected[key])) throw conflict();
  if (!Number.isSafeInteger(safe.number) || safe.number < 1 || safe.url !== `https://github.com/${expected.repository}/pull/${safe.number}`) throw conflict();
  return { number: safe.number, url: safe.url };
};
const remote = value => object(value?.pr) ? { ...value, ...value.pr } : value;
const matches = value => {
  if (value?.ambiguous === true || value?.state === 'ambiguous') throw conflict();
  if (value?.definitive === false) throw unavailable();
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.matches)) return value.matches;
  if (value?.found === false) return [];
  throw unavailable();
};
const priorConflict = (entries, entry) => entries.some(item => item.id !== entry.id && item.fieldsHash === entry.fieldsHash);
const link = (item, repository) => {
  if (!Number.isSafeInteger(item?.number) || item.number < 1 || item.html_url !== `https://github.com/${repository}/pull/${item.number}`) throw conflict();
  return { number: item.number, url: item.html_url };
};
const headChanged = () => failure(409, 'GitHub pull request head changed.');
const checkCI = (checks, headSha) => {
  if (!object(checks) || !Array.isArray(checks.check_runs) || (checks.total_count !== undefined && (!Number.isSafeInteger(checks.total_count) || checks.total_count < 0 || checks.total_count > checks.check_runs.length))) throw unavailable();
  const runs = checks.check_runs.filter(item => {
    if (!object(item) || Object.hasOwn(item, 'head_sha') && !sha(item.head_sha)) throw unavailable();
    return !Object.hasOwn(item, 'head_sha') || sameSha(item.head_sha, headSha);
  });
  const passing = ['success', 'neutral', 'skipped'];
  const failing = ['failure', 'timed_out', 'cancelled', 'action_required', 'stale', 'startup_failure'];
  const pending = ['queued', 'in_progress', 'waiting', 'requested', 'pending'];
  let ci = runs.length ? 'passing' : 'unknown';
  for (const run of runs) {
    if (pending.includes(run.status)) { if (ci === 'passing') ci = 'pending'; continue; }
    if (run.status !== 'completed') { if (ci === 'passing') ci = 'unknown'; continue; }
    if (failing.includes(run.conclusion)) return 'failing';
    if (!passing.includes(run.conclusion) && ci === 'passing') ci = 'unknown';
  }
  return ci;
};

export class GitHubPR {
  constructor({ identity, fetcher = fetch, bobLogin = process.env.GITHUB_BOB_LOGIN, bobRepository = process.env.GITHUB_BOB_REPOSITORY } = {}) {
    this.identity = identity; this.fetcher = fetcher;
    this.bobLogin = bobLogin?.toLowerCase() || 'dunalduck2'; this.bobRepository = bobRepository || 'dunalduck2/archon-lite-arena-bob';
    if (this.bobLogin !== 'dunalduck2' || this.bobRepository !== 'dunalduck2/archon-lite-arena-bob') throw failure(403, 'GitHub pull request Bob configuration is outside the personal scratch repository.');
  }
  async credential(actor) {
    if (!actor?.id) throw failure(403, 'GitHub pull request author is required.');
    const grant = await this.identity?.credential(actor.id);
    if (!grant?.token) throw failure(503, 'GitHub pull request authorization is unavailable.');
    if (grant.scopes && !grant.scopes.includes('repo') && !grant.scopes.includes('public_repo')) throw failure(403, 'GitHub pull request authorization lacks repository access.');
    return grant.token;
  }
  allowed(value, actor) {
    const login = actor?.login?.toLowerCase();
    const expected = login === 'dunalduck0' ? 'dunalduck0/archon-lite-arena' : login === this.bobLogin ? this.bobRepository : undefined;
    if (!expected || value.repository !== expected || value.base !== 'main' || typeof value.head !== 'string' || !value.head.startsWith('c5/') || !ref(value.head)) throw failure(403, 'GitHub pull request target is outside the author scratch repository or c5 branch.');
  }
  async request(token, path, options = {}) {
    try {
      const response = await this.fetcher(`https://api.github.com${path}`, { ...options, method: options.method || 'GET', redirect: 'manual', headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'User-Agent': 'Archon-Lite', ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, signal: AbortSignal.timeout(12000) });
      if (response.status >= 300 && response.status < 400) throw unavailable();
      if (response.status === 401 || response.status === 403) throw failure(403, 'GitHub pull request authorization failed; sign in again.');
      if (response.status === 404) throw failure(404, 'GitHub pull request or repository not found.');
      if (response.status === 422) throw failure(409, 'GitHub pull request target conflicts with existing state.');
      if (!response.ok) throw failure(503, 'GitHub pull request service is unavailable.');
      return { data: await response.json(), link: response.headers?.get?.('link') };
    } catch (error) { if (error instanceof ServiceError) throw error; throw failure(503, 'GitHub pull request service is unavailable.'); }
  }
  async open(value) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const head = (await this.request(token, `/repos/${value.repository}/git/ref/heads/${encodeURIComponent(value.head)}`)).data;
    if (!object(head?.object) || !sha(head.object.sha)) throw unavailable();
    if (head.ref !== undefined && head.ref !== `refs/heads/${value.head}` || head.object.type !== undefined && head.object.type !== 'commit' || !sameSha(head.object.sha, value.headSha)) throw headChanged();
    const response = (await this.request(token, `/repos/${value.repository}/pulls`, { method: 'POST', body: JSON.stringify({ base: value.base, head: value.head, title: value.title, ...(Object.hasOwn(value, 'body') ? { body: value.body } : {}) }) })).data;
    if (!object(response?.head) || !sha(response.head.sha)) throw unavailable();
    if (!sameSha(response.head.sha, value.headSha)) throw headChanged();
    return link(response, value.repository);
  }
  async find(value) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const [owner] = value.repository.split('/');
    let result;
    try { result = await this.request(token, `/repos/${value.repository}/pulls?state=all&base=${encodeURIComponent(value.base)}&head=${encodeURIComponent(`${owner}:${value.head}`)}&per_page=100`); }
    catch (error) { if (error.status === 404) throw unavailable(); throw error; }
    const list = result.data;
    if (!Array.isArray(list) || list.length >= 100 || typeof result.link === 'string' && /(?:^|[;,])\s*rel\s*=\s*"?next"?/i.test(result.link)) throw unavailable();
    const matches = [];
    for (const item of list) {
      if (!object(item) || typeof item.title !== 'string' || !object(item.head) || !sha(item.head.sha) || item.body != null && typeof item.body !== 'string') throw unavailable();
      const pr = link(item, value.repository);
      if (item.title !== value.title || !sameSha(item.head.sha, value.headSha)) continue;
      if (item.base?.ref !== undefined && item.base.ref !== value.base || item.head.ref !== undefined && item.head.ref !== value.head || item.base?.repo?.full_name !== undefined && item.base.repo.full_name !== value.repository || item.head.repo?.full_name !== undefined && item.head.repo.full_name !== value.repository) throw conflict();
      if (Object.hasOwn(value, 'body') ? (item.body ?? '') === value.body : item.body == null || item.body === '') matches.push({ ...pr, repository: value.repository, base: value.base, head: value.head, headSha: value.headSha, title: value.title, ...(Object.hasOwn(value, 'body') ? { body: value.body } : {}) });
    }
    if (matches.length > 1) throw conflict();
    return { matches };
  }
  async observe(value) {
    this.allowed(value, value.actor);
    const token = await this.credential(value.actor);
    const pr = (await this.request(token, `/repos/${value.repository}/pulls/${value.number}`)).data;
    if (!object(pr?.head) || !sha(pr.head.sha)) throw unavailable();
    if (!sameSha(pr.head.sha, value.headSha)) return { state: 'head_changed', headSha: pr.head.sha };
    const checks = (await this.request(token, `/repos/${value.repository}/commits/${value.headSha}/check-runs?per_page=100`)).data;
    const ci = checkCI(checks, value.headSha);
    return { state: ci, ci, headSha: value.headSha };
  }
}

export class PullRequests {
  constructor(store, githubPR, redactor) { this.store = store; this.githubPR = githubPR; this.redactor = redactor || store?.redactor; }
  currentRedactor() { return this.redactor?.get ? this.redactor.get() || this.store?.redactor : this.redactor || this.store?.redactor; }
  async list(input, scope) {
    const bounds = options(input);
    if (!scope?.sessionId) throw failure(403, 'Pull request reader scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    const values = await this.store.prReaderAccess(scope, async data => data.entries.filter(entry => entry.sessionId === scope.sessionId));
    return Promise.all(values.slice(bounds.offset, bounds.offset + bounds.limit).map(async entry => metadata(await protectPR(entry, this.currentRedactor()))));
  }
  async observe(input, scope) {
    const id = observeArguments(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    return this.store.prLock(async () => {
      let entry;
      await this.store.prReaderAccess(scope, async data => {
        if (!data.active) throw stale();
        entry = data.entries.find(item => item.sessionId === scope.sessionId && item.id === id);
        if (!entry) throw failure(404, 'Pull request intent not found.');
      });
      if (!entry.pr) return publicPR(await protectPR(entry, this.currentRedactor()));
      if (typeof this.githubPR?.observe !== 'function') throw unavailable();
      let remote;
      try { remote = await this.githubPR.observe({ intentId: entry.id, repository: entry.repository, base: entry.base, head: entry.head, number: entry.pr.number, url: entry.pr.url, headSha: entry.headSha, actor: scope.actor }); }
      catch { throw unavailable(); }
      const safe = remoteObservation(remote, entry.headSha);
      let updated;
      await this.store.prReaderAccess(scope, async data => {
        if (!data.active) throw stale();
        const current = data.entries.find(item => item.sessionId === scope.sessionId && item.id === id);
        if (!current || !current.pr) throw failure(404, 'Pull request intent not found.');
        if (current.pr.number !== entry.pr.number || current.pr.url !== entry.pr.url || current.headSha !== entry.headSha) throw conflict();
        current.observation = { ...safe, observedAt: new Date().toISOString() };
        await data.save();
        updated = current;
      });
      return publicPR(await protectPR(updated, this.currentRedactor()), true);
    });
  }
  async open(input, scope) {
    const original = argumentsFor(input);
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw failure(403, 'Pull request runtime scope is required.');
    if (!this.store?.pullRequestsSupported) throw failure(503, 'Pull requests are unavailable for this Store.');
    if (typeof this.githubPR?.open !== 'function' && typeof this.githubPR?.find !== 'function') throw unavailable();
    const originalHash = hash(original);
    const safe = await protectPR({ ...original, actor: actor(scope.actor) }, this.currentRedactor());
    const external = Object.fromEntries(fields.filter(key => Object.hasOwn(safe, key)).map(key => [key, safe[key]]));
    return this.store.prLock(async () => {
      let entry; let action; let previous;
      await this.store.prAccess(scope, async data => {
        entry = data.entries.find(item => owned(item, scope) && item.requestId === input.requestId);
        if (entry) {
          if (entry.actor?.id !== scope.actor.id || entry.fieldsHash !== originalHash) throw conflict();
          if (entry.pr) { previous = true; return; }
          if (!data.active) throw stale();
          if (typeof this.githubPR.find !== 'function') throw unavailable();
          action = 'find';
          return;
        }
        if (!data.active) throw stale();
        if (priorConflict(data.entries, { id: null, fieldsHash: originalHash })) throw conflict();
        if (typeof this.githubPR.open !== 'function') throw unavailable();
        entry = { id: randomUUID(), sessionId: scope.sessionId, runId: scope.runId, operation: 'pr_open', requestId: input.requestId, actor: actor(scope.actor), ...safe, fieldsHash: originalHash, state: 'pending', createdAt: new Date().toISOString() };
        data.entries.push(entry);
        await data.save();
        action = 'open';
      });
      if (previous) return publicPR(await protectPR(entry, this.currentRedactor()));
      if (action === 'find') {
        let found;
        try { found = await this.lookup(entry, external, original); }
        catch (error) { if (error.status === 409) await this.block(entry, scope); throw error; }
        if (found) return this.link(entry, found, scope);
        if (typeof this.githubPR.open !== 'function') throw unavailable();
      }
      const response = await this.dispatch(entry, external, scope, original);
      if (!response) return publicPR(await protectPR(entry, this.currentRedactor()));
      if (response.blocked) return this.block(entry, scope);
      return this.link(entry, response, scope);
    });
  }
  async lookup(entry, external, original) {
    let value;
    try { value = await this.githubPR.find({ intentId: entry.id, requestId: entry.requestId, ...external, actor: entry.actor }); }
    catch (error) { if (error?.status === 409) throw conflict(); throw unavailable(); }
    const items = matches(value);
    if (items.length > 1) throw conflict();
    if (!items.length) return undefined;
    return association(remote(items[0]), external, false, this.currentRedactor(), original);
  }
  async dispatch(entry, external, scope, original) {
    await this.store.prAccess(scope, async data => {
      if (!data.active || !data.entries.some(item => item.id === entry.id)) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      current.dispatched = true;
      current.state = 'pending';
      await data.save();
      entry.dispatched = true; entry.state = 'pending';
    });
    try {
      const value = await this.githubPR.open({ intentId: entry.id, requestId: entry.requestId, ...external, actor: scope.actor });
      if (value?.state === 'pending') return undefined;
      if (value?.state === 'blocked') return { blocked: true };
      if (!value || (object(value) && !value.number && !value.pr)) return undefined;
      return await association(remote(value), external, true, this.currentRedactor(), original);
    } catch (error) {
      if (error instanceof ServiceError && error.status === 409) throw error;
      if (error instanceof ServiceError && error.status === 503) throw error;
      return undefined;
    }
  }
  async block(entry, scope) {
    let blocked;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current || current.pr) { blocked = current; return; }
      current.state = 'blocked';
      await data.save();
      blocked = current;
    });
    return publicPR(await protectPR(blocked, this.currentRedactor()));
  }
  async link(entry, pr, scope) {
    let linked;
    await this.store.prAccess(scope, async data => {
      if (!data.active && !scope.recovery) throw stale();
      const current = data.entries.find(item => item.id === entry.id);
      if (!current) throw conflict();
      if (current.pr) { if (current.pr.number !== pr.number || current.pr.url !== pr.url) throw conflict(); linked = current; return; }
      if (data.entries.some(item => item.id !== entry.id && item.pr?.url === pr.url)) throw conflict();
      current.pr = pr; current.state = 'linked'; current.linkedAt = new Date().toISOString();
      await data.save();
      linked = current;
    });
    return publicPR(await protectPR(linked, this.currentRedactor()));
  }
  async recover() {
    if (!this.store?.pullRequestsSupported || typeof this.githubPR?.find !== 'function') return;
    const pending = await this.store.prPending();
    for (const entry of pending) {
      try {
        await this.store.prLock(async () => {
          const scope = { sessionId: entry.sessionId, runId: entry.runId, actor: entry.actor, recovery: true };
          let current;
          await this.store.prAccess(scope, async data => {
            current = data.entries.find(item => item.id === entry.id);
            if (!current || current.pr || current.state !== 'pending' || !data.recoverable) { current = undefined; return; }
          });
          if (!current) return;
          const original = Object.fromEntries(fields.filter(key => Object.hasOwn(current, key)).map(key => [key, current[key]]));
          const found = await this.lookup(current, original);
          if (found) await this.link(current, found, scope);
        });
      } catch { /* Recovery never restarts execution or exposes adapter failures. */ }
    }
  }
}
