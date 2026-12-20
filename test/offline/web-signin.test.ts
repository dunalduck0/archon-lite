// C-02 Web behind C-10 Identity (A-01, A-19, A-23), LAN-independent: the real handler, real
// Sessions over the stand-in agent and real Identity against the fake GitHub (C-11), served on
// loopback but configured for a LAN address, so requests name that address in Host and Origin.
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { openIdentity } from "../../src/identity/identity.ts";
import type { Identity } from "../../src/identity/identity.ts";
import { createSessions } from "../../src/sessions/sessions.ts";
import { createFileStore } from "../../src/store/file-store.ts";
import { SIGNIN_FAILED } from "../../src/web/html.ts";
import { CONTENT_SECURITY_POLICY, SESSION_COOKIE, SIGNIN_COOKIE, SIGN_IN_FIRST, createWebHandler } from "../../src/web/web.ts";
import type { FakeGitHub, FakeGitHubUser } from "../support/fake-github.ts";
import { testDataDir } from "../support/isolation.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import { request, serveHandler } from "../support/server-fixture.ts";
import type { HttpResult, RequestOptions } from "../support/server-fixture.ts";
import { OWNER, STRANGER, gitHubSettings, sessionCookieHeader, setCookieOf, signInFlow, startGitHub } from "../support/sign-in.ts";
import type { SignInOptions } from "../support/sign-in.ts";
import { openEvents } from "../support/sse.ts";
import { OWNER_ID } from "../support/store-records.ts";

const LAN = "192.168.1.55";
const COOKIE_FLAGS = "Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax";
const SIGNIN_FLAGS = "Path=/; Max-Age=600; HttpOnly; Secure; SameSite=Lax";
const CLEARED = "Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax";

interface Lan {
  port: number;
  github: FakeGitHub;
  identity: Identity;
  saved: MemoryStore;
  logs: string[];
  sent: () => string[];
  get(options?: RequestOptions): Promise<HttpResult>;
  signIn(options?: SignInOptions): ReturnType<typeof signInFlow>;
}

const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

/** The Web handler for a server configured on 192.168.1.55 (served on loopback), with Identity over the fake GitHub. */
async function lan(users: FakeGitHubUser[] = [OWNER, STRANGER], streamRecheckMs?: number): Promise<Lan> {
  const data = await testDataDir();
  cleanups.push(() => data.remove());
  const github = await startGitHub(users);
  cleanups.push(() => github.close());
  const logs: string[] = [];
  const log = (line: string) => void logs.push(line);
  const agent = createScriptedAgent();
  const saved = createMemoryStore();
  const sessions = createSessions(agent, saved, tokenStub(), { log });
  let handler: ReturnType<typeof createWebHandler> | undefined;
  const server = await serveHandler((req, res) => handler?.(req, res));
  cleanups.push(() => server.close());
  github.redirectUri = `http://${LAN}:${server.port}/auth/github/callback`;
  const store = createFileStore(join(data.dir, "sessions"), { ownerId: OWNER_ID, log });
  const identity = await openIdentity({ dataDir: data.dir, store, github: gitHubSettings(github, LAN, server.port), ownerId: OWNER_ID, log });
  handler = createWebHandler(sessions, { identity, host: LAN, log, ...(streamRecheckMs ? { streamRecheckMs } : {}) });
  return {
    port: server.port,
    github,
    identity,
    saved,
    logs,
    sent: () => agent.sent.map((s) => s.prompt),
    get: (options = {}) => request(server.port, { authority: LAN, ...options }),
    signIn: (options = {}) => signInFlow(server.port, github, options, { authority: LAN }),
  };
}

async function signedIn(l: Lan): Promise<{ cookie: string; headers: { Cookie: string } }> {
  const result = await l.signIn();
  assert.ok(result.cookie, `signed in: ${result.callback.status}`);
  return { cookie: result.cookie, headers: { Cookie: `theme=dark; ${sessionCookieHeader(result.cookie)}` } };
}

function assertSignInPage(res: HttpResult, status: number, error?: string): void {
  assert.equal(res.status, status);
  assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(res.headers["content-security-policy"], CONTENT_SECURITY_POLICY);
  assert.match(res.body, /<form class="signin" method="post" action="\/auth\/github"><button type="submit">Sign in with GitHub<\/button><\/form>/);
  assert.ok(!/<script\b/i.test(res.body), "no script");
  assert.ok(!res.body.includes("sessions"), "no session list");
  if (error) assert.ok(res.body.includes(`<p class="error" role="alert">${error}</p>`));
  else assert.ok(!res.body.includes('role="alert"'));
}

test("off loopback, Host must name the configured address and port; localhost and loopback are foreign (A-01)", async () => {
  const l = await lan();
  for (const host of [`localhost:${l.port}`, `127.0.0.1:${l.port}`, `${LAN}:${l.port + 1}`, LAN, "evil.example"]) {
    for (const path of ["/healthz", "/signin", "/", "/auth/github/callback"]) {
      const res = await l.get({ path, headers: { Host: host } });
      assert.equal(res.status, 400, `${host} ${path}`);
      assert.equal(res.body, "Bad request: unexpected Host.");
    }
    const post = await l.get({ path: "/auth/github", form: {}, headers: { Host: host } });
    assert.equal(post.status, 400, host);
    assert.equal(post.headers["set-cookie"], undefined);
  }
  assert.equal((await l.get({ path: "/healthz", headers: { Host: `${LAN.toUpperCase()}:${l.port}` } })).status, 200);
});

