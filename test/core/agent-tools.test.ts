import assert from "node:assert/strict";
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

test("C-06 + C-03 live SDK registration: registers all 8 tools on createSession and resumeSession with per-author isolation after turn handoff", async () => {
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
    authMode: "standin",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
    cookieSecret: "test-secret-sdk-tools",
  });
  await identity.migrate();
  await identity.setCredential(ALICE.githubId, "copilotToken", "alice-live-tok");
  await identity.setCredential(BOB.githubId, "copilotToken", "bob-live-tok");

  const adapter = createCopilotAdapter({ mode: "live", clientFactory });
  const sessions = createSessionStore({ adapter, identity });
  const memory = createMemoryStore();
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
    const registeredNames = (createdConfigs[0]!.config.tools ?? []).map((t: Tool<unknown>) => t.name);
    assert.deepEqual(registeredNames, [...AGENT_TOOL_NAMES]);

    // Verify resumeSession path also receives all 8 bound tools on Alice's client even after Bob claims turn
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
    assert.deepEqual(resumedNames, [...AGENT_TOOL_NAMES]);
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

  const adapter = createCopilotAdapter({
    mode: "offline",
    offlineScript: () => ({
      chunks: ["working..."],
      beforeChunk: async () => {
        await runBlocked;
      },
    }),
  });
  const sessions = createSessionStore({ adapter });
  const memory = createMemoryStore();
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

  const adapter = createCopilotAdapter({
    mode: "offline",
    offlineScript: () => ({
      chunks: ["streaming..."],
      beforeChunk: async () => {
        await runBlocked;
      },
    }),
  });
  const sessions = createSessionStore({ adapter });
  const memory = createMemoryStore();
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
  const app = createApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_AUTH_MODE: "standin",
      ARCHON_GITHUB_MODE: "standin",
      ARCHON_ADMITTED_GITHUB_IDS: "1001,1002",
      ARCHON_OWNER_GITHUB_ID: "1001",
      ARCHON_COPILOT_MODE: "offline",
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
