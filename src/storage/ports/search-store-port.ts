import type {
  EmbeddingState,
  GithubRepoId,
  GithubUserId,
  SessionId,
} from '../../shared/index.js';
import type { RepoAccessScope, RetrievalFilters } from './session-store-port.js';
import type { MemoryStatus } from './memory-store-port.js';

export type EmbeddingCorpus = 'memories' | 'searchable_messages';

export interface LexicalSearchHit {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  readonly sessionId: SessionId | null;
  readonly githubRepoId: GithubRepoId | null;
  readonly sourceRepoIds: readonly GithubRepoId[];
  readonly snippet: string;
  readonly score: number;
  readonly status?: MemoryStatus;
}

export interface VectorSearchHit {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  readonly sessionId: SessionId | null;
  readonly githubRepoId: GithubRepoId | null;
  readonly sourceRepoIds: readonly GithubRepoId[];
  readonly snippet: string;
  readonly cosineSimilarity: number;
  readonly status?: MemoryStatus;
}

/** Repo-filtered agent reads require known source scope and approved memories.
 * Bound both query paths to 100 rows / 64 KiB before returning projections. */
type SearchBounds = RetrievalFilters & {
  readonly limit: number;
  readonly sessionId?: SessionId;
} & (
  | { readonly repoAccessScope: Extract<RepoAccessScope, { mode: 'all_human_shared' }>; readonly includeCandidates?: boolean }
  | { readonly repoAccessScope: Extract<RepoAccessScope, { mode: 'repo_filtered' }>; readonly includeCandidates?: false }
);

export type SearchQueryFilter = SearchBounds & { readonly queryText: string };
export type VectorQueryFilter = SearchBounds & {
  readonly queryVector: readonly number[];
  readonly activeEmbeddingProfile: string;
};

export interface PendingEmbeddingRow {
  readonly corpus: EmbeddingCorpus;
  readonly id: string;
  /** Immutable repo ID (`null` only for genuinely unscoped memories) for live repo-access enforcement before embedding. */
  readonly githubRepoId: GithubRepoId | null;
  readonly sourceRepoIds: readonly GithubRepoId[];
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

export interface SearchStorePort {
  searchSearchableMessagesLexical(filter: SearchQueryFilter): Promise<readonly LexicalSearchHit[]>;
  searchMemoriesLexical(filter: SearchQueryFilter): Promise<readonly LexicalSearchHit[]>;
  searchSearchableMessagesVector(filter: VectorQueryFilter): Promise<readonly VectorSearchHit[]>;
  searchMemoriesVector(filter: VectorQueryFilter): Promise<readonly VectorSearchHit[]>;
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
    readonly embeddingProfile: string;
    readonly embeddingActorUserId: GithubUserId | null;
    readonly errorMessage?: string;
  }): Promise<boolean>;
  getEmbeddingCoverageStats(activeProfile: string): Promise<EmbeddingCoverageStats>;
}
