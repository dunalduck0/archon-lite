import type {
  PersistedSessionRecord,
  SaveSessionOptions,
  SessionPersistence,
} from "../../src/sessions/types.ts";

export function createInMemorySessionPersistence(): SessionPersistence {
  const records = new Map<string, PersistedSessionRecord>();

  return {
    mode: "memory",
    async migrate(): Promise<void> {
      // No-op for test-only in-memory persistence
    },
    async loadAll(): Promise<{ nextOrder: number; sessions: PersistedSessionRecord[] }> {
      const list = [...records.values()].map((r) => structuredClone(r));
      const maxOrder = list.reduce((max, item) => Math.max(max, item.order), 0);
      return { nextOrder: maxOrder, sessions: list };
    },
    async saveSession(
      record: PersistedSessionRecord,
      _options?: SaveSessionOptions,
    ): Promise<void> {
      records.set(record.id, structuredClone(record));
    },
    async dispose(): Promise<void> {
      // No-op
    },
  };
}
