// In-memory C-05 stand-in for Sessions unit tests: records what was saved and when, can fail
// or slow saves, and tracks overlapping saves of one session. Records are copied, as a real
// store would, and checked, fenced and refused the way both real stores do (A-31).
import { setTimeout as sleep } from "node:timers/promises";
import { DUPLICATE_REQUEST, RUNS_CHANGED, StoreError, assertFence, assertSession, isFenced, savedRunsProblem } from "../../src/store/store.ts";
import type { SessionStore, StoredSession } from "../../src/store/store.ts";
import { hostileError } from "./hostile.ts";

export interface MemoryStore extends SessionStore {
  /** What is "on disk": the last successful save of each session. */
  readonly saved: Map<string, StoredSession>;
  /** Every successful save, in order (fenced ones write nothing and are not listed). */
  readonly saves: StoredSession[];
  /** The most saves of one session that were in progress at once. */
  readonly maxOverlap: number;
  /** Makes the next save reject with a hostile error carrying this code (or no code). */
  failNext(code?: string): void;
  /** Pause inside each save. */
  delayMs: number;
  /** While true, every save rejects with ECONNREFUSED, as a store whose database is down (Flow 5). */
  down: boolean;
}

const copy = (session: StoredSession): StoredSession => structuredClone(session);

/** Why `session` may not be saved beside the other saved sessions: a run or request ID of another session's. */
function otherSessionsCode(saved: Iterable<StoredSession>, session: StoredSession): string | undefined {
  for (const other of saved) {
    if (other.id === session.id) continue;
    for (const run of session.runs) {
      if (other.runs.some((r) => r.id === run.id)) return RUNS_CHANGED;
      if (other.runs.some((r) => r.authorId === run.authorId && r.requestId === run.requestId)) return DUPLICATE_REQUEST;
    }
  }
  return undefined;
}

export function createMemoryStore(initial: StoredSession[] = []): MemoryStore {
  const inProgress = new Map<string, number>();
  const failures: Array<string | undefined> = [];
  let maxOverlap = 0;
  const store: MemoryStore = {
    saved: new Map(initial.map((s) => [s.id, copy(s)])),
    saves: [],
    get maxOverlap() {
      return maxOverlap;
    },
    delayMs: 0,
    down: false,
    failNext(code) {
      failures.push(code);
    },
    async loadAll() {
      return [...store.saved.values()].map(copy);
    },
    async save(session, fence) {
      assertSession(session);
      assertFence(session, fence);
      const snapshot = copy(session);
      const overlap = (inProgress.get(session.id) ?? 0) + 1;
      inProgress.set(session.id, overlap);
      maxOverlap = Math.max(maxOverlap, overlap);
      try {
        if (store.delayMs) await sleep(store.delayMs);
        if (store.down) throw hostileError({ code: "ECONNREFUSED" });
        if (failures.length) {
          const code = failures.shift();
          throw code === undefined ? new RangeError("disk said Bearer ghp_FAKE_TEST_TOKEN_not_a_secret") : hostileError({ code });
        }
        const before = store.saved.get(snapshot.id)?.runs ?? [];
        if (isFenced(before, snapshot, fence)) return "fenced";
        const code = savedRunsProblem(before, snapshot) ? RUNS_CHANGED : otherSessionsCode(store.saved.values(), snapshot);
        if (code) throw new StoreError(code);
        store.saved.set(snapshot.id, snapshot);
        store.saves.push(snapshot);
        return "saved";
      } finally {
        inProgress.set(session.id, (inProgress.get(session.id) ?? 1) - 1);
      }
    },
  };
  return store;
}
