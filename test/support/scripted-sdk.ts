// Scripted stand-in for the SDK boundary under the real adapter (src/agent/copilot.ts).
// No network, no Copilot runtime: every client, session, turn and resume is scripted here.
// Sessions persist per Copilot home across clients, as the runtime keeps them on disk.
// sendAndWait keeps SDK 1.0.34's own deadline: `timeout ?? 60_000`, armed in chunks of the
// largest timer delay, so only Number.POSITIVE_INFINITY never fires.
import type { AgentErrorCategory } from "../../src/agent/agent.ts";
import type { SdkClient, SdkClientSettings, SdkEvent, SdkSession, SdkSessionSettings } from "../../src/agent/copilot.ts";
import { hostileError } from "./hostile.ts";
import { assertTestFolder } from "./isolation.ts";
import type { ScriptedAgentOptions, ScriptedReply } from "./scripted-agent.ts";

/** A tool call the scripted model makes: the tool's name and its arguments. */
export interface ScriptedToolCall {
  name: string;
  args?: unknown;
}

/** What one scripted tool call got: the handler's result, or `available: false` if the session had no such tool. */
export interface ScriptedToolResult {
  name: string;
  available: boolean;
  result?: unknown;
}

export interface ScriptedSdkTurn {
  /** Tool calls made in order, each awaited, before the events (only tools in the session's availableTools exist). */
  toolCalls?: ScriptedToolCall[];
  /** Events emitted, in order, before the turn settles. */
  events?: SdkEvent[];
  /** Pause before each event. */
  delayMs?: number;
  /** Wait for this after the events and before settling. */
  hold?: Promise<void>;
  /** What sendAndWait resolves with (ignored when `error` is set). */
  reply?: unknown;
  /** What sendAndWait rejects with. */
  error?: unknown;
  /**
   * Goes on after abort(), as a runtime slow to stop: later tool calls and events still happen
   * and sendAndWait settles as scripted. By default abort() stops the turn and sendAndWait rejects
   * as SDK 1.0.34 does for an aborted run.
   */
  ignoreAbort?: boolean;
}

export interface TurnContext {
  /** The SDK session ID. */
  sessionId: string;
  /** Earlier prompts of this SDK session, including those sent before a resume. */
  history: string[];
}

export interface ScriptedSdkOptions {
  /** Called on each client start; throw to fail it. */
  start?: (attempt: number) => void;
  /** The auth status each started client reports, given its token. Default: signed in. */
  authStatus?: (attempt: number, token: string) => unknown;
  /** Called on each createSession; throw to fail it. */
  createSession?: (attempt: number) => void;
  /** Called on each resumeSession before the lookup; throw to fail it. */
  resumeSession?: (attempt: number, sessionId: string) => void;
  /** The scripted outcome of each prompt. */
  turn?: (prompt: string, context: TurnContext) => ScriptedSdkTurn;
}

/** A client the adapter created: what it was made from, and whether it was stopped. */
export interface ScriptedClient extends SdkClientSettings {
  stopped: boolean;
}

export interface ScriptedSdk {
  createClient: (settings: SdkClientSettings) => SdkClient;
  /** Every client created, in order. */
  clients: ScriptedClient[];
  starts: number;
  stops: number;
  aborts: number;
  /** Settings of every opened SDK session, created or resumed, in order. */
  sessionSettings: SdkSessionSettings[];
  /** Session IDs passed to resumeSession, in order. */
  resumes: string[];
  /** Prompts received, with the number of the SDK session (in open order, from 1) that received each. */
  sent: Array<{ conversation: number; prompt: string }>;
  /** Every scripted tool call, in order. */
  toolResults: ScriptedToolResult[];
  /** The timeout passed to each sendAndWait, in order. */
  timeouts: Array<number | undefined>;
}

/** What SDK 1.0.34's sendAndWait waits when it gets no timeout (`timeout ?? 6e4`). */
export const SDK_DEFAULT_TIMEOUT_MS = 60_000;
/** The SDK's setLongTimeout re-arms in chunks of this; an infinite delay re-arms forever. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

/** The global timer at call time, so test mock timers control scripted delays too. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** As the SDK's setLongTimeout: fires after `ms` unless cancelled; never for Infinity. Never keeps a test process alive. */
function sdkDeadline(ms: number, fire: () => void): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (remaining: number) => {
    timer = remaining > MAX_TIMER_DELAY_MS ? setTimeout(() => arm(remaining - MAX_TIMER_DELAY_MS), MAX_TIMER_DELAY_MS) : setTimeout(fire, remaining);
    timer.unref?.();
  };
  arm(ms);
  return () => clearTimeout(timer);
}

/** What a missing session looks like from the runtime: a JSON-RPC error without structured data. */
export function missingSessionError(): Error {
  return hostileError({ code: -32603 });
}

