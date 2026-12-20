import type { CopilotAdapter } from "../copilot-adapter/index.ts";

export type RunStatus =
  | "queued"
  | "running"
  | "waiting"
  | "stopped"
  | "blocked"
  | "finished"
  | "failed";

export interface TurnSnapshot {
  id: string;
  role: "user" | "assistant";
  content: string;
  runId?: string;
  createdAt: string;
}

export interface PendingQuestion {
  id: string;
  prompt: string;
  askedAt: string;
}

export interface RunSnapshot {
  id: string;
  sessionId: string;
  prompt: string;
  requestId?: string;
  userTurnId: string;
  assistantTurnId: string;
  status: RunStatus;
  attemptId: number;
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
  createdAt: string;
  updatedAt: string;
  turnCount: number;
  activeRunStatus?: RunStatus;
}

export interface SessionSnapshot {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  lastEventSeq: number;
  turns: TurnSnapshot[];
  runs: RunSnapshot[];
}

export interface CreateSessionInput {
  title?: string;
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

export interface PersistedSessionIndexEntry {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  order: number;
}

export interface PersistedSessionIndex {
  nextOrder: number;
  sessions: PersistedSessionIndexEntry[];
}

export interface PersistedSessionRecord {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  order: number;
  lastEventSeq: number;
  requestIndex: Record<string, string>;
  turns: TurnSnapshot[];
  runs: RunSnapshot[];
  events: CommittedSessionEvent[];
}

export interface SessionPersistence {
  loadAll(): { nextOrder: number; sessions: PersistedSessionRecord[] };
  saveSession(
    session: PersistedSessionRecord,
    index: PersistedSessionIndex,
    options?: { readonly updateIndex?: boolean },
  ): void;
}

export interface SessionStoreOptions {
  readonly adapter: CopilotAdapter;
  readonly dataDir?: string;
  readonly persistence?: SessionPersistence;
}

export interface SessionStore {
  createSession(input?: CreateSessionInput): SessionSummary;
  listSessions(): SessionSummary[];
  getSession(sessionId: string): SessionSnapshot;
  submitPrompt(
    sessionId: string,
    prompt: string,
    options?: SubmitPromptOptions,
  ): SubmitPromptResult;
  subscribe(
    sessionId: string,
    listener: SessionEventListener,
    options?: SubscribeOptions,
  ): () => void;
  stopRun?(sessionId: string, runId: string): RunSnapshot;
  resumeRun?(sessionId: string, runId: string): RunSnapshot;
  answerRun?(sessionId: string, runId: string, answer: string): RunSnapshot;
  recover?(): Promise<void>;
  dispose?(): Promise<void>;
}

export interface DurableSessionStore extends SessionStore {
  stopRun(sessionId: string, runId: string): RunSnapshot;
  resumeRun(sessionId: string, runId: string): RunSnapshot;
  answerRun(sessionId: string, runId: string, answer: string): RunSnapshot;
  recover(): Promise<void>;
  dispose(): Promise<void>;
}
