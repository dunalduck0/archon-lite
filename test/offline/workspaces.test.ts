// C-12 Workspaces over local bare repositories (A-08: no network): the clone's layout, branch and
// token route, a failed clone leaving nothing, reopening, never cloning a lost copy again, hostile
// hooks, config and `.git` links having no effect (A-27), path confinement (A-26) and commits
// (unsigned, noreply attribution, archon/<short-id> only).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { test } from "node:test";
import { WorkspaceError, gitVersionOk, openWorkspaces, workspaceFolders } from "../../src/workspaces/workspaces.ts";
import type { PrepareRequest, Workspaces, WorkspacesOptions } from "../../src/workspaces/workspaces.ts";
import type { FakeGitCall, FakeGitScript } from "../support/fake-git.ts";
import { bareRepo, dumbGitServer, fileUrl, fixtureGit } from "../support/git-fixture.ts";
import { testDataDir } from "../support/isolation.ts";
import { waitFor } from "../support/wait.ts";

const fakeGit = resolve(import.meta.dirname, "../support/fake-git.ts");
const SESSION = "1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const OTHER_SESSION = "9f8e7d6c-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const BRANCH = "archon/1a2b3c4d";
const TOKEN = "gho_FAKE_SENTINEL_TOKEN_0123456789abcdef";
const ENCODED = Buffer.from(`x-access-token:${TOKEN}`).toString("base64");

type After = { after(fn: () => Promise<void> | void): void };

async function setup(t: After, overrides: Partial<WorkspacesOptions> = {}, script: FakeGitScript = {}) {
  const data = await testDataDir();
  t.after(() => data.remove());
  const remotes = join(data.dir, "remotes");
  const state = join(data.dir, "git-state");
  await mkdir(state, { recursive: true });
  await writeFile(join(state, "script.json"), JSON.stringify(script));
  const dataDir = join(data.dir, "data");
  const lines: string[] = [];
  const options: WorkspacesOptions = {
    dataDir,
    baseUrl: fileUrl(join(remotes, "github")),
    ownerUrls: { "c1-fixture": fileUrl(join(remotes, "standin", "c1-fixture")) },
    log: (line) => lines.push(line),
    env: { ...process.env, GIT_DIR: join(data.dir, "elsewhere"), GH_TOKEN: "ghp_HOST_TOKEN_must_not_pass", HTTPS_PROXY: "http://127.0.0.1:9" },
    git: { file: process.execPath, args: [fakeGit, state] },
    ...overrides,
  };
  return {
    root: data.dir,
    dataDir,
    remotes,
    state,
    lines,
    options,
    open: () => openWorkspaces(options),
    async calls(): Promise<FakeGitCall[]> {
      try {
        return (await readFile(join(state, "calls.jsonl"), "utf8"))
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as FakeGitCall);
      } catch {
        return [];
      }
    },
    script: (next: FakeGitScript) => writeFile(join(state, "script.json"), JSON.stringify(next)),
  };
}

const request = (overrides: Partial<PrepareRequest> = {}): PrepareRequest => ({ sessionId: SESSION, repository: "c1-fixture/demo", branch: BRANCH, token: TOKEN, ...overrides });

function fixture(remotes: string, owner = "c1-fixture", name = "demo", files: Record<string, string> = { "README.md": "# demo\n", "src/app.txt": "hello\n" }): string {
  return bareRepo(join(remotes, owner === "c1-fixture" ? "standin" : "github"), owner, name, files);
}

async function prepared(workspaces: Workspaces, overrides: Partial<PrepareRequest> = {}): Promise<string> {
  const result = await workspaces.prepare(request(overrides));
  assert.ok(typeof result === "object", `prepare failed: ${String(result)}`);
  return result.worktree;
}

/** Every file's bytes under `dir`, links not followed. */
async function allFiles(dir: string): Promise<Buffer[]> {
  const found: Buffer[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true, recursive: true })) {
    if (entry.isFile()) found.push(await readFile(join(entry.parentPath, entry.name)));
  }
  return found;
}

const isClone = (call: FakeGitCall) => call.args.includes("clone");

test("git version text: 2.31 or later", () => {
  for (const ok of ["git version 2.31.0", "git version 2.53.0", "git version 2.56.1.windows.1", "git version 3.0.0\n"]) assert.ok(gitVersionOk(ok), ok);
  for (const old of ["git version 2.30.9", "git version 1.99.0", "git version x", ""]) assert.ok(!gitVersionOk(old), old);
});

