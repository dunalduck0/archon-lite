// C-03 Sessions over the C-04 stand-in: records, titles, ordering, the queue (A-04),
// parallel sessions, failure handling (Flow 3, A-05) and every run on its author's own token
// (A-21). Runs, request IDs, slots and outages: runs.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { AgentError } from "../../src/agent/agent.ts";
import { NOTICES, createSessions, titleOf } from "../../src/sessions/sessions.ts";
import type { Message, Scope, SessionEvent, SessionView, Sessions } from "../../src/sessions/sessions.ts";
import { leaks } from "../support/hostile.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import { AUTHOR_TOKEN, createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { createRun, sendRun } from "../support/runs.ts";
import { waitFor } from "../support/wait.ts";
import { OWNER_ID } from "../support/store-records.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function setup(options: ScriptedAgentOptions = {}) {
  const agent = createScriptedAgent(options);
  const logs: string[] = [];
  const identity = tokenStub();
  const sessions = createSessions(agent, createMemoryStore(), identity, { log: (line) => logs.push(line) });
  return { agent, sessions, logs, tokens: identity.tokens };
}

function settled(sessions: Sessions, id: string): Promise<void> {
  return waitFor(() => sessions.get(id)?.state !== "running", `session ${id} to settle`);
}

/** The history without the run IDs that link prompts to their runs. */
function plain(view: SessionView | undefined): Array<Omit<Message, "runId">> | undefined {
  return view?.messages.map(({ runId: _runId, ...message }) => message);
}

test("titles collapse whitespace and shorten to 80 characters with an ellipsis", () => {
  assert.equal(titleOf("  Fix \n\t the   build  "), "Fix the build");
  const exact = "x".repeat(80);
  assert.equal(titleOf(exact), exact);
  const long = titleOf("y".repeat(81));
  assert.equal(long, `${"y".repeat(79)}…`);
  assert.equal([...long].length, 80);
  const emoji = titleOf("😀".repeat(100));
  assert.equal([...emoji].length, 80, "cut by characters, not UTF-16 units");
  assert.ok(emoji.endsWith("😀…"));
});

test("each session records its author's GitHub ID, saved with every record and kept by recovery; create refuses anything else", async () => {
  const store = createMemoryStore();
  const sessions = createSessions(createScriptedAgent(), store, tokenStub(), { log: () => {} });
  const created = await createRun(sessions, "authored", 77);
  await settled(sessions, created.id);
  await waitFor(() => store.saved.get(created.id)?.state === "idle", "the final save");
  assert.ok(store.saves.length > 0 && store.saves.every((record) => record.authorId === 77));
  const again = createSessions(createScriptedAgent(), store, tokenStub(), { log: () => {} });
  await again.load();
  await sendRun(again, created.id, "more", OWNER_ID);
  await settled(again, created.id);
  await waitFor(() => store.saved.get(created.id)?.messages.at(-1)?.text === "Reply to: more", "the reply is saved");
  assert.equal(store.saved.get(created.id)?.authorId, 77, "kept after a restart");
  for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(createRun(sessions, "x", bad), TypeError, String(bad));
  }
  assert.equal(sessions.list().length, 1, "nothing was created");
});

test("create starts the first turn: running with a partial reply, then idle with the final reply", async () => {
  const gate = createGate();
  const { sessions } = setup({ reply: () => ({ deltas: ["Hel", "lo"], hold: gate.promise, final: "Hello!" }) });
  const created = await createRun(sessions, "Say  hello\n", OWNER_ID);
  assert.match(created.id, UUID);
  assert.equal(sessions.get(created.id)?.title, "Say hello");
  await waitFor(() => sessions.get(created.id)?.partial === "Hello", "partial reply");
  const running = sessions.get(created.id);
  assert.equal(running?.state, "running");
  assert.deepEqual(plain(running), [{ role: "user", text: "Say  hello\n" }], "prompt whitespace is kept");
  gate.release();
  await settled(sessions, created.id);
  const done = sessions.get(created.id);
  assert.equal(done?.state, "idle");
  assert.equal(done?.partial, null);
  assert.equal(done?.notice, null);
  assert.deepEqual(plain(done), [
    { role: "user", text: "Say  hello\n" },
    { role: "assistant", text: "Hello!" },
  ]);
});

