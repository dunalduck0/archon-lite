import { CopilotClient, type SessionConfig } from "@github/copilot-sdk";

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
}

export type SdkClientFactory = (options: LiveSdkClientOptions) => SdkClientLike;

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
      return {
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
    },
  };
}
