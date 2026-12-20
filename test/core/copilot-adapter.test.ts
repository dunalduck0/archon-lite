import assert from "node:assert/strict";
import test from "node:test";
import {
  CopilotAbortedError,
  CopilotAdapterError,
  CopilotAuthError,
  CopilotConfigurationError,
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
  const adapter = createCopilotAdapter({
    mode: "offline",
    offlineScript: script,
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

test("resolveAdapterConfigFromEnv selects mode without shared process token or host login fallback", async () => {
  assert.throws(
    () => resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "invalid-mode" }),
    (err: unknown) => err instanceof CopilotConfigurationError && err.code === "INVALID_CONFIGURATION",
  );
  // Host tokens or legacy process tokens in env must NOT silently enable live mode
  assert.deepEqual(
    resolveAdapterConfigFromEnv({
      GH_TOKEN: "ghp_host_token",
      GITHUB_TOKEN: "ghp_host_token",
      ARCHON_COPILOT_TOKEN: "ghp_legacy_shared_token",
    }),
    { mode: "offline" },
  );
  assert.deepEqual(
    resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "live" }),
    { mode: "live" },
  );
  assert.deepEqual(
    resolveAdapterConfigFromEnv({ ARCHON_COPILOT_MODE: "offline" }),
    { mode: "offline" },
  );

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
  const adapter = createCopilotAdapter({ mode: "offline" });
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
