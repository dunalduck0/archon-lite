import { createHash, randomUUID } from "node:crypto";
import { defaultRedactor } from "../redaction/index.ts";
import {
  DuplicateMemoryRequestConflictError,
  InvalidMemoryInputError,
  MemoryNotFoundError,
  RedactionError,
} from "./errors.ts";
import { createPostgresMemoryBackend } from "./postgres-backend.ts";
import type {
  MemoryBackend,
  MemoryEntry,
  MemoryQueryFilters,
  MemoryQueryOptions,
  MemorySearchOptions,
  MemoryStorageMode,
  MemoryStore,
  MemoryStoreOptions,
  NormalizedMemoryQueryFilters,
  PreparedMemoryWrite,
  WriteMemoryInput,
  WriteMemoryOptions,
  WriteMemoryResult,
} from "./types.ts";

export {
  DuplicateMemoryRequestConflictError,
  InvalidMemoryInputError,
  MemoryNotFoundError,
  RedactionError,
};
export type {
  MemoryBackend,
  MemoryEntry,
  MemoryQueryFilters,
  MemoryQueryOptions,
  MemorySearchOptions,
  MemoryStorageMode,
  MemoryStore,
  MemoryStoreOptions,
  WriteMemoryInput,
  WriteMemoryOptions,
  WriteMemoryResult,
};

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;

function normalizeLimit(raw: number | undefined): number {
  if (raw === undefined) {
    return DEFAULT_LIMIT;
  }
  if (!Number.isInteger(raw) || raw < 1 || raw > MAX_LIMIT) {
    throw new InvalidMemoryInputError(`Limit must be an integer between 1 and ${MAX_LIMIT}.`);
  }
  return raw;
}

function normalizeTimestamp(raw: string | undefined, fieldName: string): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw new InvalidMemoryInputError(`${fieldName} must be a valid ISO timestamp.`);
  }
  const parsed = Date.parse(raw);
  if (!Number.isFinite(parsed)) {
    throw new InvalidMemoryInputError(`${fieldName} must be a valid ISO timestamp.`);
  }
  return new Date(parsed).toISOString();
}

function computeWriteFingerprint(input: {
  entryId?: string;
  title: string;
  content: string;
  authorId: string;
  authorLogin: string;
  sourceSessionId: string | null;
}): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        title: input.title,
        content: input.content,
        authorId: input.authorId,
        sourceSessionId: input.sourceSessionId,
        // Keep create fingerprints compatible with already persisted requests.
        ...(input.entryId !== undefined
          ? { entryId: input.entryId, authorLogin: input.authorLogin }
          : {}),
      }),
    )
    .digest("hex");
}

