/**
 * Morning one-action live proof for Rows 13, 45, and 56 (3rd unadmitted GitHub account).
 *
 * Human action required (1 step):
 *   Open the printed verification URL signed in as a 3rd GitHub account that is NOT admitted
 *   (not Alice @dunalduck0 and not Bob @dunalduck2) and enter the printed device code.
 *
 * Run on homeserver-dev after `docker start c3-postgres`:
 *   set -a && source ~/arena/c3/live/env.sh && set +a
 *   cd ~/arena/c3/live/app && node test/e2e/morning-01-unadmitted-account.ts 2>&1 | tee ~/arena/c3/live/12-morning-unadmitted-account.txt
 */

import assert from "node:assert/strict";
import { spawn } from "node:child_process";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_URL = "https://192.168.1.55:4343";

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

async function main(): Promise<void> {
  const serverProc = process.argv.includes("--start-server") ? spawn("node", ["src/index.ts"], {
    cwd: process.cwd(),
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  }) : undefined;
  serverProc?.stdout.on("data", (d: Buffer) => process.stdout.write(`[server] ${d.toString()}`));
  serverProc?.stderr.on("data", (d: Buffer) => process.stderr.write(`[server:err] ${d.toString()}`));

  try {
    await waitForServerHealth();

    const startRes = await fetch(`${BASE_URL}/auth/device/start`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(startRes.status, 200, `POST /auth/device/start expected 200, got ${startRes.status}`);
    const setCookie = startRes.headers.get("set-cookie") ?? "";
    const deviceCookie = setCookie.split(";")[0] ?? "";
    assert.ok(deviceCookie.length > 0, "Expected device flow binding cookie");

    const started = (await startRes.json()) as {
      flowId: string;
      userCode: string;
      verificationUri: string;
      interval: number;
      expiresIn: number;
    };

    console.log("\n=== HUMAN ACTION REQUIRED (ROWS 13, 45, 56) ===");
    console.log(`1. Sign into GitHub as a 3rd UNADMITTED account (not @dunalduck0 or @dunalduck2).`);
    console.log(`2. Open: ${started.verificationUri}`);
    console.log(`3. Enter code: ${started.userCode}`);
    console.log(`Expires at: ${new Date(Date.now() + started.expiresIn * 1000).toISOString()}`);
    console.log(`Use a separate Edge profile or InPrivate window signed into ONLY the unadmitted account; do not approve as Alice or Bob.`);
    console.log("Waiting for device authorization...\n");

    let pollIntervalMs = Math.max(5_000, started.interval * 1_000);
    const deadline = Date.now() + started.expiresIn * 1_000;
    let finalStatus = 0;
    let finalBody: Record<string, unknown> = {};
    let finalSetCookie: string | null = null;

    while (Date.now() < deadline) {
      await sleep(pollIntervalMs);
      const pollRes = await fetch(`${BASE_URL}/auth/device/poll`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          cookie: deviceCookie,
        },
        body: JSON.stringify({ flowId: started.flowId }),
      });
      finalStatus = pollRes.status;
      finalSetCookie = pollRes.headers.get("set-cookie");
      finalBody = (await pollRes.json()) as Record<string, unknown>;
      if (finalBody.status === "pending" || finalBody.status === "slow_down") {
        if (typeof finalBody.interval === "number") pollIntervalMs = Math.max(pollIntervalMs, finalBody.interval * 1000);
        continue;
      }
      break;
    }

    assert.equal(
      finalStatus,
      403,
      `Unadmitted 3rd account must be rejected with HTTP 403, got ${finalStatus}: ${JSON.stringify(finalBody)}`,
    );
    const msg = String(finalBody.error ?? finalBody.message ?? "");
    assert.ok(
      /not admitted/i.test(msg),
      `Expected 'not admitted' message, got: ${JSON.stringify(finalBody)}`,
    );
    assert.equal(
      finalSetCookie?.includes("archon_session=") ?? false,
      false,
      "Unadmitted account must not receive a session cookie",
    );

    // Verify unadmitted caller still cannot read protected routes or SSE
    const homeRes = await fetch(`${BASE_URL}/`, { redirect: "manual", headers: { cookie: deviceCookie } });
    const sseRes = await fetch(`${BASE_URL}/events`, { redirect: "manual", headers: { cookie: deviceCookie } });
    assert.equal(homeRes.status, 302);
    assert.equal(sseRes.status, 401);

    console.log("=== MORNING UNADMITTED ACCOUNT LIVE EVIDENCE (ROWS 13, 45, 56) ===");
    console.log(
      JSON.stringify(
        {
          producedBy: "test/e2e/morning-01-unadmitted-account.ts",
          executedAt: new Date().toISOString(),
          serverUrl: BASE_URL,
          verificationUri: started.verificationUri,
          pollHttpStatus: finalStatus,
          pollResponse: finalBody,
          sessionCookieIssued: false,
          rejectedBrowserHomeRedirectStatus: homeRes.status,
          rejectedBrowserSseStatus: sseRes.status,
        },
        null,
        2,
      ),
    );
  } finally {
    if (serverProc) {
      serverProc.kill("SIGTERM");
      await sleep(1_500);
      if (serverProc.exitCode === null) serverProc.kill("SIGKILL");
    }
  }
}

main().catch((err) => {
  console.error("MORNING UNADMITTED ACCOUNT PROOF FAILED:", err);
  process.exitCode = 1;
});
