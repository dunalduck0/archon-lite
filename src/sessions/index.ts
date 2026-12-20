import { randomUUID } from "node:crypto";
import {
  CopilotAdapterError,
  redactSensitiveText,
  type ConversationMessage,
} from "../copilot-adapter/index.ts";
import {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidRunTransitionError,
  RunNotFoundError,
  SessionNotFoundError,
  type RunTransitionAction,
} from "./errors.ts";
import { createDiskPersistence } from "./persistence.ts";
import type {
  CommittedSessionEvent,
  CreateSessionInput,
  DurableSessionStore,
  PendingQuestion,
  PersistedSessionIndex,
  PersistedSessionRecord,
  RunSnapshot,
  RunStatus,
  SessionEvent,
  SessionEventListener,
  SessionPersistence,
  SessionSnapshot,
  SessionStore,
  SessionStoreOptions,
  SessionSummary,
  SubmitPromptOptions,
  SubmitPromptResult,
  SubscribeOptions,
  TurnSnapshot,
} from "./types.ts";

export const DEFAULT_SESSION_TITLE = "Untitled session";
export const MAX_RETAINED_EVENTS = 500;

export {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidRunTransitionError,
  RunNotFoundError,
  SessionNotFoundError,
  createDiskPersistence,
};
export type {
  CommittedSessionEvent,
  CreateSessionInput,
  DurableSessionStore,
  PendingQuestion,
  PersistedSessionIndex,
  PersistedSessionRecord,
  RunSnapshot,
  RunStatus,
  RunTransitionAction,
  SessionEvent,
  SessionEventListener,
  SessionPersistence,
  SessionSnapshot,
  SessionStore,
  SessionStoreOptions,
  SessionSummary,
  SubmitPromptOptions,
  SubmitPromptResult,
  SubscribeOptions,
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

interface ActiveRunExecution {
  runId: string;
  attemptId: number;
  controller: AbortController;
}

interface InternalSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  order: number;
  lastEventSeq: number;
  requestIndex: Record<string, string>;
  turns: InternalTurn[];
  runs: InternalRun[];
  queue: InternalRun[];
  events: CommittedSessionEvent[];
  activeRun?: ActiveRunExecution;
  dispatchScheduled: boolean;
  listeners: Set<SessionEventListener>;
}

interface SessionCheckpoint {
  updatedAt: string;
  lastEventSeq: number;
  requestIndex: Record<string, string>;
  turns: InternalTurn[];
  runs: InternalRun[];
  queueIds: string[];
  events: CommittedSessionEvent[];
}

function cloneTurn(turn: InternalTurn): TurnSnapshot {
  return { ...turn };
}

function clonePendingQuestion(question: PendingQuestion): PendingQuestion {
  return { ...question };
}

function cloneRun(run: InternalRun): RunSnapshot {
  return {
    ...run,
    ...(run.pendingQuestion ? { pendingQuestion: clonePendingQuestion(run.pendingQuestion) } : {}),
  };
}

function cloneEvent(event: CommittedSessionEvent): CommittedSessionEvent {
  if (event.type === "run.queued") {
    return {
      ...event,
      userTurn: cloneTurn(event.userTurn),
      assistantTurn: cloneTurn(event.assistantTurn),
      run: cloneRun(event.run),
    };
  }
  if (event.type === "run.status") {
    return {
      ...event,
      ...(event.pendingQuestion
        ? { pendingQuestion: clonePendingQuestion(event.pendingQuestion) }
        : {}),
      run: cloneRun(event.run),
    };
  }
  return { ...event };
}

function toSummary(session: InternalSession): SessionSummary {
  const activeRun =
    session.runs.find((r) => r.status === "running") ??
    session.runs.find((r) => r.status === "waiting") ??
    session.runs.find((r) => r.status === "queued") ??
    session.runs.find((r) => r.status === "blocked");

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
    lastEventSeq: session.lastEventSeq,
    turns: session.turns.map(cloneTurn),
    runs: session.runs.map(cloneRun),
  };
}

