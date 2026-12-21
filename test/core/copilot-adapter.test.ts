import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AGENT_TOOL_NAMES, createAgentTools } from "../../src/agent-tools/index.ts";
import {
  CopilotAbortedError,
  CopilotAdapterError,
  CopilotAuthError,
  CopilotConfigurationError,
  CopilotDisposedError,
  CopilotSdkError,
  buildIsolatedCopilotEnv,
  createCopilotAdapter,
  ensureUserCopilotHome,
  redactSensitiveText,
  resolveAdapterConfigFromEnv,
  type LiveSdkClientOptions,
  type ResumeSessionConfig,
  type SdkClientLike,
  type SdkSessionLike,
  type SessionConfig,
} from "../../src/copilot-adapter/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";
import { RunOwnershipError, createSessionStore } from "../../src/sessions/index.ts";
import { HOSTILE_MARKDOWN_FIXTURE, createDeterministicScript, createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestMemoryStore } from "../helpers/test-app.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

test("offline test fixture adapter streams deterministic chunks without starting a live client", async () => {
  const adapter = createOfflineCopilotAdapter();

  assert.equal(adapter.mode, "offline");
  const deltas: string[] = [];
  let completed = false;

  await adapter.runPrompt(
    {
      userId: "1001",
      sessionId: "s-1",
      runId: "r-1",
      prompt: "Hello Archon-Lite",
      history: [],
    },
    {
      onDelta: (delta) => deltas.push(delta),
      onComplete: () => {
        completed = true;
      },
    },
  );

  assert.equal(completed, true);
  assert.ok(deltas.length >= 2, "expected multiple streamed chunks");
  assert.match(deltas.join(""), /Hello Archon-Lite/);

  await adapter.dispose();
});

test("deterministic offline fixtures support hostile Markdown and mid-run failure", async () => {
  const adapter = createOfflineCopilotAdapter();

  const markdownDeltas: string[] = [];
  await adapter.runPrompt(
    {
      userId: "1001",
      sessionId: "s-1",
      runId: "r-md",
      prompt: "[fixture:hostile-markdown]",
      history: [],
    },
    {
      onDelta: (delta) => markdownDeltas.push(delta),
    },
  );
  assert.equal(markdownDeltas.join(""), HOSTILE_MARKDOWN_FIXTURE);

  const failedDeltas: string[] = [];
  let capturedError: CopilotAdapterError | undefined;
  await assert.rejects(
    () =>
      adapter.runPrompt(
        {
          userId: "1001",
          sessionId: "s-1",
          runId: "r-fail",
          prompt: "[fixture:fail-mid-run]",
          history: [],
        },
        {
          onDelta: (delta) => failedDeltas.push(delta),
          onError: (err) => {
            capturedError = err;
          },
        },
      ),
    (err: unknown) => {
      assert.ok(err instanceof CopilotSdkError);
      assert.equal(err.code, "SDK_ERROR");
      assert.doesNotMatch(err.safeMessage, /ghp_/);
      return true;
    },
  );
  assert.ok(failedDeltas.length >= 1, "expected partial output before mid-run failure");
  assert.ok(capturedError instanceof CopilotSdkError);
});

test("injected deterministic script controls chunks and timing", async () => {
  const script = createDeterministicScript([
    { chunks: ["Part 1 ", "Part 2"] },
  ]);
  const adapter = createOfflineCopilotAdapter({ offlineScript: script,
  });

  const deltas: string[] = [];
  await adapter.runPrompt(
    {
      userId: "1001",
      sessionId: "s-2",
      runId: "r-2",
      prompt: "anything",
      history: [],
    },
    { onDelta: (delta) => deltas.push(delta) },
  );

  assert.deepEqual(deltas, ["Part 1 ", "Part 2"]);
});

test("resolveAdapterConfigFromEnv requires live mode in production without host token fallback", async () => {
  assert.throws(
    () => resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "invalid-mode" }),
    (err: unknown) => err instanceof CopilotConfigurationError && err.code === "INVALID_CONFIGURATION",
  );
  assert.throws(
    () => resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "offline" }),
    (err: unknown) => err instanceof CopilotConfigurationError && err.code === "INVALID_CONFIGURATION",
  );
  assert.deepEqual(resolveAdapterConfigFromEnv({}), { mode: "live" });
  assert.deepEqual(resolveAdapterConfigFromEnv({ ARCHON_AUTH_MODE: "device" }), { mode: "live" });
  assert.deepEqual(resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "live" }), { mode: "live" });

  // Live mode fails with CopilotAuthError when per-user credential is missing or blank
  let factoryCalled = false;
  const liveAdapter = createCopilotAdapter({
    mode: "live",
    clientFactory: () => {
      factoryCalled = true;
      throw new Error("Factory must not be called without a per-user credential");
    },
  });
  await assert.rejects(
    () =>
      liveAdapter.runPrompt(
        { userId: "1001", sessionId: "s-1", runId: "r-1", prompt: "hi", history: [] },
        { onDelta: () => {} },
      ),
    (err: unknown) =>
      err instanceof CopilotAuthError &&
      err.code === "AUTH_ERROR" &&
      err.safeMessage === "Copilot authorization failed",
  );
  await assert.rejects(
    () =>
      liveAdapter.runPrompt(
        { userId: "1001", credential: "   ", sessionId: "s-1", runId: "r-2", prompt: "hi", history: [] },
        { onDelta: () => {} },
      ),
    (err: unknown) =>
      err instanceof CopilotAuthError && err.safeMessage === "Copilot authorization failed",
  );
  assert.equal(factoryCalled, false);
  await liveAdapter.dispose();
});

