import type {
  GenerationLease,
  GithubRepoId,
  GithubUserId,
  ReviewInputManifest,
  ReviewerAttestation,
  SessionId,
} from '../schemas.js';
import type { AuthenticatedBrowserSession } from './auth-web-port.js';

export interface SessionRecord {
  readonly sessionId: SessionId;
  readonly title: string;
  readonly githubRepoId: GithubRepoId;
  readonly repoFullName: string;
  readonly baseBranch: string;
  readonly createdByUserId: GithubUserId;
  readonly currentGeneration: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

/**
 * Explicit repository authorization scope for session event and search queries.
 * - `all_human_shared`: explicitly allowed ONLY for authenticated allowlisted human readers.
 * - `repo_filtered`: required for agent callers and multi-repo retrieval/handoff; an empty
 *   `allowedRepoIds` array fails closed and returns zero rows.
 */
export type RepoAccessScope =
  | { readonly mode: 'all_human_shared' }
  | { readonly mode: 'repo_filtered'; readonly allowedRepoIds: readonly GithubRepoId[] };

export interface CreateSessionInput {
  readonly githubLogin?: string;
  readonly displayName?: string;
  readonly sessionId?: SessionId;
  readonly title: string;
  readonly githubRepoId: GithubRepoId;
  readonly repoFullName: string;
  readonly baseBranch: string;
  readonly createdByUserId: GithubUserId;
}

export interface SessionEventRecord {
  readonly sessionId: SessionId;
  readonly seq: number;
  readonly eventType: string;
  readonly actorUserId: GithubUserId | null;
  readonly redactedText: string;
  readonly sourceRepoIds: readonly GithubRepoId[];
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

export interface AppendSessionEventInput {
  readonly lease?: GenerationLease;
  readonly candidateDerived?: boolean;
  readonly sessionId: SessionId;
  readonly eventType: string;
  readonly actorUserId: GithubUserId | null;
  readonly text: string;
  readonly sourceRepoIds: readonly GithubRepoId[];
  readonly metadata?: Readonly<Record<string, unknown>>;
  readonly indexForSearch?: boolean;
}

export interface RecoveryModeState {
  readonly recoveryMode: boolean;
  readonly instanceEpoch: number;
  readonly restoreEpoch: number;
  readonly authEpoch: number;
  readonly reason?: string;
  readonly updatedAt: string;
}

export type RecoveryExitReauthorization = Pick<AuthenticatedBrowserSession, 'browserSessionId' | 'authEpoch'>;

export interface RetrievalFilters {
  readonly actor?: string;
  readonly repo?: string;
  readonly status?: string;
  readonly since?: string;
  readonly until?: string;
}

export interface AgentReadScope {
  readonly actorUserId: GithubUserId;
  readonly allowedRepoIds: readonly GithubRepoId[];
  readonly limit: number;
}

export interface AgentSessionSummary {
  readonly sessionId: SessionId;
  readonly githubRepoId: GithubRepoId;
  readonly redactedTitle: string;
  readonly status: string;
  readonly updatedAt: string;
}

export type AgentSessionEvent = Pick<SessionEventRecord,
  'sessionId' | 'seq' | 'eventType' | 'actorUserId' | 'redactedText' | 'sourceRepoIds' | 'createdAt'
>;

export type PublishOperationStatus =
  | 'review_queued'
  | 'review_passed'
  | 'review_blocked'
  | 'approved'
  | 'dispatched'
  | 'confirmed'
  | 'uncertain'
  | 'failed';

export interface PublishOperationRecord {
  readonly opId: string;
  readonly sessionId: SessionId;
  readonly generation: number;
  readonly actorUserId: GithubUserId;
  readonly status: PublishOperationStatus;
  readonly manifestId?: string;
  readonly targetBranch: string;
  readonly baseSha: string;
  readonly expectedFeatureSha?: string;
  readonly overrideReason?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditLogEntryInput {
  readonly actorUserId: GithubUserId | null;
  readonly action: string;
  readonly sessionId?: SessionId;
  readonly targetType?: string;
  readonly targetId?: string;
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface AdmitAutonomousTurnInput {
  readonly attempt: number;
  readonly sessionId: SessionId;
  readonly actorUserId: GithubUserId;
  readonly deliveryKey: string;
  readonly budgetCost?: number;
  readonly maxCausalBudget: number;
}

export interface AdmitAutonomousTurnResult {
  readonly admitted: boolean;
  readonly duplicate: boolean;
  readonly lease?: GenerationLease;
  readonly remainingBudget: number;
}

export interface SessionStorePort {
  createSession(input: CreateSessionInput): Promise<SessionRecord>;
  listSessions(options?: {
    readonly limit?: number;
    readonly offset?: number;
    readonly githubRepoId?: GithubRepoId;
  }): Promise<readonly SessionRecord[]>;
  /** Agent projections: snapshot-local source scope and clean turns only.
   * Empty scope yields no rows. Bound values before materializing, max 100 rows / 64 KiB. */
  listAgentSessions(input: AgentReadScope & RetrievalFilters & {
    readonly cursor?: string;
  }): Promise<{ readonly sessions: readonly AgentSessionSummary[]; readonly nextCursor?: string }>;
  getAgentSessionEvents(input: AgentReadScope & {
    readonly sessionId: SessionId;
    readonly afterSeq: number;
  }): Promise<readonly AgentSessionEvent[]>;
  /** Inventory for live checks only, never an authorization decision or SDK projection. */
  listInstanceRepoIds(): Promise<readonly GithubRepoId[]>;
  appendSessionEvent(input: AppendSessionEventInput): Promise<SessionEventRecord>;
  readSessionEvents(
    sessionId: SessionId,
    afterSeq: number,
    limit: number,
    repoAccessScope: RepoAccessScope,
  ): Promise<readonly SessionEventRecord[]>;
  acquireGenerationLease(
    sessionId: SessionId,
    holderUserId: GithubUserId,
  ): Promise<GenerationLease>;
  checkGenerationLease(sessionId: SessionId, expectedGeneration: number): Promise<boolean>;
  taintTurn(lease: GenerationLease): Promise<void>;
  finalizeCleanTurn(lease: GenerationLease): Promise<void>;
  bumpGenerationLease(
    sessionId: SessionId,
    actorUserId: GithubUserId,
    reason?: string,
  ): Promise<GenerationLease>;
  saveReviewInputManifest(manifest: ReviewInputManifest): Promise<void>;
  saveReviewerAttestation(attestation: ReviewerAttestation): Promise<void>;
  getRecoveryModeState(): Promise<RecoveryModeState>;
  exitRecoveryMode(
    actorUserId: GithubUserId,
    reconciliationNote: string,
    reauthorization: RecoveryExitReauthorization,
  ): Promise<RecoveryModeState>;
  journalPublishOperation(
    op: Omit<PublishOperationRecord, 'createdAt' | 'updatedAt'>,
    /** Required only for approval, supplied by the authenticated human request. */
    approverUserId?: GithubUserId,
  ): Promise<PublishOperationRecord>;
  readPublishOperation(opId: string): Promise<PublishOperationRecord | null>;
  appendAuditLog(entry: AuditLogEntryInput): Promise<void>;
  admitAutonomousTurnWithBudget(
    input: AdmitAutonomousTurnInput,
  ): Promise<AdmitAutonomousTurnResult>;
}
