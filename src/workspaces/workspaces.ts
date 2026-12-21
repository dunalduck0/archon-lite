// C-12 Workspaces: each repository session's working copy at <dataDir>/worktrees/<sessionId>, its
// git dir outside it at <dataDir>/gitdirs/<sessionId>.git, and path confinement (A-26). The only
// code that starts git (A-27): from an argument list, with hooks off, host config ignored, no
// pager, external diff, textconv or fsmonitor, and the git dir always named, never found through
// the worktree's `.git`. Only the clone sees the author's token, through its environment.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from "node:fs/promises";
import { isAbsolute, join, posix, resolve as resolvePath, sep, win32 } from "node:path";

/** The oldest git with GIT_CONFIG_COUNT and the settings this relies on. */
export const MIN_GIT_VERSION: readonly [number, number] = [2, 31];
/** A clone that takes longer is stopped and fails (C-12). */
export const CLONE_TIMEOUT_MS = 5 * 60_000;
/** Any other git call. */
const GIT_TIMEOUT_MS = 60_000;
/** The most stdout kept from status or diff; more fails with `too-large`. */
const OUTPUT_LIMIT = 4 * 1024 * 1024;
/** The most of git's messages kept for classifying a failed clone. */
const STDERR_LIMIT = 8 * 1024;
/** git's words when the server answered 401 and it could not prompt (GIT_TERMINAL_PROMPT=0, no helper). */
const UNAUTHORIZED = /could not read (?:Username|Password)|Authentication failed|returned error: 401|HTTP 401/i;

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OWNER = /^[A-Za-z0-9-]{1,39}$/;
const NAME = /^[A-Za-z0-9._-]{1,100}$/;
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** A Workspaces failure that carries only a code (A-05). */
export class WorkspaceError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`workspace error ${code}`);
    this.name = "WorkspaceError";
    this.code = code;
  }
}

export interface PrepareRequest {
  sessionId: string;
  /** `owner/name`, as Sessions validated it. */
  repository: string;
  /** Always `archon/<first 8 characters of the session ID>`. */
  branch: string;
  /** The session author's GitHub token: only the clone's environment ever holds it. */
  token: string;
}

export type PrepareResult = { worktree: string } | "clone-failed" | "missing" | "unauthorized";

export interface CommitAuthor {
  githubId: number;
  login: string;
}

export interface Workspaces {
  /** Clones on the first call; later checks the worktree, never cloning again once it was made. */
  prepare(request: PrepareRequest): Promise<PrepareResult>;
  /** As above; aborting `signal` kills the clone and removes its staging folders: "cancelled". */
  prepare(request: PrepareRequest, signal: AbortSignal | undefined): Promise<PrepareResult | "cancelled">;
  /** The absolute location of `path` inside the worktree, or "refused" (A-26). */
  resolve(worktree: string, path: string): Promise<string | "refused">;
  /** `git status --short --branch`. Rejects with a WorkspaceError. */
  status(worktree: string): Promise<string>;
  /** Every change against HEAD, staged or not (`git diff HEAD`). Rejects with a WorkspaceError. */
  diff(worktree: string): Promise<string>;
  /** Commits every change on `archon/<short-id>` as the author; the new commit's ID, or "nothing-to-commit". */
  commit(worktree: string, message: string, author: CommitAuthor): Promise<string | "nothing-to-commit">;
}

export interface WorkspacesOptions {
  dataDir: string;
  /** Clone URLs are `<baseUrl>/<owner>/<name>.git`. */
  baseUrl: string;
  /** Owners (any letter case) cloned from `<url>/<name>.git` instead. */
  ownerUrls?: Readonly<Record<string, string>>;
  /** Receives lines with IDs and codes only. */
  log?: (line: string) => void;
  /** The environment PATH (and on Windows its system folders) come from. Default process.env. */
  env?: Record<string, string | undefined>;
  /** The git client as a file and leading arguments. Default `git` on PATH (tests use a recording one). */
  git?: { file: string; args?: readonly string[] };
  /** Default CLONE_TIMEOUT_MS. */
  cloneTimeoutMs?: number;
}

