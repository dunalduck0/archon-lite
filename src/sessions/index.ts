import { randomUUID } from "node:crypto";
import {
  CopilotAdapterError,
  redactSensitiveText,
  type ConversationMessage,
} from "../copilot-adapter/index.ts";
import { InvalidPromptError, SessionNotFoundError } from "./errors.ts";
import type {
  CreateSessionInput,
  RunSnapshot,
  RunStatus,
  SessionEvent,
  SessionEventListener,
  SessionSnapshot,
  SessionStore,
  SessionStoreOptions,
  SessionSummary,
  SubmitPromptResult,
  TurnSnapshot,
} from "./types.ts";

export const DEFAULT_SESSION_TITLE = "Untitled session";

export { InvalidPromptError, SessionNotFoundError };
export type {
  CreateSessionInput,
  RunSnapshot,
  RunStatus,
  SessionEvent,
  SessionEventListener,
  SessionSnapshot,
  SessionStore,
  SessionStoreOptions,
  SessionSummary,
  SubmitPromptResult,
  TurnSnapshot,
};

interface InternalTurn {
  id: string;
  role: "user" | "assistant";
  content: string;
  runId?: string;
  createdAt: string;
}

interface InternalRun {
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

interface InternalSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  order: number;
  turns: InternalTurn[];
  runs: InternalRun[];
  queue: InternalRun[];
  draining: boolean;
  listeners: Set<SessionEventListener>;
}

function cloneTurn(turn: InternalTurn): TurnSnapshot {
  return { ...turn };
}

function cloneRun(run: InternalRun): RunSnapshot {
  return { ...run };
}

function toSummary(session: InternalSession): SessionSummary {
  const activeRun =
    session.runs.find((r) => r.status === "running") ??
    session.runs.find((r) => r.status === "queued");

  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turnCount: session.turns.length,
    ...(activeRun ? { activeRunStatus: activeRun.status } : {}),
  };
}

function toSnapshot(session: InternalSession): SessionSnapshot {
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    turns: session.turns.map(cloneTurn),
    runs: session.runs.map(cloneRun),
  };
}

function toSafeErrorMessage(error: unknown): string {
  if (error instanceof CopilotAdapterError) {
    return error.safeMessage;
  }
  if (error instanceof Error) {
    return redactSensitiveText(error.message);
  }
  return "Assistant run failed due to an unexpected error.";
}