export function createMemoryStore(options: MemoryStoreOptions = {}): MemoryStore {
  const redactor = options.redactor ?? defaultRedactor;
  const databaseUrl = options.databaseUrl?.trim();
  const backend: MemoryBackend =
    options.backend ??
    (databaseUrl && databaseUrl.length > 0
      ? createPostgresMemoryBackend(databaseUrl)
      : (() => {
          throw new InvalidMemoryInputError(
            "DATABASE_URL is required for PostgreSQL memory persistence.",
          );
        })());

  return {
    storageMode: backend.mode,

    async migrate(): Promise<void> {
      await backend.migrate();
    },

    async search(query: string, searchOptions?: MemorySearchOptions): Promise<MemoryEntry[]> {
      if (typeof query !== "string" || query.trim().length === 0) {
        throw new InvalidMemoryInputError("Search query must not be empty.");
      }
      const limit = normalizeLimit(searchOptions?.limit);
      return backend.search(query.trim(), limit);
    },

    async query(
      filters?: MemoryQueryFilters,
      queryOptions?: MemoryQueryOptions,
    ): Promise<MemoryEntry[]> {
      const limit = normalizeLimit(queryOptions?.limit);
      const authorId =
        filters?.authorId !== undefined && filters.authorId.trim().length > 0
          ? filters.authorId.trim()
          : undefined;
      const sourceSessionId =
        filters?.sourceSessionId !== undefined && filters.sourceSessionId.trim().length > 0
          ? filters.sourceSessionId.trim()
          : undefined;
      const createdAfter = normalizeTimestamp(filters?.createdAfter, "createdAfter");
      const createdBefore = normalizeTimestamp(filters?.createdBefore, "createdBefore");

      const normalized: NormalizedMemoryQueryFilters = {
        ...(authorId !== undefined ? { authorId } : {}),
        ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
        ...(createdAfter !== undefined ? { createdAfter } : {}),
        ...(createdBefore !== undefined ? { createdBefore } : {}),
      };
      return backend.query(normalized, limit);
    },

    async read(id: string): Promise<MemoryEntry> {
      if (typeof id !== "string" || id.trim().length === 0) {
        throw new InvalidMemoryInputError("Memory entry ID must not be empty.");
      }
      const entry = await backend.read(id.trim());
      if (entry === null) {
        throw new MemoryNotFoundError(id.trim());
      }
      return entry;
    },

    async write(
      input: WriteMemoryInput,
      writeOptions?: WriteMemoryOptions,
    ): Promise<WriteMemoryResult> {
      if (typeof input.content !== "string" || input.content.trim().length === 0) {
        throw new InvalidMemoryInputError("Memory content must not be empty.");
      }
      if (typeof input.authorId !== "string" || input.authorId.trim().length === 0) {
        throw new InvalidMemoryInputError("Memory authorId must not be empty.");
      }
      if (typeof input.authorLogin !== "string" || input.authorLogin.trim().length === 0) {
        throw new InvalidMemoryInputError("Memory authorLogin must not be empty.");
      }
      if (input.title !== undefined && typeof input.title !== "string") {
        throw new InvalidMemoryInputError("Memory title must be a string.");
      }
      if (
        input.entryId !== undefined &&
        (typeof input.entryId !== "string" || input.entryId.trim().length === 0)
      ) {
        throw new InvalidMemoryInputError("Memory entry ID must not be empty.");
      }

      const entryId = input.entryId?.trim();
      const rawTitle = (input.title ?? "").trim();
      const rawContent = input.content.trim();
      const authorId = input.authorId.trim();
      const authorLogin = input.authorLogin.trim();
      const sourceSessionId =
        input.sourceSessionId !== undefined && input.sourceSessionId.trim().length > 0
          ? input.sourceSessionId.trim()
          : null;
      const sourceRunId =
        input.sourceRunId !== undefined && input.sourceRunId.trim().length > 0
          ? input.sourceRunId.trim()
          : null;
      const requestId =
        input.requestId !== undefined && input.requestId.trim().length > 0
          ? input.requestId.trim()
          : null;

      // Compute cryptographic fingerprint on raw input BEFORE redaction so changed secrets
      // conflict even when redacted text would look identical, without retaining raw secrets.
      const requestFingerprint = computeWriteFingerprint({
        ...(entryId !== undefined ? { entryId } : {}),
        title: rawTitle,
        content: rawContent,
        authorId,
        authorLogin,
        sourceSessionId,
      });

      // Fail-closed redaction before any write commit.
      const redactedTitle = rawTitle.length > 0 ? redactor.redactForStorage(rawTitle) : "";
      const redactedContent = redactor.redactForStorage(rawContent);

      const prepared: PreparedMemoryWrite = {
        id: entryId ?? randomUUID(),
        ...(entryId !== undefined ? { entryId } : {}),
        title: redactedTitle,
        content: redactedContent,
        authorId,
        authorLogin,
        sourceSessionId,
        sourceRunId,
        requestId,
        requestFingerprint,
        now: new Date().toISOString(),
      };

      return backend.write(prepared, writeOptions?.beforeCommit);
    },

    async dispose(): Promise<void> {
      await backend.dispose();
    },
  };
}
