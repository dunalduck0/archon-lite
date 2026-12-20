export interface AgentRunContext {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly repository?: string | null;
  readonly worktreePath?: string;
  readonly signal?: AbortSignal;
}

export interface PrRepairContext {
  readonly intentId: string;
  readonly prNumber: number;
  readonly repo: string;
  readonly branch: string;
  readonly headSha: string;
  readonly status: string;
  readonly feedback?: string;
  readonly repairAttempt: number;
}

export interface AgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly parameters: Record<string, unknown>;
  readonly handler: (args: Record<string, unknown>) => Promise<unknown>;
}

export type AgentToolProvider = (
  context: AgentRunContext,
) => readonly AgentToolDefinition[];

export interface ConversationMessage {
  role: "user" | "assistant";
  content: string;
}

export interface RunPromptInput {
  userId: string;
  authorLogin?: string;
  credential?: string;
  sessionId: string;
  runId: string;
  attemptId?: number;
  repository?: string | null;
  worktreePath?: string;
  artifactsDir?: string;
  sdkSessionId?: string;
  prompt: string;
  history: readonly ConversationMessage[];
  answer?: string;
  prRepairContext?: PrRepairContext;
  signal?: AbortSignal;
}
