import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile, readFile } from 'node:fs/promises';
import { temporary } from './helpers.js';
import { Store } from '../src/store/index.js';

test('A-01 disk restart, interrupted writes and failed writes are atomic', async t => {
  const path = await temporary(t);
  const store = new Store(path);
  const session = await store.create({ id: 'sess-1' });
  await store.change(session.id, value => { value.runs.push({ id: 'run-1', state: 'active', events: [{ seq: 1, type: 'progress', text: 'one' }] }); });
  await writeFile(join(path, 'sessions', `${session.id}.json.tmp`), '{broken');
  const restored = new Store(path);
  assert.deepEqual((await restored.load(session.id)).runs[0].events, [{ seq: 1, type: 'progress', text: 'one' }]);
  assert.equal((await restored.load(session.id)).runs[0].state, 'interrupted');
  const before = await readFile(join(path, 'sessions', `${session.id}.json`), 'utf8');
  const bad = new Store(path, { write: async () => { throw new Error('disk full'); } });
  await assert.rejects(bad.change(session.id, value => { value.runs.push({ id: 'not-visible' }); }), /Storage unavailable/);
  assert.equal(await readFile(join(path, 'sessions', `${session.id}.json`), 'utf8'), before);
});

test('A-01 IDs are rejected and absent sessions are not found', async t => {
  const store = new Store(await temporary(t));
  await assert.rejects(store.load('../evil'), /Invalid session/);
  await assert.rejects(store.load('missing'), /not found/);
  await assert.rejects(store.create({ id: 'invalid space' }), /Invalid session/);
});

test('A-01 transient atomic replacement retries without weakening persistent failures', async t => {
  const path = await temporary(t);
  let attempts = 0;
  const store = new Store(path);
  const rename = store.io.rename;
  store.io.rename = async (...args) => {
    attempts++;
    if (attempts <= 2) throw Object.assign(new Error('temporary lock'), { code: attempts === 1 ? 'EPERM' : 'EBUSY' });
    return rename(...args);
  };
  const session = await store.create({ id: 'retry' });
  assert.equal(attempts, 3);
  assert.equal((await store.load(session.id)).id, 'retry');
  let failed = 0;
  store.io.rename = async () => { failed++; throw Object.assign(new Error('persistent lock'), { code: 'EPERM' }); };
  await assert.rejects(store.change(session.id, value => { value.runs.push({ id: 'uncommitted' }); }), /Storage unavailable/);
  assert.equal(failed, 5);
  assert.deepEqual((await store.load(session.id)).runs, []);
  store.io.rename = async () => { throw Object.assign(new Error('not transient'), { code: 'EIO' }); };
  await assert.rejects(store.change(session.id, value => { value.runs.push({ id: 'uncommitted' }); }), /Storage unavailable/);
  assert.deepEqual((await store.load(session.id)).runs, []);
});
