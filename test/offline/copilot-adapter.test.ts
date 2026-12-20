// C-04 real adapter over a scripted SDK boundary: A-02 settings and permission
// policy, lazy retryable client, streaming, and A-05 error mapping.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { test } from "node:test";
import { AgentError } from "../../src/agent/agent.ts";
import { classifyError, createCopilotAgent, denyAllPermissions } from "../../src/agent/copilot.ts";
import { FAKE_TOKEN, hostileError, leaks } from "../support/hostile.ts";
import { createScriptedSdk, delta } from "../support/scripted-sdk.ts";

const repoRoot = resolve(import.meta.dirname, "../..");

async function rejection(promise: Promise<unknown>): Promise<AgentError> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof AgentError, `expected AgentError, got ${String(error)}`);
    assert.ok(!leaks(error.message), "message leaks raw error");
    assert.ok(!leaks(String(error.stack)), "stack leaks raw error");
    assert.ok(!leaks(JSON.stringify(error)), "fields leak raw error");
    return error;
  }
  assert.fail("expected a rejection");
}

test("sessions are chat-only: streaming, no tools, empty folder outside the repository (A-02)", async () => {
  const sdk = createScriptedSdk();
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  try {
    assert.equal(sdk.starts, 0, "client starts lazily");
    await agent.openConversation();
    await agent.openConversation();
    assert.equal(sdk.clientDirectories.length, 1, "one client per process");
    assert.equal(sdk.starts, 1);
    assert.equal(sdk.sessionSettings.length, 2, "one SDK session per conversation");
    for (const settings of sdk.sessionSettings) {
      assert.equal(settings.streaming, true);
      assert.deepEqual(settings.availableTools, []);
      assert.equal(settings.onPermissionRequest, denyAllPermissions);
      const dir = settings.workingDirectory;
      assert.equal(dir, sdk.clientDirectories[0], "client runs in the same folder");
      assert.ok((await stat(dir)).isDirectory());
      assert.deepEqual(await readdir(dir), [], "working folder is empty");
      assert.ok(relative(repoRoot, dir).startsWith(".."), "working folder is outside the repository");
    }
  } finally {
    await agent.close();
  }
});

test("every permission request is denied, independently of the tool settings (A-02)", () => {
  const requests = [
    { kind: "shell", fullCommandText: "rm -rf /", intention: "x" },
    { kind: "write", fileName: "a.txt", diff: "" },
    { kind: "read", path: "C:\\Users\\someone\\secret.txt" },
    { kind: "url", url: "https://example.invalid" },
    { kind: "mcp", serverName: "s", toolName: "t", args: {} },
    { kind: "unknown-future-kind" },
    undefined,
  ];
  for (const request of requests) assert.deepEqual(denyAllPermissions(request), { kind: "reject" });
});

test("reply deltas from the main agent stream in order; the final text is returned", async () => {
  const sdk = createScriptedSdk({
    turn: () => ({
      events: [delta("Hel"), delta("sub-agent text", "agent-7"), { type: "tool.execution_start", data: {} }, delta("lo")],
      reply: { type: "assistant.message", data: { content: "Hello" } },
    }),
  });
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  try {
    const conversation = await agent.openConversation();
    const deltas: string[] = [];
    assert.equal(await conversation.send("hi", (text) => deltas.push(text)), "Hello");
    assert.deepEqual(deltas, ["Hel", "lo"]);
    assert.deepEqual(sdk.prompts, ["hi"]);
  } finally {
    await agent.close();
  }
});

test("without a final message the streamed text is the reply", async () => {
  const sdk = createScriptedSdk({ turn: () => ({ events: [delta("whole "), delta("reply")], reply: undefined }) });
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  try {
    const conversation = await agent.openConversation();
    assert.equal(await conversation.send("hi", () => {}), "whole reply");
  } finally {
    await agent.close();
  }
});

test("onEvent observes event types only", async () => {
  const seen: unknown[] = [];
  const sdk = createScriptedSdk({
    turn: () => ({ events: [delta("secret reply text")], reply: { data: { content: "secret reply text" } } }),
  });
  const agent = createCopilotAgent({ createClient: sdk.createClient, onEvent: (type) => seen.push(type) });
  try {
    await (await agent.openConversation()).send("hi", () => {});
    assert.deepEqual(seen, ["assistant.message_delta"]);
  } finally {
    await agent.close();
  }
});

