// C-02 Web with C-06 Access off loopback (A-01, A-12), LAN-independent: the real handler,
// real Sessions over the stand-in agent and real Access on a temporary folder, served on
// loopback but configured for a LAN address, so requests name that address in Host and Origin.
import assert from "node:assert/strict";
import { readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { ATTEMPT_LIMIT, ATTEMPT_WINDOW_MS, KEY_FILE, TOKEN_LIFETIME_MS, openAccess } from "../../src/access/access.ts";
import type { Access } from "../../src/access/access.ts";
import { createSessions } from "../../src/sessions/sessions.ts";
import { TOKENS_FILE, createFileStore } from "../../src/store/file-store.ts";
import { createWebHandler } from "../../src/web/web.ts";
import { testDataDir } from "../support/isolation.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import { createScriptedAgent } from "../support/scripted-agent.ts";
import { request, serveHandler, startFixture } from "../support/server-fixture.ts";
import type { HttpResult, RequestOptions } from "../support/server-fixture.ts";
import { openEvents } from "../support/sse.ts";

const LAN = "192.168.1.55";
const COOKIE = /^archon_access=([A-Za-z0-9_-]{43}); Path=\/; Max-Age=2592000; HttpOnly; SameSite=Strict$/;

interface Lan {
  port: number;
  access: Access;
  key: string;
  logs: string[];
  clock: { at: number };
  dataDir: string;
  sent: () => string[];
  get(options?: RequestOptions): Promise<HttpResult>;
}

const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
});

/** The Web handler for a server configured on 192.168.1.55, served on loopback; `dataDir` reuses a folder (a restart). */
async function lan(dataDir?: string): Promise<Lan> {
  let dir = dataDir;
  if (dir === undefined) {
    const data = await testDataDir();
    cleanups.push(() => data.remove());
    dir = data.dir;
  }
  const clock = { at: Date.parse("2026-12-20T00:00:00Z") };
  const logs: string[] = [];
  const tokens = createFileStore(join(dir, "sessions"), { now: () => clock.at });
  const access = await openAccess({ dataDir: dir, tokens, now: () => clock.at, log: (line) => logs.push(line) });
  const agent = createScriptedAgent();
  const sessions = createSessions(agent, createMemoryStore(), { log: (line) => logs.push(line) });
  const server = await serveHandler(createWebHandler(sessions, { host: LAN, access, log: (line) => logs.push(line) }));
  cleanups.push(() => server.close());
  const key = (await readFile(access.keyFile, "utf8")).trim();
  return {
    port: server.port,
    access,
    key,
    logs,
    clock,
    dataDir: dir,
    sent: () => agent.sent.map((s) => s.prompt),
    get: (options = {}) => request(server.port, { authority: LAN, ...options }),
  };
}