export function createScriptedSdk(options: ScriptedSdkOptions = {}): ScriptedSdk {
  let createAttempts = 0;
  let resumeAttempts = 0;
  let opened = 0;
  let created = 0;
  /** Copilot home → SDK session ID → prompt history. */
  const homes = new Map<string, Map<string, string[]>>();
  const sdk: ScriptedSdk = {
    clients: [],
    starts: 0,
    stops: 0,
    aborts: 0,
    sessionSettings: [],
    resumes: [],
    sent: [],
    toolResults: [],
    timeouts: [],
    createClient(settings) {
      assertTestFolder(settings.copilotHome);
      assertTestFolder(settings.workingDirectory);
      const client: ScriptedClient = { ...settings, stopped: false };
      sdk.clients.push(client);
      let attempt = 0;
      const store = homes.get(settings.copilotHome) ?? new Map<string, string[]>();
      homes.set(settings.copilotHome, store);
      return {
        async start() {
          attempt = ++sdk.starts;
          options.start?.(attempt);
        },
        async getAuthStatus() {
          return options.authStatus ? options.authStatus(attempt, settings.gitHubToken) : { isAuthenticated: true, authType: "token" };
        },
        async createSession(settings) {
          options.createSession?.(++createAttempts);
          const id = `00000000-0000-4000-8000-${String(++created).padStart(12, "0")}`;
          store.set(id, []);
          sdk.sessionSettings.push(settings);
          return scriptedSession(id, store, settings);
        },
        async resumeSession(sessionId, settings) {
          sdk.resumes.push(sessionId);
          options.resumeSession?.(++resumeAttempts, sessionId);
          if (!store.has(sessionId)) throw missingSessionError();
          sdk.sessionSettings.push(settings);
          return scriptedSession(sessionId, store, settings);
        },
        async stop() {
          sdk.stops++;
          client.stopped = true;
          return [];
        },
      };
    },
  };

  /** Calls a registered tool as the runtime would: only one listed as `custom:<name>` exists. */
  async function callTool(settings: SdkSessionSettings, call: ScriptedToolCall): Promise<void> {
    const tool = settings.availableTools.includes(`custom:${call.name}`) ? settings.tools.find((t) => t.name === call.name) : undefined;
    if (!tool) {
      sdk.toolResults.push({ name: call.name, available: false });
      return;
    }
    sdk.toolResults.push({ name: call.name, available: true, result: await tool.handler(call.args ?? {}) });
  }

  function scriptedSession(sessionId: string, store: Map<string, string[]>, settings: SdkSessionSettings): SdkSession {
    const handlers = new Set<(event: SdkEvent) => void>();
    const conversation = ++opened;
    /** Stops the running turn, unless it ignores aborts. */
    let stopTurn: (() => void) | undefined;
    return {
      sessionId,
      on(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
      async sendAndWait(prompt, timeout) {
        sdk.sent.push({ conversation, prompt });
        sdk.timeouts.push(timeout);
        const history = store.get(sessionId) ?? [];
        const turn: ScriptedSdkTurn = options.turn
          ? options.turn(prompt, { sessionId, history: [...history] })
          : { reply: { data: { content: `Reply: ${prompt}` } } };
        history.push(prompt);
        let stopped = false;
        let stop = () => {};
        const aborted = new Promise<never>((_, reject) => {
          stop = () => {
            stopped = true;
            reject(new Error("The requested run was aborted before completion."));
          };
        });
        aborted.catch(() => {});
        if (!turn.ignoreAbort) stopTurn = stop;
        const run = async () => {
          for (const call of turn.toolCalls ?? []) {
            if (stopped) return;
            await callTool(settings, call);
          }
          for (const event of turn.events ?? []) {
            if (turn.delayMs) await sleep(turn.delayMs);
            if (stopped) return;
            for (const handler of [...handlers]) handler(event);
          }
          await turn.hold;
          if ("error" in turn) throw turn.error;
          return turn.reply;
        };
        // The SDK stops waiting at its deadline; the work itself goes on, as in the runtime.
        const wait = timeout ?? SDK_DEFAULT_TIMEOUT_MS;
        let cancel = () => {};
        const expired = new Promise<never>((_, reject) => {
          cancel = sdkDeadline(wait, () => reject(new Error(`Timeout after ${wait}ms waiting for session.idle`)));
        });
        expired.catch(() => {});
        try {
          return await Promise.race([run(), expired, aborted]);
        } finally {
          cancel();
          if (stopTurn === stop) stopTurn = undefined;
        }
      },
      async abort() {
        sdk.aborts++;
        stopTurn?.();
      },
    };
  }

  return sdk;
}

export function delta(text: string, agentId?: string): SdkEvent {
  return agentId === undefined
    ? { type: "assistant.message_delta", data: { deltaContent: text, messageId: "m1" } }
    : { type: "assistant.message_delta", agentId, data: { deltaContent: text, messageId: "m2" } };
}

/** A raw SDK failure, carrying the fake token, that the adapter maps to `category`. */
export function rawSdkError(category: AgentErrorCategory): Error {
  switch (category) {
    case "not-signed-in":
      return hostileError({ data: { errorType: "authentication" } });
    case "network":
      return hostileError({ code: "ECONNRESET" });
    case "model":
      return hostileError({ data: { errorType: "quota", statusCode: 402 } });
    case "unavailable":
      return hostileError();
  }
}

/**
 * Translates the agent-level script vocabulary (replies with deltas, delays, holds, final
 * text and error categories; failed opens) into SDK behavior under the real adapter.
 */
export function sdkScript(script: ScriptedAgentOptions = {}): ScriptedSdkOptions {
  const reply = script.reply ?? ((prompt: string): ScriptedReply => ({ deltas: [`Reply to: ${prompt}`] }));
  return {
    createSession(attempt) {
      const failure = script.openError?.(attempt);
      if (failure) throw rawSdkError(failure);
    },
    turn(prompt) {
      const r = reply(prompt);
      const deltas = r.deltas ?? [];
      const turn: ScriptedSdkTurn = { toolCalls: r.toolCalls, events: deltas.map((text) => delta(text)), delayMs: r.delayMs, hold: r.hold };
      if (r.error) turn.error = rawSdkError(r.error);
      else turn.reply = { type: "assistant.message", data: { content: r.final ?? deltas.join("") } };
      return turn;
    },
  };
}
