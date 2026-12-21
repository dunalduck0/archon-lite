// C-03 Stop, withdraw and Resume over the C-05 stand-in (M-20): the Stop is saved with a new epoch
// before anything is cancelled, the partial reply and the call it cut off are kept, the slot is
// released once the execution has ended, late deltas, tools, saves and completions are fenced
// (A-31), a withdrawn run never starts, Resume applies only to its author while the session is free
// and starts once, and refused or unsaved controls change nothing (Flow 5, Flow 7).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { RESUME_MESSAGE, STOPPED_NOTICE, createSessions } from "../../src/sessions/sessions.ts";
import type { Capacity, SessionEvent, Sessions, SessionsOptions } from "../../src/sessions/sessions.ts";
import type { AgentTool } from "../../src/agent/agent.ts";
import { TOOL_REFUSED, createTools } from "../../src/tools/tools.ts";
import type { Tools } from "../../src/tools/tools.ts";
import type { Workspaces } from "../../src/workspaces/workspaces.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import { inertWorkspaces } from "../support/git-fixture.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createRun, sendRun } from "../support/runs.ts";
import { createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { Gate, ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { OWNER_ID } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

const OTHER_ID = 77;

function slots(n: number): Capacity {
  return { cores: n * 2, memAvailableKiB: 64 * 1024 * 1024, slots: n };
}

function setup(script: ScriptedAgentOptions = {}, options: SessionsOptions = {}, store: MemoryStore = createMemoryStore()) {
  const agent = createScriptedAgent(script);
  const sessions = createSessions(agent, store, tokenStub(), { log: () => {}, retryMs: 20, ...options });
  return { agent, sessions, store };
}

/** A reply that streams `first`, then holds until its prompt's gate opens and streams " late". */
function gated(gates: Record<string, Gate>): ScriptedAgentOptions {
  return {
    reply: (prompt) => {
      const gate = gates[prompt];
      return gate ? { deltas: [`${prompt}: first`], hold: gate.promise, final: `${prompt}: final` } : { deltas: [`Reply to: ${prompt}`] };
    },
  };
}

const statuses = (sessions: Sessions, id: string) => sessions.get(id)?.runs.map((run) => run.status);
const savedRun = (store: MemoryStore, id: string, runId: string) => store.saved.get(id)?.runs.find((run) => run.id === runId);

test("Stop is saved stopped with a new epoch before the reply is cancelled; the partial reply and the notice stay, and the next queued run starts only once the execution has ended (A-31, Flow 7)", async () => {
  const gate = createGate();
  // The adapter ignores the cancel and goes on, as a late SDK might: its completion must count for nothing.
  const { sessions, agent, store } = setup({ ...gated({ long: gate }), ignoreCancel: true });
  const run = await createRun(sessions, "long", OWNER_ID);
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  const next = await sendRun(sessions, run.id, "next", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "long: first", "the reply to stream");
  assert.deepEqual(sessions.get(run.id)?.runs.map((r) => [r.canStop, r.canResume]), [[true, false], [true, false]]);

  store.delayMs = 30;
  const stopping = sessions.stop(run.id, run.runId, OWNER_ID);
  await waitFor(() => store.maxOverlap > 0, "the Stop's save to begin");
  assert.deepEqual(agent.cancelled, [], "nothing is cancelled before the Stop is saved");
  assert.equal(await stopping, "ok");
  store.delayMs = 0;
  assert.deepEqual(agent.cancelled, [1], "the conversation is cancelled once the Stop is saved");
  const stopped = savedRun(store, run.id, run.runId);
  assert.equal(stopped?.state, "stopped");
  assert.equal(stopped?.epoch, 2, "the Stop raised the epoch");
  assert.equal(stopped?.outcome, undefined);
  assert.ok(stopped?.endedAt);
  assert.deepEqual(store.saved.get(run.id)?.messages.slice(1), [
    { role: "assistant", text: "long: first", runId: run.runId },
    { role: "notice", text: STOPPED_NOTICE, kind: "stopped", runId: run.runId },
  ]);
  const stop = events.find((e) => e.type === "turn-stopped");
  assert.deepEqual(stop, { type: "turn-stopped", id: run.id, seq: 4, interrupted: null, partial: "long: first", notice: STOPPED_NOTICE });

  // The stopped execution has not ended: it keeps its slot and the session.
  await sleep(40);
  assert.deepEqual(statuses(sessions, run.id), ["stopped", "queued"]);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["long"], "the next run waits for the cancelled execution to end");
  assert.equal(sessions.get(run.id)?.runs[0]?.canResume, false, "no Resume while anything else is queued");

  gate.release();
  await waitFor(() => statuses(sessions, run.id)?.[1] === "done", "the next run to finish");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["long", "next"]);
  const view = sessions.get(run.id);
  assert.deepEqual(view?.messages, [
    { role: "user", text: "long", runId: run.runId },
    { role: "assistant", text: "long: first" },
    { role: "notice", text: STOPPED_NOTICE },
    { role: "user", text: "next", runId: next.runId },
    { role: "assistant", text: "Reply to: next" },
  ]);
  assert.ok(!events.some((e) => e.type === "turn-finished" && e.reply === "long: final"), "the late completion was dropped");
  assert.equal(savedRun(store, run.id, run.runId)?.state, "stopped", "the late completion saved nothing");
  assert.ok(store.saves.every((s) => !s.messages.some((m) => m.text === "long: final")));
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok", "stopping a stopped run changes nothing");
  assert.equal(savedRun(store, run.id, run.runId)?.epoch, 2);
});

