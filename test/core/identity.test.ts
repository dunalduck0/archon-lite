import assert from "node:assert/strict";
import test from "node:test";
import {
  AdmissionLimitError,
  CsrfError,
  IdentityConfigError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  MissingCredentialError,
  NotAdmittedError,
  SESSION_COOKIE_NAME,
  UnauthorizedError,
  createIdentityStore,
  resolveIdentityConfigFromEnv,
  type CredentialChangeEvent,
} from "../../src/identity/index.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";

test("resolveIdentityConfigFromEnv handles ARCHON_ADMITTED_GITHUB_IDS, explicit ARCHON_OWNER_GITHUB_ID, and rejects standin mode", async () => {
  const fallbackConfig = resolveIdentityConfigFromEnv({
    ARCHON_AUTH_MODE: "device",
    ARCHON_GITHUB_CLIENT_ID: "test-client-id",
    ARCHON_ADMITTED_GITHUB_IDS: "2001, 2002",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/archon",
  });
  const fallbackStore = createIdentityStore({
    ...fallbackConfig,
    backend: createMemoryIdentityBackend(),
  });
  await fallbackStore.migrate();
  assert.equal(fallbackStore.storageMode, "memory");
  assert.equal(await fallbackStore.getOwnerGithubId(), "2001");
  assert.equal(await fallbackStore.getAdmissionCap(), 2);
  assert.equal(await fallbackStore.isAdmitted("2001"), true);
  assert.equal(await fallbackStore.isAdmitted("2002"), true);
  await fallbackStore.dispose();

  const explicitOwnerConfig = resolveIdentityConfigFromEnv({
    ARCHON_AUTH_MODE: "device",
    ARCHON_GITHUB_CLIENT_ID: "test-client-id",
    ARCHON_ADMITTED_GITHUB_IDS: "2001,2002",
    ARCHON_OWNER_GITHUB_ID: "2002",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/archon",
  });
  const explicitOwnerStore = createIdentityStore({
    ...explicitOwnerConfig,
    backend: createMemoryIdentityBackend(),
  });
  await explicitOwnerStore.migrate();
  assert.equal(await explicitOwnerStore.getOwnerGithubId(), "2002");
  const members = await explicitOwnerStore.listMembers();
  assert.equal(members.find((m) => m.githubId === "2002")?.role, "owner");
  assert.equal(members.find((m) => m.githubId === "2001")?.role, "member");
  await explicitOwnerStore.dispose();

  assert.throws(
    () => resolveIdentityConfigFromEnv({ ARCHON_AUTH_MODE: "standin" }),
    IdentityConfigError,
  );
  assert.throws(
    () => resolveIdentityConfigFromEnv({ ARCHON_AUTH_MODE: "github" }),
    IdentityConfigError,
  );
  assert.throws(
    () => resolveIdentityConfigFromEnv({ ARCHON_AUTH_MODE: "bogus" }),
    IdentityConfigError,
  );
});

