// T-02's real-runner proof (C-14, A-13, A-28), with T-07's abort checks, run on the Ubuntu host by
// `node scripts/test-container-ubuntu.ts` from a staged candidate: `node test/live/container.ts
// <scratch>`. It drives the product's createDockerRunner against rootless Docker and the shared,
// digest-pinned node:24-alpine image (inspected, never pulled, retagged or removed), and creates
// only c1-dc-* and c1-ctest-* containers, which it always removes. Prints one line per check and
// exits 1 on the first failure. Never prints environment values.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { CONTAINER_PREFIX, DEV_IMAGE, TRUNCATION_MARKER, createDockerRunner } from "../../src/devcontainer/devcontainer.ts";
import type { RunRequest, RunResult } from "../../src/devcontainer/devcontainer.ts";

const scratch = process.argv[2] ?? "";
if (!scratch.startsWith("/")) {
  console.error("usage: node test/live/container.ts <absolute scratch folder>");
  process.exit(2);
}
const uid = process.getuid?.();
const gid = process.getgid?.();
const socket = `unix://${process.env.XDG_RUNTIME_DIR ?? `/run/user/${String(uid)}`}/docker.sock`;
/** What the service unit gives the runner (M-16): PATH and the rootless socket, nothing else. */
const env = { PATH: process.env.PATH, DOCKER_HOST: socket };
const runner = createDockerRunner({ env });
const created: string[] = [];

function docker(args: string[], options: { allowFail?: boolean } = {}): string {
  try {
    return execFileSync("docker", args, { env: { ...env, HOME: process.env.HOME }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 });
  } catch (error) {
    if (options.allowFail) return "";
    throw new Error(`docker ${args[0] ?? ""} failed`, { cause: error });
  }
}

/** Containers whose name starts with `prefix` (Docker's filter matches anywhere, so filter again). */
function namesStartingWith(prefix: string): string[] {
  return docker(["ps", "--all", "--filter", `name=${prefix}`, "--format", "{{.Names}}"])
    .split("\n")
    .filter((name) => name.startsWith(prefix));
}

/** Every container by ID and name. */
function allContainers(): Map<string, string> {
  const map = new Map<string, string>();
  for (const line of docker(["ps", "--all", "--no-trunc", "--format", "{{.ID}} {{.Names}}"]).split("\n")) {
    const [id, name] = line.split(" ");
    if (id && name) map.set(id, name);
  }
  return map;
}

let checks = 0;
async function check(name: string, body: () => Promise<void> | void): Promise<void> {
  const started = Date.now();
  await body();
  checks++;
  console.log(`container PASS ${String(checks).padStart(2)} ${name} (${Date.now() - started} ms)`);
}

function ran(result: RunResult): { exitCode: number; output: string; truncated: boolean } {
  assert.equal(typeof result, "object", `the command ran (got ${JSON.stringify(result)})`);
  if (typeof result !== "object") throw new Error("unreachable");
  return result;
}

const sessionId = randomUUID();
const short = sessionId.slice(0, 8);
const worktree = join(scratch, "worktrees", sessionId);
const request = (command: string, overrides: Partial<RunRequest> = {}): RunRequest => ({ sessionId, worktree, command, timeoutMs: 60_000, outputCap: 64 * 1024, ...overrides });
const ours = () => namesStartingWith(`${CONTAINER_PREFIX}${short}-`);

