// C-13 Agent tools over a real local clone (Workspaces with a file: remote, A-08) and the fake
// runner: the eight tools and their schemas, context checks (outside a turn, wrong author, late
// queued calls), one call at a time per session, start/finish reports, hostile paths and links
// (A-26), binary and size caps, ambiguous edits, run_command's timeout and fixed results, git
// tools as the context's author, and failures that never reach the model.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { TOOL_FAILED } from "../../src/agent/agent.ts";
import type { AgentTool } from "../../src/agent/agent.ts";
import {
  ASK_SENT,
  ASK_WAITING,
  CONTAINER_FAILED,
  CONTAINER_UNAVAILABLE,
  CUT_MARKER,
  LIST_LIMIT,
  MAX_TIMEOUT_SECONDS,
  PATH_REFUSED,
  QUESTION_BYTES,
  READ_LIMIT,
  RESULT_LIMIT,
  TOOL_REFUSED,
  WRITE_LIMIT,
  createTools,
  cutResult,
} from "../../src/tools/tools.ts";
import type { ToolContext, ToolReport } from "../../src/tools/tools.ts";
import { openWorkspaces, workspaceFolders } from "../../src/workspaces/workspaces.ts";
import type { Workspaces } from "../../src/workspaces/workspaces.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import type { FakeRunner } from "../support/fake-runner.ts";
import { bareRepo, fileUrl, fixtureGit, inertWorkspaces } from "../support/git-fixture.ts";
import { FAKE_TOKEN, hostileError, leaks } from "../support/hostile.ts";
import { testDataDir } from "../support/isolation.ts";
import { createGate } from "../support/scripted-agent.ts";

const SESSION = "1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER = "9f8e7d6c-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const BRANCH = "archon/1a2b3c4d";
const NAMES = ["list_files", "read_file", "write_file", "edit_file", "run_command", "git_status", "git_diff", "git_commit"];
/** The execution's ask, for contexts whose test never asks. */
const ask = async () => true;

type After = { after(fn: () => Promise<void> | void): void };

interface Setup {
  root: string;
  worktree: string;
  workspaces: Workspaces;
  runner: FakeRunner;
  lines: string[];
  reports: ToolReport[];
  context: ToolContext | undefined;
  tools: Record<string, AgentTool>;
  call(name: string, args?: unknown): Promise<string>;
  gitdir: string;
}

async function setup(t: After, files: Record<string, string> = { "README.md": "# demo\n", "src/app.txt": "hello\n" }): Promise<Setup> {
  const data = await testDataDir();
  t.after(() => data.remove());
  const remotes = join(data.dir, "remotes");
  bareRepo(join(remotes, "standin"), "c1-fixture", "demo", files);
  const dataDir = join(data.dir, "data");
  const workspaces = await openWorkspaces({
    dataDir,
    baseUrl: fileUrl(join(remotes, "github")),
    ownerUrls: { "c1-fixture": fileUrl(join(remotes, "standin", "c1-fixture")) },
    log: () => {},
  });
  const prepared = await workspaces.prepare({ sessionId: SESSION, repository: "c1-fixture/demo", branch: BRANCH, token: "gho_fake_token_for_clone" });
  assert.ok(typeof prepared === "object", String(prepared));
  const runner = createFakeRunner();
  const lines: string[] = [];
  const toolSet = createTools({ workspaces, container: runner, log: (line) => lines.push(line) });
  const s: Setup = {
    root: data.dir,
    worktree: prepared.worktree,
    workspaces,
    runner,
    lines,
    reports: [],
    context: { authorId: 1001, runAuthorId: 1001, login: "octo-cat", ask, worktree: prepared.worktree },
    tools: {},
    call: (name, args = {}) => {
      const tool = s.tools[name];
      assert.ok(tool, name);
      return tool.run(args);
    },
    gitdir: join(workspaceFolders(dataDir).gitdirs, `${SESSION}.git`),
  };
  for (const tool of toolSet.forSession(SESSION, () => s.context, (event) => s.reports.push(event))) s.tools[tool.name] = tool;
  return s;
}

const finished = (s: Setup) => s.reports.filter((r) => r.phase === "finished");