function toPersistedRecord(session: InternalSession): PersistedSessionRecord {
  return {
    id: session.id,
    title: session.title,
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    order: session.order,
    lastEventSeq: session.lastEventSeq,
    requestIndex: { ...session.requestIndex },
    turns: session.turns.map(cloneTurn),
    runs: session.runs.map(cloneRun),
    events: session.events.map(cloneEvent),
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

function parseLastEventId(raw: string | number | null | undefined): number | undefined {
  if (typeof raw === "number") {
    return Number.isSafeInteger(raw) && raw >= 0 ? raw : undefined;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!/^\d+$/.test(trimmed)) {
      return undefined;
    }
    const parsed = Number(trimmed);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : undefined;
  }
  return undefined;
}

export function createSessionStore(options: SessionStoreOptions): DurableSessionStore {
  const { adapter } = options;
  const persistence: SessionPersistence | undefined =
    options.persistence ??
    (options.dataDir && options.dataDir.trim().length > 0
      ? createDiskPersistence(options.dataDir)
      : undefined);

  const sessions = new Map<string, InternalSession>();
  const inFlightRuns = new Set<Promise<void>>();
  let sequence = 0;
  let disposed = false;

  function requireSession(sessionId: string): InternalSession {
    const session = sessions.get(sessionId);
    if (session === undefined) {
      throw new SessionNotFoundError(sessionId);
    }
    return session;
  }

  function requireRun(session: InternalSession, runId: string): InternalRun {
    const run = session.runs.find((r) => r.id === runId);
    if (run === undefined) {
      throw new RunNotFoundError(session.id, runId);
    }
    return run;
  }

  function buildIndex(): PersistedSessionIndex {
    return {
      nextOrder: sequence,
      sessions: [...sessions.values()].map((s) => ({
        id: s.id,
        title: s.title,
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        order: s.order,
      })),
    };
  }

  function createCheckpoint(session: InternalSession): SessionCheckpoint {
    return {
      updatedAt: session.updatedAt,
      lastEventSeq: session.lastEventSeq,
      requestIndex: { ...session.requestIndex },
      turns: session.turns.map(cloneTurn),
      runs: session.runs.map(cloneRun),
      queueIds: session.queue.map((r) => r.id),
      events: session.events.map(cloneEvent),
    };
  }

  function restoreCheckpoint(session: InternalSession, checkpoint: SessionCheckpoint): void {
    session.updatedAt = checkpoint.updatedAt;
    session.lastEventSeq = checkpoint.lastEventSeq;
    session.requestIndex = checkpoint.requestIndex;
    session.turns = checkpoint.turns;
    session.runs = checkpoint.runs;
    const runById = new Map(session.runs.map((r) => [r.id, r]));
    session.queue = checkpoint.queueIds
      .map((id) => runById.get(id))
      .filter((r): r is InternalRun => r !== undefined);
    session.events = checkpoint.events;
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

  function appendEvent(session: InternalSession, event: CommittedSessionEvent): void {
    session.events.push(event);
    if (session.events.length > MAX_RETAINED_EVENTS) {
      session.events.splice(0, session.events.length - MAX_RETAINED_EVENTS);
    }
  }

  function commitMutation<T>(
    session: InternalSession,
    mutate: () => { event?: CommittedSessionEvent; result: T },
    options?: { readonly updateIndex?: boolean },
  ): T {
    const checkpoint = persistence !== undefined ? createCheckpoint(session) : undefined;
    try {
      const { event, result } = mutate();
      if (event !== undefined) {
        appendEvent(session, event);
      }
      if (persistence !== undefined) {
        persistence.saveSession(toPersistedRecord(session), buildIndex(), options);
      }
      if (event !== undefined) {
        publish(session, event);
      }
      return result;
    } catch (error) {
      if (checkpoint !== undefined) {
        restoreCheckpoint(session, checkpoint);
      }
      throw error;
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

  function scheduleDispatch(session: InternalSession): void {
    if (disposed || session.dispatchScheduled || session.activeRun !== undefined || session.queue.length === 0) {
      return;
    }
    session.dispatchScheduled = true;
    queueMicrotask(() => {
      session.dispatchScheduled = false;
      dispatchNext(session);
    });
  }

  function dispatchNext(session: InternalSession): void {
    if (disposed || session.activeRun !== undefined) {
      return;
    }
    while (session.queue.length > 0) {
      const next = session.queue.shift()!;
      if (next.status !== "queued") {
        continue;
      }
      const assistantTurn = session.turns.find((t) => t.id === next.assistantTurnId);
      if (assistantTurn === undefined) {
        continue;
      }
      const runPromise = executeRun(session, next, assistantTurn);
      inFlightRuns.add(runPromise);
      void runPromise.finally(() => {
        inFlightRuns.delete(runPromise);
      });
      return;
    }
  }

  async function executeRun(
    session: InternalSession,
    run: InternalRun,
    assistantTurn: InternalTurn,
  ): Promise<void> {
    if (disposed || run.status !== "queued") {
      return;
    }

    const attemptId = run.attemptId + 1;
    const controller = new AbortController();
    session.activeRun = {
      runId: run.id,
      attemptId,
      controller,
    };

    const isCurrentAttempt = (): boolean =>
      !disposed &&
      session.activeRun?.runId === run.id &&
      session.activeRun?.attemptId === attemptId &&
      run.attemptId === attemptId &&
      run.status === "running";

    try {
      commitMutation(session, () => {
        const startedAt = new Date().toISOString();
        run.attemptId = attemptId;
        run.status = "running";
        run.startedAt = startedAt;
        delete run.completedAt;
        delete run.errorMessage;
        session.updatedAt = startedAt;
        const seq = (session.lastEventSeq += 1);
        return {
          event: {
            seq,
            type: "run.status",
            sessionId: session.id,
            runId: run.id,
            status: "running",
            run: cloneRun(run),
          },
          result: undefined,
        };
      });
    } catch {
      if (session.activeRun?.runId === run.id && session.activeRun?.attemptId === attemptId) {
        session.activeRun = undefined;
      }
      return;
    }

    try {
      await adapter.runPrompt(
        {
          sessionId: session.id,
          runId: run.id,
          prompt: run.prompt,
          history: buildHistoryBeforeRun(session, run.userTurnId),
          ...(run.answer !== undefined ? { answer: run.answer } : {}),
          signal: controller.signal,
        },
        {
          onDelta: (delta: string) => {
            if (!isCurrentAttempt() || delta.length === 0) {
              return;
            }
            try {
              commitMutation(session, () => {
                assistantTurn.content += delta;
                session.updatedAt = new Date().toISOString();
                const seq = (session.lastEventSeq += 1);
                return {
                  event: {
                    seq,
                    type: "assistant.delta",
                    sessionId: session.id,
                    runId: run.id,
                    turnId: assistantTurn.id,
                    delta,
                    content: assistantTurn.content,
                  },
                  result: undefined,
                };
              }, { updateIndex: false });
            } catch {
              // Drop uncommitted delta on persistence error.
            }
          },
          onQuestion: (questionPrompt: string) => {
            if (!isCurrentAttempt()) {
              return;
            }
            const now = new Date().toISOString();
            const pendingQuestion: PendingQuestion = {
              id: randomUUID(),
              prompt: questionPrompt,
              askedAt: now,
            };
            // Invalidate active execution fence before releasing capacity
            session.activeRun = undefined;
            try {
              commitMutation(session, () => {
                run.attemptId = attemptId + 1;
                run.status = "waiting";
                run.pendingQuestion = pendingQuestion;
                session.updatedAt = now;
                const seq = (session.lastEventSeq += 1);
                return {
                  event: {
                    seq,
                    type: "run.status",
                    sessionId: session.id,
                    runId: run.id,
                    status: "waiting",
                    pendingQuestion: clonePendingQuestion(pendingQuestion),
                    run: cloneRun(run),
                  },
                  result: undefined,
                };
              });
            } catch {
              // Persistence rollback already restored state.
            }
            scheduleDispatch(session);
          },
          onBlocked: (reason: string) => {
            if (!isCurrentAttempt()) {
              return;
            }
            const now = new Date().toISOString();
            const safeReason = redactSensitiveText(reason);
            session.activeRun = undefined;
            try {
              commitMutation(session, () => {
                run.attemptId = attemptId + 1;
                run.status = "blocked";
                run.errorMessage = safeReason;
                session.updatedAt = now;
                const seq = (session.lastEventSeq += 1);
                return {
                  event: {
                    seq,
                    type: "run.status",
                    sessionId: session.id,
                    runId: run.id,
                    status: "blocked",
                    errorMessage: safeReason,
                    run: cloneRun(run),
                  },
                  result: undefined,
                };
              });
            } catch {
              // Persistence rollback already restored state.
            }
            scheduleDispatch(session);
          },
        },
      );

      if (!isCurrentAttempt()) {
        return;
      }

      session.activeRun = undefined;
      try {
        commitMutation(session, () => {
          const completedAt = new Date().toISOString();
          run.status = "finished";
          run.completedAt = completedAt;
          session.updatedAt = completedAt;
          const seq = (session.lastEventSeq += 1);
          return {
            event: {
              seq,
              type: "run.status",
              sessionId: session.id,
              runId: run.id,
              status: "finished",
              run: cloneRun(run),
            },
            result: undefined,
          };
        });
      } catch {
        // Persistence rollback already restored state.
      }
      scheduleDispatch(session);
    } catch (error) {
      if (!isCurrentAttempt()) {
        return;
      }

      session.activeRun = undefined;
      const safeError = toSafeErrorMessage(error);
      try {
        commitMutation(session, () => {
          const completedAt = new Date().toISOString();
          run.status = "failed";
          run.errorMessage = safeError;
          run.completedAt = completedAt;
          session.updatedAt = completedAt;
          const seq = (session.lastEventSeq += 1);
          return {
            event: {
              seq,
              type: "run.status",
              sessionId: session.id,
              runId: run.id,
              status: "failed",
              errorMessage: safeError,
              run: cloneRun(run),
            },
            result: undefined,
          };
        });
      } catch {
        // Persistence rollback already restored state.
      }
      scheduleDispatch(session);
    }
  }

  return {
    createSession(input?: CreateSessionInput): SessionSummary {
      const now = new Date().toISOString();
      const trimmedTitle = input?.title?.trim() ?? "";
      const title = trimmedTitle.length > 0 ? trimmedTitle : DEFAULT_SESSION_TITLE;
      const prevSequence = sequence;
      sequence += 1;
      const session: InternalSession = {
        id: randomUUID(),
        title,
        createdAt: now,
        updatedAt: now,
        order: sequence,
        lastEventSeq: 0,
        requestIndex: {},
        turns: [],
        runs: [],
        queue: [],
        events: [],
        dispatchScheduled: false,
        listeners: new Set(),
      };
      sessions.set(session.id, session);
      if (persistence !== undefined) {
        try {
          persistence.saveSession(toPersistedRecord(session), buildIndex());
        } catch (error) {
          sessions.delete(session.id);
          sequence = prevSequence;
          throw error;
        }
      }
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

    submitPrompt(
      sessionId: string,
      prompt: string,
      promptOptions?: SubmitPromptOptions,
    ): SubmitPromptResult {
      const session = requireSession(sessionId);
      const trimmedPrompt = prompt.trim();
      if (trimmedPrompt.length === 0) {
        throw new InvalidPromptError();
      }

      const rawRequestId = promptOptions?.requestId?.trim();
      const requestId = rawRequestId && rawRequestId.length > 0 ? rawRequestId : undefined;

      if (requestId !== undefined) {
        const existingRunId = session.requestIndex[requestId];
        if (existingRunId !== undefined) {
          const existingRun = session.runs.find((r) => r.id === existingRunId);
          if (existingRun !== undefined) {
            if (existingRun.prompt !== trimmedPrompt) {
              throw new DuplicateRequestConflictError(session.id, requestId, existingRun.id);
            }
            const userTurn = session.turns.find((t) => t.id === existingRun.userTurnId);
            const assistantTurn = session.turns.find((t) => t.id === existingRun.assistantTurnId);
            if (userTurn !== undefined && assistantTurn !== undefined) {
              return {
                run: cloneRun(existingRun),
                userTurn: cloneTurn(userTurn),
                assistantTurn: cloneTurn(assistantTurn),
                deduplicated: true,
              };
            }
          }
        }
      }

      const result = commitMutation(session, () => {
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
          ...(requestId !== undefined ? { requestId } : {}),
          userTurnId: userTurn.id,
          assistantTurnId: assistantTurn.id,
          status: "queued",
          attemptId: 0,
          createdAt: now,
        };

        session.turns.push(userTurn, assistantTurn);
        session.runs.push(run);
        session.queue.push(run);
        if (requestId !== undefined) {
          session.requestIndex[requestId] = run.id;
        }
        session.updatedAt = now;
        const seq = (session.lastEventSeq += 1);

        const submitResult: SubmitPromptResult = {
          run: cloneRun(run),
          userTurn: cloneTurn(userTurn),
          assistantTurn: cloneTurn(assistantTurn),
          deduplicated: false,
        };

        return {
          event: {
            seq,
            type: "run.queued",
            sessionId: session.id,
            runId: run.id,
            userTurn: submitResult.userTurn,
            assistantTurn: submitResult.assistantTurn,
            run: submitResult.run,
          },
          result: submitResult,
        };
      });

      scheduleDispatch(session);
      return result;
    },

    stopRun(sessionId: string, runId: string): RunSnapshot {
      const session = requireSession(sessionId);
      const run = requireRun(session, runId);

      if (run.status !== "running" && run.status !== "waiting" && run.status !== "blocked") {
        throw new InvalidRunTransitionError(session.id, run.id, "stop", run.status);
      }

      const activeController =
        session.activeRun?.runId === run.id ? session.activeRun.controller : undefined;

      // Invalidate active execution fence BEFORE persistence and cancellation (A-05)
      const previousActiveRun = session.activeRun;
      if (session.activeRun?.runId === run.id) {
        session.activeRun = undefined;
      }

      let stoppedRun: RunSnapshot;
      try {
        stoppedRun = commitMutation(session, () => {
          const now = new Date().toISOString();
          run.attemptId += 1;
          run.status = "stopped";
          delete run.pendingQuestion;
          run.completedAt = now;
          session.updatedAt = now;
          const seq = (session.lastEventSeq += 1);
          const snapshot = cloneRun(run);
          return {
            event: {
              seq,
              type: "run.status",
              sessionId: session.id,
              runId: run.id,
              status: "stopped",
              run: snapshot,
            },
            result: snapshot,
          };
        });
      } catch (error) {
        if (previousActiveRun?.runId === run.id) {
          session.activeRun = previousActiveRun;
        }
        throw error;
      }

      activeController?.abort();
      scheduleDispatch(session);
      return stoppedRun;
    },

    resumeRun(sessionId: string, runId: string): RunSnapshot {
      const session = requireSession(sessionId);
      const run = requireRun(session, runId);

      if (run.status !== "stopped") {
        throw new InvalidRunTransitionError(session.id, run.id, "resume", run.status);
      }

      const resumed = commitMutation(session, () => {
        const now = new Date().toISOString();
        run.status = "queued";
        delete run.completedAt;
        delete run.errorMessage;
        session.updatedAt = now;
        if (!session.queue.some((q) => q.id === run.id)) {
          session.queue.push(run);
        }
        const seq = (session.lastEventSeq += 1);
        const snapshot = cloneRun(run);
        return {
          event: {
            seq,
            type: "run.status",
            sessionId: session.id,
            runId: run.id,
            status: "queued",
            run: snapshot,
          },
          result: snapshot,
        };
      });

      scheduleDispatch(session);
      return resumed;
    },

    answerRun(sessionId: string, runId: string, answer: string): RunSnapshot {
      const session = requireSession(sessionId);
      const run = requireRun(session, runId);

      const trimmedAnswer = answer.trim();
      if (trimmedAnswer.length === 0) {
        throw new InvalidPromptError("Answer must not be empty.");
      }

      if (run.status !== "waiting") {
        throw new InvalidRunTransitionError(session.id, run.id, "answer", run.status);
      }

      const queued = commitMutation(session, () => {
        const now = new Date().toISOString();
        run.answer = trimmedAnswer;
        delete run.pendingQuestion;
        run.status = "queued";
        session.updatedAt = now;
        if (!session.queue.some((q) => q.id === run.id)) {
          session.queue.push(run);
        }
        const seq = (session.lastEventSeq += 1);
        const snapshot = cloneRun(run);
        return {
          event: {
            seq,
            type: "run.status",
            sessionId: session.id,
            runId: run.id,
            status: "queued",
            run: snapshot,
          },
          result: snapshot,
        };
      });

      scheduleDispatch(session);
      return queued;
    },

    subscribe(
      sessionId: string,
      listener: SessionEventListener,
      subscribeOptions?: SubscribeOptions,
    ): () => void {
      const session = requireSession(sessionId);

      if (subscribeOptions !== undefined) {
        const cursor = parseLastEventId(subscribeOptions.lastEventId);
        const latestSeq = session.lastEventSeq;
        const oldestRetainedSeq = session.events[0]?.seq;

        const canReplay =
          cursor !== undefined &&
          cursor <= latestSeq &&
          (cursor === latestSeq ||
            (oldestRetainedSeq !== undefined && cursor >= oldestRetainedSeq - 1));

        if (canReplay) {
          for (const event of session.events) {
            if (event.seq > cursor) {
              try {
                listener(cloneEvent(event));
              } catch {
                // Isolate subscriber errors during replay.
              }
            }
          }
        } else {
          try {
            listener({
              seq: latestSeq,
              type: "session.snapshot",
              sessionId: session.id,
              snapshot: toSnapshot(session),
            });
          } catch {
            // Isolate subscriber errors during snapshot emission.
          }
        }
      }

      session.listeners.add(listener);
      return () => {
        session.listeners.delete(listener);
      };
    },

    async recover(): Promise<void> {
      if (persistence === undefined) {
        return;
      }

      const loaded = persistence.loadAll();
      sessions.clear();
      sequence = loaded.nextOrder;

      const sessionsToDispatch: InternalSession[] = [];

      for (const record of loaded.sessions) {
        const runs: InternalRun[] = record.runs.map((r) => ({
          ...r,
          attemptId: typeof r.attemptId === "number" ? r.attemptId : 0,
          ...(r.pendingQuestion ? { pendingQuestion: clonePendingQuestion(r.pendingQuestion) } : {}),
        }));
        const turns: InternalTurn[] = record.turns.map(cloneTurn);
        const events: CommittedSessionEvent[] = record.events
          .slice(-MAX_RETAINED_EVENTS)
          .map(cloneEvent);

        const interruptedRuns: InternalRun[] = [];
        const queuedRuns: InternalRun[] = [];
        let modified = false;

        for (const run of runs) {
          if (run.status === "running") {
            run.attemptId += 1;
            run.status = "queued";
            delete run.startedAt;
            delete run.completedAt;
            const assistantTurn = turns.find((t) => t.id === run.assistantTurnId);
            if (assistantTurn !== undefined) {
              assistantTurn.content = "";
            }
            interruptedRuns.push(run);
            modified = true;
          } else if (run.status === "queued") {
            queuedRuns.push(run);
          }
        }

        const session: InternalSession = {
          id: record.id,
          title: record.title,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          order: record.order,
          lastEventSeq: record.lastEventSeq,
          requestIndex: { ...record.requestIndex },
          turns,
          runs,
          queue: [...interruptedRuns, ...queuedRuns],
          events,
          dispatchScheduled: false,
          listeners: new Set(),
        };

        sessions.set(session.id, session);
        if (modified) {
          persistence.saveSession(toPersistedRecord(session), buildIndex());
        }
        if (session.queue.length > 0) {
          sessionsToDispatch.push(session);
        }
      }

      for (const session of sessionsToDispatch) {
        scheduleDispatch(session);
      }
    },

    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;

      for (const session of sessions.values()) {
        if (session.activeRun !== undefined) {
          const active = session.activeRun;
          session.activeRun = undefined;
          const run = session.runs.find((r) => r.id === active.runId);
          if (run !== undefined) {
            run.attemptId += 1;
          }
          active.controller.abort();
        }
        session.listeners.clear();
      }

      await Promise.allSettled([...inFlightRuns]);
    },
  };
}
