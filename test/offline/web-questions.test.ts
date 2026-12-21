// C-02 questions over HTTP (M-21): a chat-only run's `ask_author` question shows as its own,
// escaped entry with an answer box while the run waits; the answer is a plain form post with
// the page's form token, answering 303 back and continuing the run in the same conversation,
// also after a restart; forged, foreign, empty, over-long, duplicate, stopped and outage
// answers change nothing (A-01, A-03, A-18, A-32, A-33; Flows 5, 7, 8, 9).
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { sessionsFolder } from "../../src/main.ts";
import { STOPPED_NOTICE, answerMessage } from "../../src/sessions/sessions.ts";
import { createFileStore } from "../../src/store/file-store.ts";
import { escapeHtml } from "../../src/web/html.ts";
import { ALREADY_ANSWERED, ANSWER_TOO_LONG, FORGED_CONTROL, NOT_RUN_AUTHOR, RUN_STOPPED, STORE_UNAVAILABLE, TYPE_AN_ANSWER } from "../../src/web/web.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate } from "../support/scripted-agent.ts";
import type { Gate } from "../support/scripted-agent.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions, HttpResult } from "../support/server-fixture.ts";
import { OWNER_ID, storedRun, storedSession } from "../support/store-records.ts";

const QUESTION = 'Which file? <script>alert("q")</script> & more';
const ANSWER = "Use <b>src/app.js</b>\r\nand keep & tests";
/** The answer as the server keeps it: line breaks normalized. */
const SAVED_ANSWER = "Use <b>src/app.js</b>\nand keep & tests";

async function fixture(t: TestContext, options: FixtureOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  t.after(() => f.close());
  return f;
}

/** "ask" asks QUESTION; an answer's message replies "Thanks." (held while `gate` is shut); others echo. */
function asking(gate?: Gate): FixtureOptions {
  return {
    reply: (prompt) => {
      if (prompt === "ask") return { toolCalls: [{ name: "ask_author", args: { question: QUESTION } }], deltas: ["I asked."] };
      if (prompt.startsWith("The author answered")) return gate ? { deltas: ["Thanks"], hold: gate.promise, final: "Thanks." } : { deltas: ["Thanks."] };
      return { deltas: [`ok: ${prompt}`] };
    },
  };
}

/** The answer form on the page: its action and form token. */
function answerForm(body: string): { path: string; token: string } | undefined {
  const m = /<form class="answer" method="post" action="([^"]+)"><input type="hidden" name="form_token" value="([^"]*)">/.exec(body);
  return m ? { path: String(m[1]), token: String(m[2]) } : undefined;
}

const controlAlert = (body: string) => /<p class="error control" role="alert">([^<]*)<\/p>/.exec(body)?.[1];
const tokenOf = (body: string) => String(/name="form_token" value="([^"]*)"/.exec(body)?.[1]);
const stopOf = (body: string) => /<form class="run-control stop" method="post" action="([^"]+)">/.exec(body)?.[1];

async function page(f: Fixture, path: string): Promise<string> {
  const res = await f.request({ path });
  assert.equal(res.status, 200, path);
  return res.body;
}

