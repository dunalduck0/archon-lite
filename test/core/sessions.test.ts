import assert from "node:assert/strict";
import test from "node:test";
import {
  createCopilotAdapter,
  } from "../../src/copilot-adapter/index.ts";
import {
  DEFAULT_SESSION_TITLE,
  InvalidPromptError,
  SessionNotFoundError,
  createSessionStore,
  type SessionActor,
  type SessionEvent,
} from "../../src/sessions/index.ts";
import { createDeterministicScript, createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

const ALICE: SessionActor = { githubId: "1001", login: "alice" };

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function waitForRunTerminal(
  store: ReturnType<typeof createSessionStore>,
  sessionId: string,
  runId: string,
): Promise<Extract<SessionEvent, { type: "run.status" }>> {
  return new Promise((resolve) => {
    const unsubscribe = store.subscribe(sessionId, (event) => {
      if (
        event.type === "run.status" &&
        event.runId === runId &&
        (event.status === "finished" || event.status === "failed")
      ) {
        unsubscribe();
        resolve(event);
      }
    });
  });
}

test("createSession assigns default title for blank input and lists sessions safely", async () => {
  const adapter = createOfflineCopilotAdapter();
  const store = createTestSessionStore({ adapter });

  const untitled1 = await store.createSession(ALICE);
  const untitled2 = await store.createSession(ALICE, { title: "   " });
  const named = await store.createSession(ALICE, { title: "  Debug SSE stream  " });

  assert.equal(untitled1.title, DEFAULT_SESSION_TITLE);
  assert.equal(untitled2.title, DEFAULT_SESSION_TITLE);
  assert.equal(named.title, "Debug SSE stream");

  const listed = await store.listSessions();
  assert.equal(listed.length, 3);
  // Mutating returned summary must not mutate internal store
  listed[0]!.title = "MUTATED";
  assert.notEqual((await store.getSession(listed[0]!.id)).title, "MUTATED");
});

test("unknown session IDs and blank prompts fail with typed errors without mutation", async () => {
  const adapter = createOfflineCopilotAdapter();
  const store = createTestSessionStore({ adapter });

  await assert.rejects(
    () => store.getSession("missing-id"),
    (err: unknown) => err instanceof SessionNotFoundError,
  );
  await assert.rejects(
    () => store.submitPrompt("missing-id", ALICE, "hello"),
    (err: unknown) => err instanceof SessionNotFoundError,
  );
  assert.throws(
    () => store.subscribe("missing-id", () => {}),
    (err: unknown) => err instanceof SessionNotFoundError,
  );

  const session = await store.createSession(ALICE, { title: "Validation test" });
  await assert.rejects(
    () => store.submitPrompt(session.id, ALICE, "   \n\t  "),
    (err: unknown) => err instanceof InvalidPromptError,
  );

  const snapshot = await store.getSession(session.id);
  assert.equal(snapshot.turns.length, 0);
  assert.equal(snapshot.runs.length, 0);
});

test("multiple subscribers observe ordered deltas and final history matches", async () => {
  const gate = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: createDeterministicScript([
      {
        chunks: ["Hello ", "**world**!"],
        beforeChunk: async (index) => {
          if (index === 1) {
            await gate.promise;
          }
        },
      },
    ]),
  });
  const store = createTestSessionStore({ adapter });
  const session = await store.createSession(ALICE, { title: "Streaming test" });

  const eventsA: SessionEvent[] = [];
  const eventsB: SessionEvent[] = [];
  const unsubA = store.subscribe(session.id, (e) => eventsA.push(e));
  const unsubB = store.subscribe(session.id, (e) => eventsB.push(e));

  const firstDeltaSeen = createDeferred();
  const unsubProbe = store.subscribe(session.id, (e) => {
    if (e.type === "assistant.delta") {
      firstDeltaSeen.resolve();
    }
  });

  const { run } = await store.submitPrompt(session.id, ALICE, "Greet me");
  const donePromise = waitForRunTerminal(store, session.id, run.id);

  await firstDeltaSeen.promise;
  unsubProbe();

  // Mid-stream snapshot shows partial assistant output and running status
  const partial = await store.getSession(session.id);
  assert.equal(partial.runs[0]?.status, "running");
  assert.equal(partial.turns[1]?.content, "Hello ");

  gate.resolve();
  const terminal = await donePromise;
  assert.equal(terminal.status, "finished");

  unsubA();
  unsubB();

  assert.deepEqual(eventsA, eventsB);
  assert.deepEqual(
    eventsA.map((e) => (e.type === "run.status" ? `${e.type}:${e.status}` : e.type)),
    [
      "run.queued",
      "run.status:running",
      "assistant.delta",
      "assistant.delta",
      "run.status:finished",
    ],
  );

  const finalSnapshot = await store.getSession(session.id);
  assert.equal(finalSnapshot.turns.length, 2);
  assert.equal(finalSnapshot.turns[0]?.role, "user");
  assert.equal(finalSnapshot.turns[0]?.content, "Greet me");
  assert.equal(finalSnapshot.turns[1]?.role, "assistant");
  assert.equal(finalSnapshot.turns[1]?.content, "Hello **world**!");
  assert.equal(finalSnapshot.runs[0]?.status, "finished");
});

