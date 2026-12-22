import assert from 'node:assert/strict';
import { test } from 'node:test';
import pg from 'pg';
import { migrate } from '../../dist/sessions/migrations.js';
import { Sessions, SessionsError } from '../../dist/sessions/sessions.js';
import { query, temporaryDatabase } from '../identity/helpers.mjs';
import { alice, bob, carol, count, failRunInsert, migrateSessions, migrationPassword, newRequest, runtimeConfig, startSessions } from './helpers.mjs';

const repository = 'octo-org/hello-world';

async function create(sessions, author, title, task = `first task for ${title}`, requestId = newRequest()) {
  return sessions.createSession(author, { requestId, title, repository, task });
}

const ids = rows => rows.map(row => row.title);

test('migrations run only as the migration role, are repeatable and leave the runtime role least privilege', async t => {
  const config = await temporaryDatabase(t);
  const runtime = new pg.Pool(runtimeConfig(config));
  try {
    await assert.rejects(migrate(runtime), /separate migration role/);
  } finally {
    await runtime.end();
  }
  const unmigrated = Sessions.fromConfig(runtimeConfig(config));
  await assert.rejects(unmigrated.list({ sort: 'activity', order: 'desc' }));
  await unmigrated.close();

  await migrateSessions(config);
  await migrateSessions(config);
  assert.deepEqual((await query(config, 'SELECT version FROM sessions_migrations ORDER BY version')).rows, [{ version: 1 }]);
  const owners = await query(config, "SELECT DISTINCT tableowner FROM pg_tables WHERE tablename LIKE 'sessions\\_%'");
  assert.deepEqual(owners.rows, [{ tableowner: 'archon_migrate' }]);

  const sessions = Sessions.fromConfig(runtimeConfig(config));
  const { sessionId } = await create(sessions, alice, 'Privileges').finally(() => sessions.close());
  const client = new pg.Client(runtimeConfig(config));
  await client.connect();
  try {
    await denied(client);
  } finally {
    await client.end(); // before the test database is dropped
  }
  assert.equal(await count(config, 'sessions_sessions', 'id = $1', [sessionId]), 1);
});

async function denied(client) {
  for (const sql of [
    'CREATE TABLE sessions_probe (id int)',
    'ALTER TABLE sessions_runs ADD COLUMN probe int',
    "UPDATE sessions_messages SET body = 'rewritten'",
    'DELETE FROM sessions_messages',
    'DELETE FROM sessions_runs',
    "UPDATE sessions_runs SET state = 'finished'",
    'UPDATE sessions_runs SET author_id = 1',
    'UPDATE sessions_sessions SET creator_id = 1',
    'UPDATE sessions_sessions SET turn_holder_id = 1',
    'DELETE FROM sessions_sessions',
    'INSERT INTO sessions_migrations (version) VALUES (99)'
  ]) {
    await assert.rejects(client.query(sql), error => error.code === '42501', sql);
  }
}

