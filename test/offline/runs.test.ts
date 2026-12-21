// C-03 runs over the C-05 stand-in: accepting once per request (A-30), saving before the answer
// and before any start (A-31, Flow 5), the queue and its order (A-04), the slots (A-34), the
// new credential notices (A-21) and the run states pages show (C-02).
import assert from "node:assert/strict";
import { test } from "node:test";
import { NOTICES, RESTART_NOTICE, RUN_LABELS, contentHashOf, createSessions, firstLineOf, noticeFor, recoveryMessage } from "../../src/sessions/sessions.ts";
import type { Capacity, SessionEvent, Sessions, SessionsOptions } from "../../src/sessions/sessions.ts";
import type { RunFence, StoredSession } from "../../src/store/store.ts";
import { leaks } from "../support/hostile.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createRun, sendRun } from "../support/runs.ts";
import { AUTHOR_TOKEN, createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { Gate, ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { OWNER_ID, storedRun, storedSession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

const OTHER_ID = 77;
const REQUEST = "5f0c1e2a-3b4c-4d5e-8f60-718293a4b5c6";

function slots(n: number): Capacity {
  return { cores: n * 2, memAvailableKiB: 64 * 1024 * 1024, slots: n };
}

function setup(script: ScriptedAgentOptions = {}, options: SessionsOptions = {}, store: MemoryStore = createMemoryStore()) {
  const agent = createScriptedAgent(script);
  const logs: string[] = [];
  const identity = tokenStub();
  const sessions = createSessions(agent, store, identity, { log: (line) => logs.push(line), retryMs: 20, ...options });
  return { agent, sessions, logs, store, identity };
}

/** A reply held until its prompt's gate opens; other prompts answer at once. */
function gated(gates: Record<string, Gate>): ScriptedAgentOptions {
  return { reply: (prompt) => ({ deltas: [`Reply to: ${prompt}`], hold: gates[prompt]?.promise }) };
}

function settled(sessions: Sessions, id: string): Promise<void> {
  return waitFor(() => sessions.get(id)?.state !== "running", `session ${id} to settle`);
}

const statuses = (sessions: Sessions, id: string) => sessions.get(id)?.runs.map((run) => run.status);

test("a new run is saved queued before create answers; its prompt joins the history only when it starts (A-30, C-03)", async () => {
  const gate = createGate();
  const store = createMemoryStore();
  const { sessions, agent } = setup(gated({ hello: gate }), {}, store);
  // The first save is held, so create cannot answer before it.
  store.delayMs = 30;
  const pending = sessions.create("hello", OWNER_ID, undefined, REQUEST);
  let answered = false;
  void pending.then(() => (answered = true));
  await waitFor(() => store.maxOverlap > 0, "the save to begin");
  assert.equal(answered, false, "no answer before the save");
  assert.equal(sessions.list().length, 0, "nothing shown before the save");
  const run = await pending;
  assert.ok(typeof run === "object");
  assert.equal(run.repeat, false);
  const first = store.saves[0];
  assert.equal(first?.id, run.sessionId);
  assert.deepEqual(first?.messages, [], "the prompt is not in the history while queued");
  assert.equal(first?.runs.length, 1);
  assert.deepEqual(
    { ...first?.runs[0], createdAt: undefined },
    {
      id: run.runId,
      seq: 1,
      authorId: OWNER_ID,
      requestId: REQUEST,
      contentHash: contentHashOf(run.sessionId, null, "hello"),
      prompt: "hello",
      state: "queued",
      epoch: 0,
      recoveries: 0,
      createdAt: undefined,
    },
  );
  store.delayMs = 0;
  await waitFor(() => sessions.get(run.sessionId)?.partial === "Reply to: hello", "the run to start");
  const started = store.saves.find((s) => s.runs[0]?.state === "running");
  assert.equal(started?.runs[0]?.epoch, 1, "the start raised the epoch and was saved before the prompt was sent");
  assert.deepEqual(started?.messages, [{ role: "user", text: "hello", runId: run.runId }]);
  assert.equal(agent.sent.length, 1);
  gate.release();
  await settled(sessions, run.sessionId);
  await waitFor(() => store.saved.get(run.sessionId)?.runs[0]?.state === "finished", "the finished run to be saved");
  assert.equal(store.saved.get(run.sessionId)?.runs[0]?.outcome, "done");
  assert.deepEqual(sessions.get(run.sessionId)?.messages, [
    { role: "user", text: "hello", runId: run.runId },
    { role: "assistant", text: "Reply to: hello" },
  ]);
});

test("a repeated request returns the original run once; other content is request-reused; another author's same ID is theirs (A-30)", async () => {
  const { sessions, agent } = setup();
  const first = await createRun(sessions, "same", OWNER_ID, undefined, REQUEST);
  await settled(sessions, first.id);
  const again = await sessions.create("same", OWNER_ID, undefined, REQUEST);
  assert.deepEqual(again, { sessionId: first.id, runId: first.runId, state: "finished", repeat: true });
  assert.equal(await sessions.create("different", OWNER_ID, undefined, REQUEST), "request-reused");
  assert.equal(await sessions.create("same", OWNER_ID, "octo/repo", REQUEST), "request-reused", "another repository is other content");
  assert.equal(await sessions.send(first.id, "different", OWNER_ID, REQUEST), "request-reused");
  assert.equal(sessions.list().length, 1, "no session was made for a repeat or a reuse");
  assert.equal(agent.sent.length, 1, "one execution");

  const theirs = await createRun(sessions, "same", OTHER_ID, undefined, REQUEST);
  assert.notEqual(theirs.id, first.id, "request IDs belong to their author");
  await settled(sessions, theirs.id);

  const id = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
  const follow = await sendRun(sessions, first.id, "follow", OWNER_ID, id);
  await settled(sessions, first.id);
  assert.deepEqual(await sessions.send(first.id, "follow", OWNER_ID, id), { sessionId: first.id, runId: follow.runId, state: "finished", repeat: true });
  assert.equal(await sessions.send(first.id, "follow up", OWNER_ID, id), "request-reused");
  assert.equal(agent.sent.filter((s) => s.prompt === "follow").length, 1);
});

test("a request ID that created a session is request-reused for a send to it, and a send's for a create, also after a restart; a v0.5 session's first send still repeats (A-30)", async () => {
  const legacy = storedSession({ id: "33333333-3333-4333-8333-333333333333" });
  const store = createMemoryStore([legacy]);
  const before = setup({}, {}, store);
  await before.sessions.load();
  const made = await createRun(before.sessions, "same", OWNER_ID, undefined, REQUEST);
  await settled(before.sessions, made.id);
  const sendId = "7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d";
  await sendRun(before.sessions, made.id, "follow", OWNER_ID, sendId);
  await settled(before.sessions, made.id);
  const legacyId = "9b8a7c6d-5e4f-4a3b-9c2d-1e0f2a3b4c5d";
  const old = await sendRun(before.sessions, legacy.id, "first send", OWNER_ID, legacyId);
  assert.equal(before.sessions.get(legacy.id)?.runs.length, 1, "the v0.5 session's first run");
  await settled(before.sessions, legacy.id);

  const check = async (sessions: Sessions, when: string) => {
    assert.equal(await sessions.send(made.id, "same", OWNER_ID, REQUEST), "request-reused", `the create's ID on a send ${when}`);
    assert.equal(await sessions.create("follow", OWNER_ID, undefined, sendId), "request-reused", `a send's ID on a create ${when}`);
    assert.equal(await sessions.create("first send", OWNER_ID, undefined, legacyId), "request-reused", `the v0.5 session's send ID on a create ${when}`);
    assert.deepEqual(await sessions.send(legacy.id, "first send", OWNER_ID, legacyId), { sessionId: legacy.id, runId: old.runId, state: "finished", repeat: true }, `a v0.5 session's send repeats ${when}`);
    assert.deepEqual(await sessions.create("same", OWNER_ID, undefined, REQUEST), { sessionId: made.id, runId: made.runId, state: "finished", repeat: true }, `the create repeats ${when}`);
    assert.equal(sessions.list().length, 2, `no session made ${when}`);
  };
  await check(before.sessions, "before a restart");
  assert.deepEqual(before.agent.sent.map((s) => s.prompt), ["same", "follow", "first send"], "nothing ran again");
  await before.sessions.shutdown();
  const after = setup({}, {}, store);
  await after.sessions.load();
  await check(after.sessions, "after a restart");
  assert.equal(after.agent.opens, 0, "nothing ran after the restart");
});

test("concurrent identical creates and sends make one run each (A-30)", async () => {
  const { sessions, agent, store } = setup();
  store.delayMs = 10;
  const [a, b] = await Promise.all([sessions.create("twice", OWNER_ID, undefined, REQUEST), sessions.create("twice", OWNER_ID, undefined, REQUEST)]);
  assert.ok(typeof a === "object" && typeof b === "object");
  assert.equal(a.sessionId, b.sessionId);
  assert.equal(a.runId, b.runId);
  assert.deepEqual([a.repeat, b.repeat], [false, true]);
  assert.equal(sessions.list().length, 1);
  const other = "0e1d2c3b-4a59-4687-9a5b-6c7d8e9f0a1b";
  const [c, d] = await Promise.all([sessions.send(a.sessionId, "again", OWNER_ID, other), sessions.send(a.sessionId, "again", OWNER_ID, other)]);
  assert.ok(typeof c === "object" && typeof d === "object");
  assert.equal(c.runId, d.runId);
  await settled(sessions, a.sessionId);
  assert.equal(sessions.get(a.sessionId)?.runs.length, 2);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["twice", "again"]);
});

test("after a restart a repeated request still finds its run, in any session (A-30)", async () => {
  const store = createMemoryStore();
  const before = setup({}, {}, store);
  const first = await createRun(before.sessions, "kept", OWNER_ID, undefined, REQUEST);
  await settled(before.sessions, first.id);
  await before.sessions.shutdown();
  const after = setup({}, {}, store);
  await after.sessions.load();
  const again = await after.sessions.create("kept", OWNER_ID, undefined, REQUEST);
  assert.deepEqual(again, { sessionId: first.id, runId: first.runId, state: "finished", repeat: true });
  assert.equal(await after.sessions.create("changed", OWNER_ID, undefined, REQUEST), "request-reused");
  assert.equal(after.sessions.list().length, 1);
  assert.equal(after.agent.opens, 0, "nothing ran again");
});

test("create and send refuse a bad author or request ID; send to an unknown session is not-found", async () => {
  const { sessions } = setup();
  for (const bad of [0, -1, 1.5, Number.NaN]) await assert.rejects(sessions.create("x", bad, undefined, REQUEST), TypeError);
  for (const bad of ["", " spaced", "x".repeat(129), "tab\t", "é"]) await assert.rejects(sessions.create("x", OWNER_ID, undefined, bad), TypeError);
  assert.equal(await sessions.create("x", OWNER_ID, "not a repository", REQUEST), "invalid-repository");
  assert.equal(await sessions.send("00000000-0000-4000-8000-000000000000", "x", OWNER_ID, REQUEST), "not-found");
  assert.equal(sessions.list().length, 0);
});

test("while the store is down nothing is accepted, saved or started; the same request is accepted once it is back (A-18, Flow 5)", async () => {
  const { sessions, agent, store, logs } = setup();
  const kept = await createRun(sessions, "before", OWNER_ID);
  await settled(sessions, kept.id);
  await waitFor(() => store.saved.get(kept.id)?.runs[0]?.state === "finished", "the first run's save");
  const saves = store.saves.length;
  store.down = true;
  assert.equal(await sessions.create("during", OWNER_ID, undefined, REQUEST), "unavailable");
  assert.equal(await sessions.send(kept.id, "during", OWNER_ID, REQUEST), "unavailable");
  assert.equal(sessions.list().length, 1, "no session was made");
  assert.equal(sessions.get(kept.id)?.runs.length, 1, "no run was kept in memory");
  assert.equal(agent.sent.length, 1, "nothing started");
  assert.equal(store.saves.length, saves);
  assert.ok(logs.includes(`session ${kept.id} save failed: ECONNREFUSED`), logs.join("\n"));
  assert.ok(!logs.some(leaks));
  store.down = false;
  const retried = await sendRun(sessions, kept.id, "during", OWNER_ID, REQUEST);
  assert.equal(retried.repeat, false, "the refused attempt reserved nothing");
  await settled(sessions, kept.id);
  assert.equal((await sendRun(sessions, kept.id, "during", OWNER_ID, REQUEST)).repeat, true);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["before", "during"], "the retry ran once");
});

test("a reply in flight when the store goes down finishes in memory, logs safely and is caught up by the next save (Flow 5)", async () => {
  const gate = createGate();
  const { sessions, store, logs } = setup(gated({ slow: gate }));
  const run = await createRun(sessions, "slow", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "Reply to: slow", "the reply to stream");
  store.down = true;
  gate.release();
  await settled(sessions, run.id);
  assert.equal(statuses(sessions, run.id)?.[0], "done", "finished in memory");
  await waitFor(() => logs.includes(`session ${run.id} save failed: ECONNREFUSED`), "the failed save's log line");
  assert.equal(store.saved.get(run.id)?.runs[0]?.state, "running", "the store still has it running");
  assert.ok(!logs.some(leaks));
  store.down = false;
  await sendRun(sessions, run.id, "next", OWNER_ID);
  await settled(sessions, run.id);
  await waitFor(() => store.saved.get(run.id)?.runs.every((r) => r.state === "finished") === true, "the catch-up save");
  assert.deepEqual(store.saved.get(run.id)?.messages.map((m) => m.text), ["slow", "Reply to: slow", "next", "Reply to: next"]);
});

test("a start that cannot be saved does not run; the run stays queued and starts once saves work again (A-31, Flow 5)", async () => {
  const gate = createGate();
  const { sessions, agent, store, logs } = setup(gated({ first: gate }));
  const run = await createRun(sessions, "first", OWNER_ID);
  await waitFor(() => agent.sent.length === 1, "the first run to start");
  await sendRun(sessions, run.id, "second", OWNER_ID);
  assert.deepEqual(statuses(sessions, run.id), ["running", "queued"]);
  store.down = true;
  gate.release();
  await waitFor(() => logs.filter((line) => line.endsWith("save failed: ECONNREFUSED")).length >= 2, "the finish and the start to fail");
  assert.equal(agent.sent.length, 1, "the second run did not start");
  assert.deepEqual(statuses(sessions, run.id), ["done", "waiting-capacity"]);
  assert.equal(sessions.get(run.id)?.partial, null);
  store.down = false;
  await settled(sessions, run.id);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["first", "second"]);
  assert.deepEqual(statuses(sessions, run.id), ["done", "done"]);
});

