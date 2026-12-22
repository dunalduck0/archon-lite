import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import pg from 'pg';
import { databaseConfig } from '../../dist/server/database.js';
import { setupDatabase } from '../../dist/identity/database-setup.js';
import { migrate } from '../../dist/identity/migrations.js';

export function adminConfig(config) {
  return config.admin ?? config;
}

/** Serves `handler` on an ephemeral loopback port until the test ends and returns its base URL. */
export async function listen(t, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

/** A local stand-in for GitHub's device flow and user API. The only fake the R1 test approach allows. */
export async function startFakeGitHub(t) {
  const state = { interval: 0, expiresIn: 900, requests: [], deviceReplies: [], tokenReplies: [], userReplies: [], hold: new Map(), grants: new Map(), devices: new Map(), tokens: new Map(), issued: [] };
  let next = 0;
  const base = await listen(t, async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    state.requests.push({ method: request.method, url: request.url, body, headers: request.headers });
    await state.hold.get(request.url);
    const form = new URLSearchParams(body);
    const json = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.method === 'POST' && request.url === '/login/device/code') {
      if (state.deviceReplies.length) return json(...state.deviceReplies.shift());
      next += 1;
      const deviceCode = `device-${next}-${randomBytes(8).toString('hex')}`;
      const userCode = `ABCD-${String(next).padStart(4, '0')}`;
      state.devices.set(deviceCode, userCode);
      json(200, { device_code: deviceCode, user_code: userCode, verification_uri: 'https://github.com/login/device', expires_in: state.expiresIn, interval: state.interval });
    } else if (request.method === 'POST' && request.url === '/login/oauth/access_token') {
      if (state.tokenReplies.length) return json(200, state.tokenReplies.shift());
      const grant = state.grants.get(state.devices.get(form.get('device_code')));
      if (!grant) return json(200, { error: 'authorization_pending' });
      if (grant === 'denied') return json(200, { error: 'access_denied' });
      const token = `gho_${randomBytes(18).toString('hex')}`;
      state.tokens.set(token, grant);
      state.issued.push(token);
      json(200, { access_token: token, token_type: 'bearer', scope: '' });
    } else if (request.method === 'GET' && request.url === '/user') {
      if (state.userReplies.length) {
        const [status, value] = state.userReplies.shift();
        return json(status, value);
      }
      const account = state.tokens.get((request.headers.authorization ?? '').replace(/^Bearer /, ''));
      if (!account) return json(401, { message: 'Bad credentials' });
      json(200, { id: account.id, login: account.login, avatar_url: `https://avatars.githubusercontent.com/u/${account.id}?v=4` });
    } else {
      json(404, { message: 'Not Found' });
    }
  });
  return {
    state,
    endpoints: { deviceCodeUrl: `${base}/login/device/code`, tokenUrl: `${base}/login/oauth/access_token`, userUrl: `${base}/user` },
    /** Delays every request to `path` until the returned function is called. */
    hold: path => {
      let release;
      state.hold.set(path, new Promise(resolve => { release = resolve; }));
      return release;
    },
    approve: (userCode, account) => state.grants.set(userCode, account),
    deny: userCode => state.grants.set(userCode, 'denied'),
    requestsTo: path => state.requests.filter(request => request.url === path)
  };
}

/** A new, empty database on the real PostgreSQL 17 server, dropped when the test ends. */
export async function temporaryDatabase(t, { legacy = false } = {}) {
  const base = databaseConfig(process.env);
  const name = `archon_identity_${randomBytes(6).toString('hex')}`;
  await query(base, `CREATE DATABASE ${name}`);
  t.after(() => query(base, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
  const admin = { ...base, database: name };
  if (legacy) {
    await query(admin, `CREATE TABLE identity_members (github_id bigint PRIMARY KEY, login text, admitted_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO identity_members (github_id, login) VALUES (101, 'legacy');
      CREATE TABLE identity_sessions (token_hash bytea PRIMARY KEY, github_id bigint REFERENCES identity_members, created_at timestamptz DEFAULT now(), expires_at timestamptz NOT NULL);
      CREATE TABLE identity_migrations (version integer PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
      INSERT INTO identity_migrations (version) VALUES (1)`);
  }
  const migrationPassword = process.env.PGMIGRATE_PASSWORD ?? 'ci-migrate-only';
  const runtimePassword = process.env.PGAPP_PASSWORD ?? 'ci-runtime-only';
  const operatorPassword = process.env.PGOPERATOR_PASSWORD ?? 'ci-operator-only';
  await setupDatabase(admin, migrationPassword, runtimePassword, operatorPassword);
  const migration = new pg.Pool({ ...admin, user: 'archon_migrate', password: migrationPassword });
  try { await migrate(migration); } finally { await migration.end(); }
  return { ...admin, user: 'archon_app', password: runtimePassword, admin, operator: { ...admin, user: 'archon_operator', password: operatorPassword } };
}

/** Waits until `check()` holds, for at most five seconds. */
export async function waitFor(check) {
  for (const deadline = Date.now() + 5_000; !check(); await new Promise(resolve => setTimeout(resolve, 5))) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
  }
}

export async function query(config, sql, values = []) {
  const client = new pg.Client(adminConfig(config));
  await client.connect();
  try { return await client.query(sql, values); } finally { await client.end(); }
}
