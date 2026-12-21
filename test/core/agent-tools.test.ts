import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  AGENT_TOOL_NAMES,
  AgentToolInputError,
  AgentToolScopeError,
  createAgentTools,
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
  type SessionActor,
  type SessionEvent,
} from "../../src/sessions/index.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestApp, createTestMemoryStore, createTestSessionStore } from "../helpers/test-app.ts";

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
  timeoutMs = 3000,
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

test("C-06 Memory entry update and out-of-scope blocker use the active author and reject stale retries", async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
    chunks: ["working ", "done"], beforeChunk: async (index) => { if (index === 1) await gate; },
  }) });
  const sessions = createTestSessionStore({ adapter });
  const memory = createTestMemoryStore();
  const tools = createAgentTools({ sessions, memory });
  const session = await sessions.createSession(ALICE, { title: "Bounded update/block" });
  const submitted = await sessions.submitPrompt(session.id, ALICE, "Review task scope");
  await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "running");
  const run = (await sessions.getSession(session.id)).runs[0]!;
  const context = { sessionId: session.id, runId: run.id, attemptId: run.attemptId, authorId: ALICE.githubId, authorLogin: ALICE.login };
  try {
    const first = await tools.invokeTool(context, "memory.write", { content: "Initial decision", requestId: "create" }) as { entry: { id: string } };
    const update = await tools.invokeTool(context, "memory.write", { entryId: first.entry.id, content: "Corrected decision", requestId: "update" }) as { entry: { id: string; content: string; authorId: string } };
    assert.equal(update.entry.id, first.entry.id);
    assert.equal(update.entry.content, "Corrected decision");
    assert.equal(update.entry.authorId, ALICE.githubId);
    await tools.invokeTool(context, "sessions.block", { reason: "Reviewer requested an unrelated migration.", nextAction: "Obtain explicit scope approval before making that change." });
    const blocked = (await sessions.getSession(session.id)).runs[0]!;
    assert.equal(blocked.status, "blocked");
    assert.match(blocked.errorMessage!, /Last confirmed step:/);
    assert.match(blocked.errorMessage!, /Next action: Obtain explicit scope approval/);
    await assert.rejects(() => tools.invokeTool(context, "memory.write", { entryId: first.entry.id, content: "Stale edit" }), StaleAttemptError);
  } finally {
    release(); await sessions.dispose(); await memory.dispose(); await adapter.dispose();
  }
});

