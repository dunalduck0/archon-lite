// C-03 Sessions' repository sessions: names (A-25), the fixed branch, bindings and tool entries
// kept through checkpoints and restarts, and M-15's repository turns: preparation with the
// author's current token (clone-failed retries, worktree-missing stops), no time limit for the
// turn and the session's tools, a turn-local context (later and wrong-author calls refused), tool entries
// before the reply, and a call cut off by a restart or a failed turn recorded once as interrupted.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { AgentError } from "../../src/agent/agent.ts";
import type { Agent, AgentTool } from "../../src/agent/agent.ts";
import { NOTICES, RESTART_NOTICE, branchFor, createSessions, isRepository, noticeFor, recoveryMessage } from "../../src/sessions/sessions.ts";
import type { SessionEvent, SessionsOptions } from "../../src/sessions/sessions.ts";
import { assertSession } from "../../src/store/store.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { ASK_SENT, ASK_WAITING, TOOL_REFUSED, createTools } from "../../src/tools/tools.ts";
import type { Tools } from "../../src/tools/tools.ts";
import { openWorkspaces } from "../../src/workspaces/workspaces.ts";
import type { PrepareRequest, PrepareResult, Workspaces } from "../../src/workspaces/workspaces.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import type { FakeRunner } from "../support/fake-runner.ts";
import { bareRepo, fileUrl, inertWorkspaces } from "../support/git-fixture.ts";
import { FAKE_TOKEN, leaks } from "../support/hostile.ts";
import { testDataDir } from "../support/isolation.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import type { MemoryStore } from "../support/memory-store.ts";
import { AUTHOR_TOKEN, createGate, createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import { OWNER_ID, repositorySession } from "../support/store-records.ts";
import { createRun, sendRun } from "../support/runs.ts";
import { waitFor } from "../support/wait.ts";

const TOOL_NAMES = ["list_files", "read_file", "write_file", "edit_file", "run_command", "git_status", "git_diff", "git_commit", "ask_author"];
const WORKTREE = "/data/worktrees/fixed";

/** Workspaces whose `prepare` answers from a script (default: a prepared worktree) and records each request. */
function scriptedWorkspaces(results: PrepareResult[] = []): Workspaces & { requests: PrepareRequest[] } {
  const requests: PrepareRequest[] = [];
  return {
    ...inertWorkspaces(),
    requests,
    async prepare(request) {
      requests.push({ ...request });
      return results.shift() ?? { worktree: WORKTREE };
    },
  };
}

/** Real Agent tools that also hand back every set they made, so a test can call them after the turn. */
function capturingTools(tools: Tools): Tools & { given: AgentTool[][] } {
  const given: AgentTool[][] = [];
  return {
    given,
    forSession(sessionId, context, report) {
      const set = tools.forSession(sessionId, context, report);
      given.push(set);
      return set;
    },
  };
}

function toolOptions(workspaces: Workspaces, runner: FakeRunner = createFakeRunner()): SessionsOptions & { tools: Tools & { given: AgentTool[][] } } {
  return { log: () => {}, workspaces, tools: capturingTools(createTools({ workspaces, container: runner, log: () => {} })) };
}

const settled = (store: MemoryStore, id: string, turns: number) => () => {
  const saved = store.saved.get(id);
  return saved !== undefined && saved.state !== "running" && saved.messages.filter((m) => m.role === "user").length === turns;
};

function turnEvents(events: SessionEvent[]): string[] {
  // The run's start may come before a test subscribes; run states are covered in runs.test.ts.
  return events.filter((e) => e.type !== "session-changed" && e.type !== "runs-changed" && e.type !== "turn-started").map((e) => e.type);
}

test("a repository is owner/name with GitHub's characters, never . or .. (C-03)", () => {
  for (const good of ["c1-fixture/demo", "octo-cat/Hello.World", "a/b", `${"o".repeat(39)}/${"n".repeat(100)}`, "x/.github", "x/..a", "x/a_b-c.d"]) {
    assert.ok(isRepository(good), good);
  }
  for (const bad of [
    undefined,
    42,
    "",
    "demo",
    "c1-fixture/",
    "/demo",
    "a/b/c",
    "a/.",
    "a/..",
    "a_b/c",
    "a.b/c",
    `${"o".repeat(40)}/n`,
    `o/${"n".repeat(101)}`,
    "a/b c",
    " a/b",
    "a/b\n",
    "a\\b",
    "https://github.com/a/b",
    "a/b.git?x",
  ]) {
    assert.ok(!isRepository(bad), JSON.stringify(bad));
  }
  assert.equal(branchFor("1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee"), "archon/1a2b3c4d");
});

test("repository bindings and tool entries survive later turns and saves; views show them with the repository and branch", async () => {
  const store = createMemoryStore();
  const saved = repositorySession();
  await store.save(saved);
  const workspaces = scriptedWorkspaces([{ worktree: String(saved.worktree) }]);
  const sessions = createSessions(createScriptedAgent(), store, tokenStub(), toolOptions(workspaces));
  await sessions.load();
  const view = sessions.get(saved.id);
  assert.deepEqual(view?.messages, saved.messages, "tool entries reach views with their name, summary and status");
  assert.equal(view?.repository, "c1-fixture/demo");
  assert.equal(view?.branch, "archon/1a2b3c4d");
  assert.equal(view?.runningTool, null);
  await sendRun(sessions, saved.id, "and divide", OWNER_ID);
  await waitFor(settled(store, saved.id, 2), "the turn is saved");
  const after = store.saved.get(saved.id);
  assert.deepEqual(after?.messages.slice(5).map((m) => m.role), ["user", "notice", "assistant"], "the prompt, the resume notice and the reply");
  assert.equal(after?.messages.at(-1)?.text, "Reply to: and divide");
  assert.equal(after?.repository, "c1-fixture/demo");
  assert.equal(after?.branch, "archon/1a2b3c4d");
  assert.equal(after?.worktree, saved.worktree);
  assert.deepEqual(workspaces.requests, [{ sessionId: saved.id, repository: "c1-fixture/demo", branch: "archon/1a2b3c4d", token: AUTHOR_TOKEN }]);
  assert.deepEqual(after?.messages.slice(0, 5), saved.messages, "the tool entries are kept as they were");
  assert.ok(store.saves.every((record) => record.repository === "c1-fixture/demo" && record.branch === "archon/1a2b3c4d"), "every checkpoint keeps the binding");
});

test("a tool call cut off by a restart is recovered once as interrupted, before the partial reply and the restart notice (C-03)", async () => {
  const store = createMemoryStore();
  const running = repositorySession({
    state: "running",
    messages: [{ role: "user", text: "add multiply" }, repositorySession().messages[1]!],
    partial: "Working on",
    pendingTool: { toolName: "run_command", summary: "npm test" },
  });
  await store.save(running);
  const first = createSessions(createScriptedAgent(), store, tokenStub(), toolOptions(scriptedWorkspaces()));
  await first.load();
  const view = first.get(running.id);
  assert.equal(view?.state, "failed");
  assert.equal(view?.notice, RESTART_NOTICE);
  assert.equal(view?.runningTool, null);
  assert.deepEqual(view?.messages.map((m) => m.role), ["user", "tool", "tool", "assistant", "notice"]);
  assert.deepEqual(view?.messages[2], { role: "tool", text: "", toolName: "run_command", summary: "npm test", status: "interrupted" });

  // Before anything changes, a second restart recovers the same history, not a second entry.
  const second = createSessions(createScriptedAgent(), store, tokenStub(), toolOptions(scriptedWorkspaces()));
  await second.load();
  await sendRun(second, running.id, "again", OWNER_ID);
  await waitFor(() => store.saved.get(running.id)?.state === "idle", "the next turn is saved");
  const saved = store.saved.get(running.id);
  assert.equal(saved?.pendingTool, undefined);
  assert.deepEqual(saved?.messages.slice(0, 5), [
    { role: "user", text: "add multiply" },
    repositorySession().messages[1],
    { role: "tool", text: "", toolName: "run_command", summary: "npm test", status: "interrupted" },
    { role: "assistant", text: "Working on" },
    { role: "notice", text: RESTART_NOTICE, kind: "restart" },
  ]);
  assert.equal(saved?.messages.filter((m) => m.status === "interrupted").length, 1);
  assert.equal(saved?.repository, "c1-fixture/demo");

  const third = createSessions(createScriptedAgent(), store, tokenStub(), toolOptions(scriptedWorkspaces()));
  await third.load();
  assert.equal(third.get(running.id)?.state, "idle");
  assert.equal(third.get(running.id)?.notice, null);
});

test("create binds a valid repository and its fixed branch; invalid-repository makes nothing (C-03, A-25)", async () => {
  const store = createMemoryStore();
  const agent = createScriptedAgent();
  const workspaces = scriptedWorkspaces();
  const sessions = createSessions(agent, store, tokenStub(), toolOptions(workspaces));
  const events: SessionEvent[] = [];
  sessions.subscribe("list", (event) => events.push(event));
  for (const bad of ["", "demo", "a/..", "a/b/c", " c1-fixture/demo", "https://github.com/a/b", "<b>x</b>/y"]) {
    assert.equal(await sessions.create("hello", OWNER_ID, bad, randomUUID()), "invalid-repository", JSON.stringify(bad));
  }
  assert.deepEqual(sessions.list(), []);
  assert.deepEqual(events, []);
  assert.equal(store.saves.length, 0);
  assert.equal(agent.opens, 0);
  assert.equal(workspaces.requests.length, 0);

  const created = await createRun(sessions, "add multiply", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  const branch = branchFor(created.id);
  assert.match(branch, /^archon\/[0-9a-f]{8}$/);
  assert.equal(sessions.get(created.id)?.repository, "c1-fixture/demo");
  assert.equal(sessions.get(created.id)?.branch, branch);
  await waitFor(settled(store, created.id, 1), "the first turn is saved");
  assert.deepEqual(workspaces.requests, [{ sessionId: created.id, repository: "c1-fixture/demo", branch, token: AUTHOR_TOKEN }]);
  assert.deepEqual(agent.opened, [{ tools: TOOL_NAMES, options: ["tools", "user"] }], "the session's tools and no time limit for the turn (C-04)");
  const saved = store.saved.get(created.id);
  assert.equal(saved?.worktree, WORKTREE);
  assert.equal(saved?.repository, "c1-fixture/demo");
  assert.equal(saved?.branch, branch);

  const chat = await createRun(sessions, "just chat", OWNER_ID);
  assert.ok(typeof chat === "object");
  await waitFor(settled(store, chat.id, 1), "the chat turn is saved");
  assert.deepEqual(agent.opened[1], { tools: ["ask_author"], options: ["tools", "user"] }, "chat-only turns get only ask_author (A-02)");
  assert.equal(workspaces.requests.length, 1, "chat-only turns prepare nothing");
  assert.equal(sessions.get(chat.id)?.repository, null);
  assert.equal(store.saved.get(chat.id)?.repository, undefined);
});

test("Flow 2 over a real clone: tool entries come before the reply; refusals and failing commands still end in a reply; later calls are refused", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const remotes = join(data.dir, "remotes");
  bareRepo(remotes, "c1-fixture", "demo", { "README.md": "# demo\n" });
  const workspaces = await openWorkspaces({ dataDir: join(data.dir, "data"), baseUrl: fileUrl(join(data.dir, "none")), ownerUrls: { "c1-fixture": fileUrl(join(remotes, "c1-fixture")) }, log: () => {} });
  const runner = createFakeRunner([{ exitCode: 1, output: "1 failing <b>test</b>", truncated: false }]);
  const agent = createScriptedAgent({
    reply: (prompt) => {
      if (prompt === "add multiply") {
        return {
          toolCalls: [
            { name: "write_file", args: { path: "src/multiply.js", content: "export const multiply = (a, b) => a * b;\n" } },
            { name: "read_file", args: { path: "../secret" } },
            { name: "run_command", args: { command: "npm test" } },
          ],
          deltas: ["Done."],
        };
      }
      return { toolCalls: [{ name: "write_file", args: { path: "intruder.txt", content: "x" } }], deltas: ["Refused, as expected."] };
    },
  });
  const store = createMemoryStore();
  const logs: string[] = [];
  const options = toolOptions(workspaces, runner);
  const sessions = createSessions(agent, store, tokenStub(new Map([[OWNER_ID, FAKE_TOKEN]])), { ...options, log: (line) => logs.push(line) });
  const events: SessionEvent[] = [];
  sessions.subscribe("list", (event) => events.push(event));
  const created = await createRun(sessions, "add multiply", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  const id = created.id;
  const mine: SessionEvent[] = [];
  sessions.subscribe({ id }, (event) => mine.push(event));
  await waitFor(settled(store, id, 1), "the turn is saved", 20_000);

  const saved = store.saved.get(id);
  const worktree = String(saved?.worktree);
  assert.deepEqual(
    saved?.messages.map(({ role, toolName, status }) => [role, toolName ?? "", status ?? ""]),
    [
      ["user", "", ""],
      ["tool", "write_file", "ok"],
      ["tool", "read_file", "refused"],
      ["tool", "run_command", "failed"],
      ["assistant", "", ""],
    ],
  );
  assert.equal(saved?.messages[3]?.text, "Exit code 1\n1 failing <b>test</b>", "the output is kept literally");
  assert.equal(saved?.messages[4]?.text, "Done.");
  assert.equal(saved?.state, "idle");
  assert.equal(saved?.pendingTool, undefined);
  assert.equal(await readFile(join(worktree, "src", "multiply.js"), "utf8"), "export const multiply = (a, b) => a * b;\n");
  assert.deepEqual(runner.requests.map(({ sessionId, worktree: w, command }) => ({ sessionId, w, command })), [{ sessionId: id, w: worktree, command: "npm test" }]);
  assert.deepEqual(turnEvents(mine), ["tool-started", "tool-finished", "tool-started", "tool-finished", "tool-started", "tool-finished", "reply-delta", "turn-finished"]);
  assert.deepEqual(mine.find((e) => e.type === "tool-finished"), { type: "tool-finished", id, seq: 3, toolName: "write_file", summary: "src/multiply.js", status: "ok", text: "Wrote 41 bytes to src/multiply.js." });
  assert.equal(sessions.get(id)?.messages.length, 5);
  for (const record of store.saves) assertSession(record);
  assert.ok(store.saves.some((record) => record.pendingTool?.toolName === "run_command"), "a running call is saved as pending");

  // After the turn the same tools refuse, with no effect and no entry (A-25).
  const [first] = options.tools.given;
  const write = first?.find((tool) => tool.name === "write_file");
  assert.equal(await write?.run({ path: "late.txt", content: "late" }), TOOL_REFUSED);
  assert.equal(existsSync(join(worktree, "late.txt")), false);
  assert.equal(store.saved.get(id)?.messages.length, 5);

  // A run by someone other than the session's author: its tools are refused but it still ends in a reply.
  await sendRun(sessions, id, "again", 77);
  await waitFor(settled(store, id, 2), "the second turn is saved", 20_000);
  const again = store.saved.get(id);
  assert.deepEqual(again?.messages.slice(5).map(({ role, status, text }) => [role, status ?? "", text]), [
    ["user", "", "again"],
    ["tool", "refused", TOOL_REFUSED],
    ["assistant", "", "Refused, as expected."],
  ]);
  assert.equal(existsSync(join(worktree, "intruder.txt")), false);
  assert.equal(again?.worktree, worktree, "the same working copy");
  assert.deepEqual(agent.users, [
    { githubId: OWNER_ID, token: FAKE_TOKEN },
    { githubId: 77, token: AUTHOR_TOKEN },
  ], "every run uses its own author's client, never the session author's");

  // The fake token reaches no save, event or log line (A-05).
  assert.ok(!leaks(JSON.stringify(store.saves)), "saves");
  assert.ok(!leaks(JSON.stringify(events) + JSON.stringify(mine)), "events");
  assert.ok(!leaks(logs.join("\n")), "logs");
});

test("a repository run asks alongside its eight tools: a later call gets the waiting text with no entry or effect, and the run waits (C-13, A-33)", async (t) => {
  const data = await testDataDir();
  t.after(() => data.remove());
  const remotes = join(data.dir, "remotes");
  bareRepo(remotes, "c1-fixture", "demo", { "README.md": "# demo\n" });
  const workspaces = await openWorkspaces({ dataDir: join(data.dir, "data"), baseUrl: fileUrl(join(data.dir, "none")), ownerUrls: { "c1-fixture": fileUrl(join(remotes, "c1-fixture")) }, log: () => {} });
  const agent = createScriptedAgent({
    reply: () => ({
      toolCalls: [
        { name: "read_file", args: { path: "README.md" } },
        { name: "ask_author", args: { question: "Which <b>file</b>?" } },
        { name: "write_file", args: { path: "after.txt", content: "x" } },
      ],
      deltas: ["Waiting."],
    }),
  });
  const store = createMemoryStore();
  const sessions = createSessions(agent, store, tokenStub(), toolOptions(workspaces, createFakeRunner()));
  const created = await createRun(sessions, "add multiply", OWNER_ID, "c1-fixture/demo");
  await waitFor(() => store.saved.get(created.id)?.runs[0]?.state === "waiting", "the run to wait", 20_000);
  assert.deepEqual(agent.opened[0]?.tools, TOOL_NAMES);
  assert.deepEqual(agent.toolResults.map((r) => [r.name, r.result]), [
    ["read_file", "# demo\n"],
    ["ask_author", ASK_SENT],
    ["write_file", ASK_WAITING],
  ]);
  const saved = store.saved.get(created.id);
  assert.deepEqual(saved?.messages.map((m) => [m.role, m.toolName ?? "", m.text]), [
    ["user", "", "add multiply"],
    ["tool", "read_file", "# demo\n"],
    ["question", "", "Which <b>file</b>?"],
    ["assistant", "", "Waiting."],
  ]);
  assert.equal(existsSync(join(String(saved?.worktree), "after.txt")), false);
});

test("a send during a repository run queues; its working copy is prepared again only when it starts (A-04)", async () => {
  const gate = createGate();
  const store = createMemoryStore();
  const workspaces = scriptedWorkspaces();
  const sessions = createSessions(createScriptedAgent({ reply: () => ({ deltas: ["ok"], hold: gate.promise }) }), store, tokenStub(), toolOptions(workspaces));
  const created = await createRun(sessions, "slow", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  await waitFor(() => workspaces.requests.length === 1, "the working copy is prepared");
  const before = sessions.get(created.id);
  const queued = await sendRun(sessions, created.id, "more", OWNER_ID);
  const after = sessions.get(created.id);
  assert.deepEqual(after?.messages, before?.messages, "the running reply is left alone");
  assert.equal(after?.partial, before?.partial);
  assert.deepEqual(after?.runs.map((r) => r.status), ["running", "queued"]);
  assert.equal(workspaces.requests.length, 1);
  gate.release();
  await waitFor(settled(store, created.id, 2), "both runs are saved");
  assert.equal(workspaces.requests.length, 2);
  assert.deepEqual(sessions.get(created.id)?.runs.map((r) => [r.id, r.status]), [[created.runId, "done"], [queued.runId, "done"]]);
});

test("missing, rejected and rotated credentials never fall back: each run uses its author's current token and login (A-21)", async () => {
  const tokens = new Map<number, string | undefined>([[OWNER_ID, undefined]]);
  const logins = new Map<number, string | undefined>();
  const store = createMemoryStore();
  const workspaces = scriptedWorkspaces();
  const agent = createScriptedAgent({ openError: (attempt) => (attempt === 2 ? "not-signed-in" : undefined) });
  const logs: string[] = [];
  const sessions = createSessions(agent, store, tokenStub(tokens, logins), { ...toolOptions(workspaces), log: (line) => logs.push(line) });
  const created = await createRun(sessions, "one", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  const id = created.id;
  const turn = async (n: number, prompt?: string) => {
    if (prompt) await sendRun(sessions, id, prompt, OWNER_ID);
    await waitFor(settled(store, id, n), `turn ${n} is saved`);
    return store.saved.get(id);
  };
  assert.equal((await turn(1))?.messages.at(-1)?.text, NOTICES["signin-needed"], "no token: signin-needed");
  assert.equal(workspaces.requests.length, 0, "nothing was cloned without a token");
  assert.equal(agent.opens, 0);

  tokens.set(OWNER_ID, "gho_rotated_token_one");
  assert.equal((await turn(2, "two"))?.messages.at(-1)?.text, "Reply to: two");

  logins.set(OWNER_ID, undefined);
  assert.equal((await turn(3, "three"))?.messages.at(-1)?.text, NOTICES["signin-needed"], "no profile: signin-needed");
  logins.delete(OWNER_ID);

  tokens.set(OWNER_ID, "gho_rotated_token_two");
  assert.equal((await turn(4, "four"))?.messages.at(-1)?.text, NOTICES["copilot-refused"], "a token Copilot rejects fails the run");
  assert.equal((await turn(5, "five"))?.messages.at(-1)?.text, "Reply to: five");

  assert.deepEqual(workspaces.requests.map((r) => r.token), ["gho_rotated_token_one", "gho_rotated_token_two", "gho_rotated_token_two"]);
  assert.deepEqual(agent.users, [
    { githubId: OWNER_ID, token: "gho_rotated_token_one" },
    { githubId: OWNER_ID, token: "gho_rotated_token_two" },
    { githubId: OWNER_ID, token: "gho_rotated_token_two" },
  ]);
  assert.ok(!logs.some((line) => line.includes("gho_rotated")), "tokens never reach the log");
});

test("an expired grant ends the run as signin-needed and a clone GitHub refuses (401) as github-refused, history intact; a new sign-in's token works (C-03, C-10, A-21)", async () => {
  const tokens = new Map<number, string | undefined>([[OWNER_ID, "gho_first_grant"]]);
  const store = createMemoryStore();
  const workspaces = scriptedWorkspaces(["unauthorized"]);
  const agent = createScriptedAgent();
  const logs: string[] = [];
  const sessions = createSessions(agent, store, tokenStub(tokens), { ...toolOptions(workspaces), log: (line) => logs.push(line) });
  const repo = await createRun(sessions, "repo", OWNER_ID, "c1-fixture/demo");
  const chat = await createRun(sessions, "chat", OWNER_ID);
  assert.ok(typeof repo === "object" && typeof chat === "object");
  await waitFor(settled(store, repo.id, 1), "the refused clone is saved");
  await waitFor(settled(store, chat.id, 1), "the chat turn is saved");
  const refused = noticeFor("github-refused", "c1-fixture/demo");
  assert.equal(refused, "GitHub refused access to c1-fixture/demo. Check that your account can read it, sign in again, then send again.");
  assert.deepEqual(store.saved.get(repo.id)?.messages.at(-1), { role: "notice", text: refused, kind: "github-refused", runId: repo.runId });
  assert.equal(store.saved.get(repo.id)?.runs[0]?.outcome, "github-refused");
  assert.equal(store.saved.get(repo.id)?.worktree, undefined);
  assert.ok(logs.includes(`session ${repo.id} turn failed: github-refused (GithubRefused)`), logs.join("\n"));
  assert.equal(store.saved.get(chat.id)?.messages.at(-1)?.text, "Reply to: chat");
  const opens = agent.opens;

  tokens.set(OWNER_ID, "expired");
  await sendRun(sessions, chat.id, "later", OWNER_ID);
  await waitFor(settled(store, chat.id, 2), "the expired chat turn is saved");
  const failed = store.saved.get(chat.id);
  assert.equal(failed?.state, "failed");
  assert.deepEqual(failed?.messages.map((m) => m.text), ["chat", "Reply to: chat", "later", NOTICES["signin-needed"]], "history intact");
  assert.equal(agent.opens, opens, "an expired grant never reaches the adapter");
  await sendRun(sessions, repo.id, "again", OWNER_ID);
  await waitFor(settled(store, repo.id, 2), "the expired repository turn is saved");
  assert.equal(store.saved.get(repo.id)?.messages.at(-1)?.text, NOTICES["signin-needed"]);
  assert.equal(workspaces.requests.length, 1, "nothing is cloned with an expired grant");

  tokens.set(OWNER_ID, "gho_second_grant");
  await sendRun(sessions, chat.id, "signed in again", OWNER_ID);
  await sendRun(sessions, repo.id, "clone now", OWNER_ID);
  await waitFor(settled(store, chat.id, 3), "the chat turn after a new sign-in");
  await waitFor(settled(store, repo.id, 3), "the repository turn after a new sign-in");
  assert.equal(store.saved.get(chat.id)?.messages.at(-1)?.text, "Reply to: signed in again");
  assert.equal(store.saved.get(repo.id)?.messages.at(-1)?.text, "Reply to: clone now");
  assert.deepEqual(workspaces.requests.map((r) => r.token), ["gho_first_grant", "gho_second_grant"]);
  assert.ok(!logs.join("\n").includes("gho_"), "tokens never reach the log");
});

test("clone-failed lets the next send retry; worktree-missing stops every turn without re-cloning (C-03, Flow 2)", async () => {
  const store = createMemoryStore();
  const workspaces = scriptedWorkspaces(["clone-failed", { worktree: WORKTREE }]);
  const agent = createScriptedAgent();
  const logs: string[] = [];
  const sessions = createSessions(agent, store, tokenStub(), { ...toolOptions(workspaces), log: (line) => logs.push(line) });
  const created = await createRun(sessions, "one", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  await waitFor(settled(store, created.id, 1), "the failed turn is saved");
  let saved = store.saved.get(created.id);
  assert.equal(saved?.state, "failed");
  assert.deepEqual(saved?.messages.at(-1), { role: "notice", text: NOTICES["clone-failed"], kind: "clone-failed", runId: created.runId });
  assert.equal(NOTICES["clone-failed"], "The repository could not be cloned. Check its name and your access to it, then send again.");
  assert.equal(saved?.worktree, undefined);
  assert.equal(agent.opens, 0);
  assert.ok(logs.includes(`session ${created.id} turn failed: clone-failed (Workspaces)`), logs.join("\n"));

  await sendRun(sessions, created.id, "retry", OWNER_ID);
  await waitFor(settled(store, created.id, 2), "the retry is saved");
  saved = store.saved.get(created.id);
  assert.equal(saved?.messages.at(-1)?.text, "Reply to: retry");
  assert.equal(saved?.worktree, WORKTREE);
  assert.equal(workspaces.requests.length, 2);

  const lost = scriptedWorkspaces(["missing", "missing"]);
  const store2 = createMemoryStore();
  const agent2 = createScriptedAgent();
  const other = createSessions(agent2, store2, tokenStub(), toolOptions(lost));
  const second = await createRun(other, "one", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof second === "object");
  await waitFor(settled(store2, second.id, 1), "the first missing turn");
  await sendRun(other, second.id, "two", OWNER_ID);
  await waitFor(settled(store2, second.id, 2), "the second missing turn");
  const notices = store2.saved.get(second.id)?.messages.filter((m) => m.role === "notice");
  assert.deepEqual(notices?.map((m) => m.kind), ["worktree-missing", "worktree-missing"]);
  assert.equal(NOTICES["worktree-missing"], "This session's working copy is missing on the server, so its changes are lost.");
  assert.equal(agent2.opens, 0, "no conversation without the working copy");
  assert.equal(lost.requests.length, 2);
});

test("a call running at shutdown is saved as pending and its late finish changes nothing; the running run is recovered with the call interrupted, not as a failed v0.5 turn (C-03, A-11, Flow 9)", async () => {
  const gate = createGate();
  const runner = createFakeRunner([
    async () => {
      await gate.promise;
      return { exitCode: 0, output: "late", truncated: false };
    },
  ]);
  const store = createMemoryStore();
  const first = createSessions(
    createScriptedAgent({ reply: () => ({ toolCalls: [{ name: "run_command", args: { command: "npm test" } }], deltas: ["never"] }) }),
    store,
    tokenStub(),
    toolOptions(scriptedWorkspaces(), runner),
  );
  const events: SessionEvent[] = [];
  const created = await createRun(first, "test it", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  first.subscribe({ id: created.id }, (event) => events.push(event));
  await waitFor(() => store.saved.get(created.id)?.pendingTool !== undefined, "the pending call is saved");
  assert.deepEqual(store.saved.get(created.id)?.pendingTool, { toolName: "run_command", summary: "npm test" });
  assert.deepEqual(first.get(created.id)?.runningTool, { toolName: "run_command", summary: "npm test" });
  assert.deepEqual(events.filter((e) => e.type === "tool-started"), [{ type: "tool-started", id: created.id, toolName: "run_command", summary: "npm test" }]);
  await first.shutdown();
  gate.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(store.saved.get(created.id)?.messages.length, 1, "the late finish saved nothing");

  const agent2 = createScriptedAgent({ saved: ["conversation-1"] });
  const second = createSessions(agent2, store, tokenStub(), toolOptions(scriptedWorkspaces()));
  await second.load();
  await waitFor(() => second.get(created.id)?.state === "idle", "the recovered run finishes");
  const view = second.get(created.id);
  assert.deepEqual(view?.messages.slice(0, 2), [
    { role: "user", text: "test it", runId: created.runId },
    { role: "tool", text: "", toolName: "run_command", summary: "npm test", status: "interrupted" },
  ]);
  assert.equal(view?.notice, null);
  assert.equal(view?.runningTool, null);
  assert.deepEqual(agent2.resumeIds, ["conversation-1"]);
  assert.deepEqual(agent2.sent.map((s) => s.prompt), [recoveryMessage("run_command")]);
});

test("a turn that fails during a call keeps it once as interrupted, before the notice; the call's late finish is ignored", async () => {
  const gate = createGate();
  const runner = createFakeRunner([
    async () => {
      await gate.promise;
      return { exitCode: 0, output: "late", truncated: false };
    },
  ]);
  const agent: Agent = {
    async openConversation(open) {
      return {
        id: "conversation-1",
        resumed: false,
        async send() {
          void open.tools?.find((tool) => tool.name === "run_command")?.run({ command: "sleep 999" });
          await new Promise((resolve) => setTimeout(resolve, 50));
          throw new AgentError("network", "Error");
        },
        cancel() {},
      };
    },
    async close() {},
  };
  const store = createMemoryStore();
  const sessions = createSessions(agent, store, tokenStub(), toolOptions(scriptedWorkspaces(), runner));
  const events: SessionEvent[] = [];
  const created = await createRun(sessions, "go", OWNER_ID, "c1-fixture/demo");
  assert.ok(typeof created === "object");
  sessions.subscribe({ id: created.id }, (event) => events.push(event));
  await waitFor(settled(store, created.id, 1), "the failed turn is saved");
  gate.release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  const saved: StoredSession | undefined = store.saved.get(created.id);
  const runId = created.runId;
  assert.deepEqual(saved?.messages, [
    { role: "user", text: "go", runId },
    { role: "tool", text: "", toolName: "run_command", summary: "sleep 999", status: "interrupted", runId },
    { role: "notice", text: NOTICES.network, kind: "network", runId },
  ]);
  assert.equal(saved?.pendingTool, undefined);
  assert.deepEqual(turnEvents(events), ["tool-started", "turn-failed"], "no finish after the turn ended");
  assert.partialDeepStrictEqual(events.find((e) => e.type === "turn-failed"), { interrupted: { toolName: "run_command", summary: "sleep 999" }, partial: null, notice: NOTICES.network });
  assert.equal(sessions.get(created.id)?.runningTool, null);
});