test("a stopped execution's late deltas and checkpoints are dropped (A-31)", async () => {
  const { sessions, store } = setup({ reply: () => ({ deltas: ["one", " two", " three"], delayMs: 30 }), ignoreCancel: true }, { checkpointMs: 5 });
  const run = await createRun(sessions, "count", OWNER_ID);
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await waitFor(() => sessions.get(run.id)?.partial === "one", "the first delta");
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  assert.equal(await sessions.resume(run.id, run.runId, OWNER_ID), "busy", "not free while the stopped execution drains");
  const saves = store.saves.length;
  const deltas = events.filter((e) => e.type === "reply-delta").length;
  await sleep(150);
  assert.equal(events.filter((e) => e.type === "reply-delta").length, deltas, "no delta after the Stop");
  assert.equal(sessions.get(run.id)?.partial, null);
  assert.equal(store.saves.length, saves, "nothing more was saved");
  assert.deepEqual(store.saved.get(run.id)?.messages.map((m) => m.text), ["count", "one", STOPPED_NOTICE]);

  assert.equal(await sessions.resume(run.id, run.runId, OWNER_ID), "ok", "free once the stopped execution has ended");
  await waitFor(() => store.saved.get(run.id)?.runs[0]?.state === "finished", "the resumed run to finish");
  assert.deepEqual(store.saved.get(run.id)?.messages.map((m) => m.text), ["count", "one", STOPPED_NOTICE, "one two three"], "only the new execution's reply was added");
});

