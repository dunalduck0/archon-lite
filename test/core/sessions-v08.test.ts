import assert from "node:assert/strict";
import test from "node:test";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";
import { RedactionError, createRedactor } from "../../src/redaction/index.ts";
import {
  DuplicateRequestConflictError,
  InvalidSessionQueryError,
  StaleAttemptError,
  createSessionStore,
  type RunStatus,
  type SessionEvent,
} from "../../src/sessions/index.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createTestMemoryStore } from "../helpers/test-app.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

const ALICE = { githubId: "1001", login: "alice" };
const BOB = { githubId: "1002", login: "bob" };

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

async function waitForStatus(
  store: ReturnType<typeof createSessionStore>,
  sessionId: string,
  runId: string,
  expected: RunStatus[],
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const snap = await store.getSession(sessionId);
    const run = snap.runs.find((r) => r.id === runId);
    if (run !== undefined && expected.includes(run.status)) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  const snap = await store.getSession(sessionId);
  const run = snap.runs.find((r) => r.id === runId);
  throw new Error(
    `Timed out waiting for run ${runId} to reach ${expected.join("|")}; current=${run?.status ?? "missing"}`,
  );
}

test("C-02 redacts split assistant deltas, prompts, questions, answers, errors, and interrupted streams", async () => {
  const stopGate = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: (input) => {
      if (input.prompt.includes("split-stream")) {
        return {
          chunks: [
            "Decision: use ",
            "ghp_1234",
            "567890",
            "abcdef ",
            "and Bear",
            "er ",
            "jwt_secret_val_999 ",
            "done.",
          ],
        };
      }
      if (input.prompt.includes("waiting-secret")) {
        return {
          chunks: ["Wait prefix "],
          waitForQuestion: {
            prompt: "Confirm token=question_secret_777?",
            answeredChunks: (answer) => [`Received: ${answer}`],
          },
        };
      }
      if (input.prompt.includes("interrupted-secret")) {
        return {
          chunks: ["Half ", "ghp_interrupted", "9999999999", " trailing"],
          beforeChunk: async (index) => {
            if (index === 3) {
              await stopGate.promise;
            }
          },
        };
      }
      return { chunks: ["ok"] };
    },
  });

  const store = createTestSessionStore({ adapter });
  await store.migrate();

  const session = await store.createSession(ALICE, {
    title: "Secret Title ghp_title_secret_123456",
    repository: "org/repo-with-token=repo_secret_999",
  });
  assert.doesNotMatch(session.title, /ghp_title_secret/);
  assert.match(session.title, /\[REDACTED\]/);
  assert.doesNotMatch(session.repository ?? "", /repo_secret_999/);

  const observedEvents: SessionEvent[] = [];
  const unsub = store.subscribe(session.id, (evt) => observedEvents.push(evt));

  // 1. Prompt + split-delta assistant stream
  const r1 = await store.submitPrompt(
    session.id,
    ALICE,
    "split-stream with postgres://admin:db_pass_123@127.0.0.1:4332/prod",
    { requestId: "req-secret-1" },
  );
  assert.doesNotMatch(r1.userTurn.content, /db_pass_123/);
  assert.doesNotMatch(r1.run.prompt, /db_pass_123/);
  await waitForStatus(store, session.id, r1.run.id, ["finished"]);

  // Changed raw secret with same requestId MUST conflict even though both redact identically!
  await assert.rejects(
    () =>
      store.submitPrompt(
        session.id,
        ALICE,
        "split-stream with postgres://admin:different_pw_999@127.0.0.1:4332/prod",
        { requestId: "req-secret-1" },
      ),
    DuplicateRequestConflictError,
  );

  // Check every emitted assistant.delta event and final turn content for ZERO fragment leaks
  const deltaEvents = observedEvents.filter((e) => e.type === "assistant.delta");
  for (const evt of deltaEvents) {
    assert.doesNotMatch(evt.delta, /ghp_1234|567890|abcdef|jwt_secret_val_999/);
    assert.doesNotMatch(evt.content, /ghp_1234|567890|abcdef|jwt_secret_val_999/);
  }
  const snap1 = await store.getSession(session.id);
  const turn1 = snap1.turns.find((t) => t.id === r1.assistantTurn.id)!;
  assert.equal(turn1.content, "Decision: use [REDACTED] and [REDACTED] done.");

  // 2. Waiting question + answer redaction
  const r2 = await store.submitPrompt(session.id, ALICE, "waiting-secret");
  await waitForStatus(store, session.id, r2.run.id, ["waiting"]);
  const snapWaiting = await store.getSession(session.id);
  const waitingRun = snapWaiting.runs.find((r) => r.id === r2.run.id)!;
  assert.doesNotMatch(waitingRun.pendingQuestion?.prompt ?? "", /question_secret_777/);
  assert.match(waitingRun.pendingQuestion?.prompt ?? "", /\[REDACTED\]/);

  await store.answerRun(session.id, r2.run.id, ALICE, "use api_key=answer_secret_888");
  await waitForStatus(store, session.id, r2.run.id, ["finished"]);
  const snapAnswered = await store.getSession(session.id);
  const answeredRun = snapAnswered.runs.find((r) => r.id === r2.run.id)!;
  assert.doesNotMatch(answeredRun.answer ?? "", /answer_secret_888/);
  assert.match(answeredRun.answer ?? "", /\[REDACTED\]/);

  // 3. Interrupted stream (Stop mid-secret) flushes safely without leaking partial secret
  const r3 = await store.submitPrompt(session.id, ALICE, "interrupted-secret");
  await waitForStatus(store, session.id, r3.run.id, ["running"]);
  await new Promise((r) => setTimeout(r, 40));
  await store.stopRun(session.id, r3.run.id, ALICE);
  stopGate.resolve();

  const snapStopped = await store.getSession(session.id);
  const turn3 = snapStopped.turns.find((t) => t.id === r3.assistantTurn.id)!;
  assert.doesNotMatch(turn3.content, /ghp_interrupted|9999999999/);

  unsub();
  await store.dispose();
  await adapter.dispose();
});

