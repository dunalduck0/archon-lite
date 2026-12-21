// C-03 recovery over the C-05 stand-in (M-22, Flow 9): a run saved running, by a shutdown or a
// crash, is recovered once under its author with a new epoch, its cut-off call `interrupted` and
// its partial reply kept, sending C-03's restart message into its resumed conversation (the
// prompt if it had none); a conversation that cannot be resumed blocks it with `context-lost`
// and nothing is re-sent, the third fruitless recovery in a row with `no-progress`; network and
// authorization failures finish it; a blocked run holds its session until Stop or Resume, and a
// Resume of `context-lost` starts a fresh conversation with C-03's warning and the prompt (A-04,
// A-11, A-21, A-31, A-32, A-34).
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import {
  BLOCKED_NOTICES,
  CONTEXT_LOST_MESSAGE,
  NO_PROGRESS_LIMIT,
  RESTART_NOTICE,
  RESUME_MESSAGE,
  RESUME_NOTICE,
  STOPPED_NOTICE,
  answerMessage,
  createSessions,
  noticeFor,
  recoveryMessage,
} from "../../src/sessions/sessions.ts";
import type { Capacity, SessionEvent, Sessions, SessionsOptions } from "../../src/sessions/sessions.ts";
import type { StoredMessage, StoredRun, StoredSession } from "../../src/store/store.ts";
import { createTools } from "../../src/tools/tools.ts";
import type { PrepareRequest, PrepareResult, Workspaces } from "../../src/workspaces/workspaces.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import { inertWorkspaces } from "../support/git-fixture.ts";
import { leaks } from "../support/hostile.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createRun } from "../support/runs.ts";
import { AUTHOR_TOKEN, createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { ScriptedAgent, ScriptedAgentOptions } from "../support/scripted-agent.ts";
import { OWNER_ID, storedRun, storedSession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

/** The conversation every saved record names; agents made with `saved` can resume it. */
const CONVERSATION = "conversation-saved";
const REPOSITORY = "c1-fixture/demo";
const WORKTREE = "/data/worktrees/recovered";

function slots(n: number): Capacity {
  return { cores: n * 2, memAvailableKiB: 64 * 1024 * 1024, slots: n };
}

/** Workspaces whose `prepare` answers `result` (default: a prepared worktree) and records each request. */
function workspacesAnswering(result: PrepareResult = { worktree: WORKTREE }): Workspaces & { requests: PrepareRequest[] } {
  const requests: PrepareRequest[] = [];
  return {
    ...inertWorkspaces(),
    requests,
    async prepare(request) {
      requests.push({ ...request });
      return result;
    },
  };
}

interface Setup {
  store: MemoryStore;
  agent?: ScriptedAgent;
  script?: ScriptedAgentOptions;
  options?: SessionsOptions;
  identity?: ReturnType<typeof tokenStub>;
  workspaces?: Workspaces;
}

/** Sessions over `store`; the agent can resume CONVERSATION unless one is given. */
function setup({ store, agent = createScriptedAgent({ saved: [CONVERSATION] }), options = {}, identity = tokenStub(), workspaces = workspacesAnswering() }: Setup) {
  const logs: string[] = [];
  const tools = createTools({ workspaces, container: createFakeRunner(), log: () => {} });
  const sessions = createSessions(agent, store, identity, { log: (line) => logs.push(line), retryMs: 20, checkpointMs: 10, workspaces, tools, ...options });
  return { agent, sessions, logs };
}

/** Run `n` of a chat-only session, saved running at epoch 1 as a shutdown or a crash left it. */
function runningRun(n: number, overrides: Partial<StoredRun> = {}): StoredRun {
  return storedRun(n, { state: "running", outcome: undefined, endedAt: undefined, seq: 1, ...overrides });
}

function queuedRun(n: number, seq: number, overrides: Partial<StoredRun> = {}): StoredRun {
  return storedRun(n, { state: "queued", outcome: undefined, startedAt: undefined, endedAt: undefined, epoch: 0, seq, ...overrides });
}

/** A chat-only session whose first run (`run`) was running at the restart, with its prompt in the history. */
function savedRunning(id: string, run: StoredRun, overrides: Partial<StoredSession> = {}): StoredSession {
  return storedSession({
    id,
    state: "running",
    messages: [{ role: "user", text: run.prompt, runId: run.id }],
    partial: "",
    sdkSessionId: CONVERSATION,
    runs: [run],
    eventSeq: 2,
    ...overrides,
  });
}

const runOf = (sessions: Sessions, id: string, runId: string) => sessions.get(id)?.runs.find((run) => run.id === runId);
const savedRun = (store: MemoryStore, id: string, runId: string) => store.saved.get(id)?.runs.find((run) => run.id === runId);
const statusIs = (sessions: Sessions, id: string, runId: string, status: string) => () => runOf(sessions, id, runId)?.status === status;

test("graceful restart: a running run is recovered once under its author with a new epoch, its partial reply kept, and C-03's restart message sent into its resumed conversation (Flow 9, A-11, A-21)", async () => {
  const store = createMemoryStore();
  const gate = createGate();
  const agent = createScriptedAgent({ reply: (prompt) => (prompt === "long" ? { deltas: ["part one"], hold: gate.promise } : { deltas: [`Reply to: ${prompt}`] }) });
  const first = setup({ store, agent });
  const run = await createRun(first.sessions, "long", OWNER_ID);
  await waitFor(() => first.sessions.get(run.id)?.partial === "part one", "the partial reply");
  await first.sessions.shutdown();
  assert.equal(savedRun(store, run.id, run.runId)?.state, "running", "shutdown saves the run running");
  const saves = store.saves.length;

  const second = setup({ store, agent });
  const events: SessionEvent[] = [];
  second.sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await second.sessions.load();
  const recovering = store.saves[saves];
  assert.equal(recovering?.runs[0]?.epoch, 2, "the recovery's epoch is saved before it acts");
  assert.equal(recovering?.runs[0]?.state, "running");
  assert.equal(recovering?.runs[0]?.recoveries, 1);
  assert.equal(recovering?.partial, "", "the partial reply moved into the history");
  assert.deepEqual(recovering?.messages.at(-1), { role: "assistant", text: "part one", runId: run.runId });
  assert.equal(agent.opens, 1, "nothing opened before the recovery was saved");

  await waitFor(statusIs(second.sessions, run.id, run.runId, "done"), "the recovered run to finish");
  assert.equal(recoveryMessage(null), "The server restarted while you were working. Check the working copy and continue.");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["long", recoveryMessage(null)]);
  assert.deepEqual(agent.resumeIds, [undefined, "conversation-1"], "the saved conversation is resumed");
  assert.deepEqual(agent.users.map((user) => [user.githubId, user.token]), [[OWNER_ID, AUTHOR_TOKEN], [OWNER_ID, AUTHOR_TOKEN]], "under the run's author (A-21)");
  const saved = savedRun(store, run.id, run.runId);
  assert.equal(saved?.state, "finished");
  assert.equal(saved?.outcome, "done");
  assert.equal(saved?.epoch, 2);
  assert.equal(saved?.recoveries, 0, "the reply was progress");
  assert.deepEqual(store.saved.get(run.id)?.messages, [
    { role: "user", text: "long", runId: run.runId },
    { role: "assistant", text: "part one", runId: run.runId },
    { role: "assistant", text: `Reply to: ${recoveryMessage(null)}`, runId: run.runId },
  ]);
  assert.deepEqual(events.filter((e) => e.type === "turn-started"), [{ type: "turn-started", id: run.id, runId: run.runId, prompt: "long", resumed: true }], "the prompt is not repeated");
  assert.equal(second.sessions.get(run.id)?.notice, null);

  const third = setup({ store, agent });
  await third.sessions.load();
  await sleep(30);
  assert.equal(agent.sent.length, 2, "recovered once: a finished run does not run again");
  gate.release();
});

test("abrupt restart: the new process recovers the run from its last checkpoint once; the stale process's late reply and saves are fenced (A-31, Flow 9)", async () => {
  const store = createMemoryStore();
  const gate = createGate();
  const agent = createScriptedAgent({
    reply: (prompt) => (prompt === "long" ? { deltas: ["checkpointed"], hold: gate.promise, final: "stale reply" } : { deltas: [`Reply to: ${prompt}`] }),
  });
  const stale = setup({ store, agent });
  const run = await createRun(stale.sessions, "long", OWNER_ID);
  await waitFor(() => store.saved.get(run.id)?.partial === "checkpointed", "the checkpoint");

  // The old process is never shut down: it still runs when the new one loads.
  const fresh = setup({ store, agent });
  await fresh.sessions.load();
  await waitFor(statusIs(fresh.sessions, run.id, run.runId, "done"), "the recovered run to finish");
  gate.release();
  await waitFor(() => stale.logs.includes(`session ${run.id} save fenced`), "the stale process's save to be fenced");
  await sleep(20);
  const saved = store.saved.get(run.id);
  assert.equal(saved?.runs[0]?.state, "finished");
  assert.equal(saved?.runs[0]?.epoch, 2);
  assert.ok(!saved?.messages.some((m) => m.text === "stale reply"), "the stale reply wrote nothing");
  assert.deepEqual(saved?.messages.map((m) => m.text), ["long", "checkpointed", `Reply to: ${recoveryMessage(null)}`]);
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["long", recoveryMessage(null)], "recovered once");
});

