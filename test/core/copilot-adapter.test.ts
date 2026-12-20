import assert from "node:assert/strict";
import test from "node:test";
import {
  CopilotAbortedError,
  CopilotAdapterError,
  CopilotConfigurationError,
  CopilotCredentialError,
  CopilotDisposedError,
  CopilotSdkError,
  HOSTILE_MARKDOWN_FIXTURE,
  createCopilotAdapter,
  createDeterministicScript,
  redactSensitiveText,
  resolveAdapterConfigFromEnv,
  type LiveSdkClientOptions,
  type SdkClientLike,
  type SdkSessionLike,
} from "../../src/copilot-adapter/index.ts";

test("default offline mode streams deterministic chunks without starting a live client", async () => {
  let liveClientCreated = false;
  const adapter = createCopilotAdapter({
    clientFactory: () => {
      liveClientCreated = true;
      throw new Error("Live client must not be created in offline mode");
    },
  });

  assert.equal(adapter.mode, "offline");
  const deltas: string[] = [];
  let completed = false;

  await adapter.runPrompt(
    {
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

  assert.equal(liveClientCreated, false);
  assert.equal(completed, true);
  assert.ok(deltas.length >= 2, "expected multiple streamed chunks");
  assert.match(deltas.join(""), /Hello Archon-Lite/);

  await adapter.dispose();
});

test("deterministic offline fixtures support hostile Markdown and mid-run failure", async () => {
  const adapter = createCopilotAdapter({ mode: "offline" });

  const markdownDeltas: string[] = [];
  await adapter.runPrompt(
    {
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
  const adapter = createCopilotAdapter({
    mode: "offline",
    offlineScript: script,
  });

  const deltas: string[] = [];
  await adapter.runPrompt(
    {
      sessionId: "s-2",
      runId: "r-2",
      prompt: "anything",
      history: [],
    },
    { onDelta: (delta) => deltas.push(delta) },
  );

  assert.deepEqual(deltas, ["Part 1 ", "Part 2"]);
});

test("live mode requires an explicit token and never falls back to host login", () => {
  assert.throws(
    () => createCopilotAdapter({ mode: "live" }),
    (err: unknown) => err instanceof CopilotCredentialError && err.code === "MISSING_CREDENTIALS",
  );
  assert.throws(
    () => createCopilotAdapter({ mode: "live", token: "   " }),
    (err: unknown) => err instanceof CopilotCredentialError && err.code === "MISSING_CREDENTIALS",
  );
  assert.throws(
    () => resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "live" }),
    (err: unknown) => err instanceof CopilotCredentialError && err.code === "MISSING_CREDENTIALS",
  );
  assert.throws(
    () => resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "invalid-mode" }),
    (err: unknown) => err instanceof CopilotConfigurationError && err.code === "INVALID_CONFIGURATION",
  );
  // Host tokens in env must NOT silently enable live mode
  assert.deepEqual(
    resolveAdapterConfigFromEnv({ GH_TOKEN: "ghp_host_token", GITHUB_TOKEN: "ghp_host_token" }),
    { mode: "offline" },
  );
  assert.deepEqual(
    resolveAdapterConfigFromEnv({ ARCHON_COPILOT_TOKEN: "ghp_explicit_token" }),
    { mode: "live", token: "ghp_explicit_token" },
  );
  assert.deepEqual(
    resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "offline", ARCHON_COPILOT_TOKEN: "ghp_explicit_token" }),
    { mode: "offline" },
  );
});

test("live mode configures useLoggedInUser: false, streams deltas, wraps SDK errors, and disposes resources", async () => {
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
    token: "ghp_explicit_test_token",
    clientFactory: (opts) => {
      capturedOptions.push(opts);
      return fakeClient;
    },
  });

  assert.equal(adapter.mode, "live");
  const deltas: string[] = [];
  await adapter.runPrompt(
    { sessionId: "s-live", runId: "r-1", prompt: "hi", history: [] },
    { onDelta: (d) => deltas.push(d) },
  );

  assert.equal(capturedOptions.length, 1);
  assert.equal(capturedOptions[0]?.useLoggedInUser, false);
  assert.equal(capturedOptions[0]?.gitHubToken, "ghp_explicit_test_token");
  assert.equal(started, 1);
  assert.equal(disconnected, 1);
  assert.deepEqual(deltas, ["Echo: hi"]);

  // Failure path: typed error with redacted message, session still disconnected
  shouldFailSend = true;
  await assert.rejects(
    () =>
      adapter.runPrompt(
        { sessionId: "s-live", runId: "r-2", prompt: "boom", history: [] },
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
        { sessionId: "s-live", runId: "r-3", prompt: "after dispose", history: [] },
        { onDelta: () => {} },
      ),
    (err: unknown) => err instanceof CopilotDisposedError && err.code === "ADAPTER_DISPOSED",
  );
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
  const adapter = createCopilotAdapter({ mode: "offline" });
  const controller = new AbortController();
  const deltas: string[] = [];
  let completed = false;
  let capturedError: CopilotAdapterError | undefined;

  const startedAt = Date.now();
  await assert.rejects(
    () =>
      adapter.runPrompt(
        {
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
  const adapter = createCopilotAdapter({ mode: "offline" });
  const initialDeltas: string[] = [];
  const questions: string[] = [];
  let completedFirst = false;

  await adapter.runPrompt(
    {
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
    token: "ghp_explicit_test_token",
    clientFactory: () => fakeClient,
  });

  const controller = new AbortController();
  const runPromise = adapter.runPrompt(
    {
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
