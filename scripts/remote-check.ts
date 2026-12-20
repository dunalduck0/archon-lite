// `npm run test:remote` (Flow 4, A-11/A-12/A-13): the remote check as ordered steps over a
// service and browser interface, so its order, verdicts and clean-up can be tested offline. The
// real steps (SSH, systemd, headless Edge) are in test-remote.ts. Independent of src/: node:
// built-ins and scripts/ only.
import { randomInt } from "node:crypto";
import { sanitizeLines } from "./release.ts";
import { ARENA, DB_CONTAINER, Failure, SERVICE_URL, UNIT } from "./ubuntu.ts";

/** Where the service keeps its access key on the host (C-06 `<dataDir>/access-key`). */
export const KEY_PATH = `${ARENA}/data/access-key`;
/** C-06 keys: 32 random bytes in base64url. */
export const KEY_FORMAT = /^[A-Za-z0-9_-]{43}$/;
/** Every prompt of the check starts with this, so its sessions are easy to tell apart (Flow 4). */
export const PROMPT_PREFIX = "[test:remote]";
/** C-03's resume notice: the follow-up started a fresh SDK conversation. */
export const RESUME_NOTICE = "Earlier context was not available after the restart. This reply starts a new conversation.";
/** How long one real reply may take; the adapter gives up on a stalled turn after 90 s. */
export const TURN_TIMEOUT_MS = 4 * 60 * 1000;

const WORDS = [
  "amber", "basalt", "cobalt", "dahlia", "ember", "fjord", "garnet", "harbor",
  "indigo", "juniper", "kestrel", "lantern", "meadow", "nimbus", "orchid", "pewter",
  "quartz", "rowan", "saffron", "thistle", "umber", "velvet", "willow", "zephyr",
];

/** A random code word the model cannot guess, such as `kestrel-4821`. */
export function codeWord(): string {
  return `${WORDS[randomInt(WORDS.length)]}-${randomInt(1000, 10000)}`;
}

export function rememberPrompt(word: string): string {
  return `${PROMPT_PREFIX} Please remember this code word for later in our conversation: ${word}. Just confirm briefly that you will remember it.`;
}

/** The follow-up never contains the word, so only real recall can put it in the reply. */
export const RECALL_PROMPT = `${PROMPT_PREFIX} What is the code word I asked you to remember earlier in this conversation? Answer with the code word only.`;
/** Sent while c1-pg is stopped (Flow 5): its reply must still arrive. */
export const OUTAGE_PROMPT = `${PROMPT_PREFIX} Please reply with one short sentence about the sea.`;
/** Sent after c1-pg is back: its save must also write the reply from the outage. */
export const CATCH_UP_PROMPT = `${PROMPT_PREFIX} Thanks. Please reply with one short sentence about mountains.`;
/** How long the journal may take to show the failed save after the outage reply. */
export const LOG_WAIT_MS = 20 * 1000;

/** The v0.2 sessions archived by the import: the folder name and, per session, its ID and message count. */
export interface ImportedArchive {
  folder: string;
  /** `settled`: saved idle or failed without partial text, so it shows exactly its saved messages. */
  sessions: { id: string; messages: number; settled: boolean }[];
}

export interface ShownMessage {
  role: "user" | "assistant" | "notice";
  text: string;
}

/** What the browser shows after a navigation. */
export interface PageState {
  /** The page's full URL. */
  url: string;
  /** Status of the navigation's final response; null when there was none. */
  status: number | null;
  /** The C-02 key form is shown. */
  keyForm: boolean;
  /** The signed-in app (the New session box) is shown. */
  app: boolean;
}

/** One tab of the disposable headless Edge. */
export interface RemotePage {
  open(url: string): Promise<PageState>;
  submitKey(key: string): Promise<PageState>;
  /** The session IDs linked in the sidebar of the current page. */
  sessionIds(): Promise<string[]>;
  /** Starts a session with the New session form; resolves with the session page's URL. */
  startSession(prompt: string): Promise<string>;
  /** Sends a message with the session page's reply form. */
  reply(prompt: string): Promise<void>;
  reload(): Promise<PageState>;
  /** The session history as shown, and whether a reply is still running. */
  history(): Promise<{ messages: ShownMessage[]; running: boolean }>;
}

export interface RemoteBrowser {
  page: RemotePage;
  /** Closes Edge and removes its disposable profile. */
  close(): Promise<void>;
}

export interface ServiceInstance {
  active: string;
  /** systemd's InvocationID: new for every start of the unit. */
  invocation: string;
}

