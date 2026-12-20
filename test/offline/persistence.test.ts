// C-03 Sessions persistence over the C-05 stand-in: saves at each transition, serialized per
// session, periodic partial checkpoints, failed saves, stop flush, restart recovery with the
// restart notice, and resume with the resume notice (Flows 1 and 3, A-04/A-05/A-11).
import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { NOTICES, RESTART_NOTICE, RESUME_NOTICE, createSessions } from "../../src/sessions/sessions.ts";
import type { SessionEvent, Sessions, SessionsOptions } from "../../src/sessions/sessions.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { leaks } from "../support/hostile.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { ScriptedAgent, ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { waitFor } from "../support/wait.ts";
import { OWNER_ID, storedRun } from "../support/store-records.ts";

const SAVED_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function setup(options: ScriptedAgentOptions & SessionsOptions = {}, store: MemoryStore = createMemoryStore(), agent?: ScriptedAgent) {
  const scripted = agent ?? createScriptedAgent(options);
  const logs: string[] = [];
  const sessions = createSessions(scripted, store, tokenStub(), { log: (line) => logs.push(line), checkpointMs: options.checkpointMs });
  return { agent: scripted, store, sessions, logs };
}

function settled(sessions: Sessions, id: string): Promise<void> {
  return waitFor(() => sessions.get(id)?.state !== "running", `session ${id} to settle`);
}

/** Waits until every save so far has finished. */
async function quiet(store: MemoryStore): Promise<void> {
  let count = -1;
  while (count !== store.saves.length) {
    count = store.saves.length;
    await sleep(30);
  }
}

function saved(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    version: 2,
    id: SAVED_ID,
    title: "Saved one",
    state: "idle",
    messages: [
      { role: "user", text: "first" },
      { role: "assistant", text: "Reply to: first" },
    ],
    partial: null,
    lastActivity: "2026-12-20T10:00:00.000Z",
    sdkSessionId: "sdk-saved-1",
    authorId: OWNER_ID,
    runs: [],
    eventSeq: 0,
    ...overrides,
  };
}

test("Flow 1: a session is saved as running, then with its SDK ID before the prompt is sent, then idle", async () => {
  let atSend: StoredSession | undefined;
  const { sessions, store } = setup({
    reply: (prompt) => {
      atSend = store.saved.get(created.id);
      return { deltas: [`Reply to: ${prompt}`] };
    },
  });
  store.delayMs = 20;
  const created = sessions.create("hello", OWNER_ID);
  await settled(sessions, created.id);
  await quiet(store);
  const states = store.saves.map((s) => `${s.state}:${s.sdkSessionId ?? "none"}`);
  assert.deepEqual(states, ["running:none", "running:conversation-1", "idle:conversation-1"]);
  assert.deepEqual(store.saves[0], {
    version: 2,
    id: created.id,
    title: "hello",
    state: "running",
    messages: [{ role: "user", text: "hello" }],
    partial: "",
    lastActivity: store.saves[0]?.lastActivity,
    sdkSessionId: null,
    authorId: OWNER_ID,
    runs: [],
    eventSeq: 0,
  });
  assert.equal(atSend?.sdkSessionId, "conversation-1", "the SDK ID is on disk before the prompt is sent");
  assert.deepEqual(store.saved.get(created.id)?.messages, [
    { role: "user", text: "hello" },
    { role: "assistant", text: "Reply to: hello" },
  ]);
  assert.equal(store.saved.get(created.id)?.partial, null);
  assert.equal(store.saved.get(created.id)?.lastActivity, sessions.get(created.id)?.lastActivity.toISOString());
});

test("a busy send changes nothing on disk either (A-04)", async () => {
  const gate = createGate();
  const { sessions, store } = setup({ reply: () => ({ deltas: ["part"], hold: gate.promise }) });
  try {
    const s = sessions.create("slow", OWNER_ID);
    await waitFor(() => sessions.get(s.id)?.partial === "part", "partial");
    await quiet(store);
    const count = store.saves.length;
    const before = structuredClone(store.saved.get(s.id));
    assert.equal(sessions.send(s.id, "again"), "busy");
    await quiet(store);
    assert.equal(store.saves.length, count);
    assert.deepEqual(store.saved.get(s.id), before);
  } finally {
    gate.release();
  }
});

