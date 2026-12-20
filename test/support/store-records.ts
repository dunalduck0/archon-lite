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
