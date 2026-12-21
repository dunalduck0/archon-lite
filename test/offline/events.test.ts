// C-02 event streams (GET /events, GET /sessions/<id>/events) over the real server (C-01)
// and Sessions (C-03) with the C-04 stand-in: snapshots, scoped changes, request checks,
// reconnection, dropped subscribers and shutdown (Flows 1–4, A-01/A-04/A-05).
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { NOTICES, createSessions } from "../../src/sessions/sessions.ts";
import type { Sessions } from "../../src/sessions/sessions.ts";
import { CONTENT_SECURITY_POLICY, createWebHandler } from "../../src/web/web.ts";
import { leaks } from "../support/hostile.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { request, serveHandler, startFixture } from "../support/server-fixture.ts";
import type { Fixture } from "../support/server-fixture.ts";
import { sessionCookieHeader, stubIdentity } from "../support/sign-in.ts";
import { openEvents } from "../support/sse.ts";
import type { EventStream, StreamEvent } from "../support/sse.ts";
import { waitFor } from "../support/wait.ts";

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

/** A server and the browser session to use on it. */
interface Target {
  port: number;
  cookie?: string;
}

const signedIn = (target: Target) => ({ Cookie: sessionCookieHeader(target.cookie ?? "") });

/** Opens an event stream with the target's session cookie (headers may override it). */
const events = (target: Target, path: string, headers: Record<string, string> = {}) => openEvents(target.port, path, { ...signedIn(target), ...headers });

async function create(target: Target, prompt: string): Promise<string> {
  const res = await request(target.port, { path: "/sessions", form: { prompt }, headers: signedIn(target) });
  assert.equal(res.status, 303);
  return String(res.headers.location).slice("/sessions/".length);
}

async function settled(f: Fixture, id: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!runsEnded((await f.request({ path: `/sessions/${id}` })).body)) {
    if (Date.now() > deadline) throw new Error(`${id} did not finish`);
    await sleep(10);
  }
}

function assertStreamHeaders(stream: EventStream): void {
  assert.equal(stream.status, 200);
  assert.equal(stream.headers["content-type"], "text/event-stream; charset=utf-8");
  assert.equal(stream.headers["content-security-policy"], CONTENT_SECURITY_POLICY);
  assert.equal(stream.headers["x-content-type-options"], "nosniff");
  assert.equal(stream.headers["cache-control"], "no-store");
}

const is = (event: string, ...fragments: string[]) => (e: StreamEvent) =>
  e.event === event && fragments.every((f) => JSON.stringify(e.data).includes(f));

