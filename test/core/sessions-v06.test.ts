import assert from "node:assert/strict";
import test from "node:test";
import {
  createCopilotAdapter,
  type LiveSdkClientOptions,
  type SdkClientLike,
} from "../../src/copilot-adapter/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import {
  RunOwnershipError,
  TurnOwnershipError,
  createSessionStore,
  type PersistedSessionRecord,
  type RunStatus,
  type SessionActor,
  type SessionEvent,
  type SessionPersistence,
} from "../../src/sessions/index.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

const ALICE: SessionActor = { githubId: "1001", login: "alice" };
const BOB: SessionActor = { githubId: "1002", login: "bob" };
const CAROL: SessionActor = { githubId: "1003", login: "carol" };

function createDeferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createMemoryPersistenceDouble(): SessionPersistence {
  const records = new Map<string, PersistedSessionRecord>();
  return {
    mode: "memory",
    async migrate() {},
    async loadAll() {
      const sessions = [...records.values()].map((r) => structuredClone(r));
      const nextOrder = sessions.reduce((max, s) => Math.max(max, s.order), 0);
      return { nextOrder, sessions };
    },
    async saveSession(session: PersistedSessionRecord) {
      records.set(session.id, structuredClone(session));
    },
    async dispose() {},
  };
}

async function waitForStatus(
  store: ReturnType<typeof createSessionStore>,
  sessionId: string,
  runId: string,
  statuses: readonly RunStatus[],
): Promise<Extract<SessionEvent, { type: "run.status" }>> {
  const existing = (await store.getSession(sessionId)).runs.find((r) => r.id === runId);
  if (existing && statuses.includes(existing.status)) {
    return {
      seq: 0,
      type: "run.status",
      sessionId,
      runId,
      status: existing.status,
      ...(existing.errorMessage ? { errorMessage: existing.errorMessage } : {}),
      ...(existing.pendingQuestion ? { pendingQuestion: existing.pendingQuestion } : {}),
      run: existing,
    };
  }
  return new Promise((resolve) => {
    const unsub = store.subscribe(sessionId, (event) => {
      if (event.type === "run.status" && event.runId === runId && statuses.includes(event.status)) {
        unsub();
        resolve(event);
      }
    });
  });
}

test("service-rejected Alice authorization fails her next SDK call while Bob's run is in flight, without deleting credentials", async () => {
  const identity = createIdentityStore({
    authMode: "device", githubClientId: "test-client", backend: createMemoryIdentityBackend(),
    admittedGithubIds: ["1001", "1002"], ownerGithubId: "1001", cookieSecret: "service-rejection-test-secret",
  });
  await identity.migrate();
  await identity.setCredential("1001", "copilotToken", "test-alice-service-token");
  await identity.setCredential("1002", "copilotToken", "test-bob-service-token");
  const bobGate = createDeferred();
  let rejectAlice = false;
  const calls: string[] = [];
  const retired: string[] = [];
  const adapter = createCopilotAdapter({
    mode: "live",
    clientFactory: (options) => ({
      async start() {}, async stop() { retired.push(options.gitHubToken); return []; }, async forceStop() {},
      async createSession() {
        return {
          on() { return () => {}; }, async abort() {}, async disconnect() {},
          async sendAndWait() {
            const alice = options.gitHubToken === "test-alice-service-token";
            calls.push(alice ? "alice" : "bob");
            if (!alice) await bobGate.promise;
            if (alice && rejectAlice) throw Object.assign(new Error("Copilot service rejected authorization: HTTP 401"), { status: 401 });
            return { data: { content: "Authorized result" } };
          },
        };
      },
    }),
  });
  const store = createTestSessionStore({ adapter, identity });
  try {
    const aliceSession = await store.createSession(ALICE, { title: "Alice service rejection" });
    const bobSession = await store.createSession(BOB, { title: "Concurrent Bob" });
    const first = await store.submitPrompt(aliceSession.id, ALICE, "First successful SDK call");
    await waitForStatus(store, aliceSession.id, first.run.id, ["finished"]);
    const bobRun = await store.submitPrompt(bobSession.id, BOB, "Remain in flight");
    await waitForStatus(store, bobSession.id, bobRun.run.id, ["running"]);
    rejectAlice = true;
    const rejected = await store.submitPrompt(aliceSession.id, ALICE, "Next call must consult the service");
    await waitForStatus(store, aliceSession.id, rejected.run.id, ["failed"]);
    const failure = (await store.getSession(aliceSession.id)).runs[1]!;
    assert.match(failure.errorMessage!, /Copilot.*sign in/i);
    assert.equal((await store.getSession(bobSession.id)).runs[0]!.status, "running");
    assert.equal(await identity.getCredential("1001", "copilotToken"), "test-alice-service-token");
    assert.deepEqual(calls, ["alice", "bob", "alice"]);
    assert.deepEqual(retired, ["test-alice-service-token"]);
    bobGate.resolve();
    await waitForStatus(store, bobSession.id, bobRun.run.id, ["finished"]);
  } finally {
    bobGate.resolve(); await store.dispose(); await adapter.dispose(); await identity.dispose();
  }
});

