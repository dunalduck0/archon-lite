// C-04 real adapter over a scripted SDK boundary: A-02 settings and permission policy on new
// and resumed sessions, the SDK home and working folder, resume and its fallbacks, lazy
// retryable client, streaming, A-05 error mapping, and per-user clients on each user's own
// token and home (A-21); custom tools registered on create and every resume, the idle timer
// paused during tool calls, and no deadline for a reply as a whole (C-04).
import assert from "node:assert/strict";
import { mkdir, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { after, test } from "node:test";
import { AgentCancelled, AgentError, TOOL_FAILED } from "../../src/agent/agent.ts";
import type { Agent, AgentTool, AgentUser } from "../../src/agent/agent.ts";
import { classifyError, clientOptions, createCopilotAgent, denyAllPermissions, userHome } from "../../src/agent/copilot.ts";
import type { CopilotAgentOptions } from "../../src/agent/copilot.ts";
import { MAX_TIMEOUT_SECONDS } from "../../src/tools/tools.ts";
import { CLONE_TIMEOUT_MS } from "../../src/workspaces/workspaces.ts";
import { FAKE_TOKEN, hostileError, leaks } from "../support/hostile.ts";
import { testDataDir } from "../support/isolation.ts";
import type { TestDataDir } from "../support/isolation.ts";
import { createGate } from "../support/scripted-agent.ts";
import { createScriptedSdk, delta, rawSdkError } from "../support/scripted-sdk.ts";
import type { ScriptedSdk, ScriptedSdkOptions } from "../support/scripted-sdk.ts";
import { OWNER_ID } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

/** Two users with fake tokens. */
const ALICE: AgentUser = { githubId: OWNER_ID, token: "gho_alice_fake_token_0001" };
const BOB: AgentUser = { githubId: 777, token: "gho_bob_fake_token_0002" };

/** What the adapter makes a user's client from: that user's home under the root, the workspace and the token. */
function clientOf(dirs: Folders, user: AgentUser, stopped = false) {
  return { copilotHome: userHome(dirs.copilotHome, user.githubId), workingDirectory: dirs.workingDirectory, gitHubToken: user.token, stopped };
}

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
    for (const { token } of [ALICE, BOB]) {
      assert.ok(![error.message, String(error.stack), JSON.stringify(error)].some((text) => text.includes(token)), "an error carries a user's token");
    }
    return error;
  }
  assert.fail("expected a rejection");
}