test("a call cut off by the restart joins the history once as interrupted, before the partial reply; the restart message names it; the worktree is prepared with the author's token (C-03, A-21, A-25)", async () => {
  const run = runningRun(1, { repository: REPOSITORY, prompt: "add multiply" });
  const saved = storedSession({
    id: "1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    state: "running",
    repository: REPOSITORY,
    branch: "archon/1a2b3c4d",
    worktree: WORKTREE,
    messages: [
      { role: "user", text: "add multiply", runId: run.id },
      { role: "tool", text: "1 file", toolName: "list_files", summary: "src", status: "ok", runId: run.id },
    ],
    partial: "Working on",
    pendingTool: { toolName: "run_command", summary: "npm test" },
    sdkSessionId: CONVERSATION,
    runs: [run],
    eventSeq: 4,
  });
  const store = createMemoryStore([saved]);
  const workspaces = workspacesAnswering();
  const { sessions, agent } = setup({ store, workspaces });
  await sessions.load();
  await waitFor(statusIs(sessions, saved.id, run.id, "done"), "the recovered run to finish");
  assert.equal(recoveryMessage("run_command"), "The server restarted while you were working. Your last tool call (run_command) may not have finished. Check the working copy and continue.");
  assert.deepEqual(agent.sent.map((s) => s.prompt), [recoveryMessage("run_command")]);
  assert.deepEqual(agent.resumeIds, [CONVERSATION]);
  assert.deepEqual(workspaces.requests.map((r) => r.token), [AUTHOR_TOKEN]);
  const after = store.saved.get(saved.id);
  assert.equal(after?.pendingTool, undefined);
  assert.deepEqual(after?.messages, [
    { role: "user", text: "add multiply", runId: run.id },
    { role: "tool", text: "1 file", toolName: "list_files", summary: "src", status: "ok", runId: run.id },
    { role: "tool", text: "", toolName: "run_command", summary: "npm test", status: "interrupted", runId: run.id },
    { role: "assistant", text: "Working on", runId: run.id },
    { role: "assistant", text: `Reply to: ${recoveryMessage("run_command")}`, runId: run.id },
  ]);
  assert.equal(after?.repository, REPOSITORY, "the binding is kept");
  assert.equal(after?.runs[0]?.authorId, OWNER_ID);
});

