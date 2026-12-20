// C-01 Main's v0.5 settings and startup: ARCHON_GIT_BASE_URL and ARCHON_GIT_OWNER_URLS, the git
// folders Workspaces makes, refusing missing or old git and a nonempty hooks folder before
// listening, and ARCHON_DEVCONTAINER choosing the runner whose cleanup runs before /healthz answers.
import assert from "node:assert/strict";
import { chmod, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { join } from "node:path";
import { test } from "node:test";
import { DevContainerError } from "../../src/devcontainer/devcontainer.ts";
import { DEFAULT_GIT_BASE_URL, parseGitBaseUrl, parseOwnerUrls, runCli } from "../../src/main.ts";
import { workspaceFolders } from "../../src/workspaces/workspaces.ts";
import { fakeIo, freePort, stopCli } from "../support/cli.ts";
import type { FakeIo } from "../support/cli.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import { testDataDir } from "../support/isolation.ts";
import { assertPortReleased, request } from "../support/server-fixture.ts";

function listening(port: number): Promise<boolean> {
  return new Promise((done) => {
    const socket = connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => {
      socket.destroy();
      done(true);
    });
    socket.once("error", () => done(false));
  });
}

/** A refusal: one line, exit code 1, no adapter, nothing listening. */
async function assertRefused(io: FakeIo, port: number, line: string | RegExp): Promise<void> {
  assert.equal(io.failed.length, 1, io.failed.join("\n"));
  if (typeof line === "string") assert.equal(io.failed[0], line);
  else assert.match(io.failed[0] ?? "", line);
  assert.deepEqual(io.exits, [1]);
  assert.deepEqual(io.printed, []);
  await assertPortReleased(port);
}

test("ARCHON_GIT_BASE_URL defaults to GitHub and takes only https: or file: URLs without credentials, query or fragment", () => {
  assert.equal(DEFAULT_GIT_BASE_URL, "https://github.com");
  assert.equal(parseGitBaseUrl(undefined), "https://github.com");
  assert.equal(parseGitBaseUrl(""), "https://github.com");
  assert.equal(parseGitBaseUrl("https://git.example.com/base/"), "https://git.example.com/base");
  assert.equal(parseGitBaseUrl("file:///home/copilot-dev/arena/c1/data/git-standin"), "file:///home/copilot-dev/arena/c1/data/git-standin");
  for (const bad of ["http://github.com", "ssh://git@github.com", "git@github.com:x", "https://user:pw@github.com", "https://github.com?x=1", "https://github.com#x", "github.com", "https://git hub.com", "https://a.com/x,y", "ext::sh -c x"]) {
    assert.equal(parseGitBaseUrl(bad), undefined, bad);
  }
});

test("ARCHON_GIT_OWNER_URLS maps owners, each once in any letter case, to local file: clone bases only (tests; never a token-bearing remote)", () => {
  assert.deepEqual(parseOwnerUrls(undefined), {});
  assert.deepEqual(parseOwnerUrls(" "), {});
  assert.deepEqual(parseOwnerUrls("c1-fixture=file:///home/copilot-dev/arena/c1/data/git-standin/c1-fixture"), {
    "c1-fixture": "file:///home/copilot-dev/arena/c1/data/git-standin/c1-fixture",
  });
  assert.deepEqual(parseOwnerUrls("a=file:///x/a/, B-2=file:///x/b"), { a: "file:///x/a", "B-2": "file:///x/b" });
  for (const bad of ["c1-fixture", "=file:///x", "c1_fixture=file:///x", "a=http://x", "a=file:///x,A=file:///y", "a=https://u:p@x", "a=file:///x?y", "a=file:///x,", `${"a".repeat(40)}=file:///x`, "a=https://git.example.com/b", "a=file:///x,b=https://github.com"]) {
    assert.equal(parseOwnerUrls(bad), undefined, bad);
  }
});

test("runCli refuses malformed git settings with one line before preparing anything", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const base = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_GIT_BASE_URL: "http://github.com" });
  await runCli(base);
  await assertRefused(base, port, "archon-lite: ARCHON_GIT_BASE_URL must be an https: or file: URL without credentials, query or fragment.");
  const owners = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_GIT_OWNER_URLS: "c1-fixture" });
  await runCli(owners);
  await assertRefused(
    owners,
    port,
    "archon-lite: ARCHON_GIT_OWNER_URLS must be comma-separated owner=URL entries, each owner once, each URL file: without credentials, query or fragment.",
  );
  assert.deepEqual(await readdir(data.dir), [], "nothing was made");
  assert.equal(base.agents.length + owners.agents.length, 0);
});

