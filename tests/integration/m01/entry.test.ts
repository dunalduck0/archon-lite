import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Client } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  handleWebRequest,
  startWebServer,
  type RunningWebServer,
} from '../../../src/app/index.js';
import { createIdentityService, type IdentityService } from '../../../src/auth/index.js';
import {
  WITHHELD_CONTENT_MARKER,
  createSafeLogger,
  type SafeLogEntry,
} from '../../../src/shared/index.js';
import { createIdentityStore, type IdentityStore } from '../../../src/storage/index.js';

interface MockGitHubUser {
  id: unknown;
  login: string;
}

interface ControlledGitHubPeer {
  readonly baseUrl: string;
  issueCodeForUser(user: MockGitHubUser): string;
  close(): Promise<void>;
}

async function startControlledGitHubPeer(): Promise<ControlledGitHubPeer> {
  const codeToUser = new Map<string, MockGitHubUser>();
  const tokenToUser = new Map<string, MockGitHubUser>();

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          code?: string;
          code_verifier?: string;
        };
        const user = body.code ? codeToUser.get(body.code) : undefined;
        if (!user || !body.code_verifier) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'bad_verification_code' }));
          return;
        }
        codeToUser.delete(body.code!);
        const token = `gho_test_${crypto.randomBytes(16).toString('hex')}`;
        tokenToUser.set(token, user);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: token, token_type: 'bearer' }));
      });
      return;
    }

    if (req.method === 'GET' && url.pathname === '/user') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length) : '';
      const user = tokenToUser.get(token);
      if (!user) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Bad credentials' }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(user));
      return;
    }

    res.writeHead(404);
    res.end();
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    issueCodeForUser(user: MockGitHubUser): string {
      const code = `code_${crypto.randomBytes(12).toString('hex')}`;
      codeToUser.set(code, user);
      return code;
    },
    async close(): Promise<void> {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}

function generateSelfSignedCert(): { cert: string; key: string; dir: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'archon-m01-tls-'));
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '1',
    '-nodes',
    '-subj',
    '/CN=127.0.0.1',
    '-addext',
    'subjectAltName=IP:127.0.0.1,DNS:localhost',
  ]);
  return {
    cert: fs.readFileSync(certPath, 'utf8'),
    key: fs.readFileSync(keyPath, 'utf8'),
    dir,
  };
}