test("follow-ups use the same conversation; the list shows newest activity first", async () => {
  const { sessions, agent } = setup();
  const a = await createRun(sessions, "first", OWNER_ID);
  await settled(sessions, a.id);
  const b = await createRun(sessions, "second", OWNER_ID);
  await settled(sessions, b.id);
  assert.deepEqual(sessions.list().map((s) => s.id), [b.id, a.id]);

  await sendRun(sessions, a.id, "follow-up", OWNER_ID);
  await settled(sessions, a.id);
  assert.deepEqual(sessions.list().map((s) => s.id), [a.id, b.id]);
  const first = agent.sent.filter((s) => s.prompt === "first" || s.prompt === "follow-up");
  assert.equal(first[0]?.conversation, first[1]?.conversation, "same SDK conversation");
  assert.equal(agent.opens, 3, "each turn opens the session's conversation with its author's token");
  assert.deepEqual(agent.resumeIds, [undefined, undefined, "conversation-1"], "the follow-up resumes the session's conversation");
  assert.deepEqual(sessions.get(a.id)?.messages.map((m) => m.text), [
    "first",
    "Reply to: first",
    "follow-up",
    "Reply to: follow-up",
  ]);
  const summary = sessions.list()[0];
  assert.equal(summary?.state, "idle");
  assert.ok(summary?.lastActivity instanceof Date);
});

test("a send during a run queues behind it, leaving the running reply alone; another session progresses meanwhile (A-04)", async () => {
  const gate = createGate();
  const { sessions } = setup({
    reply: (prompt) => (prompt === "slow" ? { deltas: ["partial"], hold: gate.promise } : { deltas: ["fast reply"] }),
  });
  const slow = await createRun(sessions, "slow", OWNER_ID);
  await waitFor(() => sessions.get(slow.id)?.partial === "partial", "slow partial");
  const queued = await sendRun(sessions, slow.id, "again", OWNER_ID);
  assert.equal(queued.state, "queued");
  const view = sessions.get(slow.id);
  assert.equal(view?.partial, "partial");
  assert.deepEqual(view?.messages.map((m) => m.text), ["slow"], "the queued prompt is not in the history yet");
  assert.deepEqual(view?.runs.map((r) => r.status), ["running", "queued"]);

  const other = await createRun(sessions, "other", OWNER_ID);
  await settled(sessions, other.id);
  assert.equal(sessions.get(other.id)?.state, "idle");
  assert.equal(sessions.get(slow.id)?.state, "running");
  gate.release();
  await settled(sessions, slow.id);
  assert.deepEqual(sessions.get(slow.id)?.messages.map((m) => m.text), ["slow", "partial", "again", "fast reply"]);
});

test("unknown IDs are not found", async () => {
  const { sessions } = setup();
  assert.equal(await sessions.send("00000000-0000-4000-8000-000000000000", "hi", OWNER_ID, "a-request"), "not-found");
  assert.equal(sessions.get("nope"), undefined);
});

test("a failed opening shows the fixed notice and failed state; the next send opens again (Flow 3)", async () => {
  const { sessions, agent, logs } = setup({ openError: (attempt) => (attempt === 1 ? "not-signed-in" : undefined) });
  const s = await createRun(sessions, "hello secret prompt", OWNER_ID);
  await settled(sessions, s.id);
  const failed = sessions.get(s.id);
  assert.equal(failed?.state, "failed");
  assert.equal(failed?.notice, NOTICES["copilot-refused"]);
  assert.deepEqual(plain(failed), [
    { role: "user", text: "hello secret prompt" },
    { role: "notice", text: NOTICES["copilot-refused"] },
  ]);
  assert.equal(sessions.list()[0]?.state, "failed");
  assert.equal(sessions.list()[0]?.status, "failed");
  assert.deepEqual(logs, [`session ${s.id} turn failed: copilot-refused (Error)`]);

  await sendRun(sessions, s.id, "retry", OWNER_ID);
  await settled(sessions, s.id);
  assert.equal(agent.opens, 2);
  const retried = sessions.get(s.id);
  assert.equal(retried?.state, "idle");
  assert.equal(retried?.notice, null);
  assert.equal(retried?.messages.at(-1)?.text, "Reply to: retry");
});

