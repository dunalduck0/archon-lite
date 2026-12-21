// C-03 questions over the C-05 stand-in (M-21): `ask_author` records the execution's question as
// its own entry, the execution's end (a reply, a stall or another failure) makes the run waiting,
// which holds the session but no slot or model request (A-33); an author's answer is saved before
// the next execution, which sends C-03's answer message; foreign, duplicate, stopped and outage
// answers change nothing; Stop cancels the question; an authorization failure finishes the run;
// a waiting run and its question survive a restart (Flows 5, 7, 8, 9).
import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import { test } from "node:test";
import { RESUME_MESSAGE, STOPPED_NOTICE, answerMessage, createSessions, noticeFor } from "../../src/sessions/sessions.ts";
import type { Capacity, SessionEvent, Sessions, SessionsOptions } from "../../src/sessions/sessions.ts";
import { ASK_SENT, ASK_WAITING, TOOL_REFUSED, createTools } from "../../src/tools/tools.ts";
import type { Workspaces } from "../../src/workspaces/workspaces.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import { inertWorkspaces } from "../support/git-fixture.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { createRun, sendRun } from "../support/runs.ts";
import { createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import type { ScriptedAgentOptions, ScriptedReply } from "../support/scripted-agent.ts";
import { OWNER_ID } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

const OTHER_ID = 77;
const QUESTION = 'Should <b>multiply</b> accept "strings"?';
const ANSWER = "Yes, <i>parse</i> them first.";
const ASKS: ScriptedReply = { toolCalls: [{ name: "ask_author", args: { question: QUESTION } }], deltas: ["I asked the author."] };

function slots(n: number): Capacity {
  return { cores: n * 2, memAvailableKiB: 64 * 1024 * 1024, slots: n };
}

/** Replies by prompt: "ask" asks QUESTION; an answer is echoed; anything else is "Reply to: <prompt>". */
function asking(extra: Record<string, ScriptedReply> = {}): ScriptedAgentOptions {
  return {
    reply: (prompt) => {
      if (extra[prompt]) return extra[prompt];
      if (prompt === "ask") return ASKS;
      return { deltas: [`Reply to: ${prompt}`] };
    },
  };
}

function setup(script: ScriptedAgentOptions = asking(), options: SessionsOptions = {}, store: MemoryStore = createMemoryStore()) {
  const agent = createScriptedAgent(script);
  const workspaces: Workspaces = inertWorkspaces();
  const tools = createTools({ workspaces, container: createFakeRunner(), log: () => {} });
  const lines: string[] = [];
  const sessions = createSessions(agent, store, tokenStub(), { log: (line) => lines.push(line), retryMs: 20, tools, ...options });
  return { agent, sessions, store, lines };
}

const runOf = (sessions: Sessions, id: string, runId: string) => sessions.get(id)?.runs.find((run) => run.id === runId);
const savedRun = (store: MemoryStore, id: string, runId: string) => store.saved.get(id)?.runs.find((run) => run.id === runId);
const waitingFor = (sessions: Sessions, id: string, runId: string) => () => runOf(sessions, id, runId)?.state === "waiting";

test("ask_author in a chat-only run: the question is its own entry, the run waits holding the session but no slot, and another session gets the slot (C-03, C-13, A-33, Flow 8)", async () => {
  const { sessions, agent, store } = setup(asking(), { capacity: slots(1) });
  const run = await createRun(sessions, "ask", OWNER_ID);
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));
  await waitFor(waitingFor(sessions, run.id, run.runId), "the run to wait");
  assert.deepEqual(agent.opened[0], { tools: ["ask_author"], options: ["tools", "user"] }, "chat-only conversations get exactly ask_author (C-04)");
  assert.deepEqual(agent.toolResults, [{ name: "ask_author", result: ASK_SENT }]);

  const saved = savedRun(store, run.id, run.runId);
  assert.equal(saved?.state, "waiting");
  assert.equal(saved?.question, QUESTION);
  assert.equal(saved?.outcome, undefined);
  assert.deepEqual(store.saved.get(run.id)?.messages, [
    { role: "user", text: "ask", runId: run.runId },
    { role: "question", text: QUESTION, runId: run.runId },
    { role: "assistant", text: "I asked the author.", runId: run.runId },
  ]);
  assert.ok(!store.saved.get(run.id)?.messages.some((m) => m.role === "tool"), "ask_author is not a tool entry");
  const view = sessions.get(run.id);
  assert.equal(view?.status, "waiting");
  assert.equal(view?.partial, null);
  assert.deepEqual(view?.messages, [
    { role: "user", text: "ask", runId: run.runId },
    { role: "question", text: QUESTION, runId: run.runId },
    { role: "assistant", text: "I asked the author." },
  ]);
  assert.deepEqual(view?.runs.map((r) => [r.status, r.canStop, r.canResume, r.asking]), [["waiting", true, false, true]]);
  assert.deepEqual(
    events.filter((e) => e.type === "question" || e.type === "turn-waiting"),
    [
      { type: "question", id: run.id, seq: 3, runId: run.runId, text: QUESTION },
      { type: "turn-waiting", id: run.id, seq: 4, interrupted: null, partial: "I asked the author." },
    ],
  );

  // The waiting run holds its session: a send queues behind it. Another session gets the only slot.
  const queued = await sendRun(sessions, run.id, "later", OWNER_ID);
  const other = await createRun(sessions, "elsewhere", OWNER_ID);
  await waitFor(() => runOf(sessions, other.id, other.runId)?.status === "done", "the other session's run on the freed slot");
  await sleep(30);
  assert.equal(runOf(sessions, run.id, queued.runId)?.status, "queued", "the session stays held");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["ask", "elsewhere"], "no model request for the waiting run");
  assert.deepEqual(agent.cancelled, [], "the reply ended on its own");
});

