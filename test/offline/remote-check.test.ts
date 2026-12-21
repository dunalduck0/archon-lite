// Flows 4–5 remote check (`npm run test:remote`, A-11/A-12/A-13, A-19/A-20, A-28/A-29) and the
// device-flow sign-in (`npm run remote -- signin`, C-10): step order, verdicts, one sanitized
// failure line and clean-up over a fake service, browser and host, plus the operator-only file
// that keeps the saved sign-in. Offline: no SSH, Edge, GitHub or Copilot.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, lstat, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { promisify } from "node:util";
import { RESUME_NOTICE as SESSIONS_RESUME_NOTICE, RESTART_NOTICE } from "../../src/sessions/sessions.ts";
import {
  CATCH_UP_PROMPT,
  CHAT_ONLY_PROMPT,
  CODE_WORD_PROMPT,
  codeWord,
  DEVICE_URL,
  failureLine,
  FOREIGN_ORIGIN,
  forgetRemoteSession,
  isOperatorOnly,
  loadRemoteSession,
  operatorOnlyAcl,
  OUTAGE_PROMPT,
  PROMPT_PREFIX,
  RECALL_PROMPT,
  rememberPrompt,
  REMOTE_SESSION_FILE,
  REPOSITORY_FILES,
  REPOSITORY_FOLLOW_UP,
  REPOSITORY_PROMPT,
  RESUME_NOTICE,
  RETIRED_PORTS,
  runRemoteCheck,
  runSignIn,
  saveRemoteSession,
  SESSION_COOKIE_VALUE,
} from "../../scripts/remote-check.ts";
import type {
  PageState,
  PreDeploySession,
  Probe,
  ProbeResult,
  RemoteBrowser,
  RemoteCheckOps,
  RemoteCheckOptions,
  RepositoryEvidence,
  ServiceInstance,
  ShownMessage,
  SignInBrowser,
  SignInOps,
  TokenCounts,
  Verification,
} from "../../scripts/remote-check.ts";
import { ARENA_REPOSITORY, Failure, HOST_USER, LEGACY_PORT, OWNER_GITHUB_ID, SERVICE_URL, STANDIN_PORT } from "../../scripts/ubuntu.ts";

const run = promisify(execFile);
const LOGIN = "dunalduck0";
const COOKIE = "c".repeat(43);
const ROTATED = "r".repeat(43);
const FORM_TOKEN = "f".repeat(43);
const WORD = "kestrel-4821";
const OLD_WORD = "amber-1234";
const OLD = "46cdbdcd-c936-4e2a-8710-da9555d9ab26";
const OTHER = "39c809a6-e24a-41be-85f8-e9ebedb74d72";
const CHAT = "22222222-2222-4333-8444-555555555555";
const CHECK = "11111111-2222-4333-8444-555555555555";
const REPO = "33333333-aaaa-4bbb-8ccc-dddddddddddd";
const BRANCH = "archon/33333333";
const VERIFY_CONTAINER = "c1-dc-33333333-verify";
const AUTHOR = `${LOGIN} <${OWNER_GITHUB_ID}+${LOGIN}@users.noreply.github.com>`;

/** The v0.3 check's code-word session: remember, recall, outage, catch-up. */
const oldHistory = (): ShownMessage[] => [
  { role: "user", text: rememberPrompt(OLD_WORD) },
  { role: "assistant", text: "Noted." },
  { role: "user", text: RECALL_PROMPT },
  { role: "assistant", text: OLD_WORD },
  { role: "user", text: OUTAGE_PROMPT },
  { role: "assistant", text: "The sea is wide." },
  { role: "user", text: CATCH_UP_PROMPT },
  { role: "assistant", text: "Mountains are tall." },
];

type Reply = (prompt: string, history: ShownMessage[]) => ShownMessage[];

/** Remembers a word only when the conversation saw it, like the real agent after a resume. */
const remembering: Reply = (prompt, history) => {
  if (prompt === RECALL_PROMPT) {
    const told = [WORD, OLD_WORD].find((w) => history.some((m) => m.role === "user" && m.text.includes(w)));
    return [{ role: "assistant", text: told ? `The code word is ${told.toUpperCase()}.` : "I do not know." }];
  }
  return [{ role: "assistant", text: "Noted, I will remember it." }];
};
/** Only for the code-word session this run starts; the pre-deploy session keeps remembering. */
const inNewSessions = (reply: Reply): Reply => (prompt, history) =>
  history.some((m) => m.text.includes(OLD_WORD)) ? remembering(prompt, history) : reply(prompt, history);

const tool = (name: string, status = "ok", text = ""): ShownMessage => ({ role: "tool", tool: name, status, text });
const said = (text: string): ShownMessage => ({ role: "assistant", text });
const copy = (messages: ShownMessage[]) => messages.map((m) => ({ ...m }));

/** An in-memory service, host, browser, database and saved sign-in. */
class Stand implements RemoteCheckOps {
  calls: string[] = [];
  printed: string[] = [];
  secrets: string[] = [];
  healthyNow = true;
  open: number[] = [];
  /** data/remote-session: its value, or null when there is none. */
  savedCookie: string | null = COOKIE;
  /** The fresh Edge profile does not get the saved cookie. */
  profileLosesCookie = false;
  active = "active";
  invocation = 1;
  restartFailures = 0;
  restartKeepsInstance = false;
  restartEndsSessions = false;
  restartRotatesCookie = false;
  restartLosesHistory = false;
  restartHold: Promise<void> | undefined;
  /** Polls for which a turn shows as running. */
  runningPolls = 2;
  /** The code-word and pre-deploy sessions' replies. */
  reply: Reply = remembering;
  chatWork: ShownMessage[] = [said("I cannot see any files in this conversation.")];
  repositoryWork: ShownMessage[] = [
    tool("write_file"),
    tool("write_file"),
    tool("run_command", "failed", "1 failing"),
    tool("edit_file"),
    tool("run_command", "ok", "ℹ pass 2"),
    tool("git_commit"),
    said("I added multiply with its test, the tests pass and both files are committed."),
  ];
  followUpWork: ShownMessage[] = [tool("run_command", "ok", "ℹ pass 2"), said("The tests pass; c1-multiply.js exports multiply.")];
  /** What the session pages' headers show. */
  headers = new Map<string, { repository: string; branch: string }>([[REPO, { repository: ARENA_REPOSITORY, branch: BRANCH }]]);
  evidence: RepositoryEvidence = { branch: BRANCH, ahead: 1, author: AUTHOR, files: [...REPOSITORY_FILES], remoteRefs: 0, pushed: 0, owner: HOST_USER, foreign: 0 };
  verification: Verification = { exit: 0, pass: 2, fail: 0 };
  verifyHold: Promise<void> | undefined;
  verifyFails = false;
  /** The verification container outlives its run, or a dev container outlives the follow-up. */
  verifyLeavesContainer = false;
  followUpLeavesContainer = false;
  removeFails = false;
  containers = new Set<string>();
  tokens: TokenCounts = { gitdir: 0, objects: 0, worktree: 0, journal: 0 };
  word = WORD;
  browserOpen = false;
  browserCookie = "";
  closed = 0;
  sent: string[] = [];
  /** The database's view (read-only SQL) and what the pages show. */
  preDeploy: PreDeploySession = { id: OLD, word: OLD_WORD, messages: 8 };
  /** False: the pre-deploy Copilot home was not moved, so its session resumes fresh. */
  oldHomeMoved = true;
  authorRows = [
    { id: OLD, author: OWNER_GITHUB_ID },
    { id: OTHER, author: OWNER_GITHUB_ID },
  ];
  ownerLogin = LOGIN;
  listed = [OLD, OTHER];
  anonymous: ProbeResult = { status: 303, location: "/signin" };
  /** Which forged sign-out the service wrongly accepts. */
  forged: "cross-site" | "tokenless" | null = null;
  signOutEndsSession = true;
  /** c1-pg and what the outage does to the service. */
  db: "running" | "exited" = "running";
  dbUpFailures = 0;
  dbStopHold: Promise<void> | undefined;
  outageLogsFailures = true;
  outageChangesInstance = false;
  outageUnhealthy = false;
  outageLosesReply = false;
  journalLines: string[] = [];
  valid = new Set<string>([COOKIE]);
  private starts = [CHAT, CHECK, REPO];
  private histories = new Map<string, ShownMessage[]>([
    [OLD, oldHistory()],
    [OTHER, [{ role: "user", text: "hi" }, { role: "assistant", text: "hello" }]],
  ]);
  /** What the database holds (saves fail while c1-pg is stopped). */
  private saved = new Map([...this.histories].map(([id, h]) => [id, copy(h)]));
  private missed = new Set<ShownMessage>();
  private pendingTurn: { id: string; messages: ShownMessage[] } | null = null;
  private polls = 0;
  private url = "";