test("with no conversation saved the recovery sends the prompt; one that never reached its session's earlier conversation sends its prompt there (C-03)", async () => {
  const none = savedRunning("10000000-0000-4000-8000-000000000001", runningRun(1, { prompt: "never sent" }), { sdkSessionId: null });
  const earlier = storedRun(2);
  const unsentRun = runningRun(3, { seq: 3, prompt: "cut before sending", startedAt: "2026-12-20T10:00:05.000Z" });
  const unsent = savedRunning("10000000-0000-4000-8000-000000000002", unsentRun, {
    messages: [
      { role: "user", text: earlier.prompt, runId: earlier.id },
      { role: "assistant", text: "earlier reply", runId: earlier.id },
      { role: "user", text: unsentRun.prompt, runId: unsentRun.id },
    ],
    runs: [earlier, unsentRun],
  });
  const store = createMemoryStore([none, unsent]);
  const { sessions, agent } = setup({ store });
  await sessions.load();
  await waitFor(statusIs(sessions, none.id, runningRun(1).id, "done"), "the first recovery");
  await waitFor(statusIs(sessions, unsent.id, unsentRun.id, "done"), "the second recovery");
  assert.deepEqual(agent.sent.map((s) => s.prompt).sort(), ["cut before sending", "never sent"]);
  assert.deepEqual(agent.resumeIds.map(String).sort(), [CONVERSATION, "undefined"]);
  assert.notEqual(store.saved.get(none.id)?.sdkSessionId, null, "the new conversation is saved");
  assert.ok(!store.saved.get(unsent.id)?.messages.some((m) => m.role === "notice"), "its conversation resumed: no notice");
});

test("a saved conversation ID is no evidence of a send: with nothing back from the run, or only the server's notices, its prompt is sent again, not the restart message (C-03)", async () => {
  const opened = savedRunning("10000000-0000-4000-8000-000000000003", runningRun(1, { prompt: "opened, then cut" }));
  const noticed = runningRun(2, { prompt: "noticed, then cut" });
  const withNotice = savedRunning("10000000-0000-4000-8000-000000000004", noticed, {
    messages: [
      { role: "user", text: noticed.prompt, runId: noticed.id },
      { role: "notice", text: RESUME_NOTICE, kind: "resume", runId: noticed.id },
    ],
  });
  const store = createMemoryStore([opened, withNotice]);
  const { sessions, agent } = setup({ store });
  await sessions.load();
  await waitFor(statusIs(sessions, opened.id, runningRun(1).id, "done"), "the first recovery");
  await waitFor(statusIs(sessions, withNotice.id, noticed.id, "done"), "the second recovery");
  assert.deepEqual(agent.sent.map((s) => s.prompt).sort(), ["noticed, then cut", "opened, then cut"]);
  assert.deepEqual(agent.resumeIds, [CONVERSATION, CONVERSATION], "into the saved conversation");
});

