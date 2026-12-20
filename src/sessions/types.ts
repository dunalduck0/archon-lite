import type { CopilotAdapter } from "../copilot-adapter/index.ts";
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
  pendingQuestion?: PendingQuestion;
  answer?: string;
  errorMessage?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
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
  events: CommittedSessionEvent[];
}

export interface SaveSessionOptions {
  readonly appendedEvent?: CommittedSessionEvent;
  readonly changedTurns?: readonly PersistedTurnRecord[];
  readonly changedRuns?: readonly PersistedRunRecord[];
  readonly changedParticipants?: readonly SessionMemberInfo[];
}

export interface SessionPersistence {
  readonly mode: SessionStorageMode;
  migrate(): Promise<void>;
  loadAll(): Promise<{ nextOrder: number; sessions: PersistedSessionRecord[] }>;
  saveSession(session: PersistedSessionRecord, options?: SaveSessionOptions): Promise<void>;
  dispose(): Promise<void>;
}

export interface SessionStoreOptions {
  readonly adapter: CopilotAdapter;
  readonly identity?: IdentityStore;
  readonly databaseUrl?: string;
  readonly persistence?: SessionPersistence;
  readonly redactor?: Redactor;
  readonly worktreesDir?: string;
  readonly repoPath?: string;
}

export interface SessionStore {
  readonly storageMode?: SessionStorageMode;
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