async function within<T>(promise: Promise<T>, what: string, ms = 5000): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timed out waiting for ${what}`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

test("the list stream starts with the current list, then sends summaries only (Flow 1)", async () => {
  const f = await fixture({ reply: (prompt) => ({ deltas: [`SECRET-REPLY to ${prompt.length}`] }) });
  const first = await create(f, "first");
  await settled(f, first);
  const stream = await events(f, "/events");
  assertStreamHeaders(stream);
  const snapshot = await stream.next(is("snapshot"), "snapshot");
  assert.equal(stream.events.indexOf(snapshot), 0, "the snapshot comes first");
  assert.partialDeepStrictEqual(snapshot.data, { sessions: [{ id: first, title: "first", state: "idle" }] });
  assert.ok(!/"session":/.test(JSON.stringify(snapshot.data)), "the list snapshot has no conversation");

  const second = await create(f, "second  prompt");
  await stream.next(is("session-changed", second, '"running"'), "running summary");
  const idle = await stream.next(is("session-changed", second, '"idle"'), "idle summary");
  assert.partialDeepStrictEqual(idle.data, { type: "session-changed", session: { id: second, title: "second prompt", state: "idle" } });
  assert.match(JSON.stringify(idle.data), /"lastActivity":"\d{4}-\d\d-\d\dT/);
  assert.deepEqual([...new Set(stream.events.map((e) => e.event))], ["snapshot", "session-changed"]);
  assert.ok(!stream.raw.includes("SECRET-REPLY") && !stream.raw.includes("second  prompt"), "no messages in the list stream");
  stream.close();
  await done(f);
});

test("a session stream starts with the current state and delivers only that session's changes (Flows 1–2)", async () => {
  const gate = createGate();
  const f = await fixture({
    reply: (prompt) =>
      prompt === "slow"
        ? { deltas: ["Part ", "<b>one</b>"], hold: gate.promise, final: "Done  \n  text" }
        : { deltas: [`OTHER-REPLY ${prompt}`] },
  });
  try {
    const id = await create(f, "slow");
    await waitFor(() => f.agent.sent.length === 1, "the slow turn");
    await sleep(20);
    const stream = await events(f, `/sessions/${id}/events`);
    assertStreamHeaders(stream);
    const snapshot = await stream.next(is("snapshot"), "snapshot");
    assert.equal(stream.events.indexOf(snapshot), 0);
    assert.partialDeepStrictEqual(snapshot.data, {
      sessions: [{ id, state: "running" }],
      session: { id, title: "slow", state: "running", messages: [{ role: "user", text: "slow" }], partial: "Part <b>one</b>", notice: null },
    });

    const other = await create(f, "other");
    await settled(f, other);
    await stream.next(is("session-changed", other, '"idle"'), "the other session's summary");
    assert.ok(!stream.raw.includes("OTHER-REPLY"), "another session's messages never reach this stream");

    gate.release();
    const finished = await stream.next(is("turn-finished"), "turn-finished");
    assert.deepEqual(finished.data, { type: "turn-finished", id, seq: 3, reply: "Done  \n  text" });
    await stream.next(is("session-changed", id, '"idle"'), "idle summary");

    const mark = stream.events.length;
    assert.equal((await f.request({ path: `/sessions/${id}/messages`, form: { prompt: "next" } })).status, 303);
    const accepted = (await stream.next(is("runs-changed"), "the accepted run", mark)).data as { runs: Array<{ id: string }> };
    const run = accepted.runs.at(-1);
    assert.partialDeepStrictEqual(accepted, { type: "runs-changed", id, state: "running", runs: [{ status: "done" }, { status: "queued", firstLine: "next" }] });
    assert.deepEqual((await stream.next(is("turn-started"), "turn-started", mark)).data, { type: "turn-started", id, seq: 5, runId: run?.id, prompt: "next" });
    assert.deepEqual((await stream.next(is("reply-delta"), "reply-delta", mark)).data, { type: "reply-delta", id, text: "OTHER-REPLY next" });
    await stream.next(is("turn-finished"), "second turn-finished", mark);
    await stream.next(is("session-changed", id, '"idle"'), "second idle summary", mark);
    assert.deepEqual(
      stream.events.slice(mark).map((e) => e.event),
      ["runs-changed", "session-changed", "turn-started", "runs-changed", "session-changed", "reply-delta", "turn-finished", "runs-changed", "session-changed"],
      "each change arrives once, in order: accepted, started, finished",
    );
    for (const e of stream.events) {
      if (e.event !== "snapshot" && e.event !== "session-changed") assert.ok(JSON.stringify(e.data).includes(`"id":"${id}"`), e.event);
    }
    stream.close();
  } finally {
    gate.release();
  }
  await done(f);
});

test("reconnecting gets a fresh snapshot of the current state (Flow 4)", async () => {
  const gate = createGate();
  const f = await fixture({ reply: () => ({ deltas: ["half"], hold: gate.promise, final: "whole reply" }) });
  try {
    const id = await create(f, "go");
    await waitFor(() => f.agent.sent.length === 1, "the turn");
    await sleep(20);
    const first = await events(f, `/sessions/${id}/events`);
    assert.partialDeepStrictEqual((await first.next(is("snapshot"), "snapshot")).data, { session: { state: "running", partial: "half" } });
    first.close();
    gate.release();
    await settled(f, id);
    const again = await events(f, `/sessions/${id}/events`);
    const snapshot = await again.next(is("snapshot"), "second snapshot");
    assert.partialDeepStrictEqual(snapshot.data, {
      session: {
        state: "idle",
        partial: null,
        messages: [
          { role: "user", text: "go" },
          { role: "assistant", text: "whole reply" },
        ],
      },
    });
    assert.equal(JSON.stringify(snapshot.data).split("whole reply").length, 2, "the reply appears once");
    const list = await events(f, "/events");
    assert.partialDeepStrictEqual((await list.next(is("snapshot"), "list snapshot")).data, { sessions: [{ id, state: "idle" }] });
    again.close();
    list.close();
  } finally {
    gate.release();
  }
  await done(f);
});

test("a failed turn reaches the stream as the kept partial and fixed notice only (Flow 3, A-05)", async () => {
  const gate = createGate();
  const f = await fixture({ reply: () => ({ deltas: ["kept <i>partial</i>"], hold: gate.promise, error: "model" }) });
  try {
    const id = await create(f, "fail please");
    await waitFor(() => f.agent.sent.length === 1, "the turn");
    const stream = await events(f, `/sessions/${id}/events`);
    await stream.next(is("snapshot"), "snapshot");
    gate.release();
    const failed = await stream.next(is("turn-failed"), "turn-failed");
    assert.deepEqual(failed.data, { type: "turn-failed", id, seq: 3, interrupted: null, partial: "kept <i>partial</i>", notice: NOTICES.model });
    await stream.next(is("session-changed", id, '"failed"'), "failed summary");
    assert.ok(!leaks(stream.raw) && !stream.raw.includes(" at "), "no raw error in the stream");
    stream.close();
  } finally {
    gate.release();
  }
  await done(f);
});

test("both streams enforce the Host and Origin checks; unknown sessions are 404 (A-01)", async () => {
  const f = await fixture();
  const id = await create(f, "mine");
  await settled(f, id);
  const port = f.port;
  const refused: Record<string, string>[] = [{ Origin: "https://evil.example" }, { Origin: "null" }, { "Sec-Fetch-Site": "cross-site" }];
  const allowed: Record<string, string>[] = [{ Origin: `http://127.0.0.1:${port}` }, { "Sec-Fetch-Site": "same-origin" }];
  for (const path of ["/events", `/sessions/${id}/events`]) {
    const foreignHost = await events(f, path, { Host: `evil.example:${port}` });
    assert.equal(foreignHost.status, 400, path);
    for (const headers of refused) {
      const crossSite = await events(f, path, headers);
      assert.equal(crossSite.status, 403, `${path} ${JSON.stringify(headers)}`);
      assert.notEqual(crossSite.headers["content-type"], "text/event-stream; charset=utf-8");
    }
    for (const headers of allowed) {
      const ok = await events(f, path, headers);
      assert.equal(ok.status, 200, `${path} ${JSON.stringify(headers)}`);
      ok.close();
    }
  }
  for (const path of ["/sessions/00000000-0000-4000-8000-000000000000/events", "/sessions/not-a-uuid/events"]) {
    const missing = await events(f, path);
    assert.equal(missing.status, 404, path);
    await within(missing.ended, "the 404 body");
    assert.ok(missing.raw.includes(LOST), path);
  }
  await done(f);
});

