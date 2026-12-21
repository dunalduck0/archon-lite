// C-04 real SDK adapter. The only module that imports @github/copilot-sdk (A-06).
import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { CopilotClient } from "@github/copilot-sdk";
import { AgentCancelled, AgentError, TOOL_FAILED, errorTypeName } from "./agent.ts";
import type { Agent, AgentErrorCategory, AgentTool, AgentUser, Conversation, OpenOptions } from "./agent.ts";

/** One of Archon's tools as the SDK takes it: no permission prompt, always loaded (never behind tool search). */
export interface SdkTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  handler: (args: unknown) => Promise<string>;
  skipPermission: true;
  defer: "never";
}

/** Settings for every SDK session, new or resumed: only Archon's tools, if any (A-02). */
export interface SdkSessionSettings {
  streaming: boolean;
  /** Archon's tools for this session; empty for chat only. */
  tools: SdkTool[];
  /** Exactly `custom:<name>` for each of `tools`, so no built-in or MCP tool exists. */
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

/**
 * Where the SDK keeps its state and where its sessions run. Main passes `<dataDir>/copilot` and
 * `<dataDir>/workspace`; each user's client gets its own home `<copilotHome>/users/<githubId>`.
 */
export interface SdkClientFolders {
  /** The root of the SDK homes; one COPILOT_HOME per user lives under `users/`. */
  copilotHome: string;
  /** An existing empty folder for the SDK sessions; never holds repository files. */
  workingDirectory: string;
}

/** What one user's client is made from: that user's own home and token, never the host login (A-21). */
export interface SdkClientSettings {
  /** The user's SDK home (COPILOT_HOME): saved sessions, logs and cache. */
  copilotHome: string;
  workingDirectory: string;
  /** The user's GitHub token. Never logged, stored or returned. */
  gitHubToken: string;
}

export interface CopilotAgentOptions extends SdkClientFolders {
  /** Creates one user's SDK client. Default: a CopilotClient on that user's token. Tests pass a scripted client. */
  createClient?: (settings: SdkClientSettings) => SdkClient;
  /** How long a reply may go without new text before it fails as `unavailable`. */
  idleTimeoutMs?: number;
  /** Observes SDK event types (never their content). */
  onEvent?: (type: string) => void;
}

/**
 * A live turn sometimes stalls with no further text. Only this ends a reply by time: a reply has
 * no limit as a whole, its steps (clone, command) keep their own (C-04).
 */
const DEFAULT_IDLE_TIMEOUT_MS = 90 * 1000;
/**
 * What sendAndWait gets for a timeout: SDK 1.0.34 waits 60 s when given none, and re-arms an
 * infinite one forever (setLongTimeout), so a reply waits for its end, a stall or a failure.
 */
const NO_DEADLINE = Number.POSITIVE_INFINITY;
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

export function sessionSettings(workingDirectory: string, tools: SdkTool[] = []): SdkSessionSettings {
  return {
    streaming: true,
    tools,
    availableTools: tools.map((tool) => `custom:${tool.name}`),
    skipCustomInstructions: true,
    workingDirectory,
    onPermissionRequest: denyAllPermissions,
  };
}

/** Token variables the runtime could otherwise pick up from the host's environment. */
const HOST_TOKEN_VARIABLES = ["COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"];

/** One user's SDK home under the root: `<copilotHome>/users/<githubId>`. */
export function userHome(copilotHome: string, githubId: number): string {
  return join(copilotHome, "users", String(githubId));
}

/**
 * CopilotClient options: the runtime runs in the workspace with the user's home as its home,
 * and keeps its cache there too (by default it uses the user's cache folder). It signs in with
 * the user's token only: the host login and the host's token variables are never used (A-21).
 */
export function clientOptions(settings: SdkClientSettings): {
  workingDirectory: string;
  baseDirectory: string;
  env: Record<string, string | undefined>;
  gitHubToken: string;
  useLoggedInUser: false;
} {
  const env: Record<string, string | undefined> = { ...process.env, COPILOT_CACHE_HOME: join(settings.copilotHome, "cache") };
  for (const name of HOST_TOKEN_VARIABLES) delete env[name];
  return {
    workingDirectory: settings.workingDirectory,
    baseDirectory: settings.copilotHome,
    env,
    gitHubToken: settings.gitHubToken,
    useLoggedInUser: false,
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

function defaultClient(settings: SdkClientSettings): SdkClient {
  return new CopilotClient(clientOptions(settings));
}

function ignore(): void {}

const fingerprint = (token: string): string => createHash("sha256").update(token, "utf8").digest("hex");

/** A token as the runtime would take it: one printable line. */
const TOKEN = /^[\x21-\x7e]{1,4096}$/;

/** A tool name the SDK takes as `custom:<name>`. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * The turn running now on a live SDK session: the tools of the conversation that sent it, and
 * its idle-timer pause and resume. Only a turn's own conversation sets and clears it.
 */
interface Turn {
  tools: Map<string, AgentTool>;
  /** A tool call started (the running turn pauses its idle timer) and returned (it restarts it). */
  enter: () => void;
  leave: () => void;
}

/**
 * What a live SDK session's tool handlers reach: the running turn, if any. Handlers look it up at
 * call time, so a call reaches only the tools of the conversation whose turn is running, and a
 * call outside every turn (a cancelled or ended one) reaches no tool at all.
 */
interface ToolBinding {
  turn?: Turn;
}

/** A live SDK session with its tool binding and the tool names it was registered with. */
interface LiveSession {
  readonly session: SdkSession;
  readonly binding: ToolBinding;
  readonly names: string;
}

/** Calls a tool of the running turn; none running, anything but text, and any rejection become the fixed "Tool failed.". */
async function callTool(binding: ToolBinding, name: string, args: unknown): Promise<string> {
  const turn = binding.turn;
  const tool = turn?.tools.get(name);
  if (!turn || !tool) return TOOL_FAILED;
  turn.enter();
  try {
    const result: unknown = await tool.run(args);
    return typeof result === "string" ? result : TOOL_FAILED;
  } catch {
    return TOOL_FAILED;
  } finally {
    turn.leave();
  }
}

/** The SDK registrations for an open's tools, calling through the binding: each with skipPermission, never deferred (C-04). */
function sdkTools(binding: ToolBinding, tools: Map<string, AgentTool>): SdkTool[] {
  return [...tools.values()].map((tool) => ({
    name: tool.name,
    description: tool.description,
    parameters: tool.parameters,
    handler: (args: unknown) => callTool(binding, tool.name, args),
    skipPermission: true,
    defer: "never",
  }));
}

/** Checks the tools a caller passed; any bad name or shape fails the open. */
function toolMap(tools: unknown): Map<string, AgentTool> {
  const map = new Map<string, AgentTool>();
  if (tools === undefined) return map;
  if (!Array.isArray(tools)) throw new AgentError("unavailable", "Tools");
  for (const tool of tools as unknown[]) {
    const name = field(tool, "name");
    const ok =
      typeof name === "string" &&
      TOOL_NAME.test(name) &&
      !map.has(name) &&
      typeof field(tool, "description") === "string" &&
      typeof field(tool, "parameters") === "object" &&
      field(tool, "parameters") !== null &&
      typeof field(tool, "run") === "function";
    if (!ok) throw new AgentError("unavailable", "Tools");
    map.set(name, tool as AgentTool);
  }
  return map;
}

/** One user's client: made from one token, current until the token changes or the client fails. */
interface UserClient {
  readonly githubId: number;
  /** SHA-256 of the token it was made from, to notice a changed token. */
  readonly fingerprint: string;
  readonly started: Promise<SdkClient>;
  /** Opens and turns that hold this client now; a retired client stops when this reaches 0. */
  busy: number;
  retired: boolean;
  /** Live SDK sessions on this client by ID, reused by later opens instead of a resume. */
  readonly sessions: Map<string, LiveSession>;
}

export function createCopilotAgent(options: CopilotAgentOptions): Agent {
  const createClient = options.createClient ?? defaultClient;
  const { copilotHome, workingDirectory } = options;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  const onEvent = options.onEvent;
  /** The current client of each GitHub ID; two IDs never share one (A-21). */
  const current = new Map<number, UserClient>();
  /** Retired clients still holding work. */
  const retiring = new Set<UserClient>();
  let closed = false;

  function stopIfIdle(entry: UserClient): void {
    if (!entry.retired || entry.busy > 0 || closed || !retiring.delete(entry)) return;
    // A client whose start failed was stopped by the failed start.
    entry.started.then((sdk) => sdk.stop()).catch(ignore);
  }

  /** Takes the client out of use: new work gets a new client, and it stops once nothing holds it. */
  function retire(entry: UserClient): void {
    if (current.get(entry.githubId) === entry) current.delete(entry.githubId);
    if (entry.retired) return;
    entry.retired = true;
    retiring.add(entry);
    stopIfIdle(entry);
  }

  function startClient(githubId: number, token: string): Promise<SdkClient> {
    return (async () => {
      const home = userHome(copilotHome, githubId);
      await mkdir(home, { recursive: true, mode: 0o700 });
      const sdk = createClient({ copilotHome: home, workingDirectory, gitHubToken: token });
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
  }

  /** The user's current client; a changed token retires the old one and makes a new one. */
  function clientFor(user: AgentUser): UserClient {
    const print = fingerprint(user.token);
    const existing = current.get(user.githubId);
    if (existing && existing.fingerprint === print) return existing;
    if (existing) retire(existing);
    const entry: UserClient = {
      githubId: user.githubId,
      fingerprint: print,
      started: startClient(user.githubId, user.token),
      busy: 0,
      retired: false,
      sessions: new Map(),
    };
    // A failed start is forgotten so the next conversation starts a client again.
    entry.started.catch(() => retire(entry));
    current.set(user.githubId, entry);
    return entry;
  }

  function remember(entry: UserClient, session: SdkSession, binding: ToolBinding, names: string): LiveSession {
    if (entry.sessions.get(session.sessionId)?.session !== session && onEvent) session.on((event) => onEvent(event.type));
    const live: LiveSession = { session, binding, names };
    entry.sessions.set(session.sessionId, live);
    return live;
  }

  async function openSession(entry: UserClient, resumeId: string | undefined, tools: Map<string, AgentTool>): Promise<{ live: LiveSession; resumed: boolean }> {
    const sdk = await entry.started;
    const binding: ToolBinding = {};
    const names = [...tools.keys()].join(" ");
    const settings = () => sessionSettings(workingDirectory, sdkTools(binding, tools));
    if (resumeId !== undefined && RESUME_ID.test(resumeId)) {
      const live = entry.sessions.get(resumeId);
      // An idle live session registered with the same tool names is reused (each turn brings its own
      // conversation's tools); any other resumes to register again.
      if (live && live.names === names && live.binding.turn === undefined) return { live, resumed: true };
      try {
        return { live: remember(entry, await sdk.resumeSession(resumeId, settings()), binding, names), resumed: true };
      } catch (error) {
        const category = classifyError(error);
        if (category === "network") retire(entry);
        // Sign-in and network failures may pass; the caller keeps the ID and retries the resume.
        if (category === "not-signed-in" || category === "network") throw error;
        // Any other failure means the earlier conversation cannot continue: open a fresh one.
      }
    }
    try {
      return { live: remember(entry, await sdk.createSession(settings()), binding, names), resumed: false };
    } catch (error) {
      const category = classifyError(error);
      if (category === "unavailable" || category === "network") retire(entry);
      throw error;
    }
  }

  return {
    async openConversation(open: OpenOptions): Promise<Conversation> {
      if (closed) throw new AgentError("unavailable");
      const user = open?.user;
      if (!user || !Number.isSafeInteger(user.githubId) || user.githubId <= 0) throw new AgentError("unavailable", "User");
      if (typeof user.token !== "string" || !TOKEN.test(user.token)) throw new AgentError("not-signed-in", "Credentials");
      const tools = toolMap(open.tools);
      const entry = clientFor(user);
      // The conversation holds its client from the open until its first turn settles, then during each turn.
      entry.busy++;
      let held = true;
      const release = () => {
        if (!held) return;
        held = false;
        entry.busy--;
        stopIfIdle(entry);
      };
      let opened: { live: LiveSession; resumed: boolean };
      try {
        opened = await openSession(entry, open.resumeId, tools);
      } catch (error) {
        release();
        throw toAgentError(error);
      }
      const { live, resumed } = opened;
      const { session, binding } = live;
      /**
       * A turn that ended abnormally may still run in the runtime: the next open resumes the session
       * and registers its tools again, so this conversation's handlers never reach a later turn.
       */
      const forget = () => {
        if (entry.sessions.get(session.sessionId) === live) entry.sessions.delete(session.sessionId);
      };
      let cancelled = false;
      /** This conversation's turn in progress, and how to end it as cancelled. */
      let active: { turn: Turn; stop: () => void } | undefined;
      return {
        id: session.sessionId,
        resumed,
        async send(prompt, onDelta) {
          if (cancelled) throw new AgentCancelled();
          if (!held) {
            if (closed) throw new AgentError("unavailable");
            entry.busy++;
            held = true;
          }
          let streamed = "";
          let idleTimer: ReturnType<typeof setTimeout> | undefined;
          let failTurn: (error: Error) => void = ignore;
          const interrupted = new Promise<never>((_, reject) => (failTurn = reject));
          /** Tool calls running now; the idle timer is off while any runs. */
          let running = 0;
          /** Once the turn has settled, a tool returning late arms nothing. */
          let settled = false;
          // Only new reply text from the main agent counts as progress: in a live stall other SDK
          // events (usage, telemetry, retries) can go on indefinitely. A tool call is
          // progress too: the timer pauses while it runs and restarts when it returns (C-04).
          const touch = () => {
            clearTimeout(idleTimer);
            if (settled || running > 0) return;
            idleTimer = setTimeout(() => failTurn(new AgentError("unavailable", "IdleTimeout")), idleTimeoutMs);
          };
          const turn: Turn = {
            tools,
            enter: () => {
              running++;
              clearTimeout(idleTimer);
            },
            leave: () => {
              running = Math.max(0, running - 1);
              touch();
            },
          };
          binding.turn = turn;
          active = { turn, stop: () => failTurn(new AgentCancelled()) };
          const off = session.on((event) => {
            if (event.agentId || cancelled) return;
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
            const sending = session.sendAndWait(prompt, NO_DEADLINE);
            sending.catch(ignore);
            const reply = await Promise.race([sending, interrupted]);
            if (cancelled) throw new AgentCancelled();
            const content = field(field(reply, "data"), "content");
            return typeof content === "string" && content !== "" ? content : streamed;
          } catch (error) {
            // cancel() has aborted the request already.
            if (cancelled) throw new AgentCancelled();
            forget();
            session.abort().catch(ignore);
            throw toAgentError(error);
          } finally {
            settled = true;
            clearTimeout(idleTimer);
            if (binding.turn === turn) binding.turn = undefined;
            if (active?.turn === turn) active = undefined;
            off();
            release();
          }
        },
        cancel() {
          if (cancelled) return;
          cancelled = true;
          forget();
          if (active) {
            if (binding.turn === active.turn) binding.turn = undefined;
            session.abort().catch(ignore);
            active.stop();
          }
          release();
        },
      };
    },

    async close(): Promise<void> {
      closed = true;
      const all = [...current.values(), ...retiring];
      current.clear();
      retiring.clear();
      await Promise.all(
        all.map(async (entry) => {
          try {
            await (await entry.started).stop();
          } catch {
            // A client that never started has nothing to stop.
          }
        }),
      );
    },
  };
}