test('a task commits its message and queued run together, bound to its author and repository', async t => {
  const { config, sessions } = await startSessions(t);
  const created = await create(sessions, alice, 'Add logging', 'Please add structured logging');
  assert.equal(created.replayed, false);
  assert.match(created.sessionId, /^[0-9a-f-]{36}$/);
  assert.match(created.runId, /^[0-9a-f-]{36}$/);

  const detail = await sessions.session(created.sessionId);
  assert.equal(detail.title, 'Add logging');
  assert.equal(detail.repository, repository);
  assert.deepEqual(detail.creator, alice);
  assert.deepEqual(detail.turnHolder, alice);
  assert.deepEqual(detail.participants, [alice]);
  assert.equal(detail.state, 'queued');
  assert.equal(detail.messages.length, 1);
  const [message] = detail.messages;
  assert.deepEqual(message.author, alice);
  assert.equal(message.body, 'Please add structured logging');
  assert.deepEqual(message.run, { id: created.runId, state: 'queued', queuePosition: 1 });

  const run = (await query(config, `SELECT r.author_id::int, r.repository, r.state, r.session_id, m.body
    FROM sessions_runs r JOIN sessions_messages m ON m.id = r.message_id AND m.session_id = r.session_id WHERE r.id = $1`, [created.runId])).rows[0];
  assert.deepEqual(run, { author_id: alice.githubId, repository, state: 'queued', session_id: created.sessionId, body: 'Please add structured logging' });

  const second = await sessions.submitTask(alice, created.sessionId, { requestId: newRequest(), task: 'Then add tests' });
  const third = await sessions.submitTask(alice, created.sessionId, { requestId: newRequest(), task: 'Then document it' });
  const after = await sessions.session(created.sessionId);
  assert.deepEqual(after.messages.map(item => [item.body, item.run.id, item.run.queuePosition]), [
    ['Please add structured logging', created.runId, 1],
    ['Then add tests', second.runId, 2],
    ['Then document it', third.runId, 3]
  ]);
  assert.equal(await count(config, 'sessions_runs'), 3);
  assert.equal(await count(config, 'sessions_messages'), 3);
});

test('submissions get one order that history and the queue share', async t => {
  const { config, sessions } = await startSessions(t);
  const { sessionId } = await create(sessions, alice, 'Ordered');
  // Concurrent submissions are ordered where Sessions accepts them, under the session lock.
  const tasks = Array.from({ length: 8 }, (_, index) => `task ${index}`);
  await Promise.all(tasks.map(task => sessions.submitTask(alice, sessionId, { requestId: newRequest(), task })));
  // Sequential submissions keep the order in which they were submitted.
  for (const task of ['then a', 'then b', 'then c']) await sessions.submitTask(alice, sessionId, { requestId: newRequest(), task });
  const rows = (await query(config, `SELECT m.id::int AS message, r.position::int AS position FROM sessions_messages m
    JOIN sessions_runs r ON r.message_id = m.id WHERE m.session_id = $1 ORDER BY m.id`, [sessionId])).rows;
  assert.equal(rows.length, 12);
  for (let index = 1; index < rows.length; index += 1) assert.ok(rows[index].position > rows[index - 1].position);
  const detail = await sessions.session(sessionId);
  assert.deepEqual(detail.messages.map(item => item.run.queuePosition), Array.from({ length: 12 }, (_, index) => index + 1));
  assert.deepEqual(detail.messages.slice(-3).map(item => item.body), ['then a', 'then b', 'then c']);
  assert.deepEqual(new Set(detail.messages.slice(1, 9).map(item => item.body)), new Set(tasks));
});

test('an identical retry returns the original run and changed content under the same request is rejected', async t => {
  const { config, sessions } = await startSessions(t);
  const createRequest = newRequest();
  const first = await create(sessions, alice, 'Retry', 'same task', createRequest);
  const again = await create(sessions, alice, 'Retry', 'same task', createRequest);
  assert.deepEqual(again, { ...first, replayed: true });
  await assert.rejects(create(sessions, alice, 'Retry', 'changed task', createRequest), { code: 'conflict' });
  await assert.rejects(create(sessions, alice, 'Retry renamed', 'same task', createRequest), { code: 'conflict' });
  await assert.rejects(sessions.submitTask(alice, first.sessionId, { requestId: createRequest, task: 'same task' }), { code: 'conflict' });

  const taskRequest = newRequest();
  const task = await sessions.submitTask(alice, first.sessionId, { requestId: taskRequest, task: 'follow-up' });
  const retried = await Promise.all([1, 2, 3].map(() => sessions.submitTask(alice, first.sessionId, { requestId: taskRequest, task: 'follow-up' })));
  for (const result of retried) assert.deepEqual(result, { ...task, replayed: true });
  await assert.rejects(sessions.submitTask(alice, first.sessionId, { requestId: taskRequest, task: 'follow-up changed' }), { code: 'conflict' });
  const other = await create(sessions, alice, 'Other');
  await assert.rejects(sessions.submitTask(alice, other.sessionId, { requestId: taskRequest, task: 'follow-up' }), { code: 'conflict' });

  // Concurrent duplicates of a new request create exactly one session and run.
  const racing = newRequest();
  const raced = await Promise.all([1, 2, 3, 4].map(() => create(sessions, bob, 'Raced', 'one task', racing)));
  assert.equal(new Set(raced.map(result => result.runId)).size, 1);
  assert.equal(raced.filter(result => !result.replayed).length, 1);

  // A request ID is scoped to its author: Bob reusing Alice's ID is a different request.
  const bobs = await create(sessions, bob, 'Retry', 'same task', createRequest);
  assert.notEqual(bobs.runId, first.runId);

  assert.equal(await count(config, 'sessions_sessions'), 4);
  assert.equal(await count(config, 'sessions_runs'), 5);
  assert.equal(await count(config, 'sessions_messages'), 5);
});