async function main(): Promise<void> {
  await mkdir(worktree, { recursive: true });

  await check("the pinned image is installed (inspected only) and Docker is rootless", () => {
    const digest = DEV_IMAGE.slice(DEV_IMAGE.indexOf("@") + 1);
    const repoDigests = docker(["image", "inspect", "--format", "{{json .RepoDigests}}", DEV_IMAGE]);
    assert.ok(repoDigests.includes(digest), "the digest is one of the image's repo digests");
    assert.match(docker(["info", "--format", "{{json .SecurityOptions}}"]), /name=rootless/);
  });

  await check("startup cleanup removes only c1-dc-* containers; c1-pg and every other container keep running", async () => {
    const leftover = `${CONTAINER_PREFIX}ctest${randomUUID().slice(0, 6)}`;
    const decoy = `c1-ctest-${CONTAINER_PREFIX}${randomUUID().slice(0, 6)}`;
    for (const name of [leftover, decoy]) {
      docker(["create", "--pull", "never", "--name", name, "--network", "none", DEV_IMAGE, "true"]);
      created.push(name);
    }
    const pgBefore = docker(["inspect", "--format", "{{.Id}} {{.State.Running}}", "c1-pg"]).trim();
    assert.match(pgBefore, / true$/, "c1-pg is running before");
    const before = allContainers();
    const removed = await runner.cleanUp();
    assert.ok(removed >= 1, `cleanUp removed ${removed}`);
    assert.deepEqual(namesStartingWith(CONTAINER_PREFIX), [], "no c1-dc-* container is left");
    const after = allContainers();
    for (const [id, name] of before) {
      if (name.startsWith(CONTAINER_PREFIX)) assert.ok(!after.has(id), `${name} was removed`);
      else assert.equal(after.get(id), name, `${name} is untouched`);
    }
    assert.equal(docker(["inspect", "--format", "{{.Id}} {{.State.Running}}", "c1-pg"]).trim(), pgBefore, "c1-pg keeps its ID and keeps running");
    assert.deepEqual(namesStartingWith(decoy), [decoy], "a name that only contains c1-dc- is not ours");
    docker(["rm", "--force", decoy]);
  });

  await check("exit code and output come back; the container is gone after exit", async () => {
    const result = ran(await runner.run(request("echo out; echo err >&2; exit 3")));
    assert.equal(result.exitCode, 3);
    assert.match(result.output, /out/);
    assert.match(result.output, /err/);
    assert.equal(result.truncated, false);
    assert.deepEqual(ours(), []);
  });

  await check("no network: only the loopback interface, and outbound connections fail", async () => {
    const result = ran(await runner.run(request("ls /sys/class/net; wget -q -T 5 -O /dev/null http://1.1.1.1/ 2>/dev/null && echo NET-REACHED || echo NET-BLOCKED; wget -q -T 5 -O /dev/null https://registry.npmjs.org/ 2>/dev/null && echo DNS-REACHED || echo DNS-BLOCKED")));
    assert.equal(result.exitCode, 0);
    const lines = result.output.trim().split("\n");
    assert.deepEqual(lines, ["lo", "NET-BLOCKED", "DNS-BLOCKED"], result.output);
  });

  await check("C-14 limits and security apply inside: 1 GiB memory without swap, 2 CPUs, 256 pids, no capabilities, no new privileges, root mapped", async () => {
    const result = ran(
      await runner.run(
        request(
          "cat /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory.swap.max /sys/fs/cgroup/cpu.max /sys/fs/cgroup/pids.max; grep -E '^(CapEff|CapPrm|CapBnd|NoNewPrivs):' /proc/self/status; id -u; id -g; echo HOME=$HOME; pwd",
        ),
      ),
    );
    assert.equal(result.exitCode, 0, result.output);
    const lines = result.output.trim().split("\n").map((line) => line.replace(/\s+/g, " "));
    assert.deepEqual(lines, [
      "1073741824",
      "0",
      "200000 100000",
      "256",
      "CapPrm: 0000000000000000",
      "CapEff: 0000000000000000",
      "CapBnd: 0000000000000000",
      "NoNewPrivs: 1",
      "0",
      "0",
      "HOME=/tmp",
      "/workspace",
    ]);
  });

  await check("only the worktree is mounted (at /workspace), with no Docker socket; distinct c1-dc-<short>-<n> names while running", async () => {
    const first = runner.run(request("sleep 4; echo first"));
    const second = runner.run(request("sleep 4; echo second"));
    let names: string[] = [];
    for (let i = 0; i < 40 && names.length < 2; i++) {
      await new Promise((done) => setTimeout(done, 100));
      names = ours();
    }
    assert.equal(names.length, 2, `two containers run at once (saw ${names.join(", ")})`);
    assert.notEqual(names[0], names[1]);
    for (const name of names) assert.match(name, new RegExp(`^c1-dc-${short}-\\d+$`));
    const inspected: unknown = JSON.parse(docker(["inspect", "--format", "{{json .}}", names[0] ?? ""]));
    assert.ok(typeof inspected === "object" && inspected !== null);
    const { HostConfig: host, Mounts: mounts, Config: config } = inspected as { HostConfig: Record<string, unknown>; Mounts: Array<Record<string, unknown>>; Config: Record<string, unknown> };
    assert.equal(host.NetworkMode, "none");
    assert.equal(host.Memory, 1073741824);
    assert.equal(host.MemorySwap, 1073741824);
    assert.equal(host.NanoCpus, 2_000_000_000);
    assert.equal(host.PidsLimit, 256);
    assert.deepEqual(host.CapDrop, ["ALL"]);
    assert.deepEqual(host.CapAdd ?? null, null);
    assert.deepEqual(host.SecurityOpt, ["no-new-privileges"]);
    assert.equal(host.Privileged, false);
    assert.equal(host.AutoRemove, true);
    assert.equal(config.User, "0:0");
    assert.equal(config.Image, DEV_IMAGE);
    assert.deepEqual(
      mounts.map((m) => [m.Type, m.Source, m.Destination, m.RW]),
      [["bind", worktree, "/workspace", true]],
    );
    const outcomes = await Promise.all([first, second]);
    assert.deepEqual(outcomes.map((o) => ran(o).output.trim()), ["first", "second"]);
    const sockets = ran(await runner.run(request("ls /var/run/docker.sock /run/docker.sock /run/user 2>&1; grep -c ' /workspace ' /proc/self/mountinfo")));
    assert.match(sockets.output, /\/var\/run\/docker\.sock: No such file or directory/);
    assert.match(sockets.output, /\/run\/docker\.sock: No such file or directory/);
    assert.match(sockets.output, /\/run\/user: No such file or directory/);
    assert.match(sockets.output.trim(), /\n1$/);
    assert.deepEqual(ours(), []);
  });

  await check("files written in the container belong to the service user (copilot-dev) on the host", async () => {
    const result = ran(await runner.run(request("echo hi > made.txt && mkdir -p sub/dir && echo x > sub/dir/f.txt && echo done")));
    assert.equal(result.output.trim(), "done");
    for (const path of ["made.txt", "sub", "sub/dir", "sub/dir/f.txt"]) {
      const info = await stat(join(worktree, path));
      assert.equal(info.uid, uid, `${path} uid`);
      assert.equal(info.gid, gid, `${path} gid`);
    }
  });

  await check("long output keeps its head and tail within the cap", async () => {
    const result = ran(await runner.run(request("printf 'HEAD'; head -c 200000 /dev/zero | tr '\\0' m; printf 'TAIL'", { outputCap: 1000 })));
    assert.equal(result.truncated, true);
    assert.ok(result.output.startsWith("HEAD"));
    assert.ok(result.output.endsWith("TAIL"));
    assert.ok(result.output.includes(TRUNCATION_MARKER));
    assert.equal(Buffer.byteLength(result.output) - Buffer.byteLength(TRUNCATION_MARKER), 1000);
  });

  await check("a timeout kills the container by its exact name and nothing is left", async () => {
    const started = Date.now();
    const result = await runner.run(request("echo started; sleep 60", { timeoutMs: 3000 }));
    assert.equal(result, "timed-out");
    assert.ok(Date.now() - started < 20_000, `returned after ${Date.now() - started} ms`);
    assert.deepEqual(ours(), []);
  });

  await check("an abort kills only the aborted command's container by its exact name at once; a concurrent run finishes; no marker appears", async () => {
    const controller = new AbortController();
    const survivor = runner.run(request("sleep 6; echo survived"));
    const aborted = runner.run(request("echo started; sleep 60; touch abort-marker", { timeoutMs: 300_000 }), controller.signal);
    let names: string[] = [];
    for (let i = 0; i < 100 && names.length < 2; i++) {
      await new Promise((done) => setTimeout(done, 100));
      names = ours();
    }
    assert.equal(names.length, 2, `two containers run at once (saw ${names.join(", ")})`);
    const sleeping = names.filter((name) => docker(["inspect", "--format", "{{json .Config.Cmd}}", name]).includes("sleep 60"));
    assert.equal(sleeping.length, 1, "one container runs the command to abort");
    const started = Date.now();
    controller.abort();
    assert.equal(await aborted, "cancelled");
    assert.ok(Date.now() - started < 15_000, `returned ${Date.now() - started} ms after the abort`);
    assert.deepEqual(ours(), names.filter((name) => name !== sleeping[0]), "only the aborted container is gone");
    assert.equal(ran(await survivor).output.trim(), "survived");
    assert.deepEqual(ours(), []);
    assert.ok(!existsSync(join(worktree, "abort-marker")), "the aborted command never finished");
  });

  await check("an abort before launch starts nothing; an abort while the container starts still removes it; an abort after the end changes nothing", async () => {
    const marker = join(worktree, "host-marker");
    assert.equal(await runner.run(request(`touch ${marker} && touch before-marker`), AbortSignal.abort()), "cancelled");
    assert.deepEqual(ours(), []);
    const launching = new AbortController();
    const running = runner.run(request("sleep 60; touch launch-marker", { timeoutMs: 300_000 }), launching.signal);
    await new Promise((done) => setTimeout(done, 150));
    const started = Date.now();
    launching.abort();
    assert.equal(await running, "cancelled");
    assert.ok(Date.now() - started < 15_000, `returned ${Date.now() - started} ms after the abort`);
    assert.deepEqual(ours(), []);
    const finished = new AbortController();
    assert.equal(ran(await runner.run(request("echo quick"), finished.signal)).output.trim(), "quick");
    finished.abort();
    assert.deepEqual(ours(), []);
    for (const path of [marker, join(worktree, "before-marker"), join(worktree, "launch-marker")]) assert.ok(!existsSync(path), `${path} never appeared`);
  });

  await check("Docker failures return failed-to-start with no host fallback: unreachable daemon, missing client, name conflict", async () => {
    const marker = join(worktree, "host-marker");
    // On the host this path exists and the command would create the marker; in a container it does not.
    const command = `touch ${marker} && echo RAN`;
    const unreachable = createDockerRunner({ env: { PATH: process.env.PATH, DOCKER_HOST: `unix://${scratch}/no-docker.sock` } });
    assert.equal(await unreachable.run(request(command)), "failed-to-start");
    await assert.rejects(unreachable.cleanUp(), { name: "DevContainerError", code: "not-rootless" });
    const missing = createDockerRunner({ env, docker: { file: join(scratch, "no-docker") } });
    assert.equal(await missing.run(request(command)), "failed-to-start");
    const fixed = 424242;
    const conflict = `${CONTAINER_PREFIX}${short}-${fixed}`;
    docker(["create", "--pull", "never", "--name", conflict, "--network", "none", DEV_IMAGE, "true"]);
    created.push(conflict);
    const clashing = createDockerRunner({ env, now: () => fixed });
    assert.equal(await clashing.run(request(command)), "failed-to-start");
    assert.ok(!existsSync(marker), "nothing ran on the host");
    assert.equal(await runner.cleanUp(), 1, "startup cleanup removes the conflicting container");
    assert.deepEqual(namesStartingWith(CONTAINER_PREFIX), []);
  });

  assert.deepEqual(
    (await readdir(worktree)).sort(),
    ["made.txt", "sub"],
    "the worktree holds only what the commands wrote",
  );
}

let failed = false;
try {
  await main();
} catch (error) {
  failed = true;
  const message = error instanceof assert.AssertionError ? error.message : error instanceof Error ? `${error.name}: ${error.message}` : typeof error;
  console.error(`container FAIL after ${checks} checks — ${message}`);
} finally {
  for (const name of [...created, ...ours()]) docker(["rm", "--force", name], { allowFail: true });
  const left = namesStartingWith(CONTAINER_PREFIX).length + created.filter((name) => namesStartingWith(name).length > 0).length;
  if (left > 0) {
    failed = true;
    console.error(`container FAIL — ${left} container(s) left after cleanup`);
  }
}
if (failed) process.exitCode = 1;
else console.log(`container PASS — ${checks} checks; no c1-dc-* or c1-ctest-* container left`);
