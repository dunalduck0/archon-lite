import fs from "node:fs";
import path from "node:path";
import {
  CopilotClient,
  type PermissionHandler,
  type PermissionRequest,
  type PermissionRequestResult,
  type ResumeSessionConfig,
  type SessionConfig,
  type Tool,
} from "@github/copilot-sdk";
import { CopilotConfigurationError } from "./errors.ts";

export type UserInputHandler = NonNullable<SessionConfig["onUserInputRequest"]>;
export type UserInputRequest = Parameters<UserInputHandler>[0];
export type UserInputResponse = Awaited<ReturnType<UserInputHandler>>;

export type {
  PermissionHandler,
  PermissionRequest,
  PermissionRequestResult,
  ResumeSessionConfig,
  SessionConfig,
  Tool,
};

export interface LiveSdkClientOptions {
  readonly gitHubToken: string;
  readonly useLoggedInUser: false;
  readonly copilotHome: string;
  readonly env: Record<string, string>;
}

const STRIPPED_HOST_ENV_EXACT = new Set([
  "GH_TOKEN",
  "GITHUB_TOKEN",
  "GITHUB_PAT",
  "COPILOT_GITHUB_TOKEN",
  "GH_ENTERPRISE_TOKEN",
  "GITHUB_ENTERPRISE_TOKEN",
  "GH_CONFIG_DIR",
  "XDG_CONFIG_HOME",
  "COPILOT_HOME",
  "ARCHON_COPILOT_TOKEN",
]);

const STRIPPED_HOST_ENV_PREFIXES = [
  "COPILOT_GH_ACCOUNT_",
  "COPILOT_TOKEN",
  "GITHUB_OAUTH_",
];

export function isSafeUserHomeSegment(userId: string): boolean {
  const trimmed = userId.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    trimmed.includes("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0") ||
    trimmed.includes(":") ||
    trimmed.includes("..")
  ) {
    return false;
  }
  return true;
}

function isInsideRealDir(rootReal: string, candidateReal: string): boolean {
  const rel = path.relative(rootReal, candidateReal);
  return rel.length > 0 && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function ensureUserCopilotHome(
  copilotHomesDir: string,
  userId: string,
): string {
  const trimmedId = userId.trim();
  if (!isSafeUserHomeSegment(trimmedId)) {
    throw new CopilotConfigurationError(
      "Unsafe user identifier for per-user Copilot home directory.",
    );
  }
  const resolvedRoot = path.resolve(copilotHomesDir);
  try {
    if (fs.existsSync(resolvedRoot)) {
      const rootLstat = fs.lstatSync(resolvedRoot);
      if (rootLstat.isSymbolicLink() || !rootLstat.isDirectory()) {
        throw new CopilotConfigurationError(
          "Copilot homes root must be a real directory, not a file or symbolic link.",
        );
      }
    } else {
      fs.mkdirSync(resolvedRoot, { recursive: true, mode: 0o700 });
    }
    if (process.platform !== "win32") {
      fs.chmodSync(resolvedRoot, 0o700);
    }
    const rootReal = fs.realpathSync(resolvedRoot);
    const userHome = path.join(rootReal, trimmedId);

    if (fs.existsSync(userHome)) {
      const userLstat = fs.lstatSync(userHome);
      if (userLstat.isSymbolicLink() || !userLstat.isDirectory()) {
        throw new CopilotConfigurationError(
          "Per-user Copilot home must be a real directory, not a file or symbolic link.",
        );
      }
    } else {
      fs.mkdirSync(userHome, { recursive: true, mode: 0o700 });
    }
    if (process.platform !== "win32") {
      fs.chmodSync(userHome, 0o700);
    }
    const userReal = fs.realpathSync(userHome);
    if (!isInsideRealDir(rootReal, userReal)) {
      throw new CopilotConfigurationError(
        "Per-user Copilot home resolved outside the configured copilot homes root.",
      );
    }
    return userReal;
  } catch (error) {
    if (error instanceof CopilotConfigurationError) {
      throw error;
    }
    throw new CopilotConfigurationError(
      "Failed to provision isolated per-user Copilot home directory.",
      { cause: error },
    );
  }
}

export function buildIsolatedCopilotEnv(
  userCopilotHome: string,
  baseEnv: Record<string, string | undefined> = process.env,
): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) {
      continue;
    }
    const upper = key.toUpperCase();
    if (STRIPPED_HOST_ENV_EXACT.has(upper)) {
      continue;
    }
    if (STRIPPED_HOST_ENV_PREFIXES.some((prefix) => upper.startsWith(prefix))) {
      continue;
    }
    clean[key] = value;
  }
  clean.COPILOT_HOME = userCopilotHome;
  clean.HOME = userCopilotHome;
  return clean;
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
  sendAndWait(options: { prompt: string }, timeoutMs?: number): Promise<SdkAssistantMessageResult | undefined>;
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
    sendAndWait: (messageOptions: { prompt: string }, timeoutMs?: number) => session.sendAndWait(messageOptions, timeoutMs),
    abort: () => session.abort(),
    disconnect: () => session.disconnect(),
  };
}

export function createLiveSdkClient(options: LiveSdkClientOptions): SdkClientLike {
  const client = new CopilotClient({
    gitHubToken: options.gitHubToken,
    useLoggedInUser: false,
    baseDirectory: options.copilotHome,
    env: options.env,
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
