import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  AGENT_TOOL_NAMES,
  AgentToolInputError,
  AgentToolScopeError,
  DevContainerStartupError,
  createAgentTools,
  createDockerDevContainerRunner,
  } from "../../src/agent-tools/index.ts";
import {
  createCopilotAdapter,
  type ResumeSessionConfig,
  type SdkClientFactory,
  type SessionConfig,
  type Tool,
} from "../../src/copilot-adapter/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createApp } from "../../src/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";
import {
  StaleAttemptError,
  createSessionStore,
  type PersistedSessionRecord,
  type SessionActor,
  type SessionPersistence,
} from "../../src/sessions/index.ts";
import { createStandinDevContainerRunner } from "../helpers/standin-devcontainer.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestApp, createTestMemoryStore, createTestSessionStore } from "../helpers/test-app.ts";

const execFileAsync = promisify(execFile);

const ALICE: SessionActor = {
  githubId: "1001",
  login: "alice",
  avatarUrl: "https://avatars.example/alice.png",
};

const BOB: SessionActor = {
  githubId: "1002",
  login: "bob",
  avatarUrl: "https://avatars.example/bob.png",
};

async function waitFor(
  predicate: () => Promise<boolean> | boolean,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition.`);
}

async function withTempRoot(fn: (rootDir: string) => Promise<void>): Promise<void> {
  const rootDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "archon-m10-ws-"));
  try {
    await fn(rootDir);
  } finally {
    await fs.promises.rm(rootDir, { recursive: true, force: true });
  }
}

async function createSampleGitRepo(repoDir: string): Promise<void> {
  await fs.promises.mkdir(repoDir, { recursive: true });
  await execFileAsync("git", ["init"], { cwd: repoDir, windowsHide: true });
  await execFileAsync("git", ["config", "user.email", "test@example.com"], {
    cwd: repoDir,
    windowsHide: true,
  });
  await execFileAsync("git", ["config", "user.name", "Test User"], {
    cwd: repoDir,
    windowsHide: true,
  });
  await fs.promises.writeFile(path.join(repoDir, "README.md"), "source-repo-v1\n", "utf8");
  await execFileAsync("git", ["add", "README.md"], { cwd: repoDir, windowsHide: true });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: repoDir, windowsHide: true });
}

test("C-02 + C-06 per-run Git worktrees: isolates runs from each other and source repo, rejects escaping paths/junctions/forged scope, and fences stale attempts", async () => {
  await withTempRoot(async (rootDir) => {
    const sourceRepo = path.join(rootDir, "source-repo");
    const worktreesDir = path.join(rootDir, "worktrees");
    const outsideDir = path.join(rootDir, "outside");
    await createSampleGitRepo(sourceRepo);
    await fs.promises.mkdir(outsideDir, { recursive: true });
    await fs.promises.writeFile(path.join(outsideDir, "secret.txt"), "outside-secret\n", "utf8");

    let releaseRun1!: () => void;
    let releaseRun2!: () => void;
    const gate1 = new Promise<void>((r) => {
      releaseRun1 = r;
    });
    const gate2 = new Promise<void>((r) => {
      releaseRun2 = r;
    });

    let callIndex = 0;
    const adapter = createOfflineCopilotAdapter({ offlineScript: () => {
        const idx = (callIndex += 1);
        return {
          chunks: ["working...\n"],
          delayMs: 1,
          beforeChunk: async () => {
            await (idx === 1 ? gate1 : gate2);
          },
        };
      },
    });
    const sessions = createTestSessionStore({
      adapter,
      worktreesDir,
      repoPath: sourceRepo,
    });
    const memory = createTestMemoryStore();
    const runner = createStandinDevContainerRunner();
    const agentTools = createAgentTools({
      sessions,
      memory,
      devContainerRunner: runner,
    });
    adapter.setToolProvider?.(agentTools.createToolSet);

    try {
      const s1 = await sessions.createSession(ALICE, { title: "Run 1" });
      const s2 = await sessions.createSession(BOB, { title: "Run 2" });
      const sub1 = await sessions.submitPrompt(s1.id, ALICE, "Work on repo 1");
      const sub2 = await sessions.submitPrompt(s2.id, BOB, "Work on repo 2");

      await waitFor(async () => {
        const [snap1, snap2] = await Promise.all([
          sessions.getSession(s1.id),
          sessions.getSession(s2.id),
        ]);
        return snap1.runs[0]?.status === "running" && snap2.runs[0]?.status === "running";
      });

      const [snap1, snap2] = await Promise.all([
        sessions.getSession(s1.id),
        sessions.getSession(s2.id),
      ]);
      const run1 = snap1.runs[0]!;
      const run2 = snap2.runs[0]!;
      assert.ok(run1.worktreePath);
      assert.ok(run2.worktreePath);
      assert.notEqual(run1.worktreePath, run2.worktreePath);

      const ctx1 = {
        sessionId: s1.id,
        runId: run1.id,
        attemptId: run1.attemptId,
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        worktreePath: run1.worktreePath,
      };
      const ctx2 = {
        sessionId: s2.id,
        runId: run2.id,
        attemptId: run2.attemptId,
        authorId: BOB.githubId,
        authorLogin: BOB.login,
        worktreePath: run2.worktreePath,
      };

      // Both runs see cloned README.md, neither exposes host worktreePath in tool output
      const read1 = (await agentTools.invokeTool(ctx1, "workspace.readFile", {
        path: "README.md",
      })) as { path: string; content: string };
      assert.equal(read1.path, "README.md");
      assert.equal(read1.content, "source-repo-v1\n");
      assert.ok(!JSON.stringify(read1).includes(run1.worktreePath));

      // Run 1 writes an edit; Run 2 and sourceRepo remain isolated
      const write1 = (await agentTools.invokeTool(ctx1, "workspace.writeFile", {
        path: "src/feature.txt",
        content: "alice-edit-1\n",
      })) as { path: string; bytesWritten: number };
      assert.equal(write1.path, "src/feature.txt");
      assert.ok(!JSON.stringify(write1).includes(run1.worktreePath));

      await assert.rejects(
        () => agentTools.invokeTool(ctx2, "workspace.readFile", { path: "src/feature.txt" }),
        AgentToolInputError,
      );
      assert.equal(
        await fs.promises.readFile(path.join(sourceRepo, "README.md"), "utf8"),
        "source-repo-v1\n",
      );
      assert.equal(fs.existsSync(path.join(sourceRepo, "src", "feature.txt")), false);

      // Secret redaction on workspace.readFile
      await agentTools.invokeTool(ctx1, "workspace.writeFile", {
        path: "notes/secret.txt",
        content: "token=ghp_1234567890abcdefghijklmnop1234567890\n",
      });
      const readSecret = (await agentTools.invokeTool(ctx1, "workspace.readFile", {
        path: "notes/secret.txt",
      })) as { content: string };
      assert.ok(readSecret.content.includes("[REDACTED]"));
      assert.ok(!readSecret.content.includes("ghp_1234567890"));

      // Reject missing worktreePath, absolute paths, traversal, and forged scope/container overrides
      await assert.rejects(
        () =>
          agentTools.invokeTool(
            { ...ctx1, worktreePath: undefined },
            "workspace.readFile",
            { path: "README.md" },
          ),
        AgentToolScopeError,
      );
      for (const badPath of [
        "/etc/passwd",
        "C:\\Windows\\win.ini",
        "../outside/secret.txt",
        "sub/../../outside/secret.txt",
        "foo\0bar.txt",
      ]) {
        await assert.rejects(
          () => agentTools.invokeTool(ctx1, "workspace.readFile", { path: badPath }),
          AgentToolScopeError,
        );
        await assert.rejects(
          () =>
            agentTools.invokeTool(ctx1, "workspace.writeFile", {
              path: badPath,
              content: "nope",
            }),
          AgentToolScopeError,
        );
      }

      // Reject forged container image / network / mounts / worktreePath overrides
      for (const forgedArgs of [
        { command: "node", image: "evil:latest" },
        { command: "node", network: "host" },
        { command: "node", mounts: ["/:/host"] },
        { command: "node", worktreePath: outsideDir },
        { command: "node", user: "root" },
        { command: "node", env: { SECRET: "1" } },
      ]) {
        await assert.rejects(
          () => agentTools.invokeTool(ctx1, "workspace.runCommand", forgedArgs),
          AgentToolScopeError,
        );
      }

      // Escaping directory link (Windows junction on win32, symlink on POSIX)
      const escapeLinkPath = path.join(run1.worktreePath, "escape-link");
      await fs.promises.symlink(
        outsideDir,
        escapeLinkPath,
        process.platform === "win32" ? "junction" : "dir",
      );
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx1, "workspace.readFile", {
            path: "escape-link/secret.txt",
          }),
        AgentToolScopeError,
      );
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx1, "workspace.writeFile", {
            path: "escape-link/pwn.txt",
            content: "pwned",
          }),
        AgentToolScopeError,
      );
      assert.equal(fs.existsSync(path.join(outsideDir, "pwn.txt")), false);

      const dockerCalls: Array<readonly string[]> = [];
      const shellTools = createAgentTools({
        sessions,
        memory,
        devContainerRunner: createDockerDevContainerRunner({
          prepareWorktree: async () => {},
          execCommand: async (_binary, options) => {
            dockerCalls.push([...options.args]);
            return { exitCode: 0, stdout: "", stderr: "" };
          },
        }),
      });
      for (const input of [
        { command: "printf %s s7b-regression | sha256sum" },
        { command: "id -u; test ! -S /var/run/docker.sock; printf '%s\\n' \"$HOME\"", args: [] },
        { command: "node", args: ["--test", "a file.test.js", "$HOME", "; echo not-shell"] },
      ]) {
        await shellTools.invokeTool(ctx1, "workspace.runCommand", input);
        const run = dockerCalls.at(-2)!;
        const entrypoint = run.indexOf("--entrypoint");
        const hasArgv = (input.args?.length ?? 0) > 0;
        assert.equal(run[entrypoint + 1], hasArgv ? input.command : "sh");
        assert.deepEqual(run.slice(entrypoint + 3),
          hasArgv ? input.args : ["-c", input.command]);
        assert.ok(run.includes("--network=none"));
        assert.equal(run[run.indexOf("--user") + 1], "node");
        assert.equal(run.filter((arg) => arg === "--mount").length, 1);
        assert.equal(dockerCalls.at(-1)![0], "rm");
      }

      // Stop invalidates attemptId: stale handlers cannot read, write, or launch commands
      await sessions.stopRun(s1.id, run1.id, ALICE);
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx1, "workspace.writeFile", {
            path: "src/stale.txt",
            content: "must-not-write",
          }),
        StaleAttemptError,
      );
      assert.equal(fs.existsSync(path.join(run1.worktreePath, "src", "stale.txt")), false);
      await assert.rejects(
        () => agentTools.invokeTool(ctx1, "workspace.readFile", { path: "README.md" }),
        StaleAttemptError,
      );
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx1, "workspace.runCommand", {
            command: "echo",
            args: ["stale"],
          }),
        StaleAttemptError,
      );
      assert.equal(runner.createdContainers.length, 0);

      releaseRun1();
      releaseRun2();
      await waitFor(async () => {
        const snap = await sessions.getSession(s2.id);
        return snap.runs[0]?.status === "finished";
      });
    } finally {
      releaseRun1();
      releaseRun2();
      await sessions.dispose();
      await adapter.dispose();
      await memory.dispose();
    }
  });
});

test("C-06 + C-03 live SDK registration: registers all 11 tools on createSession/resumeSession and blocks run even if SDK consumes DevContainerStartupError", async () => {
  await withTempRoot(async (rootDir) => {
    const worktreesDir = path.join(rootDir, "worktrees");
    const createdToolNames: string[][] = [];
    const resumedToolNames: string[][] = [];
    let mode: "edit" | "startup-fail-swallowed" = "edit";

    const clientFactory: SdkClientFactory = (opts) => {
      assert.equal(opts.useLoggedInUser, false);
      return {
        async start() {},
        async stop() {
          return [];
        },
        async forceStop() {},
        async createSession(config: SessionConfig) {
          const tools = (config.tools ?? []) as Tool<Record<string, unknown>>[];
          createdToolNames.push(tools.map((t) => t.name));
          return {
            on() {
              return () => {};
            },
            async sendAndWait() {
              if (mode === "edit") {
                const writeTool = tools.find((t) => t.name === "workspace_writeFile")!;
                await writeTool.handler!({ path: "app.txt", content: "from-sdk-v1" }, {} as never);
                return { data: { content: "SDK edited app.txt" } };
              }
              // Invoke workspace_runCommand and SWALLOW DevContainerStartupError inside SDK!
              const runCmdTool = tools.find((t) => t.name === "workspace_runCommand")!;
              try {
                await runCmdTool.handler!({ command: "node", args: ["-v"] }, {} as never);
              } catch (err) {
                assert.ok(err instanceof DevContainerStartupError);
              }
              return { data: { content: "SDK tried to complete normally after swallowing error" } };
            },
            async abort() {},
            async disconnect() {},
          };
        },
        async resumeSession(_sdkSessionId: string, config: ResumeSessionConfig) {
          const tools = (config.tools ?? []) as Tool<Record<string, unknown>>[];
          resumedToolNames.push(tools.map((t) => t.name));
          return {
            on() {
              return () => {};
            },
            async sendAndWait() {
              return { data: { content: "Resumed ok" } };
            },
            async abort() {},
            async disconnect() {},
          };
        },
      };
    };

    const identity = createIdentityStore({
      authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
      admittedGithubIds: ["1001", "1002"],
      ownerGithubId: "1001",
      cookieSecret: "sdk-m10-secret",
    });
    await identity.migrate();
    await identity.setCredential(BOB.githubId, "copilotToken", "bob-live-tok");

    const adapter = createCopilotAdapter({ mode: "live", clientFactory });
    const sessions = createTestSessionStore({ adapter, identity, worktreesDir });
    const memory = createTestMemoryStore();
    const failingRunner = createStandinDevContainerRunner({
      failStartup: true,
      startupErrorMessage:
        "Docker daemon unavailable (token ghp_1234567890abcdefghijklmnop1234567890).",
    });
    const agentTools = createAgentTools({
      sessions,
      memory,
      devContainerRunner: failingRunner,
    });
    adapter.setToolProvider?.(agentTools.createToolSet);

    try {
      const s = await sessions.createSession(BOB, { title: "SDK Workspace" });

      const expectedSdkNames = AGENT_TOOL_NAMES.map((n) => n.replace(/\./g, "_"));
      // 1. Create session registers all tools and writes file into worktree
      mode = "edit";
      const sub1 = await sessions.submitPrompt(s.id, BOB, "Edit app.txt");
      await waitFor(async () => (await sessions.getSession(s.id)).runs[0]?.status === "finished");
      assert.deepEqual(createdToolNames[0], expectedSdkNames);
      const snap1 = await sessions.getSession(s.id);
      assert.equal(
        await fs.promises.readFile(path.join(snap1.runs[0]!.worktreePath!, "app.txt"), "utf8"),
        "from-sdk-v1",
      );

      // 2. Resume session also registers all 11 tools
      await adapter.runPrompt(
        {
          userId: BOB.githubId,
          authorLogin: BOB.login,
          credential: "bob-live-tok",
          sessionId: s.id,
          runId: sub1.run.id,
          attemptId: 2,
          worktreePath: snap1.runs[0]!.worktreePath,
          sdkSessionId: "sdk-resume-10",
          prompt: "Resume",
          history: [],
        },
        { onDelta: () => {} },
      );
      assert.deepEqual(resumedToolNames[0], expectedSdkNames);

      // 3. Startup failure consumed by SDK MUST still leave run `blocked` with redacted guidance
      mode = "startup-fail-swallowed";
      await sessions.submitPrompt(s.id, BOB, "Run build in broken container");
      await waitFor(async () => (await sessions.getSession(s.id)).runs[1]?.status === "blocked");
      const snap2 = await sessions.getSession(s.id);
      const blockedRun = snap2.runs[1]!;
      assert.equal(blockedRun.status, "blocked");
      assert.ok(blockedRun.errorMessage);
      assert.ok(blockedRun.errorMessage.includes("Next action:"));
      assert.ok(blockedRun.errorMessage.includes("[REDACTED]"));
      assert.ok(!blockedRun.errorMessage.includes("ghp_1234567890"));
    } finally {
      await sessions.dispose();
      await adapter.dispose();
      await memory.dispose();
      await identity.dispose();
    }
  });
});

test("Bob §6 offline workflow (Stop -> container disposal -> Resume without rewriting) and startup failure via createApp", async () => {
  await withTempRoot(async (rootDir) => {
    const worktreesDir = path.join(rootDir, "worktrees");
    const runner = createStandinDevContainerRunner();
    const app = createTestApp({
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        ARCHON_WORKTREES_DIR: worktreesDir,
      },
      devContainerRunner: runner,
    });
    await app.start();
    try {
      const session = await app.sessions.createSession(BOB, { title: "Bob Feature" });
      const submitted = await app.sessions.submitPrompt(
        session.id,
        BOB,
        '[fixture:workspace-interruptible] path="src/bob.txt" content="bob-surviving-edit"',
      );

      // Wait until the first container is active
      await waitFor(() => runner.activeContainers.length === 1);
      const firstContainer = runner.createdContainers[0]!;

      // Bob clicks Stop -> container must be removed and run must be stopped
      await app.sessions.stopRun(session.id, submitted.run.id, BOB);
      await waitFor(async () => {
        const snap = await app.sessions.getSession(session.id);
        return snap.runs[0]?.status === "stopped" && runner.activeContainers.length === 0;
      });
      assert.ok(runner.removedContainers.includes(firstContainer));

      // Bob clicks Resume -> fresh container verifies surviving edit WITHOUT rewriting
      await app.sessions.resumeRun(session.id, submitted.run.id, BOB);
      await waitFor(async () => {
        const snap = await app.sessions.getSession(session.id);
        return snap.runs[0]?.status === "finished";
      });

      const finalSnap = await app.sessions.getSession(session.id);
      const finalRun = finalSnap.runs[0]!;
      assert.equal(finalRun.status, "finished");
      assert.equal(runner.createdContainers.length, 2);
      assert.notEqual(runner.createdContainers[0], runner.createdContainers[1]);
      assert.equal(runner.activeContainers.length, 0);
      assert.equal(
        await fs.promises.readFile(path.join(finalRun.worktreePath!, "src", "bob.txt"), "utf8"),
        "bob-surviving-edit",
      );
      const assistantTurn = finalSnap.turns.find((t) => t.id === finalRun.assistantTurnId)!;
      assert.match(assistantTurn.content, /Resumed without rewriting/);
      assert.match(assistantTurn.content, /PASS src\/bob\.txt/);
    } finally {
      await app.stop();
    }

    // Separate app with failing startup runner: [fixture:workspace-startup-fail] -> blocked
    const failingRunner = createStandinDevContainerRunner({ failStartup: true });
    const blockedApp = createTestApp({
      env: {
        HOST: "127.0.0.1",
        PORT: "0",
        ARCHON_WORKTREES_DIR: worktreesDir,
      },
      devContainerRunner: failingRunner,
    });
    await blockedApp.start();
    try {
      const session = await blockedApp.sessions.createSession(BOB, { title: "Blocked Run" });
      await blockedApp.sessions.submitPrompt(session.id, BOB, "[fixture:workspace-startup-fail]");
      await waitFor(async () => {
        const snap = await blockedApp.sessions.getSession(session.id);
        return snap.runs[0]?.status === "blocked";
      });
      const snap = await blockedApp.sessions.getSession(session.id);
      assert.equal(snap.runs[0]?.status, "blocked");
      assert.match(snap.runs[0]?.errorMessage ?? "", /Next action:/);
      assert.equal(failingRunner.createdContainers.length, 0);
    } finally {
      await blockedApp.stop();
    }
  });
});

test("C-02 worktreePath persistence round-trip, recovery without resetting edits, and containment validation on reuse", async () => {
  await withTempRoot(async (rootDir) => {
    const worktreesDir = path.join(rootDir, "worktrees");
    const savedRecords = new Map<string, PersistedSessionRecord>();

    const mockPersistence: SessionPersistence = {
      mode: "postgres",
      async migrate() {},
      async loadAll() {
        return {
          nextOrder: savedRecords.size,
          sessions: [...savedRecords.values()].map((r) => structuredClone(r)),
        };
      },
      async saveSession(session) {
        savedRecords.set(session.id, structuredClone(session));
      },
      async dispose() {},
    };

    const runner1 = createStandinDevContainerRunner();
    const adapter1 = createOfflineCopilotAdapter();
    const store1 = createTestSessionStore({
      adapter: adapter1,
      persistence: mockPersistence,
      worktreesDir,
    });
    const mem1 = createTestMemoryStore();
    const tools1 = createAgentTools({
      sessions: store1,
      memory: mem1,
      devContainerRunner: runner1,
    });
    adapter1.setToolProvider?.(tools1.createToolSet);

    let sessionId: string;
    let runId: string;
    let persistedWorktreePath: string;
    try {
      const s = await store1.createSession(ALICE, { title: "Recoverable Worktree" });
      sessionId = s.id;
      const sub = await store1.submitPrompt(
        s.id,
        ALICE,
        '[fixture:workspace-interruptible] path="notes/alice.txt" content="alice-persisted-edit"',
      );
      runId = sub.run.id;
      await waitFor(() => runner1.activeContainers.length === 1);
      const midSnap = await store1.getSession(s.id);
      persistedWorktreePath = midSnap.runs[0]!.worktreePath!;
      assert.ok(persistedWorktreePath);
      assert.equal(
        await fs.promises.readFile(path.join(persistedWorktreePath, "notes", "alice.txt"), "utf8"),
        "alice-persisted-edit",
      );
    } finally {
      await store1.dispose();
      await adapter1.dispose();
      await mem1.dispose();
    }

    // Verify persisted record has worktreePath and status "running" (simulating abrupt crash)
    const saved = savedRecords.get(sessionId)!;
    assert.equal(saved.runs[0]!.worktreePath, persistedWorktreePath);
    saved.runs[0]!.status = "running";

    // Reopen on store2 and recover(): interrupted running run requeues with preserved worktreePath & edits
    const runner2 = createStandinDevContainerRunner();
    const adapter2 = createOfflineCopilotAdapter();
    const store2 = createTestSessionStore({
      adapter: adapter2,
      persistence: mockPersistence,
      worktreesDir,
    });
    const mem2 = createTestMemoryStore();
    const tools2 = createAgentTools({
      sessions: store2,
      memory: mem2,
      devContainerRunner: runner2,
    });
    adapter2.setToolProvider?.(tools2.createToolSet);

    try {
      await store2.recover();
      await waitFor(async () => {
        const snap = await store2.getSession(sessionId);
        return snap.runs[0]?.status === "finished";
      });
      const recoveredSnap = await store2.getSession(sessionId);
      const recoveredRun = recoveredSnap.runs[0]!;
      assert.equal(recoveredRun.id, runId);
      assert.equal(recoveredRun.authorId, ALICE.githubId);
      assert.equal(recoveredRun.worktreePath, persistedWorktreePath);
      assert.equal(
        await fs.promises.readFile(path.join(persistedWorktreePath, "notes", "alice.txt"), "utf8"),
        "alice-persisted-edit",
      );
      const turn = recoveredSnap.turns.find((t) => t.id === recoveredRun.assistantTurnId)!;
      assert.match(turn.content, /Resumed without rewriting/);
      assert.match(turn.content, /PASS notes\/alice\.txt/);
    } finally {
      await store2.dispose();
      await adapter2.dispose();
      await mem2.dispose();
    }
  });
});
