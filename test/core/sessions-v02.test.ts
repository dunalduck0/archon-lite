import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createCopilotAdapter,
  createDeterministicScript,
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
  type RunStatus,
  type SessionEvent,
  type SessionPersistence,
} from "../../src/sessions/index.ts";

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), `archon-lite-${prefix}-`));
}

function waitForStatus(
  store: ReturnType<typeof createSessionStore>,
  sessionId: string,
  runId: string,
  statuses: readonly RunStatus[],
): Promise<Extract<SessionEvent, { type: "run.status" }>> {
  const existing = store.getSession(sessionId).runs.find((r) => r.id === runId);
  if (existing && statuses.includes(existing.status)) {
    return Promise.resolve({
      seq: 0,
      type: "run.status",
      sessionId,
      runId,
      status: existing.status,
      ...(existing.errorMessage ? { errorMessage: existing.errorMessage } : {}),
      ...(existing.pendingQuestion ? { pendingQuestion: existing.pendingQuestion } : {}),
      run: existing,
    });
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

test("idempotent requestId returns original run even after disk reload, and changed content throws DuplicateRequestConflictError", async () => {
  const dataDir = makeTempDir("idempotent");
  try {
    const adapter1 = createCopilotAdapter({ mode: "offline" });
    const store1 = createSessionStore({ adapter: adapter1, dataDir });
    await store1.recover();

    const session = store1.createSession({ title: "Idempotency" });
    const first = store1.submitPrompt(session.id, "Deploy service A", { requestId: "req-1" });
    assert.equal(first.deduplicated, false);

    // Immediate identical retry returns the exact same run without duplication
    const retry1 = store1.submitPrompt(session.id, "  Deploy service A  ", { requestId: "req-1" });
    assert.equal(retry1.run.id, first.run.id);
    assert.equal(retry1.userTurn.id, first.userTurn.id);
    assert.equal(retry1.assistantTurn.id, first.assistantTurn.id);
    assert.equal(retry1.deduplicated, true);

    // Changed content with same requestId throws conflict without mutation
    assert.throws(
      () => store1.submitPrompt(session.id, "Deploy service B", { requestId: "req-1" }),
      (err: unknown) => err instanceof DuplicateRequestConflictError,
    );

    await waitForStatus(store1, session.id, first.run.id, ["finished"]);
    assert.equal(store1.getSession(session.id).runs.length, 1);
    assert.equal(store1.getSession(session.id).turns.length, 2);
    await store1.dispose();

    // Reload from disk in a new store instance
    const adapter2 = createCopilotAdapter({ mode: "offline" });
    const store2 = createSessionStore({ adapter: adapter2, dataDir });
    await store2.recover();

    const retryAfterReload = store2.submitPrompt(session.id, "Deploy service A", {
      requestId: "req-1",
    });
    assert.equal(retryAfterReload.run.id, first.run.id);
    assert.equal(retryAfterReload.deduplicated, true);

    assert.throws(
      () => store2.submitPrompt(session.id, "Different prompt after reload", { requestId: "req-1" }),
      (err: unknown) => err instanceof DuplicateRequestConflictError,
    );
    assert.equal(store2.getSession(session.id).runs.length, 1);
    await store2.dispose();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("unknown runs, illegal transitions, and blank answers throw typed errors without mutation", async () => {
  const adapter = createCopilotAdapter({ mode: "offline" });
  const store = createSessionStore({ adapter });
  const session = store.createSession({ title: "Transitions" });

  assert.throws(
    () => store.stopRun(session.id, "missing-run"),
    (err: unknown) => err instanceof RunNotFoundError,
  );
  assert.throws(
    () => store.resumeRun(session.id, "missing-run"),
    (err: unknown) => err instanceof RunNotFoundError,
  );
  assert.throws(
    () => store.answerRun(session.id, "missing-run", "yes"),
    (err: unknown) => err instanceof RunNotFoundError,
  );

  const waiting = store.submitPrompt(session.id, "[fixture:waiting] need env");
  await waitForStatus(store, session.id, waiting.run.id, ["waiting"]);

  // Blank answer rejected
  assert.throws(
    () => store.answerRun(session.id, waiting.run.id, "   \t\n "),
    (err: unknown) => err instanceof InvalidPromptError,
  );
  // Resume on waiting is illegal
  assert.throws(
    () => store.resumeRun(session.id, waiting.run.id),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "waiting",
  );

  // Stop on waiting is legal
  const stopped = store.stopRun(session.id, waiting.run.id);
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.pendingQuestion, undefined);

  // Double-stop and answer on stopped are illegal
  assert.throws(
    () => store.stopRun(session.id, waiting.run.id),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "stopped",
  );
  assert.throws(
    () => store.answerRun(session.id, waiting.run.id, "prod"),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "stopped",
  );

  // Finished run cannot be stopped, resumed, or answered
  const quick = store.submitPrompt(session.id, "quick prompt");
  await waitForStatus(store, session.id, quick.run.id, ["finished"]);
  assert.throws(
    () => store.stopRun(session.id, quick.run.id),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "finished",
  );
  assert.throws(
    () => store.resumeRun(session.id, quick.run.id),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "finished",
  );
  assert.throws(
    () => store.answerRun(session.id, quick.run.id, "late"),
    (err: unknown) => err instanceof InvalidRunTransitionError && err.currentStatus === "finished",
  );

  await store.dispose();
});

test("waiting yields capacity to FIFO, answer continues once, and resume cannot jump the queue", async () => {
  const gateB = createDeferred();
  const adapter = createCopilotAdapter({
    mode: "offline",
    offlineScript: (input) => {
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

  const store = createSessionStore({ adapter });
  const session = store.createSession({ title: "Waiting & FIFO" });

  const runA = store.submitPrompt(session.id, "task-A");
  const runB = store.submitPrompt(session.id, "task-B");

  // Wait for A to enter waiting; B should then automatically start running!
  await waitForStatus(store, session.id, runA.run.id, ["waiting"]);
  await waitForStatus(store, session.id, runB.run.id, ["running"]);
  assert.equal(store.getSession(session.id).runs[0]?.pendingQuestion?.prompt, "Proceed with A?");

  // Stop B while running -> B becomes stopped
  const stoppedB = store.stopRun(session.id, runB.run.id);
  assert.equal(stoppedB.status, "stopped");

  // Queue C and then resume B; C must run before resumed B (resume cannot jump queue!)
  const gateC = createDeferred();
  const startedOrder: string[] = [];
  store.subscribe(session.id, (e) => {
    if (e.type === "run.status" && e.status === "running") {
      startedOrder.push(e.runId);
    }
  });

  // Answer A first -> A is queued and starts running, then queue C, then resume B
  const answeredA = store.answerRun(session.id, runA.run.id, "yes-A");
  assert.equal(answeredA.status, "queued");
  const runC = store.submitPrompt(session.id, "task-C");
  const resumedB = store.resumeRun(session.id, runB.run.id);
  assert.equal(resumedB.status, "queued");

  gateB.resolve();
  gateC.resolve();

  await waitForStatus(store, session.id, runA.run.id, ["finished"]);
  await waitForStatus(store, session.id, runC.run.id, ["finished"]);
  await waitForStatus(store, session.id, runB.run.id, ["finished"]);

  assert.deepEqual(startedOrder, [runA.run.id, runC.run.id, runB.run.id]);

  // Answering A a second time is rejected
  assert.throws(
    () => store.answerRun(session.id, runA.run.id, "second-answer"),
    (err: unknown) => err instanceof InvalidRunTransitionError,
  );

  const snap = store.getSession(session.id);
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
    mode: "offline",
    runPrompt(input, callbacks) {
      return new Promise<void>((resolve, reject) => {
        capturedCallbacks.push({ input, callbacks, resolve, reject });
      });
    },
    async dispose() {},
  };

  const store = createSessionStore({ adapter: manualAdapter });
  const session = store.createSession({ title: "Fence test" });
  const events: SessionEvent[] = [];
  store.subscribe(session.id, (e) => events.push(e));

  const first = store.submitPrompt(session.id, "fenced-task");
  await waitForStatus(store, session.id, first.run.id, ["running"]);
  assert.equal(capturedCallbacks.length, 1);

  const attempt1 = capturedCallbacks[0]!;
  attempt1.callbacks.onDelta("Attempt 1 partial. ");

  // Stop the running attempt
  store.stopRun(session.id, first.run.id);
  assert.equal(attempt1.input.signal?.aborted, true);

  const eventCountAfterStop = events.length;
  const contentAfterStop = store.getSession(session.id).turns[1]?.content;

  // Force stale callbacks from attempt 1 after Stop: delta, question, error, completion
  attempt1.callbacks.onDelta("STALE DELTA MUST BE IGNORED");
  attempt1.callbacks.onQuestion?.("STALE QUESTION MUST BE IGNORED");
  attempt1.reject(new Error("STALE ERROR MUST BE IGNORED"));
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(events.length, eventCountAfterStop, "stale callbacks must emit zero events");
  assert.equal(store.getSession(session.id).turns[1]?.content, contentAfterStop);
  assert.equal(store.getSession(session.id).runs[0]?.status, "stopped");
  assert.equal(store.getSession(session.id).runs[0]?.pendingQuestion, undefined);

  // Resume run -> starts attempt 2
  store.resumeRun(session.id, first.run.id);
  await waitForStatus(store, session.id, first.run.id, ["running"]);
  assert.equal(capturedCallbacks.length, 2);

  // More stale callbacks from attempt 1 while attempt 2 is active must not interfere
  attempt1.callbacks.onDelta("STALE DELTA DURING ATTEMPT 2");
  attempt1.callbacks.onQuestion?.("STALE QUESTION DURING ATTEMPT 2");

  const attempt2 = capturedCallbacks[1]!;
  attempt2.callbacks.onDelta("Attempt 2 clean output.");
  attempt2.resolve();

  await waitForStatus(store, session.id, first.run.id, ["finished"]);
  const finalSnap = store.getSession(session.id);
  assert.equal(finalSnap.runs[0]?.status, "finished");
  assert.equal(finalSnap.turns[1]?.content, "Attempt 1 partial. Attempt 2 clean output.");
  assert.equal(capturedCallbacks.length, 2, "no extra dispatch from stale callbacks");
  await store.dispose();
});

test("disk persistence survives restart recovery, ignores stray temp files, requeues running, and preserves waiting/stopped/blocked/finished/failed", async () => {
  const dataDir = makeTempDir("recovery");
  try {
    const blockRunning = createDeferred();
    const adapter1 = createCopilotAdapter({
      mode: "offline",
      offlineScript: (input) => {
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

    const store1 = createSessionStore({ adapter: adapter1, dataDir });
    await store1.recover();

    const session = store1.createSession({ title: "Recovery session" });
    // 1. Finished run
    const rFinished = store1.submitPrompt(session.id, "done-run");
    await waitForStatus(store1, session.id, rFinished.run.id, ["finished"]);

    // 2. Waiting run (releases capacity)
    const rWaiting = store1.submitPrompt(session.id, "[fixture:waiting] ask me");
    await waitForStatus(store1, session.id, rWaiting.run.id, ["waiting"]);

    // 3. Stopped run
    const rStopped = store1.submitPrompt(session.id, "[fixture:waiting] stop me");
    await waitForStatus(store1, session.id, rStopped.run.id, ["waiting"]);
    store1.stopRun(session.id, rStopped.run.id);

    // 4. Interrupted running run + 5. Queued run behind it
    const rRunning = store1.submitPrompt(session.id, "interrupted-run");
    await waitForStatus(store1, session.id, rRunning.run.id, ["running"]);
    // Wait until partial chunk is written
    await new Promise((r) => setTimeout(r, 15));
    const rQueued = store1.submitPrompt(session.id, "queued-after-running");

    // Simulate process shutdown (dispose aborts active work WITHOUT changing persisted running -> stopped)
    await store1.dispose();
    blockRunning.resolve();

    // Seed a `blocked` run directly on disk AND leave stray temp files in dataDir
    const sessionFilePath = path.join(dataDir, "sessions", `${session.id}.json`);
    const persisted = JSON.parse(fs.readFileSync(sessionFilePath, "utf8")) as {
      version: number;
      session: {
        runs: Array<Record<string, unknown>>;
        turns: Array<Record<string, unknown>>;
      };
    };
    const blockedRunId = "run-seeded-blocked";
    persisted.session.turns.push(
      { id: "t-blocked-u", role: "user", content: "blocked task", runId: blockedRunId, createdAt: new Date().toISOString() },
      { id: "t-blocked-a", role: "assistant", content: "", runId: blockedRunId, createdAt: new Date().toISOString() },
    );
    persisted.session.runs.push({
      id: blockedRunId,
      sessionId: session.id,
      prompt: "blocked task",
      userTurnId: "t-blocked-u",
      assistantTurnId: "t-blocked-a",
      status: "blocked",
      attemptId: 1,
      errorMessage: "Seeded blocked state",
      createdAt: new Date().toISOString(),
    });
    fs.writeFileSync(sessionFilePath, JSON.stringify(persisted, null, 2), "utf8");
    fs.writeFileSync(path.join(dataDir, "sessions", `${session.id}.json.tmp.99999`), "{corrupt", "utf8");
    fs.writeFileSync(path.join(dataDir, "index.json.tmp.99999"), "{corrupt", "utf8");

    // Recover in a fresh store instance
    const executionOrder: string[] = [];
    const adapter2 = createCopilotAdapter({
      mode: "offline",
      offlineScript: (input) => {
        executionOrder.push(input.prompt);
        return { chunks: [`Recovered: ${input.prompt}`] };
      },
    });
    const store2 = createSessionStore({ adapter: adapter2, dataDir });
    await store2.recover();

    // Wait for interrupted-run and queued-after-running to finish in FIFO order
    await waitForStatus(store2, session.id, rRunning.run.id, ["finished"]);
    await waitForStatus(store2, session.id, rQueued.run.id, ["finished"]);

    assert.deepEqual(executionOrder, ["interrupted-run", "queued-after-running"]);

    const recovered = store2.getSession(session.id);
    const byId = new Map(recovered.runs.map((r) => [r.id, r]));
    assert.equal(byId.get(rFinished.run.id)?.status, "finished");
    assert.equal(byId.get(rWaiting.run.id)?.status, "waiting");
    assert.ok(byId.get(rWaiting.run.id)?.pendingQuestion?.prompt);
    assert.equal(byId.get(rStopped.run.id)?.status, "stopped");
    assert.equal(byId.get(blockedRunId)?.status, "blocked");
    assert.equal(byId.get(rRunning.run.id)?.status, "finished");
    assert.equal(byId.get(rQueued.run.id)?.status, "finished");

    // Interrupted running run must not have duplicated partial output
    const runningTurn = recovered.turns.find((t) => t.id === rRunning.assistantTurn.id);
    assert.equal(runningTurn?.content, "Recovered: interrupted-run");

    // Seeded blocked run can be stopped via stopRun
    const stoppedBlocked = store2.stopRun(session.id, blockedRunId);
    assert.equal(stoppedBlocked.status, "stopped");

    await store2.dispose();
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("failed persistence replacement does not publish uncommitted progress or mutate committed state", async () => {
  let failNextSave = false;
  const memoryBackup = new Map<string, string>();
  const faultyPersistence: SessionPersistence = {
    loadAll() {
      return { nextOrder: 0, sessions: [] };
    },
    saveSession(sessionData, indexData) {
      if (failNextSave) {
        throw new Error("Simulated disk replacement failure");
      }
      memoryBackup.set(sessionData.id, JSON.stringify(sessionData));
      memoryBackup.set("__index__", JSON.stringify(indexData));
    },
  };

  const adapter = createCopilotAdapter({ mode: "offline" });
  const store = createSessionStore({ adapter, persistence: faultyPersistence });
  const session = store.createSession({ title: "Faulty disk" });

  const published: SessionEvent[] = [];
  store.subscribe(session.id, (e) => published.push(e));

  failNextSave = true;
  assert.throws(
    () => store.submitPrompt(session.id, "uncommitted prompt", { requestId: "req-fail" }),
    /Simulated disk replacement failure/,
  );

  // Nothing was published and nothing was mutated in memory
  assert.equal(published.length, 0);
  const snap = store.getSession(session.id);
  assert.equal(snap.runs.length, 0);
  assert.equal(snap.turns.length, 0);
  assert.equal(snap.lastEventSeq, 0);

  // Once disk recovers, the same requestId can be submitted cleanly
  failNextSave = false;
  const ok = store.submitPrompt(session.id, "uncommitted prompt", { requestId: "req-fail" });
  await waitForStatus(store, session.id, ok.run.id, ["finished"]);
  assert.equal(store.getSession(session.id).runs.length, 1);
  await store.dispose();
});

test("500-event replay log supports exact cursor replay, rollover eviction, malformed cursor fallback, and reload", async () => {
  const dataDir = makeTempDir("replay");
  try {
    // Emit >500 events in one run (510 chunks => >510 events total)
    const manyChunks = Array.from({ length: 510 }, (_, i) => `c${i} `);
    const adapter1 = createCopilotAdapter({
      mode: "offline",
      offlineScript: createDeterministicScript([{ chunks: manyChunks }]),
    });

    const store1 = createSessionStore({ adapter: adapter1, dataDir });
    await store1.recover();
    const session = store1.createSession({ title: "Replay rollover" });
    const run1 = store1.submitPrompt(session.id, "generate 510 chunks");
    await waitForStatus(store1, session.id, run1.run.id, ["finished"]);

    const snap1 = store1.getSession(session.id);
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
    const run2 = store1.submitPrompt(session.id, "after cursor");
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

    const headBeforeReload = store1.getSession(session.id).lastEventSeq;
    await store1.dispose();

    // 4. Reload from disk and verify retained cursor replay still works across restart
    const adapter2 = createCopilotAdapter({ mode: "offline" });
    const store2 = createSessionStore({ adapter: adapter2, dataDir });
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
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
