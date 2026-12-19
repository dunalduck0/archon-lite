import http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHubOAuthClient, IdentityStore } from '../../src/identity/index.js';
import {
  WITHHELD_PLACEHOLDER,
  createRedactedLogger,
  redactForOutput,
  type RedactedLogEntry,
} from '../../src/redaction/index.js';
import { OAUTH_STATE_COOKIE_NAME, createAppServer } from '../../src/web/index.js';

const SEEDED_GITHUB_TOKEN = 'gho_SeededTestToken0123456789ABCDEFGH';
const SEEDED_CLIENT_SECRET = 'super_secret_oauth_client_value_987654';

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

describe('INV-8 redaction gate', () => {
  const servers: http.Server[] = [];

  afterEach(async () => {
    for (const s of servers.splice(0)) {
      await new Promise<void>((resolve) => s.close(() => resolve()));
    }
  });

  it('redacts seeded tokens, headers, OAuth query params, and session cookies in outputs and logs', () => {
    const raw = [
      `Authorization: Bearer ${SEEDED_GITHUB_TOKEN}`,
      `url=https://github.com/login/oauth/access_token?client_secret=${SEEDED_CLIENT_SECRET}&code=oauth_code_123`,
      'Cookie: archon_session=raw_session_token_value',
    ].join('\n');

    const outcome = redactForOutput(raw);
    expect(outcome.ok).toBe(true);
    expect(outcome.withheld).toBe(false);
    expect(outcome.output).not.toContain(SEEDED_GITHUB_TOKEN);
    expect(outcome.output).not.toContain(SEEDED_CLIENT_SECRET);
    expect(outcome.output).not.toContain('raw_session_token_value');
    expect(outcome.output).toContain('[REDACTED]');

    const entries: RedactedLogEntry[] = [];
    const logger = createRedactedLogger((entry) => entries.push(entry));
    logger.error('auth.error', `OAuth failed with token ${SEEDED_GITHUB_TOKEN}`);

    expect(entries).toHaveLength(1);
    expect(entries[0]!.message).not.toContain(SEEDED_GITHUB_TOKEN);
    expect(entries[0]!.message).toContain('[REDACTED]');
  });

  it('fails closed and withholds content when redaction throws or returns invalid output', () => {
    const throwingOutcome = redactForOutput(`secret=${SEEDED_GITHUB_TOKEN}`, {
      transform: () => {
        throw new Error('redactor crashed');
      },
    });
    expect(throwingOutcome.ok).toBe(false);
    expect(throwingOutcome.withheld).toBe(true);
    expect(throwingOutcome.output).toBe(WITHHELD_PLACEHOLDER);
    expect(throwingOutcome.output).not.toContain(SEEDED_GITHUB_TOKEN);

    const invalidReturnOutcome = redactForOutput(`secret=${SEEDED_GITHUB_TOKEN}`, {
      transform: () => null as unknown as string,
    });
    expect(invalidReturnOutcome.ok).toBe(false);
    expect(invalidReturnOutcome.withheld).toBe(true);
    expect(invalidReturnOutcome.output).toBe(WITHHELD_PLACEHOLDER);

    const entries: RedactedLogEntry[] = [];
    const logger = createRedactedLogger((entry) => entries.push(entry), {
      transform: () => {
        throw new Error('log redactor crashed');
      },
    });
    logger.error('auth.error', `raw ${SEEDED_GITHUB_TOKEN}`);

    expect(entries).toHaveLength(1);
    expect(entries[0]!.message).toBe(WITHHELD_PLACEHOLDER);
    expect(entries[0]!.message).not.toContain(SEEDED_GITHUB_TOKEN);
  });

  it('redacts seeded tokens on the sign-in error path and withholds on forced redaction failure', async () => {
    const fakeStore = {
      consumeOAuthState: async () => true,
    } as unknown as IdentityStore;

    const failingOAuth: GitHubOAuthClient = {
      buildAuthorizeUrl: (state) => `https://github.example/authorize?state=${state}`,
      exchangeCodeForToken: async () => {
        throw new Error(
          `Upstream failure echoing token ${SEEDED_GITHUB_TOKEN} and client_secret=${SEEDED_CLIENT_SECRET}`,
        );
      },
      fetchVerifiedAccount: async () => {
        throw new Error('unreachable');
      },
    };

    // 1. Positive case: seeded token redacted in both logs and HTTP response.
    const normalLogs: RedactedLogEntry[] = [];
    const normalServer = createAppServer({
      identityStore: fakeStore,
      oauthClient: failingOAuth,
      logger: createRedactedLogger((entry) => normalLogs.push(entry)),
    });
    servers.push(normalServer);
    const normalBaseUrl = await listenEphemeral(normalServer);

    const normalRes = await fetch(
      `${normalBaseUrl}/auth/github/callback?code=abc&state=state123`,
      {
        headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=state123` },
        redirect: 'manual',
      },
    );
    const normalBody = await normalRes.text();

    expect(normalRes.status).toBe(502);
    expect(normalBody).not.toContain(SEEDED_GITHUB_TOKEN);
    expect(normalBody).not.toContain(SEEDED_CLIENT_SECRET);
    expect(normalBody).toContain('[REDACTED]');
    expect(normalLogs.some((e) => e.message.includes('[REDACTED]'))).toBe(true);
    expect(normalLogs.every((e) => !e.message.includes(SEEDED_GITHUB_TOKEN))).toBe(true);
    expect(normalLogs.every((e) => !e.message.includes(SEEDED_CLIENT_SECRET))).toBe(true);

    // 2. Negative case: forced redaction failure withholds content in logs and response.
    const failClosedOptions = {
      transform: (): string => {
        throw new Error('forced redaction failure');
      },
    };
    const withheldLogs: RedactedLogEntry[] = [];
    const withheldServer = createAppServer({
      identityStore: fakeStore,
      oauthClient: failingOAuth,
      logger: createRedactedLogger((entry) => withheldLogs.push(entry), failClosedOptions),
      redactionOptions: failClosedOptions,
    });
    servers.push(withheldServer);
    const withheldBaseUrl = await listenEphemeral(withheldServer);

    const withheldRes = await fetch(
      `${withheldBaseUrl}/auth/github/callback?code=abc&state=state123`,
      {
        headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=state123` },
        redirect: 'manual',
      },
    );
    const withheldBody = await withheldRes.text();

    expect(withheldBody).toBe(WITHHELD_PLACEHOLDER);
    expect(withheldBody).not.toContain(SEEDED_GITHUB_TOKEN);
    expect(withheldBody).not.toContain(SEEDED_CLIENT_SECRET);
    expect(withheldLogs).toHaveLength(1);
    expect(withheldLogs[0]!.message).toBe(WITHHELD_PLACEHOLDER);
    expect(withheldLogs[0]!.message).not.toContain(SEEDED_GITHUB_TOKEN);
  });

  it('redacts JSON secret fields and &-delimited OAuth params before HTML escaping on sign-in error', async () => {
    const fakeStore = {
      consumeOAuthState: async () => true,
    } as unknown as IdentityStore;
    const jsonSecret = 'json_client_secret_987654321';
    const jsonAccessToken = 'opaque_access_token_123456789';
    const queryCode = 'oauth_code_secret_555555';
    const queryToken = 'opaque_query_token_666666';

    const failingOAuth: GitHubOAuthClient = {
      buildAuthorizeUrl: (state) => `https://github.example/authorize?state=${state}`,
      exchangeCodeForToken: async () => {
        throw new Error(
          `GitHub token exchange failed (400): {"client_secret":"${jsonSecret}","access_token":"${jsonAccessToken}"} https://github.example/cb?state=1&code=${queryCode}&token=${queryToken}`,
        );
      },
      fetchVerifiedAccount: async () => {
        throw new Error('unreachable');
      },
    };

    const logs: RedactedLogEntry[] = [];
    const server = createAppServer({
      identityStore: fakeStore,
      oauthClient: failingOAuth,
      logger: createRedactedLogger((entry) => logs.push(entry)),
    });
    servers.push(server);
    const baseUrl = await listenEphemeral(server);

    const res = await fetch(`${baseUrl}/auth/github/callback?code=abc&state=state123`, {
      headers: { Cookie: `${OAUTH_STATE_COOKIE_NAME}=state123` },
      redirect: 'manual',
    });
    const body = await res.text();

    expect(res.status).toBe(502);
    for (const secret of [jsonSecret, jsonAccessToken, queryCode, queryToken]) {
      expect(body).not.toContain(secret);
      expect(logs.every((e) => !e.message.includes(secret))).toBe(true);
    }
    expect(body).toContain('[REDACTED]');
  });
});