/** The data folder's Workspaces layout. */
export function workspaceFolders(dataDir: string) {
  const git = join(dataDir, "git");
  return { worktrees: join(dataDir, "worktrees"), gitdirs: join(dataDir, "gitdirs"), git, hooks: join(git, "hooks"), config: join(git, "config") };
}

/** `git version 2.53.0` (or `2.56.1.windows.1`) at least `MIN_GIT_VERSION`. */
export function gitVersionOk(text: string): boolean {
  const match = /^git version (\d+)\.(\d+)/.exec(text.trim());
  if (!match) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > MIN_GIT_VERSION[0] || (major === MIN_GIT_VERSION[0] && minor >= MIN_GIT_VERSION[1]);
}

/** A Node error code such as ENOENT, or "error". */
function codeOf(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? String(error.code) : "error";
  return /^[A-Z0-9_]{1,32}$/.test(code) ? code : "error";
}

async function present(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return false;
    throw error;
  }
}

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Every file under `dir` (links are not followed). */
async function filesUnder(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(full)));
    else if (entry.isFile()) found.push(full);
  }
  return found;
}

const isWindows = process.platform === "win32";

/** One path segment that names git's own folder, however Windows would spell it. */
const GIT_SEGMENT = /^\.git[. ]*$/i;

/**
 * Opens Workspaces: creates `worktrees/`, `gitdirs/` and `git/` (an empty `hooks/` and an empty
 * `config`), and rejects with a WorkspaceError when they cannot be made (`folders`), `hooks/` or
 * `config` is not empty (`hooks-not-empty`, `config-not-empty`), git is missing (`git-missing`)
 * or older than 2.31 (`git-too-old`).
 */