test("three quick sends to one session queue and finish in order; the form never waits (A-04)", async () => {
  const gate = createGate();
  const { sessions, agent } = setup(gated({ one: gate }));
  const run = await createRun(sessions, "one", OWNER_ID);
  await waitFor(() => agent.sent.length === 1, "the first run to start");
  const two = await sendRun(sessions, run.id, "two\nsecond line", OWNER_ID);
  const three = await sendRun(sessions, run.id, "three", OWNER_ID);
  assert.equal(two.state, "queued");
  const view = sessions.get(run.id);
  assert.equal(view?.state, "running");
  assert.equal(view?.status, "running");
  assert.deepEqual(view?.runs.map((r) => [r.seq, r.status, r.firstLine]), [
    [1, "running", "one"],
    [2, "queued", "two"],
    [3, "queued", "three"],
  ]);
  assert.deepEqual(view?.messages.map((m) => m.text), ["one"], "queued prompts are not in the history yet");
  gate.release();
  await settled(sessions, run.id);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["one", "two\nsecond line", "three"]);
  assert.deepEqual(sessions.get(run.id)?.messages.map((m) => m.text), ["one", "Reply to: one", "two\nsecond line", "Reply to: two\nsecond line", "three", "Reply to: three"]);
  assert.deepEqual(statuses(sessions, run.id), ["done", "done", "done"]);
  assert.equal(sessions.get(run.id)?.runs.find((r) => r.id === three.runId)?.seq, 3);
  assert.equal(new Set(agent.sent.map((s) => s.conversation)).size, 1, "one conversation");
});

