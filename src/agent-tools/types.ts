import type { MemoryStore } from "../memory/index.ts";
import type { Redactor } from "../redaction/index.ts";
import type { DurableSessionStore } from "../sessions/index.ts";

export type AgentToolName =
  | "sessions.search"
  | "sessions.query"
  | "sessions.read"
  | "sessions.write"
  | "memory.search"
  | "memory.query"
  | "memory.read"
  | "memory.write";

export interface AgentRunContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly authorId: string;
  readonly authorLogin: string;
}

export interface BoundAgentTool {
  readonly name: AgentToolName;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export interface AgentToolsOptions {
  readonly sessions: DurableSessionStore;
  readonly memory: MemoryStore;
  readonly redactor?: Redactor;
}

export interface AgentTools {
  createToolSet(context: AgentRunContext): readonly BoundAgentTool[];
  invokeTool(
    context: AgentRunContext,
    toolName: string,
    args: unknown,
  ): Promise<unknown>;
}
