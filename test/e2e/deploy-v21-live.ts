import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";
import { DEFAULT_DEVCONTAINER_IMAGE } from "../../src/agent-tools/devcontainer.ts";

const root = path.resolve(process.env.HOME!, "arena/c3/live");
assert.equal(process.cwd(), path.join(root, "app"));
const supervisorPid = Number(process.argv[2]);
assert.ok(Number.isSafeInteger(supervisorPid) && supervisorPid > 1);
const command = await fs.readFile(`/proc/${supervisorPid}/cmdline`, "utf8");
assert.ok(command.includes("test/e2e/live-capture-supervisor.ts") && command.includes(path.join(root, "c3-capture-v21.json")));
const identity = createIdentityStore(resolveIdentityConfigFromEnv());
await identity.migrate();
const grants: Array<{ login: string; cookie: string; before: number }> = [];
function home(cookie: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const request = https.get("https://192.168.1.55:4343/", {
      rejectUnauthorized: false, headers: { Cookie: `archon_session=${cookie}` }, timeout: 5000,
    }, (response) => { response.resume(); resolve(response.statusCode!); });
    request.on("timeout", () => request.destroy(new Error("HTTP timeout")));
    request.on("error", reject);
  });
}
try {
  for (const [githubId, login] of [["51274745", "dunalduck0"], ["371530974", "dunalduck2"]]) {
    const token = await identity.requireCredential(githubId!, "githubToken");
    const response = await fetch("https://api.github.com/user", { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(response.status, 200);
    const profile = await response.json() as { id: number; login: string; avatar_url: string };
    assert.equal(String(profile.id), githubId);
    const issued = await identity.createBrowserSession({ githubId: githubId!, login: profile.login, avatarUrl: profile.avatar_url });
    const before = await home(issued.cookieValue);
    assert.equal(before, 200);
    grants.push({ login: login!, cookie: issued.cookieValue, before });
  }
} finally {
  await identity.dispose();
}
process.kill(supervisorPid, "SIGTERM");
for (let attempt = 0; attempt < 100; attempt++) {
  try { process.kill(supervisorPid, 0); } catch { break; }
  await new Promise((resolve) => setTimeout(resolve, 100));
}
assert.throws(() => process.kill(supervisorPid, 0));
await fs.chmod(path.join(root, "worktrees"), 0o700);
await fs.rm(path.join(root, "c3-capture-v21.json"), { force: true });
const startup = `set -a; source '${path.join(root, "env.sh")}'; set +a; ` +
  `export PATH="$HOME/arena/c3/tools/usr/bin:$PATH"; ` +
  `export ARCHON_DEVCONTAINER_IMAGE='${DEFAULT_DEVCONTAINER_IMAGE}'; ` +
  `cd '${path.join(root, "app")}'; exec '${process.execPath}' test/e2e/live-capture-supervisor.ts '${path.join(root, "c3-capture-v21.json")}'`;
execFileSync("systemd-run", ["--user", "--collect", "--unit=c3-v21-live",
  "--property=Restart=on-failure", "--property=UMask=0077", "--property=NoNewPrivileges=yes",
  "/bin/bash", "-c", startup], { stdio: ["ignore", "pipe", "pipe"] });
const deadline = Date.now() + 60_000;
for (const grant of grants) {
  let after = 0;
  while (Date.now() < deadline) {
    try { after = await home(grant.cookie); } catch { after = 0; }
    if (after === 200) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  assert.equal(after, 200, `${grant.login}: pre-restart browser session was not retained`);
  console.log(JSON.stringify({ login: grant.login, before: grant.before, after, sameProductIssuedCookie: true }));
}
console.log(JSON.stringify({ producer: "test/e2e/deploy-v21-live.ts", unit: "c3-v21-live", image: DEFAULT_DEVCONTAINER_IMAGE,
  databasePreserved: true, noNewSignIn: true, deployedAt: new Date().toISOString() }));
