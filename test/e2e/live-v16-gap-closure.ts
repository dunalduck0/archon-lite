// Committed v1.6 live gap-closure proof script executed on homeserver-dev
// against the real HTTPS server (https://192.168.1.55:4343), real c3-postgres,
// real Copilot SDK, and real GitHub (dunalduck0/archon-lite-arena).
//
// Closes:
//   - Row 61: Non-waiting PR display poller refreshes #17 & #18 to closed on boot
//   - Row 2:  Real sessions via IdentityStore.createBrowserSession (no raw SQL INSERT / manual HMAC)
//   - Row 44: Real HTTP 503 Service Unavailable from running server when runtime isolation breaks
//   - Row 48: S4 via real HTTP POST /api/credentials/revoke (copilotToken) — Alice fails, Bob finishes
//   - Row 50: S6 via SIGKILL + docker restart c3-postgres + real restarted server + stale-attempt rejection
//   - Row 28: S9 via real Copilot agent PR + preload hook dropping 1st PUT /merge response after GitHub merges

import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_URL = `https://${process.env.HOST ?? "192.168.1.55"}:${process.env.PORT ?? "4343"}`;
const ALICE_ID = "51274745";
const BOB_ID = "371530974";
const ALICE_REPO = "dunalduck0/archon-lite-arena";
const S9_LOG_PATH = path.join("/tmp", `v16-s9-merge-drop-${Date.now()}.jsonl`);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/login`, { redirect: "manual" });
      if (res.status === 200 || res.status === 302) {
        return;
      }
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for server at ${BASE_URL}`);
}

function startServer(extraEnv?: Record<string, string>, preloadScript?: string): ChildProcess {
  const args = preloadScript ? ["--import", preloadScript, "src/index.ts"] : ["src/index.ts"];
  const child = spawn(process.execPath, args, {
    env: { ...process.env, ...extraEnv },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    const line = chunk.toString("utf8").trim();
    if (line) process.stderr.write(`[server stdout] ${line}\n`);
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    const line = chunk.toString("utf8").trim();
    if (line) process.stderr.write(`[server stderr] ${line}\n`);
  });
  return child;
}

async function stopServer(child: ChildProcess | null, signal: NodeJS.Signals = "SIGTERM"): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  child.kill(signal);
  await Promise.race([exited, sleep(8_000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await Promise.race([exited, sleep(3_000)]);
  }
}

async function httpJson(
  urlPath: string,
  opts: {
    method?: string;
    cookie: string;
    csrfToken?: string;
    body?: unknown;
  },
): Promise<{ status: number; location: string | null; body: Record<string, unknown>; text: string }> {
  const headers: Record<string, string> = {
    cookie: opts.cookie,
    accept: "application/json",
  };
  if (opts.csrfToken) headers["x-csrf-token"] = opts.csrfToken;
  let bodyStr: string | undefined;
  if (opts.body !== undefined) {
    headers["content-type"] = "application/json";
    bodyStr = JSON.stringify(opts.body);
  }
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method: opts.method ?? "GET",
    headers,
    body: bodyStr,
    redirect: "manual",
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { raw: text.slice(0, 400) };
  }
  return { status: res.status, location: res.headers.get("location"), body, text };
}