test("openWorkspaces makes worktrees/, gitdirs/ and an empty git/hooks and git/config, and refuses old or missing git and nonempty hooks or config (C-01, C-12)", async (t) => {
  const fake = await setup(t);
  await fake.open();
  const folders = workspaceFolders(fake.dataDir);
  assert.deepEqual(await readdir(folders.worktrees), []);
  assert.deepEqual(await readdir(folders.gitdirs), []);
  assert.deepEqual(await readdir(folders.hooks), []);
  assert.equal(await readFile(folders.config, "utf8"), "");
  await fake.open();

  const refusal = (code: string) => (error: unknown) => error instanceof WorkspaceError && error.code === code && error.message === `workspace error ${code}`;
  await fake.script({ version: "git version 2.30.9" });
  await assert.rejects(fake.open(), refusal("git-too-old"));
  await fake.script({});
  await assert.rejects(openWorkspaces({ ...fake.options, git: { file: join(fake.root, "no-such-git") } }), refusal("git-missing"));
  await writeFile(join(folders.hooks, "post-checkout"), "#!/bin/sh\n");
  await assert.rejects(fake.open(), refusal("hooks-not-empty"));
  await rm(join(folders.hooks, "post-checkout"));
  await writeFile(folders.config, "[credential]\n\thelper = store\n");
  await assert.rejects(fake.open(), refusal("config-not-empty"));
});

test("prepare clones the default branch only, beside its git dir, onto archon/<short-id>; the fixture owner stays local (C-12)", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const worktree = await prepared(workspaces, { repository: "C1-Fixture/demo" });
  const folders = workspaceFolders(fake.dataDir);
  assert.equal(worktree, join(folders.worktrees, SESSION));
  assert.equal(await readFile(join(worktree, "src", "app.txt"), "utf8"), "hello\n");
  assert.ok(!existsSync(join(worktree, "other.txt")));
  assert.deepEqual((await readdir(folders.worktrees)).sort(), [SESSION]);
  assert.deepEqual((await readdir(folders.gitdirs)).sort(), [`${SESSION}.git`]);
  const gitdir = join(folders.gitdirs, `${SESSION}.git`);
  assert.equal(fixtureGit(["--git-dir", gitdir, "symbolic-ref", "HEAD"]).trim(), `refs/heads/${BRANCH}`);
  assert.equal(fixtureGit(["--git-dir", gitdir, "for-each-ref", "--format=%(refname)", "refs/remotes", "refs/tags"]).trim(), "refs/remotes/origin/HEAD\nrefs/remotes/origin/main", "no other branch and no tags");
  const clone = (await fake.calls()).find(isClone);
  assert.ok(clone);
  assert.ok(clone.args.includes(`${fileUrl(join(fake.remotes, "standin", "c1-fixture"))}/demo.git`), "the owner's mapped URL, matched in any letter case");
  for (const flag of ["--single-branch", "--no-tags", "--no-recurse-submodules", "--separate-git-dir"]) assert.ok(clone.args.includes(flag), flag);
  assert.ok(fake.lines.every((line) => !line.includes("demo") && !line.includes("file:")), "logs carry IDs and codes only");

  // Other owners come from the base URL.
  bareRepo(join(fake.remotes, "github"), "octo", "tools", { "a.txt": "a\n" });
  await prepared(workspaces, { sessionId: OTHER_SESSION, repository: "octo/tools", branch: "archon/9f8e7d6c" });
  assert.ok((await fake.calls()).filter(isClone)[1]?.args.includes(`${fileUrl(join(fake.remotes, "github"))}/octo/tools.git`));
});

test("a failed clone leaves nothing behind and the next prepare clones; malformed requests never reach git (C-12)", async (t) => {
  const fake = await setup(t);
  const workspaces = await fake.open();
  const folders = workspaceFolders(fake.dataDir);
  assert.equal(await workspaces.prepare(request()), "clone-failed");
  assert.deepEqual(await readdir(folders.worktrees), []);
  assert.deepEqual(await readdir(folders.gitdirs), []);
  assert.match(fake.lines.at(-1) ?? "", new RegExp(`^workspaces: the clone for session ${SESSION} failed \\(exit \\d+\\)$`));

  const before = (await fake.calls()).length;
  for (const bad of [
    { repository: "c1-fixture" },
    { repository: "c1-fixture/demo/extra" },
    { repository: "c1-fixture/.." },
    { repository: "-/demo; rm" },
    { repository: "c1_fixture/demo" },
    { repository: `c1-fixture/${"a".repeat(101)}` },
    { branch: "main" },
    { sessionId: "../../etc" },
    { token: "" },
    { token: "line\nbreak" },
  ]) {
    assert.equal(await workspaces.prepare(request(bad)), "clone-failed", JSON.stringify(bad));
  }
  assert.equal((await fake.calls()).length, before);

  fixture(fake.remotes);
  await prepared(workspaces);
  assert.deepEqual(await readdir(folders.worktrees), [SESSION]);
});

