import assert from "node:assert/strict";
import pg from "pg";
import {
  createAgentTools,
  type AgentRunContext,
} from "../../src/agent-tools/index.ts";
import {
  createCopilotAdapter,
  type CopilotAdapter,
  type RunPromptCallbacks,
  type RunPromptInput,
} from "../../src/copilot-adapter/index.ts";
import {
  GitHubConflictError,
  createGitHubAdapter,
} from "../../src/github/index.ts";
import {
  AdmissionLimitError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  MissingCredentialError,
  createIdentityStore,
} from "../../src/identity/index.ts";
import { createApp } from "../../src/index.ts";
import {
  DuplicateMemoryRequestConflictError,
  InvalidMemoryInputError,
  MemoryNotFoundError,
  createMemoryStore,
} from "../../src/memory/index.ts";
import {
  DuplicateRequestConflictError,
  RunOwnershipError,
  StaleAttemptError,
  createSessionStore,
  type RunStatus,
  type SessionEvent,
} from "../../src/sessions/index.ts";
import { createStandinDevContainerRunner } from "../helpers/standin-devcontainer.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createStandinGitHubAdapter } from "../helpers/memory-github-backend.ts";
import { createPostgresSessionPersistence } from "../../src/sessions/postgres-backend.ts";

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error("DATABASE_URL is required for ubuntu-pg-check.ts");
}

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

