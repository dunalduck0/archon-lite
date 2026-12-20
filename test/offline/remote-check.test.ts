// Flows 4–5 remote check (`npm run test:remote`, A-11/A-12, A-19/A-20): step order, verdicts, one
// sanitized failure line and clean-up over a stand-in service, browser and host. Offline: no SSH,
// Edge, GitHub or Copilot.
import assert from "node:assert/strict";
import { test } from "node:test";
import { RESUME_NOTICE as SESSIONS_RESUME_NOTICE, RESTART_NOTICE } from "../../src/sessions/sessions.ts";
import {
  CATCH_UP_PROMPT,
  CODE_WORD_PROMPT,
  codeWord,
  failureLine,
  FOREIGN_ORIGIN,
  OUTAGE_PROMPT,
  PROMPT_PREFIX,
  RECALL_PROMPT,
  RESUME_NOTICE,
  rememberPrompt,
  runRemoteCheck,
} from "../../scripts/remote-check.ts";
import type {
  PageState,
  PreDeploySession,
  Probe,
  ProbeResult,
  RemoteBrowser,
  RemoteCheckOps,
  RemoteCheckOptions,
  ServiceInstance,
  ShownMessage,
} from "../../scripts/remote-check.ts";
import { Failure, OWNER_GITHUB_ID, SERVICE_URL } from "../../scripts/ubuntu.ts";

const LOGIN = "dunalduck0";
const COOKIE = "c".repeat(40);
const FORM_TOKEN = "f".repeat(43);
const WORD = "kestrel-4821";
const OLD_WORD = "amber-1234";
const OLD = "46cdbdcd-c936-4e2a-8710-da9555d9ab26";
const OTHER = "39c809a6-e24a-41be-85f8-e9ebedb74d72";
const CHECK_SESSION = "11111111-2222-4333-8444-555555555555";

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
/** Only for the conversations this run starts; the pre-deploy session keeps remembering. */
const inNewSessions = (reply: Reply): Reply => (prompt, history) =>
  history.some((m) => m.text.includes(OLD_WORD)) ? remembering(prompt, history) : reply(prompt, history);

const copy = (messages: ShownMessage[]) => messages.map((m) => ({ ...m }));

