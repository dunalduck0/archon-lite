export { RedactionError } from "../redaction/index.ts";

export class AgentToolInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentToolInputError";
  }
}

export class AgentToolScopeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AgentToolScopeError";
  }
}

export class DevContainerStartupError extends Error {
  readonly nextAction: string;

  constructor(
    message: string,
    options?: { readonly nextAction?: string; readonly cause?: unknown },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "DevContainerStartupError";
    this.nextAction =
      options?.nextAction ??
      "Verify Docker is running and the configured dev container image is available, then retry or start a new run.";
  }
}
