import assert from "node:assert/strict";
import test from "node:test";
import {
  createCopilotAdapter,
  type CopilotAdapter,
  type RunPromptCallbacks,
  type RunPromptInput,
} from "../../src/copilot-adapter/index.ts";
import {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidRunTransitionError,
  RunNotFoundError,
  createSessionStore,
  type PersistedSessionRecord,
  type RunStatus,
  type SessionActor,
  type SessionEvent,
  type SessionPersistence,
} from "../../src/sessions/index.ts";
import { createDeterministicScript, createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

const ALICE: SessionActor = { githubId: "1001", login: "alice" };

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createMemoryPersistenceDouble(): SessionPersistence & {
  records: Map<string, PersistedSessionRecord>;
  failNextSave: boolean;
} {
  const records = new Map<string, PersistedSessionRecord>();
  const double = {
    mode: "memory" as const,
    records,
    failNextSave: false,
    async migrate() {},
    async loadAll() {
      const sessions = [...records.values()].map((r) => structuredClone(r));
      const nextOrder = sessions.reduce((max, s) => Math.max(max, s.order), 0);
      return { nextOrder, sessions };
    },
    async saveSession(session: PersistedSessionRecord) {
      if (double.failNextSave) {
        throw new Error("Simulated persistence commit failure");
      }
      records.set(session.id, structuredClone(session));
    },
    async dispose() {},
  };
  return double;
}

async function waitForStatus(
  store: ReturnType<typeof createSessionStore>,
  sessionId: string,
  runId: string,
  statuses: readonly RunStatus[],
): Promise<Extract<SessionEvent, { type: "run.status" }>> {
  const existing = (await store.getSession(sessionId)).runs.find((r) => r.id === runId);
  if (existing && statuses.includes(existing.status)) {
    return {
      seq: 0,
      type: "run.status",
      sessionId,
      runId,
      status: existing.status,
      ...(existing.errorMessage ? { errorMessage: existing.errorMessage } : {}),
      ...(existing.pendingQuestion ? { pendingQuestion: existing.pendingQuestion } : {}),
      run: existing,
    };
  }
  return new Promise((resolve) => {
    const unsub = store.subscribe(sessionId, (event) => {
      if (event.type === "run.status" && event.runId === runId && statuses.includes(event.status)) {
        unsub();
        resolve(event);
      }
    });
  });
}

test("idempotent requestId returns original run even after reload, and changed content throws DuplicateRequestConflictError", async () => {
  const persistence = createMemoryPersistenceDouble();
  const adapter1 = createOfflineCopilotAdapter();
  const store1 = createTestSessionStore({ adapter: adapter1, persistence });
  await store1.recover();

  const session = await store1.createSession(ALICE, { title: "Idempotency" });
  const first = await store1.submitPrompt(session.id, ALICE, "Deploy service A", {
    requestId: "req-1",
  });
  assert.equal(first.deduplicated, false);

  // Immediate identical retry returns the exact same run without duplication
  const retry1 = await store1.submitPrompt(session.id, ALICE, "  Deploy service A  ", {
    requestId: "req-1",
  });
  assert.equal(retry1.run.id, first.run.id);
  assert.equal(retry1.userTurn.id, first.userTurn.id);
  assert.equal(retry1.assistantTurn.id, first.assistantTurn.id);
  assert.equal(retry1.deduplicated, true);

  // Changed content with same requestId throws conflict without mutation
  await assert.rejects(
    () => store1.submitPrompt(session.id, ALICE, "Deploy service B", { requestId: "req-1" }),
    (err: unknown) => err instanceof DuplicateRequestConflictError,
  );

  await waitForStatus(store1, session.id, first.run.id, ["finished"]);
  assert.equal((await store1.getSession(session.id)).runs.length, 1);
  assert.equal((await store1.getSession(session.id)).turns.length, 2);
  await store1.dispose();

  // Reload in a new store instance
  const adapter2 = createOfflineCopilotAdapter();
  const store2 = createTestSessionStore({ adapter: adapter2, persistence });
  await store2.recover();

  const retryAfterReload = await store2.submitPrompt(session.id, ALICE, "Deploy service A", {
    requestId: "req-1",
  });
  assert.equal(retryAfterReload.run.id, first.run.id);
  assert.equal(retryAfterReload.deduplicated, true);

  await assert.rejects(
    () =>
      store2.submitPrompt(session.id, ALICE, "Different prompt after reload", {
        requestId: "req-1",
      }),
    (err: unknown) => err instanceof DuplicateRequestConflictError,
  );
  assert.equal((await store2.getSession(session.id)).runs.length, 1);
  await store2.dispose();
});

test("unknown runs, illegal transitions, and blank answers throw typed errors without mutation", async () => {
  const adapter = createOfflineCopilotAdapter();
  const store = createTestSessionStore({ adapter });
  const session = await store.createSession(ALICE, { title: "Transitions" });

  await assert.rejects(
    () => store.stopRun(session.id, "missing-run", ALICE),
    (err: unknown) => err instanceof RunNotFoundError,
  );
  await assert.rejects(
    () => store.resumeRun(session.id, "missing-run", ALICE),
    (err: unknown) => err instanceof RunNotFoundError,
  );
  await assert.rejects(
    () => store.answerRun(session.id, "missing-run", ALICE, "yes"),
    (err: unknown) => err instanceof RunNotFoundError,
  );

  const waiting = await store.submitPrompt(session.id, ALICE, "[fixture:waiting] need env");
  await waitForStatus(store, session.id, waiting.run.id, ["waiting"]);

  // Blank answer rejected
  await assert.rejects(
    () => store.answerRun(session.id, waiting.run.id, ALICE, "   \t\n "),
    (err: unknown) => err instanceof InvalidPromptError,
  );
  // Resume on waiting is illegal
  await assert.rejects(
    () => store.resumeRun(session.id, waiting.run.id, ALICE),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "waiting",
  );

  // Stop on waiting is legal
  const stopped = await store.stopRun(session.id, waiting.run.id, ALICE);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.pendingQuestion, undefined);

  // Double-stop and answer on stopped are illegal
  await assert.rejects(
    () => store.stopRun(session.id, waiting.run.id, ALICE),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "stopped",
  );
  await assert.rejects(
    () => store.answerRun(session.id, waiting.run.id, ALICE, "prod"),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "stopped",
  );

  // Finished run cannot be stopped, resumed, or answered
  const quick = await store.submitPrompt(session.id, ALICE, "quick prompt");
  await waitForStatus(store, session.id, quick.run.id, ["finished"]);
  await assert.rejects(
    () => store.stopRun(session.id, quick.run.id, ALICE),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "finished",
  );
  await assert.rejects(
    () => store.resumeRun(session.id, quick.run.id, ALICE),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "finished",
  );
  await assert.rejects(
    () => store.answerRun(session.id, quick.run.id, ALICE, "late"),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "finished",
  );

  await store.dispose();
});