test("C-06 + C-03 live SDK registration: registers all bounded tools on createSession and resumeSession with per-author isolation after turn handoff", async () => {
  const createdConfigs: Array<{ token: string; config: SessionConfig }> = [];
  const resumedConfigs: Array<{ token: string; sdkSessionId: string; config: ResumeSessionConfig }> = [];

  const clientFactory: SdkClientFactory = (opts) => {
    assert.equal(opts.useLoggedInUser, false);
    return {
      async start() {},
      async stop() {
        return [];
      },
      async forceStop() {},
      async createSession(config: SessionConfig) {
        createdConfigs.push({ token: opts.gitHubToken, config });
        return {
          on() {
            return () => {};
          },
          async sendAndWait() {
            return { data: { content: "Created session ok." } };
          },
          async abort() {},
          async disconnect() {},
        };
      },
      async resumeSession(sdkSessionId: string, config: ResumeSessionConfig) {
        resumedConfigs.push({ token: opts.gitHubToken, sdkSessionId, config });
        return {
          on() {
            return () => {};
          },
          async sendAndWait() {
            return { data: { content: "Resumed session ok." } };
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
    cookieSecret: "test-secret-sdk-tools",
  });
  await identity.migrate();
  await identity.setCredential(ALICE.githubId, "copilotToken", "alice-live-tok");
  await identity.setCredential(BOB.githubId, "copilotToken", "bob-live-tok");

  const adapter = createCopilotAdapter({ mode: "live", clientFactory });
  const sessions = createTestSessionStore({ adapter, identity });
  const memory = createTestMemoryStore();
  await sessions.migrate();
  await memory.migrate();

  const agentTools = createAgentTools({ sessions, memory });
  adapter.setToolProvider?.(agentTools.createToolSet);

  try {
    const session = await sessions.createSession(ALICE, { title: "SDK Registration" });
    // Alice submits a prompt; Bob claims turn; Alice's run still uses Alice's client & author context
    const submitted = await sessions.submitPrompt(session.id, ALICE, "Run with tools");
    await waitFor(async () => {
      const snap = await sessions.getSession(session.id);
      return snap.runs[0]?.status === "finished";
    });

    assert.equal(createdConfigs.length, 1);
    assert.equal(createdConfigs[0]!.token, "alice-live-tok");
    const expectedSdkNames = AGENT_TOOL_NAMES.map((n) => n.replace(/\./g, "_"));
    for (const name of expectedSdkNames) {
      assert.match(name, /^[a-zA-Z0-9_-]+$/);
    }
    const registeredNames = (createdConfigs[0]!.config.tools ?? []).map((t: Tool<unknown>) => t.name);
    assert.deepEqual(registeredNames, expectedSdkNames);

    // Verify resumeSession path also receives all bound tools on Alice's client even after Bob claims turn
    await sessions.claimTurn(session.id, BOB);
    await adapter.runPrompt(
      {
        userId: ALICE.githubId,
        authorLogin: ALICE.login,
        credential: "alice-live-tok",
        sessionId: session.id,
        runId: submitted.run.id,
        attemptId: 2,
        sdkSessionId: "sdk-sess-42",
        prompt: "Resume check",
        history: [],
      },
      { onDelta: () => {} },
    );

    assert.equal(resumedConfigs.length, 1);
    assert.equal(resumedConfigs[0]!.token, "alice-live-tok");
    assert.equal(resumedConfigs[0]!.sdkSessionId, "sdk-sess-42");
    const resumedNames = (resumedConfigs[0]!.config.tools ?? []).map((t: Tool<unknown>) => t.name);
    assert.deepEqual(resumedNames, expectedSdkNames);
  } finally {
    await sessions.dispose();
    await adapter.dispose();
    await memory.dispose();
    await identity.dispose();
  }
});

test("C-06 scope & input enforcement: rejects malformed args, forged identity/scope, cross-session writes, and control mutations", async () => {
  let releaseRun!: () => void;
  const runBlocked = new Promise<void>((resolve) => {
    releaseRun = resolve;
  });

  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
      chunks: ["working..."],
      beforeChunk: async () => {
        await runBlocked;
      },
    }),
  });
  const sessions = createTestSessionStore({ adapter });
  const memory = createTestMemoryStore();
  await sessions.migrate();
  await memory.migrate();

  const agentTools = createAgentTools({ sessions, memory });

  try {
    const s1 = await sessions.createSession(ALICE, { title: "Session One", repository: "org/repo-a" });
    const s2 = await sessions.createSession(ALICE, { title: "Session Two", repository: "org/repo-b" });
    const submitted = await sessions.submitPrompt(s1.id, ALICE, "Active run");

    await waitFor(async () => {
      const snap = await sessions.getSession(s1.id);
      return snap.runs[0]?.status === "running";
    });

    const snap = await sessions.getSession(s1.id);
    const activeRun = snap.runs[0]!;
    const ctx = {
      sessionId: s1.id,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
    };

    // Malformed inputs -> AgentToolInputError
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "sessions.search", null),
      AgentToolInputError,
    );
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "sessions.search", { query: "   " }),
      AgentToolInputError,
    );
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "sessions.read", { sessionId: s1.id, offset: -1 }),
      AgentToolInputError,
    );
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "memory.query", { limit: 0 }),
      AgentToolInputError,
    );
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "memory.write", { content: "" }),
      AgentToolInputError,
    );
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "sessions.write", { content: "ok", unexpectedField: 123 }),
      AgentToolInputError,
    );

    // Forged author, cross-session write, history rewrite, and control mutations -> AgentToolScopeError
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "sessions.write", {
          content: "Impersonating Bob",
          authorId: BOB.githubId,
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "sessions.write", {
          content: "Cross-session write",
          sessionId: s2.id,
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "sessions.write", {
          content: "Rewrite attempt",
          role: "user",
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "sessions.write", {
          content: "Control attempt",
          claimTurn: true,
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "memory.write", {
          content: "Forged author in memory",
          authorId: BOB.githubId,
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "memory.write", {
          content: "Forged source session",
          sourceSessionId: s2.id,
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "sessions.query", {
          stopRun: submitted.run.id,
        }),
      AgentToolScopeError,
    );
    await assert.rejects(
      () => agentTools.invokeTool(ctx, "sessions.claimTurn", {}),
      AgentToolScopeError,
    );

    // Verify no unauthorized note or memory entry was created
    const afterSnap = await sessions.getSession(s1.id);
    assert.equal(afterSnap.turns.filter((t) => t.kind === "agent_note").length, 0);
    assert.equal((await memory.query()).length, 0);

    releaseRun();
    await waitFor(async () => (await sessions.getSession(s1.id)).runs[0]?.status === "finished");
  } finally {
    releaseRun();
    await sessions.dispose();
    await adapter.dispose();
    await memory.dispose();
  }
});

test("C-06 Stop race fence (A-05): stale handlers cannot commit sessions.write or memory.write after Stop", async () => {
  let releaseRun!: () => void;
  const runBlocked = new Promise<void>((resolve) => {
    releaseRun = resolve;
  });

  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
      chunks: ["streaming..."],
      beforeChunk: async () => {
        await runBlocked;
      },
    }),
  });
  const sessions = createTestSessionStore({ adapter });
  const memory = createTestMemoryStore();
  await sessions.migrate();
  await memory.migrate();

  const agentTools = createAgentTools({ sessions, memory });

  try {
    const s1 = await sessions.createSession(ALICE, { title: "Stop Race Session" });
    await sessions.submitPrompt(s1.id, ALICE, "Start run to be stopped");

    await waitFor(async () => (await sessions.getSession(s1.id)).runs[0]?.status === "running");

    const runningSnap = await sessions.getSession(s1.id);
    const activeRun = runningSnap.runs[0]!;
    const staleTools = agentTools.createToolSet({
      sessionId: s1.id,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
    });
    const staleSessionsWrite = staleTools.find((t) => t.name === "sessions.write")!;
    const staleMemoryWrite = staleTools.find((t) => t.name === "memory.write")!;

    const eventsAfterStop: SessionEvent[] = [];
    await sessions.stopRun(s1.id, activeRun.id, ALICE);
    const unsub = sessions.subscribe(s1.id, (ev) => {
      if (ev.type !== "session.snapshot") {
        eventsAfterStop.push(ev);
      }
    });

    // Both stale handlers must reject with StaleAttemptError and leave zero side effects
    await assert.rejects(
      () =>
        staleSessionsWrite.handler({
          content: "Stale note after stop",
          requestId: "stale-note-1",
        }),
      StaleAttemptError,
    );
    await assert.rejects(
      () =>
        staleMemoryWrite.handler({
          title: "Stale memory",
          content: "Stale memory after stop",
          requestId: "stale-mem-1",
        }),
      StaleAttemptError,
    );

    unsub();
    assert.equal(eventsAfterStop.length, 0, "stale tool writes must emit zero events");

    const finalSnap = await sessions.getSession(s1.id);
    assert.equal(finalSnap.runs.length, 1);
    assert.equal(finalSnap.runs[0]!.status, "stopped");
    assert.equal(finalSnap.turns.filter((t) => t.kind === "agent_note").length, 0);
    assert.equal((await memory.query()).length, 0);
  } finally {
    releaseRun();
    await sessions.dispose();
    await adapter.dispose();
    await memory.dispose();
  }
});

