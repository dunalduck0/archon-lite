// `node scripts/test-container-ubuntu.ts` (T-02): proves the real C-14 runner on the Ubuntu host.
// Stages `git archive HEAD` in a unique ~/arena/c1/c1-ctest-* candidate, runs
// `test/live/container.ts` there with the host's Node against rootless Docker (the service's
// PATH and DOCKER_HOST only), always removes the candidate, then checks that no candidate and no
// c1-dc-* container is left and that c1-pg still runs and accepts connections (A-13, A-28; T-07). Nothing is installed: the
// runner uses node: built-ins only. Independent of src/ (C-07): node: built-ins and scripts/ only.
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { createReleaseOps } from "./release-ops.ts";
import { ARENA, bashCommand, DB_CONTAINER, Failure, QUICK_TIMEOUT_MS, remoteNode, ssh, SSH_HOST } from "./ubuntu.ts";

const RUN_TIMEOUT_MS = 10 * 60 * 1000;
const NODE_PATH = /^\/[A-Za-z0-9._/-]+$/;
const repoRoot = resolve(import.meta.dirname, "..");

/** A unique arena candidate from the tar on stdin, the live runner proof, unconditional cleanup. */
function containerScript(node: string): string {
  if (!NODE_PATH.test(node)) throw new Failure("unsafe Node path");
  return `set -eu
umask 077
A="$HOME/${ARENA}"
NODE='${node}'
S=$(mktemp -d "$A/c1-ctest-XXXXXX")
trap 'rm -rf "$S"' EXIT
trap 'exit 130' HUP INT TERM
mkdir "$S/app" "$S/scratch"
tar -x -f - -C "$S/app"
cd "$S/app"
echo "test-container-ubuntu: staged in $S with Node $("$NODE" --version)"
set +e
env -i PATH="$PATH" HOME="$HOME" XDG_RUNTIME_DIR="\${XDG_RUNTIME_DIR:-/run/user/$(id -u)}" TMPDIR="$S/scratch" "$NODE" test/live/container.ts "$S/scratch"
`;
}

const AFTER = `set -u
echo "candidates=$(ls -d "$HOME"/${ARENA}/c1-ctest-* 2>/dev/null | wc -l)"
echo "devcontainers=$(docker ps --all --format '{{.Names}}' | grep -c '^c1-dc-')"
echo "decoys=$(docker ps --all --format '{{.Names}}' | grep -c '^c1-ctest-')"
echo "pg=$(docker inspect --format '{{.State.Running}}' ${DB_CONTAINER})"
if docker exec ${DB_CONTAINER} pg_isready -q -h 127.0.0.1 -U archon -d archon; then echo "pgready=yes"; else echo "pgready=no"; fi
`;

async function run(): Promise<void> {
  const ops = createReleaseOps("remote", (line) => console.log(line));
  const commit = await ops.head();
  if (await ops.dirty()) console.log(`test-container-ubuntu: warning: uncommitted changes are not tested, only commit ${commit.short}`);
  const node = await remoteNode();
  console.log(`test-container-ubuntu: commit ${commit.short} on ${SSH_HOST} with ${node}`);
  const archive = spawn("git", ["archive", "--format=tar", commit.full], { cwd: repoRoot, stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
  const archived = new Promise<number | null>((done, fail) => {
    archive.once("error", () => fail(new Failure("could not run git archive")));
    archive.once("exit", done);
  });
  const result = await ssh(bashCommand(containerScript(node)), { input: archive.stdout, stream: true, timeoutMs: RUN_TIMEOUT_MS });
  if ((await archived) !== 0) throw new Failure("git archive failed in this checkout");
  const after = await ssh(bashCommand(AFTER), { timeoutMs: QUICK_TIMEOUT_MS });
  const lines = after.stdout.trim().split("\n");
  console.log(`test-container-ubuntu: after the run: ${lines.join(", ")}`);
  if (!lines.includes("candidates=0")) throw new Failure(`a test candidate was left in ~/${ARENA}`);
  if (!lines.includes("devcontainers=0") || !lines.includes("decoys=0")) throw new Failure("a test container was left on the host");
  if (!lines.includes("pg=true")) throw new Failure(`${DB_CONTAINER} is not running`);
  if (!lines.includes("pgready=yes")) throw new Failure(`${DB_CONTAINER} does not accept connections`);
  if (result.code !== 0) throw new Failure(`test/live/container.ts failed on ${SSH_HOST} (exit ${String(result.code)})`);
}

try {
  await run();
  console.log("test-container-ubuntu PASS — candidate and containers removed");
} catch (error) {
  const reason = error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
  console.error(`test-container-ubuntu FAIL — ${reason}`);
  process.exitCode = 1;
}