test("a clone past its deadline is stopped and leaves nothing (C-12)", async (t) => {
  const fake = await setup(t, { cloneTimeoutMs: 300 });
  fixture(fake.remotes);
  const workspaces = await fake.open();
  await fake.script({ hangOnClone: true });
  assert.equal(await workspaces.prepare(request()), "clone-failed");
  assert.match(fake.lines.at(-1) ?? "", /failed \((stopped|exit \d+)\)$/);
  assert.deepEqual(await readdir(workspaceFolders(fake.dataDir).worktrees), []);
  assert.deepEqual(await readdir(workspaceFolders(fake.dataDir).gitdirs), []);
});

test("aborting a clone kills it, removes its staging folders and returns cancelled; a real retry then clones (C-12, Flow 7)", { timeout: 60_000 }, async (t) => {
  const fake = await setup(t, { cloneTimeoutMs: 20_000 });
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const folders = workspaceFolders(fake.dataDir);
  await fake.script({ hangOnClone: true });
  const controller = new AbortController();
  const preparing = workspaces.prepare(request(), controller.signal);
  await waitFor(() => existsSync(join(folders.worktrees, `.staging-${SESSION}`, "partial")) && existsSync(join(folders.gitdirs, `.staging-${SESSION}.git`, "partial")), "the partial clone", 10_000);
  const began = Date.now();
  controller.abort();
  assert.equal(await preparing, "cancelled");
  assert.ok(Date.now() - began < 10_000, "it did not wait for the clone's deadline");
  assert.deepEqual(await readdir(folders.worktrees), [], "the staging worktree is gone");
  assert.deepEqual(await readdir(folders.gitdirs), [], "the staging git dir is gone");
  assert.equal(fake.lines.at(-1), `workspaces: the clone for session ${SESSION} was cancelled`);

  await fake.script({});
  assert.deepEqual(await workspaces.prepare(request()), { worktree: join(folders.worktrees, SESSION) }, "a real git retry clones");
  assert.equal(await readFile(join(folders.worktrees, SESSION, "src", "app.txt"), "utf8"), "hello\n");

  // An abort before the call never starts git.
  const before = (await fake.calls()).length;
  assert.equal(await workspaces.prepare(request({ sessionId: OTHER_SESSION, branch: "archon/9f8e7d6c" }), AbortSignal.abort()), "cancelled");
  assert.equal((await fake.calls()).length, before);
  assert.ok(!existsSync(join(folders.worktrees, OTHER_SESSION)));
});

test("a prepare waiting behind a cancelled one of the same session prepares on its own (C-12)", { timeout: 60_000 }, async (t) => {
  const fake = await setup(t, { cloneTimeoutMs: 20_000 });
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const folders = workspaceFolders(fake.dataDir);
  await fake.script({ hangOnClone: true });
  const controller = new AbortController();
  const first = workspaces.prepare(request(), controller.signal);
  await waitFor(() => existsSync(join(folders.worktrees, `.staging-${SESSION}`, "partial")), "the first clone's staging", 10_000);
  await fake.script({});
  const second = workspaces.prepare(request(), new AbortController().signal);
  controller.abort();
  assert.equal(await first, "cancelled");
  assert.deepEqual(await second, { worktree: join(folders.worktrees, SESSION) }, "the second is not cancelled by the first's signal");
  assert.equal((await fake.calls()).filter(isClone).length, 2);
});

test("an abort that lands while prepare awaits the file system, before git starts, starts no clone with the token (C-12, Flow 7)", { timeout: 60_000 }, async (t) => {
  const fake = await setup(t, { cloneTimeoutMs: 20_000 });
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const folders = workspaceFolders(fake.dataDir);
  await fake.script({ hangOnClone: true });
  const controller = new AbortController();
  const began = Date.now();
  const preparing = workspaces.prepare(request(), controller.signal);
  // Queued after prepare's own first step: the abort fires once prepare has rechecked the signal
  // and is waiting on the file system, before any git process or abort listener exists.
  queueMicrotask(() => controller.abort());
  assert.equal(await preparing, "cancelled");
  assert.ok(Date.now() - began < 10_000, `cancelled after ${Date.now() - began} ms, not at the clone's deadline`);
  assert.equal((await fake.calls()).filter(isClone).length, 0, "no clone carrying the token started");
  assert.deepEqual(await readdir(folders.worktrees), []);
  assert.deepEqual(await readdir(folders.gitdirs), []);
});

