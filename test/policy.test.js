import assert from 'node:assert/strict';
import test from 'node:test';
import * as content from '../src/sessions/content.js';
import { runCheck } from '../src/sessions/container.js';
import { readFileSync } from 'node:fs';
import { sessions, utc, marks } from '../src/web/home.js';
import { view } from '../src/web/render.js';
import * as store from '../src/store/index.js';

test('overlaps are covered in full and matching redactions do not authorize retry', () => {
  const { check, fingerprint } = content.contentPolicy({
    C2_FINGERPRINT_KEY: 'c'.repeat(64), C2_LITERALS: '["peach","achpit","anana"]'
  });
  assert.equal(check('before peachpit ananana after'), 'before [redacted] [redacted] after');
  const intent = value => ({ author: 'live', text: check(value), fingerprint: fingerprint(value) });
  const prior = intent('token=melon');
  assert.equal(prior.text, intent('token=plum').text);
  assert.equal(store.retry(prior, intent('token=melon')).text, prior.text);
  assert.throws(() => store.retry(prior, intent('token=plum')), /Conflict/);
});

test('acceptance lookup never turns unavailable or changed author into absence', () => {
  const row = { author: 'live', sessionId: 's', requestId: 'r', text: 'private' };
  assert.deepEqual(store.acceptance(row, 'live'), { sessionId: 's', requestId: 'r' });
  assert.equal(store.acceptance(null, 'live'), null);
  assert.throws(() => store.acceptance(undefined, 'live'), /Unavailable/);
  assert.throws(() => store.acceptance(row, 'other'), /Not author/);
  const prior = { ...row, requested_session: null, fingerprint: 'original' };
  const intent = { author: 'live', sessionId: null, fingerprint: 'original' };
  assert.deepEqual(store.retry(prior, intent), row);
  for (const change of [{ author: 'other' }, { sessionId: 's' }, { fingerprint: 'changed' }]) {
    assert.throws(() => store.retry(prior, { ...intent, ...change }), /Conflict/);
  }
});

test('controls require the same author and attempt; only finished pairs enter context', () => {
  const row = { author: 'live', version: 3, text: 'question', reply: 'answer', questions: [] };
  assert.doesNotThrow(() => store.authorizeControl(row, 'live', 3));
  assert.throws(() => store.authorizeControl(row, 'other', 3), /Not author/);
  assert.throws(() => store.authorizeControl(row, 'live', 1), /Conflict/);
  const states = ['queued', 'running', 'waiting', 'stopped', 'blocked', 'failed', 'finished'];
  assert.deepEqual(store.successes(states.map(status => ({ ...row, status }))),
    [{ text: 'question', reply: 'answer' }]);
});

test('protected artifact keeps sidebar navigation outside inert content', () => {
  const page = view('report.html', '/sessions/s-1/files/report.html',
    { text: '<script>bad()</script>', extension: 'html' }, '101');
  assert.match(page, /<aside>[\s\S]*href="\/"[\s\S]*href="\/#s-1"[\s\S]*<\/aside>[\s\S]*<main>/);
  assert.match(page, /<script src="\/theme.js"><\/script>[\s\S]*<link rel="stylesheet"/);
  assert.match(page, /<iframe [^>]*sandbox="allow-popups allow-popups-to-escape-sandbox"/);
  assert.doesNotMatch(page, /bad\(\)<\/script>/);
});

