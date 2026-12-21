import type { CopilotAdapter } from "../copilot-adapter/index.ts";
import type {
  GitHubObservationClient,
  PullRequestCiStatus,
  PullRequestDisplayState,
  PullRequestStatus,
} from "../github/index.ts";
import type { IdentityStore } from "../identity/index.ts";
import type { Redactor } from "../redaction/index.ts";

export type RunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "stopped"
  | "blocked"
  | "finished"
  | "failed";

export interface SessionActor {
  readonly githubId: string;
  readonly login: string;
  readonly avatarUrl?: string;
}

export interface SessionMemberInfo {
  readonly githubId: string;
  readonly login: string;
  readonly avatarUrl: string;
}

export type SessionSortField = "updated" | "created" | "title";
export type SessionSortDir = "asc" | "desc";

export interface ListSessionsQuery {
  readonly creator?: string;
  readonly participant?: string;
  readonly sort?: SessionSortField;
  readonly dir?: SessionSortDir;
}

export type TurnKind = "message" | "agent_note";

export interface TurnSnapshot {
  id: string;
  role: "user" | "assistant";
  kind?: TurnKind;
  content: string;
  authorId: string;
  authorLogin: string;
  runId?: string;
  requestId?: string;
  createdAt: string;
}

export interface PersistedTurnRecord extends TurnSnapshot {
  requestFingerprint?: string;
}

export interface PendingQuestion {
  id: string;
  prompt: string;
  askedAt: string;
}

export type WaitingReason = "question" | "pr";

export interface PullRequestRecord {
  intentId: string;
  sessionId: string;
  runId: string;
  repo: string;
  branch: string;
  prNumber: number | null;
  url: string | null;
  title: string;
  headSha: string;
  status: PullRequestStatus;
  prState?: PullRequestDisplayState;
  ciStatus?: PullRequestCiStatus;
  repairAttempts: number;
  createdByGithubId: string;
  createdByLogin?: string;
  lastFeedbackKey?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RecordPrIntentInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly intentId: string;
  readonly repo: string;
  readonly branch: string;
  readonly title: string;
  readonly headSha: string;
}

export interface UpdatePrIntentInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly intentId: string;
  readonly prNumber?: number | null;
  readonly url?: string | null;
  readonly title?: string;
  readonly headSha?: string;
  readonly status?: PullRequestStatus;
  readonly prState?: PullRequestDisplayState;
  readonly ciStatus?: PullRequestCiStatus;
}

export interface RunGitHubContext {
  readonly authorId: string;
  readonly authorLogin: string;
  readonly githubToken: string;
  readonly repository: string | null;
  readonly worktreePath?: string;
}