test("question waiting holds the session FIFO, answer continues once, and resume cannot jump the queue", async () => {
  const gateB = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: (input) => {
      if (input.prompt === "task-A") {
        return {
          chunks: ["A asking... "],
          waitForQuestion: {
            prompt: "Proceed with A?",
            answeredChunks: (answer) => [`A continued with ${answer}`],
          },
        };
      }
      if (input.prompt === "task-B") {
        return {
          chunks: ["B running... ", "B done"],
          beforeChunk: async (index) => {
            if (index === 1) {
              await gateB.promise;
            }
          },
        };
      }
      return { chunks: [`Done: ${input.prompt}`] };
    },
  });

  const store = createTestSessionStore({ adapter });
  const session = await store.createSession(ALICE, { title: "Waiting & FIFO" });

  const runA = await store.submitPrompt(session.id, ALICE, "task-A");
  const runB = await store.submitPrompt(session.id, ALICE, "task-B");

  await waitForStatus(store, session.id, runA.run.id, ["waiting"]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await store.getSession(session.id)).runs[1]?.status, "queued");
  assert.equal((await store.getSession(session.id)).runs[0]?.pendingQuestion?.prompt, "Proceed with A?");
  const answeredA = await store.answerRun(session.id, runA.run.id, ALICE, "yes-A");
  assert.equal(answeredA.status, "queued");
  await waitForStatus(store, session.id, runA.run.id, ["finished"]);
  await waitForStatus(store, session.id, runB.run.id, ["running"]);

  // Stop B while running -> B becomes stopped
  const stoppedB = await store.stopRun(session.id, runB.run.id, ALICE);
  assert.equal(stoppedB.status, "stopped");

  // Queue C and then resume B; C must run before resumed B (resume cannot jump queue!)
  const startedOrder: string[] = [];
  store.subscribe(session.id, (e) => {
    if (e.type === "run.status" && e.status === "running") {
      startedOrder.push(e.runId);
    }
  });

  const runC = await store.submitPrompt(session.id, ALICE, "task-C");
  const resumedB = await store.resumeRun(session.id, runB.run.id, ALICE);
  assert.equal(resumedB.status, "queued");

  gateB.resolve();

  await waitForStatus(store, session.id, runA.run.id, ["finished"]);
  await waitForStatus(store, session.id, runC.run.id, ["finished"]);
  await waitForStatus(store, session.id, runB.run.id, ["finished"]);

  assert.deepEqual(startedOrder, [runC.run.id, runB.run.id]);

  // Answering A a second time is rejected
  await assert.rejects(
    () => store.answerRun(session.id, runA.run.id, ALICE, "second-answer"),
    (err: unknown) => err instanceof InvalidRunTransitionError,
  );

  const snap = await store.getSession(session.id);
  const turnA = snap.turns.find((t) => t.id === runA.assistantTurn.id);
  assert.match(turnA?.content ?? "", /A continued with yes-A/);
  await store.dispose();
});