test("a fresh start after context-lost cut off before anything came back starts fresh again with C-03's warning; once it replied, the restart message goes into the fresh conversation (C-03)", async () => {
  const cut = runningRun(1, { prompt: "the task", epoch: 3 });
  const lostMessages = [
    { role: "user" as const, text: "the task", runId: cut.id },
    { role: "assistant" as const, text: "half", runId: cut.id },
    { role: "notice" as const, text: BLOCKED_NOTICES["context-lost"], kind: "context-lost", runId: cut.id },
  ];
  const beforeReply = savedRunning("30000000-0000-4000-8000-000000000001", cut, { messages: lostMessages, sdkSessionId: "conversation-fresh-empty" });
  const replied = runningRun(2, { prompt: "the other task", epoch: 3 });
  const afterReply = savedRunning("30000000-0000-4000-8000-000000000002", replied, {
    messages: [
      { role: "user", text: "the other task", runId: replied.id },
      { role: "notice", text: BLOCKED_NOTICES["context-lost"], kind: "context-lost", runId: replied.id },
    ],
    partial: "fresh half",
  });
  const store = createMemoryStore([beforeReply, afterReply]);
  const { sessions, agent } = setup({ store });
  await sessions.load();
  await waitFor(statusIs(sessions, beforeReply.id, cut.id, "done"), "the fresh start again");
  await waitFor(statusIs(sessions, afterReply.id, replied.id, "done"), "the recovery in the fresh conversation");
  assert.deepEqual(agent.sent.map((s) => s.prompt).sort(), [`${CONTEXT_LOST_MESSAGE}\n\nthe task`, recoveryMessage(null)].sort());
  assert.deepEqual(agent.resumeIds.map(String).sort(), [CONVERSATION, "undefined"], "a new conversation for the first, the saved fresh one resumed for the second");
  assert.notEqual(store.saved.get(beforeReply.id)?.sdkSessionId, "conversation-fresh-empty", "the empty fresh conversation is replaced");
  assert.equal(store.saved.get(beforeReply.id)?.messages.filter((m) => m.kind === "context-lost").length, 1, "not blocked again");
});

test("context-lost: a conversation that cannot be resumed blocks the run and re-sends nothing; it holds the session; Resume starts a fresh conversation with C-03's warning and the prompt (C-03, A-04, Flow 9)", async () => {
  const run = runningRun(1, { prompt: "the <b>task</b>" });
  const saved = savedRunning("20000000-0000-4000-8000-000000000001", run, {
    messages: [{ role: "user", text: run.prompt, runId: run.id }],
    partial: "half",
  });
  const store = createMemoryStore([saved]);
  const { sessions, agent } = setup({ store, agent: createScriptedAgent() });
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: saved.id }, (event) => events.push(event));
  await sessions.load();
  await waitFor(statusIs(sessions, saved.id, run.id, "blocked"), "the run to block");
  assert.deepEqual(agent.resumeIds, [CONVERSATION], "the resume was tried");
  assert.equal(agent.sent.length, 0, "nothing is re-sent into the fresh fallback");
  assert.deepEqual(agent.cancelled, [1], "the fallback conversation is cancelled");
  assert.equal(BLOCKED_NOTICES["context-lost"], "The conversation could not be resumed after a restart.");
  const blocked = savedRun(store, saved.id, run.id);
  assert.equal(blocked?.state, "blocked");
  assert.equal(blocked?.blockedReason, "context-lost");
  assert.equal(blocked?.epoch, 2);
  assert.equal(blocked?.outcome, undefined);
  assert.equal(store.saved.get(saved.id)?.sdkSessionId, CONVERSATION, "the lost conversation is not replaced");
  assert.deepEqual(store.saved.get(saved.id)?.messages, [
    { role: "user", text: "the <b>task</b>", runId: run.id },
    { role: "assistant", text: "half", runId: run.id },
    { role: "notice", text: BLOCKED_NOTICES["context-lost"], kind: "context-lost", runId: run.id },
  ]);
  const view = sessions.get(saved.id);
  assert.equal(view?.status, "blocked");
  assert.equal(view?.partial, null);
  assert.equal(view?.notice, BLOCKED_NOTICES["context-lost"]);
  assert.deepEqual(view?.runs.map((r) => [r.canStop, r.canResume, r.blocked]), [[true, true, { reason: "context-lost", notice: BLOCKED_NOTICES["context-lost"], lastStep: null }]]);
  assert.ok(events.some((e) => e.type === "turn-failed" && e.notice === BLOCKED_NOTICES["context-lost"]));
  assert.ok(!sessions.get(saved.id)?.messages.some((m) => m.text === RESUME_NOTICE), "not the v0.5 fresh-conversation notice");

  // A send queues behind the blocked run; Resume is refused while it waits (A-04).
  const queued = await sessions.send(saved.id, "behind", OWNER_ID, "request-behind");
  assert.ok(typeof queued === "object");
  await sleep(30);
  assert.equal(runOf(sessions, saved.id, queued.runId)?.status, "queued", "the blocked run holds the session");
  assert.equal(await sessions.resume(saved.id, run.id, OWNER_ID), "busy");
  assert.equal(await sessions.stop(saved.id, queued.runId, OWNER_ID), "ok", "withdrawn");

  assert.equal(await sessions.resume(saved.id, run.id, 77), "not-author");
  assert.equal(await sessions.resume(saved.id, run.id, OWNER_ID), "ok");
  await waitFor(statusIs(sessions, saved.id, run.id, "done"), "the resumed run to finish");
  assert.equal(CONTEXT_LOST_MESSAGE, "Earlier context for this task was lost in a restart. Check the working copy before repeating anything.");
  assert.deepEqual(agent.sent.map((s) => s.prompt), [`${CONTEXT_LOST_MESSAGE}\n\nthe <b>task</b>`]);
  assert.deepEqual(agent.resumeIds, [CONVERSATION, undefined], "a fresh conversation, not a resume");
  const after = store.saved.get(saved.id);
  assert.equal(after?.sdkSessionId, "conversation-2", "the fresh conversation is the session's from now on");
  assert.equal(after?.runs[0]?.state, "finished");
  assert.equal(after?.runs[0]?.blockedReason, undefined);
  assert.equal(after?.runs[0]?.epoch, 3);
  assert.equal(after?.messages.at(-1)?.text, `Reply to: ${CONTEXT_LOST_MESSAGE}\n\nthe <b>task</b>`);
});

