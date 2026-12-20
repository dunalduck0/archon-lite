// C-04 stand-in: scripted conversations with controllable deltas, delays, final
// text and every error category, without any network or Copilot login.
import { setTimeout as sleep } from "node:timers/promises";
import { AgentError } from "../../src/agent/agent.ts";
import type { Agent, AgentErrorCategory, Conversation } from "../../src/agent/agent.ts";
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
  const agent: ScriptedAgent = {
    opens: 0,
    sent: [],
    closed: false,
    async openConversation(): Promise<Conversation> {
      const attempt = ++agent.opens;
      const failure = options.openError?.(attempt);
      if (failure) throw hostileAgentError(failure);
      const conversation = ++conversations;
      return {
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
