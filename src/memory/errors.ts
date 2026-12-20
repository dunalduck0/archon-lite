export { RedactionError } from "../redaction/index.ts";

export class MemoryNotFoundError extends Error {
  readonly entryId: string;

  constructor(entryId: string) {
    super(`Memory entry "${entryId}" was not found.`);
    this.name = "MemoryNotFoundError";
    this.entryId = entryId;
  }
}

export class InvalidMemoryInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidMemoryInputError";
  }
}

export class DuplicateMemoryRequestConflictError extends Error {
  readonly sourceRunId: string;
  readonly requestId: string;
  readonly existingEntryId: string;

  constructor(sourceRunId: string, requestId: string, existingEntryId: string) {
    super(
      `Memory write request "${requestId}" for run "${sourceRunId}" already exists with different content.`,
    );
    this.name = "DuplicateMemoryRequestConflictError";
    this.sourceRunId = sourceRunId;
    this.requestId = requestId;
    this.existingEntryId = existingEntryId;
  }
}