test("the slots bound concurrent executions; sessions take turns in ready order without starving (A-34)", async () => {
  const gates = { a1: createGate(), a2: createGate(), b1: createGate() };
  let running = 0;
  let most = 0;
  const { sessions, agent } = setup(
    {
      reply: (prompt) => {
        running++;
        most = Math.max(most, running);
        const hold = (gates as Record<string, Gate | undefined>)[prompt]?.promise ?? Promise.resolve();
        return { deltas: [`Reply to: ${prompt}`], hold: hold.then(() => void running--) };
      },
    },
    { capacity: slots(1) },
  );
  const a = await createRun(sessions, "a1", OWNER_ID);
  await waitFor(() => agent.sent.length === 1, "a1 to start");
  await sendRun(sessions, a.id, "a2", OWNER_ID);
  await sendRun(sessions, a.id, "a3", OWNER_ID);
  const b = await createRun(sessions, "b1", OWNER_ID);
  assert.deepEqual(statuses(sessions, b.id), ["waiting-capacity"], "a free session waits for a slot");
  assert.equal(sessions.get(b.id)?.status, "waiting-capacity");
  assert.deepEqual(statuses(sessions, a.id), ["running", "queued", "queued"]);
  gates.a1.release();
  await waitFor(() => agent.sent.length === 2, "the next execution");
  assert.equal(agent.sent[1]?.prompt, "b1", "the session that became ready first goes first");
  assert.deepEqual(statuses(sessions, a.id), ["done", "waiting-capacity", "queued"]);
  gates.b1.release();
  await waitFor(() => agent.sent.length === 3, "a2");
  gates.a2.release();
  await settled(sessions, a.id);
  await settled(sessions, b.id);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["a1", "b1", "a2", "a3"]);
  assert.equal(most, 1, "never more executions than slots");
});