test("a session gets exactly the eight tools, each with a JSON Schema object for its arguments (C-13)", async (t) => {
  const s = await setup(t);
  assert.deepEqual(Object.keys(s.tools), [...NAMES, "ask_author"]);
  for (const tool of Object.values(s.tools)) {
    assert.ok(tool.description.length > 0);
    assert.equal(tool.parameters.type, "object");
    assert.equal(typeof tool.parameters.properties, "object");
    assert.equal(tool.parameters.additionalProperties, false);
  }
  assert.deepEqual(s.tools.write_file?.parameters.required, ["path", "content"]);
  assert.deepEqual((s.tools.run_command?.parameters.properties as Record<string, unknown>).timeoutSeconds, { type: "integer", minimum: 1, maximum: MAX_TIMEOUT_SECONDS });
});

test("calls outside a turn or from another user's run are refused with no effect; the author's own call works (C-13, A-25)", async (t) => {
  const s = await setup(t);
  const effects = async () => {
    for (const name of NAMES) {
      const args = { path: "x.txt", content: "x", oldText: "hello", newText: "bye", command: "touch y", message: "m" };
      assert.equal(await s.call(name, name === "edit_file" ? { ...args, path: "src/app.txt" } : args), TOOL_REFUSED, name);
    }
    assert.ok(!existsSync(join(s.worktree, "x.txt")));
    assert.equal(await readFile(join(s.worktree, "src", "app.txt"), "utf8"), "hello\n");
    assert.deepEqual(s.runner.requests, []);
    assert.equal(fixtureGit(["--git-dir", s.gitdir, "rev-list", "--count", BRANCH]).trim(), "1", "nothing committed");
  };
  s.context = undefined;
  await effects();
  assert.deepEqual(s.reports, [], "a call outside a turn is not reported");

  s.context = { authorId: 1001, runAuthorId: 2002, login: "octo-cat", ask, worktree: s.worktree };
  await effects();
  assert.equal(finished(s).length, NAMES.length);
  for (const report of finished(s)) assert.equal(report.phase === "finished" && report.status, "refused");

  s.context = { authorId: 1001, runAuthorId: 1001, login: "octo-cat", ask, worktree: s.worktree };
  s.reports.length = 0;
  assert.equal(await s.call("write_file", { path: "x.txt", content: "made" }), "Wrote 4 bytes to x.txt.");
  assert.deepEqual(s.reports, [
    { phase: "started", name: "write_file", summary: "x.txt" },
    { phase: "finished", name: "write_file", summary: "x.txt", status: "ok", output: "Wrote 4 bytes to x.txt." },
  ]);
});

test("calls in one session run one at a time; a call that waited past its turn is refused; other sessions are not held up (C-13)", async (t) => {
  const s = await setup(t);
  const gate = createGate();
  s.runner.results.push(async () => {
    await gate.promise;
    return { exitCode: 0, output: "slow done\n", truncated: false };
  });
  const slow = s.call("run_command", { command: "sleep 1" });
  const queued = s.call("write_file", { path: "late.txt", content: "late" });
  const other = createTools({ workspaces: s.workspaces, container: createFakeRunner(), log: () => {} });
  const otherTool = other.forSession(OTHER, () => undefined, () => {}).find((tool) => tool.name === "ask_author");
  assert.equal(await otherTool?.run({}), TOOL_REFUSED, "another session answers while this one is busy");
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.runner.requests.length, 1);
  assert.deepEqual(s.reports, [{ phase: "started", name: "run_command", summary: "sleep 1" }], "the second call has not started");
  s.context = undefined; // the turn ends while the second call waits
  gate.release();
  assert.equal(await slow, "Exit code 0\nslow done\n");
  assert.equal(await queued, TOOL_REFUSED);
  assert.ok(!existsSync(join(s.worktree, "late.txt")), "the late call had no effect");
  assert.deepEqual(
    s.reports.map((r) => `${r.phase} ${r.name}`),
    ["started run_command", "finished run_command"],
  );

  // In order, one after another, while the turn runs.
  s.context = { authorId: 1001, runAuthorId: 1001, login: "octo-cat", ask, worktree: s.worktree };
  s.reports.length = 0;
  const results = await Promise.all([
    s.call("write_file", { path: "a.txt", content: "1" }),
    s.call("edit_file", { path: "a.txt", oldText: "1", newText: "2" }),
    s.call("read_file", { path: "a.txt" }),
  ]);
  assert.deepEqual(results, ["Wrote 1 bytes to a.txt.", "Edited a.txt.", "2"]);
  assert.deepEqual(
    s.reports.map((r) => `${r.phase} ${r.name}`),
    ["started write_file", "finished write_file", "started edit_file", "finished edit_file", "started read_file", "finished read_file"],
  );
});