test("authored session tracks creator, turn holder, claimTurn handoff, participants, and submitter-only controls", async () => {
  const gateAlice = createDeferred();
  const adapter = createOfflineCopilotAdapter({ offlineScript: (input) => {
      if (input.prompt === "alice-wait") {
        return {
          chunks: ["Alice asking..."],
          waitForQuestion: {
            prompt: "Confirm target?",
            answeredChunks: (answer) => [`Confirmed: ${answer}`],
          },
        };
      }
      if (input.prompt === "alice-slow") {
        return {
          chunks: ["Alice working... ", "Alice done"],
          beforeChunk: async (index) => {
            if (index === 1) {
              await gateAlice.promise;
            }
          },
        };
      }
      return { chunks: [`Reply to ${input.prompt}`] };
    },
  });
  const store = createTestSessionStore({ adapter });

  const created = await store.createSession(ALICE, { title: "Shared Work" });
  assert.equal(created.creatorId, "1001");
  assert.equal(created.creatorLogin, "alice");
  assert.equal(created.turnHolderId, "1001");
  assert.equal(created.turnHolderLogin, "alice");
  assert.deepEqual(created.participants, [{ githubId: "1001", login: "alice", avatarUrl: "" }]);

  // Bob cannot submit before claiming the turn
  await assert.rejects(
    () => store.submitPrompt(created.id, BOB, "unauthorized prompt"),
    (err: unknown) => err instanceof TurnOwnershipError,
  );
  assert.equal((await store.getSession(created.id)).runs.length, 0);
  assert.equal((await store.getSession(created.id)).participants.length, 1);

  const aliceSlow = await store.submitPrompt(created.id, ALICE, "alice-slow");
  await waitForStatus(store, created.id, aliceSlow.run.id, ["running"]);
  const aliceWait = await store.submitPrompt(created.id, ALICE, "alice-wait");

  // Carol claims turn but never submits -> Carol must NOT be in participants
  const events: SessionEvent[] = [];
  const unsub = store.subscribe(created.id, (e) => events.push(e));
  const afterCarolClaim = await store.claimTurn(created.id, CAROL);
  assert.equal(afterCarolClaim.turnHolderId, "1003");
  assert.equal(afterCarolClaim.participants.length, 1);
  assert.ok(events.some((e) => e.type === "turn.claimed" && e.turnHolderId === "1003"));

  // Now Bob claims turn -> Bob becomes turn holder, still not a participant until submitting
  const afterBobClaim = await store.claimTurn(created.id, BOB);
  assert.equal(afterBobClaim.turnHolderId, "1002");
  assert.equal(afterBobClaim.participants.length, 1);

  // Alice can no longer submit prompts because Bob holds the turn
  await assert.rejects(
    () => store.submitPrompt(created.id, ALICE, "alice-blocked"),
    (err: unknown) => err instanceof TurnOwnershipError,
  );

  // Bob submits a prompt -> queues behind Alice's active run AND adds Bob to participants
  const bobRun = await store.submitPrompt(created.id, BOB, "bob-queued");
  assert.equal(bobRun.run.status, "queued");
  assert.equal(bobRun.run.authorId, "1002");
  assert.equal(bobRun.run.authorLogin, "bob");
  const snapWithBob = await store.getSession(created.id);
  assert.deepEqual(
    snapWithBob.participants.map((p) => p.githubId),
    ["1001", "1002"],
  );

  // Submitter-only controls: Bob (even though he holds the turn!) CANNOT stop or answer Alice's runs
  await assert.rejects(
    () => store.stopRun(created.id, aliceSlow.run.id, BOB),
    (err: unknown) => err instanceof RunOwnershipError,
  );
  await assert.rejects(
    () => store.answerRun(created.id, aliceWait.run.id, BOB, "hijack"),
    (err: unknown) => err instanceof RunOwnershipError,
  );

  // Alice (even though Bob holds the turn!) CAN stop her slow run, resume it, and answer her waiting run
  const stoppedAlice = await store.stopRun(created.id, aliceSlow.run.id, ALICE);
  assert.equal(stoppedAlice.status, "stopped");

  // Bob still cannot resume Alice's stopped run
  await assert.rejects(
    () => store.resumeRun(created.id, aliceSlow.run.id, BOB),
    (err: unknown) => err instanceof RunOwnershipError,
  );

  await waitForStatus(store, created.id, aliceWait.run.id, ["waiting"]);
  assert.equal((await store.getSession(created.id)).runs.find((run) => run.id === bobRun.run.id)?.status, "queued");
  await store.answerRun(created.id, aliceWait.run.id, ALICE, "staging");
  await waitForStatus(store, created.id, bobRun.run.id, ["finished"]);

  // Alice answers her waiting run and resumes her stopped run
  await store.resumeRun(created.id, aliceSlow.run.id, ALICE);
  gateAlice.resolve();

  await waitForStatus(store, created.id, aliceWait.run.id, ["finished"]);
  await waitForStatus(store, created.id, aliceSlow.run.id, ["finished"]);

  unsub();
  await store.dispose();
});

