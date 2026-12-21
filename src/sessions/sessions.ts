// C-03 Sessions: session records, runs, the queue and the slots, saved through the C-05 store
// interface and recovered from it after a restart. Knows nothing of HTTP, files or SDK types;
// reaches Copilot only through the C-04 interface.
import { createHash, randomUUID } from "node:crypto";
import { AgentError, errorTypeName } from "../agent/agent.ts";
import type { Agent, AgentTool, Conversation, OpenOptions } from "../agent/agent.ts";
import type { Identity } from "../identity/identity.ts";
import { SESSION_FORMAT_VERSION, cutToolText, isGithubId, sessionStateOf } from "../store/store.ts";
import type { BlockedReason, PendingTool, RunFence, RunState, SessionStore, StoredMessage, StoredRun, StoredSession, ToolStatus } from "../store/store.ts";
import type { ToolContext, ToolReport, Tools } from "../tools/tools.ts";
import type { Workspaces } from "../workspaces/workspaces.ts";

export type { BlockedReason, RunState } from "../store/store.ts";

/** The legacy turn state: `running` while a run is queued or running, `failed` after a failed run. */
export type SessionState = "idle" | "running" | "failed";

/**
 * What a run shows (C-02): its state, with a queued run whose session is free but which waits for
 * a slot shown as `waiting-capacity`, and a finished one as `done` or `failed` by its outcome.
 */
export type RunStatus = "queued" | "waiting-capacity" | "running" | "waiting" | "stopped" | "blocked" | "done" | "failed";

export const RUN_LABELS: Readonly<Record<RunStatus, string>> = {
  queued: "Queued",
  "waiting-capacity": "Waiting for capacity",
  running: "Running",
  waiting: "Waiting for your answer",
  stopped: "Stopped",
  blocked: "Blocked",
  done: "Done",
  failed: "Failed",
};

export interface Message {
  role: "user" | "assistant" | "notice" | "tool" | "question" | "answer";
  text: string;
  /** Tool entries only: the tool's name, a short summary of its arguments and how it ended. */
  toolName?: string;
  summary?: string;
  status?: ToolStatus;
  /** A run's prompt, question or answer: the run it belongs to. */
  runId?: string;
}

export interface SessionSummary {
  id: string;
  title: string;
  state: SessionState;
  /** The run that holds the session, else the next queued one, else the last one (C-02). */
  status: RunStatus;
  lastActivity: Date;
}

/** A run as pages show it: its state, its prompt's first line (for the Queued list) and the controls it allows (C-02). */
export interface RunView {
  id: string;
  seq: number;
  state: RunState;
  status: RunStatus;
  firstLine: string;
  /** False for a run withdrawn before it ever started: its prompt never joined the history. */
  started: boolean;
  /** Queued, running, waiting or blocked: Stop applies (for its author only). */
  canStop: boolean;
  /** Stopped or blocked while nothing else holds the session and nothing is queued: Resume applies (for its author only). */
  canResume: boolean;
  /** Its last question is still open: waiting for an answer, or asked by the execution still running (C-03). */
  asking: boolean;
  /** A blocked run's card (C-02); null otherwise. */
  blocked: BlockedCard | null;
}

/** Why a run is blocked, as its notice, and its last confirmed step: its last tool entry that finished, if any (C-03). */
export interface BlockedCard {
  reason: BlockedReason;
  notice: string;
  lastStep: { toolName: string; summary: string; status: ToolStatus } | null;
}

export interface SessionView extends SessionSummary {
  messages: Message[];
  /** The reply so far while a run executes (or was saved running); null otherwise. */
  partial: string | null;
  /** The fixed notice of the last run if it failed; null otherwise. */
  notice: string | null;
  /** Repository sessions only (null: chat-only): `owner/name` and its branch, fixed at creation. */
  repository: string | null;
  branch: string | null;
  /** The tool call in progress while running; null otherwise. */
  runningTool: PendingTool | null;
  /** The session's runs in submission order. */
  runs: RunView[];
  /** The sequence of the last committed update (C-03). */
  eventSeq: number;
}

/** An accepted prompt: its session and run, as now; `repeat` when the request ID had already made it (A-30). */
export interface AcceptedRun {
  sessionId: string;
  runId: string;
  state: RunState;
  repeat: boolean;
}

/**
 * `request-reused`: the author's request ID already made a run with other content.
 * `unavailable`: the run could not be saved (the database is down), so nothing was accepted (Flow 5).
 */
export type CreateResult = AcceptedRun | "invalid-repository" | "request-reused" | "unavailable";
export type SendResult = AcceptedRun | "not-found" | "request-reused" | "unavailable";

/**
 * Stop and Resume (C-03): `not-found` (no such run in that session), `not-author` (only the run's
 * author may), `busy` (Resume while another run holds the session or one is queued, or of a run
 * that is not stopped or blocked), `ended` (the run already finished) and `unavailable` (the change
 * could not be saved, so nothing was cancelled or started; Flow 5).
 */
export type ControlResult = "ok" | "not-found" | "not-author" | "busy" | "ended" | "unavailable";

/**
 * An answer (C-03): as a control, plus `stopped` (the run was stopped; a late answer cannot
 * restart it) and `answered` (no open question: already answered, or the run is not waiting).
 */
export type AnswerResult = Exclude<ControlResult, "busy"> | "stopped" | "answered";

/** The most an answer may be, in characters (C-02). */
export const ANSWER_LIMIT = 20_000;

/** What the execution after an answer sends (C-03). */
export function answerMessage(answer: string): string {
  return `The author answered your question: ${answer}`;
}

/** Ends a run its author stopped (C-03). */
export const STOPPED_NOTICE = "Stopped by the author.";
/** What a resumed execution sends instead of the prompt, once the run had started (C-03). */
export const RESUME_MESSAGE = "You were stopped and the author resumed this task. Check the working copy and continue.";

/**
 * Changes published to subscribers. Only fixed notices, never raw errors, appear here. A committed
 * update carries `seq`, the session's event sequence it raised (C-03), and is kept for `replay`;
 * reply text, tool starts, run states and summaries are live only.
 */
export type SessionEvent =
  /** A run's execution started (committed); `resumed`: its prompt is already in the history. A recovery's start has no `seq`. */
  | { type: "turn-started"; id: string; seq?: number; runId: string; prompt: string; resumed?: true }
  | { type: "reply-delta"; id: string; text: string }
  | { type: "turn-finished"; id: string; seq: number; reply: string }
  /** `interrupted` is the call it cut off and `partial` the reply text kept, in that order before the notice, if any. */
  | { type: "turn-failed"; id: string; seq: number; interrupted: PendingTool | null; partial: string | null; notice: string }
  /** The author stopped the running run: as turn-failed, with STOPPED_NOTICE. */
  | { type: "turn-stopped"; id: string; seq: number; interrupted: PendingTool | null; partial: string | null; notice: string }
  /** The execution ended after asking: the run waits for its answer; as turn-failed without a notice. */
  | { type: "turn-waiting"; id: string; seq: number; interrupted: PendingTool | null; partial: string | null }
  /** A running run was saved for recovery after a restart: its cut-off call and reply kept, and `notice` if that blocked it (C-03). */
  | { type: "turn-recovered"; id: string; seq: number; interrupted: PendingTool | null; partial: string | null; notice: string | null }
  /** `ask_author` recorded the run's question as its own entry. */
  | { type: "question"; id: string; seq: number; runId: string; text: string }
  /** The author's answer joined the history; the run is queued to continue. */
  | { type: "answer"; id: string; seq: number; runId: string; text: string }
  /** A notice added to the history during a run (the resume notice), or a Stop's of a run not running. */
  | { type: "notice"; id: string; seq: number; text: string }
  /** A tool call began; the session's runningTool. */
  | { type: "tool-started"; id: string; toolName: string; summary: string }
  /** A tool call ended; its entry (output cut to 4 KB) joined the history. */
  | { type: "tool-finished"; id: string; seq: number; toolName: string; summary: string; status: ToolStatus; text: string }
  /** A run was accepted, started or ended: every run's state, at the session's committed sequence. */
  | { type: "runs-changed"; id: string; seq: number; state: SessionState; status: RunStatus; runs: RunView[] }
  /** The end of a replay: the reply so far and the call in progress, as the session's view has them. */
  | { type: "partial"; id: string; text: string | null; runningTool: PendingTool | null }
  | { type: "session-changed"; session: SessionSummary };

/** How many of a session's latest committed updates `replay` keeps (C-03). */
export const REPLAY_LIMIT = 1000;

