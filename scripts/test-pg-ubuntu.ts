// `node scripts/test-pg-ubuntu.ts` (M-08): runs `npm run test:pg` on the Ubuntu host against the
// private c1-pg container's c1_test database. Stages `git archive HEAD` in a unique
// ~/arena/c1/c1-pgtest-* candidate, installs it like a release (`npm ci --omit=dev`), runs the
// suite with the candidate's own temp and cache, and always removes the candidate (A-08, A-13).
// Run `npm run remote -- db up` first. Independent of src/ (C-07): node: built-ins and scripts/ only.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createReleaseOps, testPgScript } from "./release-ops.ts";
import { ARENA, bashCommand, Failure, QUICK_TIMEOUT_MS, remoteNode, ssh, SSH_HOST } from "./ubuntu.ts";

const RUN_TIMEOUT_MS = 20 * 60 * 1000;
const repoRoot = resolve(import.meta.dirname, "..");

async function run(): Promise<void> {
  const ops = createReleaseOps("remote", (line) => console.log(line));
  const commit = await ops.head();
  if (await ops.dirty()) console.log(`test-pg-ubuntu: warning: uncommitted changes are not tested, only commit ${commit.short}`);
  const node = await remoteNode();
  console.log(`test-pg-ubuntu: commit ${commit.short} on ${SSH_HOST} with ${node}`);
  const archive = spawn("git", ["archive", "--format=tar", commit.full], { cwd: repoRoot, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const archived = new Promise<number | null>((done, fail) => {
    archive.once("error", () => fail(new Failure("could not run git archive")));
    archive.once("exit", done);
  });
  const result = await ssh(bashCommand(testPgScript(node)), { input: archive.stdout, stream: true, timeoutMs: RUN_TIMEOUT_MS });
  if ((await archived) !== 0) throw new Failure("git archive failed in this checkout");
  const left = await ssh(`ls -d "$HOME"/${ARENA}/c1-pgtest-* 2>/dev/null | wc -l`, { timeoutMs: QUICK_TIMEOUT_MS });
  if (left.stdout.trim() !== "0") throw new Failure(`a test candidate was left in ~/${ARENA}`);
  if (result.code === 10) throw new Failure("npm ci --omit=dev failed in the candidate");
  if (result.code !== 0) throw new Failure(`npm run test:pg failed on ${SSH_HOST} (exit ${String(result.code)})`);
}

try {
  await run();
  console.log("test-pg-ubuntu PASS — candidate removed");
} catch (error) {
  const reason = error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.error(`test-pg-ubuntu FAIL — ${reason}`);
  process.exitCode = 1;
}