test("live mode configures useLoggedInUser: false per user, streams deltas, wraps SDK errors, and disposes resources", async () => {
  const capturedOptions: LiveSdkClientOptions[] = [];
  let started = 0;
  let stopped = 0;
  let disconnected = 0;
  let shouldFailSend = false;

  const fakeClient: SdkClientLike = {
    async start() {
      started += 1;
    },
    async stop() {
      stopped += 1;
      return [];
    },
    async forceStop() {
      stopped += 1;
    },
    async createSession() {
      const handlers: Array<(event: { data: { deltaContent: string } }) => void> = [];
      const session: SdkSessionLike = {
        on(eventType, handler) {
          if (eventType === "assistant.message_delta") {
            handlers.push(handler as (event: { data: { deltaContent: string } }) => void);
          }
          return () => {};
        },
        async sendAndWait(options) {
          for (const h of handlers) {
            h({ data: { deltaContent: `Echo: ${options.prompt}` } });
          }
          if (shouldFailSend) {
            throw new Error("Upstream failed with token ghp_1234567890abcdefghijklmnop");
          }
          return undefined;
        },
        async abort() {},
        async disconnect() {
          disconnected += 1;
        },
      };
      return session;
    },
  };

  const adapter = createCopilotAdapter({
    mode: "live",
    clientFactory: (opts) => {
      capturedOptions.push(opts);
      return fakeClient;
    },
  });

  assert.equal(adapter.mode, "live");
  const deltas: string[] = [];
  await adapter.runPrompt(
    {
      userId: "1001",
      credential: "ghp_alice_test_token_111111111",
      sessionId: "s-live",
      runId: "r-1",
      prompt: "hi",
      history: [],
    },
    { onDelta: (d) => deltas.push(d) },
  );

  assert.equal(capturedOptions.length, 1);
  assert.equal(capturedOptions[0]?.useLoggedInUser, false);
  assert.equal(capturedOptions[0]?.gitHubToken, "ghp_alice_test_token_111111111");
  assert.equal(started, 1);
  assert.equal(disconnected, 1);
  assert.deepEqual(deltas, ["Echo: hi"]);

  // Failure path: typed error with redacted message, session still disconnected
  shouldFailSend = true;
  await assert.rejects(
    () =>
      adapter.runPrompt(
        {
          userId: "1001",
          credential: "ghp_alice_test_token_111111111",
          sessionId: "s-live",
          runId: "r-2",
          prompt: "boom",
          history: [],
        },
        { onDelta: () => {} },
      ),
    (err: unknown) => {
      assert.ok(err instanceof CopilotSdkError);
      assert.doesNotMatch(err.safeMessage, /ghp_1234567890/);
      assert.match(err.safeMessage, /\[REDACTED\]/);
      return true;
    },
  );
  assert.equal(disconnected, 2);

  // Dispose stops client and blocks subsequent runs
  await adapter.dispose();
  assert.equal(stopped, 1);
  await adapter.dispose();
  assert.equal(stopped, 1, "dispose should be idempotent");

  await assert.rejects(
    () =>
      adapter.runPrompt(
        {
          userId: "1001",
          credential: "ghp_alice_test_token_111111111",
          sessionId: "s-live",
          runId: "r-3",
          prompt: "after dispose",
          history: [],
        },
        { onDelta: () => {} },
      ),
    (err: unknown) => err instanceof CopilotDisposedError && err.code === "ADAPTER_DISPOSED",
  );
});