/** The service, the host and this machine as the remote check sees them. */
export interface RemoteCheckOps {
  healthy(): Promise<boolean>;
  /** Reads the access key over SSH; it stays in memory only. */
  readKey(): Promise<string>;
  /** The newest `sessions.imported-*` folder on the host, read over SSH (Flow 4). */
  imported(): Promise<ImportedArchive>;
  openBrowser(): Promise<RemoteBrowser>;
  instance(): Promise<ServiceInstance>;
  /** `npm run remote -- restart`: recreates the unit and waits for health. */
  restart(): Promise<void>;
  /** `npm run remote -- db stop` and `db up` (Flow 5). */
  dbStop(): Promise<void>;
  dbUp(): Promise<void>;
  /** The unit's recent journal lines, sanitized (session IDs and codes stay). */
  journal(): Promise<string[]>;
  codeWord(): string;
  print(line: string): void;
}

export interface RemoteCheckOptions {
  turnTimeoutMs?: number;
  pollMs?: number;
  logWaitMs?: number;
  /** Rejects when the run is interrupted (Ctrl+C); clean-up still runs. */
  cancelled?: Promise<never>;
}

export interface RemoteCheckResult {
  word: string;
  sessionUrl: string;
  before: string;
  after: string;
  messages: number;
  imported: number;
}

const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** Waits for the turn started after `before` shown messages to end; returns the messages it added. */
async function turnMessages(page: RemotePage, before: number, what: string, timeoutMs: number, pollMs: number): Promise<ShownMessage[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const shown = await page.history();
    const added = shown.messages.slice(before);
    if (!shown.running && added.length >= 2 && added.at(-1)?.role !== "user") return added;
    if (Date.now() >= deadline) throw new Failure(`timed out after ${Math.round(timeoutMs / 1000)} s waiting for ${what}`);
    await sleep(pollMs);
  }
}

/** The reply text of a finished turn; any notice fails the check with that fixed text. */
function replyOf(added: ShownMessage[], prompt: string, what: string): string {
  if (added[0]?.role !== "user" || added[0].text !== prompt) throw new Failure(`${what}: the page did not show the prompt that was sent`);
  const notice = added.find((m) => m.role === "notice");
  if (notice?.text === RESUME_NOTICE) throw new Failure(`${what} started a fresh conversation: the page showed the resume notice`);
  if (notice) throw new Failure(`${what} failed: the page showed the notice "${notice.text}"`);
  const text = added.filter((m) => m.role === "assistant").map((m) => m.text).join("\n").trim();
  if (text === "") throw new Failure(`${what} was empty`);
  return text;
}

const short = (id: string) => id.slice(0, 8);

/** Counts the journal's failed saves of one session, waiting up to `waitMs` for the first. */
async function failedSaves(ops: RemoteCheckOps, id: string, waitMs: number, pollMs: number): Promise<number> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const count = (await ops.journal()).filter((line) => line.includes(`session ${id} save failed: `)).length;
    if (count > 0 || Date.now() >= deadline) return count;
    await sleep(pollMs);
  }
}

/**
 * Flow 4: key form, sign-in, every imported v0.2 session listed and one showing its saved
 * message count, a real reply that is asked to remember a random word, a service restart that
 * changes the unit's instance, the same history after reload without the key again, and a
 * follow-up whose new reply alone must contain the word. Flow 5: with c1-pg stopped a reply still
 * arrives, /healthz answers, the failed save is logged and the instance is unchanged; after
 * `db up` the next message's save catches up, and a restart reloads the same history. Always
 * closes Edge; settles pending controls and brings c1-pg back before leaving the service healthy.
 */
