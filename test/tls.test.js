import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { writeFile } from 'node:fs/promises';
import https from 'node:https';
import express from 'express';
import { listener, publicOrigin, transport, webProtocol } from '../src/web/tls.js';
import { startServer } from '../src/web/server.js';
import { listen } from '../src/web/index.js';
import { ServiceError } from '../src/store/common.js';
import { fixture } from './tls-fixture.js';

test('M-42 shared production defaults to HTTPS and refuses HTTP', async () => {
  assert.equal(webProtocol(), 'http');
  assert.equal(webProtocol({ shared: true, oauth: 'standin' }), 'http');
  assert.equal(webProtocol({ shared: true }), 'https');
  assert.equal(webProtocol({ shared: true, protocol: 'https' }), 'https');
  assert.throws(() => webProtocol({ shared: true, protocol: 'http' }), /requires HTTPS/);
  await assert.rejects(startServer({ env: { IDENTITY_MODE: 'shared', STORE_BACKEND: 'postgres', WEB_PROTOCOL: 'http' } }), /requires HTTPS/);
  await assert.rejects(startServer({ env: { IDENTITY_MODE: 'shared', STORE_BACKEND: 'postgres' } }), /HTTPS requires TLS cert and key/);
});

test('M-31 HTTPS transport fails closed for partial, invalid and mismatched config', async t => {
  const { root, cert, key } = await fixture(t);
  assert.equal(await transport(), undefined);
  await assert.rejects(transport({ protocol: 'other' }), /http or https/);
  await assert.rejects(transport({ protocol: 'http', cert }), /require WEB_PROTOCOL=https/);
  await assert.rejects(transport({ protocol: 'https', cert }), /together/);
  await assert.rejects(transport({ protocol: 'https', key }), /together/);
  await assert.rejects(transport({ protocol: 'https', cert: join(root, 'missing'), key }), /unavailable/);
  await assert.rejects(transport({ protocol: 'https', cert, key: '' }), /together/);
  const invalid = join(root, 'invalid'); await writeFile(invalid, 'not a key');
  const app = express();
  assert.throws(() => listener(app, { cert: 'invalid', key: 'invalid' }), /invalid/);
  const credentials = await transport({ protocol: 'https', cert, key });
  assert.throws(() => listener(app, { cert: credentials.cert, key: 'invalid' }), /invalid/);
  assert.equal(publicOrigin('https', 'https://example.test/'), 'https://example.test');
  assert.equal(publicOrigin('http', 'http://example.test/path'), 'http://example.test/path');
  for (const origin of ['http://example.test', 'https://example.test/path', 'https://user@example.test', 'https://example.test?x=1']) assert.throws(() => publicOrigin('https', origin), /exact HTTPS origin/);
});

test('M-31 HTTPS listener proves TLS and leaves HTTP selection unchanged', async t => {
  const options = await fixture(t);
  const app = express(); app.get('/', (req, res) => res.json({ protocol: req.protocol, secure: req.secure }));
  assert.equal(listener(app, undefined), app);
  const credentials = await transport({ protocol: 'https', ...options });
  const server = listener(app, credentials);
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `https://127.0.0.1:${server.address().port}`;
  const response = await new Promise((resolve, reject) => {
    const req = https.get(origin, { ca: credentials.cert }, result => { let body = ''; result.on('data', data => { body += data; }); result.on('end', () => resolve({ status: result.statusCode, body: JSON.parse(body) })); });
    req.on('error', reject);
  });
  assert.deepEqual(response, { status: 200, body: { protocol: 'https', secure: true } });
});

test('M-31 protected HTTPS preserves secure cookies, CSRF and logout revocation', async t => {
  const options = await fixture(t);
  const tls = await transport({ protocol: 'https', ...options });
  let active = true;
  const actor = { id: 'alice', login: 'Alice' };
  const identity = { oauth: {}, roster: async () => [actor], actor: async token => { if (token !== 'alice' || !active) throw new ServiceError(401, 'Sign in required.'); return actor; }, logout: async () => { active = false; } };
  const sessions = { health: async () => {}, attachIdentity() {} };
  const server = await listen({ sessions, identity, host: '127.0.0.1', port: 0, ephemeral: true, tls });
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `https://127.0.0.1:${server.address().port}`;
  const request = (path, method = 'GET', headers = {}) => new Promise((resolve, reject) => {
    const req = https.request(`${origin}${path}`, { method, ca: tls.cert, headers }, result => { let body = ''; result.on('data', data => { body += data; }); result.on('end', () => resolve({ status: result.statusCode, headers: result.headers, body: body && JSON.parse(body) })); });
    req.on('error', reject); req.end();
  });
  const cookie = { Cookie: 'c5_session=alice' };
  assert.equal((await request('/api/identity')).status, 401);
  const accepted = await request('/api/identity', 'GET', cookie);
  assert.equal(accepted.status, 200); assert.equal(accepted.headers['strict-transport-security'], 'max-age=31536000');
  assert.equal((await request('/auth/logout', 'POST', { ...cookie, Origin: 'https://foreign.test' })).status, 403);
  assert.equal((await request('/api/identity', 'GET', cookie)).status, 200);
  const logout = await request('/auth/logout', 'POST', { ...cookie, Origin: origin });
  assert.equal(logout.status, 200); assert.match(logout.headers['set-cookie'][0], /; Secure/);
  assert.equal((await request('/api/identity', 'GET', cookie)).status, 401);
});
