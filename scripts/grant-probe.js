import { createDecipheriv } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';

const [id, ...accounts] = process.argv.slice(2);
if (!/^c5-[a-f0-9]{32}$/.test(id || '') || !accounts.length || accounts.some(value => !/^\d{1,100}$/.test(value))) throw new Error('Grant probe requires an owned deployment and explicit GitHub account IDs.');
const root = join(homedir(), 'arena', 'c5', id);
const data = join(homedir(), 'arena', 'c5', `${id}-data`);
const owner = JSON.parse(await readFile(join(root, 'database.json'), 'utf8'));
const secret = JSON.parse(await readFile(join(root, 'database.secret'), 'utf8'));
if (owner.id !== id || secret.token !== owner.token) throw new Error('Grant probe database ownership mismatch.');
const key = await readFile(join(data, 'identity-grant.key'));
const require = createRequire(import.meta.url);
const { Client } = require('pg');
const client = new Client({ connectionString: `postgresql://c5-postgres:${secret.password}@127.0.0.1:4502/c5-postgres` });
await client.connect();
try {
  for (const account of accounts) {
    const row = (await client.query('SELECT encrypted FROM c5_identity_grants WHERE account=$1', [account])).rows[0];
    if (!row) { console.log(JSON.stringify({ account, state: 'missing' })); continue; }
    const raw = Buffer.from(row.encrypted, 'base64'); const cipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)); cipher.setAuthTag(raw.subarray(12, 28));
    const grant = JSON.parse(Buffer.concat([cipher.update(raw.subarray(28)), cipher.final()]).toString('utf8'));
    const response = await fetch('https://api.github.com/user', { headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${grant.token}`, 'User-Agent': 'Archon-Lite' }, signal: AbortSignal.timeout(12000) });
    const value = await response.json().catch(() => ({}));
    console.log(JSON.stringify({ account, status: response.status, login: value.login, message: value.message, matched: String(value.id) === account && value.login?.toLowerCase() === (account === '51274745' ? 'dunalduck0' : account === '371530974' ? 'dunalduck2' : undefined), expiryKnown: grant.expiryKnown ?? null, refreshToken: !!grant.refreshToken, storedExpiry: grant.expiresAt || null }));
  }
} finally { await client.end(); }