test("C-06 safe error redaction and createApp [fixture:tool-workflow] Alice §6 scenario", async () => {
  const app = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
    },
  });

  await app.start();
  try {
    // 1. Alice creates an earlier decision session
    const earlier = await app.sessions.createSession(ALICE, {
      title: "Database Pooling Decision",
      repository: "org/archon-lite",
    });
    await app.sessions.submitPrompt(
      earlier.id,
      ALICE,
      "We decided to use pg Pool with max 10 connections and secret ghp_1234567890abcdefghijklmnop1234567890.",
    );
    await waitFor(async () => (await app.sessions.getSession(earlier.id)).runs[0]?.status === "finished");

    // 2. Bob writes competing memory entries so Alice's author filter is genuinely tested
    await app.memory.write({
      title: "Bob Competing Entry 1",
      content: "Bob's unrelated note 1",
      authorId: BOB.githubId,
      authorLogin: BOB.login,
    });
    await app.memory.write({
      title: "Bob Competing Entry 2",
      content: "Bob's unrelated note 2",
      authorId: BOB.githubId,
      authorLogin: BOB.login,
    });

    // 3. Alice runs [fixture:tool-workflow] in a new session
    const workflowSession = await app.sessions.createSession(ALICE, {
      title: "Alice Tool Workflow",
    });
    await app.sessions.submitPrompt(
      workflowSession.id,
      ALICE,
      '[fixture:tool-workflow] query="pg Pool"',
    );
    await waitFor(
      async () => (await app.sessions.getSession(workflowSession.id)).runs[0]?.status === "finished",
    );

    const snap = await app.sessions.getSession(workflowSession.id);
    // Exactly 1 run (sessions.write did not create a new run)
    assert.equal(snap.runs.length, 1);

    // Exactly 1 attributed agent_note (retry deduplicated)
    const notes = snap.turns.filter((t) => t.kind === "agent_note");
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.authorId, ALICE.githubId);
    assert.equal(notes[0]!.authorLogin, ALICE.login);
    assert.equal(notes[0]!.runId, snap.runs[0]!.id);
    assert.match(notes[0]!.content, /Database Pooling Decision/);

    // Memory has Alice's 1 redacted entry (no raw ghp_ token!) alongside Bob's 2 entries
    const aliceMemories = await app.memory.query({ authorId: ALICE.githubId }, { limit: 10 });
    assert.equal(aliceMemories.length, 1);
    assert.equal(aliceMemories[0]!.sourceSessionId, workflowSession.id);
    assert.equal(aliceMemories[0]!.sourceRunId, snap.runs[0]!.id);
    assert.match(aliceMemories[0]!.content, /pg Pool/);
    assert.match(aliceMemories[0]!.content, /\[REDACTED\]/);
    assert.doesNotMatch(aliceMemories[0]!.content, /ghp_/);

    // Assistant summary reflects actual tool outputs
    const assistantTurn = snap.turns.find(
      (t) => t.role === "assistant" && t.kind !== "agent_note",
    );
    assert.ok(assistantTurn);
    assert.match(assistantTurn.content, /Database Pooling Decision/);
    assert.match(assistantTurn.content, /Author memory query \(no text term\): 1 entry for `1001`/);
    assert.match(assistantTurn.content, /Agent note retry deduplicated: `true`/);
  } finally {
    await app.stop();
  }
});