test("Stop ends a block: the run is stopped with the notice, the queued run behind it starts, and a later Resume continues it (C-03, A-32)", async () => {
  const run = runningRun(1, { recoveries: NO_PROGRESS_LIMIT - 1 });
  const saved = savedRunning("30000000-0000-4000-8000-000000000001", run, { runs: [run, queuedRun(2, 2, { prompt: "next" })] });
  const store = createMemoryStore([saved]);
  const { sessions, agent } = setup({ store });
  await sessions.load();
  await sleep(30);
  assert.equal(runOf(sessions, saved.id, run.id)?.status, "blocked");
  assert.equal(runOf(sessions, saved.id, queuedRun(2, 2).id)?.status, "queued", "held behind the block");
  assert.equal(agent.opens, 0);
  assert.equal(await sessions.stop(saved.id, run.id, 77), "not-author");
  assert.equal(await sessions.stop(saved.id, run.id, OWNER_ID), "ok");
  const stopped = savedRun(store, saved.id, run.id);
  assert.equal(stopped?.state, "stopped");
  assert.equal(stopped?.blockedReason, undefined);
  assert.equal(stopped?.epoch, 3);
  assert.deepEqual(store.saved.get(saved.id)?.messages.filter((m) => m.runId === run.id).slice(-2), [
    { role: "notice", text: BLOCKED_NOTICES["no-progress"], kind: "no-progress", runId: run.id },
    { role: "notice", text: STOPPED_NOTICE, kind: "stopped", runId: run.id },
  ]);
  await waitFor(statusIs(sessions, saved.id, queuedRun(2, 2).id, "done"), "the queued run after the Stop");
  assert.equal(await sessions.resume(saved.id, run.id, OWNER_ID), "ok");
  await waitFor(statusIs(sessions, saved.id, run.id, "done"), "the resumed run");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["next", RESUME_MESSAGE]);
});

test("no-progress: the third recovery in a row without a new tool entry or reply blocks the run; Resume runs it again with the count reset (C-03, Flow 9)", async () => {
  const store = createMemoryStore();
  const agent = createScriptedAgent({ reply: (prompt) => (prompt === RESUME_MESSAGE ? { deltas: ["resumed"] } : { hold: new Promise(() => {}) }) });
  const first = setup({ store, agent });
  const run = await createRun(first.sessions, "stuck", OWNER_ID);
  await waitFor(() => agent.sent.length === 1, "the first execution");
  for (let restart = 1; restart < NO_PROGRESS_LIMIT; restart++) {
    const next = setup({ store, agent });
    await next.sessions.load();
    await waitFor(() => agent.sent.length === 1 + restart, `recovery ${restart} to execute`);
    assert.equal(savedRun(store, run.id, run.runId)?.recoveries, restart);
    // Nothing came back from the run, so each recovery repeats its prompt (a conversation ID is no evidence).
    assert.equal(agent.sent.at(-1)?.prompt, "stuck");
  }
  const last = setup({ store, agent });
  await last.sessions.load();
  await sleep(30);
  assert.equal(agent.sent.length, NO_PROGRESS_LIMIT, "the third recovery does not execute");
  const blocked = savedRun(store, run.id, run.runId);
  assert.equal(blocked?.state, "blocked");
  assert.equal(blocked?.blockedReason, "no-progress");
  assert.equal(blocked?.recoveries, NO_PROGRESS_LIMIT);
  assert.equal(BLOCKED_NOTICES["no-progress"], "The run was recovered 3 times after restarts without progress.");
  assert.deepEqual(store.saved.get(run.id)?.messages.at(-1), { role: "notice", text: BLOCKED_NOTICES["no-progress"], kind: "no-progress", runId: run.runId });
  assert.equal(last.sessions.get(run.id)?.runs[0]?.blocked?.reason, "no-progress");

  assert.equal(await last.sessions.resume(run.id, run.runId, OWNER_ID), "ok");
  assert.equal(savedRun(store, run.id, run.runId)?.recoveries, 0, "Resume resets the count");
  await waitFor(statusIs(last.sessions, run.id, run.runId, "done"), "the resumed run");
  assert.equal(agent.sent.at(-1)?.prompt, RESUME_MESSAGE);
  assert.equal(agent.resumeIds.at(-1), "conversation-1", "the conversation still resumes");
});

