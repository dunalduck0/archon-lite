// C-04 real adapter over a scripted SDK boundary: A-02 settings and permission policy on new
// and resumed sessions, the SDK home and working folder, resume and its fallbacks, lazy
// retryable client, streaming, and A-05 error mapping.
import assert from "node:assert/strict";
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { AgentError } from "../../src/agent/agent.ts";
import type { Agent } from "../../src/agent/agent.ts";
import { classifyError, clientOptions, createCopilotAgent, denyAllPermissions } from "../../src/agent/copilot.ts";
import type { CopilotAgentOptions } from "../../src/agent/copilot.ts";
import { FAKE_TOKEN, hostileError, leaks } from "../support/hostile.ts";
import { testDataDir } from "../support/isolation.ts";
import type { TestDataDir } from "../support/isolation.ts";
import { createScriptedSdk, delta, rawSdkError } from "../support/scripted-sdk.ts";
import type { ScriptedSdk, ScriptedSdkOptions } from "../support/scripted-sdk.ts";

const dataDirs: TestDataDir[] = [];
after(async () => {
  await Promise.all(dataDirs.map((d) => d.remove()));
});

interface Folders {
  copilotHome: string;
  workingDirectory: string;
}

/** A fresh `<dataDir>/copilot` and empty `<dataDir>/workspace`, as Main prepares them. */
async function folders(): Promise<Folders> {
  const data = await testDataDir();
  dataDirs.push(data);
  const result = { copilotHome: join(data.dir, "copilot"), workingDirectory: join(data.dir, "workspace") };
  await mkdir(result.copilotHome);
  await mkdir(result.workingDirectory);
  return result;
}

async function setup(
  options: ScriptedSdkOptions = {},
  extra: Partial<CopilotAgentOptions> = {},
): Promise<{ sdk: ScriptedSdk; agent: Agent; dirs: Folders }> {
  const sdk = createScriptedSdk(options);
  const dirs = await folders();
  const agent = createCopilotAgent({ ...dirs, ...extra, createClient: sdk.createClient });
  return { sdk, agent, dirs };
}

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

test("new and resumed sessions are chat-only in the same empty workspace (A-02)", async () => {
  const { sdk, agent, dirs } = await setup();
  try {
    assert.equal(sdk.starts, 0, "client starts lazily");
    const first = await agent.openConversation();
    await agent.openConversation();
    const again = await agent.openConversation({ resumeId: first.id });
    assert.equal(again.resumed, true);
    assert.deepEqual(sdk.clients, [dirs], "one client per process, in the given SDK home and workspace");
    assert.equal(sdk.starts, 1);
    assert.equal(sdk.sessionSettings.length, 3, "two created and one resumed SDK session");
    for (const settings of sdk.sessionSettings) {
      assert.equal(settings.streaming, true);
      assert.deepEqual(settings.availableTools, []);
      assert.equal(settings.skipCustomInstructions, true, "instruction discovery is off");
      assert.equal(settings.onPermissionRequest, denyAllPermissions);
      assert.equal(settings.workingDirectory, dirs.workingDirectory);
    }
    assert.ok((await stat(dirs.workingDirectory)).isDirectory());
    assert.deepEqual(await readdir(dirs.workingDirectory), [], "the workspace is empty");
  } finally {
    await agent.close();
  }
});