test("a mid-reply failure keeps the partial text then the notice, for every category (A-05)", async () => {
  for (const [category, kind] of [["not-signed-in", "copilot-refused"], ["network", "network"], ["model", "model"], ["unavailable", "unavailable"]] as const) {
    const { sessions, agent, logs } = setup({
      reply: (prompt) => (prompt === "boom" ? { deltas: ["half a re", "ply"], error: category } : { deltas: ["fine"] }),
    });
    const s = await createRun(sessions, "boom", OWNER_ID);
    await settled(sessions, s.id);
    const view = sessions.get(s.id);
    assert.equal(view?.state, "failed", category);
    assert.deepEqual(plain(view), [
      { role: "user", text: "boom" },
      { role: "assistant", text: "half a reply" },
      { role: "notice", text: NOTICES[kind] },
    ]);
    assert.ok(!leaks(JSON.stringify(view)), `${category}: no raw error in the session`);
    assert.deepEqual(logs, [`session ${s.id} turn failed: ${kind} (Error)`]);
    assert.ok(!logs.some((line) => leaks(line) || line.includes("boom") || line.includes("half")));

    await sendRun(sessions, s.id, "again", OWNER_ID);
    await settled(sessions, s.id);
    assert.equal(sessions.get(s.id)?.state, "idle");
    assert.equal(agent.opens, 2);
    assert.deepEqual(agent.sent.map((sent) => sent.conversation), [1, 1], "the conversation survives a mid-reply failure");
  }
});

test("a raw (non-AgentError) rejection is treated as unavailable without exposing it", async () => {
  const raw = new TypeError("Bearer ghp_FAKE_TEST_TOKEN_not_a_secret");
  const agent = {
    async openConversation() {
      return {
        id: "raw-1",
        resumed: false,
        async send(): Promise<string> {
          throw raw;
        },
        cancel() {},
      };
    },
    async close() {},
  };
  const logs: string[] = [];
  const sessions = createSessions(agent, createMemoryStore(), tokenStub(), { log: (line) => logs.push(line) });
  const s = await createRun(sessions, "x", OWNER_ID);
  await settled(sessions, s.id);
  assert.equal(sessions.get(s.id)?.notice, NOTICES.unavailable);
  assert.ok(!leaks(JSON.stringify(sessions.get(s.id))));
  assert.deepEqual(logs, [`session ${s.id} turn failed: unavailable (TypeError)`]);
  assert.ok(new AgentError("model") instanceof Error);
});

function record(sessions: Sessions, scope: Scope): { events: SessionEvent[]; stop(): void } {
  const events: SessionEvent[] = [];
  const stop = sessions.subscribe(scope, (event) => events.push(event));
  return { events, stop };
}

const changed = (events: SessionEvent[]) => events.filter((e) => e.type === "session-changed");

test("a session subscriber sees turn-started, reply-delta, turn-finished and session-changed in order", async () => {
  const gate = createGate();
  const { sessions } = setup({ reply: () => ({ deltas: ["Hel", "lo"], hold: gate.promise, final: "Hello!" }) });
  const list = record(sessions, "list");
  const s = await createRun(sessions, "hi", OWNER_ID);
  const one = record(sessions, { id: s.id });
  await waitFor(() => sessions.get(s.id)?.partial === "Hello", "partial");
  gate.release();
  await settled(sessions, s.id);
  await sendRun(sessions, s.id, "again", OWNER_ID);
  await settled(sessions, s.id);

  // From the first reply text on (the first run may start before the subscription); runs-changed: runs.test.ts.
  const seen = one.events.slice(one.events.findIndex((e) => e.type === "reply-delta")).filter((e) => e.type !== "runs-changed");
  assert.deepEqual(seen.map((e) => e.type), [
    "reply-delta",
    "reply-delta",
    "turn-finished",
    "session-changed",
    "session-changed",
    "turn-started",
    "session-changed",
    "reply-delta",
    "reply-delta",
    "turn-finished",
    "session-changed",
  ]);
  assert.deepEqual(seen[0], { type: "reply-delta", id: s.id, text: "Hel" });
  assert.deepEqual(seen[2], { type: "turn-finished", id: s.id, seq: 3, reply: "Hello!" });
  const again = sessions.get(s.id)?.runs[1];
  assert.deepEqual(seen[5], { type: "turn-started", id: s.id, seq: 5, runId: again?.id, prompt: "again" });
  const states = changed(seen).map((e) => (e.type === "session-changed" ? `${e.session.state}/${e.session.status}` : ""));
  assert.deepEqual(states, ["idle/done", "running/queued", "running/running", "idle/done"]);
  const last = changed(seen).at(-1);
  assert.deepEqual(last?.type === "session-changed" ? last.session : undefined, sessions.list()[0]);

  // The list scope gets only summaries, from creation on (accepted, started, finished each time), and never message text.
  assert.deepEqual(list.events.map((e) => e.type), Array(6).fill("session-changed"));
  assert.ok(!JSON.stringify(list.events).includes("Hel") && !JSON.stringify(list.events).includes("again"));
  list.stop();
  one.stop();
});

