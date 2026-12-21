// A scripted Docker client for the C-14 runner tests: `node fake-docker.ts <stateDir> <docker args…>`.
// Appends each call's arguments and environment to <stateDir>/calls.jsonl and answers as
// <stateDir>/script.json says. A `run` that sleeps writes its PID, so `kill <name>` can end it the
// way the real daemon would. Never touches a real Docker.
import { appendFileSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface FakeDockerStep {
  stdout?: string;
  stderr?: string;
  code?: number;
  /** Stays running this long (a `kill` of its name ends it). */
  sleepMs?: number;
  /** For `run`: the container is only up (its name known to `kill`) after this long. */
  startDelayMs?: number;
}

/** What each Docker subcommand answers; missing ones succeed silently. */
export type FakeDockerScript = Partial<Record<"info" | "run" | "ps" | "rm" | "kill", FakeDockerStep>>;

export interface FakeDockerCall {
  args: string[];
  env: Record<string, string | undefined>;
}

const [stateDir, ...args] = process.argv.slice(2);
if (stateDir !== undefined && import.meta.main) {
  appendFileSync(join(stateDir, "calls.jsonl"), `${JSON.stringify({ args, env: { ...process.env } } satisfies FakeDockerCall)}\n`);
  const script = JSON.parse(readFileSync(join(stateDir, "script.json"), "utf8")) as FakeDockerScript;
  const command = args[0] as keyof FakeDockerScript;
  const step: FakeDockerStep = script[command] ?? {};
  if (command === "kill") {
    const pidFile = join(stateDir, `${args[1] ?? ""}.pid`);
    try {
      process.kill(Number(readFileSync(pidFile, "utf8")), "SIGKILL");
      rmSync(pidFile);
    } catch {
      process.stderr.write("Error response from daemon: No such container\n");
      process.exit(1);
    }
  }
  if (command === "run") {
    const name = args[args.indexOf("--name") + 1] ?? "";
    const up = () => writeFileSync(join(stateDir, `${name}.pid`), String(process.pid));
    if (step.startDelayMs) setTimeout(up, step.startDelayMs);
    else up();
  }
  if (step.stdout) process.stdout.write(step.stdout);
  if (step.stderr) process.stderr.write(step.stderr);
  const finish = () => {
    process.exitCode = step.code ?? 0;
  };
  if (step.sleepMs) setTimeout(finish, step.sleepMs);
  else finish();
}