test("an answer is saved before the next execution, which resumes the conversation with C-03's answer message; the queued run follows (C-03, Flow 8)", async () => {
  const { sessions, agent, store } = setup(asking(), { capacity: slots(1) });
  const run = await createRun(sessions, "ask", OWNER_ID);
  await waitFor(waitingFor(sessions, run.id, run.runId), "the run to wait");
  const queued = await sendRun(sessions, run.id, "later", OWNER_ID);
  const events: SessionEvent[] = [];
  sessions.subscribe({ id: run.id }, (event) => events.push(event));

  store.delayMs = 30;
  const answering = sessions.answer(run.id, run.runId, OWNER_ID, ANSWER);
  await waitFor(() => store.maxOverlap > 0, "the answer's save to begin");
  assert.equal(agent.sent.length, 1, "nothing is sent before the answer is saved");
  assert.equal(await answering, "ok");
  store.delayMs = 0;
  assert.ok(events.some((e) => e.type === "answer" && e.runId === run.runId && e.text === ANSWER));
  const answered = store.saves.find((s) => s.messages.some((m) => m.role === "answer"));
  assert.equal(answered?.runs[0]?.state, "queued", "the answer was saved with the run queued again");
  assert.equal(answered?.runs[0]?.question, undefined);
  assert.equal(answered?.runs[0]?.epoch, 1, "before the next execution's epoch");

  await waitFor(() => runOf(sessions, run.id, queued.runId)?.status === "done", "the queued run after the answered one");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["ask", answerMessage(ANSWER), "later"]);
  assert.equal(answerMessage(ANSWER), `The author answered your question: ${ANSWER}`);
  assert.deepEqual(agent.resumeIds, [undefined, "conversation-1", "conversation-1"], "the same conversation continues");
  assert.equal(savedRun(store, run.id, run.runId)?.state, "finished");
  assert.equal(savedRun(store, run.id, run.runId)?.outcome, "done");
  assert.equal(savedRun(store, run.id, run.runId)?.epoch, 2);
  assert.deepEqual(sessions.get(run.id)?.messages.slice(0, 5), [
    { role: "user", text: "ask", runId: run.runId },
    { role: "question", text: QUESTION, runId: run.runId },
    { role: "assistant", text: "I asked the author." },
    { role: "answer", text: ANSWER, runId: run.runId },
    { role: "assistant", text: `Reply to: ${answerMessage(ANSWER)}` },
  ]);
  assert.equal(events.filter((e) => e.type === "turn-started" && e.runId === run.runId && e.resumed).length, 1, "the prompt is not repeated");
  assert.equal(await sessions.answer(run.id, run.runId, OWNER_ID, "again"), "ended", "a finished run takes no answer");
});

