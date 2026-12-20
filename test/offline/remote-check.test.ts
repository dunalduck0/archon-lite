// Flow 4 remote check (`npm run test:remote`, A-11/A-12): step order, verdicts, one sanitized
// failure line and clean-up over a stand-in service and browser. Offline: no SSH, Edge or Copilot.
import assert from "node:assert/strict";
import { test } from "node:test";
import { KEY_FILE } from "../../src/access/access.ts";
import { RESUME_NOTICE as SESSIONS_RESUME_NOTICE, RESTART_NOTICE } from "../../src/sessions/sessions.ts";
import {
  codeWord,
  failureLine,
  KEY_FORMAT,
  KEY_PATH,
  OUTAGE_PROMPT,
  PROMPT_PREFIX,
  RECALL_PROMPT,
  RESUME_NOTICE,
  rememberPrompt,
  runRemoteCheck,
} from "../../scripts/remote-check.ts";
import type { ImportedArchive, PageState, RemoteBrowser, RemoteCheckOps, RemoteCheckOptions, ServiceInstance, ShownMessage } from "../../scripts/remote-check.ts";
import { ARENA, Failure, SERVICE_URL } from "../../scripts/ubuntu.ts";

const KEY = "k".repeat(43);
const WORD = "kestrel-4821";
const CHECK_SESSION = "11111111-2222-4333-8444-555555555555";
/** Two settled v0.2 sessions and one saved mid-reply (it loads with a restart notice, so its count is not compared). */
const IMPORTED = [
  { id: "39c809a6-e24a-41be-85f8-e9ebedb74d72", messages: 4, settled: true },
  { id: "c23be96e-3732-4db4-a2b5-b9442fce1a5e", messages: 2, settled: true },
  { id: "c56ed28e-228d-4630-b4ce-99cf50c678a1", messages: 6, settled: false },
];

type Reply = (prompt: string, history: ShownMessage[]) => ShownMessage[];

/** Remembers the word only when the conversation saw it, like the real agent after a resume. */
const remembering: Reply = (prompt, history) => {
  if (prompt === RECALL_PROMPT) {
    const told = history.some((m) => m.role === "user" && m.text.includes(WORD));
    return [{ role: "assistant", text: told ? `The code word is ${WORD.toUpperCase()}.` : "I do not know." }];
  }
  return [{ role: "assistant", text: "Noted, I will remember it." }];
};

/** An in-memory service, host and browser. */
class Stand implements RemoteCheckOps {
  calls: string[] = [];
  printed: string[] = [];
  healthyNow = true;
  active = "active";
  invocation = 1;
  restartFailures = 0;
  restartKeepsInstance = false;
  restartForgetsTokens = false;
  restartLosesHistory = false;
  restartHold: Promise<void> | undefined;
  /** Polls for which a turn shows as running. */
  runningPolls = 2;
  reply: Reply = remembering;
  key = KEY;
  keyForm = true;
  browserOpen = false;
  closed = 0;
  sent: string[] = [];
  /** The v0.2 sessions in the newest archive folder, and what the service lists and shows. */
  archive: ImportedArchive = { folder: "sessions.imported-20261220T140000Z", sessions: [...IMPORTED] };
  listed = IMPORTED.map((s) => s.id);
  shownCounts = new Map(IMPORTED.map((s) => [s.id, s.messages]));
  /** c1-pg and what the outage does to the service. */
  db: "running" | "exited" = "running";
  dbUpFailures = 0;
  dbStopHold: Promise<void> | undefined;
  outageLogsFailures = true;
  outageChangesInstance = false;
  outageUnhealthy = false;
  outageLosesReply = false;
  journalLines: string[] = [];
  private signedIn = false;
  private history: ShownMessage[] = [];
  /** What the database holds for the check's session (saves fail while c1-pg is stopped). */
  private saved: ShownMessage[] = [];
  private missed = new Set<ShownMessage>();
  private pendingTurn: ShownMessage[] | null = null;
  private polls = 0;
  private url = "";