test("a failed turn emits turn-failed with the kept partial and fixed notice only (A-05)", async () => {
  const { sessions } = setup({
    openError: (attempt) => (attempt === 1 ? "not-signed-in" : undefined),
    reply: (prompt) => (prompt === "boom" ? { deltas: ["half"], error: "network" } : { deltas: ["ok"] }),
  });
  const list = record(sessions, "list");
  const s = await createRun(sessions, "first", OWNER_ID);
  await settled(sessions, s.id);
  assert.equal(sessions.get(s.id)?.notice, NOTICES["copilot-refused"]);
  const one = record(sessions, { id: s.id });
  await sendRun(sessions, s.id, "boom", OWNER_ID);
  await settled(sessions, s.id);
  const failed = one.events.filter((e) => e.type === "turn-failed");
  assert.deepEqual(failed, [{ type: "turn-failed", id: s.id, seq: 6, interrupted: null, partial: "half", notice: NOTICES.network }]);
  const states = changed(list.events).map((e) => (e.type === "session-changed" ? e.session.state : ""));
  assert.deepEqual(states, ["running", "running", "failed", "running", "running", "failed"]);
  assert.ok(!leaks(JSON.stringify([...one.events, ...list.events])));
});

test("subscribers see only their scope; another session's messages never leak", async () => {
  const { sessions } = setup();
  const a = await createRun(sessions, "alpha secret", OWNER_ID);
  await settled(sessions, a.id);
  const onA = record(sessions, { id: a.id });
  const b = await createRun(sessions, "beta secret", OWNER_ID);
  await settled(sessions, b.id);
  assert.deepEqual(onA.events, [], "nothing from session b reaches a's subscriber");
  const unknown = record(sessions, { id: "00000000-0000-4000-8000-000000000000" });
  await sendRun(sessions, a.id, "more", OWNER_ID);
  await settled(sessions, a.id);
  assert.ok(onA.events.length > 0);
  assert.ok(!JSON.stringify(onA.events).includes("beta"));
  assert.deepEqual(unknown.events, []);
});

test("unsubscribing stops delivery but not the turn; a throwing listener harms nothing", async () => {
  const gate = createGate();
  const { sessions, logs } = setup({ reply: () => ({ deltas: ["one", "two"], hold: gate.promise }) });
  const s = await createRun(sessions, "x", OWNER_ID);
  const dropped = record(sessions, { id: s.id });
  const stop = sessions.subscribe({ id: s.id }, () => {
    throw new TypeError("Bearer ghp_FAKE_TEST_TOKEN_not_a_secret");
  });
  const kept = record(sessions, { id: s.id });
  await waitFor(() => sessions.get(s.id)?.partial === "onetwo", "partial");
  dropped.stop();
  dropped.stop();
  const seen = dropped.events.length;
  gate.release();
  await settled(sessions, s.id);
  assert.equal(dropped.events.length, seen, "no events after unsubscribe");
  assert.equal(sessions.get(s.id)?.state, "idle", "the turn finished without its subscriber");
  assert.deepEqual(sessions.get(s.id)?.messages.at(-1), { role: "assistant", text: "onetwo" });
  assert.ok(kept.events.some((e) => e.type === "turn-finished"), "other listeners still get events");
  assert.ok(logs.length > 0 && logs.every((line) => line === "session subscriber failed: TypeError"));
  stop();
});