test("every save while a run executes carries its fence; a save after a newer epoch is fenced and logged apart from failures (A-31)", async () => {
  const gate = createGate();
  const base = createMemoryStore();
  const fences: Array<RunFence | undefined> = [];
  const store: MemoryStore = Object.assign(Object.create(base) as MemoryStore, {
    save: (session: StoredSession, fence?: RunFence) => {
      fences.push(fence);
      return base.save(session, fence);
    },
  });
  const { sessions, logs } = setup(gated({ held: gate }), {}, store);
  const run = await createRun(sessions, "held", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "Reply to: held", "the reply");
  assert.deepEqual(fences[0], undefined, "the queued run's save has no running run");
  assert.deepEqual(fences.at(-1), { runId: run.runId, epoch: 1 });
  // Another process took the run over with a newer epoch.
  const saved = base.saved.get(run.id);
  assert.ok(saved?.runs[0]);
  saved.runs[0].epoch = 2;
  gate.release();
  await settled(sessions, run.id);
  await waitFor(() => logs.includes(`session ${run.id} save fenced`), "the fenced save's log line");
  assert.ok(!logs.some((line) => line.includes("save failed")));
  assert.equal(base.saved.get(run.id)?.runs[0]?.state, "running", "the fenced save wrote nothing");
});

