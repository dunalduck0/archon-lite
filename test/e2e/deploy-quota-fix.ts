import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import pg from "pg";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

const root = path.join(process.env.HOME!, "arena/c3/live");
assert.equal(process.cwd(), path.join(root, "app"));
assert.ok(process.env.DATABASE_URL);
const envBefore = await fs.readFile(path.join(root, "env.sh"), "utf8");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const identity = createIdentityStore(resolveIdentityConfigFromEnv());
await identity.migrate();
async function quotaSnapshot(): Promise<unknown> {
  const token = await identity.requireCredential("51274745", "githubToken");
  const response = await fetch("https://api.github.com/rate_limit", { headers: { Authorization: `Bearer ${token}` } });
  assert.equal(response.status, 200, "Stored Alice grant could not read the free rate-limit endpoint");
  const body = await response.json() as { resources: { core: unknown; graphql: unknown } };
  return { takenAt: new Date().toISOString(), core: body.resources.core, graphql: body.resources.graphql };
}
async function browserRows(): Promise<string[]> {
  const result = await pool.query<{ id: string }>("SELECT id FROM identity_browser_sessions ORDER BY id");
  return result.rows.map((row) => row.id);
}
async function loginStatus(): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = https.get("https://192.168.1.55:4343/login", { rejectUnauthorized: false, timeout: 5000 },
      (response) => { response.resume(); resolve(response.statusCode!); });
    request.on("timeout", () => request.destroy(new Error("Login readiness timed out")));
    request.on("error", reject);
  });
}
try {
  const before = await browserRows();
  const quotaBefore = await quotaSnapshot();
  const oldStatus = JSON.parse(await fs.readFile(path.join(root, "c3-capture-v21.json.status"), "utf8")) as { pid: number };
  execFileSync("systemctl", ["--user", "restart", "c3-v21-live"], { stdio: ["ignore", "pipe", "pipe"] });
  let ready = false;
  for (let attempt = 0; attempt < 120; attempt++) {
    try { ready = await loginStatus() === 200; } catch (error) {
      if (attempt === 119) throw error;
    }
    if (ready) break;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  assert.ok(ready, "Updated owned service did not become ready");
  const status = JSON.parse(await fs.readFile(path.join(root, "c3-capture-v21.json.status"), "utf8")) as { pid: number; startedAt: string };
  assert.notEqual(status.pid, oldStatus.pid);
  assert.ok(envBefore === await fs.readFile(path.join(root, "env.sh"), "utf8"), "Protected runtime configuration changed");
  const after = new Set(await browserRows());
  assert.ok(before.every((id) => after.has(id)), "An existing browser session row was removed");
  console.log(JSON.stringify({ producer: "test/e2e/deploy-quota-fix.ts", phase: "up",
    startedAt: status.startedAt, pid: status.pid, existingBrowserSessionRowsRetained: before.length,
    protectedConfigurationUnchanged: true, noNewSignIn: true, databaseRestarted: false,
    quotaBefore,
    note: "Session-row retention is checked directly; this does not claim a fresh GitHub /user validation or inspect browser cookies." }));
  const start = Date.parse(status.startedAt);
  const end = start + 300_000;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, end - Date.now())));
  const lines = (await fs.readFile(path.join(root, "c3-capture-server.log"), "utf8")).split("\n");
  const counts = new Map<string, number>();
  const rawEvents: unknown[] = [];
  for (const line of lines) {
    if (!line.startsWith('{"event":"github.api",')) continue;
    const event = JSON.parse(line) as { timestamp: string; author: string | null; caller: string;
      method: string; endpoint: string; status: number | null };
    const timestamp = Date.parse(event.timestamp);
    if (timestamp < start || timestamp >= end) continue;
    const key = `${event.author ?? "unattributed"} ${event.caller} ${event.method} ${event.endpoint} ${event.status ?? "network-error"}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    rawEvents.push(event);
  }
  const alice = rawEvents.filter((event) => (event as { author: string | null }).author === "dunalduck0").length;
  console.log(JSON.stringify({ producer: "test/e2e/deploy-quota-fix.ts", phase: "first-five-minutes",
    start: new Date(start).toISOString(), end: new Date(end).toISOString(), seconds: 300,
    actualHttpRequests: rawEvents.length, aliceRequests: alice, aliceRequestsPerMinute: alice / 5,
    quotaBefore, quotaAfter: await quotaSnapshot(), freeDiagnosticRateLimitRequests: 2,
    attribution: "Shared-bucket Used deltas can include other contestants. Per-request localBudgetCost is a conservative c3 charge, with 304 refunds and GraphQL-reported cost; errors may be charged locally even when GitHub does not count them.",
    endpointCallerCounts: Object.fromEntries(counts), rawEvents }));
} finally {
  await pool.end();
  await identity.dispose();
}