test('a failed submission commits neither the message nor the run (#96)', async t => {
  const { config, sessions } = await startSessions(t);
  const { sessionId } = await create(sessions, alice, 'Atomic');
  const before = (await query(config, 'SELECT last_activity_at FROM sessions_sessions WHERE id = $1', [sessionId])).rows[0];

  const failing = newRequest();
  await failRunInsert(config, failing);
  await assert.rejects(sessions.submitTask(alice, sessionId, { requestId: failing, task: 'must not be stored' }), error => !(error instanceof SessionsError));
  assert.equal(await count(config, 'sessions_messages', 'body = $1', ['must not be stored']), 0);
  assert.equal(await count(config, 'sessions_runs', 'request_id = $1', [failing]), 0);
  assert.deepEqual((await query(config, 'SELECT last_activity_at FROM sessions_sessions WHERE id = $1', [sessionId])).rows[0], before);
  assert.equal((await sessions.session(sessionId)).messages.length, 1);

  await assert.rejects(create(sessions, alice, 'Never created', 'must not be stored either', failing));
  assert.equal(await count(config, 'sessions_sessions', 'title = $1', ['Never created']), 0);
  assert.equal(await count(config, 'sessions_messages', 'body = $1', ['must not be stored either']), 0);
  assert.equal(await count(config, 'sessions_runs'), 1);

  // The next submission still succeeds and pairs its own message with its run.
  const ok = await sessions.submitTask(alice, sessionId, { requestId: newRequest(), task: 'stored' });
  assert.equal(await count(config, 'sessions_runs r JOIN sessions_messages m ON m.id = r.message_id', 'r.id = $1 AND m.body = $2', [ok.runId, 'stored']), 1);
});

test('a submission that waited for the session records when it ran, not when it began', async t => {
  const { config, sessions } = await startSessions(t);
  const { sessionId } = await create(sessions, alice, 'Contended');
  const holder = new pg.Client(config);
  await holder.connect();
  try {
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM sessions_sessions WHERE id = $1 FOR UPDATE', [sessionId]);
    const waiting = sessions.submitTask(alice, sessionId, { requestId: newRequest(), task: 'waited' });
    while (Number((await holder.query('SELECT count(*) FROM pg_locks WHERE NOT granted')).rows[0].count) === 0) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    await new Promise(resolve => setTimeout(resolve, 50));
    const held = (await holder.query('UPDATE sessions_sessions SET last_activity_at = clock_timestamp() WHERE id = $1 RETURNING last_activity_at', [sessionId])).rows[0];
    await holder.query('COMMIT');
    await waiting;
    assert.ok((await sessions.session(sessionId)).lastActivityAt.getTime() >= held.last_activity_at.getTime());
  } finally {
    await holder.end();
  }
});