test("partial replies are checkpointed at most once per interval while they change, never per delta", async () => {
  const gate = createGate();
  const deltas = Array.from({ length: 20 }, (_, i) => `d${i} `);
  const { sessions, store } = setup({ checkpointMs: 60, reply: () => ({ deltas, delayMs: 10, hold: gate.promise, final: "final" }) });
  const s = sessions.create("go", OWNER_ID);
  await waitFor(() => sessions.get(s.id)?.partial === deltas.join(""), "all deltas", 5000);
  await sleep(150);
  const checkpoints = store.saves.filter((r) => r.state === "running" && r.partial);
  assert.ok(checkpoints.length >= 2, `checkpoints: ${checkpoints.length}`);
  assert.ok(checkpoints.length < deltas.length / 2, `not one save per delta: ${checkpoints.length}`);
  for (const c of checkpoints) assert.ok(deltas.join("").startsWith(c.partial ?? "x"), "a checkpoint holds the text so far");
  assert.equal(checkpoints.at(-1)?.partial, deltas.join(""), "the last checkpoint holds every delta");
  const count = store.saves.length;
  await sleep(150);
  assert.equal(store.saves.length, count, "no checkpoints while nothing changes");
  gate.release();
  await settled(sessions, s.id);
  await quiet(store);
  assert.equal(store.saved.get(s.id)?.state, "idle");
  assert.equal(store.saved.get(s.id)?.partial, null);
  const after = store.saves.length;
  await sleep(150);
  assert.equal(store.saves.length, after, "no checkpoint after the turn ends");
});

test("saves of one session run one at a time and the latest state wins", async () => {
  const { sessions, store } = setup({ checkpointMs: 5, reply: (prompt) => ({ deltas: ["a", "b", "c", "d"], delayMs: 3, final: `done ${prompt}` }) });
  store.delayMs = 15;
  const s = sessions.create("one", OWNER_ID);
  await settled(sessions, s.id);
  sessions.send(s.id, "two");
  await settled(sessions, s.id);
  await quiet(store);
  assert.equal(store.maxOverlap, 1, "never two saves of one session at once");
  const latest = sessions.get(s.id);
  const disk = store.saved.get(s.id);
  assert.equal(disk?.state, "idle");
  assert.deepEqual(disk?.messages, latest?.messages);
});

test("a failed save logs the session ID and error code only; the next change saves again", async () => {
  const gate = createGate();
  const { sessions, store, logs } = setup({ reply: () => ({ deltas: ["x"], hold: gate.promise, final: "done" }) });
  store.failNext("ENOSPC");
  const s = sessions.create("secret prompt", OWNER_ID);
  await waitFor(() => logs.length === 1, "the failure line");
  assert.deepEqual(logs, [`session ${s.id} save failed: ENOSPC`]);
  await quiet(store);
  store.failNext();
  gate.release();
  await settled(sessions, s.id);
  await quiet(store);
  assert.equal(store.saved.get(s.id)?.sdkSessionId, "conversation-1", "the next change was saved");
  sessions.send(s.id, "more");
  await settled(sessions, s.id);
  await quiet(store);
  assert.equal(store.saved.get(s.id)?.state, "idle");
  assert.equal(store.saved.get(s.id)?.messages.length, 4, "the latest state reached the store");
  assert.deepEqual(logs, [`session ${s.id} save failed: ENOSPC`, `session ${s.id} save failed: RangeError`]);
  assert.ok(!logs.some((line) => leaks(line) || line.includes("secret")));
});