test("execution generation fence (A-05) drops stale deltas, questions, completions, and errors across Stop/Resume", async () => {
  const capturedCallbacks: Array<{
    input: RunPromptInput;
    callbacks: RunPromptCallbacks;
    resolve: () => void;
    reject: (err: Error) => void;
  }> = [];

  const manualAdapter: CopilotAdapter = {
    mode: "live",
    runPrompt(input, callbacks) {
      return new Promise<void>((resolve, reject) => {
        capturedCallbacks.push({ input, callbacks, resolve, reject });
      });
    },
    async retireUserClient() {},
    async dispose() {},
  };

  const store = createTestSessionStore({ adapter: manualAdapter });
  const session = await store.createSession(ALICE, { title: "Fence test" });
  const events: SessionEvent[] = [];
  store.subscribe(session.id, (e) => events.push(e));

  const first = await store.submitPrompt(session.id, ALICE, "fenced-task");
  await waitForStatus(store, session.id, first.run.id, ["running"]);
  for (let i = 0; i < 20 && capturedCallbacks.length < 1; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(capturedCallbacks.length, 1);

  const attempt1 = capturedCallbacks[0]!;
  attempt1.callbacks.onDelta("Attempt 1 partial. ");
  await new Promise((r) => setTimeout(r, 10));

  // Stop the running attempt
  await store.stopRun(session.id, first.run.id, ALICE);
  assert.equal(attempt1.input.signal?.aborted, true);

  const eventCountAfterStop = events.length;
  const contentAfterStop = (await store.getSession(session.id)).turns[1]?.content;

  // Force stale callbacks from attempt 1 after Stop: delta, question, error, completion
  attempt1.callbacks.onDelta("STALE DELTA MUST BE IGNORED");
  attempt1.callbacks.onQuestion?.("STALE QUESTION MUST BE IGNORED");
  attempt1.reject(new Error("STALE ERROR MUST BE IGNORED"));
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(events.length, eventCountAfterStop, "stale callbacks must emit zero events");
  assert.equal((await store.getSession(session.id)).turns[1]?.content, contentAfterStop);
  assert.equal((await store.getSession(session.id)).runs[0]?.status, "stopped");
  assert.equal((await store.getSession(session.id)).runs[0]?.pendingQuestion, undefined);

  // Resume run -> starts attempt 2
  await store.resumeRun(session.id, first.run.id, ALICE);
  await waitForStatus(store, session.id, first.run.id, ["running"]);
  for (let i = 0; i < 20 && capturedCallbacks.length < 2; i += 1) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.equal(capturedCallbacks.length, 2);

  // More stale callbacks from attempt 1 while attempt 2 is active must not interfere
  attempt1.callbacks.onDelta("STALE DELTA DURING ATTEMPT 2");
  attempt1.callbacks.onQuestion?.("STALE QUESTION DURING ATTEMPT 2");

  const attempt2 = capturedCallbacks[1]!;
  attempt2.callbacks.onDelta("Attempt 2 clean output.");
  attempt2.resolve();

  await waitForStatus(store, session.id, first.run.id, ["finished"]);
  const finalSnap = await store.getSession(session.id);
  assert.equal(finalSnap.runs[0]?.status, "finished");
  assert.equal(finalSnap.turns[1]?.content, "Attempt 1 partial. Attempt 2 clean output.");
  assert.equal(capturedCallbacks.length, 2, "no extra dispatch from stale callbacks");
  await store.dispose();
});

test("recovery requeues interrupted running runs with fresh attemptId and preserves waiting/stopped/blocked/finished/failed", async () => {
  const persistence = createMemoryPersistenceDouble();
  const blockRunning = createDeferred();
  const adapter1 = createOfflineCopilotAdapter({ offlineScript: (input) => {
      if (input.prompt === "interrupted-run") {
        return {
          chunks: ["partial-before-crash ", "never-reached"],
          beforeChunk: async (index) => {
            if (index === 1) {
              await blockRunning.promise;
            }
          },
        };
      }
      if (input.prompt.includes("[fixture:waiting]")) {
        return {
          chunks: ["Waiting for input...\n"],
          waitForQuestion: {
            prompt: "Which region?",
            answeredChunks: (answer) => [`Using region ${answer}`],
          },
        };
      }
      return { chunks: [`Completed: ${input.prompt}`] };
    },
  });

  const store1 = createTestSessionStore({ adapter: adapter1, persistence });
  await store1.recover();

  const session = await store1.createSession(ALICE, { title: "Recovery session" });
  const rFinished = await store1.submitPrompt(session.id, ALICE, "done-run");
  await waitForStatus(store1, session.id, rFinished.run.id, ["finished"]);

  const rWaiting = await store1.submitPrompt(session.id, ALICE, "[fixture:waiting] ask me");
  await waitForStatus(store1, session.id, rWaiting.run.id, ["waiting"]);
  await store1.stopRun(session.id, rWaiting.run.id, ALICE);

  const rStopped = await store1.submitPrompt(session.id, ALICE, "[fixture:waiting] stop me");
  await waitForStatus(store1, session.id, rStopped.run.id, ["waiting"]);
  await store1.stopRun(session.id, rStopped.run.id, ALICE);

  const rRunning = await store1.submitPrompt(session.id, ALICE, "interrupted-run");
  await waitForStatus(store1, session.id, rRunning.run.id, ["running"]);
  await new Promise((r) => setTimeout(r, 15));
  const rQueued = await store1.submitPrompt(session.id, ALICE, "queued-after-running");

  await store1.dispose();
  blockRunning.resolve();

  // Seed a `blocked` run into persisted state
  const persisted = persistence.records.get(session.id)!;
  const savedWaiting = persisted.runs.find((run) => run.id === rWaiting.run.id)!;
  savedWaiting.status = "waiting";
  savedWaiting.waitingReason = "question";
  savedWaiting.pendingQuestion = { id: "saved-question", prompt: "Which region?", askedAt: new Date().toISOString() };
  const blockedRunId = "run-seeded-blocked";
  persisted.turns.push(
    {
      id: "t-blocked-u",
      role: "user",
      content: "blocked task",
      runId: blockedRunId,
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
      createdAt: new Date().toISOString(),
    },
    {
      id: "t-blocked-a",
      role: "assistant",
      content: "",
      runId: blockedRunId,
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
      createdAt: new Date().toISOString(),
    },
  );
  persisted.runs.push({
    id: blockedRunId,
    sessionId: session.id,
    prompt: "blocked task",
    userTurnId: "t-blocked-u",
    assistantTurnId: "t-blocked-a",
    authorId: ALICE.githubId,
    authorLogin: ALICE.login,
    status: "blocked",
    attemptId: 1,
    errorMessage: "Seeded blocked state",
    createdAt: new Date().toISOString(),
  });

  // Recover in a fresh store instance
  const executionOrder: string[] = [];
  const adapter2 = createOfflineCopilotAdapter({ offlineScript: (input) => {
      executionOrder.push(input.prompt);
      return { chunks: [`Recovered: ${input.prompt}`] };
    },
  });
  const store2 = createTestSessionStore({ adapter: adapter2, persistence });
  await store2.recover();
  assert.equal((await store2.getSession(session.id)).runs.find((run) => run.id === rRunning.run.id)?.status, "queued");
  await store2.stopRun(session.id, rWaiting.run.id, ALICE);

  await waitForStatus(store2, session.id, rRunning.run.id, ["finished"]);
  await waitForStatus(store2, session.id, rQueued.run.id, ["finished"]);

  assert.match(executionOrder[0]!, /Continue this interrupted task/);
  assert.equal(executionOrder[1], "queued-after-running");

  const recovered = await store2.getSession(session.id);
  const byId = new Map(recovered.runs.map((r) => [r.id, r]));
  assert.equal(byId.get(rFinished.run.id)?.status, "finished");
  assert.equal(byId.get(rWaiting.run.id)?.status, "stopped");
  assert.equal(byId.get(rStopped.run.id)?.status, "stopped");
  assert.equal(byId.get(blockedRunId)?.status, "blocked");
  assert.equal(byId.get(rRunning.run.id)?.status, "finished");
  assert.equal(byId.get(rQueued.run.id)?.status, "finished");

  const runningTurn = recovered.turns.find((t) => t.id === rRunning.assistantTurn.id);
  assert.match(runningTurn?.content ?? "", /^partial-before-crash Recovered: Continue this interrupted task/);

  const stoppedBlocked = await store2.stopRun(session.id, blockedRunId, ALICE);
  assert.equal(stoppedBlocked.status, "stopped");

  await store2.dispose();
});

test("GitHub write journal fences retries, rolls back failures, records late outcomes and reconciles a push after restart", async () => {
  const persistence = createMemoryPersistenceDouble();
  const gate = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
    chunks: ["before write", "after write"], beforeChunk: async (index) => { if (index === 1) await gate.promise; },
  }) });
  const store = createTestSessionStore({ adapter, persistence });
  const session = await store.createSession(ALICE, { title: "Journal" });
  const submitted = await store.submitPrompt(session.id, ALICE, "Do not duplicate a push");
  await waitForStatus(store, session.id, submitted.run.id, ["running"]);
  const run = (await store.getSession(session.id)).runs[0]!;
  const scope = { sessionId: session.id, runId: run.id, attemptId: run.attemptId };
  const writeId = await store.recordGitHubWrite({ ...scope, kind: "push", repo: "owner/repo", branch: "c3/journal" });
  persistence.failNextSave = true;
  await assert.rejects(() => store.prepareGitHubWrite(session.id, run.id, run.attemptId, writeId, "a".repeat(40)), /Simulated/);
  persistence.failNextSave = false;
  assert.equal(persistence.records.get(session.id)!.runs[0]!.githubWrites![0]!.expectedHeadSha, undefined);
  await store.prepareGitHubWrite(session.id, run.id, run.attemptId, writeId, "b".repeat(40));
  await assert.rejects(() => store.recordGitHubWrite({ ...scope, kind: "merge", repo: "owner/repo", prNumber: 1 }), /unconfirmed/);
  await store.stopRun(session.id, run.id, ALICE);
  await assert.rejects(() => store.resumeRun(session.id, run.id, ALICE), /unconfirmed/);
  await store.confirmGitHubWrite(session.id, run.id, run.attemptId, writeId, "b".repeat(40));
  assert.equal(persistence.records.get(session.id)!.runs[0]!.githubWrites![0]!.state, "confirmed");
  assert.equal((await store.getSession(session.id)).runs[0]!.status, "stopped");
  await store.dispose();
  gate.resolve();

  const saved = persistence.records.get(session.id)!.runs[0]!;
  saved.githubWrites![0]!.state = "pending"; // Response lost after the real push.
  const observations: string[] = [];
  const recovered = createTestSessionStore({
    adapter: createOfflineCopilotAdapter(), persistence,
    github: {
      getBranchHead: async (input) => { observations.push(input.repo + ":" + input.branch); return "b".repeat(40); },
      getPullRequestStatus: async () => { throw new Error("Unexpected PR observation"); },
      findPullRequestByIntent: async () => null, listSessionPullRequests: async () => [],
    },
  });
  await recovered.recover();
  assert.deepEqual(observations, ["owner/repo:c3/journal"]);
  assert.equal(persistence.records.get(session.id)!.runs[0]!.githubWrites![0]!.state, "confirmed");
  assert.equal((await recovered.getSession(session.id)).runs[0]!.status, "stopped");
  await recovered.dispose();
});

