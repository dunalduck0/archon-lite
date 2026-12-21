// C-14 Dev container runner over a scripted Docker client (A-08: no Docker here): the exact
// argument list and environment, exit codes and output caps, refusal on a rootful daemon, every
// Docker failure as "failed-to-start", the timeout killing the container by its exact name, and
// cleanup touching only c1-dc-* names (A-13, A-28). Ubuntu proves the real one
// (scripts/test-container-ubuntu.ts).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { CONTAINER_PREFIX, DEV_IMAGE, DevContainerError, TRUNCATION_MARKER, createDockerRunner, createUnavailableRunner } from "../../src/devcontainer/devcontainer.ts";
import type { RunRequest } from "../../src/devcontainer/devcontainer.ts";
import type { FakeDockerCall, FakeDockerScript } from "../support/fake-docker.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import { testDataDir } from "../support/isolation.ts";

const fakeDocker = resolve(import.meta.dirname, "../support/fake-docker.ts");
const ROOTLESS = { stdout: JSON.stringify(["name=seccomp,profile=builtin", "name=rootless", "name=cgroupns"]) };
const SESSION = "1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const START = 1_766_000_000_000;

async function setup(t: { after(fn: () => Promise<void>): void }, script: FakeDockerScript, env: Record<string, string | undefined> = {}) {
  const data = await testDataDir();
  t.after(() => data.remove());
  await writeFile(join(data.dir, "script.json"), JSON.stringify(script));
  const runner = createDockerRunner({
    env: { PATH: process.env.PATH, ...env },
    docker: { file: process.execPath, args: [fakeDocker, data.dir] },
    now: () => START,
  });
  const worktree = join(data.dir, "worktrees", SESSION);
  return {
    dir: data.dir,
    runner,
    worktree,
    request: (overrides: Partial<RunRequest> = {}): RunRequest => ({ sessionId: SESSION, worktree, command: "node --test", timeoutMs: 20_000, outputCap: 1000, ...overrides }),
    async calls(): Promise<FakeDockerCall[]> {
      try {
        return (await readFile(join(data.dir, "calls.jsonl"), "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeDockerCall);
      } catch {
        return [];
      }
    },
    script: (next: FakeDockerScript) => writeFile(join(data.dir, "script.json"), JSON.stringify(next)),
  };
}

test("the image is pinned by digest and every name starts with c1-dc- (A-13)", () => {
  assert.match(DEV_IMAGE, /^node:24-alpine@sha256:[0-9a-f]{64}$/);
  assert.equal(CONTAINER_PREFIX, "c1-dc-");
});

test("run starts exactly C-14's docker run from an argument list, with only PATH and DOCKER_HOST, and distinct names (A-28)", async (t) => {
  const fake = await setup(t, { info: ROOTLESS, run: { stdout: "ok\n" } }, {
    DOCKER_HOST: "unix:///run/user/1001/docker.sock",
    HOME: "/home/someone",
    GH_TOKEN: "ghp_FAKE_TEST_TOKEN_not_a_secret",
    ARCHON_GITHUB_CLIENT_SECRET_FILE: "/secret",
  });
  const command = "node --test; echo $HOME > /workspace/x && rm -rf / 'quoted' \"$(id)\"";
  assert.deepEqual(await fake.runner.run(fake.request({ command })), { exitCode: 0, output: "ok\n", truncated: false });
  assert.deepEqual(await fake.runner.run(fake.request()), { exitCode: 0, output: "ok\n", truncated: false });
  const calls = await fake.calls();
  assert.deepEqual(
    calls.map((c) => c.args),
    [
      ["info", "--format", "{{json .SecurityOptions}}"],
      [
        "run", "--rm", "--pull", "never", "--name", `c1-dc-1a2b3c4d-${START}`,
        "--network", "none", "--memory", "1g", "--memory-swap", "1g", "--cpus", "2", "--pids-limit", "256",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "0:0",
        "-v", `${fake.worktree}:/workspace`, "-w", "/workspace", "-e", "HOME=/tmp", DEV_IMAGE, "sh", "-c", command,
      ],
      [
        "run", "--rm", "--pull", "never", "--name", `c1-dc-1a2b3c4d-${START + 1}`,
        "--network", "none", "--memory", "1g", "--memory-swap", "1g", "--cpus", "2", "--pids-limit", "256",
        "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--user", "0:0",
        "-v", `${fake.worktree}:/workspace`, "-w", "/workspace", "-e", "HOME=/tmp", DEV_IMAGE, "sh", "-c", "node --test",
      ],
    ],
    "the rootless answer is remembered; each run gets the next name",
  );
  // On Windows libuv adds the variables every process needs (SYSTEMROOT, TEMP, …); Linux adds none.
  const windowsRequired = new Set(["HOMEDRIVE", "HOMEPATH", "LOGONSERVER", "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "USERDOMAIN", "USERNAME", "USERPROFILE", "WINDIR"]);
  for (const call of calls) {
    const keys = Object.keys(call.env).filter((key) => process.platform !== "win32" || !windowsRequired.has(key.toUpperCase()));
    assert.deepEqual(keys.sort(), ["DOCKER_HOST", "PATH"]);
    assert.equal(call.env.DOCKER_HOST, "unix:///run/user/1001/docker.sock");
    assert.ok(!JSON.stringify(call).includes("ghp_FAKE"), "no token reaches Docker");
  }
});

test("run returns the command's exit code and output; long output keeps its head and tail within the cap", async (t) => {
  const fake = await setup(t, { info: ROOTLESS, run: { stdout: "out\n", stderr: "err\n", code: 3 } });
  const result = await fake.runner.run(fake.request());
  assert.ok(typeof result === "object");
  assert.equal(result.exitCode, 3);
  assert.equal(result.truncated, false);
  assert.deepEqual(result.output.split("\n").filter(Boolean).sort(), ["err", "out"], "stdout and stderr both");

  const long = `HEAD${"m".repeat(10_000)}TAIL`;
  await fake.script({ info: ROOTLESS, run: { stdout: long, code: 0 } });
  const capped = await fake.runner.run(fake.request({ outputCap: 100 }));
  assert.deepEqual(capped, { exitCode: 0, output: `${long.slice(0, 50)}${TRUNCATION_MARKER}${long.slice(-50)}`, truncated: true });
  await fake.script({ info: ROOTLESS, run: { stdout: "x".repeat(100) } });
  assert.deepEqual(await fake.runner.run(fake.request({ outputCap: 100 })), { exitCode: 0, output: "x".repeat(100), truncated: false }, "exactly the cap is whole");
  await fake.script({ info: ROOTLESS, run: { stdout: "x".repeat(101) } });
  const over = await fake.runner.run(fake.request({ outputCap: 100 }));
  assert.ok(typeof over === "object" && over.truncated && over.output === `${"x".repeat(50)}${TRUNCATION_MARKER}${"x".repeat(50)}`);
});

test("a rootful daemon is refused: nothing runs and cleanUp rejects with a code only (C-14)", async (t) => {
  const fake = await setup(t, { info: { stdout: JSON.stringify(["name=seccomp,profile=builtin", "name=cgroupns"]) } });
  assert.equal(await fake.runner.run(fake.request()), "failed-to-start");
  await assert.rejects(fake.runner.cleanUp(), (error: unknown) => error instanceof DevContainerError && error.code === "not-rootless" && error.message === "dev container error not-rootless");
  for (const stdout of ["not json", "{}", JSON.stringify(["name=rootlessish"])]) {
    await fake.script({ info: { stdout } });
    assert.equal(await fake.runner.run(fake.request()), "failed-to-start", stdout);
  }
  await fake.script({ info: { ...ROOTLESS, code: 1 } });
  assert.equal(await fake.runner.run(fake.request()), "failed-to-start", "docker info failed");
  const calls = await fake.calls();
  assert.ok(calls.every((c) => c.args[0] === "info"), "never run, ps or rm");
});

test("every Docker failure is failed-to-start with no output passed on, never a host fallback (A-28)", async (t) => {
  const fake = await setup(t, { info: ROOTLESS, run: { stderr: "docker: Error response from daemon: secret detail\n", code: 125 } });
  assert.equal(await fake.runner.run(fake.request()), "failed-to-start");
  const missing = createDockerRunner({ env: { PATH: process.env.PATH }, docker: { file: join(fake.worktree, "no-such-docker") } });
  assert.equal(await missing.run(fake.request()), "failed-to-start", "the client cannot start");
  await assert.rejects(missing.cleanUp(), { code: "not-rootless" });
  for (const bad of [
    { sessionId: "../x" },
    { sessionId: SESSION.toUpperCase() },
    { worktree: "relative/path" },
    { worktree: `${fake.worktree},readonly` },
    { worktree: `${fake.worktree}\n` },
    { command: "" },
    { command: "a\0b" },
    { timeoutMs: 0 },
    { timeoutMs: 1.5 },
    { outputCap: 0 },
  ]) {
    assert.equal(await fake.runner.run(fake.request(bad)), "failed-to-start", JSON.stringify(bad));
  }
  assert.equal((await fake.calls()).filter((c) => c.args[0] === "run").length, 1, "invalid requests never reach Docker");
});

test("a timeout kills the container by its exact name and removes it (C-14)", async (t) => {
  const fake = await setup(t, { info: ROOTLESS, run: { stdout: "started\n", sleepMs: 60_000 } });
  const began = Date.now();
  assert.equal(await fake.runner.run(fake.request({ timeoutMs: 500 })), "timed-out");
  assert.ok(Date.now() - began < 15_000, "it did not wait for the command");
  const name = `c1-dc-1a2b3c4d-${START}`;
  const calls = (await fake.calls()).slice(1).map((c) => c.args);
  assert.deepEqual(calls[0]?.slice(0, 6), ["run", "--rm", "--pull", "never", "--name", name]);
  assert.deepEqual(calls.slice(1), [["kill", name], ["rm", "--force", name]]);
});

test("aborting a run kills its container by the exact name, removes it and returns cancelled; an abort before or after does nothing to Docker (C-14, Flow 7)", async (t) => {
  const fake = await setup(t, { info: ROOTLESS, run: { stdout: "started\n", sleepMs: 60_000 } });
  const name = `c1-dc-1a2b3c4d-${START}`;
  const controller = new AbortController();
  const running = fake.runner.run(fake.request({ timeoutMs: 600_000 }), controller.signal);
  const pidFile = join(fake.dir, `${name}.pid`);
  for (const deadline = Date.now() + 10_000; !existsSync(pidFile); ) {
    assert.ok(Date.now() < deadline, "the container never started");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const began = Date.now();
  controller.abort();
  assert.equal(await running, "cancelled");
  assert.ok(Date.now() - began < 15_000, "it did not wait for the command");
  assert.deepEqual(
    (await fake.calls()).slice(1).map((c) => c.args.slice(0, 6)),
    [["run", "--rm", "--pull", "never", "--name", name], ["kill", name], ["rm", "--force", name]],
  );

  const before = (await fake.calls()).length;
  assert.equal(await fake.runner.run(fake.request(), AbortSignal.abort()), "cancelled", "aborted before the call");
  assert.equal((await fake.calls()).length, before, "nothing reached Docker");

  await fake.script({ info: ROOTLESS, run: { stdout: "quick\n" } });
  const finished = new AbortController();
  assert.deepEqual(await fake.runner.run(fake.request(), finished.signal), { exitCode: 0, output: "quick\n", truncated: false });
  finished.abort();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual((await fake.calls()).slice(before).map((c) => c.args[0]), ["run"], "an abort after the end kills nothing");
});

test("an abort while the container is still starting keeps killing its exact name until it is up, then removes it (C-14, Flow 7)", { timeout: 60_000 }, async (t) => {
  const fake = await setup(t, { info: ROOTLESS, run: { stdout: "started\n", sleepMs: 60_000, startDelayMs: 1500 } });
  const name = `c1-dc-1a2b3c4d-${START}`;
  const controller = new AbortController();
  const running = fake.runner.run(fake.request({ timeoutMs: 600_000 }), controller.signal);
  for (const deadline = Date.now() + 10_000; !(await fake.calls()).some((c) => c.args[0] === "run"); ) {
    assert.ok(Date.now() < deadline, "docker run never started");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  const began = Date.now();
  controller.abort();
  const outcome = await Promise.race([running, new Promise((resolve) => setTimeout(resolve, 10_000, "still running after 10 s"))]);
  assert.equal(outcome, "cancelled");
  assert.ok(Date.now() - began < 10_000, `cancelled after ${Date.now() - began} ms`);
  const later = (await fake.calls()).slice(1).map((c) => c.args.slice(0, 2).join(" "));
  assert.equal(later[0], `run --rm`);
  assert.ok(later.filter((call) => call === `kill ${name}`).length >= 2, `the kill was tried again: ${later.join(", ")}`);
  assert.equal(later.at(-1), `rm --force`);
  assert.ok(later.every((call) => call === "run --rm" || call === `kill ${name}` || call === "rm --force"), later.join(", "));
  await running;
});

test("cleanUp force-removes only containers whose names start with c1-dc- (A-13)", async (t) => {
  const listed = ["c1-dc-1a2b3c4d-1766000000000", "c1-pg", "x-c1-dc-foo", "c1-dc-1a2b3c4d-verify", "other-c1-dc-", "c1-dc-", ""].join("\n");
  const fake = await setup(t, { info: ROOTLESS, ps: { stdout: listed } });
  assert.equal(await fake.runner.cleanUp(), 2);
  assert.deepEqual(
    (await fake.calls()).map((c) => c.args),
    [
      ["info", "--format", "{{json .SecurityOptions}}"],
      ["ps", "--all", "--filter", "name=c1-dc-", "--format", "{{.Names}}"],
      ["rm", "--force", "c1-dc-1a2b3c4d-1766000000000", "c1-dc-1a2b3c4d-verify"],
    ],
  );
  await fake.script({ info: ROOTLESS, ps: { stdout: "c1-pg\n" } });
  assert.equal(await fake.runner.cleanUp(), 0, "nothing of ours: no rm");
  assert.equal((await fake.calls()).filter((c) => c.args[0] === "rm").length, 1);
  await fake.script({ info: ROOTLESS, ps: { stdout: "c1-dc-a-1\n" }, rm: { code: 1 } });
  await assert.rejects(fake.runner.cleanUp(), { code: "remove-failed" });
  await fake.script({ info: ROOTLESS, ps: { code: 1 } });
  await assert.rejects(fake.runner.cleanUp(), { code: "list-failed" });
});

test("the unavailable runner never runs anything; the fake runner records requests and scripts results (C-14)", async () => {
  const unavailable = createUnavailableRunner();
  assert.equal(await unavailable.run({ sessionId: SESSION, worktree: "/w", command: "touch /host-marker", timeoutMs: 1000, outputCap: 10 }), "unavailable");
  assert.equal(await unavailable.cleanUp(), 0);
  const fake = createFakeRunner(["timed-out", (request) => ({ exitCode: 1, output: request.command, truncated: false })]);
  const request = { sessionId: SESSION, worktree: "/w", command: "npm test", timeoutMs: 1000, outputCap: 10 };
  assert.equal(await fake.run(request), "timed-out");
  assert.deepEqual(await fake.run(request), { exitCode: 1, output: "npm test", truncated: false });
  assert.deepEqual(await fake.run(request), { exitCode: 0, output: "", truncated: false });
  assert.equal(fake.requests.length, 3);
  fake.cleanUpResult = new Error("x");
  await assert.rejects(fake.cleanUp());
  assert.equal(fake.cleanUps, 1);
});