test("without a browser session, pages redirect to /signin, posts and streams get 401, and nothing reaches the agent (A-19)", async () => {
  const l = await lan();
  for (const path of ["/healthz", "/static/style.css", "/static/app.js"]) assert.equal((await l.get({ path })).status, 200, `${path} is open`);
  assertSignInPage(await l.get({ path: "/signin" }), 200);
  for (const path of ["/", "/sessions/00000000-0000-4000-8000-000000000000", "/nowhere", "/healthz/x"]) {
    const res = await l.get({ path });
    assert.equal(res.status, 303, path);
    assert.equal(res.headers.location, "/signin");
  }
  const posts: RequestOptions[] = [
    { path: "/sessions", form: { prompt: "sneak" } },
    { path: "/sessions/00000000-0000-4000-8000-000000000000/messages", form: { prompt: "sneak" } },
    { path: "/signout", form: { form_token: "x" } },
  ];
  for (const options of posts) {
    const res = await l.get(options);
    assert.equal(res.status, 401, options.path);
    assert.equal(res.body, SIGN_IN_FIRST);
  }
  for (const path of ["/events", "/sessions/00000000-0000-4000-8000-000000000000/events"]) {
    const stream = await openEvents(l.port, path, { Host: `${LAN}:${l.port}` });
    await stream.ended;
    assert.equal(stream.status, 401, path);
    assert.equal(stream.raw, SIGN_IN_FIRST);
  }
  for (const cookie of [`${SESSION_COOKIE}=`, `${SESSION_COOKIE}=nope`, `${SESSION_COOKIE}=${"A".repeat(43)}`, `archon_access=${"A".repeat(43)}`]) {
    assert.equal((await l.get({ headers: { Cookie: cookie } })).status, 303, cookie);
  }
  assert.deepEqual(l.sent(), []);
  assert.deepEqual(l.logs, []);
});

test("sign-in: a Secure HttpOnly Lax sign-in cookie, then the owner's session cookie and home; the cookie opens pages, posts and streams", async () => {
  const l = await lan();
  const result = await l.signIn();
  const start = await l.get({ path: "/auth/github", form: {} });
  assert.equal(start.status, 303);
  assert.ok(String(start.headers.location).startsWith(`${l.github.url}/login/oauth/authorize?`));
  assert.equal(setCookieOf(start, SIGNIN_COOKIE)?.attributes, SIGNIN_FLAGS);
  assert.equal(result.callback.status, 303);
  assert.equal(result.callback.headers.location, "/");
  assert.equal(setCookieOf(result.callback, SESSION_COOKIE)?.attributes, COOKIE_FLAGS);
  assert.deepEqual(setCookieOf(result.callback, SIGNIN_COOKIE), { value: "", attributes: CLEARED }, "the sign-in cookie is cleared");

  const cookie = { Cookie: sessionCookieHeader(result.cookie ?? "") };
  const home = await l.get({ headers: cookie });
  assert.equal(home.status, 200);
  assert.match(home.body, /No sessions yet\./);
  assert.match(home.body, /<span class="login">owner-octo<\/span>/);
  const formToken = l.identity.formToken(result.cookie ?? "");
  assert.ok(home.body.includes(`<input type="hidden" name="form_token" value="${formToken}">`));
  assert.equal((await l.get({ path: "/signin", headers: cookie })).headers.location, "/", "signed in: /signin goes home");
  const created = await l.get({ path: "/sessions", form: { prompt: "hello over the LAN" }, headers: cookie });
  assert.equal(created.status, 303);
  const stream = await openEvents(l.port, `${String(created.headers.location)}/events`, { Host: `${LAN}:${l.port}`, ...cookie });
  try {
    assert.equal(stream.status, 200);
    await stream.next((e) => e.event === "snapshot", "the snapshot");
  } finally {
    stream.close();
  }
  assert.deepEqual(l.sent(), ["hello over the LAN"]);
  assert.deepEqual([...l.saved.saved.values()].map((s) => s.authorId), [OWNER_ID], "the session records its author");

  // Cross-site requests are refused before the cookie is even considered.
  for (const origin of ["https://evil.example", "null", `http://127.0.0.1:${l.port}`, `http://${LAN}:${l.port + 1}`]) {
    assert.equal((await l.get({ path: "/sessions", form: { prompt: "csrf" }, headers: { ...cookie, Origin: origin } })).status, 403, origin);
    const begin = await l.get({ path: "/auth/github", form: {}, headers: { Origin: origin } });
    assert.equal(begin.status, 403, `sign-in ${origin}`);
    assert.equal(begin.headers["set-cookie"], undefined);
    assert.equal((await l.get({ path: "/signout", form: { form_token: formToken }, headers: { ...cookie, Origin: origin } })).status, 403);
  }
  assert.ok(l.identity.check(result.cookie), "still signed in");
  assert.deepEqual(l.sent(), ["hello over the LAN"]);
  for (const line of l.logs) assert.ok(!line.includes(result.cookie ?? "-") && !l.github.issuedTokens.some((t) => line.includes(t)));
});