async function until(f: Fixture, path: string, condition: (body: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const body = await page(f, path);
    if (condition(body)) return body;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function backTo(res: HttpResult, path: string): void {
  assert.equal(res.status, 303);
  assert.equal(res.headers.location, path);
}

/** Starts a chat-only session whose run asks, and waits for the answer box. */
async function startAsking(f: Fixture): Promise<{ path: string; body: string; form: { path: string; token: string } }> {
  const res = await f.request({ path: "/sessions", form: { prompt: "ask" } });
  assert.equal(res.status, 303);
  const path = String(res.headers.location);
  const body = await until(f, path, (b) => answerForm(b) !== undefined, "the answer box");
  const form = answerForm(body);
  assert.ok(form);
  return { path, body, form };
}

const QUESTION_ENTRY = `<li class="message question"><div class="role">Question</div><div class="text">${escapeHtml(QUESTION)}</div>`;

test("Flow 8 over forms: the question is an escaped entry with an answer box; the answer continues the run in the same conversation (C-02, A-03, A-33)", async (t) => {
  const f = await fixture(t, asking());
  const { path, body, form } = await startAsking(f);
  assert.ok(body.includes(QUESTION_ENTRY), "the question, escaped, as its own entry");
  assert.ok(!body.includes("<script>alert"), "no markup from the model");
  assert.ok(body.includes('<p class="session-status state-waiting">Waiting for your answer</p>'));
  const runId = String(/\/runs\/([0-9a-f-]{36})\/answer/.exec(form.path)?.[1]);
  assert.equal(form.path, `${path}/runs/${runId}/answer`);
  assert.ok(
    body.includes(
      `<form class="answer" method="post" action="${path}/runs/${runId}/answer"><input type="hidden" name="form_token" value="${form.token}">` +
        `<label for="answer-${runId}">Your answer</label><textarea id="answer-${runId}" name="answer" rows="3" maxlength="20000" required></textarea>` +
        `<button type="submit">Answer</button></form></li>`,
    ),
  );
  assert.ok(body.includes('<div class="text">I asked.</div>'), "the reply after asking is kept");
  assert.ok(!body.includes("Copilot is replying"), "no model request is open");
  assert.ok(!body.includes("ask_author"), "ask_author is not a tool entry");

  backTo(await f.request({ path: form.path, form: { form_token: form.token, answer: ANSWER } }), path);
  const done = await until(f, path, (b) => runsEnded(b) && b.includes("state-done"), "the answered run to finish");
  assert.ok(done.includes(`<li class="message answer"><div class="role">Answer</div><div class="text">${escapeHtml(SAVED_ANSWER)}</div></li>`));
  assert.ok(done.includes(`${QUESTION_ENTRY}</li>`), "an answered question has no box and is not cancelled");
  assert.ok(!done.includes("Cancelled"));
  assert.ok(done.includes('<div class="text">Thanks.</div>'));
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["ask", answerMessage(SAVED_ANSWER)]);
  assert.equal(new Set(f.agent.sent.map((s) => s.conversation)).size, 1, "the answer went to the same conversation");
});

test("a waiting question survives a restart: the page still offers the box and the answer continues the run (A-11, A-33, Flow 9)", async (t) => {
  const f = await fixture(t, asking());
  const { path } = await startAsking(f);
  await f.restart();
  const after = await until(f, path, (b) => answerForm(b) !== undefined, "the answer box after the restart");
  assert.ok(after.includes(QUESTION_ENTRY));
  assert.ok(after.includes("Waiting for your answer"));
  const form = answerForm(after);
  assert.ok(form);
  backTo(await f.request({ path: form.path, form: { form_token: form.token, answer: "after restart" } }), path);
  const done = await until(f, path, (b) => runsEnded(b) && b.includes("Thanks."), "the reply after the restart");
  assert.ok(done.includes('<div class="text">after restart</div>'));
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["ask", answerMessage("after restart")]);
  assert.equal(f.sdk.resumes.length, 1, "the saved conversation was resumed");
  // ask_author is registered alone on create and on resume, with no built-in ask_user handler.
  assert.deepEqual(f.sdk.sessionSettings.map((s) => s.availableTools), [["custom:ask_author"], ["custom:ask_author"]]);
  assert.ok(f.sdk.sessionSettings.every((s) => !("onUserInputRequest" in s)));
});

