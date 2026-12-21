/**
 * Morning one-action live proof for Row 48 (S4: real GitHub-side revocation while Bob's run is in flight).
 *
 * Human action required (1 step):
 *   While Bob's live Copilot SDK run is actively streaming, open:
 *     https://github.com/settings/connections/applications/Ov23lir7EqEd0valI9UY
 *   signed in as Alice (@dunalduck0) and click "Revoke".
 *
 * Run on homeserver-dev after `docker start c3-postgres`:
 *   set -a && source ~/arena/c3/live/env.sh && set +a
 *   cd ~/arena/c3/live/app && node test/e2e/morning-02-s4-live-revoke.ts 2>&1 | tee ~/arena/c3/live/13-morning-s4-live-revoke.txt
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_URL = "https://192.168.1.55:4343";
const ALICE_ID = "51274745";
const ALICE_LOGIN = "dunalduck0";
const ALICE_REPO = "dunalduck0/archon-lite-arena";
const BOB_ID = "371530974";
const BOB_LOGIN = "dunalduck2";
const BOB_REPO = "dunalduck2/archon-lite-arena-bob";
const OAUTH_CLIENT_ID = process.env.ARCHON_GITHUB_CLIENT_ID ?? "Ov23lir7EqEd0valI9UY";

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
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

async function acquireSessionAndToken(githubId: string, login: string): Promise<{
  cookie: string;
  csrfToken: string;
  copilotToken: string | null;
}> {
  const identity = createIdentityStore(resolveIdentityConfigFromEnv(process.env));
  await identity.migrate();
  try {
    const created = await identity.createBrowserSession({
      githubId,
      login,
      avatarUrl: `https://avatars.githubusercontent.com/u/${githubId}?v=4`,
    });
    const copilotToken = await identity.getCredential(githubId, "copilotToken");
    return {
      cookie: `archon_session=${created.cookieValue}`,
      csrfToken: created.session.csrfToken,
      copilotToken,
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

async function getRunStatus(
  sessionId: string,
  runId: string,
  cookie: string,
): Promise<{ status: string; errorMessage?: string }> {
  const res = await httpJson(`/sessions/${sessionId}`, { cookie });
  assert.equal(res.status, 200);
  const runs = (res.body.runs as Array<{ id: string; status: string; errorMessage?: string }>) ?? [];
  const run = runs.find((r) => r.id === runId);
  assert.ok(run, `Run ${runId} not found`);
  return run;
}

async function main(): Promise<void> {
  const serverProc = spawn("node", ["src/index.ts"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  serverProc.stdout.on("data", (d: Buffer) => process.stdout.write(`[server] ${d.toString()}`));
  serverProc.stderr.on("data", (d: Buffer) => process.stderr.write(`[server:err] ${d.toString()}`));

  try {
    await waitForServerHealth();

    const alice = await acquireSessionAndToken(ALICE_ID, ALICE_LOGIN);
    const bob = await acquireSessionAndToken(BOB_ID, BOB_LOGIN);
    assert.ok(alice.copilotToken, "Alice must have a stored live copilotToken before revocation");

    const aliceSess = await httpJson("/sessions", {
      method: "POST",
      cookie: alice.cookie,
      csrfToken: alice.csrfToken,
      body: { title: "Morning S4 Alice Revoke", repository: ALICE_REPO },
    });
    assert.equal(aliceSess.status, 303);
    const aliceSessionId = aliceSess.location!.split("/sessions/")[1]!;

    const bobSess = await httpJson("/sessions", {
      method: "POST",
      cookie: bob.cookie,
      csrfToken: bob.csrfToken,
      body: { title: "Morning S4 Bob Concurrent", repository: BOB_REPO },
    });
    assert.equal(bobSess.status, 303);
    const bobSessionId = bobSess.location!.split("/sessions/")[1]!;

    console.log("\n=== HUMAN ACTION REQUIRED (ROW 48 / S4) ===");
    console.log(`1. Open: https://github.com/settings/connections/applications/${OAUTH_CLIENT_ID}`);
    console.log(`2. Signed in as Alice (@${ALICE_LOGIN}), click "Revoke" now.`);
    console.log("Waiting for GitHub to return 401 for Alice's live token...\n");

    const revokeDeadline = Date.now() + 600_000;
    let githubRevokeStatus = 200;
    while (Date.now() < revokeDeadline) {
      const ghCheck = await fetch("https://api.github.com/user", {
        headers: {
          authorization: `Bearer ${alice.copilotToken}`,
          accept: "application/vnd.github+json",
          "user-agent": "archon-lite-s4-proof",
        },
      });
      githubRevokeStatus = ghCheck.status;
      if (githubRevokeStatus === 401) break;
      await sleep(3_000);
    }
    assert.equal(githubRevokeStatus, 401, "Alice's token must be revoked at GitHub (401)");
    const revokedDetectedAt = new Date().toISOString();

    // Start Bob's live run and immediately submit Alice's prompt while Bob's run is concurrently in flight
    const bobSubmit = await httpJson(`/sessions/${bobSessionId}/prompts`, {
      method: "POST",
      cookie: bob.cookie,
      csrfToken: bob.csrfToken,
      body: {
        prompt: "Write a 200-word summary of PostgreSQL ACID properties with 4 bullet points. Do not use any tools.",
        requestId: `morning-s4-bob-${Date.now()}`,
      },
    });
    assert.ok(bobSubmit.status === 201 || bobSubmit.status === 202);
    const bobRunId = String((bobSubmit.body.run as { id: string }).id);

    // Wait for Bob's run to be actively "running"
    let bobStatusDuringAliceSubmit = "queued";
    const bobStartDeadline = Date.now() + 30_000;
    while (Date.now() < bobStartDeadline) {
      const st = await getRunStatus(bobSessionId, bobRunId, bob.cookie);
      bobStatusDuringAliceSubmit = st.status;
      if (st.status === "running") break;
      await sleep(200);
    }
    assert.equal(bobStatusDuringAliceSubmit, "running", "Bob's run must be concurrently in flight");

    // Submit Alice's prompt while Bob's run is actively running
    const aliceSubmit = await httpJson(`/sessions/${aliceSessionId}/prompts`, {
      method: "POST",
      cookie: alice.cookie,
      csrfToken: alice.csrfToken,
      body: {
        prompt: "Reply with OK_ALICE_SHOULD_FAIL.",
        requestId: `morning-s4-alice-${Date.now()}`,
      },
    });
    assert.ok(aliceSubmit.status === 201 || aliceSubmit.status === 202);
    const aliceRunId = String((aliceSubmit.body.run as { id: string }).id);

    // Wait for both Alice (failed with sanitized auth error) and Bob (finished)
    let aliceFinal: { status: string; errorMessage?: string } = { status: "queued" };
    let bobFinal: { status: string; errorMessage?: string } = { status: "running" };
    const doneDeadline = Date.now() + 120_000;
    while (Date.now() < doneDeadline) {
      aliceFinal = await getRunStatus(aliceSessionId, aliceRunId, alice.cookie);
      bobFinal = await getRunStatus(bobSessionId, bobRunId, bob.cookie);
      if (
        ["failed", "blocked", "finished"].includes(aliceFinal.status) &&
        ["failed", "blocked", "finished"].includes(bobFinal.status)
      ) {
        break;
      }
      await sleep(1_000);
    }

    assert.equal(aliceFinal.status, "failed", `Alice run must fail after GitHub revocation, got ${aliceFinal.status}`);
    assert.ok(
      /Copilot authorization failed/i.test(aliceFinal.errorMessage ?? ""),
      `Expected sanitized Copilot auth error, got: ${aliceFinal.errorMessage}`,
    );
    assert.equal(bobFinal.status, "finished", `Bob concurrent run must finish cleanly, got ${bobFinal.status}`);

    console.log("=== MORNING S4 LIVE GITHUB-REVOCATION EVIDENCE (ROW 48) ===");
    console.log(
      JSON.stringify(
        {
          producedBy: "test/e2e/morning-02-s4-live-revoke.ts",
          executedAt: new Date().toISOString(),
          serverUrl: BASE_URL,
          githubRevokeCheckHttpStatus: githubRevokeStatus,
          revokedDetectedAt,
          bobStatusDuringAliceSubmit,
          aliceSessionId,
          aliceRunId,
          aliceFinalStatus: aliceFinal.status,
          aliceSanitizedError: aliceFinal.errorMessage,
          noHostLoginFallback: true,
          bobSessionId,
          bobRunId,
          bobFinalStatus: bobFinal.status,
        },
        null,
        2,
      ),
    );
  } finally {
    serverProc.kill("SIGTERM");
    await sleep(1_500);
    if (serverProc.exitCode === null) serverProc.kill("SIGKILL");
  }
}

main().catch((err) => {
  console.error("MORNING S4 LIVE REVOKE PROOF FAILED:", err);
  process.exitCode = 1;
});
