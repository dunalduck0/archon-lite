// C-03 Sessions: session records, turn state and the busy rule, saved through the C-05
// store interface and recovered from it after a restart. Knows nothing of HTTP, files or SDK
// types; reaches Copilot only through the C-04 interface.
import { randomUUID } from "node:crypto";
import { AgentError, errorTypeName } from "../agent/agent.ts";
import type { Agent, AgentErrorCategory, Conversation } from "../agent/agent.ts";
import type { Identity } from "../identity/identity.ts";
import { SESSION_FORMAT_VERSION, isGithubId } from "../store/store.ts";
import type { SessionStore, StoredMessage, StoredSession } from "../store/store.ts";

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
  /** A notice added to the history during a turn (the resume notice). */
  | { type: "notice"; id: string; text: string }
  | { type: "session-changed"; session: SessionSummary };

/** "list": session-changed for every session. `{ id }`: every event for that session only. */
export type Scope = "list" | { id: string };

export interface Sessions {
  /** Starts a session by this author (a numeric GitHub ID, C-10) with its first turn. */
  create(prompt: string, authorId: number): SessionSummary;
  send(id: string, prompt: string): SendResult;
  list(): SessionSummary[];
  get(id: string): SessionView | undefined;
  /** Listeners are called synchronously; unsubscribing never affects a running turn. */
  subscribe(scope: Scope, listener: (event: SessionEvent) => void): () => void;
  /** Reads every saved session; call once, before serving. A session saved as running loads as failed with the restart notice. */
  load(): Promise<void>;
  /** Saves running sessions with their partial text and waits for every save; turns cut off by the stop change nothing afterwards. */
  stop(): Promise<void>;
}

export interface SessionsOptions {
  /** Receives one line per failed turn or save: session ID, then category and error type name, or error code. */
  log?: (line: string) => void;
  /** Least time between saves of a running turn's partial text. Default 5000. */
  checkpointMs?: number;
}

/** Why a turn failed: an adapter category, or no token to run it on (C-03). */
export type FailureKind = AgentErrorCategory | "no-credentials";

export const NOTICES: Readonly<Record<FailureKind, string>> = {
  "no-credentials": "Your GitHub sign-in for Copilot is missing. Sign out, sign in again, then send again.",
  "not-signed-in": "Copilot did not accept your GitHub sign-in. Sign out, sign in again, then send again.",
  network: "Copilot could not be reached. Check the network connection, then send again.",
  model: "The Copilot model could not finish this reply. Send again to retry.",
  unavailable: "Copilot could not reply. Send again to retry.",
};

/** Ends a turn that was cut off by a restart. */
export const RESTART_NOTICE = "The server restarted during this reply. Send again.";
/** Comes before a reply that had to start a new SDK conversation. */
export const RESUME_NOTICE = "Earlier context was not available after the restart. This reply starts a new conversation.";

/** A Node error code (ENOSPC) or a SQLSTATE (42P01, 57014). */
const SAFE_CODE = /^[A-Z0-9][A-Z0-9_]{0,31}$/;

/** A storage error's code (such as ENOSPC) if it has a plain one, else its type name; never its message. */
function saveErrorName(error: unknown): string {
  const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
  return typeof code === "string" && SAFE_CODE.test(code) ? code : errorTypeName(error);
}

const TITLE_LENGTH = 80;

const REPOSITORY = /^([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})$/;

/** C-03: `owner/name` with owner `[A-Za-z0-9-]{1,39}` and name `[A-Za-z0-9._-]{1,100}`, never `.` or `..`. */
export function isRepository(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const name = REPOSITORY.exec(value)?.[2];
  return name !== undefined && name !== "." && name !== "..";
}

/** A repository session's working branch, fixed at creation: `archon/` and the ID's first 8 characters. */
export function branchFor(sessionId: string): string {
  return `archon/${sessionId.slice(0, 8)}`;
}

/** The first prompt with whitespace collapsed, cut to 80 characters ending in "…". */
export function titleOf(prompt: string): string {
  const chars = [...prompt.replace(/\s+/g, " ").trim()];
  return chars.length <= TITLE_LENGTH ? chars.join("") : `${chars.slice(0, TITLE_LENGTH - 1).join("")}…`;
}

