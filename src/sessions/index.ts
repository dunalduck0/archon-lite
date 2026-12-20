import { randomUUID } from "node:crypto";
import {
  CopilotAdapterError,
  CopilotAuthError,
  redactSensitiveText,
  type ConversationMessage,
} from "../copilot-adapter/index.ts";
import {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidRunTransitionError,
  RunNotFoundError,
  RunOwnershipError,
  SessionNotFoundError,
  TurnOwnershipError,
  type RunTransitionAction,
} from "./errors.ts";
import { createPostgresSessionPersistence } from "./postgres-backend.ts";
import type {
  CommittedSessionEvent,
  CreateSessionInput,
  DurableSessionStore,
  ListSessionsQuery,
  PendingQuestion,
  PersistedRunRecord,
  PersistedSessionRecord,
  RunSnapshot,
  RunStatus,
  SaveSessionOptions,
  SessionActor,
  SessionEvent,
  SessionEventListener,
  SessionMemberInfo,
  SessionPersistence,
  SessionSnapshot,
  SessionSortDir,
  SessionSortField,
  SessionStorageMode,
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
  RunOwnershipError,
  SessionNotFoundError,
  TurnOwnershipError,
};
export type {
  CommittedSessionEvent,
  CreateSessionInput,
  DurableSessionStore,
  ListSessionsQuery,
  PendingQuestion,
  PersistedRunRecord,
  PersistedSessionRecord,
  RunSnapshot,
  RunStatus,
  RunTransitionAction,
  SaveSessionOptions,
  SessionActor,
  SessionEvent,
  SessionEventListener,
  SessionMemberInfo,
  SessionPersistence,
  SessionSnapshot,
  SessionSortDir,
  SessionSortField,
  SessionStorageMode,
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
  authorId: string;
  authorLogin: string;
  runId?: string;
  createdAt: string;
}

interface InternalRun {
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
  pendingQuestion?: PendingQuestion;
  answer?: string;
  errorMessage?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
  queueOrder?: number;
}

interface ActiveRunExecution {
  runId: string;
  attemptId: number;
  controller: AbortController;
}

interface InternalSession {
  id: string;
  title: string;
  creatorId: string;
  creatorLogin: string;
  turnHolderId: string;
  turnHolderLogin: string;
  participants: SessionMemberInfo[];
  createdAt: string;
  updatedAt: string;
  order: number;
  lastEventSeq: number;
  lastQueueOrder: number;
  requestIndex: Record<string, string>;
  turns: InternalTurn[];
  runs: InternalRun[];
  queue: InternalRun[];
  events: CommittedSessionEvent[];
  activeRun?: ActiveRunExecution;
  dispatchScheduled: boolean;
  listeners: Set<SessionEventListener>;
  lockTail: Promise<void>;
}

interface SessionCheckpoint {
  turnHolderId: string;
  turnHolderLogin: string;
  participants: SessionMemberInfo[];
  updatedAt: string;
  lastEventSeq: number;
  lastQueueOrder: number;
  requestIndex: Record<string, string>;
  turns: InternalTurn[];
  runs: InternalRun[];
  queueIds: string[];
  events: CommittedSessionEvent[];
}

function toMemberInfo(actor: SessionActor): SessionMemberInfo {
  return {
    githubId: actor.githubId,
    login: actor.login,
    avatarUrl: actor.avatarUrl ?? "",
  };
}

function cloneMemberInfo(member: SessionMemberInfo): SessionMemberInfo {
  return { ...member };
}

function cloneTurn(turn: InternalTurn): TurnSnapshot {
  return { ...turn };
}

function clonePendingQuestion(question: PendingQuestion): PendingQuestion {
  return { ...question };
}

function cloneRun(run: InternalRun): RunSnapshot {
  const { queueOrder: _queueOrder, ...rest } = run;
  return {
    ...rest,
    ...(run.pendingQuestion ? { pendingQuestion: clonePendingQuestion(run.pendingQuestion) } : {}),
  };
}

