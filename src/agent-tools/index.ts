import {
  DuplicateMemoryRequestConflictError,
  InvalidMemoryInputError,
  MemoryNotFoundError,
  type MemoryEntry,
} from "../memory/index.ts";
import {
  RedactionError,
  defaultRedactor,
  formatSafeErrorForLog,
  type Redactor,
} from "../redaction/index.ts";
import {
  DuplicateRequestConflictError,
  InvalidPromptError,
  InvalidSessionQueryError,
  SessionNotFoundError,
  StaleAttemptError,
  type RunStatus,
  type SessionSearchMatch,
  type SessionSlice,
  type SessionSummary,
  type TurnSnapshot,
} from "../sessions/index.ts";
import { AgentToolInputError, AgentToolScopeError } from "./errors.ts";
import type {
  AgentRunContext,
  AgentToolName,
  AgentTools,
  AgentToolsOptions,
  BoundAgentTool,
} from "./types.ts";

export { AgentToolInputError, AgentToolScopeError, RedactionError };
export type {
  AgentRunContext,
  AgentToolName,
  AgentTools,
  AgentToolsOptions,
  BoundAgentTool,
};

export const AGENT_TOOL_NAMES: readonly AgentToolName[] = [
  "sessions.search",
  "sessions.query",
  "sessions.read",
  "sessions.write",
  "memory.search",
  "memory.query",
  "memory.read",
  "memory.write",
];

const GLOBAL_FORBIDDEN_CONTROL_KEYS: ReadonlySet<string> = new Set([
  "action",
  "control",
  "claimTurn",
  "stopRun",
  "resumeRun",
  "answerRun",
  "submitPrompt",
  "turnHolderId",
  "turnHolderLogin",
  "role",
  "kind",
  "attemptId",
  "runId",
  "sourceRunId",
  "sql",
  "querySql",
  "credential",
  "copilotToken",
  "githubToken",
]);

const VALID_RUN_STATUSES: ReadonlySet<RunStatus> = new Set([
  "queued",
  "running",
  "waiting",
  "stopped",
  "blocked",
  "finished",
  "failed",
]);

function freezeContext(raw: AgentRunContext): AgentRunContext {
  if (raw === null || typeof raw !== "object") {
    throw new AgentToolScopeError("Agent tool run context is required.");
  }
  const sessionId = typeof raw.sessionId === "string" ? raw.sessionId.trim() : "";
  const runId = typeof raw.runId === "string" ? raw.runId.trim() : "";
  const authorId = typeof raw.authorId === "string" ? raw.authorId.trim() : "";
  const authorLogin = typeof raw.authorLogin === "string" ? raw.authorLogin.trim() : "";
  const attemptId = raw.attemptId;

  if (
    sessionId.length === 0 ||
    runId.length === 0 ||
    authorId.length === 0 ||
    authorLogin.length === 0 ||
    !Number.isInteger(attemptId) ||
    attemptId < 1
  ) {
    throw new AgentToolScopeError(
      "Agent tool run context must include valid sessionId, runId, attemptId, authorId, and authorLogin.",
    );
  }

  return Object.freeze({
    sessionId,
    runId,
    attemptId,
    authorId,
    authorLogin,
  });
}

function assertPlainArgs(raw: unknown): Record<string, unknown> {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new AgentToolInputError("Tool arguments must be a JSON object.");
  }
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (GLOBAL_FORBIDDEN_CONTROL_KEYS.has(key)) {
      throw new AgentToolScopeError(
        `Model arguments may not specify forbidden scope or control field "${key}".`,
      );
    }
  }
  return record;
}

function assertAllowedKeys(
  args: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  scopeForbidden: ReadonlySet<string> = new Set(),
): void {
  for (const key of Object.keys(args)) {
    if (scopeForbidden.has(key)) {
      throw new AgentToolScopeError(
        `Model arguments cannot override immutable scope field "${key}".`,
      );
    }
    if (!allowed.has(key)) {
      throw new AgentToolInputError(`Unsupported tool argument "${key}".`);
    }
  }
}

function requireNonEmptyString(
  args: Record<string, unknown>,
  field: string,
): string {
  const value = args[field];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AgentToolInputError(`Argument "${field}" must be a non-empty string.`);
  }
  return value.trim();
}