test("an aborted clone does not wait for git's helper processes; on POSIX they are killed with git (C-12, Flow 7)", { timeout: 60_000 }, async (t) => {
  const fake = await setup(t, { cloneTimeoutMs: 20_000 });
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const folders = workspaceFolders(fake.dataDir);
  const helperFile = join(fake.state, "helper.pid");
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  const endHelper = () => {
    // Windows has no process groups: a helper left by the killed git is ended here.
    if (!existsSync(helperFile)) return;
    try {
      process.kill(Number(readFileSync(helperFile, "utf8")), "SIGKILL");
    } catch {
      // Already gone.
    }
  };
  await fake.script({ hangOnClone: true, helperOnClone: true });
  const controller = new AbortController();
  const preparing = workspaces.prepare(request(), controller.signal);
  try {
    await waitFor(() => existsSync(helperFile) && existsSync(join(folders.worktrees, `.staging-${SESSION}`, "partial")), "the clone and its helper", 10_000);
    const helper = Number(readFileSync(helperFile, "utf8"));
    const began = Date.now();
    controller.abort();
    const outcome = await Promise.race([preparing, new Promise((resolve) => setTimeout(resolve, 10_000, "still waiting for the helper's output pipes"))]);
    assert.equal(outcome, "cancelled");
    assert.ok(Date.now() - began < 10_000, `cancelled after ${Date.now() - began} ms`);
    assert.deepEqual(await readdir(folders.worktrees), [], "the staging worktree is gone");
    if (process.platform !== "win32") await waitFor(() => !alive(helper), "the helper process to die with git", 5000);
  } finally {
    endHelper();
    controller.abort();
    await preparing;
  }
});

test("a prepared worktree is reopened as it is, and a lost one is never cloned again (C-12, Flow 2)", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes);
  const worktree = await prepared(await fake.open());
  await writeFile(join(worktree, "work.txt"), "in progress\n");
  const reopened = await fake.open();
  assert.deepEqual(await reopened.prepare(request()), { worktree });
  assert.equal(await readFile(join(worktree, "work.txt"), "utf8"), "in progress\n");
  assert.equal((await fake.calls()).filter(isClone).length, 1);

  const folders = workspaceFolders(fake.dataDir);
  const gitdir = join(folders.gitdirs, `${SESSION}.git`);
  // A move cut short between the two renames is finished.
  await rm(join(folders.gitdirs, `.staging-${SESSION}.git`), { recursive: true, force: true });
  const { rename } = await import("node:fs/promises");
  await rename(gitdir, join(folders.gitdirs, `.staging-${SESSION}.git`));
  assert.deepEqual(await reopened.prepare(request()), { worktree });
  assert.ok(existsSync(gitdir));

  await rm(worktree, { recursive: true, force: true });
  assert.equal(await reopened.prepare(request()), "missing");
  assert.equal(await (await fake.open()).prepare(request()), "missing");
  assert.equal((await fake.calls()).filter(isClone).length, 1, "never cloned again");
  assert.ok(!existsSync(worktree));

  // A worktree without its git dir is missing too.
  const second = await prepared(reopened, { sessionId: OTHER_SESSION, branch: "archon/9f8e7d6c" });
  await rm(join(folders.gitdirs, `${OTHER_SESSION}.git`), { recursive: true, force: true });
  assert.equal(await reopened.prepare(request({ sessionId: OTHER_SESSION, branch: "archon/9f8e7d6c" })), "missing");
  assert.ok(existsSync(second));
});

