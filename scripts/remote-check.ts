// `npm run test:remote` (Flows 4–5, A-11/A-12/A-13, A-19/A-20): the remote check as ordered steps
// over a service and browser interface, so its order, verdicts and clean-up can be tested offline.
// The real steps (SSH, systemd, headless Edge, pinned HTTPS) are in test-remote.ts. Independent of
// src/: node: built-ins and scripts/ only.
import { randomInt } from "node:crypto";
import { sanitizeLines } from "./release.ts";
import { DB_CONTAINER, Failure, LEGACY_PORT, OWNER_GITHUB_ID, SERVICE_HOST, SERVICE_URL, UNIT } from "./ubuntu.ts";

/** Every prompt of the check starts with this, so its sessions are easy to tell apart (Flow 4). */
export const PROMPT_PREFIX = "[test:remote]";
/** C-03's resume notice: the follow-up started a fresh SDK conversation. */
export const RESUME_NOTICE = "Earlier context was not available after the restart. This reply starts a new conversation.";
/** How long one real reply may take; the adapter gives up on a stalled turn after 90 s. */
export const TURN_TIMEOUT_MS = 4 * 60 * 1000;
/** A site that is not Archon-Lite, for the forged cross-site sign-out (A-01). */
export const FOREIGN_ORIGIN = "https://attacker.example";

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

/**
 * The first message of every session this check (v0.2 on) started, capturing its code word. The
 * read-only SQL finds the newest such session made before migration 002 with it (POSIX regex).
 */
export const CODE_WORD_PROMPT = /^\[test:remote\] Please remember this code word for later in our conversation: ([a-z]+-[0-9]{4})\./;

/** The follow-up never contains the word, so only real recall can put it in the reply. */
export const RECALL_PROMPT = `${PROMPT_PREFIX} What is the code word I asked you to remember earlier in this conversation? Answer with the code word only.`;
/** Sent while c1-pg is stopped (Flow 5): its reply must still arrive. */
export const OUTAGE_PROMPT = `${PROMPT_PREFIX} Please reply with one short sentence about the sea.`;
/** Sent after c1-pg is back: its save must also write the reply from the outage. */
export const CATCH_UP_PROMPT = `${PROMPT_PREFIX} Thanks. Please reply with one short sentence about mountains.`;
/** How long the journal may take to show the failed save after the outage reply. */
export const LOG_WAIT_MS = 20 * 1000;

/** The newest code-word session made before v0.4, read from the database (its Copilot home moved with M-11). */
export interface PreDeploySession {
  id: string;
  word: string;
  /** Saved messages, as the page must show them. */
  messages: number;
}

/** Every session's author and the owner's stored login, read from the database (A-19). */
export interface Authors {
  sessions: { id: string; author: string }[];
  /** users.login of the owner's row, or "" when there is none. */
  ownerLogin: string;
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
  /** The C-02 sign-in page (Sign in with GitHub) is shown. */
  signin: boolean;
  /** The signed-in app (the New session box) is shown. */
  app: boolean;
}

/** One tab of the disposable headless Edge. */
export interface RemotePage {
  open(url: string): Promise<PageState>;
  /** Sign in with GitHub, then the stand-in's Authorize, as a person would; the page it lands on. */
  signIn(): Promise<PageState>;
  /** The login shown in the account menu, or "". */
  login(): Promise<string>;
  /** The anti-forgery token of the shown page's sign-out form (memory only). */
  formToken(): Promise<string>;
  /** The session IDs linked in the sidebar of the current page. */
  sessionIds(): Promise<string[]>;
  /** Starts a session with the New session form; resolves with the session page's URL. */
  startSession(prompt: string): Promise<string>;
  /** Sends a message with the session page's reply form. */
  reply(prompt: string): Promise<void>;
  reload(): Promise<PageState>;
  /** The session history as shown, and whether a reply is still running. */
  history(): Promise<{ messages: ShownMessage[]; running: boolean }>;
  /** Opens the account menu and presses Sign out; the page it lands on. */
  signOut(): Promise<PageState>;
}

export interface RemoteBrowser {
  page: RemotePage;
  /** The browser-session cookie's value, or "" (memory only; never printed). */
  sessionCookie(): Promise<string>;
  /** Closes Edge and removes its disposable profile. */
  close(): Promise<void>;
}

/** One request outside the browser, never following redirects. */
export interface Probe {
  method: "GET" | "POST";
  path: string;
  /** The browser-session cookie to send; none when absent. */
  cookie?: string;
  /** The Origin header to send; none when absent. */
  origin?: string;
  form?: Record<string, string>;
}

export interface ProbeResult {
  status: number;
  location: string;
}

export interface ServiceInstance {
  active: string;
  /** systemd's InvocationID: new for every start of the unit. */
  invocation: string;
}