export async function openWorkspaces(options: WorkspacesOptions): Promise<Workspaces> {
  const folders = workspaceFolders(resolvePath(options.dataDir));
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`));
  const cloneTimeoutMs = options.cloneTimeoutMs ?? CLONE_TIMEOUT_MS;
  const ownerUrls = new Map(Object.entries(options.ownerUrls ?? {}).map(([owner, url]) => [owner.toLowerCase(), url.replace(/\/+$/, "")]));
  const baseUrl = options.baseUrl.replace(/\/+$/, "");
  const gitFile = options.git?.file ?? "git";
  const gitArgs = options.git?.args ?? [];

  // Only what git needs to run: no inherited GIT_*, proxy, askpass or credential settings.
  const source = options.env ?? process.env;
  const baseEnv: Record<string, string> = {};
  const keep = isWindows ? ["PATH", "SYSTEMROOT", "WINDIR", "TEMP", "TMP", "COMSPEC"] : ["PATH"];
  for (const name of keep) {
    const value = Object.entries(source).find(([key]) => key.toUpperCase() === name)?.[1];
    if (value !== undefined) baseEnv[name] = value;
  }
  Object.assign(baseEnv, {
    HOME: folders.git,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: folders.config,
    GIT_TERMINAL_PROMPT: "0",
    GIT_PAGER: "cat",
    PAGER: "cat",
    GIT_OPTIONAL_LOCKS: "0",
  });
  /** Settings on every call; command-line settings win over the git dir's own config. */
  const hardening = [
    "--no-pager",
    "-c",
    `core.hooksPath=${folders.hooks}`,
    "-c",
    "core.fsmonitor=false",
    "-c",
    "credential.helper=",
    "-c",
    "submodule.recurse=false",
    "-c",
    "commit.gpgSign=false",
  ];

  interface GitResult {
    code: number | null;
    stdout: string;
    tooLarge: boolean;
    /** The start of git's messages (STDERR_LIMIT bytes): classified, never logged or returned, since they may name the URL. */
    stderr: string;
  }

  function git(args: readonly string[], extraEnv: Record<string, string>, timeoutMs = GIT_TIMEOUT_MS, signal?: AbortSignal): Promise<GitResult> {
    return new Promise((done) => {
      // Aborted before it starts (an abort fires no listener added later): git never runs.
      if (signal?.aborted) return done({ code: null, stdout: "", tooLarge: false, stderr: "" });
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(gitFile, [...gitArgs, ...hardening, ...args], {
          cwd: folders.git,
          env: { ...baseEnv, ...extraEnv },
          stdio: ["ignore", "pipe", "pipe"],
          shell: false,
          windowsHide: true,
          // On POSIX git leads its own process group, so its helpers (git-remote-https holds the token) die with it.
          detached: !isWindows,
        });
      } catch {
        return done({ code: null, stdout: "", tooLarge: false, stderr: "" });
      }
      let killed = false;
      const kill = () => {
        killed = true;
        if (!isWindows && child.pid !== undefined) {
          try {
            process.kill(-child.pid, "SIGKILL");
            return;
          } catch {
            // The group is gone already; kill git itself below.
          }
        }
        child.kill("SIGKILL");
      };
      const chunks: Buffer[] = [];
      let size = 0;
      let tooLarge = false;
      child.stdout?.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > OUTPUT_LIMIT) {
          tooLarge = true;
          kill();
        } else chunks.push(chunk);
      });
      const errors: Buffer[] = [];
      let errorSize = 0;
      child.stderr?.on("data", (chunk: Buffer) => {
        if (errorSize < STDERR_LIMIT) errors.push(chunk.subarray(0, STDERR_LIMIT - errorSize));
        errorSize += chunk.length;
      });
      // The deadline and an abort both kill git.
      const timer = setTimeout(kill, timeoutMs);
      signal?.addEventListener("abort", kill, { once: true });
      let settled = false;
      const finish = (result: GitResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", kill);
        done(result);
      };
      child.once("error", () => finish({ code: null, stdout: "", tooLarge, stderr: "" }));
      // A killed git's output is not needed: it ends at its exit, not when a helper that shares its pipes lets go.
      child.once("exit", () => {
        if (killed) finish({ code: null, stdout: "", tooLarge, stderr: "" });
      });
      child.once("close", (code) => {
        finish({ code, stdout: Buffer.concat(chunks).toString("utf8"), tooLarge, stderr: Buffer.concat(errors).toString("utf8") });
      });
    });
  }

  try {
    await mkdir(folders.worktrees, { recursive: true });
    await mkdir(folders.gitdirs, { recursive: true, mode: 0o700 });
    await mkdir(folders.hooks, { recursive: true });
    await writeFile(folders.config, "", { flag: "a" });
  } catch {
    throw new WorkspaceError("folders");
  }
  // git runs in git/, a folder that is in no repository's worktree.
  const version = await git(["--version"], {});
  if (version.code !== 0) throw new WorkspaceError("git-missing");
  if (!gitVersionOk(version.stdout)) throw new WorkspaceError("git-too-old");
  if ((await readdir(folders.hooks)).length > 0) throw new WorkspaceError("hooks-not-empty");
  if ((await stat(folders.config)).size > 0) throw new WorkspaceError("config-not-empty");
  const worktreesReal = await realpath(folders.worktrees);

  const paths = (sessionId: string) => ({
    worktree: join(folders.worktrees, sessionId),
    gitdir: join(folders.gitdirs, `${sessionId}.git`),
    stagingWorktree: join(folders.worktrees, `.staging-${sessionId}`),
    stagingGitdir: join(folders.gitdirs, `.staging-${sessionId}.git`),
  });

  /** The session whose worktree this is, or undefined for any other path. */
  function sessionOf(worktree: unknown): string | undefined {
    if (typeof worktree !== "string" || !isAbsolute(worktree)) return undefined;
    const id = worktree.slice(folders.worktrees.length + 1);
    return SESSION_ID.test(id) && resolvePath(worktree) === join(folders.worktrees, id) ? id : undefined;
  }

  function cloneUrl(repository: string): string {
    const [owner = "", name = ""] = repository.split("/");
    return `${ownerUrls.get(owner.toLowerCase()) ?? `${baseUrl}/${owner}`}/${name}.git`;
  }

  function validRequest(request: PrepareRequest): boolean {
    const [owner = "", name, extra] = typeof request.repository === "string" ? request.repository.split("/") : [];
    return (
      typeof request.sessionId === "string" &&
      SESSION_ID.test(request.sessionId) &&
      OWNER.test(owner) &&
      name !== undefined &&
      extra === undefined &&
      NAME.test(name) &&
      name !== "." &&
      name !== ".." &&
      request.branch === `archon/${request.sessionId.slice(0, 8)}` &&
      typeof request.token === "string" &&
      /^[\x21-\x7e]{1,4096}$/.test(request.token)
    );
  }

  async function removeStaging(sessionId: string): Promise<void> {
    const { stagingWorktree, stagingGitdir } = paths(sessionId);
    await rm(stagingWorktree, { recursive: true, force: true });
    await rm(stagingGitdir, { recursive: true, force: true });
  }

  /** An aborted clone: nothing of it stays. */
  async function cancelClone(sessionId: string): Promise<"cancelled"> {
    await removeStaging(sessionId);
    log(`workspaces: the clone for session ${sessionId} was cancelled`);
    return "cancelled";
  }

  async function clone(request: PrepareRequest, signal: AbortSignal | undefined): Promise<PrepareResult | "cancelled"> {
    const { sessionId, token } = request;
    const { worktree, gitdir, stagingWorktree, stagingGitdir } = paths(sessionId);
    await removeStaging(sessionId);
    const header = `Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`;
    const cloned = await git(
      ["clone", "--quiet", "--single-branch", "--no-tags", "--no-recurse-submodules", "--separate-git-dir", stagingGitdir, "--", cloneUrl(request.repository), stagingWorktree],
      { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: ${header}` },
      cloneTimeoutMs,
      signal,
    );
    if (signal?.aborted) return cancelClone(sessionId);
    if (cloned.code !== 0) {
      await removeStaging(sessionId);
      // GitHub refused the token (expired or revoked): git asks for a username it may not prompt for.
      const unauthorized = cloned.code !== null && UNAUTHORIZED.test(cloned.stderr);
      log(`workspaces: the clone for session ${sessionId} failed (${cloned.code === null ? "stopped" : unauthorized ? "unauthorized" : `exit ${cloned.code}`})`);
      return unauthorized ? "unauthorized" : "clone-failed";
    }
    const branched = await git(["checkout", "--quiet", "-b", request.branch], { GIT_DIR: stagingGitdir, GIT_WORK_TREE: stagingWorktree }, GIT_TIMEOUT_MS, signal);
    if (signal?.aborted) return cancelClone(sessionId);
    const needles = [Buffer.from(token), Buffer.from(header.slice("Basic ".length))];
    let leaked = false;
    for (const file of await filesUnder(stagingGitdir)) {
      const content = await readFile(file);
      if (needles.some((needle) => content.includes(needle))) leaked = true;
    }
    if (branched.code !== 0 || leaked) {
      await removeStaging(sessionId);
      log(`workspaces: the clone for session ${sessionId} failed (${leaked ? "token-in-git-dir" : "branch"})`);
      return "clone-failed";
    }
    // The worktree marks the session as prepared, so it moves first; prepare finishes a gitdir move
    // cut short. Its .git file names the final git dir before either move, so plain git works there.
    await pointGitfile(stagingWorktree, gitdir);
    await rename(stagingWorktree, worktree);
    await rename(stagingGitdir, gitdir);
    log(`workspaces: cloned session ${sessionId}`);
    return { worktree };
  }

  /** Atomically (a temporary file in gitdirs/, then a rename) makes `<worktree>/.git` name `gitdir`. */
  async function pointGitfile(worktree: string, gitdir: string): Promise<void> {
    const temporary = join(folders.gitdirs, `.gitfile-${randomUUID()}`);
    try {
      await writeFile(temporary, `gitdir: ${isWindows ? gitdir.replaceAll("\\", "/") : gitdir}\n`, { flag: "wx" });
      await rename(temporary, join(worktree, ".git"));
    } finally {
      await rm(temporary, { force: true });
    }
  }

  /**
   * Repairs a prepared worktree whose .git file still names its staging git dir (a move cut
   * short, or a session prepared before the file was rewritten). Anything but a regular file is
   * left alone: Archon-Lite itself always names the git dir.
   */
  async function repairGitfile(sessionId: string): Promise<void> {
    const { worktree, gitdir, stagingGitdir } = paths(sessionId);
    const file = join(worktree, ".git");
    const info = await lstat(file).catch(() => undefined);
    if (info !== undefined && !info.isFile()) return;
    const current = info === undefined ? "" : (await readFile(file, "utf8")).trim().replace(/^gitdir:\s*/, "");
    const named = (path: string) => (isWindows ? path.replaceAll("\\", "/").toLowerCase() : path);
    if (info !== undefined && named(current) !== named(stagingGitdir)) return;
    await pointGitfile(worktree, gitdir);
  }

  async function prepareOnce(request: PrepareRequest, signal: AbortSignal | undefined): Promise<PrepareResult | "cancelled"> {
    if (!validRequest(request)) return "clone-failed";
    const { worktree, gitdir, stagingGitdir } = paths(request.sessionId);
    try {
      if (await present(worktree)) {
        if (!(await isDirectory(worktree))) return "missing";
        if (!(await present(gitdir)) && (await isDirectory(stagingGitdir))) await rename(stagingGitdir, gitdir);
        if (!(await isDirectory(gitdir))) return "missing";
        await repairGitfile(request.sessionId);
        return { worktree };
      }
      // A git dir without its worktree: the copy was made and later lost; never clone it again.
      if (await present(gitdir)) return "missing";
      return await clone(request, signal);
    } catch (error) {
      log(`workspaces: preparing session ${request.sessionId} failed (${codeOf(error)})`);
      await removeStaging(request.sessionId).catch(() => {});
      return "clone-failed";
    }
  }

  /** Each session's last prepare; a session's prepares run one at a time. */
  const preparing = new Map<string, Promise<unknown>>();

  function prepare(request: PrepareRequest): Promise<PrepareResult>;
  function prepare(request: PrepareRequest, signal: AbortSignal | undefined): Promise<PrepareResult | "cancelled">;
  /**
   * Waits for the session's earlier prepare, then checks or clones on its own, so two prepares
   * share one clone and an earlier one's abort never cancels a later one. Aborted, it is cancelled.
   */
  function prepare(request: PrepareRequest, signal?: AbortSignal): Promise<PrepareResult | "cancelled"> {
    if (signal?.aborted) return Promise.resolve("cancelled");
    const key = String(request.sessionId);
    const earlier = preparing.get(key);
    const next = (async () => {
      await earlier;
      if (signal?.aborted) return "cancelled";
      const result = await prepareOnce(request, signal);
      return signal?.aborted ? "cancelled" : result;
    })();
    preparing.set(key, next);
    const forget = () => {
      if (preparing.get(key) === next) preparing.delete(key);
    };
    void next.then(forget, forget);
    return next;
  }

  /** Runs git in a session's worktree with its git dir named; rejects for any other path. */
  async function inWorktree(worktree: string, args: readonly string[], extraEnv: Record<string, string> = {}): Promise<GitResult> {
    const sessionId = sessionOf(worktree);
    if (sessionId === undefined) throw new WorkspaceError("unknown-worktree");
    const { gitdir } = paths(sessionId);
    if (!(await isDirectory(worktree)) || !(await isDirectory(gitdir))) throw new WorkspaceError("missing");
    return git(args, { ...extraEnv, GIT_DIR: gitdir, GIT_WORK_TREE: worktree });
  }

  async function output(worktree: string, args: readonly string[]): Promise<string> {
    const result = await inWorktree(worktree, args);
    if (result.tooLarge) throw new WorkspaceError("too-large");
    if (result.code !== 0) throw new WorkspaceError("git-failed");
    return result.stdout;
  }

  return {
    prepare,

    async resolve(worktree, path) {
      const sessionId = sessionOf(worktree);
      if (sessionId === undefined || typeof path !== "string" || path.includes("\0")) return "refused";
      if (posix.isAbsolute(path) || win32.isAbsolute(path) || /^[A-Za-z]:/.test(path)) return "refused";
      const segments = path.split(/[\\/]/).filter((segment) => segment !== "" && segment !== ".");
      if (segments.some((segment) => segment === ".." || GIT_SEGMENT.test(segment) || (isWindows && segment.includes(":")))) return "refused";
      let root: string;
      try {
        root = await realpath(worktree);
      } catch {
        return "refused";
      }
      if (root !== join(worktreesReal, sessionId)) return "refused";
      // The real location of the nearest part that exists, then the rest, which does not exist yet.
      for (let kept = segments.length; kept >= 0; kept--) {
        const candidate = join(root, ...segments.slice(0, kept));
        let real: string;
        try {
          real = await realpath(candidate);
        } catch (error) {
          if (codeOf(error) !== "ENOENT" && codeOf(error) !== "ENOTDIR") return "refused";
          // Something there that has no real location is a dangling link.
          if (await present(candidate).catch(() => true)) return "refused";
          continue;
        }
        if (real !== root && !real.startsWith(root + sep)) return "refused";
        return join(real, ...segments.slice(kept));
      }
      return "refused";
    },

    status(worktree) {
      return output(worktree, ["status", "--short", "--branch"]);
    },

    diff(worktree) {
      return output(worktree, ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "HEAD"]);
    },

    async commit(worktree, message, author) {
      const sessionId = sessionOf(worktree);
      if (sessionId === undefined) throw new WorkspaceError("unknown-worktree");
      if (typeof message !== "string" || message.trim() === "" || message.includes("\0")) throw new WorkspaceError("invalid-message");
      if (!Number.isSafeInteger(author.githubId) || author.githubId < 1 || !LOGIN.test(author.login)) throw new WorkspaceError("invalid-author");
      const head = await inWorktree(worktree, ["symbolic-ref", "--quiet", "HEAD"]);
      if (head.code !== 0 || head.stdout.trim() !== `refs/heads/archon/${sessionId.slice(0, 8)}`) throw new WorkspaceError("wrong-branch");
      const added = await inWorktree(worktree, ["add", "--all"]);
      if (added.code !== 0) throw new WorkspaceError("git-failed");
      const staged = await inWorktree(worktree, ["diff", "--cached", "--quiet", "--no-ext-diff", "--no-textconv"]);
      if (staged.code === 0) return "nothing-to-commit";
      if (staged.code !== 1) throw new WorkspaceError("git-failed");
      const email = `${author.githubId}+${author.login}@users.noreply.github.com`;
      const identity = { GIT_AUTHOR_NAME: author.login, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: author.login, GIT_COMMITTER_EMAIL: email };
      const committed = await inWorktree(worktree, ["commit", "--quiet", "--no-verify", "--no-gpg-sign", "--cleanup=whitespace", "-m", message], identity);
      if (committed.code !== 0) throw new WorkspaceError("git-failed");
      const sha = (await output(worktree, ["rev-parse", "--verify", "HEAD"])).trim();
      if (!/^[0-9a-f]{40,64}$/.test(sha)) throw new WorkspaceError("git-failed");
      return sha;
    },
  };
}