  async healthy() {
    this.calls.push("healthy");
    return this.healthyNow && !(this.db === "exited" && this.outageUnhealthy);
  }
  async retiredOpen() {
    this.calls.push("retiredOpen");
    return [...this.open];
  }
  async savedSession() {
    this.calls.push("savedSession");
    if (this.savedCookie === null) throw new Failure("no saved sign-in in data/remote-session; run npm run remote -- signin first");
    return this.savedCookie;
  }
  async forgetSession() {
    this.calls.push("forgetSession");
    this.savedCookie = null;
  }
  async preDeploySession() {
    this.calls.push("preDeploySession");
    return { ...this.preDeploy };
  }
  async authors() {
    this.calls.push("authors");
    return { sessions: this.authorRows.map((s) => ({ ...s })), ownerLogin: this.ownerLogin };
  }
  async probe(request: Probe): Promise<ProbeResult> {
    this.calls.push(`probe ${request.method} ${request.path}${request.origin === FOREIGN_ORIGIN ? " cross-site" : ""}`);
    const signedIn = request.cookie !== undefined && this.valid.has(request.cookie);
    if (request.method === "GET") {
      if (request.cookie === undefined) return this.anonymous;
      return signedIn ? { status: 200, location: "" } : { status: 303, location: "/signin" };
    }
    const refused = { status: 403, location: "" };
    if (request.origin !== SERVICE_URL && this.forged !== "cross-site") return refused;
    if (request.form?.form_token !== FORM_TOKEN && this.forged !== "tokenless") return refused;
    if (request.cookie !== undefined) this.valid.delete(request.cookie);
    return { status: 303, location: "/signin" };
  }
  async repository(sessionId: string) {
    this.calls.push(`evidence ${sessionId.slice(0, 8)}`);
    return { ...this.evidence, files: [...this.evidence.files] };
  }
  async verify(sessionId: string) {
    this.calls.push(`verify ${sessionId.slice(0, 8)}`);
    this.containers.add(VERIFY_CONTAINER);
    await this.verifyHold;
    if (this.verifyFails) throw new Failure("could not reach homeserver-dev over SSH during verify in a dev container");
    if (!this.verifyLeavesContainer) this.containers.delete(VERIFY_CONTAINER);
    return { ...this.verification };
  }
  async removeVerifyContainer(sessionId: string) {
    this.calls.push(`removeVerify ${sessionId.slice(0, 8)}`);
    if (this.removeFails) throw new Failure("the remove the verification container step failed");
    this.containers.delete(VERIFY_CONTAINER);
  }
  async devContainers() {
    this.calls.push("devContainers");
    return [...this.containers];
  }
  async tokenScan(sessionId: string) {
    this.calls.push(`tokenScan ${sessionId.slice(0, 8)}`);
    return { ...this.tokens };
  }
  async dbStop() {
    this.calls.push("dbStop");
    await this.dbStopHold;
    this.db = "exited";
    if (this.outageChangesInstance) this.invocation++;
  }
  async dbUp() {
    this.calls.push("dbUp");
    if (this.dbUpFailures > 0) {
      this.dbUpFailures--;
      throw new Failure("c1-pg did not accept connections within 60 s");
    }
    this.db = "running";
  }
  async journal() {
    this.calls.push("journal");
    return [...this.journalLines];
  }
  codeWord() {
    return this.word;
  }
  print(line: string) {
    this.printed.push(line);
  }
  secret(value: string) {
    this.secrets.push(value);
  }
  async instance(): Promise<ServiceInstance> {
    this.calls.push("instance");
    return { active: this.active, invocation: `0000000${this.invocation}aaaaaaaaaaaaaaaaaaaaaaaa` };
  }
  async restart() {
    this.calls.push("restart");
    await this.restartHold;
    if (this.restartFailures > 0) {
      this.restartFailures--;
      this.healthyNow = false;
      throw new Failure("c1-archon was restarted on release r, but https://192.168.1.55:4143/healthz did not return 200 within 30 s");
    }
    this.healthyNow = true;
    if (!this.restartKeepsInstance) this.invocation++;
    if (this.restartEndsSessions) this.valid.clear();
    if (this.restartRotatesCookie && this.valid.delete(this.browserCookie)) {
      this.browserCookie = ROTATED;
      this.valid.add(ROTATED);
    }
    this.histories = this.restartLosesHistory ? new Map() : new Map([...this.saved].map(([id, h]) => [id, copy(h)]));
  }
  private get signedIn() {
    return this.valid.has(this.browserCookie);
  }
  private state(status = 200): PageState {
    if (!this.signedIn) this.url = `${SERVICE_URL}/signin`;
    return { url: this.url, status, signin: !this.signedIn, app: this.signedIn };
  }
  private current(): string {
    return /\/sessions\/([0-9a-f-]{36})$/.exec(this.url)?.[1] ?? "";
  }
  /** Like Sessions: every change saves the whole session; a failed save logs and the next one catches up. */
  private persist(id: string) {
    const history = this.histories.get(id) ?? [];
    if (this.db === "running") {
      // A store that saved only the newest change would lose what the outage added.
      this.saved.set(id, copy(history.filter((m) => !this.missed.has(m))));
    } else {
      const saved = this.saved.get(id) ?? [];
      if (this.outageLosesReply) for (const m of history) if (!saved.some((s) => s.text === m.text)) this.missed.add(m);
      if (this.outageLogsFailures) this.journalLines.push(`Dec 20 node[1]: session ${id} save failed: ECONNREFUSED`);
    }
  }
  private answer(id: string, prompt: string, earlier: ShownMessage[]): ShownMessage[] {
    if (id === OLD && !this.oldHomeMoved) return [{ role: "notice", text: RESUME_NOTICE }, said("I do not know.")];
    if (id === CHAT) return copy(this.chatWork);
    if (id === REPO) {
      if (prompt !== REPOSITORY_FOLLOW_UP) return copy(this.repositoryWork);
      if (this.followUpLeavesContainer) this.containers.add("c1-dc-33333333-2");
      return copy(this.followUpWork);
    }
    return this.reply(prompt, earlier);
  }
  private send(prompt: string) {
    const id = this.current();
    this.sent.push(prompt);
    const history = this.histories.get(id) ?? [];
    this.histories.set(id, history);
    const earlier = [...history];
    history.push({ role: "user", text: prompt });
    this.persist(id);
    this.pendingTurn = { id, messages: this.answer(id, prompt, earlier) };
    this.polls = 0;
  }
  async openBrowser(cookie: string): Promise<RemoteBrowser> {
    this.calls.push("openBrowser");
    this.browserOpen = true;
    this.browserCookie = this.profileLosesCookie ? "" : cookie;
    return {
      page: {
        open: async (url) => {
          this.calls.push(`open ${new URL(url).pathname}`);
          this.url = url;
          return this.state();
        },
        login: async () => {
          this.calls.push("login");
          return this.signedIn ? LOGIN : "";
        },
        formToken: async () => {
          this.calls.push("formToken");
          return FORM_TOKEN;
        },
        sessionIds: async () => {
          this.calls.push("sessionIds");
          return [...this.listed, ...[CHAT, CHECK, REPO].filter((id) => this.histories.has(id))];
        },
        startSession: async (prompt, repository) => {
          const id = this.starts.shift() ?? "";
          this.calls.push(`startSession ${id.slice(0, 8)}${repository === undefined ? "" : ` ${repository}`}`);
          this.url = `${SERVICE_URL}/sessions/${id}`;
          this.histories.set(id, []);
          this.send(prompt);
          return this.url;
        },
        repository: async () => {
          this.calls.push("header");
          return this.headers.get(this.current()) ?? null;
        },
        reply: async (prompt) => {
          this.calls.push("reply");
          this.send(prompt);
        },
        reload: async () => {
          this.calls.push("reload");
          return this.state();
        },
        history: async () => {
          const id = this.current();
          if (this.pendingTurn?.id === id && ++this.polls > this.runningPolls) {
            this.histories.get(id)?.push(...this.pendingTurn.messages);
            this.pendingTurn = null;
            this.persist(id);
          }
          return { messages: copy(this.histories.get(id) ?? []), running: this.pendingTurn?.id === id };
        },
        signOut: async () => {
          this.calls.push("signOut");
          if (this.signOutEndsSession) this.valid.delete(this.browserCookie);
          this.browserCookie = "";
          return this.state();
        },
      },
      sessionCookie: async () => this.browserCookie,
      close: async () => {
        this.calls.push("close");
        this.browserOpen = false;
        this.closed++;
      },
    };
  }
}