test("foreign, unknown, duplicate, early and outage answers change nothing; invalid text is a TypeError (C-03, A-32, Flow 5)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(asking({ hold: { deltas: ["holding"], hold: gate.promise } }));
  const busy = await createRun(sessions, "hold", OWNER_ID);
  await waitFor(() => sessions.get(busy.id)?.partial === "holding", "the running reply");
  assert.equal(await sessions.answer(busy.id, busy.runId, OWNER_ID, ANSWER), "answered", "a running run has no question to answer");
  gate.release();

  const run = await createRun(sessions, "ask", OWNER_ID);
  await waitFor(waitingFor(sessions, run.id, run.runId), "the run to wait");
  const saves = store.saves.length;
  assert.equal(await sessions.answer(run.id, run.runId, OTHER_ID, ANSWER), "not-author");
  assert.equal(await sessions.answer(run.id, busy.runId, OWNER_ID, ANSWER), "not-found", "another session's run");
  assert.equal(await sessions.answer("9f8e7d6c-bbbb-4ccc-8ddd-eeeeeeeeeeee", run.runId, OWNER_ID, ANSWER), "not-found");
  for (const bad of ["", "   \n", "x".repeat(20_001), 42 as unknown as string]) {
    await assert.rejects(sessions.answer(run.id, run.runId, OWNER_ID, bad), TypeError, JSON.stringify(String(bad).slice(0, 10)));
  }
  store.down = true;
  assert.equal(await sessions.answer(run.id, run.runId, OWNER_ID, ANSWER), "unavailable");
  store.down = false;
  await sleep(30);
  assert.equal(store.saves.length, saves, "nothing was saved");
  assert.equal(runOf(sessions, run.id, run.runId)?.state, "waiting", "still waiting");
  assert.ok(!sessions.get(run.id)?.messages.some((m) => m.role === "answer"));
  assert.ok(!agent.sent.some((s) => s.prompt.startsWith("The author answered")), "nothing was sent");

  const [first, second] = await Promise.all([
    sessions.answer(run.id, run.runId, OWNER_ID, "x".repeat(20_000)),
    sessions.answer(run.id, run.runId, OWNER_ID, "a second answer"),
  ]);
  assert.deepEqual([first, second], ["ok", "answered"], "a double submit answers once");
  await waitFor(() => runOf(sessions, run.id, run.runId)?.status === "done", "the answered run to finish");
  assert.equal(store.saved.get(run.id)?.messages.filter((m) => m.role === "answer").length, 1);
  assert.equal(agent.sent.filter((s) => s.prompt.startsWith("The author answered")).length, 1);
  assert.equal(await sessions.answer(run.id, run.runId, OWNER_ID, "late"), "ended");
});

test("Stop on a waiting run cancels its question; a late answer cannot restart it; Resume continues it once free (Flow 7, A-32)", async () => {
  const { sessions, agent, store } = setup(asking(), { capacity: slots(1) });
  const run = await createRun(sessions, "ask", OWNER_ID);
  await waitFor(waitingFor(sessions, run.id, run.runId), "the run to wait");
  const queued = await sendRun(sessions, run.id, "next", OWNER_ID);
  assert.equal(await sessions.stop(run.id, run.runId, OTHER_ID), "not-author");
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  const stopped = savedRun(store, run.id, run.runId);
  assert.equal(stopped?.state, "stopped");
  assert.equal(stopped?.question, undefined, "the question is no longer pending");
  assert.equal(stopped?.epoch, 2);
  assert.deepEqual(store.saved.get(run.id)?.messages.filter((m) => m.runId === run.runId).at(-1), { role: "notice", text: STOPPED_NOTICE, kind: "stopped", runId: run.runId });
  assert.equal(runOf(sessions, run.id, run.runId)?.asking, false);
  await waitFor(() => runOf(sessions, run.id, queued.runId)?.status === "done", "the queued run to start once stopped");

  assert.equal(await sessions.answer(run.id, run.runId, OWNER_ID, ANSWER), "stopped");
  await sleep(30);
  assert.equal(runOf(sessions, run.id, run.runId)?.state, "stopped", "a late answer cannot restart it");
  assert.ok(!sessions.get(run.id)?.messages.some((m) => m.role === "answer"));
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["ask", "next"]);

  assert.equal(await sessions.resume(run.id, run.runId, OWNER_ID), "ok");
  await waitFor(() => runOf(sessions, run.id, run.runId)?.status === "done", "the resumed run");
  assert.deepEqual(agent.sent.map((s) => s.prompt), ["ask", "next", RESUME_MESSAGE], "Resume sends the continuation, not an answer");
});