test("in-memory identity enforces race-safe admission cap at initial 2 and after expansion to 10, owner-only controls, and no self-revocation", async () => {
  const store = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    cookieSecret: "test-secret-key",
    admittedGithubIds: ["1001"],
    ownerGithubId: "1001",
  });
  await store.migrate();

  try {
    assert.equal(await store.getAdmissionCap(), 2);
    assert.equal(await store.isAdmitted("1001"), true);
    assert.equal(await store.isAdmitted("9001"), false);

    // Unadmitted login must NEVER auto-admit even with spare capacity (1/2)
    await assert.rejects(
      () => store.createBrowserSession({ githubId: "9001", login: "eve-outsider", avatarUrl: "" }),
      NotAdmittedError,
    );
    assert.equal(await store.isAdmitted("9001"), false);

    // Competing admissions for the 2nd (last) slot at initial cap 2: exactly one succeeds
    const initialRace = await Promise.allSettled([
      store.admitMember("1001", { githubId: "1002", login: "bob", avatarUrl: "" }),
      store.admitMember("1001", { githubId: "1003", login: "charlie", avatarUrl: "" }),
    ]);
    const initialFulfilled = initialRace.filter((r) => r.status === "fulfilled");
    const initialRejected = initialRace.filter((r) => r.status === "rejected");
    assert.equal(initialFulfilled.length, 1);
    assert.equal(initialRejected.length, 1);
    assert.ok(initialRejected[0]?.reason instanceof AdmissionLimitError);

    const activeAfterCap2 = await store.listMembers();
    assert.equal(activeAfterCap2.length, 2);

    const secondMemberId = activeAfterCap2.find((m) => m.githubId !== "1001")!.githubId;

    // Non-owner cannot admit, change cap, or revoke
    await assert.rejects(
      () => store.admitMember(secondMemberId, { githubId: "1004", login: "dave", avatarUrl: "" }),
      IdentityOwnerError,
    );
    await assert.rejects(() => store.setAdmissionCap(secondMemberId, 5), IdentityOwnerError);
    await assert.rejects(() => store.revokeAdmission(secondMemberId, "1001"), IdentityOwnerError);

    // Owner cannot revoke self
    await assert.rejects(() => store.revokeAdmission("1001", "1001"), IdentityOwnerError);

    // Reject over-limit cap (> 10) and below-active cap (< 2)
    await assert.rejects(() => store.setAdmissionCap("1001", 11), InvalidAdmissionCapError);
    await assert.rejects(() => store.setAdmissionCap("1001", 0), InvalidAdmissionCapError);
    await assert.rejects(() => store.setAdmissionCap("1001", 1), InvalidAdmissionCapError);

    // Expand cap to hard max 10 and fill to 9 active members
    assert.equal(await store.setAdmissionCap("1001", 10), 10);
    for (let i = 3; i <= 9; i += 1) {
      await store.admitMember("1001", {
        githubId: String(2000 + i),
        login: `member-${i}`,
        avatarUrl: "",
      });
    }
    assert.equal((await store.listMembers()).length, 9);

    // Competing admissions for the 10th (final) slot: exactly one succeeds
    const cap10Race = await Promise.allSettled([
      store.admitMember("1001", { githubId: "3001", login: "final-a", avatarUrl: "" }),
      store.admitMember("1001", { githubId: "3002", login: "final-b", avatarUrl: "" }),
    ]);
    assert.equal(cap10Race.filter((r) => r.status === "fulfilled").length, 1);
    const cap10Rejected = cap10Race.filter((r) => r.status === "rejected");
    assert.equal(cap10Rejected.length, 1);
    assert.ok(cap10Rejected[0]?.reason instanceof AdmissionLimitError);
    assert.equal((await store.listMembers()).length, 10);

    // Revoking a member frees a slot and blocks that member
    await store.revokeAdmission("1001", secondMemberId);
    assert.equal(await store.isAdmitted(secondMemberId), false);
    assert.equal((await store.listMembers()).length, 9);
  } finally {
    await store.dispose();
  }
});