async function createSessionHttp(
  cookie: string,
  csrfToken: string,
  title: string,
  repository: string,
): Promise<string> {
  const res = await httpJson("/sessions", {
    method: "POST",
    cookie,
    csrfToken,
    body: { title, repository },
  });
  if (res.status === 303 && res.location) {
    const match = /^\/sessions\/([^/?#]+)/.exec(res.location);
    if (match?.[1]) return match[1];
  }
  if ((res.status === 200 || res.status === 201) && typeof (res.body.session as { id?: string } | undefined)?.id === "string") {
    return (res.body.session as { id: string }).id;
  }
  throw new Error(`Unexpected POST /sessions response: ${res.status} location=${res.location} body=${res.text.slice(0, 200)}`);
}

function psqlQuery(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "c3-postgres", "psql", "-U", "archon", "-d", "archon_live", "-t", "-A", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

async function waitForRunTerminal(sessionId: string, runId: string, cookie: string, timeoutMs = 180_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = psqlQuery(
      `SELECT json_build_object('id', id, 'status', status, 'attemptId', attempt_id, 'errorMessage', error_message, 'waitingReason', waiting_reason)::text FROM sessions_runs WHERE session_id = '${sessionId}' AND id = '${runId}';`,
    );
    if (row) {
      const parsed = JSON.parse(row) as Record<string, unknown>;
      const status = String(parsed.status ?? "");
      if (status === "finished" || status === "failed" || status === "blocked" || status === "stopped") {
        return parsed;
      }
    }
    await sleep(2_000);
  }
  throw new Error(`Timed out waiting for run ${runId} in session ${sessionId} (cookie len ${cookie.length})`);
}

async function main(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  assert.ok(databaseUrl, "DATABASE_URL is required");
  const worktreesDir = process.env.ARCHON_WORKTREES_DIR;
  assert.ok(worktreesDir, "ARCHON_WORKTREES_DIR is required");

  // 1. Acquire real browser sessions via product IdentityStore (no raw SQL INSERT, no manual HMAC)
  const identityConfig = resolveIdentityConfigFromEnv(process.env);
  const identity = createIdentityStore(identityConfig);
  await identity.migrate();

  const aliceCreated = await identity.createBrowserSession({
    githubId: ALICE_ID,
    login: "dunalduck0",
    avatarUrl: "https://avatars.githubusercontent.com/u/51274745?v=4",
  });
  const bobCreated = await identity.createBrowserSession({
    githubId: BOB_ID,
    login: "dunalduck2",
    avatarUrl: "https://avatars.githubusercontent.com/u/371530974?v=4",
  });
  const aliceCookie = `archon_session=${aliceCreated.cookieValue}`;
  const bobCookie = `archon_session=${bobCreated.cookieValue}`;
  const aliceCsrf = aliceCreated.session.csrfToken;
  const bobCsrf = bobCreated.session.csrfToken;

  const evidence: Record<string, unknown> = {
    executedAt: new Date().toISOString(),
    serverUrl: BASE_URL,
    sessionAcquisition: "IdentityStore.createBrowserSession (reusing live device-flow grants without issuing new GitHub tokens)",
  };

  let server: ChildProcess | null = null;
  let identityDisposed = false;
  try {
    // =========================================================================
    // PHASE 1: Row 61 — Live PR refresh for non-waiting/blocked/stopped runs
    // =========================================================================
    const prDropdownSessionId = "ecf1fc0f-f630-426b-bd6d-60c051e40777";
    const beforePrRows = psqlQuery(
      `SELECT json_agg(json_build_object('prNumber', pr_number, 'status', status, 'updatedAt', updated_at) ORDER BY pr_number)::text FROM sessions_pull_requests WHERE session_id = '${prDropdownSessionId}';`,
    );

    server = startServer();
    await waitForServer();

    // Give recover()'s immediate non-waiting PR pollers up to 20s to refresh #17 and #18 from GitHub
    let afterPrRows = "";
    const row61Deadline = Date.now() + 20_000;
    while (Date.now() < row61Deadline) {
      afterPrRows = psqlQuery(
        `SELECT json_agg(json_build_object('prNumber', pr_number, 'status', status, 'updatedAt', updated_at) ORDER BY pr_number)::text FROM sessions_pull_requests WHERE session_id = '${prDropdownSessionId}';`,
      );
      const parsed = JSON.parse(afterPrRows || "[]") as Array<{ prNumber: number; status: string }>;
      const pr17 = parsed.find((p) => p.prNumber === 17);
      const pr18 = parsed.find((p) => p.prNumber === 18);
      if (pr17?.status === "closed" && pr18?.status === "closed") {
        break;
      }
      await sleep(1_000);
    }

    const sessionHtmlRes = await fetch(`${BASE_URL}/sessions/${prDropdownSessionId}`, {
      headers: { cookie: aliceCookie },
    });
    const sessionHtml = await sessionHtmlRes.text();

    evidence.row61LivePrRefresh = {
      sessionId: prDropdownSessionId,
      beforeServerRestart: JSON.parse(beforePrRows || "[]"),
      afterServerRestart: JSON.parse(afterPrRows || "[]"),
      httpStatus: sessionHtmlRes.status,
      htmlContainsClosedBadge: sessionHtml.includes("closed"),
      htmlContainsStaleOpenFor17Or18:
        /#17[\s\S]{0,300}>open</.test(sessionHtml) || /#18[\s\S]{0,300}>open</.test(sessionHtml),
    };
    const parsedAfter = JSON.parse(afterPrRows || "[]") as Array<{ prNumber: number; status: string }>;
    assert.equal(parsedAfter.find((p) => p.prNumber === 17)?.status, "closed", "PR #17 must refresh live to closed");
    assert.equal(parsedAfter.find((p) => p.prNumber === 18)?.status, "closed", "PR #18 must refresh live to closed");

    // =========================================================================
    // PHASE 2: Row 44 — Real HTTP 503 Service Unavailable from running server
    // =========================================================================
    // Create a session while healthy so we can also test POST /sessions/:id/prompts returning 503
    const isoSessionId = await createSessionHttp(
      aliceCookie,
      aliceCsrf,
      "v1.6 Isolation HTTP 503 Probe",
      ALICE_REPO,
    );

    const backupWorktreesDir = `${worktreesDir}.v16iso`;
    renameSync(worktreesDir, backupWorktreesDir);
    let admin503: { status: number; body: Record<string, unknown> };
    let createSess503: { status: number; body: Record<string, unknown> };
    let submitPrompt503: { status: number; body: Record<string, unknown> };
    try {
      admin503 = await httpJson("/api/admin/members", {
        method: "POST",
        cookie: aliceCookie,
        csrfToken: aliceCsrf,
        body: { action: "setCap", cap: 3 },
      });
      createSess503 = await httpJson("/sessions", {
        method: "POST",
        cookie: aliceCookie,
        csrfToken: aliceCsrf,
        body: { title: "Should fail 503", repository: ALICE_REPO },
      });
      submitPrompt503 = await httpJson(`/sessions/${isoSessionId}/prompts`, {
        method: "POST",
        cookie: aliceCookie,
        csrfToken: aliceCsrf,
        body: { prompt: "Should fail 503", requestId: `v16-iso-503-${Date.now()}` },
      });
    } finally {
      renameSync(backupWorktreesDir, worktreesDir);
    }

    assert.equal(admin503.status, 503, "POST /api/admin/members must return HTTP 503 when isolation fails");
    assert.equal(createSess503.status, 503, "POST /sessions must return HTTP 503 when isolation fails");
    assert.equal(submitPrompt503.status, 503, "POST /sessions/:id/prompts must return HTTP 503 when isolation fails");

    evidence.row44IsolationHttp503 = {
      postAdminMembers: { status: admin503.status, error: admin503.body.error },
      postSessions: { status: createSess503.status, error: createSess503.body.error },
      postPrompts: { status: submitPrompt503.status, error: submitPrompt503.body.error },
    };

    // Restart server cleanly after restoring worktreesDir so suspension clears on fresh startup
    await stopServer(server);
    server = startServer();
    await waitForServer();

    // =========================================================================
    // PHASE 3: Row 48 (S4) — Product-level POST /api/credentials/revoke (copilotToken)
    // =========================================================================
    const savedAliceCopilotToken = await identity.getCredential(ALICE_ID, "copilotToken");
    assert.ok(savedAliceCopilotToken, "Alice must have an existing stored copilotToken");

    const s4SessionId = await createSessionHttp(
      aliceCookie,
      aliceCsrf,
      "v1.6 S4 Product Revoke Proof",
      ALICE_REPO,
    );

    try {
      // Revoke Alice's copilotToken through the real HTTP endpoint
      const revokeRes = await httpJson("/api/credentials/revoke", {
        method: "POST",
        cookie: aliceCookie,
        csrfToken: aliceCsrf,
        body: { kind: "copilotToken" },
      });
      assert.equal(revokeRes.status, 200);

      // Alice submits a prompt -> must fail cleanly with sanitized Copilot auth error
      const aliceS4Prompt = await httpJson(`/sessions/${s4SessionId}/prompts`, {
        method: "POST",
        cookie: aliceCookie,
        csrfToken: aliceCsrf,
        body: { prompt: "Reply with OK.", requestId: `v16-s4-alice-${Date.now()}` },
      });
      assert.ok(aliceS4Prompt.status === 201 || aliceS4Prompt.status === 202);
      const aliceS4RunId = String((aliceS4Prompt.body.run as { id: string }).id);
      const aliceS4Final = await waitForRunTerminal(s4SessionId, aliceS4RunId, aliceCookie, 60_000);
      assert.equal(aliceS4Final.status, "failed");

      // Bob creates a session and submits a prompt -> must finish cleanly on Bob's isolated Copilot client
      const bobS4SessionId = await createSessionHttp(
        bobCookie,
        bobCsrf,
        "v1.6 S4 Bob Concurrent Proof",
        "dunalduck2/archon-lite-arena-bob",
      );
      const bobS4Prompt = await httpJson(`/sessions/${bobS4SessionId}/prompts`, {
        method: "POST",
        cookie: bobCookie,
        csrfToken: bobCsrf,
        body: { prompt: "Reply with exactly: BOB_S4_OK", requestId: `v16-s4-bob-${Date.now()}` },
      });
      assert.ok(bobS4Prompt.status === 201 || bobS4Prompt.status === 202);
      const bobS4RunId = String((bobS4Prompt.body.run as { id: string }).id);
      const bobS4Final = await waitForRunTerminal(bobS4SessionId, bobS4RunId, bobCookie, 90_000);
      assert.equal(bobS4Final.status, "finished");

      evidence.row48S4ProductRevoke = {
        revokeEndpoint: "POST /api/credentials/revoke",
        revokeHttpStatus: revokeRes.status,
        credentialsAfterRevoke: revokeRes.body.credentials,
        aliceRunId: aliceS4RunId,
        aliceStatus: aliceS4Final.status,
        aliceError: aliceS4Final.errorMessage,
        bobSessionId: bobS4SessionId,
        bobRunId: bobS4RunId,
        bobStatus: bobS4Final.status,
      };
    } finally {
      // Restore Alice's existing stored copilotToken without requesting a new GitHub OAuth grant
      await identity.setCredential(ALICE_ID, "copilotToken", savedAliceCopilotToken);
    }

    // =========================================================================
    // PHASE 4: Row 50 (S6) — Real SIGKILL + docker restart c3-postgres + stale-attempt fence
    // =========================================================================
    const s6SessionId = await createSessionHttp(
      aliceCookie,
      aliceCsrf,
      "v1.6 S6 Real Restart & Stale Fence",
      ALICE_REPO,
    );

    const aliceS6Prompt = await httpJson(`/sessions/${s6SessionId}/prompts`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {
        prompt: "Write a 3-sentence explanation of PostgreSQL ACID transactions and end with S6_ALICE_DONE.",
        requestId: `v16-s6-alice-${Date.now()}`,
      },
    });
    assert.ok(aliceS6Prompt.status === 201 || aliceS6Prompt.status === 202);
    const aliceS6RunId = String((aliceS6Prompt.body.run as { id: string }).id);

    // Wait until Alice's run is actively 'running' with attemptId A1
    let attemptBeforeCrash = "";
    const runningDeadline = Date.now() + 20_000;
    while (Date.now() < runningDeadline) {
      const row = psqlQuery(
        `SELECT status || '|' || COALESCE(attempt_id::text, '') FROM sessions_runs WHERE id = '${aliceS6RunId}';`,
      );
      const [st, att] = row.split("|");
      if (st === "running" && att) {
        attemptBeforeCrash = att;
        break;
      }
      await sleep(250);
    }
    assert.ok(attemptBeforeCrash, "Alice's S6 run must enter running state with attemptId before crash");

    // Bob claims turn and queues a second run behind Alice while Alice is still running
    const bobClaimRes = await httpJson(`/sessions/${s6SessionId}/turn/claim`, {
      method: "POST",
      cookie: bobCookie,
      csrfToken: bobCsrf,
      body: {},
    });
    assert.equal(bobClaimRes.status, 200);
    const bobS6Prompt = await httpJson(`/sessions/${s6SessionId}/prompts`, {
      method: "POST",
      cookie: bobCookie,
      csrfToken: bobCsrf,
      body: {
        prompt: "Reply with exactly: S6_BOB_QUEUED_DONE",
        requestId: `v16-s6-bob-${Date.now()}`,
      },
    });
    assert.ok(bobS6Prompt.status === 201 || bobS6Prompt.status === 202);
    const bobS6RunId = String((bobS6Prompt.body.run as { id: string }).id);

    // Simulate abrupt host/service crash: SIGKILL server + restart c3-postgres
    // Dispose script's own identity pool first so pg.Pool doesn't emit an unhandled idle error on restart
    if (!identityDisposed) {
      identityDisposed = true;
      await identity.dispose();
    }
    await stopServer(server, "SIGKILL");
    execFileSync("docker", ["restart", "c3-postgres"], { stdio: "inherit" });
    // Wait for Postgres to accept connections again
    for (let i = 0; i < 30; i += 1) {
      try {
        psqlQuery("SELECT 1;");
        break;
      } catch {
        await sleep(500);
      }
    }

    // Restart the real server -> recover() must requeue Alice with a fresh attemptId A2 != A1
    server = startServer();
    await waitForServer();

    const aliceS6Final = await waitForRunTerminal(s6SessionId, aliceS6RunId, aliceCookie, 120_000);
    const bobS6Final = await waitForRunTerminal(s6SessionId, bobS6RunId, bobCookie, 120_000);
    assert.equal(aliceS6Final.status, "finished");
    assert.equal(bobS6Final.status, "finished");
    assert.notEqual(aliceS6Final.attemptId, attemptBeforeCrash, "attemptId must rotate on restart recovery");

    // Verify against the REAL restarted server via HTTP (no second in-process SessionStore):
    // 1) Alice's recovered run produced exactly 1 assistant turn (no duplicate output from pre-crash attempt A1)
    // 2) Sending late HTTP POST /stop and POST /answer against the recovered run on the real restarted server
    //    is rejected (409 Conflict) without mutating committed DB state
    const aliceAssistantTurns = Number(
      psqlQuery(
        `SELECT COUNT(*) FROM sessions_turns WHERE session_id = '${s6SessionId}' AND run_id = '${aliceS6RunId}' AND role = 'assistant';`,
      ),
    );
    assert.equal(aliceAssistantTurns, 1, "Recovered run must commit exactly 1 assistant turn");

    const lateStopRes = await httpJson(`/sessions/${s6SessionId}/runs/${aliceS6RunId}/stop`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {},
    });
    assert.equal(lateStopRes.status, 409, "Late HTTP stop on restarted server must be rejected with 409");

    const lateAnswerRes = await httpJson(`/sessions/${s6SessionId}/runs/${aliceS6RunId}/answer`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: { answer: "late stale answer" },
    });
    assert.equal(lateAnswerRes.status, 409, "Late HTTP answer on restarted server must be rejected with 409");

    evidence.row50S6RealRestartAndStaleFence = {
      sessionId: s6SessionId,
      aliceRunId: aliceS6RunId,
      bobRunId: bobS6RunId,
      attemptBeforeCrash: Number(attemptBeforeCrash),
      attemptAfterRestart: aliceS6Final.attemptId,
      aliceFinalStatus: aliceS6Final.status,
      bobFinalStatus: bobS6Final.status,
      aliceAssistantTurnCount: aliceAssistantTurns,
      realServerLateStopHttpStatus: lateStopRes.status,
      realServerLateStopError: lateStopRes.body.error,
      realServerLateAnswerHttpStatus: lateAnswerRes.status,
      realServerLateAnswerError: lateAnswerRes.body.error,
    };

    // =========================================================================
    // PHASE 5: Row 28 (S9) — Real Copilot agent run + dropped PUT /merge response
    // =========================================================================
    await stopServer(server);
    if (existsSync(S9_LOG_PATH)) rmSync(S9_LOG_PATH, { force: true });

    server = startServer(
      {
        ARCHON_S9_DROP_MERGE_REPO: ALICE_REPO,
        ARCHON_S9_DROP_MERGE_LOG: S9_LOG_PATH,
      },
      "./test/e2e/v16-drop-first-merge-response.mjs",
    );
    await waitForServer();

    const s9Tag = `v16-s9-${Date.now()}`;
    const s9Branch = `c3/${s9Tag}`;
    const s9SessionId = await createSessionHttp(
      aliceCookie,
      aliceCsrf,
      `v1.6 S9 Lost-Merge-Response (${s9Tag})`,
      ALICE_REPO,
    );

    const s9PromptRes = await httpJson(`/sessions/${s9SessionId}/prompts`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {
        prompt: [
          `In the workspace, use workspace_writeFile to create a small text file named "${s9Tag}.txt" with the content "v1.6 S9 lost-response merge reconciliation test ${s9Tag}\\n".`,
          `Do NOT modify any existing test or source files so npm test stays green.`,
          `Then call github_pushBranch with branch "${s9Branch}" and commitMessage "test: add ${s9Tag} for S9 lost-response reconciliation".`,
          `Then call github_openPullRequest with branch "${s9Branch}", title "test(${s9Tag}): S9 lost-response merge reconciliation", and body "Automated v1.6 S9 lost-response merge reconciliation proof."`,
          `Stop after opening the pull request and wait for CI and review approval.`,
        ].join(" "),
        requestId: `req-${s9Tag}`,
      },
    });
    assert.ok(s9PromptRes.status === 201 || s9PromptRes.status === 202);
    const s9RunId = String((s9PromptRes.body.run as { id: string }).id);

    // Wait for the real agent to open the PR on GitHub and enter waiting state
    let s9PrNumber = 0;
    const prOpenDeadline = Date.now() + 180_000;
    while (Date.now() < prOpenDeadline) {
      const prNumStr = psqlQuery(
        `SELECT pr_number FROM sessions_pull_requests WHERE session_id = '${s9SessionId}' AND pr_number IS NOT NULL ORDER BY created_at DESC LIMIT 1;`,
      );
      if (prNumStr && Number(prNumStr) > 0) {
        s9PrNumber = Number(prNumStr);
        break;
      }
      await sleep(2_000);
    }
    assert.ok(s9PrNumber > 0, "Real Copilot agent must open a PR on dunalduck0/archon-lite-arena");

    // Wait for GitHub CI 'test' check to pass, then trigger real operator bot APPROVE review
    const ciDeadline = Date.now() + 180_000;
    let ciPassed = false;
    while (Date.now() < ciDeadline) {
      try {
        const viewOut = execFileSync(
          "gh",
          ["pr", "view", String(s9PrNumber), "-R", ALICE_REPO, "--json", "statusCheckRollup"],
          { encoding: "utf8" },
        );
        const parsed = JSON.parse(viewOut) as {
          statusCheckRollup?: Array<{ name?: string; status?: string; conclusion?: string }>;
        };
        const checks = parsed.statusCheckRollup ?? [];
        if (checks.length > 0 && checks.every((c) => c.conclusion === "SUCCESS")) {
          ciPassed = true;
          break;
        }
      } catch {
        // checks not registered yet
      }
      await sleep(4_000);
    }
    assert.ok(ciPassed, `PR #${s9PrNumber} CI test check must pass`);

    // Trigger real operator reviewer workflow to APPROVE the PR
    execFileSync(
      "gh",
      [
        "workflow",
        "run",
        "review",
        "-R",
        ALICE_REPO,
        "-f",
        `pr=${s9PrNumber}`,
        "-f",
        "event=APPROVE",
        "-f",
        `body=Approved for v1.6 S9 lost-response merge reconciliation (${s9Tag})`,
      ],
      { stdio: "inherit" },
    );

    // Wait for the real server's poller to resume the real agent, call github_mergePullRequest,
    // hit our dropped-response preload hook, reconcile via GET /pulls/:n, and finish cleanly!
    const s9RunFinal = await waitForRunTerminal(s9SessionId, s9RunId, aliceCookie, 240_000);
    const s9PrRow = psqlQuery(
      `SELECT json_build_object('prNumber', pr_number, 'status', status, 'headSha', head_sha, 'url', url)::text FROM sessions_pull_requests WHERE session_id = '${s9SessionId}' AND pr_number = ${s9PrNumber};`,
    );
    const s9GhState = execFileSync(
      "gh",
      ["pr", "view", String(s9PrNumber), "-R", ALICE_REPO, "--json", "number,state,mergedAt,mergeCommit,url"],
      { encoding: "utf8" },
    ).trim();

    const dropHookLog = existsSync(S9_LOG_PATH)
      ? readFileSync(S9_LOG_PATH, "utf8")
          .trim()
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as Record<string, unknown>)
      : [];

    assert.equal(dropHookLog.length, 1, "Exact 1 PUT /merge call must occur (no duplicate merge retry)");
    assert.equal(dropHookLog[0]?.droppedAfterSuccess, true, "First PUT /merge response must be dropped after GitHub 200");
    assert.equal(s9RunFinal.status, "finished", "Real agent run must reconcile lost merge response and finish");
    const parsedS9Pr = JSON.parse(s9PrRow || "{}") as { status?: string };
    assert.equal(parsedS9Pr.status, "merged", "PostgreSQL PR record must reconcile to merged");

    evidence.row28S9RealAgentLostMergeResponse = {
      sessionId: s9SessionId,
      runId: s9RunId,
      prNumber: s9PrNumber,
      branch: s9Branch,
      runFinalStatus: s9RunFinal.status,
      dbPrRecord: parsedS9Pr,
      githubPrState: JSON.parse(s9GhState),
      preloadDropHookEvents: dropHookLog,
    };

    console.log("=== V1.6 LIVE GAP-CLOSURE EVIDENCE ===");
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await stopServer(server);
    if (!identityDisposed) {
      identityDisposed = true;
      await identity.dispose();
    }
  }
}

main().catch((err) => {
  console.error("V1.6 LIVE PROOF FAILED:", err);
  process.exit(1);
});
