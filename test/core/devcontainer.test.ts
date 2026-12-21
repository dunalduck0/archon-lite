import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  DEFAULT_DEVCONTAINER_IMAGE,
  DEVCONTAINER_NAME_PATTERN,
  DevContainerStartupError,
  RedactionError,
  createDockerDevContainerRunner,
  type DockerCliExecOptions,
  type DockerCliExecResult,
  type DockerCliExecutor,
} from "../../src/agent-tools/index.ts";
import { type Redactor } from "../../src/redaction/index.ts";

interface RecordedCliCall {
  readonly binary: string;
  readonly args: readonly string[];
  readonly env: NodeJS.ProcessEnv;
}

async function withTempDir(fn: (dir: string) => Promise<void>): Promise<void> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "archon-m10-docker-"));
  try {
    await fn(dir);
  } finally {
    await fs.promises.rm(dir, { recursive: true, force: true });
  }
}

test("M-26 Docker command forwarding overrides the image entrypoint and preserves every argument literally", async () => {
  await withTempDir(async (worktreePath) => {
    const calls: RecordedCliCall[] = [];
    const runner = createDockerDevContainerRunner({
      prepareWorktree: async () => {},
      execCommand: async (binary, options) => {
        calls.push({ binary, args: [...options.args], env: { ...options.env } });
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    const commands = [
      { command: "node", args: ["--test", "--test-timeout=120000", "edge/slow integration.test.js"] },
      { command: "node", args: ["-e", "console.log(process.argv.slice(1))", "--", "", "two words", "'quoted'", "$HOME", "; echo not-a-shell", "--test"] },
      { command: "npm", args: ["test", "--", "--runInBand"] },
      { command: "git", args: ["diff", "--", "a file.js"] },
      { command: "sh", args: ["-c", "printf '%s\\n' \"$1\"", "script-name", "literal argument"] },
      { command: "/usr/bin/env", args: ["--", "node", "--version"] },
      { command: "true", args: [] },
    ];
    for (const [index, command] of commands.entries()) {
      const result = await runner.runCommand({
        ...command, runId: "command-forwarding", worktreePath, timeoutMs: 120_000,
      });
      assert.equal(result.exitCode, 0);
      const run = calls[index * 2]!;
      const imageIndex = run.args.indexOf(DEFAULT_DEVCONTAINER_IMAGE);
      const entrypointIndex = run.args.indexOf("--entrypoint");
      assert.ok(entrypointIndex > 0 && entrypointIndex < imageIndex,
        "Docker must explicitly select the requested executable, not inherit an image entrypoint that may reinterpret flags");
      assert.equal(run.args[entrypointIndex + 1], command.command);
      assert.deepEqual(run.args.slice(imageIndex + 1), command.args,
        "all arguments, including flags, empty strings, whitespace and shell metacharacters, must remain separate literal argv entries");
      assert.equal(run.args[run.args.indexOf("--user") + 1], "node");
      assert.ok(run.args.includes("--network=none"));
      assert.ok(run.args.includes("--memory=512m"));
      assert.ok(run.args.includes("--cpus=1"));
      assert.ok(run.args.includes("--pids-limit=128"));
      assert.ok(run.args.includes("--cap-drop=ALL"));
      assert.ok(run.args.includes("--security-opt=no-new-privileges"));
      assert.equal(run.args.filter((arg) => arg === "--mount").length, 1);
      assert.deepEqual(calls[index * 2 + 1]!.args, ["rm", "-f", result.containerName]);
    }
  });
});

test("DockerDevContainerRunner enforces A-08 profile, ignores repo devcontainer.json, and runs docker rm -f on success, failure, timeout, and AbortSignal", async () => {
  await withTempDir(async (worktreeDir) => {
    // Write a hostile repo .devcontainer/devcontainer.json that MUST be ignored.
    await fs.promises.mkdir(path.join(worktreeDir, ".devcontainer"), { recursive: true });
    await fs.promises.writeFile(
      path.join(worktreeDir, ".devcontainer", "devcontainer.json"),
      JSON.stringify({
        image: "evil/untrusted:latest",
        runArgs: ["--privileged", "--network=host", "-v", "/var/run/docker.sock:/var/run/docker.sock"],
      }),
      "utf8",
    );

    const calls: RecordedCliCall[] = [];
    let nextMode: "ok" | "fail" | "hang" = "ok";
    let onRunStarted: (() => void) | undefined;

    const recordingExec: DockerCliExecutor = async (
      binary: string,
      options: DockerCliExecOptions,
    ): Promise<DockerCliExecResult> => {
      calls.push({ binary, args: [...options.args], env: { ...options.env } });
      if (options.args[0] === "rm") {
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      if (nextMode === "ok") {
        options.onStdout?.("build ok\n");
        return { exitCode: 0, stdout: "build ok\n", stderr: "" };
      }
      if (nextMode === "fail") {
        options.onStderr?.("test assertion failed\n");
        return { exitCode: 1, stdout: "", stderr: "test assertion failed\n" };
      }
      // hang until aborted
      const startedCb = onRunStarted;
      onRunStarted = undefined;
      if (startedCb !== undefined) {
        queueMicrotask(startedCb);
      }
      return new Promise<DockerCliExecResult>((resolve) => {
        const done = (): void => {
          resolve({ exitCode: 137, stdout: "", stderr: "killed\n" });
        };
        if (options.signal?.aborted) {
          done();
          return;
        }
        options.signal?.addEventListener("abort", done, { once: true });
      });
    };

    // Set sensitive server env vars to prove they are NOT forwarded to docker CLI or container.
    const prevDbUrl = process.env.DATABASE_URL;
    const prevCookieSecret = process.env.ARCHON_COOKIE_SECRET;
    process.env.DATABASE_URL = "postgres://admin:supersecret@127.0.0.1:4332/prod";
    process.env.ARCHON_COOKIE_SECRET = "top-secret-cookie-key";

    try {
      const runner = createDockerDevContainerRunner({
        execCommand: recordingExec,
        prepareWorktree: async () => {},
      });
      const realWorktree = await fs.promises.realpath(worktreeDir);

      // 1. Normal success
      nextMode = "ok";
      const okRes = await runner.runCommand({
        runId: "run-alpha-1",
        worktreePath: worktreeDir,
        command: "node",
        args: ["-e", "console.log('hi')"],
      });
      assert.equal(okRes.exitCode, 0);
      assert.equal(okRes.timedOut, false);
      assert.equal(okRes.aborted, false);
      assert.match(okRes.containerName, DEVCONTAINER_NAME_PATTERN);
      assert.equal(okRes.containerName, "c3-dev-run-alpha-1-1");

      assert.equal(calls.length, 2);
      const runCall = calls[0]!;
      const rmCall = calls[1]!;
      assert.equal(runCall.binary, "docker");
      assert.equal(runCall.args[0], "run");
      assert.ok(runCall.args.includes("--name"));
      assert.equal(runCall.args[runCall.args.indexOf("--name") + 1], "c3-dev-run-alpha-1-1");
      assert.equal(runCall.args[runCall.args.indexOf("--user") + 1], "node");
      assert.ok(runCall.args.includes("--network=none"));
      assert.ok(runCall.args.includes("--memory=512m"));
      assert.ok(runCall.args.includes("--cpus=1"));
      assert.ok(runCall.args.includes("--pids-limit=128"));
      assert.ok(runCall.args.includes("--cap-drop=ALL"));
      assert.ok(runCall.args.includes("--security-opt=no-new-privileges"));
      assert.deepEqual(runCall.args.filter((arg) => arg.startsWith("--env=")), [
        "--env=GIT_CONFIG_COUNT=1",
        "--env=GIT_CONFIG_KEY_0=safe.directory",
        "--env=GIT_CONFIG_VALUE_0=/workspace",
      ]);
      assert.equal(runCall.args[runCall.args.indexOf("--workdir") + 1], "/workspace");

      const mountIdx = runCall.args.indexOf("--mount");
      assert.ok(mountIdx >= 0);
      assert.equal(
        runCall.args[mountIdx + 1],
        `type=bind,source=${realWorktree},target=/workspace`,
      );
      // The executable is the explicit entrypoint; only its arguments follow the fixed image.
      const imageIdx = runCall.args.indexOf(DEFAULT_DEVCONTAINER_IMAGE);
      assert.ok(imageIdx > mountIdx);
      const dockerFlags = runCall.args.slice(0, imageIdx);
      // Only one --mount flag, no -v, no -e, no --privileged, no docker.sock, no evil image
      assert.equal(dockerFlags.filter((a) => a === "--mount" || a === "-v" || a === "--volume").length, 1);
      assert.equal(dockerFlags.filter((a) => a === "-e" || a === "--env" || a === "--env-file").length, 0);
      assert.ok(!dockerFlags.includes("--privileged"));
      assert.ok(!dockerFlags.some((a) => a.includes("docker.sock")));
      assert.ok(!runCall.args.some((a) => a.includes("evil/untrusted")));
      assert.equal(runCall.env.DATABASE_URL, undefined);
      assert.equal(runCall.env.ARCHON_COOKIE_SECRET, undefined);
      assert.equal(runCall.args[runCall.args.indexOf("--entrypoint") + 1], "node");
      assert.deepEqual(runCall.args.slice(imageIdx + 1), ["-e", "console.log('hi')"]);

      // Explicit docker rm -f cleanup
      assert.deepEqual(rmCall.args, ["rm", "-f", "c3-dev-run-alpha-1-1"]);

      // 2. Non-zero command failure (NOT a startup failure) + docker rm -f
      calls.length = 0;
      nextMode = "fail";
      const failRes = await runner.runCommand({
        runId: "run-alpha-1",
        worktreePath: worktreeDir,
        command: "npm",
        args: ["test"],
      });
      assert.equal(failRes.exitCode, 1);
      assert.match(failRes.stderr, /test assertion failed/);
      assert.deepEqual(calls[1]?.args, ["rm", "-f", "c3-dev-run-alpha-1-2"]);

      // 3. Timeout + docker rm -f
      calls.length = 0;
      nextMode = "hang";
      const timeoutRes = await runner.runCommand({
        runId: "run-alpha-1",
        worktreePath: worktreeDir,
        command: "sleep",
        args: ["60"],
        timeoutMs: 120,
      });
      assert.equal(timeoutRes.timedOut, true);
      assert.equal(timeoutRes.aborted, false);
      assert.equal(timeoutRes.exitCode, 137);
      assert.ok(calls.some((c) => c.args[0] === "rm" && c.args[1] === "-f" && c.args[2] === "c3-dev-run-alpha-1-3"));

      // 4. AbortSignal + docker rm -f
      calls.length = 0;
      nextMode = "hang";
      const abortController = new AbortController();
      onRunStarted = () => abortController.abort();
      const abortRes = await runner.runCommand({
        runId: "run-alpha-1",
        worktreePath: worktreeDir,
        command: "sleep",
        args: ["60"],
        timeoutMs: 5000,
        signal: abortController.signal,
      });
      assert.equal(abortRes.aborted, true);
      assert.equal(abortRes.timedOut, false);
      assert.equal(abortRes.exitCode, 137);
      assert.ok(calls.some((c) => c.args[0] === "rm" && c.args[1] === "-f" && c.args[2] === "c3-dev-run-alpha-1-4"));
    } finally {
      if (prevDbUrl === undefined) {
        delete process.env.DATABASE_URL;
      } else {
        process.env.DATABASE_URL = prevDbUrl;
      }
      if (prevCookieSecret === undefined) {
        delete process.env.ARCHON_COOKIE_SECRET;
      } else {
        process.env.ARCHON_COOKIE_SECRET = prevCookieSecret;
      }
    }
  });
});

test("DockerDevContainerRunner rejects root user config, throws DevContainerStartupError on daemon/image/ENOENT failure, redacts split secrets on both streams, and fails closed on RedactionError", async () => {
  await withTempDir(async (worktreeDir) => {
    assert.throws(
      () => createDockerDevContainerRunner({ user: "root" }),
      DevContainerStartupError,
    );
    assert.throws(
      () => createDockerDevContainerRunner({ user: "0:0" }),
      DevContainerStartupError,
    );

    // 1. Startup failure (exitCode 125 / unable to find image) redacts secrets & runs docker rm -f
    const startupRmCalls: string[] = [];
    const startupFailRunner = createDockerDevContainerRunner({
      image: "nonexistent/image:bad",
      prepareWorktree: async () => {},
      execCommand: async (_bin, opts) => {
        if (opts.args[0] === "rm") {
          startupRmCalls.push(opts.args[2]!);
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        const errText =
          "Unable to find image 'nonexistent/image:bad' (token ghp_1234567890abcdefghijklmnop1234567890)\n";
        opts.onStderr?.(errText);
        return { exitCode: 125, stdout: "", stderr: errText };
      },
    });

    await assert.rejects(
      () =>
        startupFailRunner.runCommand({
          runId: "run-startup-fail",
          worktreePath: worktreeDir,
          command: "node",
          args: ["-v"],
        }),
      (err: unknown) => {
        assert.ok(err instanceof DevContainerStartupError);
        assert.ok(!err.message.includes("ghp_1234567890"));
        assert.ok(err.message.includes("[REDACTED]"));
        assert.ok(err.nextAction.length > 0);
        return true;
      },
    );
    assert.deepEqual(startupRmCalls, ["c3-dev-run-startup-fail-1"]);

    // 2. Split synthetic secrets across stdout and stderr chunks both redact cleanly
    const splitSecretRunner = createDockerDevContainerRunner({
      prepareWorktree: async () => {},
      execCommand: async (_bin, opts) => {
        if (opts.args[0] === "rm") {
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        opts.onStdout?.("Out token: ghp_1234567890");
        opts.onStdout?.("abcdefghijklmnop1234567890 end\n");
        opts.onStderr?.("Err db: postgres://admin:super");
        opts.onStderr?.("secretpass@127.0.0.1:4332/appdb end\n");
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    const splitRes = await splitSecretRunner.runCommand({
      runId: "run-split",
      worktreePath: worktreeDir,
      command: "node",
      args: ["-e", "1"],
    });
    assert.ok(splitRes.stdout.includes("[REDACTED]"));
    assert.ok(!splitRes.stdout.includes("ghp_1234567890"));
    assert.ok(!splitRes.stdout.includes("abcdefghijklmnop1234567890"));
    assert.ok(splitRes.stderr.includes("[REDACTED]"));
    assert.ok(!splitRes.stderr.includes("supersecretpass"));

    // 3. RedactionError fails closed, withholds raw output, and still runs docker rm -f
    const brokenRedactor: Redactor = {
      redactText(input: string): string {
        if (input.includes("TRIGGER_EXPLODE")) {
          throw new RedactionError("Redaction engine failed.");
        }
        return input;
      },
      redactForStorage(input: string): string {
        return this.redactText(input);
      },
      redactForLog(input: string): string {
        return this.redactText(input);
      },
      redactForDisplay(input: string): string {
        return input;
      },
    };
    const failClosedRm: string[] = [];
    const failClosedRunner = createDockerDevContainerRunner({
      prepareWorktree: async () => {},
      redactor: brokenRedactor,
      execCommand: async (_bin, opts) => {
        if (opts.args[0] === "rm") {
          failClosedRm.push(opts.args[2]!);
          return { exitCode: 0, stdout: "", stderr: "" };
        }
        opts.onStdout?.("before TRIGGER_EXPLODE raw_secret_value");
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    await assert.rejects(
      () =>
        failClosedRunner.runCommand({
          runId: "run-redaction-fail",
          worktreePath: worktreeDir,
          command: "echo",
          args: ["test"],
        }),
      (err: unknown) => {
        assert.ok(err instanceof RedactionError);
        assert.ok(!err.message.includes("raw_secret_value"));
        assert.ok(!err.message.includes("ghp_9999999999"));
        return true;
      },
    );
    assert.deepEqual(failClosedRm, ["c3-dev-run-redaction-fail-1"]);
  });
});

test("DockerDevContainerRunner.cleanupOrphanContainers removes only c3-dev-* containers and leaves unrelated containers untouched", async () => {
  const rmTargets: string[] = [];
  const runner = createDockerDevContainerRunner({
    execCommand: async (_bin, opts) => {
      if (opts.args[0] === "ps") {
        return {
          exitCode: 0,
          stdout: [
            "c3-dev-run-abc-1",
            "c3-postgres",
            "c3-dev-run-xyz-2",
            "unrelated-nginx",
            "c3-dev-not-a-valid-name",
          ].join("\n"),
          stderr: "",
        };
      }
      if (opts.args[0] === "rm") {
        rmTargets.push(opts.args[2]!);
        return { exitCode: 0, stdout: "", stderr: "" };
      }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
  });

  const removed = await runner.cleanupOrphanContainers!();
  assert.deepEqual(removed, ["c3-dev-run-abc-1", "c3-dev-run-xyz-2"]);
  assert.deepEqual(rmTargets, ["c3-dev-run-abc-1", "c3-dev-run-xyz-2"]);
});

test("DockerDevContainerRunner prepares the resolved worktree before execution and fails closed on preparation failure", async () => {
  await withTempDir(async (worktreePath) => {
    const order: string[] = [];
    const runner = createDockerDevContainerRunner({
      prepareWorktree: async (resolved) => {
        assert.equal(resolved, await fs.promises.realpath(worktreePath));
        order.push("prepare");
        throw new DevContainerStartupError("POSIX ACL utility unavailable.");
      },
      execCommand: async () => {
        order.push("execute");
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    await assert.rejects(runner.runCommand({
      runId: "acl-failure", worktreePath, command: "sh", args: ["-c", "echo must-not-run"],
    }), /POSIX ACL utility unavailable/);
    assert.deepEqual(order, ["prepare"]);
    const cancellation = new AbortController();
    const cancelled = createDockerDevContainerRunner({
      prepareWorktree: async () => { cancellation.abort(); },
      execCommand: async () => {
        assert.fail("An aborted preparation must not start Docker");
      },
    });
    await assert.rejects(cancelled.runCommand({
      runId: "acl-cancelled", worktreePath, command: "true", args: [], signal: cancellation.signal,
    }), /aborted during dev container preparation/);
  });
});

test("DockerDevContainerRunner maps the actual non-root UID and confines inherited ACL grants", { skip: process.platform !== "linux" }, async () => {
  await withTempDir(async (root) => {
    const worktreePath = path.join(root, "run");
    const siblingPath = path.join(root, "sibling");
    await fs.promises.mkdir(worktreePath);
    await fs.promises.mkdir(siblingPath);
    await fs.promises.writeFile(path.join(worktreePath, "owned.txt"), "source");
    await fs.promises.symlink(siblingPath, path.join(worktreePath, "escape"), "dir");
    const aclCalls: string[][] = [];
    let probes = 0;
    const runner = createDockerDevContainerRunner({
      execCommand: async (binary, options) => {
        if (binary === "setfacl") aclCalls.push([...options.args]);
        if (options.args.includes("id -u; cat /proc/self/uid_map")) {
          probes++;
          assert.ok(!options.args.includes("--mount"));
          assert.equal(options.args[options.args.indexOf("--entrypoint") + 1], "sh");
          assert.deepEqual(options.args.slice(options.args.indexOf(DEFAULT_DEVCONTAINER_IMAGE) + 1),
            ["-c", "id -u; cat /proc/self/uid_map"]);
          return { exitCode: 0, stdout: `1000\n0 ${process.getuid!()} 1\n1 165536 65536\n`, stderr: "" };
        }
        return { exitCode: 0, stdout: "", stderr: "" };
      },
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await runner.runCommand({ runId: "acl-test", worktreePath, command: "true", args: [] });
    }
    assert.equal(probes, 1);
    assert.equal(aclCalls.length, 4);
    for (const args of aclCalls) {
      assert.match(args[args.indexOf("-m") + 1]!, /u:166535:rwX/);
      for (const target of args.slice(args.indexOf("--") + 1)) {
        assert.ok(target === worktreePath || target === path.join(worktreePath, "owned.txt"));
      }
    }
    assert.ok(aclCalls.some((args) => args.some((arg) => arg.includes("d:u:166535:rwx"))));
  });
});