/** A committed update's sequence, which Web sends as its event ID (C-02); undefined for live-only events. */
export function eventIdOf(event: SessionEvent): number | undefined {
  return event.type !== "runs-changed" && "seq" in event ? event.seq : undefined;
}

/** "list": session-changed for every session. `{ id }`: every event for that session only. */
export type Scope = "list" | { id: string };

export interface Sessions {
  /**
   * Accepts a prompt by this author (a numeric GitHub ID, C-10) as the first run of a new session,
   * chat-only or bound for life to `repository` ("invalid-repository": nothing made). The run is
   * saved before this resolves; a repeated request ID returns the original run (A-30).
   */
  create(prompt: string, authorId: number, repository: string | undefined, requestId: string): Promise<CreateResult>;
  /** Accepts a prompt as a queued run of the session; `senderId` is the run's author (A-21, A-25). */
  send(id: string, prompt: string, senderId: number, requestId: string): Promise<SendResult>;
  /**
   * The author `by` stops a queued (withdraws it), running, waiting or blocked run: the run is saved
   * stopped with a new epoch before anything is cancelled; then its execution is cancelled and,
   * once that has ended, the session's next queued run starts (A-32, Flow 7). Stopping a stopped run is `ok`.
   */
  stop(id: string, runId: string, by: number): Promise<ControlResult>;
  /**
   * The author `by` resumes a stopped or blocked run while the session is free: it is saved queued
   * again and its next execution sends RESUME_MESSAGE, or its prompt if it never started (A-32, Flow 7).
   */
  resume(id: string, runId: string, by: number): Promise<ControlResult>;
  /**
   * The author `by` answers a waiting run's question: the answer entry is saved with the run
   * queued again before anything acts; its next execution sends answerMessage (Flow 8). A
   * non-string, blank or over-long `text` is a TypeError.
   */
  answer(id: string, runId: string, by: number, text: string): Promise<AnswerResult>;
  list(): SessionSummary[];
  get(id: string): SessionView | undefined;
  /** Listeners are called synchronously; unsubscribing never affects a run. */
  subscribe(scope: Scope, listener: (event: SessionEvent) => void): () => void;
  /**
   * The session's committed updates after the sequence `after`, once and in order, then its current
   * `runs-changed` and `partial` (C-03); `reload` if `after` is not a sequence this process still
   * keeps (before the last REPLAY_LIMIT updates or the load, past the newest) or the session is
   * unknown. Subscribing in the same tick continues it with nothing missed or repeated.
   */
  replay(id: string, after: number): SessionEvent[] | "reload";
  /**
   * Reads every saved session; call once, before serving. A v0.5 session saved running loads as
   * failed with the restart notice; runs load as saved, and each running run is saved for recovery
   * (or blocked) before this resolves; recoveries, then queued runs of free sessions, start.
   */
  load(): Promise<void>;
  /** Shutdown (not Stop): saves running runs as running and waits for every save; nothing acts afterwards. */
  shutdown(): Promise<void>;
}

export interface SessionsOptions {
  /** Receives one line per failed run or save: session ID, then the kind and error type name, or error code. */
  log?: (line: string) => void;
  /** Least time between saves of a running reply's partial text. Default 5000. */
  checkpointMs?: number;
  /** Wait before starting runs again after a start could not be saved. Default 5000. */
  retryMs?: number;
  /** Prepares repository sessions' working copies (C-12). Without it and `tools`, repository runs end with `clone-failed`. */
  workspaces?: Pick<Workspaces, "prepare">;
  /** Agent tools (C-13): `ask_author` for every run, and the file, command and git tools for repository runs. */
  tools?: Tools;
  /** What Main measured at start (C-01): at most `slots` executions at a time. Without it, no limit. */
  capacity?: Capacity;
}

/** The host's capacity, measured once at start (C-01): cores, available memory and the runs it allows at a time. */
export interface Capacity {
  /** As nproc reports them (os.availableParallelism()). */
  cores: number;
  /** MemAvailable from /proc/meminfo, else os.freemem(), in KiB. */
  memAvailableKiB: number;
  /** max(1, min(⌊cores / 2⌋, ⌊memAvailableKiB / 1.5 GiB⌋)). */
  slots: number;
}

/** Why a run failed (its outcome): an adapter category, credentials or its working copy (C-03). */
export type FailureKind = "network" | "model" | "unavailable" | "signin-needed" | "github-refused" | "copilot-refused" | "clone-failed" | "worktree-missing";

/** Every failure's fixed notice; `github-refused` names the repository (see noticeFor). */
export const NOTICES: Readonly<Record<Exclude<FailureKind, "github-refused">, string>> = {
  "signin-needed": "Your GitHub sign-in is missing or has expired. Sign out, sign in with GitHub again, then send again.",
  "copilot-refused": "Copilot rejected your sign-in. Sign out, sign in with GitHub again, then send again.",
  network: "Copilot could not be reached. Check the network connection, then send again.",
  model: "The Copilot model could not finish this reply. Send again to retry.",
  unavailable: "Copilot could not reply. Send again to retry.",
  "clone-failed": "The repository could not be cloned. Check its name and your access to it, then send again.",
  "worktree-missing": "This session's working copy is missing on the server, so its changes are lost.",
};

/** The fixed notice of a failure kind; `github-refused` names the session's repository (C-03). */
export function noticeFor(kind: FailureKind, repository: string | null): string {
  if (kind === "github-refused") {
    return `GitHub refused access to ${repository ?? "the repository"}. Check that your account can read it, sign in again, then send again.`;
  }
  return NOTICES[kind];
}

/** Failures that end even a run that asked: access must be restored before it can go on (C-03). */
const AUTHORIZATION_KINDS: ReadonlySet<FailureKind> = new Set(["signin-needed", "copilot-refused", "github-refused"]);

/** What a recovery execution sends once its conversation resumes (C-03); the tool clause only if a call was cut off. */
export function recoveryMessage(toolName: string | null): string {
  const tool = toolName === null ? "" : ` Your last tool call (${toolName}) may not have finished.`;
  return `The server restarted while you were working.${tool} Check the working copy and continue.`;
}

/** Comes before the prompt when the author resumes a run blocked by `context-lost`, in a fresh conversation (C-03). */
export const CONTEXT_LOST_MESSAGE = "Earlier context for this task was lost in a restart. Check the working copy before repeating anything.";

/** Each block's fixed notice (C-03). */
export const BLOCKED_NOTICES: Readonly<Record<BlockedReason, string>> = {
  "context-lost": "The conversation could not be resumed after a restart.",
  "no-progress": "The run was recovered 3 times after restarts without progress.",
};

/** The recovery in a row, without a new tool entry or reply, that blocks the run with `no-progress` (C-03). */
export const NO_PROGRESS_LIMIT = 3;

/** Ends a v0.5 turn that was cut off by a restart. */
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
/** C-05's request IDs: 1–128 printable ASCII characters. */
const REQUEST_ID = /^[\x21-\x7e]{1,128}$/;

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

/** Text with whitespace collapsed, cut to 80 characters ending in "…". */
function shorten(text: string): string {
  const chars = [...text.replace(/\s+/g, " ").trim()];
  return chars.length <= TITLE_LENGTH ? chars.join("") : `${chars.slice(0, TITLE_LENGTH - 1).join("")}…`;
}

/** The first prompt with whitespace collapsed, cut to 80 characters ending in "…". */
export function titleOf(prompt: string): string {
  return shorten(prompt);
}

/** A prompt's first non-blank line, shortened like a title (the Queued list, C-02). */
export function firstLineOf(prompt: string): string {
  return shorten(prompt.split("\n").find((line) => line.trim() !== "") ?? "");
}

/** SHA-256 hex of session, repository and prompt: a repeat has the same, a reused ID other content (C-03). */
export function contentHashOf(sessionId: string, repository: string | null, prompt: string): string {
  return createHash("sha256").update(JSON.stringify([sessionId, repository, prompt])).digest("hex");
}

/** The execution acting for a run now: only its callbacks, tools and saves count (A-31). */
interface Execution {
  runId: string;
  /** Aborted by Stop: its clone, command and tool calls end (C-12, C-13, C-14). */
  abort: AbortController;
  /** The conversation, once open, so Stop can cancel its request (C-04). */
  conversation: Conversation | null;
  /** Settles when the execution has returned, cancelled or not. */
  settled: Promise<void>;
  /** Its tool calls still in progress: Stop's handoff waits for them too (Flow 7). */
  calls: Set<Promise<string>>;
}