test("a failed client start rejects with a category only and is retried on the next conversation", async () => {
  const sdk = createScriptedSdk({
    start: (attempt) => {
      if (attempt === 1) throw hostileError();
    },
  });
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  try {
    const error = await rejection(agent.openConversation());
    assert.equal(error.category, "unavailable");
    assert.equal(error.causeType, "Error");
    assert.equal(sdk.stops, 1, "the failed client is stopped");
    await agent.openConversation();
    assert.equal(sdk.starts, 2, "client started again");
    assert.equal(sdk.clientDirectories.length, 2, "a fresh client replaces the failed one");
  } finally {
    await agent.close();
  }
});

test("structured auth status reports not-signed-in, then the next conversation retries", async () => {
  const sdk = createScriptedSdk({
    authStatus: (attempt) => ({ isAuthenticated: attempt > 1, statusMessage: `token ${FAKE_TOKEN}` }),
  });
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  try {
    const error = await rejection(agent.openConversation());
    assert.equal(error.category, "not-signed-in");
    await agent.openConversation();
    assert.equal(sdk.starts, 2);
  } finally {
    await agent.close();
  }
});

test("a session creation failure without structure drops the client; the next open starts a new one", async () => {
  const sdk = createScriptedSdk({
    createSession: (attempt) => {
      if (attempt === 1) throw hostileError();
    },
  });
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  try {
    assert.equal((await rejection(agent.openConversation())).category, "unavailable");
    await agent.openConversation();
    assert.equal(sdk.clientDirectories.length, 2);
  } finally {
    await agent.close();
  }
});

test("turn failures map to categories from structured evidence only (A-05)", async () => {
  const cases: Array<[string, unknown, string]> = [
    ["auth error type", hostileError({ data: { errorType: "authentication", message: FAKE_TOKEN } }), "not-signed-in"],
    ["HTTP 401", hostileError({ data: { errorType: "query", statusCode: 401 } }), "not-signed-in"],
    ["quota", hostileError({ data: { errorType: "quota", statusCode: 402 } }), "model"],
    ["rate limit", hostileError({ data: { errorType: "rate_limit" } }), "model"],
    ["socket reset", hostileError({ code: "ECONNRESET" }), "network"],
    ["DNS cause", hostileError({ cause: { code: "ENOTFOUND" } }), "network"],
    ["auth words only", new Error(`Not logged in: ${FAKE_TOKEN}`), "unavailable"],
    ["timeout", new Error("Timeout after 600000ms waiting for response completion"), "unavailable"],
    ["thrown string", `raw ${FAKE_TOKEN}`, "unavailable"],
  ];
  for (const [name, raw, category] of cases) {
    const sdk = createScriptedSdk({
      turn: (prompt) => (prompt === "fail" ? { events: [delta("partial")], error: raw } : { reply: { data: { content: "ok" } } }),
    });
    const agent = createCopilotAgent({ createClient: sdk.createClient });
    try {
      const conversation = await agent.openConversation();
      const deltas: string[] = [];
      const error = await rejection(conversation.send("fail", (text) => deltas.push(text)));
      assert.equal(error.category, category, name);
      assert.deepEqual(deltas, ["partial"], `${name}: partial text was delivered`);
      assert.equal(sdk.aborts, 1, `${name}: the failed turn is aborted`);
      assert.equal(await conversation.send("again", () => {}), "ok", `${name}: the conversation accepts the next turn`);
    } finally {
      await agent.close();
    }
  }
  assert.equal(classifyError(new AgentError("network")), "network");
  assert.equal(classifyError(null), "unavailable");
});

test("close stops the client and removes only the folder it created", async () => {
  const sdk = createScriptedSdk();
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  await agent.openConversation();
  const dir = sdk.clientDirectories[0];
  assert.ok(dir);
  await agent.close();
  assert.equal(sdk.stops, 1);
  await assert.rejects(stat(dir), { code: "ENOENT" });
  assert.equal((await rejection(agent.openConversation())).category, "unavailable");

  const own = await mkdtemp(join(tmpdir(), "archon-lite-test-"));
  try {
    const sdk2 = createScriptedSdk();
    const agent2 = createCopilotAgent({ createClient: sdk2.createClient, workingDirectory: own });
    await agent2.openConversation();
    assert.equal(sdk2.sessionSettings[0]?.workingDirectory, own);
    await agent2.close();
    assert.ok((await stat(own)).isDirectory(), "a supplied folder is left in place");
  } finally {
    await rm(own, { recursive: true, force: true });
  }
});

test("close before any conversation creates nothing", async () => {
  const sdk = createScriptedSdk();
  const agent = createCopilotAgent({ createClient: sdk.createClient });
  await agent.close();
  assert.equal(sdk.clientDirectories.length, 0);
  assert.equal(sdk.stops, 0);
});