test("Stop of a repository run kills its command, records the call as interrupted, and its tools answer nothing afterwards (A-31, C-13, C-14)", async () => {
  const runner = createFakeRunner([
    (_request, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => resolve("cancelled"), { once: true });
      }),
  ]);
  const workspaces: Workspaces = { ...inertWorkspaces(), prepare: async () => ({ worktree: "/data/worktrees/fixed" }) };
  const given: AgentTool[][] = [];
  const real = createTools({ workspaces, container: runner, log: () => {} });
  const tools: Tools = {
    forSession(sessionId, context, report) {
      const set = real.forSession(sessionId, context, report);
      given.push(set);
      return set;
    },
  };
  const { sessions, agent, store } = setup({ reply: () => ({ toolCalls: [{ name: "run_command", args: { command: "sleep 100" } }], deltas: ["done"] }) }, { workspaces, tools });
  const run = await createRun(sessions, "build it", OWNER_ID, "c1-fixture/demo");
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await waitFor(() => sessions.get(run.id)?.runningTool !== null && sessions.get(run.id)?.runningTool !== undefined, "the command to start");
  assert.equal(runner.signals[0]?.aborted, false);
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  assert.equal(runner.signals[0]?.aborted, true, "the command was killed after the Stop was saved");
  // The committed Stop names the call it cut off, so a page that missed the call's start still shows it (C-02, A-35).
  assert.partialDeepStrictEqual(events.find((e) => e.type === "turn-stopped"), { interrupted: { toolName: "run_command", summary: "sleep 100" }, partial: null });
  await waitFor(() => agent.toolResults.length === 1, "the call to return");
  assert.equal(agent.toolResults[0]?.result, TOOL_REFUSED);
  const saved = store.saved.get(run.id);
  assert.deepEqual(saved?.messages.slice(1), [
    { role: "tool", text: "", toolName: "run_command", summary: "sleep 100", status: "interrupted", runId: run.runId },
    { role: "notice", text: STOPPED_NOTICE, kind: "stopped", runId: run.runId },
  ]);
  assert.equal(saved?.pendingTool, undefined);
  assert.equal(await given[0]?.find((t) => t.name === "list_files")?.run({}), TOOL_REFUSED, "a later call is refused");
  await sleep(20);
  assert.equal(store.saved.get(run.id)?.messages.length, 3, "no tool entry was added after the Stop");
});

test("a queued run starts only once the stopped run's command has ended, not just its reply (Flow 7, A-31)", async () => {
  const ended = createGate();
  const runner = createFakeRunner([
    (_request, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => void ended.promise.then(() => resolve("cancelled")), { once: true });
      }),
  ]);
  const workspaces: Workspaces = { ...inertWorkspaces(), prepare: async () => ({ worktree: "/data/worktrees/fixed" }) };
  const tools = createTools({ workspaces, container: runner, log: () => {} });
  const { sessions, agent } = setup({ reply: (prompt) => (prompt === "build" ? { toolCalls: [{ name: "run_command", args: { command: "sleep 100" } }] } : { deltas: [`Reply to: ${prompt}`] }) }, { workspaces, tools });
  const run = await createRun(sessions, "build", OWNER_ID, "c1-fixture/demo");
  await waitFor(() => (sessions.get(run.id)?.runningTool ?? null) !== null, "the command to start");
  const next = await sendRun(sessions, run.id, "next", OWNER_ID);
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  assert.equal(runner.signals[0]?.aborted, true, "the command is being killed");
  await sleep(60);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["build"], "the next run waits while the killed command is still ending");
  assert.deepEqual(statuses(sessions, run.id), ["stopped", "queued"]);
  ended.release();
  await waitFor(() => statuses(sessions, run.id)?.[1] === "done", "the next run to finish");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["build", "next"]);
  assert.equal(next.state, "queued");
});

test("a queued run withdrawn while waiting for capacity never starts; it leaves no entry and Resume of a run that never started sends its prompt (C-03)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(gated({ busy: gate }), { capacity: slots(1) });
  const busy = await createRun(sessions, "busy", OWNER_ID);
  await waitFor(() => sessions.get(busy.id)?.partial === "busy: first", "the slot to be taken");
  const waiting = await createRun(sessions, "withdrawn", OWNER_ID);
  assert.deepEqual(statuses(sessions, waiting.id), ["waiting-capacity"]);
  assert.equal(await sessions.stop(waiting.id, waiting.runId, OWNER_ID), "ok");
  assert.deepEqual(statuses(sessions, waiting.id), ["stopped"]);
  assert.equal(sessions.get(waiting.id)?.runs[0]?.started, false);
  gate.release();
  await waitFor(() => statuses(sessions, busy.id)?.[0] === "done", "the busy run to finish");
  await sleep(30);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["busy"], "the withdrawn run never started");
  const saved = savedRun(store, waiting.id, waiting.runId);
  assert.equal(saved?.state, "stopped");
  assert.equal(saved?.startedAt, undefined);
  assert.equal(saved?.epoch, 1);
  assert.deepEqual(store.saved.get(waiting.id)?.messages, [], "a withdrawn run leaves no entry");

  assert.equal(sessions.get(waiting.id)?.runs[0]?.canResume, true);
  assert.equal(await sessions.resume(waiting.id, waiting.runId, OWNER_ID), "ok");
  await waitFor(() => statuses(sessions, waiting.id)?.[0] === "done", "the resumed run to finish");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["busy", "withdrawn"], "a run that never started sends its prompt");
  assert.deepEqual(sessions.get(waiting.id)?.messages, [
    { role: "user", text: "withdrawn", runId: waiting.runId },
    { role: "assistant", text: "Reply to: withdrawn" },
  ]);
  assert.equal(savedRun(store, waiting.id, waiting.runId)?.epoch, 2);
});