test("stop() saves running sessions with their partial; later deltas and endings change nothing", async () => {
  const gate = createGate();
  const { sessions, store } = setup({
    checkpointMs: 300,
    reply: (prompt) =>
      prompt === "slow" ? { deltas: ["kept ", "so far", " LATE"], delayMs: 200, hold: gate.promise, final: "never saved" } : { deltas: ["ok"] },
  });
  const done = sessions.create("quick", OWNER_ID);
  await settled(sessions, done.id);
  await quiet(store);
  const doneSaves = store.saves.filter((r) => r.id === done.id).length;
  const s = sessions.create("slow", OWNER_ID);
  await waitFor(() => sessions.get(s.id)?.partial === "kept so far", "partial");
  await sessions.stop();
  const flushed = store.saves.length;
  assert.equal(store.saved.get(s.id)?.partial, "kept so far", "the stop flush holds the latest partial");
  assert.equal(store.saved.get(s.id)?.state, "running");
  assert.equal(store.saves.filter((r) => r.id === done.id).length, doneSaves, "idle sessions are not saved again");
  const recovery = structuredClone(store.saved.get(s.id));
  await sleep(700);
  gate.release();
  await sleep(50);
  assert.equal(store.saves.length, flushed, "nothing is saved after stop");
  assert.deepEqual(store.saved.get(s.id), recovery, "late deltas and the ending do not overwrite recovery");
});

test("A-11: load restores order, links, the latest partial, one restart notice and the failed state", async () => {
  const store = createMemoryStore([
    saved({ id: "11111111-1111-4111-8111-111111111111", title: "older", lastActivity: "2026-12-20T09:00:00.000Z" }),
    saved({
      id: "22222222-2222-4222-8222-222222222222",
      title: "cut off",
      state: "running",
      messages: [{ role: "user", text: "long one" }],
      partial: "half <b>a</b> reply",
      lastActivity: "2026-12-20T11:00:00.000Z",
    }),
    saved({ id: "33333333-3333-4333-8333-333333333333", title: "cut early", state: "running", messages: [{ role: "user", text: "q" }], partial: "", lastActivity: "2026-12-20T10:00:00.000Z" }),
    saved({
      id: "44444444-4444-4444-8444-444444444444",
      title: "failed before",
      state: "failed",
      messages: [
        { role: "user", text: "q" },
        { role: "notice", text: NOTICES.network },
      ],
      lastActivity: "2026-12-20T08:00:00.000Z",
    }),
  ]);
  for (let restart = 0; restart < 2; restart++) {
    const { sessions, logs } = setup({}, store);
    await sessions.load();
    assert.deepEqual(sessions.list().map((s) => s.title), ["cut off", "cut early", "older", "failed before"], "newest activity first");
    assert.deepEqual(sessions.list().map((s) => s.state), ["failed", "failed", "idle", "failed"], "nothing loads as running (A-04)");
    assert.equal(sessions.list()[0]?.lastActivity.toISOString(), "2026-12-20T11:00:00.000Z");
    const cut = sessions.get("22222222-2222-4222-8222-222222222222");
    assert.deepEqual(cut?.messages, [
      { role: "user", text: "long one" },
      { role: "assistant", text: "half <b>a</b> reply" },
      { role: "notice", text: RESTART_NOTICE },
    ]);
    assert.equal(cut?.notice, RESTART_NOTICE);
    assert.equal(cut?.partial, null);
    assert.deepEqual(sessions.get("33333333-3333-4333-8333-333333333333")?.messages, [
      { role: "user", text: "q" },
      { role: "notice", text: RESTART_NOTICE },
    ]);
    assert.equal(sessions.get("44444444-4444-4444-8444-444444444444")?.notice, NOTICES.network);
    assert.equal(sessions.get("11111111-1111-4111-8111-111111111111")?.notice, null);
    assert.deepEqual(logs, []);
  }
  assert.equal(RESTART_NOTICE, "The server restarted during this reply. Send again.");
  assert.equal(store.saves.length, 0, "loading writes nothing");
});

