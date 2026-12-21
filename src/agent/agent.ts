// C-04 SDK adapter interface. Sessions depends only on this module; the real
// adapter lives in copilot.ts and the offline stand-in in test/support/.

export type AgentErrorCategory = "not-signed-in" | "network" | "model" | "unavailable";

const SAFE_TYPE_NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;

/** The class name of a thrown value, safe to log; never its message. */
export function errorTypeName(error: unknown): string {
  if (error === null) return "null";
  if (typeof error !== "object" && typeof error !== "function") return typeof error;
  const name: unknown = (error as { constructor?: { name?: unknown } }).constructor?.name;
  return typeof name === "string" && SAFE_TYPE_NAME.test(name) ? name : "Object";
}

/**
 * The only rejection an adapter may produce. It carries a category and the
 * raw error's type name, never the raw message, stack or data.
 */
export class AgentError extends Error {
  readonly category: AgentErrorCategory;
  readonly causeType: string;

  constructor(category: AgentErrorCategory, causeType = "AgentError") {
    super(`Copilot agent failed: ${category}`);
    this.name = "AgentError";
    this.category = category;
    this.causeType = SAFE_TYPE_NAME.test(causeType) ? causeType : "Object";
  }
}

/**
 * What a cancelled conversation's reply rejects with (C-04): the code `cancelled` and nothing
 * else. Separate from AgentError, whose categories are failures a run reports.
 */
export class AgentCancelled extends Error {
  readonly code = "cancelled";

  constructor() {
    super("Copilot agent request cancelled");
    this.name = "AgentCancelled";
  }
}

export interface Conversation {
  /** The SDK session ID; pass it as `resumeId` to continue this conversation later. */
  readonly id: string;
  /** True when this conversation continues the one named by `resumeId`. */
  readonly resumed: boolean;
  /** Sends one prompt; calls onDelta with each piece of reply text; resolves with the final text. */
  send(prompt: string, onDelta: (text: string) => void): Promise<string>;
  /**
   * Ends the conversation at once: aborts the SDK request of a reply in progress, which then
   * rejects with AgentCancelled, and no tool of this conversation is called again. Every later
   * `send` rejects with AgentCancelled. A reply that already settled is unaffected.
   */
  cancel(): void;
}

/** Whose Copilot credentials a conversation runs on (A-21). The token is never logged, stored or returned. */
export interface AgentUser {
  githubId: number;
  token: string;
}

/**
 * A tool the agent may call (C-04, C-13): a name, a description, its arguments as a JSON Schema
 * object, and what calling it does. `run` resolves with the text the model gets; an adapter turns
 * a rejection into the fixed "Tool failed." and never passes the error on.
 */
export interface AgentTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  run(args: unknown): Promise<string>;
}

/** What the model gets when a tool's `run` rejects or returns something other than text. */
export const TOOL_FAILED = "Tool failed.";

export interface OpenOptions {
  /**
   * Continue this earlier conversation. If it cannot be continued for a reason other than
   * sign-in or the network, a fresh conversation opens with `resumed: false`; sign-in and
   * network failures reject, so a later open can retry the resume.
   */
  resumeId?: string;
  /** The conversation runs only on this user's client, made from this token. */
  user: AgentUser;
  /**
   * The only tools the agent has (A-02), registered again on every open, resumes included.
   * Absent or empty: chat only, with no tool at all.
   */
  tools?: AgentTool[];
}

export interface Agent {
  openConversation(options: OpenOptions): Promise<Conversation>;
  close(): Promise<void>;
}
