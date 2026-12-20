import os from "node:os";
import path from "node:path";
import {
  CopilotAbortedError,
  CopilotAdapterError,
  CopilotAuthError,
  CopilotConfigurationError,
  CopilotCredentialError,
  CopilotDisposedError,
  CopilotSdkError,
  redactSensitiveText,
} from "./errors.ts";
import {
  HOSTILE_MARKDOWN_CHUNKS,
  HOSTILE_MARKDOWN_FIXTURE,
  MID_RUN_FAILURE_FIXTURE,
  createDeterministicScript,
  resolveDefaultOfflineStep,
  runOfflineStep,
  type AgentRunContext,
  type AgentToolDefinition,
  type AgentToolProvider,
  type ConversationMessage,
  type DeterministicRunStep,
  type OfflineScript,
  type PrRepairContext,
  type RunPromptInput,
} from "./fixtures.ts";
import {
  buildIsolatedCopilotEnv,
  createLiveSdkClient,
  ensureUserCopilotHome,
  isSafeUserHomeSegment,
  type LiveSdkClientOptions,
  type PermissionHandler,
  type PermissionRequest,
  type PermissionRequestResult,
  type ResumeSessionConfig,
  type SdkClientFactory,
  type SdkClientLike,
  type SdkSessionLike,
  type SessionConfig,
  type Tool,
  type UserInputHandler,
  type UserInputRequest,
  type UserInputResponse,
} from "./live-client.ts";

export {
  CopilotAbortedError,
  CopilotAdapterError,
  CopilotAuthError,
  CopilotConfigurationError,
  CopilotCredentialError,
  CopilotDisposedError,
  CopilotSdkError,
  HOSTILE_MARKDOWN_CHUNKS,
  HOSTILE_MARKDOWN_FIXTURE,
  MID_RUN_FAILURE_FIXTURE,
  buildIsolatedCopilotEnv,
  createDeterministicScript,
  ensureUserCopilotHome,
  isSafeUserHomeSegment,
  redactSensitiveText,
};
export type {
  AgentRunContext,
  AgentToolDefinition,
  AgentToolProvider,
  ConversationMessage,
  DeterministicRunStep,
  LiveSdkClientOptions,
  OfflineScript,
  PermissionHandler,
  PermissionRequest,
  PermissionRequestResult,
  PrRepairContext,
  ResumeSessionConfig,
  RunPromptInput,
  SdkClientFactory,
  SdkClientLike,
  SdkSessionLike,
  SessionConfig,
  Tool,
  UserInputHandler,
  UserInputRequest,
  UserInputResponse,
};

export type CopilotAdapterMode = "offline" | "live";

export interface RunPromptCallbacks {
  readonly onDelta: (delta: string) => void;
  readonly onQuestion?: (question: string) => unknown;
  readonly onBlocked?: (reason: string) => void;
  readonly onSdkSessionId?: (sdkSessionId: string) => unknown;
  readonly onComplete?: () => void;
  readonly onError?: (error: CopilotAdapterError) => void;
}

export interface CopilotAdapter {
  readonly mode: CopilotAdapterMode;
  runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void>;
  setToolProvider?(provider: AgentToolProvider | undefined): void;
  retireUserClient(userId: string): Promise<void>;
  dispose(): Promise<void>;
}

export interface CopilotAdapterOptions {
  readonly mode?: CopilotAdapterMode;
  readonly offlineScript?: OfflineScript;
  readonly clientFactory?: SdkClientFactory;
  readonly toolProvider?: AgentToolProvider;
  readonly copilotHomesDir?: string;
  readonly baseEnv?: Record<string, string | undefined>;
}

export type ResolvedAdapterConfig =
  | { readonly mode: "offline" }
  | { readonly mode: "live" };

export function resolveAdapterConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ResolvedAdapterConfig {
  const rawMode = env.ARCHON_COPILOT_MODE?.trim().toLowerCase();

  if (rawMode !== undefined && rawMode !== "" && rawMode !== "offline" && rawMode !== "live") {
    throw new CopilotConfigurationError(
      `Invalid ARCHON_COPILOT_MODE "${rawMode}". Expected "offline" or "live".`,
    );
  }

  if (rawMode === "live") {
    return { mode: "live" };
  }
  if (rawMode === "offline") {
    return { mode: "offline" };
  }

  const rawAuthMode = env.ARCHON_AUTH_MODE?.trim().toLowerCase();
  if (rawAuthMode === "standin") {
    return { mode: "offline" };
  }

  // Default ARCHON_AUTH_MODE is "device" -> default ARCHON_COPILOT_MODE is "live".
  return { mode: "live" };
}