test("progress resets the count: a new reply or tool entry after a recovery, not the restart's own entries (C-03)", async () => {
  // One fruitless recovery each already: without a reset, the second restart below would be the third.
  const replying = runningRun(1, { recoveries: 1 });
  const chat = savedRunning("40000000-0000-4000-8000-000000000001", replying, { partial: "old text" });
  const toolRun = runningRun(2, { recoveries: 1, repository: REPOSITORY, startedAt: "2026-12-20T10:00:05.000Z" });
  const repository = storedSession({
    id: "40000000-0000-4000-8000-000000000002",
    state: "running",
    repository: REPOSITORY,
    branch: "archon/40000000",
    messages: [{ role: "user", text: toolRun.prompt, runId: toolRun.id }],
    partial: "",
    pendingTool: { toolName: "run_command", summary: "npm test" },
    sdkSessionId: CONVERSATION,
    runs: [toolRun],
    eventSeq: 2,
  });
  const store = createMemoryStore([chat, repository]);
  const agent = createScriptedAgent({
    saved: [CONVERSATION],
    reply: (prompt) =>
      prompt === recoveryMessage(null) ? { deltas: ["new text"], hold: new Promise(() => {}) } : { toolCalls: [{ name: "list_files", args: { path: "." } }], hold: new Promise(() => {}) },
  });
  const first = setup({ store, agent });
  await first.sessions.load();
  await waitFor(() => savedRun(store, chat.id, replying.id)?.recoveries === 0, "the reply's checkpoint to reset the count");
  await waitFor(() => savedRun(store, repository.id, toolRun.id)?.recoveries === 0, "the tool entry to reset the count");
  assert.ok(store.saved.get(repository.id)?.messages.some((m) => m.role === "tool" && m.toolName === "list_files"));

  const second = setup({ store, agent });
  await second.sessions.load();
  await waitFor(() => agent.sent.length === 4, "both runs recovered again instead of blocking");
  assert.equal(savedRun(store, chat.id, replying.id)?.state, "running");
  assert.equal(savedRun(store, chat.id, replying.id)?.recoveries, 1);
  assert.equal(savedRun(store, repository.id, toolRun.id)?.recoveries, 1);
});

test("a recovery fails like any execution: network and Copilot refusals finish the run, a missing grant needs sign-in without reaching the adapter, a missing worktree is reported (C-03, A-21)", async () => {
  const cases: Array<{ name: string; outcome: string; script?: ScriptedAgentOptions; tokens?: Map<number, string | undefined>; workspaces?: Workspaces; repository?: boolean; opens: number }> = [
    { name: "network", outcome: "network", script: { saved: [CONVERSATION], openError: () => "network" }, opens: 1 },
    { name: "Copilot refused", outcome: "copilot-refused", script: { saved: [CONVERSATION], openError: () => "not-signed-in" }, opens: 1 },
    { name: "no grant", outcome: "signin-needed", tokens: new Map([[OWNER_ID, undefined]]), opens: 0 },
    { name: "expired grant", outcome: "signin-needed", tokens: new Map([[OWNER_ID, "expired"]]), opens: 0 },
    { name: "missing worktree", outcome: "worktree-missing", workspaces: workspacesAnswering("missing"), repository: true, opens: 0 },
  ];
  for (const c of cases) {
    const run = runningRun(1, c.repository ? { repository: REPOSITORY } : {});
    const saved = savedRunning("50000000-0000-4000-8000-000000000001", run, {
      partial: "cut",
      ...(c.repository ? { repository: REPOSITORY, branch: "archon/50000000", worktree: WORKTREE } : {}),
    });
    const store = createMemoryStore([saved]);
    const agent = createScriptedAgent(c.script ?? { saved: [CONVERSATION] });
    const { sessions, logs } = setup({ store, agent, identity: tokenStub(c.tokens), ...(c.workspaces ? { workspaces: c.workspaces } : {}) });
    await sessions.load();
    await waitFor(statusIs(sessions, saved.id, run.id, "failed"), `${c.name}: the run to fail`);
    const after = savedRun(store, saved.id, run.id);
    assert.equal(after?.state, "finished", c.name);
    assert.equal(after?.outcome, c.outcome, c.name);
    assert.equal(after?.blockedReason, undefined, `${c.name}: not blocked`);
    assert.equal(agent.opens, c.opens, `${c.name}: opens`);
    assert.deepEqual(agent.sent, [], `${c.name}: nothing sent`);
    assert.deepEqual(
      store.saved.get(saved.id)?.messages.slice(1),
      [
        { role: "assistant", text: "cut", runId: run.id },
        { role: "notice", text: noticeFor(c.outcome as Parameters<typeof noticeFor>[0], c.repository ? REPOSITORY : null), kind: c.outcome, runId: run.id },
      ],
      `${c.name}: the partial reply, then the failure's notice`,
    );
    assert.ok(!leaks(logs.join("\n")), `${c.name}: no secret in the logs`);
  }
});

