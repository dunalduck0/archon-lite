import assert from "node:assert/strict";
import pg from "pg";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import {
  AdmissionLimitError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  MissingCredentialError,
  createIdentityStore,
} from "../../src/identity/index.ts";
import { createApp } from "../../src/index.ts";
import {
  DuplicateRequestConflictError,
  RunOwnershipError,
  createSessionStore,
  type RunStatus,
  type SessionEvent,
} from "../../src/sessions/index.ts";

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
    authMode: "standin",
    cookieSecret: "ubuntu-pg-sessions-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
  });
  await identity1.migrate();
  await identity1.setCredential("1001", "copilotToken", "gho_pg_alice_token");
  await identity1.setCredential("1002", "copilotToken", "gho_pg_bob_token");

  const run3Gate = createDeferred();
  const adapter1 = createCopilotAdapter({
    mode: "offline",
    offlineScript: (input) => {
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
  let auxSessionId = "";
  let run1Id = "";
  let run2Id = "";
  let run3Id = "";
  let run4Id = "";
  let run3AttemptBeforeCrash = 0;
  let seqBeforeCrash = 0;

  try {
    // Main session: waiting (run1), stopped (run2), running (run3 by Alice), queued (run4 by Bob)
    const mainSession = await sessions1.createSession(ALICE, { title: "PG Recovery Main" });
    mainSessionId = mainSession.id;

    const r1 = await sessions1.submitPrompt(mainSessionId, ALICE, "pg-waiting-1", {
      requestId: "pg-req-1",
    });
    run1Id = r1.run.id;
    await waitForStatus(sessions1, mainSessionId, run1Id, ["waiting"]);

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
    authMode: "standin",
    cookieSecret: "ubuntu-pg-sessions-secret",
    ownerGithubId: "1001",
    admittedGithubIds: ["1001", "1002"],
  });
  await identity2.migrate();

  const executedRuns: Array<{ runId: string; userId: string; credential?: string; prompt: string }> = [];
  const adapter2 = createCopilotAdapter({
    mode: "offline",
    offlineScript: (input) => {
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

    const recRun1 = mainSnap.runs.find((r) => r.id === run1Id)!;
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
      () => sessions2.answerRun(mainSessionId, run1Id, BOB, "bob-forged"),
      RunOwnershipError,
    );
    await sessions2.answerRun(mainSessionId, run1Id, ALICE, "pg-prod");
    await waitForStatus(sessions2, mainSessionId, run1Id, ["finished"]);
    const afterAnswer = await sessions2.getSession(mainSessionId);
    const turn1 = afterAnswer.turns.find((t) => t.id === recRun1.assistantTurnId);
    assert.match(turn1?.content ?? "", /Recovered answer: pg-prod/);

    // Idempotent requestId retry + 409 conflict after PG reopen
    await sessions2.claimTurn(mainSessionId, ALICE);
    const dedup = await sessions2.submitPrompt(mainSessionId, ALICE, "pg-waiting-1", {
      requestId: "pg-req-1",
    });
    assert.equal(dedup.deduplicated, true);
    assert.equal(dedup.run.id, run1Id);
    await assert.rejects(
      () =>
        sessions2.submitPrompt(mainSessionId, ALICE, "changed-prompt", {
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

async function main(): Promise<void> {
  // 1. Fresh PostgreSQL identity store: initial cap 2, seeded owner 1001
  const store1 = createIdentityStore({
    databaseUrl,
    authMode: "standin",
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
    authMode: "standin",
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

  // 9. Unready DB prevents startup and never falls back to memory
  const badApp = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_COPILOT_MODE: "offline",
      DATABASE_URL: "postgres://archon:archon_test_pw@127.0.0.1:4399/nonexistent",
      ARCHON_AUTH_MODE: "standin",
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

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
