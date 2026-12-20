import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from 'pg';
import {
  createSafeLogger,
  parseGithubUserId,
  type GithubUserId,
  type LogEntry,
  type RedactorFn,
} from '../../../src/shared/index.js';
import { createPgIdentityStore, type IdentityStore } from '../../../src/storage/index.js';
import { createIdentityService, type IdentityService } from '../../../src/auth/index.js';
import { createWebServer, type WebServerHandle } from '../../../src/app/index.js';

export interface MockGitHubAccount {
  readonly code: string;
  readonly tokenResponseStatus?: number;
  readonly tokenResponseBody?: unknown;
  readonly userResponseStatus?: number;
  readonly userResponseBody?: unknown;
}

export interface AdmissionTestFixture {
  readonly baseUrl: string;
  readonly githubBaseUrl: string;
  readonly logs: LogEntry[];
  readonly identity: IdentityService;
  readonly store: IdentityStore;
  setMockAccount(account: MockGitHubAccount): void;
  removeRosterMemberOnly(githubUserId: GithubUserId): Promise<void>;
  getRosterMemberIds(): Promise<number[]>;
  signInAsCode(code: string): Promise<{
    readonly callbackResponse: Response;
    readonly authorizeUrl: URL;
    readonly sessionCookie?: string;
  }>;
  close(): Promise<void>;
}

function extractCookiePair(setCookieHeaders: readonly string[], name: string): string | undefined {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart;
    }
  }
  return undefined;
}