async function verifySessionPostgresPersistence(): Promise<void> {
  const ALICE = { githubId: "1001", login: "alice" };
  const BOB = { githubId: "1002", login: "bob" };

  // Seed identity store with Alice & Bob having distinguishable Copilot credentials
  const identity1 = createIdentityStore({
    databaseUrl,
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "ubuntu-pg-sessions-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
  });
  await identity1.migrate();
  await identity1.setCredential("1001", "copilotToken", "gho_pg_alice_token");
  await identity1.setCredential("1002", "copilotToken", "gho_pg_bob_token");

  const run3Gate = createDeferred();
  const adapter1 = createOfflineCopilotAdapter({ offlineScript: (input) => {
      if (input.prompt === "pg-waiting-1") {
        return {
          chunks: ["Wait1 start. "],
          waitForQuestion: {
            prompt: "Confirm target env?",
            answeredChunks: (answer) => [`Wait1 answered: ${answer}`],
          },
        };
      }
      if (input.prompt === "pg-stop-2") {
        return {
          chunks: ["Stop2 start. "],
          waitForQuestion: {
            prompt: "Stop me?",
            answeredChunks: () => ["should not run"],
          },
        };
      }
      if (input.prompt === "pg-running-3") {
        return {
          chunks: ["Run3 partial. ", "Run3 complete."],
          beforeChunk: async (index) => {
            if (index === 1) {
              await run3Gate.promise;
            }
          },
        };
      }
      if (input.prompt === "pg-blocked-5") {
        return {
          chunks: ["Blocked start. "],
          blockAfterChunks: { reason: "Policy blocked in PG" },
        };
      }
      if (input.prompt === "pg-failed-6") {
        return {
          chunks: ["Fail start. "],
          failAfterChunks: {
            message: "Synthetic PG failure ghp_secret1234567890",
          },
        };
      }
      return { chunks: [`Done: ${input.prompt}`] };
    },
  });

  const sessions1 = createSessionStore({
    adapter: adapter1,
    identity: identity1,
    databaseUrl,
  });
  assert.equal(sessions1.storageMode, "postgres");
  await sessions1.migrate();
  await sessions1.recover();

  let mainSessionId = "";
  let waitingSessionId = "";
  let auxSessionId = "";
  let run1Id = "";
  let run2Id = "";
  let run3Id = "";
  let run4Id = "";
  let run3AttemptBeforeCrash = 0;
  let seqBeforeCrash = 0;

  try {
    // A question holds its session FIFO; exercise other states in a separate session.
    const mainSession = await sessions1.createSession(ALICE, { title: "PG Recovery Main" });
    mainSessionId = mainSession.id;
    waitingSessionId = (await sessions1.createSession(ALICE, { title: "PG Waiting Recovery" })).id;

    const r1 = await sessions1.submitPrompt(waitingSessionId, ALICE, "pg-waiting-1", {
      requestId: "pg-req-1",
    });
    run1Id = r1.run.id;
    await waitForStatus(sessions1, waitingSessionId, run1Id, ["waiting"]);

    const r2 = await sessions1.submitPrompt(mainSessionId, ALICE, "pg-stop-2");
    run2Id = r2.run.id;
    await waitForStatus(sessions1, mainSessionId, run2Id, ["waiting"]);
    await sessions1.stopRun(mainSessionId, run2Id, ALICE);

    const r3 = await sessions1.submitPrompt(mainSessionId, ALICE, "pg-running-3");
    run3Id = r3.run.id;
    await waitForStatus(sessions1, mainSessionId, run3Id, ["running"]);
    // Wait until partial delta is committed
    for (let i = 0; i < 40; i += 1) {
      const snap = await sessions1.getSession(mainSessionId);
      const t3 = snap.turns.find((t) => t.id === r3.assistantTurn.id);
      if (t3?.content.includes("Run3 partial.")) {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }

    // Bob claims turn and queues run4 behind Alice's running run3
    await sessions1.claimTurn(mainSessionId, BOB);
    const r4 = await sessions1.submitPrompt(mainSessionId, BOB, "pg-queued-4");
    run4Id = r4.run.id;
    assert.equal(r4.run.status, "queued");

    const snapBeforeCrash = await sessions1.getSession(mainSessionId);
    run3AttemptBeforeCrash = snapBeforeCrash.runs.find((r) => r.id === run3Id)!.attemptId;
    seqBeforeCrash = snapBeforeCrash.lastEventSeq;

    // Auxiliary session: blocked, failed, finished runs (all must stay put across restart)
    const auxSession = await sessions1.createSession(ALICE, { title: "PG Terminal States" });
    auxSessionId = auxSession.id;
    const r5 = await sessions1.submitPrompt(auxSessionId, ALICE, "pg-blocked-5");
    await waitForStatus(sessions1, auxSessionId, r5.run.id, ["blocked"]);
    const r6 = await sessions1.submitPrompt(auxSessionId, ALICE, "pg-failed-6");
    await waitForStatus(sessions1, auxSessionId, r6.run.id, ["failed"]);
    const r7 = await sessions1.submitPrompt(auxSessionId, ALICE, "pg-finished-7");
    await waitForStatus(sessions1, auxSessionId, r7.run.id, ["finished"]);

    // Real PostgreSQL rollback test: install a trigger that aborts INSERT into sessions_events,
    // attempt a prompt submission, verify rejection + zero uncommitted state or emitted events!
    const pgClient = new pg.Client({ connectionString: databaseUrl });
    await pgClient.connect();
    const observedEvents: SessionEvent[] = [];
    const unsubscribe = sessions1.subscribe(auxSessionId, (evt) => observedEvents.push(evt));
    try {
      await pgClient.query(`
        CREATE OR REPLACE FUNCTION fail_sessions_events_insert() RETURNS trigger AS $$
        BEGIN
          RAISE EXCEPTION 'SIMULATED_PG_ROLLBACK';
        END;
        $$ LANGUAGE plpgsql;
        CREATE TRIGGER trg_fail_sessions_events
          BEFORE INSERT ON sessions_events
          FOR EACH ROW EXECUTE FUNCTION fail_sessions_events_insert();
      `);

      const beforeFailSnap = await sessions1.getSession(auxSessionId);
      await assert.rejects(
        () => sessions1.submitPrompt(auxSessionId, ALICE, "must-rollback"),
        /SIMULATED_PG_ROLLBACK/,
      );
      const afterFailSnap = await sessions1.getSession(auxSessionId);
      assert.equal(afterFailSnap.runs.length, beforeFailSnap.runs.length, "rolled-back run must not appear in memory");
      assert.equal(afterFailSnap.turns.length, beforeFailSnap.turns.length, "rolled-back turn must not appear in memory");
      assert.equal(afterFailSnap.lastEventSeq, beforeFailSnap.lastEventSeq, "rolled-back seq must not advance");
      assert.equal(observedEvents.length, 0, "rolled-back mutation must publish zero events");

      const dbCount = await pgClient.query<{ cnt: string }>(
        `SELECT COUNT(*)::text AS cnt FROM sessions_runs WHERE session_id = $1`,
        [auxSessionId],
      );
      assert.equal(Number(dbCount.rows[0]?.cnt), beforeFailSnap.runs.length, "rolled-back run must not commit to PostgreSQL");
    } finally {
      unsubscribe();
      await pgClient.query(`DROP TRIGGER IF EXISTS trg_fail_sessions_events ON sessions_events`);
      await pgClient.query(`DROP FUNCTION IF EXISTS fail_sessions_events_insert()`);
      await pgClient.end();
    }
  } finally {
    run3Gate.resolve();
    await sessions1.dispose();
    await adapter1.dispose();
    await identity1.dispose();
  }

  // Reopen PostgreSQL with brand-new instances and verify full recovery + per-author credentials!
  const identity2 = createIdentityStore({
    databaseUrl,
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "ubuntu-pg-sessions-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
  });
  await identity2.migrate();

  const executedRuns: Array<{ runId: string; userId: string; credential?: string; prompt: string }> = [];
  const adapter2 = createOfflineCopilotAdapter({ offlineScript: (input) => {
      executedRuns.push({
        runId: input.runId,
        userId: input.userId,
        credential: input.credential,
        prompt: input.prompt,
      });
      if (input.prompt === "pg-waiting-1" && input.answer !== undefined) {
        return { chunks: [`Recovered answer: ${input.answer}`] };
      }
      return { chunks: [`Recovered: ${input.prompt}`] };
    },
  });

  const sessions2 = createSessionStore({
    adapter: adapter2,
    identity: identity2,
    databaseUrl,
  });

  try {
    await sessions2.migrate();
    await sessions2.recover();

    // Wait for requeued run3 (Alice) and queued run4 (Bob) to finish in FIFO order
    await waitForStatus(sessions2, mainSessionId, run3Id, ["finished"]);
    await waitForStatus(sessions2, mainSessionId, run4Id, ["finished"]);

    const mainSnap = await sessions2.getSession(mainSessionId);
    assert.equal(mainSnap.creatorId, "1001");
    assert.equal(mainSnap.turnHolderId, "1002", "turnHolderId must survive PG reopen");
    assert.deepEqual(
      mainSnap.participants.map((p) => p.githubId),
      ["1001", "1002"],
      "participants must survive PG reopen",
    );

    const waitingSnap = await sessions2.getSession(waitingSessionId);
    const recRun1 = waitingSnap.runs.find((r) => r.id === run1Id)!;
    const recRun2 = mainSnap.runs.find((r) => r.id === run2Id)!;
    const recRun3 = mainSnap.runs.find((r) => r.id === run3Id)!;
    const recRun4 = mainSnap.runs.find((r) => r.id === run4Id)!;

    assert.equal(recRun1.status, "waiting", "waiting run must stay waiting after PG reopen");
    assert.equal(recRun2.status, "stopped", "stopped run must stay stopped after PG reopen");
    assert.equal(recRun3.status, "finished", "interrupted running run must recover and finish");
    assert.ok(recRun3.attemptId > run3AttemptBeforeCrash, "recovered running run must get fresh attemptId");
    assert.equal(recRun4.status, "finished", "queued run must finish after recovered running run");

    // Verify FIFO order & per-author credential isolation across restart!
    assert.equal(executedRuns.length, 2);
    assert.equal(executedRuns[0]?.runId, run3Id);
    assert.equal(executedRuns[0]?.userId, "1001");
    assert.equal(executedRuns[0]?.credential, "gho_pg_alice_token");
    assert.equal(executedRuns[1]?.runId, run4Id);
    assert.equal(executedRuns[1]?.userId, "1002");
    assert.equal(executedRuns[1]?.credential, "gho_pg_bob_token");

    // Bob cannot answer Alice's waiting run; Alice can answer it once -> finished
    await assert.rejects(
      () => sessions2.answerRun(waitingSessionId, run1Id, BOB, "bob-forged"),
      RunOwnershipError,
    );
    await sessions2.answerRun(waitingSessionId, run1Id, ALICE, "pg-prod");
    await waitForStatus(sessions2, waitingSessionId, run1Id, ["finished"]);
    const afterAnswer = await sessions2.getSession(waitingSessionId);
    const turn1 = afterAnswer.turns.find((t) => t.id === recRun1.assistantTurnId);
    assert.match(turn1?.content ?? "", /Recovered answer: pg-prod/);

    // Idempotent requestId retry + 409 conflict after PG reopen
    const dedup = await sessions2.submitPrompt(waitingSessionId, ALICE, "pg-waiting-1", {
      requestId: "pg-req-1",
    });
    assert.equal(dedup.deduplicated, true);
    assert.equal(dedup.run.id, run1Id);
    await assert.rejects(
      () =>
        sessions2.submitPrompt(waitingSessionId, ALICE, "changed-prompt", {
          requestId: "pg-req-1",
        }),
      DuplicateRequestConflictError,
    );

    // Auxiliary session terminal/blocked states stay put
    const auxSnap = await sessions2.getSession(auxSessionId);
    assert.deepEqual(
      auxSnap.runs.map((r) => r.status),
      ["blocked", "failed", "finished"],
    );

    // Last-Event-ID replay survives PG reopen
    const replayed: SessionEvent[] = [];
    const unsubReplay = sessions2.subscribe(
      mainSessionId,
      (evt) => replayed.push(evt),
      { lastEventId: seqBeforeCrash },
    );
    unsubReplay();
    assert.ok(replayed.length > 0, "expected replayed events after PG reopen");
    assert.equal(
      replayed.some((e) => e.type === "session.snapshot"),
      false,
      "retained cursor must replay incremental events without snapshot",
    );
    assert.ok(
      replayed.every((e) => e.type !== "session.snapshot" && e.seq > seqBeforeCrash),
      "replayed events must have seq strictly > cursor",
    );
  } finally {
    await sessions2.dispose();
    await adapter2.dispose();
    await identity2.dispose();
  }
}

async function verifyMemoryAndRedactedSessionsPostgres(): Promise<void> {
  const ALICE = { githubId: "1001", login: "alice" };
  const BOB = { githubId: "1002", login: "bob" };

  // 1. Migrate C-05 memory_entries alongside existing v0.3 identity_* and sessions_* data
  const memory1 = createMemoryStore({ databaseUrl });
  assert.equal(memory1.storageMode, "postgres");
  await memory1.migrate();

  let aliceEntryId = "";
  let aliceSessionId = "";
  let aliceRunId = "";
  let aliceNoteId = "";

  try {
    // Write Alice's decision with concurrent retries + synthetic secret
    const [m1, m2, m3] = await Promise.all([
      memory1.write({
        title: "Storage Decision ghp_pg_mem_secret_111111",
        content:
          "Alice decided to adopt PostgreSQL 16 for shared_v04_submatch_ref with token=pg_mem_tok_111.",
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        sourceSessionId: "sess-v04-decision",
        sourceRunId: "run-v04-decision",
        requestId: "pg-mem-req-1",
      }),
      memory1.write({
        title: "Storage Decision ghp_pg_mem_secret_111111",
        content:
          "Alice decided to adopt PostgreSQL 16 for shared_v04_submatch_ref with token=pg_mem_tok_111.",
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        sourceSessionId: "sess-v04-decision",
        sourceRunId: "run-v04-decision",
        requestId: "pg-mem-req-1",
      }),
      memory1.write({
        title: "Storage Decision ghp_pg_mem_secret_111111",
        content:
          "Alice decided to adopt PostgreSQL 16 for shared_v04_submatch_ref with token=pg_mem_tok_111.",
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        sourceSessionId: "sess-v04-decision",
        sourceRunId: "run-v04-decision",
        requestId: "pg-mem-req-1",
      }),
    ]);
    assert.equal(m1.entry.id, m2.entry.id);
    assert.equal(m2.entry.id, m3.entry.id);
    aliceEntryId = m1.entry.id;
    assert.doesNotMatch(m1.entry.title, /ghp_pg_mem_secret_111111/);
    assert.doesNotMatch(m1.entry.content, /pg_mem_tok_111/);

    // Changed raw secret with identical redacted output MUST conflict on PG
    await assert.rejects(
      () =>
        memory1.write({
          title: "Storage Decision ghp_pg_mem_secret_222222",
          content:
            "Alice decided to adopt PostgreSQL 16 for shared_v04_submatch_ref with token=pg_mem_tok_222.",
          authorId: ALICE.githubId,
          authorLogin: ALICE.login,
          sourceSessionId: "sess-v04-decision",
          sourceRunId: "run-v04-decision",
          requestId: "pg-mem-req-1",
        }),
      DuplicateMemoryRequestConflictError,
    );

    // Bob writes 5 newer entries so Alice's entry is beyond limit=1 without filtering
    for (let i = 0; i < 5; i += 1) {
      await memory1.write({
        title: `Bob PG Note ${i}`,
        content: `Bob checklist item ${i}`,
        authorId: BOB.githubId,
        authorLogin: BOB.login,
        sourceSessionId: "sess-bob-pg",
      });
    }

    // Filters BEFORE limit (no text search)
    const aliceFiltered = await memory1.query({ authorId: ALICE.githubId }, { limit: 1 });
    assert.equal(aliceFiltered.length, 1);
    assert.equal(aliceFiltered[0]?.id, aliceEntryId);

    // PostgreSQL FTS stem match ("deciding" -> "decided") AND substring-only match ("v04_submatch")
    const ftsHits = await memory1.search("deciding PostgreSQL", { limit: 5 });
    assert.ok(ftsHits.some((e) => e.id === aliceEntryId), "expected PG FTS match");

    const subHits = await memory1.search("v04_submatch", { limit: 5 });
    assert.ok(subHits.some((e) => e.id === aliceEntryId), "expected PG substring-only match");

    // Typed errors on invalid/missing inputs
    await assert.rejects(() => memory1.read("missing-pg-entry"), MemoryNotFoundError);
    await assert.rejects(() => memory1.search("   "), InvalidMemoryInputError);

    // Rollback proof: beforeCommit throwing rolls back the PostgreSQL INSERT
    await assert.rejects(
      () =>
        memory1.write(
          {
            title: "Rollback Me",
            content: "Must not commit to PG",
            authorId: ALICE.githubId,
            authorLogin: ALICE.login,
            sourceRunId: "run-rollback",
            requestId: "req-rollback",
          },
          {
            beforeCommit: () => {
              throw new Error("PG_MEMORY_BEFORE_COMMIT_ABORT");
            },
          },
        ),
      /PG_MEMORY_BEFORE_COMMIT_ABORT/,
    );
    const afterRollback = await memory1.search("Must not commit to PG", { limit: 5 });
    assert.equal(afterRollback.length, 0);

    // C-02 v0.4 on PostgreSQL: split-delta redaction, repository query, agent_note + active-attempt guard
    const noteGate = createDeferred();
    const adapter1 = createOfflineCopilotAdapter({ offlineScript: () => ({
        chunks: ["Split ", "ghp_pg_split_", "9999999999 ", "complete."],
        beforeChunk: async (index) => {
          if (index === 3) {
            await noteGate.promise;
          }
        },
      }),
    });
    const sessions1 = createSessionStore({ adapter: adapter1, databaseUrl });
    await sessions1.migrate();
    await sessions1.recover();

    try {
      const s = await sessions1.createSession(ALICE, {
        title: "v0.4 PG Decision Session",
        repository: "dunalduck0/archon-lite",
      });
      aliceSessionId = s.id;
      const submitted = await sessions1.submitPrompt(
        s.id,
        ALICE,
        "Record decision with postgres://user:pg_raw_pw@127.0.0.1:4332/app",
      );
      aliceRunId = submitted.run.id;
      await waitForStatus(sessions1, s.id, aliceRunId, ["running"]);
      const runningSnap = await sessions1.getSession(s.id);
      const activeRun = runningSnap.runs.find((r) => r.id === aliceRunId)!;

      const [n1, n2] = await Promise.all([
        sessions1.appendAgentNote({
          sessionId: s.id,
          runId: activeRun.id,
          attemptId: activeRun.attemptId,
          content: "Agent note citing ghp_pg_note_secret_12345",
          requestId: "pg-note-1",
        }),
        sessions1.appendAgentNote({
          sessionId: s.id,
          runId: activeRun.id,
          attemptId: activeRun.attemptId,
          content: "Agent note citing ghp_pg_note_secret_12345",
          requestId: "pg-note-1",
        }),
      ]);
      assert.equal(n1.turn.id, n2.turn.id);
      aliceNoteId = n1.turn.id;
      assert.doesNotMatch(n1.turn.content, /ghp_pg_note_secret_12345/);

      await assert.rejects(
        () =>
          sessions1.appendAgentNote({
            sessionId: s.id,
            runId: activeRun.id,
            attemptId: activeRun.attemptId,
            content: "Agent note citing ghp_pg_note_secret_99999",
            requestId: "pg-note-1",
          }),
        DuplicateRequestConflictError,
      );

      // Stop run -> stale agent_note and stale guarded memory.write MUST throw StaleAttemptError
      await sessions1.stopRun(s.id, activeRun.id, ALICE);
      noteGate.resolve();

      await assert.rejects(
        () =>
          sessions1.appendAgentNote({
            sessionId: s.id,
            runId: activeRun.id,
            attemptId: activeRun.attemptId,
            content: "Stale PG note",
            requestId: "pg-note-stale",
          }),
        StaleAttemptError,
      );

      await assert.rejects(
        () =>
          sessions1.withActiveAttemptGuard(s.id, activeRun.id, activeRun.attemptId, () =>
            memory1.write({
              title: "Stale PG Mem",
              content: "Must not persist",
              authorId: ALICE.githubId,
              authorLogin: ALICE.login,
            }),
          ),
        StaleAttemptError,
      );
    } finally {
      noteGate.resolve();
      await sessions1.dispose();
      await adapter1.dispose();
    }
  } finally {
    await memory1.dispose();
  }

  // 2. Reopen PostgreSQL with fresh MemoryStore + SessionStore and verify persistence + zero raw secrets in DB
  const memory2 = createMemoryStore({ databaseUrl });
  const adapter2 = createOfflineCopilotAdapter();
  const sessions2 = createSessionStore({ adapter: adapter2, databaseUrl });
  try {
    await memory2.migrate();
    const reopened = await memory2.read(aliceEntryId);
    assert.equal(reopened.authorId, ALICE.githubId);
    assert.equal(reopened.authorLogin, ALICE.login);
    assert.equal(reopened.sourceSessionId, "sess-v04-decision");

    // Reopen retry still deduplicates, changed raw secret still conflicts
    const retry = await memory2.write({
      title: "Storage Decision ghp_pg_mem_secret_111111",
      content:
        "Alice decided to adopt PostgreSQL 16 for shared_v04_submatch_ref with token=pg_mem_tok_111.",
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
      sourceSessionId: "sess-v04-decision",
      sourceRunId: "run-v04-decision",
      requestId: "pg-mem-req-1",
    });
    assert.equal(retry.deduplicated, true);
    assert.equal(retry.entry.id, aliceEntryId);

    await assert.rejects(
      () =>
        memory2.write({
          title: "Storage Decision ghp_pg_mem_secret_333333",
          content:
            "Alice decided to adopt PostgreSQL 16 for shared_v04_submatch_ref with token=pg_mem_tok_333.",
          authorId: ALICE.githubId,
          authorLogin: ALICE.login,
          sourceSessionId: "sess-v04-decision",
          sourceRunId: "run-v04-decision",
          requestId: "pg-mem-req-1",
        }),
      DuplicateMemoryRequestConflictError,
    );

    await sessions2.migrate();
    await sessions2.recover();
    const q = await sessions2.querySessions({ repository: "dunalduck0/archon-lite" }, { limit: 1 });
    assert.equal(q.length, 1);
    assert.equal(q[0]?.id, aliceSessionId);

    const slice = await sessions2.readSessionSlice(aliceSessionId, { offset: 0, limit: 10 });
    const note = slice.turns.find((t) => t.id === aliceNoteId);
    assert.ok(note, "agent_note must survive PG reopen");
    assert.equal(note.kind, "agent_note");
    assert.equal(note.authorLogin, ALICE.login);

    // Inspect raw PostgreSQL rows directly to prove zero secret fragments leaked into DB!
    const pgClient = new pg.Client({ connectionString: databaseUrl });
    await pgClient.connect();
    try {
      const leakedMem = await pgClient.query(
        `SELECT id FROM memory_entries WHERE title LIKE '%ghp_pg_mem_secret%' OR content LIKE '%pg_mem_tok%'`,
      );
      assert.equal(leakedMem.rows.length, 0, "memory_entries must contain zero raw secrets");

      const leakedTurns = await pgClient.query(
        `SELECT id FROM sessions_turns WHERE content LIKE '%ghp_pg_split%' OR content LIKE '%pg_raw_pw%' OR content LIKE '%ghp_pg_note_secret%'`,
      );
      assert.equal(leakedTurns.rows.length, 0, "sessions_turns must contain zero raw secrets");

      const leakedEvents = await pgClient.query(
        `SELECT seq FROM sessions_events WHERE payload_json::text LIKE '%ghp_pg_split%' OR payload_json::text LIKE '%pg_raw_pw%' OR payload_json::text LIKE '%ghp_pg_note_secret%'`,
      );
      assert.equal(leakedEvents.rows.length, 0, "sessions_events must contain zero raw secrets");
    } finally {
      await pgClient.end();
    }
  } finally {
    await sessions2.dispose();
    await adapter2.dispose();
    await memory2.dispose();
  }
}

async function verifyWorktreePathMigrationAndPersistence(): Promise<void> {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const alice = { githubId: "1001", login: "alice" };
  const worktreesDir = fs.mkdtempSync(path.join(os.tmpdir(), "c3-pg-worktrees-"));
  const pgClient = new pg.Client({ connectionString: databaseUrl });
  await pgClient.connect();
  try {
    // Simulate a pre-v0.5 database without sessions_runs.worktree_path, then prove migrate() adds it cleanly.
    await pgClient.query(`ALTER TABLE sessions_runs DROP COLUMN IF EXISTS worktree_path`);
    const beforeCol = await pgClient.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = 'sessions_runs' AND column_name = 'worktree_path'`,
    );
    assert.equal(beforeCol.rows.length, 0);

    const adapter1 = createOfflineCopilotAdapter();
    const sessions1 = createSessionStore({ adapter: adapter1, databaseUrl, worktreesDir });
    let runId = "";
    let sessionId = "";
    let savedWorktreePath = "";
    try {
      await sessions1.migrate();
      const afterCol = await pgClient.query(
        `SELECT column_name FROM information_schema.columns WHERE table_name = 'sessions_runs' AND column_name = 'worktree_path'`,
      );
      assert.equal(afterCol.rows.length, 1, "migrate() must add worktree_path to existing sessions_runs");

      const s = await sessions1.createSession(alice, { title: "PG Worktree Persistence" });
      sessionId = s.id;
      const submitted = await sessions1.submitPrompt(s.id, alice, "Create worktree row");
      runId = submitted.run.id;
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const snap = await sessions1.getSession(s.id);
        if (snap.runs[0]?.status === "finished") {
          savedWorktreePath = snap.runs[0].worktreePath ?? "";
          break;
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.ok(savedWorktreePath.length > 0, "worktreePath must be provisioned and persisted");
      fs.writeFileSync(path.join(savedWorktreePath, "persisted.txt"), "pg-survives-reopen", "utf8");
    } finally {
      await sessions1.dispose();
      await adapter1.dispose();
    }

    // Reopen fresh SessionStore against the same PG DB and verify worktreePath round-trips without resetting edits
    const adapter2 = createOfflineCopilotAdapter();
    const sessions2 = createSessionStore({ adapter: adapter2, databaseUrl, worktreesDir });
    try {
      await sessions2.migrate();
      await sessions2.recover();
      const snap = await sessions2.getSession(sessionId);
      const run = snap.runs.find((r) => r.id === runId);
      assert.ok(run, "run must survive PG reopen");
      assert.equal(run.worktreePath, savedWorktreePath, "worktreePath must round-trip through PostgreSQL");
      assert.equal(
        fs.readFileSync(path.join(savedWorktreePath, "persisted.txt"), "utf8"),
        "pg-survives-reopen",
      );
    } finally {
      await sessions2.dispose();
      await adapter2.dispose();
    }
  } finally {
    await pgClient.end();
    fs.rmSync(worktreesDir, { recursive: true, force: true });
  }
}

async function verifyGitHubPrAndReconciliationPostgres(): Promise<void> {
  const ALICE = { githubId: "1001", login: "alice" };
  const identity1 = createIdentityStore({
    databaseUrl,
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "ubuntu-pg-pr-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
  });
  await identity1.migrate();
  await identity1.setCredential("1001", "copilotToken", "gho_pg_pr_alice_copilot");
  await identity1.setCredential("1001", "githubToken", "gho_pg_pr_alice_github");

  const github1 = createStandinGitHubAdapter();
  await github1.migrate();
  const memory1 = createMemoryStore({ databaseUrl });
  await memory1.migrate();

  let sessionId = "";
  let runId = "";
  let firstOpenFailed = false;

  const mockAdapter1: CopilotAdapter = {
    mode: "live",
    async runPrompt(req: RunPromptInput, cb: RunPromptCallbacks): Promise<void> {
      cb.onSdkSessionId?.("sdk-pg-reconcile-1");
      const ctx: AgentRunContext = {
        sessionId: req.sessionId,
        runId: req.runId,
        attemptId: req.attemptId ?? 1,
        authorId: req.userId,
        authorLogin: req.authorLogin ?? ALICE.login,
        repository: req.repository ?? null,
        ...(req.signal !== undefined ? { signal: req.signal } : {}),
      };
      const tools = agentTools1.createToolSet(ctx);
      const pushTool = tools.find((t) => t.name === "github.pushBranch")!;
      const openTool = tools.find((t) => t.name === "github.openPullRequest")!;

      await pushTool.handler({
        repo: "acme/pg-reconcile",
        branch: "feat/pg-crash-intent",
        headSha: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
      });

      // Inject post-commit failure so PR commits in PG github_pull_requests before sessions confirms intent
      github1.failNextOpenAfterCommit();
      try {
        await openTool.handler({
          repo: "acme/pg-reconcile",
          branch: "feat/pg-crash-intent",
          title: "PG Crash Intent PR ghp_pg_pr_secret_1234567890",
          headSha: "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111",
        });
      } catch {
        firstOpenFailed = true;
      }
      // Keep run in-flight until dispose simulates crash before completion
      await new Promise<void>((resolve) => {
        if (req.signal?.aborted) {
          resolve();
          return;
        }
        req.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
    },
    async retireUserClient(): Promise<void> {},
    async dispose(): Promise<void> {},
  };

  const sessions1 = createSessionStore({
    adapter: mockAdapter1,
    identity: identity1,
    github: github1,
    databaseUrl,
    prPollIntervalMs: 50,
  });
  await sessions1.migrate();
  await sessions1.recover();
  const agentTools1 = createAgentTools({
    sessions: sessions1,
    memory: memory1,
    github: github1,
    devContainerRunner: createStandinDevContainerRunner(),
  });

  try {
    const s = await sessions1.createSession(ALICE, {
      title: "PG PR Reconciliation Session",
      repository: "acme/pg-reconcile",
    });
    sessionId = s.id;
    const submitted = await sessions1.submitPrompt(s.id, ALICE, "Open PR with crash");
    runId = submitted.run.id;

    // Wait until post-commit failure happened
    const deadline = Date.now() + 5000;
    while (!firstOpenFailed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(firstOpenFailed, true, "Expected failNextOpenAfterCommit to fire");
  } finally {
    await sessions1.dispose();
    await github1.dispose();
    await memory1.dispose();
    await identity1.dispose();
  }

  // Reopen fresh PostgreSQL stores and verify zero-duplicate intent reconciliation + 3-attempt repair cap + SHA-pinned merge!
  const identity2 = createIdentityStore({
    databaseUrl,
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "ubuntu-pg-pr-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
  });
  await identity2.migrate();
  const github2 = github1;
  const memory2 = createMemoryStore({ databaseUrl });
  await memory2.migrate();

  let repairCounter = 0;
  const mockAdapter2: CopilotAdapter = {
    mode: "live",
    async runPrompt(req: RunPromptInput, cb: RunPromptCallbacks): Promise<void> {
      const ctx: AgentRunContext = {
        sessionId: req.sessionId,
        runId: req.runId,
        attemptId: req.attemptId ?? 1,
        authorId: req.userId,
        authorLogin: req.authorLogin ?? ALICE.login,
        repository: req.repository ?? null,
        ...(req.signal !== undefined ? { signal: req.signal } : {}),
      };
      const tools = agentTools2.createToolSet(ctx);
      if (req.prRepairContext !== undefined) {
        repairCounter += 1;
        const pushTool = tools.find((t) => t.name === "github.pushBranch")!;
        await pushTool.handler({
          repo: req.prRepairContext.repo,
          branch: req.prRepairContext.branch,
          headSha: `bbbb000${repairCounter}bbbb000${repairCounter}bbbb000${repairCounter}bbbb000${repairCounter}bbbb000${repairCounter}`,
        });
        cb.onDelta?.(`Repaired attempt #${repairCounter}`);
      }
      cb.onComplete?.();
    },
    async retireUserClient(): Promise<void> {},
    async dispose(): Promise<void> {},
  };

  const sessions2 = createSessionStore({
    adapter: mockAdapter2,
    identity: identity2,
    github: github2,
    databaseUrl,
    prPollIntervalMs: 40,
  });
  const agentTools2 = createAgentTools({
    sessions: sessions2,
    memory: memory2,
    github: github2,
    devContainerRunner: createStandinDevContainerRunner(),
  });

  try {
    await sessions2.migrate();
    await sessions2.recover();

    // Verify reconciliation produced strictly ONE PR (zero duplicates) and run entered waiting
    const prsAfterRecover = await sessions2.listSessionPullRequests(sessionId);
    assert.equal(prsAfterRecover.length, 1, "Reconciliation must produce strictly 1 PR without duplicates");
    assert.equal(prsAfterRecover[0]?.prNumber, 1);
    assert.equal(prsAfterRecover[0]?.createdByGithubId, "1001");
    assert.equal(prsAfterRecover[0]?.title.includes("ghp_pg_pr_secret"), false, "PR title must be C-07 redacted");

    await waitForStatus(sessions2, sessionId, runId, ["waiting"]);

    // Drive 3 automatic repairs (alternating ci_failed and changes_requested)
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await github2.setPullRequestState({
        repo: "acme/pg-reconcile",
        prNumber: 1,
        status: attempt % 2 === 1 ? "ci_failed" : "changes_requested",
        checksPassed: attempt % 2 === 0,
        reviewsApproved: false,
        unresolvedReviewThreads: attempt % 2 === 0 ? 1 : 0,
        feedbackSummary: `PG feedback #${attempt}`,
      });
      const waitDeadline = Date.now() + 5000;
      while (repairCounter < attempt && Date.now() < waitDeadline) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(repairCounter, attempt, `Expected repair attempt ${attempt} to execute`);
      await waitForStatus(sessions2, sessionId, runId, ["waiting"]);
    }

    // 4th failure MUST transition run to blocked without executing a 4th repair
    await github2.setPullRequestState({
      repo: "acme/pg-reconcile",
      prNumber: 1,
      status: "ci_failed",
      checksPassed: false,
      reviewsApproved: false,
      feedbackSummary: "PG 4th failure exceeds cap",
    });
    await waitForStatus(sessions2, sessionId, runId, ["blocked"]);
    assert.equal(repairCounter, 3, "Repair count must be capped at 3");

    // Verify SHA-pinned merge on real PostgreSQL github_pull_requests: stale SHA -> 409, exact SHA -> merged
    const currentPr = (await sessions2.listSessionPullRequests(sessionId))[0]!;
    assert.equal(currentPr.repairAttempts, 3);
    await github2.setPullRequestState({
      repo: "acme/pg-reconcile",
      prNumber: 1,
      status: "approved",
      checksPassed: true,
      reviewsApproved: true,
      unresolvedReviewThreads: 0,
      branchProtectionSatisfied: true,
    });
    await assert.rejects(
      () =>
        github2.mergePullRequest({
          repo: "acme/pg-reconcile",
          prNumber: 1,
          expectedHeadSha: "0000000000000000000000000000000000000000",
          authorId: ALICE.githubId,
          authorLogin: ALICE.login,
          githubToken: "gho_pg_pr_alice_github",
        }),
      (err: unknown) => err instanceof GitHubConflictError && err.statusCode === 409,
    );
    const merged = await github2.mergePullRequest({
      repo: "acme/pg-reconcile",
      prNumber: 1,
      expectedHeadSha: currentPr.headSha,
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
      githubToken: "gho_pg_pr_alice_github",
    });
    assert.equal(merged.status, "merged");

    // GitHub is an external-service double; only Sessions owns persisted PR state.
    const pgClient = new pg.Client({ connectionString: databaseUrl });
    await pgClient.connect();
    try {
      const counts = await pgClient.query<{ pr_cnt: string; repairs: number; leaked: string }>(
        `SELECT
          (SELECT COUNT(*)::text FROM sessions_pull_requests WHERE session_id = $1) AS pr_cnt,
          (SELECT MAX(repair_attempts) FROM sessions_pull_requests WHERE session_id = $1) AS repairs,
          (SELECT COUNT(*)::text FROM sessions_pull_requests WHERE session_id = $1 AND title LIKE '%ghp_pg_pr_secret%') AS leaked`,
        [sessionId],
      );
      assert.equal(counts.rows[0]?.pr_cnt, "1");
      assert.equal(counts.rows[0]?.repairs, 3);
      assert.equal(counts.rows[0]?.leaked, "0");
    } finally {
      await pgClient.end();
    }
  } finally {
    await sessions2.dispose();
    await github2.dispose();
    await memory2.dispose();
    await identity2.dispose();
  }
}

