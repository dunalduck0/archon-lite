// `npm run test:remote` (Flow 4, A-11/A-12/A-13): the remote check as ordered steps over a
// service and browser interface, so its order, verdicts and clean-up can be tested offline. The
// real steps (SSH, systemd, headless Edge) are in test-remote.ts. Independent of src/: node:
// built-ins and scripts/ only.
import { randomInt } from "node:crypto";
import { sanitizeLines } from "./release.ts";
import { ARENA, Failure, SERVICE_URL, UNIT } from "./ubuntu.ts";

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
  openBrowser(): Promise<RemoteBrowser>;
  instance(): Promise<ServiceInstance>;
  /** `npm run remote -- restart`: recreates the unit and waits for health. */
  restart(): Promise<void>;
  codeWord(): string;
  print(line: string): void;
}

export interface RemoteCheckOptions {
  turnTimeoutMs?: number;
  pollMs?: number;
  /** Rejects when the run is interrupted (Ctrl+C); clean-up still runs. */
  cancelled?: Promise<never>;
}

export interface RemoteCheckResult {
  word: string;
  sessionUrl: string;
  before: string;
  after: string;
  messages: number;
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

/**
 * Flow 4: key form, sign-in, a real reply that is asked to remember a random word, a service
 * restart that changes the unit's instance, the same history after reload without the key
 * again, and a follow-up whose new reply alone must contain the word. Always closes Edge; after
 * a started restart, always leaves the service healthy if it can.
 */
export async function runRemoteCheck(ops: RemoteCheckOps, options: RemoteCheckOptions = {}): Promise<RemoteCheckResult> {
  const timeoutMs = options.turnTimeoutMs ?? TURN_TIMEOUT_MS;
  const pollMs = options.pollMs ?? 250;
  const step = <T>(work: Promise<T>): Promise<T> => {
    if (!options.cancelled) return work;
    // After an interruption the abandoned step may still fail; that failure is not reported.
    work.catch(() => {});
    return Promise.race([work, options.cancelled]);
  };

  if (!(await step(ops.healthy()))) throw new Failure(`${SERVICE_URL} is not healthy; run npm run deploy or npm run remote -- restart first`);
  const key = await step(ops.readKey());
  const word = ops.codeWord();
  const first = rememberPrompt(word);
  if (RECALL_PROMPT.toLowerCase().includes(word.toLowerCase())) throw new Failure("the follow-up prompt contains the code word");

  let restarting: Promise<void> | undefined;
  let browser: RemoteBrowser | undefined;
  let primary: unknown;
  try {
    browser = await step(ops.openBrowser());
    const page = browser.page;

    const unsigned = await step(page.open(`${SERVICE_URL}/`));
    if (!unsigned.keyForm || unsigned.status !== 401) throw new Failure("the service did not answer a new browser with the key form (401)");
    ops.print("test:remote: a new browser gets the key form");
    const signed = await step(page.submitKey(key));
    if (signed.keyForm || !signed.app || new URL(signed.url).pathname !== "/") throw new Failure("the access key did not sign the browser in");
    ops.print("test:remote: the key read over SSH signed the browser in");

    const sessionUrl = await step(page.startSession(first));
    const reply = replyOf(await step(turnMessages(page, 0, "the first reply", timeoutMs, pollMs)), first, "the first reply");
    ops.print(`test:remote: real reply (${reply.length} characters) in ${new URL(sessionUrl).pathname}`);
    const kept = (await step(page.history())).messages;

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
    ops.print(`test:remote: ${UNIT} restarted, instance ${short(before.invocation)} -> ${short(after.invocation)}`);

    const reloaded = await step(page.reload());
    if (reloaded.keyForm) throw new Failure("the browser had to enter the key again after the restart");
    if (reloaded.url !== sessionUrl || reloaded.status !== 200) throw new Failure("the session link did not load after the restart");
    const shown = (await step(page.history())).messages;
    if (JSON.stringify(shown) !== JSON.stringify(kept)) throw new Failure("the history after the restart differs from the history before it");
    ops.print(`test:remote: the same ${shown.length} messages after the restart, no key needed`);

    await step(page.reply(RECALL_PROMPT));
    const recall = replyOf(await step(turnMessages(page, shown.length, "the follow-up reply", timeoutMs, pollMs)), RECALL_PROMPT, "the follow-up reply");
    if (!recall.toLowerCase().includes(word.toLowerCase())) throw new Failure("the follow-up reply did not contain the code word");
    ops.print("test:remote: the follow-up reply recalled the code word");
    return { word, sessionUrl, before: before.invocation, after: after.invocation, messages: shown.length + 2 };
  } catch (error) {
    primary = error;
    throw error;
  } finally {
    await browser?.close().catch(() => ops.print("test:remote: warning: Edge did not close cleanly"));
    if (restarting && !(await restoreService(ops, restarting))) {
      const earlier = primary === undefined ? "" : `${reasonOf(primary)}; `;
      // Replaces the earlier failure on purpose: the operator must act on the service first.
      throw new Failure(`${earlier}${UNIT} is still not healthy after a restore attempt; run npm run remote -- restart`);
    }
  }
}

/** After a restart was started (even if it failed or was interrupted), leaves the service healthy if it can. */
async function restoreService(ops: RemoteCheckOps, restarting: Promise<void>): Promise<boolean> {
  await restarting.catch(() => {});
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
