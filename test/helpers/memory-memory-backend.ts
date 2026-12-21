import { DuplicateMemoryRequestConflictError, MemoryNotFoundError } from "../../src/memory/errors.ts";
import type {
  MemoryBackend,
  MemoryEntry,
  NormalizedMemoryQueryFilters,
  PreparedMemoryWrite,
  WriteMemoryResult,
} from "../../src/memory/types.ts";

interface StoredMemoryEntry {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly sourceSessionId: string | null;
  readonly sourceRunId: string | null;
  readonly requestId: string | null;
  readonly requestFingerprint: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly sortOrder: number;
}

function toPublicEntry(row: StoredMemoryEntry): MemoryEntry {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    authorId: row.authorId,
    authorLogin: row.authorLogin,
    ...(row.sourceSessionId !== null ? { sourceSessionId: row.sourceSessionId } : {}),
    ...(row.sourceRunId !== null ? { sourceRunId: row.sourceRunId } : {}),
    ...(row.requestId !== null ? { requestId: row.requestId } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function makeRequestKey(sourceRunId: string, requestId: string): string {
  return `${sourceRunId}\0${requestId}`;
}

export function createMemoryBackend(): MemoryBackend {
  const entries = new Map<string, StoredMemoryEntry>();
  const requestIndex = new Map<string, StoredMemoryEntry>();
  let nextSortOrder = 0;
  let writeLock: Promise<void> = Promise.resolve();

  function withWriteLock<T>(fn: () => Promise<T>): Promise<T> {
    const prev = writeLock;
    let release!: () => void;
    writeLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = prev.then(() => fn());
    void run.then(
      () => release(),
      () => release(),
    );
    return run;
  }

  return {
    mode: "memory",

    async migrate(): Promise<void> {
      // No-op for in-memory backend.
    },

    async search(query: string, limit: number): Promise<MemoryEntry[]> {
      const needle = query.toLowerCase();
      const terms = needle.split(/\s+/).filter((t) => t.length > 0);

      const matches: Array<{ entry: StoredMemoryEntry; score: number }> = [];
      for (const entry of entries.values()) {
        const haystack = `${entry.title}\n${entry.content}`.toLowerCase();
        const exactSubstring = haystack.includes(needle);
        const allTerms = terms.length > 0 && terms.every((term) => haystack.includes(term));
        if (!exactSubstring && !allTerms) {
          continue;
        }
        const titleHit = entry.title.toLowerCase().includes(needle) ? 2 : 0;
        const score = titleHit + (exactSubstring ? 2 : 1);
        matches.push({ entry, score });
      }

      matches.sort((a, b) => {
        if (b.score !== a.score) {
          return b.score - a.score;
        }
        const timeCmp = b.entry.createdAt.localeCompare(a.entry.createdAt);
        if (timeCmp !== 0) {
          return timeCmp;
        }
        return b.entry.sortOrder - a.entry.sortOrder;
      });

      return matches.slice(0, limit).map((m) => toPublicEntry(m.entry));
    },

    async query(filters: NormalizedMemoryQueryFilters, limit: number): Promise<MemoryEntry[]> {
      const afterMs =
        filters.createdAfter !== undefined ? Date.parse(filters.createdAfter) : undefined;
      const beforeMs =
        filters.createdBefore !== undefined ? Date.parse(filters.createdBefore) : undefined;

      const filtered: StoredMemoryEntry[] = [];
      const cleanAuthorFilter =
        filters.authorId !== undefined ? filters.authorId.replace(/^@+/, "").toLowerCase() : undefined;
      for (const entry of entries.values()) {
        if (
          cleanAuthorFilter !== undefined &&
          entry.authorId.toLowerCase() !== cleanAuthorFilter &&
          entry.authorLogin.toLowerCase() !== cleanAuthorFilter
        ) {
          continue;
        }
        if (
          filters.sourceSessionId !== undefined &&
          entry.sourceSessionId !== filters.sourceSessionId
        ) {
          continue;
        }
        const createdMs = Date.parse(entry.createdAt);
        if (afterMs !== undefined && createdMs < afterMs) {
          continue;
        }
        if (beforeMs !== undefined && createdMs > beforeMs) {
          continue;
        }
        filtered.push(entry);
      }

      filtered.sort((a, b) => {
        const timeCmp = b.createdAt.localeCompare(a.createdAt);
        if (timeCmp !== 0) {
          return timeCmp;
        }
        return b.sortOrder - a.sortOrder;
      });

      return filtered.slice(0, limit).map(toPublicEntry);
    },

    async read(id: string): Promise<MemoryEntry | null> {
      const found = entries.get(id);
      return found !== undefined ? toPublicEntry(found) : null;
    },

    async write(
      record: PreparedMemoryWrite,
      beforeCommit?: () => Promise<void> | void,
    ): Promise<WriteMemoryResult> {
      return withWriteLock(async () => {
        if (beforeCommit !== undefined) {
          await beforeCommit();
        }

        if (record.sourceRunId !== null && record.requestId !== null) {
          const key = makeRequestKey(record.sourceRunId, record.requestId);
          const existing = requestIndex.get(key);
          if (existing !== undefined) {
            if (existing.requestFingerprint !== record.requestFingerprint) {
              throw new DuplicateMemoryRequestConflictError(
                record.sourceRunId,
                record.requestId,
                existing.id,
              );
            }
            return { entry: toPublicEntry(existing), deduplicated: true };
          }
        }

        const previous = record.entryId !== undefined ? entries.get(record.entryId) : undefined;
        if (record.entryId !== undefined && previous === undefined) {
          throw new MemoryNotFoundError(record.entryId);
        }
        if (previous === undefined) {
          nextSortOrder += 1;
        }
        const stored: StoredMemoryEntry = {
          id: record.entryId ?? record.id,
          title: record.title,
          content: record.content,
          authorId: record.authorId,
          authorLogin: record.authorLogin,
          sourceSessionId: record.sourceSessionId,
          sourceRunId: record.sourceRunId,
          requestId: record.requestId,
          requestFingerprint: record.requestFingerprint,
          createdAt: previous?.createdAt ?? record.now,
          updatedAt: record.now,
          sortOrder: previous?.sortOrder ?? nextSortOrder,
        };
        entries.set(stored.id, stored);
        if (stored.sourceRunId !== null && stored.requestId !== null) {
          requestIndex.set(makeRequestKey(stored.sourceRunId, stored.requestId), stored);
        }

        return { entry: toPublicEntry(stored), deduplicated: false };
      });
    },

    async dispose(): Promise<void> {
      // No-op for in-memory backend.
    },
  };
}
