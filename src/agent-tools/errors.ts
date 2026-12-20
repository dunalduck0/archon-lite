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