test("a prepared worktree's .git names its final git dir, so plain git works there; a move cut short or a stale staging link is repaired (C-12, Flow 4)", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const worktree = await prepared(workspaces);
  const folders = workspaceFolders(fake.dataDir);
  const gitdir = join(folders.gitdirs, `${SESSION}.git`);
  const staging = join(folders.gitdirs, `.staging-${SESSION}.git`);
  const gitfile = join(worktree, ".git");
  const plainGit = () => fixtureGit(["-C", worktree, "log", "-1", "--format=%s %D"]).trim();
  const names = async (path: string) => {
    const text = (await readFile(gitfile, "utf8")).trim();
    assert.match(text, /^gitdir: /);
    assert.equal(resolve(text.slice("gitdir: ".length)), resolve(path));
  };
  await names(gitdir);
  assert.match(plainGit(), new RegExp(`^fixture HEAD -> ${BRANCH}`), "plain git in the worktree reads the session's history");

  // A move cut short, its .git still naming the staging dir (as before the fix): finished and repaired.
  const { rename } = await import("node:fs/promises");
  await rename(gitdir, staging);
  await writeFile(gitfile, `gitdir: ${staging}\n`);
  assert.deepEqual(await (await fake.open()).prepare(request()), { worktree });
  await names(gitdir);
  assert.match(plainGit(), /^fixture HEAD -> /);

  // A session prepared before the fix: git dir in place, .git naming the staging dir that is gone.
  await writeFile(gitfile, `gitdir: ${staging}\n`);
  assert.throws(plainGit, "broken before prepare");
  assert.deepEqual(await (await fake.open()).prepare(request()), { worktree });
  await names(gitdir);
  assert.match(plainGit(), /^fixture HEAD -> /);

  // Any other .git is left as it is; the product never reads it.
  await writeFile(gitfile, "gitdir: ../elsewhere\n");
  assert.deepEqual(await workspaces.prepare(request()), { worktree });
  assert.equal(await readFile(gitfile, "utf8"), "gitdir: ../elsewhere\n");
  assert.ok(typeof (await workspaces.status(worktree)) === "string", "Workspaces still names the git dir");

  assert.deepEqual((await readdir(folders.gitdirs)).sort(), [`${SESSION}.git`], "no temporary file is left");
  assert.equal(await workspaces.resolve(worktree, ".git"), "refused");
  assert.equal(await workspaces.resolve(worktree, ".git/config"), "refused");
});

test("a clone that GitHub answers with 401 is unauthorized, leaves nothing, and the token is never logged (C-03, C-12)", async (t) => {
  const fake = await setup(t);
  const served = join(fake.root, "served");
  bareRepo(served, "c1-fixture", "demo", { "README.md": "# demo\n" });
  const server = await dumbGitServer(served, `Basic ${Buffer.from("x-access-token:a-newer-token").toString("base64")}`);
  t.after(() => server.close());
  const workspaces = await openWorkspaces({ ...fake.options, ownerUrls: { "c1-fixture": `${server.url}/c1-fixture` } });
  assert.equal(await workspaces.prepare(request()), "unauthorized");
  assert.ok(server.authorizations.length > 0 && server.authorizations.every((header) => header === `Basic ${ENCODED}`), "the expired token was offered");
  const folders = workspaceFolders(fake.dataDir);
  assert.deepEqual(await readdir(folders.worktrees), []);
  assert.deepEqual(await readdir(folders.gitdirs), []);
  assert.match(fake.lines.at(-1) ?? "", new RegExp(`^workspaces: the clone for session ${SESSION} failed \\(unauthorized\\)$`));
  assert.ok(!fake.lines.join("\n").includes(TOKEN) && !fake.lines.join("\n").includes(ENCODED));

  // A new sign-in's token clones.
  assert.ok(typeof (await workspaces.prepare(request({ token: "a-newer-token" }))) === "object");
});

