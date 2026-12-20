import assert from "node:assert/strict";
import test from "node:test";
import { createAgentTools } from "../../src/agent-tools/index.ts";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";
import {
  REDACTION_WITHHELD_MARKER,
  createRedactor,
} from "../../src/redaction/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { createWebServer } from "../../src/web/index.ts";

async function signInAndGetCookie(baseUrl: string, accountId: string): Promise<string> {
  const res = await fetch(`${baseUrl}/auth/standin`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ account: accountId }).toString(),
    redirect: "manual",
  });
  assert.equal(res.status, 303);
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "expected Set-Cookie on standin sign-in");
  return setCookie.split(";")[0]!;
}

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

test("C-01 renders distinct attributed agent_note over HTTP and live SSE, and withholds display failures across HTML and SSE", async () => {
  const identity = createIdentityStore({
    authMode: "standin",
    admittedGithubIds: ["1001", "1002"],
    ownerGithubId: "1001",
    cookieSecret: "test-secret-notes-redaction",
  });
  await identity.migrate();
  await identity.setCredential("1001", "copilotToken", "alice-tok");
  await identity.setCredential("1002", "copilotToken", "bob-tok");

  const adapter = createCopilotAdapter({ mode: "offline" });
  const sessions = createSessionStore({ adapter, identity });
  const memory = createMemoryStore();
  await sessions.migrate();
  await memory.migrate();

  const agentTools = createAgentTools({ sessions, memory });
  adapter.setToolProvider?.(agentTools.createToolSet);

  // Controlled display redactor that throws on a specific test marker (no production bypass)
  const displayRedactor = createRedactor({
    transform: (input: string) => {
      if (input.includes("TRIGGER_DISPLAY_REDACTION_FAILURE")) {
        throw new Error("Simulated display redactor fault");
      }
      return input;
    },
  });

  const web = createWebServer({
    identity,
    sessions,
    host: "127.0.0.1",
    port: 0,
    sseAuthCheckIntervalMs: 80,
    redactor: displayRedactor,
  });

  const addr = await web.start();
  try {
    const aliceCookie = await signInAndGetCookie(addr.url, "1001");
    const bobCookie = await signInAndGetCookie(addr.url, "1002");

    // 1. Seed an earlier decision session
    const earlier = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "Earlier Architecture Decision" },
    );
    await sessions.submitPrompt(
      earlier.id,
      { githubId: "1001", login: "alice" },
      "Decision: use PostgreSQL transactional locking.",
    );
    await waitFor(async () => (await sessions.getSession(earlier.id)).runs[0]?.status === "finished");

    // 2. Create Alice's workflow session and open an SSE stream BEFORE submitting
    const session = await sessions.createSession(
      { githubId: "1001", login: "alice" },
      { title: "Notes & Redaction Session" },
    );

    const sseController = new AbortController();
    const sseRes = await fetch(`${addr.url}/sessions/${session.id}/events`, {
      headers: { Cookie: aliceCookie },
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);
    const sseReader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const sseDone = (async () => {
      try {
        while (true) {
          const { value, done } = await sseReader.read();
          if (done) break;
          sseBuffer += decoder.decode(value, { stream: true });
        }
      } catch {
        // Expected on abort
      }
    })();

    // Submit [fixture:tool-workflow] via HTTP
    const promptRes = await fetch(`${addr.url}/sessions/${session.id}/prompts`, {
      method: "POST",
      headers: {
        Cookie: aliceCookie,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: '[fixture:tool-workflow] query="transactional locking"',
      }),
    });
    assert.equal(promptRes.status, 201);

    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "finished");
    await waitFor(() => sseBuffer.includes("event: agent.note") && sseBuffer.includes('"status":"finished"'));

    // Also submit a prompt that triggers a controlled display redaction failure
    const failPromptRes = await fetch(`${addr.url}/sessions/${session.id}/prompts`, {
      method: "POST",
      headers: {
        Cookie: aliceCookie,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        prompt: "Echo TRIGGER_DISPLAY_REDACTION_FAILURE please",
      }),
    });
    assert.equal(failPromptRes.status, 201);
    await waitFor(async () => (await sessions.getSession(session.id)).runs[1]?.status === "finished");
    await waitFor(() => sseBuffer.includes(REDACTION_WITHHELD_MARKER));

    sseController.abort();
    await sseDone;

    // Verify SSE delivered distinct agent.note event AND withheld display failure without raw text
    assert.match(sseBuffer, /event: agent\.note/);
    assert.match(sseBuffer, /"kind":"agent_note"/);
    assert.match(sseBuffer, /"authorLogin":"alice"/);
    assert.ok(sseBuffer.includes(REDACTION_WITHHELD_MARKER));
    assert.equal(
      sseBuffer.includes("TRIGGER_DISPLAY_REDACTION_FAILURE"),
      false,
      "SSE must never emit raw content when display redaction fails",
    );

    // Verify server-rendered HTML renders distinct agent_note and withheld marker
    const htmlRes = await fetch(`${addr.url}/sessions/${session.id}`, {
      headers: { Cookie: aliceCookie },
    });
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /class="message message--agent-note"/);
    assert.match(html, /data-turn-kind="agent_note"/);
    assert.match(html, /<span class="agent-note-badge">Agent note<\/span> on behalf of <strong>@alice<\/strong>/);
    assert.ok(html.includes(REDACTION_WITHHELD_MARKER));
    assert.equal(
      html.includes("TRIGGER_DISPLAY_REDACTION_FAILURE"),
      false,
      "HTML must never render raw content when display redaction fails",
    );

    // 3. Verify revoked viewer (Bob) receives zero post-revocation agent.note events
    const bobController = new AbortController();
    const bobRes = await fetch(`${addr.url}/sessions/${session.id}/events`, {
      headers: { Cookie: bobCookie },
      signal: bobController.signal,
    });
    assert.equal(bobRes.status, 200);
    const bobReader = bobRes.body!.getReader();
    let bobBuffer = "";
    const bobDone = (async () => {
      try {
        while (true) {
          const { value, done } = await bobReader.read();
          if (done) break;
          bobBuffer += decoder.decode(value, { stream: true });
        }
      } catch {
        // Expected on close
      }
    })();

    // Wait for initial snapshot then revoke Bob
    await waitFor(() => bobBuffer.includes("event: session.snapshot"));
    const lengthAtRevoke = bobBuffer.length;
    await identity.revokeAdmission("1001", "1002");

    // Wait for periodic SSE auth check to close Bob's stream, then emit another agent note
    await new Promise((r) => setTimeout(r, 150));
    await sessions.submitPrompt(
      session.id,
      { githubId: "1001", login: "alice" },
      '[fixture:tool-workflow] note="Post-revocation private note"',
    );
    await waitFor(async () => (await sessions.getSession(session.id)).runs[2]?.status === "finished");
    await new Promise((r) => setTimeout(r, 100));

    bobController.abort();
    await bobDone;

    assert.equal(
      bobBuffer.slice(lengthAtRevoke).includes("Post-revocation private note"),
      false,
      "revoked viewer must receive zero post-revocation agent note bytes",
    );
  } finally {
    await web.stop();
    await sessions.dispose();
    await adapter.dispose();
    await memory.dispose();
    await identity.dispose();
  }
});