test("Resume continues the saved SDK session and committed progress instead of submitting the original task again", async () => {
  const ready = createDeferred();
  const gate = createDeferred();
  const prompts: string[] = [];
  const adapter = createOfflineCopilotAdapter({ offlineScript: (input) => {
    prompts.push(input.prompt);
    return {
      chunks: prompts.length === 1 ? ["committed progress", "stale tail"] : ["continued safely"],
      beforeChunk: async (index) => { if (prompts.length === 1 && index === 1) { ready.resolve(); await gate.promise; } },
    };
  } });
  const store = createTestSessionStore({ adapter });
  try {
    const session = await store.createSession(ALICE, { title: "Safe Resume" });
    const submitted = await store.submitPrompt(session.id, ALICE, "Do this task exactly once");
    await ready.promise;
    await store.stopRun(session.id, submitted.run.id, ALICE);
    await store.resumeRun(session.id, submitted.run.id, ALICE);
    gate.resolve();
    await waitForStatus(store, session.id, submitted.run.id, ["finished"]);
    assert.match(prompts[1]!, /^Continue this interrupted task/);
    assert.match(prompts[1]!, /committed progress/);
    assert.match(prompts[1]!, /Original task for reference only/);
  } finally { gate.resolve(); await store.dispose(); }
});