test("new and resumed sessions are chat-only in the same empty workspace (A-02)", async () => {
  const { sdk, agent, dirs } = await setup();
  try {
    assert.equal(sdk.starts, 0, "client starts lazily");
    const first = await agent.openConversation({ user: ALICE });
    await agent.openConversation({ user: ALICE });
    const again = await agent.openConversation({ resumeId: first.id, user: ALICE });
    assert.equal(again.resumed, true);
    assert.equal(again.id, first.id);
    assert.deepEqual(sdk.resumes, [], "a live SDK session on the current client is reused, not resumed");
    assert.deepEqual(sdk.clients, [clientOf(dirs, ALICE)], "one client for the user, in the user's SDK home and the workspace");
    assert.equal(sdk.starts, 1);
    // Another adapter over the same homes resumes it, as after a restart.
    const restarted = createCopilotAgent({ ...dirs, createClient: sdk.createClient });
    assert.equal((await restarted.openConversation({ resumeId: first.id, user: ALICE })).resumed, true);
    await restarted.close();
    assert.deepEqual(sdk.resumes, [first.id]);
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

test("each user's client runs in the workspace with that user's SDK home, cache and token only (A-21)", () => {
  const before = { ...process.env };
  Object.assign(process.env, { GH_TOKEN: "host-gh", GITHUB_TOKEN: "host-github", COPILOT_GITHUB_TOKEN: "host-copilot" });
  try {
    const home = join("/data/copilot", "users", "42");
    const options = clientOptions({ copilotHome: home, workingDirectory: "/data/workspace", gitHubToken: ALICE.token });
    assert.equal(options.workingDirectory, "/data/workspace");
    assert.equal(options.baseDirectory, home, "the SDK home (COPILOT_HOME) is <dataDir>/copilot/users/<githubId>");
    assert.equal(options.env.COPILOT_CACHE_HOME, join(home, "cache"), "the runtime cache stays in the user's SDK home");
    assert.equal(options.env.PATH, process.env.PATH, "the rest of the environment is inherited");
    assert.equal(options.gitHubToken, ALICE.token, "the user's own token");
    assert.equal(options.useLoggedInUser, false, "never the host login");
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN"]) assert.equal(name in options.env, false, `${name} is not passed on`);
  } finally {
    for (const name of ["GH_TOKEN", "GITHUB_TOKEN", "COPILOT_GITHUB_TOKEN"]) {
      if (before[name] === undefined) delete process.env[name];
      else process.env[name] = before[name];
    }
  }
  assert.equal(userHome("/data/copilot", 42), join("/data/copilot", "users", "42"));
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
    const fresh = await agent.openConversation({ user: ALICE });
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
    const resumed = await restarted.openConversation({ resumeId: id, user: ALICE });
    assert.equal(resumed.resumed, true);
    assert.equal(resumed.id, id);
    assert.deepEqual(sdk.resumes, [id]);
    assert.equal(await resumed.send("which flower?", () => {}), "which flower? after [remember tulip]");
    assert.equal(sdk.clients.length, 2);
    assert.deepEqual(sdk.clients[1], clientOf(dirs, ALICE));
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
      const conversation = await agent.openConversation({ resumeId: earlier, user: ALICE });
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
    const { sdk, agent: earlier, dirs } = await setup({
      resumeSession: (attempt) => {
        if (attempt === 1) throw rawSdkError(category);
      },
    });
    const id = (await earlier.openConversation({ user: ALICE })).id;
    await earlier.close();
    // After a restart the session is no longer live, so the next open resumes it.
    const agent = createCopilotAgent({ ...dirs, createClient: sdk.createClient });
    try {
      const error = await rejection(agent.openConversation({ resumeId: id, user: ALICE }));
      assert.equal(error.category, category);
      assert.equal(error.causeType, "Error");
      assert.equal(sdk.sessionSettings.length, 1, `${category}: no fresh conversation was opened`);
      const retried = await agent.openConversation({ resumeId: id, user: ALICE });
      assert.equal(retried.resumed, true, `${category}: the retry resumes`);
      assert.equal(retried.id, id);
      assert.deepEqual(sdk.resumes, [id, id]);
      assert.equal(sdk.starts, category === "network" ? 3 : 2, `${category}: a network failure replaces the client`);
      assert.ok(sdk.clients.slice(0, -1).every((client) => client.stopped), `${category}: earlier and replaced clients are stopped`);
      assert.deepEqual(sdk.clients.at(-1), clientOf(dirs, ALICE));
    } finally {
      await agent.close();
    }
  }
});

test("a malformed resume ID never reaches the SDK; a fresh conversation opens", async () => {
  const { sdk, agent } = await setup();
  try {
    for (const resumeId of ["", "../../etc", "a/b", "a\\b", "x".repeat(200), "id with space", "ab\n"]) {
      const conversation = await agent.openConversation({ resumeId, user: ALICE });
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
    for (const conversation of [await agent.openConversation({ user: ALICE }), await agent.openConversation({ resumeId: "00000000-0000-4000-8000-000000000001", user: ALICE })]) {
      const deltas: string[] = [];
      assert.equal(await conversation.send("hi", (text) => deltas.push(text)), "Hello");
      assert.deepEqual(deltas, ["Hel", "lo"]);
    }
    assert.equal(sdk.resumes.length, 0, "the live session was reused");
    assert.deepEqual(sdk.sent, [
      { conversation: 1, prompt: "hi" },
      { conversation: 1, prompt: "hi" },
    ]);
  } finally {
    await agent.close();
  }
});

test("without a final message the streamed text is the reply", async () => {
  const { agent } = await setup({ turn: () => ({ events: [delta("whole "), delta("reply")], reply: undefined }) });
  try {
    const conversation = await agent.openConversation({ user: ALICE });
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
    await (await agent.openConversation({ user: ALICE })).send("hi", () => {});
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
    const error = await rejection(agent.openConversation({ resumeId: "00000000-0000-4000-8000-000000000001", user: ALICE }));
    assert.equal(error.category, "unavailable");
    assert.equal(error.causeType, "Error");
    assert.equal(sdk.stops, 1, "the failed client is stopped");
    assert.deepEqual(sdk.resumes, [], "a client that never started opens nothing fresh");
    await agent.openConversation({ user: ALICE });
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
    const error = await rejection(agent.openConversation({ user: ALICE }));
    assert.equal(error.category, "not-signed-in");
    await agent.openConversation({ user: ALICE });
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
    assert.equal((await rejection(agent.openConversation({ user: ALICE }))).category, "unavailable");
    await agent.openConversation({ user: ALICE });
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
      const conversation = await agent.openConversation({ user: ALICE });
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
    const conversation = await agent.openConversation({ user: ALICE });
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
  await agent.openConversation({ user: ALICE });
  await agent.close();
  assert.equal(sdk.stops, 1);
  assert.ok((await stat(dirs.workingDirectory)).isDirectory(), "the workspace is kept");
  assert.ok((await stat(dirs.copilotHome)).isDirectory(), "the SDK home is kept");
  assert.equal((await rejection(agent.openConversation({ user: ALICE }))).category, "unavailable");
  assert.equal((await rejection(agent.openConversation({ resumeId: "00000000-0000-4000-8000-000000000001", user: ALICE }))).category, "unavailable");
});

test("close before any conversation creates nothing", async () => {
  const { sdk, agent } = await setup();
  await agent.close();
  assert.equal(sdk.clients.length, 0);
  assert.equal(sdk.stops, 0);
});

test("two GitHub IDs never share a client, home or token; each home is the user's own (A-21)", async () => {
  const { sdk, agent, dirs } = await setup({
    turn: (prompt, { history }) => ({ reply: { data: { content: `${prompt} after [${history.join(", ")}]` } } }),
  });
  try {
    const alice = await agent.openConversation({ user: ALICE });
    assert.equal(await alice.send("alice secret", () => {}), "alice secret after []");
    const bob = await agent.openConversation({ user: BOB });
    assert.equal(await bob.send("bob", () => {}), "bob after []");
    assert.deepEqual(sdk.clients, [clientOf(dirs, ALICE), clientOf(dirs, BOB)]);
    for (const user of [ALICE, BOB]) {
      const home = await stat(userHome(dirs.copilotHome, user.githubId));
      assert.ok(home.isDirectory());
      if (process.platform !== "win32") assert.equal(home.mode & 0o777, 0o700, "each home is owner-only");
    }
    // Bob naming Alice's conversation gets a fresh one on his own client: her session is not in his home.
    const crossed = await agent.openConversation({ resumeId: alice.id, user: BOB });
    assert.equal(crossed.resumed, false);
    assert.equal(await crossed.send("what was said?", () => {}), "what was said? after []");
    assert.equal(sdk.clients.length, 2, "no client was added or shared");
  } finally {
    await agent.close();
  }
});

test("a changed token gets a new client for new work; the old one stops once its turn ends", async () => {
  const gate = createGate();
  const { sdk, agent, dirs } = await setup({
    turn: (prompt) => (prompt === "slow" ? { events: [delta("par")], hold: gate.promise, reply: { data: { content: "slow done" } } } : { reply: { data: { content: `Reply: ${prompt}` } } }),
  });
  const renewed: AgentUser = { githubId: ALICE.githubId, token: "gho_alice_fake_token_0003" };
  try {
    const first = await agent.openConversation({ user: ALICE });
    const running = first.send("slow", () => {});
    await new Promise((resolve) => setTimeout(resolve, 20));
    // Re-sign-in: the next open carries the new token.
    const next = await agent.openConversation({ resumeId: first.id, user: renewed });
    assert.deepEqual(sdk.clients, [clientOf(dirs, ALICE), clientOf(dirs, renewed)], "a new client in the same home, on the new token");
    assert.equal(next.resumed, true, "the conversation resumes on the new client");
    assert.deepEqual(sdk.resumes, [first.id]);
    assert.equal(await next.send("hi", () => {}), "Reply: hi");
    assert.equal(sdk.clients[0]?.stopped, false, "the old client keeps its running turn");
    gate.release();
    assert.equal(await running, "slow done", "the active turn finished undisturbed");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sdk.clients[0]?.stopped, true, "the old client stopped once idle");
    assert.equal(sdk.clients[1]?.stopped, false);
    // An idle client whose token changes stops at once.
    await agent.openConversation({ user: ALICE });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(sdk.clients[1]?.stopped, true);
    assert.equal(sdk.clients.length, 3);
  } finally {
    gate.release();
    await agent.close();
  }
  assert.ok(sdk.clients.every((client) => client.stopped), "close stops every client");
});

test("a token Copilot rejects fails as not-signed-in and nothing falls back to another login (A-21)", async () => {
  const { sdk, agent } = await setup({ authStatus: (_attempt, token) => ({ isAuthenticated: token !== BOB.token, statusMessage: `bad ${token}` }) });
  try {
    const error = await rejection(agent.openConversation({ user: BOB }));
    assert.equal(error.category, "not-signed-in");
    assert.equal(error.causeType, "AuthStatus");
    assert.equal(sdk.sessionSettings.length, 0, "no conversation opened");
    assert.equal(sdk.clients[0]?.stopped, true, "the rejected client is stopped");
    for (const token of ["", " ", "a b", "x\n", "t".repeat(4097)]) {
      assert.equal((await rejection(agent.openConversation({ user: { githubId: BOB.githubId, token } }))).category, "not-signed-in");
    }
    for (const githubId of [0, -1, 1.5, Number.NaN]) {
      assert.equal((await rejection(agent.openConversation({ user: { githubId, token: BOB.token } }))).category, "unavailable");
    }
    assert.equal(sdk.clients.length, 1, "unusable credentials create no client");
    assert.ok(sdk.clients.every((client) => client.gitHubToken === BOB.token), "only the user's token was ever used");
    // Alice is unaffected by Bob's rejection.
    await agent.openConversation({ user: ALICE });
    assert.equal(sdk.clients.at(-1)?.gitHubToken, ALICE.token);
  } finally {
    await agent.close();
  }
});
/** A tool that records its calls and answers with `answer(args)`. */
function recordingTool(name: string, answer: (args: unknown) => unknown, calls: unknown[] = []): AgentTool & { calls: unknown[] } {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: "object", properties: { text: { type: "string" } }, additionalProperties: false },
    calls,
    async run(args) {
      calls.push(args);
      return (await answer(args)) as string;
    },
  };
}

test("tools are registered as exactly custom:<name> with skipPermission on create and every resume; chat-only opens get none (A-02, C-04)", async () => {
  const calls: unknown[] = [];
  const echo = recordingTool("read_file", (args) => `echo ${JSON.stringify(args)}`, calls);
  const throwing = recordingTool("write_file", () => {
    throw hostileError();
  });
  const notText = recordingTool("git_status", () => 42);
  const { sdk, agent, dirs } = await setup({
    turn: (prompt) =>
      prompt === "use tools"
        ? {
            toolCalls: [{ name: "read_file", args: { text: "a" } }, { name: "write_file" }, { name: "git_status" }, { name: "bash", args: { command: "id" } }, { name: "view" }],
            reply: { data: { content: "used" } },
          }
        : { reply: { data: { content: `Reply: ${prompt}` } } },
  });
  let id: string;
  try {
    const conversation = await agent.openConversation({ user: ALICE, tools: [echo, throwing, notText] });
    id = conversation.id;
    const [created] = sdk.sessionSettings;
    assert.ok(created);
    assert.deepEqual(created.availableTools, ["custom:read_file", "custom:write_file", "custom:git_status"], "no built-in or MCP tool exists");
    assert.deepEqual(
      created.tools.map((tool) => [tool.name, tool.description, tool.parameters, tool.skipPermission, tool.defer]),
      [echo, throwing, notText].map((tool) => [tool.name, tool.description, tool.parameters, true, "never"]),
    );
    assert.equal(created.skipCustomInstructions, true);
    assert.equal(created.workingDirectory, dirs.workingDirectory, "the SDK still runs in the empty workspace");
    assert.equal(created.onPermissionRequest, denyAllPermissions);
    assert.equal(await conversation.send("use tools", () => {}), "used");
    assert.deepEqual(sdk.toolResults, [
      { name: "read_file", available: true, result: 'echo {"text":"a"}' },
      { name: "write_file", available: true, result: TOOL_FAILED },
      { name: "git_status", available: true, result: TOOL_FAILED },
      { name: "bash", available: false },
      { name: "view", available: false },
    ]);
    assert.ok(!JSON.stringify(sdk.toolResults).includes(FAKE_TOKEN), "a tool's error never reaches the model");
    assert.deepEqual(calls, [{ text: "a" }]);

    // A chat-only conversation on the same client has no tools at all.
    await agent.openConversation({ user: ALICE });
    assert.deepEqual(sdk.sessionSettings[1]?.tools, []);
    assert.deepEqual(sdk.sessionSettings[1]?.availableTools, []);
  } finally {
    await agent.close();
  }

  // After a restart the resumed session is registered again with the new open's tools.
  const restarted = createCopilotAgent({ ...dirs, createClient: sdk.createClient });
  try {
    const fresh = recordingTool("read_file", () => "fresh run");
    const resumed = await restarted.openConversation({ resumeId: id, user: ALICE, tools: [fresh] });
    assert.equal(resumed.resumed, true);
    assert.deepEqual(sdk.resumes, [id]);
    assert.deepEqual(sdk.sessionSettings.at(-1)?.availableTools, ["custom:read_file"]);
    assert.equal(sdk.sessionSettings.at(-1)?.tools[0]?.skipPermission, true);
    sdk.toolResults.length = 0;
    await resumed.send("use tools", () => {});
    assert.deepEqual(sdk.toolResults.slice(0, 2), [
      { name: "read_file", available: true, result: "fresh run" },
      { name: "write_file", available: false },
    ]);

    // Reopening the live session with the same names reuses it; each conversation's turns reach its own tools only.
    const newer = recordingTool("read_file", () => "newer run");
    const reopened = await restarted.openConversation({ resumeId: id, user: ALICE, tools: [newer] });
    assert.deepEqual(sdk.resumes, [id], "same tool names: the live session is reused");
    sdk.toolResults.length = 0;
    await reopened.send("use tools", () => {});
    assert.deepEqual(sdk.toolResults[0], { name: "read_file", available: true, result: "newer run" }, "calls reach the latest open's tools");
    sdk.toolResults.length = 0;
    await resumed.send("use tools", () => {});
    assert.deepEqual(sdk.toolResults[0], { name: "read_file", available: true, result: "fresh run" }, "an earlier conversation never gets a later open's tools");
    const chat = await restarted.openConversation({ resumeId: id, user: ALICE });
    assert.deepEqual(sdk.resumes, [id, id], "different tools: resumed and registered again");
    assert.deepEqual(sdk.sessionSettings.at(-1)?.availableTools, []);
    sdk.toolResults.length = 0;
    await chat.send("use tools", () => {});
    assert.ok(sdk.toolResults.every((result) => !result.available), "a chat-only resume exposes no tool");
  } finally {
    await restarted.close();
  }
});

test("malformed tools fail the open before any SDK session (C-04)", async () => {
  const { sdk, agent } = await setup();
  const good = recordingTool("read_file", () => "x");
  const bad: unknown[] = [
    [{ ...good, name: "custom:read_file" }],
    [{ ...good, name: "" }],
    [{ ...good, name: "a b" }],
    [{ ...good, name: "x".repeat(65) }],
    [good, { ...good }],
    [{ ...good, run: "not a function" }],
    [{ ...good, parameters: null }],
    [{ ...good, description: 1 }],
    [null],
    "read_file",
  ];
  try {
    for (const tools of bad) {
      const error = await rejection(agent.openConversation({ user: ALICE, tools: tools as AgentTool[] }));
      assert.equal(error.category, "unavailable");
    }
    assert.equal(sdk.sessionSettings.length, 0);
    await agent.openConversation({ user: ALICE, tools: [good] });
    assert.equal(sdk.sessionSettings.length, 1);
  } finally {
    await agent.close();
  }
});

test("the idle timer pauses while a tool runs and restarts when it returns; a tool call never ends the turn by time (C-04)", async () => {
  // Only the tool's own limit (C-13, C-14) bounds a call; the adapter waits as long as it runs.
  const slow = recordingTool("run_command", () => new Promise((resolve) => setTimeout(() => resolve("done"), 600)));
  const quick = recordingTool("git_status", () => "clean");
  const never = new Promise<void>(() => {});
  const { sdk, agent } = await setup(
    {
      turn: (prompt) =>
        prompt === "slow tool"
          ? { toolCalls: [{ name: "run_command" }], events: [delta("after")], reply: { data: { content: "after the tool" } } }
          : { toolCalls: [{ name: "git_status" }], hold: never },
    },
    { idleTimeoutMs: 150 },
  );
  try {
    const conversation = await agent.openConversation({ user: ALICE, tools: [slow, quick] });
    assert.equal(await conversation.send("slow tool", () => {}), "after the tool", "a tool call of four idle times is progress, not idleness");

    const started = Date.now();
    const idle = await rejection(conversation.send("quiet after", () => {}));
    assert.equal(idle.causeType, "IdleTimeout", "the timer restarts once the tool returns");
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(sdk.timeouts, [Infinity, Infinity], "the SDK never gets a deadline");
  } finally {
    await agent.close();
  }
});

/** A promise's outcome, readable without awaiting it. */
function track<T>(promise: Promise<T>): { settled: boolean; value?: T; error?: unknown } {
  const state: { settled: boolean; value?: T; error?: unknown } = { settled: false };
  promise.then(
    (value) => Object.assign(state, { settled: true, value }),
    (error: unknown) => Object.assign(state, { settled: true, error }),
  );
  return state;
}

test("no reply has a deadline: active replies pass the former 10- and 60-minute limits, a 90-second stall still fails (C-04)", async (t) => {
  const MINUTE = 60_000;
  // A command as long as the run_command limit allows (C-14): a wait on the (mocked) clock.
  const command = recordingTool("run_command", () => new Promise((resolve) => setTimeout(() => resolve("ran"), 9 * MINUTE)));
  const never = new Promise<void>(() => {});
  const { sdk, agent } = await setup({
    turn: (prompt) => {
      // Text every minute for 12 minutes.
      if (prompt === "long chat") return { events: Array.from({ length: 12 }, (_, i) => delta(`${i} `)), delayMs: MINUTE, reply: { data: { content: "after twelve minutes" } } };
      // Seven 9-minute commands back to back: 63 minutes of tools.
      if (prompt === "long tools") return { toolCalls: Array.from({ length: 7 }, () => ({ name: "run_command" })), events: [delta("done")], reply: { data: { content: "after 63 minutes" } } };
      return { events: [delta("par")], hold: never };
    },
  });
  const conversation = await agent.openConversation({ user: ALICE, tools: [command] });
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  /** Moves the mocked clock a second at a time, letting promise chains run between steps. */
  const advance = async (ms: number) => {
    for (let elapsed = 0; elapsed < ms; elapsed += 1000) {
      t.mock.timers.tick(1000);
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  try {
    const chat = track(conversation.send("long chat", () => {}));
    await advance(10 * MINUTE + 1000);
    assert.equal(chat.settled, false, "still running past the former 10-minute limit");
    await advance(2 * MINUTE);
    assert.deepEqual(chat, { settled: true, value: "after twelve minutes" });

    const start = Date.now();
    const tools = track(conversation.send("long tools", () => {}));
    await advance(60 * MINUTE + 1000);
    assert.equal(tools.settled, false, "still running past the former 60-minute repository limit");
    await advance(3 * MINUTE);
    assert.deepEqual(tools, { settled: true, value: "after 63 minutes" });
    assert.equal(command.calls.length, 7);
    assert.ok(Date.now() - start >= 63 * MINUTE);

    const stall = track(conversation.send("stall", () => {}));
    await advance(89 * 1000);
    assert.equal(stall.settled, false, "89 seconds without new text is not yet a stall");
    await advance(2000);
    assert.ok(stall.error instanceof AgentError && stall.error.causeType === "IdleTimeout", "90 seconds without new text fails as a stall");
    assert.equal(stall.error.category, "unavailable");
    assert.equal(sdk.aborts, 1, "only the stalled reply is aborted");
    assert.deepEqual(sdk.timeouts, [Infinity, Infinity, Infinity], "SDK 1.0.34 waits 60 s when given no timeout; Infinity never fires");
  } finally {
    t.mock.timers.reset();
    await agent.close();
  }
});

test("steps keep their own limits: clone five minutes, run_command ten (C-12, C-14)", () => {
  assert.equal(CLONE_TIMEOUT_MS, 5 * 60_000);
  assert.equal(MAX_TIMEOUT_SECONDS * 1000, 10 * 60_000);
});

/** Asserts that `promise` rejects with AgentCancelled, carrying the code only. */
async function cancellation(promise: Promise<unknown>): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof AgentCancelled, `expected AgentCancelled, got ${String(error)}`);
    assert.equal(error.code, "cancelled");
    assert.ok(!leaks(error.message) && !leaks(JSON.stringify(error)));
    return true;
  });
}

