import assert from 'node:assert/strict';
import test from 'node:test';
import { githubClientId, issueDeviceCode, selectedGithubClientId } from '../src/identity/index.js';

test('device flow uses the configured public client id', async () => {
  assert.equal(selectedGithubClientId({}), githubClientId);
  assert.throws(() => selectedGithubClientId({ C2_GITHUB_CLIENT_ID: 'not a client' }), /Invalid GitHub client ID/);
  const previous = process.env.C2_GITHUB_CLIENT_ID;
  process.env.C2_GITHUB_CLIENT_ID = 'Ov23liConfigured';
  try {
    let seen = '';
    await issueDeviceCode(async (_url, options) => {
      seen = String(options.body);
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        text: async () => JSON.stringify({
          device_code: 'dc-configured', user_code: 'ABCD-1234', expires_in: 900, interval: 5
        })
      };
    }, 'http://127.0.0.1:9');
    assert.match(seen, /client_id=Ov23liConfigured/);
    assert.equal(seen.includes('client_secret'), false);
  } finally {
    if (previous === undefined) delete process.env.C2_GITHUB_CLIENT_ID;
    else process.env.C2_GITHUB_CLIENT_ID = previous;
  }
});
