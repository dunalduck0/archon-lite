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

async function signInStandin(
  url: string,
  account: string,
): Promise<{ status: number; cookie: string; csrfToken?: string; setCookieHeader: string }> {
  const res = await fetch(`${url}/auth/standin`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({ account }),
  });
  const setCookieHeader = res.headers.get("set-cookie") ?? "";
  const cookie = setCookieHeader.split(";")[0] ?? "";
  const body = (await res.json()) as { csrfToken?: string; error?: string };
  return {
    status: res.status,
    cookie,
    csrfToken: body.csrfToken,
    setCookieHeader,
  };
}

async function createTestIdentity(admittedIds = ["1001", "1002"]): Promise<IdentityStore> {
  const identity = createIdentityStore({
    authMode: "standin",
    cookieSecret: "loopback-auth-test-secret",
    admittedGithubIds: admittedIds,
    ownerGithubId: "1001",
  });
  await identity.migrate();
  return identity;
}

test("Loopback auth: unauthenticated redirect vs API/SSE 401, tampered cookies, and unadmitted outsider 'not admitted'", async () => {
  const identity = await createTestIdentity(["1001"]); // 1/2 slots used -> spare capacity!
  const adapter = createCopilotAdapter({ mode: "offline" });
  const sessions = createSessionStore({ adapter });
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
    const aliceLogin = await signInStandin(url, "1001");
    assert.equal(aliceLogin.status, 200);
    assert.match(aliceLogin.setCookieHeader, /HttpOnly/i);
    assert.match(aliceLogin.setCookieHeader, /SameSite=Lax/i);

    const authedHome = await fetch(`${url}/`, { headers: { Cookie: aliceLogin.cookie } });
    assert.equal(authedHome.status, 200);
    const homeHtml = await authedHome.text();
    assert.match(homeHtml, /Protected Session/);
    assert.match(homeHtml, /alice/);

    // Unadmitted outsider (even with spare capacity 1/2) sees ONLY "not admitted" and 403
    const outsiderRes = await fetch(`${url}/auth/standin`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "account=9001",
    });
    assert.equal(outsiderRes.status, 403);
    const outsiderHtml = await outsiderRes.text();
    assert.match(outsiderHtml, /not admitted/i);
    assert.doesNotMatch(outsiderHtml, /Protected Session/);
    assert.equal(await identity.isAdmitted("9001"), false);
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("Loopback CSRF logout: invalid CSRF leaves access unchanged; valid logout ends only one browser and leaves runs progressing", async () => {
  const identity = await createTestIdentity(["1001", "1002"]);
  const adapter = createCopilotAdapter({ mode: "offline" });
  const sessions = createSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const aliceBrowser1 = await signInStandin(url, "1001");
    const aliceBrowser2 = await signInStandin(url, "1001");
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
  const adapter = createCopilotAdapter({ mode: "offline" });
  const sessions = createSessionStore({ adapter });
  const server = createWebServer({
    identity,
    sessions,
    host: "127.0.0.1",
    port: 0,
    sseAuthCheckIntervalMs: 40,
  });
  const { url } = await server.start();

  try {
    const alice = await signInStandin(url, "1001");
    const bob = await signInStandin(url, "1002");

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