test("after a restart a follow-up resumes the saved SDK conversation, so the agent keeps context (Flow 3)", async () => {
  const agent = createScriptedAgent();
  const store = createMemoryStore();
  const first = setup({}, store, agent);
  const s = first.sessions.create("remember PLUM", OWNER_ID);
  await settled(first.sessions, s.id);
  await first.sessions.stop();

  const second = setup({}, store, agent);
  await second.sessions.load();
  const events: SessionEvent[] = [];
  second.sessions.subscribe({ id: s.id }, (e) => events.push(e));
  assert.equal(second.sessions.send(s.id, "what was it?"), "started");
  await settled(second.sessions, s.id);
  assert.deepEqual(agent.resumeIds, [undefined, "conversation-1"]);
  assert.equal(agent.sent[0]?.conversation, agent.sent[1]?.conversation, "the same SDK conversation");
  assert.ok(!events.some((e) => e.type === "notice"), "no resume notice when resuming works");
  assert.deepEqual(second.sessions.get(s.id)?.messages.map((m) => m.role), ["user", "assistant", "user", "assistant"]);
});

test("a replaced conversation shows the resume notice before the fresh reply, live too, and saves the new ID", async () => {
  const store = createMemoryStore([saved({ sdkSessionId: "sdk-gone" })]);
  const { sessions, agent, logs } = setup({}, store);
  await sessions.load();
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: SAVED_ID }, (e) => events.push(e));
  sessions.send(SAVED_ID, "again");
  await settled(sessions, SAVED_ID);
  await quiet(store);
  assert.deepEqual(agent.resumeIds, ["sdk-gone"]);
  assert.deepEqual(sessions.get(SAVED_ID)?.messages.slice(2), [
    { role: "user", text: "again" },
    { role: "notice", text: RESUME_NOTICE },
    { role: "assistant", text: "Reply to: again" },
  ]);
  assert.equal(RESUME_NOTICE, "Earlier context was not available after the restart. This reply starts a new conversation.");
  assert.deepEqual(
    events.filter((e) => e.type !== "session-changed").map((e) => e.type),
    ["turn-started", "notice", "reply-delta", "turn-finished"],
  );
  assert.deepEqual(events.find((e) => e.type === "notice"), { type: "notice", id: SAVED_ID, text: RESUME_NOTICE });
  assert.equal(store.saved.get(SAVED_ID)?.sdkSessionId, "conversation-1", "the replacement ID is saved");
  assert.equal(sessions.get(SAVED_ID)?.notice, null, "a notice in the history, not a failure");
  assert.deepEqual(logs, []);

  sessions.send(SAVED_ID, "and again");
  await settled(sessions, SAVED_ID);
  assert.equal(sessions.get(SAVED_ID)?.messages.filter((m) => m.text === RESUME_NOTICE).length, 1, "shown once");
});

test("saved notices carry their kind (resume, restart, failure category); views show only role and text (C-05)", async () => {
  const store = createMemoryStore([
    saved({ sdkSessionId: "sdk-gone" }),
    saved({ id: "22222222-2222-4222-8222-222222222222", state: "running", messages: [{ role: "user", text: "cut" }], partial: "half" }),
  ]);
  const { sessions } = setup({ reply: (prompt) => (prompt === "fail" ? { deltas: ["so far"], error: "network" } : { deltas: ["ok"] }) }, store);
  await sessions.load();
  sessions.send(SAVED_ID, "again");
  await settled(sessions, SAVED_ID);
  sessions.send(SAVED_ID, "fail");
  await settled(sessions, SAVED_ID);
  sessions.send("22222222-2222-4222-8222-222222222222", "next");
  await settled(sessions, "22222222-2222-4222-8222-222222222222");
  await quiet(store);
  const notices = (id: string) => store.saved.get(id)?.messages.filter((m) => m.role === "notice");
  assert.deepEqual(notices(SAVED_ID), [
    { role: "notice", text: RESUME_NOTICE, kind: "resume" },
    { role: "notice", text: NOTICES.network, kind: "network" },
  ]);
  assert.deepEqual(notices("22222222-2222-4222-8222-222222222222"), [
    { role: "notice", text: RESTART_NOTICE, kind: "restart" },
    { role: "notice", text: RESUME_NOTICE, kind: "resume" },
  ]);
  for (const id of [SAVED_ID, "22222222-2222-4222-8222-222222222222"]) {
    for (const message of sessions.get(id)?.messages ?? []) assert.deepEqual(Object.keys(message), ["role", "text"]);
  }
});