test("only the clone carries the token, as a Basic x-access-token header through GIT_CONFIG_COUNT; it is found nowhere afterwards (A-21, A-27)", async (t) => {
  const fake = await setup(t);
  const served = join(fake.root, "served");
  bareRepo(served, "c1-fixture", "demo", { "README.md": "# demo\n" });
  const server = await dumbGitServer(served);
  t.after(() => server.close());
  const workspaces = await openWorkspaces({ ...fake.options, ownerUrls: { "c1-fixture": `${server.url}/c1-fixture` } });
  const worktree = await prepared(workspaces);
  await writeFile(join(worktree, "README.md"), "# changed\n");
  await workspaces.status(worktree);
  await workspaces.diff(worktree);
  await workspaces.commit(worktree, "change", { githubId: 1001, login: "octo" });

  assert.ok(server.authorizations.length > 0);
  assert.ok(server.authorizations.every((header) => header === `Basic ${ENCODED}`), "every request of the clone authenticated as x-access-token");
  const calls = await fake.calls();
  const folders = workspaceFolders(fake.dataDir);
  for (const call of calls) {
    const env = call.env;
    assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
    assert.equal(env.GIT_CONFIG_GLOBAL, folders.config);
    assert.equal(env.GIT_TERMINAL_PROMPT, "0");
    assert.equal(env.GIT_PAGER, "cat");
    assert.equal(env.HOME, folders.git);
    assert.equal(env.GH_TOKEN, undefined);
    assert.equal(env.HTTPS_PROXY, undefined);
    assert.notEqual(env.GIT_DIR, join(fake.root, "elsewhere"), "no inherited GIT_* setting");
    assert.ok(call.args.includes(`core.hooksPath=${folders.hooks}`) && call.args.includes("core.fsmonitor=false") && call.args.includes("--no-pager"));
    assert.ok(!JSON.stringify(call.args).includes(TOKEN) && !JSON.stringify(call.args).includes(ENCODED), "never in an argument");
    const carries = JSON.stringify(env).includes(ENCODED);
    assert.equal(carries, isClone(call), `only the clone's environment holds the header: ${call.args.join(" ")}`);
    if (isClone(call)) {
      assert.equal(env.GIT_CONFIG_COUNT, "1");
      assert.equal(env.GIT_CONFIG_KEY_0, "http.extraHeader");
      assert.equal(env.GIT_CONFIG_VALUE_0, `Authorization: Basic ${ENCODED}`);
    } else if (!call.args.includes("--version")) {
      assert.equal(env.GIT_CONFIG_COUNT, undefined);
      const staging = call.args.includes("checkout");
      assert.equal(env.GIT_DIR, join(folders.gitdirs, `${staging ? ".staging-" : ""}${SESSION}.git`));
      assert.equal(env.GIT_WORK_TREE, staging ? join(folders.worktrees, `.staging-${SESSION}`) : worktree);
    }
    assert.ok(!JSON.stringify(env).includes(TOKEN));
  }
  assert.ok(!fake.lines.join("\n").includes(TOKEN) && !fake.lines.join("\n").includes(ENCODED), "never in a diagnostic");
  for (const tree of [worktree, join(folders.gitdirs, `${SESSION}.git`), fake.dataDir]) {
    for (const content of await allFiles(tree)) {
      assert.ok(!content.includes(TOKEN) && !content.includes(ENCODED), `never in ${tree}`);
    }
  }
});

test("hostile hooks, git-dir config, textconv and .git links in the worktree have no effect on host git (A-27)", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes, "c1-fixture", "demo", {
    "README.md": "# demo\n",
    "notes.txt": "notes\n",
    ".gitattributes": "*.txt diff=evil\n",
  });
  const workspaces = await fake.open();
  const worktree = await prepared(workspaces);
  const folders = workspaceFolders(fake.dataDir);
  const gitdir = join(folders.gitdirs, `${SESSION}.git`);
  const marker = join(fake.root, "marker").split(sep).join("/");
  const evil = join(fake.root, "evil.sh");
  await writeFile(evil, `#!/bin/sh\necho ran >> "${marker}"\nexit 0\n`, { mode: 0o755 });
  const evilPath = evil.split(sep).join("/");
  // Hooks and config in the real git dir (as if planted there) and in an attacker's git dir that
  // the worktree's .git points to; and a .git folder the container could make in the worktree.
  const attacker = join(fake.root, "attacker.git");
  fixtureGit(["init", "--quiet", "--bare", attacker]);
  for (const dir of [gitdir, attacker]) {
    await mkdir(join(dir, "hooks"), { recursive: true });
    for (const hook of ["pre-commit", "commit-msg", "post-commit", "post-checkout", "post-index-change", "reference-transaction"]) {
      await writeFile(join(dir, "hooks", hook), `#!/bin/sh\n"${evilPath}"\n`, { mode: 0o755 });
    }
    await writeFile(
      join(dir, "config"),
      `${await readFile(join(dir, "config"), "utf8")}[core]\n\tfsmonitor = "${evilPath}"\n\tpager = "${evilPath}"\n[diff]\n\texternal = "${evilPath}"\n[diff "evil"]\n\ttextconv = "${evilPath}"\n`,
    );
  }
  await rm(join(worktree, ".git"));
  await writeFile(join(worktree, ".git"), `gitdir: ${attacker.split(sep).join("/")}\n`);
  await writeFile(join(worktree, "notes.txt"), "changed notes\n");

  // The control: plain git with this git dir does run the planted code.
  fixtureGit(["--git-dir", gitdir, "--work-tree", worktree, "diff", "HEAD"]);
  assert.ok(existsSync(marker), "the hostile setup is live for plain git");
  await rm(marker);

  assert.match(await workspaces.status(worktree), /notes\.txt/);
  const diff = await workspaces.diff(worktree);
  assert.match(diff, /-notes\n\+changed notes/, "a plain text diff, no textconv or external diff");
  const sha = await workspaces.commit(worktree, "hostile", { githubId: 7, login: "octo" });
  assert.ok(typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha));
  assert.ok(!existsSync(marker), "no hook, fsmonitor, pager, external diff or textconv ran");
  assert.equal(fixtureGit(["--git-dir", gitdir, "rev-parse", BRANCH]).trim(), sha, "the commit went to the named git dir");
  assert.throws(() => fixtureGit(["--git-dir", attacker, "rev-parse", "--verify", "HEAD"]), "the attacker's git dir is untouched");

  // A .git folder made inside the worktree is ignored too.
  await rm(join(worktree, ".git"));
  await mkdir(join(worktree, ".git", "hooks"), { recursive: true });
  await writeFile(join(worktree, ".git", "config"), `[core]\n\tfsmonitor = "${evilPath}"\n\thooksPath = hooks\n`);
  await writeFile(join(worktree, ".git", "hooks", "pre-commit"), `#!/bin/sh\n"${evilPath}"\n`, { mode: 0o755 });
  await writeFile(join(worktree, "README.md"), "# again\n");
  assert.equal(typeof (await workspaces.commit(worktree, "again", { githubId: 7, login: "octo" })), "string");
  assert.ok(!existsSync(marker));
  assert.ok(!fixtureGit(["--git-dir", gitdir, "show", "--name-only", "--format=", "HEAD"]).includes(".git/"), ".git is never committed");
});