/** The service, the host and this machine as the remote check sees them. */
export interface RemoteCheckOps {
  /** GET /healthz over HTTPS, trusting only the deployed certificate. */
  healthy(): Promise<boolean>;
  /** Nothing accepts connections on the retired plain-HTTP port (A-20). */
  legacyClosed(): Promise<boolean>;
  /** Read-only SQL over SSH. */
  preDeploySession(): Promise<PreDeploySession>;
  /** Read-only SQL over SSH. */
  authors(): Promise<Authors>;
  /** One HTTPS request pinned to the deployed certificate. */
  probe(request: Probe): Promise<ProbeResult>;
  openBrowser(): Promise<RemoteBrowser>;
  instance(): Promise<ServiceInstance>;
  /** `npm run remote -- restart`: recreates the units and waits for health. */
  restart(): Promise<void>;
  /** `npm run remote -- db stop` and `db up` (Flow 5). */
  dbStop(): Promise<void>;
  dbUp(): Promise<void>;
  /** The unit's recent journal lines, sanitized (session IDs and codes stay). */
  journal(): Promise<string[]>;
  codeWord(): string;
  print(line: string): void;
  /** Values that must never reach the output (the cookie, the form token); kept for failureLine. */
  secret(value: string): void;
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
  preDeploy: string;
  sessions: number;
  login: string;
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
const pathOf = (url: string) => new URL(url).pathname;
const redirectsToSignin = (result: ProbeResult) => result.status === 303 && result.location === "/signin";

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
 * Flow 4 (v0.4): pinned health, the retired plain-HTTP port closed, a signed-out request sent to
 * /signin, sign-in through the stand-in, every session's author the owner (read-only SQL), the
 * newest pre-v0.4 code-word session resumed with its moved Copilot home, a real reply that is asked
 * to remember a new word, a restart after which the same cookie still signs in and the history is
 * the same, and a follow-up whose reply alone must contain the word. Flow 5: with c1-pg stopped a
 * reply still arrives, /healthz answers, the failed save is logged and the instance is unchanged;
 * after `db up` the next message's save catches up, and a restart reloads the same history. Then a
 * forged sign-out is refused, Sign out works and the old cookie no longer signs in. Always closes
 * Edge; settles pending controls and brings c1-pg back before leaving the service healthy.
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

  if (!(await step(ops.healthy()))) throw new Failure(`${SERVICE_URL} is not healthy with the deployed certificate; run npm run deploy or npm run remote -- restart first`);
  if (!(await step(ops.legacyClosed()))) throw new Failure(`${SERVICE_HOST}:${LEGACY_PORT} still accepts connections; v0.4 serves HTTPS only`);
  ops.print(`test:remote: ${SERVICE_URL}/healthz 200 with the deployed certificate; ${SERVICE_HOST}:${LEGACY_PORT} is closed`);
  const old = await step(ops.preDeploySession());
  const word = ops.codeWord();
  const first = rememberPrompt(word);
  if (RECALL_PROMPT.toLowerCase().includes(word.toLowerCase()) || word === old.word) throw new Failure("the code word is not new");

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
    const anonymous = await step(ops.probe({ method: "GET", path: "/" }));
    if (!redirectsToSignin(anonymous)) throw new Failure(`a signed-out GET / answered ${anonymous.status}, not a redirect to /signin`);
    ops.print("test:remote: a signed-out GET / is sent to /signin (303)");

    browser = await step(ops.openBrowser());
    const page = browser.page;
    const cookie = async (): Promise<string> => {
      const value = await step(browser!.sessionCookie());
      ops.secret(value);
      return value;
    };
    /** Reloads the session after a restart and returns its history, which must need no new sign-in. */
    const reloadSession = async (sessionUrl: string): Promise<ShownMessage[]> => {
      const reloaded = await step(page.reload());
      if (reloaded.signin || !reloaded.app) throw new Failure("the browser had to sign in again after the restart");
      if (reloaded.url !== sessionUrl || reloaded.status !== 200) throw new Failure("the session link did not load after the restart");
      return (await step(page.history())).messages;
    };
    const turn = async (prompt: string, before: number, what: string): Promise<string> =>
      replyOf(await step(turnMessages(page, before, what, timeoutMs, pollMs)), prompt, what);

    const unsigned = await step(page.open(`${SERVICE_URL}/`));
    if (!unsigned.signin || unsigned.app || pathOf(unsigned.url) !== "/signin") throw new Failure("a new browser was not sent to the sign-in page");
    const signed = await step(page.signIn());
    if (signed.signin || !signed.app || pathOf(signed.url) !== "/") throw new Failure("signing in through the OAuth stand-in did not reach the app");
    const login = await step(page.login());
    if ((await cookie()) === "") throw new Failure("the browser has no session cookie after signing in");
    ops.print(`test:remote: signed in through the OAuth stand-in as ${login}`);

