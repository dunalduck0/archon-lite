// Local git fixtures for the Workspaces and Main tests (A-08: no network): bare repositories
// under a test folder, made by git with no host or user config, and a dumb-HTTP server over them
// that records the Authorization header each request carries.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, normalize, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { WorkspaceError } from "../../src/workspaces/workspaces.ts";
import type { Workspaces } from "../../src/workspaces/workspaces.ts";

/** Runs the host's git with no system or user config, signing or hooks. */
export function fixtureGit(args: readonly string[], cwd?: string, env: Record<string, string> = {}): string {
  // A file that does not exist reads as empty.
  const empty = join(tmpdir(), "archon-lite-test-no-gitconfig", "config");
  return execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgSign=false", "-c", "core.autocrlf=false", ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: empty, GIT_TERMINAL_PROMPT: "0", ...env },
  });
}

/**
 * Makes `<root>/<owner>/<name>.git`, a bare repository whose default branch `main` holds `files`
 * (and a second branch `other`, which a default-branch clone leaves out). Returns its folder.
 */
export function bareRepo(root: string, owner: string, name: string, files: Record<string, string>): string {
  const bare = join(root, owner, `${name}.git`);
  mkdirSync(dirname(bare), { recursive: true });
  fixtureGit(["init", "--quiet", "--bare", "--initial-branch=main", bare]);
  const work = mkdtempSync(join(tmpdir(), "archon-lite-test-fixture-"));
  try {
    fixtureGit(["init", "--quiet", "--initial-branch=main", work]);
    for (const [path, text] of Object.entries(files)) {
      mkdirSync(dirname(join(work, path)), { recursive: true });
      writeFileSync(join(work, path), text);
    }
    fixtureGit(["add", "--all"], work);
    fixtureGit(["commit", "--quiet", "-m", "fixture"], work);
    fixtureGit(["push", "--quiet", bare, "main"], work);
    fixtureGit(["checkout", "--quiet", "-b", "other"], work);
    writeFileSync(join(work, "other.txt"), "other branch\n");
    fixtureGit(["add", "--all"], work);
    fixtureGit(["commit", "--quiet", "-m", "other"], work);
    fixtureGit(["push", "--quiet", bare, "other"], work);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  fixtureGit(["--git-dir", bare, "update-server-info"]);
  return bare;
}

/** The file: URL of a folder, without a trailing slash. */
export function fileUrl(path: string): string {
  return pathToFileURL(path).href.replace(/\/+$/, "");
}

export interface DumbGitServer {
  url: string;
  /** The Authorization header of every request, in order (undefined when absent). */
  authorizations: Array<string | undefined>;
  close(): Promise<void>;
}

/**
 * Serves the files under `root` read-only on 127.0.0.1, as git's dumb HTTP protocol expects. With
 * `accept`, any request whose Authorization header differs is answered 401 with a Basic challenge,
 * as GitHub answers an expired or revoked token.
 */
export async function dumbGitServer(root: string, accept?: string): Promise<DumbGitServer> {
  const authorizations: Array<string | undefined> = [];
  const server: Server = createServer((request, response) => {
    authorizations.push(request.headers.authorization);
    if (accept !== undefined && request.headers.authorization !== accept) {
      response.writeHead(401, { "www-authenticate": 'Basic realm="GitHub"' }).end();
      return;
    }
    const path = normalize(join(root, decodeURIComponent(new URL(request.url ?? "/", "http://x").pathname)));
    if (!path.startsWith(root + sep)) {
      response.writeHead(404).end();
      return;
    }
    try {
      if (!statSync(path).isFile()) throw new Error("not a file");
      response.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(path));
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    authorizations,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

/** Workspaces for servers whose sessions never reach git: nothing prepares, resolves or runs. */
export function inertWorkspaces(): Workspaces {
  const missing = async (): Promise<never> => {
    throw new WorkspaceError("missing");
  };
  return {
    prepare: async () => "clone-failed",
    resolve: async () => "refused",
    status: missing,
    diff: missing,
    commit: missing,
  };
}