// C-03 Sessions' v0.5 groundwork: repository names (A-25), the fixed branch, and repository
// bindings and tool entries kept through checkpoints and restarts, with a tool call cut off by a
// restart recovered once as `interrupted` (T-01's pendingTool). Turns that prepare worktrees and
// run tools arrive with M-15.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RESTART_NOTICE, branchFor, createSessions, isRepository } from "../../src/sessions/sessions.ts";
import { createMemoryStore } from "../support/memory-store.ts";
import { createScriptedAgent, tokenStub } from "../support/scripted-agent.ts";
import { repositorySession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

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

test("repository bindings and tool entries survive later turns and saves; views show the conversation only until M-15", async () => {
  const store = createMemoryStore();
  const saved = repositorySession();
  await store.save(saved);
  const sessions = createSessions(createScriptedAgent(), store, tokenStub(), { log: () => {} });
  await sessions.load();
  assert.deepEqual(
    sessions.get(saved.id)?.messages,
    [
      { role: "user", text: "add multiply" },
      { role: "assistant", text: "done" },
    ],
  );
  assert.equal(sessions.send(saved.id, "and divide"), "started");
  await waitFor(() => store.saved.get(saved.id)?.state !== "running" && (store.saved.get(saved.id)?.messages.length ?? 0) > 5, "the turn is saved");
  const after = store.saved.get(saved.id);
  assert.deepEqual(after?.messages.slice(5).map((m) => m.role), ["user", "notice", "assistant"], "the prompt, the resume notice and the reply");
  assert.equal(after?.messages.at(-1)?.text, "Reply to: and divide");
  assert.equal(after?.repository, "c1-fixture/demo");
  assert.equal(after?.branch, "archon/1a2b3c4d");
  assert.equal(after?.worktree, saved.worktree);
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
  const first = createSessions(createScriptedAgent(), store, tokenStub(), { log: () => {} });
  await first.load();
  const view = first.get(running.id);
  assert.equal(view?.state, "failed");
  assert.equal(view?.notice, RESTART_NOTICE);
  assert.deepEqual(view?.messages.map((m) => m.role), ["user", "assistant", "notice"]);

  // Before anything changes, a second restart recovers the same history, not a second entry.
  const second = createSessions(createScriptedAgent(), store, tokenStub(), { log: () => {} });
  await second.load();
  second.send(running.id, "again");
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

  const third = createSessions(createScriptedAgent(), store, tokenStub(), { log: () => {} });
  await third.load();
  assert.equal(third.get(running.id)?.state, "idle");
  assert.equal(third.get(running.id)?.notice, null);
});