/** An in-memory service, host, browser and database. */
class Stand implements RemoteCheckOps {
  calls: string[] = [];
  printed: string[] = [];
  secrets: string[] = [];
  healthyNow = true;
  legacyOpen = false;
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
  reply: Reply = remembering;
  word = WORD;
  browserOpen = false;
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
  signInWorks = true;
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
  private valid = new Set<string>();
  private cookie = "";
  private cookies = 0;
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
  async legacyClosed() {
    this.calls.push("legacyClosed");
    return !this.legacyOpen;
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
      throw new Failure("c1-archon and c1-oauth-standin were restarted on release r, but https://192.168.1.55:4143/healthz did not return 200 within 30 s");
    }
    this.healthyNow = true;
    if (!this.restartKeepsInstance) this.invocation++;
    if (this.restartEndsSessions) this.valid.clear();
    if (this.restartRotatesCookie && this.valid.delete(this.cookie)) this.issueCookie();
    this.histories = this.restartLosesHistory ? new Map() : new Map([...this.saved].map(([id, h]) => [id, copy(h)]));
  }
  private issueCookie() {
    this.cookie = `${COOKIE}${++this.cookies}`;
    this.valid.add(this.cookie);
  }
  private get signedIn() {
    return this.valid.has(this.cookie);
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
  private send(prompt: string) {
    const id = this.current();
    this.sent.push(prompt);
    const history = this.histories.get(id) ?? [];
    this.histories.set(id, history);
    const earlier = [...history];
    history.push({ role: "user", text: prompt });
    this.persist(id);
    const messages =
      id === OLD && !this.oldHomeMoved
        ? [{ role: "notice" as const, text: RESUME_NOTICE }, { role: "assistant" as const, text: "I do not know." }]
        : this.reply(prompt, earlier);
    this.pendingTurn = { id, messages };
    this.polls = 0;
  }
  async openBrowser(): Promise<RemoteBrowser> {
    this.calls.push("openBrowser");
    this.browserOpen = true;
    return {
      page: {
        open: async (url) => {
          this.calls.push(`open ${new URL(url).pathname}`);
          this.url = url;
          return this.state();
        },
        signIn: async () => {
          this.calls.push("signIn");
          if (this.signInWorks) {
            this.issueCookie();
            this.url = `${SERVICE_URL}/`;
          }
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
          return [...this.listed, ...(this.histories.has(CHECK_SESSION) ? [CHECK_SESSION] : [])];
        },
        startSession: async (prompt) => {
          this.calls.push("startSession");
          this.url = `${SERVICE_URL}/sessions/${CHECK_SESSION}`;
          this.histories.set(CHECK_SESSION, []);
          this.send(prompt);
          return this.url;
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
          if (this.signOutEndsSession) this.valid.delete(this.cookie);
          this.cookie = "";
          return this.state();
        },
      },
      sessionCookie: async () => this.cookie,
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

test("Flows 4–5 pass in order: anonymous redirect, sign-in, authors, pre-deploy resume, reply, restart, recall, outage, catch-up, forged and real sign-out", async () => {
  const stand = new Stand();
  const result = await runRemoteCheck(stand, fast);
  assert.deepEqual(stand.calls, [
    "healthy",
    "legacyClosed",
    "preDeploySession",
    "probe GET /",
    "openBrowser",
    "open /",
    "signIn",
    "login",
    "authors",
    "sessionIds",
    `open /sessions/${OLD}`,
    "reply",
    "startSession",
    "instance",
    "restart",
    "instance",
    "reload",
    "reply",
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
    "signOut",
    "probe GET /",
    "close",
    "healthy",
  ]);
  assert.equal(stand.closed, 1);
  assert.equal(stand.db, "running");
  assert.notEqual(result.before, result.after, "a changed service instance");
  assert.equal(result.messages, 8);
  assert.equal(result.preDeploy, OLD);
  assert.equal(result.sessions, 2);
  assert.equal(result.login, LOGIN);
  assert.equal(result.word, WORD);
  assert.equal(stand.sent.length, 5);
  assert.ok(stand.sent.every((p) => p.startsWith(`${PROMPT_PREFIX} `)), "every prompt starts with [test:remote]");
  assert.equal(stand.sent[0], RECALL_PROMPT, "the pre-deploy session is asked first");
  assert.ok(stand.sent[1]?.includes(WORD), "the new session's first prompt gives the word");
  assert.ok(!stand.sent[2]?.toLowerCase().includes(WORD), "the follow-up omits it");
  assert.equal(stand.sent[3], OUTAGE_PROMPT);
  assert.ok(stand.secrets.includes(FORM_TOKEN) && stand.secrets.some((s) => s.startsWith(COOKIE)), "the cookie and form token are registered as secrets");
  const text = stand.printed.join("\n");
  assert.ok(!text.includes(COOKIE) && !text.includes(FORM_TOKEN), "never printed");
  assert.match(text, /\/healthz 200 with the deployed certificate; 192\.168\.1\.55:4110 is closed/);
  assert.match(text, /a signed-out GET \/ is sent to \/signin \(303\)/);
  assert.match(text, /signed in through the OAuth stand-in as dunalduck0/);
  assert.match(text, new RegExp(`all 2 sessions are authored by the owner ${OWNER_GITHUB_ID} \\(read-only SQL\\) and listed`));
  assert.match(text, /the pre-deploy session 46cdbdcd \(8 messages\) resumed and recalled its code word/);
  assert.match(text, /still signed in with the same cookie/);
  assert.match(text, /c1-pg stopped: \/healthz 200, a real reply, 2 failed saves logged for 11111111, same instance 00000002/);
  assert.match(text, /the same 8 messages after c1-pg came back and c1-archon restarted/);
  assert.match(text, /refused \(403\); still signed in/);
  assert.match(text, /Sign out worked; the old cookie is sent to \/signin/);
});

test("the check needs pinned health and the plain-HTTP port closed before anything else", async () => {
  const down = new Stand();
  down.healthyNow = false;
  assert.match(await failure(down), /is not healthy with the deployed certificate; run npm run deploy/);
  assert.deepEqual(down.calls, ["healthy"], "nothing else runs, no browser opens");

  const legacy = new Stand();
  legacy.legacyOpen = true;
  assert.match(await failure(legacy), /^test:remote FAILED — 192\.168\.1\.55:4110 still accepts connections; v0\.4 serves HTTPS only$/);
  assert.deepEqual(legacy.calls, ["healthy", "legacyClosed"]);
});

test("a signed-out GET / that is not sent to /signin, or a sign-in that does not reach the app, fails (C-10)", async () => {
  const open = new Stand();
  open.anonymous = { status: 200, location: "" };
  assert.match(await failure(open), /a signed-out GET \/ answered 200, not a redirect to \/signin/);
  assert.ok(!open.calls.includes("openBrowser"));

  const refused = new Stand();
  refused.signInWorks = false;
  assert.match(await failure(refused), /signing in through the OAuth stand-in did not reach the app/);
  assert.equal(refused.sent.length, 0);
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
  forgot.reply = (prompt) => [{ role: "assistant", text: prompt === RECALL_PROMPT ? "No idea." : "ok" }];
  assert.match(await failure(forgot), /the pre-deploy session 46cdbdcd did not recall its code word/);

  const same = new Stand();
  same.word = OLD_WORD;
  assert.match(await failure(same), /the code word is not new/);
  assert.ok(!same.calls.includes("openBrowser"));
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
  stand.reply = inNewSessions((prompt) => [{ role: "assistant", text: prompt === RECALL_PROMPT ? "I do not know any code word." : `Sure, ${WORD} noted.` }]);
  assert.match(await failure(stand), /^test:remote FAILED — the follow-up reply did not contain the code word$/);
});

test("the resume notice (a fresh conversation) or a failure notice fails the check with that fixed text", async () => {
  const fresh = new Stand();
  fresh.reply = inNewSessions((prompt, history) =>
    prompt === RECALL_PROMPT ? [{ role: "notice", text: RESUME_NOTICE }, { role: "assistant", text: WORD }] : remembering(prompt, history),
  );
  assert.match(await failure(fresh), /the follow-up reply started a fresh conversation/);

  const failed = new Stand();
  failed.reply = inNewSessions(() => [{ role: "notice", text: "Copilot could not reply. Try again." }]);
  assert.match(await failure(failed), /the first reply failed: the page showed the notice "Copilot could not reply\. Try again\."/);
  assert.ok(!failed.calls.includes("restart"), "no restart after a failed first reply");
});

test("a reply that never ends times out with one line and closes Edge", async () => {
  const stand = new Stand();
  stand.runningPolls = Number.POSITIVE_INFINITY;
  assert.match(await failure(stand, { pollMs: 5, turnTimeoutMs: 50 }), /timed out after 0 s waiting for the pre-deploy session's reply/);
});

test("a failed restart fails the check and the units are restarted once more to leave the service healthy", async () => {
  const stand = new Stand();
  stand.restartFailures = 1;
  assert.match(await failure(stand), /^test:remote FAILED — the service restart failed: c1-archon and c1-oauth-standin were restarted on release r, but .*healthz did not return 200/);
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

test("A-01: an accepted forged sign-out or a cookie that still works after Sign out fails", async () => {
  const cross = new Stand();
  cross.forged = "cross-site";
  assert.match(await failure(cross), /a forged sign-out answered 303 \(cross-site\) and 403 \(no form token\), not 403/);

  const tokenless = new Stand();
  tokenless.forged = "tokenless";
  assert.match(await failure(tokenless), /a forged sign-out answered 403 \(cross-site\) and 303 \(no form token\), not 403/);

  const lingering = new Stand();
  lingering.signOutEndsSession = false;
  assert.match(await failure(lingering), /the signed-out cookie still answered 200 on GET \/, not a redirect to \/signin/);
});

test("failure lines carry no raw error text or secrets", () => {
  const raw = new Error(`page.fill: ${COOKIE} at Object.<anonymous> (C:\\x.ts:1:1)`);
  assert.equal(failureLine(raw, [COOKIE]), "test:remote FAILED — unexpected Error");
  assert.equal(failureLine(new Failure(`bad cookie ${COOKIE}`), [COOKIE]), "test:remote FAILED — bad cookie [redacted]");
  assert.equal(failureLine(new Failure("token=abc123 leaked")), "test:remote FAILED — token=[redacted] leaked");
  assert.equal(failureLine("thrown string"), "test:remote FAILED — unexpected string");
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
  assert.ok(OUTAGE_PROMPT.startsWith(`${PROMPT_PREFIX} `));
  assert.notEqual(RESUME_NOTICE, RESTART_NOTICE);
  assert.notEqual(new URL(FOREIGN_ORIGIN).origin, new URL(SERVICE_URL).origin);
});
