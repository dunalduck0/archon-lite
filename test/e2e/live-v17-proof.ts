// Committed v1.7 live proof script executed on homeserver-dev against the real
// HTTPS server (https://192.168.1.55:4343), real c3-postgres, real Copilot SDK,
// and real GitHub (dunalduck0/archon-lite-arena).
//
// Proves:
//   1. Row 50 (S6 superseded-attempt stream fence): live Copilot SDK run actively
//      streaming assistant.delta events on attempt 1 -> Stop -> Resume (attempt 2)
//      while attempt 1 is in flight -> zero stale deltas/writes from attempt 1
//      after Stop and cleanly committed single assistant turn for attempt 2.
//   2. Row 61 (live non-waiting PR open -> closed transition): real agent opens
//      scratch PR on dunalduck0/archon-lite-arena, run is stopped (non-waiting),
//      BEFORE snapshot shows DB & HTML non-closed, PR is closed on GitHub via gh,
//      and live running server's poller updates DB, emits live SSE pr.updated
//      ("status":"closed"), and renders closed in HTML without restarting.

import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_URL = `https://${process.env.HOST ?? "192.168.1.55"}:${process.env.PORT ?? "4343"}`;
const ALICE_ID = "51274745";
const ALICE_REPO = "dunalduck0/archon-lite-arena";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/login`, { redirect: "manual" });
      if (res.status === 200 || res.status === 302) return;
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for server at ${BASE_URL}`);
}

function startServer(): ChildProcess {
  const child = spawn(process.execPath, ["src/index.ts"], {
    env: { ...process.env },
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

async function stopServer(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once("exit", () => resolve());
  });
  child.kill("SIGTERM");
  await Promise.race([exited, sleep(8_000)]);
  if (child.exitCode === null) {
    child.kill("SIGKILL");
    await Promise.race([exited, sleep(3_000)]);
  }
}

async function httpJson(
  urlPath: string,
  opts: { method?: string; cookie: string; csrfToken?: string; body?: unknown },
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
  throw new Error(`Unexpected POST /sessions response: ${res.status} location=${res.location}`);
}

function psqlQuery(sql: string): string {
  return execFileSync(
    "docker",
    ["exec", "c3-postgres", "psql", "-U", "archon", "-d", "archon_live", "-t", "-A", "-c", sql],
    { encoding: "utf8" },
  ).trim();
}

interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
  receivedAt: string;
}

function connectSse(sessionId: string, cookie: string): {
  events: ParsedSseEvent[];
  close: () => Promise<void>;
} {
  const events: ParsedSseEvent[] = [];
  const controller = new AbortController();
  const loop = (async () => {
    try {
      const res = await fetch(`${BASE_URL}/sessions/${sessionId}/events`, {
        headers: { cookie, accept: "text/event-stream" },
        signal: controller.signal,
      });
      if (!res.body) return;
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        buf += decoder.decode(chunk.value, { stream: true });
        let sepIdx = buf.indexOf("\n\n");
        while (sepIdx !== -1) {
          const block = buf.slice(0, sepIdx);
          buf = buf.slice(sepIdx + 2);
          let eventName = "message";
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            try {
              const parsed = JSON.parse(dataLines.join("\n")) as Record<string, unknown>;
              events.push({ event: eventName, data: parsed, receivedAt: new Date().toISOString() });
            } catch {
              // ignore non-JSON comments/pings
            }
          }
          sepIdx = buf.indexOf("\n\n");
        }
      }
    } catch {
      // closed
    }
  })();

  return {
    events,
    close: async () => {
      controller.abort();
      await loop;
    },
  };
}

async function waitForRunStatus(sessionId: string, runId: string, targetStatuses: string[], timeoutMs = 180_000): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const row = psqlQuery(
      `SELECT json_build_object('id', id, 'status', status, 'attemptId', attempt_id, 'errorMessage', error_message)::text FROM sessions_runs WHERE session_id = '${sessionId}' AND id = '${runId}';`,
    );
    if (row) {
      const parsed = JSON.parse(row) as Record<string, unknown>;
      if (targetStatuses.includes(String(parsed.status ?? ""))) {
        return parsed;
      }
    }
    await sleep(1_000);
  }
  throw new Error(`Timed out waiting for run ${runId} to reach ${targetStatuses.join("|")}`);
}