test("the execution's abort reaches run_command's container; the running call and every queued one are refused with no late report or effect (C-13, C-14, A-25)", { timeout: 10_000 }, async (t) => {
  const s = await setup(t);
  const controller = new AbortController();
  s.context = { authorId: 1001, runAuthorId: 1001, login: "octo-cat", ask, worktree: s.worktree, signal: controller.signal };
  s.runner.results.push(
    (_request, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => resolve("cancelled"));
      }),
  );
  const running = s.call("run_command", { command: "sleep 60" });
  const queued = s.call("write_file", { path: "late.txt", content: "late" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(s.runner.signals[0], controller.signal, "the container run got the execution's signal");
  controller.abort();
  assert.equal(await running, TOOL_REFUSED);
  assert.equal(await queued, TOOL_REFUSED);
  assert.ok(!existsSync(join(s.worktree, "late.txt")), "the queued call had no effect");
  assert.deepEqual(
    s.reports.map((r) => `${r.phase} ${r.name}`),
    ["started run_command"],
    "no finished report after the abort",
  );

  // A call that finishes after its execution was aborted is not reported either, whatever it returned.
  const later = new AbortController();
  s.context = { authorId: 1001, runAuthorId: 1001, login: "octo-cat", ask, worktree: s.worktree, signal: later.signal };
  s.reports.length = 0;
  s.runner.results.push(async () => {
    later.abort();
    return { exitCode: 0, output: "done anyway\n", truncated: false };
  });
  assert.equal(await s.call("run_command", { command: "true" }), TOOL_REFUSED);
  assert.deepEqual(s.reports.map((r) => `${r.phase} ${r.name}`), ["started run_command"]);

  // An execution aborted before the call: refused, unreported, nothing reaches the container or the worktree.
  s.reports.length = 0;
  const requests = s.runner.requests.length;
  assert.equal(await s.call("run_command", { command: "touch y" }), TOOL_REFUSED);
  assert.equal(await s.call("write_file", { path: "after.txt", content: "x" }), TOOL_REFUSED);
  assert.equal(s.runner.requests.length, requests);
  assert.ok(!existsSync(join(s.worktree, "after.txt")));
  assert.deepEqual(s.reports, []);
});

test("hostile paths and links are refused by every file tool; links inside may be read but never written through (A-26)", async (t) => {
  const s = await setup(t);
  const outside = join(s.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "secret.txt"), "secret\n");
  await symlink(outside, join(s.worktree, "out"), "junction");
  await symlink(join(s.worktree, "src"), join(s.worktree, "inside"), "junction");
  const hostile = ["/etc/passwd", "C:\\Windows\\win.ini", "..", "../outside/secret.txt", "src/../../x", ".git/config", "src/.GIT/hooks/x", "a\0b", "out/secret.txt", "out/new.txt"];
  for (const path of hostile) {
    assert.equal(await s.call("read_file", { path }), PATH_REFUSED, `read ${JSON.stringify(path)}`);
    assert.equal(await s.call("write_file", { path, content: "pwned" }), PATH_REFUSED, `write ${JSON.stringify(path)}`);
    assert.equal(await s.call("edit_file", { path, oldText: "secret", newText: "pwned" }), PATH_REFUSED, `edit ${JSON.stringify(path)}`);
    assert.equal(await s.call("list_files", { path }), PATH_REFUSED, `list ${JSON.stringify(path)}`);
  }
  assert.equal(await readFile(join(outside, "secret.txt"), "utf8"), "secret\n");
  assert.deepEqual(await readdir(outside), ["secret.txt"]);
  for (const report of finished(s)) assert.equal(report.phase === "finished" && report.status, "refused");

  // A link that stays inside: reading follows it, writing through it is refused.
  assert.equal(await s.call("read_file", { path: "inside/app.txt" }), "hello\n");
  assert.equal(await s.call("write_file", { path: "inside/app.txt", content: "changed" }), PATH_REFUSED);
  assert.equal(await s.call("write_file", { path: "inside/new.txt", content: "new" }), PATH_REFUSED);
  assert.equal(await s.call("edit_file", { path: "inside/app.txt", oldText: "hello", newText: "bye" }), PATH_REFUSED);
  assert.equal(await s.call("write_file", { path: "inside", content: "x" }), PATH_REFUSED, "the link itself");
  assert.equal(await s.call("write_file", { path: ".", content: "x" }), PATH_REFUSED, "the root");
  assert.equal(await readFile(join(s.worktree, "src", "app.txt"), "utf8"), "hello\n");
  assert.ok(!existsSync(join(s.worktree, "src", "new.txt")));
  try {
    await symlink(join(s.worktree, "README.md"), join(s.worktree, "readme-link.md"), "file");
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return t.diagnostic("file symlinks need Developer Mode here; Linux covers them");
    throw error;
  }
  assert.equal(await s.call("write_file", { path: "readme-link.md", content: "x" }), PATH_REFUSED, "a file link inside");
  assert.equal(await readFile(join(s.worktree, "README.md"), "utf8"), "# demo\n");
});