test("C-02 fails closed on RedactionError without persisting or emitting raw content", async () => {
  let failRedaction = false;
  const flakyRedactor = createRedactor({
    transform: (text) => {
      if (failRedaction) {
        throw new Error("simulated redaction failure raw_secret_leak");
      }
      return text;
    },
  });

  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({ chunks: ["Safe ", "secret_trigger_chunk"] }),
  });
  const store = createTestSessionStore({ adapter, redactor: flakyRedactor });
  await store.migrate();

  const session = await store.createSession(ALICE, { title: "Fail Closed Session" });
  const events: SessionEvent[] = [];
  const unsub = store.subscribe(session.id, (e) => events.push(e));

  // Storage redaction failure on submitPrompt leaves zero turns/runs/events
  failRedaction = true;
  await assert.rejects(
    () => store.submitPrompt(session.id, ALICE, "must_never_persist_raw"),
    RedactionError,
  );
  const afterFail = await store.getSession(session.id);
  assert.equal(afterFail.turns.length, 0);
  assert.equal(afterFail.runs.length, 0);
  assert.equal(events.length, 0);

  // Streaming redaction failure aborts and fails the run without persisting raw delta
  failRedaction = false;
  const streamRedactor = createRedactor({
    transform: (text) => {
      if (text.includes("secret_trigger_chunk")) {
        throw new Error("stream redaction crash");
      }
      return text;
    },
  });
  const store2 = createTestSessionStore({ adapter, redactor: streamRedactor });
  await store2.migrate();
  const s2 = await store2.createSession(ALICE, { title: "Stream Fail Closed" });
  const r = await store2.submitPrompt(s2.id, ALICE, "go");
  await waitForStatus(store2, s2.id, r.run.id, ["failed"]);
  const snap2 = await store2.getSession(s2.id);
  const turn2 = snap2.turns.find((t) => t.id === r.assistantTurn.id)!;
  assert.doesNotMatch(turn2.content, /secret_trigger_chunk/);
  const failedRun = snap2.runs.find((x) => x.id === r.run.id)!;
  assert.match(failedRun.errorMessage ?? "", /redaction failed/i);

  unsub();
  await store.dispose();
  await store2.dispose();
  await adapter.dispose();
});