test("SDK completion cannot report success while a GitHub write outcome remains unknown", async () => {
  let store!: ReturnType<typeof createTestSessionStore>;
  const adapter = createOfflineCopilotAdapter({ offlineScript: (context) => ({
    chunks: ["The model thinks it is done."],
    beforeChunk: async () => {
      await store.recordGitHubWrite({
        sessionId: context.sessionId, runId: context.runId, attemptId: context.attemptId ?? 1,
        kind: "push", repo: "owner/repo", branch: "c3/unknown",
      });
    },
  }) });
  store = createTestSessionStore({ adapter });
  try {
    const session = await store.createSession(ALICE, { title: "Unknown write" });
    const submitted = await store.submitPrompt(session.id, ALICE, "Do not blindly retry");
    const run = await waitForStatus(store, session.id, submitted.run.id, ["blocked"]);
    assert.match(run.errorMessage!, /unconfirmed outcome.*Next action: reconcile/s);
    await assert.rejects(() => store.resumeRun(session.id, run.runId, ALICE), /blocked/);
  } finally { await store.dispose(); }
});

test("failed persistence commit does not publish uncommitted progress or mutate committed state", async () => {
  const faultyPersistence = createMemoryPersistenceDouble();

  const adapter = createOfflineCopilotAdapter();
  const store = createTestSessionStore({ adapter, persistence: faultyPersistence });
  const session = await store.createSession(ALICE, { title: "Faulty store" });

  const published: SessionEvent[] = [];
  store.subscribe(session.id, (e) => published.push(e));

  faultyPersistence.failNextSave = true;
  await assert.rejects(
    () => store.submitPrompt(session.id, ALICE, "uncommitted prompt", { requestId: "req-fail" }),
    /Simulated persistence commit failure/,
  );

  // Nothing was published and nothing was mutated in memory
  assert.equal(published.length, 0);
  const snap = await store.getSession(session.id);
  assert.equal(snap.runs.length, 0);
  assert.equal(snap.turns.length, 0);
  assert.equal(snap.lastEventSeq, 0);

  // Once persistence recovers, the same requestId can be submitted cleanly
  faultyPersistence.failNextSave = false;
  const ok = await store.submitPrompt(session.id, ALICE, "uncommitted prompt", {
    requestId: "req-fail",
  });
  await waitForStatus(store, session.id, ok.run.id, ["finished"]);
  assert.equal((await store.getSession(session.id)).runs.length, 1);
  await store.dispose();
});