test("runCli makes worktrees/, gitdirs/ and an empty git/ hooks folder and config; the default runner is unavailable and Docker is never started", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  for (const value of [undefined, "", "podman", "Docker"]) {
    const port = await freePort();
    let dockerRunners = 0;
    const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_DEVCONTAINER: value });
    io.createDockerRunner = () => {
      dockerRunners += 1;
      return createFakeRunner();
    };
    await runCli(io);
    try {
      assert.deepEqual(io.failed, []);
      assert.equal(dockerRunners, 0, `ARCHON_DEVCONTAINER=${String(value)} selects the unavailable runner`);
    } finally {
      await stopCli(io);
    }
  }
  const folders = workspaceFolders(data.dir);
  assert.deepEqual(await readdir(folders.worktrees), []);
  assert.deepEqual(await readdir(folders.gitdirs), []);
  assert.deepEqual(await readdir(folders.hooks), []);
  assert.equal(await readFile(folders.config, "utf8"), "");
});

test("runCli refuses a nonempty git hooks folder or config before listening", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const folders = workspaceFolders(data.dir);
  await mkdir(folders.hooks, { recursive: true });
  await writeFile(join(folders.hooks, "pre-commit"), "#!/bin/sh\n");
  const port = await freePort();
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(io);
  await assertRefused(io, port, `archon-lite: ${folders.hooks} must be empty; host git uses it as its only hooks folder.`);
  assert.equal(io.agents.length, 0, "no adapter is created");

  await rm(join(folders.hooks, "pre-commit"));
  await writeFile(folders.config, "[credential]\n\thelper = store\n");
  const config = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir });
  await runCli(config);
  await assertRefused(config, port, `archon-lite: ${folders.config} must be empty; host git uses it as its only global config.`);
});

test("runCli refuses missing or old git before listening", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const empty = join(data.dir, "no-git");
  await mkdir(empty);
  const port = await freePort();
  const missing = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: join(data.dir, "data"), PATH: empty });
  await runCli(missing);
  await assertRefused(missing, port, "archon-lite: git was not found on PATH. Install git 2.31 or later.");
  assert.equal(missing.agents.length, 0);

  if (process.platform === "win32") return t.diagnostic("an old git on PATH needs a shell script; Linux covers it (Workspaces tests cover the check here)");
  const old = join(data.dir, "old-git");
  await mkdir(old);
  await writeFile(join(old, "git"), "#!/bin/sh\necho 'git version 2.30.2'\n");
  await chmod(join(old, "git"), 0o755);
  const tooOld = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: join(data.dir, "data"), PATH: `${old}:${process.env.PATH ?? ""}` });
  await runCli(tooOld);
  await assertRefused(tooOld, port, "archon-lite: git is older than 2.31. Install git 2.31 or later.");
});

test("ARCHON_DEVCONTAINER=docker cleans up leftover dev containers before /healthz answers; a failed cleanup refuses to start (C-01, C-14)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const port = await freePort();
  const runner = createFakeRunner();
  const seen: boolean[] = [];
  runner.cleanUpResult = async () => {
    seen.push(await listening(port));
    return 2;
  };
  const io = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_DEVCONTAINER: "docker" });
  io.createDockerRunner = () => runner;
  await runCli(io);
  try {
    assert.equal(runner.cleanUps, 1);
    assert.deepEqual(seen, [false], "nothing listened while it cleaned up");
    assert.deepEqual(io.failed, ["dev container: removed 2 leftover containers"]);
    assert.equal((await request(port, { path: "/healthz" })).status, 200);
  } finally {
    await stopCli(io);
  }

  const failing = createFakeRunner();
  failing.cleanUpResult = new DevContainerError("not-rootless");
  const refused = fakeIo({ ARCHON_PORT: String(port), ARCHON_DATA_DIR: data.dir, ARCHON_DEVCONTAINER: "docker" });
  refused.createDockerRunner = () => failing;
  await runCli(refused);
  await assertRefused(
    refused,
    port,
    "archon-lite: could not remove leftover dev containers (not-rootless). Check that rootless Docker is running, or unset ARCHON_DEVCONTAINER.",
  );
  assert.ok(refused.agents[0]?.closed, "the adapter is closed");
});