test("Resume or an answer whose conversation cannot be resumed blocks with context-lost instead of continuing in a fresh one (M-20's deferral, C-03)", async () => {
  const stoppedRun = storedRun(1, { state: "stopped", outcome: undefined, prompt: "stopped task" });
  const stopped = storedSession({
    id: "60000000-0000-4000-8000-000000000001",
    state: "idle",
    messages: [
      { role: "user", text: "stopped task", runId: stoppedRun.id },
      { role: "notice", text: STOPPED_NOTICE, kind: "stopped", runId: stoppedRun.id },
    ],
    sdkSessionId: CONVERSATION,
    runs: [stoppedRun],
    eventSeq: 3,
  });
  const waitingRun = storedRun(2, { state: "waiting", outcome: undefined, endedAt: undefined, question: "which?", prompt: "asking task" });
  const waiting = storedSession({
    id: "60000000-0000-4000-8000-000000000002",
    state: "idle",
    messages: [
      { role: "user", text: "asking task", runId: waitingRun.id },
      { role: "question", text: "which?", runId: waitingRun.id },
    ],
    sdkSessionId: CONVERSATION,
    runs: [waitingRun],
    eventSeq: 3,
  });
  const store = createMemoryStore([stopped, waiting]);
  const { sessions, agent } = setup({ store, agent: createScriptedAgent() });
  await sessions.load();
  assert.equal(await sessions.resume(stopped.id, stoppedRun.id, OWNER_ID), "ok");
  assert.equal(await sessions.answer(waiting.id, waitingRun.id, OWNER_ID, "this one"), "ok");
  await waitFor(statusIs(sessions, stopped.id, stoppedRun.id, "blocked"), "the resumed run to block");
  await waitFor(statusIs(sessions, waiting.id, waitingRun.id, "blocked"), "the answered run to block");
  assert.equal(agent.sent.length, 0, "neither the resume message nor the answer reached a fresh conversation");
  assert.deepEqual(agent.cancelled, [1, 2]);
  for (const [id, runId] of [[stopped.id, stoppedRun.id], [waiting.id, waitingRun.id]] as const) {
    assert.equal(savedRun(store, id, runId)?.blockedReason, "context-lost");
    assert.deepEqual(store.saved.get(id)?.messages.at(-1), { role: "notice", text: BLOCKED_NOTICES["context-lost"], kind: "context-lost", runId });
  }
  assert.equal(await sessions.resume(waiting.id, waitingRun.id, OWNER_ID), "ok");
  await waitFor(statusIs(sessions, waiting.id, waitingRun.id, "done"), "the fresh resume");
  assert.deepEqual(agent.sent.map((s) => s.prompt), [`${CONTEXT_LOST_MESSAGE}\n\nasking task`]);
  assert.ok(!agent.sent.some((s) => s.prompt === answerMessage("this one")));
});

test("a run cut off after its question was saved waits after the restart instead of recovering: the question and answer box stay, nothing runs, and the answer continues it (C-03, A-11, A-33)", async () => {
  const askedRun = runningRun(1, { prompt: "ask me", question: "Which <b>one</b>?" });
  const asked = savedRunning("70000000-0000-4000-8000-000000000001", askedRun, {
    messages: [
      { role: "user", text: "ask me", runId: askedRun.id },
      { role: "question", text: "Which <b>one</b>?", runId: askedRun.id },
    ],
    partial: "asked",
  });
  for (const resumable of [false, true]) {
    const store = createMemoryStore([structuredClone(asked)]);
    const { sessions, agent } = setup({ store, agent: createScriptedAgent(resumable ? { saved: [CONVERSATION] } : {}) });
    await sessions.load();
    await sleep(30);
    assert.equal(agent.opens, 0, "nothing executes");
    const run = savedRun(store, asked.id, askedRun.id);
    assert.equal(run?.state, "waiting");
    assert.equal(run?.question, "Which <b>one</b>?", "the question is kept");
    assert.equal(run?.epoch, 2, "a stale process is fenced");
    assert.equal(run?.recoveries, 0, "not a recovery");
    assert.deepEqual(store.saved.get(asked.id)?.messages.at(-1), { role: "assistant", text: "asked", runId: askedRun.id }, "the partial reply is kept");
    const view = runOf(sessions, asked.id, askedRun.id);
    assert.equal(view?.status, "waiting");
    assert.equal(sessions.get(asked.id)?.partial, null, "no reply shows in progress");
    assert.equal(sessions.get(asked.id)?.runs[0]?.blocked, null);
    if (!resumable) continue;
    assert.equal(await sessions.answer(asked.id, askedRun.id, OWNER_ID, "this one"), "ok");
    await waitFor(statusIs(sessions, asked.id, askedRun.id, "done"), "the answered run");
    assert.deepEqual(agent.sent.map((s) => s.prompt), [answerMessage("this one")]);
    assert.deepEqual(agent.resumeIds, [CONVERSATION]);
  }
});