function optionalString(
  args: Record<string, unknown>,
  field: string,
): string | undefined {
  const value = args[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "string") {
    throw new AgentToolInputError(`Argument "${field}" must be a string.`);
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalNullableString(
  args: Record<string, unknown>,
  field: string,
): string | null | undefined {
  const value = args[field];
  if (value === undefined) {
    return undefined;
  }
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new AgentToolInputError(`Argument "${field}" must be a string or null.`);
  }
  return value;
}

function optionalPositiveInt(
  args: Record<string, unknown>,
  field: string,
  max = 100,
): number | undefined {
  const value = args[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > max) {
    throw new AgentToolInputError(
      `Argument "${field}" must be an integer between 1 and ${max}.`,
    );
  }
  return value;
}

function optionalNonNegativeInt(
  args: Record<string, unknown>,
  field: string,
): number | undefined {
  const value = args[field];
  if (value === undefined) {
    return undefined;
  }
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new AgentToolInputError(`Argument "${field}" must be a non-negative integer.`);
  }
  return value;
}

function sanitizeSessionSummary(
  summary: SessionSummary,
  redactor: Redactor,
): SessionSummary {
  return {
    id: summary.id,
    title: redactor.redactText(summary.title),
    repository:
      summary.repository !== null ? redactor.redactText(summary.repository) : null,
    creatorId: summary.creatorId,
    creatorLogin: summary.creatorLogin,
    turnHolderId: summary.turnHolderId,
    turnHolderLogin: summary.turnHolderLogin,
    participants: summary.participants.map((p) => ({
      githubId: p.githubId,
      login: p.login,
      avatarUrl: p.avatarUrl,
    })),
    createdAt: summary.createdAt,
    updatedAt: summary.updatedAt,
    turnCount: summary.turnCount,
    ...(summary.activeRunStatus !== undefined
      ? { activeRunStatus: summary.activeRunStatus }
      : {}),
  };
}

function sanitizeTurn(turn: TurnSnapshot, redactor: Redactor): TurnSnapshot {
  return {
    id: turn.id,
    role: turn.role,
    ...(turn.kind !== undefined ? { kind: turn.kind } : {}),
    content: redactor.redactText(turn.content),
    authorId: turn.authorId,
    authorLogin: turn.authorLogin,
    ...(turn.runId !== undefined ? { runId: turn.runId } : {}),
    ...(turn.requestId !== undefined ? { requestId: turn.requestId } : {}),
    createdAt: turn.createdAt,
  };
}

function sanitizeSearchMatch(
  match: SessionSearchMatch,
  redactor: Redactor,
): SessionSearchMatch {
  return {
    sessionId: match.sessionId,
    title: redactor.redactText(match.title),
    repository:
      match.repository !== null ? redactor.redactText(match.repository) : null,
    ...(match.turnId !== undefined ? { turnId: match.turnId } : {}),
    ...(match.turnKind !== undefined ? { turnKind: match.turnKind } : {}),
    authorId: match.authorId,
    authorLogin: match.authorLogin,
    excerpt: redactor.redactText(match.excerpt),
    createdAt: match.createdAt,
  };
}

function sanitizeSessionSlice(
  slice: SessionSlice,
  redactor: Redactor,
): SessionSlice {
  return {
    session: sanitizeSessionSummary(slice.session, redactor),
    totalTurns: slice.totalTurns,
    offset: slice.offset,
    limit: slice.limit,
    hasMore: slice.hasMore,
    turns: slice.turns.map((t) => sanitizeTurn(t, redactor)),
  };
}

