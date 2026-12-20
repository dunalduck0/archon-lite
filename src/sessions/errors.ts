export class SessionNotFoundError extends Error {
  readonly sessionId: string;

  constructor(sessionId: string) {
    super(`Session "${sessionId}" was not found.`);
    this.name = "SessionNotFoundError";
    this.sessionId = sessionId;
  }
}

export class InvalidPromptError extends Error {
  constructor(message = "Prompt must not be empty.") {
    super(message);
    this.name = "InvalidPromptError";
  }
}