  async healthy() {
    this.calls.push("healthy");
    return this.healthyNow && !(this.db === "exited" && this.outageUnhealthy);
  }
  async readKey() {
    this.calls.push("readKey");
    return this.key;
  }
  async imported() {
    this.calls.push("imported");
    return this.archive;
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
    return WORD;
  }
  print(line: string) {
    this.printed.push(line);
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
      throw new Failure("c1-archon was restarted on release r, but http://192.168.1.55:4110/healthz did not return 200 within 30 s");
    }
    this.healthyNow = true;
    if (!this.restartKeepsInstance) this.invocation++;
    if (this.restartForgetsTokens) this.signedIn = false;
    if (this.restartLosesHistory) this.history = [];
    else this.history = this.saved.map((m) => ({ ...m }));
  }
  private state(status: number): PageState {
    const keyForm = this.keyForm && !this.signedIn;
    return { url: this.url, status: keyForm ? 401 : status, keyForm, app: !keyForm };
  }
  /** Like Sessions: every change saves the whole session; a failed save logs and the next one catches up. */
  private persist() {
    if (this.db === "running") {
      // A store that saved only the newest change would lose what the outage added.
      this.saved = this.history.filter((m) => !this.missed.has(m)).map((m) => ({ ...m }));
    } else {
      if (this.outageLosesReply) for (const m of this.history) if (!this.saved.some((s) => s.text === m.text)) this.missed.add(m);
      if (this.outageLogsFailures) this.journalLines.push(`Dec 20 node[1]: session ${CHECK_SESSION} save failed: ECONNREFUSED`);
    }
  }
  private send(prompt: string) {
    this.sent.push(prompt);
    const earlier = [...this.history];
    this.history.push({ role: "user", text: prompt });
    this.persist();
    this.pendingTurn = this.reply(prompt, earlier);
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
          return this.state(200);
        },
        submitKey: async (key) => {
          this.calls.push("submitKey");
          if (key === this.key) {
            this.signedIn = true;
            this.url = `${SERVICE_URL}/`;
          }
          return this.state(200);
        },
        sessionIds: async () => {
          this.calls.push("sessionIds");
          return [...this.listed, ...(this.url.includes(CHECK_SESSION) ? [CHECK_SESSION] : [])];
        },
        startSession: async (prompt) => {
          this.calls.push("startSession");
          this.url = `${SERVICE_URL}/sessions/${CHECK_SESSION}`;
          this.send(prompt);
          return this.url;
        },
        reply: async (prompt) => {
          this.calls.push("reply");
          this.send(prompt);
        },
        reload: async () => {
          this.calls.push("reload");
          return this.state(200);
        },
        history: async () => {
          const id = /\/sessions\/([0-9a-f-]{36})$/.exec(this.url)?.[1];
          if (id !== undefined && id !== CHECK_SESSION) {
            const count = this.shownCounts.get(id) ?? 0;
            return { messages: Array.from({ length: count }, (_, i) => ({ role: i % 2 ? "assistant" : "user", text: `m${i}` }) as ShownMessage), running: false };
          }
          if (this.pendingTurn !== null && ++this.polls > this.runningPolls) {
            this.history.push(...this.pendingTurn);
            this.pendingTurn = null;
            this.persist();
          }
          return { messages: this.history.map((m) => ({ ...m })), running: this.pendingTurn !== null };
        },
      },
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
    const line = failureLine(error, [stand.key]);
    assert.ok(!line.includes(stand.key), "the key never reaches the output");
    assert.ok(!line.includes("\n"), "one line");
    return line;
  }
  assert.fail("expected the check to fail");
}

test("Flows 4–5 pass in order: key form, sign-in, imported sessions, real reply, restart, recall, database outage, catch-up, restart", async () => {
  const stand = new Stand();
  const result = await runRemoteCheck(stand, fast);
  assert.deepEqual(stand.calls, [
    "healthy",
    "readKey",
    "imported",
    "openBrowser",
    "open /",
    "submitKey",
    "sessionIds",
    `open /sessions/${IMPORTED[0]?.id}`,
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
    "close",
    "healthy",
  ]);
  assert.equal(stand.closed, 1);
  assert.equal(stand.db, "running");
  assert.notEqual(result.before, result.after, "a changed service instance");
  assert.equal(result.messages, 8);
  assert.equal(result.imported, 3);
  assert.equal(result.word, WORD);
  assert.equal(stand.sent.length, 4);
  assert.ok(stand.sent.every((p) => p.startsWith(`${PROMPT_PREFIX} `)), "every prompt starts with [test:remote]");
  assert.ok(stand.sent[0]?.includes(WORD), "the first prompt gives the word");
  assert.ok(!stand.sent[1]?.toLowerCase().includes(WORD), "the follow-up omits it");
  assert.equal(stand.sent[2], OUTAGE_PROMPT);
  assert.ok(stand.printed.length > 0);
  assert.ok(stand.printed.every((line) => !line.includes(KEY)), "the key is never printed");
  const text = stand.printed.join("\n");
  assert.match(text, /all 3 imported v0\.2 sessions \(sessions\.imported-20261220T140000Z\) are listed; 39c809a6 shows its 4 messages/);
  assert.match(text, /c1-pg stopped: \/healthz 200, a real reply, 2 failed saves logged for 11111111, same instance 00000002/);
  assert.match(text, /the same 8 messages after c1-pg came back and c1-archon restarted/);
});

test("Flow 4 import evidence: a missing imported ID, a different message count or no archive each fail with one line", async () => {
  const missing = new Stand();
  missing.listed = missing.listed.slice(1);
  assert.match(await failure(missing), /^test:remote FAILED — imported session 39c809a6 is not listed after the move to PostgreSQL$/);
  assert.ok(!missing.calls.includes("startSession"), "nothing is sent");

  const count = new Stand();
  count.shownCounts.set(IMPORTED[0]?.id ?? "", 3);
  assert.match(await failure(count), /imported session 39c809a6 shows 3 messages, its v0\.2 file has 4/);

  const none = new Stand();
  none.archive = { folder: "sessions.imported-20261220T140000Z", sessions: [] };
  assert.match(await failure(none), /no imported v0\.2 sessions in ~\/arena\/c1\/data\/sessions\.imported-20261220T140000Z/);
  assert.ok(!none.calls.includes("openBrowser"));

  const unsettled = new Stand();
  unsettled.archive = { folder: "sessions.imported-x", sessions: IMPORTED.filter((s) => !s.settled) };
  unsettled.listed = unsettled.archive.sessions.map((s) => s.id);
  assert.match(await failure(unsettled), /no settled imported session to compare/);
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
  assert.match(
    await failure(stuck),
    /no failed save .*; c1-pg is still not ready after a restore attempt; run npm run remote -- db up$/,
  );
});

