import { randomUUID } from 'node:crypto';
import { createStore, ServiceError, validId } from '../store/index.js';
import { createAdapter } from '../agent/index.js';

export { ServiceError } from '../store/index.js';
export function createSessions({ backend, url, directory, agent } = {}) {
  return new Sessions(createStore({ backend, url, directory }), createAdapter(agent));
}

const failure = 'Agent execution failed. Please retry with a new task.';
const safe = value => value === 'Copilot SDK unavailable: runtime startup failed.' || value === 'Copilot SDK unavailable: usable credentials were not found.' || value === 'Copilot SDK unavailable: runtime startup timed out.' || value === 'Copilot SDK unavailable: package or runtime was not found.' ? value : failure;
const runFor = (session, id) => {
  const run = session.runs.find(item => item.id === id);
  if (!run) throw new ServiceError(404, 'Session or run not found.');
  return run;
};
export class Sessions {
  constructor(store, adapter) {
    this.store = store;
    this.adapter = adapter;
    this.active = new Map();
  }
  async init() { await this.store.recover(); }
  async health() { if (this.store.health) await this.store.health(); }
  async create() { return this.store.create({ id: randomUUID() }); }
  async list() { return this.store.list(); }
  async load(id) {
    if (!validId(id)) throw new ServiceError(400, 'Invalid session or run ID.');
    const value = await this.store.raw(id);
    return value;
  }
  async submit(id, task, requestId) {
    if (!validId(id)) throw new ServiceError(400, 'Invalid session or run ID.');
    if (typeof task !== 'string' || !task.trim() || task.length > 4000) throw new ServiceError(400, 'Task must contain 1–4000 characters.');
    if (requestId !== undefined && (typeof requestId !== 'string' || !validId(requestId))) throw new ServiceError(400, 'Invalid request ID.');
    // The preliminary duplicate read avoids reselecting an adapter; the transaction remains authoritative.
    if (requestId) {
      const current = await this.load(id);
      const existing = current.runs.find(run => run.requestId === requestId);
      if (existing) return existing;
    }
    const selection = await this.adapter.ready?.() || this.adapter.select();
    const run = { id: randomUUID(), requestId, task, state: 'active', mode: selection.mode, reason: selection.reason, events: [], createdAt: new Date().toISOString() };
    if (selection.unavailable) { run.state = 'failed'; run.reason = selection.reason; }
    let accepted = false;
    let duplicate;
    const value = await this.store.change(id, session => {
      if (requestId) {
        duplicate = session.runs.find(item => item.requestId === requestId);
        if (duplicate) return;
      }
      if (session.runs.some(item => item.state === 'active')) throw new ServiceError(409, 'A run is already active; stop it before submitting another task.');
      session.runs.push(run);
      accepted = true;
    });
    if (duplicate) return value.runs.find(item => item.id === duplicate.id);
    if (accepted && run.state === 'active') this.dispatch(id, run);
    return run;
  }
  dispatch(id, run) {
    const key = `${id}:${run.id}`;
    const placeholder = {};
    this.active.set(key, placeholder);
    const handle = this.adapter.start(run.task, event => {
      const update = () => this.store.change(id, session => {
        const current = runFor(session, run.id);
        if (current.state !== 'active') return;
        if (event.type === 'progress') {
          if (typeof event.text !== 'string' || !event.text.trim()) return;
          current.events.push({ seq: current.events.length + 1, type: 'progress', text: event.text });
        } else if (event.type === 'result') {
          if (typeof event.text !== 'string' || !event.text.trim()) return;
          current.state = 'completed';
          current.events.push({ seq: current.events.length + 1, type: 'result', text: event.text });
        } else if (event.type === 'failure') {
          current.state = 'failed';
          current.reason = safe(event.text);
        } else return;
      }).then(() => { if (event.type !== 'progress') this.active.delete(key); }).catch(() => { /* committed state remains visible; a later retry is never dispatched */ });
      const pending = (placeholder.pending || Promise.resolve()).catch(() => {}).then(update);
      placeholder.pending = pending;
      return pending;
    });
    placeholder.cancel = handle?.cancel;
    if (placeholder.cancelled) placeholder.cancel?.();
  }
  async stop(id, runId) {
    if (!validId(id) || !validId(runId)) throw new ServiceError(400, 'Invalid session or run ID.');
    const key = `${id}:${runId}`;
    const current = await this.load(id);
    const run = runFor(current, runId);
    if (run.state !== 'active') throw new ServiceError(409, 'Run is not active.');
    const value = await this.store.change(id, session => {
      const latest = runFor(session, runId);
      if (latest.state !== 'active') throw new ServiceError(409, 'Run is not active.');
      latest.state = 'stopped';
      latest.reason = 'Stopped by the operator.';
    });
    const handle = this.active.get(key);
    if (handle) { handle.cancelled = true; handle.cancel?.(); this.active.delete(key); }
    return runFor(value, runId);
  }
  async close() {
    for (const handle of this.active.values()) handle.cancel?.();
    this.active.clear();
    await this.adapter.close?.();
    await this.store.close?.();
  }
}