const fast = { pollMs: 1, turnTimeoutMs: 500, logWaitMs: 20 };

async function failure(stand: Stand, options: RemoteCheckOptions = fast): Promise<string> {
  try {
    await runRemoteCheck(stand, options);
  } catch (error) {
    assert.ok(error instanceof Failure, `expected a Failure, got ${String(error)}`);
    assert.equal(stand.browserOpen, false, "Edge is always closed");
    const line = failureLine(error, stand.secrets);
    assert.ok(!line.includes(COOKIE) && !line.includes(FORM_TOKEN), "no secret reaches the output");
    assert.ok(!line.includes("\n"), "one line");
    return line;
  }
  assert.fail("expected the check to fail");
}

/** The steps of a passing run, up to the forged sign-outs. */
const PASSING_STEPS = [
  "healthy",
  "retiredOpen",
  "savedSession",
  "probe GET /",
  "preDeploySession",
  "probe GET /",
  "openBrowser",
  "open /",
  "login",
  "authors",
  "sessionIds",
  `open /sessions/${OLD}`,
  "reply",
  "startSession 22222222",
  "header",
  "startSession 11111111",
  `startSession 33333333 ${ARENA_REPOSITORY}`,
  "header",
  "evidence 33333333",
  "verify 33333333",
  "devContainers",
  "tokenScan 33333333",
  "instance",
  "restart",
  "instance",
  `open /sessions/${CHECK}`,
  "reload",
  "reply",
  `open /sessions/${REPO}`,
  "reply",
  "devContainers",
  `open /sessions/${CHECK}`,
  "instance",
  "dbStop",
  "reply",
  "healthy",
  "instance",
  "journal",
  "dbUp",
  "reply",
  "instance",
  "restart",
  "instance",
  "reload",
  "formToken",
  "probe POST /signout cross-site",
  "probe POST /signout",
  "probe GET /",
];