test("only the new follow-up reply counts: an earlier echo of the word or a forgetful agent fails", async () => {
  const stand = new Stand();
  stand.reply = (prompt) => [{ role: "assistant", text: prompt === RECALL_PROMPT ? "I do not know any code word." : `Sure, ${WORD} noted.` }];
  assert.match(await failure(stand), /^test:remote FAILED — the follow-up reply did not contain the code word$/);
});

test("the resume notice (a fresh conversation) or a failure notice fails the check with that fixed text", async () => {
  const fresh = new Stand();
  fresh.reply = (prompt, history) =>
    prompt === RECALL_PROMPT
      ? [{ role: "notice", text: RESUME_NOTICE }, { role: "assistant", text: WORD }]
      : remembering(prompt, history);
  assert.match(await failure(fresh), /the follow-up reply started a fresh conversation/);

  const failed = new Stand();
  failed.reply = () => [{ role: "notice", text: "Copilot could not reply. Try again." }];
  assert.match(await failure(failed), /the first reply failed: the page showed the notice "Copilot could not reply\. Try again\."/);
  assert.ok(!failed.calls.includes("restart"), "no restart after a failed first reply");
});

test("a reply that never ends times out with one line and closes Edge", async () => {
  const stand = new Stand();
  stand.runningPolls = Number.POSITIVE_INFINITY;
  assert.match(await failure(stand, { pollMs: 5, turnTimeoutMs: 50 }), /timed out after 0 s waiting for the first reply/);
});

test("a failed restart fails the check and the service is restarted once more to leave it healthy", async () => {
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

test("an unchanged instance, a lost history or a second key prompt after the restart each fail", async () => {
  const same = new Stand();
  same.restartKeepsInstance = true;
  assert.match(await failure(same), /c1-archon did not come back as a new instance/);

  const lost = new Stand();
  lost.restartLosesHistory = true;
  assert.match(await failure(lost), /the history after the restart differs/);

  const forgot = new Stand();
  forgot.restartForgetsTokens = true;
  assert.match(await failure(forgot), /had to enter the key again/);
});

test("the check needs a healthy service, the key form and a working key", async () => {
  const down = new Stand();
  down.healthyNow = false;
  assert.match(await failure(down), /is not healthy; run npm run deploy/);
  assert.deepEqual(down.calls, ["healthy"], "nothing else runs, no browser opens");

  const open = new Stand();
  open.keyForm = false;
  assert.match(await failure(open), /did not answer a new browser with the key form/);

  const wrong = new Stand();
  const real = wrong.key;
  wrong.readKey = async () => "x".repeat(43);
  wrong.key = real;
  assert.match(await failure(wrong), /the access key did not sign the browser in/);
});

test("failure lines carry no raw error text or secrets", () => {
  const raw = new Error(`page.fill: ${KEY} at Object.<anonymous> (C:\\x.ts:1:1)`);
  assert.equal(failureLine(raw, [KEY]), "test:remote FAILED — unexpected Error");
  assert.equal(failureLine(new Failure(`bad key ${KEY}`), [KEY]), "test:remote FAILED — bad key [redacted]");
  assert.equal(failureLine(new Failure("token=abc123 leaked")), "test:remote FAILED — token=[redacted] leaked");
  assert.equal(failureLine("thrown string"), "test:remote FAILED — unexpected string");
});

test("prompts, code words and the key location match the product", () => {
  const words = new Set(Array.from({ length: 50 }, codeWord));
  assert.ok(words.size > 40, "code words are random");
  for (const word of words) {
    assert.match(word, /^[a-z]+-\d{4}$/);
    assert.ok(rememberPrompt(word).startsWith(`${PROMPT_PREFIX} `));
    assert.ok(rememberPrompt(word).includes(word));
    assert.ok(!RECALL_PROMPT.includes(word));
  }
  assert.equal(RESUME_NOTICE, SESSIONS_RESUME_NOTICE, "the check knows C-03's resume notice");
  assert.ok(OUTAGE_PROMPT.startsWith(`${PROMPT_PREFIX} `));
  assert.notEqual(RESUME_NOTICE, RESTART_NOTICE);
  assert.equal(KEY_PATH, `${ARENA}/data/${KEY_FILE}`, "the service's <dataDir>/access-key");
  assert.match("A".repeat(43), KEY_FORMAT);
  assert.doesNotMatch("A".repeat(42), KEY_FORMAT);
});
