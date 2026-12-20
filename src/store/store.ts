// C-05 Session store interface. Sessions depends only on this module (A-09); the file store
// in file-store.ts is the only code that knows session files, the Postgres store
// (postgres-store.ts, C-08) the only code that knows the database.

export const SESSION_FORMAT_VERSION = 1;

export interface StoredMessage {
  role: "user" | "assistant" | "notice";
  text: string;
  /** For notices: `restart`, `resume` or the failure category (C-03). Absent when unknown. */
  kind?: string;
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

/** One sign-in token: the SHA-256 hex hash of the cookie value and its expiry (ms since the epoch). */
export interface TokenEntry {
  hash: string;
  expiresAt: number;
}

/** C-05 token operations, implemented by both stores. */
export interface TokenStore {
  /** The unexpired token hashes. */
  loadTokens(): Promise<TokenEntry[]>;
  /** Adds one token and drops the expired ones. */
  addToken(entry: TokenEntry): Promise<void>;
}

/** What Main opens from ARCHON_STORE and hands to Sessions and Access: either store, closed at shutdown. */
export interface AppStore extends SessionStore, TokenStore {
  /** Releases the store's resources (the database connections). Safe to call twice. */
  close(): Promise<void>;
}

/** A storage failure that carries only a code (a SQLSTATE or a Node error code), never SQL or content (A-05). */
export class StoreError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`storage error ${code}`);
    this.name = "StoreError";
    this.code = code;
  }
}