test("C-02 searchSessions, querySessions (filters before limit), and readSessionSlice", async () => {
  const adapter = createOfflineCopilotAdapter({ offlineScript: (input) => ({ chunks: [`Reply to ${input.prompt}`] }),
  });
  const store = createTestSessionStore({ adapter });
  await store.migrate();

  // Early Alice session with repository
  const sAlice = await store.createSession(ALICE, {
    title: "Architecture Decision Record",
    repository: "dunalduck0/archon-lite",
  });
  const rA = await store.submitPrompt(
    sAlice.id,
    ALICE,
    "We decided to adopt fail-closed redaction across storage and logs.",
  );
  await waitForStatus(store, sAlice.id, rA.run.id, ["finished"]);

  // 4 newer Bob sessions with null repository so sAlice is pushed past limit=2 if unfiltered
  for (let i = 0; i < 4; i += 1) {
    const sb = await store.createSession(BOB, { title: `Bob Ops ${i}` });
    const rb = await store.submitPrompt(sb.id, BOB, `Routine status check ${i}`);
    await waitForStatus(store, sb.id, rb.run.id, ["finished"]);
  }

  // Filters MUST apply BEFORE limit
  const aliceByCreator = await store.querySessions(
    { creatorId: ALICE.githubId, repository: "dunalduck0/archon-lite", status: "finished" },
    { limit: 1 },
  );
  assert.equal(aliceByCreator.length, 1);
  assert.equal(aliceByCreator[0]?.id, sAlice.id);

  // Nullable repository filter (repository: null) returns only Bob's sessions
  const nullRepo = await store.querySessions({ repository: null }, { limit: 10 });
  assert.equal(nullRepo.length, 4);
  assert.ok(nullRepo.every((s) => s.repository === null));

  // searchSessions returns redacted passages
  const matches = await store.searchSessions("fail-closed redaction", { limit: 5 });
  assert.ok(matches.length >= 1);
  assert.equal(matches[0]?.sessionId, sAlice.id);
  assert.match(matches[0]?.excerpt ?? "", /fail-closed redaction/i);

  // readSessionSlice returns bounded turn slices
  const slice0 = await store.readSessionSlice(sAlice.id, { offset: 0, limit: 1 });
  assert.equal(slice0.totalTurns, 2);
  assert.equal(slice0.turns.length, 1);
  assert.equal(slice0.hasMore, true);

  const slice1 = await store.readSessionSlice(sAlice.id, { offset: 1, limit: 5 });
  assert.equal(slice1.turns.length, 1);
  assert.equal(slice1.hasMore, false);

  // Invalid inputs throw InvalidSessionQueryError
  await assert.rejects(() => store.searchSessions("   "), InvalidSessionQueryError);
  await assert.rejects(
    () => store.querySessions({ createdAfter: "bad-date" }),
    InvalidSessionQueryError,
  );
  await assert.rejects(
    () => store.readSessionSlice(sAlice.id, { offset: -1 }),
    InvalidSessionQueryError,
  );

  await store.dispose();
  await adapter.dispose();
});