interface SessionRecord {
  id: string;
  title: string;
  /** The state of a session without runs (v0.5); with runs, the state follows them. */
  legacyState: SessionState;
  /** Notices keep their kind for the store (C-05); views show only role and text. */
  messages: StoredMessage[];
  partial: string | null;
  notice: string | null;
  lastActivity: Date;
  order: number;
  /** The SDK session to resume; kept when an open fails, so the next run retries it. */
  sdkSessionId: string | null;
  /** The author's GitHub ID, kept through checkpoints and restarts. */
  authorId: number;
  /** Repository sessions only (null: chat-only): bound for life (A-25) and kept through checkpoints and restarts. */
  repository: string | null;
  branch: string | null;
  /** The prepared working copy, once known (C-12). */
  worktree: string | null;
  /** Only while running: the tool call in progress, saved so a restart can record it (C-03). */
  pendingTool: PendingTool | null;
  /** The session's runs as saved (C-05), in submission order. */
  runs: StoredRun[];
  /** The sequence of the last committed update (C-03), kept through saves and restarts. */
  eventSeq: number;
  /** The sequence this process started from: 0 for a session made here, else the loaded one. */
  replayBase: number;
  /** The committed updates after `max(replayBase, eventSeq - REPLAY_LIMIT)`, in order (memory only). */
  replayable: CommittedEvent[];
  /** The execution in this process, if one runs. */
  execution: Execution | null;
  /** The run whose start is being saved, if any; it holds the session and a slot meanwhile. */
  starting: string | null;
  /**
   * A Stop being saved: the run's execution, if any, acts on nothing (its callbacks and tools are
   * dropped, its end waits) until the Stop is saved, or refused and the execution goes on (Flow 5).
   */
  stopping: { runId: string; done: Promise<void> } | null;
  /** A stopped execution still ending: it holds the session and its slot until then (C-03). */
  draining: boolean;
  /** A running run loaded from the store, waiting for its recovery execution (Flow 9). */
  recovery: Recovery | null;
  /** Saves of this session, one after another. */
  chain: Promise<unknown>;
  /** A best-effort save waiting in the chain; it saves the state current when it runs. */
  pendingSave: Promise<void> | undefined;
  checkpoint: NodeJS.Timeout | undefined;
}

/** The author has no token or profile to run on, or the grant expired; nothing reached the adapter (A-21). */
class SigninNeeded extends Error {}

/** GitHub refused the author's token for a clone (401); nothing reached the adapter (C-03, C-12). */
class GithubRefused extends Error {}

/** A repository run's working copy could not be prepared (C-12). */
class WorkingCopyFailure extends Error {
  readonly kind: "clone-failed" | "worktree-missing";
  constructor(kind: "clone-failed" | "worktree-missing") {
    super(kind);
    this.kind = kind;
  }
}

/** A continuing execution's saved conversation could not be resumed; nothing was sent (C-03). */
class ContextLost extends Error {}

/**
 * How an execution opens its conversation (C-03): `start` (a run's first execution) resumes the
 * session's conversation or starts a new one with RESUME_NOTICE; `continue` (a recovery, Resume or
 * answer) must resume it, else the run blocks with `context-lost`; `fresh` starts a new one.
 */
type OpenMode = "start" | "continue" | "fresh";

/** A running run loaded from the store: saved for recovery (its epoch raised) once `message` is known. */
interface Recovery {
  runId: string;
  /** What the recovery execution sends, and how it opens; unset until the recovery is saved. */
  message?: string;
  mode?: OpenMode;
}

/** A committed update: kept for `replay` and sent with its sequence as its ID. */
type CommittedEvent = Exclude<SessionEvent, { type: "reply-delta" | "tool-started" | "runs-changed" | "partial" | "session-changed" }> & { seq: number };

/** The call in progress, shown only while a reply is (C-02). */
const runningToolOf = (record: SessionRecord): PendingTool | null => (record.partial !== null && record.pendingTool !== null ? { ...record.pendingTool } : null);

/** A copy of the record whose runs and messages can change without touching it. */
function draftOf(record: SessionRecord): SessionRecord {
  return { ...record, messages: [...record.messages], runs: record.runs.map((run) => ({ ...run })) };
}

const holds = (run: StoredRun) => run.state === "running" || run.state === "waiting" || run.state === "blocked";

/**
 * Sessions over the adapter, the store and Identity. Every execution runs on its run author's
 * token from `identity.tokenFor`, asked again each time, so a new sign-in applies from the next
 * execution; no token or an expired grant ends the run with `signin-needed`, never reaching the
 * adapter. `profileFor` gives a repository run's commit login; without it repository runs need sign-in.
 */
