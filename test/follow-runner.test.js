import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { followLinked, followPreflightOptions, followRunOptions, followRunner, followTask } from '../scripts/ubuntu.js';
import { Sessions } from '../src/sessions/index.js';
import { Store } from '../src/store/index.js';
import { listen } from '../src/web/index.js';
import { createPRSimulator } from './pr-simulator.js';
import { temporary } from './helpers.js';

const id = 'c5-78dc4bdcc6094e38b08bc9308f4ac5b0';
const sha = 'a'.repeat(40);
const alice = { id: '51274745', login: 'dunalduck0' };
const bob = { id: '371530974', login: 'dunalduck2' };
const repo = account => account === 'alice' ? 'dunalduck0/archon-lite-arena-c5' : 'dunalduck2/archon-lite-arena-bob';
const flags = (account, extras = []) => [`--live-follow-${account}`, '--id', id, '--head', 'c5/follow', '--sha', sha, ...extras];

test('M-21/M-22 flags bind account and exact disposable head; single-account preflight preserves existing grants', () => {
  assert.deepEqual(followRunOptions(flags('bob')), { account: 'bob', id, head: 'c5/follow', sha, browserTimeout: 180000 });
  const session = randomUUID();
  assert.deepEqual(followRunOptions(['--live-follow-alice', '--id', id, '--session', session, '--restart']), { account: 'alice', id, session, browserTimeout: 180000, restart: true });
  assert.deepEqual(followPreflightOptions(['--id', id, '--account', 'bob', '--bob-head', 'c5/follow', '--bob-sha', sha]), { id, account: 'bob', bob: { head: 'c5/follow', sha } });
  assert.throws(() => followRunOptions(flags('bob', ['--stop'])), /existing --session/);
  assert.throws(() => followRunOptions(['--live-follow-alice', '--id', id, '--session', session, '--stop']), /Only Bob/);
  assert.throws(() => followRunOptions(flags('bob', ['--signin', '--signin'])), /Duplicate/);
  assert.throws(() => followRunOptions(flags('bob', ['--session', session])), /cannot combine/);
  assert.throws(() => followRunOptions(flags('bob', ['--sha', sha])), /Duplicate/);
  assert.throws(() => followPreflightOptions(['--id', id, '--account', 'bob', '--alice-head', 'c5/x', '--alice-sha', sha]), /conflicts/);
});

test('M-21/M-22 prompt opts in on the same SDK run and refuses ambiguous or foreign linked PRs', () => {
  const requestId = randomUUID();
  const task = followTask({ repository: repo('bob'), head: 'c5/follow', headSha: sha, requestId, nonce: 'c5-test' });
  assert.match(task, /pr_open exactly once/); assert.match(task, /immediately call pr_follow exactly once on that same run/);
  assert.ok(task.includes(`"${requestId}"`)); assert.ok(task.includes(`"${requestId}-follow"`));
  assert.throws(() => followLinked([], { head: 'c5/follow', sha }), /exactly one/);
  assert.throws(() => followLinked([{ pr: { number: 1 }, head: 'c5/follow', headSha: sha }, { pr: { number: 2 }, head: 'c5/follow', headSha: sha }], { head: 'c5/follow', sha }), /exactly one/);
  assert.throws(() => followTask({ repository: 'foreign/repo', head: 'c5/follow', headSha: sha, requestId, nonce: 'x' }), /repository/);
});

for (const account of ['bob', 'alice']) test(`T-21 ${account} SDK stand-in opens and follows through real protected HTTP and durable sessions`, async t => {
  const actor = account === 'bob' ? bob : alice;
  const other = account === 'bob' ? alice : bob;
  const directory = await temporary(t);
  const store = new Store(directory);
  store.prFollowClaim = async () => undefined;
  const github = createPRSimulator();
  const calls = [];
  const adapter = { select: () => ({ mode: 'sdk' }), start(task, emit, author, tools) {
    const call = { task, author }; calls.push(call);
    setImmediate(async () => {
      try {
        const input = JSON.parse(task.slice(task.indexOf('{'), task.indexOf('}') + 1));
        const opened = await tools.find(tool => tool.name === 'pr_open').handler(input);
        const followed = await tools.find(tool => tool.name === 'pr_follow').handler({ intentId: opened.id, requestId: `${input.requestId}-follow` });
        assert.equal(followed.state, 'waiting');
        call.opened = opened; call.followed = followed;
      } catch (error) { call.error = error; emit({ type: 'failure', text: error.message }); }
    });
    return { cancel() { call.cancelled = true; } };
  } };
  const identity = { admitted: async value => [alice.id, bob.id].includes(value), actor: async cookie => cookie?.includes(bob.id) ? bob : cookie?.includes(alice.id) ? alice : undefined, roster: async () => [alice, bob] };
  const sessions = new Sessions(store, adapter, { shared: true, githubPR: github, identity });
  await sessions.init();
  const server = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const request = async (path, method = 'GET', data) => {
    const result = await fetch(`${origin}${path}`, { method, headers: { Cookie: `c5_session=${actor.id}`, Origin: origin, ...(data ? { 'Content-Type': 'application/json' } : {}) }, ...(data ? { body: JSON.stringify(data) } : {}) });
    assert.equal(result.status, method === 'POST' && (path === '/api/sessions' || path.endsWith('/tasks')) ? 201 : 200);
    return result.json();
  };
  const input = followRunOptions(flags(account));
  let observed;
  const result = await followRunner({
    input, nonce: 'c5-test',
    open: async () => (await request('/api/sessions', 'POST', {})).id,
    submit: async (session, task) => { assert.equal((await request(`/api/sessions/${session}/claim`, 'POST', {})).turnHolder.id, actor.id); return request(`/api/sessions/${session}/tasks`, 'POST', { task, requestId: randomUUID() }); },
    list: async session => (await request(`/api/sessions/${session}/pull-requests`)).pullRequests,
    wait: async (session, intent) => {
      for (let index = 0; index < 100; index++) {
        const items = (await request(`/api/sessions/${session}/pull-requests`)).pullRequests;
        const match = intent ? items.find(item => item.id === intent && item.follow) : items.find(item => item.pr);
        if (match) return match;
        if (calls[0]?.error) throw calls[0].error;
        await new Promise(resolve => setTimeout(resolve, 5));
      }
      throw new Error('Local follow never linked.');
    },
    observe: async (session, linked, run) => {
      const data = await request(`/api/sessions/${session}`);
      assert.equal(data.runs[0].state, 'waiting');
      assert.equal(data.runs[0].id, run.id);
      assert.equal(linked.runId, run.id);
      assert.equal(linked.actor.id, actor.id);
      assert.notEqual(linked.actor.id, other.id);
      observed = (await store.raw(session, true)).prFollows[0];
      assert.equal(observed.runId, run.id);
      assert.equal(observed.actor.id, actor.id);
      assert.equal(observed.state, 'waiting');
      return 'HTTP/Store';
    }
  });
  assert.equal(result.account, account); assert.equal(result.follow, 'waiting'); assert.equal(result.observation, 'HTTP/Store');
  assert.equal(result.run, observed.runId); assert.equal(result.intent, observed.intentId);
  assert.equal(calls.length, 1); assert.equal(calls[0].cancelled, true);
  assert.equal(github.state.calls.filter(item => item.operation !== 'open').length, 0);
});