test('the creator is shown by the login of their latest task', async t => {
  const { sessions } = await startSessions(t);
  const { sessionId } = await create(sessions, alice, 'Renamed');
  const renamed = { githubId: alice.githubId, login: 'alice-renamed' };
  await sessions.submitTask(renamed, sessionId, { requestId: newRequest(), task: 'after the rename' });
  const detail = await sessions.session(sessionId);
  assert.deepEqual(detail.creator, renamed);
  assert.deepEqual(detail.participants, [renamed]);
  assert.deepEqual(detail.turnHolder, renamed);
  assert.deepEqual((await sessions.list({ sort: 'activity', order: 'desc' }))[0].creator, renamed);
});

test('only the turn holder submits; every admitted member can read the session', async t => {
  const { config, sessions } = await startSessions(t);
  const { sessionId } = await create(sessions, alice, 'Alice work');
  await assert.rejects(sessions.submitTask(bob, sessionId, { requestId: newRequest(), task: 'Bob tries' }), { code: 'not-turn-holder' });
  assert.equal(await count(config, 'sessions_messages', 'author_id = $1', [bob.githubId]), 0);
  const read = await sessions.session(sessionId);
  assert.equal(read.messages.length, 1);

  // A turn handoff (R9) is simulated directly; the holder then submits and the previous holder cannot.
  await query(config, 'UPDATE sessions_sessions SET turn_holder_id = $1 WHERE id = $2', [bob.githubId, sessionId]);
  const bobs = await sessions.submitTask(bob, sessionId, { requestId: newRequest(), task: 'Bob holds the turn' });
  await assert.rejects(sessions.submitTask(alice, sessionId, { requestId: newRequest(), task: 'Alice no longer holds it' }), { code: 'not-turn-holder' });
  const detail = await sessions.session(sessionId);
  assert.deepEqual(detail.turnHolder, bob);
  assert.deepEqual(detail.participants, [alice, bob]);
  assert.deepEqual(detail.messages.at(-1).author, bob);
  assert.equal((await query(config, 'SELECT author_id::int FROM sessions_runs WHERE id = $1', [bobs.runId])).rows[0].author_id, bob.githubId);

  await assert.rejects(sessions.submitTask(alice, '00000000-0000-4000-8000-000000000000', { requestId: newRequest(), task: 'x' }), { code: 'not-found' });
  await assert.rejects(sessions.submitTask(alice, 'not-a-session', { requestId: newRequest(), task: 'x' }), { code: 'not-found' });
  assert.equal(await sessions.session('not-a-session'), null);
  assert.equal(await sessions.session('00000000-0000-4000-8000-000000000000'), null);
});

