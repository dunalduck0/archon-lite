import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { createDockerDevContainerRunner, DEFAULT_DEVCONTAINER_IMAGE } from "../../src/agent-tools/devcontainer.ts";

const arena = path.resolve(process.env.HOME!, "arena/c3");
const root = await fs.mkdtemp(path.join(arena, "c3-acl-proof-"));
const worktreePath = path.join(root, "worktree");
await fs.mkdir(worktreePath);
await fs.mkdir(path.join(root, "sibling"));
await fs.writeFile(path.join(root, "sibling", "private.txt"), "synthetic sibling content");
await fs.writeFile(path.join(worktreePath, "host.txt"), "host-created");
await fs.mkdir(path.join(worktreePath, "host-directory"));
await fs.writeFile(path.join(worktreePath, "host-directory", "delete.txt"), "delete me");
await fs.symlink(path.join(root, "sibling"), path.join(worktreePath, "escape"));
execFileSync("git", ["init", worktreePath], { stdio: "ignore" });
const runner = createDockerDevContainerRunner();
process.env.GH_TOKEN = "synthetic-host-token-must-not-reach-container";
process.env.DATABASE_URL = "synthetic-host-database-must-not-reach-container";
try {
  const first = await runner.runCommand({
    runId: "c3-acl-live-proof", worktreePath, command: "sh",
    args: ["-ec", [
      'test "$(id -u)" -ne 0',
      "id; cat /proc/self/uid_map",
      "git --version; command -v make; command -v g++",
      "git status --porcelain",
      "printf changed > host.txt; rm host-directory/delete.txt; rmdir host-directory",
      "mkdir created; printf persisted > created/value.txt",
      "test ! -e /var/run/docker.sock; test ! -e /workspace/escape/private.txt",
      "test -z \"$GH_TOKEN$GITHUB_TOKEN$DATABASE_URL$ARCHON_COOKIE_SECRET\"",
      `test ! -e '${path.join(root, "sibling", "private.txt")}'`,
      "node -e 'const net=require(\"node:net\");const s=net.connect(443,\"1.1.1.1\");s.on(\"connect\",()=>{s.destroy();process.exitCode=1});s.on(\"error\",()=>console.log(\"NETWORK_DENIED\"));s.setTimeout(2000,()=>{s.destroy();console.log(\"NETWORK_DENIED_TIMEOUT\")})'",
      "printf NONROOT_WRITE_DELETE_GIT_PASS",
    ].join("; ")],
  });
  assert.equal(first.exitCode, 0, JSON.stringify(first));
  assert.match(first.stdout, /NONROOT_WRITE_DELETE_GIT_PASS/);
  assert.match(first.stdout, /NETWORK_DENIED/);
  assert.equal(await fs.readFile(path.join(worktreePath, "host.txt"), "utf8"), "changed");
  await fs.writeFile(path.join(worktreePath, "created", "value.txt"), "host-updated");
  const second = await runner.runCommand({
    runId: "c3-acl-live-proof", worktreePath, command: "sh",
    args: ["-ec", "test \"$(cat created/value.txt)\" = host-updated; rm created/value.txt; rmdir created; git status --porcelain; echo RECREATED_CONTAINER_PERSISTENCE_PASS"],
  });
  assert.equal(second.exitCode, 0, JSON.stringify(second));
  console.log(JSON.stringify({ producer: "test/e2e/devcontainer-live-proof.ts", image: DEFAULT_DEVCONTAINER_IMAGE,
    hostUid: process.getuid!(), first, second, completedAt: new Date().toISOString() }, null, 2));
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
