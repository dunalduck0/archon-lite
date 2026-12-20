// C-04 real SDK adapter. The only module that imports @github/copilot-sdk (A-06).
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CopilotClient } from "@github/copilot-sdk";
import { AgentError, errorTypeName } from "./agent.ts";
import type { Agent, AgentErrorCategory, Conversation } from "./agent.ts";

/** Settings for every SDK session: chat only (A-02). */
export interface SdkSessionSettings {
  streaming: boolean;
  availableTools: string[];
  workingDirectory: string;
  onPermissionRequest: (request: unknown) => { kind: "reject" };
}

export interface SdkEvent {
  type: string;
  agentId?: string;
  data?: unknown;
}

/** The part of a CopilotSession the adapter uses. */
export interface SdkSession {
  on(handler: (event: SdkEvent) => void): () => void;
  sendAndWait(prompt: string, timeout?: number): Promise<unknown>;
  abort(): Promise<void>;
}

/** The part of a CopilotClient the adapter uses. */
export interface SdkClient {
  start(): Promise<void>;
  getAuthStatus(): Promise<unknown>;
  createSession(settings: SdkSessionSettings): Promise<SdkSession>;
  stop(): Promise<unknown>;
}

export interface CopilotAgentOptions {
  /** An existing empty folder for the SDK sessions. Default: a new temporary folder, removed on close. */
  workingDirectory?: string;
  /** Creates the SDK client. Default: the logged-in user's CopilotClient. Tests pass a scripted client. */
  createClient?: (workingDirectory: string) => SdkClient;
  /** How long one reply may take. */
  turnTimeoutMs?: number;
  /** Observes SDK event types (never their content). */
  onEvent?: (type: string) => void;
}

const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000;

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENETUNREACH",
  "EHOSTUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
]);

/** Every SDK permission request is denied (A-02 second guard). */
export function denyAllPermissions(_request: unknown): { kind: "reject" } {
  return { kind: "reject" };
}

export function sessionSettings(workingDirectory: string): SdkSessionSettings {
  return {
    streaming: true,
    availableTools: [],
    workingDirectory,
    onPermissionRequest: denyAllPermissions,
  };
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null && key in value ? Reflect.get(value, key) : undefined;
}

function networkCode(error: unknown): boolean {
  const code = field(error, "code");
  if (typeof code === "string" && NETWORK_CODES.has(code)) return true;
  const causeCode = field(field(error, "cause"), "code");
  return typeof causeCode === "string" && NETWORK_CODES.has(causeCode);
}

/**
 * Maps a raw SDK failure to a category using structured evidence only; an
 * ambiguous failure is "unavailable" rather than a guessed category.
 */
export function classifyError(error: unknown): AgentErrorCategory {
  if (error instanceof AgentError) return error.category;
  const data = field(error, "data");
  const errorType = field(data, "errorType");
  const statusCode = field(data, "statusCode");
  if (errorType === "authentication" || statusCode === 401) return "not-signed-in";
  if (networkCode(error)) return "network";
  if (typeof errorType === "string") return "model";
  return "unavailable";
}

function toAgentError(error: unknown): AgentError {
  if (error instanceof AgentError) return error;
  return new AgentError(classifyError(error), errorTypeName(error));
}

function defaultClient(workingDirectory: string): SdkClient {
  return new CopilotClient({ workingDirectory });
}

function ignore(): void {}

export function createCopilotAgent(options: CopilotAgentOptions = {}): Agent {
  const createClient = options.createClient ?? defaultClient;
  const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  const onEvent = options.onEvent;
  let folder: Promise<string> | undefined;
  let ownsFolder = false;
  let client: Promise<SdkClient> | undefined;
  let closed = false;

  function workingDirectory(): Promise<string> {
    if (!folder) {
      if (options.workingDirectory !== undefined) {
        folder = Promise.resolve(options.workingDirectory);
      } else {
        ownsFolder = true;
        folder = mkdtemp(join(tmpdir(), "archon-lite-"));
      }
    }
    return folder;
  }

  function dropClient(failed: Promise<SdkClient>): void {
    if (client !== failed) return;
    client = undefined;
    failed.then((c) => c.stop()).catch(ignore);
  }

  function startedClient(): Promise<SdkClient> {
    if (!client) {
      const attempt = (async () => {
        const sdk = createClient(await workingDirectory());
        try {
          await sdk.start();
          if (field(await sdk.getAuthStatus(), "isAuthenticated") === false) {
            throw new AgentError("not-signed-in", "AuthStatus");
          }
          return sdk;
        } catch (error) {
          sdk.stop().catch(ignore);
          throw error;
        }
      })();
      client = attempt;
      // A failed start is forgotten so the next conversation starts the client again.
      attempt.catch(() => {
        if (client === attempt) client = undefined;
      });
    }
    return client;
  }

  async function openSession(): Promise<SdkSession> {
    const current = startedClient();
    const sdk = await current;
    try {
      return await sdk.createSession(sessionSettings(await workingDirectory()));
    } catch (error) {
      const category = classifyError(error);
      if (category === "unavailable" || category === "network") dropClient(current);
      throw error;
    }
  }

  return {
    async openConversation(): Promise<Conversation> {
      if (closed) throw new AgentError("unavailable");
      let session: SdkSession;
      try {
        session = await openSession();
      } catch (error) {
        throw toAgentError(error);
      }
      if (onEvent) session.on((event) => onEvent(event.type));
      return {
        async send(prompt, onDelta) {
          let streamed = "";
          const off = session.on((event) => {
            if (event.agentId || event.type !== "assistant.message_delta") return;
            const text = field(event.data, "deltaContent");
            if (typeof text === "string" && text !== "") {
              streamed += text;
              onDelta(text);
            }
          });
          try {
            const reply = await session.sendAndWait(prompt, turnTimeoutMs);
            const content = field(field(reply, "data"), "content");
            return typeof content === "string" && content !== "" ? content : streamed;
          } catch (error) {
            session.abort().catch(ignore);
            throw toAgentError(error);
          } finally {
            off();
          }
        },
      };
    },

    async close(): Promise<void> {
      closed = true;
      const current = client;
      client = undefined;
      if (current) {
        try {
          await (await current).stop();
        } catch {
          // A client that never started has nothing to stop.
        }
      }
      if (ownsFolder && folder) {
        const dir = await folder.catch(() => undefined);
        if (dir) await rm(dir, { recursive: true, force: true });
      }
    },
  };
}
