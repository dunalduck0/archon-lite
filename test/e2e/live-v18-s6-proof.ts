/**
 * v1.8 live proof for Row 50 (S6 stale-callback fence observability) on homeserver-dev.
 *
 * Proves against the real production server (`node src/index.ts`, PostgreSQL, real Copilot SDK):
 * - Every `assistant.delta` SSE event carries a real top-level `attemptId` (so the leak check can fail).
 * - Stopping a live Copilot SDK run mid-stream causes in-flight attempt-1 callback(s) to arrive after
 *   Stop and be actively dropped by the A-05 fence, logged verbatim in server stderr (`[A-05 fence]`).
 * - Resuming starts attempt 3 (`attemptId === 3`), zero `attemptId === 1` deltas appear after Stop,
 *   and the raw SSE stream + verbatim server log are printed for committed evidence.
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_URL = "https://192.168.1.55:4343";
const ALICE_ID = "51274745";
const ALICE_LOGIN = "dunalduck0";
const ALICE_REPO = "dunalduck0/archon-lite-arena";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function acquireCookieViaProductIdentity(
  githubId: string,
  login: string,
): Promise<{ cookie: string; csrfToken: string }> {
  const identity = createIdentityStore(resolveIdentityConfigFromEnv(process.env));
  await identity.migrate();
  try {
    const created = await identity.createBrowserSession({
      githubId,
      login,
      avatarUrl: `https://avatars.githubusercontent.com/u/${githubId}?v=4`,
    });
    return {
      cookie: `archon_session=${created.cookieValue}`,
      csrfToken: created.session.csrfToken,
    };
  } finally {
    await identity.dispose();
  }
}

async function httpJson(
  urlPath: string,
  opts: { method?: string; cookie: string; csrfToken?: string; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown>; location: string | null }> {
  const headers: Record<string, string> = {
    cookie: opts.cookie,
    accept: "application/json",
  };
  if (opts.csrfToken) headers["x-csrf-token"] = opts.csrfToken;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method: opts.method ?? "GET",
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    redirect: "manual",
  });
  const text = await res.text();
  let parsed: Record<string, unknown> = {};
  try {
    parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  } catch {
    parsed = { raw: text.slice(0, 500) };
  }
  return { status: res.status, body: parsed, location: res.headers.get("location") };
}

interface RawSseFrame {
  receivedAt: string;
  id: string | null;
  event: string;
  data: Record<string, unknown>;
}

function connectRawSse(urlPath: string, cookie: string): {
  frames: RawSseFrame[];
  close: () => Promise<void>;
} {
  const frames: RawSseFrame[] = [];
  const ac = new AbortController();
  const loop = (async () => {
    try {
      const res = await fetch(`${BASE_URL}${urlPath}`, {
        headers: { cookie, accept: "text/event-stream" },
        signal: ac.signal,
      });
      if (!res.body) return;
      const reader = res.body.getReader();
      const dec = new TextDecoder();
      let buf = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf("\n\n")) !== -1) {
          const block = buf.slice(0, idx);
          buf = buf.slice(idx + 2);
          let id: string | null = null;
          let ev = "message";
          const dataLines: string[] = [];
          for (const line of block.split(/\r?\n/)) {
            if (line.startsWith("id:")) id = line.slice(3).trim();
            else if (line.startsWith("event:")) ev = line.slice(6).trim();
            else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
          }
          if (dataLines.length > 0) {
            try {
              frames.push({
                receivedAt: new Date().toISOString(),
                id,
                event: ev,
                data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
              });
            } catch {
              // ignore non-json keepalive
            }
          }
        }
      }
    } catch {
      // closed
    }
  })();
  return {
    frames,
    close: async () => {
      ac.abort();
      await loop.catch(() => {});
    },
  };
}

async function waitForServerHealth(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${BASE_URL}/login`);
      if (res.status === 200) return;
    } catch {
      // retry
    }
    await sleep(500);
  }
  throw new Error("Timed out waiting for live server");
}

async function main(): Promise<void> {
  const serverLogs: string[] = [];
  const serverProc = spawn("node", ["src/index.ts"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc.stdout.on("data", (d: Buffer) => {
    for (const line of d.toString("utf8").split(/\r?\n/)) {
      if (line.trim()) serverLogs.push(`[stdout ${new Date().toISOString()}] ${line}`);
    }
  });
  serverProc.stderr.on("data", (d: Buffer) => {
    for (const line of d.toString("utf8").split(/\r?\n/)) {
      if (line.trim()) serverLogs.push(`[stderr ${new Date().toISOString()}] ${line}`);
    }
  });

  try {
    await waitForServerHealth();
    const { cookie, csrfToken } = await acquireCookieViaProductIdentity(ALICE_ID, ALICE_LOGIN);

    const created = await httpJson("/sessions", {
      method: "POST",
      cookie,
      csrfToken,
      body: { title: "v1.8 S6 Live Stale-Callback Fence", repository: ALICE_REPO },
    });
    assert.equal(created.status, 303);
    const sessionId = created.location!.split("/sessions/")[1]!;

    const sse = connectRawSse(`/sessions/${sessionId}/events`, cookie);
    await sleep(500);

    const submit = await httpJson(`/sessions/${sessionId}/prompts`, {
      method: "POST",
      cookie,
      csrfToken,
      body: {
        prompt:
          "Write a detailed 500-word explanation of PostgreSQL MVCC, WAL, checkpoints, and autovacuum with numbered sections. Do not use any tools.",
        requestId: `v18-s6-fence-${Date.now()}`,
      },
    });
    assert.ok(submit.status === 201 || submit.status === 202);
    const runId = String((submit.body.run as { id: string }).id);

    // Wait for >= 3 live assistant.delta events explicitly tagged attemptId === 1
    const streamDeadline = Date.now() + 90_000;
    while (Date.now() < streamDeadline) {
      const a1Deltas = sse.frames.filter(
        (f) => f.event === "assistant.delta" && f.data.runId === runId && f.data.attemptId === 1,
      );
      if (a1Deltas.length >= 3) break;
      await sleep(100);
    }
    const deltasBeforeStop = sse.frames.filter(
      (f) => f.event === "assistant.delta" && f.data.runId === runId && f.data.attemptId === 1,
    );
    assert.ok(
      deltasBeforeStop.length >= 3,
      `Expected >= 3 assistant.delta events with explicit attemptId===1 before Stop, got ${deltasBeforeStop.length}`,
    );

    // Stop while attempt 1 is actively streaming
    const stopRes = await httpJson(`/sessions/${sessionId}/runs/${runId}/stop`, {
      method: "POST",
      cookie,
      csrfToken,
      body: {},
    });
    assert.equal(stopRes.status, 200);
    const stopSentAt = new Date().toISOString();

    // Wait for stopped event + allow in-flight attempt-1 SDK callbacks to hit the A-05 fence
    await sleep(2_000);

    // Resume (starts attempt 3)
    const resumeRes = await httpJson(`/sessions/${sessionId}/runs/${runId}/resume`, {
      method: "POST",
      cookie,
      csrfToken,
      body: {},
    });
    assert.equal(resumeRes.status, 200);

    // Wait for run to finish on attempt 3
    const finishDeadline = Date.now() + 120_000;
    while (Date.now() < finishDeadline) {
      const done = sse.frames.find(
        (f) => f.event === "run.status" && f.data.runId === runId && f.data.status === "finished",
      );
      if (done) break;
      await sleep(500);
    }
    await sleep(500);
    await sse.close();

    const stoppedIdx = sse.frames.findIndex(
      (f) => f.event === "run.status" && f.data.runId === runId && f.data.status === "stopped",
    );
    assert.ok(stoppedIdx >= 0, "SSE stream must contain run.status=stopped");

    const preStopFrames = sse.frames.slice(0, stoppedIdx);
    const postStopFrames = sse.frames.slice(stoppedIdx + 1);

    const preStopAttempt1Deltas = preStopFrames.filter(
      (f) => f.event === "assistant.delta" && f.data.runId === runId && f.data.attemptId === 1,
    );
    const postStopDeltas = postStopFrames.filter(
      (f) => f.event === "assistant.delta" && f.data.runId === runId,
    );
    const postStopAttempt1Leaks = postStopDeltas.filter((f) => f.data.attemptId === 1);
    const postStopMissingAttemptId = postStopDeltas.filter(
      (f) => typeof f.data.attemptId !== "number",
    );
    const postStopAttemptIds = [...new Set(postStopDeltas.map((f) => f.data.attemptId))];

    const fencedLogLines = serverLogs.filter(
      (l) => l.includes("[A-05 fence]") && l.includes(`runId=${runId}`) && l.includes("callbackAttemptId=1"),
    );

    assert.equal(postStopMissingAttemptId.length, 0, "Every assistant.delta must carry numeric attemptId");
    assert.equal(postStopAttempt1Leaks.length, 0, "Zero attempt-1 deltas may appear after Stop");
    assert.ok(postStopDeltas.length > 0, "Resumed attempt must emit deltas");
    assert.ok(
      fencedLogLines.length > 0,
      `Server stderr must log at least one [A-05 fence] drop for callbackAttemptId=1 after Stop. Logs:\n${serverLogs.join("\n")}`,
    );

    const compactFrame = (f: RawSseFrame) => ({
      receivedAt: f.receivedAt,
      id: f.id,
      event: f.event,
      runId: f.data.runId,
      attemptId: f.data.attemptId ?? (f.data.run as { attemptId?: number } | undefined)?.attemptId ?? null,
      status: f.data.status ?? null,
      deltaPreview: typeof f.data.delta === "string" ? f.data.delta.slice(0, 40) : undefined,
    });

    const summary = {
      producedBy: "test/e2e/live-v18-s6-proof.ts",
      executedAt: new Date().toISOString(),
      serverUrl: BASE_URL,
      sessionId,
      runId,
      stopSentAt,
      preStopAttempt1DeltaCount: preStopAttempt1Deltas.length,
      postStopDeltaCount: postStopDeltas.length,
      postStopDeltaAttemptIds: postStopAttemptIds,
      postStopAttempt1LeakCount: postStopAttempt1Leaks.length,
      postStopMissingAttemptIdCount: postStopMissingAttemptId.length,
      fencedStaleCallbackLogCount: fencedLogLines.length,
      fencedStaleCallbackLogs: fencedLogLines,
      rawSseWindowAroundStop: sse.frames
        .slice(Math.max(0, stoppedIdx - 5), Math.min(sse.frames.length, stoppedIdx + 8))
        .map(compactFrame),
      rawSseFinalFrames: sse.frames.slice(-3).map(compactFrame),
    };

    console.log("=== V1.8 ROW 50 (S6) LIVE STALE-CALLBACK FENCE EVIDENCE ===");
    console.log(JSON.stringify(summary, null, 2));
    console.log("=== VERBATIM SERVER LOG ===");
    console.log(serverLogs.join("\n"));
  } finally {
    serverProc.kill("SIGTERM");
    await sleep(1_500);
    if (serverProc.exitCode === null) serverProc.kill("SIGKILL");
  }
}

main().catch((err) => {
  console.error("V1.8 S6 PROOF FAILED:", err);
  process.exitCode = 1;
});