test('Sessions orders use instants; Me combines creator and submitter, never holder', () => {
  const rows = [
    { title: 'Beta', creator: '1', holder: '2', participants: ['1'],
      created: '2026-01-01T02:00Z', activity: '2026-01-01T11:00+03:00' },
    { title: 'Alpha', creator: '2', holder: '1', participants: ['2', '1'],
      created: '2026-01-01T00:00Z', activity: '2026-01-01T10:00Z' },
    { title: 'Gamma', creator: '1', holder: '1', participants: ['1', '2'],
      created: '2026-01-01T01:00Z', activity: '2026-01-01T09:00Z' }
  ];
  const titles = (...options) => sessions(rows, '2', ...options).map(row => row.title);
  for (const [field, ascending] of Object.entries({
    activity: ['Beta','Gamma','Alpha'], created: ['Alpha','Gamma','Beta'], title: ['Alpha','Beta','Gamma']
  })) {
    assert.deepEqual(titles(field + '-asc'), ascending);
    assert.deepEqual(titles(field + '-desc'), ascending.toReversed());
  }
  assert.deepEqual(titles(), ['Alpha','Gamma','Beta']);
  assert.deepEqual(titles(undefined, '', 'me'), ['Alpha','Gamma']);
  assert.deepEqual(titles(undefined, '1', 'me'), ['Gamma']);
  assert.deepEqual(titles(undefined, 'me', 'me'), ['Alpha']);
  assert.deepEqual(titles(undefined, 'me', '1'), ['Alpha']);
  assert.deepEqual(titles(undefined, '1', '3'), []);
});

test('UTC display normalizes offsets once, including date changes', () => {
  for (const time of ['2026-01-02T01:00:00.123+02:00','2026-01-01T23:00:00.123Z','2026-01-01T18:00:00.123-05:00'])
    assert.equal(utc(time), '2026-01-01 23:00:00.123 UTC');
});

test('PR marks pair state text with failure, success and progress colours', () => {
  const css = readFileSync(new URL('../src/web/style.css', import.meta.url), 'utf8');
  assert.deepEqual(marks({ status: 'running', prs: ['failed', 'merged'] }), [
    { text: 'running', className: 'mark running' },
    { text: 'PR · failed', className: 'mark failed' },
    { text: 'PR · merged', className: 'mark merged' }
  ]);
  assert.match(css, /\.mark\.failed[^{]*\{\s*background: #902b34;/);
  assert.match(css, /\.mark\.merged[^{]*\{\s*background: #146345;/);
  assert.match(css, /\.mark\.running[^{]*\{\s*background: #804800;/);
});

const policy = content.contentPolicy({ C2_FINGERPRINT_KEY: '4'.repeat(64) });
test('delivery feedback is bounded checked data and every merge prerequisite is mandatory', async () => {
  assert.equal(typeof content.feedback, 'function');
  const head = 'a'.repeat(64);
  const event = { head, ci: 'passed', review: 'approved', threads: [], draft: false, rules: true, open: true };
  const checked = value => content.feedback(policy.check, value);
  assert.equal(content.eligible(checked(event), head), true);
  for (const change of [{ head: 'b'.repeat(64) }, { ci: 'pending' }, { review: 'pending' },
    { threads: [{ kind: 'unresolved', text: 'fix' }] }, { draft: true }, { rules: false }, { open: false }]) {
    assert.equal(content.eligible(checked({ ...event, ...change }), head), false);
  }
  const question = text => checked({ ...event, threads: [{ kind: 'question', text }] });
  assert.equal(question('password=secret').threads[0].text, 'password=[redacted]');
  for (const text of ['\0', null, 'x'.repeat(4097), '']) assert.throws(() => question(text));
  for (const change of [{ ci: 'yes' }, { rules: 1 }, { command: 'merge' }, { head: 'unknown' }])
    assert.throws(() => checked({ ...event, ...change }));
});
test('repository input rejected before storage', () => {
  assert.equal(content.validRepository('sample', policy.check), true);
  for (const repositoryId of [null, {}, '', '../bad', 'ghp_hidden']) {
    assert.equal(content.validRepository(repositoryId, policy.check), false);
  }
});
test('confined checked edit policy and fixed commands', async () => {
  const edit = args => content.parseCall(policy, 'one', 'workspace.edit', args);
  assert.equal(edit({ path: 'value.txt', text: 'password=private' }).args.text, 'password=[redacted]');
  for (const path of ['../escape', '/etc/passwd', 'a\\b', '.', 'ghp_hidden']) {
    assert.throws(() => edit({ path, text: 'x' }));
  }
  assert.throws(() => edit({ path: 'value.txt', text: 'x'.repeat(4096) }));
  assert.throws(() => edit({ path: 'value.txt', text: 'x', command: 'build' }));
  await assert.rejects(runCheck('c2-ab', 'override'), /Invalid/);
});
