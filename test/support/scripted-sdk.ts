// Scripted stand-in for the SDK boundary under the real adapter (src/agent/copilot.ts).
// No network, no Copilot runtime: every client, session and turn is scripted here.
import type { SdkClient, SdkEvent, SdkSession, SdkSessionSettings } from "../../src/agent/copilot.ts";

export interface ScriptedSdkTurn {
  /** Events emitted, in order, before the turn settles. */
  events?: SdkEvent[];
  /** What sendAndWait resolves with (ignored when `error` is set). */
  reply?: unknown;
  /** What sendAndWait rejects with. */
  error?: unknown;
}

export interface ScriptedSdkOptions {
  /** Called on each client start; throw to fail it. */
  start?: (attempt: number) => void;
  /** The auth status each started client reports. */
  authStatus?: (attempt: number) => unknown;
  /** Called on each createSession; throw to fail it. */
  createSession?: (attempt: number) => void;
  /** The scripted outcome of each prompt. */
  turn?: (prompt: string) => ScriptedSdkTurn;
}

export interface ScriptedSdk {
  createClient: (workingDirectory: string) => SdkClient;
  clientDirectories: string[];
  starts: number;
  stops: number;
  aborts: number;
  sessionSettings: SdkSessionSettings[];
  prompts: string[];
}

export function createScriptedSdk(options: ScriptedSdkOptions = {}): ScriptedSdk {
  let sessionAttempts = 0;
  const sdk: ScriptedSdk = {
    clientDirectories: [],
    starts: 0,
    stops: 0,
    aborts: 0,
    sessionSettings: [],
    prompts: [],
    createClient(workingDirectory) {
      sdk.clientDirectories.push(workingDirectory);
      let attempt = 0;
      return {
        async start() {
          attempt = ++sdk.starts;
          options.start?.(attempt);
        },
        async getAuthStatus() {
          return options.authStatus ? options.authStatus(attempt) : { isAuthenticated: true, authType: "user" };
        },
        async createSession(settings) {
          options.createSession?.(++sessionAttempts);
          sdk.sessionSettings.push(settings);
          return scriptedSession();
        },
        async stop() {
          sdk.stops++;
          return [];
        },
      };
    },
  };

  function scriptedSession(): SdkSession {
    const handlers = new Set<(event: SdkEvent) => void>();
    return {
      on(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
      async sendAndWait(prompt) {
        sdk.prompts.push(prompt);
        const turn = options.turn ? options.turn(prompt) : { reply: { data: { content: `Reply: ${prompt}` } } };
        for (const event of turn.events ?? []) {
          for (const handler of [...handlers]) handler(event);
        }
        if ("error" in turn) throw turn.error;
        return turn.reply;
      },
      async abort() {
        sdk.aborts++;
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
