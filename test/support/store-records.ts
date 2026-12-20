// Session records for store tests: a valid record, runs, and the two large versions the
// interrupted-write writer alternates between.
import type { StoredRun, StoredSession } from "../../src/store/store.ts";

/** The owner's GitHub ID in tests (the fake GitHub's OWNER). */
export const OWNER_ID = 4242;
export const WRITER_ID = "11111111-2222-4333-8444-555555555555";

export function storedSession(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    version: 2,
    id: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    title: "Saved <b>session</b>",
    state: "idle",
    messages: [
      { role: "user", text: "hello\n  there" },
      { role: "assistant", text: "hi <i>back</i>" },
    ],
    partial: null,
    lastActivity: "2026-12-20T10:00:00.000Z",
    sdkSessionId: "00000000-0000-4000-8000-000000000001",
    authorId: OWNER_ID,
    runs: [],
    eventSeq: 0,
    ...overrides,
  };
}

/** Run `n` (its ID, sequence, request ID and content hash follow from `n`): a chat-only run that finished done. Overrides set to undefined are left out. */
export function storedRun(n: number, overrides: Partial<StoredRun> = {}): StoredRun {
  const run: StoredRun = {
    id: `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`,
    seq: n,
    authorId: OWNER_ID,
    requestId: `request-${n}`,
    contentHash: n.toString(16).padStart(64, "c"),
    prompt: `prompt ${n} <b>`,
    state: "finished",
    outcome: "done",
    epoch: 1,
    recoveries: 0,
    createdAt: "2026-12-20T10:00:00.000Z",
    startedAt: "2026-12-20T10:00:01.000Z",
    endedAt: "2026-12-20T10:00:02.000Z",
    ...overrides,
  };
  for (const key of Object.keys(run) as Array<keyof StoredRun>) if (run[key] === undefined) delete run[key];
  return run;
}

/** The record as a v0.5 (format 1) file holds it: no runs, event sequence or run IDs. */
export function formatOne(record: StoredSession): Record<string, unknown> {
  const { runs: _runs, eventSeq: _eventSeq, ...rest } = record;
  return { ...rest, version: 1 };
}

/** A repository session (C-05) with a prepared worktree and finished tool entries. */
export function repositorySession(overrides: Partial<StoredSession> = {}): StoredSession {
  return storedSession({
    id: "1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    repository: "c1-fixture/demo",
    branch: "archon/1a2b3c4d",
    worktree: "/data/worktrees/1a2b3c4d-bbbb-4ccc-8ddd-eeeeeeeeeeee",
    messages: [
      { role: "user", text: "add multiply" },
      { role: "tool", text: "1 file\n<b>src/math.js</b>", toolName: "list_files", summary: "src", status: "ok" },
      { role: "tool", text: "Path refused.", toolName: "read_file", summary: "../secret", status: "refused" },
      { role: "tool", text: "exit 1", toolName: "run_command", summary: "node --test", status: "failed" },
      { role: "assistant", text: "done" },
    ],
    ...overrides,
  });
}

/** Two versions of one record, about 2 MB each, so a write takes long enough to be interrupted. */
export function writerRecords(): [StoredSession, StoredSession] {
  const version = (letter: string, state: StoredSession["state"]) =>
    storedSession({
      id: WRITER_ID,
      title: `version ${letter}`,
      state,
      messages: [{ role: "user", text: letter.repeat(1_000_000) }],
      partial: state === "running" ? letter.toLowerCase().repeat(1_000_000) : null,
    });
  return [version("A", "running"), version("B", "idle")];
}