test('lists sort by activity, creation or title and filters by creator and participant', async t => {
  const { config, sessions } = await startSessions(t);
  const a1 = await create(sessions, alice, 'beta: Alice first');
  const a2 = await create(sessions, alice, 'Alpha: Alice second');
  const b1 = await create(sessions, bob, 'gamma: Bob only');
  await create(sessions, carol, 'Delta: Carol only');
  await query(config, 'UPDATE sessions_sessions SET turn_holder_id = $1 WHERE id = $2', [bob.githubId, a1.sessionId]);
  await sessions.submitTask(bob, a1.sessionId, { requestId: newRequest(), task: 'Bob joins' });

  const list = query => sessions.list({ sort: 'activity', order: 'desc', ...query });
  assert.deepEqual(ids(await list()), ['beta: Alice first', 'Delta: Carol only', 'gamma: Bob only', 'Alpha: Alice second']);
  assert.deepEqual(ids(await list({ order: 'asc' })), ['Alpha: Alice second', 'gamma: Bob only', 'Delta: Carol only', 'beta: Alice first']);
  assert.deepEqual(ids(await list({ sort: 'created', order: 'asc' })), ['beta: Alice first', 'Alpha: Alice second', 'gamma: Bob only', 'Delta: Carol only']);
  assert.deepEqual(ids(await list({ sort: 'created', order: 'desc' })), ['Delta: Carol only', 'gamma: Bob only', 'Alpha: Alice second', 'beta: Alice first']);
  assert.deepEqual(ids(await list({ sort: 'title', order: 'asc' })), ['Alpha: Alice second', 'beta: Alice first', 'Delta: Carol only', 'gamma: Bob only']);
  assert.deepEqual(ids(await list({ sort: 'title', order: 'desc' })), ['gamma: Bob only', 'Delta: Carol only', 'beta: Alice first', 'Alpha: Alice second']);

  assert.deepEqual(ids(await list({ creator: alice.githubId })), ['beta: Alice first', 'Alpha: Alice second']);
  assert.deepEqual(ids(await list({ participant: bob.githubId })), ['beta: Alice first', 'gamma: Bob only']);
  assert.deepEqual(ids(await list({ participant: alice.githubId })), ['beta: Alice first', 'Alpha: Alice second']);
  assert.deepEqual(ids(await list({ creator: alice.githubId, participant: bob.githubId })), ['beta: Alice first']);
  assert.deepEqual(ids(await list({ creator: bob.githubId, participant: alice.githubId })), []);
  assert.deepEqual(ids(await list({ creator: 4242 })), []);
  assert.deepEqual(ids(await list({ participant: carol.githubId, sort: 'title', order: 'asc' })), ['Delta: Carol only']);

  const [top] = await list();
  assert.equal(top.id, a1.sessionId);
  assert.deepEqual(top.creator, alice);
  assert.deepEqual(top.participants, [alice, bob]);
  assert.equal(top.state, 'queued');
  assert.equal(top.repository, repository);
  assert.ok(top.lastActivityAt instanceof Date && top.createdAt instanceof Date && top.lastActivityAt > top.createdAt);

  // New work moves an older session to the top by last activity.
  await sessions.submitTask(bob, b1.sessionId, { requestId: newRequest(), task: 'more' });
  assert.equal((await list())[0].id, b1.sessionId);
  assert.equal((await list())[1].id, a1.sessionId);
  assert.notEqual(a2.sessionId, b1.sessionId);

  assert.deepEqual((await sessions.people()).map(person => person.login), ['alice', 'bob', 'carol']);
  await assert.rejects(sessions.list({ sort: 'title; DROP TABLE sessions_runs', order: 'asc' }), { code: 'invalid' });
  await assert.rejects(sessions.list({ sort: 'title', order: 'sideways' }), { code: 'invalid' });
  await assert.rejects(sessions.list({ sort: 'title', order: 'asc', creator: -1 }), { code: 'invalid' });
});

test('content is redacted once on entry and withheld when it cannot be redacted', async t => {
  const { config, sessions } = await startSessions(t);
  const secret = 'PGPASSWORD=hunter2-very-secret-value';
  const { sessionId } = await create(sessions, alice, 'Title with session_token=abc123def456ghi789', `Connect with ${secret} please`);
  const stored = (await query(config, 'SELECT body FROM sessions_messages WHERE session_id = $1', [sessionId])).rows[0].body;
  assert.doesNotMatch(stored, /hunter2-very-secret-value/);
  assert.match(stored, /^Connect with PGPASSWORD=.+ please$/);
  const title = (await query(config, 'SELECT title FROM sessions_sessions WHERE id = $1', [sessionId])).rows[0].title;
  assert.doesNotMatch(title, /abc123def456ghi789/);
  assert.doesNotMatch(JSON.stringify(await sessions.session(sessionId)), /hunter2-very-secret-value|abc123def456ghi789/);

  // Retrying the same request reaches the same run even though the stored content is the redacted form.
  const requestId = newRequest();
  const first = await sessions.submitTask(alice, sessionId, { requestId, task: `again ${secret}` });
  assert.deepEqual(await sessions.submitTask(alice, sessionId, { requestId, task: `again ${secret}` }), { ...first, replayed: true });

  const oversized = 'x'.repeat(16_385);
  await assert.rejects(sessions.submitTask(alice, sessionId, { requestId: newRequest(), task: oversized }), { code: 'withheld' });
  await assert.rejects(create(sessions, alice, 'Too long', oversized), { code: 'withheld' });
  assert.equal(await count(config, 'sessions_messages', 'length(body) > 16000'), 0);
  assert.equal(await count(config, 'sessions_sessions', 'title = $1', ['Too long']), 0);
});