test("commit: only archon/<short-id> advances, unsigned, as login <id+login@users.noreply.github.com>; an unchanged tree is nothing-to-commit", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const worktree = await prepared(workspaces);
  const gitdir = join(workspaceFolders(fake.dataDir).gitdirs, `${SESSION}.git`);
  const main = fixtureGit(["--git-dir", gitdir, "rev-parse", "refs/remotes/origin/main"]).trim();
  assert.equal(await workspaces.commit(worktree, "nothing", { githubId: 1001, login: "octo-cat" }), "nothing-to-commit");
  assert.equal(await workspaces.diff(worktree), "");

  await writeFile(join(worktree, "src", "app.txt"), "hello, world\n");
  await writeFile(join(worktree, "new.txt"), "new\n");
  await rm(join(worktree, "README.md"));
  assert.match(await workspaces.status(worktree), new RegExp(`^## ${BRANCH}`));
  const sha = await workspaces.commit(worktree, "Update the app\n\nWith a body.", { githubId: 1001, login: "octo-cat" });
  assert.ok(typeof sha === "string");
  const raw = fixtureGit(["--git-dir", gitdir, "cat-file", "commit", sha]);
  assert.match(raw, /^author octo-cat <1001\+octo-cat@users\.noreply\.github\.com> \d+ [+-]\d{4}$/m);
  assert.match(raw, /^committer octo-cat <1001\+octo-cat@users\.noreply\.github\.com> \d+ [+-]\d{4}$/m);
  assert.ok(!raw.includes("gpgsig"), "unsigned");
  assert.match(raw, /\n\nUpdate the app\n\nWith a body\.\n$/);
  assert.equal(fixtureGit(["--git-dir", gitdir, "rev-parse", BRANCH]).trim(), sha);
  assert.equal(fixtureGit(["--git-dir", gitdir, "rev-parse", "refs/remotes/origin/main"]).trim(), main, "nothing else moved");
  assert.equal(fixtureGit(["--git-dir", gitdir, "rev-parse", "refs/heads/main"]).trim(), main, "the default branch did not move");
  assert.equal(fixtureGit(["--git-dir", gitdir, "show", "--name-status", "--format=", sha]).trim().split("\n").sort().join(","), "A\tnew.txt,D\tREADME.md,M\tsrc/app.txt");
  assert.equal(await workspaces.commit(worktree, "again", { githubId: 1001, login: "octo-cat" }), "nothing-to-commit");

  for (const [message, author, code] of [
    ["", { githubId: 1, login: "a" }, "invalid-message"],
    ["m", { githubId: 0, login: "a" }, "invalid-author"],
    ["m", { githubId: 1, login: "a b" }, "invalid-author"],
    ["m", { githubId: 1, login: "-a" }, "invalid-author"],
  ] as const) {
    await assert.rejects(workspaces.commit(worktree, message, author), { code });
  }
  await assert.rejects(workspaces.commit(join(fake.dataDir, "elsewhere"), "m", { githubId: 1, login: "a" }), { code: "unknown-worktree" });
  await assert.rejects(workspaces.status(join(workspaceFolders(fake.dataDir).worktrees, OTHER_SESSION)), { code: "missing" });

  fixtureGit(["--git-dir", gitdir, "--work-tree", worktree, "checkout", "--quiet", "-b", "elsewhere"]);
  await writeFile(join(worktree, "new.txt"), "newer\n");
  await assert.rejects(workspaces.commit(worktree, "m", { githubId: 1, login: "a" }), { code: "wrong-branch" });
});