test("the model goes on after asking: every later call gets the waiting text with no entry; a stall or failure still waits; an authorization failure finishes the run (C-13, C-03)", async () => {
  const { sessions, agent, store, lines } = setup(
    asking({
      stubborn: {
        toolCalls: [
          { name: "ask_author", args: { question: "first?" } },
          { name: "ask_author", args: { question: "second?" } },
        ],
        deltas: ["still ", "going"],
        error: "network",
      },
      refused: { toolCalls: [{ name: "ask_author", args: { question: "who am I?" } }], deltas: ["cut"], error: "not-signed-in" },
    }),
  );
  const run = await createRun(sessions, "stubborn", OWNER_ID);
  await waitFor(waitingFor(sessions, run.id, run.runId), "the run to wait after the failure");
  assert.deepEqual(agent.toolResults, [
    { name: "ask_author", result: ASK_SENT },
    { name: "ask_author", result: ASK_WAITING },
  ]);
  assert.equal(savedRun(store, run.id, run.runId)?.question, "first?", "only the first question counts");
  assert.deepEqual(store.saved.get(run.id)?.messages.slice(1), [
    { role: "question", text: "first?", runId: run.runId },
    { role: "assistant", text: "still going", runId: run.runId },
  ], "the partial reply is kept; no failure notice");
  assert.equal(sessions.get(run.id)?.notice, null);
  assert.ok(lines.some((line) => line === `session ${run.id} turn failed: network (Error)`), "the failure is still logged");

  const auth = await createRun(sessions, "refused", OWNER_ID);
  await waitFor(() => runOf(sessions, auth.id, auth.runId)?.status === "failed", "the authorization failure");
  const finished = savedRun(store, auth.id, auth.runId);
  assert.equal(finished?.outcome, "copilot-refused");
  assert.equal(finished?.question, undefined);
  assert.equal(store.saved.get(auth.id)?.messages.at(-1)?.text, noticeFor("copilot-refused", null));
  assert.equal(runOf(sessions, auth.id, auth.runId)?.asking, false);
  assert.equal(await sessions.answer(auth.id, auth.runId, OWNER_ID, ANSWER), "ended");
});

test("a question that cannot be saved is refused and not counted: the model may ask again, and only a saved question makes the run wait (Flow 5, A-33)", async () => {
  const store = createMemoryStore();
  const { sessions, agent, lines } = setup(
    {
      reply: (prompt) => {
        if (prompt !== "outage") return { deltas: [`Reply to: ${prompt}`] };
        // The question's save is the next one: the start was saved before the prompt was sent.
        store.failNext("ECONNREFUSED");
        return {
          toolCalls: [
            { name: "ask_author", args: { question: "lost?" } },
            { name: "ask_author", args: { question: "kept?" } },
          ],
          deltas: ["Asked."],
        };
      },
    },
    {},
    store,
  );
  const run = await createRun(sessions, "outage", OWNER_ID);
  await waitFor(waitingFor(sessions, run.id, run.runId), "the run to wait on the saved question");
  assert.deepEqual(agent.toolResults, [
    { name: "ask_author", result: TOOL_REFUSED },
    { name: "ask_author", result: ASK_SENT },
  ]);
  assert.ok(lines.some((line) => line.startsWith(`session ${run.id} save failed`)), "the failed save is logged");
  assert.equal(savedRun(store, run.id, run.runId)?.question, "kept?");
  assert.deepEqual(
    store.saved.get(run.id)?.messages.filter((m) => m.role === "question").map((m) => m.text),
    ["kept?"],
    "the unsaved question left no entry",
  );
  assert.deepEqual(sessions.get(run.id)?.messages.filter((m) => m.role === "question").map((m) => m.text), ["kept?"]);
});