test("a failed or refused callback clears the sign-in cookie: not admitted is 403, anything else 400 with one fixed reason (A-23)", async () => {
  const l = await lan();
  l.github.approver = STRANGER.id;
  const stranger = await l.signIn();
  assert.equal(stranger.callback.status, 403);
  assert.match(stranger.callback.body, /<h1>Not admitted<\/h1>/);
  assert.equal(stranger.cookie, undefined);
  assert.deepEqual(setCookieOf(stranger.callback, SIGNIN_COOKIE), { value: "", attributes: CLEARED });
  l.github.approver = OWNER.id;
  const failures: SignInOptions[] = [
    { deny: true },
    { signinCookie: null },
    { alter: (q) => q.set("state", "forged") },
    { alter: (q) => q.delete("code") },
  ];
  for (const options of failures) {
    const res = await l.signIn(options);
    assertSignInPage(res.callback, 400, SIGNIN_FAILED);
    assert.equal(res.cookie, undefined);
    assert.equal(setCookieOf(res.callback, SIGNIN_COOKIE)?.value, "");
  }
  // A callback that arrives with no sign-in at all.
  assertSignInPage(await l.get({ path: "/auth/github/callback?code=x&state=y" }), 400, SIGNIN_FAILED);
  assert.deepEqual(l.logs, [
    "sign-in not admitted",
    "sign-in failed: denied",
    "sign-in failed: no-pending-sign-in",
    "sign-in failed: state-mismatch",
    "sign-in failed: no-code",
    "sign-in failed: no-pending-sign-in",
  ]);
  assert.deepEqual(l.sent(), []);
});

test("the account menu escapes the login and shows a GitHub avatar only from avatars.githubusercontent.com", async () => {
  const cases: Array<[string, string]> = [
    ["https://avatars.githubusercontent.com/u/4242?v=4", '<img class="avatar" src="https://avatars.githubusercontent.com/u/4242?v=4" alt="" width="24" height="24">'],
    ["https://evil.example/a.png", '<span class="avatar letter" aria-hidden="true">&lt;</span>'],
    ["javascript:alert(1)", '<span class="avatar letter" aria-hidden="true">&lt;</span>'],
    ["", '<span class="avatar letter" aria-hidden="true">&lt;</span>'],
  ];
  for (const [avatar, shown] of cases) {
    const l = await lan([{ id: OWNER_ID, login: "<b>octo</b>", avatar_url: avatar }]);
    const { headers } = await signedIn(l);
    const home = await l.get({ headers });
    assert.ok(home.body.includes(shown), `${avatar}: ${home.body}`);
    assert.ok(home.body.includes('<span class="login">&lt;b&gt;octo&lt;/b&gt;</span>'));
    assert.ok(!home.body.includes("<b>octo"));
    assert.equal(home.headers["content-security-policy"], "default-src 'self'; img-src 'self' https://avatars.githubusercontent.com");
  }
});

test("sign-out needs the page's form token, ends only this browser session, and cuts its open streams", async () => {
  const l = await lan(undefined, 50);
  const a = await signedIn(l);
  const b = await signedIn(l);
  const stream = await openEvents(l.port, "/events", { Host: `${LAN}:${l.port}`, ...a.headers });
  const other = await openEvents(l.port, "/events", { Host: `${LAN}:${l.port}`, ...b.headers });
  try {
    await stream.next((e) => e.event === "snapshot", "the snapshot");
    const forms: Array<Record<string, string>> = [{}, { form_token: "wrong" }, { form_token: l.identity.formToken(b.cookie) }];
    for (const form of forms) {
      const refused = await l.get({ path: "/signout", form, headers: a.headers });
      assert.equal(refused.status, 403, JSON.stringify(form));
      assert.equal(refused.body, "Forbidden: sign out from this site's own page.");
    }
    assert.equal((await l.get({ headers: a.headers })).status, 200, "still signed in");
    const out = await l.get({ path: "/signout", form: { form_token: l.identity.formToken(a.cookie) }, headers: a.headers });
    assert.equal(out.status, 303);
    assert.equal(out.headers.location, "/signin");
    assert.deepEqual(setCookieOf(out, SESSION_COOKIE), { value: "", attributes: CLEARED });
    await stream.ended;
    assert.equal((await l.get({ headers: a.headers })).headers.location, "/signin", "signed out");
    assert.equal((await l.get({ path: "/sessions", form: { prompt: "after" }, headers: a.headers })).status, 401);
    assert.equal((await l.get({ headers: b.headers })).status, 200, "the other browser stays signed in");
    const state = await Promise.race([other.ended.then(() => "ended"), sleep(200).then(() => "open")]);
    assert.equal(state, "open", "the other browser's stream stays open");
  } finally {
    stream.close();
    other.close();
  }
  assert.deepEqual(l.sent(), []);
});
