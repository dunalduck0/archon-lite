// C-04 interface stand-in for Sessions unit tests: scripted conversations with controllable
// deltas, delays, final text, resume and every error category, without any network or
// Copilot login. Server fixtures use the real adapter over the scripted SDK instead.
import { setTimeout as sleep } from "node:timers/promises";
import { AgentError } from "../../src/agent/agent.ts";
import type { Agent, AgentErrorCategory, AgentUser, Conversation } from "../../src/agent/agent.ts";
import { FAKE_STACK_FRAME, FAKE_TOKEN } from "./hostile.ts";

export interface ScriptedReply {
  /** Reply pieces delivered in order through onDelta. */
  deltas?: string[];
  /** Pause before each delta. */
  delayMs?: number;
  /** Wait for this after the deltas and before settling. */
  hold?: Promise<void>;
  /** Final text (default: the deltas joined). */
  final?: string;
  /** Reject with this category after the deltas. */
  error?: AgentErrorCategory;
}

export interface ScriptedAgentOptions {
  /** The scripted reply to each prompt. Default: one delta "Reply to: <prompt>". */
  reply?: (prompt: string) => ScriptedReply;
  /** Category for a failed openConversation, by attempt number starting at 1. */
  openError?: (attempt: number) => AgentErrorCategory | undefined;
}

export interface ScriptedAgent extends Agent {
  /** openConversation attempts so far. */
  opens: number;
  /** The resumeId of each openConversation attempt, in order. */
  resumeIds: Array<string | undefined>;
  /** The user (GitHub ID and token) of each openConversation attempt, in order. */
  users: AgentUser[];
  /** Prompts received, with the conversation number that received each. */
  sent: Array<{ conversation: number; prompt: string }>;
  closed: boolean;
}

/** An AgentError whose message and stack also carry a fake token, as a careless adapter might produce. */
export function hostileAgentError(category: AgentErrorCategory): AgentError {
  const error = new AgentError(category, "Error");
  error.message = `${category}: Bearer ${FAKE_TOKEN}`;
  error.stack = `AgentError: ${FAKE_TOKEN}\n    ${FAKE_STACK_FRAME}`;
  return error;
}

export interface Gate {
  promise: Promise<void>;
  release(): void;
}

/** A fake token stored for every user unless the test changes or removes it. */
export const AUTHOR_TOKEN = "gho_author_fake_token_0001";

/** Identity's `tokenFor` over a map a test can edit; unknown users get AUTHOR_TOKEN. */
export function tokenStub(tokens = new Map<number, string | undefined>()) {
  return { tokens, tokenFor: (githubId: number) => (tokens.has(githubId) ? tokens.get(githubId) : AUTHOR_TOKEN) };
}

export function createGate(): Gate {
  let release = () => {};
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { promise, release };
}

export function createScriptedAgent(options: ScriptedAgentOptions = {}): ScriptedAgent {
  const reply = options.reply ?? ((prompt: string): ScriptedReply => ({ deltas: [`Reply to: ${prompt}`] }));
  let conversations = 0;
  /** Conversation ID → its number; a known resumeId continues that conversation. */
  const known = new Map<string, number>();
  const agent: ScriptedAgent = {
    opens: 0,
    resumeIds: [],
    users: [],
    sent: [],
    closed: false,
    async openConversation(open): Promise<Conversation> {
      const attempt = ++agent.opens;
      agent.resumeIds.push(open.resumeId);
      agent.users.push({ ...open.user });
      const failure = options.openError?.(attempt);
      if (failure) throw hostileAgentError(failure);
      const earlier = open.resumeId === undefined ? undefined : known.get(open.resumeId);
      const conversation = earlier ?? ++conversations;
      const id = earlier === undefined ? `conversation-${conversation}` : String(open.resumeId);
      known.set(id, conversation);
      return {
        id,
        resumed: earlier !== undefined,
        async send(prompt, onDelta) {
          agent.sent.push({ conversation, prompt });
          const script = reply(prompt);
          const deltas = script.deltas ?? [];
          for (const text of deltas) {
            if (script.delayMs) await sleep(script.delayMs);
            onDelta(text);
          }
          await script.hold;
          if (script.error) throw hostileAgentError(script.error);
          return script.final ?? deltas.join("");
        },
      };
    },
    async close() {
      agent.closed = true;
    },
  };
  return agent;
}
