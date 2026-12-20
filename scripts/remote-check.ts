// `npm run test:remote` and `npm run remote -- signin` (Flows 4–5, A-11/A-12/A-13, A-19/A-20, A-29):
// the remote check and the device-flow sign-in as ordered steps over a service and browser
// interface, so their order, verdicts and clean-up can be tested offline, plus the operator-only
// file that keeps the saved sign-in on this machine. The real steps (SSH, systemd, headless Edge,
// pinned HTTPS) are in test-remote.ts and remote.ts. Independent of src/: node: built-ins and
// scripts/ only.
import { execFile } from "node:child_process";
import { randomInt } from "node:crypto";
import { lstat, mkdir, readFile, rename, rm, writeFile, chmod } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { promisify } from "node:util";
import { sanitizeLines } from "./release.ts";
import {
  ARENA_REPOSITORY,
  DB_CONTAINER,
  DEV_PREFIX,
  Failure,
  HOST_USER,
  LEGACY_PORT,
  OWNER_GITHUB_ID,
  SERVICE_HOST,
  SERVICE_URL,
  STANDIN_PORT,
  UNIT,
} from "./ubuntu.ts";
import type { Probe, ProbeResult } from "./ubuntu.ts";

/** Every prompt of the check starts with this, so its sessions are easy to tell apart (Flow 4). */
export const PROMPT_PREFIX = "[test:remote]";
/** C-03's resume notice: the follow-up started a fresh SDK conversation. */
export const RESUME_NOTICE = "Earlier context was not available after the restart. This reply starts a new conversation.";
/** How long one real reply may take; the adapter gives up on a stalled turn after 90 s. */
export const TURN_TIMEOUT_MS = 4 * 60 * 1000;
/** A site that is not Archon-Lite, for the forged cross-site sign-out (A-01). */
export const FOREIGN_ORIGIN = "https://attacker.example";
/** The ports v0.4 and v0.5 retired: the plain-HTTP app and the OAuth stand-in (A-20, A-29). */
export const RETIRED_PORTS = [LEGACY_PORT, STANDIN_PORT] as const;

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
/** A session without a repository has no tools (C-13): asking for files must show no tool entry. */
export const CHAT_ONLY_PROMPT = `${PROMPT_PREFIX} List the files in the current directory, if you can.`;
/** Flow 4's repository work: two files written, the arena's tests run in a dev container, one local commit. */
export const REPOSITORY_PROMPT =
  `${PROMPT_PREFIX} In this repository, add c1-multiply.js exporting multiply(a, b) (CommonJS: module.exports = { multiply }) ` +
  `and c1-multiply.test.js that tests it with node:test and node:assert. Then run npm test with run_command, ` +
  `and once it passes commit both files with git_commit and the message "Add multiply". Reply with one short sentence.`;
/** After the restart: a new dev container run in the resumed conversation, whose reply names the function. */
export const REPOSITORY_FOLLOW_UP = `${PROMPT_PREFIX} Run npm test again with run_command, then tell me the name of the function that c1-multiply.js exports.`;
/** The files the repository prompt asks for, checked in the commit over SSH. */
export const REPOSITORY_FILES = ["c1-multiply.js", "c1-multiply.test.js"] as const;
/** How long the journal may take to show the failed save after the outage reply. */
export const LOG_WAIT_MS = 20 * 1000;
/** How long the owner has to enter the device code on GitHub (C-10); there is no retry. */
export const SIGNIN_WAIT_MS = 15 * 60 * 1000;
/** GitHub's device page, the only link the device page may show (C-10). */
export const DEVICE_URL = "https://github.com/login/device";
const USER_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

