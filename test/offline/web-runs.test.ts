// C-02 admission over HTTP (M-19): every send form carries a request ID, a double POST is one run
// and the same 303, missing, malformed and reused IDs are refused with nothing done, and during a
// database outage sends are refused with the draft kept while health, pages and the cookie keep
// working; queued runs and waiting for capacity show without disabling sends (Flows 4.5, 5, 8;
// A-04, A-18, A-30, A-34).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { RELOAD_AND_SEND, REQUEST_REUSED, STORE_UNAVAILABLE } from "../../src/web/web.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate } from "../support/scripted-agent.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions, HttpResult } from "../support/server-fixture.ts";
import { waitFor } from "../support/wait.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function fixture(t: TestContext, options: FixtureOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  t.after(() => f.close());
  return f;
}

const sessionCount = (body: string) => body.match(/<li><a href="\/sessions\//g)?.length ?? 0;
const requestIdOf = (body: string, action: string) => new RegExp(`action="${action}"><input type="hidden" name="requestId" value="([^"]*)">`).exec(body)?.[1];
const alertOf = (body: string) => /<p class="error" role="alert">([^<]*)<\/p>/.exec(body)?.[1];

async function page(f: Fixture, path: string): Promise<string> {
  const res = await f.request({ path });
  assert.equal(res.status, 200, path);
  return res.body;
}

async function ended(f: Fixture, path: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const body = await page(f, path);
    if (runsEnded(body)) return body;
    if (Date.now() > deadline) throw new Error(`${path} did not finish`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function created(res: HttpResult): string {
  assert.equal(res.status, 303);
  return String(res.headers.location);
}

test("every send form carries a fresh random request ID; a double POST is one run and the same 303 (A-30)", async (t) => {
  const f = await fixture(t);
  const home = await page(f, "/");
  const first = requestIdOf(home, "/sessions");
  assert.match(String(first), UUID);
  assert.notEqual(requestIdOf(await page(f, "/"), "/sessions"), first, "each page gets its own");

  const form = { prompt: "only once", requestId: String(first) };
  const [a, b] = await Promise.all([f.request({ path: "/sessions", form }), f.request({ path: "/sessions", form })]);
  const path = created(a);
  assert.equal(created(b), path, "the repeat goes to the original session");
  assert.equal(created(await f.request({ path: "/sessions", form })), path, "so does a later repeat");
  const body = await ended(f, path);
  assert.equal(sessionCount(body), 1, "one session");
  assert.equal(f.agent.sent.filter((s) => s.prompt === "only once").length, 1, "one execution");
  assert.match(String(requestIdOf(body, `${path}/messages`)), UUID);

  const send = { prompt: "follow-up", requestId: randomUUID() };
  const replies = await Promise.all([1, 2, 3].map(() => f.request({ path: `${path}/messages`, form: send })));
  for (const res of replies) assert.equal(created(res), path);
  const after = await ended(f, path);
  assert.equal(after.split("<div class=\"text\">follow-up</div>").length - 1, 1, "one prompt in the history");
  assert.equal(f.agent.sent.filter((s) => s.prompt === "follow-up").length, 1, "one execution");
});

test("a missing or malformed request ID is 400 and a reused one with other content is 409; nothing is done (A-30)", async (t) => {
  const f = await fixture(t);
  for (const requestId of [undefined, "", "not-a-uuid", "AAAAAAAA-BBBB-4CCC-8DDD-EEEEEEEEEEEE", `${randomUUID()}x`]) {
    const res = await f.request({ path: "/sessions", form: { prompt: "hello", requestId } });
    assert.equal(res.status, 400, String(requestId));
    assert.equal(alertOf(res.body), RELOAD_AND_SEND);
    assert.match(String(requestIdOf(res.body, "/sessions")), UUID, "a new ID to send again with");
  }
  assert.equal(sessionCount(await page(f, "/")), 0, "nothing created");

  const requestId = randomUUID();
  const path = created(await f.request({ path: "/sessions", form: { prompt: "original", requestId } }));
  await ended(f, path);
  for (const form of [{ prompt: "changed", requestId }, { prompt: "original", requestId, repository: "c1-fixture/demo" }]) {
    const res = await f.request({ path: "/sessions", form });
    assert.equal(res.status, 409, form.prompt);
    assert.equal(alertOf(res.body), REQUEST_REUSED);
  }
  const reused = await f.request({ path: `${path}/messages`, form: { prompt: "other", requestId } });
  assert.equal(reused.status, 409, "the same ID for a send with other content");
  assert.equal(alertOf(reused.body), REQUEST_REUSED);
  assert.notEqual(requestIdOf(reused.body, `${path}/messages`), requestId, "the page offers a new ID");
  for (const requestId of [undefined, "x".repeat(37)]) {
    const res = await f.request({ path: `${path}/messages`, form: { prompt: "more", requestId } });
    assert.equal(res.status, 400);
    assert.equal(alertOf(res.body), RELOAD_AND_SEND);
  }
  assert.equal(sessionCount(await page(f, "/")), 1);
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["original"], "no extra work");
  // The same ID from the same browser with the same content is still the original.
  assert.equal(created(await f.request({ path: "/sessions", form: { prompt: "original", requestId } })), path);
});

test("Flow 5: during an outage sends get 503 with the draft and its ID kept; health, pages and the cookie work; the identical retry runs once after (A-18)", async (t) => {
  const gate = createGate();
  t.after(() => gate.release());
  const f = await fixture(t, { reply: (prompt) => (prompt === "in flight" ? { deltas: ["half "], hold: gate.promise, final: "finished in memory" } : { deltas: [`ok: ${prompt}`] }) });
  const running = created(await f.request({ path: "/sessions", form: { prompt: "in flight" } }));
  await waitFor(() => f.agent.sent.some((s) => s.prompt === "in flight"), "the run starts");

  f.storeDown = true;
  const requestId = randomUUID();
  const refused = await f.request({ path: "/sessions", form: { prompt: "a <b>draft</b>", repository: "c1-fixture/demo", requestId } });
  assert.equal(refused.status, 503);
  assert.equal(alertOf(refused.body), STORE_UNAVAILABLE);
  assert.equal(STORE_UNAVAILABLE, "The database is unavailable. Try again shortly.");
  assert.equal(requestIdOf(refused.body, "/sessions"), requestId, "sending again is the same request");
  assert.ok(refused.body.includes(">a &lt;b&gt;draft&lt;/b&gt;</textarea>"), "the draft is kept, escaped");
  assert.ok(refused.body.includes('value="c1-fixture/demo"'), "with its repository");
  const sendId = randomUUID();
  const reply = await f.request({ path: `${running}/messages`, form: { prompt: "queued later", requestId: sendId } });
  assert.equal(reply.status, 503);
  assert.equal(alertOf(reply.body), STORE_UNAVAILABLE);
  assert.equal(requestIdOf(reply.body, `${running}/messages`), sendId);
  assert.ok(reply.body.includes(">queued later</textarea>"));
  assert.ok(!reply.body.includes('class="queued"'), "no reservation");

  assert.equal((await f.request({ path: "/healthz" })).status, 200, "health");
  assert.equal(sessionCount(await page(f, "/")), 1, "pages; nothing was created");
  gate.release();
  const done = await ended(f, running);
  assert.match(done, /<div class="text">finished in memory<\/div>/, "the in-flight run completes in memory");
  assert.ok(f.logs.some((line) => line === `session ${running.slice("/sessions/".length)} save failed: ECONNREFUSED`), f.logs.join("\n"));
  assert.ok(!f.logs.some((line) => line.includes("draft") || line.includes("queued later")), "no content in the log");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["in flight"], "no execution for refused sends");

  f.storeDown = false;
  const retried = created(await f.request({ path: `${running}/messages`, form: { prompt: "queued later", requestId: sendId } }));
  assert.equal(retried, running);
  assert.equal(created(await f.request({ path: `${running}/messages`, form: { prompt: "queued later", requestId: sendId } })), running, "a repeat");
  await ended(f, running);
  assert.equal(f.agent.sent.filter((s) => s.prompt === "queued later").length, 1, "the identical retry runs once");
  // The next change caught the finished run up; after a restart the history is whole.
  await f.restart();
  const restored = await page(f, running);
  assert.match(restored, /<div class="text">finished in memory<\/div>[\s\S]*<div class="text">queued later<\/div>[\s\S]*ok: queued later/);
});

test("queued runs show their first lines and Waiting for capacity, without disabling sends; small capacity never starves a session (A-04, A-34)", async (t) => {
  const gate = createGate();
  t.after(() => gate.release());
  // Two cores: one run at a time.
  const f = await fixture(t, { capacity: { cores: 2, memAvailableKiB: 8 * 1024 * 1024 }, reply: (prompt) => (prompt === "first" ? { deltas: ["working"], hold: gate.promise } : { deltas: [`ok: ${prompt}`] }) });
  assert.match(await page(f, "/"), /Runs at a time: 1 \(2 cores/);
  const a = created(await f.request({ path: "/sessions", form: { prompt: "first" } }));
  await waitFor(() => f.agent.sent.length === 1, "the first run");
  const b = created(await f.request({ path: "/sessions", form: { prompt: "second\nwith details" } }));
  created(await f.request({ path: `${a}/messages`, form: { prompt: "third" } }));

  const waiting = await page(f, b);
  assert.match(waiting, /<p class="session-status state-waiting-capacity">Waiting for capacity<\/p>/);
  assert.match(waiting, /<h2>Queued \(1\)<\/h2><ol><li data-run="[0-9a-f-]{36}">second<span class="run-state state-waiting-capacity">Waiting for capacity<\/span>/);
  assert.match(waiting, /<textarea id="reply-prompt"[^>]*required><\/textarea><button type="submit">Send<\/button>/, "sending stays enabled");
  const home = await page(f, "/");
  assert.match(home, /class="state state-waiting-capacity">Waiting for capacity</);
  assert.match(home, /class="state state-running">Running</);
  const held = await page(f, a);
  assert.match(held, /<li data-run="[0-9a-f-]{36}">third<span class="run-state state-queued">Queued<\/span>/, "behind its own running run");
  assert.ok(!held.includes(" disabled"));

  gate.release();
  await ended(f, a);
  await ended(f, b);
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["first", "second\nwith details", "third"], "the waiting session went before the busy session's next run");
});
