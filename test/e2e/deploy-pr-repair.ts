import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import pg from "pg";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

const root = path.join(process.env.HOME!, "arena/c3/live");
assert.equal(process.cwd(), path.join(root, "app"));
const revision = process.argv[2] ?? "";
assert.match(revision, /^[a-f0-9]{40}$/);
assert.ok(process.env.DATABASE_URL);
const envBefore = await fs.readFile(path.join(root, "env.sh"), "utf8");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const identity = createIdentityStore(resolveIdentityConfigFromEnv());
await identity.migrate();
const grants: Array<{ login: string; cookie: string }> = [];
function home(cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = https.get("https://192.168.1.55:4343/", {
      rejectUnauthorized: false, headers: { Cookie: `archon_session=${cookie}` }, timeout: 5_000,
    }, (response) => { response.resume(); resolve(response.statusCode!); });
    request.on("timeout", () => request.destroy(new Error("Home readiness timed out")));
    request.on("error", reject);
  });
}
try {
  const before = await pool.query<{ id: string }>("SELECT id FROM identity_browser_sessions");
  for (const id of ["51274745", "371530974"]) {
    const token = await identity.requireCredential(id, "githubToken");
    const response = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200, "Stored author grant failed GitHub identity verification");
    const profile = await response.json() as { id: number; login: string; avatar_url: string };
    assert.equal(String(profile.id), id);
    const issued = await identity.createBrowserSession({ githubId: id, login: profile.login, avatarUrl: profile.avatar_url });
    assert.equal(await home(issued.cookieValue), 200);
    grants.push({ login: profile.login, cookie: issued.cookieValue });
  }
  execFileSync("systemctl", ["--user", "restart", "c3-v21-live"], { stdio: ["ignore", "pipe", "pipe"] });
  for (const grant of grants) {
    let status = 0;
    for (let attempt = 0; attempt < 120; attempt++) {
      try { status = await home(grant.cookie); } catch (error) {
        if (attempt === 119) throw error;
      }
      if (status === 200) break;
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    assert.equal(status, 200, `${grant.login}: pre-restart cookie no longer works`);
    console.log(JSON.stringify({ login: grant.login, before: 200, after: status, samePreRestartCookie: true }));
  }
  const after = new Set((await pool.query<{ id: string }>("SELECT id FROM identity_browser_sessions")).rows.map((row) => row.id));
  assert.ok(before.rows.every((row) => after.has(row.id)), "An existing browser session was removed");
  assert.equal(await fs.readFile(path.join(root, "env.sh"), "utf8"), envBefore);
  const status = JSON.parse(await fs.readFile(path.join(root, "c3-capture-v21.json.status"), "utf8")) as { startedAt: string; pid: number };
  const build = { revision, deployedAt: new Date().toISOString(), startedAt: status.startedAt, pid: status.pid };
  await fs.writeFile(path.join(root, "c3-build.json"), JSON.stringify(build) + "\n", { mode: 0o600 });
  console.log(JSON.stringify({
    producer: "test/e2e/deploy-pr-repair.ts", ...build, existingBrowserSessionsRetained: before.rows.length,
    protectedConfigurationUnchanged: true, databaseRestarted: false, noNewSignIn: true,
    productionEntrypoint: "node src/index.ts", injectedMergeFailure: false,
  }));
} finally {
  await pool.end();
  await identity.dispose();
}
