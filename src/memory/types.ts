import type { Redactor } from "../redaction/index.ts";

export type MemoryStorageMode = "memory" | "postgres";

export interface MemoryEntry {
  readonly id: string;
  readonly title: string;
  readonly content: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly sourceSessionId?: string;
  readonly sourceRunId?: string;
  readonly requestId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemorySearchOptions {
  readonly limit?: number;
}

export interface MemoryQueryFilters {
  readonly authorId?: string;
  readonly createdAfter?: string;
  readonly createdBefore?: string;
  readonly sourceSessionId?: string;
}

export interface MemoryQueryOptions {
  readonly limit?: number;
}

export interface WriteMemoryInput {
  /**
   * Omit to create; supply an existing ID to replace content and attribution.
   * Updates retain id/createdAt; omitted title/source fields are cleared, not inherited.
   */
  readonly entryId?: string;
  readonly title?: string;
  readonly content: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly sourceSessionId?: string;
  readonly sourceRunId?: string;
  readonly requestId?: string;
}

export interface WriteMemoryOptions {
  readonly beforeCommit?: () => Promise<void> | void;
}

export interface WriteMemoryResult {
  readonly entry: MemoryEntry;
  readonly deduplicated: boolean;
}

export interface PreparedMemoryWrite {
  readonly id: string;
  readonly entryId?: string;
  readonly title: string;
  readonly content: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly sourceSessionId: string | null;
  readonly sourceRunId: string | null;
  readonly requestId: string | null;
  readonly requestFingerprint: string;
  readonly now: string;
}

export interface MemoryBackend {
  readonly mode: MemoryStorageMode;
  migrate(): Promise<void>;
  search(query: string, limit: number): Promise<MemoryEntry[]>;
  query(filters: NormalizedMemoryQueryFilters, limit: number): Promise<MemoryEntry[]>;
  read(id: string): Promise<MemoryEntry | null>;
  write(
    record: PreparedMemoryWrite,
    beforeCommit?: () => Promise<void> | void,
  ): Promise<WriteMemoryResult>;
  dispose(): Promise<void>;
}

export interface NormalizedMemoryQueryFilters {
  readonly authorId?: string;
  readonly createdAfter?: string;
  readonly createdBefore?: string;
  readonly sourceSessionId?: string;
}

export interface MemoryStoreOptions {
  readonly databaseUrl?: string;
  readonly redactor?: Redactor;
  readonly backend?: MemoryBackend;
}

export interface MemoryStore {
  readonly storageMode: MemoryStorageMode;
  migrate(): Promise<void>;
  search(query: string, options?: MemorySearchOptions): Promise<MemoryEntry[]>;
  query(filters?: MemoryQueryFilters, options?: MemoryQueryOptions): Promise<MemoryEntry[]>;
  read(id: string): Promise<MemoryEntry>;
  write(input: WriteMemoryInput, options?: WriteMemoryOptions): Promise<WriteMemoryResult>;
  dispose(): Promise<void>;
}