test("after shutdown a late reply, delta or tool report changes nothing; the running run is saved running (A-31, Flow 9)", async () => {
  const gate = createGate();
  const { sessions, store } = setup({ reply: () => ({ deltas: ["early"], hold: gate.promise, final: "late" }) });
  const run = await createRun(sessions, "cut", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "early", "the partial reply");
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await sessions.shutdown();
  const saved = store.saved.get(run.id);
  assert.equal(saved?.state, "running");
  assert.equal(saved?.partial, "early");
  assert.equal(saved?.runs[0]?.state, "running");
  const saves = store.saves.length;
  gate.release();
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(store.saves.length, saves, "nothing saved after shutdown");
  assert.deepEqual(events, []);
  assert.equal(sessions.get(run.id)?.partial, "early");
});

test("a run saved running is recovered at load with its partial reply kept, never as a failed v0.5 turn; its queued run follows; a v0.5 one still fails with the restart notice (Flow 9)", async () => {
  const running = storedSession({
    id: "11111111-1111-4111-8111-111111111111",
    state: "running",
    messages: [{ role: "user", text: "prompt 1 <b>", runId: storedRun(1).id }],
    partial: "half",
    runs: [storedRun(1, { state: "running", outcome: undefined, endedAt: undefined }), storedRun(2, { state: "queued", outcome: undefined, startedAt: undefined, endedAt: undefined, epoch: 0 })],
    eventSeq: 3,
  });
  const legacy = storedSession({ id: "22222222-2222-4222-8222-222222222222", state: "running", partial: "cut" });
  // The Copilot home kept the run's conversation.
  const { sessions, agent } = setup({ saved: [running.sdkSessionId ?? ""] }, {}, createMemoryStore([running, legacy]));
  await sessions.load();
  await settled(sessions, running.id);
  const recovered = sessions.get(running.id);
  assert.deepEqual(recovered?.runs.map((r) => r.status), ["done", "done"]);
  assert.deepEqual(recovered?.messages.slice(0, 2), [{ role: "user", text: "prompt 1 <b>", runId: storedRun(1).id }, { role: "assistant", text: "half" }]);
  assert.equal(recovered?.notice, null);
  assert.deepEqual(agent.sent.map((s) => s.prompt), [recoveryMessage(null), "prompt 2 <b>"]);
  const old = sessions.get(legacy.id);
  assert.equal(old?.state, "failed");
  assert.equal(old?.status, "failed");
  assert.equal(old?.notice, RESTART_NOTICE);
});