function sanitizeMemoryEntry(entry: MemoryEntry, redactor: Redactor): MemoryEntry {
  return {
    id: entry.id,
    title: redactor.redactText(entry.title),
    content: redactor.redactText(entry.content),
    authorId: entry.authorId,
    authorLogin: entry.authorLogin,
    ...(entry.sourceSessionId !== undefined
      ? { sourceSessionId: entry.sourceSessionId }
      : {}),
    ...(entry.sourceRunId !== undefined ? { sourceRunId: entry.sourceRunId } : {}),
    ...(entry.requestId !== undefined ? { requestId: entry.requestId } : {}),
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

function mapToolError(error: unknown, redactor: Redactor): never {
  if (
    error instanceof AgentToolInputError ||
    error instanceof AgentToolScopeError ||
    error instanceof RedactionError ||
    error instanceof StaleAttemptError ||
    error instanceof DuplicateRequestConflictError ||
    error instanceof DuplicateMemoryRequestConflictError ||
    error instanceof SessionNotFoundError ||
    error instanceof MemoryNotFoundError
  ) {
    throw error;
  }
  if (
    error instanceof InvalidSessionQueryError ||
    error instanceof InvalidPromptError ||
    error instanceof InvalidMemoryInputError
  ) {
    throw new AgentToolInputError(
      formatSafeErrorForLog(error, "Invalid tool input.", redactor),
    );
  }
  throw new Error(
    formatSafeErrorForLog(error, "Tool operation failed.", redactor),
  );
}

export function createAgentTools(options: AgentToolsOptions): AgentTools {
  const { sessions, memory } = options;
  const redactor = options.redactor ?? defaultRedactor;

  function createToolSet(rawContext: AgentRunContext): readonly BoundAgentTool[] {
    const ctx = freezeContext(rawContext);

    const sessionsSearchTool: BoundAgentTool = {
      name: "sessions.search",
      description:
        "Search shared sessions and conversation passages by text query. Returns redacted shared matches.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search text to match." },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        required: ["query"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["query", "limit"]));
          const query = requireNonEmptyString(args, "query");
          const limit = optionalPositiveInt(args, "limit");
          const matches = await sessions.searchSessions(
            query,
            limit !== undefined ? { limit } : undefined,
          );
          return {
            matches: matches.map((m) => sanitizeSearchMatch(m, redactor)),
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const sessionsQueryTool: BoundAgentTool = {
      name: "sessions.query",
      description:
        "Query shared sessions by structured filters (status, creatorId, participantId, createdAfter, createdBefore, repository). Filters are applied before limit.",
      parameters: {
        type: "object",
        properties: {
          status: {
            type: "string",
            enum: ["queued", "running", "waiting", "stopped", "blocked", "finished", "failed"],
          },
          creatorId: { type: "string" },
          participantId: { type: "string" },
          createdAfter: { type: "string" },
          createdBefore: { type: "string" },
          repository: { type: ["string", "null"] },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set([
              "status",
              "creatorId",
              "participantId",
              "createdAfter",
              "createdBefore",
              "repository",
              "limit",
            ]),
          );
          const rawStatus = optionalString(args, "status");
          let status: RunStatus | undefined;
          if (rawStatus !== undefined) {
            if (!VALID_RUN_STATUSES.has(rawStatus as RunStatus)) {
              throw new AgentToolInputError(`Invalid run status filter "${rawStatus}".`);
            }
            status = rawStatus as RunStatus;
          }
          const creatorId = optionalString(args, "creatorId");
          const participantId = optionalString(args, "participantId");
          const createdAfter = optionalString(args, "createdAfter");
          const createdBefore = optionalString(args, "createdBefore");
          const repository = optionalNullableString(args, "repository");
          const limit = optionalPositiveInt(args, "limit");

          const results = await sessions.querySessions(
            {
              ...(status !== undefined ? { status } : {}),
              ...(creatorId !== undefined ? { creatorId } : {}),
              ...(participantId !== undefined ? { participantId } : {}),
              ...(createdAfter !== undefined ? { createdAfter } : {}),
              ...(createdBefore !== undefined ? { createdBefore } : {}),
              ...(repository !== undefined ? { repository } : {}),
            },
            limit !== undefined ? { limit } : undefined,
          );
          return {
            sessions: results.map((s) => sanitizeSessionSummary(s, redactor)),
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const sessionsReadTool: BoundAgentTool = {
      name: "sessions.read",
      description:
        "Read a shared session summary and bounded turn slice by sessionId.",
      parameters: {
        type: "object",
        properties: {
          sessionId: { type: "string" },
          offset: { type: "integer", minimum: 0 },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        required: ["sessionId"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["sessionId", "offset", "limit"]));
          const sessionId = requireNonEmptyString(args, "sessionId");
          const offset = optionalNonNegativeInt(args, "offset");
          const limit = optionalPositiveInt(args, "limit");
          const slice = await sessions.readSessionSlice(sessionId, {
            ...(offset !== undefined ? { offset } : {}),
            ...(limit !== undefined ? { limit } : {}),
          });
          return sanitizeSessionSlice(slice, redactor);
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const sessionsWriteTool: BoundAgentTool = {
      name: "sessions.write",
      description:
        "Append a redacted, attributed agent note to the current session only. Idempotent by requestId; cannot impersonate humans, write to other sessions, or change run state.",
      parameters: {
        type: "object",
        properties: {
          content: { type: "string" },
          requestId: { type: "string" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          // Reject forged sessionId (cross-session write), author impersonation, history rewrite, or state mutation.
          if (args.sessionId !== undefined) {
            if (typeof args.sessionId !== "string" || args.sessionId.trim() !== ctx.sessionId) {
              throw new AgentToolScopeError(
                "sessions.write is strictly scoped to the active run's current session.",
              );
            }
          }
          assertAllowedKeys(
            args,
            new Set(["content", "requestId", "sessionId"]),
            new Set(["authorId", "authorLogin", "status", "turnId", "userId"]),
          );
          const content = requireNonEmptyString(args, "content");
          const requestId = optionalString(args, "requestId");

          const result = await sessions.appendAgentNote({
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            attemptId: ctx.attemptId,
            content,
            ...(requestId !== undefined ? { requestId } : {}),
          });
          return {
            turn: sanitizeTurn(result.turn, redactor),
            deduplicated: result.deduplicated,
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const memorySearchTool: BoundAgentTool = {
      name: "memory.search",
      description:
        "Search shared memory entries by text query. Returns redacted shared entries.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        required: ["query"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["query", "limit"]));
          const query = requireNonEmptyString(args, "query");
          const limit = optionalPositiveInt(args, "limit");
          const entries = await memory.search(
            query,
            limit !== undefined ? { limit } : undefined,
          );
          return {
            entries: entries.map((e) => sanitizeMemoryEntry(e, redactor)),
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const memoryQueryTool: BoundAgentTool = {
      name: "memory.query",
      description:
        "Query shared memory entries by structured filters (authorId, createdAfter, createdBefore, sourceSessionId) without requiring a text search term. Filters are applied before limit.",
      parameters: {
        type: "object",
        properties: {
          authorId: { type: "string" },
          createdAfter: { type: "string" },
          createdBefore: { type: "string" },
          sourceSessionId: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 100 },
        },
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set([
              "authorId",
              "createdAfter",
              "createdBefore",
              "sourceSessionId",
              "limit",
            ]),
          );
          const authorId = optionalString(args, "authorId");
          const createdAfter = optionalString(args, "createdAfter");
          const createdBefore = optionalString(args, "createdBefore");
          const sourceSessionId = optionalString(args, "sourceSessionId");
          const limit = optionalPositiveInt(args, "limit");

          const entries = await memory.query(
            {
              ...(authorId !== undefined ? { authorId } : {}),
              ...(createdAfter !== undefined ? { createdAfter } : {}),
              ...(createdBefore !== undefined ? { createdBefore } : {}),
              ...(sourceSessionId !== undefined ? { sourceSessionId } : {}),
            },
            limit !== undefined ? { limit } : undefined,
          );
          return {
            entries: entries.map((e) => sanitizeMemoryEntry(e, redactor)),
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const memoryReadTool: BoundAgentTool = {
      name: "memory.read",
      description: "Read a single shared memory entry by ID with attribution.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["id"]));
          const id = requireNonEmptyString(args, "id");
          const entry = await memory.read(id);
          return {
            entry: sanitizeMemoryEntry(entry, redactor),
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const memoryWriteTool: BoundAgentTool = {
      name: "memory.write",
      description:
        "Record a redacted shared memory entry attributed to the active run's original author and session. Fenced by active attemptId and idempotent by requestId.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string" },
          content: { type: "string" },
          requestId: { type: "string" },
        },
        required: ["content"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          if (args.sourceSessionId !== undefined) {
            if (
              typeof args.sourceSessionId !== "string" ||
              args.sourceSessionId.trim() !== ctx.sessionId
            ) {
              throw new AgentToolScopeError(
                "memory.write sourceSessionId cannot be forged for another session.",
              );
            }
          }
          assertAllowedKeys(
            args,
            new Set(["title", "content", "requestId", "sourceSessionId"]),
            new Set(["authorId", "authorLogin", "userId", "sessionId", "status"]),
          );
          const title = optionalString(args, "title");
          const content = requireNonEmptyString(args, "content");
          const requestId = optionalString(args, "requestId");

          const result = await sessions.withActiveAttemptGuard(
            ctx.sessionId,
            ctx.runId,
            ctx.attemptId,
            async () =>
              memory.write(
                {
                  ...(title !== undefined ? { title } : {}),
                  content,
                  authorId: ctx.authorId,
                  authorLogin: ctx.authorLogin,
                  sourceSessionId: ctx.sessionId,
                  sourceRunId: ctx.runId,
                  ...(requestId !== undefined ? { requestId } : {}),
                },
                {
                  beforeCommit: () => {
                    sessions.assertActiveAttempt(
                      ctx.sessionId,
                      ctx.runId,
                      ctx.attemptId,
                    );
                  },
                },
              ),
          );

          return {
            entry: sanitizeMemoryEntry(result.entry, redactor),
            deduplicated: result.deduplicated,
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    return [
      sessionsSearchTool,
      sessionsQueryTool,
      sessionsReadTool,
      sessionsWriteTool,
      memorySearchTool,
      memoryQueryTool,
      memoryReadTool,
      memoryWriteTool,
    ];
  }

  return {
    createToolSet,
    async invokeTool(
      context: AgentRunContext,
      toolName: string,
      args: unknown,
    ): Promise<unknown> {
      const tools = createToolSet(context);
      const tool = tools.find((t) => t.name === toolName);
      if (tool === undefined) {
        throw new AgentToolScopeError(`Unknown or disallowed agent tool "${toolName}".`);
      }
      return tool.handler(args as Record<string, unknown>);
    },
  };
}