export function createSessionStore(options: SessionStoreOptions): SessionStore {
  const { adapter } = options;
  const sessions = new Map<string, InternalSession>();
  let sequence = 0;

  function requireSession(sessionId: string): InternalSession {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      throw new SessionNotFoundError(sessionId);
    }
    return session;
  }

  function publish(session: InternalSession, event: SessionEvent): void {
    for (const listener of [...session.listeners]) {
      try {
        listener(event);
      } catch {
        // Isolate subscriber errors so other subscribers and the run queue keep progressing.
      }
    }
  }

  function buildHistoryBeforeRun(session: InternalSession, userTurnId: string): ConversationMessage[] {
    const history: ConversationMessage[] = [];
    for (const turn of session.turns) {
      if (turn.id === userTurnId) {
        break;
      }
      history.push({ role: turn.role, content: turn.content });
    }
    return history;
  }

  function scheduleDrain(session: InternalSession): void {
    if (session.draining) {
      return;
    }
    session.draining = true;
    queueMicrotask(() => {
      void drainQueue(session);
    });
  }

  async function drainQueue(session: InternalSession): Promise<void> {
    try {
      while (session.queue.length > 0) {
        const run = session.queue.shift()!;
        const assistantTurn = session.turns.find((t) => t.id === run.assistantTurnId);
        if (assistantTurn === undefined) {
          continue;
        }

        const startedAt = new Date().toISOString();
        run.status = "running";
        run.startedAt = startedAt;
        session.updatedAt = startedAt;
        publish(session, {
          type: "run.status",
          sessionId: session.id,
          runId: run.id,
          status: "running",
          run: cloneRun(run),
        });

        try {
          await adapter.runPrompt(
            {
              sessionId: session.id,
              runId: run.id,
              prompt: run.prompt,
              history: buildHistoryBeforeRun(session, run.userTurnId),
            },
            {
              onDelta: (delta: string) => {
                if (delta.length === 0) {
                  return;
                }
                assistantTurn.content += delta;
                session.updatedAt = new Date().toISOString();
                publish(session, {
                  type: "assistant.delta",
                  sessionId: session.id,
                  runId: run.id,
                  turnId: assistantTurn.id,
                  delta,
                  content: assistantTurn.content,
                });
              },
            },
          );

          const completedAt = new Date().toISOString();
          run.status = "finished";
          run.completedAt = completedAt;
          session.updatedAt = completedAt;
          publish(session, {
            type: "run.status",
            sessionId: session.id,
            runId: run.id,
            status: "finished",
            run: cloneRun(run),
          });
        } catch (error) {
          const completedAt = new Date().toISOString();
          const safeError = toSafeErrorMessage(error);
          run.status = "failed";
          run.errorMessage = safeError;
          run.completedAt = completedAt;
          session.updatedAt = completedAt;
          publish(session, {
            type: "run.status",
            sessionId: session.id,
            runId: run.id,
            status: "failed",
            errorMessage: safeError,
            run: cloneRun(run),
          });
        }
      }
    } finally {
      session.draining = false;
      if (session.queue.length > 0) {
        scheduleDrain(session);
      }
    }
  }

  return {
    createSession(input?: CreateSessionInput): SessionSummary {
      const now = new Date().toISOString();
      const trimmedTitle = input?.title?.trim() ?? "";
      const title = trimmedTitle.length > 0 ? trimmedTitle : DEFAULT_SESSION_TITLE;
      sequence += 1;
      const session: InternalSession = {
        id: randomUUID(),
        title,
        createdAt: now,
        updatedAt: now,
        order: sequence,
        turns: [],
        runs: [],
        queue: [],
        draining: false,
        listeners: new Set(),
      };
      sessions.set(session.id, session);
      return toSummary(session);
    },

    listSessions(): SessionSummary[] {
      return [...sessions.values()]
        .sort((a, b) => b.order - a.order)
        .map(toSummary);
    },

    getSession(sessionId: string): SessionSnapshot {
      return toSnapshot(requireSession(sessionId));
    },

    submitPrompt(sessionId: string, prompt: string): SubmitPromptResult {
      const session = requireSession(sessionId);
      const trimmedPrompt = prompt.trim();
      if (trimmedPrompt.length === 0) {
        throw new InvalidPromptError();
      }

      const now = new Date().toISOString();
      const runId = randomUUID();
      const userTurn: InternalTurn = {
        id: randomUUID(),
        role: "user",
        content: trimmedPrompt,
        runId,
        createdAt: now,
      };
      const assistantTurn: InternalTurn = {
        id: randomUUID(),
        role: "assistant",
        content: "",
        runId,
        createdAt: now,
      };
      const run: InternalRun = {
        id: runId,
        sessionId: session.id,
        prompt: trimmedPrompt,
        userTurnId: userTurn.id,
        assistantTurnId: assistantTurn.id,
        status: "queued",
        createdAt: now,
      };

      session.turns.push(userTurn, assistantTurn);
      session.runs.push(run);
      session.queue.push(run);
      session.updatedAt = now;

      const result: SubmitPromptResult = {
        run: cloneRun(run),
        userTurn: cloneTurn(userTurn),
        assistantTurn: cloneTurn(assistantTurn),
      };

      publish(session, {
        type: "run.queued",
        sessionId: session.id,
        runId: run.id,
        userTurn: result.userTurn,
        assistantTurn: result.assistantTurn,
        run: result.run,
      });

      scheduleDrain(session);
      return result;
    },

    subscribe(sessionId: string, listener: SessionEventListener): () => void {
      const session = requireSession(sessionId);
      session.listeners.add(listener);
      return () => {
        session.listeners.delete(listener);
      };
    },
  };
}