test("the SDK client runs in the workspace with the given SDK home and its cache inside it", () => {
  const options = clientOptions({ copilotHome: "/data/copilot", workingDirectory: "/data/workspace" });
  assert.equal(options.workingDirectory, "/data/workspace");
  assert.equal(options.baseDirectory, "/data/copilot", "the SDK home (COPILOT_HOME) is <dataDir>/copilot");
  assert.equal(options.env.COPILOT_CACHE_HOME, join("/data/copilot", "cache"), "the runtime cache stays in the SDK home");
  assert.equal(options.env.PATH, process.env.PATH, "the rest of the environment is inherited");
  assert.equal("gitHubToken" in options, false, "no token is ever supplied");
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

test("a conversation carries its SDK session ID; another client resumes it with its context", async () => {
  const { sdk, agent, dirs } = await setup({
    turn: (prompt, { history }) => ({ reply: { data: { content: `${prompt} after [${history.join(", ")}]` } } }),
  });
  let id: string;
  try {
    const fresh = await agent.openConversation();
    assert.equal(fresh.resumed, false);
    assert.match(fresh.id, /^[0-9a-f-]{36}$/);
    id = fresh.id;
    assert.equal(await fresh.send("remember tulip", () => {}), "remember tulip after []");
  } finally {
    await agent.close();
  }
  assert.equal(sdk.stops, 1);
  // A restart: a new adapter and client over the same SDK home.
  const restarted = createCopilotAgent({ ...dirs, createClient: sdk.createClient });
  try {
    const resumed = await restarted.openConversation({ resumeId: id });
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.id, id);
    assert.deepEqual(sdk.resumes, [id]);
    assert.equal(await resumed.send("which flower?", () => {}), "which flower? after [remember tulip]");
    assert.equal(sdk.clients.length, 2);
    assert.deepEqual(sdk.clients[1], dirs);
  } finally {
    await restarted.close();
  }
});

test("a resume failure other than sign-in or network opens a fresh conversation (C-04)", async () => {
  const cases: Array<[string, ScriptedSdkOptions["resumeSession"]]> = [
    ["missing session", undefined],
    ["unstructured", () => {
      throw hostileError();
    }],
    ["structured model error", () => {
      throw rawSdkError("model");
    }],
  ];
  for (const [name, resumeSession] of cases) {
    const { sdk, agent } = await setup({ resumeSession });
    try {
      const earlier = "11111111-2222-4333-8444-555555555555";
      const conversation = await agent.openConversation({ resumeId: earlier });
      assert.equal(conversation.resumed, false, name);
      assert.notEqual(conversation.id, earlier, name);
      assert.deepEqual(sdk.resumes, [earlier], `${name}: the resume was tried`);
      assert.equal(sdk.sessionSettings.length, 1, `${name}: one fresh session`);
      assert.deepEqual(sdk.sessionSettings[0]?.availableTools, [], name);
      assert.equal(await conversation.send("hi", () => {}), "Reply: hi", name);
      assert.equal(sdk.starts, 1, `${name}: the client is kept`);
    } finally {
      await agent.close();
    }
  }
});

test("sign-in and network failures of a resume reject; the next open retries the resume", async () => {
  for (const category of ["not-signed-in", "network"] as const) {
    const { sdk, agent, dirs } = await setup({
      resumeSession: (attempt) => {
        if (attempt === 1) throw rawSdkError(category);
      },
    });
    try {
      const id = (await agent.openConversation()).id;
      const error = await rejection(agent.openConversation({ resumeId: id }));
      assert.equal(error.category, category);
      assert.equal(error.causeType, "Error");
      assert.equal(sdk.sessionSettings.length, 1, `${category}: no fresh conversation was opened`);
      const retried = await agent.openConversation({ resumeId: id });
      assert.equal(retried.resumed, true, `${category}: the retry resumes`);
      assert.equal(retried.id, id);
      assert.deepEqual(sdk.resumes, [id, id]);
      assert.equal(sdk.starts, category === "network" ? 2 : 1, `${category}: a network failure replaces the client`);
      assert.deepEqual(sdk.clients.at(-1), dirs);
    } finally {
      await agent.close();
    }
  }
});

test("a malformed resume ID never reaches the SDK; a fresh conversation opens", async () => {
  const { sdk, agent } = await setup();
  try {
    for (const resumeId of ["", "../../etc", "a/b", "a\\b", "x".repeat(200), "id with space", "ab\n"]) {
      const conversation = await agent.openConversation({ resumeId });
      assert.equal(conversation.resumed, false, JSON.stringify(resumeId));
    }
    assert.deepEqual(sdk.resumes, []);
  } finally {
    await agent.close();
  }
});

test("reply deltas from the main agent stream in order; the final text is returned", async () => {
  const { sdk, agent } = await setup({
    turn: () => ({
      events: [delta("Hel"), delta("sub-agent text", "agent-7"), { type: "tool.execution_start", data: {} }, delta("lo")],
      reply: { type: "assistant.message", data: { content: "Hello" } },
    }),
  });
  try {
    for (const conversation of [await agent.openConversation(), await agent.openConversation({ resumeId: "00000000-0000-4000-8000-000000000001" })]) {
      const deltas: string[] = [];
      assert.equal(await conversation.send("hi", (text) => deltas.push(text)), "Hello");
      assert.deepEqual(deltas, ["Hel", "lo"]);
    }
    assert.equal(sdk.resumes.length, 1);
    assert.deepEqual(sdk.sent, [
      { conversation: 1, prompt: "hi" },
      { conversation: 2, prompt: "hi" },
    ]);
  } finally {
    await agent.close();
  }
});

test("without a final message the streamed text is the reply", async () => {
  const { agent } = await setup({ turn: () => ({ events: [delta("whole "), delta("reply")], reply: undefined }) });
  try {
    const conversation = await agent.openConversation();
    assert.equal(await conversation.send("hi", () => {}), "whole reply");
  } finally {
    await agent.close();
  }
});

test("onEvent observes event types only", async () => {
  const seen: unknown[] = [];
  const { agent } = await setup(
    { turn: () => ({ events: [delta("secret reply text")], reply: { data: { content: "secret reply text" } } }) },
    { onEvent: (type) => seen.push(type) },
  );
  try {
    await (await agent.openConversation()).send("hi", () => {});
    assert.deepEqual(seen, ["assistant.message_delta"]);
  } finally {
    await agent.close();
  }
});

test("a failed client start rejects with a category only and is retried on the next conversation", async () => {
  const { sdk, agent } = await setup({
    start: (attempt) => {
      if (attempt === 1) throw hostileError();
    },
  });
  try {
    const error = await rejection(agent.openConversation({ resumeId: "00000000-0000-4000-8000-000000000001" }));
    assert.equal(error.category, "unavailable");
    assert.equal(error.causeType, "Error");
    assert.equal(sdk.stops, 1, "the failed client is stopped");
    assert.deepEqual(sdk.resumes, [], "a client that never started opens nothing fresh");
    await agent.openConversation();
    assert.equal(sdk.starts, 2, "client started again");
    assert.equal(sdk.clients.length, 2, "a fresh client replaces the failed one");
  } finally {
    await agent.close();
  }
});

test("structured auth status reports not-signed-in, then the next conversation retries", async () => {
  const { sdk, agent } = await setup({
    authStatus: (attempt) => ({ isAuthenticated: attempt > 1, statusMessage: `token ${FAKE_TOKEN}` }),
  });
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
  const { sdk, agent } = await setup({
    createSession: (attempt) => {
      if (attempt === 1) throw hostileError();
    },
  });
  try {
    assert.equal((await rejection(agent.openConversation())).category, "unavailable");
    await agent.openConversation();
    assert.equal(sdk.clients.length, 2);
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
    const { sdk, agent } = await setup({
      turn: (prompt) => (prompt === "fail" ? { events: [delta("partial")], error: raw } : { reply: { data: { content: "ok" } } }),
    });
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

test("a turn with no new text for the idle time fails as unavailable and is aborted, even while other SDK events go on", async () => {
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => (release = resolve));
  // Housekeeping events every 40 ms for 1.6 s: the live stall kept sending events like these.
  const housekeeping = Array.from({ length: 40 }, () => ({ type: "session.usage_info", data: {} }));
  const { sdk, agent } = await setup(
    {
      turn: (prompt) =>
        prompt === "stall"
          ? // Streams a little, then no more text arrives (the live stall after message_start).
            { events: [{ type: "assistant.message_start", data: {} }, delta("par"), ...housekeeping], delayMs: 40, hold: stalled, reply: { data: { content: "late" } } }
          : // Text every 40 ms: 400 ms in total, longer than the idle time, but never 150 ms without text.
            { events: Array.from({ length: 10 }, () => delta("x")), delayMs: 40, reply: { data: { content: "slow but alive" } } },
    },
    { idleTimeoutMs: 150 },
  );
  try {
    const conversation = await agent.openConversation();
    const started = Date.now();
    const deltas: string[] = [];
    const error = await rejection(conversation.send("stall", (text) => deltas.push(text)));
    assert.equal(error.category, "unavailable");
    assert.equal(error.causeType, "IdleTimeout");
    assert.ok(Date.now() - started < 1000, `failed ${Date.now() - started} ms in: soon after the last text, not after the other events or the turn timeout`);
    assert.deepEqual(deltas, ["par"], "text streamed before the stall was delivered");
    assert.equal(sdk.aborts, 1, "the stalled turn is aborted");
    release();
    assert.equal(await conversation.send("alive", () => {}), "slow but alive", "steady text is never idle");
    assert.equal(sdk.aborts, 1);
  } finally {
    release();
    await agent.close();
  }
});

test("close stops the client and leaves the SDK home and workspace in place", async () => {
  const { sdk, agent, dirs } = await setup();
  await agent.openConversation();
  await agent.close();
  assert.equal(sdk.stops, 1);
  assert.ok((await stat(dirs.workingDirectory)).isDirectory(), "the workspace is kept");
  assert.ok((await stat(dirs.copilotHome)).isDirectory(), "the SDK home is kept");
  assert.equal((await rejection(agent.openConversation())).category, "unavailable");
  assert.equal((await rejection(agent.openConversation({ resumeId: "00000000-0000-4000-8000-000000000001" }))).category, "unavailable");
});

test("close before any conversation creates nothing", async () => {
  const { sdk, agent } = await setup();
  await agent.close();
  assert.equal(sdk.clients.length, 0);
  assert.equal(sdk.stops, 0);
});