interface SessionRecord {
  id: string;
  title: string;
  state: SessionState;
  /** Notices keep their kind for the store (C-05); views show only role and text. */
  messages: StoredMessage[];
  partial: string | null;
  notice: string | null;
  lastActivity: Date;
  order: number;
  /** The SDK session to resume; kept when an open fails, so the next send retries it. */
  sdkSessionId: string | null;
  /** The author's GitHub ID, kept through checkpoints and restarts. */
  authorId: number;
  /** Repository sessions only (null: chat-only): bound for life (A-25) and kept through checkpoints and restarts. */
  repository: string | null;
  branch: string | null;
  /** The prepared working copy, once known (C-12). */
  worktree: string | null;
  turn: number;
  /** The running save loop, if any; it saves again while `dirty`. */
  saving: Promise<void> | undefined;
  dirty: boolean;
  checkpoint: NodeJS.Timeout | undefined;
}

/** The author had no token that could be opened; nothing reached the adapter (A-21). */
class MissingCredentials extends Error {}

/**
 * Sessions over the adapter, the store and Identity: every turn runs on its author's token from
 * `identity.tokenFor`, asked again each turn, so a new sign-in applies from the next turn.
 */
export function createSessions(agent: Agent, store: SessionStore, identity: Pick<Identity, "tokenFor">, options: SessionsOptions = {}): Sessions {
  const log = options.log ?? ((line: string) => console.error(line));
  const checkpointMs = options.checkpointMs ?? 5000;
  const records = new Map<string, SessionRecord>();
  const subscribers = new Set<{ scope: Scope; listener: (event: SessionEvent) => void }>();
  let activity = 0;
  let stopped = false;

  function newRecord(id: string, title: string, authorId: number): SessionRecord {
    return {
      id,
      title,
      state: "idle",
      messages: [],
      partial: null,
      notice: null,
      lastActivity: new Date(),
      order: 0,
      sdkSessionId: null,
      authorId,
      repository: null,
      branch: null,
      worktree: null,
      turn: 0,
      saving: undefined,
      dirty: false,
      checkpoint: undefined,
    };
  }

  function stored(record: SessionRecord): StoredSession {
    return {
      version: SESSION_FORMAT_VERSION,
      id: record.id,
      title: record.title,
      state: record.state,
      messages: record.messages.map((m) => ({ ...m })),
      partial: record.state === "running" ? (record.partial ?? "") : null,
      lastActivity: record.lastActivity.toISOString(),
      sdkSessionId: record.sdkSessionId,
      authorId: record.authorId,
      ...(record.repository !== null && record.branch !== null ? { repository: record.repository, branch: record.branch } : {}),
      ...(record.worktree !== null ? { worktree: record.worktree } : {}),
    };
  }

  /** Saves the record's current state after any save in progress; resolves when it is saved or has failed. Never rejects. */
  function persist(record: SessionRecord): Promise<void> {
    record.dirty = true;
    record.saving ??= drain(record);
    return record.saving;
  }

  async function drain(record: SessionRecord): Promise<void> {
    try {
      while (record.dirty) {
        record.dirty = false;
        try {
          await store.save(stored(record));
        } catch (error) {
          log(`session ${record.id} save failed: ${saveErrorName(error)}`);
        }
      }
    } finally {
      record.saving = undefined;
    }
  }

  function clearCheckpoint(record: SessionRecord): void {
    clearTimeout(record.checkpoint);
    record.checkpoint = undefined;
  }

  /** Saves the partial reply once `checkpointMs` after the first unsaved delta. */
  function scheduleCheckpoint(record: SessionRecord, turn: number): void {
    if (record.checkpoint) return;
    record.checkpoint = setTimeout(() => {
      record.checkpoint = undefined;
      if (record.turn === turn && record.state === "running") void persist(record);
    }, checkpointMs);
    record.checkpoint.unref();
  }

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
    void persist(record);
    void runTurn(record, turn, prompt);
  }

  /**
   * Opens the SDK conversation on the author's current token, resuming the saved one if any, and
   * saves its ID before the first prompt. Never falls back to another login (A-21).
   */
  async function startConversation(record: SessionRecord): Promise<Conversation | undefined> {
    const token = identity.tokenFor(record.authorId);
    if (token === undefined) throw new MissingCredentials();
    const resumeId = record.sdkSessionId ?? undefined;
    const user = { githubId: record.authorId, token };
    const conversation = await agent.openConversation(resumeId === undefined ? { user } : { resumeId, user });
    if (stopped) return undefined;
    let changed = conversation.id !== record.sdkSessionId;
    record.sdkSessionId = conversation.id;
    if (resumeId !== undefined && !conversation.resumed) {
      record.messages.push({ role: "notice", text: RESUME_NOTICE, kind: "resume" });
      emit(record.id, { type: "notice", id: record.id, text: RESUME_NOTICE });
      changed = true;
    }
    if (changed) await persist(record);
    return conversation;
  }

  async function runTurn(record: SessionRecord, turn: number, prompt: string): Promise<void> {
    let outcome: SessionEvent;
    try {
      const conversation = await startConversation(record);
      if (!conversation || stopped) return;
      const final = await conversation.send(prompt, (text) => {
        if (stopped || record.turn !== turn || record.state !== "running") return;
        record.partial += text;
        emit(record.id, { type: "reply-delta", id: record.id, text });
        scheduleCheckpoint(record, turn);
      });
      if (stopped) return;
      record.messages.push({ role: "assistant", text: final });
      record.state = "idle";
      outcome = { type: "turn-finished", id: record.id, reply: final };
    } catch (error) {
      if (stopped) return;
      const missing = error instanceof MissingCredentials;
      const category: FailureKind = missing ? "no-credentials" : error instanceof AgentError ? error.category : "unavailable";
      const typeName = missing ? "MissingCredentials" : error instanceof AgentError ? error.causeType : errorTypeName(error);
      const partial = record.partial || null;
      if (partial) record.messages.push({ role: "assistant", text: partial });
      record.messages.push({ role: "notice", text: NOTICES[category], kind: category });
      record.notice = NOTICES[category];
      record.state = "failed";
      log(`session ${record.id} turn failed: ${category} (${typeName})`);
      outcome = { type: "turn-failed", id: record.id, partial, notice: NOTICES[category] };
    }
    record.partial = null;
    clearCheckpoint(record);
    emit(record.id, outcome);
    touch(record);
    void persist(record);
  }

  /** Turns a saved session back into a record; one cut off mid-turn becomes failed with the restart notice. */
  function recover(saved: StoredSession): SessionRecord {
    const record = newRecord(saved.id, saved.title, saved.authorId);
    record.messages = saved.messages.map((m) => ({ ...m }));
    record.lastActivity = new Date(saved.lastActivity);
    record.sdkSessionId = saved.sdkSessionId;
    record.state = saved.state;
    record.repository = saved.repository ?? null;
    record.branch = saved.branch ?? null;
    record.worktree = saved.worktree ?? null;
    if (saved.state === "running") {
      // A tool call cut off by the restart joins the history once, before the partial reply (C-03).
      if (saved.pendingTool) {
        const { toolName, summary } = saved.pendingTool;
        record.messages.push({ role: "tool", text: "", toolName, summary, status: "interrupted" });
      }
      if (saved.partial) record.messages.push({ role: "assistant", text: saved.partial });
      record.messages.push({ role: "notice", text: RESTART_NOTICE, kind: "restart" });
      record.state = "failed";
    }
    const last = record.messages.at(-1);
    record.notice = record.state === "failed" && last?.role === "notice" ? last.text : null;
    return record;
  }

  return {
    create(prompt, authorId) {
      if (!isGithubId(authorId)) throw new TypeError("authorId must be a GitHub ID");
      const record = newRecord(randomUUID(), titleOf(prompt), authorId);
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
        // Tool entries reach views with M-15's Web (C-02); until then views show the conversation only.
        messages: record.messages.flatMap(({ role, text }) => (role === "tool" ? [] : [{ role, text }])),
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

    async load() {
      const saved = await store.loadAll();
      const byActivity = (a: StoredSession, b: StoredSession) =>
        Date.parse(a.lastActivity) - Date.parse(b.lastActivity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      for (const session of [...saved].sort(byActivity)) {
        const record = recover(session);
        record.order = ++activity;
        records.set(record.id, record);
      }
    },

    async stop() {
      for (const record of records.values()) {
        clearCheckpoint(record);
        if (record.state === "running") void persist(record);
      }
      stopped = true;
      await Promise.all([...records.values()].map((record) => record.saving));
    },
  };
}