export interface RunSnapshot {
  id: string;
  sessionId: string;
  authorId: string;
  authorLogin: string;
  prompt: string;
  requestId?: string;
  userTurnId: string;
  assistantTurnId: string;
  status: RunStatus;
  attemptId: number;
  worktreePath?: string;
  sdkSessionId?: string;
  waitingReason?: WaitingReason;
  waitingPrIntentId?: string;
  waitingMessage?: string;
  pendingQuestion?: PendingQuestion;
  answer?: string;
  errorMessage?: string;
  lastConfirmedStep?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

export type ArtifactViewKind = "markdown" | "html" | "code" | "image" | "other";

export interface SessionArtifactEntry {
  readonly virtualPath: string;
  readonly originalPath: string;
  readonly name: string;
  readonly kind: ArtifactViewKind;
  readonly viewable: boolean;
  readonly contentType: string;
  readonly size: number;
  readonly runId: string;
  readonly sdkSessionId: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly modifiedAt: string;
}

export interface ResolvedSessionArtifact {
  readonly entry: SessionArtifactEntry;
  readonly content: Buffer;
  readonly text?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  repository: string | null;
  creatorId: string;
  creatorLogin: string;
  turnHolderId: string;
  turnHolderLogin: string;
  participants: SessionMemberInfo[];
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  activeRunStatus?: RunStatus;
  pullRequests?: PullRequestRecord[];
}

export interface SessionSnapshot {
  id: string;
  title: string;
  repository: string | null;
  creatorId: string;
  creatorLogin: string;
  turnHolderId: string;
  turnHolderLogin: string;
  participants: SessionMemberInfo[];
  createdAt: string;
  updatedAt: string;
  lastEventSeq: number;
  turns: TurnSnapshot[];
  runs: RunSnapshot[];
  pullRequests?: PullRequestRecord[];
}

export interface CreateSessionInput {
  title?: string;
  repository?: string | null;
}

export interface SearchSessionsOptions {
  readonly limit?: number;
}

export interface SessionSearchMatch {
  readonly sessionId: string;
  readonly title: string;
  readonly repository: string | null;
  readonly turnId?: string;
  readonly turnKind?: TurnKind;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly excerpt: string;
  readonly createdAt: string;
}

export interface QuerySessionsFilters {
  readonly status?: RunStatus;
  readonly creatorId?: string;
  readonly participantId?: string;
  readonly createdAfter?: string;
  readonly createdBefore?: string;
  readonly repository?: string | null;
}

export interface QuerySessionsOptions {
  readonly limit?: number;
}

export interface ReadSessionSliceOptions {
  readonly offset?: number;
  readonly limit?: number;
}

export interface SessionSlice {
  readonly session: SessionSummary;
  readonly totalTurns: number;
  readonly offset: number;
  readonly limit: number;
  readonly hasMore: boolean;
  readonly turns: TurnSnapshot[];
}

export interface AppendAgentNoteInput {
  readonly sessionId: string;
  readonly runId: string;
  readonly attemptId: number;
  readonly content: string;
  readonly requestId?: string;
}

export interface AppendAgentNoteResult {
  readonly turn: TurnSnapshot;
  readonly deduplicated: boolean;
}

export interface SubmitPromptOptions {
  readonly requestId?: string;
}

export interface SubmitPromptResult {
  run: RunSnapshot;
  userTurn: TurnSnapshot;
  assistantTurn: TurnSnapshot;
  deduplicated?: boolean;
}

export type CommittedSessionEvent =
  | {
      seq: number;
      type: "turn.claimed";
      sessionId: string;
      turnHolderId: string;
      turnHolderLogin: string;
      previousTurnHolderId: string;
    }
  | {
      seq: number;
      type: "run.queued";
      sessionId: string;
      runId: string;
      userTurn: TurnSnapshot;
      assistantTurn: TurnSnapshot;
      run: RunSnapshot;
    }
  | {
      seq: number;
      type: "run.status";
      sessionId: string;
      runId: string;
      status: RunStatus;
      errorMessage?: string;
      pendingQuestion?: PendingQuestion;
      run: RunSnapshot;
    }
  | {
      seq: number;
      type: "assistant.delta";
      sessionId: string;
      runId: string;
      attemptId: number;
      turnId: string;
      delta: string;
      content: string;
    }
  | {
      seq: number;
      type: "agent.note";
      sessionId: string;
      runId: string;
      turn: TurnSnapshot;
    }
  | {
      seq: number;
      type: "pr.updated";
      sessionId: string;
      runId: string;
      pullRequest: PullRequestRecord;
    };

export type SessionEvent =
  | CommittedSessionEvent
  | {
      seq: number;
      type: "session.snapshot";
      sessionId: string;
      snapshot: SessionSnapshot;
    };

export type SessionEventListener = (event: SessionEvent) => void;

export interface SubscribeOptions {
  readonly lastEventId?: string | number | null;
}

export type SessionStorageMode = "memory" | "postgres";

export interface PersistedRunRecord extends RunSnapshot {
  queueOrder?: number;
  promptFingerprint?: string;
  recoveryPending?: boolean;
  githubWrites?: GitHubWriteRecord[];
  consumedPrFeedbackKeys?: string[];
  pendingPrRepairContext?: import("../copilot-adapter/index.ts").PrRepairContext;
}

export interface GitHubWriteRecord {
  id: string;
  kind: "push" | "merge" | "reply";
  repo: string;
  branch?: string;
  prNumber?: number;
  expectedHeadSha?: string;
  attemptId: number;
  state: "pending" | "confirmed" | "rejected";
  createdAt: string;
  confirmedAt?: string;
  requestId?: string;
  payloadFingerprint?: string;
  commentId?: number;
  url?: string;
  action?: "reply" | "resolve";
  threadId?: string;
  replyBody?: string;
  dispatched?: boolean;
  resolved?: true;
}

export interface RecordGitHubWriteInput {
  sessionId: string;
  runId: string;
  attemptId: number;
  kind: GitHubWriteRecord["kind"];
  repo: string;
  branch?: string;
  prNumber?: number;
  expectedHeadSha?: string;
  requestId?: string;
  payloadFingerprint?: string;
  action?: "reply" | "resolve";
  threadId?: string;
  replyBody?: string;
}

export interface PersistedSessionRecord {
  id: string;
  title: string;
  repository: string | null;
  creatorId: string;
  creatorLogin: string;
  turnHolderId: string;
  turnHolderLogin: string;
  participants: SessionMemberInfo[];
  createdAt: string;
  updatedAt: string;
  order: number;
  lastEventSeq: number;
  lastQueueOrder?: number;
  requestIndex: Record<string, string>;
  turns: PersistedTurnRecord[];
  runs: PersistedRunRecord[];
  pullRequests?: PullRequestRecord[];
  events: CommittedSessionEvent[];
}

export interface SaveSessionOptions {
  readonly appendedEvent?: CommittedSessionEvent;
  readonly changedTurns?: readonly PersistedTurnRecord[];
  readonly changedRuns?: readonly PersistedRunRecord[];
  readonly changedParticipants?: readonly SessionMemberInfo[];
  readonly changedPullRequests?: readonly PullRequestRecord[];
}

export interface SessionPersistence {
  readonly mode: SessionStorageMode;
  migrate(): Promise<void>;
  loadAll(): Promise<{ nextOrder: number; sessions: PersistedSessionRecord[] }>;
  saveSession(session: PersistedSessionRecord, options?: SaveSessionOptions): Promise<void>;
  dispose(): Promise<void>;
}

import type { HostCapacitySnapshot } from "./capacity.ts";

export interface SessionStoreOptions {
  readonly adapter: CopilotAdapter;
  readonly identity?: IdentityStore;
  readonly github?: GitHubObservationClient;
  readonly prPollIntervalMs?: number;
  readonly databaseUrl?: string;
  readonly persistence?: SessionPersistence;
  readonly redactor?: Redactor;
  readonly worktreesDir?: string;
  readonly copilotHomesDir?: string;
  readonly artifactsDir?: string;
  readonly repoPath?: string;
  readonly gitBaseUrl?: string;
  readonly maxConcurrentRuns?: number;
}

export interface SessionStore {
  readonly storageMode?: SessionStorageMode;
  readonly hostCapacity?: HostCapacitySnapshot;
  createSession(actor: SessionActor, input?: CreateSessionInput): Promise<SessionSummary>;
  listSessions(query?: ListSessionsQuery): Promise<SessionSummary[]>;
  getSession(sessionId: string): Promise<SessionSnapshot>;
  searchSessions?(
    query: string,
    options?: SearchSessionsOptions,
  ): Promise<SessionSearchMatch[]>;
  querySessions?(
    filters?: QuerySessionsFilters,
    options?: QuerySessionsOptions,
  ): Promise<SessionSummary[]>;
  readSessionSlice?(
    sessionId: string,
    options?: ReadSessionSliceOptions,
  ): Promise<SessionSlice>;
  appendAgentNote?(input: AppendAgentNoteInput): Promise<AppendAgentNoteResult>;
  assertActiveAttempt?(sessionId: string, runId: string, attemptId: number): void;
  withActiveAttemptGuard?<T>(
    sessionId: string,
    runId: string,
    attemptId: number,
    fn: () => Promise<T>,
  ): Promise<T>;
  blockRunForAttempt?(
    sessionId: string,
    runId: string,
    attemptId: number,
    reason: string,
  ): Promise<boolean>;
  recordPrIntent?(input: RecordPrIntentInput): Promise<PullRequestRecord>;
  updatePrIntent?(input: UpdatePrIntentInput): Promise<PullRequestRecord>;
  listSessionPullRequests?(sessionId: string): Promise<PullRequestRecord[]>;
  listSessionArtifacts?(sessionId: string): Promise<SessionArtifactEntry[]>;
  resolveSessionArtifact?(
    sessionId: string,
    virtualPath: string,
  ): Promise<ResolvedSessionArtifact | null>;
  resolveRunArtifactsDir?(
    sessionId: string,
    runId: string,
    attemptId: number,
  ): Promise<string>;
  subscribeAll?(listener: SessionEventListener): () => void;
  resolveRunGitHubContext?(
    sessionId: string,
    runId: string,
    attemptId: number,
  ): Promise<RunGitHubContext>;
  pollPullRequestOnce?(sessionId: string, intentId: string): Promise<PullRequestRecord | null>;
  claimTurn(sessionId: string, actor: SessionActor): Promise<SessionSnapshot>;
  submitPrompt(
    sessionId: string,
    actor: SessionActor,
    prompt: string,
    options?: SubmitPromptOptions,
  ): Promise<SubmitPromptResult>;
  subscribe(
    sessionId: string,
    listener: SessionEventListener,
    options?: SubscribeOptions,
  ): () => void;
  stopRun?(sessionId: string, runId: string, actor: SessionActor): Promise<RunSnapshot>;
  resumeRun?(sessionId: string, runId: string, actor: SessionActor): Promise<RunSnapshot>;
  answerRun?(
    sessionId: string,
    runId: string,
    actor: SessionActor,
    answer: string,
  ): Promise<RunSnapshot>;
  migrate?(): Promise<void>;
  recover?(): Promise<void>;
  dispose?(): Promise<void>;
}

export interface DurableSessionStore extends SessionStore {
  readonly storageMode: SessionStorageMode;
  searchSessions(
    query: string,
    options?: SearchSessionsOptions,
  ): Promise<SessionSearchMatch[]>;
  querySessions(
    filters?: QuerySessionsFilters,
    options?: QuerySessionsOptions,
  ): Promise<SessionSummary[]>;
  readSessionSlice(
    sessionId: string,
    options?: ReadSessionSliceOptions,
  ): Promise<SessionSlice>;
  appendAgentNote(input: AppendAgentNoteInput): Promise<AppendAgentNoteResult>;
  assertActiveAttempt(sessionId: string, runId: string, attemptId: number): void;
  withActiveAttemptGuard<T>(
    sessionId: string,
    runId: string,
    attemptId: number,
    fn: () => Promise<T>,
  ): Promise<T>;
  blockRunForAttempt(
    sessionId: string,
    runId: string,
    attemptId: number,
    reason: string,
  ): Promise<boolean>;
  recordPrIntent(input: RecordPrIntentInput): Promise<PullRequestRecord>;
  recordGitHubWrite(input: RecordGitHubWriteInput): Promise<string>;
  prepareGitHubWrite(sessionId: string, runId: string, attemptId: number, id: string, headSha: string): Promise<void>;
  claimGitHubReplyDispatch(sessionId: string, runId: string, attemptId: number, id: string): Promise<{ write: GitHubWriteRecord; firstDispatch: boolean }>;
  confirmGitHubWrite(sessionId: string, runId: string, attemptId: number, id: string, outcome: string | import("../github/index.ts").PullRequestReply | { rejected: true }): Promise<void>;
  updatePrIntent(input: UpdatePrIntentInput): Promise<PullRequestRecord>;
  listSessionPullRequests(sessionId: string): Promise<PullRequestRecord[]>;
  listSessionArtifacts(sessionId: string): Promise<SessionArtifactEntry[]>;
  resolveSessionArtifact(
    sessionId: string,
    virtualPath: string,
  ): Promise<ResolvedSessionArtifact | null>;
  resolveRunArtifactsDir(
    sessionId: string,
    runId: string,
    attemptId: number,
  ): Promise<string>;
  subscribeAll(listener: SessionEventListener): () => void;
  resolveRunGitHubContext(
    sessionId: string,
    runId: string,
    attemptId: number,
  ): Promise<RunGitHubContext>;
  pollPullRequestOnce(sessionId: string, intentId: string): Promise<PullRequestRecord | null>;
  stopRun(sessionId: string, runId: string, actor: SessionActor): Promise<RunSnapshot>;
  resumeRun(sessionId: string, runId: string, actor: SessionActor): Promise<RunSnapshot>;
  answerRun(
    sessionId: string,
    runId: string,
    actor: SessionActor,
    answer: string,
  ): Promise<RunSnapshot>;
  migrate(): Promise<void>;
  recover(): Promise<void>;
  dispose(): Promise<void>;
}
