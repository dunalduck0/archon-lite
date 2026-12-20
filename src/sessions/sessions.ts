// C-03 Sessions: in-memory session records, turn state and the busy rule.
// Knows nothing of HTTP or SDK types; reaches Copilot only through the C-04 interface.
import { randomUUID } from "node:crypto";
import { AgentError, errorTypeName } from "../agent/agent.ts";
import type { Agent, AgentErrorCategory, Conversation } from "../agent/agent.ts";

export type SessionState = "idle" | "running" | "failed";

export interface Message {
  role: "user" | "assistant" | "notice";
  text: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  state: SessionState;
  lastActivity: Date;
}

export interface SessionView extends SessionSummary {
  messages: Message[];
  /** The reply so far while running; null otherwise. */
  partial: string | null;
  /** The fixed notice of the last turn if it failed; null otherwise. */
  notice: string | null;
}

export type SendResult = "started" | "busy" | "not-found";

/** Changes published to subscribers. Only fixed notices, never raw errors, appear here. */
export type SessionEvent =
  | { type: "turn-started"; id: string; prompt: string }
  | { type: "reply-delta"; id: string; text: string }
  | { type: "turn-finished"; id: string; reply: string }
  /** `partial` is the reply text kept in history before the notice, if any. */
  | { type: "turn-failed"; id: string; partial: string | null; notice: string }
  | { type: "session-changed"; session: SessionSummary };

/** "list": session-changed for every session. `{ id }`: all five events for that session only. */
export type Scope = "list" | { id: string };

export interface Sessions {
  create(prompt: string): SessionSummary;
  send(id: string, prompt: string): SendResult;
  list(): SessionSummary[];
  get(id: string): SessionView | undefined;
  /** Listeners are called synchronously; unsubscribing never affects a running turn. */
  subscribe(scope: Scope, listener: (event: SessionEvent) => void): () => void;
}

export interface SessionsOptions {
  /** Receives one line per failed turn: session ID, category and error type name only. */
  log?: (line: string) => void;
}

export const NOTICES: Readonly<Record<AgentErrorCategory, string>> = {
  "not-signed-in": "Copilot is not signed in on this computer. Sign in with the Copilot CLI, then send again.",
  network: "Copilot could not be reached. Check the network connection, then send again.",
  model: "The Copilot model could not finish this reply. Send again to retry.",
  unavailable: "Copilot could not reply. Send again to retry.",
};

const TITLE_LENGTH = 80;

/** The first prompt with whitespace collapsed, cut to 80 characters ending in "…". */
export function titleOf(prompt: string): string {
  const chars = [...prompt.replace(/\s+/g, " ").trim()];
  return chars.length <= TITLE_LENGTH ? chars.join("") : `${chars.slice(0, TITLE_LENGTH - 1).join("")}…`;
}

interface SessionRecord {
  id: string;
  title: string;
  state: SessionState;
  messages: Message[];
  partial: string | null;
  notice: string | null;
  lastActivity: Date;
  order: number;
  conversation: Conversation | undefined;
  turn: number;
}

export function createSessions(agent: Agent, options: SessionsOptions = {}): Sessions {
  const log = options.log ?? ((line: string) => console.error(line));
  const records = new Map<string, SessionRecord>();
  const subscribers = new Set<{ scope: Scope; listener: (event: SessionEvent) => void }>();
  let activity = 0;

  function summary(record: SessionRecord): SessionSummary {
    return { id: record.id, title: record.title, state: record.state, lastActivity: new Date(record.lastActivity) };
  }

  function emit(id: string, event: SessionEvent): void {
    for (const subscriber of [...subscribers]) {
      const wanted = subscriber.scope === "list" ? event.type === "session-changed" : subscriber.scope.id === id;
      if (!wanted || !subscribers.has(subscriber)) continue;
      try {
        subscriber.listener(event);
      } catch (error) {
        log(`session subscriber failed: ${errorTypeName(error)}`);
      }
    }
  }

  /** Marks newest activity and publishes the new summary. */
  function touch(record: SessionRecord): void {
    record.lastActivity = new Date();
    record.order = ++activity;
    emit(record.id, { type: "session-changed", session: summary(record) });
  }

  function startTurn(record: SessionRecord, prompt: string): void {
    const turn = ++record.turn;
    record.state = "running";
    record.messages.push({ role: "user", text: prompt });
    record.partial = "";
    record.notice = null;
    emit(record.id, { type: "turn-started", id: record.id, prompt });
    touch(record);
    void runTurn(record, turn, prompt);
  }

  async function runTurn(record: SessionRecord, turn: number, prompt: string): Promise<void> {
    let outcome: SessionEvent;
    try {
      record.conversation ??= await agent.openConversation();
      const final = await record.conversation.send(prompt, (text) => {
        if (record.turn !== turn || record.state !== "running") return;
        record.partial += text;
        emit(record.id, { type: "reply-delta", id: record.id, text });
      });
      record.messages.push({ role: "assistant", text: final });
      record.state = "idle";
      outcome = { type: "turn-finished", id: record.id, reply: final };
    } catch (error) {
      const category = error instanceof AgentError ? error.category : "unavailable";
      const typeName = error instanceof AgentError ? error.causeType : errorTypeName(error);
      const partial = record.partial || null;
      if (partial) record.messages.push({ role: "assistant", text: partial });
      record.messages.push({ role: "notice", text: NOTICES[category] });
      record.notice = NOTICES[category];
      record.state = "failed";
      log(`session ${record.id} turn failed: ${category} (${typeName})`);
      outcome = { type: "turn-failed", id: record.id, partial, notice: NOTICES[category] };
    }
    record.partial = null;
    emit(record.id, outcome);
    touch(record);
  }

  return {
    create(prompt) {
      const record: SessionRecord = {
        id: randomUUID(),
        title: titleOf(prompt),
        state: "idle",
        messages: [],
        partial: null,
        notice: null,
        lastActivity: new Date(),
        order: 0,
        conversation: undefined,
        turn: 0,
      };
      records.set(record.id, record);
      startTurn(record, prompt);
      return summary(record);
    },

    send(id, prompt) {
      const record = records.get(id);
      if (!record) return "not-found";
      if (record.state === "running") return "busy";
      startTurn(record, prompt);
      return "started";
    },

    list() {
      return [...records.values()].sort((a, b) => b.order - a.order).map(summary);
    },

    get(id) {
      const record = records.get(id);
      if (!record) return undefined;
      return {
        ...summary(record),
        messages: record.messages.map((m) => ({ ...m })),
        partial: record.partial,
        notice: record.notice,
      };
    },

    subscribe(scope, listener) {
      const subscriber = { scope: typeof scope === "string" ? scope : { id: scope.id }, listener };
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },
  };
}