export async function runRemoteCheck(ops: RemoteCheckOps, options: RemoteCheckOptions = {}): Promise<RemoteCheckResult> {
  const timeoutMs = options.turnTimeoutMs ?? TURN_TIMEOUT_MS;
  const pollMs = options.pollMs ?? 250;
  const logWaitMs = options.logWaitMs ?? LOG_WAIT_MS;
  const step = <T>(work: Promise<T>): Promise<T> => {
    if (!options.cancelled) return work;
    // After an interruption the abandoned step may still fail; that failure is not reported.
    work.catch(() => {});
    return Promise.race([work, options.cancelled]);
  };

  if (!(await step(ops.healthy()))) throw new Failure(`${SERVICE_URL} is not healthy; run npm run deploy or npm run remote -- restart first`);
  const key = await step(ops.readKey());
  const archive = await step(ops.imported());
  if (archive.sessions.length === 0) throw new Failure(`no imported v0.2 sessions in ~/${ARENA}/data/${archive.folder}`);
  const sample = archive.sessions
    .filter((s) => s.settled)
    .sort((a, b) => b.messages - a.messages || a.id.localeCompare(b.id))[0];
  if (sample === undefined) throw new Failure("no settled imported session to compare a message count with");
  const word = ops.codeWord();
  const first = rememberPrompt(word);
  if (RECALL_PROMPT.toLowerCase().includes(word.toLowerCase())) throw new Failure("the follow-up prompt contains the code word");

  let restarting: Promise<void> | undefined;
  /** The latest database control; resolves to whether c1-pg is up afterwards. */
  let dbControl: Promise<boolean> | undefined;
  let browser: RemoteBrowser | undefined;
  let primary: unknown;
  const restart = async (): Promise<{ before: ServiceInstance; after: ServiceInstance }> => {
    const before = await step(ops.instance());
    if (before.active !== "active" || before.invocation === "-" || before.invocation === "") {
      throw new Failure(`${UNIT} is not active before the restart`);
    }
    restarting = ops.restart();
    await step(
      restarting.catch((error: unknown) => {
        throw new Failure(`the service restart failed: ${reasonOf(error)}`);
      }),
    );
    const after = await step(ops.instance());
    if (after.active !== "active" || after.invocation === before.invocation) {
      throw new Failure(`${UNIT} did not come back as a new instance after the restart`);
    }
    return { before, after };
  };
  try {
    browser = await step(ops.openBrowser());
    const page = browser.page;
    /** Reloads the session after a restart and returns its history, which must need no key. */
    const reloadSession = async (sessionUrl: string): Promise<ShownMessage[]> => {
      const reloaded = await step(page.reload());
      if (reloaded.keyForm) throw new Failure("the browser had to enter the key again after the restart");
      if (reloaded.url !== sessionUrl || reloaded.status !== 200) throw new Failure("the session link did not load after the restart");
      return (await step(page.history())).messages;
    };
    const turn = async (prompt: string, before: number, what: string): Promise<string> =>
      replyOf(await step(turnMessages(page, before, what, timeoutMs, pollMs)), prompt, what);

    const unsigned = await step(page.open(`${SERVICE_URL}/`));
    if (!unsigned.keyForm || unsigned.status !== 401) throw new Failure("the service did not answer a new browser with the key form (401)");
    ops.print("test:remote: a new browser gets the key form");
    const signed = await step(page.submitKey(key));
    if (signed.keyForm || !signed.app || new URL(signed.url).pathname !== "/") throw new Failure("the access key did not sign the browser in");
    ops.print("test:remote: the key read over SSH signed the browser in");

    // Flow 4 step 2: the import kept every v0.2 session and its history.
    const listed = new Set(await step(page.sessionIds()));
    const missing = archive.sessions.find((s) => !listed.has(s.id));
    if (missing) throw new Failure(`imported session ${short(missing.id)} is not listed after the move to PostgreSQL`);
    const opened = await step(page.open(`${SERVICE_URL}/sessions/${sample.id}`));
    if (opened.keyForm || opened.status !== 200) throw new Failure(`imported session ${short(sample.id)} did not open`);
    const count = (await step(page.history())).messages.length;
    if (count !== sample.messages) {
      throw new Failure(`imported session ${short(sample.id)} shows ${count} messages, its v0.2 file has ${sample.messages}`);
    }
    ops.print(
      `test:remote: all ${archive.sessions.length} imported v0.2 sessions (${archive.folder}) are listed; ${short(sample.id)} shows its ${count} messages`,
    );

    const sessionUrl = await step(page.startSession(first));
    const sessionId = new URL(sessionUrl).pathname.split("/").at(-1) ?? "";
    const reply = await turn(first, 0, "the first reply");
    ops.print(`test:remote: real reply (${reply.length} characters) in ${new URL(sessionUrl).pathname}`);
    const kept = (await step(page.history())).messages;

    const { before, after } = await restart();
    ops.print(`test:remote: ${UNIT} restarted, instance ${short(before.invocation)} -> ${short(after.invocation)}`);
    const shown = await reloadSession(sessionUrl);
    if (JSON.stringify(shown) !== JSON.stringify(kept)) throw new Failure("the history after the restart differs from the history before it");
    ops.print(`test:remote: the same ${shown.length} messages after the restart, no key needed`);

    await step(page.reply(RECALL_PROMPT));
    const recall = await turn(RECALL_PROMPT, shown.length, "the follow-up reply");
    if (!recall.toLowerCase().includes(word.toLowerCase())) throw new Failure("the follow-up reply did not contain the code word");
    ops.print("test:remote: the follow-up reply recalled the code word");

    // Flow 5: c1-pg stops under the running service.
    const steady = await step(ops.instance());
    dbControl = ops.dbStop().then(() => false);
    await step(
      dbControl.catch((error: unknown) => {
        throw new Failure(`npm run remote -- db stop failed: ${reasonOf(error)}`);
      }),
    );
    const beforeOutage = (await step(page.history())).messages.length;
    await step(page.reply(OUTAGE_PROMPT));
    await turn(OUTAGE_PROMPT, beforeOutage, `the reply while ${DB_CONTAINER} was stopped`);
    if (!(await step(ops.healthy()))) throw new Failure(`${SERVICE_URL}/healthz did not answer 200 while ${DB_CONTAINER} was stopped`);
    const during = await step(ops.instance());
    if (during.active !== "active" || during.invocation !== steady.invocation) {
      throw new Failure(`${UNIT} changed instance while ${DB_CONTAINER} was stopped`);
    }
    const failed = await step(failedSaves(ops, sessionId, logWaitMs, pollMs));
    if (failed === 0) throw new Failure(`no failed save of session ${short(sessionId)} was logged while ${DB_CONTAINER} was stopped`);
    ops.print(
      `test:remote: ${DB_CONTAINER} stopped: /healthz 200, a real reply, ${failed} failed saves logged for ${short(sessionId)}, same instance ${short(during.invocation)}`,
    );

    dbControl = ops.dbUp().then(() => true);
    await step(
      dbControl.catch((error: unknown) => {
        throw new Failure(`npm run remote -- db up failed: ${reasonOf(error)}`);
      }),
    );
    const beforeCatchUp = (await step(page.history())).messages.length;
    await step(page.reply(CATCH_UP_PROMPT));
    await turn(CATCH_UP_PROMPT, beforeCatchUp, `the reply after ${DB_CONTAINER} came back`);
    const final = (await step(page.history())).messages;
    const outage = await restart();
    const reloaded = await reloadSession(sessionUrl);
    if (JSON.stringify(reloaded) !== JSON.stringify(final)) {
      throw new Failure(`the history after ${DB_CONTAINER} came back and the restart differs from the history before it`);
    }
    ops.print(
      `test:remote: the same ${final.length} messages after ${DB_CONTAINER} came back and ${UNIT} restarted (instance ${short(outage.before.invocation)} -> ${short(outage.after.invocation)}), the reply from the outage included`,
    );
    return { word, sessionUrl, before: before.invocation, after: after.invocation, messages: final.length, imported: archive.sessions.length };
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    await browser?.close().catch(() => ops.print("test:remote: warning: Edge did not close cleanly"));
    const problems: string[] = [];
    // The database first: the service is only checked once c1-pg is back.
    if (dbControl && !(await restoreDatabase(ops, dbControl))) {
      problems.push(`${DB_CONTAINER} is still not ready after a restore attempt; run npm run remote -- db up`);
    }
    if ((restarting || dbControl) && !(await restoreService(ops, restarting))) {
      problems.push(`${UNIT} is still not healthy after a restore attempt; run npm run remote -- restart`);
    }
    if (problems.length > 0) {
      const earlier = primary === undefined ? "" : `${reasonOf(primary)}; `;
      // Replaces the earlier failure on purpose: the operator must act on the host first.
      throw new Failure(`${earlier}${problems.join("; ")}`);
    }
  }
}