test("Stop while the asking execution still runs stops the run instead of waiting; its later calls are refused (A-31, Flow 7)", async () => {
  const gate = createGate();
  const { sessions, agent, store } = setup(
    asking({
      slow: { toolCalls: [{ name: "ask_author", args: { question: "slow?" } }], deltas: ["thinking"], hold: gate.promise },
    }),
  );
  const run = await createRun(sessions, "slow", OWNER_ID);
  await waitFor(() => sessions.get(run.id)?.partial === "thinking", "the reply after asking");
  assert.equal(runOf(sessions, run.id, run.runId)?.state, "running", "running until the execution ends");
  assert.equal(await sessions.answer(run.id, run.runId, OWNER_ID, ANSWER), "answered", "no answer before the run waits");
  assert.equal(await sessions.stop(run.id, run.runId, OWNER_ID), "ok");
  gate.release();
  await sleep(30);
  assert.equal(savedRun(store, run.id, run.runId)?.state, "stopped");
  assert.equal(savedRun(store, run.id, run.runId)?.question, undefined);
  assert.equal(await sessions.answer(run.id, run.runId, OWNER_ID, ANSWER), "stopped");
  assert.deepEqual(agent.cancelled, [1]);
});

test("a waiting run and its question survive a restart: it holds the session with no execution until answered (A-11, A-33, Flow 9)", async () => {
  const store = createMemoryStore();
  const first = setup(asking(), {}, store);
  const run = await createRun(first.sessions, "ask", OWNER_ID);
  await waitFor(waitingFor(first.sessions, run.id, run.runId), "the run to wait");
  const queued = await sendRun(first.sessions, run.id, "later", OWNER_ID);
  await first.sessions.shutdown();

  // The Copilot home kept the conversation (C-04): the answer continues it.
  const second = setup({ ...asking(), saved: ["conversation-1"] }, {}, store);
  await second.sessions.load();
  await sleep(30);
  assert.equal(second.agent.opens, 0, "nothing executes for a waiting run");
  assert.equal(runOf(second.sessions, run.id, run.runId)?.state, "waiting");
  assert.equal(runOf(second.sessions, run.id, queued.runId)?.status, "queued", "the session stays held");
  assert.ok(second.sessions.get(run.id)?.messages.some((m) => m.role === "question" && m.text === QUESTION));

  assert.equal(await second.sessions.answer(run.id, run.runId, OWNER_ID, ANSWER), "ok");
  await waitFor(() => runOf(second.sessions, run.id, queued.runId)?.status === "done", "both runs to finish");
  assert.deepEqual(second.agent.sent.map((s) => s.prompt), [answerMessage(ANSWER), "later"]);
  assert.deepEqual(second.agent.resumeIds[0], "conversation-1", "the saved conversation is resumed");
});

test("an answer saved just before a restart is sent once the run starts again (A-11, Flow 9)", async () => {
  const store = createMemoryStore();
  const first = setup(asking(), {}, store);
  const run = await createRun(first.sessions, "ask", OWNER_ID);
  await waitFor(waitingFor(first.sessions, run.id, run.runId), "the run to wait");
  await first.sessions.shutdown();
  // The answer reached the store, but the process stopped before its execution started.
  const saved = structuredClone(store.saved.get(run.id));
  assert.ok(saved);
  const target = saved.runs[0];
  assert.ok(target);
  target.state = "queued";
  delete target.question;
  saved.messages.push({ role: "answer", text: ANSWER, runId: run.runId });
  saved.eventSeq += 1;
  await store.save(saved);

  const second = setup({ ...asking(), saved: ["conversation-1"] }, {}, store);
  await second.sessions.load();
  await waitFor(() => runOf(second.sessions, run.id, run.runId)?.status === "done", "the answered run to finish");
  assert.deepEqual(second.agent.sent.map((s) => s.prompt), [answerMessage(ANSWER)]);
});