test("cancel() during a turn aborts the SDK request; the reply rejects as cancelled once and nothing more is dispatched (C-04, A-31)", async () => {
  const toolGate = createGate();
  const running = recordingTool("run_command", async () => {
    await toolGate.promise;
    return "ran";
  });
  const later = recordingTool("git_status", () => "clean");
  // A runtime slow to stop: after the abort it still finishes the tool, calls the next one and streams text.
  const { sdk, agent } = await setup({
    turn: () => ({ toolCalls: [{ name: "run_command" }, { name: "git_status" }], events: [delta("late text")], reply: { data: { content: "late reply" } }, ignoreAbort: true }),
  });
  try {
    const conversation = await agent.openConversation({ user: ALICE, tools: [running, later] });
    const deltas: string[] = [];
    const reply = conversation.send("work", (text) => deltas.push(text));
    const state = track(reply);
    await waitFor(() => running.calls.length === 1, "the running tool call");
    conversation.cancel();
    await cancellation(reply);
    assert.equal(sdk.aborts, 1, "the SDK request is aborted");
    conversation.cancel();
    assert.equal(sdk.aborts, 1, "a second cancel does nothing");

    toolGate.release();
    await waitFor(() => sdk.toolResults.length === 2, "two tool results");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(sdk.toolResults[1], { name: "git_status", available: true, result: TOOL_FAILED }, "a call after the cancel never reaches a tool");
    assert.deepEqual(later.calls, []);
    assert.deepEqual(deltas, [], "no late text");
    assert.ok(state.error instanceof AgentCancelled, "the reply stays cancelled");

    await cancellation(conversation.send("again", () => {}));
    assert.deepEqual(
      sdk.sent.map((sent) => sent.prompt),
      ["work"],
      "a cancelled conversation sends nothing more",
    );
  } finally {
    toolGate.release();
    await agent.close();
  }
});

