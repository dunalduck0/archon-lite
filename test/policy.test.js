import assert from 'node:assert/strict';
import test from 'node:test';
import * as content from '../src/sessions/content.js';
import { runCheck } from '../src/sessions/container.js';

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