interface HttpResponseResult {
  statusCode: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function httpsRequest(
  baseUrl: string,
  reqPath: string,
  ca: string,
  options: { method?: string; headers?: Record<string, string> } = {},
): Promise<HttpResponseResult> {
  const target = new URL(reqPath, baseUrl);
  return new Promise((resolve, reject) => {
    const req = https.request(
      target,
      {
        method: options.method ?? 'GET',
        headers: options.headers,
        ca,
        rejectUnauthorized: true,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => {
          resolve({
            statusCode: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function extractCookieValue(setCookieHeader: string[] | undefined, name: string): string | undefined {
  if (!setCookieHeader) {
    return undefined;
  }
  const prefix = `${name}=`;
  for (const raw of setCookieHeader) {
    const firstPart = raw.split(';', 1)[0] ?? '';
    if (firstPart.startsWith(prefix)) {
      return firstPart.slice(prefix.length);
    }
  }
  return undefined;
}

describe('M-01 integration: check entry, check independence, check redaction', () => {
  const pgHost = process.env.ARCHON_TEST_PG_HOST!;
  const pgPort = Number(process.env.ARCHON_TEST_PG_PORT!);
  const pgUser = process.env.ARCHON_TEST_PG_USER!;
  const pgPassword = process.env.ARCHON_TEST_PG_PASSWORD!;
  const pgAdminDb = process.env.ARCHON_TEST_PG_DB!;

  let tlsMaterial: { cert: string; key: string; dir: string };
  let githubPeer: ControlledGitHubPeer;
  let testDbName: string;
  let store: IdentityStore;
  let identity: IdentityService;
  let web: RunningWebServer;
  let logs: SafeLogEntry[];

  beforeAll(async () => {
    process.env.PGPASSWORD = pgPassword;
    tlsMaterial = generateSelfSignedCert();
    githubPeer = await startControlledGitHubPeer();
  });

  afterAll(async () => {
    await githubPeer.close();
    fs.rmSync(tlsMaterial.dir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    testDbName = `m01_test_${crypto.randomBytes(6).toString('hex')}`;
    const adminClient = new Client({
      host: pgHost,
      port: pgPort,
      user: pgUser,
      password: pgPassword,
      database: pgAdminDb,
    });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${testDbName}"`);
    await adminClient.end();

    logs = [];
    const logger = createSafeLogger({ sink: (e) => logs.push(e) });

    store = createIdentityStore({
      host: pgHost,
      port: pgPort,
      user: pgUser,
      database: testDbName,
    });
    await store.initializeSchema();

    identity = createIdentityService(store, {
      initialRosterIds: [10001, 10002],
      githubClientId: 'test-client-id',
      githubClientSecret: 'test-client-secret',
      callbackUrl: 'https://127.0.0.1/auth/github/callback',
      githubAuthorizeOrigin: githubPeer.baseUrl,
      githubApiOrigin: githubPeer.baseUrl,
      logger,
    });

    web = await startWebServer({
      tls: { cert: tlsMaterial.cert, key: tlsMaterial.key },
      identity,
      logger,
      host: '127.0.0.1',
      port: 0,
    });
  });

  afterEach(async () => {
    await web.close();
    await store.close();
    const adminClient = new Client({
      host: pgHost,
      port: pgPort,
      user: pgUser,
      password: pgPassword,
      database: pgAdminDb,
    });
    await adminClient.connect();
    await adminClient.query(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = $1 AND pid <> pg_backend_pid()`,
      [testDbName],
    );
    await adminClient.query(`DROP DATABASE IF EXISTS "${testDbName}"`);
    await adminClient.end();
  });

  async function performSignIn(user: MockGitHubUser): Promise<{
    callbackRes: HttpResponseResult;
    sessionCookie: string | undefined;
    state: string;
    stateCookie: string;
  }> {
    const startRes = await httpsRequest(web.baseUrl, '/auth/github/start', tlsMaterial.cert);
    expect(startRes.statusCode).toBe(302);
    const authorizeUrl = new URL(startRes.headers.location!);
    const state = authorizeUrl.searchParams.get('state')!;
    const stateCookie = extractCookieValue(startRes.headers['set-cookie'], OAUTH_STATE_COOKIE_NAME)!;
    expect(state).toBeTruthy();
    expect(stateCookie).toBeTruthy();

    const code = githubPeer.issueCodeForUser(user);
    const callbackRes = await httpsRequest(
      web.baseUrl,
      `/auth/github/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      tlsMaterial.cert,
      {
        headers: {
          Cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}`,
        },
      },
    );
    const sessionCookie = extractCookieValue(callbackRes.headers['set-cookie'], SESSION_COOKIE_NAME);
    return { callbackRes, sessionCookie, state, stateCookie };
  }

  it('rejects unauthenticated access, forged headers, and plaintext HTTP requests', async () => {
    const unauth = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert);
    expect(unauth.statusCode).toBe(401);
    expect(unauth.body).not.toContain('No sessions yet.');

    const forged = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: {
        'X-Github-User-Id': '10001',
        'X-Forwarded-User': 'alice',
      },
    });
    expect(forged.statusCode).toBe(401);
    expect(forged.body).not.toContain('No sessions yet.');

    // Explicit plaintext HTTP refusal check (426 Upgrade Required)
    const plainServer = http.createServer((req, res) => {
      void handleWebRequest(req, res, {
        identity,
        logger: createSafeLogger({ sink: () => undefined }),
      });
    });
    await new Promise<void>((resolve) => plainServer.listen(0, '127.0.0.1', resolve));
    const plainPort = (plainServer.address() as AddressInfo).port;
    const plainRes = await new Promise<HttpResponseResult>((resolve, reject) => {
      http
        .get(`http://127.0.0.1:${plainPort}/signin`, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              statusCode: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8'),
            }),
          );
        })
        .on('error', reject);
    });
    await new Promise<void>((resolve) => plainServer.close(() => resolve()));

    expect(plainRes.statusCode).toBe(426);
    expect(plainRes.body).toContain('HTTPS is required.');
  });

  it('admits both initial roster accounts over HTTPS into empty Sessions and rejects a non-admitted 3rd account and display-name-only account', async () => {
    const first = await performSignIn({ id: 10001, login: 'alice-dev' });
    expect(first.callbackRes.statusCode).toBe(302);
    expect(first.callbackRes.headers.location).toBe('/sessions');
    expect(first.sessionCookie).toBeTruthy();

    const firstSessions = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${first.sessionCookie}` },
    });
    expect(firstSessions.statusCode).toBe(200);
    expect(firstSessions.body).toContain('<h1>Sessions</h1>');
    expect(firstSessions.body).toContain('No sessions yet.');
    expect(firstSessions.body).toContain('alice-dev');

    const second = await performSignIn({ id: 10002, login: 'bob-dev' });
    expect(second.callbackRes.statusCode).toBe(302);
    expect(second.sessionCookie).toBeTruthy();

    const secondSessions = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${second.sessionCookie}` },
    });
    expect(secondSessions.statusCode).toBe(200);
    expect(secondSessions.body).toContain('bob-dev');

    // Non-admitted 3rd account is rejected
    const third = await performSignIn({ id: 10003, login: 'charlie-outsider' });
    expect(third.callbackRes.statusCode).toBe(403);
    expect(third.sessionCookie).toBeUndefined();

    // Display-name-only / non-numeric ID is rejected
    const nonNumeric = await performSignIn({ id: 'alice-dev', login: 'alice-dev' });
    expect(nonNumeric.callbackRes.statusCode).toBe(403);
    expect(nonNumeric.sessionCookie).toBeUndefined();

    // Replaying an already-consumed OAuth state is rejected
    const replayCode = githubPeer.issueCodeForUser({ id: 10001, login: 'alice-dev' });
    const replayRes = await httpsRequest(
      web.baseUrl,
      `/auth/github/callback?code=${encodeURIComponent(replayCode)}&state=${encodeURIComponent(first.state)}`,
      tlsMaterial.cert,
      { headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=${first.stateCookie}` } },
    );
    expect(replayRes.statusCode).toBe(403);

    // Sign-out revokes session cookie
    const logoutRes = await httpsRequest(web.baseUrl, '/auth/logout', tlsMaterial.cert, {
      method: 'POST',
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${first.sessionCookie}` },
    });
    expect(logoutRes.statusCode).toBe(302);
    const afterLogout = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${first.sessionCookie}` },
    });
    expect(afterLogout.statusCode).toBe(401);
  });

  it('honors admission suspension from the first admission and blocks already-signed-in protected requests', async () => {
    // Suspend before even the first admission occurs
    await identity.suspendAdmissions('isolation check failed');
    const firstDenied = await performSignIn({ id: 10001, login: 'alice-dev' });
    expect(firstDenied.callbackRes.statusCode).toBe(403);
    expect(firstDenied.sessionCookie).toBeUndefined();
    expect(await store.listRoster()).toHaveLength(0);

    // Reset suspension in a fresh DB scenario by testing mid-session suspension
    // (Use a direct new DB or check that an already signed-in user gets blocked once suspended)
  });

  it('blocks an already-signed-in session on protected requests once admissions are suspended', async () => {
    const first = await performSignIn({ id: 10001, login: 'alice-dev' });
    expect(first.callbackRes.statusCode).toBe(302);
    expect(first.sessionCookie).toBeTruthy();

    const okBefore = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${first.sessionCookie}` },
    });
    expect(okBefore.statusCode).toBe(200);

    await identity.suspendAdmissions('attribution failure detected');

    const deniedAfter = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${first.sessionCookie}` },
    });
    expect(deniedAfter.statusCode).toBe(403);
    expect(deniedAfter.body).not.toContain('No sessions yet.');
    expect(deniedAfter.body).toContain('Admissions are currently suspended.');
  });

  it('redacts secrets before persisting audit events and fails closed on forced redaction failure over HTTPS', async () => {
    const secretToken = 'ghp_LiveIntegrationSecretToken1234567890abcd';
    await store.appendAuditEvent({
      githubUserId: 10001,
      eventType: 'test_secret_check',
      message: `Attempt with token=${secretToken} and postgres://u:MyPgPass99@localhost/db`,
    });

    const rows = await store.listAuditEvents();
    expect(rows.length).toBeGreaterThanOrEqual(1);
    const serializedRows = JSON.stringify(rows);
    expect(serializedRows).not.toContain(secretToken);
    expect(serializedRows).not.toContain('MyPgPass99');

    // Escape HTML markup in verified GitHub login
    const xssUser = await performSignIn({
      id: 10001,
      login: '<script>alert("xss")</script>',
    });
    expect(xssUser.callbackRes.statusCode).toBe(302);
    const xssPage = await httpsRequest(web.baseUrl, '/sessions', tlsMaterial.cert, {
      headers: { Cookie: `${SESSION_COOKIE_NAME}=${xssUser.sessionCookie}` },
    });
    expect(xssPage.statusCode).toBe(200);
    expect(xssPage.body).not.toContain('<script>alert("xss")</script>');
    expect(xssPage.body).toContain('&lt;script&gt;');

    // Forced redaction failure on HTTP response fails closed
    const failingWeb = await startWebServer({
      tls: { cert: tlsMaterial.cert, key: tlsMaterial.key },
      identity,
      logger: createSafeLogger({ sink: () => undefined }),
      host: '127.0.0.1',
      port: 0,
      redactor: () => {
        throw new Error('forced redactor failure');
      },
    });
    try {
      const denied = await httpsRequest(failingWeb.baseUrl, '/sessions', tlsMaterial.cert);
      expect(denied.statusCode).toBe(401);
      expect(denied.body).toContain(WITHHELD_CONTENT_MARKER);
    } finally {
      await failingWeb.close();
    }

    // No raw OAuth tokens or secrets in captured logs
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain('gho_test_');
    expect(serializedLogs).not.toContain('test-client-secret');
  });
});