interface UserClientEntry {
  readonly userId: string;
  readonly credential: string;
  readonly copilotHome: string;
  client?: SdkClientLike;
  startPromise?: Promise<SdkClientLike>;
  retired: boolean;
}

const LIVE_AUTH_ERROR_PATTERN =
  /\b401\b|\b403\b|unauthorized|forbidden|bad credentials|invalid(?:_|\s+)token|token(?:_|\s+)expired|expired(?:_|\s+)token|not authenticated|authentication failed|auth(?:orization)? failed/i;

export function isLiveCopilotAuthError(error: unknown): boolean {
  if (error instanceof CopilotAuthError) {
    return true;
  }
  if (error !== null && typeof error === "object") {
    const rec = error as {
      status?: unknown;
      statusCode?: unknown;
      code?: unknown;
      message?: unknown;
      response?: { status?: unknown };
    };
    const status =
      typeof rec.status === "number"
        ? rec.status
        : typeof rec.statusCode === "number"
          ? rec.statusCode
          : typeof rec.response?.status === "number"
            ? rec.response.status
            : undefined;
    if (status === 401 || status === 403) {
      return true;
    }
    if (typeof rec.code === "string" && LIVE_AUTH_ERROR_PATTERN.test(rec.code)) {
      return true;
    }
    if (typeof rec.message === "string" && LIVE_AUTH_ERROR_PATTERN.test(rec.message)) {
      return true;
    }
  }
  if (typeof error === "string" && LIVE_AUTH_ERROR_PATTERN.test(error)) {
    return true;
  }
  return false;
}

class QuestionPauseSignal extends Error {
  constructor() {
    super("Run paused waiting for user question answer.");
    this.name = "QuestionPauseSignal";
  }
}

function buildLivePermissionHandler(
  allowedCustomToolNames: ReadonlySet<string>,
): PermissionHandler {
  return (request: PermissionRequest): PermissionRequestResult => {
    if (request.kind === "custom-tool") {
      const toolName = typeof request.toolName === "string" ? request.toolName : "";
      if (allowedCustomToolNames.has(toolName)) {
        return { kind: "approved" };
      }
      return { kind: "denied-by-rules", rules: [] };
    }
    if (
      "toolName" in request &&
      (request as { toolName?: unknown }).toolName === "ask_user"
    ) {
      return { kind: "approved" };
    }
    // Deny all built-in host shell, filesystem read/write, url, mcp, memory, hook, and workflow tools.
    return { kind: "denied-by-rules", rules: [] };
  };
}

function formatUserInputQuestion(request: UserInputRequest): string {
  const base = typeof request.question === "string" ? request.question.trim() : "";
  const question = base.length > 0 ? base : "Copilot requested additional input.";
  if (Array.isArray(request.choices) && request.choices.length > 0) {
    const cleanChoices = request.choices
      .filter((choice): choice is string => typeof choice === "string" && choice.trim().length > 0)
      .map((choice) => choice.trim());
    if (cleanChoices.length > 0) {
      return `${question}\nChoices: ${cleanChoices.join(", ")}`;
    }
  }
  return question;
}

async function stopSdkClientSafely(client: SdkClientLike): Promise<void> {
  try {
    const stopErrors = await client.stop();
    if (stopErrors.length > 0) {
      await client.forceStop();
    }
  } catch {
    try {
      await client.forceStop();
    } catch {
      // Ignore secondary shutdown errors during forced cleanup.
    }
  }
}

function buildRunContext(input: RunPromptInput): AgentRunContext {
  return Object.freeze({
    sessionId: input.sessionId,
    runId: input.runId,
    attemptId: input.attemptId ?? 1,
    authorId: input.userId,
    authorLogin: input.authorLogin ?? input.userId,
    ...(input.repository !== undefined ? { repository: input.repository } : {}),
    ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
    ...(input.signal !== undefined ? { signal: input.signal } : {}),
  });
}

export function toSdkToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function toSdkTools(
  tools: readonly AgentToolDefinition[],
): Tool<Record<string, unknown>>[] {
  return tools.map((tool) => ({
    name: toSdkToolName(tool.name),
    description: tool.description,
    parameters: tool.parameters,
    handler: async (args: Record<string, unknown>) =>
      tool.handler((args ?? {}) as Record<string, unknown>),
  }));
}