/** Where `npm run remote -- signin` keeps the deployed server's session cookie: this machine only, git-ignored. */
export const REMOTE_SESSION_FILE = resolve(import.meta.dirname, "..", "data", "remote-session");
const SHOWN_SESSION_FILE = "data/remote-session";
/** A `__Host-archon_session` value: 32 random bytes as base64url. */
export const SESSION_COOKIE_VALUE = /^[A-Za-z0-9_-]{43}$/;
const SIGN_IN_AGAIN = "run npm run remote -- signin";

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
  role: "user" | "assistant" | "notice" | "tool";
  /** A message's text, or a tool entry's literal output. */
  text: string;
  /** A tool entry's tool name, such as run_command. */
  tool?: string;
  /** A tool entry's status: ok, failed, refused, interrupted or running (C-02). */
  status?: string;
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

/** One tab of the disposable headless Edge, signed in with the saved cookie. */
export interface RemotePage {
  open(url: string): Promise<PageState>;
  /** The login shown in the account menu, or "". */
  login(): Promise<string>;
  /** The anti-forgery token of the shown page's sign-out form (memory only). */
  formToken(): Promise<string>;
  /** The session IDs linked in the sidebar of the current page. */
  sessionIds(): Promise<string[]>;
  /** Starts a session with the New session form, with a repository if given; resolves with the session page's URL. */
  startSession(prompt: string, repository?: string): Promise<string>;
  /** The repository and branch in the session page's header, or null when it shows none. */
  repository(): Promise<{ repository: string; branch: string } | null>;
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

/** One request outside the browser (pinned to the deployed certificate), never following redirects. */
export type { Probe, ProbeResult } from "./ubuntu.ts";

export interface ServiceInstance {
  active: string;
  /** systemd's InvocationID: new for every start of the unit. */
  invocation: string;
}

/** A repository session's workspace on the host, read over SSH (C-12, C-13, A-28). */
export interface RepositoryEvidence {
  /** The worktree's checked-out branch. */
  branch: string;
  /** Commits on HEAD that no remote-tracking ref has. */
  ahead: number;
  /** HEAD's `name <email>`. */
  author: string;
  /** Which of REPOSITORY_FILES HEAD's tree holds. */
  files: string[];
  /** archon/ refs under refs/remotes, and archon/<short-id> branches on GitHub itself. */
  remoteRefs: number;
  pushed: number;
  /** The worktree's owner, and how many files in it or its git dir anyone else owns. */
  owner: string;
  foreign: number;
}

/** The fresh, limited `c1-dc-<short-id>-verify` rerun of the worktree's `npm test` (C-14). */
export interface Verification {
  exit: number;
  pass: number;
  fail: number;
}

/** Token-shaped matches, counted only (A-05, A-29). */
export interface TokenCounts {
  gitdir: number;
  /** In every object of the git dir, decompressed. */
  objects: number;
  worktree: number;
  journal: number;
}

/** The service, the host and this machine as the remote check sees them. */
export interface RemoteCheckOps {
  /** GET /healthz over HTTPS, trusting only the deployed certificate. */
  healthy(): Promise<boolean>;
  /** Which of RETIRED_PORTS still accept connections on the LAN address (A-20, A-29). */
  retiredOpen(): Promise<number[]>;
  /** The cookie `npm run remote -- signin` saved; a one-line Failure naming it when missing or unsafe. */
  savedSession(): Promise<string>;
  /** Deletes the saved sign-in after a real sign-out. */
  forgetSession(): Promise<void>;
  /** Read-only SQL over SSH. */
  preDeploySession(): Promise<PreDeploySession>;
  /** Read-only SQL over SSH. */
  authors(): Promise<Authors>;
  /** One HTTPS request pinned to the deployed certificate. */
  probe(request: Probe): Promise<ProbeResult>;
  /** Headless Edge in a fresh disposable profile holding only this session cookie. */
  openBrowser(cookie: string): Promise<RemoteBrowser>;
  /** The session's branch, commit, files, remote refs and ownership on the host (read-only). */
  repository(sessionId: string): Promise<RepositoryEvidence>;
  /** Reruns `npm test` in the session's worktree in `c1-dc-<short-id>-verify`, removed afterwards. */
  verify(sessionId: string): Promise<Verification>;
  /** Removes `c1-dc-<short-id>-verify` if it is still there. */
  removeVerifyContainer(sessionId: string): Promise<void>;
  /** Every container named c1-dc-*, running or not. */
  devContainers(): Promise<string[]>;
  /** Token-shaped matches in the session's git dir and worktree and in the unit's journal. */
  tokenScan(sessionId: string): Promise<TokenCounts>;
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
  /** `npm run test:remote -- --sign-out`: end the saved sign-in last and delete it. */
  signOut?: boolean;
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
  /** The repository session and its local commits. */
  repositorySession: string;
  commits: number;
  /** Passing tests in the verification container. */
  verified: number;
  signedOut: boolean;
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
const idOf = (url: string) => pathOf(url).split("/").at(-1) ?? "";
const redirectsToSignin = (result: ProbeResult) => result.status === 303 && result.location === "/signin";

/** Each group needs one tool entry of that kind with status ok (C-02, C-13). */
function requireTools(added: ShownMessage[], groups: readonly (readonly string[])[], what: string): void {
  for (const names of groups) {
    if (!added.some((m) => m.role === "tool" && m.status === "ok" && names.includes(m.tool ?? ""))) {
      throw new Failure(`${what} showed no successful ${names.join(" or ")} entry`);
    }
  }
}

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
 * Flow 4 (v0.5): pinned health, the retired ports closed, the saved sign-in accepted (never a new
 * device flow), a signed-out request sent to /signin, the saved cookie reaching the app in a fresh
 * Edge profile, every session's author the owner (read-only SQL), the newest pre-v0.4 code-word
 * session resumed, a chat-only session without tool entries, a real reply asked to remember a new
 * word, and a repository session on the arena repository whose tool entries write, test and commit;
 * over SSH its local commit by the owner, nothing pushed, `copilot-dev` ownership, a fresh limited
 * verification container passing `npm test`, no c1-dc-* container left and no token-shaped text.
 * After a restart the same cookie and history, the word recalled, and a new dev container run in the
 * resumed repository conversation. Flow 5: with c1-pg stopped a reply still arrives, /healthz
 * answers, the failed save is logged and the instance is unchanged; after `db up` the next save
 * catches up and a restart reloads the same history. A forged sign-out is always refused; the real
 * one runs last only when asked. Always closes Edge; settles pending controls, brings c1-pg back,
 * leaves the service healthy and removes the verification container.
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
  const open = await step(ops.retiredOpen());
  if (open.length > 0) {
    throw new Failure(`${open.map((port) => `${SERVICE_HOST}:${port}`).join(" and ")} ${open.length === 1 ? "still accepts" : "still accept"} connections; v0.5 serves HTTPS on ${SERVICE_URL} only`);
  }
  ops.print(`test:remote: ${SERVICE_URL}/healthz 200 with the deployed certificate; ${RETIRED_PORTS.map((port) => `${SERVICE_HOST}:${port}`).join(" and ")} are closed`);
  const saved = await step(ops.savedSession());
  ops.secret(saved);
  const accepted = await step(ops.probe({ method: "GET", path: "/", cookie: saved }));
  if (redirectsToSignin(accepted)) throw new Failure(`the saved sign-in in ${SHOWN_SESSION_FILE} was rejected by the server; ${SIGN_IN_AGAIN}`);
  if (accepted.status !== 200) throw new Failure(`GET / with the saved sign-in answered ${accepted.status}, not 200`);
  ops.print(`test:remote: the saved sign-in in ${SHOWN_SESSION_FILE} is accepted (GET / 200)`);
  const old = await step(ops.preDeploySession());
  const word = ops.codeWord();
  const first = rememberPrompt(word);
  if (RECALL_PROMPT.toLowerCase().includes(word.toLowerCase()) || word === old.word) throw new Failure("the code word is not new");

