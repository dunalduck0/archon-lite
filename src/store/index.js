import { mkdir, readdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PostgresStore } from './postgres/index.js';
import { ServiceError, validId, protect, publicSession } from './common.js';
import { discover, discoveryOptions } from './discovery.js';
import { protectArtifact } from '../artifacts/index.js';

export { ServiceError, validId } from './common.js';
const idError = () => new ServiceError(400, 'Invalid session or run ID.');
const missing = () => new ServiceError(404, 'Session or run not found.');
const protectedValue = async (value, redactor) => {
  const safe = await protect(value, redactor);
  if (Array.isArray(safe?.artifacts)) safe.artifacts = await Promise.all(safe.artifacts.map(item => protectArtifact(item, redactor)));
  return safe;
};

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
  memorySupported = false;
  artifactsSupported = true;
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
      const safe = await protectedValue(value, this.redactor);
      await (this.io.write || this.io.writeFile)(`${path}.tmp`, JSON.stringify(safe, null, 2), { encoding: 'utf8', flag: 'w' });
      await this.io.rename(`${path}.tmp`, path);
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
  async list(options = {}, actor) {
    try {
      discoveryOptions(options, actor);
      await this.init();
      const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
      const values = await Promise.all(files.map(name => this.raw(name.slice(0, -5))));
      return discover(values, options, actor);
    } catch (error) { if (error.status) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
  }
  async load(id) {
    return this.lock(id, async () => {
      const value = await this.raw(id, true);
      let changed = false;
      for (const run of value.runs) if (run.state === 'active') {
        run.state = 'interrupted';
        run.reason = 'Service restarted while this run was active; it was not retried.';
        changed = true;
      }
      if (changed) await this.commit(id, value);
      return publicSession(value);
    });
  }
  async change(id, fn) {
    return this.lock(id, async () => {
      const value = await this.raw(id, true);
      const before = JSON.stringify(value);
      const previous = JSON.parse(before);
      await fn(value);
      if (JSON.stringify(value) !== before) {
        if (value.updatedAt === previous.updatedAt && (JSON.stringify(value.runs) !== JSON.stringify(previous.runs) || JSON.stringify(value.turnHolder) !== JSON.stringify(previous.turnHolder) || JSON.stringify(value.notes) !== JSON.stringify(previous.notes))) value.updatedAt = new Date().toISOString();
        const safe = await protectedValue(value, this.redactor);
        for (const [index, artifact] of (previous.artifacts || []).entries()) if (JSON.stringify(artifact) !== JSON.stringify(safe.artifacts?.[index])) throw new ServiceError(409, 'Artifacts are immutable.');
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
}
