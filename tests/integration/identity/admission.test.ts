import crypto from 'node:crypto';
import http from 'node:http';
import { Client } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  IdentityStore,
  RosterCapPolicyError,
  RosterCapReachedError,
  hashOpaqueToken,
  runRosterCli,
  type GitHubOAuthClient,
} from '../../../src/identity/index.js';
import {
  WITHHELD_PLACEHOLDER,
  createRedactedLogger,
  type RedactedLogEntry,
} from '../../../src/redaction/index.js';
import {
  OAUTH_STATE_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  createAppServer,
} from '../../../src/web/index.js';

function getTestPoolConfig() {
  const host = process.env.ARCHON_TEST_PG_HOST;
  const port = Number(process.env.ARCHON_TEST_PG_PORT);
  const user = process.env.ARCHON_TEST_PG_USER;
  const password = process.env.ARCHON_TEST_PG_PASSWORD;
  const database = process.env.ARCHON_TEST_PG_DB;
  if (!host || !port || !user || !password || !database) {
    throw new Error('PostgreSQL test fixture env vars are missing.');
  }
  return { host, port, user, password, database };
}

function extractCookie(setCookies: string[], name: string): string | undefined {
  for (const header of setCookies) {
    const first = header.split(';')[0] ?? '';
    const eq = first.indexOf('=');
    if (eq !== -1 && first.slice(0, eq).trim() === name) {
      return first.slice(eq + 1).trim();
    }
  }
  return undefined;
}

async function listenEphemeral(server: http.Server): Promise<string> {
  return await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Expected TCP address'));
        return;
      }
      resolve(`http://127.0.0.1:${addr.port}`);
    });
  });
}

interface FakeGitHubUser {
  readonly code: string;
  readonly accessToken: string;
  readonly githubAccountId: string;
  readonly login: string;
}

function createFakeOAuthClient(users: readonly FakeGitHubUser[]): GitHubOAuthClient {
  const byCode = new Map(users.map((u) => [u.code, u]));
  const byToken = new Map(users.map((u) => [u.accessToken, u]));
  return {
    buildAuthorizeUrl(state: string): string {
      return `https://github.test/login/oauth/authorize?state=${encodeURIComponent(state)}`;
    },
    async exchangeCodeForToken(code: string) {
      const user = byCode.get(code);
      if (!user) {
        throw new Error(`Unknown OAuth code: ${code}`);
      }
      return { accessToken: user.accessToken, scope: 'read:user' };
    },
    async fetchVerifiedAccount(accessToken: string) {
      const user = byToken.get(accessToken);
      if (!user) {
        throw new Error(`Invalid access token: ${accessToken}`);
      }
      return { githubAccountId: user.githubAccountId, login: user.login };
    },
  };
}

