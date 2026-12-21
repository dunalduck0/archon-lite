import { mkdir, readdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { PostgresStore } from './postgres/index.js';
import { ServiceError, validId, protect, publicSession, protectPR, protectFollow, followTransition, sdkFileScope, sdkFileRegistration, sdkFileRun, sdkFileEntry, sdkFileActor, replayAdvance } from './common.js';
import { discover, discoveryOptions } from './discovery.js';
import { protectArtifact } from '../artifacts/index.js';

export { ServiceError, validId } from './common.js';
const idError = () => new ServiceError(400, 'Invalid session or run ID.');
const missing = () => new ServiceError(404, 'Session or run not found.');
const recoverableRun = (value, run) => run.state === 'active' && value.sdkFiles?.some(file => file.runId === run.id && file.actor?.id === (run.author?.id || 'operator'));
const protectedValue = async (value, redactor) => {
  const safe = await protect(value, redactor);
  if (Array.isArray(safe?.artifacts)) safe.artifacts = await Promise.all(safe.artifacts.map(item => protectArtifact(item, redactor)));
  return safe;
};
const prLocks = new Map();
const pendingPushEvents = events => {
  const states = new Map();
  for (const event of events || []) { const match = event.text?.match(/^Git push ([a-f0-9]{64}): (pending|confirmed)\.$/); if (match) states.set(match[1], match[2]); }
  return [...states.values()].includes('pending');
};
const prLock = (key, operation) => {
  const previous = prLocks.get(key) || Promise.resolve();
  const next = previous.catch(() => {}).then(operation);
  prLocks.set(key, next);
  next.finally(() => { if (prLocks.get(key) === next) prLocks.delete(key); }).catch(() => {});
  return next;
};
async function atomicRename(io, from, to) {
  for (let attempt = 0; ; attempt++) {
    try { return await io.rename(from, to); }
    catch (error) {
      if (!['EPERM', 'EBUSY'].includes(error.code) || attempt === 4) throw error;
      await new Promise(resolve => setTimeout(resolve, 20 * 2 ** attempt));
    }
  }
}

export function createStore({ backend = 'disk', url, directory = 'c5-data', timeout, redactor } = {}) {
  if (!['disk', 'postgres'].includes(backend)) throw new Error('STORE_BACKEND must be disk or postgres.');
  if (backend === 'postgres') return new PostgresStore(url, { timeout, redactor });
  return new Store(directory, { redactor });
}

export class Store {
  constructor(directory, io = {}) {
    this.directory = join(directory, 'sessions');
    this.redactor = io.redactor;
    this.io = { mkdir, readdir, readFile, rename, writeFile, unlink, ...io };
    if (io.write) this.io.writeFile = io.write;
    this.locks = new Map();
  }
  async init() { await this.io.mkdir(this.directory, { recursive: true }); }
  async health() { try { await this.init(); } catch { throw new ServiceError(503, 'Storage unavailable.'); } }
  async close() {}
  async safety(reason) {
    const path = join(this.directory, '..', 'safety.json');
    return this.prOperationLock('safety', async () => {
      let state;
      try { state = JSON.parse(await this.io.readFile(path, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw new ServiceError(503, 'Safety state is unavailable.'); }
      if (state && (state.suspended !== true || !['isolation', 'attribution', 'restore'].includes(state.reason))) throw new ServiceError(503, 'Safety state is unavailable.');
      if (reason && !state) {
        await this.init(); state = { suspended: true, reason };
        await this.io.writeFile(`${path}.tmp`, JSON.stringify(state), { encoding: 'utf8', flag: 'w' });
        await atomicRename(this.io, `${path}.tmp`, path);
      }
      return state;
    });
  }
  async clearRestoreFence() {
    const path = join(this.directory, '..', 'safety.json');
    const state = await this.safety();
    if (state?.reason !== 'restore') return state;
    return this.prOperationLock('safety', async () => {
      let current; try { current = JSON.parse(await this.io.readFile(path, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return undefined; throw new ServiceError(503, 'Safety state is unavailable.'); }
      if (current.reason !== 'restore') return current;
      await this.io.unlink(path);
      return undefined;
    });
  }
  async pendingPushes() {
    const sessions = await this.list();
    const output = [];
    for (const session of sessions) {
      const value = await this.raw(session.id, true);
      for (const run of value.runs) if (pendingPushEvents(run.events)) output.push(run.id);
    }
    return output;
  }
  identityUnavailable() { throw new ServiceError(503, 'Identity requires PostgreSQL.'); }
  async roster() { return this.identityUnavailable(); }
  async account() { return this.identityUnavailable(); }
  async accountLogin() { return this.identityUnavailable(); }
  async admit() { return this.identityUnavailable(); }
  async revoke() { return this.identityUnavailable(); }
  async browser() { return this.identityUnavailable(); }
  async createBrowser() { return this.identityUnavailable(); }
  async deleteBrowser() { return this.identityUnavailable(); }
  async oauthState() { return this.identityUnavailable(); }
  async consumeOAuth() { return this.identityUnavailable(); }
  async peekOAuth() { return this.identityUnavailable(); }
  async saveGrant() { return this.identityUnavailable(); }
  async grant() { return this.identityUnavailable(); }
  async updateGrant() { return this.identityUnavailable(); }
  memorySupported = false;
  artifactsSupported = true;
  pullRequestsSupported = true;
  prPath() { return join(this.directory, '..', 'pull-requests.json'); }
  prLock(operation) { return prLock(resolve(this.prPath()), operation); }
  prOperationLock(key, operation) { return prLock(`${resolve(this.prPath())}:${key}`, operation); }
  async prPending() {
    return this.prLock(async () => (await this.prEntries()).filter(entry => entry.state === 'pending'));
  }
  async prRead(sessionId) {
    return (await this.prEntries()).filter(entry => entry.sessionId === sessionId).map(({ fieldsHash, dispatched, ...entry }) => structuredClone(entry));
  }
  async prEntries() {
    let parsed;
    try { parsed = JSON.parse(await this.io.readFile(this.prPath(), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return []; throw new ServiceError(503, 'Storage unavailable.'); }
    if (!Array.isArray(parsed) || parsed.some(entry => !entry || typeof entry !== 'object' || Array.isArray(entry))) throw new ServiceError(503, 'Storage unavailable.');
    return Promise.all(parsed.map(entry => protectPR(entry, this.redactor)));
  }
  async prWrite(entries) {
    try {
      await this.init();
      const previous = await this.prEntries();
      for (const entry of previous) if (entry.pr) {
        const current = entries.find(item => item.id === entry.id);
        if (!current || current.state !== entry.state || ['sessionId', 'runId', 'requestId', 'operation', 'repository', 'base', 'head', 'headSha', 'title', 'body', 'createdAt', 'linkedAt'].some(key => current[key] !== entry[key] || Object.hasOwn(current, key) !== Object.hasOwn(entry, key)) || JSON.stringify(current.actor) !== JSON.stringify(entry.actor) || current.pr?.number !== entry.pr.number || current.pr?.url !== entry.pr.url) throw new ServiceError(409, 'Pull request association is immutable.');
      }
      const safe = await Promise.all(entries.map(entry => protectPR(entry, this.redactor)));
      await (this.io.write || this.io.writeFile)(`${this.prPath()}.tmp`, JSON.stringify(safe, null, 2), { encoding: 'utf8', flag: 'w' });
      await atomicRename(this.io, `${this.prPath()}.tmp`, this.prPath());
    } catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
  }
  async prReaderAccess(scope, operation) {
    if (!scope?.sessionId || !scope?.actor?.id) throw new ServiceError(403, 'Pull request reader scope is required.');
    return this.lock(scope.sessionId, async () => {
      const value = await this.raw(scope.sessionId, true);
      if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
      let active = false;
      if (scope.runId) {
        const run = value.runs.find(item => item.id === scope.runId);
        if (!run) throw missing();
        if ((run.generation || 0) !== (scope.generation || 0) || scope.shared && run.author?.id !== scope.actor.id) throw new ServiceError(409, 'Agent tool scope is stale.');
        active = run.state === 'active' && (!scope.active || scope.active());
      }
      const entries = await this.prEntries();
      const follows = (value.prFollows || []).map(protectFollow);
      return operation({ entries, follows, active, save: () => this.prWrite(entries) });
    });
  }
  async prAccess(scope, operation) {
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw new ServiceError(403, 'Pull request runtime scope is required.');
    return this.lock(scope.sessionId, async () => {
      const value = await this.raw(scope.sessionId, true);
      const run = value.runs.find(item => item.id === scope.runId);
      if (!run) throw missing();
      if (scope.recovery) {
        if ((!['interrupted', 'stopped'].includes(run.state) && !(scope.recoverFollow && run.state === 'waiting' && run.followId) && !recoverableRun(value, run)) || scope.actor.id !== (run.author?.id || 'operator')) return operation({ entries: [], recoverable: false });
      } else if ((run.generation || 0) !== (scope.generation || 0)) throw new ServiceError(409, 'Agent tool scope is stale.');
      else if (scope.shared && run.author?.id !== scope.actor.id) throw new ServiceError(scope.allowWaiting ? 403 : 409, scope.allowWaiting ? 'Only the original pull request run author may request a reviewer.' : 'Agent tool scope is stale.');
      if (scope.automatic && (!run.followId || run.followId !== scope.followId || run.state !== 'waiting')) throw new ServiceError(409, 'Agent tool scope is stale.');
      if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
      const entries = await this.prEntries();
      const data = { entries, active: (run.state === 'active' || scope.allowWaiting && run.state === 'waiting') && (!scope.active || scope.allowWaiting && run.state === 'waiting' && run.followId || scope.active()), recoverable: !!scope.recovery, save: () => this.prWrite(entries) };
      return operation(data);
    });
  }
  async prFollowAccess(scope, operation) {
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw new ServiceError(403, 'Pull request runtime scope is required.');
    return this.lock(scope.sessionId, async () => {
      const value = await this.raw(scope.sessionId, true);
      const run = value.runs.find(item => item.id === scope.runId);
      if (!run) throw missing();
      if (scope.shared && run.author?.id !== scope.actor.id) throw new ServiceError(403, 'Only the original pull request run author may follow.');
      if ((run.generation || 0) !== (scope.generation || 0) || !['active', 'waiting'].includes(run.state) || run.state === 'active' && scope.active && !scope.active()) throw new ServiceError(409, 'Agent tool scope is stale.');
      if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
      const entries = await this.prEntries();
      const follows = value.prFollows || (value.prFollows = []);
      const data = { entries, follows, run, active: run.state === 'active' && (!scope.active || scope.active()), save: async () => {
        value.prFollows = follows.map(protectFollow);
        try { await this.commit(scope.sessionId, value); }
        catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
      } };
      return operation(data);
    });
  }
  async memoryRead() { throw new ServiceError(503, 'Memory requires PostgreSQL.'); }
  async memoryList() { throw new ServiceError(503, 'Memory requires PostgreSQL.'); }
  async memoryWrite() { throw new ServiceError(503, 'Memory requires PostgreSQL.'); }
  async artifactCreate(scope, entry) {
    if (!scope?.sessionId || !scope?.runId || !scope?.actor?.id) throw new ServiceError(403, 'Artifact runtime scope is required.');
    let result;
    await this.change(scope.sessionId, async (session, context) => {
      const run = session.runs.find(item => item.id === scope.runId);
      if (!run) throw new ServiceError(404, 'Session or run not found.');
      if ((run.generation || 0) !== (scope.generation || 0) || scope.shared && run.author?.id !== scope.actor.id) throw new ServiceError(409, 'Agent tool scope is stale.');
      if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
      const artifacts = session.artifacts || [];
      const prior = artifacts.find(item => item.runId === scope.runId && item.operation === entry.operation && item.requestId === entry.requestId);
      if (prior) {
        if (prior.actor?.id !== scope.actor.id || prior.titleHash !== entry.titleHash || prior.type !== entry.type || prior.contentHash !== entry.contentHash) throw new ServiceError(409, 'Request ID already belongs to a different artifact.');
        result = prior; return;
      }
      if (run.state !== 'active' || scope.active && !scope.active()) throw new ServiceError(409, 'Agent tool scope is stale.');
      if (!session.artifacts) session.artifacts = artifacts;
      result = await protectArtifact(entry, this.redactor);
      artifacts.push(result);
    });
    return result;
  }
  async artifactList(scope, { limit, offset }) {
    if (!scope?.sessionId) throw new ServiceError(403, 'Artifact runtime scope is required.');
    const value = await this.raw(scope.sessionId, true);
    const entries = value.artifacts || [];
    return entries.slice(offset, offset + limit);
  }
  async artifactRead(scope, id) {
    if (!scope?.sessionId) throw new ServiceError(403, 'Artifact runtime scope is required.');
    const value = await this.raw(scope.sessionId, true);
    return (value.artifacts || []).find(item => item.id === id);
  }
  async sdkFileRegister(scope, sdkSessionId, options) {
    sdkFileRegistration(scope, sdkSessionId, options);
    return prLock(`sdk-files:${resolve(this.directory)}`, () => this.change(scope.sessionId, async session => {
      if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
      const run = session.runs.find(item => item.id === scope.runId);
      sdkFileRun(run, scope);
      if (scope.shared && !scope.checkAdmission) throw new ServiceError(403, 'SDK file admission is required.');
      const entries = session.sdkFiles || (session.sdkFiles = []);
      const prior = entries.find(item => item.sdkSessionId === sdkSessionId);
      if (prior) {
        if (prior.runId !== scope.runId || prior.actor?.id !== scope.actor.id) throw new ServiceError(409, 'SDK session ID already belongs to another run or author.');
        return sdkFileEntry(prior);
      }
      const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
      for (const name of files) {
        if (name === `${scope.sessionId}.json`) continue;
        const other = await this.raw(name.slice(0, -5), true);
        if (other.sdkFiles?.some(item => item.sdkSessionId === sdkSessionId)) throw new ServiceError(409, 'SDK session ID already belongs to another run or author.');
      }
      const entry = { sessionId: scope.sessionId, runId: scope.runId, sdkSessionId, actor: sdkFileActor(scope.shared ? run.author : { id: 'operator', login: 'Standalone operator' }), createdAt: new Date().toISOString() };
      entries.push(entry);
      return sdkFileEntry(entry);
    }).then(value => value.sdkFiles.find(item => item.sdkSessionId === sdkSessionId)));
  }
  async sdkFileList(scope) {
    sdkFileScope(scope);
    if (typeof scope.checkAdmission === 'function') await scope.checkAdmission();
    if (scope.shared && !scope.actor?.id) throw new ServiceError(403, 'An admitted actor is required.');
    const value = await this.raw(scope.sessionId, true);
    return (value.sdkFiles || []).filter(item => !scope.runId || item.runId === scope.runId).map(sdkFileEntry);
  }
  path(id) {
    if (!validId(id)) throw idError();
    return join(this.directory, `${id}.json`);
  }
  async raw(id, internal = false) {
    const path = this.path(id);
    let value;
    try { value = JSON.parse(await this.io.readFile(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw missing(); throw new ServiceError(503, 'Storage unavailable.'); }
    const safe = await protectedValue(value, this.redactor);
    return internal ? safe : publicSession(safe);
  }
  async commit(id, value) {
    const path = this.path(id);
    try {
      await this.init();
      const { pullRequests, ...session } = value;
      const safe = await protectedValue(session, this.redactor);
      await (this.io.write || this.io.writeFile)(`${path}.tmp`, JSON.stringify(safe, null, 2), { encoding: 'utf8', flag: 'w' });
      await atomicRename(this.io, `${path}.tmp`, path);
    } catch (error) { if (error instanceof ServiceError) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
  }
  lock(id, operation) {
    const previous = this.locks.get(id) || Promise.resolve();
    const next = previous.catch(() => {}).then(operation);
    this.locks.set(id, next);
    next.finally(() => { if (this.locks.get(id) === next) this.locks.delete(id); }).catch(() => {});
    return next;
  }
  async create({ id, createdAt = new Date().toISOString(), actor }) {
    this.path(id);
    return this.lock(id, async () => {
      try { await this.raw(id); throw new ServiceError(409, 'Session already exists.'); } catch (error) { if (error.status !== 404) throw error; }
      const value = { id, createdAt, runs: [], ...(actor ? { creator: actor, participants: [actor], turnHolder: actor } : {}) };
      await this.commit(id, value);
      return structuredClone(value);
    });
  }
  async list(options = {}, actor, authorScope) {
    try {
      discoveryOptions(options, actor);
      await this.init();
      const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
      const values = await Promise.all(files.map(name => this.raw(name.slice(0, -5))));
      return discover(values, options, actor, authorScope);
    } catch (error) { if (error.status) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
  }
  async load(id) {
    return this.lock(id, async () => {
      const { pullRequests, ...value } = await this.raw(id, true);
      const previous = structuredClone(value);
      let changed = false;
      for (const run of value.runs) if (run.state === 'completed' && run.followId && ['waiting', 'blocked'].includes(value.prFollows?.find(item => item.id === run.followId)?.state)) {
        run.state = 'waiting'; changed = true;
      }
      for (const run of value.runs) if (['active', 'waiting'].includes(run.state) && !run.followId && !(run.state === 'waiting' && run.blocker === 'author_answer') && !recoverableRun(value, run)) {
        run.state = 'interrupted';
        run.reason = 'Service restarted while this run was active; it was not retried.';
        changed = true;
      }
      if (changed) { replayAdvance(previous, value); await this.commit(id, value); }
      return publicSession(value);
    });
  }
  async change(id, fn) {
    return this.lock(id, async () => {
      const { pullRequests, ...value } = await this.raw(id, true);
      const before = JSON.stringify(value);
      const previous = JSON.parse(before);
      await fn(value);
      for (const run of value.runs) if (run.followId) followTransition(run, previous.runs.find(item => item.id === run.id), value.prFollows?.find(item => item.id === run.followId), this.now ?? this.io.now);
      replayAdvance(previous, value);
      if (JSON.stringify(value) !== before) {
        if (value.updatedAt === previous.updatedAt && (JSON.stringify(value.runs) !== JSON.stringify(previous.runs) || JSON.stringify(value.turnHolder) !== JSON.stringify(previous.turnHolder) || JSON.stringify(value.notes) !== JSON.stringify(previous.notes))) value.updatedAt = new Date().toISOString();
        const safe = await protectedValue(value, this.redactor);
        for (const [index, artifact] of (previous.artifacts || []).entries()) if (JSON.stringify(artifact) !== JSON.stringify(safe.artifacts?.[index])) throw new ServiceError(409, 'Artifacts are immutable.');
        for (const [index, entry] of (previous.sdkFiles || []).entries()) if (JSON.stringify(entry) !== JSON.stringify(safe.sdkFiles?.[index])) throw new ServiceError(409, 'SDK file registry is immutable.');
        for (const [index, note] of (previous.notes || []).entries()) if (JSON.stringify(note) !== JSON.stringify(safe.notes?.[index])) throw new ServiceError(409, 'Session notes are append-only.');
        await this.commit(id, safe);
        return structuredClone(safe);
      }
      return structuredClone(value);
    });
  }
  async recover() {
    await this.init();
    const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
    for (const file of files) await this.load(file.slice(0, -5));
  }
  async queued() {
    await this.init();
    const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
    const values = await Promise.all(files.map(name => this.raw(name.slice(0, -5))));
    return values.filter(value => value.runs.some(run => run.state === 'queued')).map(value => value.id);
  }
  async recoverable() {
    await this.init();
    const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
    const values = await Promise.all(files.map(name => this.raw(name.slice(0, -5), true)));
    return values.filter(value => value.runs.some(run => recoverableRun(value, run))).map(value => value.id);
  }
}
