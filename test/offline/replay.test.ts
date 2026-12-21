// C-03 replay and C-02 session streams with cursors (M-23, Flow 10, A-35): committed updates carry
// their sequence and keep the last 1,000 per session in memory; a page renders at its sequence and
// opens its stream with `?after=<seq>` (Last-Event-ID preferred on reconnect), getting every
// committed update after it once and in order, each with `id: <seq>`, then the current runs and
// partial reply without IDs, then live changes; a cursor not in the buffer, from another server
// process or malformed gets `reload` (A-01, A-05, A-18, A-19, A-31).
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { REPLAY_LIMIT, createSessions, eventIdOf } from "../../src/sessions/sessions.ts";
import type { SessionEvent, SessionView, Sessions } from "../../src/sessions/sessions.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createRun, runsEnded, sendRun } from "../support/runs.ts";
import { createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions } from "../support/server-fixture.ts";
import { sessionCookieHeader } from "../support/sign-in.ts";
import { openEvents } from "../support/sse.ts";
import type { EventStream, StreamEvent } from "../support/sse.ts";
import { OWNER_ID, storedRun, storedSession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

/** The conversation saved records name; agents made with `saved` can resume it. */
const CONVERSATION = "conversation-saved";

function setup(options: ScriptedAgentOptions = {}, store: MemoryStore = createMemoryStore()) {
  const agent = createScriptedAgent({ saved: [CONVERSATION], ...options });
  const sessions = createSessions(agent, store, tokenStub(), { log: () => {}, checkpointMs: 10 });
  return { agent, sessions, store };
}

function settled(sessions: Sessions, id: string): Promise<void> {
  return waitFor(() => sessions.get(id)?.state !== "running", `session ${id} to settle`);
}

/** The replay, failing the test on `reload`. */
function replayed(sessions: Sessions, id: string, after: number): SessionEvent[] {
  const events = sessions.replay(id, after);
  assert.notEqual(events, "reload", `cursor ${after} should replay`);
  return events === "reload" ? [] : events;
}

const committed = (events: SessionEvent[]) => events.filter((e) => eventIdOf(e) !== undefined);
const typesAndIds = (events: SessionEvent[]) => committed(events).map((e) => `${e.type} ${eventIdOf(e)}`);

test("replay(id, after) returns the committed updates after the cursor once and in order, then the current runs and partial reply; other cursors reload (C-03, A-35)", async () => {
  const gate = createGate();
  const { sessions } = setup({ reply: (prompt) => (prompt === "hold" ? { deltas: ["so ", "far"], hold: gate.promise, final: "held reply" } : { deltas: [`Reply to: ${prompt}`] }) });
  try {
    const s = await createRun(sessions, "first", OWNER_ID);
    await settled(sessions, s.id);
    // Accepted (1, no history change), started (2), finished (3).
    assert.equal(sessions.get(s.id)?.eventSeq, 3);
    const run = await sendRun(sessions, s.id, "hold", OWNER_ID);
    await waitFor(() => sessions.get(s.id)?.partial === "so far", "the partial reply");
    const seq = sessions.get(s.id)?.eventSeq ?? 0;
    assert.equal(seq, 5, "accepted (4), started (5)");

    const all = replayed(sessions, s.id, 0);
    assert.deepEqual(typesAndIds(all), ["turn-started 2", "turn-finished 3", "turn-started 5"]);
    assert.deepEqual(all.at(-3), { type: "turn-started", id: s.id, seq: 5, runId: run.runId, prompt: "hold" });
    assert.partialDeepStrictEqual(all.at(-2), { type: "runs-changed", id: s.id, seq: 5, state: "running", status: "running" });
    assert.deepEqual(all.at(-1), { type: "partial", id: s.id, text: "so far", runningTool: null });

    assert.deepEqual(replayed(sessions, s.id, 3).map((e) => e.type), ["turn-started", "runs-changed", "partial"]);
    assert.deepEqual(replayed(sessions, s.id, 4).map((e) => e.type), ["turn-started", "runs-changed", "partial"], "a cursor between updates");
    assert.deepEqual(replayed(sessions, s.id, seq).map((e) => e.type), ["runs-changed", "partial"], "the newest cursor: nothing missed");
    for (const cursor of [seq + 1, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) assert.equal(sessions.replay(s.id, cursor), "reload", String(cursor));
    assert.equal(sessions.replay("00000000-0000-4000-8000-000000000000", 0), "reload", "an unknown session");

    gate.release();
    await settled(sessions, s.id);
    const rest = replayed(sessions, s.id, seq);
    assert.deepEqual(typesAndIds(rest), ["turn-finished 6"]);
    assert.deepEqual(rest[0], { type: "turn-finished", id: s.id, seq: 6, reply: "held reply" });
    assert.deepEqual(rest.at(-1), { type: "partial", id: s.id, text: null, runningTool: null });
  } finally {
    gate.release();
  }
});

test("the last 1,000 updates per session stay: the oldest retained cursor replays every later update, one older reloads; another session's never appear (C-03, A-35)", async () => {
  const { sessions } = setup();
  const a = await createRun(sessions, "alpha-first", OWNER_ID);
  const b = await createRun(sessions, "bravo-first", OWNER_ID);
  await settled(sessions, a.id);
  const live: SessionEvent[] = [];
  const stop = sessions.subscribe({ id: a.id }, (event) => live.push(event));
  for (let i = 1; i <= 340; i++) await sendRun(sessions, a.id, `alpha-${i}`, OWNER_ID);
  await sendRun(sessions, b.id, "bravo-second", OWNER_ID);
  await settled(sessions, a.id);
  await settled(sessions, b.id);
  stop();
  const seq = sessions.get(a.id)?.eventSeq ?? 0;
  assert.equal(seq, 341 * 3, "accepted, started and finished per run");

  const oldest = seq - REPLAY_LIMIT;
  const kept = replayed(sessions, a.id, oldest);
  const expected = committed(live).filter((e) => (eventIdOf(e) ?? 0) > oldest);
  assert.deepEqual(committed(kept), expected, "every committed update after the oldest retained cursor, once and in order");
  assert.ok((eventIdOf(expected[0] as SessionEvent) ?? 0) > oldest);
  assert.ok(expected.length >= 666, "two committed updates per run in the last 1,000");
  assert.equal(eventIdOf(expected.at(-1) as SessionEvent), seq);
  assert.equal(sessions.replay(a.id, oldest - 1), "reload", "an evicted cursor");
  assert.equal(sessions.replay(a.id, 0), "reload");
  assert.ok(kept.every((e) => e.type !== "session-changed" && e.id === a.id), "only this session's updates");
  assert.ok(!JSON.stringify(kept).includes("bravo-"), "nothing of the other session");

  const other = replayed(sessions, b.id, 0);
  assert.deepEqual(typesAndIds(other), ["turn-started 2", "turn-finished 3", "turn-started 5", "turn-finished 6"], "each session has its own sequence");
  assert.ok(!JSON.stringify(other).includes("alpha-"));
});

test("after a restart the buffer starts at the loaded sequence: that cursor replays what follows, an older one reloads (C-03, Flow 10)", async () => {
  const saved = storedSession({ runs: [storedRun(1)], eventSeq: 7 });
  const { sessions } = setup({}, createMemoryStore([saved]));
  await sessions.load();
  assert.deepEqual(replayed(sessions, saved.id, 7).map((e) => e.type), ["runs-changed", "partial"]);
  assert.equal(sessions.replay(saved.id, 6), "reload", "updates from before the restart are not in memory");
  assert.equal(sessions.replay(saved.id, 0), "reload");
  await sendRun(sessions, saved.id, "more", OWNER_ID);
  await settled(sessions, saved.id);
  // The saved conversation could not be resumed, so its resume notice is an update too.
  assert.deepEqual(typesAndIds(replayed(sessions, saved.id, 7)), ["turn-started 9", "notice 10", "turn-finished 11"]);
});

test("a recovered run's interrupted call and kept partial are one committed update; the recovery's start and text are live only (C-03, Flow 9)", async () => {
  const gate = createGate();
  const run = storedRun(1, { state: "running", outcome: undefined, endedAt: undefined });
  const saved = storedSession({
    state: "running",
    messages: [{ role: "user", text: run.prompt, runId: run.id }],
    partial: "cut <b>off</b>",
    pendingTool: { toolName: "run_command", summary: "sleep 90" },
    sdkSessionId: CONVERSATION,
    runs: [run],
    eventSeq: 2,
  });
  const { sessions } = setup({ reply: () => ({ deltas: ["again"], hold: gate.promise, final: "recovered" }) }, createMemoryStore([saved]));
  try {
    await sessions.load();
    await waitFor(() => sessions.get(saved.id)?.partial === "again", "the recovery's reply");
    const events = replayed(sessions, saved.id, 2);
    assert.deepEqual(events.map((e) => e.type), ["turn-recovered", "runs-changed", "partial"]);
    assert.deepEqual(events[0], { type: "turn-recovered", id: saved.id, seq: 3, interrupted: { toolName: "run_command", summary: "sleep 90" }, partial: "cut <b>off</b>", notice: null });
    assert.deepEqual(events[2], { type: "partial", id: saved.id, text: "again", runningTool: null });
    gate.release();
    await settled(sessions, saved.id);
    assert.deepEqual(typesAndIds(replayed(sessions, saved.id, 2)), ["turn-recovered 3", "turn-finished 4"]);
  } finally {
    gate.release();
  }
});

test("failed saves: a refused send adds no update; best-effort saves that fail still replay in this process (Flow 5, A-18)", async () => {
  const gate = createGate();
  const { sessions, store } = setup({ reply: (prompt) => (prompt === "hold" ? { deltas: ["x"], hold: gate.promise, final: "unsaved reply" } : { deltas: ["ok"] }) });
  try {
    const s = await createRun(sessions, "hold", OWNER_ID);
    await waitFor(() => sessions.get(s.id)?.partial === "x", "the partial reply");
    const seq = sessions.get(s.id)?.eventSeq ?? 0;
    store.down = true;
    assert.equal(await sessions.send(s.id, "refused", OWNER_ID, "request-refused"), "unavailable");
    assert.equal(sessions.get(s.id)?.eventSeq, seq, "nothing was accepted, so the sequence stays");
    assert.deepEqual(replayed(sessions, s.id, seq).map((e) => e.type), ["runs-changed", "partial"]);
    gate.release();
    await settled(sessions, s.id);
    assert.deepEqual(typesAndIds(replayed(sessions, s.id, seq)), [`turn-finished ${seq + 1}`], "the finish replays though its save failed");
    assert.notEqual(store.saved.get(s.id)?.eventSeq, seq + 1, "it was not saved");
  } finally {
    store.down = false;
    gate.release();
  }
});

// Streams ---------------------------------------------------------------------------------------

const open: Fixture[] = [];
after(async () => {
  await Promise.all(open.map((f) => f.close()));
});

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  open.push(f);
  return f;
}

async function done(f: Fixture): Promise<void> {
  await Promise.all(open.splice(open.indexOf(f), 1).map((x) => x.close()));
}

/** What the session page was rendered at (C-02): its sequence, the server process's boot token and its view. */
interface Rendered {
  seq: number;
  boot: string;
  view: SessionView;
}

function unescape(text: string): string {
  return text.replaceAll("&quot;", '"').replaceAll("&#39;", "'").replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");
}

async function rendered(f: Fixture, id: string): Promise<Rendered & { body: string }> {
  const page = await f.request({ path: `/sessions/${id}` });
  assert.equal(page.status, 200);
  const main = /<main data-session="[^"]*" data-seq="(\d+)" data-boot="([^"]+)" data-view="([^"]*)">/.exec(page.body);
  assert.ok(main, "the page names its sequence, boot and view");
  return { seq: Number(main[1]), boot: unescape(main[2] ?? ""), view: JSON.parse(unescape(main[3] ?? "")) as SessionView, body: page.body };
}

