// C-02 Web over the real server (C-01) and Sessions (C-03) with the C-04 stand-in,
// over loopback HTTP: forms, limits, busy, 404s, request checks and failures.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { connect } from "node:net";
import { after, test } from "node:test";
import { NOTICES, RESTART_NOTICE, RESUME_NOTICE } from "../../src/sessions/sessions.ts";
import type { Sessions } from "../../src/sessions/sessions.ts";
import { escapeHtml } from "../../src/web/html.ts";
import { CONTENT_SECURITY_POLICY, createWebHandler } from "../../src/web/web.ts";
import { leaks } from "../support/hostile.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate } from "../support/scripted-agent.ts";
import type { Gate, ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { request, serveHandler, startFixture } from "../support/server-fixture.ts";
import type { Fixture, HttpResult } from "../support/server-fixture.ts";
import { SCOPES_LINE, sessionCookieHeader, stubIdentity } from "../support/sign-in.ts";

const UUID_PATH = /^\/sessions\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LOST = "There is no session at this address on this server.";

const open: Fixture[] = [];
after(async () => {
  await Promise.all(open.map((f) => f.close()));
});

async function fixture(options: ScriptedAgentOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  open.push(f);
  return f;
}

async function done(f: Fixture): Promise<void> {
  await Promise.all(open.splice(open.indexOf(f), 1).map((x) => x.close()));
}

function assertSafeHeaders(res: HttpResult): void {
  assert.equal(res.headers["content-security-policy"], CONTENT_SECURITY_POLICY);
  assert.equal(res.headers["x-content-type-options"], "nosniff");
  // Not no-referrer: that makes browsers send "Origin: null" on same-site posts, which the Origin check refuses.
  assert.equal(res.headers["referrer-policy"], "same-origin");
}

async function create(f: Fixture, prompt: string): Promise<string> {
  const res = await f.request({ path: "/sessions", form: { prompt } });
  assert.equal(res.status, 303);
  assertSafeHeaders(res);
  const location = String(res.headers.location);
  assert.match(location, UUID_PATH);
  return location;
}

async function page(f: Fixture, path: string): Promise<string> {
  const res = await f.request({ path });
  assert.equal(res.status, 200);
  return res.body;
}

async function idle(f: Fixture, path: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const body = await page(f, path);
    if (runsEnded(body)) return body;
    if (Date.now() > deadline) throw new Error(`${path} did not finish`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function sessionCount(body: string): number {
  return body.match(/<li><a href="\/sessions\//g)?.length ?? 0;
}

test("the empty home page has the New session box and safe headers", async () => {
  const f = await fixture();
  assert.equal(f.url, `http://127.0.0.1:${f.port}`);
  const res = await f.request();
  assert.equal(res.status, 200);
  assertSafeHeaders(res);
  assert.equal(res.headers["content-type"], "text/html; charset=utf-8");
  assert.match(res.body, /<form class="new-session" method="post" action="\/sessions">/);
  assert.match(res.body, /name="prompt"/);
  assert.match(res.body, /No sessions yet\./);
  assert.equal(sessionCount(res.body), 0);
  assert.ok(!/ style=/i.test(res.body) && !/<style/i.test(res.body), "no inline style");
  const scripts = res.body.match(/<script\b[^>]*>[\s\S]*?<\/script>/gi) ?? [];
  assert.deepEqual(scripts, ['<script src="/static/app.js" defer></script>'], "only the external script, no inline script");
  assert.ok(!/\son[a-z]+=/i.test(res.body), "no inline event handlers");
  const css = await f.request({ path: "/static/style.css" });
  assert.equal(css.status, 200);
  assert.equal(css.headers["content-type"], "text/css; charset=utf-8");
  assert.match(css.body, /prefers-color-scheme: dark/, "theme follows the OS");
  assertSafeHeaders(css);
  const js = await f.request({ path: "/static/app.js" });
  assert.equal(js.status, 200);
  assert.equal(js.headers["content-type"], "text/javascript; charset=utf-8");
  assertSafeHeaders(js);
  assert.match(js.body, /new EventSource\(/);
  await done(f);
});

test("the client script sets text only through textContent (A-03)", async () => {
  const source = await readFile(new URL("../../src/web/static/app.js", import.meta.url), "utf8");
  for (const sink of ["innerHTML", "outerHTML", "insertAdjacentHTML", "document.write", "eval(", "new Function", "setAttribute(\"on", "srcdoc"]) {
    assert.ok(!source.includes(sink), `app.js must not use ${sink}`);
  }
  assert.match(source, /textContent/);
});

test("Flow 1–2: create, linked history, follow-up, activity order (forms only)", async () => {
  const f = await fixture();
  const first = await create(f, "First   request\n  with lines");
  const body = await idle(f, first);
  assert.match(body, /<div class="text">First   request\n  with lines<\/div>/, "whitespace kept in history");
  assert.match(body, /<div class="text">Reply to: First   request\n  with lines<\/div>/);
  assert.match(body, /<span class="title">First request with lines<\/span>/, "title collapsed");
  assert.match(body, /<textarea id="reply-prompt"[^>]*required><\/textarea>/, "send box enabled when idle");

  const second = await create(f, "Second");
  await idle(f, second);
  let home = await page(f, "/");
  assert.ok(home.indexOf(second) < home.indexOf(first), "newest activity first");
  assert.match(home, /class="state state-done">Done<\/span> <time datetime="/);

  const res = await f.request({ path: `${first}/messages`, form: { prompt: "Follow-up" } });
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, first);
  const after = await idle(f, first);
  assert.match(after, /Reply to: Follow-up/);
  home = await page(f, "/");
  assert.ok(home.indexOf(first) < home.indexOf(second), "follow-up moves the session to the top");
  const conversations = new Set(f.agent.sent.filter((s) => s.prompt !== "Second").map((s) => s.conversation));
  assert.equal(conversations.size, 1, "follow-up continues the same conversation");
  await done(f);
});

test("titles shorten to 80 characters with an ellipsis", async () => {
  const f = await fixture();
  const path = await create(f, `${"a".repeat(85)}`);
  const body = await idle(f, path);
  assert.match(body, new RegExp(`<span class="title">${"a".repeat(79)}…</span>`));
  await done(f);
});

test("prompt limits: empty 400, over 20,000 characters 413, exactly 20,000 accepted", async () => {
  const f = await fixture();
  for (const prompt of ["", "   \n\t "]) {
    const res = await f.request({ path: "/sessions", form: { prompt } });
    assert.equal(res.status, 400);
    assertSafeHeaders(res);
    assert.match(res.body, /Type a message first\./);
  }
  const missing = await f.request({ path: "/sessions", form: {} });
  assert.equal(missing.status, 400);
  const tooLong = await f.request({ path: "/sessions", form: { prompt: "x".repeat(20_001) } });
  assert.equal(tooLong.status, 413);
  assertSafeHeaders(tooLong);
  assert.match(tooLong.body, /at most 20,000 characters/);
  const huge = await f.request({ path: "/sessions", form: { prompt: "x".repeat(1_100_000) } });
  assert.equal(huge.status, 413);
  assertSafeHeaders(huge);
  assert.equal(sessionCount(await page(f, "/")), 0, "nothing created by rejected prompts");

  const crlf = `${"y".repeat(9_999)}\r\n${"z".repeat(10_000)}`;
  const crlfPath = await create(f, crlf);
  const path = await create(f, "x".repeat(20_000));
  await idle(f, path);
  await idle(f, crlfPath);

  for (const prompt of ["", "x".repeat(20_001)]) {
    const res = await f.request({ path: `${path}/messages`, form: { prompt } });
    assert.equal(res.status, prompt ? 413 : 400);
    assert.match(res.body, /<p class="error" role="alert">/, "error shown beside the box");
  }
  assert.equal(f.agent.sent.length, 2, "rejected follow-ups reach nobody");
  await done(f);
});

/** Posts an oversized body in paced chunks over a raw socket and returns the whole response. */
function slowOversizedPost(port: number, chunked: boolean, cookie: string): Promise<string> {
  const size = 1_100_000;
  const piece = Buffer.alloc(64 * 1024, "x");
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", async () => {
      const length = chunked ? "Transfer-Encoding: chunked" : `Content-Length: ${size + "prompt=".length}`;
      socket.write(
        `POST /sessions HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nCookie: ${sessionCookieHeader(cookie)}\r\n` +
          `Content-Type: application/x-www-form-urlencoded\r\n${length}\r\n\r\n`,
      );
      socket.pause(); // read the answer only after sending, like a client busy uploading
      const frame = (data: Buffer) => (chunked ? Buffer.concat([Buffer.from(`${data.length.toString(16)}\r\n`), data, Buffer.from("\r\n")]) : data);
      socket.write(frame(Buffer.from("prompt=")));
      for (let sent = 0; sent < size && !socket.destroyed; sent += piece.length) {
        socket.write(frame(piece.subarray(0, Math.min(piece.length, size - sent))));
        await new Promise((r) => setTimeout(r, 5));
      }
      if (chunked && !socket.destroyed) socket.write("0\r\n\r\n");
      socket.resume();
    });
    let data = "";
    socket.on("data", (chunk) => (data += chunk.toString()));
    socket.on("close", () => resolve(data));
    socket.on("error", reject);
  });
}

test("an oversized body still gets its 413 answer while the client keeps sending, and nothing is created", async () => {
  const f = await fixture();
  for (const chunked of [false, true]) {
    const raw = await slowOversizedPost(f.port, chunked, f.cookie ?? "");
    assert.match(raw, /^HTTP\/1\.1 413 /, `413 delivered (${chunked ? "chunked" : "Content-Length"})`);
    assert.match(raw, /The request is too large\./);
  }
  assert.equal(sessionCount(await page(f, "/")), 0, "nothing created");
  assert.equal(f.agent.sent.length, 0);
  await done(f);
});

test("refresh shows the latest partial reply with sending enabled; a second tab's send queues behind it, then the final reply (A-04)", async () => {
  const gate: Gate = createGate();
  const f = await fixture({
    reply: (prompt) => (prompt === "slow" ? { deltas: ["Partial ", "<b>text</b>"], hold: gate.promise, final: "Final reply" } : { deltas: ["fast"] }),
  });
  try {
    const slow = await create(f, "slow");
    let body = "";
    const deadline = Date.now() + 5000;
    while (!body.includes("&lt;b&gt;text&lt;/b&gt;")) {
      if (Date.now() > deadline) assert.fail("the partial reply never appeared");
      body = await page(f, slow);
    }
    assert.match(body, /Partial &lt;b&gt;text&lt;\/b&gt;/, "partial reply visible and escaped");
    assert.match(body, /<textarea id="reply-prompt"[^>]*required><\/textarea>/, "sending stays enabled while it runs");
    assert.ok(!/ disabled/.test(body));
    assert.match(body, /<p class="session-status state-running">Running<\/p>/);
    assert.match(await page(f, "/"), /state-running">Running</);

    const queued = await f.request({ path: `${slow}/messages`, form: { prompt: "second tab\nmore lines" } });
    assert.equal(queued.status, 303);
    assertSafeHeaders(queued);
    assert.equal(queued.headers.location, slow);
    assert.ok(!f.agent.sent.some((s) => s.prompt.startsWith("second tab")), "the queued run waits");
    const waiting = await page(f, slow);
    assert.match(waiting, /<section class="queued" aria-label="Queued"><h2>Queued \(1\)<\/h2><ol><li data-run="[0-9a-f-]{36}">second tab<span class="run-state state-queued">Queued<\/span><form class="run-control stop" [^>]*>.*?<\/form><\/li><\/ol><\/section>/, "the first line of each queued run, with Stop");
    assert.ok(waiting.includes("Partial &lt;b&gt;text&lt;/b&gt;"), "the running reply is left alone");

    const other = await create(f, "other");
    assert.match(await idle(f, other), /<div class="text">fast<\/div>/, "another session progresses meanwhile");
    assert.match(await page(f, slow), /Copilot is replying/);
    gate.release();
    const final = await idle(f, slow);
    assert.match(final, /<div class="text">Final reply<\/div>/);
    assert.ok(!final.includes("Partial"), "one final reply replaces the partial");
    assert.ok(final.indexOf("Final reply") < final.indexOf("second tab"), "the queued prompt joins the history when it starts");
    assert.match(final, /<div class="text">fast<\/div>/, "then it ran");
    assert.ok(!final.includes('class="queued"'));
    assert.match(final, /<textarea id="reply-prompt"[^>]*required><\/textarea>/);
  } finally {
    gate.release();
  }
  await done(f);
});

test("404 for unknown and malformed session links and sends; nothing changes", async () => {
  const f = await fixture();
  for (const path of ["/sessions/00000000-0000-4000-8000-000000000000", "/sessions/not-a-uuid", "/sessions/"]) {
    const res = await f.request({ path });
    assert.equal(res.status, 404, path);
    assertSafeHeaders(res);
    assert.ok(res.body.includes(LOST), path);
  }
  const send = await f.request({ path: "/sessions/00000000-0000-4000-8000-000000000000/messages", form: { prompt: "hi" } });
  assert.equal(send.status, 404);
  assert.ok(send.body.includes(LOST));
  const other = await f.request({ path: "/nowhere" });
  assert.equal(other.status, 404);
  assertSafeHeaders(other);
  assert.equal(f.agent.sent.length, 0);
  await done(f);
});

test("Flow 3: after a restart old links and the list keep every session; a cut-off run keeps its text and holds its session (A-11)", async () => {
  const gate = createGate();
  try {
    const f = await fixture({
      reply: (prompt) => (prompt === "slow" ? { deltas: ["Partial <b>bold</b> "], hold: gate.promise, final: "never shown" } : { deltas: [`ok: ${prompt}`] }),
    });
    const older = await create(f, "remember me");
    await idle(f, older);
    const slow = await create(f, "slow");
    const deadline = Date.now() + 5000;
    while (!(await page(f, slow)).includes("Partial")) {
      if (Date.now() > deadline) throw new Error("no partial");
      await new Promise((r) => setTimeout(r, 10));
    }
    await f.restart();
    assert.ok(f.agent.closed === false, "a new adapter serves after the restart");
    gate.release();

    const home = await page(f, "/");
    assert.equal(sessionCount(home), 2);
    assert.ok(home.indexOf(`href="${slow}"`) < home.indexOf(`href="${older}"`), "newest activity first");
    // A run cut off by the restart is recovered by M-22; until then it keeps its text and holds the session.
    assert.match(home, /state-running">Running</);
    const cut = await page(f, slow);
    assert.ok(cut.includes("Partial &lt;b&gt;bold&lt;/b&gt;"), "the partial text, escaped");
    assert.ok(!cut.includes("<b>bold</b>"));
    assert.ok(!cut.includes(RESTART_NOTICE), "not a failed v0.5 turn");
    assert.ok(!cut.includes("never shown"), "the cut-off run's ending is not kept");
    assert.match(await page(f, older), /<div class="text">ok: remember me<\/div>/);

    const resumes = f.sdk.resumes.length;
    assert.equal((await f.request({ path: `${older}/messages`, form: { prompt: "again" } })).status, 303);
    const followUp = await idle(f, older);
    assert.match(followUp, /<div class="text">ok: again<\/div>/);
    assert.ok(!followUp.includes(RESUME_NOTICE), "the saved SDK session resumed");
    assert.equal(f.sdk.resumes.length, resumes + 1);

    assert.equal((await f.request({ path: `${slow}/messages`, form: { prompt: "retry" } })).status, 303, "a cut-off session accepts messages");
    const held = await page(f, slow);
    assert.match(held, /Queued \(1\)/, "queued behind the held run");
    assert.ok(!f.agent.sent.some((s) => s.prompt === "retry"));
    assert.deepEqual(f.logs, [SCOPES_LINE], "only the fixture's sign-in");
    await done(f);
  } finally {
    gate.release();
  }
});

test("Host and Origin checks reject foreign requests before any change (A-01)", async () => {
  const f = await fixture();
  const port = f.port;
  for (const host of ["evil.example", `evil.example:${port}`, `127.0.0.1:${port + 1}`, "127.0.0.1", `[::1]:${port}`]) {
    const get = await f.request({ headers: { Host: host } });
    assert.equal(get.status, 400, host);
    assertSafeHeaders(get);
    const post = await f.request({ path: "/sessions", form: { prompt: "rebinding" }, headers: { Host: host } });
    assert.equal(post.status, 400, host);
  }
  assert.equal((await f.request({ headers: { Host: `localhost:${port}` } })).status, 200);
  assert.equal((await f.request({ headers: { Host: `LOCALHOST:${port}` } })).status, 200);

  for (const origin of ["https://evil.example", "null", `http://127.0.0.1:${port + 1}`, `https://127.0.0.1:${port}`]) {
    const res = await f.request({ path: "/sessions", form: { prompt: "csrf" }, headers: { Origin: origin } });
    assert.equal(res.status, 403, origin);
    assertSafeHeaders(res);
  }
  const fetchSite = await f.request({
    path: "/sessions",
    form: { prompt: "csrf" },
    headers: { Origin: undefined, "Sec-Fetch-Site": "cross-site" },
  });
  assert.equal(fetchSite.status, 403);
  assert.equal(f.agent.sent.length, 0, "no session was created");
  assert.equal(sessionCount(await page(f, "/")), 0);

  const path = await create(f, "mine");
  await idle(f, path);
  const crossSend = await f.request({ path: `${path}/messages`, form: { prompt: "csrf" }, headers: { Origin: "https://evil.example" } });
  assert.equal(crossSend.status, 403);
  assert.equal(f.agent.sent.length, 1, "cross-site follow-up changed nothing");

  const local = await f.request({ path: "/sessions", form: { prompt: "ok" }, headers: { Origin: `http://localhost:${port}`, Host: `localhost:${port}` } });
  assert.equal(local.status, 303);
  const noOrigin = await f.request({ path: "/sessions", form: { prompt: "ok" }, headers: { Origin: undefined } });
  assert.equal(noOrigin.status, 303, "a same-machine client without Origin is allowed");

  const raw = await new Promise<string>((resolve, reject) => {
    const socket = connect(port, "127.0.0.1", () => socket.end("GET / HTTP/1.1\r\nConnection: close\r\n\r\n"));
    let data = "";
    socket.on("data", (chunk) => (data += chunk.toString()));
    socket.on("end", () => resolve(data));
    socket.on("error", reject);
  });
  assert.match(raw, /^HTTP\/1\.1 400/, "a request without Host is rejected");
  await done(f);
});

test("each failure category shows only its fixed notice; partial text survives; sending again works (Flow 3, A-05)", async () => {
  const categories = ["not-signed-in", "network", "model", "unavailable"] as const;
  const f = await fixture({
    openError: (attempt) => (attempt === 1 ? "not-signed-in" : undefined),
    reply: (prompt) => {
      const category = categories.find((c) => prompt === `fail ${c}`);
      return category ? { deltas: ["kept <i>partial</i>"], error: category } : { deltas: [`ok: ${prompt}`] };
    },
  });
  const opening = await create(f, "first opens and fails");
  let body = await idle(f, opening);
  assert.ok(body.includes(NOTICES["copilot-refused"]));
  assert.ok(!leaks(body));
  assert.match(await page(f, "/"), /state-failed">Failed</);
  assert.equal((await f.request({ path: `${opening}/messages`, form: { prompt: "retry" } })).status, 303);
  body = await idle(f, opening);
  assert.match(body, /ok: retry/, "sending again after a failed opening succeeds");

  const bystander = await create(f, "bystander");
  await idle(f, bystander);
  for (const category of categories) {
    const res = await f.request({ path: `${opening}/messages`, form: { prompt: `fail ${category}` } });
    assert.equal(res.status, 303);
    body = await idle(f, opening);
    assert.ok(body.includes(`<div class="text">${escapeHtml(NOTICES[category === "not-signed-in" ? "copilot-refused" : category])}</div>`), category);
    assert.match(body, /kept &lt;i&gt;partial&lt;\/i&gt;/, `${category}: partial survives`);
    assert.ok(!leaks(body), `${category}: no raw error in the page`);
    assert.match(await page(f, "/"), /state-failed">Failed</);
    assert.equal((await f.request({ path: `${opening}/messages`, form: { prompt: `after ${category}` } })).status, 303);
    assert.match(await idle(f, opening), new RegExp(`ok: after ${category}`), `${category}: retry succeeds`);
  }
  const other = await page(f, bystander);
  assert.match(other, /ok: bystander/);
  assert.ok(!other.includes("Notice"), "the other session is unaffected");

  const [signedIn, ...turns] = f.logs;
  assert.equal(signedIn, SCOPES_LINE, "the fixture's sign-in");
  assert.equal(turns.length, 5);
  for (const line of turns) {
    assert.match(line, /^session [0-9a-f-]{36} turn failed: (copilot-refused|network|model|unavailable) \(Error\)$/);
    assert.ok(!leaks(line) && !line.includes("partial") && !line.includes("fail "));
  }
  await done(f);
});

test("an unexpected error returns a generic 500 page; the log holds only the type name (A-05)", async () => {
  const hostile = new RangeError("Bearer ghp_FAKE_TEST_TOKEN_not_a_secret");
  const broken: Sessions = {
    create() {
      throw hostile;
    },
    send() {
      throw hostile;
    },
    list() {
      throw hostile;
    },
    get() {
      throw hostile;
    },
    subscribe() {
      throw hostile;
    },
    load() {
      throw hostile;
    },
    stop() {
      throw hostile;
    },
    resume() {
      throw hostile;
    },
    answer() {
      throw hostile;
    },
    shutdown() {
      throw hostile;
    },
  };
  const logs: string[] = [];
  const stub = stubIdentity();
  const server = await serveHandler(createWebHandler(broken, { identity: stub.identity, log: (line) => logs.push(line) }));
  try {
    for (const options of [{ path: "/" }, { path: "/sessions", form: { prompt: "x" } }, { path: "/events" }]) {
      const res = await request(server.port, { ...options, headers: { Cookie: sessionCookieHeader(stub.cookie) } });
      assert.equal(res.status, 500);
      assert.equal(res.headers["content-security-policy"], CONTENT_SECURITY_POLICY);
      assert.match(res.body, /Something went wrong/);
      assert.ok(!leaks(res.body) && !res.body.includes("RangeError") && !res.body.includes(" at "));
    }
    assert.deepEqual(logs, ["request failed: RangeError", "request failed: RangeError", "request failed: RangeError"]);
  } finally {
    await server.close();
  }
});