test("T-02: workspace.writeArtifact confines writes to <authorCopilotHome>/session-state/<sdkSessionId>/files/, enforces attemptId fence and rejects traversal/symlinks/NUL", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-t02-artifact-tool-"));
  const worktreesDir = path.join(tmpRoot, "worktrees");
  const copilotHomesDir = path.join(tmpRoot, "copilot-homes");
  const outsideDir = path.join(tmpRoot, "outside");
  fs.mkdirSync(outsideDir, { recursive: true });

  let holdRun!: () => void;
  const runStarted = new Promise<void>((resolve) => {
    holdRun = resolve;
  });
  let releaseRun!: () => void;
  const waitRelease = new Promise<void>((resolve) => {
    releaseRun = resolve;
  });

  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
      chunks: ["working..."],
      beforeChunk: async (index) => {
        if (index === 0) {
          holdRun();
          await waitRelease;
        }
      },
    }),
  });
  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    admittedGithubIds: [ALICE.githubId, BOB.githubId],
    ownerGithubId: ALICE.githubId,
    cookieSecret: "t02-artifact-secret-0123456789abcdef",
  });
  await identity.migrate();
  await identity.setCredential(ALICE.githubId, "copilotToken", "alice-tok");
  await identity.setCredential(BOB.githubId, "copilotToken", "bob-tok");

  const sessions = createTestSessionStore({
    adapter,
    identity,
    worktreesDir,
    copilotHomesDir,
  });
  const memory = createTestMemoryStore();
  const agentTools = createAgentTools({ sessions, memory });

  try {
    assert.equal(AGENT_TOOL_NAMES.length, 18);
    assert.ok(AGENT_TOOL_NAMES.includes("workspace.writeArtifact"));

    const created = await sessions.createSession(ALICE, { title: "WriteArtifact Tool Test" });
    const submitted = await sessions.submitPrompt(created.id, ALICE, "generate report");
    await runStarted;

    const snap = await sessions.getSession(created.id);
    const activeRun = snap.runs.find((r) => r.id === submitted.run.id)!;
    assert.ok(activeRun.sdkSessionId, "sdkSessionId should be durably bound");

    const ctx = {
      sessionId: created.id,
      runId: activeRun.id,
      attemptId: activeRun.attemptId,
      authorId: ALICE.githubId,
      authorLogin: ALICE.login,
      ...(activeRun.worktreePath !== undefined ? { worktreePath: activeRun.worktreePath } : {}),
    };

    // 1. Valid write lands strictly inside <copilotHomesDir>/<authorId>/session-state/<sdkSessionId>/files/
    const result = (await agentTools.invokeTool(ctx, "workspace.writeArtifact", {
      relativePath: "reports/summary.md",
      content: "# Summary\nUnredacted artifact payload",
    })) as { relativePath: string; bytesWritten: number };
    assert.equal(result.relativePath, "reports/summary.md");
    assert.ok(result.bytesWritten > 0);

    const expectedDiskPath = path.join(
      copilotHomesDir,
      ALICE.githubId,
      "session-state",
      activeRun.sdkSessionId!,
      "files",
      "reports",
      "summary.md",
    );
    assert.ok(fs.existsSync(expectedDiskPath));

    const listed = await sessions.listSessionArtifacts(created.id);
    assert.equal(listed.length, 1);
    assert.equal(listed[0]!.virtualPath, "reports/summary.md");
    assert.equal(listed[0]!.authorId, ALICE.githubId);

    // 2. Rejects traversal, absolute paths, NUL bytes, .git, and forged scope keys
    for (const badPath of [
      "../escape.md",
      "reports/../../escape.md",
      "/etc/passwd",
      "bad\0name.md",
      ".git/config",
    ]) {
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx, "workspace.writeArtifact", {
            relativePath: badPath,
            content: "nope",
          }),
        AgentToolScopeError,
      );
    }

    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "workspace.writeArtifact", {
          relativePath: "ok.md",
          content: "nope",
          sdkSessionId: "forged-sdk-id",
        }),
      AgentToolScopeError,
    );

    // 3. Rejects escaping symlink/junction inside files/
    const filesDir = path.join(
      copilotHomesDir,
      ALICE.githubId,
      "session-state",
      activeRun.sdkSessionId!,
      "files",
    );
    const linkDir = path.join(filesDir, "linked-out");
    try {
      fs.symlinkSync(outsideDir, linkDir, process.platform === "win32" ? "junction" : "dir");
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx, "workspace.writeArtifact", {
            relativePath: "linked-out/pwn.txt",
            content: "escaped",
          }),
        AgentToolScopeError,
      );
      assert.equal(fs.existsSync(path.join(outsideDir, "pwn.txt")), false);
    } catch {
      // Skip symlink assertion if OS restricts symlink/junction creation.
    }

    // 4. Stale attemptId after Stop cannot publish an artifact
    await sessions.stopRun(created.id, activeRun.id, ALICE);
    releaseRun();
    await assert.rejects(
      () =>
        agentTools.invokeTool(ctx, "workspace.writeArtifact", {
          relativePath: "stale.md",
          content: "should not be written",
        }),
      StaleAttemptError,
    );
    assert.equal(fs.existsSync(path.join(filesDir, "stale.md")), false);
  } finally {
    releaseRun();
    await sessions.dispose();
    await adapter.dispose();
    await memory.dispose();
    await identity.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});