test("a run withdrawn while its start is being saved never acts: the Stop follows the start and ends it before the adapter (A-31)", async () => {
  const store = createMemoryStore();
  const { sessions, agent } = setup({}, {}, store);
  store.delayMs = 20;
  const run = await createRun(sessions, "racing", OWNER_ID);
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  store.delayMs = 0;
  await sleep(30);
  assert.equal(agent.opens, 0, "the stopped execution never reached the adapter");
  assert.deepEqual(statuses(sessions, run.id), ["stopped"]);
  assert.equal(sessions.get(run.id)?.state, "idle");
  // Its slot came back: the session takes the next run.
  await sendRun(sessions, run.id, "after", OWNER_ID);
  await waitFor(() => statuses(sessions, run.id)?.[1] === "done", "the next run to finish");
});

test("a repository run withdrawn while its start is being saved prepares no working copy (A-31)", async () => {
  const store = createMemoryStore();
  let prepares = 0;
  const workspaces: Workspaces = { ...inertWorkspaces(), prepare: async () => (prepares++, { worktree: "/data/worktrees/fixed" }) };
  const tools = createTools({ workspaces, container: createFakeRunner([]), log: () => {} });
  const { sessions, agent } = setup({}, { workspaces, tools }, store);
  store.delayMs = 20;
  const run = await createRun(sessions, "racing", OWNER_ID, "c1-fixture/demo");
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  store.delayMs = 0;
  await sleep(30);
  assert.equal(prepares, 0, "no clone with the author's token while the Stop was being saved");
  assert.equal(agent.opens, 0);
  assert.deepEqual(statuses(sessions, run.id), ["stopped"]);
});

test("Resume waits for a free session: refused while a run runs or is queued; a free Resume starts once on the same conversation with the continuation message (C-03, Flow 7)", async () => {
  const first = createGate();
  const second = createGate();
  const { sessions, agent, store } = setup(gated({ long: first, other: second }));
  const run = await createRun(sessions, "long", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "long: first", "the reply to stream");
  assert.equal(await sessions.resume(run.id, run.runId, OWNER_ID), "busy", "a running run cannot be resumed");
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  await waitFor(() => sessions.get(run.id)?.runs[0]?.canResume === true, "the cancelled execution to end");
  const other = await sendRun(sessions, run.id, "other", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "other: first", "the other run to start");
  const saves = store.saves.length;
  assert.equal(await sessions.resume(run.id, run.runId, OWNER_ID), "busy", "another run holds the session");
  assert.equal(await sessions.resume(run.id, other.runId, OWNER_ID), "busy", "a running run is not resumed");
  const queued = await sendRun(sessions, run.id, "queued", OWNER_ID);
  assert.equal(await sessions.resume(run.id, queued.runId, OWNER_ID), "busy", "a queued run is not resumed");
  assert.equal(store.saves.length, saves + 1, "only the send was saved");
  second.release();
  await waitFor(() => statuses(sessions, run.id)?.[2] === "done", "the queued run to finish");
  assert.equal(sessions.get(run.id)?.runs[0]?.canResume, true);

  const [a, b] = await Promise.all([sessions.resume(run.id, run.runId, OWNER_ID), sessions.resume(run.id, run.runId, OWNER_ID)]);
  assert.deepEqual([a, b].sort(), ["busy", "ok"], "a second Resume finds the run queued");
  first.release();
  await waitFor(() => statuses(sessions, run.id)?.[0] === "done", "the resumed run to finish");
  const resumed = agent.sent.filter((s) => s.prompt === RESUME_MESSAGE);
  assert.equal(resumed.length, 1, "it started once");
  assert.equal(resumed[0]?.conversation, agent.sent[0]?.conversation, "on the same conversation");
  const saved = savedRun(store, run.id, run.runId);
  assert.equal(saved?.outcome, "done");
  assert.equal(saved?.epoch, 3, "start, Stop, start again");
  const messages = sessions.get(run.id)?.messages ?? [];
  assert.equal(messages.filter((m) => m.role === "user" && m.text === "long").length, 1, "the prompt is not repeated");
  assert.deepEqual(messages.at(-1), { role: "assistant", text: "Reply to: You were stopped and the author resumed this task. Check the working copy and continue." });
});

