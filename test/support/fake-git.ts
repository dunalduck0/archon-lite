// A recording git client for the C-12 Workspaces tests: `node fake-git.ts <stateDir> <git args…>`.
// Appends each call's arguments and environment to <stateDir>/calls.jsonl, then runs the real git
// with exactly those (or answers as <stateDir>/script.json says), so tests see what Workspaces
// hands git while git still does the work.
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeGitScript {
  /** Printed for `--version` instead of asking git. */
  version?: string;
  /** A clone that leaves a partial worktree and git dir behind and never finishes (until killed). */
  hangOnClone?: boolean;
  /**
   * With hangOnClone: the clone also starts a helper process (as git does git-remote-https) that
   * shares its output pipes and never ends on its own; its PID goes to <stateDir>/helper.pid.
   */
  helperOnClone?: boolean;
}

export interface FakeGitCall {
  args: string[];
  env: Record<string, string | undefined>;
}

const [stateDir, ...args] = process.argv.slice(2);
if (stateDir !== undefined && import.meta.main) {
  appendFileSync(join(stateDir, "calls.jsonl"), `${JSON.stringify({ args, env: { ...process.env } } satisfies FakeGitCall)}\n`);
  const scriptFile = join(stateDir, "script.json");
  const script = existsSync(scriptFile) ? (JSON.parse(readFileSync(scriptFile, "utf8")) as FakeGitScript) : {};
  if (script.version !== undefined && args.includes("--version")) {
    process.stdout.write(`${script.version}\n`);
  } else if (script.hangOnClone && args.includes("clone")) {
    for (const dir of [args.at(-1), args[args.indexOf("--separate-git-dir") + 1]]) {
      if (dir === undefined) continue;
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, "partial"), "a clone cut short\n");
    }
    if (script.helperOnClone) {
      const helper = spawn(process.execPath, ["-e", "setTimeout(() => {}, 600_000)"], { stdio: "inherit", windowsHide: true });
      writeFileSync(join(stateDir, "helper.pid"), String(helper.pid));
    }
    setTimeout(() => {}, 600_000);
  } else {
    const child = spawn("git", args, { stdio: "inherit", env: process.env, windowsHide: true });
    child.once("error", () => process.exit(127));
    child.once("close", (code) => process.exit(code ?? 1));
  }
}