test("shutdown ends open streams even during a delayed reply (C-01)", async () => {
  const gate = createGate();
  const f = await fixture({ reply: () => ({ deltas: ["slow"], hold: gate.promise }) });
  try {
    const id = await create(f, "never finishes");
    await waitFor(() => f.agent.sent.length === 1, "the turn");
    const list = await events(f, "/events");
    const one = await events(f, `/sessions/${id}/events`);
    await one.next(is("snapshot"), "snapshot");
    await within(done(f), "server close");
    await within(Promise.all([list.ended, one.ended]), "streams to end");
    assert.ok(f.agent.closed, "the adapter is closed");
  } finally {
    gate.release();
  }
});

test("a dropped subscriber releases its listeners and does not cancel the turn", async () => {
  const gate = createGate();
  const agent = createScriptedAgent({ reply: () => ({ deltas: ["a"], hold: gate.promise, final: "finished anyway" }) });
  const real = createSessions(agent, createMemoryStore(), tokenStub(), { log: () => {} });
  let active = 0;
  const counting: Sessions = {
    ...real,
    subscribe(scope, listener) {
      active++;
      const stop = real.subscribe(scope, listener);
      let stopped = false;
      return () => {
        if (!stopped) active--;
        stopped = true;
        stop();
      };
    },
  };
  const stub = stubIdentity();
  const server = await serveHandler(createWebHandler(counting, { identity: stub.identity }));
  const target = { port: server.port, cookie: stub.cookie };
  try {
    const id = await create(target, "keep going");
    const one = await events(target, `/sessions/${id}/events`);
    const list = await events(target, "/events");
    await one.next(is("snapshot"), "snapshot");
    await list.next(is("snapshot"), "list snapshot");
    assert.ok(active >= 2, "the streams subscribed");
    one.close();
    list.close();
    await waitFor(() => active === 0, "listeners to be released");
    assert.equal(real.get(id)?.state, "running", "the turn is still running");
    gate.release();
    await waitFor(() => real.get(id)?.state === "idle", "the turn to finish");
    assert.deepEqual(real.get(id)?.messages.at(-1), { role: "assistant", text: "finished anyway" });
  } finally {
    gate.release();
    await server.close();
  }
});