test("cancel() before a send or racing a reply's end settles once; a cancelled conversation releases its client (C-04)", async () => {
  const { sdk, agent } = await setup();
  try {
    // Cancelled before any send: nothing to abort, nothing sent, and the client it held is released.
    const idle = await agent.openConversation({ user: ALICE });
    idle.cancel();
    await cancellation(idle.send("never", () => {}));
    assert.equal(sdk.aborts, 0);
    assert.deepEqual(sdk.sent, []);
    await agent.openConversation({ user: { ...ALICE, token: "gho_alice_fake_token_0002" } });
    assert.equal(sdk.clients[0]?.stopped, true, "the retired client was not held by the cancelled conversation");

    // Cancelled while the reply is on its way: cancelled wins.
    const racing = await agent.openConversation({ user: BOB });
    const reply = racing.send("quick", () => {});
    racing.cancel();
    await cancellation(reply);
    assert.equal(sdk.aborts, 1);

    // Cancelled after the reply settled: the reply stands and nothing is aborted.
    const done = await agent.openConversation({ user: BOB });
    assert.equal(await done.send("quick", () => {}), "Reply: quick");
    done.cancel();
    assert.equal(sdk.aborts, 1);
    await cancellation(done.send("more", () => {}));
  } finally {
    await agent.close();
  }
});

