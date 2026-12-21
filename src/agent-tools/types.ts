import type { GitHubObservationClient, GitHubWriteClient } from "../github/index.ts";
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
  | "memory.write"
  | "workspace.readFile"
  | "workspace.writeFile"
  | "workspace.writeArtifact"
  | "workspace.runCommand"
  | "github.pushBranch"
  | "github.openPullRequest"
  | "github.getPullRequestStatus"
  | "github.mergePullRequest"
  | "github.replyToPullRequest"
  | "sessions.block";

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

export interface DevContainerRunRequest {
  readonly runId: string;
  readonly worktreePath: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface DevContainerRunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly aborted: boolean;
  readonly containerName: string;
}

export interface DevContainerRunner {
  readonly kind: "docker" | "standin";
  runCommand(request: DevContainerRunRequest): Promise<DevContainerRunResult>;
  cleanupOrphanContainers?(): Promise<readonly string[]>;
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
  readonly github?: GitHubWriteClient & Partial<GitHubObservationClient>;
  readonly redactor?: Redactor;
  readonly devContainerRunner?: DevContainerRunner;
  readonly maxCommandTimeoutMs?: number;
  readonly assertWritable?: () => void;
}

export interface AgentTools {
  createToolSet(context: AgentRunContext): readonly BoundAgentTool[];
  invokeTool(
    context: AgentRunContext,
    toolName: string,
    args: unknown,
  ): Promise<unknown>;
}
