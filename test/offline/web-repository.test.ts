// C-02 Web for repository sessions over the real server: the Repository field and Sessions'
// refusal, the header's repository and branch, and tool entries rendered closed and escaped in
// the page, the snapshot and the tool-started/tool-finished events, kept across a restart. The
// clone is a local bare repository (A-08), commands go to the fake runner and the model is the
// scripted SDK's.
import assert from "node:assert/strict";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { after, test } from "node:test";
import { branchFor } from "../../src/sessions/sessions.ts";
import { INVALID_REPOSITORY, escapeHtml } from "../../src/web/html.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import type { FakeRunner } from "../support/fake-runner.ts";
import { bareRepo, fileUrl } from "../support/git-fixture.ts";
import { testDataDir } from "../support/isolation.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate } from "../support/scripted-agent.ts";
import type { ScriptedReply } from "../support/scripted-agent.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture } from "../support/server-fixture.ts";
import { sessionCookieHeader } from "../support/sign-in.ts";
import { openEvents } from "../support/sse.ts";
import type { StreamEvent } from "../support/sse.ts";
import { waitFor } from "../support/wait.ts";

const HOSTILE_OUTPUT = "<script>alert(1)</script> & done";
const cleanups: Array<() => Promise<void>> = [];
after(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A server whose `c1-fixture` owner clones from a local bare repository. */
async function fixture(reply: (prompt: string) => ScriptedReply, runner: FakeRunner): Promise<Fixture> {
  const remotes = await testDataDir();
  cleanups.push(() => remotes.remove());
  bareRepo(remotes.dir, "c1-fixture", "demo", { "README.md": "# demo <b>bold</b>\n" });
  const f = await startFixture({ reply, runner, gitOwnerUrls: { "c1-fixture": fileUrl(join(remotes.dir, "c1-fixture")) } });
  cleanups.push(() => f.close());
  return f;
}

async function createSession(f: Fixture, form: Record<string, string>): Promise<string> {
  const res = await f.request({ path: "/sessions", form });
  assert.equal(res.status, 303, res.body);
  return String(res.headers.location).slice("/sessions/".length);
}

async function settledPage(f: Fixture, id: string): Promise<string> {
  const deadline = Date.now() + 20_000;
  for (;;) {
    const body = (await f.request({ path: `/sessions/${id}` })).body;
    if (runsEnded(body)) return body;
    if (Date.now() > deadline) throw new Error(`${id} did not finish`);
    await sleep(20);
  }
}

const entry = (label: string, text: string) => `<details><summary>${escapeHtml(label)}</summary><pre class="text">${escapeHtml(text)}</pre></details>`;

test("the Repository field: Sessions' refusal shows the fixed copy and makes nothing; empty starts a chat-only session (C-02, C-03)", async () => {
  const f = await fixture(() => ({ deltas: ["hi"] }), createFakeRunner());
  const home = (await f.request({ path: "/" })).body;
  assert.ok(home.includes('<input id="new-repository" name="repository" type="text"'), "the optional Repository field");
  for (const repository of ["not a repo", "<script>x</script>/y", "a/b/c", "a/.."]) {
    const res = await f.request({ path: "/sessions", form: { prompt: "hello", repository } });
    assert.equal(res.status, 400, repository);
    assert.ok(res.body.includes(`<p class="error" role="alert">${escapeHtml(INVALID_REPOSITORY)}</p>`), repository);
    assert.ok(!res.body.includes("<script>x"), "the refused value is never echoed as markup");
  }
  assert.equal(INVALID_REPOSITORY, "Enter the repository as owner/name.");
  assert.ok((await f.request({ path: "/" })).body.includes("No sessions yet."), "nothing was created");
  assert.equal(f.agent.sent.length, 0);

  const chat = await createSession(f, { prompt: "just chat", repository: "  " });
  const page = await settledPage(f, chat);
  assert.ok(!page.includes("session-repository"), "a chat-only session has no repository header");
  assert.ok(!page.includes("<details><summary>"), "and no tool entries");
});

test("a repository turn shows the header and closed, escaped tool entries before the reply; they survive a restart (Flow 2, A-03, A-11)", async () => {
  const runner = createFakeRunner([{ exitCode: 2, output: HOSTILE_OUTPUT, truncated: false }]);
  const f = await fixture(
    () => ({
      toolCalls: [
        { name: "read_file", args: { path: "README.md" } },
        { name: "run_command", args: { command: "echo <b>" } },
      ],
      deltas: ["Done <i>now</i>."],
    }),
    runner,
  );
  const id = await createSession(f, { prompt: "look around", repository: " c1-fixture/demo " });
  const page = await settledPage(f, id);
  assert.ok(
    page.includes(`<p class="session-repository"><span class="repository">c1-fixture/demo</span> · <span class="branch">${branchFor(id)}</span></p>`),
    "the header shows owner/repo and the branch",
  );
  const read = entry("read_file · README.md · ok", "# demo <b>bold</b>\n");
  const run = entry("run_command · echo <b> · failed", `Exit code 2\n${HOSTILE_OUTPUT}`);
  const reply = `<div class="text">${escapeHtml("Done <i>now</i>.")}</div>`;
  assert.ok(page.includes(read), "the read entry");
  assert.ok(page.includes(run), "the failed command's entry, escaped");
  assert.ok(page.indexOf(read) < page.indexOf(run) && page.indexOf(run) < page.indexOf(reply), "entries come before the reply");
  assert.ok(!page.includes("<details open") && !page.includes("<script>alert"), "closed and never markup");
  assert.equal(runner.requests.length, 1);
  assert.equal(runner.requests[0]?.worktree, join(f.dataDir, "worktrees", id), "the command ran in the session's own worktree");

  await f.restart();
  const again = await settledPage(f, id);
  assert.ok(again.includes(read) && again.includes(run) && again.includes(reply), "the entries survive a restart");
  assert.ok(again.includes(`<span class="branch">${branchFor(id)}</span>`));
});

test("streams carry the running call in the snapshot, then tool-finished in place, once (C-02)", async () => {
  const gate = createGate();
  const runner = createFakeRunner([
    async () => {
      await gate.promise;
      return { exitCode: 0, output: HOSTILE_OUTPUT, truncated: false };
    },
  ]);
  const f = await fixture(() => ({ toolCalls: [{ name: "run_command", args: { command: "npm test" } }], deltas: ["All good."] }), runner);
  try {
    const id = await createSession(f, { prompt: "test it", repository: "c1-fixture/demo" });
    await waitFor(() => runner.requests.length === 1, "the command runs", 20_000);
    const running = (await f.request({ path: `/sessions/${id}` })).body;
    assert.ok(running.includes(`<li class="message tool tool-running"><div class="role">Tool</div>${entry("run_command · npm test · running", "")}</li>`));
    const stream = await openEvents(f.port, `/sessions/${id}/events`, { Cookie: sessionCookieHeader(f.cookie ?? "") });
    const snapshot = await stream.next((e) => e.event === "snapshot", "snapshot");
    assert.partialDeepStrictEqual(snapshot.data, {
      session: { id, state: "running", repository: "c1-fixture/demo", branch: branchFor(id), runningTool: { toolName: "run_command", summary: "npm test" } },
    });
    gate.release();
    await stream.next((e) => e.event === "turn-finished", "turn-finished", 1);
    const turn = stream.events.slice(1).filter((e: StreamEvent) => e.event !== "session-changed" && e.event !== "runs-changed");
    assert.deepEqual(turn.map((e) => e.event), ["tool-finished", "reply-delta", "turn-finished"], "each change once, in order");
    assert.deepEqual(turn[0]?.data, { type: "tool-finished", id, seq: 3, toolName: "run_command", summary: "npm test", status: "ok", text: `Exit code 0\n${HOSTILE_OUTPUT}` });
    stream.close();
    const reconnected = await openEvents(f.port, `/sessions/${id}/events`, { Cookie: sessionCookieHeader(f.cookie ?? "") });
    const fresh = await reconnected.next((e) => e.event === "snapshot", "fresh snapshot");
    assert.partialDeepStrictEqual(fresh.data, {
      session: { state: "idle", runningTool: null, messages: [{ role: "user" }, { role: "tool", toolName: "run_command", status: "ok" }, { role: "assistant", text: "All good." }] },
    });
    reconnected.close();
  } finally {
    gate.release();
  }
});