async function createMockGitHubServer(accounts: Map<string, MockGitHubAccount>): Promise<{
  readonly baseUrl: string;
  close(): Promise<void>;
}> {
  const tokenToAccount = new Map<string, MockGitHubAccount>();

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? 'GET').toUpperCase();
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');

    if (method === 'POST' && url.pathname === '/login/oauth/access_token') {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
      }
      const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { code?: string };
      const account = parsed.code ? accounts.get(parsed.code) : undefined;
      if (!account) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad_verification_code', error_description: 'Invalid code' }));
        return;
      }
      if (account.tokenResponseStatus && account.tokenResponseStatus !== 200) {
        res.writeHead(account.tokenResponseStatus, { 'Content-Type': 'application/json' });
        res.end(
          typeof account.tokenResponseBody === 'string'
            ? account.tokenResponseBody
            : JSON.stringify(account.tokenResponseBody ?? { error: 'token_rejected' }),
        );
        return;
      }
      if (account.tokenResponseBody !== undefined) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(account.tokenResponseBody));
        return;
      }
      const accessToken = `gho_mock_${account.code}_1234567890abcdef`;
      tokenToAccount.set(accessToken, account);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ access_token: accessToken, token_type: 'bearer', scope: '' }));
      return;
    }

    if (method === 'GET' && url.pathname === '/user') {
      const auth = req.headers.authorization ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : '';
      const account = tokenToAccount.get(token);
      if (!account) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ message: 'Bad credentials' }));
        return;
      }
      const status = account.userResponseStatus ?? 200;
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(
        typeof account.userResponseBody === 'string'
          ? account.userResponseBody
          : JSON.stringify(account.userResponseBody ?? {}),
      );
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ message: 'Not found' }));
  });

  const baseUrl = await new Promise<string>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      const addr = server.address() as AddressInfo;
      resolve(`http://${addr.address}:${addr.port}`);
    });
  });

  return {
    baseUrl,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Reusable isolated PostgreSQL + one-server Web/Identity fixture for M-01
 * (and reused by M-02 roster contention and M-06 midstream denial).
 */
export async function createAdmissionTestFixture(options?: {
  readonly initialMemberIds?: readonly [GithubUserId, GithubUserId];
  readonly redactor?: RedactorFn;
}): Promise<AdmissionTestFixture> {
  const host = process.env.ARCHON_TEST_PG_HOST;
  const port = Number(process.env.ARCHON_TEST_PG_PORT);
  const user = process.env.ARCHON_TEST_PG_USER;
  const password = process.env.ARCHON_TEST_PG_PASSWORD;
  const database = process.env.ARCHON_TEST_PG_DB;

  if (!host || !Number.isInteger(port) || !user || !password || !database) {
    throw new Error(
      'Isolated disposable PostgreSQL environment (ARCHON_TEST_PG_*) is required; no host fallback is permitted.',
    );
  }

  const initialMemberIds: readonly [GithubUserId, GithubUserId] = options?.initialMemberIds ?? [
    parseGithubUserId(10001),
    parseGithubUserId(10002),
  ];

  // Start clean: reset only Identity's own tables in the disposable test database
  const adminClient = new Client({ host, port, user, password, database });
  await adminClient.connect();
  await adminClient.query('DROP SCHEMA IF EXISTS identity CASCADE');

  const accounts = new Map<string, MockGitHubAccount>();
  const mockGithub = await createMockGitHubServer(accounts);
  const logs: LogEntry[] = [];
  const logger = createSafeLogger((entry) => logs.push(entry), options?.redactor);

  const previousPgPassword = process.env.PGPASSWORD;
  process.env.PGPASSWORD = password;
  const restorePgPassword = () => {
    if (previousPgPassword === undefined) {
      delete process.env.PGPASSWORD;
    } else {
      process.env.PGPASSWORD = previousPgPassword;
    }
  };

  const store = createPgIdentityStore({ host, port, user, database });

  let web: WebServerHandle | undefined;
  try {
    // Bind server first to obtain its ephemeral loopback callback URL
    const placeholderIdentity = createIdentityService({
      config: {
        clientId: 'test-gh-client-id',
        clientSecret: 'test-gh-client-secret-placeholder',
        callbackUrl: 'http://127.0.0.1/auth/github/callback',
        authorizeBaseUrl: mockGithub.baseUrl,
        apiBaseUrl: mockGithub.baseUrl,
        initialMemberIds,
        cookieSecure: false,
      },
      store,
      logger,
      redactor: options?.redactor,
    });
    await placeholderIdentity.initialize();

    web = createWebServer({
      identity: placeholderIdentity,
      logger,
      redactor: options?.redactor,
    });
    const { baseUrl } = await web.listen(0, '127.0.0.1');

    return {
      baseUrl,
      githubBaseUrl: mockGithub.baseUrl,
      logs,
      identity: placeholderIdentity,
      store,
      setMockAccount(account: MockGitHubAccount) {
        accounts.set(account.code, account);
      },
      async removeRosterMemberOnly(githubUserId: GithubUserId): Promise<void> {
        // Modifies ONLY Identity's isolated test roster table; browser sessions remain untouched.
        await adminClient.query('DELETE FROM identity.roster_members WHERE github_user_id = $1', [
          githubUserId,
        ]);
      },
      async getRosterMemberIds(): Promise<number[]> {
        const res = await adminClient.query<{ github_user_id: string }>(
          'SELECT github_user_id::text AS github_user_id FROM identity.roster_members ORDER BY github_user_id ASC',
        );
        return res.rows.map((r) => Number(r.github_user_id));
      },
      async signInAsCode(code: string) {
        const startRes = await fetch(`${baseUrl}/auth/github/start`, { redirect: 'manual' });
        if (startRes.status !== 302) {
          throw new Error(`Expected 302 from /auth/github/start, got ${startRes.status}`);
        }
        const authorizeUrl = new URL(startRes.headers.get('location')!);
        const state = authorizeUrl.searchParams.get('state')!;
        const stateCookie = extractCookiePair(startRes.headers.getSetCookie(), 'archon_oauth_state');
        const callbackResponse = await fetch(
          `${baseUrl}/auth/github/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
          {
            redirect: 'manual',
            headers: stateCookie ? { cookie: stateCookie } : {},
          },
        );
        const sessionCookie = extractCookiePair(
          callbackResponse.headers.getSetCookie(),
          'archon_session',
        );
        return { callbackResponse, authorizeUrl, sessionCookie };
      },
      async close(): Promise<void> {
        await web?.close();
        await store.close();
        await mockGithub.close();
        await adminClient.end();
        restorePgPassword();
      },
    };
  } catch (err) {
    await web?.close().catch(() => undefined);
    await store.close().catch(() => undefined);
    await mockGithub.close().catch(() => undefined);
    await adminClient.end().catch(() => undefined);
    restorePgPassword();
    throw err;
  }
}
