import assert from 'node:assert/strict';
import test from 'node:test';
import * as content from '../src/sessions/content.js';
import { runCheck } from '../src/sessions/container.js';

const policy = content.contentPolicy({ C2_FINGERPRINT_KEY: '4'.repeat(64) });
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