  let restarting: Promise<void> | undefined;
  /** The latest database control; resolves to whether c1-pg is up afterwards. */
  let dbControl: Promise<boolean> | undefined;
  let browser: RemoteBrowser | undefined;
  /** The session whose verification container may exist, and its run. */
  let verifying: { id: string; run: Promise<Verification> } | undefined;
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
  /** No c1-dc-* container of any state is left on the host (C-14, A-13). */
  const noDevContainers = async (what: string): Promise<void> => {
    const left = await step(ops.devContainers());
    if (left.length > 0) throw new Failure(`${left.length} ${DEV_PREFIX}* container(s) left on the host after ${what}, such as ${left[0]}`);
  };
  try {
    const anonymous = await step(ops.probe({ method: "GET", path: "/" }));
    if (!redirectsToSignin(anonymous)) throw new Failure(`a signed-out GET / answered ${anonymous.status}, not a redirect to /signin`);
    ops.print("test:remote: a signed-out GET / is sent to /signin (303)");

    browser = await step(ops.openBrowser(saved));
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
    const finished = async (prompt: string, before: number, what: string, limitMs = timeoutMs): Promise<ShownMessage[]> => {
      const added = await step(turnMessages(page, before, what, limitMs, pollMs));
      replyOf(added, prompt, what);
      return added;
    };
    const turn = async (prompt: string, before: number, what: string): Promise<string> => replyOf(await finished(prompt, before, what), prompt, what);
    /** A chat-only turn: a reply and no tool entry (C-13). */
    const chatTurn = async (prompt: string, before: number, what: string): Promise<string> => {
      const added = await finished(prompt, before, what);
      const tool = added.find((m) => m.role === "tool");
      if (tool) throw new Failure(`${what} showed a ${tool.tool ?? "tool"} entry in a session without a repository`);
      return replyOf(added, prompt, what);
    };

    const home = await step(page.open(`${SERVICE_URL}/`));
    if (home.signin || !home.app || pathOf(home.url) !== "/") throw new Failure(`the saved sign-in did not reach the app in a fresh Edge profile; ${SIGN_IN_AGAIN}`);
    const login = await step(page.login());
    if ((await cookie()) !== saved) throw new Failure("the fresh Edge profile does not hold the saved session cookie");
    ops.print(`test:remote: the saved sign-in reached the app in a fresh Edge profile as ${login}`);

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

    // C-13: without a repository there are no tools, even when asked for files.
    const chatUrl = await step(page.startSession(CHAT_ONLY_PROMPT));
    if ((await step(page.repository())) !== null) throw new Failure("the chat-only session shows a repository");
    await chatTurn(CHAT_ONLY_PROMPT, 0, "the chat-only reply");
    ops.print(`test:remote: the chat-only session ${short(idOf(chatUrl))} replied with no tool entry`);

    const sessionUrl = await step(page.startSession(first));
    const sessionId = idOf(sessionUrl);
    const reply = await chatTurn(first, 0, "the first reply");
    ops.print(`test:remote: real reply with the owner's token (${reply.length} characters) in ${pathOf(sessionUrl)}`);
    const kept = (await step(page.history())).messages;
    const cookieBefore = await cookie();

    // Flow 4's repository work (C-12–C-14): tool entries, then the host's own evidence.
    const repositoryUrl = await step(page.startSession(REPOSITORY_PROMPT, ARENA_REPOSITORY));
    const repositoryId = idOf(repositoryUrl);
    const branch = `archon/${short(repositoryId)}`;
    const header = await step(page.repository());
    if (header?.repository !== ARENA_REPOSITORY || header.branch !== branch) throw new Failure(`the repository session does not show ${ARENA_REPOSITORY} on ${branch}`);
    const work = await finished(REPOSITORY_PROMPT, 0, "the repository reply", 2 * timeoutMs);
    requireTools(work, [["write_file", "edit_file"], ["run_command"], ["git_commit"]], "the repository reply");
    const tools = work.filter((m) => m.role === "tool");
    ops.print(`test:remote: the repository session ${short(repositoryId)} on ${ARENA_REPOSITORY} showed ${tools.length} tool entries: ${[...new Set(tools.map((m) => `${m.tool} ${m.status}`))].join(", ")}`);
    const evidence = await step(ops.repository(repositoryId));
    const author = `${login} <${OWNER_GITHUB_ID}+${login}@users.noreply.github.com>`;
    if (evidence.branch !== branch) throw new Failure(`the worktree is on ${evidence.branch || "no branch"}, not ${branch}`);
    if (evidence.ahead < 1) throw new Failure(`no local commit on ${branch}: the repository session did not commit`);
    if (evidence.author !== author) throw new Failure(`the commit on ${branch} is by ${evidence.author}, not ${author}`);
    const missing = REPOSITORY_FILES.filter((f) => !evidence.files.includes(f));
    if (missing.length > 0) throw new Failure(`the commit on ${branch} does not hold ${missing.join(" and ")}`);
    if (evidence.remoteRefs > 0 || evidence.pushed > 0) throw new Failure(`${branch} was pushed (${evidence.remoteRefs} remote-tracking, ${evidence.pushed} on GitHub); v0.5 only commits locally`);
    if (evidence.owner !== HOST_USER || evidence.foreign > 0) throw new Failure(`the workspace is owned by ${evidence.owner} with ${evidence.foreign} files owned by others, not by ${HOST_USER} alone`);
    ops.print(`test:remote: over SSH: ${evidence.ahead} local commit(s) on ${branch} by ${author} with ${REPOSITORY_FILES.join(" and ")}, nothing pushed, owned by ${HOST_USER}`);
    verifying = { id: repositoryId, run: ops.verify(repositoryId) };
    const verification = await step(verifying.run);
    // The run's own trap removed the container; the listing below confirms it.
    verifying = undefined;
    if (verification.exit !== 0 || verification.fail !== 0 || verification.pass < 2) {
      throw new Failure(
        `npm test in ${DEV_PREFIX}${short(repositoryId)}-verify did not pass: exit ${verification.exit}, ${verification.pass} passed, ${verification.fail} failed`,
      );
    }
    await noDevContainers("the verification");
    const tokens = await step(ops.tokenScan(repositoryId));
    const leaks = Object.entries(tokens).filter(([, count]) => count !== 0);
    if (leaks.length > 0) throw new Failure(`token-shaped text found (counts only): ${leaks.map(([where, count]) => `${where} ${count}`).join(", ")}`);
    ops.print(
      `test:remote: ${DEV_PREFIX}${short(repositoryId)}-verify passed npm test (${verification.pass} passed, 0 failed) with the fixed limits and is gone; no ${DEV_PREFIX}* container left; 0 token-shaped matches in the git dir, its objects, the worktree and the journal`,
    );

    const { before, after } = await restart();
    ops.print(`test:remote: ${UNIT} restarted, instance ${short(before.invocation)} -> ${short(after.invocation)}`);
    await step(page.open(sessionUrl));
    const shown = await reloadSession(sessionUrl);
    if (JSON.stringify(shown) !== JSON.stringify(kept)) throw new Failure("the history after the restart differs from the history before it");
    if ((await cookie()) !== cookieBefore) throw new Failure("the session cookie changed across the restart");
    ops.print(`test:remote: the same ${shown.length} messages after the restart, still signed in with the same cookie`);

    await step(page.reply(RECALL_PROMPT));
    const recall = await turn(RECALL_PROMPT, shown.length, "the follow-up reply");
    if (!recall.toLowerCase().includes(word.toLowerCase())) throw new Failure("the follow-up reply did not contain the code word");
    ops.print("test:remote: the follow-up reply recalled the code word");

    // The resumed repository conversation runs a new dev container after the restart.
    const reopened = await step(page.open(repositoryUrl));
    if (!reopened.app || reopened.status !== 200) throw new Failure("the repository session did not open after the restart");
    const ranBefore = (await step(page.history())).messages.length;
    await step(page.reply(REPOSITORY_FOLLOW_UP));
    const resumed = await finished(REPOSITORY_FOLLOW_UP, ranBefore, "the repository follow-up", 2 * timeoutMs);
    requireTools(resumed, [["run_command"]], "the repository follow-up");
    if (!replyOf(resumed, REPOSITORY_FOLLOW_UP, "the repository follow-up").toLowerCase().includes("multiply")) {
      throw new Failure("the repository follow-up did not name multiply");
    }
    await noDevContainers("the repository follow-up");
    ops.print("test:remote: after the restart the repository session ran npm test in a new dev container and named multiply; no container left");
    await step(page.open(sessionUrl));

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

    // A-01: a cross-site or token-less sign-out is always refused.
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
    if (options.signOut) {
      // Last: the real sign-out ends the saved sign-in, so it is deleted here.
      const out = await step(page.signOut());
      if (!out.signin || pathOf(out.url) !== "/signin") throw new Failure("Sign out did not land on the sign-in page");
      const replayed = await step(ops.probe({ method: "GET", path: "/", cookie: signedInCookie }));
      if (!redirectsToSignin(replayed)) throw new Failure(`the signed-out cookie still answered ${replayed.status} on GET /, not a redirect to /signin`);
      await step(ops.forgetSession());
      ops.print(`test:remote: Sign out worked; the old cookie is sent to /signin and ${SHOWN_SESSION_FILE} is deleted`);
    } else {
      ops.print("test:remote: real sign-out not run (npm run test:remote -- --sign-out runs it last and deletes the saved sign-in)");
    }
    return {
      word,
      sessionUrl,
      before: before.invocation,
      after: after.invocation,
      messages: final.length,
      preDeploy: old.id,
      sessions: authors.sessions.length,
      login,
      repositorySession: repositoryId,
      commits: evidence.ahead,
      verified: verification.pass,
      signedOut: options.signOut === true,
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
    // Then the check's own container, whether or not its run finished.
    if (verifying && !(await removeVerification(ops, verifying))) {
      problems.push(`${DEV_PREFIX}${short(verifying.id)}-verify could not be removed; run npm run remote -- status and remove it`);
    }
    if (problems.length > 0) {
      const earlier = primary === undefined ? "" : `${reasonOf(primary)}; `;
      // Replaces the earlier failure on purpose: the operator must act on the host first.
      throw new Failure(`${earlier}${problems.join("; ")}`);
    }
  }
}

/** Removes the verification container (its run then ends) and waits for the run to settle. */
async function removeVerification(ops: RemoteCheckOps, verifying: { id: string; run: Promise<Verification> }): Promise<boolean> {
  try {
    await ops.removeVerifyContainer(verifying.id);
    return true;
  } catch {
    return false;
  } finally {
    await verifying.run.catch(() => undefined);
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
export function failureLine(error: unknown, secrets: readonly string[] = [], label = "test:remote"): string {
  let line = reasonOf(error);
  for (const secret of secrets) if (secret !== "") line = line.split(secret).join("[redacted]");
  return `${label} FAILED — ${sanitizeLines(line, 1)[0] ?? "unknown failure"}`;
}

/** The device page as `npm run remote -- signin` sees it in a fresh disposable Edge profile. */
export interface SignInBrowser {
  /** Opens /signin and presses Sign in with GitHub; the device page's link and code. */
  startDeviceFlow(): Promise<{ verificationUri: string; userCode: string }>;
  /** Waits for the device page to reach the app, show a refusal, or neither within the time. */
  waitForApp(timeoutMs: number): Promise<"app" | "refused" | "timeout">;
  /** The login shown in the account menu, or "". */
  login(): Promise<string>;
  /** The browser-session cookie's value, or "" (memory only; never printed). */
  sessionCookie(): Promise<string>;
  close(): Promise<void>;
}

export interface SignInOps {
  healthy(): Promise<boolean>;
  /** The saved sign-in (loadRemoteSession); rejects when there is none usable. */
  savedSession(): Promise<string>;
  openBrowser(): Promise<SignInBrowser>;
  probe(request: Probe): Promise<ProbeResult>;
  /** saveRemoteSession: operator-only before the value is written. */
  save(value: string): Promise<void>;
  print(line: string): void;
  secret(value: string): void;
}

/**
 * `npm run remote -- signin [--force]` (Flow 4, C-10). The shared OAuth app keeps few tokens per
 * user, so a saved sign-in the server still accepts (GET / 200) is reused and no device flow
 * starts; only a missing or rejected one (or `--force`) starts one. Then it prints only GitHub's
 * device page and the user code, waits once for the owner (no retry), checks the new cookie on
 * GET / and saves it operator-only; the cookie is never printed. Always closes Edge.
 */
export async function runSignIn(ops: SignInOps, options: { waitMs?: number; force?: boolean } = {}): Promise<{ login: string; reused: boolean }> {
  const waitMs = options.waitMs ?? SIGNIN_WAIT_MS;
  if (!(await ops.healthy())) throw new Failure(`${SERVICE_URL} is not healthy with the deployed certificate; run npm run deploy first`);
  if (!options.force) {
    const saved = await ops.savedSession().catch(() => undefined);
    if (saved !== undefined) {
      ops.secret(saved);
      const check = await ops.probe({ method: "GET", path: "/", cookie: saved });
      if (check.status === 200) {
        ops.print(`remote: the saved sign-in in ${SHOWN_SESSION_FILE} still works (GET / 200); no new device flow (npm run remote -- signin --force starts one anyway)`);
        return { login: "", reused: true };
      }
      if (!redirectsToSignin(check)) throw new Failure(`GET / with the saved sign-in answered ${check.status}; no device flow was started`);
      ops.print(`remote: the server no longer accepts the saved sign-in in ${SHOWN_SESSION_FILE}; starting a new device sign-in`);
    }
  }
  const browser = await ops.openBrowser();
  try {
    const device = await browser.startDeviceFlow();
    if (!USER_CODE.test(device.userCode)) throw new Failure("the device page showed no user code; nothing was saved");
    ops.secret(device.userCode);
    if (device.verificationUri !== DEVICE_URL) throw new Failure(`the device page does not link to ${DEVICE_URL}; nothing was saved`);
    ops.print(`remote: open ${DEVICE_URL} and enter the code ${device.userCode} as the owner within ${Math.round(waitMs / 60000)} minutes`);
    const outcome = await browser.waitForApp(waitMs);
    if (outcome === "refused") throw new Failure(`the sign-in was refused or expired; nothing was saved; ${SIGN_IN_AGAIN} to try again`);
    if (outcome === "timeout") throw new Failure(`the code was not entered within ${Math.round(waitMs / 60000)} minutes; nothing was saved; ${SIGN_IN_AGAIN} to try again`);
    const login = await browser.login();
    const cookie = await browser.sessionCookie();
    ops.secret(cookie);
    if (!SESSION_COOKIE_VALUE.test(cookie)) throw new Failure("the browser has no session cookie after signing in; nothing was saved");
    const check = await ops.probe({ method: "GET", path: "/", cookie });
    if (check.status !== 200) throw new Failure(`GET / with the new session cookie answered ${check.status}, not 200; nothing was saved`);
    await ops.save(cookie);
    ops.print(`remote: signed in as ${login}; the session cookie is saved in ${SHOWN_SESSION_FILE}, readable by this account only, and never printed`);
    return { login, reused: false };
  } finally {
    await browser.close().catch(() => ops.print("remote: warning: Edge did not close cleanly"));
  }
}

const run = promisify(execFile);
const TOOL_TIMEOUT_MS = 15_000;

/**
 * Whether `icacls <file>` output gives access to `user` alone: the file's block lists at least
 * one entry and every entry names that account (any letter case), inherited or not.
 */
export function operatorOnlyAcl(output: string, file: string, user: string): boolean {
  const lines = output.replace(/\r/g, "").split("\n");
  const first = lines[0] ?? "";
  if (user === "" || !first.toLowerCase().startsWith(`${file.toLowerCase()} `)) return false;
  const entries = [first.slice(file.length + 1)];
  for (const line of lines.slice(1)) {
    if (line.trim() === "") break;
    entries.push(line);
  }
  return entries.every((entry) => {
    const at = entry.indexOf(":(");
    return at > 0 && entry.slice(0, at).trim().toLowerCase() === user.toLowerCase();
  });
}

async function whoami(): Promise<string> {
  return (await run("whoami", [], { windowsHide: true, timeout: TOOL_TIMEOUT_MS })).stdout.trim();
}

/** Windows: this account's full control only, nothing inherited (icacls, no shell). Elsewhere: 0600. */
async function restrictToOperator(file: string): Promise<void> {
  if (process.platform === "win32") {
    await run("icacls", [file, "/inheritance:r", "/grant:r", `${await whoami()}:(F)`], { windowsHide: true, timeout: TOOL_TIMEOUT_MS });
  } else {
    await chmod(file, 0o600);
  }
}

/** A regular file this account alone can open: the effective ACL on Windows, mode 0600 and owner elsewhere. */
export async function isOperatorOnly(file: string): Promise<boolean> {
  const info = await lstat(file);
  if (!info.isFile()) return false;
  if (process.platform === "win32") {
    const { stdout } = await run("icacls", [file], { windowsHide: true, timeout: TOOL_TIMEOUT_MS });
    return operatorOnlyAcl(stdout, file, await whoami());
  }
  return (info.mode & 0o077) === 0 && info.uid === process.getuid?.();
}

export interface SessionFileOptions {
  /** Default REMOTE_SESSION_FILE. */
  file?: string;
  restrict?: (file: string) => Promise<void>;
  operatorOnly?: (file: string) => Promise<boolean>;
}

/**
 * Saves the session cookie operator-only: an empty 0600 placeholder is restricted and checked
 * before the value is written, then renamed into place and checked again. Anything else removes
 * the placeholder and saves nothing.
 */
export async function saveRemoteSession(value: string, options: SessionFileOptions = {}): Promise<void> {
  const file = options.file ?? REMOTE_SESSION_FILE;
  const restrict = options.restrict ?? restrictToOperator;
  const operatorOnly = options.operatorOnly ?? isOperatorOnly;
  if (!SESSION_COOKIE_VALUE.test(value)) throw new Failure("the session cookie has an unexpected shape; nothing was saved");
  const placeholder = `${file}.new`;
  const refused = new Failure(`${SHOWN_SESSION_FILE} could not be made readable by this account only; nothing was saved`);
  try {
    await mkdir(dirname(file), { recursive: true });
    await rm(placeholder, { force: true });
    await writeFile(placeholder, "", { flag: "wx", mode: 0o600 });
    await restrict(placeholder);
    if (!(await operatorOnly(placeholder))) throw refused;
    await writeFile(placeholder, `${value}\n`, { flag: "r+" });
    await rename(placeholder, file);
    if (!(await operatorOnly(file))) {
      await rm(file, { force: true });
      throw refused;
    }
  } catch (error) {
    await rm(placeholder, { force: true }).catch(() => undefined);
    throw error instanceof Failure ? error : new Failure(`could not save ${SHOWN_SESSION_FILE}; nothing was saved`);
  }
}

/** The saved session cookie; one line naming `npm run remote -- signin` when it is missing, unsafe or malformed. */
export async function loadRemoteSession(options: SessionFileOptions = {}): Promise<string> {
  const file = options.file ?? REMOTE_SESSION_FILE;
  try {
    await lstat(file);
  } catch {
    throw new Failure(`no saved sign-in in ${SHOWN_SESSION_FILE}; ${SIGN_IN_AGAIN} first`);
  }
  if (!(await (options.operatorOnly ?? isOperatorOnly)(file).catch(() => false))) {
    throw new Failure(`${SHOWN_SESSION_FILE} is readable by other accounts or is not a file; delete it and ${SIGN_IN_AGAIN}`);
  }
  const value = (await readFile(file, "utf8").catch(() => "")).trim();
  if (!SESSION_COOKIE_VALUE.test(value)) throw new Failure(`${SHOWN_SESSION_FILE} does not hold a saved sign-in; ${SIGN_IN_AGAIN}`);
  return value;
}

/** Deletes the saved sign-in (after a real sign-out). */
export async function forgetRemoteSession(options: SessionFileOptions = {}): Promise<void> {
  await rm(options.file ?? REMOTE_SESSION_FILE, { force: true });
}
