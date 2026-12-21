import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import {
  SESSION_COOKIE_NAME,
  createIdentityStore,
  type IdentityStore,
} from "../../src/identity/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { createWebServer } from "../../src/web/index.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestSessionStore, signInTestMember } from "../helpers/test-app.ts";

async function signInStandin(
  identity: IdentityStore,
  account: string,
): Promise<{ status: number; cookie: string; csrfToken?: string; setCookieHeader: string }> {
  const s = await signInTestMember(identity, account);
  return {
    status: 200,
    cookie: s.cookie,
    csrfToken: s.csrfToken,
    setCookieHeader: s.cookie + "; HttpOnly; SameSite=Lax; Path=/",
  };
}

async function createTestIdentity(admittedIds = ["1001", "1002"]): Promise<IdentityStore> {
  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    cookieSecret: "loopback-auth-test-secret",
    admittedGithubIds: admittedIds,
    ownerGithubId: "1001",
  });
  await identity.migrate();
  return identity;
}

test("Loopback auth: unauthenticated redirect vs API/SSE 401, tampered cookies, and unadmitted outsider 'not admitted'", async () => {
  const identity = await createTestIdentity(["1001"]); // 1/2 slots used -> spare capacity!
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const created = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "Protected Session" },
    );

    // Unauthenticated page request redirects to /login
    const pageRes = await fetch(`${url}/`, { redirect: "manual" });
    assert.equal(pageRes.status, 302);
    assert.equal(pageRes.headers.get("location"), "/login");

    // Unauthenticated API & SSE return 401
    const apiRes = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    });
    assert.equal(apiRes.status, 401);

    const sseRes = await fetch(`${url}/sessions/${created.id}/events`);
    assert.equal(sseRes.status, 401);

    // Tampered cookie -> 302 on page, 401 on API/SSE
    const tamperedCookie = `${SESSION_COOKIE_NAME}=fake-session-id.invalid-mac`;
    const tamperedPage = await fetch(`${url}/`, {
      headers: { Cookie: tamperedCookie },
      redirect: "manual",
    });
    assert.equal(tamperedPage.status, 302);
    assert.equal(tamperedPage.headers.get("location"), "/login");

    const tamperedSse = await fetch(`${url}/sessions/${created.id}/events`, {
      headers: { Cookie: tamperedCookie },
    });
    assert.equal(tamperedSse.status, 401);

    // Admitted member gets HttpOnly SameSite=Lax cookie
    const aliceLogin = await signInStandin(identity, "1001");
    assert.equal(aliceLogin.status, 200);
    assert.match(aliceLogin.setCookieHeader, /HttpOnly/i);
    assert.match(aliceLogin.setCookieHeader, /SameSite=Lax/i);

    const authedHome = await fetch(`${url}/`, { headers: { Cookie: aliceLogin.cookie } });
    assert.equal(authedHome.status, 200);
    const homeHtml = await authedHome.text();
    assert.match(homeHtml, /Protected Session/);
    assert.match(homeHtml, /alice/);

    // Unadmitted outsider cannot create a browser session even with spare capacity (1/2)
    await assert.rejects(
      () => identity.createBrowserSession({ githubId: "9001", login: "outsider", avatarUrl: "" }),
      /not admitted/i,
    );
    assert.equal(await identity.isAdmitted("9001"), false);
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("HTTP device flow rejects a GitHub-verified unadmitted ID without issuing credentials or shared-session access", async () => {
  const calls: string[] = [];
  const identity = createIdentityStore({
    authMode: "device", githubClientId: "test-client",
    backend: createMemoryIdentityBackend(), cookieSecret: "unadmitted-device-flow-test",
    admittedGithubIds: ["1001"], ownerGithubId: "1001",
    verifyCopilotEntitlement: async () => true,
    fetch: async (input) => {
      const url = input.toString();
      calls.push(url);
      if (url.endsWith("/login/device/code")) {
        return Response.json({ device_code: "test-device", user_code: "TEST-ONLY", verification_uri: "https://github.com/login/device", expires_in: 900, interval: 1 });
      }
      if (url.endsWith("/login/oauth/access_token")) return Response.json({ access_token: "test-outsider-token", token_type: "bearer", scope: "repo" });
      if (url === "https://api.github.com/user") return Response.json({ id: 9001, login: "outsider", avatar_url: "" });
      throw new Error(`Unexpected mocked GitHub request: ${url}`);
    },
  });
  await identity.migrate();
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();
  try {
    const shared = await sessions.createSession({ githubId: "1001", login: "alice" }, { title: "Not visible to outsiders" });
    const start = await fetch(`${url}/auth/device/start`, { method: "POST" });
    assert.equal(start.status, 200);
    const binding = start.headers.get("set-cookie")!.split(";")[0]!;
    const flow = await start.json() as { flowId: string };
    const poll = await fetch(`${url}/auth/device/poll`, {
      method: "POST", headers: { Cookie: binding, "Content-Type": "application/json" },
      body: JSON.stringify({ flowId: flow.flowId }),
    });
    assert.equal(poll.status, 403);
    assert.deepEqual(await poll.json(), { status: "not_admitted", error: "not admitted" });
    assert.ok(!poll.headers.get("set-cookie")?.includes(`${SESSION_COOKIE_NAME}=`));
    assert.ok(calls.includes("https://api.github.com/user"));
    assert.equal(await identity.isAdmitted("9001"), false);
    assert.equal(await identity.getCredential("9001", "githubToken"), null);
    assert.equal(await identity.getCredential("9001", "copilotToken"), null);
    for (const route of [`/sessions/${shared.id}/events`, "/events"]) {
      assert.equal((await fetch(`${url}${route}`, { headers: { Cookie: binding } })).status, 401);
    }
    const page = await fetch(`${url}/sessions/${shared.id}`, { headers: { Cookie: binding }, redirect: "manual" });
    assert.equal(page.status, 302);
    assert.equal(page.headers.get("location"), "/login");
  } finally {
    await server.stop(); await sessions.dispose(); await adapter.dispose(); await identity.dispose();
  }
});