test("queued runs of free sessions start after load in submission order", async () => {
  const queued = (id: string, n: number, createdAt: string) =>
    storedSession({
      id,
      messages: [],
      runs: [storedRun(n, { state: "queued", outcome: undefined, startedAt: undefined, endedAt: undefined, epoch: 0, createdAt, prompt: `p${n}` })],
      eventSeq: 1,
    });
  const later = queued("33333333-3333-4333-8333-333333333333", 1, "2026-12-20T10:00:05.000Z");
  const earlier = queued("44444444-4444-4444-8444-444444444444", 2, "2026-12-20T10:00:01.000Z");
  const { sessions, agent } = setup({}, { capacity: slots(1) }, createMemoryStore([later, earlier]));
  await sessions.load();
  await settled(sessions, later.id);
  await settled(sessions, earlier.id);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["p2", "p1"]);
});

test("each run executes on its own author's token; missing or expired grants and refusals have their own notices (A-21)", async () => {
  const { sessions, agent, identity, logs } = setup({ openError: (attempt) => (attempt === 3 ? "not-signed-in" : undefined) });
  identity.tokens.set(OTHER_ID, "gho_other_fake_token_0077");
  const run = await createRun(sessions, "mine", OWNER_ID);
  await settled(sessions, run.id);
  await sendRun(sessions, run.id, "theirs", OTHER_ID);
  await settled(sessions, run.id);
  assert.deepEqual(agent.users, [
    { githubId: OWNER_ID, token: AUTHOR_TOKEN },
    { githubId: OTHER_ID, token: "gho_other_fake_token_0077" },
  ]);
  await sendRun(sessions, run.id, "refused", OWNER_ID);
  await settled(sessions, run.id);
  assert.equal(sessions.get(run.id)?.notice, NOTICES["copilot-refused"]);
  identity.tokens.set(OWNER_ID, "expired");
  await sendRun(sessions, run.id, "expired", OWNER_ID);
  await settled(sessions, run.id);
  assert.equal(sessions.get(run.id)?.notice, NOTICES["signin-needed"]);
  identity.tokens.set(OWNER_ID, undefined);
  await sendRun(sessions, run.id, "missing", OWNER_ID);
  await settled(sessions, run.id);
  assert.equal(sessions.get(run.id)?.notice, NOTICES["signin-needed"]);
  assert.equal(agent.opens, 3, "no execution without credentials reached the adapter");
  assert.deepEqual(statuses(sessions, run.id), ["done", "done", "failed", "failed", "failed"]);
  assert.deepEqual(logs.filter((line) => line.includes("turn failed")), [
    `session ${run.id} turn failed: copilot-refused (Error)`,
    `session ${run.id} turn failed: signin-needed (SigninNeeded)`,
    `session ${run.id} turn failed: signin-needed (SigninNeeded)`,
  ]);
});

test("the new notices name what to do; github-refused names the repository", () => {
  assert.equal(NOTICES["signin-needed"], "Your GitHub sign-in is missing or has expired. Sign out, sign in with GitHub again, then send again.");
  assert.equal(NOTICES["copilot-refused"], "Copilot rejected your sign-in. Sign out, sign in with GitHub again, then send again.");
  assert.equal(
    noticeFor("github-refused", "octo/demo"),
    "GitHub refused access to octo/demo. Check that your account can read it, sign in again, then send again.",
  );
  assert.equal(noticeFor("network", null), NOTICES.network);
});

test("run states have the page labels; runs-changed carries every run at the committed sequence (C-02, C-03)", async () => {
  assert.deepEqual(Object.values(RUN_LABELS), ["Queued", "Waiting for capacity", "Running", "Waiting for your answer", "Stopped", "Blocked", "Done", "Failed"]);
  assert.equal(firstLineOf("\n  \n  first   line \nsecond"), "first line");
  const { sessions } = setup();
  const events: SessionEvent[] = [];
  const run = await createRun(sessions, "watched", OWNER_ID);
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await sendRun(sessions, run.id, "more", OWNER_ID);
  await settled(sessions, run.id);
  const changes = events.filter((event) => event.type === "runs-changed");
  assert.ok(changes.length >= 3);
  const seqs = changes.map((event) => (event.type === "runs-changed" ? event.seq : -1));
  assert.deepEqual(seqs, [...seqs].sort((x, y) => x - y), "sequences never go back");
  const last = changes.at(-1);
  assert.equal(last?.type === "runs-changed" && last.status, "done");
  assert.equal(last?.type === "runs-changed" && last.seq, sessions.get(run.id)?.eventSeq);
  const started = events.find((event) => event.type === "turn-started");
  assert.equal(started?.type === "turn-started" && started.prompt, "more");
  assert.equal(sessions.list()[0]?.status, "done");
});