test("live mode isolates concurrent per-user clients and rotates/retires only the affected user client", async () => {
  interface ClientRecord {
    token: string;
    started: number;
    stopped: number;
    prompts: string[];
  }
  const createdClients: ClientRecord[] = [];

  const adapter = createCopilotAdapter({
    mode: "live",
    clientFactory: (opts) => {
      assert.equal(opts.useLoggedInUser, false);
      const record: ClientRecord = {
        token: opts.gitHubToken,
        started: 0,
        stopped: 0,
        prompts: [],
      };
      createdClients.push(record);

      return {
        async start() {
          await new Promise((r) => setTimeout(r, 15));
          record.started += 1;
        },
        async stop() {
          record.stopped += 1;
          return [];
        },
        async forceStop() {
          record.stopped += 1;
        },
        async createSession() {
          const handlers: Array<(event: { data: { deltaContent: string } }) => void> = [];
          return {
            on(eventType, handler) {
              if (eventType === "assistant.message_delta") {
                handlers.push(handler as (event: { data: { deltaContent: string } }) => void);
              }
              return () => {};
            },
            async sendAndWait(options) {
              record.prompts.push(options.prompt);
              for (const h of handlers) {
                h({ data: { deltaContent: `[${record.token}] ${options.prompt}` } });
              }
              return undefined;
            },
            async abort() {},
            async disconnect() {},
          };
        },
      };
    },
  });

  // Concurrent calls: two for Alice (coalesced into 1 client) + one for Bob (isolated 2nd client)
  const alice1Deltas: string[] = [];
  const alice2Deltas: string[] = [];
  const bob1Deltas: string[] = [];

  await Promise.all([
    adapter.runPrompt(
      { userId: "1001", credential: "tok_alice_v1", sessionId: "s", runId: "r1", prompt: "a1", history: [] },
      { onDelta: (d) => alice1Deltas.push(d) },
    ),
    adapter.runPrompt(
      { userId: "1001", credential: "tok_alice_v1", sessionId: "s", runId: "r2", prompt: "a2", history: [] },
      { onDelta: (d) => alice2Deltas.push(d) },
    ),
    adapter.runPrompt(
      { userId: "1002", credential: "tok_bob_v1", sessionId: "s", runId: "r3", prompt: "b1", history: [] },
      { onDelta: (d) => bob1Deltas.push(d) },
    ),
  ]);

  assert.equal(createdClients.length, 2, "Alice's concurrent runs coalesce; Bob gets an isolated client");
  assert.deepEqual(alice1Deltas, ["[tok_alice_v1] a1"]);
  assert.deepEqual(alice2Deltas, ["[tok_alice_v1] a2"]);
  assert.deepEqual(bob1Deltas, ["[tok_bob_v1] b1"]);

  // Rotate Alice's credential -> retires ONLY Alice's v1 client before creating v2; Bob's v1 stays active
  const aliceV2Deltas: string[] = [];
  await adapter.runPrompt(
    { userId: "1001", credential: "tok_alice_v2", sessionId: "s", runId: "r4", prompt: "a3", history: [] },
    { onDelta: (d) => aliceV2Deltas.push(d) },
  );
  assert.equal(createdClients.length, 3);
  const aliceV1 = createdClients.find((c) => c.token === "tok_alice_v1")!;
  const bobV1 = createdClients.find((c) => c.token === "tok_bob_v1")!;
  const aliceV2 = createdClients.find((c) => c.token === "tok_alice_v2")!;
  assert.equal(aliceV1.stopped, 1, "Alice's old client must be retired on rotation");
  assert.equal(bobV1.stopped, 0, "Bob's client must remain untouched");
  assert.equal(aliceV2.stopped, 0);
  assert.deepEqual(aliceV2Deltas, ["[tok_alice_v2] a3"]);

  // Explicit retireUserClient(Alice) retires only Alice's v2 client; Bob keeps reusing bobV1
  await adapter.retireUserClient("1001");
  assert.equal(aliceV2.stopped, 1);
  assert.equal(bobV1.stopped, 0);

  const bob2Deltas: string[] = [];
  await adapter.runPrompt(
    { userId: "1002", credential: "tok_bob_v1", sessionId: "s", runId: "r5", prompt: "b2", history: [] },
    { onDelta: (d) => bob2Deltas.push(d) },
  );
  assert.equal(createdClients.length, 3, "Bob should still reuse his existing client");
  assert.deepEqual(bob2Deltas, ["[tok_bob_v1] b2"]);

  await adapter.dispose();
  assert.equal(bobV1.stopped, 1);
});

test("redactSensitiveText scrubs GitHub tokens and bearer credentials", () => {
  const raw = "Auth failed: Bearer secret-jwt-token and ghp_abcdefghijklmnopqrstuvwxyz123456 and github_pat_11ABCDEF_xyz";
  const redacted = redactSensitiveText(raw);
  assert.doesNotMatch(redacted, /secret-jwt-token/);
  assert.doesNotMatch(redacted, /ghp_/);
  assert.doesNotMatch(redacted, /github_pat_/);
  assert.match(redacted, /\[REDACTED\]/);
});

test("offline slow-stream is cancellable via AbortSignal and throws CopilotAbortedError", async () => {
  const adapter = createOfflineCopilotAdapter();
  const controller = new AbortController();
  const deltas: string[] = [];
  let completed = false;
  let capturedError: CopilotAdapterError | undefined;

  const startedAt = Date.now();
  await assert.rejects(
    () =>
      adapter.runPrompt(
        {
          userId: "1001",
          sessionId: "s-cancel",
          runId: "r-cancel",
          prompt: "[fixture:slow-stream] stop me",
          history: [],
          signal: controller.signal,
        },
        {
          onDelta: (delta) => {
            deltas.push(delta);
            if (deltas.length === 1) {
              controller.abort();
            }
          },
          onComplete: () => {
            completed = true;
          },
          onError: (err) => {
            capturedError = err;
          },
        },
      ),
    (err: unknown) => err instanceof CopilotAbortedError && err.code === "ABORTED",
  );
  const elapsedMs = Date.now() - startedAt;

  assert.equal(deltas.length, 1);
  assert.equal(completed, false);
  assert.ok(capturedError instanceof CopilotAbortedError);
  assert.ok(elapsedMs < 400, `expected prompt cancellation, got ${elapsedMs}ms`);

  // Pre-aborted signal fails immediately without emitting chunks
  const preAborted = new AbortController();
  preAborted.abort();
  const preDeltas: string[] = [];
  await assert.rejects(
    () =>
      adapter.runPrompt(
        {
          userId: "1001",
          sessionId: "s-cancel",
          runId: "r-pre",
          prompt: "hello",
          history: [],
          signal: preAborted.signal,
        },
        { onDelta: (d) => preDeltas.push(d) },
      ),
    (err: unknown) => err instanceof CopilotAbortedError && err.code === "ABORTED",
  );
  assert.equal(preDeltas.length, 0);
});