test("controls by another author, for another session's run or an unknown run, and of a finished run change nothing (C-03)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(gated({ mine: gate }));
  const run = await createRun(sessions, "mine", OWNER_ID);
  const elsewhere = await createRun(sessions, "elsewhere", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "mine: first", "the reply to stream");
  await waitFor(() => statuses(sessions, elsewhere.id)?.[0] === "done", "the other session to finish");
  const saves = store.saves.length;
  assert.equal(await sessions.stop(run.id, run.runId, OTHER_ID), "not-author");
  assert.equal(await sessions.resume(run.id, run.runId, OTHER_ID), "not-author");
  assert.equal(await sessions.stop(run.id, elsewhere.runId, OWNER_ID), "not-found", "a run of another session");
  assert.equal(await sessions.stop(elsewhere.id, run.runId, OWNER_ID), "not-found");
  assert.equal(await sessions.stop(run.id, randomUUID(), OWNER_ID), "not-found");
  assert.equal(await sessions.resume(randomUUID(), run.runId, OWNER_ID), "not-found");
  assert.equal(await sessions.stop(elsewhere.id, elsewhere.runId, OWNER_ID), "ended");
  assert.equal(await sessions.resume(elsewhere.id, elsewhere.runId, OWNER_ID), "ended");
  assert.equal(store.saves.length, saves, "nothing was saved");
  assert.deepEqual(agent.cancelled, []);
  assert.equal(sessions.get(run.id)?.partial, "mine: first");
  gate.release();
  await waitFor(() => statuses(sessions, run.id)?.[0] === "done", "the run to finish");
});

test("a Stop or Resume that cannot be saved is unavailable and changes nothing: the reply goes on (Flow 5)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(gated({ long: gate }));
  const run = await createRun(sessions, "long", OWNER_ID);
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await waitFor(() => sessions.get(run.id)?.partial === "long: first", "the reply to stream");
  store.down = true;
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "unavailable");
  store.down = false;
  assert.deepEqual(agent.cancelled, [], "nothing was cancelled");
  assert.equal(savedRun(store, run.id, run.runId)?.state, "running");
  assert.ok(!events.some((e) => e.type === "turn-stopped" || e.type === "notice"));
  gate.release();
  await waitFor(() => statuses(sessions, run.id)?.[0] === "done", "the reply to finish");
  assert.equal(sessions.get(run.id)?.messages.at(-1)?.text, "long: final");
});