test("callers cannot change records through returned values", async () => {
  const { sessions } = setup();
  const s = await createRun(sessions, "hi", OWNER_ID);
  await settled(sessions, s.id);
  const view = sessions.get(s.id);
  view?.messages.push({ role: "user", text: "injected" });
  assert.equal(sessions.get(s.id)?.messages.length, 2);
});

test("every turn runs on its author's current token; a new token applies from the next turn (A-21)", async () => {
  const gate = createGate();
  const { sessions, agent, tokens } = setup({ reply: (prompt) => (prompt === "slow" ? { deltas: ["s"], hold: gate.promise } : { deltas: ["ok"] }) });
  const mine = await createRun(sessions, "slow", OWNER_ID);
  const theirs = await createRun(sessions, "hello", 77);
  await waitFor(() => sessions.get(mine.id)?.partial === "s", "the slow turn runs");
  await settled(sessions, theirs.id);
  assert.deepEqual(agent.users, [
    { githubId: OWNER_ID, token: AUTHOR_TOKEN },
    { githubId: 77, token: AUTHOR_TOKEN },
  ]);
  tokens.set(OWNER_ID, "gho_renewed_fake_token_0002");
  assert.equal(sessions.get(mine.id)?.state, "running", "the active turn is not interrupted");
  gate.release();
  await settled(sessions, mine.id);
  assert.equal(sessions.get(mine.id)?.state, "idle");
  await sendRun(sessions, mine.id, "next", OWNER_ID);
  await settled(sessions, mine.id);
  assert.deepEqual(agent.users.at(-1), { githubId: OWNER_ID, token: "gho_renewed_fake_token_0002" });
  assert.equal(agent.resumeIds.at(-1), "conversation-1", "the same conversation continues");
  // Another author's run keeps that author's token, never the viewer's or the owner's.
  await sendRun(sessions, theirs.id, "more", 77);
  await settled(sessions, theirs.id);
  assert.deepEqual(agent.users.at(-1), { githubId: 77, token: AUTHOR_TOKEN });
});

test("a missing token fails the run with the signin-needed notice and nothing reaches Copilot (A-21)", async () => {
  const { sessions, agent, logs, tokens } = setup();
  tokens.set(OWNER_ID, undefined);
  const s = await createRun(sessions, "hello secret prompt", OWNER_ID);
  await settled(sessions, s.id);
  const failed = sessions.get(s.id);
  assert.equal(failed?.state, "failed");
  assert.deepEqual(plain(failed), [
    { role: "user", text: "hello secret prompt" },
    { role: "notice", text: NOTICES["signin-needed"] },
  ]);
  assert.equal(agent.opens, 0, "no conversation was opened");
  assert.deepEqual(agent.sent, []);
  assert.deepEqual(logs, [`session ${s.id} turn failed: signin-needed (SigninNeeded)`]);
  // After signing in again the next send works.
  tokens.delete(OWNER_ID);
  await sendRun(sessions, s.id, "again", OWNER_ID);
  await settled(sessions, s.id);
  assert.equal(sessions.get(s.id)?.state, "idle");
  assert.deepEqual(agent.users, [{ githubId: OWNER_ID, token: AUTHOR_TOKEN }]);
});

test("a token Copilot rejects fails the run with the copilot-refused notice; no other token is tried", async () => {
  const { sessions, agent, logs } = setup({ openError: () => "not-signed-in" });
  const s = await createRun(sessions, "hi", 77);
  await settled(sessions, s.id);
  assert.equal(sessions.get(s.id)?.notice, NOTICES["copilot-refused"]);
  assert.deepEqual(agent.users, [{ githubId: 77, token: AUTHOR_TOKEN }], "one attempt, with the author's token only");
  assert.deepEqual(logs, [`session ${s.id} turn failed: copilot-refused (Error)`]);
});
