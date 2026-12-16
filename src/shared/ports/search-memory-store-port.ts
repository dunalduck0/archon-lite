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

export interface CreateMemoryInput {
  readonly githubRepoId: GithubRepoId | null;
  readonly sessionId: SessionId | null;
  readonly title: string;
  readonly content: string;
  readonly actorUserId: GithubUserId | null;
}

export interface EditMemoryInput {
  readonly memoryId: string;
  readonly title?: string;
  readonly content: string;
  readonly actorUserId: GithubUserId | null;
  readonly reason?: string;
}

export interface SearchableSessionEventViewRow {
  readonly sessionId: SessionId;
  readonly seq: number;
  readonly eventType: string;
  readonly actorUserId: GithubUserId | null;
  readonly redactedText: string;
  readonly githubRepoId: GithubRepoId;
  readonly createdAt: string;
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
}

export interface VectorQueryFilter {
  readonly queryVector: readonly number[];
  readonly activeEmbeddingProfile: string;
  readonly limit: number;
  readonly repoAccessScope: RepoAccessScope;
  readonly includeCandidates?: boolean;
  readonly sessionId?: SessionId;
}

export interface PendingEmbeddingRow {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  readonly content: string;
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
  /**
   * Bounded, redacted, repo-filtered read exclusively through the
   * `archon_search_mcp_ro` safe view `v_session_events` (never exposing
   * raw `payload_jsonb` or `user_credentials`).
   * `allowedRepoIds` is mandatory; passing an empty array fails closed (returns zero rows).
   */
  readSearchableSessionEvents(
    sessionId: SessionId,
    afterSeq: number,
    limit: number,
    allowedRepoIds: readonly GithubRepoId[],
  ): Promise<readonly SearchableSessionEventViewRow[]>;
  createMemory(input: CreateMemoryInput): Promise<MemoryRecord>;
  getMemory(memoryId: string): Promise<MemoryRecord | null>;
  editMemory(input: EditMemoryInput): Promise<MemoryRecord>;
  listMemoryRevisions(memoryId: string): Promise<readonly MemoryRevisionRecord[]>;
  approveMemory(memoryId: string, humanActorUserId: GithubUserId): Promise<MemoryRecord>;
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
  storeEmbeddingVector(input: {
    readonly corpus: EmbeddingCorpus;
    readonly id: string;
    readonly embeddingProfile: string;
    readonly vector: readonly number[];
  }): Promise<void>;
  markEmbeddingState(input: {
    readonly corpus: EmbeddingCorpus;
    readonly id: string;
    readonly state: EmbeddingState;
    readonly embeddingProfile?: string;
    readonly errorMessage?: string;
  }): Promise<void>;
  getEmbeddingCoverageStats(activeProfile: string): Promise<EmbeddingCoverageStats>;
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
}
