import type {
  EmbeddingState,
  GithubRepoId,
  GithubUserId,
  SessionId,
} from '../schemas.js';
import type { AuditLogEntryInput } from './session-store-port.js';

export type MemoryStatus = 'candidate' | 'approved' | 'archived' | 'remediated';
export type EmbeddingCorpus = 'memories' | 'searchable_messages';

export interface MemoryRecord {
  readonly memoryId: string;
  readonly githubRepoId: GithubRepoId | null;
  readonly sessionId: SessionId | null;
  readonly title: string;
  readonly content: string;
  readonly status: MemoryStatus;
  readonly revision: number;
  readonly approvalDigest: string;
  readonly createdByUserId: GithubUserId | null;
  readonly approvedByUserId: GithubUserId | null;
  readonly embeddingProfile: string | null;
  readonly embeddingActorUserId: GithubUserId | null;
  readonly embeddingState: EmbeddingState;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemoryRevisionRecord {
  readonly revisionId: string;
  readonly memoryId: string;
  readonly version: number;
  readonly content: string;
  readonly status: MemoryStatus;
  readonly actorUserId: GithubUserId | null;
  readonly reason?: string;
  readonly createdAt: string;
}

/**
 * Explicit actor provenance attached to memory writes:
 * - `human_ui`: direct authenticated allowlisted human mutation via http-web-api -> search-memory.
 * - `agent_mcp`: storage/audit parity for agent-originated candidate writes (live agent writes
 *   route via `toolbox-mcp` `pg_memory_rw` transactional functions).
 */
export interface MemoryWriteAuthorization {
  readonly actorUserId: GithubUserId;
  readonly source: 'human_ui' | 'agent_mcp';
  readonly sessionId?: SessionId;
}

export interface CreateMemoryInput {
  readonly githubRepoId: GithubRepoId | null;
  readonly sessionId: SessionId | null;
  readonly title: string;
  readonly content: string;
  readonly actorUserId: GithubUserId | null;
  readonly writeAuthorization: MemoryWriteAuthorization;
}

export interface EditMemoryInput {
  readonly memoryId: string;
  readonly title?: string;
  readonly content: string;
  readonly actorUserId: GithubUserId | null;
  readonly writeAuthorization: MemoryWriteAuthorization;
  readonly reason?: string;
}

export interface LexicalSearchHit {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  readonly sessionId: SessionId | null;
  readonly githubRepoId: GithubRepoId | null;
  readonly snippet: string;
  readonly score: number;
  readonly status?: MemoryStatus;
}

export interface VectorSearchHit {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  readonly sessionId: SessionId | null;
  readonly githubRepoId: GithubRepoId | null;
  readonly snippet: string;
  readonly cosineSimilarity: number;
  readonly status?: MemoryStatus;
}

/**
 * Explicit repository authorization scope for search queries.
 * - `all_human_shared`: explicitly allowed ONLY for authenticated allowlisted human readers.
 * - `repo_filtered`: required for agent/MCP callers and multi-repo retrieval; an empty
 *   `allowedRepoIds` array fails closed and returns zero rows.
 */
export type RepoAccessScope =
  | { readonly mode: 'all_human_shared' }
  | { readonly mode: 'repo_filtered'; readonly allowedRepoIds: readonly GithubRepoId[] };

export interface SearchQueryFilter {
  readonly queryText: string;
  readonly limit: number;
  readonly repoAccessScope: RepoAccessScope;
  readonly includeCandidates?: boolean;
  readonly sessionId?: SessionId;
  readonly actor?: string;
  readonly repo?: string;
  readonly status?: string;
  readonly since?: string;
  readonly until?: string;
}

export interface VectorQueryFilter {
  readonly queryVector: readonly number[];
  readonly activeEmbeddingProfile: string;
  readonly limit: number;
  readonly repoAccessScope: RepoAccessScope;
  readonly includeCandidates?: boolean;
  readonly sessionId?: SessionId;
  readonly actor?: string;
  readonly repo?: string;
  readonly status?: string;
  readonly since?: string;
  readonly until?: string;
}

export interface PendingEmbeddingRow {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  /** Immutable repo ID (`null` only for genuinely unscoped memories) for live repo-access enforcement before embedding. */
  readonly githubRepoId: GithubRepoId | null;
  readonly content: string;
  /** Content digest at claim time; echoed back as `expectedContentHash` to prevent stale write-backs after concurrent edits. */
  readonly contentHash: string;
  readonly embeddingActorUserId: GithubUserId | null;
  readonly embeddingProfile: string | null;
}

export interface EmbeddingCoverageStats {
  readonly activeProfile: string;
  readonly eligibleTotal: number;
  readonly embeddedCount: number;
  readonly pendingCount: number;
  readonly failedCount: number;
  readonly skippedUnattributedCount: number;
}

export interface SearchMemoryStorePort {
  searchSearchableMessagesLexical(filter: SearchQueryFilter): Promise<readonly LexicalSearchHit[]>;
  searchMemoriesLexical(filter: SearchQueryFilter): Promise<readonly LexicalSearchHit[]>;
  searchSearchableMessagesVector(filter: VectorQueryFilter): Promise<readonly VectorSearchHit[]>;
  searchMemoriesVector(filter: VectorQueryFilter): Promise<readonly VectorSearchHit[]>;
  createMemory(input: CreateMemoryInput): Promise<MemoryRecord>;
  getMemory(memoryId: string): Promise<MemoryRecord | null>;
  editMemory(input: EditMemoryInput): Promise<MemoryRecord>;
  listMemoryRevisions(memoryId: string): Promise<readonly MemoryRevisionRecord[]>;
  approveMemory(
    memoryId: string,
    humanActorUserId: GithubUserId,
    expectedApprovalDigest: string,
  ): Promise<MemoryRecord>;
  archiveMemory(memoryId: string, actorUserId: GithubUserId): Promise<MemoryRecord>;
  remediateSecretMemory(
    memoryId: string,
    humanActorUserId: GithubUserId,
    redactedContent: string,
    reason: string,
  ): Promise<MemoryRecord>;
  claimPendingEmbeddingRows(
    activeProfile: string,
    limit: number,
  ): Promise<readonly PendingEmbeddingRow[]>;
  /**
   * Writes an embedding vector only if the row's current content hash still matches
   * `expectedContentHash`. Returns `true` if written, `false` if rejected as stale.
   */
  storeEmbeddingVector(input: {
    readonly corpus: EmbeddingCorpus;
    readonly id: string;
    readonly embeddingProfile: string;
    readonly expectedContentHash: string;
    readonly vector: readonly number[];
  }): Promise<boolean>;
  /**
   * Transitions embedding state only if the row's current content hash still matches
   * `expectedContentHash`. Returns `true` if applied, `false` if rejected as stale.
   */
  markEmbeddingState(input: {
    readonly corpus: EmbeddingCorpus;
    readonly id: string;
    readonly state: EmbeddingState;
    readonly expectedContentHash: string;
    readonly embeddingProfile?: string;
    readonly errorMessage?: string;
  }): Promise<boolean>;
  getEmbeddingCoverageStats(activeProfile: string): Promise<EmbeddingCoverageStats>;
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
}
