import { test } from 'node:test';
import assert from 'node:assert/strict';
import { morningCommand, morningEvidence, morningId, morningOptions, morningProfile, morningTask, safeMorningLine } from '../scripts/morning.js';

const session = '11111111-1111-4111-8111-111111111111';
const sha = 'a'.repeat(40);

test('morning commands use the owned deployment and only explicitly chosen account/operations', () => {
  assert.equal(morningOptions(['signin', 'bob']).id, morningId);
  assert.deepEqual(morningCommand(morningOptions(['signin', 'bob'])), [process.execPath, ['test/ubuntu.js', '--morning-signin', '--account', 'bob', '--id', morningId]]);
  assert.deepEqual(morningCommand(morningOptions(['signin', 'alice', '--id', morningId])), [process.execPath, ['test/ubuntu.js', '--morning-signin', '--account', 'alice', '--id', morningId]]);
  assert.deepEqual(morningCommand(morningOptions(['preflight', 'bob'])), [process.execPath, ['test/ubuntu.js', '--follow-preflight', '--id', morningId, '--account', 'bob']]);
  assert.deepEqual(morningCommand(morningOptions(['bob', '--session', session, '--stop'])), [process.execPath, ['test/ubuntu.js', '--live-follow-bob', '--id', morningId, '--session', session, '--stop']]);
  assert.deepEqual(morningCommand(morningOptions(['alice', '--head', 'c5/new', '--sha', sha])), [process.execPath, ['test/ubuntu.js', '--live-follow-alice', '--id', morningId, '--head', 'c5/new', '--sha', sha]]);
  assert.ok(morningProfile().includes('c5-morning-'));
  assert.ok(morningEvidence().includes('evidence.log'));
  assert.equal(safeMorningLine('signin', 'DEVICE dunalduck2: authorize at https://github.com/login/device with ABCD-1234'), false);
  assert.equal(safeMorningLine('signin', 'SIGNIN_VERIFIED dunalduck2'), true);
  assert.equal(safeMorningLine('preflight', '{"accounts":[],"token":"unsafe"}'), false);
  assert.equal(safeMorningLine('preflight', '{"accounts":[],"ok":true}'), true);
  assert.throws(() => morningOptions(['signin']), /requires alice or bob/);
  assert.throws(() => morningOptions(['signin', 'bob', '--account', 'alice']), /Duplicate/);
  assert.throws(() => morningOptions(['request', '--head', 'c5/new']), /exact --sha/);
  assert.throws(() => morningOptions(['merge']), /--session/);
  assert.throws(() => morningOptions(['bob', '--head', 'main', '--sha', sha]), /Invalid disposable head/);
  assert.throws(() => morningOptions(['alice', '--session', session, '--head', 'c5/new', '--sha', sha]), /cannot combine/);
});

test('morning request and merge preserve original scope; operator review is separate and Alice-only', () => {
  assert.deepEqual(morningCommand(morningOptions(['request', '--head', 'c5/new', '--sha', sha, '--reviewer', 'github-actions[bot]', '--restart'])), [process.execPath, ['test/ubuntu.js', '--live-request', '--id', morningId, '--head', 'c5/new', '--sha', sha, '--reviewer', 'github-actions[bot]', '--restart']]);
  assert.deepEqual(morningCommand(morningOptions(['merge', '--session', session, '--number', '9'])), [process.execPath, ['test/ubuntu.js', '--live-merge', '--id', morningId, '--session', session, '--number', '9']]);
  assert.deepEqual(morningCommand(morningOptions(['review', '--number', '9', '--event', 'APPROVE', '--body', 'evidence'])), ['gh', ['workflow', 'run', 'review', '-R', 'dunalduck0/archon-lite-arena-c5', '-f', 'pr=9', '-f', 'event=APPROVE', '-f', 'body=evidence']]);
  assert.throws(() => morningOptions(['review', '--number', '0']), /positive/);
  assert.throws(() => morningOptions(['review', '--number', '9', '--event', 'MERGE']), /APPROVE/);
  const task = morningTask({ head: 'c5/new', sha }, 'nonce');
  assert.equal(task.open.headSha, sha);
  assert.equal(task.open.repository, 'dunalduck0/archon-lite-arena-c5');
  assert.equal(new Set([task.open.requestId, task.review.requestId, task.question.requestId]).size, 3);
  assert.match(task.task, /pr_review_request exactly once/);
  assert.match(task.task, /session_question exactly once/);
  assert.match(task.task, /Do not follow or merge before that answer/);
});