test("read_file takes text up to 256 KB and refuses binary; results to the model are cut to 32 KB with head and tail (C-13)", async (t) => {
  const s = await setup(t);
  const big = `HEAD${"a".repeat(READ_LIMIT - 8)}TAIL`;
  await writeFile(join(s.worktree, "big.txt"), big);
  const result = await s.call("read_file", { path: "big.txt" });
  assert.ok(Buffer.byteLength(result) <= RESULT_LIMIT);
  assert.ok(result.startsWith("HEAD") && result.endsWith("TAIL") && result.includes(CUT_MARKER));
  await writeFile(join(s.worktree, "bigger.txt"), `${big}!`);
  assert.equal(await s.call("read_file", { path: "bigger.txt" }), `File too large: ${READ_LIMIT + 1} bytes; read_file takes files up to ${READ_LIMIT} bytes.`);
  await writeFile(join(s.worktree, "nul.bin"), Buffer.from([0x41, 0x00, 0x42]));
  await writeFile(join(s.worktree, "latin1.txt"), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  assert.equal(await s.call("read_file", { path: "nul.bin" }), "Binary file refused.");
  assert.equal(await s.call("read_file", { path: "latin1.txt" }), "Binary file refused.");
  assert.equal(await s.call("read_file", { path: "edit_file_é.txt" }), "File not found.");
  assert.equal(await s.call("read_file", { path: "src" }), "Not a file.");
  assert.equal(await s.call("read_file", { path: 42 } as unknown as Record<string, unknown>), "Invalid arguments: path must be a string.");
  assert.equal(await s.call("read_file", "not an object"), "Invalid arguments: path must be a string.");
  const statuses = finished(s).map((r) => (r.phase === "finished" ? r.status : ""));
  assert.deepEqual(statuses, ["ok", "failed", "refused", "refused", "failed", "failed", "failed", "failed"]);

  const cut = cutResult("x".repeat(100), 40);
  assert.ok(Buffer.byteLength(cut) <= 40 && cut.includes(CUT_MARKER));
  assert.equal(cutResult("short", 40), "short");
});

test("write_file creates folders and takes up to 1 MB; edit_file needs exactly one match (C-13)", async (t) => {
  const s = await setup(t);
  const max = "w".repeat(WRITE_LIMIT);
  assert.equal(await s.call("write_file", { path: "deep/er/file.txt", content: max }), `Wrote ${WRITE_LIMIT} bytes to deep/er/file.txt.`);
  assert.equal((await readFile(join(s.worktree, "deep", "er", "file.txt"))).length, WRITE_LIMIT);
  assert.equal(await s.call("write_file", { path: "over.txt", content: `${max}w` }), `Content too large: ${WRITE_LIMIT + 1} bytes; write_file takes up to ${WRITE_LIMIT} bytes.`);
  assert.ok(!existsSync(join(s.worktree, "over.txt")));
  assert.equal(await s.call("write_file", { path: "src", content: "x" }), "Not a file.");
  assert.equal(await s.call("write_file", { path: "x.txt" }), "Invalid arguments: content must be a string.");

  await writeFile(join(s.worktree, "twice.txt"), "one fish\nred fish\n");
  assert.equal(await s.call("edit_file", { path: "twice.txt", oldText: "fish", newText: "cat" }), "oldText occurs 2 times; give text that occurs exactly once.");
  assert.equal(await s.call("edit_file", { path: "twice.txt", oldText: "blue", newText: "cat" }), "oldText was not found in the file.");
  assert.equal(await s.call("edit_file", { path: "twice.txt", oldText: "", newText: "cat" }), "Invalid arguments: oldText must not be empty.");
  assert.equal(await readFile(join(s.worktree, "twice.txt"), "utf8"), "one fish\nred fish\n", "a failed edit changes nothing");
  assert.equal(await s.call("edit_file", { path: "twice.txt", oldText: "red fish", newText: "$& and $1" }), "Edited twice.txt.");
  assert.equal(await readFile(join(s.worktree, "twice.txt"), "utf8"), "one fish\n$& and $1\n", "the replacement is literal");
  await writeFile(join(s.worktree, "nul.bin"), Buffer.from([0x41, 0x00]));
  assert.equal(await s.call("edit_file", { path: "nul.bin", oldText: "A", newText: "B" }), "Binary file refused.");
  await writeFile(join(s.worktree, "near.txt"), `x${"y".repeat(WRITE_LIMIT - 1)}`);
  assert.equal(await s.call("edit_file", { path: "near.txt", oldText: "x", newText: "xx" }), `The edited file would be ${WRITE_LIMIT + 1} bytes; edit_file keeps files up to ${WRITE_LIMIT} bytes.`);
});

test("list_files lists up to 1,000 entries, folders with /, never .git or through links (C-13)", async (t) => {
  const s = await setup(t);
  assert.equal(await s.call("list_files", {}), "README.md\nsrc/\nsrc/app.txt");
  assert.equal(await s.call("list_files", { path: "src" }), "src/app.txt");
  assert.equal(await s.call("list_files", { path: "README.md" }), "Not a folder.");
  assert.equal(await s.call("list_files", { path: "nope" }), "Folder not found.");
  const outside = join(s.root, "outside");
  await mkdir(outside);
  await writeFile(join(outside, "secret.txt"), "secret\n");
  await symlink(outside, join(s.worktree, "out"), "junction");
  const listing = await s.call("list_files", {});
  assert.ok(listing.split("\n").includes("out"), "the link is listed");
  assert.ok(!listing.includes("secret") && !listing.includes(".git"), "never followed, .git skipped");

  await mkdir(join(s.worktree, "many"));
  await Promise.all(Array.from({ length: LIST_LIMIT + 5 }, (_, i) => writeFile(join(s.worktree, "many", `f${String(i).padStart(4, "0")}.txt`), "")));
  const many = (await s.call("list_files", { path: "many" })).split("\n");
  assert.equal(many.length, LIST_LIMIT + 1);
  assert.equal(many[0], "many/f0000.txt");
  assert.equal(many[LIST_LIMIT], `[… listing stopped at ${LIST_LIMIT} entries …]`);
});

test("run_command runs only in the dev container with the context's worktree, a 600-second default and fixed failures (C-13, C-14)", async (t) => {
  const s = await setup(t);
  s.runner.results.push(
    { exitCode: 0, output: "ok\n", truncated: false },
    { exitCode: 3, output: "boom\n", truncated: false },
    "unavailable",
    "failed-to-start",
    "timed-out",
  );
  assert.equal(await s.call("run_command", { command: "node --test", worktree: "/elsewhere", sessionId: OTHER }), "Exit code 0\nok\n");
  assert.equal(await s.call("run_command", { command: "false", timeoutSeconds: 1 }), "Exit code 3\nboom\n");
  assert.equal(await s.call("run_command", { command: "x", timeoutSeconds: 600 }), CONTAINER_UNAVAILABLE);
  assert.equal(await s.call("run_command", { command: "x" }), CONTAINER_FAILED);
  assert.equal(await s.call("run_command", { command: "sleep 99", timeoutSeconds: 5 }), "Command timed out after 5 seconds.");
  assert.deepEqual(
    s.runner.requests.map((r) => [r.sessionId, r.worktree, r.command, r.timeoutMs, r.outputCap]),
    [
      [SESSION, s.worktree, "node --test", 600_000, RESULT_LIMIT],
      [SESSION, s.worktree, "false", 1_000, RESULT_LIMIT],
      [SESSION, s.worktree, "x", 600_000, RESULT_LIMIT],
      [SESSION, s.worktree, "x", 600_000, RESULT_LIMIT],
      [SESSION, s.worktree, "sleep 99", 5_000, RESULT_LIMIT],
    ],
  );
  assert.deepEqual(
    finished(s).map((r) => (r.phase === "finished" ? r.status : "")),
    ["ok", "failed", "failed", "failed", "failed"],
  );
  for (const timeoutSeconds of [0, 601, 1.5, "10", -1]) {
    assert.equal(await s.call("run_command", { command: "x", timeoutSeconds }), `Invalid arguments: timeoutSeconds must be a whole number from 1 to ${MAX_TIMEOUT_SECONDS}.`);
  }
  assert.equal(await s.call("run_command", { command: "  " }), "Invalid arguments: command must not be empty.");
  assert.equal(s.runner.requests.length, 5, "invalid calls never reach the container");
  const long = "echo hi && ".repeat(20);
  await s.call("run_command", { command: `${long}\n\tdone` });
  const last = s.reports.at(-1);
  assert.ok(last && last.summary.length <= 80 && !last.summary.includes("\n") && last.summary.endsWith("…"), "a short one-line summary");
});

test("git tools show status and diff and commit as the context's author only; nothing to commit is a result (C-12, C-13)", async (t) => {
  const s = await setup(t);
  assert.match(await s.call("git_status"), new RegExp(`^## ${BRANCH}`));
  assert.equal(await s.call("git_diff"), "No changes.");
  assert.equal(await s.call("git_commit", { message: "nothing" }), "Nothing to commit.");
  await s.call("edit_file", { path: "src/app.txt", oldText: "hello", newText: "hello, world" });
  assert.match(await s.call("git_status"), /src\/app\.txt/);
  assert.match(await s.call("git_diff"), /-hello\n\+hello, world/);
  const committed = await s.call("git_commit", { message: "Greet the world", author: "mallory", login: "mallory", githubId: 1 });
  const sha = /^Committed ([0-9a-f]{40})\.$/.exec(committed)?.[1];
  assert.ok(sha, committed);
  const raw = fixtureGit(["--git-dir", s.gitdir, "cat-file", "commit", sha]);
  assert.match(raw, /^author octo-cat <1001\+octo-cat@users\.noreply\.github\.com> /m);
  assert.equal(fixtureGit(["--git-dir", s.gitdir, "rev-parse", BRANCH]).trim(), sha);
  assert.equal(await s.call("git_commit", { message: " " }), "Invalid arguments: message must not be empty.");

  await writeFile(join(s.worktree, "huge.txt"), `${"line\n".repeat(20_000)}`);
  fixtureGit(["--git-dir", s.gitdir, "--work-tree", s.worktree, "add", "huge.txt"]);
  const diff = await s.call("git_diff");
  assert.ok(Buffer.byteLength(diff) <= RESULT_LIMIT && diff.includes(CUT_MARKER), "the diff is cut to 32 KB");
});

test("a failing tool, Workspaces or report returns only the fixed text and logs no secret (C-13, A-05)", async (t) => {
  const lines: string[] = [];
  const throwing = async (): Promise<never> => {
    throw hostileError({ code: "EACCES" });
  };
  const workspaces: Workspaces = { prepare: throwing, resolve: throwing, status: throwing, diff: throwing, commit: throwing };
  const runner = createFakeRunner([() => Promise.reject(hostileError())]);
  const reports: ToolReport[] = [];
  const tools = createTools({ workspaces, container: runner, log: (line) => lines.push(line) }).forSession(
    SESSION,
    () => ({ authorId: 1, runAuthorId: 1, login: "a", ask, worktree: "/w" }),
    (event) => {
      reports.push(event);
      throw hostileError();
    },
  );
  for (const tool of tools.filter((each) => NAMES.includes(each.name))) {
    const args = { path: "a.txt", content: "x", oldText: "a", newText: "b", command: "x", message: "m" };
    assert.equal(await tool.run(args), TOOL_FAILED, tool.name);
  }
  assert.equal(reports.length, NAMES.length * 2, "every call reported despite a throwing report");
  for (const report of reports) assert.ok(!leaks(JSON.stringify(report)));
  assert.ok(lines.length === NAMES.length && lines.every((line) => /^tool \w+ failed: Error( EACCES)?$/.test(line)), lines.join("\n"));
  assert.ok(!lines.some((line) => leaks(line) || line.includes(FAKE_TOKEN)));
  t.diagnostic(`logged: ${lines[0]}`);
});

test("every session gets ask_author: alone without a worktree, after the eight with one, with a JSON Schema for its question (C-13, C-04)", () => {
  const toolSet = createTools({ workspaces: inertWorkspaces(), container: createFakeRunner(), log: () => {} });
  const chat = toolSet.forSession(SESSION, () => ({ authorId: 1, runAuthorId: 1, ask }), () => {});
  assert.deepEqual(chat.map((tool) => tool.name), ["ask_author"]);
  const repository = toolSet.forSession(OTHER, () => ({ authorId: 1, runAuthorId: 1, login: "a", worktree: "/w", ask }), () => {});
  assert.deepEqual(repository.map((tool) => tool.name), [...NAMES, "ask_author"]);
  const [askTool] = chat;
  assert.ok(askTool && askTool.description.length > 0);
  assert.equal(askTool.parameters.type, "object");
  assert.equal((askTool.parameters.properties as Record<string, { type: string }>).question?.type, "string");
  assert.deepEqual(askTool.parameters.required, ["question"]);
  assert.equal(askTool.parameters.additionalProperties, false);
});

test("ask_author passes the question cut to 4 KB to the execution's ask and answers C-13's text; every later call, a second ask included, gets the waiting text with no report or effect (C-13)", async (t) => {
  const s = await setup(t);
  const asked: string[] = [];
  const base = s.context;
  assert.ok(base);
  s.context = { ...base, ask: async (question) => (asked.push(question), true) };
  const long = `${"€".repeat(1366)}tail`;
  assert.equal(await s.call("ask_author", { question: long }), ASK_SENT);
  assert.equal(asked.length, 1);
  assert.equal(asked[0], "€".repeat(1365), "cut to 4 KB without splitting a character");
  assert.equal(Buffer.byteLength(asked[0] ?? "", "utf8"), QUESTION_BYTES - 1);
  for (const name of [...NAMES, "ask_author"]) {
    const args = { path: "x.txt", content: "x", oldText: "hello", newText: "bye", command: "touch y", message: "m", question: "again?" };
    assert.equal(await s.call(name, name === "edit_file" ? { ...args, path: "src/app.txt" } : args), ASK_WAITING, name);
  }
  assert.equal(asked.length, 1, "only one question per execution");
  assert.deepEqual(s.reports, [], "ask_author and the waiting refusals are not tool entries");
  assert.ok(!existsSync(join(s.worktree, "x.txt")));
  assert.equal(await readFile(join(s.worktree, "src", "app.txt"), "utf8"), "hello\n");
  assert.deepEqual(s.runner.requests, []);
});

test("ask_author outside a turn, from another author's run or once the execution can no longer ask is refused; bad arguments let the model try again (C-13, A-25)", async () => {
  let context: ToolContext | undefined;
  const asked: string[] = [];
  let answer = true;
  const tools = createTools({ workspaces: inertWorkspaces(), container: createFakeRunner(), log: () => {} });
  const ask = async (question: string) => (asked.push(question), answer);
  const askTool = () => tools.forSession(SESSION, () => context, () => {})[0]!;
  assert.equal(await askTool().run({ question: "outside?" }), TOOL_REFUSED);
  context = { authorId: 1, runAuthorId: 2, ask };
  assert.equal(await askTool().run({ question: "not yours?" }), TOOL_REFUSED);
  context = { authorId: 1, runAuthorId: 1, ask };
  const tool = askTool();
  for (const bad of [{}, { question: "" }, { question: "  " }, { question: 5 }, null]) {
    assert.match(await tool.run(bad), /^Invalid arguments: question must /, JSON.stringify(bad));
  }
  answer = false;
  assert.equal(await tool.run({ question: "stopped?" }), TOOL_REFUSED, "a stopped execution's ask refuses");
  assert.equal(await tool.run({ question: "again?" }), ASK_WAITING, "and nothing more is asked in that execution");
  assert.deepEqual(asked, ["stopped?"]);
  const controller = new AbortController();
  controller.abort();
  context = { authorId: 1, runAuthorId: 1, ask, signal: controller.signal };
  assert.equal(await askTool().run({ question: "aborted?" }), TOOL_REFUSED);
  assert.deepEqual(asked, ["stopped?"]);
});