test("a Stop whose save fails keeps what the reply did meanwhile: its deltas, the finished call and the next call go on once the save is refused (Flow 5)", async () => {
  const command = createGate();
  const runner = createFakeRunner([async () => (await command.promise, { exitCode: 0, output: "built", truncated: false })]);
  const workspaces: Workspaces = { ...inertWorkspaces(), prepare: async () => ({ worktree: "/data/worktrees/fixed" }) };
  const tools = createTools({ workspaces, container: runner, log: () => {} });
  const calls = [
    { name: "run_command", args: { command: "make" } },
    { name: "run_command", args: { command: "make check" } },
  ];
  const { sessions, agent, store } = setup({ reply: () => ({ toolCalls: calls, deltas: ["one", " two"], delayMs: 20 }) }, { workspaces, tools });
  const run = await createRun(sessions, "build", OWNER_ID, "c1-fixture/demo");
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await waitFor(() => (sessions.get(run.id)?.runningTool ?? null) !== null, "the command to start");
  store.down = true;
  store.delayMs = 120;
  const stopping = sessions.stop(run.id, run.runId, OWNER_ID);
  await sleep(10);
  command.release();
  await sleep(80);
  assert.equal(await stopping, "unavailable");
  store.down = false;
  store.delayMs = 0;
  assert.deepEqual(agent.cancelled, [], "nothing was cancelled");
  await waitFor(() => statuses(sessions, run.id)?.[0] === "done", "the reply to finish");
  assert.deepEqual(
    events.filter((e) => e.type === "tool-finished" || e.type === "reply-delta").map((e) => e.type),
    ["tool-finished", "tool-finished", "reply-delta", "reply-delta"],
    "both calls' finishes and every delta reached the page",
  );
  assert.equal(runner.requests.length, 2, "the call made while the Stop was being saved ran once it was refused");
  assert.deepEqual(sessions.get(run.id)?.messages.slice(1).map((m) => `${m.role}${"status" in m ? `:${m.status}` : ""}: ${m.text}`), ["tool:ok: Exit code 0\nbuilt", "tool:ok: Exit code 0\n", "assistant: one two"]);
});

test("Stops of the running and the queued run made together are saved one after the other: the running reply acts on nothing until its Stop is known (A-31, C-03)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(gated({ long: gate }));
  const run = await createRun(sessions, "long", OWNER_ID);
  const queued = await sendRun(sessions, run.id, "queued", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "long: first", "the reply to stream");
  store.delayMs = 30;
  const both = Promise.all([sessions.stop(run.id, run.runId, OWNER_ID), sessions.stop(run.id, queued.runId, OWNER_ID)]);
  await waitFor(() => store.maxOverlap > 0, "the first Stop's save to begin");
  // The reply completes while its Stop is being saved: that completion must count for nothing.
  gate.release();
  assert.deepEqual(await both, ["ok", "ok"]);
  store.delayMs = 0;
  assert.deepEqual(agent.cancelled, [1], "the running reply was cancelled");
  assert.deepEqual(statuses(sessions, run.id), ["stopped", "stopped"]);
  const saved = savedRun(store, run.id, run.runId);
  assert.equal(saved?.state, "stopped");
  assert.equal(saved?.outcome, undefined);
  assert.equal(savedRun(store, run.id, queued.runId)?.state, "stopped");
  assert.deepEqual(store.saved.get(run.id)?.messages.map((m) => m.text), ["long", "long: first", STOPPED_NOTICE]);
  await waitFor(() => sessions.get(run.id)?.state === "idle", "the stopped execution to end");
  const after = await sendRun(sessions, run.id, "after", OWNER_ID);
  await waitFor(() => statuses(sessions, run.id)?.[2] === "done", "a later run to finish");
  assert.equal(savedRun(store, run.id, after.runId)?.outcome, "done");
});

test("a Stop by an instance behind a newer saved epoch is fenced: nothing is saved or cancelled (A-31)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(gated({ long: gate }));
  const run = await createRun(sessions, "long", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "long: first", "the reply to stream");
  const newer = savedRun(store, run.id, run.runId);
  assert.ok(newer);
  newer.epoch += 1; // another instance started a newer execution of the run
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "unavailable");
  assert.deepEqual(agent.cancelled, [], "nothing was cancelled");
  assert.deepEqual([savedRun(store, run.id, run.runId)?.state, savedRun(store, run.id, run.runId)?.epoch], ["running", newer.epoch], "the newer execution's save stays");
  gate.release();
});