/** After a database control was started (even if it failed or was interrupted), brings c1-pg back if it can. */
async function restoreDatabase(ops: RemoteCheckOps, control: Promise<boolean>): Promise<boolean> {
  if (await control.catch(() => false)) return true;
  ops.print(`test:remote: bringing ${DB_CONTAINER} back with npm run remote -- db up`);
  try {
    await ops.dbUp();
    return true;
  } catch {
    return false;
  }
}

/** After a restart or an outage was started, leaves the service healthy if it can. */
async function restoreService(ops: RemoteCheckOps, restarting: Promise<void> | undefined): Promise<boolean> {
  await restarting?.catch(() => {});
  if (await ops.healthy().catch(() => false)) return true;
  ops.print(`test:remote: ${UNIT} is not healthy; restarting it once more`);
  try {
    await ops.restart();
    return true;
  } catch {
    return false;
  }
}

/** A Failure's fixed text, or only the type of anything else; never raw error text (A-05). */
function reasonOf(error: unknown): string {
  return error instanceof Failure ? error.message : `unexpected ${error instanceof Error ? error.name : typeof error}`;
}

/** The one failure line, sanitized, with any known secret removed (A-05). */
export function failureLine(error: unknown, secrets: readonly string[] = []): string {
  let line = reasonOf(error);
  for (const secret of secrets) if (secret !== "") line = line.split(secret).join("[redacted]");
  return `test:remote FAILED — ${sanitizeLines(line, 1)[0] ?? "unknown failure"}`;
}
