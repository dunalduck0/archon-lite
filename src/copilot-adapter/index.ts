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
  createLiveSdkClient,
  type LiveSdkClientOptions,
  type ResumeSessionConfig,
  type SdkClientFactory,
  type SdkClientLike,
  type SdkSessionLike,
  type SessionConfig,
  type Tool,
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
  createDeterministicScript,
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
  PrRepairContext,
  ResumeSessionConfig,
  RunPromptInput,
  SdkClientFactory,
  SdkClientLike,
  SdkSessionLike,
  SessionConfig,
  Tool,
};

export type CopilotAdapterMode = "offline" | "live";

export interface RunPromptCallbacks {
  readonly onDelta: (delta: string) => void;
  readonly onQuestion?: (question: string) => void;
  readonly onBlocked?: (reason: string) => void;
  readonly onSdkSessionId?: (sdkSessionId: string) => void;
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

  return { mode: "offline" };
}

interface UserClientEntry {
  readonly userId: string;
  readonly credential: string;
  client?: SdkClientLike;
  startPromise?: Promise<SdkClientLike>;
  retired: boolean;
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

function toSdkTools(
  tools: readonly AgentToolDefinition[],
): Tool<Record<string, unknown>>[] {
  return tools.map((tool) => ({
    name: tool.name,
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
          callbacks.onSdkSessionId?.(resolvedSdkSessionId);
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
              ...(callbacks.onQuestion ? { onQuestion: callbacks.onQuestion } : {}),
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

  async function getStartedUserClient(userId: string, credential: string): Promise<SdkClientLike> {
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
          return existing.client;
        }
        if (existing.startPromise !== undefined) {
          const started = await existing.startPromise;
          if (!existing.retired && !disposed) {
            return started;
          }
          continue;
        }
      }

      const entry: UserClientEntry = {
        userId,
        credential,
        retired: false,
      };
      userClients.set(userId, entry);

      const startPromise = (async () => {
        const instance = clientFactory({
          gitHubToken: credential,
          useLoggedInUser: false,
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
        return started;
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
      const signal = input.signal;

      try {
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        const activeClient = await getStartedUserClient(userId, credential);
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        const boundTools = resolveBoundTools(input);
        const sdkTools = boundTools.length > 0 ? toSdkTools(boundTools) : undefined;
        const sessionConfig: SessionConfig = {
          streaming: true,
          ...(sdkTools !== undefined ? { tools: sdkTools } : {}),
        };

        if (
          input.sdkSessionId !== undefined &&
          input.sdkSessionId.trim().length > 0 &&
          typeof activeClient.resumeSession === "function"
        ) {
          const resumeConfig: ResumeSessionConfig = {
            streaming: true,
            ...(sdkTools !== undefined ? { tools: sdkTools } : {}),
          };
          session = await activeClient.resumeSession(input.sdkSessionId.trim(), resumeConfig);
        } else {
          session = await activeClient.createSession(sessionConfig);
        }
        if (session.sessionId !== undefined && session.sessionId.trim().length > 0) {
          callbacks.onSdkSessionId?.(session.sessionId.trim());
        }
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        unsubscribeDelta = session.on("assistant.message_delta", (event) => {
          if (signal?.aborted) {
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

        const promptText =
          input.answer !== undefined && input.answer.trim().length > 0
            ? `${input.prompt}\n\nUser answer: ${input.answer.trim()}`
            : input.prompt;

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
        if (sessionErrorMessage !== undefined) {
          throw new CopilotSdkError(sessionErrorMessage);
        }
        if (!sawDelta && finalMessage?.data.content) {
          callbacks.onDelta(finalMessage.data.content);
        }
        callbacks.onComplete?.();
      } catch (error) {
        const typed =
          error instanceof CopilotAdapterError
            ? error
            : signal?.aborted
              ? new CopilotAbortedError()
              : new CopilotSdkError(
                  error instanceof Error ? error.message : "Copilot SDK request failed.",
                  { cause: error },
                );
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