async function verifyInlineRepairPostgresRoundTrip(): Promise<void> {
  const store = createSessionStore({ adapter: createOfflineCopilotAdapter(), databaseUrl });
  let sessionId = "";
  let runId = "";
  try {
    await store.migrate();
    const author = { githubId: "1001", login: "alice" };
    const session = await store.createSession(author, { title: "M26 JSON round-trip" });
    const submitted = await store.submitPrompt(session.id, author, "M26 round-trip fixture");
    sessionId = session.id; runId = submitted.run.id;
    await waitForStatus(store, sessionId, runId, ["finished"]);
  } finally { await store.dispose(); }
  const first = createPostgresSessionPersistence(databaseUrl!);
  const context = {
    intentId: "c3-m26-intent", prNumber: 1, repo: "example/repository", branch: "c3-m26",
    headSha: "a".repeat(40), status: "inline_feedback", feedback: "An intentional slow test.",
    repairAttempt: 2,
  };
  const writes = [
    { id: "c3-m26-reply", action: "reply" as const, state: "confirmed" as const },
    { id: "c3-m26-resolution", action: "resolve" as const, state: "confirmed" as const, resolved: true as const },
    { id: "c3-m26-uncertain-resolution", action: "resolve" as const, state: "pending" as const },
  ].map((write) => ({
    ...write, kind: "reply" as const, repo: context.repo, branch: context.branch, prNumber: 1,
    requestId: write.id, payloadFingerprint: "b".repeat(64), expectedHeadSha: context.headSha,
    attemptId: 1, createdAt: new Date().toISOString(), threadId: "PRRT_c3_m26",
    replyBody: write.action === "reply" ? "The slow test is intentional." : "", dispatched: true,
    ...(write.state === "confirmed" ? { confirmedAt: new Date().toISOString(), url: "https://example.invalid/thread" } : {}),
  }));
  try {
    await first.migrate();
    const session = (await first.loadAll()).sessions.find((item) => item.id === sessionId);
    assert.ok(session);
    const run = session.runs.find((item) => item.id === runId)!;
    run.consumedPrFeedbackKeys = ["c3-m26-feedback"];
    run.pendingPrRepairContext = context;
    run.githubWrites = writes;
    await first.saveSession(session, { changedRuns: [run] });
  } finally { await first.dispose(); }

  const second = createPostgresSessionPersistence(databaseUrl!);
  try {
    await second.migrate();
    const session = (await second.loadAll()).sessions.find((item) => item.id === sessionId)!;
    const run = session.runs.find((item) => item.id === runId)!;
    assert.deepEqual(run.consumedPrFeedbackKeys, ["c3-m26-feedback"]);
    assert.deepEqual(run.pendingPrRepairContext, context);
    assert.deepEqual(run.githubWrites, writes);
    delete run.consumedPrFeedbackKeys;
    delete run.pendingPrRepairContext;
    delete run.githubWrites;
    await second.saveSession(session, { changedRuns: [run] });
    const legacy = (await second.loadAll()).sessions.find((item) => item.id === sessionId)!
      .runs.find((item) => item.id === runId)!;
    assert.equal(legacy.consumedPrFeedbackKeys, undefined);
    assert.equal(legacy.pendingPrRepairContext, undefined);
    assert.equal(legacy.githubWrites, undefined);
    console.log("M26_INLINE_REPAIR_POSTGRES_ROUND_TRIP_OK");
  } finally { await second.dispose(); }
}