test("Flows 4–5 pass in order with the saved sign-in: no device flow, chat without tools, repository work verified over SSH, restart, outage; the real sign-out is not run by default", async () => {
  const stand = new Stand();
  const result = await runRemoteCheck(stand, fast);
  assert.deepEqual(stand.calls, [...PASSING_STEPS, "close", "healthy"]);
  assert.equal(stand.closed, 1);
  assert.equal(stand.db, "running");
  assert.equal(stand.savedCookie, COOKIE, "the saved sign-in is kept");
  assert.ok(stand.valid.has(COOKIE), "and still works on the server");
  assert.equal(stand.containers.size, 0);
  assert.notEqual(result.before, result.after, "a changed service instance");
  assert.equal(result.messages, 8);
  assert.equal(result.preDeploy, OLD);
  assert.equal(result.sessions, 2);
  assert.equal(result.login, LOGIN);
  assert.equal(result.word, WORD);
  assert.equal(result.repositorySession, REPO);
  assert.equal(result.commits, 1);
  assert.equal(result.verified, 2);
  assert.equal(result.signedOut, false);
  assert.deepEqual(stand.sent, [RECALL_PROMPT, CHAT_ONLY_PROMPT, rememberPrompt(WORD), REPOSITORY_PROMPT, RECALL_PROMPT, REPOSITORY_FOLLOW_UP, OUTAGE_PROMPT, CATCH_UP_PROMPT]);
  assert.ok(stand.sent.every((p) => p.startsWith(`${PROMPT_PREFIX} `)), "every prompt starts with [test:remote]");
  assert.ok(!RECALL_PROMPT.toLowerCase().includes(WORD), "the follow-up omits the word");
  assert.ok(stand.secrets.includes(FORM_TOKEN) && stand.secrets.includes(COOKIE), "the cookie and form token are registered as secrets");
  const text = stand.printed.join("\n");
  assert.ok(!text.includes(COOKIE) && !text.includes(FORM_TOKEN), "never printed");
  assert.match(text, /\/healthz 200 with the deployed certificate; 192\.168\.1\.55:4110 and 192\.168\.1\.55:4144 are closed/);
  assert.match(text, /the saved sign-in in data\/remote-session is accepted \(GET \/ 200\)/);
  assert.match(text, /a signed-out GET \/ is sent to \/signin \(303\)/);
  assert.match(text, /the saved sign-in reached the app in a fresh Edge profile as dunalduck0/);
  assert.match(text, new RegExp(`all 2 sessions are authored by the owner ${OWNER_GITHUB_ID} \\(read-only SQL\\) and listed`));
  assert.match(text, /the pre-deploy session 46cdbdcd \(8 messages\) resumed and recalled its code word/);
  assert.match(text, /the chat-only session 22222222 replied with no tool entry/);
  assert.match(text, /the repository session 33333333 on dunalduck0\/archon-lite-arena-c1 showed 6 tool entries: write_file ok, run_command failed, edit_file ok, run_command ok, git_commit ok/);
  assert.match(text, new RegExp(`over SSH: 1 local commit\\(s\\) on archon/33333333 by ${LOGIN} <${OWNER_GITHUB_ID}\\+${LOGIN}@users\\.noreply\\.github\\.com> with c1-multiply\\.js and c1-multiply\\.test\\.js, nothing pushed, owned by copilot-dev`));
  assert.match(text, /c1-dc-33333333-verify passed npm test \(2 passed, 0 failed\) with the fixed limits and is gone; no c1-dc-\* container left; 0 token-shaped matches/);
  assert.match(text, /still signed in with the same cookie/);
  assert.match(text, /after the restart the repository session ran npm test in a new dev container and named multiply; no container left/);
  assert.match(text, /c1-pg stopped: \/healthz 200, a real reply, 2 failed saves logged for 11111111, same instance 00000002/);
  assert.match(text, /the same 8 messages after c1-pg came back and c1-archon restarted/);
  assert.match(text, /refused \(403\); still signed in/);
  assert.match(text, /real sign-out not run \(npm run test:remote -- --sign-out runs it last/);
});

test("--sign-out runs the real sign-out last: the old cookie is sent to /signin and data/remote-session is deleted (A-01)", async () => {
  const stand = new Stand();
  const result = await runRemoteCheck(stand, { ...fast, signOut: true });
  assert.deepEqual(stand.calls, [...PASSING_STEPS, "signOut", "probe GET /", "forgetSession", "close", "healthy"]);
  assert.equal(result.signedOut, true);
  assert.equal(stand.savedCookie, null);
  assert.ok(!stand.valid.has(COOKIE));
  assert.match(stand.printed.join("\n"), /Sign out worked; the old cookie is sent to \/signin and data\/remote-session is deleted/);

  const lingering = new Stand();
  lingering.signOutEndsSession = false;
  assert.match(await failure(lingering, { ...fast, signOut: true }), /the signed-out cookie still answered 200 on GET \/, not a redirect to \/signin/);
  assert.equal(lingering.savedCookie, COOKIE, "nothing is deleted when the sign-out did not work");
});

test("the check needs pinned health and both retired ports closed before anything else (A-20, A-29)", async () => {
  const down = new Stand();
  down.healthyNow = false;
  assert.match(await failure(down), /is not healthy with the deployed certificate; run npm run deploy/);
  assert.deepEqual(down.calls, ["healthy"], "nothing else runs, no browser opens");

  for (const port of RETIRED_PORTS) {
    const open = new Stand();
    open.open = [port];
    assert.equal(await failure(open), `test:remote FAILED — 192.168.1.55:${port} still accepts connections; v0.5 serves HTTPS on ${SERVICE_URL} only`);
    assert.deepEqual(open.calls, ["healthy", "retiredOpen"]);
  }
  assert.deepEqual([...RETIRED_PORTS], [LEGACY_PORT, STANDIN_PORT]);
});

test("a missing or rejected saved sign-in stops with one line naming npm run remote -- signin: no browser, never a device flow", async () => {
  const missing = new Stand();
  missing.savedCookie = null;
  assert.equal(await failure(missing), "test:remote FAILED — no saved sign-in in data/remote-session; run npm run remote -- signin first");
  assert.deepEqual(missing.calls, ["healthy", "retiredOpen", "savedSession"]);

  const rejected = new Stand();
  rejected.valid.clear();
  const line = await failure(rejected);
  assert.equal(line, "test:remote FAILED — the saved sign-in in data/remote-session was rejected by the server; run npm run remote -- signin");
  assert.deepEqual(rejected.calls, ["healthy", "retiredOpen", "savedSession", "probe GET /"]);
  assert.ok(rejected.secrets.includes(COOKIE), "the saved cookie is a secret from the start");

  const lost = new Stand();
  lost.profileLosesCookie = true;
  assert.match(await failure(lost), /the saved sign-in did not reach the app in a fresh Edge profile; run npm run remote -- signin$/);
  assert.equal(lost.sent.length, 0);
});

test("a signed-out GET / that is not sent to /signin fails before Edge opens (C-10)", async () => {
  const open = new Stand();
  open.anonymous = { status: 200, location: "" };
  assert.match(await failure(open), /a signed-out GET \/ answered 200, not a redirect to \/signin/);
  assert.ok(!open.calls.includes("openBrowser"));
});

test("A-19: a login other than the owner's, a session by someone else or a session not listed each fail before any prompt", async () => {
  const other = new Stand();
  other.ownerLogin = "someone";
  assert.match(await failure(other), /the page shows the login dunalduck0, the owner's stored login is someone/);
  const missing = new Stand();
  missing.ownerLogin = "";
  assert.match(await failure(missing), /the owner's stored login is missing/);

  const foreign = new Stand();
  foreign.authorRows[1] = { id: OTHER, author: "99" };
  assert.match(await failure(foreign), new RegExp(`1 session\\(s\\) are not authored by the owner ${OWNER_GITHUB_ID}, such as 39c809a6`));

  const unlisted = new Stand();
  unlisted.listed = [OLD];
  assert.match(await failure(unlisted), /session 39c809a6 is in the database but not listed for the owner/);
  for (const stand of [other, missing, foreign, unlisted]) assert.equal(stand.sent.length, 0, "nothing is sent");
});

test("the pre-deploy session must show its saved messages and recall its word with the moved Copilot home", async () => {
  const count = new Stand();
  count.preDeploy = { ...count.preDeploy, messages: 6 };
  assert.match(await failure(count), /the pre-deploy session 46cdbdcd shows 8 messages, the database has 6/);

  const moved = new Stand();
  moved.oldHomeMoved = false;
  assert.match(await failure(moved), /the pre-deploy session's reply started a fresh conversation: the page showed the resume notice/);

  const forgot = new Stand();
  forgot.reply = (prompt) => [said(prompt === RECALL_PROMPT ? "No idea." : "ok")];
  assert.match(await failure(forgot), /the pre-deploy session 46cdbdcd did not recall its code word/);

  const same = new Stand();
  same.word = OLD_WORD;
  assert.match(await failure(same), /the code word is not new/);
  assert.ok(!same.calls.includes("openBrowser"));
});

test("C-13: a tool entry or a repository in a session without one fails", async () => {
  const tooly = new Stand();
  tooly.chatWork = [tool("list_files"), said("Here they are.")];
  assert.match(await failure(tooly), /^test:remote FAILED — the chat-only reply showed a list_files entry in a session without a repository$/);

  const header = new Stand();
  header.headers.set(CHAT, { repository: ARENA_REPOSITORY, branch: "archon/22222222" });
  assert.match(await failure(header), /the chat-only session shows a repository/);

  const first = new Stand();
  first.reply = inNewSessions((prompt, history) => (prompt === RECALL_PROMPT ? remembering(prompt, history) : [tool("read_file"), said("Noted.")]));
  assert.match(await failure(first), /the first reply showed a read_file entry in a session without a repository/);
});

test("Flow 4's repository work needs the header, successful write, test and commit entries, and the commit on the host", async () => {
  const header = new Stand();
  header.headers.set(REPO, { repository: ARENA_REPOSITORY, branch: "main" });
  assert.match(await failure(header), /the repository session does not show dunalduck0\/archon-lite-arena-c1 on archon\/33333333/);

  for (const [name, needs] of [
    ["git_commit", /no successful git_commit entry/],
    ["run_command", /no successful run_command entry/],
  ] as const) {
    const stand = new Stand();
    stand.repositoryWork = stand.repositoryWork.filter((m) => m.tool !== name);
    assert.match(await failure(stand), needs);
    assert.ok(!stand.calls.includes("evidence 33333333"), "nothing is read over SSH");
  }
  const unwritten = new Stand();
  unwritten.repositoryWork = unwritten.repositoryWork.filter((m) => m.tool !== "write_file" && m.tool !== "edit_file");
  assert.match(await failure(unwritten), /the repository reply showed no successful write_file or edit_file entry/);
  const refused = new Stand();
  refused.repositoryWork = refused.repositoryWork.map((m) => (m.tool === "git_commit" ? { ...m, status: "refused" } : m));
  assert.match(await failure(refused), /no successful git_commit entry/);

  const cases: [Partial<RepositoryEvidence>, RegExp][] = [
    [{ ahead: 0 }, /no local commit on archon\/33333333: the repository session did not commit/],
    [{ branch: "main" }, /the worktree is on main, not archon\/33333333/],
    [{ author: "someone <x@example.com>" }, /the commit on archon\/33333333 is by someone <x@example\.com>, not dunalduck0 </],
    [{ files: ["c1-multiply.js"] }, /the commit on archon\/33333333 does not hold c1-multiply\.test\.js/],
    [{ remoteRefs: 1 }, /archon\/33333333 was pushed \(1 remote-tracking, 0 on GitHub\); v0\.5 only commits locally/],
    [{ pushed: 1 }, /archon\/33333333 was pushed \(0 remote-tracking, 1 on GitHub\)/],
    [{ owner: "root" }, /the workspace is owned by root with 0 files owned by others, not by copilot-dev alone/],
    [{ foreign: 3 }, /the workspace is owned by copilot-dev with 3 files owned by others/],
  ];
  for (const [change, expected] of cases) {
    const stand = new Stand();
    stand.evidence = { ...stand.evidence, ...change };
    assert.match(await failure(stand), expected);
    assert.ok(!stand.calls.some((c) => c.startsWith("verify")), "no verification after bad evidence");
    assert.ok(!stand.calls.includes("restart"));
  }
});

test("a failed verification, a leftover container or a token-shaped match fails with counts only (C-14, A-05, A-13)", async () => {
  for (const verification of [
    { exit: 1, pass: 1, fail: 1 },
    { exit: 0, pass: 0, fail: 0 },
    { exit: 124, pass: 0, fail: 0 },
  ]) {
    const stand = new Stand();
    stand.verification = verification;
    assert.match(
      await failure(stand),
      new RegExp(`npm test in c1-dc-33333333-verify did not pass: exit ${verification.exit}, ${verification.pass} passed, ${verification.fail} failed`),
    );
    assert.ok(!stand.calls.includes("restart"));
  }

  const left = new Stand();
  left.verifyLeavesContainer = true;
  assert.match(await failure(left), /1 c1-dc-\* container\(s\) left on the host after the verification, such as c1-dc-33333333-verify/);

  for (const where of ["gitdir", "objects", "worktree", "journal"] as const) {
    const leak = new Stand();
    leak.tokens = { ...leak.tokens, [where]: 2 };
    assert.equal(await failure(leak), `test:remote FAILED — token-shaped text found (counts only): ${where} 2`);
    assert.ok(!leak.calls.includes("restart"));
  }
});

test("after the restart the resumed repository session must run a new successful command, name multiply and leave no container", async () => {
  const idle = new Stand();
  idle.followUpWork = [said("It exports multiply.")];
  assert.match(await failure(idle), /the repository follow-up showed no successful run_command entry/);

  const failed = new Stand();
  failed.followUpWork = [tool("run_command", "failed", "Dev container unavailable."), said("It exports multiply.")];
  assert.match(await failure(failed), /the repository follow-up showed no successful run_command entry/);

  const vague = new Stand();
  vague.followUpWork = [tool("run_command"), said("It exports a function.")];
  assert.match(await failure(vague), /the repository follow-up did not name multiply/);

  const left = new Stand();
  left.followUpLeavesContainer = true;
  assert.match(await failure(left), /1 c1-dc-\* container\(s\) left on the host after the repository follow-up, such as c1-dc-33333333-2/);
  assert.ok(!left.calls.includes("dbStop"));
});

test("an interrupted verification closes Edge, then removes c1-dc-<short-id>-verify and waits for its run", async () => {
  const stand = new Stand();
  let release!: () => void;
  stand.verifyHold = new Promise<void>((done) => (release = done));
  let interrupt!: (error: Failure) => void;
  const cancelled = new Promise<never>((_, reject) => (interrupt = reject));
  const run = runRemoteCheck(stand, { ...fast, cancelled });
  while (!stand.calls.includes("verify 33333333")) await new Promise((done) => setImmediate(done));
  interrupt(new Failure("interrupted"));
  setTimeout(release, 20);
  await assert.rejects(run, (error: unknown) => error instanceof Failure && error.message === "interrupted");
  assert.equal(stand.browserOpen, false);
  assert.deepEqual(stand.calls.slice(-3), ["verify 33333333", "close", "removeVerify 33333333"]);
  assert.equal(stand.containers.size, 0, "the check's container is gone");

  const broken = new Stand();
  broken.verifyFails = true;
  broken.removeFails = true;
  assert.equal(
    await failure(broken),
    "test:remote FAILED — could not reach homeserver-dev over SSH during verify in a dev container; c1-dc-33333333-verify could not be removed; run npm run remote -- status and remove it",
  );

  const recovered = new Stand();
  recovered.verifyFails = true;
  assert.match(await failure(recovered), /^test:remote FAILED — could not reach homeserver-dev over SSH during verify in a dev container$/);
  assert.deepEqual(recovered.calls.slice(-2), ["close", "removeVerify 33333333"]);
  assert.equal(recovered.containers.size, 0);
});

test("Flow 5 evidence: no failed-save log, a changed instance, no health or a lost outage reply each fail and c1-pg comes back", async () => {
  const quiet = new Stand();
  quiet.outageLogsFailures = false;
  assert.match(await failure(quiet), /^test:remote FAILED — no failed save of session 11111111 was logged while c1-pg was stopped$/);
  assert.equal(quiet.db, "running", "c1-pg restored");

  const crashed = new Stand();
  crashed.outageChangesInstance = true;
  assert.match(await failure(crashed), /c1-archon changed instance while c1-pg was stopped/);
  assert.equal(crashed.db, "running");

  const down = new Stand();
  down.outageUnhealthy = true;
  assert.match(await failure(down), /\/healthz did not answer 200 while c1-pg was stopped/);
  assert.equal(down.db, "running");
  const restored = down.calls.slice(down.calls.lastIndexOf("close"));
  assert.deepEqual(restored, ["close", "dbUp", "healthy"], "the database comes back before the service is checked");

  const lost = new Stand();
  lost.outageLosesReply = true;
  assert.match(await failure(lost), /the history after c1-pg came back and the restart differs from the history before it/);
});

test("an interrupted outage settles db stop, brings c1-pg back before checking the service and reports a failed restore", async () => {
  const stand = new Stand();
  let release!: () => void;
  stand.dbStopHold = new Promise<void>((done) => (release = done));
  let interrupt!: (error: Failure) => void;
  const cancelled = new Promise<never>((_, reject) => (interrupt = reject));
  const run = runRemoteCheck(stand, { ...fast, cancelled });
  while (!stand.calls.includes("dbStop")) await new Promise((done) => setImmediate(done));
  interrupt(new Failure("interrupted"));
  setTimeout(release, 20);
  await assert.rejects(run, (error: unknown) => error instanceof Failure && error.message === "interrupted");
  assert.equal(stand.browserOpen, false);
  assert.equal(stand.db, "running");
  assert.deepEqual(stand.calls.slice(-3), ["close", "dbUp", "healthy"], "waited for db stop, then db up, then the service");

  const stuck = new Stand();
  stuck.outageLogsFailures = false;
  stuck.dbUpFailures = 2;
  assert.match(await failure(stuck), /no failed save .*; c1-pg is still not ready after a restore attempt; run npm run remote -- db up$/);
});

test("only the new follow-up reply counts: an earlier echo of the word or a forgetful agent fails", async () => {
  const stand = new Stand();
  stand.reply = inNewSessions((prompt) => [said(prompt === RECALL_PROMPT ? "I do not know any code word." : `Sure, ${WORD} noted.`)]);
  assert.match(await failure(stand), /^test:remote FAILED — the follow-up reply did not contain the code word$/);
});

test("the resume notice (a fresh conversation) or a failure notice fails the check with that fixed text", async () => {
  const fresh = new Stand();
  fresh.reply = inNewSessions((prompt, history) =>
    prompt === RECALL_PROMPT ? [{ role: "notice", text: RESUME_NOTICE }, said(WORD)] : remembering(prompt, history),
  );
  assert.match(await failure(fresh), /the follow-up reply started a fresh conversation/);

  const failed = new Stand();
  failed.reply = inNewSessions(() => [{ role: "notice", text: "Copilot could not reply. Try again." }]);
  assert.match(await failure(failed), /the first reply failed: the page showed the notice "Copilot could not reply\. Try again\."/);
  assert.ok(!failed.calls.includes("restart"), "no restart after a failed first reply");

  const resumedFresh = new Stand();
  resumedFresh.followUpWork = [{ role: "notice", text: RESUME_NOTICE }, tool("run_command"), said("multiply")];
  assert.match(await failure(resumedFresh), /the repository follow-up started a fresh conversation/);
});

test("a reply that never ends times out with one line and closes Edge", async () => {
  const stand = new Stand();
  stand.runningPolls = Number.POSITIVE_INFINITY;
  assert.match(await failure(stand, { pollMs: 5, turnTimeoutMs: 50 }), /timed out after 0 s waiting for the pre-deploy session's reply/);
});

test("a failed restart fails the check and c1-archon is restarted once more to leave the service healthy", async () => {
  const stand = new Stand();
  stand.restartFailures = 1;
  assert.match(await failure(stand), /^test:remote FAILED — the service restart failed: c1-archon was restarted on release r, but .*healthz did not return 200/);
  assert.deepEqual(stand.calls.slice(-4), ["restart", "close", "healthy", "restart"]);
  assert.equal(stand.healthyNow, true, "service availability restored");

  const down = new Stand();
  down.restartFailures = 2;
  assert.match(await failure(down), /the service restart failed: .*; c1-archon is still not healthy after a restore attempt; run npm run remote -- restart$/);
});

test("an interrupted run closes Edge and waits for the restart, restoring the service if needed", async () => {
  const stand = new Stand();
  let release!: () => void;
  stand.restartHold = new Promise<void>((done) => (release = done));
  stand.restartFailures = 1;
  let interrupt!: (error: Failure) => void;
  const cancelled = new Promise<never>((_, reject) => (interrupt = reject));
  const run = runRemoteCheck(stand, { ...fast, cancelled });
  while (!stand.calls.includes("restart")) await new Promise((done) => setImmediate(done));
  interrupt(new Failure("interrupted"));
  setTimeout(release, 20);
  await assert.rejects(run, (error: unknown) => error instanceof Failure && error.message === "interrupted");
  assert.equal(stand.browserOpen, false);
  assert.deepEqual(stand.calls.slice(-4), ["restart", "close", "healthy", "restart"], "waited for the restart, then restored");
  assert.equal(stand.healthyNow, true);
});

test("after the restart: an unchanged instance, a lost history, a lost browser session or a new cookie each fail (A-21)", async () => {
  const same = new Stand();
  same.restartKeepsInstance = true;
  assert.match(await failure(same), /c1-archon did not come back as a new instance/);

  const lost = new Stand();
  lost.restartLosesHistory = true;
  assert.match(await failure(lost), /the history after the restart differs/);

  const forgot = new Stand();
  forgot.restartEndsSessions = true;
  assert.match(await failure(forgot), /the browser had to sign in again after the restart/);

  const rotated = new Stand();
  rotated.restartRotatesCookie = true;
  assert.match(await failure(rotated), /the session cookie changed across the restart/);
});

test("A-01: an accepted forged sign-out fails every run, with or without --sign-out", async () => {
  for (const signOut of [false, true]) {
    const cross = new Stand();
    cross.forged = "cross-site";
    assert.match(await failure(cross, { ...fast, signOut }), /a forged sign-out answered 303 \(cross-site\) and 403 \(no form token\), not 403/);

    const tokenless = new Stand();
    tokenless.forged = "tokenless";
    assert.match(await failure(tokenless, { ...fast, signOut }), /a forged sign-out answered 403 \(cross-site\) and 303 \(no form token\), not 403/);
    assert.ok(!tokenless.calls.includes("signOut") && !tokenless.calls.includes("forgetSession"));
  }
});

test("failure lines carry no raw error text or secrets", () => {
  const raw = new Error(`page.fill: ${COOKIE} at Object.<anonymous> (C:\\x.ts:1:1)`);
  assert.equal(failureLine(raw, [COOKIE]), "test:remote FAILED — unexpected Error");
  assert.equal(failureLine(new Failure(`bad cookie ${COOKIE}`), [COOKIE]), "test:remote FAILED — bad cookie [redacted]");
  assert.equal(failureLine(new Failure("token=abc123 leaked")), "test:remote FAILED — token=[redacted] leaked");
  assert.equal(failureLine("thrown string"), "test:remote FAILED — unexpected string");
  assert.equal(failureLine(new Failure("code ABCD-1234 refused"), ["ABCD-1234"], "remote"), "remote FAILED — code [redacted] refused");
});

test("prompts and code words match the product and the pre-deploy query", () => {
  const words = new Set(Array.from({ length: 50 }, codeWord));
  assert.ok(words.size > 40, "code words are random");
  for (const word of words) {
    assert.match(word, /^[a-z]+-\d{4}$/);
    assert.ok(rememberPrompt(word).startsWith(`${PROMPT_PREFIX} `));
    assert.equal(CODE_WORD_PROMPT.exec(rememberPrompt(word))?.[1], word, "the SQL finds the word in the first prompt");
    assert.ok(!RECALL_PROMPT.includes(word));
  }
  assert.equal(RESUME_NOTICE, SESSIONS_RESUME_NOTICE, "the check knows C-03's resume notice");
  for (const prompt of [OUTAGE_PROMPT, CHAT_ONLY_PROMPT, REPOSITORY_PROMPT, REPOSITORY_FOLLOW_UP]) assert.ok(prompt.startsWith(`${PROMPT_PREFIX} `));
  for (const file of REPOSITORY_FILES) assert.ok(REPOSITORY_PROMPT.includes(file), file);
  assert.match(REPOSITORY_PROMPT, /run_command/);
  assert.match(REPOSITORY_PROMPT, /git_commit/);
  assert.ok(!/\bpush\b/i.test(REPOSITORY_PROMPT + REPOSITORY_FOLLOW_UP), "nothing asks for a push");
  assert.ok(!REPOSITORY_FOLLOW_UP.includes("multiply("), "the follow-up does not give the answer away");
  assert.notEqual(RESUME_NOTICE, RESTART_NOTICE);
  assert.notEqual(new URL(FOREIGN_ORIGIN).origin, new URL(SERVICE_URL).origin);
});

// The saved sign-in on this machine ------------------------------------------------------------

const DISPOSABLE = "d".repeat(43);

/** A disposable folder in the temp directory, removed after the test. */
async function scratch(t: TestContext): Promise<{ dir: string; file: string }> {
  const dir = await mkdtemp(join(tmpdir(), "archon-remote-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, file: join(dir, "remote-session") };
}

/** Gives everyone read access: icacls on Windows, mode 0644 elsewhere. */
async function broaden(file: string): Promise<void> {
  if (process.platform === "win32") await run("icacls", [file, "/grant", "*S-1-1-0:(R)"], { windowsHide: true });
  else await chmod(file, 0o644);
}

const exists = (file: string) => lstat(file).then(() => true, () => false);

test("operatorOnlyAcl accepts only an icacls listing whose every entry is the operator", () => {
  const file = "C:\\work\\data\\remote-session";
  const done = "\r\nSuccessfully processed 1 files; Failed processing 0 files\r\n";
  assert.equal(operatorOnlyAcl(`${file} HOST\\alice:(F)\r\n${done}`, file, "host\\alice"), true, "any letter case");
  assert.equal(operatorOnlyAcl(`${file} HOST\\alice:(I)(F)\r\n${done}`, file, "HOST\\alice"), true, "inherited from an operator-only folder");
  assert.equal(operatorOnlyAcl(`${file} HOST\\alice:(F)\r\n         BUILTIN\\Administrators:(F)\r\n${done}`, file, "HOST\\alice"), false);
  assert.equal(operatorOnlyAcl(`${file} NT AUTHORITY\\SYSTEM:(I)(F)\r\n         HOST\\alice:(I)(F)\r\n${done}`, file, "HOST\\alice"), false);
  assert.equal(operatorOnlyAcl(`${file} Everyone:(R)\r\n${done}`, file, "HOST\\alice"), false);
  assert.equal(operatorOnlyAcl(`${file} HOST\\alice2:(F)\r\n${done}`, file, "HOST\\alice"), false, "a similar name is another account");
  assert.equal(operatorOnlyAcl(`C:\\other HOST\\alice:(F)\r\n${done}`, file, "HOST\\alice"), false, "another file's listing");
  assert.equal(operatorOnlyAcl(`${file} \r\n${done}`, file, "HOST\\alice"), false, "no entry");
  assert.equal(operatorOnlyAcl("", file, "HOST\\alice"), false);
  assert.equal(operatorOnlyAcl(`${file} HOST\\alice:(F)\r\n`, file, ""), false, "an unknown operator");
});

test("saveRemoteSession keeps a disposable value operator-only on this machine (effective ACL or 0600) and loadRemoteSession reads it back", async (t) => {
  const place = await scratch(t);
  await saveRemoteSession(DISPOSABLE, { file: place.file });
  assert.equal(await isOperatorOnly(place.file), true, "the real check of the real file passes");
  if (process.platform !== "win32") assert.equal((await lstat(place.file)).mode & 0o777, 0o600);
  assert.equal(await readFile(place.file, "utf8"), `${DISPOSABLE}\n`);
  assert.equal(await exists(`${place.file}.new`), false, "no placeholder is left");
  assert.equal(await loadRemoteSession({ file: place.file }), DISPOSABLE);

  // A second sign-in replaces the value in place, still operator-only.
  const next = "e".repeat(43);
  await saveRemoteSession(next, { file: place.file });
  assert.equal(await loadRemoteSession({ file: place.file }), next);
  await forgetRemoteSession({ file: place.file });
  assert.equal(await exists(place.file), false);
  await forgetRemoteSession({ file: place.file });
});

test("saveRemoteSession refuses broader access before the value is written and leaves nothing behind", async (t) => {
  const place = await scratch(t);
  const seen: string[] = [];
  await assert.rejects(
    saveRemoteSession(DISPOSABLE, {
      file: place.file,
      restrict: async (file) => {
        await broaden(file);
        seen.push((await readFile(file, "utf8")) === "" ? "empty" : "value");
      },
    }),
    (error: unknown) => error instanceof Failure && error.message === "data/remote-session could not be made readable by this account only; nothing was saved",
  );
  assert.deepEqual(seen, ["empty"], "the placeholder was still empty when access was checked");
  assert.equal(await exists(place.file), false);
  assert.equal(await exists(`${place.file}.new`), false);

  const written: string[] = [];
  await assert.rejects(
    saveRemoteSession(DISPOSABLE, {
      file: place.file,
      restrict: async () => {},
      operatorOnly: async (file) => {
        written.push(await readFile(file, "utf8"));
        return false;
      },
    }),
    /nothing was saved/,
  );
  assert.deepEqual(written, [""], "refused before the value was written");
  assert.equal(await exists(place.file), false);

  await assert.rejects(saveRemoteSession("short", { file: place.file }), /unexpected shape; nothing was saved/);
  await assert.rejects(saveRemoteSession(`${DISPOSABLE}\n`, { file: place.file }), /unexpected shape/);
  assert.equal(await exists(place.file), false);
});

test("loadRemoteSession refuses a missing, broader or malformed file with one line naming npm run remote -- signin", async (t) => {
  const place = await scratch(t);
  await assert.rejects(loadRemoteSession({ file: place.file }), {
    message: "no saved sign-in in data/remote-session; run npm run remote -- signin first",
  });

  await writeFile(place.file, `${DISPOSABLE}\n`);
  await broaden(place.file);
  assert.equal(await isOperatorOnly(place.file), false);
  await assert.rejects(loadRemoteSession({ file: place.file }), {
    message: "data/remote-session is readable by other accounts or is not a file; delete it and run npm run remote -- signin",
  });
  await rm(place.file);

  await saveRemoteSession(DISPOSABLE, { file: place.file });
  await writeFile(place.file, "not a cookie\n", { flag: "r+" });
  await assert.rejects(loadRemoteSession({ file: place.file }), {
    message: "data/remote-session does not hold a saved sign-in; run npm run remote -- signin",
  });
  await assert.rejects(loadRemoteSession({ file: place.dir }), /readable by other accounts or is not a file/);
});

test("the saved sign-in lives in the git-ignored data/ folder of this checkout", async () => {
  assert.match(REMOTE_SESSION_FILE.replace(/\\/g, "/"), /\/data\/remote-session$/);
  assert.match(await readFile(join(import.meta.dirname, "..", "..", ".gitignore"), "utf8"), /^\/?data\/?$/m);
  assert.match(COOKIE, SESSION_COOKIE_VALUE);
});

// npm run remote -- signin -------------------------------------------------------------------

const USER_CODE = "WDJB-MJHT";
const NEW_COOKIE = "n".repeat(43);

class SignInStand implements SignInOps {
  calls: string[] = [];
  printed: string[] = [];
  secrets: string[] = [];
  healthyNow = true;
  /** data/remote-session, or null when none is usable. */
  saved: string | null = null;
  valid = new Set<string>();
  /** GET / with a cookie the server neither accepts nor redirects. */
  brokenStatus: number | null = null;
  device = { verificationUri: DEVICE_URL, userCode: USER_CODE };
  outcome: "app" | "refused" | "timeout" = "app";
  cookie = NEW_COOKIE;
  stored: string[] = [];
  open = false;
  waitedMs = 0;

  async healthy() {
    this.calls.push("healthy");
    return this.healthyNow;
  }
  async savedSession() {
    this.calls.push("savedSession");
    if (this.saved === null) throw new Failure("no saved sign-in");
    return this.saved;
  }
  async probe(request: Probe): Promise<ProbeResult> {
    this.calls.push(`probe ${request.method} ${request.path}`);
    if (this.brokenStatus !== null) return { status: this.brokenStatus, location: "" };
    return request.cookie !== undefined && this.valid.has(request.cookie) ? { status: 200, location: "" } : { status: 303, location: "/signin" };
  }
  async openBrowser(): Promise<SignInBrowser> {
    this.calls.push("openBrowser");
    this.open = true;
    return {
      startDeviceFlow: async () => {
        this.calls.push("startDeviceFlow");
        return { ...this.device };
      },
      waitForApp: async (timeoutMs) => {
        this.calls.push("waitForApp");
        this.waitedMs = timeoutMs;
        if (this.outcome === "app") this.valid.add(this.cookie);
        return this.outcome;
      },
      login: async () => LOGIN,
      sessionCookie: async () => (this.outcome === "app" ? this.cookie : ""),
      close: async () => {
        this.calls.push("close");
        this.open = false;
      },
    };
  }
  async save(value: string) {
    this.calls.push("save");
    this.stored.push(value);
  }
  print(line: string) {
    this.printed.push(line);
  }
  secret(value: string) {
    this.secrets.push(value);
  }
}

async function signInFailure(stand: SignInStand, options: { force?: boolean } = {}): Promise<string> {
  try {
    await runSignIn(stand, options);
  } catch (error) {
    assert.ok(error instanceof Failure, `expected a Failure, got ${String(error)}`);
    assert.equal(stand.open, false, "Edge is always closed");
    const line = failureLine(error, stand.secrets, "remote");
    for (const secret of [USER_CODE, NEW_COOKIE, COOKIE]) assert.ok(!line.includes(secret));
    return line;
  }
  assert.fail("expected the sign-in to fail");
}

test("remote -- signin reuses a saved sign-in the server still accepts: no browser, no device flow, nothing saved", async () => {
  const stand = new SignInStand();
  stand.saved = COOKIE;
  stand.valid.add(COOKIE);
  assert.deepEqual(await runSignIn(stand), { login: "", reused: true });
  assert.deepEqual(stand.calls, ["healthy", "savedSession", "probe GET /"]);
  assert.deepEqual(stand.stored, []);
  assert.ok(stand.secrets.includes(COOKIE));
  assert.deepEqual(stand.printed, [
    "remote: the saved sign-in in data/remote-session still works (GET / 200); no new device flow (npm run remote -- signin --force starts one anyway)",
  ]);
});

test("remote -- signin starts one device flow when nothing is saved, the server rejects the saved sign-in, or --force asks for it", async () => {
  for (const [label, prepare, force] of [
    ["nothing saved", (s: SignInStand) => void s, false],
    ["rejected", (s: SignInStand) => void (s.saved = COOKIE), false],
    ["forced", (s: SignInStand) => void (s.saved = COOKIE, s.valid.add(COOKIE)), true],
  ] as const) {
    const stand = new SignInStand();
    prepare(stand);
    assert.deepEqual(await runSignIn(stand, { force }), { login: LOGIN, reused: false }, label);
    const before = force ? ["healthy"] : stand.saved === null ? ["healthy", "savedSession"] : ["healthy", "savedSession", "probe GET /"];
    assert.deepEqual(stand.calls, [...before, "openBrowser", "startDeviceFlow", "waitForApp", "probe GET /", "save", "close"], label);
    assert.deepEqual(stand.stored, [NEW_COOKIE]);
    assert.equal(stand.waitedMs, 15 * 60 * 1000, "15 minutes, once");
    assert.ok(stand.secrets.includes(USER_CODE) && stand.secrets.includes(NEW_COOKIE));
    const text = stand.printed.join("\n");
    assert.ok(!text.includes(NEW_COOKIE), "the cookie is never printed");
    assert.equal(stand.printed.filter((l) => l.includes(USER_CODE)).length, 1, "the code is shown once");
    assert.match(text, /remote: open https:\/\/github\.com\/login\/device and enter the code WDJB-MJHT as the owner within 15 minutes/);
    assert.match(text, /remote: signed in as dunalduck0; the session cookie is saved in data\/remote-session, readable by this account only, and never printed/);
    if (label === "rejected") assert.match(text, /the server no longer accepts the saved sign-in/);
  }
});

test("remote -- signin fails safely: no health, an odd answer to the saved sign-in, an unsafe device page, a refusal, a timeout or an unaccepted cookie saves nothing", async () => {
  const down = new SignInStand();
  down.healthyNow = false;
  assert.match(await signInFailure(down), /^remote FAILED — https:\/\/192\.168\.1\.55:4143 is not healthy with the deployed certificate; run npm run deploy first$/);
  assert.deepEqual(down.calls, ["healthy"]);

  const odd = new SignInStand();
  odd.saved = COOKIE;
  odd.brokenStatus = 500;
  assert.equal(await signInFailure(odd), "remote FAILED — GET / with the saved sign-in answered 500; no device flow was started");
  assert.ok(!odd.calls.includes("openBrowser"));

  const cases: [string, (s: SignInStand) => void, RegExp][] = [
    ["link", (s) => (s.device = { ...s.device, verificationUri: "https://attacker.example/login/device" }), /the device page does not link to https:\/\/github\.com\/login\/device; nothing was saved/],
    ["code", (s) => (s.device = { ...s.device, userCode: "" }), /the device page showed no user code; nothing was saved/],
    ["refused", (s) => (s.outcome = "refused"), /the sign-in was refused or expired; nothing was saved; run npm run remote -- signin to try again/],
    ["timeout", (s) => (s.outcome = "timeout"), /the code was not entered within 15 minutes; nothing was saved/],
    ["no cookie", (s) => (s.cookie = ""), /the browser has no session cookie after signing in; nothing was saved/],
    ["unaccepted", (s) => (s.brokenStatus = 401), /GET \/ with the new session cookie answered 401, not 200; nothing was saved/],
  ];
  for (const [label, prepare, expected] of cases) {
    const stand = new SignInStand();
    prepare(stand);
    assert.match(await signInFailure(stand), expected, label);
    assert.deepEqual(stand.stored, [], label);
    assert.equal(stand.calls.filter((c) => c === "startDeviceFlow").length, 1, "never a second device flow");
    assert.equal(stand.calls.at(-1), "close");
  }
});
