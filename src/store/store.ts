// C-05 Session store interface. Sessions depends only on this module (A-09); the file store
// in file-store.ts is the only code that knows session files. PostgreSQL replaces it in v0.3.

export const SESSION_FORMAT_VERSION = 1;

export interface StoredMessage {
  role: "user" | "assistant" | "notice";
  text: string;
}

/** One saved session. Holds no credentials (A-05). */
export interface StoredSession {
  version: typeof SESSION_FORMAT_VERSION;
  id: string;
  title: string;
  /** A session saved as running was cut off; Sessions loads it as failed. */
  state: "idle" | "running" | "failed";
  messages: StoredMessage[];
  /** The reply so far while running; null otherwise. */
  partial: string | null;
  /** ISO 8601 time of the last activity. */
  lastActivity: string;
  /** The SDK session to resume, once a conversation has opened. */
  sdkSessionId: string | null;
}

export interface SessionStore {
  /** Every readable saved session. Unusable entries are skipped with one log line; rejects only if the store cannot be read at all. */
  loadAll(): Promise<StoredSession[]>;
  /** Replaces the saved copy of this session as a whole. Rejects with the storage error; nothing is retried here. */
  save(session: StoredSession): Promise<void>;
}
