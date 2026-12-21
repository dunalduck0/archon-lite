// C-14 stand-in for Agent tools and Main tests (A-08): records every request and cleanup and
// answers from a script, never starting Docker or a process.
import type { DevContainer, RunRequest, RunResult } from "../../src/devcontainer/devcontainer.ts";

export interface FakeRunner extends DevContainer {
  /** Every run request, in order. */
  readonly requests: RunRequest[];
  /** The abort signal of each run, in order. */
  readonly signals: Array<AbortSignal | undefined>;
  /** How many times cleanUp was called. */
  cleanUps: number;
  /** The next results, in order; once used up every run exits 0 with no output. */
  results: Array<RunResult | ((request: RunRequest, signal?: AbortSignal) => RunResult | Promise<RunResult>)>;
  /** Makes cleanUp reject with this error, or resolve with this count (or what this function returns or throws). */
  cleanUpResult: number | Error | (() => number | Promise<number>);
}

export function createFakeRunner(results: FakeRunner["results"] = []): FakeRunner {
  const runner: FakeRunner = {
    requests: [],
    signals: [],
    cleanUps: 0,
    results: [...results],
    cleanUpResult: 0,
    async run(request, signal) {
      runner.requests.push({ ...request });
      runner.signals.push(signal);
      const next = runner.results.shift() ?? { exitCode: 0, output: "", truncated: false };
      return typeof next === "function" ? next(request, signal) : next;
    },
    async cleanUp() {
      runner.cleanUps += 1;
      const result = runner.cleanUpResult;
      if (result instanceof Error) throw result;
      return typeof result === "function" ? result() : result;
    },
  };
  return runner;
}
