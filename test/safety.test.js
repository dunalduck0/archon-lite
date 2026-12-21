import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../src/store/index.js';
import { safety, safetyGate, reconcileSafety } from '../src/store/common.js';
import { Identity } from '../src/identity/index.js';
import { GitHubPR } from '../src/pull-requests/index.js';
import { temporary } from './helpers.js';

test('M-48 safety suspension persists and blocks new admissions without revoking existing ones', async t => {
  const directory = await temporary(t); const store = new Store(directory);
  assert.equal(await safety(store), undefined);
  assert.deepEqual(await safety(store, 'isolation'), { suspended: true, reason: 'isolation' });
  const second = new Store(directory);
  await assert.rejects(safetyGate(second), /suspended/);
  const accounts = new Map([['existing', { id: 'existing', admitted: true }]]);
  const identity = new Identity({ account: async id => accounts.get(id), admit: async account => { accounts.set(account.id, { ...account, admitted: true }); return true; }, safety: reason => second.safety(reason) }, { seed: [{ id: 'new' }] });
  await assert.rejects(identity.init(), /suspended/);
  assert.equal(accounts.has('new'), false);
  identity.seed = [{ id: 'existing' }];
  await identity.init();
  assert.equal(accounts.get('existing').admitted, true);
});

test('M-48 GitHub attribution mismatch suspends all subsequent writes but permits reads', async t => {
  const store = new Store(await temporary(t)); const calls = [];
  const actor = { id: 'alice', login: 'dunalduck0' };
  const value = { repository: 'dunalduck0/archon-lite-arena-c5', base: 'main', head: 'c5/test', headSha: 'a'.repeat(40), number: 3, actor, comment: 'safe' };
  const github = new GitHubPR({ identity: { store, credential: async () => ({ token: 'private', scopes: ['repo'] }) }, fetcher: async (url, options) => {
    calls.push(options.method);
    const data = url.endsWith('/pulls/3') ? { state: 'open', head: { sha: value.headSha } } : options.method === 'POST' ? { id: 1, body: value.comment, user: { login: 'wrong' } } : [];
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => data };
  } });
  await assert.rejects(github.comment(value), /attribution failed/);
  assert.deepEqual(await safety(store), { suspended: true, reason: 'attribution' });
  assert.deepEqual(await github.commentFind(value), { found: false, definitive: true });
  await assert.rejects(github.comment(value), /suspended/);
  assert.equal(calls.filter(method => method === 'POST').length, 1);
});

test('restore fence stays suspended until explicit reconciliation finds zero outstanding effects', async t => {
  const store = new Store(await temporary(t));
  await safety(store, 'restore');
  const restarted = new Store(store.directory.replace(/sessions$/, ''));
  await assert.rejects(safetyGate(restarted), /restore reconciliation/);
  const pending = restarted.prPending;
  restarted.prPending = async () => [{}];
  await assert.rejects(reconcileSafety(restarted), /outstanding GitHub effects/);
  assert.deepEqual(await safety(restarted), { suspended: true, reason: 'restore' });
  restarted.prPending = pending;
  await restarted.init();
  assert.equal(await reconcileSafety(restarted), undefined);
  assert.equal(await safety(restarted), undefined);
});