test("browser sessions, signed cookie tamper detection, CSRF checks, and independent credential grants", async () => {
  const store = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    cookieSecret: "super-secret-signing-key",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
  });
  await store.migrate();

  try {
    const aliceProfile = {
      githubId: "1001",
      login: "alice",
      avatarUrl: "https://avatars.example.test/alice.png",
    };
    assert.equal(aliceProfile.githubId, "1001");

    const browser1 = await store.createBrowserSession(aliceProfile);
    const browser2 = await store.createBrowserSession(aliceProfile);
    assert.notEqual(browser1.session.sessionId, browser2.session.sessionId);

    const cookie1 = `${SESSION_COOKIE_NAME}=${browser1.cookieValue}`;
    const cookie2 = `${SESSION_COOKIE_NAME}=${browser2.cookieValue}`;

    const verified1 = await store.verifyRequestCookie(cookie1);
    assert.equal(verified1.member.githubId, "1001");

    // Tampered cookie fails with UnauthorizedError
    await assert.rejects(
      () => store.verifyRequestCookie(`${SESSION_COOKIE_NAME}=${browser1.cookieValue}tampered`),
      UnauthorizedError,
    );
    await assert.rejects(() => store.verifyRequestCookie(undefined), UnauthorizedError);

    // CSRF validation
    store.verifyCsrfToken(verified1, browser1.session.csrfToken);
    assert.throws(() => store.verifyCsrfToken(verified1, "wrong-csrf"), CsrfError);
    assert.throws(() => store.verifyCsrfToken(verified1, undefined), CsrfError);

    // Destroying browser 1 leaves browser 2 active
    await store.destroyBrowserSession(browser1.session.sessionId);
    await assert.rejects(() => store.verifyRequestCookie(cookie1), UnauthorizedError);
    const verified2 = await store.verifyRequestCookie(cookie2);
    assert.equal(verified2.sessionId, browser2.session.sessionId);

    // Independent copilotToken and githubToken grants + notifications
    const events: CredentialChangeEvent[] = [];
    const unsubscribe = store.onCredentialChange((e) => events.push(e));

    await store.setCredential("1001", "copilotToken", "cop-secret-1");
    await store.setCredential("1001", "githubToken", "gh-secret-1");
    assert.equal(await store.requireCredential("1001", "copilotToken"), "cop-secret-1");
    assert.equal(await store.requireCredential("1001", "githubToken"), "gh-secret-1");

    // Revoking githubToken must NOT affect copilotToken
    await store.revokeCredential("1001", "githubToken");
    assert.equal(await store.getCredential("1001", "githubToken"), null);
    await assert.rejects(() => store.requireCredential("1001", "githubToken"), MissingCredentialError);
    assert.equal(await store.requireCredential("1001", "copilotToken"), "cop-secret-1");

    assert.deepEqual(events, [
      { githubId: "1001", kind: "copilotToken", action: "set" },
      { githubId: "1001", kind: "githubToken", action: "set" },
      { githubId: "1001", kind: "githubToken", action: "revoked" },
    ]);
    unsubscribe();
  } finally {
    await store.dispose();
  }
});

test("unready PostgreSQL DATABASE_URL rejects migrate() and never falls back to memory", async () => {
  const store = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    databaseUrl: "postgres://postgres:postgres@127.0.0.1:1/nonexistent_db",
    cookieSecret: "test-secret",
    admittedGithubIds: ["1001"],
  });
  assert.equal(store.storageMode, "postgres");
  await assert.rejects(() => store.migrate());
  await store.dispose();
});

