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

export interface Conversation {
  /** The SDK session ID; pass it as `resumeId` to continue this conversation later. */
  readonly id: string;
  /** True when this conversation continues the one named by `resumeId`. */
  readonly resumed: boolean;
  /** Sends one prompt; calls onDelta with each piece of reply text; resolves with the final text. */
  send(prompt: string, onDelta: (text: string) => void): Promise<string>;
}

/** Whose Copilot credentials a conversation runs on (A-21). The token is never logged, stored or returned. */
export interface AgentUser {
  githubId: number;
  token: string;
}

export interface OpenOptions {
  /**
   * Continue this earlier conversation. If it cannot be continued for a reason other than
   * sign-in or the network, a fresh conversation opens with `resumed: false`; sign-in and
   * network failures reject, so a later open can retry the resume.
   */
  resumeId?: string;
  /** The conversation runs only on this user's client, made from this token. */
  user: AgentUser;
}

export interface Agent {
  openConversation(options: OpenOptions): Promise<Conversation>;
  close(): Promise<void>;
}