test("after a restart only running runs recover; waiting, blocked, stopped and finished runs stay as saved, queued ones wait behind their holder; a v0.5 session saved running keeps the restart notice (Flow 9.2, A-11, A-33)", async () => {
  const waitingRun = storedRun(1, { state: "waiting", outcome: undefined, endedAt: undefined, question: "which?" });
  const blockedRun = storedRun(2, { state: "blocked", outcome: undefined, endedAt: undefined, blockedReason: "context-lost", seq: 1 });
  const stoppedRun = storedRun(4, { state: "stopped", outcome: undefined, seq: 1 });
  const finishedRun = storedRun(5, { seq: 1 });
  const records: StoredSession[] = [
    storedSession({
      id: "70000000-0000-4000-8000-000000000001",
      messages: [{ role: "user", text: waitingRun.prompt, runId: waitingRun.id }, { role: "question", text: "which?", runId: waitingRun.id }],
      runs: [waitingRun, queuedRun(6, 2)],
      eventSeq: 3,
    }),
    storedSession({
      id: "70000000-0000-4000-8000-000000000002",
      state: "failed",
      messages: [{ role: "user", text: blockedRun.prompt, runId: blockedRun.id }, { role: "notice", text: BLOCKED_NOTICES["context-lost"], kind: "context-lost", runId: blockedRun.id }],
      runs: [blockedRun, queuedRun(3, 2)],
      eventSeq: 3,
    }),
    storedSession({ id: "70000000-0000-4000-8000-000000000004", messages: [{ role: "user", text: stoppedRun.prompt, runId: stoppedRun.id }], runs: [stoppedRun], eventSeq: 2 }),
    storedSession({ id: "70000000-0000-4000-8000-000000000005", messages: [{ role: "user", text: finishedRun.prompt, runId: finishedRun.id }], runs: [finishedRun], eventSeq: 2 }),
    storedSession({ id: "70000000-0000-4000-8000-000000000007", state: "running", partial: "cut", runs: [] }),
  ];
  const store = createMemoryStore(records);
  const { sessions, agent } = setup({ store });
  await sessions.load();
  await sleep(50);
  assert.equal(agent.opens, 0, "nothing executes");
  assert.deepEqual(
    records.slice(0, 4).map((r) => sessions.get(r.id)?.runs.map((run) => run.status)),
    [["waiting", "queued"], ["blocked", "queued"], ["stopped"], ["done"]],
  );
  assert.equal(sessions.get(records[1]?.id ?? "")?.runs[0]?.blocked?.reason, "context-lost");
  const legacy = sessions.get(records[4]?.id ?? "");
  assert.equal(legacy?.state, "failed");
  assert.equal(legacy?.notice, RESTART_NOTICE);
  assert.deepEqual(legacy?.messages.slice(-2), [{ role: "assistant", text: "cut" }, { role: "notice", text: RESTART_NOTICE }]);
});

test("recoveries take slots first, oldest start first, then queued runs in order; a session's queue keeps its order behind its recovered run (Flow 9.3–9.4, A-04, A-34)", async () => {
  const later = runningRun(1, { startedAt: "2026-12-20T10:00:09.000Z" });
  const earlier = runningRun(2, { startedAt: "2026-12-20T10:00:03.000Z" });
  const records = [
    savedRunning("80000000-0000-4000-8000-000000000001", later, {
      sdkSessionId: "conversation-later",
      partial: "a",
      runs: [later, queuedRun(3, 2, { prompt: "r2", createdAt: "2026-12-20T10:00:10.000Z" }), queuedRun(4, 3, { prompt: "r3", createdAt: "2026-12-20T10:00:11.000Z" })],
    }),
    savedRunning("80000000-0000-4000-8000-000000000002", earlier, { sdkSessionId: "conversation-earlier", partial: "b" }),
    storedSession({ id: "80000000-0000-4000-8000-000000000003", messages: [], runs: [queuedRun(5, 1, { prompt: "q1", createdAt: "2026-12-20T09:00:00.000Z" })], eventSeq: 1 }),
  ];
  const store = createMemoryStore(records);
  const agent = createScriptedAgent({ saved: ["conversation-later", "conversation-earlier"] });
  const { sessions } = setup({ store, agent, options: { capacity: slots(1) } });
  await sessions.load();
  assert.deepEqual(sessions.get(records[2]?.id ?? "")?.runs.map((r) => r.status), ["waiting-capacity"], "a queued run of a free session waits while recoveries take the slot");
  await waitFor(() => agent.sent.length === 5 && records.every((r) => sessions.get(r.id)?.state === "idle"), "every run to finish");
  assert.deepEqual(agent.sent.map((s) => s.prompt), [recoveryMessage(null), recoveryMessage(null), "q1", "r2", "r3"]);
  assert.deepEqual(agent.resumeIds.slice(0, 2), ["conversation-earlier", "conversation-later"]);
});

test("a recovering run can be stopped before its execution starts: nothing runs and the stop is kept (A-32)", async () => {
  const run = runningRun(1);
  const saved = savedRunning("90000000-0000-4000-8000-000000000001", run, { partial: "kept" });
  const other = savedRunning("90000000-0000-4000-8000-000000000002", runningRun(2, { startedAt: "2026-12-20T10:00:00.500Z" }));
  const gate = createGate();
  const agent = createScriptedAgent({ saved: [CONVERSATION], reply: () => ({ deltas: ["x"], hold: gate.promise }) });
  const store = createMemoryStore([saved, other]);
  const { sessions } = setup({ store, agent, options: { capacity: slots(1) } });
  await sessions.load();
  // The other run started first and holds the only slot; this one waits for it, saved for recovery.
  await waitFor(() => agent.sent.length === 1, "the first recovery");
  assert.equal(runOf(sessions, saved.id, run.id)?.state, "running");
  assert.equal(await sessions.stop(saved.id, run.id, OWNER_ID), "ok");
  gate.release();
  await waitFor(() => sessions.get(other.id)?.state === "idle", "the other recovery to finish");
  await sleep(30);
  assert.equal(agent.sent.length, 1, "the stopped run never executes");
  assert.equal(savedRun(store, saved.id, run.id)?.state, "stopped");
  assert.deepEqual(store.saved.get(saved.id)?.messages.slice(1).map((m: StoredMessage) => m.text), ["kept", STOPPED_NOTICE]);
});
