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

test("resolveIdentityConfigFromEnv handles ARCHON_ADMITTED_GITHUB_IDS, explicit ARCHON_OWNER_GITHUB_ID, and first-seed fallback", async () => {
  const fallbackConfig = resolveIdentityConfigFromEnv({
    ARCHON_AUTH_MODE: "standin",
    ARCHON_ADMITTED_GITHUB_IDS: "2001, 2002",
  });
  const fallbackStore = createIdentityStore(fallbackConfig);
  await fallbackStore.migrate();
  assert.equal(fallbackStore.storageMode, "memory");
  assert.equal(await fallbackStore.getOwnerGithubId(), "2001");
  assert.equal(await fallbackStore.getAdmissionCap(), 2);
  assert.equal(await fallbackStore.isAdmitted("2001"), true);
  assert.equal(await fallbackStore.isAdmitted("2002"), true);
  await fallbackStore.dispose();

  const explicitOwnerConfig = resolveIdentityConfigFromEnv({
    ARCHON_AUTH_MODE: "standin",
    ARCHON_ADMITTED_GITHUB_IDS: "2001,2002",
    ARCHON_OWNER_GITHUB_ID: "2002",
  });
  const explicitOwnerStore = createIdentityStore(explicitOwnerConfig);
  await explicitOwnerStore.migrate();
  assert.equal(await explicitOwnerStore.getOwnerGithubId(), "2002");
  const members = await explicitOwnerStore.listMembers();
  assert.equal(members.find((m) => m.githubId === "2002")?.role, "owner");
  assert.equal(members.find((m) => m.githubId === "2001")?.role, "member");
  await explicitOwnerStore.dispose();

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
    authMode: "standin",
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
    authMode: "standin",
    cookieSecret: "super-secret-signing-key",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
  });
  await store.migrate();

  try {
    const aliceProfile = await store.verifyGitHubOAuthCode("alice");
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
    authMode: "standin",
    databaseUrl: "postgres://postgres:postgres@127.0.0.1:1/nonexistent_db",
    cookieSecret: "test-secret",
    admittedGithubIds: ["1001"],
  });
  assert.equal(store.storageMode, "postgres");
  await assert.rejects(() => store.migrate());
  await store.dispose();
});