async function signIn(l: Lan): Promise<string> {
  const res = await l.get({ path: "/access", form: { key: l.key } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, "/");
  const cookie = res.headers["set-cookie"];
  assert.ok(Array.isArray(cookie) && cookie.length === 1, "one cookie");
  const token = COOKIE.exec(cookie[0] ?? "")?.[1];
  assert.ok(token, `cookie attributes: ${cookie[0]}`);
  return token;
}

function assertKeyForm(res: HttpResult, status: number, message?: string): void {
  assert.equal(res.status, status);
  assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
  assert.equal(res.headers["content-security-policy"], "default-src 'self'");
  assert.match(res.body, /<form method="post" action="\/access">/);
  assert.match(res.body, /<input id="key" name="key" type="password"/);
  assert.ok(!/<link\b|<script\b|\/static\//i.test(res.body), "no stylesheet or script: nothing else is open");
  assert.ok(!res.body.includes("sessions"), "no session list");
  if (message) assert.match(res.body, new RegExp(`<p class="error" role="alert">${message}</p>`));
  else assert.ok(!res.body.includes('role="alert"'));
}

test("off loopback, Host must name the configured address and port; localhost and loopback are foreign (A-01)", async () => {
  const l = await lan();
  for (const host of [`localhost:${l.port}`, `127.0.0.1:${l.port}`, `LOCALHOST:${l.port}`, `${LAN}:${l.port + 1}`, LAN, "evil.example", `192.168.1.5:${l.port}`]) {
    for (const path of ["/healthz", "/access", "/"]) {
      const res = await l.get({ path, headers: { Host: host } });
      assert.equal(res.status, 400, `${host} ${path}`);
      assert.equal(res.body, "Bad request: unexpected Host.");
    }
    const post = await l.get({ path: "/access", form: { key: l.key }, headers: { Host: host } });
    assert.equal(post.status, 400, host);
    assert.equal(post.headers["set-cookie"], undefined);
  }
  assert.equal((await l.get({ path: "/healthz", headers: { Host: `${LAN.toUpperCase()}:${l.port}` } })).status, 200);
});

test("health is open: 200 ok without a key", async () => {
  const l = await lan();
  for (const method of ["GET", "HEAD"]) {
    const res = await l.get({ path: "/healthz", method });
    assert.equal(res.status, 200, method);
    assert.equal(res.headers["content-type"], "text/plain; charset=utf-8");
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.body, method === "GET" ? "ok" : "");
  }
});

test("without a valid cookie, pages and assets get the 401 key form, posts and streams 401 text; nothing changes (A-12)", async () => {
  const l = await lan();
  for (const path of ["/", "/static/style.css", "/static/app.js", "/sessions/00000000-0000-4000-8000-000000000000", "/nowhere", "/healthz/x"]) {
    assertKeyForm(await l.get({ path }), 401);
  }
  const form = await l.get({ path: "/access" });
  assertKeyForm(form, 200);
  assert.match(form.body, /<title>Enter access key · Archon-Lite<\/title>/);

  for (const options of [
    { path: "/sessions", form: { prompt: "sneak" } },
    { path: "/sessions/00000000-0000-4000-8000-000000000000/messages", form: { prompt: "sneak" } },
  ]) {
    const res = await l.get(options);
    assert.equal(res.status, 401, options.path);
    assert.equal(res.headers["content-type"], "text/plain; charset=utf-8");
    assert.equal(res.body, "Enter the access key first: open /access.");
  }
  for (const path of ["/events", "/sessions/00000000-0000-4000-8000-000000000000/events"]) {
    const stream = await openEvents(l.port, path, { Host: `${LAN}:${l.port}` });
    await stream.ended;
    assert.equal(stream.status, 401, path);
    assert.equal(stream.raw, "Enter the access key first: open /access.");
  }
  for (const cookie of ["archon_access=", "archon_access=nope", `archon_access=${"A".repeat(43)}`, `other=${l.key}`, `archon_access=${l.key}`]) {
    assert.equal((await l.get({ headers: { Cookie: cookie } })).status, 401, cookie);
  }
  assert.deepEqual(l.sent(), [], "no prompt reached the agent");
  await assert.rejects(stat(join(l.dataDir, TOKENS_FILE)), { code: "ENOENT" });
  assert.deepEqual(l.logs, []);
});

test("the right key sets the archon_access cookie and redirects home; the cookie opens pages, posts and streams", async () => {
  const l = await lan();
  const wrong = await l.get({ path: "/access", form: { key: "not it" } });
  assertKeyForm(wrong, 401, "That key is not right.");
  assert.equal(wrong.headers["set-cookie"], undefined);
  const missing = await l.get({ path: "/access", form: {} });
  assertKeyForm(missing, 401, "That key is not right.");

  const token = await signIn(l);
  const cookie = { Cookie: `theme=dark; archon_access=${token}` };
  const home = await l.get({ headers: cookie });
  assert.equal(home.status, 200);
  assert.match(home.body, /No sessions yet\./);
  assert.equal((await l.get({ path: "/static/app.js", headers: cookie })).status, 200);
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
  assert.equal((await l.get({ path: "/access", headers: cookie })).status, 200, "the key form stays reachable");

  // Cross-site requests are refused before the cookie is even considered.
  for (const origin of ["https://evil.example", "null", `http://127.0.0.1:${l.port}`, `http://localhost:${l.port}`, `http://${LAN}:${l.port + 1}`]) {
    const res = await l.get({ path: "/sessions", form: { prompt: "csrf" }, headers: { ...cookie, Origin: origin } });
    assert.equal(res.status, 403, origin);
    const login = await l.get({ path: "/access", form: { key: l.key }, headers: { Origin: origin } });
    assert.equal(login.status, 403, `login ${origin}`);
    assert.equal(login.headers["set-cookie"], undefined);
  }
  const crossStream = await openEvents(l.port, "/events", { Host: `${LAN}:${l.port}`, Origin: "https://evil.example", ...cookie });
  await crossStream.ended;
  assert.equal(crossStream.status, 403);
  assert.deepEqual(l.sent(), ["hello over the LAN"]);
  assert.ok(!l.logs.some((line) => line.includes(token) || line.includes(l.key)), "logs hold no key or token");
});

test("ten wrong keys from any clients get 401; then even the right key gets 429 until the minute passes", async () => {
  const l = await lan();
  for (let i = 0; i < ATTEMPT_LIMIT; i++) {
    // Separate connections, as from different clients: the limit is server-wide.
    assertKeyForm(await l.get({ path: "/access", form: { key: `guess ${i}` } }), 401, "That key is not right.");
  }
  for (const key of [l.key, "guess"]) {
    const limited = await l.get({ path: "/access", form: { key } });
    assertKeyForm(limited, 429, "Too many attempts. Wait a minute.");
    assert.equal(limited.headers["set-cookie"], undefined);
  }
  l.clock.at += ATTEMPT_WINDOW_MS;
  await signIn(l);
  assert.deepEqual(l.logs, []);
});

test("an expired cookie, or one revoked by deleting the tokens file before a restart, gets the key form again", async () => {
  const l = await lan();
  const token = await signIn(l);
  const cookie = { Cookie: `archon_access=${token}` };
  assert.equal((await l.get({ headers: cookie })).status, 200);
  l.clock.at += TOKEN_LIFETIME_MS;
  assertKeyForm(await l.get({ headers: cookie }), 401);
  l.clock.at -= TOKEN_LIFETIME_MS;
  assert.equal((await l.get({ headers: cookie })).status, 200);
  const kept = await lan(l.dataDir);
  assert.equal((await kept.get({ headers: cookie })).status, 200, "the cookie survives a restart");
  await rm(join(l.dataDir, TOKENS_FILE));
  const restarted = await lan(l.dataDir);
  assertKeyForm(await restarted.get({ headers: cookie }), 401);
});

test("Web refuses to serve a non-loopback address without Access", () => {
  const sessions = createSessions(createScriptedAgent(), createMemoryStore());
  assert.throws(() => createWebHandler(sessions, { host: LAN }), /Access/);
});

test("on loopback no key is needed: /access redirects home and no key file is created", async (t) => {
  const f = await startFixture();
  t.after(() => f.close());
  for (const options of [{ path: "/access" }, { path: "/access", form: { key: "anything" } }]) {
    const res = await f.request(options);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, "/");
    assert.equal(res.headers["set-cookie"], undefined);
  }
  assert.equal((await f.request({ path: "/healthz" })).body, "ok");
  assert.equal((await f.request()).status, 200);
  await assert.rejects(stat(join(f.dataDir, KEY_FILE)), { code: "ENOENT" });
  await assert.rejects(stat(join(f.dataDir, TOKENS_FILE)), { code: "ENOENT" });
});