async function create(f: Fixture, prompt: string): Promise<string> {
  const res = await f.request({ path: "/sessions", form: { prompt } });
  assert.equal(res.status, 303);
  return String(res.headers.location).slice("/sessions/".length);
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 5000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

const serverSettled = async (f: Fixture, id: string) => until(async () => runsEnded((await f.request({ path: `/sessions/${id}` })).body), `${id} to finish`);

const stream = (f: Fixture, path: string, headers: Record<string, string> = {}) =>
  openEvents(f.port, path, { Cookie: sessionCookieHeader(f.cookie ?? ""), ...headers });
const cursorPath = (id: string, after: number | string, boot: string) => `/sessions/${id}/events?after=${after}&boot=${encodeURIComponent(boot)}`;
const is = (event: string) => (e: StreamEvent) => e.event === event;
const dataOf = (e: StreamEvent | undefined) => e?.data as Record<string, unknown> | undefined;

/** Every event with an ID is a committed update whose ID is its sequence; none other has one. */
function assertIds(s: EventStream): void {
  for (const e of s.events) {
    const seq = dataOf(e)?.seq;
    const isCommitted = e.event !== "runs-changed" && typeof seq === "number";
    assert.equal(e.id, isCommitted ? String(seq) : undefined, `${e.event} ${JSON.stringify(e.data)}`);
  }
}

/** A reload: the stream says only `reload`, carries no history and ends. */
async function assertReload(s: EventStream, what: string): Promise<void> {
  assert.equal(s.status, 200, what);
  await s.ended;
  assert.deepEqual(s.events.map((e) => e.event), ["reload"], what);
  assert.ok(!s.raw.includes("id:"), what);
}

test("a page renders at its sequence; its stream replays the updates since, each with its ID, then the current runs and reply, then goes on live once and in order (C-02, Flows 1–2, A-35)", async () => {
  const first = createGate();
  const second = createGate();
  const f = await fixture({
    reply: (prompt) =>
      prompt === "slow"
        ? { deltas: ["Part ", "<b>one</b>"], hold: first.promise, final: "Done <i>one</i>" }
        : { deltas: ["Next "], hold: second.promise, final: "Next done" },
  });
  try {
    const id = await create(f, "slow");
    await waitFor(() => f.agent.sent.length === 1, "the slow turn");
    const page = await rendered(f, id);
    assert.equal(page.seq, 2, "accepted and started");
    assert.equal(page.view.eventSeq, page.seq);
    assert.partialDeepStrictEqual(page.view, { id, title: "slow", messages: [{ role: "user", text: "slow" }] });
    assert.ok(page.body.includes(' data-view="{&quot;'), "the view is escaped into its attribute (A-03)");

    // Updates committed between the render and the stream's start: the render/subscribe race.
    assert.equal((await f.request({ path: `/sessions/${id}/messages`, form: { prompt: "next" } })).status, 303);
    first.release();
    await waitFor(() => f.agent.sent.length === 2, "the next turn");
    await until(async () => (await rendered(f, id)).view.partial === "Next ", "the next partial");

    const s = await stream(f, cursorPath(id, page.seq, page.boot));
    await s.next(is("partial"), "the current partial reply");
    assert.deepEqual(s.events.map((e) => e.event), ["snapshot", "turn-finished", "turn-started", "runs-changed", "partial"]);
    assert.ok(!("session" in (dataOf(s.events[0]) ?? {})), "the snapshot is the sidebar's list only");
    assert.deepEqual(s.events.slice(1, 3).map((e) => e.id), ["4", "5"], "accepted (3) changed no history");
    assert.deepEqual(dataOf(s.events[1]), { type: "turn-finished", id, seq: 4, reply: "Done <i>one</i>" });
    assert.partialDeepStrictEqual(dataOf(s.events[2]), { type: "turn-started", seq: 5, prompt: "next" });
    assert.partialDeepStrictEqual(dataOf(s.events[3]), { status: "running", seq: 5 });
    assert.deepEqual(dataOf(s.events[4]), { type: "partial", id, text: "Next ", runningTool: null });

    second.release();
    await s.next((e) => e.event === "turn-finished" && e.id === "6", "the live finish");
    await s.next((e) => e.event === "session-changed" && JSON.stringify(e.data).includes('"idle"'), "idle");
    assertIds(s);
    const ids = s.events.filter((e) => e.id !== undefined).map((e) => Number(e.id));
    assert.deepEqual(ids, [4, 5, 6], "each committed update once, in order");
    assert.ok(!s.raw.includes("Part <b>one</b>"), "nothing from before the cursor");
    s.close();
    const final = await rendered(f, id);
    assert.deepEqual(final.view.messages.map((m) => m.text), ["slow", "Done <i>one</i>", "next", "Next done"]);
  } finally {
    first.release();
    second.release();
  }
  await done(f);
});

test("a reconnect sends Last-Event-ID, preferred over ?after: the reply so far once, then only new text (C-02, Flow 10, A-35)", async () => {
  const words = ["one ", "two ", "three ", "four ", "five ", "six "];
  const f = await fixture({ reply: () => ({ deltas: words, delayMs: 150, final: "the whole reply" }) });
  const id = await create(f, "talk");
  await waitFor(() => f.agent.sent.length === 1, "the turn");
  const page = await rendered(f, id);
  await until(async () => ((await rendered(f, id)).view.partial ?? "").length > 0, "some reply text");
  // ?after=0 would replay from the start; the header's cursor wins.
  const s = await stream(f, cursorPath(id, 0, page.boot), { "Last-Event-ID": String(page.seq) });
  const partial = await s.next(is("partial"), "the reply so far");
  assert.deepEqual(s.events.map((e) => e.event), ["snapshot", "runs-changed", "partial"], "nothing after the header's cursor was missed");
  await s.next(is("turn-finished"), "the finish");
  const text = String(dataOf(partial)?.text) + s.events.filter(is("reply-delta")).map((e) => String(dataOf(e)?.text)).join("");
  assert.equal(text, words.join(""), "no gap and no repeated text");
  assertIds(s);
  s.close();
  await serverSettled(f, id);
  await done(f);
});

test("a cursor outside the buffer, malformed or from another server process gets `reload` and the stream ends (C-02, Flow 10, A-35)", async () => {
  const f = await fixture();
  const id = await create(f, "hello");
  await serverSettled(f, id);
  const page = await rendered(f, id);
  const cases: Array<[string, string, Record<string, string>?]> = [
    ["a cursor past the newest update", cursorPath(id, page.seq + 1, page.boot)],
    ["a malformed cursor", cursorPath(id, "1e3", page.boot)],
    ["a negative cursor", cursorPath(id, "-1", page.boot)],
    ["a malformed Last-Event-ID beats a good ?after", cursorPath(id, page.seq, page.boot), { "Last-Event-ID": "x" }],
    ["another server process's page", cursorPath(id, page.seq, "another-boot")],
    ["a cursor without its process", `/sessions/${id}/events?after=${page.seq}`],
    ["a Last-Event-ID without its process", `/sessions/${id}/events`, { "Last-Event-ID": String(page.seq) }],
  ];
  for (const [what, path, headers] of cases) await assertReload(await stream(f, path, headers), what);
  const fine = await stream(f, cursorPath(id, page.seq, page.boot));
  await fine.next(is("partial"), "a good cursor replays");
  fine.close();
  // No cursor at all: the full snapshot, as before.
  const plain = await stream(f, `/sessions/${id}/events`);
  const snapshot = await plain.next(is("snapshot"), "snapshot");
  assert.partialDeepStrictEqual(dataOf(snapshot), { session: { id, eventSeq: page.seq } });
  plain.close();
  await done(f);
});

test("after a restart, even after failed saves, an open page's cursor reloads; the reloaded page's cursor replays (Flows 5, 10, A-11, A-18)", async () => {
  const gate = createGate();
  const f = await fixture({ reply: (prompt) => (prompt === "hold" ? { deltas: ["x"], hold: gate.promise, final: "finished unsaved" } : { deltas: ["ok"] }) });
  try {
    const id = await create(f, "hold");
    await waitFor(() => f.agent.sent.length === 1, "the turn");
    const page = await rendered(f, id);
    f.storeDown = true;
    gate.release();
    await until(async () => (await rendered(f, id)).seq === page.seq + 1, "the finish, in memory only");
    const s = await stream(f, cursorPath(id, page.seq, page.boot));
    await s.next(is("partial"), "the catch-up");
    assert.deepEqual(s.events.filter((e) => e.id !== undefined).map((e) => e.event), ["turn-finished"], "replayed though its save failed");
    s.close();
    f.storeDown = false;
    await f.restart();
    const restarted = await rendered(f, id);
    assert.notEqual(restarted.boot, page.boot, "a new server process");
    // The finish was never saved: this process numbers its own updates from the saved sequence again,
    // so the old page's cursor could name another update here.
    await assertReload(await stream(f, cursorPath(id, page.seq + 1, page.boot), { "Last-Event-ID": String(page.seq + 1) }), "the old page");
    const again = await stream(f, cursorPath(id, restarted.seq, restarted.boot));
    await again.next(is("partial"), "the reloaded page's catch-up");
    again.close();
  } finally {
    f.storeDown = false;
    gate.release();
  }
  await done(f);
});

test("a cursor stream ends when its sign-in ends, and reconnecting is refused (A-19)", async () => {
  const f = await fixture({ streamRecheckMs: 50 });
  const id = await create(f, "hello");
  await serverSettled(f, id);
  const page = await rendered(f, id);
  const s = await stream(f, cursorPath(id, page.seq, page.boot));
  await s.next(is("partial"), "the catch-up");
  const token = /name="form_token" value="([^"]+)"/.exec(page.body)?.[1] ?? "";
  assert.equal((await f.request({ path: "/signout", form: { form_token: token } })).status, 303);
  await s.ended;
  const again = await stream(f, cursorPath(id, page.seq, page.boot), { "Last-Event-ID": String(page.seq) });
  assert.equal(again.status, 401);
  await done(f);
});
