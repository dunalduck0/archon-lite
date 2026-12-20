import {
  CopilotClient,
  type ResumeSessionConfig,
  type SessionConfig,
  type Tool,
} from "@github/copilot-sdk";

export type { ResumeSessionConfig, SessionConfig, Tool };

export interface LiveSdkClientOptions {
  readonly gitHubToken: string;
  readonly useLoggedInUser: false;
}

export interface SdkDeltaEvent {
  readonly data: {
    readonly deltaContent: string;
  };
}

export interface SdkErrorEvent {
  readonly data: {
    readonly message: string;
  };
}

export interface SdkAssistantMessageResult {
  readonly data: {
    readonly content: string;
  };
}

export interface SdkSessionLike {
  readonly sessionId?: string;
  on(
    eventType: "assistant.message_delta",
    handler: (event: SdkDeltaEvent) => void,
  ): () => void;
  on(
    eventType: "session.error",
    handler: (event: SdkErrorEvent) => void,
  ): () => void;
  sendAndWait(options: { prompt: string }): Promise<SdkAssistantMessageResult | undefined>;
  abort(): Promise<void>;
  disconnect(): Promise<void>;
}

export interface SdkClientLike {
  start(): Promise<void>;
  stop(): Promise<Error[]>;
  forceStop(): Promise<void>;
  createSession(config: SessionConfig): Promise<SdkSessionLike>;
  resumeSession?(sessionId: string, config: ResumeSessionConfig): Promise<SdkSessionLike>;
}

export type SdkClientFactory = (options: LiveSdkClientOptions) => SdkClientLike;

function wrapSdkSession(
  session: Awaited<ReturnType<CopilotClient["createSession"]>>,
): SdkSessionLike {
  const sdkSessionId =
    typeof (session as { sessionId?: unknown }).sessionId === "string"
      ? (session as { sessionId: string }).sessionId
      : undefined;
  return {
    ...(sdkSessionId !== undefined && sdkSessionId.length > 0 ? { sessionId: sdkSessionId } : {}),
    on(eventType: "assistant.message_delta" | "session.error", handler: (event: never) => void) {
      if (eventType === "assistant.message_delta") {
        return session.on("assistant.message_delta", handler as (event: SdkDeltaEvent) => void);
      }
      return session.on("session.error", handler as (event: SdkErrorEvent) => void);
    },
    sendAndWait: (messageOptions: { prompt: string }) => session.sendAndWait(messageOptions),
    abort: () => session.abort(),
    disconnect: () => session.disconnect(),
  };
}

export function createLiveSdkClient(options: LiveSdkClientOptions): SdkClientLike {
  const client = new CopilotClient({
    gitHubToken: options.gitHubToken,
    useLoggedInUser: false,
  });

  return {
    start: () => client.start(),
    stop: () => client.stop(),
    forceStop: () => client.forceStop(),
    createSession: async (config: SessionConfig): Promise<SdkSessionLike> => {
      const session = await client.createSession(config);
      return wrapSdkSession(session);
    },
    resumeSession: async (
      sessionId: string,
      config: ResumeSessionConfig,
    ): Promise<SdkSessionLike> => {
      const session = await client.resumeSession(sessionId, config);
      return wrapSdkSession(session);
    },
  };
}
