import { createHash } from "node:crypto";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  type MergeMethod,
} from "../github/index.ts";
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
import {
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_DEVCONTAINER_IMAGE,
  DEFAULT_DEVCONTAINER_USER,
  DEVCONTAINER_NAME_PATTERN,
  MAX_COMMAND_TIMEOUT_MS,
  createDockerDevContainerRunner,
  defaultDockerCliExecutor,
  type DockerCliExecOptions,
  type DockerCliExecResult,
  type DockerCliExecutor,
  type DockerDevContainerRunnerOptions,
} from "./devcontainer.ts";
import {
  AgentToolInputError,
  AgentToolScopeError,
  DevContainerStartupError,
} from "./errors.ts";
import type {
  AgentRunContext,
  AgentToolName,
  AgentTools,
  AgentToolsOptions,
  BoundAgentTool,
  DevContainerRunRequest,
  DevContainerRunResult,
  DevContainerRunner,
} from "./types.ts";
import {
  readConfinedWorkspaceFile,
  writeConfinedArtifactFile,
  writeConfinedWorkspaceFile,
} from "./workspace-fs.ts";

export {
  AgentToolInputError,
  AgentToolScopeError,
  DEFAULT_COMMAND_TIMEOUT_MS,
  DEFAULT_DEVCONTAINER_IMAGE,
  DEFAULT_DEVCONTAINER_USER,
  DEVCONTAINER_NAME_PATTERN,
  DevContainerStartupError,
  MAX_COMMAND_TIMEOUT_MS,
  RedactionError,
  createDockerDevContainerRunner,
  defaultDockerCliExecutor,
};
export type {
  AgentRunContext,
  AgentToolName,
  AgentTools,
  AgentToolsOptions,
  BoundAgentTool,
  DevContainerRunRequest,
  DevContainerRunResult,
  DevContainerRunner,
  DockerCliExecOptions,
  DockerCliExecResult,
  DockerCliExecutor,
  DockerDevContainerRunnerOptions,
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
  "workspace.readFile",
  "workspace.writeFile",
  "workspace.writeArtifact",
  "workspace.runCommand",
  "github.pushBranch",
  "github.openPullRequest",
  "github.getPullRequestStatus",
  "github.mergePullRequest",
  "github.replyToPullRequest",
  "sessions.block",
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
  "worktreePath",
  "image",
  "dockerfile",
  "devcontainer",
  "network",
  "mounts",
  "volumes",
  "dockerArgs",
  "privileged",
  "capAdd",
  "socket",
  "hostFallback",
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

  const worktreePath =
    typeof raw.worktreePath === "string" && raw.worktreePath.trim().length > 0
      ? raw.worktreePath.trim()
      : undefined;

  return Object.freeze({
    sessionId,
    runId,
    attemptId,
    authorId,
    authorLogin,
    ...(worktreePath !== undefined ? { worktreePath } : {}),
    ...(raw.signal !== undefined ? { signal: raw.signal } : {}),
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
    error instanceof DevContainerStartupError ||
    error instanceof GitHubAuthError ||
    error instanceof GitHubConflictError ||
    error instanceof GitHubNotFoundError ||
    error instanceof GitHubAdapterError ||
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
  const { sessions, memory, github } = options;
  const redactor = options.redactor ?? defaultRedactor;
  const devContainerRunner = options.devContainerRunner;
  const maxCommandTimeoutMs = Math.min(
    Math.max(1_000, options.maxCommandTimeoutMs ?? MAX_COMMAND_TIMEOUT_MS),
    MAX_COMMAND_TIMEOUT_MS,
  );
  const runWorkspaceLocks = new Map<string, Promise<void>>();

  async function withRunWorkspaceLock<T>(
    runId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const prev = runWorkspaceLocks.get(runId) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    runWorkspaceLocks.set(runId, tail);
    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (runWorkspaceLocks.get(runId) === tail) {
        runWorkspaceLocks.delete(runId);
      }
    }
  }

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
          entryId: { type: "string", description: "Existing Memory entry ID to update; omit to create." },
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
            new Set(["entryId", "title", "content", "requestId", "sourceSessionId"]),
            new Set(["authorId", "authorLogin", "userId", "sessionId", "status"]),
          );
          const title = optionalString(args, "title");
          const entryId = optionalString(args, "entryId");
          const content = requireNonEmptyString(args, "content");
          const requestId = optionalString(args, "requestId");

          const result = await sessions.withActiveAttemptGuard(
            ctx.sessionId,
            ctx.runId,
            ctx.attemptId,
            async () =>
              memory.write(
                {
                  ...(entryId !== undefined ? { entryId } : {}),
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

    const workspaceReadFileTool: BoundAgentTool = {
      name: "workspace.readFile",
      description:
        "Read a UTF-8 file strictly inside the active run's own Git worktree. Rejects absolute paths, traversal, and escaping symlinks; returns redacted content without host paths.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside /workspace." },
        },
        required: ["path"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["path"]), new Set(["root", "cwd", "dir"]));
          const relPath = requireNonEmptyString(args, "path");
          sessions.assertActiveAttempt(ctx.sessionId, ctx.runId, ctx.attemptId);
          const file = await readConfinedWorkspaceFile(ctx.worktreePath, relPath);
          const safeContent = redactor.redactText(file.content);
          return {
            path: file.path,
            content: safeContent,
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const workspaceWriteFileTool: BoundAgentTool = {
      name: "workspace.writeFile",
      description:
        "Write a UTF-8 file strictly inside the active run's own Git worktree. Fenced by active attemptId; rejects absolute paths, traversal, and symlinks.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside /workspace." },
          content: { type: "string", description: "UTF-8 file contents to write." },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["path", "content"]), new Set(["root", "cwd", "dir"]));
          const relPath = requireNonEmptyString(args, "path");
          if (typeof args.content !== "string") {
            throw new AgentToolInputError('Argument "content" must be a string.');
          }
          const content = args.content;

          return await withRunWorkspaceLock(ctx.runId, async () =>
            sessions.withActiveAttemptGuard(
              ctx.sessionId,
              ctx.runId,
              ctx.attemptId,
              async () => writeConfinedWorkspaceFile(ctx.worktreePath, relPath, content),
            ),
          );
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const workspaceWriteArtifactTool: BoundAgentTool = {
      name: "workspace.writeArtifact",
      description:
        "Write a UTF-8 session artifact strictly inside the active run's own <authorCopilotHome>/session-state/<sdkSessionId>/files/ directory. Fenced by active attemptId and durable sdkSessionId binding; rejects absolute paths, traversal, NUL bytes, and symlinks.",
      parameters: {
        type: "object",
        properties: {
          relativePath: {
            type: "string",
            description: "Relative file path inside the run's session artifacts files/ directory.",
          },
          content: {
            type: "string",
            description: "UTF-8 artifact file contents to write.",
          },
        },
        required: ["relativePath", "content"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set(["relativePath", "content"]),
            new Set([
              "sdkSessionId",
              "authorId",
              "authorLogin",
              "sessionId",
              "root",
              "cwd",
              "dir",
              "artifactsDir",
              "copilotHome",
            ]),
          );
          const relPath = requireNonEmptyString(args, "relativePath");
          if (typeof args.content !== "string") {
            throw new AgentToolInputError('Argument "content" must be a string.');
          }
          const content = args.content;

          return await withRunWorkspaceLock(ctx.runId, async () =>
            sessions.withActiveAttemptGuard(
              ctx.sessionId,
              ctx.runId,
              ctx.attemptId,
              async () => {
                const filesDir = await sessions.resolveRunArtifactsDir(
                  ctx.sessionId,
                  ctx.runId,
                  ctx.attemptId,
                );
                return writeConfinedArtifactFile(filesDir, relPath, content);
              },
            ),
          );
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const workspaceRunCommandTool: BoundAgentTool = {
      name: "workspace.runCommand",
      description:
        "Run a build or test command exclusively inside a disposable non-root dev container mounted only to the active run's writable worktree. The default trusted image includes Node, Git, make and g++; gh, credentials and network access are intentionally unavailable. Use github tools for authenticated remote operations. For long commands set timeoutMs explicitly, up to 120000. Fails closed on startup errors with zero host fallback.",
      parameters: {
        type: "object",
        properties: {
          command: {
            type: "string",
            description: "Shell command line inside the container when args is omitted or empty; otherwise the executable name.",
          },
          args: {
            type: "array",
            items: { type: "string" },
            description: "Nonempty args selects direct executable mode: every argument stays literal. Omit or pass [] to run command through the container's sh -c.",
          },
          timeoutMs: {
            type: "integer",
            minimum: 100,
            maximum: MAX_COMMAND_TIMEOUT_MS,
          },
        },
        required: ["command"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          options.assertWritable?.();
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set(["command", "args", "timeoutMs"]),
            new Set(["root", "cwd", "dir", "env", "user", "shell"]),
          );
          const command = requireNonEmptyString(args, "command");
          let cmdArgs: string[] = [];
          if (args.args !== undefined) {
            if (
              !Array.isArray(args.args) ||
              !args.args.every((item) => typeof item === "string")
            ) {
              throw new AgentToolInputError(
                'Argument "args" must be an array of strings.',
              );
            }
            cmdArgs = args.args as string[];
          }
          let timeoutMs: number | undefined;
          if (args.timeoutMs !== undefined) {
            if (
              typeof args.timeoutMs !== "number" ||
              !Number.isInteger(args.timeoutMs) ||
              args.timeoutMs < 100 ||
              args.timeoutMs > maxCommandTimeoutMs
            ) {
              throw new AgentToolInputError(
                `Argument "timeoutMs" must be an integer between 100 and ${maxCommandTimeoutMs}.`,
              );
            }
            timeoutMs = args.timeoutMs;
          }

          sessions.assertActiveAttempt(ctx.sessionId, ctx.runId, ctx.attemptId);
          if (ctx.worktreePath === undefined || ctx.worktreePath.trim().length === 0) {
            throw new AgentToolScopeError(
              "Run workspace root is not provisioned for this attempt.",
            );
          }
          const worktreePath = ctx.worktreePath;

          return await withRunWorkspaceLock(ctx.runId, async () => {
            sessions.assertActiveAttempt(ctx.sessionId, ctx.runId, ctx.attemptId);
            if (devContainerRunner === undefined) {
              const startupErr = new DevContainerStartupError(
                "No DevContainerRunner is configured for workspace command execution.",
              );
              const safeBlockMessage = redactor.redactForStorage(
                `${startupErr.message} Next action: ${startupErr.nextAction}`,
              );
              await sessions.blockRunForAttempt(
                ctx.sessionId,
                ctx.runId,
                ctx.attemptId,
                safeBlockMessage,
              );
              throw new DevContainerStartupError(safeBlockMessage, {
                nextAction: startupErr.nextAction,
              });
            }

            try {
              const result = await devContainerRunner.runCommand({
                runId: ctx.runId,
                worktreePath,
                command: cmdArgs.length > 0 ? command : "sh",
                args: cmdArgs.length > 0 ? cmdArgs : ["-c", command],
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
                ...(ctx.signal !== undefined ? { signal: ctx.signal } : {}),
              });
              return {
                containerName: result.containerName,
                exitCode: result.exitCode,
                stdout: redactor.redactText(result.stdout),
                stderr: redactor.redactText(result.stderr),
                timedOut: result.timedOut,
                aborted: result.aborted,
              };
            } catch (error) {
              if (error instanceof DevContainerStartupError) {
                const safeDetail = formatSafeErrorForLog(
                  error,
                  "Dev container failed to start.",
                  redactor,
                );
                const safeBlockMessage = redactor.redactForStorage(
                  `${safeDetail} Next action: ${error.nextAction}`,
                );
                await sessions.blockRunForAttempt(
                  ctx.sessionId,
                  ctx.runId,
                  ctx.attemptId,
                  safeBlockMessage,
                );
                throw new DevContainerStartupError(safeBlockMessage, {
                  nextAction: error.nextAction,
                });
              }
              throw error;
            }
          });
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    function resolveScopedRepo(
      requestedRepo: string | undefined,
      sessionRepo: string | null,
    ): string {
      if (sessionRepo !== null && sessionRepo.trim().length > 0) {
        const boundRepo = sessionRepo.trim();
        if (requestedRepo !== undefined && requestedRepo !== boundRepo) {
          throw new AgentToolScopeError(
            `Repository "${requestedRepo}" does not match session repository "${boundRepo}".`,
          );
        }
        return boundRepo;
      }
      if (requestedRepo !== undefined && requestedRepo.length > 0) {
        return requestedRepo;
      }
      throw new AgentToolInputError(
        'Argument "repo" is required when the session is not bound to a repository.',
      );
    }

    const githubForbiddenKeys = new Set([
      "authorId",
      "authorLogin",
      "userId",
      "createdByGithubId",
      "sessionId",
      "token",
      "authorization",
    ]);

    const githubPushBranchTool: BoundAgentTool = {
      name: "github.pushBranch",
      description:
        "Push a tested commit SHA to a branch on GitHub using the active run's original author credentials.",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string" },
          branch: { type: "string" },
          headSha: { type: "string" },
          commitMessage: { type: "string" },
        },
        required: ["branch"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          options.assertWritable?.();
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set(["repo", "branch", "headSha", "commitMessage"]),
            githubForbiddenKeys,
          );
          if (github === undefined) {
            throw new GitHubAdapterError("GitHub adapter is not configured.", { statusCode: 503 });
          }
          const requestedRepo = optionalString(args, "repo");
          const branch = requireNonEmptyString(args, "branch");
          const headSha = optionalString(args, "headSha");
          const commitMessage = optionalString(args, "commitMessage");

          const ghCtx = await sessions.resolveRunGitHubContext(
            ctx.sessionId,
            ctx.runId,
            ctx.attemptId,
          );
          const repo = resolveScopedRepo(requestedRepo, ghCtx.repository);
          const resolvedWorktreePath = ghCtx.worktreePath ?? ctx.worktreePath;

          const writeId = await sessions.recordGitHubWrite({
            sessionId: ctx.sessionId, runId: ctx.runId, attemptId: ctx.attemptId,
            kind: "push", repo, branch,
            ...(headSha !== undefined ? { expectedHeadSha: headSha } : {}),
          });
          const pushed = await github.pushBranch({
            repo,
            branch,
            ...(headSha !== undefined ? { headSha } : {}),
            ...(resolvedWorktreePath !== undefined ? { worktreePath: resolvedWorktreePath } : {}),
            authorId: ghCtx.authorId,
            authorLogin: ghCtx.authorLogin,
            githubToken: ghCtx.githubToken,
            ...(commitMessage !== undefined ? { commitMessage } : {}),
            onPrepared: (sha: string) => sessions.prepareGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, writeId, sha),
          }).catch(async (error: unknown) => {
            if (error instanceof GitHubConflictError || error instanceof GitHubAuthError || error instanceof GitHubNotFoundError) {
              await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, writeId, { rejected: true });
            }
            throw error;
          });
          await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, writeId, pushed.headSha);

          // If this run already has an open PR on this repo/branch, update its tracked headSha.
          const existingPrs = await sessions.listSessionPullRequests(ctx.sessionId);
          const matchingPr = existingPrs.find(
            (pr) =>
              pr.runId === ctx.runId &&
              pr.repo === repo &&
              pr.branch === branch &&
              pr.status !== "merged" &&
              pr.status !== "closed",
          );
          if (matchingPr !== undefined) {
            await sessions.updatePrIntent({
              sessionId: ctx.sessionId,
              runId: ctx.runId,
              attemptId: ctx.attemptId,
              intentId: matchingPr.intentId,
              headSha: pushed.headSha,
              status: "open",
            });
          }

          return {
            repo: pushed.repo,
            branch: pushed.branch,
            headSha: pushed.headSha,
            pushedByGithubId: pushed.pushedByGithubId,
            pushedAt: pushed.pushedAt,
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const githubOpenPullRequestTool: BoundAgentTool = {
      name: "github.openPullRequest",
      description:
        "Record a durable PR intent and open a pull request on GitHub using the active run's original author credentials.",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string" },
          branch: { type: "string" },
          baseBranch: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          headSha: { type: "string" },
          intentId: { type: "string" },
        },
        required: ["branch", "title", "headSha"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          options.assertWritable?.();
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set(["repo", "branch", "baseBranch", "title", "body", "headSha", "intentId"]),
            githubForbiddenKeys,
          );
          if (github === undefined) {
            throw new GitHubAdapterError("GitHub adapter is not configured.", { statusCode: 503 });
          }
          const requestedRepo = optionalString(args, "repo");
          const branch = requireNonEmptyString(args, "branch");
          const baseBranch = optionalString(args, "baseBranch");
          const title = requireNonEmptyString(args, "title");
          const body = optionalString(args, "body");
          const headSha = requireNonEmptyString(args, "headSha");
          const requestedIntentId = optionalString(args, "intentId");

          const ghCtx = await sessions.resolveRunGitHubContext(
            ctx.sessionId,
            ctx.runId,
            ctx.attemptId,
          );
          const repo = resolveScopedRepo(requestedRepo, ghCtx.repository);
          const intentId =
            requestedIntentId !== undefined && requestedIntentId.length > 0
              ? requestedIntentId
              : `pr-intent-${ctx.runId}-${repo.replace(/[^a-zA-Z0-9._-]/g, "_")}-${branch.replace(/[^a-zA-Z0-9._-]/g, "_")}`;

          // 1. Persist durable intent BEFORE external GitHub write (INV-4).
          await sessions.recordPrIntent({
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            attemptId: ctx.attemptId,
            intentId,
            repo,
            branch,
            title,
            headSha,
          });

          // 2. Dispatch external PR creation using author's GitHub credentials (INV-3).
          const created = await github.openPullRequest({
            intentId,
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            repo,
            branch,
            ...(baseBranch !== undefined ? { baseBranch } : {}),
            title,
            ...(body !== undefined ? { body } : {}),
            headSha,
            authorId: ghCtx.authorId,
            authorLogin: ghCtx.authorLogin,
            githubToken: ghCtx.githubToken,
          });

          // 3. Persist confirmed PR metadata and emit pr.updated.
          const updated = await sessions.updatePrIntent({
            sessionId: ctx.sessionId,
            runId: ctx.runId,
            attemptId: ctx.attemptId,
            intentId,
            prNumber: created.prNumber,
            url: created.url,
            title: created.title,
            headSha: created.headSha,
            status: created.status,
          });

          return {
            intentId: updated.intentId,
            repo: updated.repo,
            branch: updated.branch,
            prNumber: updated.prNumber,
            url: updated.url,
            title: redactor.redactText(updated.title),
            headSha: updated.headSha,
            status: updated.status,
            createdByGithubId: updated.createdByGithubId,
            nextAction: "Finish this turn. The server will monitor CI/reviews and resume this run with repair feedback or approval; do not poll, sleep, or try merging early.",
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const githubGetPullRequestStatusTool: BoundAgentTool = {
      name: "github.getPullRequestStatus",
      description: "Read this run's tracked PR head, CI checks and review feedback as the original author. The server handles ongoing monitoring; do not poll in a loop.",
      parameters: {
        type: "object",
        properties: { prNumber: { type: "integer", minimum: 1 } },
        required: ["prNumber"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["prNumber"]), githubForbiddenKeys);
          const prNumber = args.prNumber;
          if (typeof prNumber !== "number" || !Number.isSafeInteger(prNumber) || prNumber < 1) {
            throw new AgentToolInputError("prNumber must be a positive integer.");
          }
          const ghCtx = await sessions.resolveRunGitHubContext(ctx.sessionId, ctx.runId, ctx.attemptId);
          const repo = resolveScopedRepo(undefined, ghCtx.repository);
          const prs = await sessions.listSessionPullRequests(ctx.sessionId);
          const tracked = prs.find((pr) => pr.runId === ctx.runId && pr.repo === repo && pr.prNumber === prNumber);
          if (!tracked) throw new AgentToolScopeError("Status target must be a PR created by this run.");
          if (!github?.getPullRequestStatus) {
            throw new GitHubAdapterError("PR status observation is not available.", { statusCode: 503 });
          }
          const observation = await github.getPullRequestStatus({
            repo, prNumber, intentId: tracked.intentId,
            githubToken: ghCtx.githubToken, authorLogin: ghCtx.authorLogin, caller: "observer",
          });
          sessions.assertActiveAttempt(ctx.sessionId, ctx.runId, ctx.attemptId);
          return {
            ...observation,
            title: redactor.redactForDisplay(observation.title),
            ...(observation.feedbackSummary !== undefined
              ? { feedbackSummary: redactor.redactForDisplay(observation.feedbackSummary) }
              : {}),
            nextAction: "Finish this turn after any assigned repair. The server monitors this PR and resumes the run with actionable feedback or an approved head SHA.",
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const githubMergePullRequestTool: BoundAgentTool = {
      name: "github.mergePullRequest",
      description:
        "Merge an approved pull request pinned strictly to expectedHeadSha (409 conflict on stale SHA) using the original author's credentials.",
      parameters: {
        type: "object",
        properties: {
          repo: { type: "string" },
          prNumber: { type: "integer", minimum: 1 },
          expectedHeadSha: { type: "string" },
          mergeMethod: { type: "string", enum: ["merge", "squash", "rebase"] },
        },
        required: ["prNumber", "expectedHeadSha"],
        additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          options.assertWritable?.();
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(
            args,
            new Set(["repo", "prNumber", "expectedHeadSha", "mergeMethod"]),
            githubForbiddenKeys,
          );
          if (github === undefined) {
            throw new GitHubAdapterError("GitHub adapter is not configured.", { statusCode: 503 });
          }
          const requestedRepo = optionalString(args, "repo");
          const prNumber = args.prNumber;
          if (typeof prNumber !== "number" || !Number.isInteger(prNumber) || prNumber < 1) {
            throw new AgentToolInputError('Argument "prNumber" must be a positive integer.');
          }
          const expectedHeadSha = requireNonEmptyString(args, "expectedHeadSha");
          const rawMergeMethod = optionalString(args, "mergeMethod");
          let mergeMethod: MergeMethod | undefined;
          if (rawMergeMethod !== undefined) {
            if (
              rawMergeMethod !== "merge" &&
              rawMergeMethod !== "squash" &&
              rawMergeMethod !== "rebase"
            ) {
              throw new AgentToolInputError(
                'Argument "mergeMethod" must be "merge", "squash", or "rebase".',
              );
            }
            mergeMethod = rawMergeMethod;
          }

          const ghCtx = await sessions.resolveRunGitHubContext(
            ctx.sessionId,
            ctx.runId,
            ctx.attemptId,
          );
          const repo = resolveScopedRepo(requestedRepo, ghCtx.repository);

          const writeId = await sessions.recordGitHubWrite({
            sessionId: ctx.sessionId, runId: ctx.runId, attemptId: ctx.attemptId,
            kind: "merge", repo, prNumber, expectedHeadSha,
          });
          const merged = await github.mergePullRequest({
            repo,
            prNumber,
            expectedHeadSha,
            authorId: ghCtx.authorId,
            authorLogin: ghCtx.authorLogin,
            githubToken: ghCtx.githubToken,
            ...(mergeMethod !== undefined ? { mergeMethod } : {}),
          }).catch(async (error: unknown) => {
            if (error instanceof GitHubConflictError || error instanceof GitHubAuthError || error instanceof GitHubNotFoundError) {
              await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, writeId, { rejected: true });
            }
            throw error;
          });
          await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, writeId, merged.headSha);

          const existingPrs = await sessions.listSessionPullRequests(ctx.sessionId);
          const matchingPr = existingPrs.find(
            (pr) => pr.runId === ctx.runId && pr.repo === repo && pr.prNumber === prNumber,
          );
          if (matchingPr !== undefined) {
            await sessions.updatePrIntent({
              sessionId: ctx.sessionId,
              runId: ctx.runId,
              attemptId: ctx.attemptId,
              intentId: matchingPr.intentId,
              headSha: merged.headSha,
              status: "merged",
            });
          }

          return {
            repo: merged.repo,
            prNumber: merged.prNumber,
            url: merged.url,
            headSha: merged.headSha,
            status: merged.status,
            mergedAt: merged.mergedAt,
          };
        } catch (error) {
          mapToolError(error, redactor);
        }
      },
    };

    const githubReplyTool: BoundAgentTool = {
      name: "github.replyToPullRequest",
      description: "Answer this run's PR as its original author without a commit. Omit threadAction for a top-level answer. For inline feedback use threadAction=reply with threadId, expectedHeadSha and body; then separately threadAction=resolve for that addressed thread/head only. Resolution requires a confirmed inline answer, never approves or dismisses a review, and must be justified by the user's task. Use a different stable requestId for each effect; never bulk-resolve.",
      parameters: {
        type: "object",
        properties: { prNumber: { type: "integer", minimum: 1 }, body: { type: "string" }, requestId: { type: "string" },
          threadAction: { type: "string", enum: ["reply", "resolve"] }, threadId: { type: "string" }, expectedHeadSha: { type: "string" } },
        required: ["prNumber", "requestId"], additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          options.assertWritable?.();
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["prNumber", "body", "requestId", "threadAction", "threadId", "expectedHeadSha"]), githubForbiddenKeys);
          if (!github?.replyToPullRequest) throw new GitHubAdapterError("PR replies are not available.", { statusCode: 503 });
          const action = optionalString(args, "threadAction");
          if (action !== undefined && action !== "reply" && action !== "resolve") throw new AgentToolInputError("action must be reply or resolve.");
          const body = action === "resolve" ? optionalString(args, "body") ?? "" : requireNonEmptyString(args, "body");
          const threadId = optionalString(args, "threadId");
          const expectedHeadSha = optionalString(args, "expectedHeadSha");
          if (action ? (!threadId || !expectedHeadSha || !/^[a-fA-F0-9]{7,40}$/.test(expectedHeadSha))
            : (threadId !== undefined || expectedHeadSha !== undefined)) {
            throw new AgentToolInputError("Inline actions require threadAction, threadId and expectedHeadSha together.");
          }
          const requestId = requireNonEmptyString(args, "requestId");
          const prNumber = args.prNumber;
          if (typeof prNumber !== "number" || !Number.isSafeInteger(prNumber) || prNumber < 1) throw new AgentToolInputError("prNumber must be a positive integer.");
          const ghCtx = await sessions.resolveRunGitHubContext(ctx.sessionId, ctx.runId, ctx.attemptId);
          const repo = resolveScopedRepo(undefined, ghCtx.repository);
          const prs = await sessions.listSessionPullRequests(ctx.sessionId);
          const tracked = prs.find((pr) => pr.runId === ctx.runId && pr.repo === repo && pr.prNumber === prNumber);
          if (!tracked) {
            throw new AgentToolScopeError("Reply target must be a PR created by this run.");
          }
          const intentId = await sessions.recordGitHubWrite({
            sessionId: ctx.sessionId, runId: ctx.runId, attemptId: ctx.attemptId,
            kind: "reply", repo, prNumber, requestId,
            payloadFingerprint: createHash("sha256").update(body).digest("hex"),
            replyBody: redactor.redactForStorage(body),
            ...(action ? { action, threadId, expectedHeadSha, branch: tracked.branch } : {}),
          });
          const { write, firstDispatch } = await sessions.claimGitHubReplyDispatch(ctx.sessionId, ctx.runId, ctx.attemptId, intentId);
          if (write.state === "confirmed") {
            if (!write.url) throw new GitHubConflictError("Confirmed reply is missing its durable outcome; reconcile manually.");
            return { ...(write.commentId !== undefined ? { commentId: write.commentId } : {}), url: write.url,
              ...(write.threadId ? { threadId: write.threadId } : {}), ...(write.resolved ? { resolved: true } : {}) };
          }
          const input: import("../github/index.ts").PullRequestReplyInput = {
            repo, prNumber, intentId, body: redactor.redactForStorage(body),
            githubToken: ghCtx.githubToken, authorLogin: ghCtx.authorLogin,
            ...(action ? { action, threadId, expectedHeadSha, branch: tracked.branch } : {}),
          };
          if (!firstDispatch) {
            const found = await github.findPullRequestReply?.(input);
            if (!found) throw new GitHubConflictError("Reply outcome remains unconfirmed. Reconcile before further writes; do not retry blindly.");
            await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, intentId, found);
            return found;
          }
          let sent = false;
          const result = await github.replyToPullRequest({ ...input, beforeWrite: () => {
            options.assertWritable?.();
            sessions.assertActiveAttempt(ctx.sessionId, ctx.runId, ctx.attemptId);
            sent = true;
          } }).catch(async (error: unknown) => {
            // Only a proven pre-send failure can be rejected. Once sent, even a
            // GraphQL error/malformed response may hide an effect: keep pending.
            if (!sent && action) await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, intentId, { rejected: true });
            throw error;
          });
          await sessions.confirmGitHubWrite(ctx.sessionId, ctx.runId, ctx.attemptId, intentId, result);
          return result;
        } catch (error) { mapToolError(error, redactor); }
      },
    };
    const blockTool: BoundAgentTool = {
      name: "sessions.block",
      description: "Block this task when a request or PR feedback is out of scope or needs human action. State the reason and exact next action; do not make unrelated edits.",
      parameters: {
        type: "object", properties: { reason: { type: "string" }, nextAction: { type: "string" } },
        required: ["reason", "nextAction"], additionalProperties: false,
      },
      handler: async (rawArgs) => {
        try {
          const args = assertPlainArgs(rawArgs);
          assertAllowedKeys(args, new Set(["reason", "nextAction"]));
          const reason = requireNonEmptyString(args, "reason");
          const nextAction = requireNonEmptyString(args, "nextAction");
          const blocked = await sessions.blockRunForAttempt(ctx.sessionId, ctx.runId, ctx.attemptId, `${reason}\nNext action: ${nextAction}`);
          if (!blocked) throw new AgentToolScopeError("This attempt is no longer active.");
          return { blocked: true };
        } catch (error) { mapToolError(error, redactor); }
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
      workspaceReadFileTool,
      workspaceWriteFileTool,
      workspaceWriteArtifactTool,
      workspaceRunCommandTool,
      githubPushBranchTool,
      githubOpenPullRequestTool,
      githubGetPullRequestStatusTool,
      githubMergePullRequestTool,
      githubReplyTool,
      blockTool,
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
