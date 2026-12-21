import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';

function checkStartup(env, expected) {
  const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import { startOAuth } from './src/server/start-oauth.ts';

      // Exercise the hosted startup policy on Windows without opening a LAN listener.
      Object.defineProperty(process, 'platform', { value: 'linux' });
      await assert.rejects(startOAuth(), { message: process.argv[1] });
    `, expected], { env, encoding: 'utf8', timeout: 8_000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
}

test('OAuth startup refuses unqualified pending dispatch before reading private inputs', () => {
  const check = (flag, expected) => checkStartup({
    ...(flag === undefined ? {} : { C4_OAUTH_PENDING_DISPATCH: flag }),
    C4_OAUTH_DISPATCH_RUNTIME_FILE: resolve('unused-launcher-descriptor.json'),
    C4_OAUTH_CLIENT_ID: 'C4SyntheticClient01',
  }, expected);

  check('1', 'Pending dispatch requires a qualified author runtime and approved transport');
  check('invalid', 'Invalid pending dispatch opt-in');
  check(undefined, 'Missing private input');
  check('0', 'Missing private input');
});

test('OAuth startup requires explicit client configuration before private inputs', () => {
  for (const value of [undefined, '', '  ', ' C4SyntheticClient01', 'C4SyntheticClient01\n',
    'C4SyntheticClient01&wrong=1', 'a'.repeat(129)]) {
    checkStartup({
      ...(value === undefined ? {} : { C4_OAUTH_CLIENT_ID: value }),
      C4_DATABASE_FILE: resolve('unused-private-input.json'),
    }, 'Missing or invalid C4_OAUTH_CLIENT_ID');
  }
  checkStartup({ C4_OAUTH_CLIENT_ID: 'Iv1.C4SyntheticClient02' }, 'Missing private input');
});

test('hosted OAuth requires an explicit public-repository opt-in', () => {
  const env = { C4_OAUTH_CLIENT_ID: 'C4SyntheticClient01' };
  checkStartup({ ...env, C4_OAUTH_PUBLIC_REPO: 'true' }, 'Invalid public-repository OAuth opt-in');
  checkStartup({ ...env, C4_OAUTH_PUBLIC_REPO: '1' }, 'Missing private input');
});
