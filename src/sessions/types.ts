import type { CopilotAdapter } from "../copilot-adapter/index.ts";

export type RunStatus = "queued" | "running" | "finished" | "failed";

export interface TurnSnapshot {
  id: string;
  role: "user" | "assistant";
  content: string;
  runId?: string;
  createdAt: string;
}

export interface RunSnapshot {
  id: string;
  sessionId: string;
  prompt: string;
  userTurnId: string;
  assistantTurnId: string;
  status: RunStatus;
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
  turns: TurnSnapshot[];
  runs: RunSnapshot[];
}

export interface CreateSessionInput {
  title?: string;
}

export interface SubmitPromptResult {
  run: RunSnapshot;
  userTurn: TurnSnapshot;
  assistantTurn: TurnSnapshot;
}

export type SessionEvent =
  | {
      type: "run.queued";
      sessionId: string;
      runId: string;
      userTurn: TurnSnapshot;
      assistantTurn: TurnSnapshot;
      run: RunSnapshot;
    }
  | {
      type: "run.status";
      sessionId: string;
      runId: string;
      status: RunStatus;
      errorMessage?: string;
      run: RunSnapshot;
    }
  | {
      type: "assistant.delta";
      sessionId: string;
      runId: string;
      turnId: string;
      delta: string;
      content: string;
    };

export type SessionEventListener = (event: SessionEvent) => void;

export interface SessionStoreOptions {
  readonly adapter: CopilotAdapter;
}

export interface SessionStore {
  createSession(input?: CreateSessionInput): SessionSummary;
  listSessions(): SessionSummary[];
  getSession(sessionId: string): SessionSnapshot;
  submitPrompt(sessionId: string, prompt: string): SubmitPromptResult;
  subscribe(sessionId: string, listener: SessionEventListener): () => void;
}