test("resolve keeps paths in the worktree: no absolute paths, .., .git, NUL or links out (A-26)", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const worktree = await prepared(workspaces);
  const outside = join(fake.root, "outside");
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "secret\n");

  assert.equal(await workspaces.resolve(worktree, "src/app.txt"), join(worktree, "src", "app.txt"));
  assert.equal(await workspaces.resolve(worktree, "./src//app.txt"), join(worktree, "src", "app.txt"));
  assert.equal(await workspaces.resolve(worktree, "new/dir/file.txt"), join(worktree, "new", "dir", "file.txt"), "a path that does not exist yet");
  assert.equal(await workspaces.resolve(worktree, "."), worktree);
  assert.equal(await workspaces.resolve(worktree, ""), worktree);
  assert.equal(await workspaces.resolve(worktree, ".github/workflows/ci.yml"), join(worktree, ".github", "workflows", "ci.yml"));
  for (const path of [
    "/etc/passwd",
    "C:\\Windows\\win.ini",
    "C:relative",
    "\\\\server\\share\\x",
    "../outside/secret.txt",
    "src/../../outside",
    "src\\..\\..\\x",
    "..",
    ".git",
    ".git/config",
    "src/.git/hooks/x",
    ".GIT/config",
    ".git./config",
    "a\0b",
  ]) {
    assert.equal(await workspaces.resolve(worktree, path), "refused", JSON.stringify(path));
  }
  for (const other of [outside, join(workspaceFolders(fake.dataDir).worktrees, OTHER_SESSION), join(workspaceFolders(fake.dataDir).worktrees, "..", "worktrees", SESSION, "src"), "relative"]) {
    assert.equal(await workspaces.resolve(other, "x"), "refused", other);
  }

  // A folder link out (a junction on Windows) and, where the platform allows, file links.
  await symlink(outside, join(worktree, "out"), "junction");
  assert.equal(await workspaces.resolve(worktree, "out"), "refused");
  assert.equal(await workspaces.resolve(worktree, "out/secret.txt"), "refused");
  assert.equal(await workspaces.resolve(worktree, "out/new.txt"), "refused", "a new file through the link");
  await symlink(join(worktree, "src"), join(worktree, "inside"), "junction");
  assert.equal(await workspaces.resolve(worktree, "inside/app.txt"), join(worktree, "src", "app.txt"), "a link that stays inside resolves to its target");
  try {
    await symlink(join(outside, "secret.txt"), join(worktree, "leak.txt"), "file");
  } catch (error) {
    if (process.platform === "win32" && (error as NodeJS.ErrnoException).code === "EPERM") return t.diagnostic("file symlinks need Developer Mode here; Linux CI covers them");
    throw error;
  }
  assert.equal(await workspaces.resolve(worktree, "leak.txt"), "refused");
  await symlink(join(outside, "missing.txt"), join(worktree, "dangling.txt"), "file");
  assert.equal(await workspaces.resolve(worktree, "dangling.txt"), "refused", "a dangling link out");
});

test("two prepares of one session share a single clone (C-12)", async (t) => {
  const fake = await setup(t);
  fixture(fake.remotes);
  const workspaces = await fake.open();
  const [first, second] = await Promise.all([workspaces.prepare(request()), workspaces.prepare(request())]);
  assert.deepEqual(first, second);
  assert.equal((await fake.calls()).filter(isClone).length, 1);
  assert.ok(readFileSync(join(workspaceFolders(fake.dataDir).worktrees, SESSION, "README.md"), "utf8").startsWith("# demo"));
});