test("same-session FIFO queue advances after finished and redacted failed runs without unhandled rejection", async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);

  try {
    const releaseFirst = createDeferred();
    const adapter = createOfflineCopilotAdapter({ offlineScript: createDeterministicScript([
        {
          chunks: ["First partial "],
          beforeChunk: async () => {
            await releaseFirst.promise;
          },
          failAfterChunks: {
            message: "Backend crash with secret ghp_secret1234567890abcdef",
          },
        },
        {
          chunks: ["Recovered ", "response"],
        },
      ]),
    });

    const store = createTestSessionStore({ adapter });
    const session = await store.createSession(ALICE, { title: "FIFO recovery" });
    const order: string[] = [];
    store.subscribe(session.id, (event) => {
      if (event.type === "run.status") {
        order.push(`${event.runId}:${event.status}`);
      }
    });

    const first = await store.submitPrompt(session.id, ALICE, "First prompt");
    const second = await store.submitPrompt(session.id, ALICE, "Second prompt");

    assert.equal(first.run.status, "queued");
    assert.equal(second.run.status, "queued");

    const firstDone = waitForRunTerminal(store, session.id, first.run.id);
    const secondDone = waitForRunTerminal(store, session.id, second.run.id);

    releaseFirst.resolve();

    const firstTerminal = await firstDone;
    const secondTerminal = await secondDone;

    assert.equal(firstTerminal.status, "failed");
    assert.ok(firstTerminal.errorMessage);
    assert.doesNotMatch(firstTerminal.errorMessage, /ghp_secret/);
    assert.match(firstTerminal.errorMessage, /\[REDACTED\]/);

    assert.equal(secondTerminal.status, "finished");

    assert.deepEqual(order, [
      `${first.run.id}:running`,
      `${first.run.id}:failed`,
      `${second.run.id}:running`,
      `${second.run.id}:finished`,
    ]);

    const snapshot = await store.getSession(session.id);
    assert.equal(snapshot.turns.length, 4);
    assert.equal(snapshot.turns[1]?.content, "First partial ");
    assert.equal(snapshot.turns[3]?.content, "Recovered response");
    assert.equal(unhandled.length, 0);
  } finally {
    process.off("unhandledRejection", onUnhandled);
  }
});

test("another session progresses independently while a first session is blocked", async () => {
  const blockSessionA = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: (input) => {
      if (input.prompt === "slow-A") {
        return {
          chunks: ["A done"],
          beforeChunk: async () => {
            await blockSessionA.promise;
          },
        };
      }
      return { chunks: ["B fast"] };
    },
  });

  const store = createTestSessionStore({ adapter });
  const sessionA = await store.createSession(ALICE, { title: "Session A" });
  const sessionB = await store.createSession(ALICE, { title: "Session B" });

  const runA = await store.submitPrompt(sessionA.id, ALICE, "slow-A");
  const doneA = waitForRunTerminal(store, sessionA.id, runA.run.id);

  const runB = await store.submitPrompt(sessionB.id, ALICE, "fast-B");
  const doneB = waitForRunTerminal(store, sessionB.id, runB.run.id);

  // Session B must finish while Session A is still blocked
  const terminalB = await doneB;
  assert.equal(terminalB.status, "finished");
  assert.equal((await store.getSession(sessionA.id)).runs[0]?.status, "running");

  blockSessionA.resolve();
  const terminalA = await doneA;
  assert.equal(terminalA.status, "finished");
});