test("sessions with runs load as saved, without a restart notice, and save back with their runs, event sequence and run IDs (C-05)", async () => {
  const running = storedRun(1, { state: "running", outcome: undefined, endedAt: undefined, epoch: 3, recoveries: 1 });
  const waiting = storedRun(2, { state: "waiting", outcome: undefined, endedAt: undefined, question: "Which file?" });
  const record = saved({
    id: "55555555-5555-4555-8555-555555555555",
    state: "running",
    partial: "half",
    runs: [running, waiting],
    eventSeq: 17,
    messages: [
      { role: "user", text: "do it", runId: running.id },
      { role: "user", text: "ask me", runId: waiting.id },
      { role: "question", text: "Which file?", runId: waiting.id },
    ],
  });
  const store = createMemoryStore([record]);
  const { sessions, logs } = setup({}, store);
  await sessions.load();
  const view = sessions.get(record.id);
  assert.equal(view?.state, "running", "M-19 recovers runs; loading adds nothing");
  assert.equal(view?.notice, null);
  assert.deepEqual(view?.messages, [
    { role: "user", text: "do it" },
    { role: "user", text: "ask me" },
  ], "questions and answers stay out of views until Sessions asks them");
  await sessions.stop();
  assert.deepEqual(store.saves, [record], "the stop flush saves the same record back");
  assert.deepEqual(logs, []);
});

test("a fenced save writes nothing and logs one line (A-31)", async () => {
  const run = storedRun(1, { state: "running", outcome: undefined, endedAt: undefined, epoch: 1 });
  const record = saved({ state: "running", partial: "", runs: [run], messages: [{ role: "user", text: "go", runId: run.id }] });
  const store = createMemoryStore([record]);
  const { sessions, logs } = setup({}, store);
  await sessions.load();
  // Another execution raised the epoch after this server loaded the session.
  const newer = saved({ ...record, runs: [{ ...run, epoch: 2 }] });
  store.saved.set(record.id, structuredClone(newer));
  await sessions.stop();
  assert.deepEqual(store.saved.get(record.id), newer, "the newer execution's record is kept");
  assert.equal(store.saves.length, 0);
  assert.deepEqual(logs, [`session ${record.id} save fenced`]);
});
test("a failed database save logs the session ID and its SQLSTATE, digits included", async () => {
  const { sessions, store, logs } = setup();
  store.failNext("42P01");
  const s = sessions.create("q", OWNER_ID);
  await settled(sessions, s.id);
  await quiet(store);
  assert.deepEqual(logs, [`session ${s.id} save failed: 42P01`]);
  assert.equal(store.saved.get(s.id)?.state, "idle", "the next change saved the whole session");
});

test("sign-in and network failures keep the saved SDK ID, so the next send retries the resume (A-05)", async () => {
  const store = createMemoryStore([saved({ sdkSessionId: "sdk-keep" })]);
  const { sessions, agent, logs } = setup({ openError: (attempt) => (attempt === 1 ? "network" : attempt === 2 ? "not-signed-in" : undefined) }, store);
  await sessions.load();
  for (const category of ["network", "not-signed-in"] as const) {
    sessions.send(SAVED_ID, `try ${category}`);
    await settled(sessions, SAVED_ID);
    await quiet(store);
    assert.equal(sessions.get(SAVED_ID)?.notice, NOTICES[category]);
    assert.equal(store.saved.get(SAVED_ID)?.sdkSessionId, "sdk-keep", `${category}: the ID is kept`);
    assert.equal(store.saved.get(SAVED_ID)?.state, "failed");
  }
  sessions.send(SAVED_ID, "works now");
  await settled(sessions, SAVED_ID);
  assert.deepEqual(agent.resumeIds, ["sdk-keep", "sdk-keep", "sdk-keep"]);
  const texts = sessions.get(SAVED_ID)?.messages.slice(-3).map((m) => m.text);
  assert.deepEqual(texts, ["works now", RESUME_NOTICE, "Reply to: works now"]);
  assert.ok(!JSON.stringify([...store.saved.values()]).includes("ghp_"), "no credentials in saved records");
  assert.ok(!logs.some(leaks));
});