test("listSessions supports creator/participant filters (excluding claim-only users) and sorting by updated/created/title", async () => {
  const adapter = createOfflineCopilotAdapter();
  const store = createTestSessionStore({ adapter });

  const sBeta = await store.createSession(ALICE, { title: "Beta task" });
  await new Promise((r) => setTimeout(r, 15));
  const sAlpha = await store.createSession(BOB, { title: "Alpha task" });
  await new Promise((r) => setTimeout(r, 15));
  const sGamma = await store.createSession(ALICE, { title: "Gamma task" });

  // Carol claims turn on sBeta without submitting -> must NOT match participant=1003
  await store.claimTurn(sBeta.id, CAROL);
  assert.deepEqual(await store.listSessions({ participant: "1003" }), []);

  // Bob claims turn on sBeta and submits a prompt -> sBeta updatedAt becomes newest & Bob is a participant
  await new Promise((r) => setTimeout(r, 15));
  await store.claimTurn(sBeta.id, BOB);
  const bobRun = await store.submitPrompt(sBeta.id, BOB, "Bob joins Beta");
  await waitForStatus(store, sBeta.id, bobRun.run.id, ["finished"]);

  // Default sort: updated desc -> sBeta (most recently updated), sGamma, sAlpha
  assert.deepEqual(
    (await store.listSessions()).map((s) => s.title),
    ["Beta task", "Gamma task", "Alpha task"],
  );

  // sort=created desc -> sGamma, sAlpha, sBeta
  assert.deepEqual(
    (await store.listSessions({ sort: "created", dir: "desc" })).map((s) => s.title),
    ["Gamma task", "Alpha task", "Beta task"],
  );
  // sort=created asc -> sBeta, sAlpha, sGamma
  assert.deepEqual(
    (await store.listSessions({ sort: "created", dir: "asc" })).map((s) => s.title),
    ["Beta task", "Alpha task", "Gamma task"],
  );

  // sort=title (default asc) -> Alpha, Beta, Gamma; dir=desc -> Gamma, Beta, Alpha
  assert.deepEqual(
    (await store.listSessions({ sort: "title" })).map((s) => s.title),
    ["Alpha task", "Beta task", "Gamma task"],
  );
  assert.deepEqual(
    (await store.listSessions({ sort: "title", dir: "desc" })).map((s) => s.title),
    ["Gamma task", "Beta task", "Alpha task"],
  );

  // Filter by creator
  assert.deepEqual(
    (await store.listSessions({ creator: "1001", sort: "title" })).map((s) => s.title),
    ["Beta task", "Gamma task"],
  );
  // Filter by participant (Bob created Alpha and submitted in Beta)
  assert.deepEqual(
    (await store.listSessions({ participant: "1002", sort: "title" })).map((s) => s.title),
    ["Alpha task", "Beta task"],
  );
  // Combined filter: creator=Alice AND participant=Bob -> only Beta
  assert.deepEqual(
    (await store.listSessions({ creator: "1001", participant: "1002" })).map((s) => s.title),
    ["Beta task"],
  );

  await store.dispose();
});