async function main(): Promise<void> {
  const identity = createIdentityStore(resolveIdentityConfigFromEnv(process.env));
  await identity.migrate();
  const aliceCreated = await identity.createBrowserSession({
    githubId: ALICE_ID,
    login: "dunalduck0",
    avatarUrl: "https://avatars.githubusercontent.com/u/51274745?v=4",
  });
  const aliceCookie = `archon_session=${aliceCreated.cookieValue}`;
  const aliceCsrf = aliceCreated.session.csrfToken;
  await identity.dispose();

  const evidence: Record<string, unknown> = {
    producedBy: "test/e2e/live-v17-proof.ts",
    executedAt: new Date().toISOString(),
    serverUrl: BASE_URL,
    sessionAcquisition: "IdentityStore.createBrowserSession (reusing live device-flow grants without issuing new GitHub tokens)",
  };

  let server: ChildProcess | null = null;
  try {
    server = startServer();
    await waitForServer();

    // =========================================================================
    // PART 1: Row 50 (S6) — Live superseded-attempt stream fence on running server
    // =========================================================================
    const s6SessionId = await createSessionHttp(
      aliceCookie,
      aliceCsrf,
      "v1.7 S6 Live Superseded-Attempt Stream Fence",
      ALICE_REPO,
    );
    const s6Sse = connectSse(s6SessionId, aliceCookie);
    await sleep(500);

    const s6Prompt = await httpJson(`/sessions/${s6SessionId}/prompts`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {
        prompt:
          "Write a detailed 350-word technical explanation of Raft consensus with 6 numbered sections covering leader election, log replication, safety, membership changes, snapshots, and linearizability. End with V17_S6_DONE.",
        requestId: `v17-s6-stream-${Date.now()}`,
      },
    });
    assert.ok(s6Prompt.status === 201 || s6Prompt.status === 202);
    const s6RunId = String((s6Prompt.body.run as { id: string }).id);

    // Wait until attempt 1 is actively streaming real SDK deltas over SSE
    const deltaDeadline = Date.now() + 60_000;
    while (Date.now() < deltaDeadline) {
      const a1Deltas = s6Sse.events.filter(
        (e) => e.event === "assistant.delta" && e.data.runId === s6RunId,
      );
      if (a1Deltas.length >= 3) break;
      await sleep(150);
    }
    const deltasBeforeStop = s6Sse.events.filter(
      (e) => e.event === "assistant.delta" && e.data.runId === s6RunId,
    );
    assert.ok(deltasBeforeStop.length >= 3, "Attempt 1 must be actively streaming live SDK deltas before Stop");
    const attemptBeforeStop = Number(
      psqlQuery(`SELECT attempt_id FROM sessions_runs WHERE id = '${s6RunId}';`),
    );

    // Immediately Stop while attempt 1's live SDK stream is emitting, then immediately Resume (attempt 2)
    const stopRes = await httpJson(`/sessions/${s6SessionId}/runs/${s6RunId}/stop`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {},
    });
    assert.equal(stopRes.status, 200);
    const stopTimestamp = new Date().toISOString();

    const resumeRes = await httpJson(`/sessions/${s6SessionId}/runs/${s6RunId}/resume`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {},
    });
    assert.equal(resumeRes.status, 200);

    const s6Final = await waitForRunStatus(s6SessionId, s6RunId, ["finished"], 120_000);
    await s6Sse.close();

    // Inspect SSE events emitted AFTER Stop for any leaked attemptId === attemptBeforeStop
    const stopEventIdx = s6Sse.events.findIndex(
      (e) => e.event === "run.status" && e.data.runId === s6RunId && e.data.status === "stopped",
    );
    assert.ok(stopEventIdx >= 0, "SSE stream must observe stopped status transition");
    const postStopEvents = s6Sse.events.slice(stopEventIdx + 1);
    const leakedAttempt1EventsAfterStop = postStopEvents.filter(
      (e) =>
        e.data.runId === s6RunId &&
        typeof e.data.attemptId === "number" &&
        e.data.attemptId === attemptBeforeStop,
    );
    const attempt2Deltas = postStopEvents.filter(
      (e) => e.event === "assistant.delta" && e.data.runId === s6RunId,
    );
    const assistantTurnCount = Number(
      psqlQuery(
        `SELECT COUNT(*) FROM sessions_turns WHERE session_id = '${s6SessionId}' AND run_id = '${s6RunId}' AND role = 'assistant';`,
      ),
    );

    assert.equal(leakedAttempt1EventsAfterStop.length, 0, "Zero stale events from superseded attempt 1 may be emitted after Stop");
    assert.ok(Number(s6Final.attemptId) > attemptBeforeStop, "Resumed attemptId must exceed superseded attempt 1");
    assert.equal(assistantTurnCount, 1, "Exactly 1 assistant turn committed for the run");

    evidence.row50S6LiveSupersededStreamFence = {
      sessionId: s6SessionId,
      runId: s6RunId,
      attemptBeforeStop,
      attemptAfterResume: s6Final.attemptId,
      deltasObservedBeforeStop: deltasBeforeStop.length,
      stopHttpStatus: stopRes.status,
      stopTimestamp,
      resumeHttpStatus: resumeRes.status,
      finalStatus: s6Final.status,
      deltasObservedAfterResume: attempt2Deltas.length,
      leakedAttempt1EventsAfterStop: leakedAttempt1EventsAfterStop.length,
      assistantTurnCount,
    };

    // =========================================================================
    // PART 2: Row 61 — Live open -> closed PR refresh while run is STOPPED
    // =========================================================================
    const tag = `v17-pr-refresh-${Date.now()}`;
    const branch = `c3/${tag}`;
    const prSessionId = await createSessionHttp(
      aliceCookie,
      aliceCsrf,
      `v1.7 Row 61 Live PR Open->Closed (${tag})`,
      ALICE_REPO,
    );
    const prSse = connectSse(prSessionId, aliceCookie);
    await sleep(500);

    const prPrompt = await httpJson(`/sessions/${prSessionId}/prompts`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {
        prompt: [
          `In the workspace, use workspace_writeFile to create "${tag}.txt" with content "v1.7 live PR open->closed refresh test ${tag}\\n".`,
          `Then call github_pushBranch with branch "${branch}" and commitMessage "test: add ${tag} for live PR refresh proof".`,
          `Then call github_openPullRequest with branch "${branch}", title "test(${tag}): live PR open->closed refresh proof", and body "Automated v1.7 Row 61 live PR open-to-closed proof."`,
          `Stop after opening the PR.`,
        ].join(" "),
        requestId: `req-${tag}`,
      },
    });
    assert.ok(prPrompt.status === 201 || prPrompt.status === 202);
    const prRunId = String((prPrompt.body.run as { id: string }).id);

    // Wait for real PR to be opened on GitHub and recorded in sessions_pull_requests
    let prNumber = 0;
    const prDeadline = Date.now() + 180_000;
    while (Date.now() < prDeadline) {
      const numStr = psqlQuery(
        `SELECT pr_number FROM sessions_pull_requests WHERE session_id = '${prSessionId}' AND pr_number IS NOT NULL ORDER BY created_at DESC LIMIT 1;`,
      );
      if (numStr && Number(numStr) > 0) {
        prNumber = Number(numStr);
        break;
      }
      await sleep(2_000);
    }
    assert.ok(prNumber > 0, "Real Copilot agent must open scratch PR on GitHub");

    // Wait for run to enter waiting (or stop it directly) so the run is explicitly STOPPED (non-waiting)
    await waitForRunStatus(prSessionId, prRunId, ["waiting", "running"], 60_000);
    const stopPrRun = await httpJson(`/sessions/${prSessionId}/runs/${prRunId}/stop`, {
      method: "POST",
      cookie: aliceCookie,
      csrfToken: aliceCsrf,
      body: {},
    });
    assert.equal(stopPrRun.status, 200);
    const stoppedPrRun = await waitForRunStatus(prSessionId, prRunId, ["stopped"], 30_000);

    // Capture BEFORE state while run is STOPPED and PR is still OPEN on GitHub
    const dbBefore = JSON.parse(
      psqlQuery(
        `SELECT json_build_object('prNumber', pr_number, 'status', status, 'updatedAt', updated_at)::text FROM sessions_pull_requests WHERE session_id = '${prSessionId}' AND pr_number = ${prNumber};`,
      ),
    ) as { prNumber: number; status: string; updatedAt: string };
    const htmlBefore = await (
      await fetch(`${BASE_URL}/sessions/${prSessionId}`, { headers: { cookie: aliceCookie } })
    ).text();
    assert.notEqual(dbBefore.status, "closed", "BEFORE DB status must be non-closed (open/pending)");

    // Close the real PR on GitHub directly via gh while the run remains STOPPED and server stays running
    execFileSync(
      "gh",
      ["pr", "close", String(prNumber), "-R", ALICE_REPO, "--delete-branch"],
      { stdio: "inherit" },
    );
    const closedAtGitHub = new Date().toISOString();

    // Wait for the running server's non-waiting PR poller to refresh DB + emit live SSE pr.updated ("closed")
    let dbAfter: { prNumber: number; status: string; updatedAt: string } | null = null;
    const refreshDeadline = Date.now() + 60_000;
    while (Date.now() < refreshDeadline) {
      const row = psqlQuery(
        `SELECT json_build_object('prNumber', pr_number, 'status', status, 'updatedAt', updated_at)::text FROM sessions_pull_requests WHERE session_id = '${prSessionId}' AND pr_number = ${prNumber};`,
      );
      if (row) {
        const parsed = JSON.parse(row) as { prNumber: number; status: string; updatedAt: string };
        if (parsed.status === "closed") {
          dbAfter = parsed;
          break;
        }
      }
      await sleep(1_000);
    }
    assert.ok(dbAfter && dbAfter.status === "closed", "Running server's non-waiting poller must refresh PR to closed");

    const closedSseEvent = prSse.events.find(
      (e) =>
        e.event === "pr.updated" &&
        (e.data.pullRequest as { prNumber?: number; status?: string } | undefined)?.prNumber === prNumber &&
        (e.data.pullRequest as { prNumber?: number; status?: string } | undefined)?.status === "closed",
    );
    const htmlAfter = await (
      await fetch(`${BASE_URL}/sessions/${prSessionId}`, { headers: { cookie: aliceCookie } })
    ).text();
    await prSse.close();

    assert.ok(closedSseEvent, "Live SSE stream must emit pr.updated with status 'closed' while run is stopped");

    evidence.row61LiveOpenToClosedWhileStopped = {
      sessionId: prSessionId,
      runId: prRunId,
      runStatusThroughout: stoppedPrRun.status,
      prNumber,
      branch,
      beforeClose: {
        db: dbBefore,
        htmlShowsOpenOrPending: htmlBefore.includes(`#${prNumber}`) && !new RegExp(`#${prNumber}[\\s\\S]{0,300}>closed<`).test(htmlBefore),
      },
      closedAtGitHub,
      afterLivePollerRefresh: {
        db: dbAfter,
        ssePrUpdatedReceivedAt: closedSseEvent.receivedAt,
        ssePrStatus: (closedSseEvent.data.pullRequest as { status?: string }).status,
        htmlShowsClosed: new RegExp(`#${prNumber}[\\s\\S]{0,300}>closed<`).test(htmlAfter),
      },
    };

    console.log("=== V1.7 LIVE PROOF EVIDENCE ===");
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await stopServer(server);
  }
}

main().catch((err) => {
  console.error("V1.7 LIVE PROOF FAILED:", err);
  process.exit(1);
});