test("C-02 appendAgentNote and withActiveAttemptGuard enforce attemptId fence, idempotency, and conflict detection", async () => {
  const runGate = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
      chunks: ["Working... ", "Done."],
      beforeChunk: async (index) => {
        if (index === 1) {
          await runGate.promise;
        }
      },
    }),
  });
  const store = createTestSessionStore({ adapter });
  const memory = createTestMemoryStore();
  await store.migrate();
  await memory.migrate();

  const session = await store.createSession(ALICE, { title: "Agent Note Session" });
  const events: SessionEvent[] = [];
  const unsub = store.subscribe(session.id, (e) => events.push(e));

  const submitted = await store.submitPrompt(session.id, ALICE, "record decision");
  await waitForStatus(store, session.id, submitted.run.id, ["running"]);
  const runningSnap = await store.getSession(session.id);
  const activeRun = runningSnap.runs.find((r) => r.id === submitted.run.id)!;

  // Concurrent retries with same (runId, requestId) produce ONE attributed agent_note and NO extra run
  const [n1, n2] = await Promise.all([
    store.appendAgentNote({
      sessionId: session.id,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      content: "Recorded decision with ghp_note_secret_111111",
      requestId: "note-req-1",
    }),
    store.appendAgentNote({
      sessionId: session.id,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      content: "Recorded decision with ghp_note_secret_111111",
      requestId: "note-req-1",
    }),
  ]);
  assert.equal(n1.turn.id, n2.turn.id);
  assert.equal(n1.turn.kind, "agent_note");
  assert.equal(n1.turn.authorId, ALICE.githubId);
  assert.equal(n1.turn.authorLogin, ALICE.login);
  assert.equal(n1.turn.runId, activeRun.id);
  assert.doesNotMatch(n1.turn.content, /ghp_note_secret_111111/);
  assert.match(n1.turn.content, /\[REDACTED\]/);
  assert.equal([n1, n2].filter((n) => !n.deduplicated).length, 1);

  // Changed raw secret with same (runId, requestId) conflicts even though redacted text is identical!
  await assert.rejects(
    () =>
      store.appendAgentNote({
        sessionId: session.id,
        runId: activeRun.id,
        attemptId: activeRun.attemptId,
        content: "Recorded decision with ghp_note_secret_222222",
        requestId: "note-req-1",
      }),
    DuplicateRequestConflictError,
  );

  // Active-attempt guard succeeds for memory.write while run is active
  const memOk = await store.withActiveAttemptGuard(
    session.id,
    activeRun.id,
    activeRun.attemptId,
    () =>
      memory.write(
        {
          title: "Guarded Decision",
          content: "Saved during active attempt",
          authorId: ALICE.githubId,
          authorLogin: ALICE.login,
          sourceSessionId: session.id,
          sourceRunId: activeRun.id,
          requestId: "mem-guard-1",
        },
        {
          beforeCommit: () => store.assertActiveAttempt(session.id, activeRun.id, activeRun.attemptId),
        },
      ),
  );
  assert.equal(memOk.deduplicated, false);

  // Stop the run -> invalidates attemptId!
  await store.stopRun(session.id, activeRun.id, ALICE);
  runGate.resolve();

  // Stale appendAgentNote MUST throw StaleAttemptError and leave no note/event/run
  const noteEventsBefore = events.filter((e) => e.type === "agent.note").length;
  await assert.rejects(
    () =>
      store.appendAgentNote({
        sessionId: session.id,
        runId: activeRun.id,
        attemptId: activeRun.attemptId,
        content: "Stale note must fail",
        requestId: "note-req-stale",
      }),
    StaleAttemptError,
  );
  assert.equal(events.filter((e) => e.type === "agent.note").length, noteEventsBefore);

  // Stale guarded memory.write MUST throw StaleAttemptError and commit no entry!
  await assert.rejects(
    () =>
      store.withActiveAttemptGuard(session.id, activeRun.id, activeRun.attemptId, () =>
        memory.write({
          title: "Stale Memory",
          content: "Must not commit",
          authorId: ALICE.githubId,
          authorLogin: ALICE.login,
          sourceSessionId: session.id,
          sourceRunId: activeRun.id,
          requestId: "mem-guard-stale",
        }),
      ),
    StaleAttemptError,
  );
  assert.equal((await memory.query()).length, 1);

  const finalSnap = await store.getSession(session.id);
  assert.equal(finalSnap.runs.length, 1, "agent notes must never create extra runs");
  assert.equal(
    finalSnap.turns.filter((t) => t.kind === "agent_note").length,
    1,
    "exactly one agent_note turn should exist",
  );

  unsub();
  await memory.dispose();
  await store.dispose();
  await adapter.dispose();
});