test("GitHub OAuth Device Flow: startDeviceFlow, pollDeviceFlow states, token persistence & 8h expiry, and unadmitted rejection", async () => {
  let currentNowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const unadmittedAttempts: string[] = [];
  const fetchCalls: Array<{ url: string; method: string; body?: string }> = [];

  type TokenResponse = { error?: string; access_token?: string; interval?: number; expires_in?: number };
  const tokenQueue: TokenResponse[] = [];
  let userResponse: { id: number; login: string; avatar_url: string } = {
    id: 1001,
    login: "alice-gh",
    avatar_url: "https://avatars.githubusercontent.com/u/1001?v=4",
  };
  let deviceSeq = 0;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : undefined;
    fetchCalls.push({ url, method, ...(body !== undefined ? { body } : {}) });

    if (url === "https://github.com/login/device/code") {
      deviceSeq += 1;
      return new Response(
        JSON.stringify({
          device_code: `secret-device-code-${deviceSeq}`,
          user_code: `ABCD-123${deviceSeq}`,
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }

    if (url === "https://github.com/login/oauth/access_token") {
      const next = tokenQueue.shift() ?? { error: "authorization_pending" };
      return new Response(JSON.stringify(next), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    if (url === "https://api.github.com/user") {
      return new Response(JSON.stringify(userResponse), {
        status: 200,
        headers: { "Content-Type": "application/json", "X-OAuth-Scopes": "repo" },
      });
    }

    if (url === "https://api.github.com/copilot_internal/v2/token") {
      return new Response(JSON.stringify({ token: "tid=mock-copilot-entitlement" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }

    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  // Config defaults to device mode and requires ARCHON_GITHUB_CLIENT_ID + admitted IDs
  assert.throws(
    () => resolveIdentityConfigFromEnv({}),
    IdentityConfigError,
  );
  const deviceCfg = resolveIdentityConfigFromEnv({
    ARCHON_GITHUB_CLIENT_ID: "Iv1.deviceclient123",
    ARCHON_ADMITTED_GITHUB_IDS: "1001,1002",
    ARCHON_OWNER_GITHUB_ID: "1001",
    DATABASE_URL: "postgres://postgres:postgres@127.0.0.1:5432/archon",
  });
  assert.equal(deviceCfg.authMode, "device");
  assert.equal(deviceCfg.githubClientId, "Iv1.deviceclient123");

  const store = createIdentityStore({
    authMode: "device",
    githubClientId: "Iv1.deviceclient123",
    backend: createMemoryIdentityBackend(() => currentNowMs),
    cookieSecret: "device-test-secret",
    admittedGithubIds: ["1001"],
    ownerGithubId: "1001",
    fetch: mockFetch,
    verifyCopilotEntitlement: async () => true,
    now: () => currentNowMs,
    onUnadmittedAttempt: (id) => unadmittedAttempts.push(id),
  });
  await store.migrate();

  try {
    // 1. Start flow — device_code must NEVER be returned to caller
    const flow1 = await store.startDeviceFlow("browser-1");
    assert.equal(flow1.verificationUri, "https://github.com/login/device");
    assert.equal(flow1.userCode, "ABCD-1231");
    assert.equal(flow1.expiresIn, 900);
    assert.equal(flow1.interval, 5);
    assert.equal("deviceCode" in (flow1 as unknown as Record<string, unknown>), false);
    assert.match(fetchCalls[0]?.body ?? "", /client_id=Iv1\.deviceclient123/);
    assert.match(fetchCalls[0]?.body ?? "", /scope=repo\+read%3Auser/);

    // Foreign browser binding is rejected
    await assert.rejects(
      () => store.pollDeviceFlow(flow1.flowId, "wrong-browser"),
      UnauthorizedError,
    );

    // 2. authorization_pending -> slow_down -> authorized
    tokenQueue.push(
      { error: "authorization_pending" },
      { error: "slow_down", interval: 10 },
      { access_token: "ghu_admitted_token_1001", expires_in: 28800 },
    );

    const p1 = await store.pollDeviceFlow(flow1.flowId, "browser-1");
    assert.deepEqual(p1, { status: "pending", interval: 5 });

    // Polling before interval elapses returns pending without hitting GitHub again
    const pRateLimited = await store.pollDeviceFlow(flow1.flowId, "browser-1");
    assert.deepEqual(pRateLimited, { status: "pending", interval: 5 });

    currentNowMs += 5_000;
    const p2 = await store.pollDeviceFlow(flow1.flowId, "browser-1");
    assert.deepEqual(p2, { status: "slow_down", interval: 10 });

    currentNowMs += 10_000;
    const p3 = await store.pollDeviceFlow(flow1.flowId, "browser-1");
    assert.equal(p3.status, "authorized");
    if (p3.status === "authorized") {
      assert.equal(p3.session.member.githubId, "1001");
      assert.equal(p3.session.member.login, "alice-gh");
      assert.equal(p3.session.member.avatarUrl, "https://avatars.githubusercontent.com/u/1001?v=4");
      const verified = await store.verifyRequestCookie(`${SESSION_COOKIE_NAME}=${p3.cookieValue}`);
      assert.equal(verified.member.githubId, "1001");
    }

    // Replaying completed flowId is rejected
    await assert.rejects(
      () => store.pollDeviceFlow(flow1.flowId, "browser-1"),
      UnauthorizedError,
    );

    // Both githubToken and copilotToken are persisted and expire after ~8 hours
    assert.equal(await store.getCredential("1001", "githubToken"), "ghu_admitted_token_1001");
    assert.equal(await store.getCredential("1001", "copilotToken"), "ghu_admitted_token_1001");
    currentNowMs += 8 * 60 * 60 * 1000 + 1000;
    assert.equal(await store.getCredential("1001", "githubToken"), null);
    assert.equal(await store.getCredential("1001", "copilotToken"), null);

    // 3. expired_token and access_denied
    const flowExpired = await store.startDeviceFlow();
    tokenQueue.push({ error: "expired_token" });
    assert.deepEqual(await store.pollDeviceFlow(flowExpired.flowId), { status: "expired" });

    const flowDenied = await store.startDeviceFlow();
    tokenQueue.push({ error: "access_denied" });
    assert.deepEqual(await store.pollDeviceFlow(flowDenied.flowId), { status: "denied" });

    // 4. Unadmitted account: returns not_admitted, retains NO token, logs numeric ID
    const flowUnadmitted = await store.startDeviceFlow();
    userResponse = {
      id: 99999,
      login: "outsider-gh",
      avatar_url: "https://avatars.githubusercontent.com/u/99999?v=4",
    };
    tokenQueue.push({ access_token: "ghu_outsider_secret_token" });
    const unadmittedResult = await store.pollDeviceFlow(flowUnadmitted.flowId);
    assert.deepEqual(unadmittedResult, { status: "not_admitted", githubId: "99999" });
    assert.equal(await store.getCredential("99999", "githubToken"), null);
    assert.equal(await store.getCredential("99999", "copilotToken"), null);
    assert.deepEqual(unadmittedAttempts, ["99999"]);

    // 5. INV-7 admission cap bounds: must be 2..10
    await assert.rejects(() => store.setAdmissionCap("1001", 1), InvalidAdmissionCapError);
    await assert.rejects(() => store.setAdmissionCap("1001", 11), InvalidAdmissionCapError);
    assert.equal(await store.setAdmissionCap("1001", 2), 2);
    assert.equal(await store.setAdmissionCap("1001", 10), 10);
  } finally {
    await store.dispose();
  }
});

test("v2.0 OAuth refresh_token: encrypted at rest, proactive single-flight refresh before expiry, and fail-closed re-auth without fallback", async () => {
  let currentNowMs = Date.parse("2026-12-21T00:00:00.000Z");
  const backend = createMemoryIdentityBackend(() => currentNowMs);
  let refreshCalls = 0;
  let nextRefreshResponse: { status: number; body: Record<string, unknown> } = {
    status: 200,
    body: {
      access_token: "ghu_refreshed_alice_2",
      expires_in: 28800,
      refresh_token: "ghr_rotated_alice_2",
      refresh_token_expires_in: 15897600,
    },
  };

  const mockFetch: typeof globalThis.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/login/device/code")) {
      return new Response(
        JSON.stringify({
          device_code: "dev_refresh_test",
          user_code: "REFR-1234",
          verification_uri: "https://github.com/login/device",
          expires_in: 900,
          interval: 5,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("/login/oauth/access_token")) {
      const bodyStr = typeof init?.body === "string" ? init.body : "";
      const params = new URLSearchParams(bodyStr);
      if (params.get("grant_type") === "refresh_token") {
        refreshCalls += 1;
        return new Response(JSON.stringify(nextRefreshResponse.body), {
          status: nextRefreshResponse.status,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(
        JSON.stringify({
          access_token: "ghu_initial_alice_1",
          expires_in: 28800, // 8 hours
          refresh_token: "ghr_initial_alice_1",
          refresh_token_expires_in: 15897600,
          scope: "repo read:user",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("/user")) {
      return new Response(
        JSON.stringify({
          id: 1001,
          login: "alice",
          avatar_url: "https://avatars.githubusercontent.com/u/1001?v=4",
        }),
        { status: 200, headers: { "content-type": "application/json", "x-oauth-scopes": "repo read:user" } },
      );
    }
    throw new Error(`Unexpected fetch URL: ${url}`);
  };

  const store = createIdentityStore({
    authMode: "device",
    backend,
    cookieSecret: "test-refresh-secret-0123456789abcdef",
    githubClientId: "Ov23lir7EqEd0valI9UY",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
    fetch: mockFetch,
    verifyCopilotEntitlement: async () => true,
    now: () => currentNowMs,
  });

  const events: Array<{ githubId: string; kind: string; action: string }> = [];
  const unsub = store.onCredentialChange((ev) => events.push(ev));

  try {
    await store.migrate();

    // Seed Bob with a legacy plaintext non-expiring gho_ token to verify backwards compatibility & isolation
    await backend.setCredential("1002", "githubToken", "gho_bob_legacy_plaintext", null, null, null);
    assert.equal(await store.getCredential("1002", "githubToken"), "gho_bob_legacy_plaintext");

    // Alice completes device flow receiving expiring ghu_ + ghr_ refresh token
    const flow = await store.startDeviceFlow("b-refresh", "all");
    const poll = await store.pollDeviceFlow(flow.flowId, "b-refresh");
    assert.equal(poll.status, "authorized");

    // Stored values in backend must be encrypted (enc:v1:...), never plaintext!
    const rawGithubRecord = await backend.getCredentialRecord("1001", "githubToken");
    assert.ok(rawGithubRecord);
    assert.ok(rawGithubRecord.token.startsWith("enc:v1:"));
    assert.ok(!rawGithubRecord.token.includes("ghu_initial_alice_1"));
    assert.ok(rawGithubRecord.refreshToken?.startsWith("enc:v1:"));
    assert.ok(!rawGithubRecord.refreshToken?.includes("ghr_initial_alice_1"));

    // Before refresh window: returns initial token without calling refresh endpoint
    assert.equal(await store.requireCredential("1001", "githubToken"), "ghu_initial_alice_1");
    assert.equal(refreshCalls, 0);

    // Advance 7h56m (within 5-minute refresh window before 8h expiry): concurrent calls deduplicate into 1 refresh
    currentNowMs += (8 * 60 - 4) * 60 * 1000;
    const [t1, t2] = await Promise.all([
      store.requireCredential("1001", "githubToken"),
      store.getCredential("1001", "githubToken"),
    ]);
    assert.equal(t1, "ghu_refreshed_alice_2");
    assert.equal(t2, "ghu_refreshed_alice_2");
    assert.equal(refreshCalls, 1);

    // Rotated access & refresh tokens are stored encrypted
    const rotatedRecord = await backend.getCredentialRecord("1001", "githubToken");
    assert.ok(rotatedRecord?.token.startsWith("enc:v1:"));
    assert.ok(rotatedRecord?.refreshToken?.startsWith("enc:v1:"));
    assert.ok(!rotatedRecord?.refreshToken?.includes("ghr_rotated_alice_2"));

    // Advance >8h again and simulate GitHub rejecting the refresh token (bad_refresh_token)
    currentNowMs += 8 * 60 * 60 * 1000 + 60_000;
    nextRefreshResponse = {
      status: 200,
      body: { error: "bad_refresh_token", error_description: "The refresh token passed is incorrect or expired." },
    };

    await assert.rejects(
      () => store.requireCredential("1001", "githubToken"),
      (err: unknown) =>
        err instanceof MissingCredentialError &&
        err.githubId === "1001" &&
        err.kind === "githubToken" &&
        err.needsReauth === true &&
        err.message.includes("new GitHub sign-in is required"),
    );

    // Alice is marked as needing re-auth and her expired token + refresh token are cleared; Bob is untouched (zero fallback)
    const aliceStatus = await store.getCredentialStatus("1001");
    assert.equal(aliceStatus.hasGithubToken, false);
    assert.equal(aliceStatus.githubNeedsReauth, true);
    assert.equal(await backend.getCredentialRecord("1001", "githubToken"), null);
    assert.equal(await store.requireCredential("1002", "githubToken"), "gho_bob_legacy_plaintext");
    assert.ok(events.some((e) => e.githubId === "1001" && e.kind === "githubToken" && e.action === "revoked"));
  } finally {
    unsub();
    await store.dispose();
  }
});