export function createCopilotAdapter(options: CopilotAdapterOptions = {}): CopilotAdapter {
  const mode: CopilotAdapterMode = options.mode ?? "offline";
  let toolProvider: AgentToolProvider | undefined = options.toolProvider;
  let disposed = false;

  const resolveBoundTools = (input: RunPromptInput): readonly AgentToolDefinition[] =>
    toolProvider !== undefined ? toolProvider(buildRunContext(input)) : [];

  if (mode === "offline") {
    const script: OfflineScript = options.offlineScript ?? resolveDefaultOfflineStep;

    return {
      mode: "offline",
      setToolProvider(provider: AgentToolProvider | undefined): void {
        toolProvider = provider;
      },
      async runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void> {
        if (disposed) {
          const err = new CopilotDisposedError();
          callbacks.onError?.(err);
          throw err;
        }
        if (input.userId.trim().length === 0) {
          const err = new CopilotAuthError("Copilot authorization failed");
          callbacks.onError?.(err);
          throw err;
        }
        if (input.credential !== undefined && input.credential.trim().length === 0) {
          const err = new CopilotAuthError("Copilot authorization failed");
          callbacks.onError?.(err);
          throw err;
        }
        try {
          const resolvedSdkSessionId =
            input.sdkSessionId !== undefined && input.sdkSessionId.trim().length > 0
              ? input.sdkSessionId.trim()
              : `offline-sdk-${input.runId}`;
          await callbacks.onSdkSessionId?.(resolvedSdkSessionId);
          const resolvedInput: RunPromptInput = {
            ...input,
            sdkSessionId: resolvedSdkSessionId,
          };
          const step = script(resolvedInput);
          const boundTools = resolveBoundTools(resolvedInput);
          const outcome = await runOfflineStep(
            step,
            resolvedInput,
            {
              onDelta: callbacks.onDelta,
              ...(callbacks.onQuestion
                ? { onQuestion: (q: string) => void callbacks.onQuestion?.(q) }
                : {}),
              ...(callbacks.onBlocked ? { onBlocked: callbacks.onBlocked } : {}),
            },
            boundTools,
          );
          if (outcome.status === "completed") {
            callbacks.onComplete?.();
          }
        } catch (error) {
          const typed =
            error instanceof CopilotAdapterError
              ? error
              : new CopilotSdkError(
                  error instanceof Error ? error.message : "Offline adapter execution failed.",
                  { cause: error },
                );
          callbacks.onError?.(typed);
          throw typed;
        }
      },
      async retireUserClient(_userId: string): Promise<void> {
        // Offline stand-in holds no persistent SDK client processes.
      },
      async dispose(): Promise<void> {
        disposed = true;
      },
    };
  }

  const clientFactory: SdkClientFactory = options.clientFactory ?? createLiveSdkClient;
  const copilotHomesDir =
    options.copilotHomesDir !== undefined && options.copilotHomesDir.trim().length > 0
      ? path.resolve(options.copilotHomesDir.trim())
      : path.join(os.tmpdir(), "archon-lite-copilot-homes");
  const baseEnv = options.baseEnv;
  const userClients = new Map<string, UserClientEntry>();

  async function retireEntry(entry: UserClientEntry): Promise<void> {
    if (entry.retired) {
      return;
    }
    entry.retired = true;
    if (userClients.get(entry.userId) === entry) {
      userClients.delete(entry.userId);
    }

    let activeClient = entry.client;
    if (activeClient === undefined && entry.startPromise !== undefined) {
      try {
        activeClient = await entry.startPromise;
      } catch {
        activeClient = undefined;
      }
    }
    entry.client = undefined;
    entry.startPromise = undefined;

    if (activeClient !== undefined) {
      await stopSdkClientSafely(activeClient);
    }
  }

  async function retireUserClient(userId: string): Promise<void> {
    const trimmedUserId = userId.trim();
    if (trimmedUserId.length === 0) {
      return;
    }
    const existing = userClients.get(trimmedUserId);
    if (existing !== undefined) {
      await retireEntry(existing);
    }
  }

  async function getStartedUserClient(
    userId: string,
    credential: string,
  ): Promise<{ readonly client: SdkClientLike; readonly copilotHome: string }> {
    while (true) {
      if (disposed) {
        throw new CopilotDisposedError();
      }

      const existing = userClients.get(userId);
      if (existing !== undefined) {
        if (existing.retired) {
          userClients.delete(userId);
          continue;
        }
        if (existing.credential !== credential) {
          // Credential rotated: retire old client before creating a new one.
          await retireEntry(existing);
          continue;
        }
        if (existing.client !== undefined) {
          return { client: existing.client, copilotHome: existing.copilotHome };
        }
        if (existing.startPromise !== undefined) {
          const started = await existing.startPromise;
          if (!existing.retired && !disposed) {
            return { client: started, copilotHome: existing.copilotHome };
          }
          continue;
        }
      }

      const copilotHome = ensureUserCopilotHome(copilotHomesDir, userId);
      const isolatedEnv = buildIsolatedCopilotEnv(copilotHome, baseEnv);

      const entry: UserClientEntry = {
        userId,
        credential,
        copilotHome,
        retired: false,
      };
      userClients.set(userId, entry);

      const startPromise = (async () => {
        const instance = clientFactory({
          gitHubToken: credential,
          useLoggedInUser: false,
          copilotHome,
          env: isolatedEnv,
        });
        await instance.start();
        if (entry.retired || disposed) {
          await stopSdkClientSafely(instance);
          throw disposed ? new CopilotDisposedError() : new CopilotAuthError("Copilot authorization failed");
        }
        entry.client = instance;
        return instance;
      })().catch((error) => {
        if (userClients.get(userId) === entry) {
          userClients.delete(userId);
        }
        entry.startPromise = undefined;
        throw error;
      });

      entry.startPromise = startPromise;
      const started = await startPromise;
      if (!entry.retired && !disposed) {
        return { client: started, copilotHome };
      }
    }
  }

  return {
    mode: "live",
    setToolProvider(provider: AgentToolProvider | undefined): void {
      toolProvider = provider;
    },
    async runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void> {
      if (disposed) {
        const err = new CopilotDisposedError();
        callbacks.onError?.(err);
        throw err;
      }

      const userId = input.userId.trim();
      const credential = input.credential?.trim() ?? "";
      if (userId.length === 0 || credential.length === 0) {
        const err = new CopilotAuthError("Copilot authorization failed");
        callbacks.onError?.(err);
        throw err;
      }

      let session: SdkSessionLike | undefined;
      let unsubscribeDelta: (() => void) | undefined;
      let unsubscribeError: (() => void) | undefined;
      let onAbortListener: (() => void) | undefined;
      let sawDelta = false;
      let sessionErrorMessage: string | undefined;
      let pausedForQuestion = false;
      const signal = input.signal;

      try {
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        const { client: activeClient, copilotHome } = await getStartedUserClient(
          userId,
          credential,
        );
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        const boundTools = resolveBoundTools(input);
        const sdkTools = boundTools.length > 0 ? toSdkTools(boundTools) : undefined;
        const allowedCustomToolNames = new Set(
          boundTools.map((tool) => toSdkToolName(tool.name)),
        );
        const availableTools = [...allowedCustomToolNames, "ask_user"];
        const onPermissionRequest = buildLivePermissionHandler(allowedCustomToolNames);

        const onUserInputRequest: UserInputHandler = async (
          request: UserInputRequest,
        ): Promise<UserInputResponse> => {
          if (signal?.aborted) {
            throw new CopilotAbortedError();
          }
          pausedForQuestion = true;
          const questionText = formatUserInputQuestion(request);
          await callbacks.onQuestion?.(questionText);
          if (session !== undefined) {
            void session.abort().catch(() => {});
          }
          throw new QuestionPauseSignal();
        };

        const sharedSessionOptions = {
          streaming: true,
          configDirectory: copilotHome,
          ...(input.worktreePath !== undefined && input.worktreePath.trim().length > 0
            ? { workingDirectory: input.worktreePath.trim() }
            : {}),
          ...(sdkTools !== undefined ? { tools: sdkTools } : {}),
          availableTools,
          onPermissionRequest,
          onUserInputRequest,
        };

        if (
          input.sdkSessionId !== undefined &&
          input.sdkSessionId.trim().length > 0 &&
          typeof activeClient.resumeSession === "function"
        ) {
          const resumeConfig: ResumeSessionConfig = {
            ...sharedSessionOptions,
          };
          session = await activeClient.resumeSession(input.sdkSessionId.trim(), resumeConfig);
        } else {
          const sessionConfig: SessionConfig = {
            ...sharedSessionOptions,
          };
          session = await activeClient.createSession(sessionConfig);
        }
        if (session.sessionId !== undefined && session.sessionId.trim().length > 0) {
          await callbacks.onSdkSessionId?.(session.sessionId.trim());
        }
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        unsubscribeDelta = session.on("assistant.message_delta", (event) => {
          if (signal?.aborted || pausedForQuestion) {
            return;
          }
          if (event.data.deltaContent.length > 0) {
            sawDelta = true;
            callbacks.onDelta(event.data.deltaContent);
          }
        });
        unsubscribeError = session.on("session.error", (event) => {
          sessionErrorMessage = event.data.message;
        });

        let promptText: string;
        if (input.prRepairContext !== undefined) {
          const ctx = input.prRepairContext;
          if (ctx.status === "approved") {
            promptText =
              `PR #${ctx.prNumber} in ${ctx.repo} (branch ${ctx.branch}) has passed all required checks and reviews at head SHA ${ctx.headSha}. ` +
              `Call github_mergePullRequest with prNumber=${ctx.prNumber} and expectedHeadSha="${ctx.headSha}" to merge it now, then confirm the merge.`;
          } else {
            promptText =
              `PR #${ctx.prNumber} in ${ctx.repo} (branch ${ctx.branch}, head SHA ${ctx.headSha}) requires repair attempt ${ctx.repairAttempt} of 3 (${ctx.status}).\n` +
              `Feedback:\n${ctx.feedback ?? "See PR status."}\n\n` +
              `Fix the issue in your worktree using workspace_readFile/workspace_writeFile, verify tests pass in the dev container using workspace_runCommand, and push the fix to branch "${ctx.branch}" using github_pushBranch. Do NOT open a new PR.`;
          }
        } else if (input.answer !== undefined && input.answer.trim().length > 0) {
          promptText = `${input.prompt}\n\nUser answer: ${input.answer.trim()}`;
        } else {
          promptText = input.prompt;
        }

        const activeSession = session;
        const sendPromise = activeSession.sendAndWait({ prompt: promptText });

        const finalMessage = await (signal !== undefined
          ? new Promise<Awaited<typeof sendPromise>>((resolve, reject) => {
              onAbortListener = () => {
                void activeSession.abort().catch(() => {});
                reject(new CopilotAbortedError());
              };
              if (signal.aborted) {
                onAbortListener();
                return;
              }
              signal.addEventListener("abort", onAbortListener, { once: true });
              sendPromise.then(resolve, reject);
            })
          : sendPromise);

        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }
        if (pausedForQuestion) {
          return;
        }
        if (sessionErrorMessage !== undefined) {
          if (isLiveCopilotAuthError(sessionErrorMessage)) {
            await retireUserClient(userId);
            throw new CopilotAuthError(sessionErrorMessage, {
              safeMessage:
                "Copilot authorization failed — please sign in again to refresh Copilot access.",
            });
          }
          throw new CopilotSdkError(sessionErrorMessage);
        }
        if (!sawDelta && finalMessage?.data.content) {
          callbacks.onDelta(finalMessage.data.content);
        }
        callbacks.onComplete?.();
      } catch (error) {
        if (pausedForQuestion && !signal?.aborted) {
          return;
        }
        let typed: CopilotAdapterError;
        if (error instanceof CopilotAdapterError) {
          if (error instanceof CopilotAuthError) {
            await retireUserClient(userId);
          }
          typed = error;
        } else if (signal?.aborted) {
          typed = new CopilotAbortedError();
        } else if (isLiveCopilotAuthError(error)) {
          await retireUserClient(userId);
          typed = new CopilotAuthError(
            error instanceof Error ? error.message : "Copilot authorization failed.",
            {
              cause: error,
              safeMessage:
                "Copilot authorization failed — please sign in again to refresh Copilot access.",
            },
          );
        } else {
          typed = new CopilotSdkError(
            error instanceof Error ? error.message : "Copilot SDK request failed.",
            { cause: error },
          );
        }
        callbacks.onError?.(typed);
        throw typed;
      } finally {
        if (signal !== undefined && onAbortListener !== undefined) {
          signal.removeEventListener("abort", onAbortListener);
        }
        unsubscribeDelta?.();
        unsubscribeError?.();
        if (session !== undefined) {
          try {
            await session.disconnect();
          } catch {
            // Best-effort session cleanup so original errors are preserved.
          }
        }
      }
    },
    retireUserClient,
    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;
      const entries = [...userClients.values()];
      userClients.clear();
      await Promise.allSettled(entries.map((entry) => retireEntry(entry)));
    },
  };
}