describe('M-01 Admitted GitHub sign-in & roster cap (PostgreSQL integration)', () => {
  const encryptionKey = crypto.randomBytes(32);
  let store: IdentityStore;
  let adminClient: Client;

  beforeAll(async () => {
    const poolConfig = getTestPoolConfig();
    store = new IdentityStore({ poolConfig, encryptionKey });
    await store.initialize();

    adminClient = new Client(poolConfig);
    await adminClient.connect();
  });

  afterAll(async () => {
    await store.close();
    await adminClient.end();
  });

  beforeEach(async () => {
    await adminClient.query(`
      TRUNCATE TABLE
        identity_user_credentials,
        identity_browser_sessions,
        identity_oauth_states,
        identity_roster_members
      RESTART IDENTITY CASCADE;
      UPDATE identity_roster_config
      SET max_members = 2, owner_approval_ref = NULL, updated_at = NOW()
      WHERE singleton_id = 1;
    `);
  });

  async function completeSignIn(baseUrl: string, code: string) {
    const startRes = await fetch(`${baseUrl}/auth/github/start`, { redirect: 'manual' });
    expect(startRes.status).toBe(302);
    const location = startRes.headers.get('location') ?? '';
    const state = new URL(location).searchParams.get('state') ?? '';
    const stateCookie = extractCookie(startRes.headers.getSetCookie(), OAUTH_STATE_COOKIE_NAME);
    expect(state.length).toBeGreaterThan(10);
    expect(stateCookie).toBe(state);

    return await fetch(
      `${baseUrl}/auth/github/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      {
        headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=${stateCookie}` },
        redirect: 'manual',
      },
    );
  }

  it('admits a roster account into the Sessions entry page, stores encrypted per-user credentials, and never leaks tokens', async () => {
    const aliceToken = 'gho_AliceSecretToken0123456789abcdef';
    await store.admitMember({
      githubAccountId: '1001',
      githubLogin: 'alice',
      admittedBy: 'operator-1',
    });

    const logs: RedactedLogEntry[] = [];
    const server = createAppServer({
      identityStore: store,
      oauthClient: createFakeOAuthClient([
        { code: 'alice-code', accessToken: aliceToken, githubAccountId: '1001', login: 'alice' },
      ]),
      logger: createRedactedLogger((entry) => logs.push(entry)),
    });
    const baseUrl = await listenEphemeral(server);

    try {
      const cbRes = await completeSignIn(baseUrl, 'alice-code');
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('location')).toBe('/sessions');

      const sessionCookie = extractCookie(cbRes.headers.getSetCookie(), SESSION_COOKIE_NAME);
      expect(sessionCookie).toBeTruthy();

      const sessionsRes = await fetch(`${baseUrl}/sessions`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${sessionCookie}` },
      });
      const sessionsHtml = await sessionsRes.text();
      expect(sessionsRes.status).toBe(200);
      expect(sessionsHtml).toContain('<h1>Sessions</h1>');
      expect(sessionsHtml).toContain('alice');
      expect(sessionsHtml).not.toContain(aliceToken);

      // Credential stored per user, encrypted at rest, and never logged.
      const rawRow = await adminClient.query<{ encrypted_token: string }>(
        'SELECT encrypted_token FROM identity_user_credentials WHERE github_account_id = 1001',
      );
      expect(rawRow.rows).toHaveLength(1);
      expect(rawRow.rows[0]!.encrypted_token).not.toContain(aliceToken);

      const decrypted = await store.getUserCredential('1001');
      expect(decrypted?.accessToken).toBe(aliceToken);
      expect(logs.every((e) => !e.message.includes(aliceToken))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('denies a verified non-roster account and denies a matching login name with a different account ID', async () => {
    await store.admitMember({
      githubAccountId: '1001',
      githubLogin: 'alice',
      admittedBy: 'operator-1',
    });

    const server = createAppServer({
      identityStore: store,
      oauthClient: createFakeOAuthClient([
        {
          code: 'stranger-code',
          accessToken: 'gho_StrangerToken0123456789abcdef',
          githubAccountId: '9999',
          login: 'bob',
        },
        {
          code: 'impostor-code',
          accessToken: 'gho_ImpostorToken0123456789abcdef',
          githubAccountId: '2002',
          login: 'alice',
        },
      ]),
      logger: createRedactedLogger(() => {}),
    });
    const baseUrl = await listenEphemeral(server);

    try {
      // Non-roster account denied with no session data.
      const strangerRes = await completeSignIn(baseUrl, 'stranger-code');
      const strangerBody = await strangerRes.text();
      expect(strangerRes.status).toBe(403);
      expect(strangerBody).toContain('Access denied');
      expect(strangerBody).not.toContain('<h1>Sessions</h1>');
      expect(extractCookie(strangerRes.headers.getSetCookie(), SESSION_COOKIE_NAME)).toBe('');

      // Matching login name ('alice') with different account ID (2002 != 1001) denied.
      const impostorRes = await completeSignIn(baseUrl, 'impostor-code');
      const impostorBody = await impostorRes.text();
      expect(impostorRes.status).toBe(403);
      expect(impostorBody).toContain('Access denied');
      expect(impostorBody).not.toContain('<h1>Sessions</h1>');
      expect(await store.getUserCredential('2002')).toBeNull();
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('re-checks admission on every protected request and refuses a session whose account is not admitted (fixture)', async () => {
    const server = createAppServer({
      identityStore: store,
      oauthClient: createFakeOAuthClient([]),
      logger: createRedactedLogger(() => {}),
    });
    const baseUrl = await listenEphemeral(server);

    try {
      // Fixture: browser session row exists for an account ID not on the roster (no member-removal feature).
      const orphanToken = 'fixture-non-admitted-session-token';
      await adminClient.query(
        `INSERT INTO identity_browser_sessions (session_id_hash, github_account_id, github_login, expires_at)
         VALUES ($1, 7777, 'ghost', NOW() + INTERVAL '1 hour')`,
        [hashOpaqueToken(orphanToken)],
      );

      const res = await fetch(`${baseUrl}/sessions`, {
        headers: { Cookie: `${SESSION_COOKIE_NAME}=${orphanToken}` },
      });
      const body = await res.text();
      expect(res.status).toBe(403);
      expect(body).toContain('Access denied');
      expect(body).not.toContain('<h1>Sessions</h1>');

      // Unauthenticated request to protected route is also refused.
      const unauthRes = await fetch(`${baseUrl}/sessions`);
      expect(unauthRes.status).toBe(401);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('enforces the roster cap under concurrent admissions racing for the last place (INV-7)', async () => {
    // Cap starts at 2; admit first member so exactly 1 slot remains.
    await store.admitMember({
      githubAccountId: '1001',
      githubLogin: 'alice',
      admittedBy: 'operator-1',
    });

    // Two concurrent admissions race for the final (2nd) slot against real PostgreSQL.
    const results = await Promise.allSettled([
      store.admitMember({
        githubAccountId: '1002',
        githubLogin: 'bob',
        admittedBy: 'operator-1',
      }),
      store.admitMember({
        githubAccountId: '1003',
        githubLogin: 'carol',
        admittedBy: 'operator-2',
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(RosterCapReachedError);

    const status = await store.getRosterStatus();
    expect(status.maxMembers).toBe(2);
    expect(status.members).toHaveLength(2);
  });

  it('requires owner approval to raise the cap above 2, refuses caps above 10, and exposes no member removal', async () => {
    // Raising above 2 without owner approval is refused.
    await expect(store.setRosterCap({ maxMembers: 4 })).rejects.toThrow(RosterCapPolicyError);

    // Raising above 10 even with owner approval is refused.
    await expect(
      store.setRosterCap({ maxMembers: 11, ownerApprovalRef: 'OWNER-APPROVAL-999' }),
    ).rejects.toThrow(RosterCapPolicyError);

    // Operator CLI enforces the same gates and rejects removal (§8).
    const deniedCap = await runRosterCli(['set-cap', '--cap', '11', '--owner-approval', 'OWNER-1'], store);
    expect(deniedCap.exitCode).toBe(1);

    const deniedRemove = await runRosterCli(['remove', '--github-id', '1001'], store);
    expect(deniedRemove.exitCode).toBe(2);
    expect(deniedRemove.stderr).toContain('deferred');

    // Explicit operator action with owner approval raises cap within [2, 10].
    const approvedCap = await runRosterCli(
      ['set-cap', '--cap', '4', '--owner-approval', 'OWNER-APPROVAL-2026-12-19'],
      store,
    );
    expect(approvedCap.exitCode).toBe(0);

    const status = await store.getRosterStatus();
    expect(status.maxMembers).toBe(4);
    expect(status.ownerApprovalRef).toBe('OWNER-APPROVAL-2026-12-19');
  });

  it('withholds content on forced redaction failure during sign-in callback error', async () => {
    const seededToken = 'gho_CallbackIntegrationSecret0123456789';
    const failClosed = {
      transform: (): string => {
        throw new Error('forced failure');
      },
    };
    const logs: RedactedLogEntry[] = [];
    const server = createAppServer({
      identityStore: store,
      oauthClient: {
        buildAuthorizeUrl: (s) => `https://github.test/auth?state=${s}`,
        exchangeCodeForToken: async () => {
          throw new Error(`Token exchange failed: ${seededToken}`);
        },
        fetchVerifiedAccount: async () => {
          throw new Error('unreachable');
        },
      },
      logger: createRedactedLogger((e) => logs.push(e), failClosed),
      redactionOptions: failClosed,
    });
    const baseUrl = await listenEphemeral(server);

    try {
      const cbRes = await completeSignIn(baseUrl, 'any-code');
      const body = await cbRes.text();
      expect(body).toBe(WITHHELD_PLACEHOLDER);
      expect(body).not.toContain(seededToken);
      expect(logs.every((e) => !e.message.includes(seededToken))).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
