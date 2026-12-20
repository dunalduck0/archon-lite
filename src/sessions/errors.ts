import type { RunStatus } from "./types.ts";

export { RedactionError } from "../redaction/index.ts";

export class SessionNotFoundError extends Error {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(`Session "${sessionId}" was not found.`);
    this.name = "SessionNotFoundError";
    this.sessionId = sessionId;
  }
}

export class RunNotFoundError extends Error {
  readonly sessionId: string;
  readonly runId: string;

  constructor(sessionId: string, runId: string) {
    super(`Run "${runId}" was not found in session "${sessionId}".`);
    this.name = "RunNotFoundError";
    this.sessionId = sessionId;
    this.runId = runId;
  }
}

export class InvalidPromptError extends Error {
  constructor(message = "Prompt must not be empty.") {
    super(message);
    this.name = "InvalidPromptError";
  }
}

export class DuplicateRequestConflictError extends Error {
  readonly sessionId: string;
  readonly requestId: string;
  readonly existingRunId: string;

  constructor(sessionId: string, requestId: string, existingRunId: string) {
    super(
      `Request "${requestId}" in session "${sessionId}" already exists with different prompt content.`,
    );
    this.name = "DuplicateRequestConflictError";
    this.sessionId = sessionId;
    this.requestId = requestId;
    this.existingRunId = existingRunId;
  }
}

export type RunTransitionAction = "stop" | "resume" | "answer";

export class InvalidRunTransitionError extends Error {
  readonly sessionId: string;
  readonly runId: string;
  readonly action: RunTransitionAction;
  readonly currentStatus: RunStatus;

  constructor(
    sessionId: string,
    runId: string,
    action: RunTransitionAction,
    currentStatus: RunStatus,
  ) {
    super(
      `Cannot ${action} run "${runId}" in session "${sessionId}" while status is "${currentStatus}".`,
    );
    this.name = "InvalidRunTransitionError";
    this.sessionId = sessionId;
    this.runId = runId;
    this.action = action;
    this.currentStatus = currentStatus;
  }
}

export class TurnOwnershipError extends Error {
  readonly sessionId: string;
  readonly actorId: string;
  readonly turnHolderId: string;

  constructor(sessionId: string, actorId: string, turnHolderId: string) {
    super(`Only the current turn holder may submit prompts in session "${sessionId}".`);
    this.name = "TurnOwnershipError";
    this.sessionId = sessionId;
    this.actorId = actorId;
    this.turnHolderId = turnHolderId;
  }
}

export class RunOwnershipError extends Error {
  readonly sessionId: string;
  readonly runId: string;
  readonly action: RunTransitionAction;
  readonly actorId: string;
  readonly authorId: string;

  constructor(
    sessionId: string,
    runId: string,
    action: RunTransitionAction,
    actorId: string,
    authorId: string,
  ) {
    super(`Only the original submitter may ${action} run "${runId}" in session "${sessionId}".`);
    this.name = "RunOwnershipError";
    this.sessionId = sessionId;
    this.runId = runId;
    this.action = action;
    this.actorId = actorId;
    this.authorId = authorId;
  }
}

export class StaleAttemptError extends Error {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly currentAttemptId: number;

  constructor(sessionId: string, runId: string, attemptId: number, currentAttemptId: number) {
    super(
      `Attempt ${attemptId} for run "${runId}" in session "${sessionId}" is stale (current attempt: ${currentAttemptId}).`,
    );
    this.name = "StaleAttemptError";
    this.sessionId = sessionId;
    this.runId = runId;
    this.attemptId = attemptId;
    this.currentAttemptId = currentAttemptId;
  }
}

export class InvalidSessionQueryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidSessionQueryError";
  }
}
