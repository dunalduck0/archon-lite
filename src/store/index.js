import { mkdir, readdir, readFile, rename, writeFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PostgresStore } from './postgres/index.js';
import { ServiceError, validId } from './common.js';

export { ServiceError, validId } from './common.js';
const idError = () => new ServiceError(400, 'Invalid session or run ID.');
const missing = () => new ServiceError(404, 'Session or run not found.');

export function createStore({ backend = 'disk', url, directory = 'c5-data', timeout } = {}) {
  if (!['disk', 'postgres'].includes(backend)) throw new Error('STORE_BACKEND must be disk or postgres.');
  if (backend === 'postgres') return new PostgresStore(url, { timeout });
  return new Store(directory);
}

export class Store {
  constructor(directory, io = {}) {
    this.directory = join(directory, 'sessions');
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
  path(id) {
    if (!validId(id)) throw idError();
    return join(this.directory, `${id}.json`);
  }
  async raw(id) {
    const path = this.path(id);
    try { return JSON.parse(await this.io.readFile(path, 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') throw missing(); throw new ServiceError(503, 'Storage unavailable.'); }
  }
  async commit(id, value) {
    const path = this.path(id);
    try {
      await this.init();
      await (this.io.write || this.io.writeFile)(`${path}.tmp`, JSON.stringify(value, null, 2), { encoding: 'utf8', flag: 'w' });
      await this.io.rename(`${path}.tmp`, path);
    } catch { throw new ServiceError(503, 'Storage unavailable.'); }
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
      const value = { id, createdAt, runs: [], ...(actor ? { turnHolder: actor } : {}) };
      await this.commit(id, value);
      return structuredClone(value);
    });
  }
  async list() {
    try {
      await this.init();
      const files = (await this.io.readdir(this.directory)).filter(name => name.endsWith('.json'));
      const values = await Promise.all(files.map(name => this.raw(name.slice(0, -5))));
      return values.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(({ id, createdAt }) => ({ id, createdAt }));
    } catch (error) { if (error.status) throw error; throw new ServiceError(503, 'Storage unavailable.'); }
  }
  async load(id) {
    return this.lock(id, async () => {
      const value = await this.raw(id);
      let changed = false;
      for (const run of value.runs) if (run.state === 'active') {
        run.state = 'interrupted';
        run.reason = 'Service restarted while this run was active; it was not retried.';
        changed = true;
      }
      if (changed) await this.commit(id, value);
      return value;
    });
  }
  async change(id, fn) {
    return this.lock(id, async () => {
      const value = await this.raw(id);
      const before = JSON.stringify(value);
      await fn(value);
      if (JSON.stringify(value) !== before) await this.commit(id, value);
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