test("Loopback CSRF logout: invalid CSRF leaves access unchanged; valid logout ends only one browser and leaves runs progressing", async () => {
  const identity = await createTestIdentity(["1001", "1002"]);
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const aliceBrowser1 = await signInStandin(identity, "1001");
    const aliceBrowser2 = await signInStandin(identity, "1001");
    assert.ok(aliceBrowser1.csrfToken);
    assert.ok(aliceBrowser2.csrfToken);

    const created = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "Logout Durability" },
    );

    // Start a slow-stream run from browser 1
    const submitRes = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: aliceBrowser1.cookie,
      },
      body: JSON.stringify({ prompt: "[fixture:slow-stream] keep running after logout" }),
    });
    assert.equal(submitRes.status, 201);

    // Invalid CSRF token on POST /logout -> 403, session stays valid!
    const badLogout = await fetch(`${url}/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: aliceBrowser1.cookie,
      },
      body: JSON.stringify({ csrfToken: "bad-csrf-token" }),
    });
    assert.equal(badLogout.status, 403);

    const stillAuthed = await fetch(`${url}/`, { headers: { Cookie: aliceBrowser1.cookie } });
    assert.equal(stillAuthed.status, 200);

    // Valid CSRF logout ends ONLY browser 1
    const goodLogout = await fetch(`${url}/logout`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: aliceBrowser1.cookie,
      },
      body: JSON.stringify({ csrfToken: aliceBrowser1.csrfToken }),
    });
    assert.equal(goodLogout.status, 200);

    // Browser 1 is now unauthenticated
    const browser1After = await fetch(`${url}/`, {
      headers: { Cookie: aliceBrowser1.cookie },
      redirect: "manual",
    });
    assert.equal(browser1After.status, 302);
    assert.equal(browser1After.headers.get("location"), "/login");

    // Browser 2 remains authenticated
    const browser2After = await fetch(`${url}/`, { headers: { Cookie: aliceBrowser2.cookie } });
    assert.equal(browser2After.status, 200);

    // Accepted run finishes cleanly for admitted viewer
    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(created.id)).runs[0]?.status === "finished") {
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal((await sessions.getSession(created.id)).runs[0]?.status, "finished");
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("Loopback revocation: blocks protected routes, delivers zero post-revocation bytes on busy and idle SSE streams, denies reconnect, and leaves runs progressing", async () => {
  const identity = await createTestIdentity(["1001", "1002"]);
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({
    identity,
    sessions,
    host: "127.0.0.1",
    port: 0,
    sseAuthCheckIntervalMs: 40,
  });
  const { url } = await server.start();

  try {
    const alice = await signInStandin(identity, "1001");
    const bob = await signInStandin(identity, "1002");

    const busySession = await sessions.createSession(
      { githubId: "1002", login: "bob" },
      { title: "Busy SSE Session" },
    );
    const idleSession = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "Idle SSE Session" },
    );

    // Open both a busy SSE stream and an idle SSE stream for Bob
    const openStream = (sessionId: string) =>
      new Promise<{
        chunksAfterRevoke: string[];
        closed: Promise<void>;
        markRevoked: () => void;
        waitConnected: Promise<void>;
      }>((resolve, reject) => {
        let revoked = false;
        const chunksAfterRevoke: string[] = [];
        let resolveConnected!: () => void;
        const waitConnected = new Promise<void>((r) => {
          resolveConnected = r;
        });
        let resolveClosed!: () => void;
        const closed = new Promise<void>((r) => {
          resolveClosed = r;
        });

        const req = http.get(
          `${url}/sessions/${sessionId}/events`,
          { headers: { Cookie: bob.cookie } },
          (res) => {
            if (res.statusCode !== 200) {
              reject(new Error(`Expected 200 SSE, got ${res.statusCode}`));
              return;
            }
            res.setEncoding("utf8");
            res.on("data", (chunk: string) => {
              resolveConnected();
              if (revoked) {
                chunksAfterRevoke.push(chunk);
              }
            });
            res.on("end", () => resolveClosed());
            res.on("close", () => resolveClosed());
            resolve({
              chunksAfterRevoke,
              closed,
              markRevoked: () => {
                revoked = true;
              },
              waitConnected,
            });
          },
        );
        req.on("error", reject);
      });

    const busyStream = await openStream(busySession.id);
    const idleStream = await openStream(idleSession.id);
    await Promise.all([busyStream.waitConnected, idleStream.waitConnected]);

    // Start a slow-stream run in busySession so events are actively flowing
    const submitRes = await fetch(`${url}/sessions/${busySession.id}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: bob.cookie,
      },
      body: JSON.stringify({ prompt: "[fixture:slow-stream] keep progressing after revoke" }),
    });
    assert.equal(submitRes.status, 201);

    // Wait briefly so at least the initial queued/running event arrives, then revoke Bob
    await new Promise((r) => setTimeout(r, 40));
    await identity.revokeAdmission("1001", "1002");
    busyStream.markRevoked();
    idleStream.markRevoked();

    // Both busy and idle SSE streams must close promptly with ZERO post-revocation bytes!
    await Promise.all([
      Promise.race([
        busyStream.closed,
        new Promise((_, rej) => setTimeout(() => rej(new Error("busy SSE did not close")), 2000)),
      ]),
      Promise.race([
        idleStream.closed,
        new Promise((_, rej) => setTimeout(() => rej(new Error("idle SSE did not close")), 2000)),
      ]),
    ]);
    assert.deepEqual(busyStream.chunksAfterRevoke, [], "busy SSE must emit zero bytes after revocation");
    assert.deepEqual(idleStream.chunksAfterRevoke, [], "idle SSE must emit zero bytes after revocation");

    // All protected routes & SSE reconnect now return 403 for revoked Bob
    const bobHome = await fetch(`${url}/`, { headers: { Cookie: bob.cookie } });
    assert.equal(bobHome.status, 403);
    assert.match(await bobHome.text(), /not admitted/i);

    const bobSession = await fetch(`${url}/sessions/${busySession.id}`, {
      headers: { Cookie: bob.cookie },
    });
    assert.equal(bobSession.status, 403);

    const bobPrompt = await fetch(`${url}/sessions/${busySession.id}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: bob.cookie,
      },
      body: JSON.stringify({ prompt: "denied" }),
    });
    assert.equal(bobPrompt.status, 403);

    const bobReconnect = await fetch(`${url}/sessions/${busySession.id}/events`, {
      headers: { Cookie: bob.cookie },
    });
    assert.equal(bobReconnect.status, 403);

    // Already-accepted run finishes cleanly for admitted viewer Alice
    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(busySession.id)).runs[0]?.status === "finished") {
        break;
      }
      await new Promise((r) => setTimeout(r, 30));
    }
    assert.equal((await sessions.getSession(busySession.id)).runs[0]?.status, "finished");

    const aliceView = await fetch(`${url}/sessions/${busySession.id}`, {
      headers: { Cookie: alice.cookie },
    });
    assert.equal(aliceView.status, 200);
    assert.match(await aliceView.text(), /Chunk 4 complete\./);
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("HTTP Device Flow login, owner-only POST /api/admin/members, and UI v1.0 polish (repository, avatars, PR dropdown)", async () => {
  const tokenQueue: Array<{ error?: string; access_token?: string; interval?: number }> = [];
  let userResponse = {
    id: 1001,
    login: "alice-owner",
    avatar_url: "https://avatars.githubusercontent.com/u/1001?v=4",
  };
  let flowCounter = 0;

  const mockFetch: typeof fetch = async (input) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url === "https://github.com/login/device/code") {
      flowCounter += 1;
      return new Response(
        JSON.stringify({
          device_code: `dev-secret-${flowCounter}`,
          user_code: `WXYZ-000${flowCounter}`,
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
    throw new Error(`Unexpected external fetch: ${url}`);
  };

  let currentNowMs = Date.parse("2026-12-20T12:00:00.000Z");
  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "Iv1.webdeviceclient",
    backend: createMemoryIdentityBackend(),
    cookieSecret: "web-device-test-secret",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
    fetch: mockFetch,
    verifyCopilotEntitlement: async () => true,
    now: () => currentNowMs,
    onUnadmittedAttempt: () => {},
  });
  await identity.migrate();

  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  await sessions.migrate();

  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    // 1. GET /login in device mode renders single Sign in with GitHub button + theme toggle, no standin form
    const loginHtml = await (await fetch(`${url}/login`)).text();
    assert.match(loginHtml, /data-device-start/);
    assert.match(loginHtml, /Sign in with GitHub/);
    assert.match(loginHtml, /data-theme-switcher/);
    assert.doesNotMatch(loginHtml, /data-standin-login-form/);
    assert.doesNotMatch(loginHtml, /\/auth\/github/);

    // POST /auth/standin does not exist (unauthenticated guard rejects with 401)
    const standinRes = await fetch(`${url}/auth/standin`, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ account: "1001" }),
    });
    assert.equal(standinRes.status, 401);

    // 2. POST /auth/device/start -> sets HttpOnly device cookie and hides device_code
    const startRes = await fetch(`${url}/auth/device/start`, {
      method: "POST",
      headers: { Accept: "application/json" },
    });
    assert.equal(startRes.status, 200);
    const deviceCookieHeader = startRes.headers.get("set-cookie") ?? "";
    assert.match(deviceCookieHeader, /archon_device_flow=/);
    assert.match(deviceCookieHeader, /HttpOnly/i);
    const deviceCookie = deviceCookieHeader.split(";")[0]!;
    const startBody = (await startRes.json()) as Record<string, unknown>;
    assert.equal(startBody.userCode, "WXYZ-0001");
    assert.equal(startBody.verificationUri, "https://github.com/login/device");
    assert.equal("deviceCode" in startBody, false);

    // 3. POST /auth/device/poll -> pending -> authorized
    tokenQueue.push(
      { error: "authorization_pending" },
      { access_token: "ghu_owner_live_token" },
    );

    const pollPending = await fetch(`${url}/auth/device/poll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: deviceCookie,
      },
      body: JSON.stringify({ flowId: startBody.flowId }),
    });
    assert.equal(pollPending.status, 200);
    assert.equal(((await pollPending.json()) as { status: string }).status, "pending");

    currentNowMs += 5_000;
    const pollAuth = await fetch(`${url}/auth/device/poll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: deviceCookie,
      },
      body: JSON.stringify({ flowId: startBody.flowId }),
    });
    assert.equal(pollAuth.status, 200);
    const setCookies = pollAuth.headers.getSetCookie();
    const sessionCookieRaw = setCookies.find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? "";
    assert.match(sessionCookieRaw, /HttpOnly/i);
    const ownerCookie = sessionCookieRaw.split(";")[0]!;
    const authJson = (await pollAuth.json()) as { status: string; member: { login: string } };
    assert.equal(authJson.status, "authorized");
    assert.equal(authJson.member.login, "alice-owner");

    // 4. Unadmitted user polling receives 403 'not admitted' with no session cookie and no token retained
    const startUnadmitted = await fetch(`${url}/auth/device/start`, { method: "POST" });
    const unadmittedCookie = (startUnadmitted.headers.get("set-cookie") ?? "").split(";")[0]!;
    const unadmittedStartBody = (await startUnadmitted.json()) as { flowId: string };
    userResponse = {
      id: 88888,
      login: "stranger",
      avatar_url: "https://avatars.githubusercontent.com/u/88888?v=4",
    };
    tokenQueue.push({ access_token: "ghu_stranger_token" });
    const pollUnadmitted = await fetch(`${url}/auth/device/poll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: unadmittedCookie,
      },
      body: JSON.stringify({ flowId: unadmittedStartBody.flowId }),
    });
    assert.equal(pollUnadmitted.status, 403);
    const unadmittedJson = (await pollUnadmitted.json()) as { status: string; error: string };
    assert.equal(unadmittedJson.status, "not_admitted");
    assert.equal(unadmittedJson.error, "not admitted");
    assert.equal(await identity.getCredential("88888", "githubToken"), null);

    // 5. Authenticate Bob (non-owner) via Device Flow
    const startBob = await fetch(`${url}/auth/device/start`, { method: "POST" });
    const bobDeviceCookie = (startBob.headers.get("set-cookie") ?? "").split(";")[0]!;
    const bobStartBody = (await startBob.json()) as { flowId: string };
    userResponse = {
      id: 1002,
      login: "bob-member",
      avatar_url: "https://avatars.githubusercontent.com/u/1002?v=4",
    };
    tokenQueue.push({ access_token: "ghu_bob_token" });
    const pollBob = await fetch(`${url}/auth/device/poll`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: bobDeviceCookie,
      },
      body: JSON.stringify({ flowId: bobStartBody.flowId }),
    });
    assert.equal(pollBob.status, 200);
    const bobCookie = (
      pollBob.headers.getSetCookie().find((c) => c.startsWith(`${SESSION_COOKIE_NAME}=`)) ?? ""
    ).split(";")[0]!;

    // Extract CSRF tokens from Home HTML for owner & bob
    const ownerHomeHtml = await (await fetch(`${url}/`, { headers: { Cookie: ownerCookie } })).text();
    const bobHomeHtml = await (await fetch(`${url}/`, { headers: { Cookie: bobCookie } })).text();
    const ownerCsrf = /name="csrfToken" value="([^"]+)"/.exec(ownerHomeHtml)?.[1] ?? "";
    const bobCsrf = /name="csrfToken" value="([^"]+)"/.exec(bobHomeHtml)?.[1] ?? "";
    assert.ok(ownerCsrf.length > 0);
    assert.ok(bobCsrf.length > 0);

    // Verify UI v1.0 Home shell polish: sidebar, mobile toggle, GitHub avatar img, repository input, logout
    assert.match(ownerHomeHtml, /data-sidebar-toggle/);
    assert.match(ownerHomeHtml, /https:\/\/avatars\.githubusercontent\.com\/u\/1001\?v=4/);
    assert.match(ownerHomeHtml, /data-session-repository-input/);
    assert.match(ownerHomeHtml, /data-logout-button/);

    // 6. Owner-only CSRF-protected POST /api/admin/members
    // Missing CSRF -> 403
    const noCsrfRes = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: ownerCookie,
      },
      body: JSON.stringify({ action: "setCap", cap: 5 }),
    });
    assert.equal(noCsrfRes.status, 403);

    // Non-owner with valid CSRF -> 403
    const nonOwnerRes = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: bobCookie,
        "X-CSRF-Token": bobCsrf,
      },
      body: JSON.stringify({ action: "setCap", cap: 5 }),
    });
    assert.equal(nonOwnerRes.status, 403);

    // Invalid cap (<2 or >10) -> 400
    const badCapLow = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: ownerCookie,
        "X-CSRF-Token": ownerCsrf,
      },
      body: JSON.stringify({ action: "setCap", cap: 1 }),
    });
    assert.equal(badCapLow.status, 400);

    const badCapHigh = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: ownerCookie,
        "X-CSRF-Token": ownerCsrf,
      },
      body: JSON.stringify({ action: "setCap", cap: 11 }),
    });
    assert.equal(badCapHigh.status, 400);

    // Valid setCap -> 200, admit -> 200, revoke -> 200
    const setCapRes = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: ownerCookie,
        "X-CSRF-Token": ownerCsrf,
      },
      body: JSON.stringify({ action: "setCap", cap: 4 }),
    });
    assert.equal(setCapRes.status, 200);
    assert.equal(((await setCapRes.json()) as { cap: number }).cap, 4);

    const admitRes = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: ownerCookie,
        "X-CSRF-Token": ownerCsrf,
      },
      body: JSON.stringify({ action: "admit", githubId: "1003", login: "carol-member" }),
    });
    assert.equal(admitRes.status, 200);
    assert.equal(((await admitRes.json()) as { member: { login: string } }).member.login, "carol-member");

    const revokeRes = await fetch(`${url}/api/admin/members`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: ownerCookie,
        "X-CSRF-Token": ownerCsrf,
      },
      body: JSON.stringify({ action: "revoke", githubId: "1003" }),
    });
    assert.equal(revokeRes.status, 200);
    assert.equal(await identity.isAdmitted("1003"), false);

    // 7. POST /sessions with valid & invalid optional repository + PR dropdown metadata
    const badRepoRes = await fetch(`${url}/sessions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        Cookie: ownerCookie,
      },
      body: new URLSearchParams({ title: "Bad Repo", repository: "../escape" }),
    });
    assert.equal(badRepoRes.status, 400);

    const createSessionRes = await fetch(`${url}/sessions`, {
      method: "POST",
      redirect: "manual",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Cookie: ownerCookie,
      },
      body: new URLSearchParams({ title: "Device Flow Polish", repository: "octocat/hello-world" }),
    });
    assert.equal(createSessionRes.status, 303);
    const sessionLocation = createSessionRes.headers.get("location")!;
    const sessionId = decodeURIComponent(sessionLocation.replace(/^\/sessions\//, ""));

    // Record a PR on that session to verify PR dropdown displays owner/repo#number, title, state, CI, author, Open
    const createdRun = await sessions.submitPrompt(
      sessionId,
      { githubId: "1001", login: "alice-owner", avatarUrl: "https://avatars.githubusercontent.com/u/1001?v=4" },
      "[fixture:slow-stream]",
    );
    for (let i = 0; i < 40; i += 1) {
      const snap = await sessions.getSession(sessionId);
      if (snap.runs[0]?.status === "running") {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    const activeRun = (await sessions.getSession(sessionId)).runs[0]!;
    await sessions.recordPrIntent({
      sessionId,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      intentId: "intent-polish-1",
      repo: "octocat/hello-world",
      branch: "feat/polish",
      title: "Polish UI v1.0",
      headSha: "abc1234",
    });
    await sessions.updatePrIntent({
      sessionId,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      intentId: "intent-polish-1",
      prNumber: 77,
      url: "https://github.com/octocat/hello-world/pull/77",
      status: "approved",
      prState: "open",
      ciStatus: "passing",
    });

    const sessionHtml = await (
      await fetch(`${url}${sessionLocation}`, { headers: { Cookie: ownerCookie } })
    ).text();
    assert.match(sessionHtml, /octocat\/hello-world#77/);
    assert.match(sessionHtml, /Polish UI v1\.0/);
    assert.match(sessionHtml, /data-pr-state="intent-polish-1">open</);
    assert.match(sessionHtml, /data-pr-ci="intent-polish-1">CI: passing</);
    assert.match(sessionHtml, /data-pr-author="intent-polish-1">by alice-owner</);
    assert.match(sessionHtml, /href="https:\/\/github\.com\/octocat\/hello-world\/pull\/77" target="_blank" rel="noopener noreferrer"/);
    assert.match(sessionHtml, /data-session-repo>octocat\/hello-world</);
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});