test("a start by an instance behind a newer saved epoch is fenced: a run withdrawn elsewhere never starts here (A-31, A-32)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(gated({ busy: gate }), { capacity: slots(1) });
  const busy = await createRun(sessions, "busy", OWNER_ID);
  await waitFor(() => sessions.get(busy.id)?.partial === "busy: first", "the slot to be taken");
  const waiting = await createRun(sessions, "waiting", OWNER_ID);
  const elsewhere = savedRun(store, waiting.id, waiting.runId);
  assert.ok(elsewhere);
  // Another instance withdrew it: saved stopped with a new epoch.
  Object.assign(elsewhere, { state: "stopped", epoch: elsewhere.epoch + 1, endedAt: new Date().toISOString() });
  gate.release();
  await waitFor(() => statuses(sessions, busy.id)?.[0] === "done", "the slot to be freed");
  await sleep(80);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["busy"], "the withdrawn run was not started");
  assert.deepEqual([savedRun(store, waiting.id, waiting.runId)?.state, savedRun(store, waiting.id, waiting.runId)?.epoch], ["stopped", elsewhere.epoch]);
  await sessions.shutdown();
});

test("a stopped run survives a restart and can be resumed there; a Resume that cannot be saved leaves it stopped (Flow 5, Flow 7)", async () => {
  const gate = createGate();
  const store = createMemoryStore();
  const before = setup(gated({ long: gate }), {}, store);
  const run = await createRun(before.sessions, "long", OWNER_ID);
  await waitFor(() => before.sessions.get(run.id)?.partial === "long: first", "the reply to stream");
  assert.equal(await before.sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  await waitFor(() => before.sessions.get(run.id)?.runs[0]?.canResume === true, "the execution to end");
  await before.sessions.shutdown();
  gate.release();

  // The Copilot home kept the conversation (C-04): the Resume continues it.
  const after = setup({ ...gated({}), saved: ["conversation-1"] }, {}, store);
  await after.sessions.load();
  const view = after.sessions.get(run.id);
  assert.deepEqual(view?.runs.map((r) => [r.state, r.started, r.canStop, r.canResume]), [["stopped", true, false, true]]);
  assert.equal(view?.state, "idle");
  assert.deepEqual(view?.messages.map((m) => m.text), ["long", "long: first", STOPPED_NOTICE]);

  store.down = true;
  assert.equal(await after.sessions.resume(run.id, run.runId, OWNER_ID), "unavailable");
  store.down = false;
  assert.equal(after.sessions.get(run.id)?.runs[0]?.state, "stopped");
  await sleep(30);
  assert.equal(after.agent.opens, 0, "nothing started");

  assert.equal(await after.sessions.resume(run.id, run.runId, OWNER_ID), "ok");
  await waitFor(() => statuses(after.sessions, run.id)?.[0] === "done", "the resumed run to finish");
  assert.deepEqual(after.agent.sent.map((s) => s.prompt), [RESUME_MESSAGE]);
  assert.deepEqual(after.agent.resumeIds, ["conversation-1"], "the saved conversation is resumed");
});

test("a create's request ID stays request-reused for a send after its first run was withdrawn and a later run started (A-30, S1)", async () => {
  const gate = createGate();
  const request = randomUUID();
  const { sessions } = setup(gated({ busy: gate }), { capacity: slots(1) });
  const busy = await createRun(sessions, "busy", OWNER_ID);
  await waitFor(() => sessions.get(busy.id)?.partial === "busy: first", "the slot to be taken");
  const made = await createRun(sessions, "first", OWNER_ID, undefined, request);
  assert.equal(await sessions.stop(made.id, made.runId, OWNER_ID), "ok");
  const later = await sendRun(sessions, made.id, "second", OWNER_ID);
  gate.release();
  await waitFor(() => statuses(sessions, made.id)?.[1] === "done", "the later run to finish");
  assert.equal(sessions.get(made.id)?.messages[0]?.runId, later.runId, "the history begins with the later run");
  assert.deepEqual(await sessions.create("first", OWNER_ID, undefined, request), { sessionId: made.id, runId: made.runId, state: "stopped", repeat: true });
  assert.equal(await sessions.send(made.id, "first", OWNER_ID, request), "request-reused");
});