test("per-user credential isolation, copilotToken revocation, githubToken independence, and restart recovery", async () => {
  const persistence = createMemoryPersistenceDouble();
  interface ClientRec {
    token: string;
    stopped: number;
  }
  const clients: ClientRec[] = [];
  const dispatchedTokens: Array<{ prompt: string; token: string }> = [];

  const makeClientFactory = () => (opts: LiveSdkClientOptions): SdkClientLike => {
    assert.equal(opts.useLoggedInUser, false);
    const rec: ClientRec = { token: opts.gitHubToken, stopped: 0 };
    clients.push(rec);
    return {
      async start() {},
      async stop() {
        rec.stopped += 1;
        return [];
      },
      async forceStop() {
        rec.stopped += 1;
      },
      async createSession() {
        const handlers: Array<(e: { data: { deltaContent: string } }) => void> = [];
        return {
          on(eventType, handler) {
            if (eventType === "assistant.message_delta") {
              handlers.push(handler as (e: { data: { deltaContent: string } }) => void);
            }
            return () => {};
          },
          async sendAndWait(options) {
            dispatchedTokens.push({ prompt: options.prompt, token: rec.token });
            for (const h of handlers) {
              h({ data: { deltaContent: `OK:${options.prompt}` } });
            }
            return undefined;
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
    cookieSecret: "test-secret-m06-isolation-key-32-chars!!",
  });
  await identity.migrate();
  await identity.setCredential("1001", "copilotToken", "ghp_alice_copilot_v1");
  await identity.setCredential("1001", "githubToken", "ghp_alice_github_v1");
  await identity.setCredential("1002", "copilotToken", "ghp_bob_copilot_v1");

  const adapter = createCopilotAdapter({ mode: "live", clientFactory: makeClientFactory() });
  const store = createTestSessionStore({ adapter, identity, persistence });
  await store.recover();

  const session = await store.createSession(ALICE, { title: "Credential Isolation" });

  // 1. Alice submits -> uses Alice's copilotToken
  const rAlice1 = await store.submitPrompt(session.id, ALICE, "alice-1");
  await waitForStatus(store, session.id, rAlice1.run.id, ["finished"]);
  assert.equal(dispatchedTokens.at(-1)?.token, "ghp_alice_copilot_v1");

  // 2. Bob claims turn & submits -> uses Bob's copilotToken
  await store.claimTurn(session.id, BOB);
  const rBob1 = await store.submitPrompt(session.id, BOB, "bob-1");
  await waitForStatus(store, session.id, rBob1.run.id, ["finished"]);
  assert.equal(dispatchedTokens.at(-1)?.token, "ghp_bob_copilot_v1");

  // 3. Revoking Alice's githubToken does NOT retire Alice's Copilot client or break Copilot runs
  await identity.revokeCredential("1001", "githubToken");
  const aliceClient = clients.find((c) => c.token === "ghp_alice_copilot_v1")!;
  assert.equal(aliceClient.stopped, 0, "githubToken revocation must not retire copilot client");

  await store.claimTurn(session.id, ALICE);
  const rAlice2 = await store.submitPrompt(session.id, ALICE, "alice-after-gh-revoke");
  await waitForStatus(store, session.id, rAlice2.run.id, ["finished"]);
  assert.equal(dispatchedTokens.at(-1)?.token, "ghp_alice_copilot_v1");

  // 4. Revoking Bob's copilotToken retires ONLY Bob's client and fails ONLY Bob's run with redacted message
  await identity.revokeCredential("1002", "copilotToken");
  const bobClient = clients.find((c) => c.token === "ghp_bob_copilot_v1")!;
  assert.equal(bobClient.stopped, 1, "Bob's copilot client must be retired on copilotToken revocation");
  assert.equal(aliceClient.stopped, 0, "Alice's copilot client must remain active");

  await store.claimTurn(session.id, BOB);
  const rBobFail = await store.submitPrompt(session.id, BOB, "bob-no-grant");
  const bobFailedEvent = await waitForStatus(store, session.id, rBobFail.run.id, ["failed"]);
  assert.equal(bobFailedEvent.errorMessage, "Copilot authorization failed");

  // Alice can still claim turn and succeed immediately after Bob's failure
  await store.claimTurn(session.id, ALICE);
  const rAlice3 = await store.submitPrompt(session.id, ALICE, "alice-still-works");
  await waitForStatus(store, session.id, rAlice3.run.id, ["finished"]);
  assert.equal(dispatchedTokens.at(-1)?.token, "ghp_alice_copilot_v1");

  await store.dispose();

  // 5. Restart recovery preserves creator, turnHolder, participants, and run authors
  const adapter2 = createCopilotAdapter({ mode: "live", clientFactory: makeClientFactory() });
  const store2 = createTestSessionStore({ adapter: adapter2, identity, persistence });
  await store2.recover();

  const recovered = await store2.getSession(session.id);
  assert.equal(recovered.creatorId, "1001");
  assert.equal(recovered.turnHolderId, "1001");
  assert.deepEqual(
    recovered.participants.map((p) => p.githubId),
    ["1001", "1002"],
  );
  assert.equal(recovered.runs.find((r) => r.id === rBob1.run.id)?.authorId, "1002");

  await store2.dispose();
  await identity.dispose();
});