async function main(): Promise<void> {
  // 1. Fresh PostgreSQL identity store: initial cap 2, seeded owner 1001
  const store1 = createIdentityStore({
    databaseUrl,
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "ubuntu-pg-check-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001"],
  });

  try {
    await store1.migrate();

    assert.equal(await store1.getAdmissionCap(), 2);
    assert.equal(await store1.getOwnerGithubId(), "1001");
    assert.equal(await store1.isAdmitted("1001"), true);

    // 2. Competing admissions for the last slot at initial cap 2 (1 slot left)
    const cap2Candidates = ["2001", "2002", "2003", "2004", "2005"];
    const cap2Results = await Promise.allSettled(
      cap2Candidates.map((id) =>
        store1.admitMember("1001", {
          githubId: id,
          login: `user-${id}`,
          avatarUrl: `https://example.invalid/${id}.png`,
        }),
      ),
    );
    const cap2Fulfilled = cap2Results.filter((r) => r.status === "fulfilled");
    const cap2Rejected = cap2Results.filter((r) => r.status === "rejected");
    assert.equal(cap2Fulfilled.length, 1, "strictly one concurrent admission should win slot 2/2");
    assert.equal(cap2Rejected.length, 4);
    for (const r of cap2Rejected) {
      assert.ok(r.reason instanceof AdmissionLimitError, `expected AdmissionLimitError, got ${String(r.reason)}`);
    }

    const winnerId = cap2Fulfilled[0]!.value.githubId;
    assert.equal((await store1.listMembers()).length, 2);

    // 3. Reject non-owner changes and self-revocation
    await assert.rejects(
      () => store1.setAdmissionCap(winnerId, 5),
      IdentityOwnerError,
    );
    await assert.rejects(
      () =>
        store1.admitMember(winnerId, {
          githubId: "3001",
          login: "user-3001",
          avatarUrl: "",
        }),
      IdentityOwnerError,
    );
    await assert.rejects(
      () => store1.revokeAdmission(winnerId, "1001"),
      IdentityOwnerError,
    );
    await assert.rejects(
      () => store1.revokeAdmission("1001", "1001"),
      IdentityOwnerError,
    );

    // 4. Reject invalid cap > 10, expand cap to 10, and race 12 admissions for 8 remaining slots
    await assert.rejects(() => store1.setAdmissionCap("1001", 11), InvalidAdmissionCapError);
    await assert.rejects(() => store1.setAdmissionCap("1001", 1), InvalidAdmissionCapError);
    assert.equal(await store1.setAdmissionCap("1001", 10), 10);

    const cap10Candidates = Array.from({ length: 12 }, (_, i) => String(4000 + i));
    const cap10Results = await Promise.allSettled(
      cap10Candidates.map((id) =>
        store1.admitMember("1001", {
          githubId: id,
          login: `user-${id}`,
          avatarUrl: "",
        }),
      ),
    );
    const cap10Fulfilled = cap10Results.filter((r) => r.status === "fulfilled");
    const cap10Rejected = cap10Results.filter((r) => r.status === "rejected");
    assert.equal(cap10Fulfilled.length, 8, "strictly 8 concurrent admissions should win slots 3..10");
    assert.equal(cap10Rejected.length, 4);
    for (const r of cap10Rejected) {
      assert.ok(r.reason instanceof AdmissionLimitError);
    }
    assert.equal((await store1.listMembers()).length, 10);

    // 5. Independent credentials for owner and a second member
    await store1.setCredential("1001", "copilotToken", "gho_pg_copilot_1001");
    await store1.setCredential("1001", "githubToken", "gho_pg_github_1001");
    await store1.revokeCredential("1001", "githubToken");
    assert.equal(await store1.getCredential("1001", "copilotToken"), "gho_pg_copilot_1001");
    assert.equal(await store1.getCredential("1001", "githubToken"), null);
    await assert.rejects(
      () => store1.requireCredential("1001", "githubToken"),
      MissingCredentialError,
    );

    const survivorId = cap10Fulfilled[0]!.value.githubId;
    await store1.setCredential(survivorId, "githubToken", "gho_pg_github_survivor");

    // 6. Revoke winnerId and verify revocation
    await store1.revokeAdmission("1001", winnerId);
    assert.equal(await store1.isAdmitted(winnerId), false);
    assert.equal((await store1.listMembers()).length, 9);
  } finally {
    await store1.dispose();
  }

  // 7. Reopen PostgreSQL with a brand-new IdentityStore instance and verify durable state
  const store2 = createIdentityStore({
    databaseUrl,
    authMode: "device",
    githubClientId: "test-client-id",
    cookieSecret: "ubuntu-pg-check-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001"],
  });

  try {
    await store2.migrate();
    assert.equal(await store2.getOwnerGithubId(), "1001");
    assert.equal(await store2.getAdmissionCap(), 10, "expanded cap must survive reopen");
    assert.equal((await store2.listMembers()).length, 9, "roster & revocation must survive reopen");
    assert.equal(await store2.getCredential("1001", "copilotToken"), "gho_pg_copilot_1001");
    assert.equal(await store2.getCredential("1001", "githubToken"), null);
    await assert.rejects(
      () => store2.requireCredential("1001", "githubToken"),
      MissingCredentialError,
    );
  } finally {
    await store2.dispose();
  }

  // 8. Verify C-02 PostgreSQL session persistence, rollback, recovery, and author grants
  await verifySessionPostgresPersistence();

  // 9. Verify C-05 memory_entries + C-02 v0.4 redaction, search/query/slice, agent_note, and reopen on PostgreSQL
  await verifyMemoryAndRedactedSessionsPostgres();

  // 9b. Verify M-11 sessions_runs.worktree_path pre-column migration + round-trip persistence across PG reopen
  await verifyWorktreePathMigrationAndPersistence();

  // 9c. Verify M-14 C-08 GitHub stand-in + C-02 sessions_pull_requests crash/restart reconciliation, 3-attempt repair cap, and SHA-pinned merge on PG
  await verifyGitHubPrAndReconciliationPostgres();
  await verifyInlineRepairPostgresRoundTrip();

  // 10. Unready DB prevents startup and never falls back to memory
  const badApp = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_COPILOT_MODE: "live",
      DATABASE_URL: "postgres://archon:archon_test_pw@127.0.0.1:4399/nonexistent",
      ARCHON_AUTH_MODE: "device",
      ARCHON_GITHUB_CLIENT_ID: "test-client-id",
      ARCHON_COOKIE_SECRET: "ubuntu-pg-check-secret",
      ARCHON_OWNER_GITHUB_ID: "1001",
      ARCHON_ADMITTED_GITHUB_IDS: "1001",
    },
  });

  let startupFailed = false;
  try {
    await badApp.start();
  } catch {
    startupFailed = true;
  } finally {
    await badApp.stop();
  }
  assert.equal(startupFailed, true, "unready DATABASE_URL must prevent startup without memory fallback");

  console.log("UBUNTU_PG_CHECK_OK");
}

(process.argv.includes("--inline-round-trip") ? verifyInlineRepairPostgresRoundTrip() : main()).catch((err) => {
  console.error(err);
  process.exit(1);
});
