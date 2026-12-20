import assert from 'node:assert/strict';
import test from 'node:test';
import { listenHosted } from '../src/server/http.ts';
import { parseBrowserSecrets, provisionBrowserIdentity } from '../src/server/identity-gate.ts';

test('hosted mode rejects invalid TLS inputs instead of running a loopback HTTP fallback', async () => {
  await assert.rejects(listenHosted({ onLoss() {} }, {
    key: Buffer.from('not a key'), cert: Buffer.from('not a certificate'), identity: provisionBrowserIdentity({
      alice: 'a'.repeat(32), bob: 'b'.repeat(32),
    }),
  }), /certificate|PEM/i);
});

test('provisions independent identities and expires or revokes only the selected browser session', () => {
  const aliceSecret = 'a'.repeat(32);
  const bobSecret = 'b'.repeat(32);
  const identities = parseBrowserSecrets(JSON.stringify({ alice: aliceSecret, bob: bobSecret }));
  assert.throws(() => parseBrowserSecrets(JSON.stringify({ alice: aliceSecret, bob: aliceSecret })));
  assert.throws(() => parseBrowserSecrets(JSON.stringify({ alice: aliceSecret })));
  let now = 0;
  const gate = provisionBrowserIdentity(identities, () => now);
  assert.equal(gate.signIn('wrong').status, 'forbidden');
  const alice = gate.signIn(aliceSecret);
  const bob = gate.signIn(bobSecret);
  assert.match(alice.token, /^[\w-]{43}$/);
  assert.equal(Buffer.from(alice.token, 'base64url').length, 32);
  assert.notEqual(alice.token, bob.token);
  const header = result => [`__Host-c4=${result.token}`];
  assert.equal(gate.actor(header(alice)), 'alice');
  assert.equal(gate.actor(header(bob)), 'bob');
  assert.equal(gate.actor([...header(alice), ...header(bob)]), undefined);
  for (let index = 2; index < 16; index++) assert.equal(gate.signIn(aliceSecret).status, 'ok');
  assert.equal(gate.signIn(bobSecret).status, 'full');
  assert.equal(gate.actor(header(alice)), 'alice');
  assert.equal(gate.actor(header(bob)), 'bob');
  gate.signOut(header(alice));
  assert.equal(gate.actor(header(alice)), undefined);
  assert.equal(gate.actor(header(bob)), 'bob');
  assert.equal(gate.signIn(aliceSecret).status, 'ok');
  now = 8 * 60 * 60 * 1_000 - 1;
  assert.equal(gate.actor(header(bob)), 'bob');
  now++;
  assert.equal(gate.actor(header(bob)), undefined);
  assert.equal(gate.signIn(bobSecret).status, 'ok');
});
