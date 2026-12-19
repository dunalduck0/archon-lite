import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { WITHHELD_CONTENT, parseGithubUserId } from '../../../src/shared/index.js';
import { createAdmissionTestFixture } from './fixture.js';

describe('M-01: Open Sessions as a verified member (PostgreSQL integration)', () => {
  const ALICE_ID = parseGithubUserId(10001);
  const BOB_ID = parseGithubUserId(10002);
  const THIRD_ID = parseGithubUserId(10003);

  it('admits both starting GitHub IDs to empty Sessions without Copilot/repo grants, rejects lookalike/third/unverified, and denies immediately when removed from Identity roster', async () => {
    const fixture = await createAdmissionTestFixture({
      initialMemberIds: [ALICE_ID, BOB_ID],
    });

    try {
      // Seeded initial two-ID roster in Identity's PostgreSQL table
      expect(await fixture.getRosterMemberIds()).toEqual([10001, 10002]);

      fixture.setMockAccount({
        code: 'code-alice',
        userResponseBody: { id: 10001, login: 'alice', name: 'Alice' },
      });
      fixture.setMockAccount({
        code: 'code-bob',
        userResponseBody: { id: 10002, login: 'bob', name: 'Bob' },
      });
      // Lookalike display name & login matching Alice, but third numeric ID
      fixture.setMockAccount({
        code: 'code-lookalike',
        userResponseBody: { id: 10003, login: 'alice', name: 'Alice' },
      });
      fixture.setMockAccount({
        code: 'code-third',
        userResponseBody: { id: 10003, login: 'charlie', name: 'Charlie' },
      });
      // Unverified / malformed GitHub user response (missing numeric id)
      fixture.setMockAccount({
        code: 'code-unverified',
        userResponseBody: { login: 'alice', name: 'Alice' },
      });
      // Upstream rejection carrying a synthetic secret marker
      const secretMarker = 'ghp_IntegrationSecretMarker9876543210abcd';
      fixture.setMockAccount({
        code: 'code-secret-failure',
        tokenResponseStatus: 401,
        tokenResponseBody: `rejected token ${secretMarker} client_secret=super-secret-value`,
      });

      // 1. Both initial admitted IDs can sign in and reach empty Sessions without Copilot or repo grant
      const aliceSignIn = await fixture.signInAsCode('code-alice');
      expect(aliceSignIn.authorizeUrl.searchParams.get('scope')).toBeNull();
      expect(aliceSignIn.callbackResponse.status).toBe(302);
      expect(aliceSignIn.callbackResponse.headers.get('location')).toBe('/sessions');
      expect(aliceSignIn.sessionCookie).toBeDefined();

      const aliceSessions = await fetch(`${fixture.baseUrl}/sessions`, {
        headers: { cookie: aliceSignIn.sessionCookie! },
      });
      expect(aliceSessions.status).toBe(200);
      const aliceHtml = await aliceSessions.text();
      expect(aliceHtml).toContain('<h1>Sessions</h1>');
      expect(aliceHtml).toContain('No sessions yet.');
      expect(aliceHtml).toContain('alice');
      expect(aliceHtml).not.toMatch(/copilot|repository grant/i);

      const bobSignIn = await fixture.signInAsCode('code-bob');
      expect(bobSignIn.authorizeUrl.searchParams.get('scope')).toBeNull();
      expect(bobSignIn.callbackResponse.status).toBe(302);
      expect(bobSignIn.sessionCookie).toBeDefined();

      const bobSessions = await fetch(`${fixture.baseUrl}/sessions`, {
        headers: { cookie: bobSignIn.sessionCookie! },
      });
      expect(bobSessions.status).toBe(200);
      expect(await bobSessions.text()).toContain('No sessions yet.');

      // 2. Lookalike display name / login cannot grant access
      const lookalikeSignIn = await fixture.signInAsCode('code-lookalike');
      expect(lookalikeSignIn.callbackResponse.status).toBe(403);
      expect(lookalikeSignIn.sessionCookie).toBeUndefined();
      expect(await lookalikeSignIn.callbackResponse.text()).not.toContain('sessions-surface');

      // 3. Third account cannot grant access
      const thirdSignIn = await fixture.signInAsCode('code-third');
      expect(thirdSignIn.callbackResponse.status).toBe(403);
      expect(thirdSignIn.sessionCookie).toBeUndefined();
      expect(await thirdSignIn.callbackResponse.text()).not.toContain('sessions-surface');

      // 4. Unverified GitHub response cannot grant access
      const unverifiedSignIn = await fixture.signInAsCode('code-unverified');
      expect(unverifiedSignIn.callbackResponse.status).toBe(401);
      expect(unverifiedSignIn.sessionCookie).toBeUndefined();
      expect(await unverifiedSignIn.callbackResponse.text()).not.toContain('sessions-surface');

      // 5. Replayed / forged OAuth callback state cannot grant access
      const forgedCallback = await fetch(
        `${fixture.baseUrl}/auth/github/callback?code=code-alice&state=forged-state`,
        { redirect: 'manual' },
      );
      expect(forgedCallback.status).toBe(401);
      expect(await forgedCallback.text()).not.toContain('sessions-surface');

      // 6. Secret markers in rejected responses and logs are redacted
      const secretFailure = await fixture.signInAsCode('code-secret-failure');
      expect(secretFailure.callbackResponse.status).toBe(401);
      const failureHtml = await secretFailure.callbackResponse.text();
      expect(failureHtml).not.toContain(secretMarker);
      expect(failureHtml).not.toContain('super-secret-value');
      expect(failureHtml).not.toContain('sessions-surface');
      expect(failureHtml).toContain('[REDACTED]');
      expect(
        fixture.logs.every(
          (entry) =>
            !entry.message.includes(secretMarker) && !entry.message.includes('super-secret-value'),
        ),
      ).toBe(true);

      // 7. Changing ONLY Identity's isolated PostgreSQL roster denies Alice's same browser on next protected request
      await fixture.removeRosterMemberOnly(ALICE_ID);
      expect(await fixture.getRosterMemberIds()).toEqual([10002]);

      const aliceNextRequest = await fetch(`${fixture.baseUrl}/sessions`, {
        headers: { cookie: aliceSignIn.sessionCookie! },
      });
      expect(aliceNextRequest.status).toBe(403);
      expect(await aliceNextRequest.text()).not.toContain('sessions-surface');

      // Bob remains admitted and unaffected
      const bobStillAllowed = await fetch(`${fixture.baseUrl}/sessions`, {
        headers: { cookie: bobSignIn.sessionCookie! },
      });
      expect(bobStillAllowed.status).toBe(200);
      expect(await bobStillAllowed.text()).toContain('No sessions yet.');
    } finally {
      await fixture.close();
    }
  });

  it('withholds response and log content when redaction fails on a marked error (INV-8)', async () => {
    const secretMarker = 'ghp_WithholdTestSecretMarker1234567890abcd';
    const fixture = await createAdmissionTestFixture({
      initialMemberIds: [ALICE_ID, BOB_ID],
      redactor: () => {
        throw new Error('simulated redaction failure');
      },
    });

    try {
      fixture.setMockAccount({
        code: 'code-marked-fail',
        tokenResponseStatus: 500,
        tokenResponseBody: `upstream error containing ${secretMarker}`,
      });

      const res = await fixture.signInAsCode('code-marked-fail');
      expect(res.callbackResponse.status).toBe(401);
      const html = await res.callbackResponse.text();
      expect(html).toContain(WITHHELD_CONTENT);
      expect(html).not.toContain(secretMarker);
      expect(html).not.toContain('sessions-surface');
      expect(fixture.logs.some((l) => l.withheld && l.message === WITHHELD_CONTENT)).toBe(true);
      expect(fixture.logs.every((l) => !l.message.includes(secretMarker))).toBe(true);
    } finally {
      await fixture.close();
    }
  });

  it('INV-2: verifies clean build/runtime dependencies contain no Archon, Azure, or private feed sources', () => {
    const root = process.cwd();
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const deps = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    for (const dep of deps) {
      expect(dep).not.toMatch(/^@azure\/|^azure-|^msal$|^applicationinsights$/i);
      expect(dep).not.toMatch(/health-futures\/archon/i);
    }
    const lock = fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8');
    expect(lock).not.toMatch(/pkgs\.dev\.azure\.com|packagefeedproxy\.microsoft\.io/i);
    expect(THIRD_ID).toBe(10003);
  });
});
