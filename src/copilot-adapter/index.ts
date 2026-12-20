import {
  CopilotAbortedError,
  CopilotAdapterError,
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
  type ConversationMessage,
  type DeterministicRunStep,
  type OfflineScript,
  type RunPromptInput,
} from "./fixtures.ts";
import {
  createLiveSdkClient,
  type LiveSdkClientOptions,
  type SdkClientFactory,
  type SdkClientLike,
  type SdkSessionLike,
} from "./live-client.ts";

export {
  CopilotAbortedError,
  CopilotAdapterError,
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
  ConversationMessage,
  DeterministicRunStep,
  LiveSdkClientOptions,
  OfflineScript,
  RunPromptInput,
  SdkClientFactory,
  SdkClientLike,
  SdkSessionLike,
};

export type CopilotAdapterMode = "offline" | "live";

export interface RunPromptCallbacks {
  readonly onDelta: (delta: string) => void;
  readonly onQuestion?: (question: string) => void;
  readonly onBlocked?: (reason: string) => void;
  readonly onComplete?: () => void;
  readonly onError?: (error: CopilotAdapterError) => void;
}

export interface CopilotAdapter {
  readonly mode: CopilotAdapterMode;
  runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void>;
  dispose(): Promise<void>;
}

export interface CopilotAdapterOptions {
  readonly mode?: CopilotAdapterMode;
  readonly token?: string;
  readonly offlineScript?: OfflineScript;
  readonly clientFactory?: SdkClientFactory;
}

export type ResolvedAdapterConfig =
  | { readonly mode: "offline" }
  | { readonly mode: "live"; readonly token: string };

export function resolveAdapterConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): ResolvedAdapterConfig {
  const rawMode = env.ARCHON_COPILOT_MODE?.trim().toLowerCase();
  const explicitToken = env.ARCHON_COPILOT_TOKEN?.trim() ?? "";

  if (rawMode !== undefined && rawMode !== "" && rawMode !== "offline" && rawMode !== "live") {
    throw new CopilotConfigurationError(
      `Invalid ARCHON_COPILOT_MODE "${rawMode}". Expected "offline" or "live".`,
    );
  }

  if (rawMode === "offline") {
    return { mode: "offline" };
  }

  if (rawMode === "live") {
    if (explicitToken.length === 0) {
      throw new CopilotCredentialError(
        "Live Copilot mode requires an explicit ARCHON_COPILOT_TOKEN; host login fallback is disabled.",
      );
    }
    return { mode: "live", token: explicitToken };
  }

  if (explicitToken.length > 0) {
    return { mode: "live", token: explicitToken };
  }

  return { mode: "offline" };
}

export function createCopilotAdapter(options: CopilotAdapterOptions = {}): CopilotAdapter {
  const explicitToken = options.token?.trim() ?? "";
  const mode: CopilotAdapterMode =
    options.mode ?? (explicitToken.length > 0 ? "live" : "offline");

  if (mode === "live" && explicitToken.length === 0) {
    throw new CopilotCredentialError(
      "Live Copilot mode requires an explicit token; host login fallback is disabled.",
    );
  }

  let disposed = false;

  if (mode === "offline") {
    const script: OfflineScript = options.offlineScript ?? resolveDefaultOfflineStep;

    return {
      mode: "offline",
      async runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void> {
        if (disposed) {
          const err = new CopilotDisposedError();
          callbacks.onError?.(err);
          throw err;
        }
        try {
          const step = script(input);
          const outcome = await runOfflineStep(step, input, {
            onDelta: callbacks.onDelta,
            ...(callbacks.onQuestion ? { onQuestion: callbacks.onQuestion } : {}),
            ...(callbacks.onBlocked ? { onBlocked: callbacks.onBlocked } : {}),
          });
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
      async dispose(): Promise<void> {
        disposed = true;
      },
    };
  }

  const clientFactory: SdkClientFactory = options.clientFactory ?? createLiveSdkClient;
  let client: SdkClientLike | undefined;
  let startPromise: Promise<SdkClientLike> | undefined;

  async function getStartedClient(): Promise<SdkClientLike> {
    if (client !== undefined) {
      return client;
    }
    if (startPromise === undefined) {
      startPromise = (async () => {
        const instance = clientFactory({
          gitHubToken: explicitToken,
          useLoggedInUser: false,
        });
        await instance.start();
        client = instance;
        return instance;
      })().catch((error) => {
        startPromise = undefined;
        throw error;
      });
    }
    return startPromise;
  }

  return {
    mode: "live",
    async runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void> {
      if (disposed) {
        const err = new CopilotDisposedError();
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

        const activeClient = await getStartedClient();
        if (signal?.aborted) {
          throw new CopilotAbortedError();
        }

        session = await activeClient.createSession({ streaming: true });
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
    async dispose(): Promise<void> {
      if (disposed) {
        return;
      }
      disposed = true;
      const activeClient = client;
      client = undefined;
      startPromise = undefined;
      if (activeClient !== undefined) {
        try {
          const stopErrors = await activeClient.stop();
          if (stopErrors.length > 0) {
            await activeClient.forceStop();
          }
        } catch {
          try {
            await activeClient.forceStop();
          } catch {
            // Ignore secondary shutdown errors during forced cleanup.
          }
        }
      }
    },
  };
}
