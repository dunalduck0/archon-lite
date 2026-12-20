import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  WITHHELD_CONTENT,
  createSafeLogger,
  parseGithubUserId,
  redactOrWithhold,
  type GithubUserId,
  type LogEntry,
} from '../../../src/shared/index.js';
import type {
  BrowserSessionRecord,
  ConsumedOAuthState,
  CreateBrowserSessionInput,
  CreateOAuthStateInput,
  IdentityStore,
} from '../../../src/storage/index.js';
import { createIdentityService, type GitHubVerifier } from '../../../src/auth/index.js';
import { createWebServer, parseInitialMemberIds, parseSignInEnv } from '../../../src/app/index.js';

function createMemoryIdentityStore(): IdentityStore & {
  removeRosterMemberForTest(id: GithubUserId): void;
} {
  const roster = new Set<number>();
  const states = new Map<
    string,
    { cookieHash: string; codeVerifier: string; returnTo: string; expiresAt: Date; consumed: boolean }
  >();
  const sessions = new Map<
    string,
    { sessionId: string; githubUserId: GithubUserId; githubLogin: string; expiresAt: Date; revoked: boolean }
  >();

  return {
    async ensureSchema(): Promise<void> {
      // No-op for unit double
    },
    async seedInitialRoster(initialMemberIds: readonly [GithubUserId, GithubUserId]): Promise<void> {
      for (const id of initialMemberIds) {
        roster.add(id);
      }
    },
    async isMemberAdmitted(githubUserId: GithubUserId): Promise<boolean> {
      return roster.has(githubUserId);
    },
    async createOAuthState(input: CreateOAuthStateInput): Promise<void> {
      states.set(input.stateHash, {
        cookieHash: input.cookieHash,
        codeVerifier: input.codeVerifier,
        returnTo: input.returnTo,
        expiresAt: input.expiresAt,
        consumed: false,
      });
    },
    async consumeOAuthState(stateHash: string, cookieHash: string): Promise<ConsumedOAuthState | null> {
      const entry = states.get(stateHash);
      if (!entry || entry.consumed || entry.cookieHash !== cookieHash || entry.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      entry.consumed = true;
      return { codeVerifier: entry.codeVerifier, returnTo: entry.returnTo };
    },
    async createBrowserSession(input: CreateBrowserSessionInput): Promise<void> {
      sessions.set(input.cookieHash, {
        sessionId: input.sessionId,
        githubUserId: input.githubUserId,
        githubLogin: input.githubLogin,
        expiresAt: input.expiresAt,
        revoked: false,
      });
    },
    async findActiveBrowserSession(cookieHash: string): Promise<BrowserSessionRecord | null> {
      const entry = sessions.get(cookieHash);
      if (!entry || entry.revoked || entry.expiresAt.getTime() <= Date.now()) {
        return null;
      }
      return {
        sessionId: entry.sessionId,
        githubUserId: entry.githubUserId,
        githubLogin: entry.githubLogin,
        expiresAt: entry.expiresAt.toISOString(),
      };
    },
    async revokeBrowserSession(cookieHash: string): Promise<void> {
      const entry = sessions.get(cookieHash);
      if (entry) entry.revoked = true;
    },
    async close(): Promise<void> {
      // No-op
    },
    removeRosterMemberForTest(id: GithubUserId): void {
      roster.delete(id);
    },
  };
}

function extractCookiePair(setCookieHeaders: readonly string[], name: string): string {
  for (const header of setCookieHeaders) {
    const firstPart = header.split(';')[0]?.trim() ?? '';
    if (firstPart.startsWith(`${name}=`)) {
      return firstPart;
    }
  }
  throw new Error(`Expected Set-Cookie header for ${name}`);
}

describe('M-01: Operator sign-in config and fail-closed redaction', () => {
  it('validates exactly two distinct numeric initial GitHub IDs and rejects invalid values', () => {
    expect(parseInitialMemberIds('1001, 2002')).toEqual([
      parseGithubUserId(1001),
      parseGithubUserId(2002),
    ]);
    expect(() => parseInitialMemberIds('')).toThrow(/ARCHON_INITIAL_MEMBER_IDS/);
    expect(() => parseInitialMemberIds('1001')).toThrow(/exactly two/);
    expect(() => parseInitialMemberIds('1001,1001')).toThrow(/distinct/);
    expect(() => parseInitialMemberIds('1001,alice')).toThrow(/positive numeric/);
    expect(() => parseInitialMemberIds('1001,2002,3003')).toThrow(/exactly two/);
  });

  it('requires https callback URL in production and parses operator config without embedded secrets', () => {
    expect(() =>
      parseSignInEnv({
        NODE_ENV: 'production',
        ARCHON_GITHUB_CLIENT_ID: 'client-id',
        ARCHON_GITHUB_CLIENT_SECRET: 'test-placeholder',
        ARCHON_GITHUB_CALLBACK_URL: 'http://example.com/auth/github/callback',
        ARCHON_INITIAL_MEMBER_IDS: '101,202',
        ARCHON_PG_HOST: '127.0.0.1',
        ARCHON_PG_PORT: '5432',
        ARCHON_PG_USER: 'archon',
        ARCHON_PG_DATABASE: 'archon_lite',
      }),
    ).toThrow(/https:\/\//);

    const parsed = parseSignInEnv({
      NODE_ENV: 'production',
      ARCHON_GITHUB_CLIENT_ID: 'client-id',
      ARCHON_GITHUB_CLIENT_SECRET: 'test-placeholder',
      ARCHON_GITHUB_CALLBACK_URL: 'https://archon.example.test/auth/github/callback',
      ARCHON_INITIAL_MEMBER_IDS: '101,202',
      ARCHON_PG_HOST: '127.0.0.1',
      ARCHON_PG_PORT: '5432',
      ARCHON_PG_USER: 'archon',
      ARCHON_PG_DATABASE: 'archon_lite',
    });
    expect(parsed.signIn.cookieSecure).toBe(true);
    expect(parsed.signIn.initialMemberIds).toEqual([101, 202]);
  });

  it('redacts secret markers and withholds content if redaction fails', () => {
    const secret = 'ghp_1234567890abcdefghijklmnopqrstuv';
    const ok = redactOrWithhold(`upstream rejected token ${secret}`);
    expect(ok.withheld).toBe(false);
    expect(ok.text).not.toContain(secret);
    expect(ok.text).toContain('[REDACTED]');

    const withheld = redactOrWithhold(`secret=${secret}`, () => {
      throw new Error('redactor crashed');
    });
    expect(withheld.withheld).toBe(true);
    expect(withheld.text).toBe(WITHHELD_CONTENT);
    expect(withheld.text).not.toContain(secret);

    const logs: LogEntry[] = [];
    const logger = createSafeLogger(
      (entry) => logs.push(entry),
      () => {
        throw new Error('redactor unavailable');
      },
    );
    logger.error('auth.fail', `failed with ${secret}`);
    expect(logs).toHaveLength(1);
    expect(logs[0]?.withheld).toBe(true);
    expect(logs[0]?.message).toBe(WITHHELD_CONTENT);
    expect(logs[0]?.message).not.toContain(secret);
  });
});

describe('M-01: Admission, sign-in, and redaction boundary (unit)', () => {
  const ALICE_ID = parseGithubUserId(10001);
  const BOB_ID = parseGithubUserId(10002);
  const THIRD_ID = parseGithubUserId(10003);

  it('admits both starting IDs without Copilot/repo scope, denies lookalike/third/unverified/removed, and withholds on redaction failure', async () => {
    const store = createMemoryIdentityStore();
    const logs: LogEntry[] = [];
    const logger = createSafeLogger((entry) => logs.push(entry));

    const codeMap = new Map<string, { id: GithubUserId; login: string }>([
      ['code-alice', { id: ALICE_ID, login: 'alice' }],
      ['code-bob', { id: BOB_ID, login: 'bob' }],
      ['code-lookalike', { id: THIRD_ID, login: 'alice' }],
      ['code-third', { id: THIRD_ID, login: 'charlie' }],
    ]);

    const verifier: GitHubVerifier = {
      async verifyAuthorizationCode({ code }) {
        if (code === 'code-secret-error') {
          throw new Error('GitHub error: Authorization: Bearer ghp_SecretMarker1234567890abcdef');
        }
        const user = codeMap.get(code);
        if (!user) {
          throw new Error('unverified code');
        }
        return { githubUserId: user.id, githubLogin: user.login };
      },
    };

    const identity = createIdentityService({
      config: {
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        callbackUrl: 'http://127.0.0.1/auth/github/callback',
        initialMemberIds: [ALICE_ID, BOB_ID],
        cookieSecure: false,
      },
      store,
      verifier,
      logger,
    });
    await identity.initialize();

    const web = createWebServer({ identity, logger });
    const { baseUrl } = await web.listen(0, '127.0.0.1');

    try {
      // Unauthenticated browser cannot open Sessions
      const anonSessions = await fetch(`${baseUrl}/sessions`, { redirect: 'manual' });
      expect(anonSessions.status).toBe(401);
      expect(await anonSessions.text()).not.toContain('sessions-surface');

      // Helper to complete OAuth start + callback
      const signInWithCode = async (code: string) => {
        const startRes = await fetch(`${baseUrl}/auth/github/start`, { redirect: 'manual' });
        expect(startRes.status).toBe(302);
        const authorizeUrl = new URL(startRes.headers.get('location')!);
        // Verify no Copilot or repository scope is requested
        expect(authorizeUrl.searchParams.get('scope')).toBeNull();
        const state = authorizeUrl.searchParams.get('state')!;
        const stateCookie = extractCookiePair(startRes.headers.getSetCookie(), 'archon_oauth_state');

        return fetch(`${baseUrl}/auth/github/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`, {
          redirect: 'manual',
          headers: { cookie: stateCookie },
        });
      };

      // Both initial admitted IDs reach empty Sessions
      const aliceCb = await signInWithCode('code-alice');
      expect(aliceCb.status).toBe(302);
      expect(aliceCb.headers.get('location')).toBe('/sessions');
      const aliceCookie = extractCookiePair(aliceCb.headers.getSetCookie(), 'archon_session');

      const aliceSessions = await fetch(`${baseUrl}/sessions`, {
        headers: { cookie: aliceCookie },
      });
      expect(aliceSessions.status).toBe(200);
      const aliceBody = await aliceSessions.text();
      expect(aliceBody).toContain('<h1>Sessions</h1>');
      expect(aliceBody).toContain('No sessions yet.');
      expect(aliceBody).toContain('alice');

      const bobCb = await signInWithCode('code-bob');
      expect(bobCb.status).toBe(302);
      const bobCookie = extractCookiePair(bobCb.headers.getSetCookie(), 'archon_session');
      const bobSessions = await fetch(`${baseUrl}/sessions`, {
        headers: { cookie: bobCookie },
      });
      expect(bobSessions.status).toBe(200);
      expect(await bobSessions.text()).toContain('No sessions yet.');

      // Lookalike display name ("alice") with non-admitted ID is denied
      const lookalikeCb = await signInWithCode('code-lookalike');
      expect(lookalikeCb.status).toBe(403);
      expect(await lookalikeCb.text()).not.toContain('sessions-surface');

      // Third account ID is denied
      const thirdCb = await signInWithCode('code-third');
      expect(thirdCb.status).toBe(403);
      expect(await thirdCb.text()).not.toContain('sessions-surface');

      // Unverified callback (bad state) is denied
      const badStateCb = await fetch(`${baseUrl}/auth/github/callback?code=code-alice&state=forged`, {
        redirect: 'manual',
      });
      expect(badStateCb.status).toBe(401);
      expect(await badStateCb.text()).not.toContain('sessions-surface');

      // Secret markers in rejected responses & logs are redacted
      const secretErrCb = await signInWithCode('code-secret-error');
      expect(secretErrCb.status).toBe(500);
      const secretErrBody = await secretErrCb.text();
      expect(secretErrBody).not.toContain('ghp_SecretMarker1234567890abcdef');
      expect(secretErrBody).toContain('[REDACTED]');
      expect(logs.every((l) => !l.message.includes('ghp_SecretMarker1234567890abcdef'))).toBe(true);

      // Removing Alice ONLY from Identity's roster denies her same browser on the next protected request
      store.removeRosterMemberForTest(ALICE_ID);
      const deniedAfterRemoval = await fetch(`${baseUrl}/sessions`, {
        headers: { cookie: aliceCookie },
      });
      expect(deniedAfterRemoval.status).toBe(403);
      expect(await deniedAfterRemoval.text()).not.toContain('sessions-surface');

      // Backslash, dot-segment, or control-character returnTo values fall back to /sessions (no open redirect)
      for (const unsafeReturnTo of [
        '/\\evil.example',
        '/\t/evil.example',
        '/sessions\r\nX-Injected: 1',
        '/.//evil.example',
        '/..//evil.example',
      ]) {
        const startRes = await fetch(
          `${baseUrl}/auth/github/start?returnTo=${encodeURIComponent(unsafeReturnTo)}`,
          { redirect: 'manual' },
        );
        const state = new URL(startRes.headers.get('location')!).searchParams.get('state')!;
        const stateCookie = extractCookiePair(startRes.headers.getSetCookie(), 'archon_oauth_state');
        const cbRes = await fetch(
          `${baseUrl}/auth/github/callback?code=code-bob&state=${encodeURIComponent(state)}`,
          { redirect: 'manual', headers: { cookie: stateCookie! } },
        );
        expect(cbRes.status).toBe(302);
        expect(cbRes.headers.get('location')).toBe('/sessions');
      }
    } finally {
      await web.close();
    }
  });

  it('withholds response and log content when redaction fails on a marked error', async () => {
    const store = createMemoryIdentityStore();
    const secretMarker = 'ghp_ForcedFailRedactionSecret987654321';
    const logs: LogEntry[] = [];
    const failingRedactor = () => {
      throw new Error('redaction engine failure');
    };
    const logger = createSafeLogger((entry) => logs.push(entry), failingRedactor);

    const identity = createIdentityService({
      config: {
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
        callbackUrl: 'http://127.0.0.1/auth/github/callback',
        initialMemberIds: [ALICE_ID, BOB_ID],
        cookieSecure: false,
      },
      store,
      verifier: {
        async verifyAuthorizationCode() {
          throw new Error(`marked failure ${secretMarker}`);
        },
      },
      logger,
      redactor: failingRedactor,
    });
    await identity.initialize();

    const web = createWebServer({ identity, logger, redactor: failingRedactor });
    const { baseUrl } = await web.listen(0, '127.0.0.1');

    try {
      const startRes = await fetch(`${baseUrl}/auth/github/start`, { redirect: 'manual' });
      const state = new URL(startRes.headers.get('location')!).searchParams.get('state')!;
      const stateCookie = extractCookiePair(startRes.headers.getSetCookie(), 'archon_oauth_state');

      const cbRes = await fetch(
        `${baseUrl}/auth/github/callback?code=any&state=${encodeURIComponent(state)}`,
        { redirect: 'manual', headers: { cookie: stateCookie } },
      );
      expect(cbRes.status).toBe(500);
      const body = await cbRes.text();
      expect(body).toContain(WITHHELD_CONTENT);
      expect(body).not.toContain(secretMarker);
      expect(body).not.toContain('sessions-surface');
      expect(logs.some((l) => l.withheld && l.message === WITHHELD_CONTENT)).toBe(true);
      expect(logs.every((l) => !l.message.includes(secretMarker))).toBe(true);
    } finally {
      await web.close();
    }
  });

  it('INV-2: package.json and package-lock.json contain no Archon, Azure, or private feed dependencies', () => {
    const root = process.cwd();
    const pkgRaw = fs.readFileSync(path.join(root, 'package.json'), 'utf8');
    const lockRaw = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    const pkg = JSON.parse(pkgRaw) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const allDeps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    for (const dep of allDeps) {
      expect(dep).not.toMatch(/^@azure\/|^azure-|^msal$|^applicationinsights$/i);
      expect(dep).not.toMatch(/health-futures\/archon/i);
    }
    expect(lockRaw).not.toMatch(/pkgs\.dev\.azure\.com|packagefeedproxy\.microsoft\.io/i);
  });
});
