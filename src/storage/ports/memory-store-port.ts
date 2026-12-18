import type {
  EmbeddingState,
  GithubRepoId,
  GithubUserId,
  SessionId,
} from '../../shared/index.js';
import type { AuditLogEntryInput } from './session-store-port.js';

export type MemoryStatus = 'candidate' | 'approved' | 'archived' | 'remediated';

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

export interface MemoryWriteAuthorization {
  readonly actorUserId: GithubUserId;
  readonly source: 'human_ui' | 'agent_sdk';
  readonly sessionId?: SessionId;
}

export interface CreateMemoryInput {
  readonly githubRepoId: GithubRepoId | null;
  readonly sessionId: SessionId | null;
  readonly title: string;
  readonly content: string;
  readonly actorUserId: GithubUserId | null;
  readonly writeAuthorization: MemoryWriteAuthorization & { readonly source: 'human_ui' };
}

export interface EditMemoryInput {
  readonly memoryId: string;
  readonly title?: string;
  readonly content: string;
  readonly actorUserId: GithubUserId | null;
  readonly writeAuthorization: MemoryWriteAuthorization & { readonly source: 'human_ui' };
  readonly reason?: string;
}

export interface CandidateTurn extends MemoryWriteAuthorization {
  readonly source: 'agent_sdk';
  readonly sessionId: SessionId;
  readonly expectedGeneration: number;
  readonly instanceEpoch: number;
}

type ScopedCandidate = CandidateTurn & {
  readonly memoryId: string;
  readonly allowedRepoIds: readonly GithubRepoId[];
};

/** Agent writes return metadata only, never an unapproved body. */
type CandidateReceipt = Pick<MemoryRecord, 'memoryId' | 'revision' | 'status'>;

export interface MemoryStorePort {
  saveCandidate(input: CandidateTurn & {
    readonly githubRepoId: GithubRepoId;
    readonly title: string;
    readonly content: string;
  }): Promise<CandidateReceipt>;
  updateCandidate(input: ScopedCandidate & {
    readonly title?: string;
    readonly content: string;
    readonly reason?: string;
  }): Promise<CandidateReceipt>;
  archiveCandidate(input: ScopedCandidate & { readonly reason: string }): Promise<CandidateReceipt>;
  listMemories(limit: number, offset: number): Promise<readonly MemoryRecord[]>;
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
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
}