test("offline waiting fixture emits a question via onQuestion and continues when answered", async () => {
  const adapter = createOfflineCopilotAdapter();
  const initialDeltas: string[] = [];
  const questions: string[] = [];
  let completedFirst = false;

  await adapter.runPrompt(
    {
      userId: "1001",
      sessionId: "s-wait",
      runId: "r-wait",
      prompt: "[fixture:waiting] deploy release",
      history: [],
    },
    {
      onDelta: (d) => initialDeltas.push(d),
      onQuestion: (q) => questions.push(q),
      onComplete: () => {
        completedFirst = true;
      },
    },
  );

  assert.ok(initialDeltas.length >= 1);
  assert.equal(questions.length, 1);
  assert.ok(questions[0]!.length > 0);
  assert.equal(completedFirst, false);

  const continuationDeltas: string[] = [];
  let completedSecond = false;
  await adapter.runPrompt(
    {
      userId: "1001",
      sessionId: "s-wait",
      runId: "r-wait",
      prompt: "[fixture:waiting] deploy release",
      history: [],
      answer: "staging",
    },
    {
      onDelta: (d) => continuationDeltas.push(d),
      onQuestion: () => {
        assert.fail("should not ask again once answered");
      },
      onComplete: () => {
        completedSecond = true;
      },
    },
  );

  assert.equal(completedSecond, true);
  assert.match(continuationDeltas.join(""), /staging/);
});

test("live SDK completion can take longer than 60 seconds without the SDK default idle timeout", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started!: () => void;
  const sending = new Promise<void>((resolve) => { started = resolve; });
  const adapter = createCopilotAdapter({
    mode: "live",
    clientFactory: () => ({
      async start() {}, async stop() { return []; }, async forceStop() {},
      async createSession() {
        return {
          on() { return () => {}; }, async abort() {}, async disconnect() {},
          sendAndWait(_options, timeoutMs) {
            const result = new Promise<{ data: { content: string } }>((resolve, reject) => {
              const timeout = timeoutMs ?? 60_000;
              if (Number.isFinite(timeout)) setTimeout(() => reject(new Error("SDK idle timeout")), timeout);
              setTimeout(() => resolve({ data: { content: "S6-DONE-X" } }), 75_000);
            });
            started();
            return result;
          },
        };
      },
    }),
  });
  const output: string[] = [];
  try {
    const running = adapter.runPrompt({
      userId: "1001", credential: "test-long-running-credential",
      sessionId: "long-idle-session", runId: "long-idle-run", prompt: "work for 75 seconds", history: [],
    }, { onDelta: (delta) => { output.push(delta); } });
    await sending;
    t.mock.timers.tick(75_000);
    await running;
    assert.deepEqual(output, ["S6-DONE-X"]);
  } finally { await adapter.dispose(); }
});

test("live mode forwards AbortSignal cancellation to session.abort() and disconnects", async () => {
  let abortCalled = 0;
  let disconnected = 0;

  const fakeClient: SdkClientLike = {
    async start() {},
    async stop() {
      return [];
    },
    async forceStop() {},
    async createSession() {
      let rejectSend!: (err: Error) => void;
      const session: SdkSessionLike = {
        on() {
          return () => {};
        },
        sendAndWait() {
          return new Promise((_resolve, reject) => {
            rejectSend = reject;
          });
        },
        async abort() {
          abortCalled += 1;
          rejectSend(new Error("aborted by sdk"));
        },
        async disconnect() {
          disconnected += 1;
        },
      };
      return session;
    },
  };

  const adapter = createCopilotAdapter({
    mode: "live",
    clientFactory: () => fakeClient,
  });

  const controller = new AbortController();
  const runPromise = adapter.runPrompt(
    {
      userId: "1001",
      credential: "ghp_alice_abort_token_111111",
      sessionId: "s-live-abort",
      runId: "r-live-abort",
      prompt: "long work",
      history: [],
      signal: controller.signal,
    },
    { onDelta: () => {} },
  );

  setTimeout(() => controller.abort(), 15);

  await assert.rejects(
    () => runPromise,
    (err: unknown) => err instanceof CopilotAbortedError && err.code === "ABORTED",
  );
  assert.equal(abortCalled, 1);
  assert.equal(disconnected, 1);
  await adapter.dispose();
});