function clonePersistedRun(run: InternalRun): PersistedRunRecord {
  return {
    ...cloneRun(run),
    ...(run.queueOrder !== undefined ? { queueOrder: run.queueOrder } : {}),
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
    creatorId: session.creatorId,
    creatorLogin: session.creatorLogin,
    turnHolderId: session.turnHolderId,
    turnHolderLogin: session.turnHolderLogin,
    participants: session.participants.map(cloneMemberInfo),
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
    creatorId: session.creatorId,
    creatorLogin: session.creatorLogin,
    turnHolderId: session.turnHolderId,
    turnHolderLogin: session.turnHolderLogin,
    participants: session.participants.map(cloneMemberInfo),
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
    creatorId: session.creatorId,
    creatorLogin: session.creatorLogin,
    turnHolderId: session.turnHolderId,
    turnHolderLogin: session.turnHolderLogin,
    participants: session.participants.map(cloneMemberInfo),
    createdAt: session.createdAt,
    updatedAt: session.updatedAt,
    order: session.order,
    lastEventSeq: session.lastEventSeq,
    lastQueueOrder: session.lastQueueOrder,
    requestIndex: { ...session.requestIndex },
    turns: session.turns.map(cloneTurn),
    runs: session.runs.map(clonePersistedRun),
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
  const { adapter, identity } = options;
  const databaseUrl = options.databaseUrl?.trim();
  const persistence: SessionPersistence | undefined =
    options.persistence ??
    (databaseUrl && databaseUrl.length > 0
      ? createPostgresSessionPersistence(databaseUrl)
      : undefined);
  const storageMode: SessionStorageMode = persistence?.mode ?? "memory";

  const sessions = new Map<string, InternalSession>();
  const inFlightRuns = new Set<Promise<void>>();
  let sequence = 0;
  let disposed = false;

  const unsubscribeCredentialChanges = identity?.onCredentialChange((event) => {
    if (event.kind === "copilotToken") {
      void adapter.retireUserClient(event.githubId);
    }
  });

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

  function withSessionLock<T>(session: InternalSession, fn: () => Promise<T> | T): Promise<T> {
    const previous = session.lockTail;
    let release!: () => void;
    session.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    const run = previous.then(() => fn());
    void run.then(
      () => release(),
      () => release(),
    );
    return run;
  }

  function createCheckpoint(session: InternalSession): SessionCheckpoint {
    return {
      turnHolderId: session.turnHolderId,
      turnHolderLogin: session.turnHolderLogin,
      participants: session.participants.map(cloneMemberInfo),
      updatedAt: session.updatedAt,
      lastEventSeq: session.lastEventSeq,
      lastQueueOrder: session.lastQueueOrder,
      requestIndex: { ...session.requestIndex },
      turns: session.turns.map(cloneTurn),
      runs: session.runs.map((r) => ({ ...r, ...(r.pendingQuestion ? { pendingQuestion: clonePendingQuestion(r.pendingQuestion) } : {}) })),
      queueIds: session.queue.map((r) => r.id),
      events: session.events.map(cloneEvent),
    };
  }

  function restoreCheckpoint(session: InternalSession, checkpoint: SessionCheckpoint): void {
    session.turnHolderId = checkpoint.turnHolderId;
    session.turnHolderLogin = checkpoint.turnHolderLogin;
    session.participants = checkpoint.participants;
    session.updatedAt = checkpoint.updatedAt;
    session.lastEventSeq = checkpoint.lastEventSeq;
    session.lastQueueOrder = checkpoint.lastQueueOrder;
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

  async function commitMutation<T>(
    session: InternalSession,
    mutate: () => {
      event?: CommittedSessionEvent;
      changedTurns?: readonly InternalTurn[];
      changedRuns?: readonly InternalRun[];
      changedParticipants?: readonly SessionMemberInfo[];
      result: T;
    },
  ): Promise<T> {
    const checkpoint = persistence !== undefined ? createCheckpoint(session) : undefined;
    try {
      const { event, changedTurns, changedRuns, changedParticipants, result } = mutate();
      if (event !== undefined) {
        appendEvent(session, event);
      }
      if (persistence !== undefined) {
        const saveOptions: SaveSessionOptions = {
          ...(event !== undefined ? { appendedEvent: event } : {}),
          ...(changedTurns !== undefined ? { changedTurns: changedTurns.map(cloneTurn) } : { changedTurns: [] }),
          ...(changedRuns !== undefined ? { changedRuns: changedRuns.map(clonePersistedRun) } : { changedRuns: [] }),
          ...(changedParticipants !== undefined
            ? { changedParticipants: changedParticipants.map(cloneMemberInfo) }
            : { changedParticipants: [] }),
        };
        await persistence.saveSession(toPersistedRecord(session), saveOptions);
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
      const runPromise = dispatchNext(session);
      inFlightRuns.add(runPromise);
      void runPromise.finally(() => {
        inFlightRuns.delete(runPromise);
      });
    });
  }

  async function dispatchNext(session: InternalSession): Promise<void> {
    const claimed = await withSessionLock(session, async () => {
      if (disposed || session.activeRun !== undefined) {
        return undefined;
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
        const controller = new AbortController();
        const attemptId = next.attemptId + 1;
        session.activeRun = {
          runId: next.id,
          attemptId,
          controller,
        };
        try {
          await commitMutation(session, () => {
            const startedAt = new Date().toISOString();
            next.attemptId = attemptId;
            next.status = "running";
            next.startedAt = startedAt;
            delete next.completedAt;
            delete next.errorMessage;
            session.updatedAt = startedAt;
            const seq = (session.lastEventSeq += 1);
            return {
              changedRuns: [next],
              event: {
                seq,
                type: "run.status",
                sessionId: session.id,
                runId: next.id,
                status: "running",
                run: cloneRun(next),
              },
              result: undefined,
            };
          });
          return { run: next, assistantTurn, attemptId, controller };
        } catch {
          if (session.activeRun?.runId === next.id && session.activeRun?.attemptId === attemptId) {
            session.activeRun = undefined;
          }
          session.queue.unshift(next);
          return undefined;
        }
      }
      return undefined;
    });

    if (claimed !== undefined) {
      await executeRun(
        session,
        claimed.run,
        claimed.assistantTurn,
        claimed.attemptId,
        claimed.controller,
      );
    }
  }

  async function executeRun(
    session: InternalSession,
    run: InternalRun,
    assistantTurn: InternalTurn,
    attemptId: number,
    controller: AbortController,
  ): Promise<void> {
    const isCurrentAttempt = (): boolean =>
      !disposed &&
      session.activeRun?.runId === run.id &&
      session.activeRun?.attemptId === attemptId &&
      run.attemptId === attemptId &&
      run.status === "running";

    try {
      let credential: string | undefined;
      if (identity !== undefined) {
        const resolvedToken = await identity.getCredential(run.authorId, "copilotToken");
        if (!isCurrentAttempt()) {
          return;
        }
        if (resolvedToken === null || resolvedToken.trim().length === 0) {
          throw new CopilotAuthError("Copilot authorization failed");
        }
        credential = resolvedToken;
      }

      await adapter.runPrompt(
        {
          userId: run.authorId,
          ...(credential !== undefined ? { credential } : {}),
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
            void withSessionLock(session, async () => {
              if (!isCurrentAttempt()) {
                return;
              }
              try {
                await commitMutation(session, () => {
                  assistantTurn.content += delta;
                  session.updatedAt = new Date().toISOString();
                  const seq = (session.lastEventSeq += 1);
                  return {
                    changedTurns: [assistantTurn],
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
                });
              } catch {
                // Drop uncommitted delta on persistence error.
              }
            });
          },
          onQuestion: (questionPrompt: string) => {
            if (!isCurrentAttempt()) {
              return;
            }
            void withSessionLock(session, async () => {
              if (!isCurrentAttempt()) {
                return;
              }
              const now = new Date().toISOString();
              const pendingQuestion: PendingQuestion = {
                id: randomUUID(),
                prompt: questionPrompt,
                askedAt: now,
              };
              const previousActive = session.activeRun;
              session.activeRun = undefined;
              try {
                await commitMutation(session, () => {
                  run.attemptId = attemptId + 1;
                  run.status = "waiting";
                  run.pendingQuestion = pendingQuestion;
                  session.updatedAt = now;
                  const seq = (session.lastEventSeq += 1);
                  return {
                    changedRuns: [run],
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
                scheduleDispatch(session);
              } catch {
                session.activeRun = previousActive;
              }
            });
          },
          onBlocked: (reason: string) => {
            if (!isCurrentAttempt()) {
              return;
            }
            void withSessionLock(session, async () => {
              if (!isCurrentAttempt()) {
                return;
              }
              const now = new Date().toISOString();
              const safeReason = redactSensitiveText(reason);
              const previousActive = session.activeRun;
              session.activeRun = undefined;
              try {
                await commitMutation(session, () => {
                  run.attemptId = attemptId + 1;
                  run.status = "blocked";
                  run.errorMessage = safeReason;
                  session.updatedAt = now;
                  const seq = (session.lastEventSeq += 1);
                  return {
                    changedRuns: [run],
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
                scheduleDispatch(session);
              } catch {
                session.activeRun = previousActive;
              }
            });
          },
        },
      );

      await withSessionLock(session, async () => {
        if (!isCurrentAttempt()) {
          return;
        }
        const previousActive = session.activeRun;
        session.activeRun = undefined;
        try {
          await commitMutation(session, () => {
            const completedAt = new Date().toISOString();
            run.status = "finished";
            run.completedAt = completedAt;
            session.updatedAt = completedAt;
            const seq = (session.lastEventSeq += 1);
            return {
              changedRuns: [run],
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
          scheduleDispatch(session);
        } catch {
          session.activeRun = previousActive;
        }
      });
    } catch (error) {
      await withSessionLock(session, async () => {
        if (!isCurrentAttempt()) {
          return;
        }
        const previousActive = session.activeRun;
        session.activeRun = undefined;
        const safeError = toSafeErrorMessage(error);
        try {
          await commitMutation(session, () => {
            const completedAt = new Date().toISOString();
            run.status = "failed";
            run.errorMessage = safeError;
            run.completedAt = completedAt;
            session.updatedAt = completedAt;
            const seq = (session.lastEventSeq += 1);
            return {
              changedRuns: [run],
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
          scheduleDispatch(session);
        } catch {
          session.activeRun = previousActive;
        }
      });
    }
  }

  return {
    storageMode,

    async migrate(): Promise<void> {
      if (persistence !== undefined) {
        await persistence.migrate();
      }
    },

    async createSession(actor: SessionActor, input?: CreateSessionInput): Promise<SessionSummary> {
      const now = new Date().toISOString();
      const trimmedTitle = input?.title?.trim() ?? "";
      const title = trimmedTitle.length > 0 ? trimmedTitle : DEFAULT_SESSION_TITLE;
      const prevSequence = sequence;
      sequence += 1;
      const creator = toMemberInfo(actor);
      const session: InternalSession = {
        id: randomUUID(),
        title,
        creatorId: creator.githubId,
        creatorLogin: creator.login,
        turnHolderId: creator.githubId,
        turnHolderLogin: creator.login,
        participants: [creator],
        createdAt: now,
        updatedAt: now,
        order: sequence,
        lastEventSeq: 0,
        lastQueueOrder: 0,
        requestIndex: {},
        turns: [],
        runs: [],
        queue: [],
        events: [],
        dispatchScheduled: false,
        listeners: new Set(),
        lockTail: Promise.resolve(),
      };
      if (persistence !== undefined) {
        try {
          await persistence.saveSession(toPersistedRecord(session), {
            changedParticipants: session.participants,
            changedTurns: [],
            changedRuns: [],
          });
        } catch (error) {
          sequence = prevSequence;
          throw error;
        }
      }
      sessions.set(session.id, session);
      return toSummary(session);
    },

    async listSessions(query?: ListSessionsQuery): Promise<SessionSummary[]> {
      const creatorFilter = query?.creator?.trim() || "";
      const participantFilter = query?.participant?.trim() || "";
      const sort: SessionSortField =
        query?.sort === "created" || query?.sort === "title" || query?.sort === "updated"
          ? query.sort
          : "updated";
      const dir: SessionSortDir =
        query?.dir === "asc" || query?.dir === "desc"
          ? query.dir
          : sort === "title"
            ? "asc"
            : "desc";

      let items = [...sessions.values()];
      if (creatorFilter.length > 0) {
        items = items.filter((s) => s.creatorId === creatorFilter);
      }
      if (participantFilter.length > 0) {
        items = items.filter((s) => s.participants.some((p) => p.githubId === participantFilter));
      }

      items.sort((a, b) => {
        let cmp = 0;
        if (sort === "title") {
          cmp = a.title.localeCompare(b.title, "en", { sensitivity: "base" });
          if (cmp === 0) {
            cmp = a.order - b.order;
          }
        } else if (sort === "created") {
          cmp = a.createdAt.localeCompare(b.createdAt);
          if (cmp === 0) {
            cmp = a.order - b.order;
          }
        } else {
          cmp = a.updatedAt.localeCompare(b.updatedAt);
          if (cmp === 0) {
            cmp = a.order - b.order;
          }
        }
        return dir === "asc" ? cmp : -cmp;
      });

      return items.map(toSummary);
    },

    async getSession(sessionId: string): Promise<SessionSnapshot> {
      return toSnapshot(requireSession(sessionId));
    },

    async claimTurn(sessionId: string, actor: SessionActor): Promise<SessionSnapshot> {
      const session = requireSession(sessionId);
      return withSessionLock(session, async () => {
        const previousTurnHolderId = session.turnHolderId;
        return commitMutation(session, () => {
          const now = new Date().toISOString();
          session.turnHolderId = actor.githubId;
          session.turnHolderLogin = actor.login;
          session.updatedAt = now;
          const seq = (session.lastEventSeq += 1);
          return {
            event: {
              seq,
              type: "turn.claimed",
              sessionId: session.id,
              turnHolderId: session.turnHolderId,
              turnHolderLogin: session.turnHolderLogin,
              previousTurnHolderId,
            },
            result: toSnapshot(session),
          };
        });
      });
    },

    async submitPrompt(
      sessionId: string,
      actor: SessionActor,
      prompt: string,
      promptOptions?: SubmitPromptOptions,
    ): Promise<SubmitPromptResult> {
      const session = requireSession(sessionId);
      return withSessionLock(session, async () => {
        if (session.turnHolderId !== actor.githubId) {
          throw new TurnOwnershipError(session.id, actor.githubId, session.turnHolderId);
        }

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
              if (existingRun.prompt !== trimmedPrompt || existingRun.authorId !== actor.githubId) {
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

        const result = await commitMutation(session, () => {
          const now = new Date().toISOString();
          const runId = randomUUID();
          const userTurn: InternalTurn = {
            id: randomUUID(),
            role: "user",
            content: trimmedPrompt,
            authorId: actor.githubId,
            authorLogin: actor.login,
            runId,
            createdAt: now,
          };
          const assistantTurn: InternalTurn = {
            id: randomUUID(),
            role: "assistant",
            content: "",
            authorId: actor.githubId,
            authorLogin: actor.login,
            runId,
            createdAt: now,
          };
          session.lastQueueOrder += 1;
          const run: InternalRun = {
            id: runId,
            sessionId: session.id,
            authorId: actor.githubId,
            authorLogin: actor.login,
            prompt: trimmedPrompt,
            ...(requestId !== undefined ? { requestId } : {}),
            userTurnId: userTurn.id,
            assistantTurnId: assistantTurn.id,
            status: "queued",
            attemptId: 0,
            createdAt: now,
            queueOrder: session.lastQueueOrder,
          };

          const changedParticipants: SessionMemberInfo[] = [];
          if (!session.participants.some((p) => p.githubId === actor.githubId)) {
            const memberInfo = toMemberInfo(actor);
            session.participants.push(memberInfo);
            changedParticipants.push(memberInfo);
          }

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
            changedParticipants,
            changedTurns: [userTurn, assistantTurn],
            changedRuns: [run],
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
      });
    },

    async stopRun(sessionId: string, runId: string, actor: SessionActor): Promise<RunSnapshot> {
      const session = requireSession(sessionId);
      return withSessionLock(session, async () => {
        const run = requireRun(session, runId);

        if (run.authorId !== actor.githubId) {
          throw new RunOwnershipError(session.id, run.id, "stop", actor.githubId, run.authorId);
        }

        if (run.status !== "running" && run.status !== "waiting" && run.status !== "blocked") {
          throw new InvalidRunTransitionError(session.id, run.id, "stop", run.status);
        }

        const activeController =
          session.activeRun?.runId === run.id ? session.activeRun.controller : undefined;

        const previousActiveRun = session.activeRun;
        if (session.activeRun?.runId === run.id) {
          session.activeRun = undefined;
        }

        let stoppedRun: RunSnapshot;
        try {
          stoppedRun = await commitMutation(session, () => {
            const now = new Date().toISOString();
            run.attemptId += 1;
            run.status = "stopped";
            delete run.pendingQuestion;
            run.completedAt = now;
            session.updatedAt = now;
            const seq = (session.lastEventSeq += 1);
            const snapshot = cloneRun(run);
            return {
              changedRuns: [run],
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
      });
    },

    async resumeRun(sessionId: string, runId: string, actor: SessionActor): Promise<RunSnapshot> {
      const session = requireSession(sessionId);
      return withSessionLock(session, async () => {
        const run = requireRun(session, runId);

        if (run.authorId !== actor.githubId) {
          throw new RunOwnershipError(session.id, run.id, "resume", actor.githubId, run.authorId);
        }

        if (run.status !== "stopped") {
          throw new InvalidRunTransitionError(session.id, run.id, "resume", run.status);
        }

        const resumed = await commitMutation(session, () => {
          const now = new Date().toISOString();
          run.status = "queued";
          delete run.completedAt;
          delete run.errorMessage;
          session.lastQueueOrder += 1;
          run.queueOrder = session.lastQueueOrder;
          session.updatedAt = now;
          if (!session.queue.some((q) => q.id === run.id)) {
            session.queue.push(run);
          }
          const seq = (session.lastEventSeq += 1);
          const snapshot = cloneRun(run);
          return {
            changedRuns: [run],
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
      });
    },

    async answerRun(
      sessionId: string,
      runId: string,
      actor: SessionActor,
      answer: string,
    ): Promise<RunSnapshot> {
      const session = requireSession(sessionId);
      return withSessionLock(session, async () => {
        const run = requireRun(session, runId);

        if (run.authorId !== actor.githubId) {
          throw new RunOwnershipError(session.id, run.id, "answer", actor.githubId, run.authorId);
        }

        const trimmedAnswer = answer.trim();
        if (trimmedAnswer.length === 0) {
          throw new InvalidPromptError("Answer must not be empty.");
        }

        if (run.status !== "waiting") {
          throw new InvalidRunTransitionError(session.id, run.id, "answer", run.status);
        }

        const queued = await commitMutation(session, () => {
          const now = new Date().toISOString();
          run.answer = trimmedAnswer;
          delete run.pendingQuestion;
          run.status = "queued";
          session.lastQueueOrder += 1;
          run.queueOrder = session.lastQueueOrder;
          session.updatedAt = now;
          if (!session.queue.some((q) => q.id === run.id)) {
            session.queue.push(run);
          }
          const seq = (session.lastEventSeq += 1);
          const snapshot = cloneRun(run);
          return {
            changedRuns: [run],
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
      });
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

      await persistence.migrate();
      const loaded = await persistence.loadAll();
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
        const modifiedRuns: InternalRun[] = [];
        const modifiedTurns: InternalTurn[] = [];
        let maxQueueOrder = record.lastQueueOrder ?? 0;

        for (const run of runs) {
          if (run.queueOrder !== undefined && run.queueOrder > maxQueueOrder) {
            maxQueueOrder = run.queueOrder;
          }
          if (run.status === "running") {
            run.attemptId += 1;
            run.status = "queued";
            delete run.startedAt;
            delete run.completedAt;
            const assistantTurn = turns.find((t) => t.id === run.assistantTurnId);
            if (assistantTurn !== undefined) {
              assistantTurn.content = "";
              modifiedTurns.push(assistantTurn);
            }
            interruptedRuns.push(run);
            modifiedRuns.push(run);
          } else if (run.status === "queued") {
            queuedRuns.push(run);
          }
        }

        queuedRuns.sort((a, b) => {
          const qa = a.queueOrder ?? Number.MAX_SAFE_INTEGER;
          const qb = b.queueOrder ?? Number.MAX_SAFE_INTEGER;
          return qa - qb;
        });

        const creatorId = record.creatorId ?? "unknown";
        const creatorLogin = record.creatorLogin ?? "unknown";
        const turnHolderId = record.turnHolderId ?? creatorId;
        const turnHolderLogin = record.turnHolderLogin ?? creatorLogin;
        const participants = Array.isArray(record.participants)
          ? record.participants.map(cloneMemberInfo)
          : [{ githubId: creatorId, login: creatorLogin, avatarUrl: "" }];

        const session: InternalSession = {
          id: record.id,
          title: record.title,
          creatorId,
          creatorLogin,
          turnHolderId,
          turnHolderLogin,
          participants,
          createdAt: record.createdAt,
          updatedAt: record.updatedAt,
          order: record.order,
          lastEventSeq: record.lastEventSeq,
          lastQueueOrder: maxQueueOrder,
          requestIndex: { ...record.requestIndex },
          turns,
          runs,
          queue: [...interruptedRuns, ...queuedRuns],
          events,
          dispatchScheduled: false,
          listeners: new Set(),
          lockTail: Promise.resolve(),
        };

        sessions.set(session.id, session);
        if (modifiedRuns.length > 0) {
          await persistence.saveSession(toPersistedRecord(session), {
            changedParticipants: [],
            changedRuns: modifiedRuns.map(clonePersistedRun),
            changedTurns: modifiedTurns.map(cloneTurn),
          });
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
      unsubscribeCredentialChanges?.();

      const lockTails: Promise<void>[] = [];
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
        lockTails.push(session.lockTail);
      }

      await Promise.allSettled([...inFlightRuns, ...lockTails]);
      if (persistence !== undefined) {
        await persistence.dispose();
      }
    },
  };
}