test('a secret Sessions is configured with is masked even in plain prose', async t => {
  const { config, sessions } = await startSessions(t);
  const secret = runtimeConfig(config).password;
  assert.ok(typeof secret === 'string' && secret.length >= 4);
  const { sessionId } = await create(sessions, alice, `Rotate ${secret} soon`, `The passphrase is ${secret} today`);
  await sessions.submitTask(alice, sessionId, { requestId: newRequest(), task: `Again: ${secret}.` });
  const bodies = (await query(config, 'SELECT body FROM sessions_messages WHERE session_id = $1 ORDER BY id', [sessionId])).rows.map(row => row.body);
  const title = (await query(config, 'SELECT title FROM sessions_sessions WHERE id = $1', [sessionId])).rows[0].title;
  for (const text of [...bodies, title, JSON.stringify(await sessions.session(sessionId))]) assert.ok(!text.includes(secret));
  assert.match(bodies[0], /^The passphrase is .+ today$/);
  assert.match(title, /^Rotate .+ soon$/);

  // A configured password too short to match exactly is refused rather than left unmasked.
  for (const short of ['a', '404']) {
    assert.throws(() => Sessions.fromConfig({ ...runtimeConfig(config), password: short }), /at least 4 characters/);
  }
  const unconfigured = Sessions.fromConfig({ ...runtimeConfig(config), password: undefined });
  await unconfigured.close();
});

test('invalid input is rejected before anything is stored', async t => {
  const { config, sessions } = await startSessions(t);
  const valid = { requestId: newRequest(), title: 'Valid', repository, task: 'task' };
  const cases = [
    [{ ...valid, requestId: 'not-a-uuid' }],
    [{ ...valid, title: '   ' }],
    [{ ...valid, title: 'x'.repeat(201) }],
    [{ ...valid, title: 'line\nbreak' }],
    [{ ...valid, repository: 'no-slash' }],
    [{ ...valid, repository: 'owner/repo/extra' }],
    [{ ...valid, repository: '-owner/repo' }],
    [{ ...valid, repository: 'owner/..' }],
    [{ ...valid, task: ' \n ' }],
    [{ ...valid, task: 'before\u0000after' }],
    [{ ...valid, task: 42 }]
  ];
  for (const [input] of cases) await assert.rejects(sessions.createSession(alice, input), { code: 'invalid' }, JSON.stringify(input));
  await assert.rejects(sessions.createSession({ githubId: 0, login: 'zero' }, valid), { code: 'invalid' });
  await assert.rejects(sessions.createSession({ githubId: 5, login: 'bad login!' }, valid), { code: 'invalid' });
  assert.equal(await count(config, 'sessions_sessions'), 0);
  assert.equal(await count(config, 'sessions_messages'), 0);

  const ok = await sessions.createSession({ githubId: 5, login: null }, { ...valid, repository: '  Octo-Org/hello.world_1  ' });
  await assert.rejects(sessions.submitTask({ githubId: 5, login: null }, ok.sessionId, { requestId: newRequest(), task: 'nul\u0000' }), { code: 'invalid' });
  assert.equal(await count(config, 'sessions_messages'), 1);
  const detail = await sessions.session(ok.sessionId);
  assert.equal(detail.repository, 'Octo-Org/hello.world_1');
  assert.deepEqual(detail.creator, { githubId: 5, login: null });
});
