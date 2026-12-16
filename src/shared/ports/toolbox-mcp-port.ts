import type { GithubRepoId, GithubUserId, SessionId } from '../schemas.js';

export type ToolboxReadToolName =
  | 'list_sessions'
  | 'get_session_events'
  | 'search_sessions_lexical'
  | 'search_memory_lexical'
  | 'query_readonly_views';

export type ToolboxWriteToolName = 'save_memory' | 'update_memory' | 'archive_memory';

export type ToolboxToolName = ToolboxReadToolName | ToolboxWriteToolName;

export interface ToolboxInvokeContext {
  readonly actorUserId: GithubUserId;
  readonly sessionId: SessionId;
  readonly githubRepoId: GithubRepoId;
  readonly expectedGeneration: number;
  readonly instanceEpoch: number;
  readonly allowedRepoIds: readonly GithubRepoId[];
  readonly hasFullInstanceRepoAccess: boolean;
}

export interface ToolboxHealthStatus {
  readonly healthy: boolean;
  readonly readChildRunning: boolean;
  readonly writeChildRunning: boolean;
  readonly binarySha256Verified: boolean;
  readonly checkedAt: string;
  readonly detail?: string;
}

export interface ToolboxMcpPort {
  verifyBinaryIntegrity(): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
  checkHealth(): Promise<ToolboxHealthStatus>;
  invokeTool<TResult = unknown>(
    toolName: ToolboxToolName,
    args: Readonly<Record<string, unknown>>,
    context: ToolboxInvokeContext,
  ): Promise<TResult>;
}
