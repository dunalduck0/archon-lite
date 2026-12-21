import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import test from 'node:test';

test('OAuth startup refuses unqualified pending dispatch before reading private inputs', () => {
  const check = (flag, expected) => {
    const result = spawnSync(process.execPath, ['--input-type=module', '--eval', `
      import assert from 'node:assert/strict';
      import { startOAuth } from './src/server/start-oauth.ts';

      // Exercise the hosted startup policy on Windows without opening a LAN listener.
      Object.defineProperty(process, 'platform', { value: 'linux' });
      await assert.rejects(startOAuth(), { message: process.argv[1] });
    `, expected], {
      env: {
        ...(flag === undefined ? {} : { C4_OAUTH_PENDING_DISPATCH: flag }),
        C4_OAUTH_DISPATCH_RUNTIME_FILE: resolve('unused-launcher-descriptor.json'),
      },
      encoding: 'utf8',
      timeout: 8_000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, '');
  };

  check('1', 'Pending dispatch requires a qualified author runtime and approved transport');
  check('invalid', 'Invalid pending dispatch opt-in');
  check(undefined, 'Missing private input');
  check('0', 'Missing private input');
});
