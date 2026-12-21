import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { temporary } from './helpers.js';

export async function fixture(t) {
  const root = await temporary(t);
  const cert = join(root, 'cert.pem'); const key = join(root, 'key.pem');
  const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1'], { encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, result.stderr);
  return { root, cert, key };
}