export function createSessions(
  agent: Agent,
  store: SessionStore,
  identity: Pick<Identity, "tokenFor"> & Partial<Pick<Identity, "profileFor">>,
  options: SessionsOptions = {},
): Sessions {
  const log = options.log ?? ((line: string) => console.error(line));
  const checkpointMs = options.checkpointMs ?? 5000;
  const retryMs = options.retryMs ?? 5000;
  const slots = options.capacity?.slots ?? Number.POSITIVE_INFINITY;
  const { workspaces, tools } = options;
  const records = new Map<string, SessionRecord>();
  /** `<authorId>:<requestId>` → the run it made (A-30), across sessions. */
  const requests = new Map<string, { record: SessionRecord; runId: string }>();
  /** Admissions in progress by request key, so a concurrent repeat waits for the first. */
  const admitting = new Map<string, Promise<unknown>>();
  /** Sessions whose oldest queued run may start, in the order they became ready (C-03). */
  const ready: SessionRecord[] = [];
  const subscribers = new Set<{ scope: Scope; listener: (event: SessionEvent) => void }>();
  let active = 0;
  let activity = 0;
  let stopped = false;
  /** Set after a start could not be saved: nothing starts until it fires or a save succeeds. */
  let retryTimer: NodeJS.Timeout | undefined;

  function newRecord(id: string, title: string, authorId: number): SessionRecord {
    return {
      id,
      title,
      legacyState: "idle",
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
      pendingTool: null,
      runs: [],
      eventSeq: 0,
      replayBase: 0,
      replayable: [],
      execution: null,
      starting: null,
      stopping: null,
      draining: false,
      recovery: null,
      chain: Promise.resolve(),
      pendingSave: undefined,
      checkpoint: undefined,
    };
  }

  function stored(record: SessionRecord): StoredSession {
    // With runs, the legacy state is written from them (C-08).
    const state = record.runs.length > 0 ? sessionStateOf(record.runs) : record.legacyState;
    return {
      version: SESSION_FORMAT_VERSION,
      id: record.id,
      title: record.title,
      state,
      messages: record.messages.map((m) => ({ ...m })),
      partial: state === "running" ? (record.partial ?? "") : null,
      lastActivity: record.lastActivity.toISOString(),
      sdkSessionId: record.sdkSessionId,
      authorId: record.authorId,
      ...(record.repository !== null && record.branch !== null ? { repository: record.repository, branch: record.branch } : {}),
      ...(record.worktree !== null ? { worktree: record.worktree } : {}),
      ...(state === "running" && record.pendingTool !== null ? { pendingTool: { ...record.pendingTool } } : {}),
      runs: record.runs.map((run) => ({ ...run })),
      eventSeq: record.eventSeq,
    };
  }

  /** The running run's fence: a save made while it runs writes nothing once a newer epoch is saved (A-31). */
  function fenceOf(session: StoredSession): RunFence | undefined {
    const run = session.runs.find((r) => r.state === "running");
    return run ? { runId: run.id, epoch: run.epoch } : undefined;
  }

  /** Runs `job` after the session's earlier saves. */
  function enqueue<T>(record: SessionRecord, job: () => Promise<T>): Promise<T> {
    const result = record.chain.then(job);
    record.chain = result.catch(() => {});
    return result;
  }

  /** One save, fenced by the running run's epoch unless `fence` is given; failures and fenced saves are logged by code only. Never rejects. */
  async function write(session: StoredSession, fence = fenceOf(session)): Promise<"saved" | "fenced" | "failed"> {
    try {
      const result = await store.save(session, fence);
      if (result === "fenced") log(`session ${session.id} save fenced`);
      return result;
    } catch (error) {
      log(`session ${session.id} save failed: ${saveErrorName(error)}`);
      return "failed";
    }
  }

  /** Best effort: saves the session as it is when the save runs; a failure is caught up by the next save (Flow 5). */
  function persist(record: SessionRecord): Promise<void> {
    record.pendingSave ??= enqueue(record, async () => {
      record.pendingSave = undefined;
      await write(stored(record));
    });
    return record.pendingSave;
  }

  /**
   * Saves the session with `change` applied, and applies it in memory only once saved, so nothing
   * acts on an unsaved run or epoch (A-30, A-31). `change` must give the same result both times;
   * it may return the fence the save must pass instead of the running run's. `result` learns whether
   * the save was fenced; `applied` runs right after the change is applied, so the committed update
   * it publishes takes its place in the sequence before any later one (A-35).
   */
  function commit(
    record: SessionRecord,
    change: (draft: SessionRecord) => RunFence | void,
    { result, applied }: { result?: { outcome?: "saved" | "fenced" | "failed" }; applied?: () => void } = {},
  ): Promise<boolean> {
    return enqueue(record, async () => {
      const draft = draftOf(record);
      const fence = change(draft);
      const outcome = await write(stored(draft), fence ?? undefined);
      if (result) result.outcome = outcome;
      if (outcome !== "saved") return false;
      change(record);
      applied?.();
      return true;
    });
  }

  function clearCheckpoint(record: SessionRecord): void {
    clearTimeout(record.checkpoint);
    record.checkpoint = undefined;
  }

  /** Saves the partial reply once `checkpointMs` after the first unsaved delta. */
  function scheduleCheckpoint(record: SessionRecord, current: () => boolean): void {
    if (record.checkpoint) return;
    record.checkpoint = setTimeout(() => {
      record.checkpoint = undefined;
      if (current()) void persist(record);
    }, checkpointMs);
    record.checkpoint.unref();
  }

  const oldestQueued = (record: SessionRecord) => record.runs.find((run) => run.state === "queued");
  /** A run holds the session (A-04), a start is being saved or a stopped execution is still ending. */
  const held = (record: SessionRecord) => record.starting !== null || record.draining || record.runs.some(holds);
  /** Resume applies: nothing but the run itself holds the session or is queued, and no Stop is being saved (C-03). */
  const freeFor = (record: SessionRecord, runId: string) =>
    !stopped && record.starting === null && !record.draining && record.stopping === null && record.runs.every((run) => run.id === runId || (run.state !== "queued" && !holds(run)));

  function statusOf(record: SessionRecord, run: StoredRun): RunStatus {
    if (run.state === "queued") return ready.includes(record) && oldestQueued(record) === run ? "waiting-capacity" : "queued";
    if (run.state === "finished") return run.outcome === "done" ? "done" : "failed";
    return run.state;
  }

  function stateOf(record: SessionRecord): SessionState {
    if (record.runs.length === 0) return record.legacyState;
    if (record.starting !== null || record.runs.some((run) => run.state === "queued" || run.state === "running")) return "running";
    return sessionStateOf(record.runs);
  }

  function sessionStatus(record: SessionRecord): RunStatus {
    const run = record.runs.find(holds) ?? oldestQueued(record) ?? record.runs.at(-1);
    if (run) return statusOf(record, run);
    return record.legacyState === "failed" ? "failed" : record.legacyState === "running" ? "running" : "done";
  }

  function summary(record: SessionRecord): SessionSummary {
    return { id: record.id, title: record.title, state: stateOf(record), status: sessionStatus(record), lastActivity: new Date(record.lastActivity) };
  }

  function runViews(record: SessionRecord): RunView[] {
    return record.runs.map((run) => ({
      id: run.id,
      seq: run.seq,
      state: run.state,
      status: statusOf(record, run),
      firstLine: firstLineOf(run.prompt),
      started: run.startedAt !== undefined,
      canStop: run.state === "queued" || holds(run),
      canResume: (run.state === "stopped" || run.state === "blocked") && freeFor(record, run.id),
      asking: run.question !== undefined,
      blocked: run.state === "blocked" && run.blockedReason !== undefined ? blockedCard(record, run.id, run.blockedReason) : null,
    }));
  }

  /** The card of a blocked run: its reason, notice and last confirmed step, its last tool entry not cut off (C-02, C-03). */
  function blockedCard(record: SessionRecord, runId: string, reason: BlockedReason): BlockedCard {
    const step = record.messages.findLast((m) => m.runId === runId && m.role === "tool" && m.status !== "interrupted");
    const lastStep = step?.toolName !== undefined && step.status !== undefined ? { toolName: step.toolName, summary: step.summary ?? "", status: step.status } : null;
    return { reason, notice: BLOCKED_NOTICES[reason], lastStep };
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

  /** Publishes a committed update and keeps it for `replay`, dropping those past REPLAY_LIMIT (C-03). */
  function committed(record: SessionRecord, event: CommittedEvent): void {
    const kept = record.replayable;
    kept.push(event);
    const stale = kept.findIndex((e) => e.seq > record.eventSeq - REPLAY_LIMIT);
    if (stale > 0) kept.splice(0, stale);
    emit(record.id, event);
  }

  /** Publishes every run's state, then the session's summary. */
  function emitRuns(record: SessionRecord): void {
    emit(record.id, { type: "runs-changed", id: record.id, seq: record.eventSeq, state: stateOf(record), status: sessionStatus(record), runs: runViews(record) });
    emit(record.id, { type: "session-changed", session: summary(record) });
  }

  /** Marks newest activity (moving the session to the top) and publishes it. */
  function touch(record: SessionRecord, at = new Date()): void {
    record.lastActivity = at;
    record.order = ++activity;
    emitRuns(record);
  }

  // Scheduling --------------------------------------------------------------

  /** A free session with a queued run, or a recovery not yet executing, joins the ready order once (C-03). */
  function markReady(record: SessionRecord): void {
    if (stopped || ready.includes(record)) return;
    const waiting = record.recovery !== null ? record.starting === null && record.execution === null : !held(record) && oldestQueued(record) !== undefined;
    if (waiting) ready.push(record);
  }

  /** Starts ready sessions' oldest queued runs while slots are free, in ready order (A-04, A-34). */
  function pump(): void {
    if (stopped || retryTimer) return;
    while (active < slots && ready.length > 0) {
      const record = ready.shift();
      if (record) void dispatch(record);
    }
  }

  /** After a start could not be saved, nothing starts for a while (Flow 5). */
  function pauseStarts(): void {
    if (retryTimer || stopped) return;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      pump();
    }, retryMs);
    retryTimer.unref();
  }

  function resumeStarts(): void {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  }

  /**
   * Starts the session's oldest queued run: raises its epoch, marks it running and adds its
   * prompt to the history (not again for a resumed run), saved before anything acts (A-31). If
   * that cannot be saved the run stays queued at the front of the ready order and starts are paused.
   */
  async function dispatch(record: SessionRecord): Promise<void> {
    if (record.recovery !== null) return dispatchRecovery(record, record.recovery);
    const run = oldestQueued(record);
    if (!run || held(record)) return;
    const runId = run.id;
    const epoch = run.epoch + 1;
    const resumed = run.startedAt !== undefined;
    const startedAt = new Date();
    active++;
    record.starting = runId;
    let starts = false;
    const saved = await commit(
      record,
      (r) => {
        const target = r.runs.find((x) => x.id === runId);
        // Withdrawn while its start was waiting to be saved: it never starts (C-03).
        starts = target?.state === "queued";
        if (!target || !starts) return;
        // Saved only over the epoch it raises: a newer start or Stop saved elsewhere fences it (A-31).
        const fence = { runId, epoch: target.epoch };
        target.state = "running";
        target.epoch = epoch;
        if (!resumed) {
          target.startedAt = startedAt.toISOString();
          r.messages.push({ role: "user", text: target.prompt, runId });
        }
        r.partial = "";
        r.pendingTool = null;
        r.notice = null;
        r.eventSeq++;
        r.lastActivity = startedAt;
        return fence;
      },
      {
        applied: () => {
          if (starts) committed(record, { type: "turn-started", id: record.id, seq: record.eventSeq, runId, prompt: run.prompt, ...(resumed ? { resumed: true as const } : {}) });
        },
      },
    );
    record.starting = null;
    if (!saved || stopped) {
      active--;
      if (!stopped) {
        ready.unshift(record);
        pauseStarts();
        emitRuns(record);
      }
      return;
    }
    if (run.state !== "running" || run.epoch !== epoch) {
      active--;
      markReady(record);
      pump();
      emitRuns(record);
      return;
    }
    // A run continuing after its answer sends the answer, saved as its last entry, even across a restart.
    const last = record.messages.findLast((m) => m.runId === runId);
    // A Resume of a run blocked by `context-lost` (Stops since aside) starts over in a fresh conversation (C-03).
    const lastStep = record.messages.findLast((m) => m.runId === runId && !(m.role === "notice" && m.kind === "stopped"));
    const fresh = resumed && lastStep?.role === "notice" && lastStep.kind === "context-lost";
    if (!resumed) begin(record, run, startedAt, run.prompt, "start");
    else if (fresh) begin(record, run, startedAt, `${CONTEXT_LOST_MESSAGE}\n\n${run.prompt}`, "fresh");
    else begin(record, run, startedAt, last?.role === "answer" ? answerMessage(last.text) : RESUME_MESSAGE, "continue");
  }

  /** Creates the run's execution, already saved running in a slot, and starts it sending `message`. */
  function begin(record: SessionRecord, run: StoredRun, startedAt: Date, message: string, mode: OpenMode): void {
    const execution: Execution = { runId: run.id, abort: new AbortController(), conversation: null, settled: Promise.resolve(), calls: new Set() };
    record.execution = execution;
    touch(record, startedAt);
    execution.settled = execute(record, run, execution, message, mode);
  }

  /**
   * Saves a loaded running run for recovery before anything acts (A-31): its cut-off call recorded
   * `interrupted` and its partial reply kept in the history, its epoch raised and the recovery
   * counted, or the run blocked with `no-progress` on the third in a row (C-03); a run whose
   * question was saved waits for its answer instead. Unsaved, the recovery stays pending; fenced,
   * a newer process has the run and this one leaves it.
   */
  async function prepareRecovery(record: SessionRecord, recovery: Recovery): Promise<void> {
    const { runId } = recovery;
    const run = record.runs.find((r) => r.id === runId);
    if (run?.state !== "running") {
      record.recovery = null;
      return;
    }
    // The restart message only into a conversation the run has reached: it reached it if something of
    // its current start came back (a reply, a tool call, a question or answer; notices are the server's
    // own) or is in flight. Otherwise its start is repeated: its prompt, or after a `context-lost` block
    // the fresh conversation with C-03's warning (C-03). A saved conversation ID alone is no evidence,
    // as it is saved before anything is sent.
    const own = record.messages.filter((m) => m.runId === runId);
    const since = own.slice(own.findLastIndex((m) => m.role === "notice" && m.kind === "context-lost") + 1);
    const lost = since.length < own.length;
    const last = own.at(-1);
    const sent = record.pendingTool !== null || Boolean(record.partial) || since.some((m) => m.role !== "user" && m.role !== "notice");
    const continuing = sent && record.sdkSessionId !== null;
    recovery.message = !continuing
      ? lost
        ? `${CONTEXT_LOST_MESSAGE}\n\n${run.prompt}`
        : run.prompt
      : last?.role === "answer" && !record.partial && record.pendingTool === null
        ? answerMessage(last.text)
        : recoveryMessage(record.pendingTool?.toolName ?? null);
    recovery.mode = continuing ? "continue" : lost ? "fresh" : "start";
    const result: { outcome?: "saved" | "fenced" | "failed" } = {};
    let recovered: Omit<Extract<CommittedEvent, { type: "turn-recovered" }>, "seq"> | null = null;
    await commit(
      record,
      (r) => {
        const target = r.runs.find((x) => x.id === runId);
        recovered = null;
        if (target?.state !== "running") return;
        const fence = { runId, epoch: target.epoch };
        recovered = { type: "turn-recovered", id: r.id, interrupted: r.pendingTool, partial: r.partial || null, notice: null };
        // A tool call cut off by the restart joins the history once, before the partial reply (C-03).
        if (r.pendingTool !== null) r.messages.push({ role: "tool", text: "", ...r.pendingTool, status: "interrupted", runId });
        if (r.partial) r.messages.push({ role: "assistant", text: r.partial, runId });
        r.partial = "";
        r.pendingTool = null;
        target.epoch += 1;
        // Its question was saved, so its execution's end makes it wait for the answer (C-03, A-33).
        if (target.question !== undefined) {
          target.state = "waiting";
          r.partial = null;
        } else if (++target.recoveries >= NO_PROGRESS_LIMIT) {
          block(r, target, "no-progress");
          recovered.notice = BLOCKED_NOTICES["no-progress"];
        }
        r.eventSeq++;
        return fence;
      },
      {
        result,
        applied: () => {
          if (recovered) committed(record, { ...recovered, seq: record.eventSeq });
        },
      },
    );
    if (result.outcome === "failed") {
      delete recovery.message;
      delete recovery.mode;
      return;
    }
    if (result.outcome === "fenced" || run.state !== "running") record.recovery = null;
  }

  /**
   * Starts a recovery execution in a slot (Flow 9.3): the recovery is saved first if loading could
   * not save it, then the run continues under its author, its prompt already in the history.
   */
  async function dispatchRecovery(record: SessionRecord, recovery: Recovery): Promise<void> {
    if (record.starting !== null || record.execution !== null) return;
    active++;
    if (recovery.message === undefined) {
      record.starting = recovery.runId;
      await prepareRecovery(record, recovery);
      record.starting = null;
    }
    const run = record.runs.find((r) => r.id === recovery.runId);
    const { message, mode } = recovery;
    if (stopped || record.recovery !== recovery || run?.state !== "running" || message === undefined || mode === undefined) {
      active--;
      if (stopped) return;
      if (record.recovery === recovery) {
        // Its save failed: it goes first once starts resume (Flow 5).
        ready.unshift(record);
        pauseStarts();
      } else {
        markReady(record);
        pump();
      }
      emitRuns(record);
      return;
    }
    record.recovery = null;
    emit(record.id, { type: "turn-started", id: record.id, runId: run.id, prompt: run.prompt, resumed: true });
    begin(record, run, new Date(), message, mode);
  }

  /** Blocks the run with `reason`: its notice joins the history and any open question is cancelled (C-03). */
  function block(record: SessionRecord, run: StoredRun, reason: BlockedReason): void {
    const notice = BLOCKED_NOTICES[reason];
    run.state = "blocked";
    run.blockedReason = reason;
    delete run.question;
    record.messages.push({ role: "notice", text: notice, kind: reason, runId: run.id });
    record.notice = notice;
    record.partial = null;
    record.pendingTool = null;
  }

  /** Ends the execution: the run finished as `outcome`, its slot released and the next run started. */
  function finish(record: SessionRecord, run: StoredRun, outcome: string, event: (seq: number) => CommittedEvent): void {
    run.state = "finished";
    run.outcome = outcome;
    run.endedAt = new Date().toISOString();
    delete run.question;
    release(record, event);
  }

  /** Ends the execution after its question: the run waits, holding the session but no slot (A-33). */
  function wait(record: SessionRecord, run: StoredRun, interrupted: PendingTool | null, partial: string | null): void {
    run.state = "waiting";
    release(record, (seq) => ({ type: "turn-waiting", id: record.id, seq, interrupted, partial }));
  }

  /** The execution is over: its slot is released, its committed `event` published and the next ready run started. */
  function release(record: SessionRecord, event: (seq: number) => CommittedEvent): void {
    record.execution = null;
    record.partial = null;
    record.pendingTool = null;
    record.eventSeq++;
    clearCheckpoint(record);
    active--;
    committed(record, event(record.eventSeq));
    void persist(record);
    // Its next run is queued, or waits for capacity, only once the free slots are taken.
    markReady(record);
    pump();
    touch(record);
  }

  // Executions ---------------------------------------------------------------

  /**
   * Runs `act` while the execution is current; while a Stop of its run is being saved, once that
   * is known: dropped if the Stop was saved (A-31), done in order if it was refused (Flow 5).
   */
  function whenKnown(record: SessionRecord, runId: string, current: () => boolean, act: () => void): void {
    const stopping = record.stopping;
    if (stopping?.runId === runId) void stopping.done.then(() => whenKnown(record, runId, current, act));
    else if (current()) act();
  }

  /** A new tool entry or reply is progress: the run's count of fruitless recoveries starts over (C-03). */
  function resetRecoveries(record: SessionRecord, runId: string): void {
    const run = record.runs.find((r) => r.id === runId);
    if (run) run.recoveries = 0;
  }

  /** A call's start becomes the pending tool (saved); its finish becomes a tool entry before the reply (C-03). */
  function reportTool(record: SessionRecord, runId: string, event: ToolReport): void {
    const { name: toolName, summary } = event;
    if (event.phase === "started") {
      record.pendingTool = { toolName, summary };
      emit(record.id, { type: "tool-started", id: record.id, toolName, summary });
      // The pending call reaches the store even if it finishes before a coalesced save runs (A-11).
      const snapshot = stored(record);
      record.pendingSave = undefined;
      void enqueue(record, () => write(snapshot));
    } else {
      const text = cutToolText(event.output);
      record.pendingTool = null;
      record.messages.push({ role: "tool", text, toolName, summary, status: event.status, runId });
      resetRecoveries(record, runId);
      record.eventSeq++;
      committed(record, { type: "tool-finished", id: record.id, seq: record.eventSeq, toolName, summary, status: event.status, text });
    }
    void persist(record);
  }

  /**
   * Records the execution's question (C-03): the run's question and a `question` entry, saved
   * before `ask_author` answers the model, so a wait never rests on an unsaved question (A-33).
   * False once the execution is no longer current or the save failed: nothing was asked.
   */
  async function ask(record: SessionRecord, run: StoredRun, live: () => Promise<boolean>, question: string): Promise<boolean> {
    if (!(await live())) return false;
    if (run.question !== undefined) return true;
    let askable: boolean | undefined;
    const saved = await commit(
      record,
      (r) => {
        const target = r.runs.find((x) => x.id === run.id);
        // A Stop saved meanwhile leaves nothing to ask for; while this execution's call is pending its run cannot run again.
        askable ??= target?.state === "running";
        if (!target || !askable) return;
        target.question = question;
        r.messages.push({ role: "question", text: question, runId: run.id });
        r.eventSeq++;
      },
      {
        applied: () => {
          if (askable) committed(record, { type: "question", id: record.id, seq: record.eventSeq, runId: run.id, text: question });
        },
      },
    );
    if (!saved || !askable) return false;
    touch(record);
    return true;
  }

  /**
   * A run's tools: `ask_author` for every run and, for a repository run, its working copy's tools
   * after preparing the worktree with the run author's token. Their context answers only while
   * this execution is current (A-25, A-31). Without `tools`, a chat-only run gets none.
   */
  async function sessionTools(record: SessionRecord, run: StoredRun, execution: Execution, current: () => boolean, live: () => Promise<boolean>, token: string): Promise<AgentTool[] | undefined> {
    const { repository, branch } = record;
    const authorId = record.authorId;
    const runAuthorId = run.authorId;
    const { signal } = execution.abort;
    const askAuthor = (question: string) => ask(record, run, live, question);
    let context: () => ToolContext | undefined;
    if (repository === null || branch === null) {
      if (!tools) return undefined;
      context = () => (current() ? { authorId, runAuthorId, signal, ask: askAuthor } : undefined);
    } else {
      const profile = identity.profileFor?.(runAuthorId);
      if (profile === undefined) throw new SigninNeeded();
      if (!workspaces || !tools) throw new WorkingCopyFailure("clone-failed");
      const prepared = await workspaces.prepare({ sessionId: record.id, repository, branch, token }, signal);
      if (prepared === "cancelled" || !(await live())) return undefined;
      if (prepared === "unauthorized") throw new GithubRefused();
      if (prepared === "clone-failed") throw new WorkingCopyFailure("clone-failed");
      if (prepared === "missing") throw new WorkingCopyFailure("worktree-missing");
      if (record.worktree !== prepared.worktree) {
        record.worktree = prepared.worktree;
        await persist(record);
      }
      const { worktree } = prepared;
      const login = profile.login;
      context = () => (current() ? { authorId, runAuthorId, login, worktree, signal, ask: askAuthor } : undefined);
    }
    const report = (event: ToolReport) => whenKnown(record, run.id, current, () => reportTool(record, run.id, event));
    return tools.forSession(record.id, context, report).map((tool) => ({
      ...tool,
      run(args: unknown) {
        // A call made while a Stop of the run is being saved waits to learn whether it was (Flow 5).
        const call = (async () => {
          while (record.stopping?.runId === run.id) await record.stopping.done;
          return tool.run(args);
        })();
        execution.calls.add(call);
        const done = () => execution.calls.delete(call);
        call.then(done, done);
        return call;
      },
    }));
  }

  /**
   * Opens the SDK conversation on the run author's current token, resuming the saved one if any,
   * and saves its ID before the prompt. Never falls back to another login (A-21). A repository
   * run first prepares its working copy and opens with the session's tools; no run has a time
   * limit of its own, only its steps do (C-04).
   */
  async function startConversation(record: SessionRecord, run: StoredRun, execution: Execution, current: () => boolean, live: () => Promise<boolean>, mode: OpenMode): Promise<Conversation | undefined> {
    const token = identity.tokenFor(run.authorId);
    if (token === undefined || token === "expired") throw new SigninNeeded();
    const runTools = await sessionTools(record, run, execution, current, live, token);
    if (!(await live())) return undefined;
    const resumeId = mode === "fresh" ? undefined : (record.sdkSessionId ?? undefined);
    const open: OpenOptions = { user: { githubId: run.authorId, token } };
    if (resumeId !== undefined) open.resumeId = resumeId;
    if (runTools !== undefined) open.tools = runTools;
    const conversation = await agent.openConversation(open);
    if (!(await live())) {
      conversation.cancel();
      return undefined;
    }
    // A continuation never goes on in a conversation that lacks the run's context: nothing is sent (C-03).
    if (mode === "continue" && resumeId !== undefined && !conversation.resumed) {
      conversation.cancel();
      throw new ContextLost();
    }
    execution.conversation = conversation;
    let changed = conversation.id !== record.sdkSessionId;
    record.sdkSessionId = conversation.id;
    if (resumeId !== undefined && !conversation.resumed) {
      record.messages.push({ role: "notice", text: RESUME_NOTICE, kind: "resume", runId: run.id });
      record.eventSeq++;
      committed(record, { type: "notice", id: record.id, seq: record.eventSeq, text: RESUME_NOTICE });
      changed = true;
    }
    if (changed) await persist(record);
    return conversation;
  }

  /**
   * One execution of a running run, sending `message`; anything it reports once its epoch has
   * moved on is dropped (A-31). While a Stop of the run is being saved it acts on nothing: its
   * callbacks and each later step wait to learn whether the Stop was saved.
   */
  async function execute(record: SessionRecord, run: StoredRun, execution: Execution, message: string, mode: OpenMode): Promise<void> {
    const runId = run.id;
    const current = () => !stopped && record.execution === execution && record.stopping?.runId !== runId;
    const live = async () => {
      while (record.stopping?.runId === runId) await record.stopping.done;
      return current();
    };
    try {
      // Nothing is prepared or opened with the author's token while a Stop of the run is being saved.
      if (!(await live())) return;
      const conversation = await startConversation(record, run, execution, current, live, mode);
      if (!conversation || !(await live())) return;
      const final = await conversation.send(message, (text) =>
        whenKnown(record, runId, current, () => {
          record.partial += text;
          run.recoveries = 0;
          emit(record.id, { type: "reply-delta", id: record.id, text });
          scheduleCheckpoint(record, current);
        }),
      );
      if (!(await live())) return;
      if (run.question !== undefined) {
        if (final) record.messages.push({ role: "assistant", text: final, runId });
        wait(record, run, null, final || null);
        return;
      }
      record.messages.push({ role: "assistant", text: final, runId });
      finish(record, run, "done", (seq) => ({ type: "turn-finished", id: record.id, seq, reply: final }));
    } catch (error) {
      if (!(await live())) return;
      // A call still running when the run failed joins the history once, before the partial reply.
      const interrupted = record.pendingTool;
      if (interrupted !== null) record.messages.push({ role: "tool", text: "", ...interrupted, status: "interrupted", runId });
      const partial = record.partial || null;
      if (partial) record.messages.push({ role: "assistant", text: partial, runId });
      // A continuation that lost its conversation blocks for the author, asked or not (C-03).
      if (error instanceof ContextLost) {
        log(`session ${record.id} run blocked: context-lost`);
        block(record, run, "context-lost");
        release(record, (seq) => ({ type: "turn-failed", id: record.id, seq, interrupted, partial, notice: BLOCKED_NOTICES["context-lost"] }));
        return;
      }
      const { kind, typeName } = failureOf(error);
      log(`session ${record.id} turn failed: ${kind} (${typeName})`);
      // Once asked, only an authorization failure ends the run; any other end waits for the answer (C-03).
      if (run.question !== undefined && !AUTHORIZATION_KINDS.has(kind)) {
        wait(record, run, interrupted, partial);
        return;
      }
      const notice = noticeFor(kind, record.repository);
      record.messages.push({ role: "notice", text: notice, kind, runId });
      record.notice = notice;
      finish(record, run, kind, (seq) => ({ type: "turn-failed", id: record.id, seq, interrupted, partial, notice }));
    }
  }

  /** The failure's kind and, for the log, a type name (never a message). */
  function failureOf(error: unknown): { kind: FailureKind; typeName: string } {
    if (error instanceof SigninNeeded) return { kind: "signin-needed", typeName: "SigninNeeded" };
    if (error instanceof GithubRefused) return { kind: "github-refused", typeName: "GithubRefused" };
    if (error instanceof WorkingCopyFailure) return { kind: error.kind, typeName: "Workspaces" };
    if (error instanceof AgentError) return { kind: error.category === "not-signed-in" ? "copilot-refused" : error.category, typeName: error.causeType };
    return { kind: "unavailable", typeName: errorTypeName(error) };
  }

  // Admission ----------------------------------------------------------------

  const requestKey = (authorId: number, requestId: string) => `${authorId}:${requestId}`;

  function checkRequest(authorId: number, requestId: string): void {
    if (!isGithubId(authorId)) throw new TypeError("a run's author must be a GitHub ID");
    if (typeof requestId !== "string" || !REQUEST_ID.test(requestId)) throw new TypeError("a request ID is 1-128 printable ASCII characters");
  }

  /** Runs one admission per request key at a time, so a concurrent repeat sees the first's run (A-30). */
  async function admit<T>(key: string, attempt: () => Promise<T>): Promise<T> {
    for (let busy = admitting.get(key); busy; busy = admitting.get(key)) await busy.catch(() => {});
    const result = attempt();
    admitting.set(key, result);
    try {
      return await result;
    } finally {
      if (admitting.get(key) === result) admitting.delete(key);
    }
  }

  /**
   * The original run for a repeat with the same content and kind of target, else `request-reused`:
   * a create's ID used for a send, or a send's for a create, is another request. A run made its
   * session when it is the first and no v0.5 history precedes it (a v0.5 session's first send does
   * not; v0.6 entries all name their run, and a first run withdrawn before it started has none).
   */
  function repeat(key: string, sessionId: string, repository: string | null, prompt: string, creating: boolean): AcceptedRun | "request-reused" | undefined {
    const found = requests.get(key);
    if (!found) return undefined;
    const run = found.record.runs.find((r) => r.id === found.runId);
    const first = found.record.messages[0];
    const madeSession = run?.seq === 1 && (first === undefined || first.runId !== undefined);
    if (!run || madeSession !== creating || contentHashOf(sessionId, repository, prompt) !== run.contentHash) return "request-reused";
    return { sessionId: found.record.id, runId: run.id, state: run.state, repeat: true };
  }

  /** Saves a new queued run before answering; nothing is kept in memory unless that save succeeds (Flow 5). */
  async function accept(record: SessionRecord, isNew: boolean, prompt: string, authorId: number, requestId: string): Promise<AcceptedRun | "unavailable"> {
    const runId = randomUUID();
    const now = new Date();
    const add = (r: SessionRecord) => {
      r.runs.push({
        id: runId,
        seq: (r.runs.at(-1)?.seq ?? 0) + 1,
        authorId,
        ...(r.repository !== null ? { repository: r.repository } : {}),
        requestId,
        contentHash: contentHashOf(r.id, r.repository, prompt),
        prompt,
        state: "queued",
        epoch: 0,
        recoveries: 0,
        createdAt: now.toISOString(),
      });
      r.eventSeq++;
      r.lastActivity = now;
    };
    if (!(await commit(record, add))) return "unavailable";
    if (isNew) records.set(record.id, record);
    requests.set(requestKey(authorId, requestId), { record, runId });
    resumeStarts();
    markReady(record);
    pump();
    touch(record, now);
    return { sessionId: record.id, runId, state: "queued", repeat: false };
  }

  async function create(prompt: string, authorId: number, repository: string | undefined, requestId: string): Promise<CreateResult> {
    checkRequest(authorId, requestId);
    if (repository !== undefined && !isRepository(repository)) return "invalid-repository";
    const key = requestKey(authorId, requestId);
    return admit(key, async () => {
      const found = requests.get(key);
      const again = found && repeat(key, found.record.id, repository ?? null, prompt, true);
      if (again) return again;
      const record = newRecord(randomUUID(), titleOf(prompt), authorId);
      if (repository !== undefined) {
        record.repository = repository;
        record.branch = branchFor(record.id);
      }
      return accept(record, true, prompt, authorId, requestId);
    });
  }

  async function send(id: string, prompt: string, senderId: number, requestId: string): Promise<SendResult> {
    checkRequest(senderId, requestId);
    const record = records.get(id);
    if (!record) return "not-found";
    const key = requestKey(senderId, requestId);
    return admit(key, async () => repeat(key, record.id, record.repository, prompt, false) ?? accept(record, false, prompt, senderId, requestId));
  }

  // Controls -----------------------------------------------------------------

  /** The session's run for a control by `by`, or why there is none to act on (C-03). */
  async function controlled(id: string, runId: string, by: number): Promise<{ record: SessionRecord; run: StoredRun } | "not-found" | "not-author" | "ended" | "unavailable"> {
    const record = records.get(id);
    const run = record?.runs.find((r) => r.id === runId);
    if (!record || !run) return "not-found";
    if (run.authorId !== by) return "not-author";
    // One Stop at a time per session: a later control sees what the earlier one saved.
    while (!stopped && record.stopping !== null) await record.stopping.done;
    if (stopped) return "unavailable";
    return run.state === "finished" ? "ended" : { record, run };
  }

  /**
   * Saves the run stopped with a new epoch first, keeping its partial reply and the call it cut off;
   * only then cancels its execution, whose slot is released once that has ended (A-31, Flow 7).
   */
  async function stopRun(id: string, runId: string, by: number): Promise<ControlResult> {
    let found = await controlled(id, runId, by);
    // Another Stop may have taken the session while this one woke: wait for it too.
    while (typeof found !== "string" && found.record.stopping !== null) found = await controlled(id, runId, by);
    if (typeof found === "string") return found;
    const { record, run } = found;
    if (run.state === "stopped") return "ok";
    let release = () => {};
    const stopping = { runId, done: new Promise<void>((resolve) => (release = resolve)) };
    record.stopping = stopping;
    const at = new Date();
    /** The run's state when the Stop was drafted, and its partial reply; the record gets the same change. */
    let prior: StoredRun["state"] | undefined;
    let partial: string | null = null;
    let interrupted: PendingTool | null = null;
    let saved = false;
    try {
      saved = await commit(
        record,
        (r) => {
          const target = r.runs.find((x) => x.id === runId);
          prior ??= target?.state;
          if (!target || prior === "stopped" || prior === "finished") return;
          if (prior === "running") {
            interrupted = r.pendingTool;
            if (interrupted !== null) r.messages.push({ role: "tool", text: "", ...interrupted, status: "interrupted", runId });
            partial = r.partial || null;
            if (partial) r.messages.push({ role: "assistant", text: partial, runId });
            r.partial = null;
            r.pendingTool = null;
          }
          // A run withdrawn before it started leaves no entry: its prompt never joined the history.
          if (prior !== "queued") r.messages.push({ role: "notice", text: STOPPED_NOTICE, kind: "stopped", runId });
          target.state = "stopped";
          // Saved only over the epoch it stops: a newer execution saved elsewhere fences it (A-31).
          const fence = { runId, epoch: target.epoch };
          target.epoch += 1;
          target.endedAt = at.toISOString();
          delete target.blockedReason;
          // A pending question is cancelled: no answer can reach the run now (Flow 7).
          delete target.question;
          r.notice = null;
          r.eventSeq++;
          r.lastActivity = at;
          return fence;
        },
        {
          applied: () => {
            const seq = record.eventSeq;
            if (prior === "running") committed(record, { type: "turn-stopped", id: record.id, seq, interrupted, partial, notice: STOPPED_NOTICE });
            else if (prior === "waiting" || prior === "blocked") committed(record, { type: "notice", id: record.id, seq, text: STOPPED_NOTICE });
          },
        },
      );
    } finally {
      if (record.stopping === stopping) record.stopping = null;
      release();
    }
    if (!saved) return "unavailable";
    if (prior === "finished") return "ended";
    if (prior === "stopped") return "ok";
    // A recovery not yet executing never will (A-32).
    if (record.recovery?.runId === runId) {
      record.recovery = null;
      if (ready.includes(record)) ready.splice(ready.indexOf(record), 1);
    }
    const execution = record.execution;
    if (execution?.runId === runId) {
      record.execution = null;
      record.draining = true;
      clearCheckpoint(record);
      execution.abort.abort();
      execution.conversation?.cancel();
      const ended = () => {
        record.draining = false;
        active--;
        markReady(record);
        pump();
        emitRuns(record);
      };
      // The slot is handed on once the execution and the calls it cut off (a command being killed) have ended.
      void execution.settled.then(() => Promise.allSettled(execution.calls)).then(ended, ended);
    }
    if (oldestQueued(record) === undefined && ready.includes(record)) ready.splice(ready.indexOf(record), 1);
    markReady(record);
    pump();
    touch(record, at);
    return "ok";
  }

  /** Saves a stopped or blocked run queued again, only while the session is free, so it cannot pass the queue (C-03). */
  async function resumeRun(id: string, runId: string, by: number): Promise<ControlResult> {
    const found = await controlled(id, runId, by);
    if (typeof found === "string") return found;
    const { record, run } = found;
    if ((run.state !== "stopped" && run.state !== "blocked") || !freeFor(record, runId)) return "busy";
    const at = new Date();
    let resumable: boolean | undefined;
    const saved = await commit(record, (r) => {
      const target = r.runs.find((x) => x.id === runId);
      resumable ??= target !== undefined && (target.state === "stopped" || target.state === "blocked") && freeFor(r, runId);
      if (!target || !resumable) return;
      target.state = "queued";
      delete target.endedAt;
      delete target.blockedReason;
      // The author's Resume starts the count of fruitless recoveries over (C-03).
      target.recoveries = 0;
      r.eventSeq++;
      r.lastActivity = at;
    });
    if (!saved) return "unavailable";
    if (!resumable) return "busy";
    resumeStarts();
    markReady(record);
    pump();
    touch(record, at);
    return "ok";
  }

  /** Saves the answer entry with the waiting run queued again before anything acts on it (Flow 8, A-31). */
  async function answerRun(id: string, runId: string, by: number, text: string): Promise<AnswerResult> {
    if (typeof text !== "string" || text.trim() === "" || [...text].length > ANSWER_LIMIT) {
      throw new TypeError(`an answer is 1-${ANSWER_LIMIT} characters, not only whitespace`);
    }
    const found = await controlled(id, runId, by);
    if (typeof found === "string") return found;
    const { record, run } = found;
    const refusal = (): AnswerResult => (run.state === "stopped" ? "stopped" : "answered");
    if (run.state !== "waiting") return refusal();
    const at = new Date();
    let answerable: boolean | undefined;
    const saved = await commit(
      record,
      (r) => {
        const target = r.runs.find((x) => x.id === runId);
        answerable ??= target?.state === "waiting";
        if (!target || !answerable) return;
        target.state = "queued";
        delete target.question;
        r.messages.push({ role: "answer", text, runId });
        r.eventSeq++;
        r.lastActivity = at;
      },
      {
        applied: () => {
          if (answerable) committed(record, { type: "answer", id: record.id, seq: record.eventSeq, runId, text });
        },
      },
    );
    if (!saved) return "unavailable";
    if (!answerable) return refusal();
    resumeStarts();
    markReady(record);
    pump();
    touch(record, at);
    return "ok";
  }

  // Loading ------------------------------------------------------------------

  /**
   * Turns a saved session back into a record. A session without runs cut off mid-turn (v0.5)
   * becomes failed with the restart notice; one with runs loads as saved, runs included, and a
   * running run keeps its partial reply and cut-off call until its recovery is saved (Flow 9).
   */
  function recover(saved: StoredSession): SessionRecord {
    const record = newRecord(saved.id, saved.title, saved.authorId);
    record.messages = saved.messages.map((m) => ({ ...m }));
    record.lastActivity = new Date(saved.lastActivity);
    record.sdkSessionId = saved.sdkSessionId;
    record.legacyState = saved.state;
    record.repository = saved.repository ?? null;
    record.branch = saved.branch ?? null;
    record.worktree = saved.worktree ?? null;
    record.runs = saved.runs.map((run) => ({ ...run }));
    record.eventSeq = saved.eventSeq;
    record.replayBase = saved.eventSeq;
    const running = record.runs.find((run) => run.state === "running");
    if (running) {
      record.partial = saved.partial ?? "";
      record.pendingTool = saved.pendingTool ? { ...saved.pendingTool } : null;
      record.recovery = { runId: running.id };
    } else if (saved.state === "running" && saved.runs.length === 0) {
      // A tool call cut off by the restart joins the history once, before the partial reply (C-03).
      if (saved.pendingTool) {
        const { toolName, summary } = saved.pendingTool;
        record.messages.push({ role: "tool", text: "", toolName, summary, status: "interrupted" });
      }
      if (saved.partial) record.messages.push({ role: "assistant", text: saved.partial });
      record.messages.push({ role: "notice", text: RESTART_NOTICE, kind: "restart" });
      record.legacyState = "failed";
    }
    const last = record.messages.at(-1);
    record.notice = stateOf(record) === "failed" && last?.role === "notice" ? last.text : null;
    return record;
  }

  return {
    create,
    send,
    stop: stopRun,
    resume: resumeRun,
    answer: answerRun,

    list() {
      return [...records.values()].sort((a, b) => b.order - a.order).map(summary);
    },

    get(id) {
      const record = records.get(id);
      if (!record) return undefined;
      return {
        ...summary(record),
        // Notices keep their kind for the store only; tool entries show their name, summary and status (C-02).
        // Prompts, questions and answers name their run, so pages can tell an open question (C-02).
        messages: record.messages.flatMap(({ role, text, toolName, summary, status, runId }): Message[] => {
          if (role === "tool") return [{ role, text, toolName, summary, status }];
          return [role !== "assistant" && role !== "notice" && runId !== undefined ? { role, text, runId } : { role, text }];
        }),
        partial: record.partial,
        notice: record.notice,
        repository: record.repository,
        branch: record.branch,
        runningTool: runningToolOf(record),
        runs: runViews(record),
        eventSeq: record.eventSeq,
      };
    },

    subscribe(scope, listener) {
      const subscriber = { scope: typeof scope === "string" ? scope : { id: scope.id }, listener };
      subscribers.add(subscriber);
      return () => {
        subscribers.delete(subscriber);
      };
    },

    replay(id, after) {
      const record = records.get(id);
      if (!record || !Number.isSafeInteger(after) || after < Math.max(record.replayBase, record.eventSeq - REPLAY_LIMIT) || after > record.eventSeq) return "reload";
      return [
        ...record.replayable.filter((event) => event.seq > after),
        { type: "runs-changed", id, seq: record.eventSeq, state: stateOf(record), status: sessionStatus(record), runs: runViews(record) },
        { type: "partial", id, text: record.partial, runningTool: runningToolOf(record) },
      ];
    },

    async load() {
      const saved = await store.loadAll();
      const byActivity = (a: StoredSession, b: StoredSession) =>
        Date.parse(a.lastActivity) - Date.parse(b.lastActivity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      for (const session of [...saved].sort(byActivity)) {
        const record = recover(session);
        record.order = ++activity;
        records.set(record.id, record);
        for (const run of record.runs) requests.set(requestKey(run.authorId, run.requestId), { record, runId: run.id });
      }
      // Running runs are saved for recovery, each with a new epoch, before anything acts or is served (Flow 9.3, A-31).
      const recovering = [...records.values()].filter((record) => record.recovery !== null);
      await Promise.all(recovering.map((record) => (record.recovery ? prepareRecovery(record, record.recovery) : undefined)));
      // Recoveries take slots first, the earliest started first; then queued runs of free sessions in submission order (Flow 9.4).
      const startedAt = (record: SessionRecord) => record.runs.find((run) => run.id === record.recovery?.runId)?.startedAt ?? "";
      const waiting = [...records.values()].filter((record) => !held(record) && oldestQueued(record) !== undefined);
      const createdAt = (record: SessionRecord) => oldestQueued(record)?.createdAt ?? "";
      const byTime = (time: (record: SessionRecord) => string) => (a: SessionRecord, b: SessionRecord) => (time(a) < time(b) ? -1 : time(a) > time(b) ? 1 : 0);
      for (const record of recovering.filter((r) => r.recovery !== null).sort(byTime(startedAt))) markReady(record);
      for (const record of waiting.sort(byTime(createdAt))) markReady(record);
      pump();
    },

    async shutdown() {
      stopped = true;
      resumeStarts();
      ready.length = 0;
      for (const record of records.values()) {
        clearCheckpoint(record);
        if (record.runs.some((run) => run.state === "running")) void persist(record);
      }
      await Promise.all([...records.values()].map((record) => record.chain));
    },
  };
}