test("after a cancel the session is registered again: a late call of the cancelled turn never reaches the next conversation's tools (C-04, A-31)", async () => {
  const oldGate = createGate();
  const newGate = createGate();
  const oldTool = recordingTool("read_file", async () => {
    await oldGate.promise;
    return "old run";
  });
  const newTool = recordingTool("read_file", () => "new run");
  const { sdk, agent } = await setup({
    turn: (prompt) =>
      prompt === "old"
        ? { toolCalls: [{ name: "read_file", args: { text: "1" } }, { name: "read_file", args: { text: "2" } }], reply: { data: { content: "old" } }, ignoreAbort: true }
        : { toolCalls: [{ name: "read_file", args: { text: "new" } }], hold: newGate.promise, reply: { data: { content: "new" } } },
  });
  try {
    const first = await agent.openConversation({ user: ALICE, tools: [oldTool] });
    const oldReply = first.send("old", () => {});
    await waitFor(() => oldTool.calls.length === 1, "the old tool call");
    first.cancel();
    await cancellation(oldReply);

    const second = await agent.openConversation({ resumeId: first.id, user: ALICE, tools: [newTool] });
    assert.deepEqual(sdk.resumes, [first.id], "the cancelled conversation's live session is not reused");
    const newReply = second.send("new", () => {});
    await waitFor(() => newTool.calls.length === 1, "the new tool call");
    // The new turn is running when the cancelled one, slow to stop, calls read_file again.
    oldGate.release();
    await waitFor(() => sdk.toolResults.length === 3, "three tool results");
    assert.deepEqual(newTool.calls, [{ text: "new" }], "the late call never reached the new conversation's tool");
    assert.deepEqual(oldTool.calls, [{ text: "1" }]);
    assert.deepEqual(sdk.toolResults.at(-1), { name: "read_file", available: true, result: TOOL_FAILED });
    newGate.release();
    assert.equal(await newReply, "new");
  } finally {
    oldGate.release();
    newGate.release();
    await agent.close();
  }
});

