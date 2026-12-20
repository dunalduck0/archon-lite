import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  createCopilotAdapter,
  } from "../../src/copilot-adapter/index.ts";
import {
  SESSION_COOKIE_NAME,
  createIdentityStore,
  type IdentityStore,
} from "../../src/identity/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { InvalidBindHostError, createWebServer } from "../../src/web/index.ts";
import { HOSTILE_MARKDOWN_CHUNKS, MID_RUN_FAILURE_FIXTURE, createDeterministicScript, createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

async function createAuthedIdentity(): Promise<{ identity: IdentityStore; cookie: string }> {
  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    cookieSecret: "server-test-secret",
    admittedGithubIds: ["1001"],
    ownerGithubId: "1001",
  });
  await identity.migrate();
  const { cookieValue } = await identity.createBrowserSession({
    githubId: "1001",
    login: "alice",
    avatarUrl: "",
  });
  return { identity, cookie: `${SESSION_COOKIE_NAME}=${cookieValue}` };
}

interface SseMessage {
  id?: string;
  event: string;
  data: unknown;
}

function readSseStream(
  url: string,
  stopWhen: (events: SseMessage[]) => boolean,
  options: { timeoutMs?: number; lastEventId?: string; cookie?: string } = {},
): { promise: Promise<SseMessage[]>; abort: () => void } {
  const timeoutMs = options.timeoutMs ?? 5000;
  const controller = new AbortController();
  const headers: Record<string, string> = {};
  if (options.lastEventId !== undefined) {
    headers["Last-Event-ID"] = options.lastEventId;
  }
  if (options.cookie !== undefined) {
    headers.Cookie = options.cookie;
  }

  const promise = new Promise<SseMessage[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out waiting for SSE events from ${url}`));
    }, timeoutMs);

    const events: SseMessage[] = [];
    const req = http.get(url, { signal: controller.signal, headers }, (res) => {
      if (res.statusCode !== 200) {
        clearTimeout(timer);
        reject(new Error(`Unexpected SSE status ${res.statusCode}`));
        return;
      }
      res.setEncoding("utf8");
      let buffer = "";
      res.on("data", (chunk: string) => {
        buffer += chunk;
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const frame = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          if (!frame.startsWith(":") && frame.trim().length > 0) {
            let eventName = "message";
            let eventId: string | undefined;
            const dataLines: string[] = [];
            for (const line of frame.split("\n")) {
              if (line.startsWith("id:")) {
                eventId = line.slice("id:".length).trim();
              } else if (line.startsWith("event:")) {
                eventName = line.slice("event:".length).trim();
              } else if (line.startsWith("data:")) {
                dataLines.push(line.slice("data:".length).trim());
              }
            }
            const rawData = dataLines.join("\n");
            let parsed: unknown = rawData;
            try {
              parsed = JSON.parse(rawData);
            } catch {
              // Keep raw text if not JSON.
            }
            events.push({
              ...(eventId !== undefined ? { id: eventId } : {}),
              event: eventName,
              data: parsed,
            });
            if (stopWhen(events)) {
              clearTimeout(timer);
              req.destroy();
              resolve(events);
              return;
            }
          }
          boundary = buffer.indexOf("\n\n");
        }
      });
      res.on("error", (err) => {
        if (controller.signal.aborted) {
          clearTimeout(timer);
          resolve(events);
          return;
        }
        clearTimeout(timer);
        reject(err);
      });
    });

    req.on("error", (err) => {
      if (controller.signal.aborted) {
        clearTimeout(timer);
        resolve(events);
        return;
      }
      clearTimeout(timer);
      reject(err);
    });
  });

  return {
    promise,
    abort: () => controller.abort(),
  };
}

test("HTTP integration: 303 session creation, Home/Session rendering, and safe 400/404 responses", async () => {
  const { identity, cookie } = await createAuthedIdentity();
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const homeRes = await fetch(`${url}/`, { headers: { Cookie: cookie } });
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.match(homeHtml, /archon-lite-theme/);
    assert.ok(
      homeHtml.indexOf("archon-lite-theme") < homeHtml.indexOf('/assets/styles.css'),
      "inline theme bootstrap script must precede stylesheet link",
    );

    // Create session via form POST -> 303 redirect to /sessions/:id
    const createRes = await fetch(`${url}/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie },
      body: "title=Integration+Session",
      redirect: "manual",
    });
    assert.equal(createRes.status, 303);
    const location = createRes.headers.get("location");
    assert.ok(location && /^\/sessions\/[0-9a-f-]+$/i.test(location));

    // Home now contains a real <a href="/sessions/:id"> link
    const updatedHomeHtml = await (
      await fetch(`${url}/`, { headers: { Cookie: cookie } })
    ).text();
    assert.ok(updatedHomeHtml.includes(`href="${location}"`));
    assert.ok(updatedHomeHtml.includes("Integration Session"));

    // Blank prompt returns 400 without mutating history
    const blankRes = await fetch(`${url}${location}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Cookie: cookie,
      },
      body: JSON.stringify({ prompt: "   " }),
    });
    assert.equal(blankRes.status, 400);
    const blankBody = (await blankRes.json()) as { error: string };
    assert.match(blankBody.error, /empty/i);

    // Unknown session returns 404 for GET, POST, and SSE
    const missingPage = await fetch(`${url}/sessions/does-not-exist`, {
      headers: { Cookie: cookie },
    });
    assert.equal(missingPage.status, 404);
    const missingPrompt = await fetch(`${url}/sessions/does-not-exist/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "hello" }),
    });
    assert.equal(missingPrompt.status, 404);
    const missingEvents = await fetch(`${url}/sessions/does-not-exist/events`, {
      headers: { Cookie: cookie },
    });
    assert.equal(missingEvents.status, 404);

    // Static asset serves CSS and rejects traversal
    const cssRes = await fetch(`${url}/assets/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get("content-type") ?? "", /text\/css/);
    const traversalRes = await fetch(`${url}/assets/../index.ts`, {
      headers: { Cookie: cookie },
    });
    assert.equal(traversalRes.status, 404);
  } finally {
    await server.stop();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("SSE integration: streams live deltas before terminal status, handles failure + recovery, and cleans up disconnects", async () => {
  const { identity, cookie } = await createAuthedIdentity();
  const adapter = createOfflineCopilotAdapter({ offlineScript: createDeterministicScript([
      { chunks: HOSTILE_MARKDOWN_CHUNKS, delayMs: 5 },
      MID_RUN_FAILURE_FIXTURE,
      { chunks: ["Recovered ", "cleanly."], delayMs: 5 },
    ]),
  });
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const created = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "SSE Test" },
    );

    // Connect SSE stream and wait until we observe session.snapshot + finished for run 1
    let sawSnapshot = false;
    const sse1 = readSseStream(
      `${url}/sessions/${created.id}/events`,
      (events) => {
        if (events.some((e) => e.event === "session.snapshot")) {
          sawSnapshot = true;
        }
        return events.some(
          (e) =>
            e.event === "run.status" &&
            typeof e.data === "object" &&
            e.data !== null &&
            (e.data as { status?: string }).status === "finished",
        );
      },
      { cookie },
    );

    // Wait briefly for SSE subscription to attach
    for (let i = 0; i < 40 && server.activeSseCount() === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(server.activeSseCount(), 1);

    const submit1 = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "run hostile markdown" }),
    });
    assert.equal(submit1.status, 201);

    const events1 = await sse1.promise;
    assert.equal(sawSnapshot, true);
    assert.ok(events1.every((e) => e.id !== undefined && /^\d+$/.test(e.id)), "every SSE event must carry numeric id");

    const firstDeltaIdx = events1.findIndex((e) => e.event === "assistant.delta");
    const finishedIdx = events1.findIndex(
      (e) =>
        e.event === "run.status" &&
        (e.data as { status?: string }).status === "finished",
    );
    assert.ok(firstDeltaIdx >= 0, "expected assistant.delta events");
    assert.ok(finishedIdx > firstDeltaIdx, "deltas must stream before terminal finished status");

    // Wait for disconnect cleanup on server
    for (let i = 0; i < 40 && server.activeSseCount() > 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(server.activeSseCount(), 0, "disconnected SSE subscriber must be cleaned up");

    // Reloaded server-rendered HTML must escape hostile Markdown safely (A-03)
    const renderedHtml = await (
      await fetch(`${url}/sessions/${created.id}`, { headers: { Cookie: cookie } })
    ).text();
    assert.doesNotMatch(renderedHtml, /<script>window\.__xss/i);
    assert.match(renderedHtml, /&lt;script&gt;window\.__xss = true;&lt;\/script&gt;/);
    assert.doesNotMatch(renderedHtml, /href="javascript:/i);
    assert.match(renderedHtml, /href="https:\/\/example\.com\/docs"/);

    // Mid-run failure followed by queued recovery
    const sse2 = readSseStream(
      `${url}/sessions/${created.id}/events`,
      (events) => {
        const statuses = events
          .filter((e) => e.event === "run.status")
          .map((e) => (e.data as { status?: string }).status);
        return statuses.includes("failed") && statuses.includes("finished");
      },
      { cookie },
    );

    for (let i = 0; i < 40 && server.activeSseCount() === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    const failSubmit = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "trigger failure" }),
    });
    assert.equal(failSubmit.status, 201);

    const recoverySubmit = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "recover after failure" }),
    });
    assert.equal(recoverySubmit.status, 201);

    const events2 = await sse2.promise;
    const failedEvent = events2.find(
      (e) => e.event === "run.status" && (e.data as { status?: string }).status === "failed",
    );
    assert.ok(failedEvent);
    const failedError = (failedEvent.data as { errorMessage?: string }).errorMessage ?? "";
    assert.match(failedError, /\[REDACTED\]/);
    assert.doesNotMatch(failedError, /ghp_/);

    // Verify all history remains intact after failure
    const snapshot = await sessions.getSession(created.id);
    assert.equal(snapshot.runs.length, 3);
    assert.equal(snapshot.runs[0]?.status, "finished");
    assert.equal(snapshot.runs[1]?.status, "failed");
    assert.equal(snapshot.runs[2]?.status, "finished");
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("HTTP integration: unexpected internal errors return safe 500 without leaking stack traces", async () => {
  const { identity, cookie } = await createAuthedIdentity();
  const brokenStore = {
    async createSession() {
      throw new Error("boom with secret token ghp_1234567890abcdef123456");
    },
    async listSessions() {
      throw new Error("unexpected storage crash");
    },
    async getSession() {
      throw new Error("unexpected get crash");
    },
    async claimTurn() {
      throw new Error("unexpected claim crash");
    },
    async submitPrompt() {
      throw new Error("unexpected submit crash");
    },
    subscribe() {
      throw new Error("unexpected subscribe crash");
    },
  };

  const server = createWebServer({ identity, sessions: brokenStore, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const res = await fetch(`${url}/`, { headers: { Cookie: cookie } });
    assert.equal(res.status, 500);
    const body = await res.text();
    assert.match(body, /Internal Server Error/i);
    assert.doesNotMatch(body, /unexpected storage crash/);
    assert.doesNotMatch(body, /at Object\./);
  } finally {
    await server.stop();
    await identity.dispose();
  }
});

test("HTTP integration: createWebServer refuses 0.0.0.0 and :: bind addresses", async () => {
  const { identity } = await createAuthedIdentity();
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  try {
    assert.throws(
      () => createWebServer({ identity, sessions, host: "0.0.0.0", port: 0 }),
      InvalidBindHostError,
    );
    assert.throws(
      () => createWebServer({ identity, sessions, host: "::", port: 0 }),
      InvalidBindHostError,
    );
  } finally {
    await adapter.dispose();
    await identity.dispose();
  }
});

test("HTTP integration: idempotent requestId retries, 409 conflict, and Stop/Resume/Answer routes", async () => {
  const { identity, cookie } = await createAuthedIdentity();
  const adapter = createOfflineCopilotAdapter();
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const created = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "v0.2 Controls" },
    );

    // 1. Idempotent prompt submission
    const first = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "[fixture:waiting] deploy check", requestId: "req-1" }),
    });
    assert.equal(first.status, 201);
    const firstBody = (await first.json()) as { run: { id: string }; deduplicated?: boolean };
    assert.equal(firstBody.deduplicated, false);

    // Identical retry -> 200 with same runId
    const retry = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "[fixture:waiting] deploy check", requestId: "req-1" }),
    });
    assert.equal(retry.status, 200);
    const retryBody = (await retry.json()) as { run: { id: string }; deduplicated?: boolean };
    assert.equal(retryBody.run.id, firstBody.run.id);
    assert.equal(retryBody.deduplicated, true);

    // Same requestId with different content -> 409 Conflict
    const conflict = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      body: JSON.stringify({ prompt: "changed prompt content", requestId: "req-1" }),
    });
    assert.equal(conflict.status, 409);

    // Wait for run to enter waiting state
    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(created.id)).runs[0]?.status === "waiting") {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal((await sessions.getSession(created.id)).runs[0]?.status, "waiting");

    // Blank answer -> 400
    const blankAns = await fetch(
      `${url}/sessions/${created.id}/runs/${firstBody.run.id}/answer`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
        body: JSON.stringify({ answer: "   " }),
      },
    );
    assert.equal(blankAns.status, 400);

    // Unknown run -> 404
    const missingRun = await fetch(
      `${url}/sessions/${created.id}/runs/no-such-run/stop`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      },
    );
    assert.equal(missingRun.status, 404);

    // Resume while waiting -> 409 InvalidRunTransitionError
    const badResume = await fetch(
      `${url}/sessions/${created.id}/runs/${firstBody.run.id}/resume`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      },
    );
    assert.equal(badResume.status, 409);

    // Stop waiting run -> 200
    const stopRes = await fetch(
      `${url}/sessions/${created.id}/runs/${firstBody.run.id}/stop`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      },
    );
    assert.equal(stopRes.status, 200);
    const stopBody = (await stopRes.json()) as { run: { status: string } };
    assert.equal(stopBody.run.status, "stopped");

    // Late answer after Stop -> 409 InvalidRunTransitionError
    const lateAnswer = await fetch(
      `${url}/sessions/${created.id}/runs/${firstBody.run.id}/answer`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
        body: JSON.stringify({ answer: "production" }),
      },
    );
    assert.equal(lateAnswer.status, 409);

    // Resume stopped run -> 200 -> re-enters waiting -> Answer -> finished
    const resumeRes = await fetch(
      `${url}/sessions/${created.id}/runs/${firstBody.run.id}/resume`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
      },
    );
    assert.equal(resumeRes.status, 200);

    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(created.id)).runs[0]?.status === "waiting") {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal((await sessions.getSession(created.id)).runs[0]?.status, "waiting");

    const answerRes = await fetch(
      `${url}/sessions/${created.id}/runs/${firstBody.run.id}/answer`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json", Cookie: cookie },
        body: JSON.stringify({ answer: "staging" }),
      },
    );
    assert.equal(answerRes.status, 200);

    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(created.id)).runs[0]?.status === "finished") {
        break;
      }
      await new Promise((r) => setTimeout(r, 15));
    }
    const finalSnap = await sessions.getSession(created.id);
    assert.equal(finalSnap.runs[0]?.status, "finished");
    assert.match(finalSnap.turns[1]?.content ?? "", /staging/);
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});

test("SSE integration: Last-Event-ID strict replay, malformed cursor fallback, and evicted cursor snapshot fallback", async () => {
  const { identity, cookie } = await createAuthedIdentity();
  const adapter = createOfflineCopilotAdapter({ offlineScript: () => ({
      chunks: ["alpha ", "beta ", "gamma"],
      delayMs: 1,
    }),
  });
  const sessions = createTestSessionStore({ adapter });
  const server = createWebServer({ identity, sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const created = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "SSE Replay" },
    );
    await sessions.submitPrompt(created.id, { githubId: "1001", login: "alice" }, "first prompt");

    for (let i = 0; i < 60; i += 1) {
      if ((await sessions.getSession(created.id)).runs[0]?.status === "finished") {
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    const snapAfter1 = await sessions.getSession(created.id);
    assert.ok(snapAfter1.lastEventSeq >= 5);

    // 1. Valid Last-Event-ID replays strictly events > cursor (no session.snapshot)
    const cursor = 2;
    const replayStream = readSseStream(
      `${url}/sessions/${created.id}/events`,
      (events) =>
        events.some(
          (e) =>
            e.event === "run.status" &&
            (e.data as { status?: string }).status === "finished",
        ),
      { lastEventId: String(cursor), cookie },
    );
    const replayed = await replayStream.promise;
    assert.equal(
      replayed.some((e) => e.event === "session.snapshot"),
      false,
      "retained cursor must replay incremental events without snapshot",
    );
    const replayedIds = replayed.map((e) => Number(e.id));
    assert.ok(replayedIds.every((id) => id > cursor), "replayed IDs must be strictly > cursor");
    assert.equal(replayedIds[0], cursor + 1);
    assert.equal(replayedIds.at(-1), snapAfter1.lastEventSeq);

    // 2. Malformed Last-Event-ID falls back to session.snapshot
    const malformedStream = readSseStream(
      `${url}/sessions/${created.id}/events`,
      (events) => events.length >= 1,
      { lastEventId: "not-a-number", cookie },
    );
    const malformedEvents = await malformedStream.promise;
    assert.equal(malformedEvents[0]?.event, "session.snapshot");

    // 3. Evicted Last-Event-ID (> 500 events) falls back to session.snapshot
    const evictedAdapter = createOfflineCopilotAdapter({ offlineScript: () => ({
        chunks: Array.from({ length: 120 }, (_, i) => `c${i} `),
        delayMs: 0,
      }),
    });
    const evictedSessions = createTestSessionStore({ adapter: evictedAdapter });
    const evictedServer = createWebServer({
      identity,
      sessions: evictedSessions,
      host: "127.0.0.1",
      port: 0,
    });
    const { url: evictedUrl } = await evictedServer.start();
    try {
      const s2 = await evictedSessions.createSession(
        { githubId: "1001", login: "alice" },
        { title: "Eviction Test" },
      );
      for (let r = 0; r < 5; r += 1) {
        await evictedSessions.submitPrompt(s2.id, { githubId: "1001", login: "alice" }, `batch ${r}`);
      }
      for (let i = 0; i < 200; i += 1) {
        const snap = await evictedSessions.getSession(s2.id);
        if (snap.runs.length === 5 && snap.runs.every((r) => r.status === "finished")) {
          break;
        }
        await new Promise((r) => setTimeout(r, 15));
      }
      const evictedSnap = await evictedSessions.getSession(s2.id);
      assert.ok(evictedSnap.lastEventSeq > 500, "expected > 500 events to trigger rollover");
      const evictedStream = readSseStream(
        `${evictedUrl}/sessions/${s2.id}/events`,
        (events) => events.length >= 1,
        { lastEventId: "1", cookie },
      );
      const evictedEvents = await evictedStream.promise;
      assert.equal(evictedEvents[0]?.event, "session.snapshot");
    } finally {
      await evictedServer.stop();
      await evictedSessions.dispose();
      await evictedAdapter.dispose();
    }
  } finally {
    await server.stop();
    await sessions.dispose();
    await adapter.dispose();
    await identity.dispose();
  }
});
