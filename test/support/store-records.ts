// Session records for store tests: a valid record and the two large versions the
// interrupted-write writer alternates between.
import type { StoredSession } from "../../src/store/store.ts";

/** The owner's GitHub ID in tests (the fake GitHub's OWNER). */
export const OWNER_ID = 4242;
export const WRITER_ID = "11111111-2222-4333-8444-555555555555";

export function storedSession(overrides: Partial<StoredSession> = {}): StoredSession {
  return {
    version: 1,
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
    ...overrides,
  };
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
