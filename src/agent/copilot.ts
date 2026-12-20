// C-04 real SDK adapter. The only module that imports @github/copilot-sdk (A-06).
import { join } from "node:path";
import { CopilotClient } from "@github/copilot-sdk";
import { AgentError, errorTypeName } from "./agent.ts";
import type { Agent, AgentErrorCategory, Conversation, OpenOptions } from "./agent.ts";

/** Settings for every SDK session, new or resumed: chat only (A-02). */
export interface SdkSessionSettings {
  streaming: boolean;
  availableTools: string[];
  skipCustomInstructions: boolean;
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
  readonly sessionId: string;
  on(handler: (event: SdkEvent) => void): () => void;
  sendAndWait(prompt: string, timeout?: number): Promise<unknown>;
  abort(): Promise<void>;
}

/** The part of a CopilotClient the adapter uses. */
export interface SdkClient {
  start(): Promise<void>;
  getAuthStatus(): Promise<unknown>;
  createSession(settings: SdkSessionSettings): Promise<SdkSession>;
  resumeSession(sessionId: string, settings: SdkSessionSettings): Promise<SdkSession>;
  stop(): Promise<unknown>;
}

/** Where the SDK keeps its state and where its sessions run. Main passes `<dataDir>/copilot` and `<dataDir>/workspace`. */
export interface SdkClientFolders {
  /** The SDK's own home (COPILOT_HOME): sign-in state, saved sessions, logs and cache. */
  copilotHome: string;
  /** An existing empty folder for the SDK sessions; never holds repository files. */
  workingDirectory: string;
}

export interface CopilotAgentOptions extends SdkClientFolders {
  /** Creates the SDK client. Default: the logged-in user's CopilotClient. Tests pass a scripted client. */
  createClient?: (folders: SdkClientFolders) => SdkClient;
  /** How long one reply may take. */
  turnTimeoutMs?: number;
  /** How long a reply may go without new text before it fails as `unavailable`. */
  idleTimeoutMs?: number;
  /** Observes SDK event types (never their content). */
  onEvent?: (type: string) => void;
}

const DEFAULT_TURN_TIMEOUT_MS = 10 * 60 * 1000;
/** A live turn sometimes stalls with no further text; give up long before the turn timeout. */
const DEFAULT_IDLE_TIMEOUT_MS = 90 * 1000;
/** SDK events that carry reply or reasoning text (the idle timer's "new text"). */
const TEXT_EVENT = /^assistant\.(?:message|reasoning|streaming)_delta$|^assistant\.(?:message|reasoning)$/;

/** SDK session IDs are UUIDs; anything with separators or dots never reaches the SDK. */
const RESUME_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/;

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
    skipCustomInstructions: true,
    workingDirectory,
    onPermissionRequest: denyAllPermissions,
  };
}

/**
 * CopilotClient options: the runtime runs in the workspace with `copilotHome` as its home,
 * and keeps its cache there too (by default it uses the user's cache folder). Sign-in is the
 * logged-in user's; no token is ever passed.
 */
export function clientOptions(folders: SdkClientFolders): {
  workingDirectory: string;
  baseDirectory: string;
  env: Record<string, string | undefined>;
} {
  return {
    workingDirectory: folders.workingDirectory,
    baseDirectory: folders.copilotHome,
    env: { ...process.env, COPILOT_CACHE_HOME: join(folders.copilotHome, "cache") },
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

function defaultClient(folders: SdkClientFolders): SdkClient {
  return new CopilotClient(clientOptions(folders));
}

function ignore(): void {}

export function createCopilotAgent(options: CopilotAgentOptions): Agent {
  const createClient = options.createClient ?? defaultClient;
  const folders: SdkClientFolders = { copilotHome: options.copilotHome, workingDirectory: options.workingDirectory };
  const turnTimeoutMs = options.turnTimeoutMs ?? DEFAULT_TURN_TIMEOUT_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const onEvent = options.onEvent;
  let client: Promise<SdkClient> | undefined;
  let closed = false;

  function dropClient(failed: Promise<SdkClient>): void {
    if (client !== failed) return;
    client = undefined;
    failed.then((c) => c.stop()).catch(ignore);
  }

  function startedClient(): Promise<SdkClient> {
    if (!client) {
      const attempt = (async () => {
        const sdk = createClient(folders);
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

  async function openSession(resumeId: string | undefined): Promise<{ session: SdkSession; resumed: boolean }> {
    const current = startedClient();
    const sdk = await current;
    const settings = sessionSettings(folders.workingDirectory);
    if (resumeId !== undefined && RESUME_ID.test(resumeId)) {
      try {
        return { session: await sdk.resumeSession(resumeId, settings), resumed: true };
      } catch (error) {
        const category = classifyError(error);
        if (category === "network") dropClient(current);
        // Sign-in and network failures may pass; the caller keeps the ID and retries the resume.
        if (category === "not-signed-in" || category === "network") throw error;
        // Any other failure means the earlier conversation cannot continue: open a fresh one.
      }
    }
    try {
      return { session: await sdk.createSession(settings), resumed: false };
    } catch (error) {
      const category = classifyError(error);
      if (category === "unavailable" || category === "network") dropClient(current);
      throw error;
    }
  }

  return {
    async openConversation(open: OpenOptions = {}): Promise<Conversation> {
      if (closed) throw new AgentError("unavailable");
      let opened: { session: SdkSession; resumed: boolean };
      try {
        opened = await openSession(open.resumeId);
      } catch (error) {
        throw toAgentError(error);
      }
      const { session, resumed } = opened;
      if (onEvent) session.on((event) => onEvent(event.type));
      return {
        id: session.sessionId,
        resumed,
        async send(prompt, onDelta) {
          let streamed = "";
          let idleTimer: ReturnType<typeof setTimeout> | undefined;
          let failIdle: (error: AgentError) => void = ignore;
          const idle = new Promise<never>((_, reject) => (failIdle = reject));
          // Only new reply text from the main agent counts as progress: in a live stall other SDK
          // events (usage, telemetry, retries) can go on until the turn timeout.
          const touch = () => {
            clearTimeout(idleTimer);
            idleTimer = setTimeout(() => failIdle(new AgentError("unavailable", "IdleTimeout")), idleTimeoutMs);
          };
          const off = session.on((event) => {
            if (event.agentId) return;
            if (TEXT_EVENT.test(event.type)) touch();
            if (event.type !== "assistant.message_delta") return;
            const text = field(event.data, "deltaContent");
            if (typeof text === "string" && text !== "") {
              streamed += text;
              onDelta(text);
            }
          });
          try {
            touch();
            const sending = session.sendAndWait(prompt, turnTimeoutMs);
            sending.catch(ignore);
            const reply = await Promise.race([sending, idle]);
            const content = field(field(reply, "data"), "content");
            return typeof content === "string" && content !== "" ? content : streamed;
          } catch (error) {
            session.abort().catch(ignore);
            throw toAgentError(error);
          } finally {
            clearTimeout(idleTimer);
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
    },
  };
}