test("500-event replay log supports exact cursor replay, rollover eviction, malformed cursor fallback, and reload", async () => {
  const persistence = createMemoryPersistenceDouble();
  // Emit >500 events in one run (510 chunks => >510 events total)
  const manyChunks = Array.from({ length: 510 }, (_, i) => `c${i} `);
  const adapter1 = createOfflineCopilotAdapter({ offlineScript: createDeterministicScript([{ chunks: manyChunks }]),
  });

  const store1 = createTestSessionStore({ adapter: adapter1, persistence });
  await store1.recover();
  const session = await store1.createSession(ALICE, { title: "Replay rollover" });
  const run1 = await store1.submitPrompt(session.id, ALICE, "generate 510 chunks");
  await waitForStatus(store1, session.id, run1.run.id, ["finished"]);

  const snap1 = await store1.getSession(session.id);
  const latestSeq = snap1.lastEventSeq;
  assert.ok(latestSeq > 500, `expected >500 events, got ${latestSeq}`);

  // 1. Retained cursor near tail replays ONLY later events, then live updates
  const tailCursor = latestSeq - 3;
  const replayedTail: SessionEvent[] = [];
  const unsubTail = store1.subscribe(
    session.id,
    (e) => replayedTail.push(e),
    { lastEventId: String(tailCursor) },
  );
  assert.equal(replayedTail.length, 3);
  assert.deepEqual(
    replayedTail.map((e) => e.seq),
    [tailCursor + 1, tailCursor + 2, latestSeq],
  );
  assert.ok(replayedTail.every((e) => e.type !== "session.snapshot"));

  // Trigger a live event and verify it arrives right after replay without gap or duplication
  const run2 = await store1.submitPrompt(session.id, ALICE, "after cursor");
  await waitForStatus(store1, session.id, run2.run.id, ["finished"]);
  unsubTail();

  assert.equal(replayedTail[3]?.seq, latestSeq + 1);
  assert.equal(replayedTail[3]?.type, "run.queued");

  // 2. Evicted cursor (seq 1) falls back to session.snapshot
  const evictedEvents: SessionEvent[] = [];
  const unsubEvicted = store1.subscribe(
    session.id,
    (e) => evictedEvents.push(e),
    { lastEventId: "1" },
  );
  unsubEvicted();
  assert.equal(evictedEvents.length, 1);
  assert.equal(evictedEvents[0]?.type, "session.snapshot");

  // 3. Missing or malformed cursors fall back to session.snapshot
  for (const badCursor of [undefined, "", "not-a-number", "-5", "12.3", "9999999"]) {
    const received: SessionEvent[] = [];
    const unsub = store1.subscribe(
      session.id,
      (e) => received.push(e),
      { lastEventId: badCursor },
    );
    unsub();
    assert.equal(received.length, 1, `cursor=${String(badCursor)}`);
    assert.equal(received[0]?.type, "session.snapshot", `cursor=${String(badCursor)}`);
  }

  const headBeforeReload = (await store1.getSession(session.id)).lastEventSeq;
  await store1.dispose();

  // 4. Reload and verify retained cursor replay still works across restart
  const adapter2 = createOfflineCopilotAdapter();
  const store2 = createTestSessionStore({ adapter: adapter2, persistence });
  await store2.recover();

  const afterReload: SessionEvent[] = [];
  const unsubReload = store2.subscribe(
    session.id,
    (e) => afterReload.push(e),
    { lastEventId: String(headBeforeReload - 2) },
  );
  assert.deepEqual(
    afterReload.map((e) => e.seq),
    [headBeforeReload - 1, headBeforeReload],
  );
  unsubReload();
  await store2.dispose();
});
