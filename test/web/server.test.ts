import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import {
  HOSTILE_MARKDOWN_CHUNKS,
  MID_RUN_FAILURE_FIXTURE,
  createCopilotAdapter,
  createDeterministicScript,
} from "../../src/copilot-adapter/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { createWebServer } from "../../src/web/index.ts";

interface SseMessage {
  event: string;
  data: unknown;
}

function readSseStream(
  url: string,
  stopWhen: (events: SseMessage[]) => boolean,
  timeoutMs = 5000,
): { promise: Promise<SseMessage[]>; abort: () => void } {
  const controller = new AbortController();
  const promise = new Promise<SseMessage[]>((resolve, reject) => {
    const timer = setTimeout(() => {
      controller.abort();
      reject(new Error(`Timed out waiting for SSE events from ${url}`));
    }, timeoutMs);

    const events: SseMessage[] = [];
    const req = http.get(url, { signal: controller.signal }, (res) => {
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
            const dataLines: string[] = [];
            for (const line of frame.split("\n")) {
              if (line.startsWith("event:")) {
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
            events.push({ event: eventName, data: parsed });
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
  const adapter = createCopilotAdapter({ mode: "offline" });
  const sessions = createSessionStore({ adapter });
  const server = createWebServer({ sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const homeRes = await fetch(`${url}/`);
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
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "title=Integration+Session",
      redirect: "manual",
    });
    assert.equal(createRes.status, 303);
    const location = createRes.headers.get("location");
    assert.ok(location && /^\/sessions\/[0-9a-f-]+$/i.test(location));

    // Home now contains a real <a href="/sessions/:id"> link
    const updatedHomeHtml = await (await fetch(`${url}/`)).text();
    assert.ok(updatedHomeHtml.includes(`href="${location}"`));
    assert.ok(updatedHomeHtml.includes("Integration Session"));

    // Blank prompt returns 400 without mutating history
    const blankRes = await fetch(`${url}${location}/prompts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({ prompt: "   " }),
    });
    assert.equal(blankRes.status, 400);
    const blankBody = (await blankRes.json()) as { error: string };
    assert.match(blankBody.error, /empty/i);

    // Unknown session returns 404 for GET, POST, and SSE
    const missingPage = await fetch(`${url}/sessions/does-not-exist`);
    assert.equal(missingPage.status, 404);
    const missingPrompt = await fetch(`${url}/sessions/does-not-exist/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ prompt: "hello" }),
    });
    assert.equal(missingPrompt.status, 404);
    const missingEvents = await fetch(`${url}/sessions/does-not-exist/events`);
    assert.equal(missingEvents.status, 404);

    // Static asset serves CSS and rejects traversal
    const cssRes = await fetch(`${url}/assets/styles.css`);
    assert.equal(cssRes.status, 200);
    assert.match(cssRes.headers.get("content-type") ?? "", /text\/css/);
    const traversalRes = await fetch(`${url}/assets/../index.ts`);
    assert.equal(traversalRes.status, 404);
  } finally {
    await server.stop();
    await adapter.dispose();
  }
});

test("SSE integration: streams live deltas before terminal status, handles failure + recovery, and cleans up disconnects", async () => {
  const adapter = createCopilotAdapter({
    mode: "offline",
    offlineScript: createDeterministicScript([
      { chunks: HOSTILE_MARKDOWN_CHUNKS, delayMs: 5 },
      MID_RUN_FAILURE_FIXTURE,
      { chunks: ["Recovered ", "cleanly."], delayMs: 5 },
    ]),
  });
  const sessions = createSessionStore({ adapter });
  const server = createWebServer({ sessions, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const created = sessions.createSession({ title: "SSE Test" });

    // Connect SSE stream and wait until we observe snapshot + finished for run 1
    let sawSnapshot = false;
    const sse1 = readSseStream(
      `${url}/sessions/${created.id}/events`,
      (events) => {
        if (events.some((e) => e.event === "snapshot")) {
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
    );

    // Wait briefly for SSE subscription to attach
    for (let i = 0; i < 40 && server.activeSseCount() === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.equal(server.activeSseCount(), 1);

    const submit1 = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ prompt: "run hostile markdown" }),
    });
    assert.equal(submit1.status, 202);

    const events1 = await sse1.promise;
    assert.equal(sawSnapshot, true);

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
    const renderedHtml = await (await fetch(`${url}/sessions/${created.id}`)).text();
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
    );

    for (let i = 0; i < 40 && server.activeSseCount() === 0; i += 1) {
      await new Promise((r) => setTimeout(r, 10));
    }

    const failSubmit = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ prompt: "trigger failure" }),
    });
    assert.equal(failSubmit.status, 202);

    const recoverySubmit = await fetch(`${url}/sessions/${created.id}/prompts`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ prompt: "recover after failure" }),
    });
    assert.equal(recoverySubmit.status, 202);

    const events2 = await sse2.promise;
    const failedEvent = events2.find(
      (e) => e.event === "run.status" && (e.data as { status?: string }).status === "failed",
    );
    assert.ok(failedEvent);
    const failedError = (failedEvent.data as { errorMessage?: string }).errorMessage ?? "";
    assert.match(failedError, /\[REDACTED\]/);
    assert.doesNotMatch(failedError, /ghp_/);

    // Verify all history remains intact after failure
    const snapshot = sessions.getSession(created.id);
    assert.equal(snapshot.runs.length, 3);
    assert.equal(snapshot.runs[0]?.status, "finished");
    assert.equal(snapshot.runs[1]?.status, "failed");
    assert.equal(snapshot.runs[2]?.status, "finished");
  } finally {
    await server.stop();
    await adapter.dispose();
  }
});

test("HTTP integration: unexpected internal errors return safe 500 without leaking stack traces", async () => {
  const brokenStore = {
    createSession() {
      throw new Error("boom with secret token ghp_1234567890abcdef123456");
    },
    listSessions() {
      throw new Error("unexpected storage crash");
    },
    getSession() {
      throw new Error("unexpected get crash");
    },
    submitPrompt() {
      throw new Error("unexpected submit crash");
    },
    subscribe() {
      throw new Error("unexpected subscribe crash");
    },
  };

  const server = createWebServer({ sessions: brokenStore, host: "127.0.0.1", port: 0 });
  const { url } = await server.start();

  try {
    const res = await fetch(`${url}/`);
    assert.equal(res.status, 500);
    const body = await res.text();
    assert.match(body, /Internal Server Error/i);
    assert.doesNotMatch(body, /unexpected storage crash/);
    assert.doesNotMatch(body, /at Object\./);
  } finally {
    await server.stop();
  }
});