    // A-19: every session belongs to the owner, and the owner sees all of them.
    const authors = await step(ops.authors());
    if (authors.ownerLogin === "" || authors.ownerLogin !== login) throw new Failure(`the page shows the login ${login}, the owner's stored login is ${authors.ownerLogin || "missing"}`);
    const foreign = authors.sessions.filter((s) => s.author !== OWNER_GITHUB_ID);
    if (foreign.length > 0) throw new Failure(`${foreign.length} session(s) are not authored by the owner ${OWNER_GITHUB_ID}, such as ${short(foreign[0]?.id ?? "")}`);
    const listed = new Set(await step(page.sessionIds()));
    const unlisted = authors.sessions.find((s) => !listed.has(s.id));
    if (unlisted) throw new Failure(`session ${short(unlisted.id)} is in the database but not listed for the owner`);
    ops.print(`test:remote: all ${authors.sessions.length} sessions are authored by the owner ${OWNER_GITHUB_ID} (read-only SQL) and listed`);

    // The newest pre-v0.4 code-word session resumes with the moved Copilot home.
    const opened = await step(page.open(`${SERVICE_URL}/sessions/${old.id}`));
    if (!opened.app || opened.status !== 200) throw new Failure(`the pre-deploy session ${short(old.id)} did not open`);
    const oldShown = (await step(page.history())).messages.length;
    if (oldShown !== old.messages) throw new Failure(`the pre-deploy session ${short(old.id)} shows ${oldShown} messages, the database has ${old.messages}`);
    await step(page.reply(RECALL_PROMPT));
    const oldRecall = await turn(RECALL_PROMPT, oldShown, "the pre-deploy session's reply");
    if (!oldRecall.toLowerCase().includes(old.word.toLowerCase())) throw new Failure(`the pre-deploy session ${short(old.id)} did not recall its code word`);
    ops.print(`test:remote: the pre-deploy session ${short(old.id)} (${oldShown} messages) resumed and recalled its code word`);

    const sessionUrl = await step(page.startSession(first));
    const sessionId = pathOf(sessionUrl).split("/").at(-1) ?? "";
    const reply = await turn(first, 0, "the first reply");
    ops.print(`test:remote: real reply with the owner's token (${reply.length} characters) in ${pathOf(sessionUrl)}`);
    const kept = (await step(page.history())).messages;
    const cookieBefore = await cookie();

    const { before, after } = await restart();
    ops.print(`test:remote: ${UNIT} restarted, instance ${short(before.invocation)} -> ${short(after.invocation)}`);
    const shown = await reloadSession(sessionUrl);
    if (JSON.stringify(shown) !== JSON.stringify(kept)) throw new Failure("the history after the restart differs from the history before it");
    if ((await cookie()) !== cookieBefore) throw new Failure("the session cookie changed across the restart");
    ops.print(`test:remote: the same ${shown.length} messages after the restart, still signed in with the same cookie`);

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

    // A-01: a cross-site or token-less sign-out is refused; the real one ends this browser's session.
    const signedInCookie = await cookie();
    const formToken = await step(page.formToken());
    ops.secret(formToken);
    if (formToken === "") throw new Failure("the page has no sign-out form token");
    const crossSite = await step(ops.probe({ method: "POST", path: "/signout", cookie: signedInCookie, origin: FOREIGN_ORIGIN, form: { form_token: formToken } }));
    const tokenless = await step(ops.probe({ method: "POST", path: "/signout", cookie: signedInCookie, origin: SERVICE_URL, form: {} }));
    if (crossSite.status !== 403 || tokenless.status !== 403) {
      throw new Failure(`a forged sign-out answered ${crossSite.status} (cross-site) and ${tokenless.status} (no form token), not 403`);
    }
    const still = await step(ops.probe({ method: "GET", path: "/", cookie: signedInCookie }));
    if (still.status !== 200) throw new Failure(`after the refused sign-outs GET / answered ${still.status}, not 200`);
    ops.print("test:remote: a cross-site sign-out and one without the form token were refused (403); still signed in");
    const out = await step(page.signOut());
    if (!out.signin || pathOf(out.url) !== "/signin") throw new Failure("Sign out did not land on the sign-in page");
    const replayed = await step(ops.probe({ method: "GET", path: "/", cookie: signedInCookie }));
    if (!redirectsToSignin(replayed)) throw new Failure(`the signed-out cookie still answered ${replayed.status} on GET /, not a redirect to /signin`);
    ops.print("test:remote: Sign out worked; the old cookie is sent to /signin");
    return {
      word,
      sessionUrl,
      before: before.invocation,
      after: after.invocation,
      messages: final.length,
      preDeploy: old.id,
      sessions: authors.sessions.length,
      login,
    };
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