test("forged, empty, over-long, duplicate and outage answers change nothing; the typed answer is kept (A-01, A-18, Flow 5)", async (t) => {
  const gate = createGate();
  t.after(() => gate.release());
  const f = await fixture(t, asking(gate));
  const { path, form } = await startAsking(f);
  for (const forged of [{ answer: "x" }, { form_token: `${form.token}x`, answer: "x" }]) {
    const res = await f.request({ path: form.path, form: forged });
    assert.equal(res.status, 403);
    assert.equal(res.body, FORGED_CONTROL);
  }
  for (const blank of ["", "  \r\n "]) {
    const res = await f.request({ path: form.path, form: { form_token: form.token, answer: blank } });
    assert.equal(res.status, 400);
    assert.equal(controlAlert(res.body), TYPE_AN_ANSWER);
  }
  const long = `${"é".repeat(20_000)}!`;
  const tooLong = await f.request({ path: form.path, form: { form_token: form.token, answer: long } });
  assert.equal(tooLong.status, 413);
  assert.equal(controlAlert(tooLong.body), ANSWER_TOO_LONG);
  assert.ok(tooLong.body.includes(`required>${long}</textarea>`), "the answer typed is shown again");
  assert.equal(ANSWER_TOO_LONG, "Answers can be at most 20,000 characters.");

  f.storeDown = true;
  const outage = await f.request({ path: form.path, form: { form_token: form.token, answer: "during <outage>" } });
  f.storeDown = false;
  assert.equal(outage.status, 503);
  assert.equal(controlAlert(outage.body), STORE_UNAVAILABLE);
  assert.ok(outage.body.includes(`required>${escapeHtml("during <outage>")}</textarea>`), "the answer is kept for answering again");
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["ask"], "nothing was sent");
  assert.ok((await page(f, path)).includes("Waiting for your answer"), "still waiting");

  // A browser's CRLF counts as one character: 10,000 line breaks and a letter fit.
  backTo(await f.request({ path: form.path, form: { form_token: form.token, answer: `${"\r\n".repeat(10_000)}y` } }), path);
  await until(f, path, (b) => b.includes("Copilot is replying"), "the answered run to continue");
  const again = await f.request({ path: form.path, form: { form_token: form.token, answer: "twice" } });
  assert.equal(again.status, 409);
  assert.equal(controlAlert(again.body), ALREADY_ANSWERED);
  gate.release();
  await until(f, path, (b) => runsEnded(b) && b.includes("Thanks."), "the reply");
  assert.equal(f.agent.sent.filter((s) => s.prompt.startsWith("The author answered")).length, 1, "answered once");
});

test("Stop cancels a waiting question: it shows Cancelled with no box, and a late answer is 409 (Flow 7, A-32)", async (t) => {
  const f = await fixture(t, asking());
  const { path, body, form } = await startAsking(f);
  const stop = stopOf(body);
  assert.ok(stop);
  backTo(await f.request({ path: stop, form: { form_token: tokenOf(body) } }), path);
  const stopped = await page(f, path);
  assert.ok(stopped.includes(`${QUESTION_ENTRY}<div class="question-state">Cancelled</div></li>`));
  assert.equal(answerForm(stopped), undefined);
  assert.ok(stopped.includes(STOPPED_NOTICE));
  const late = await f.request({ path: form.path, form: { form_token: form.token, answer: "too late" } });
  assert.equal(late.status, 409);
  assert.equal(controlAlert(late.body), RUN_STOPPED);
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["ask"], "a late answer cannot restart it");
  assert.ok(!(await page(f, path)).includes("too late"));
});

test("only the run's author can answer: another author's waiting run is 403 with the fixed text (A-32)", async (t) => {
  const f = await fixture(t);
  const id = "6b6b6b6b-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const theirs = storedRun(1, { authorId: 77, state: "waiting", outcome: undefined, endedAt: undefined, question: "Theirs?" });
  const store = createFileStore(sessionsFolder(f.dataDir), { ownerId: OWNER_ID, log: () => {} });
  try {
    await store.save(
      storedSession({
        id,
        state: "idle",
        messages: [
          { role: "user", text: theirs.prompt, runId: theirs.id },
          { role: "question", text: "Theirs?", runId: theirs.id },
        ],
        runs: [theirs],
        eventSeq: 2,
      }),
    );
  } finally {
    await store.close();
  }
  await f.restart();
  const path = `/sessions/${id}`;
  const body = await page(f, path);
  const form = answerForm(body);
  assert.ok(form, "the page offers the box; the server decides");
  const res = await f.request({ path: form.path, form: { form_token: form.token, answer: "mine" } });
  assert.equal(res.status, 403);
  assert.equal(controlAlert(res.body), escapeHtml(NOT_RUN_AUTHOR));
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(f.agent.sent, [], "nothing started");
  assert.ok((await page(f, path)).includes("Waiting for your answer"));
});