test("after a failed turn the session is registered again too: the failed turn's handlers never reach the next conversation's tools (C-04, A-31)", async () => {
  const newGate = createGate();
  const oldTool = recordingTool("read_file", () => "old run");
  const newTool = recordingTool("read_file", () => "new run");
  const { sdk, agent } = await setup({
    turn: (prompt) =>
      prompt === "old"
        ? { error: rawSdkError("model") }
        : { toolCalls: [{ name: "read_file", args: { text: "new" } }], hold: newGate.promise, reply: { data: { content: "new" } } },
  });
  try {
    const first = await agent.openConversation({ user: ALICE, tools: [oldTool] });
    await rejection(first.send("old", () => {}));
    const second = await agent.openConversation({ resumeId: first.id, user: ALICE, tools: [newTool] });
    assert.deepEqual(sdk.resumes, [first.id], "the failed conversation's live session is not reused");
    const newReply = second.send("new", () => {});
    await waitFor(() => newTool.calls.length === 1, "the new tool call");
    // The failed turn's runtime, slow to stop, calls read_file through the handler it was given.
    const oldHandler = sdk.sessionSettings[0]?.tools.find((tool) => tool.name === "read_file")?.handler;
    assert.equal(await oldHandler?.({ text: "late" }), TOOL_FAILED);
    assert.deepEqual(newTool.calls, [{ text: "new" }], "the late call never reached the new conversation's tool");
    assert.deepEqual(oldTool.calls, []);
    newGate.release();
    assert.equal(await newReply, "new");
  } finally {
    newGate.release();
    await agent.close();
  }
});

test("a tool that returns after cancel() arms no idle timer (C-04)", async () => {
  const toolGate = createGate();
  const running = recordingTool("run_command", async () => {
    await toolGate.promise;
    return "ran";
  });
  const timers = () => process.getActiveResourcesInfo().filter((kind) => kind === "Timeout").length;
  const { sdk, agent } = await setup({ turn: () => ({ toolCalls: [{ name: "run_command" }], reply: { data: { content: "done" } } }) }, { idleTimeoutMs: 60_000 });
  try {
    const conversation = await agent.openConversation({ user: ALICE, tools: [running] });
    const before = timers();
    const reply = conversation.send("work", () => {});
    await waitFor(() => running.calls.length === 1, "the running tool call");
    conversation.cancel();
    await cancellation(reply);
    toolGate.release();
    await waitFor(() => sdk.toolResults.length === 1, "the tool's result");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(timers(), before, "no 60-second idle timer is left behind");
  } finally {
    toolGate.release();
    await agent.close();
  }
});
