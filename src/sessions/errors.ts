import type { RunStatus } from "./types.ts";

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