test("T-01: per-user COPILOT_HOME isolation, stripped host env, configDirectory, and fail-closed unsafe homes", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-t01-homes-"));
  const copilotHomesDir = path.join(tmpRoot, "copilot-homes");
  const createdClientOpts: LiveSdkClientOptions[] = [];
  const createdSessionConfigs: SessionConfig[] = [];
  const resumedSessionConfigs: ResumeSessionConfig[] = [];

  const adapter = createCopilotAdapter({
    mode: "live",
    copilotHomesDir,
    baseEnv: {
      PATH: process.env.PATH ?? "/usr/bin",
      GH_TOKEN: "ghp_host_secret_must_strip",
      GITHUB_TOKEN: "ghp_host_secret_2_must_strip",
      GITHUB_PAT: "github_pat_host_must_strip",
      COPILOT_GITHUB_TOKEN: "gho_host_must_strip",
      COPILOT_GH_ACCOUNT_PRIMARY: "host-account",
      ARCHON_COPILOT_TOKEN: "ghp_legacy_shared",
      SAFE_KEEP: "keep-me",
    },
    clientFactory: (opts) => {
      createdClientOpts.push(opts);
      return {
        async start() {},
        async stop() {
          return [];
        },
        async forceStop() {},
        async createSession(config) {
          createdSessionConfigs.push(config);
          return {
            sessionId: `sdk-sess-${createdSessionConfigs.length}`,
            on() {
              return () => {};
            },
            async sendAndWait() {
              return { data: { content: "ok" } };
            },
            async abort() {},
            async disconnect() {},
          };
        },
        async resumeSession(_sessionId, config) {
          resumedSessionConfigs.push(config);
          return {
            sessionId: _sessionId,
            on() {
              return () => {};
            },
            async sendAndWait() {
              return { data: { content: "resumed ok" } };
            },
            async abort() {},
            async disconnect() {},
          };
        },
      };
    },
  });

  try {
    await adapter.runPrompt(
      {
        userId: "1001",
        credential: "gho_alice_live_token_111111",
        sessionId: "s-1",
        runId: "r-1",
        worktreePath: path.join(tmpRoot, "wt-alice"),
        prompt: "hello alice",
        history: [],
      },
      { onDelta: () => {} },
    );

    await adapter.runPrompt(
      {
        userId: "1002",
        credential: "gho_bob_live_token_222222",
        sessionId: "s-1",
        runId: "r-2",
        sdkSessionId: "sdk-sess-bob",
        worktreePath: path.join(tmpRoot, "wt-bob"),
        prompt: "hello bob",
        history: [],
      },
      { onDelta: () => {} },
    );

    assert.equal(createdClientOpts.length, 2);
    const aliceOpts = createdClientOpts[0]!;
    const bobOpts = createdClientOpts[1]!;

    assert.equal(aliceOpts.useLoggedInUser, false);
    assert.equal(bobOpts.useLoggedInUser, false);
    assert.equal(aliceOpts.gitHubToken, "gho_alice_live_token_111111");
    assert.equal(bobOpts.gitHubToken, "gho_bob_live_token_222222");
    assert.notEqual(aliceOpts.copilotHome, bobOpts.copilotHome);
    assert.equal(path.basename(aliceOpts.copilotHome), "1001");
    assert.equal(path.basename(bobOpts.copilotHome), "1002");
    assert.ok(fs.existsSync(aliceOpts.copilotHome));
    assert.ok(fs.existsSync(bobOpts.copilotHome));

    if (process.platform !== "win32") {
      assert.equal(fs.statSync(aliceOpts.copilotHome).mode & 0o777, 0o700);
      assert.equal(fs.statSync(bobOpts.copilotHome).mode & 0o777, 0o700);
    }

    // Clean env checks
    for (const opts of [aliceOpts, bobOpts]) {
      assert.equal(opts.env.COPILOT_HOME, opts.copilotHome);
      assert.equal(opts.env.HOME, opts.copilotHome);
      assert.equal(opts.env.SAFE_KEEP, "keep-me");
      assert.equal(opts.env.GH_TOKEN, undefined);
      assert.equal(opts.env.GITHUB_TOKEN, undefined);
      assert.equal(opts.env.GITHUB_PAT, undefined);
      assert.equal(opts.env.COPILOT_GITHUB_TOKEN, undefined);
      assert.equal(opts.env.COPILOT_GH_ACCOUNT_PRIMARY, undefined);
      assert.equal(opts.env.ARCHON_COPILOT_TOKEN, undefined);
    }

    // configDirectory passed on both createSession and resumeSession
    assert.equal(createdSessionConfigs[0]!.configDirectory, aliceOpts.copilotHome);
    assert.equal(resumedSessionConfigs[0]!.configDirectory, bobOpts.copilotHome);

    // Unsafe home setups fail closed
    assert.throws(
      () => ensureUserCopilotHome(copilotHomesDir, "../escape"),
      CopilotConfigurationError,
    );
    const badFileHome = path.join(copilotHomesDir, "9999");
    fs.writeFileSync(badFileHome, "not-a-directory", "utf8");
    assert.throws(
      () => ensureUserCopilotHome(copilotHomesDir, "9999"),
      CopilotConfigurationError,
    );

    const directEnv = buildIsolatedCopilotEnv(aliceOpts.copilotHome, {
      GH_TOKEN: "secret",
      COPILOT_GH_ACCOUNT_TEST: "secret",
      KEEP_VAR: "yes",
    });
    assert.equal(directEnv.GH_TOKEN, undefined);
    assert.equal(directEnv.COPILOT_GH_ACCOUNT_TEST, undefined);
    assert.equal(directEnv.KEEP_VAR, "yes");
    assert.equal(directEnv.COPILOT_HOME, aliceOpts.copilotHome);
  } finally {
    await adapter.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("T-01: live 401/403/expired errors map to redacted CopilotAuthError, retire only that user, and allow replacement token while Bob keeps working", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-t01-auth-"));
  const stopCounts = new Map<string, number>();
  let aliceFailMode: "none" | "401" | "session_error_403" = "none";
  let bobClientCreates = 0;

  const adapter = createCopilotAdapter({
    mode: "live",
    copilotHomesDir: path.join(tmpRoot, "copilot-homes"),
    clientFactory: (opts) => {
      const token = opts.gitHubToken;
      if (token.includes("bob")) {
        bobClientCreates += 1;
      }
      return {
        async start() {},
        async stop() {
          stopCounts.set(token, (stopCounts.get(token) ?? 0) + 1);
          return [];
        },
        async forceStop() {},
        async createSession() {
          let errorHandler: ((ev: { data: { message: string } }) => void) | undefined;
          return {
            sessionId: `sdk-${token.slice(-6)}`,
            on(type: string, handler: unknown) {
              if (type === "session.error") {
                errorHandler = handler as (ev: { data: { message: string } }) => void;
              }
              return () => {};
            },
            async sendAndWait() {
              if (token.includes("alice") && aliceFailMode === "401") {
                throw Object.assign(
                  new Error(`HTTP 401 Unauthorized for token ${token}`),
                  { status: 401 },
                );
              }
              if (token.includes("alice") && aliceFailMode === "session_error_403") {
                errorHandler?.({
                  data: { message: `403 Forbidden: token expired (${token})` },
                });
                return undefined;
              }
              return { data: { content: `ok:${token.slice(0, 9)}` } };
            },
            async abort() {},
            async disconnect() {},
          };
        },
      };
    },
  });

  try {
    // Both Alice and Bob start healthy
    await adapter.runPrompt(
      {
        userId: "1001",
        credential: "gho_alice_v1_token_111111",
        sessionId: "s-1",
        runId: "r-a1",
        prompt: "hi",
        history: [],
      },
      { onDelta: () => {} },
    );
    await adapter.runPrompt(
      {
        userId: "1002",
        credential: "gho_bob_v1_token_222222",
        sessionId: "s-1",
        runId: "r-b1",
        prompt: "hi",
        history: [],
      },
      { onDelta: () => {} },
    );

    // Alice hits 401 -> redacted CopilotAuthError + only Alice's client retired
    aliceFailMode = "401";
    await assert.rejects(
      () =>
        adapter.runPrompt(
          {
            userId: "1001",
            credential: "gho_alice_v1_token_111111",
            sessionId: "s-1",
            runId: "r-a2",
            prompt: "hi",
            history: [],
          },
          { onDelta: () => {} },
        ),
      (err: unknown) => {
        assert.ok(err instanceof CopilotAuthError);
        assert.equal(err.code, "AUTH_ERROR");
        assert.match(err.safeMessage, /Copilot/i);
        assert.match(err.safeMessage, /sign in/i);
        assert.doesNotMatch(err.safeMessage, /gho_alice/);
        return true;
      },
    );
    assert.equal(stopCounts.get("gho_alice_v1_token_111111"), 1);
    assert.equal(stopCounts.get("gho_bob_v1_token_222222"), undefined);

    // Bob's existing client keeps working without recreating
    const bobDeltas: string[] = [];
    await adapter.runPrompt(
      {
        userId: "1002",
        credential: "gho_bob_v1_token_222222",
        sessionId: "s-1",
        runId: "r-b2",
        prompt: "still working",
        history: [],
      },
      { onDelta: (d) => bobDeltas.push(d) },
    );
    assert.equal(bobClientCreates, 1);
    assert.equal(bobDeltas.join(""), "ok:gho_bob_v");

    // Alice hits session.error 403 -> also maps to redacted CopilotAuthError & retires only Alice
    aliceFailMode = "session_error_403";
    await assert.rejects(
      () =>
        adapter.runPrompt(
          {
            userId: "1001",
            credential: "gho_alice_v2_token_333333",
            sessionId: "s-1",
            runId: "r-a3",
            prompt: "hi",
            history: [],
          },
          { onDelta: () => {} },
        ),
      (err: unknown) => err instanceof CopilotAuthError && !err.safeMessage.includes("gho_alice"),
    );
    assert.equal(stopCounts.get("gho_alice_v2_token_333333"), 1);

    // Alice signs in again with a fresh replacement token -> succeeds!
    aliceFailMode = "none";
    const aliceDeltas: string[] = [];
    await adapter.runPrompt(
      {
        userId: "1001",
        credential: "gho_alice_v3_token_444444",
        sessionId: "s-1",
        runId: "r-a4",
        prompt: "recovered",
        history: [],
      },
      { onDelta: (d) => aliceDeltas.push(d) },
    );
    assert.equal(aliceDeltas.join(""), "ok:gho_alice");
  } finally {
    await adapter.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("T-03: live SessionConfig/ResumeSessionConfig enforce workingDirectory, 15 tools + ask_user, onPermissionRequest, and onUserInputRequest question lifecycle", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "archon-t03-live-"));
  const worktreesDir = path.join(tmpRoot, "worktrees");
  const copilotHomesDir = path.join(tmpRoot, "copilot-homes");
  const createdConfigs: SessionConfig[] = [];
  const resumedConfigs: ResumeSessionConfig[] = [];
  const sentPrompts: string[] = [];

  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
    cookieSecret: "t03-live-secret-0123456789abcdef",
  });
  await identity.migrate();
  await identity.setCredential("1001", "copilotToken", "gho_alice_t03_token");
  await identity.setCredential("1002", "copilotToken", "gho_bob_t03_token");

  const adapter = createCopilotAdapter({
    mode: "live",
    copilotHomesDir,
    clientFactory: (opts) => ({
      async start() {},
      async stop() {
        return [];
      },
      async forceStop() {},
      async createSession(config) {
        createdConfigs.push(config);
        return {
          sessionId: opts.gitHubToken.includes("alice") ? "sdk-alice-q1" : "sdk-bob-1",
          on() {
            return () => {};
          },
          async sendAndWait({ prompt }) {
            sentPrompts.push(prompt);
            if (opts.gitHubToken.includes("alice") && prompt.includes("ask-me")) {
              // Trigger live onUserInputRequest
              await config.onUserInputRequest?.(
                { question: "Which target environment?", choices: ["staging", "prod"] },
                { sessionId: "sdk-alice-q1" },
              );
            }
            return { data: { content: `completed:${prompt}` } };
          },
          async abort() {},
          async disconnect() {},
        };
      },
      async resumeSession(sessionId, config) {
        resumedConfigs.push(config);
        return {
          sessionId,
          on() {
            return () => {};
          },
          async sendAndWait({ prompt }) {
            sentPrompts.push(prompt);
            return { data: { content: `resumed:${prompt}` } };
          },
          async abort() {},
          async disconnect() {},
        };
      },
    }),
  });

  const sessions = createTestSessionStore({
    adapter,
    identity,
    worktreesDir,
    copilotHomesDir,
  });
  const memory = createTestMemoryStore();
  const agentTools = createAgentTools({ sessions, memory });
  adapter.setToolProvider?.(agentTools.createToolSet);

  const waitForStatus = async (sessionId: string, runId: string, expected: string) => {
    const deadline = Date.now() + 5_000;
    while (Date.now() < deadline) {
      const snap = await sessions.getSession(sessionId);
      const run = snap.runs.find((r) => r.id === runId);
      if (run?.status === expected) {
        return run;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    throw new Error(`Timed out waiting for run ${runId} -> ${expected}`);
  };

  try {
    const ALICE = { githubId: "1001", login: "alice" };
    const BOB = { githubId: "1002", login: "bob" };
    const created = await sessions.createSession(ALICE, { title: "Live Tool & Question Test" });

    // 1. Alice submits a prompt that triggers onUserInputRequest -> transitions to waiting & releases slot
    const aliceRun = await sessions.submitPrompt(created.id, ALICE, "Please ask-me before deploy");
    const waitingRun = await waitForStatus(created.id, aliceRun.run.id, "waiting");
    assert.ok(waitingRun.pendingQuestion);
    assert.match(waitingRun.pendingQuestion.prompt, /Which target environment\?/);
    assert.match(waitingRun.pendingQuestion.prompt, /staging, prod/);

    // The host slot is free, but another prompt in this session waits for Alice.
    await sessions.claimTurn(created.id, BOB);
    const bobRun = await sessions.submitPrompt(created.id, BOB, "Bob independent task");
    assert.equal((await sessions.getSession(created.id)).runs.find((run) => run.id === bobRun.run.id)?.status, "queued");

    // 3. Bob cannot answer Alice's waiting run (403 RunOwnershipError)
    await assert.rejects(
      () => sessions.answerRun(created.id, aliceRun.run.id, BOB, "prod"),
      RunOwnershipError,
    );

    // 4. Alice answers her own run -> resumes via resumeSession and finishes
    await sessions.answerRun(created.id, aliceRun.run.id, ALICE, "staging");
    const aliceFinished = await waitForStatus(created.id, aliceRun.run.id, "finished");
    assert.equal(aliceFinished.status, "finished");
    await waitForStatus(created.id, bobRun.run.id, "finished");
    assert.ok(sentPrompts.some((p) => p.includes("User answer: staging")));

    // 5. Verify both SessionConfig (createSession) and ResumeSessionConfig (resumeSession)
    assert.ok(createdConfigs.length >= 2);
    assert.equal(resumedConfigs.length, 1);

    const expectedSdkNames = AGENT_TOOL_NAMES.map((n) => n.replace(/\./g, "_"));
    for (const cfg of [createdConfigs[0]!, resumedConfigs[0]!]) {
      assert.equal(cfg.workingDirectory, aliceFinished.worktreePath);
      assert.equal(path.basename(cfg.configDirectory!), "1001");
      assert.equal(cfg.tools?.length, AGENT_TOOL_NAMES.length);
      for (const tool of cfg.tools ?? []) {
        assert.match(tool.name, /^[a-zA-Z0-9_-]+$/);
      }
      assert.deepEqual(cfg.availableTools, [...expectedSdkNames, "ask_user"]);

      // onPermissionRequest approves ONLY our 15 registered custom tools + ask_user, denies all built-ins
      const handler = cfg.onPermissionRequest!;
      assert.equal(typeof handler, "function");

      const customAllowed = await handler(
        { kind: "custom-tool", toolName: "workspace_runCommand", toolDescription: "run" },
        { sessionId: "sdk-alice-q1" },
      );
      assert.equal((customAllowed as { kind: string }).kind, "approved");

      const writeArtifactAllowed = await handler(
        { kind: "custom-tool", toolName: "workspace_writeArtifact", toolDescription: "write" },
        { sessionId: "sdk-alice-q1" },
      );
      assert.equal((writeArtifactAllowed as { kind: string }).kind, "approved");

      const customUnknown = await handler(
        { kind: "custom-tool", toolName: "unregistered.hostExec", toolDescription: "bad" },
        { sessionId: "sdk-alice-q1" },
      );
      assert.equal((customUnknown as { kind: string }).kind, "denied-by-rules");

      for (const deniedKind of ["shell", "read", "write", "url", "mcp", "memory", "hook", "workflow"] as const) {
        const res = await handler(
          { kind: deniedKind } as never,
          { sessionId: "sdk-alice-q1" },
        );
        assert.equal(
          (res as { kind: string }).kind,
          "denied-by-rules",
          `built-in permission kind "${deniedKind}" must be denied`,
        );
      }
    }
  } finally {
    await sessions.dispose();
    await adapter.dispose();
    await memory.dispose();
    await identity.dispose();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("SDK tools return explicit redacted failures instead of losing actionable errors", async () => {
  let result: unknown;
  const adapter = createCopilotAdapter({
    toolProvider: () => [{
      name: "github.mergePullRequest",
      description: "Merge",
      parameters: { type: "object" },
      handler: async () => { throw new Error("PR #7 is not mergeable: CI failed; ghp_1234567890abcdefghijklmnop1234567890"); },
    }],
    clientFactory: () => ({
      async start() {}, async stop() { return []; }, async forceStop() {},
      async createSession(config) {
        return {
          on() { return () => {}; },
          async sendAndWait() {
            result = await config.tools![0]!.handler!({}, { sessionId: "sdk", toolCallId: "merge", toolName: "github_mergePullRequest", arguments: {} });
            return { data: { content: "Waiting for the server to observe CI." } };
          },
          async abort() {}, async disconnect() {},
        };
      },
    }),
  });
  try {
    await adapter.runPrompt({
      userId: "1001", credential: "test-token", sessionId: "s-sdk-error",
      runId: "r-sdk-error", prompt: "Deliver a PR", history: [],
    }, { onDelta() {} });
    assert.ok(result && typeof result === "object" && "resultType" in result && "textResultForLlm" in result && "error" in result);
    assert.equal(result.resultType, "failure");
    assert.match(String(result.textResultForLlm), /not mergeable: CI failed/);
    assert.match(String(result.error), /\[REDACTED\]/);
    assert.doesNotMatch(JSON.stringify(result), /ghp_123456/);
  } finally { await adapter.dispose(); }
});

test("live mode formats prRepairContext prompts for approved merge and changes_requested repair", async () => {
  const sentPrompts: string[] = [];
  const fakeClient: SdkClientLike = {
    async start() {},
    async stop() {
      return [];
    },
    async forceStop() {},
    async createSession() {
      let onDelta: ((event: { data: { deltaContent?: string } }) => void) | undefined;
      return {
        on(eventType: string, fn: (event: never) => void) {
          if (eventType === "assistant.message_delta") {
            onDelta = fn as unknown as typeof onDelta;
          }
          return () => {
            onDelta = undefined;
          };
        },
        async sendAndWait(options) {
          sentPrompts.push(options.prompt);
          onDelta?.({ data: { deltaContent: "done" } });
        },
        async abort() {},
        async disconnect() {},
      };
    },
  };

  const adapter = createCopilotAdapter({
    mode: "live",
    clientFactory: () => fakeClient,
  });

  try {
    await adapter.runPrompt(
      {
        userId: "1001",
        credential: "gho_alice_pr_token_111111",
        sessionId: "s-pr",
        runId: "r-pr-1",
        prompt: "Original prompt",
        history: [],
        prRepairContext: {
          intentId: "intent-1",
          prNumber: 4,
          repo: "dunalduck0/archon-lite-arena",
          branch: "c3/live-pr",
          headSha: "40b3295f71abc",
          status: "approved",
          repairAttempt: 0,
        },
      },
      { onDelta: () => {} },
    );

    await adapter.runPrompt(
      {
        userId: "1001",
        credential: "gho_alice_pr_token_111111",
        sessionId: "s-pr",
        runId: "r-pr-2",
        prompt: "Original prompt",
        history: [],
        prRepairContext: {
          intentId: "intent-1",
          prNumber: 4,
          repo: "dunalduck0/archon-lite-arena",
          branch: "c3/live-pr",
          headSha: "93cc5c73e3abc",
          status: "changes_requested",
          feedback: "Please add JSDoc.",
          repairAttempt: 1,
        },
      },
      { onDelta: () => {} },
    );

    assert.equal(sentPrompts.length, 2);
    assert.match(sentPrompts[0]!, /github_mergePullRequest/);
    assert.match(sentPrompts[0]!, /40b3295f71abc/);
    assert.match(sentPrompts[1]!, /github_pushBranch/);
    assert.match(sentPrompts[1]!, /Please add JSDoc\./);
    assert.match(sentPrompts[1]!, /repair attempt 1 of 3/);
  } finally {
    await adapter.dispose();
  }
});
