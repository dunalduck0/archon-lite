// C-02 Stop, withdraw and Resume over HTTP (M-20): plain form posts with the page's form token,
// answering 303 back to the session or a fixed refusal; forged, foreign, mismatched,
// queue-jumping and outage posts change nothing (A-01, A-18, A-31, A-32; Flows 5, 7).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { sessionsFolder } from "../../src/main.ts";
import { RESUME_MESSAGE, STOPPED_NOTICE } from "../../src/sessions/sessions.ts";
import { createFileStore } from "../../src/store/file-store.ts";
import { escapeHtml } from "../../src/web/html.ts";
import { FORGED_CONTROL, NOT_RUN_AUTHOR, RESUME_WHEN_FREE, RUN_ENDED, STORE_UNAVAILABLE } from "../../src/web/web.ts";
import { runsEnded } from "../support/runs.ts";
import { createGate } from "../support/scripted-agent.ts";
import type { Gate } from "../support/scripted-agent.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions, HttpResult } from "../support/server-fixture.ts";
import { OWNER_ID, storedRun, storedSession } from "../support/store-records.ts";
import { waitFor } from "../support/wait.ts";

async function fixture(t: TestContext, options: FixtureOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  t.after(() => f.close());
  return f;
}

/** Replies that stream "<prompt>: first" and hold until the prompt's gate opens; others answer at once. */
function gated(gates: Record<string, Gate>): FixtureOptions {
  return { reply: (prompt) => (gates[prompt] ? { deltas: [`${prompt}: first`], hold: gates[prompt].promise, final: `${prompt}: final` } : { deltas: [`ok: ${prompt}`] }) };
}

/** Each Stop or Resume form on the page: its action and form token. */
function controls(body: string, action: "stop" | "resume"): Array<{ path: string; token: string }> {
  const pattern = new RegExp(`<form class="run-control ${action}" method="post" action="([^"]+)"><input type="hidden" name="form_token" value="([^"]*)"><button type="submit">`, "g");
  return [...body.matchAll(pattern)].map((m) => ({ path: String(m[1]), token: String(m[2]) }));
}

const controlAlert = (body: string) => /<p class="error control" role="alert">([^<]*)<\/p>/.exec(body)?.[1];
const tokenOf = (body: string) => String(/name="form_token" value="([^"]*)"/.exec(body)?.[1]);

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

async function startLong(f: Fixture): Promise<{ path: string; body: string }> {
  const res = await f.request({ path: "/sessions", form: { prompt: "long" } });
  assert.equal(res.status, 303);
  const path = String(res.headers.location);
  const body = await until(f, path, (b) => b.includes("long: first") && controls(b, "stop").length === 1, "the reply to stream");
  return { path, body };
}

test("Flow 7 over forms: Stop keeps the partial reply and adds the notice; a queued run is withdrawn; Resume continues once the session is free (C-02, A-32)", async (t) => {
  const long = createGate();
  t.after(() => long.release());
  const f = await fixture(t, gated({ long }));
  const { path, body } = await startLong(f);
  assert.equal(controls(body, "resume").length, 0, "no Resume while running");
  const sent = await f.request({ path: `${path}/messages`, form: { prompt: "withdraw me" } });
  backTo(sent, path);
  const queuedPage = await until(f, path, (b) => b.includes('class="queued"'), "the queued run");
  const [stopRunning, stopQueued] = controls(queuedPage, "stop");
  assert.ok(stopRunning && stopQueued, "the running prompt and the queued run each have Stop");
  assert.match(queuedPage, /<li data-run="[0-9a-f-]{36}">withdraw me<span class="run-state state-queued">Queued<\/span><form class="run-control stop"/);

  backTo(await f.request({ path: stopQueued.path, form: { form_token: stopQueued.token } }), path);
  const withdrawn = await page(f, path);
  assert.ok(!withdrawn.includes('class="queued"'), "the queue is empty");
  assert.match(withdrawn, /<section class="withdrawn" aria-label="Withdrawn"><h2>Withdrawn \(1\)<\/h2><ol><li data-run="[0-9a-f-]{36}">withdraw me<span class="run-state state-stopped">Stopped<\/span><\/li>/);
  assert.ok(!withdrawn.includes('<div class="text">withdraw me</div>'), "a withdrawn prompt never joins the history");

  backTo(await f.request({ path: stopRunning.path, form: { form_token: stopRunning.token } }), path);
  const stopped = await until(f, path, (b) => controls(b, "resume").length === 2, "Resume to be offered");
  assert.ok(stopped.includes('<div class="text">long: first</div>'), "the partial reply is kept");
  assert.ok(stopped.includes(`<li class="message notice" role="alert"><div class="role">Notice</div><div class="text">${STOPPED_NOTICE}</div></li>`));
  assert.match(stopped, /<div class="text">long<\/div><div class="run-state state-stopped">Stopped<\/div><form class="run-control resume"/);
  assert.ok(!stopped.includes("Copilot is replying"));
  assert.equal(controls(stopped, "stop").length, 0);
  // The same Stop again changes nothing.
  backTo(await f.request({ path: stopRunning.path, form: { form_token: stopRunning.token } }), path);

  const resume = controls(stopped, "resume")[0];
  assert.ok(resume);
  backTo(await f.request({ path: resume.path, form: { form_token: resume.token } }), path);
  const done = await until(f, path, (b) => runsEnded(b) && b.includes("state-done"), "the resumed run to finish");
  assert.ok(done.includes(`<div class="text">ok: ${RESUME_MESSAGE}</div>`));
  assert.equal(done.split('<div class="text">long</div>').length - 1, 1, "the prompt is not repeated");
  assert.deepEqual(
    f.agent.sent.map((s) => s.prompt),
    ["long", RESUME_MESSAGE],
    "the withdrawn run never started; the Resume sent the continuation",
  );
  assert.equal(f.sdk.resumes.length, 1, "the Resume continued the saved conversation");
});

test("a forged, missing or other browser's form token is 403 and changes nothing; signed out is 401 (A-01, A-19)", async (t) => {
  const long = createGate();
  t.after(() => long.release());
  const f = await fixture(t, gated({ long }));
  const { path, body } = await startLong(f);
  const [stop] = controls(body, "stop");
  assert.ok(stop);
  for (const form of [{}, { form_token: "" }, { form_token: `${stop.token}x` }, { form_token: stop.token.slice(1) }]) {
    const res = await f.request({ path: stop.path, form });
    assert.equal(res.status, 403, JSON.stringify(form));
    assert.equal(res.body, FORGED_CONTROL);
  }
  const first = f.cookie;
  await f.signIn();
  assert.notEqual(f.cookie, first);
  const other = await f.request({ path: stop.path, form: { form_token: stop.token } });
  assert.equal(other.status, 403, "another browser session's token");
  const signedOut = await f.request({ path: stop.path, form: { form_token: stop.token }, headers: { Cookie: undefined } });
  assert.equal(signedOut.status, 401);
  const crossSite = await f.request({ path: stop.path, form: { form_token: tokenOf(await page(f, path)) }, headers: { Origin: "http://evil.example" } });
  assert.equal(crossSite.status, 403);
  const still = await page(f, path);
  assert.ok(still.includes("Copilot is replying"), "the run goes on");
  assert.ok(!still.includes(STOPPED_NOTICE));
  long.release();
  await until(f, path, (b) => b.includes("long: final"), "the reply to finish");
});

test("a run of another session or an unknown run is the lost page; a busy Resume and an ended run are 409; nothing changes (C-02, A-32)", async (t) => {
  const long = createGate();
  t.after(() => long.release());
  const f = await fixture(t, gated({ long }));
  const other = await f.request({ path: "/sessions", form: { prompt: "elsewhere" } });
  const otherPath = String(other.headers.location);
  const otherDone = await until(f, otherPath, runsEnded, "the other session to finish");
  const { path, body } = await startLong(f);
  const [stop] = controls(body, "stop");
  assert.ok(stop);
  const token = tokenOf(body);
  const runId = String(/\/runs\/([0-9a-f-]{36})\/stop/.exec(stop.path)?.[1]);
  const otherId = otherPath.slice("/sessions/".length);
  for (const target of [`${otherPath}/runs/${runId}/stop`, `${path}/runs/${randomUUID()}/resume`, `/sessions/${randomUUID()}/runs/${runId}/stop`]) {
    const res = await f.request({ path: target, form: { form_token: token } });
    assert.equal(res.status, 404, target);
    assert.ok(res.body.includes("There is no session at this address on this server."));
  }
  const malformed = await f.request({ path: `${path}/runs/not-a-run/stop`, form: { form_token: token } });
  assert.equal(malformed.status, 404);

  const busy = await f.request({ path: `${path}/runs/${runId}/resume`, form: { form_token: token } });
  assert.equal(busy.status, 409);
  assert.equal(controlAlert(busy.body), RESUME_WHEN_FREE);
  assert.ok(busy.body.includes("long: first"), "the session's page");

  // The finished run of the other session: Stop and Resume are both refused.
  const ended = /<div class="text">elsewhere<\/div><div class="run-state state-done">Done<\/div><\/li>/.test(otherDone);
  assert.ok(ended, "a finished run offers no control");
  const finishedRun = await finishedRunId(f, otherId);
  for (const action of ["stop", "resume"]) {
    const res = await f.request({ path: `${otherPath}/runs/${finishedRun}/${action}`, form: { form_token: token } });
    assert.equal(res.status, 409, action);
    assert.equal(controlAlert(res.body), RUN_ENDED);
  }
  assert.ok((await page(f, path)).includes("Copilot is replying"), "the run goes on");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["elsewhere", "long"]);
  long.release();
  await until(f, path, (b) => b.includes("long: final"), "the reply to finish");
});

/** The run ID of a session's only run, from its saved file. */
async function finishedRunId(f: Fixture, id: string): Promise<string> {
  const store = createFileStore(sessionsFolder(f.dataDir), { ownerId: OWNER_ID, log: () => {} });
  try {
    const saved = (await store.loadAll()).find((s) => s.id === id);
    return String(saved?.runs[0]?.id);
  } finally {
    await store.close();
  }
}

test("during an outage Stop and Resume are 503 and nothing is cancelled or started (Flow 5, A-18)", async (t) => {
  const long = createGate();
  t.after(() => long.release());
  const f = await fixture(t, gated({ long }));
  const { path, body } = await startLong(f);
  const [stop] = controls(body, "stop");
  assert.ok(stop);
  f.storeDown = true;
  const refused = await f.request({ path: stop.path, form: { form_token: stop.token } });
  assert.equal(refused.status, 503);
  assert.equal(controlAlert(refused.body), STORE_UNAVAILABLE);
  f.storeDown = false;
  const still = await page(f, path);
  assert.ok(still.includes("Copilot is replying"), "nothing was cancelled");
  assert.ok(!still.includes(STOPPED_NOTICE));

  backTo(await f.request({ path: stop.path, form: { form_token: stop.token } }), path);
  const stopped = await until(f, path, (b) => controls(b, "resume").length === 1, "Resume to be offered");
  const [resume] = controls(stopped, "resume");
  assert.ok(resume);
  f.storeDown = true;
  const unsaved = await f.request({ path: resume.path, form: { form_token: resume.token } });
  assert.equal(unsaved.status, 503);
  assert.equal(controlAlert(unsaved.body), STORE_UNAVAILABLE);
  f.storeDown = false;
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["long"], "nothing started");
  assert.equal(controls(await page(f, path), "resume").length, 1, "still stopped");
});

test("only the run's author can Stop or Resume it: another author's run is 403 with the fixed text (A-32)", async (t) => {
  const f = await fixture(t);
  const id = "5a5a5a5a-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  const theirs = storedRun(1, { authorId: 77, state: "stopped", outcome: undefined });
  const store = createFileStore(sessionsFolder(f.dataDir), { ownerId: OWNER_ID, log: () => {} });
  try {
    await store.save(storedSession({ id, messages: [{ role: "user", text: theirs.prompt, runId: theirs.id }], runs: [theirs], eventSeq: 1 }));
  } finally {
    await store.close();
  }
  await f.restart();
  const path = `/sessions/${id}`;
  const body = await page(f, path);
  assert.equal(controls(body, "resume").length, 1, "the page offers the control; the server decides");
  for (const action of ["resume", "stop"]) {
    const res = await f.request({ path: `${path}/runs/${theirs.id}/${action}`, form: { form_token: tokenOf(body) } });
    assert.equal(res.status, 403, action);
    assert.equal(controlAlert(res.body), escapeHtml(NOT_RUN_AUTHOR));
  }
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(f.agent.sent, [], "nothing started");
  assert.ok((await page(f, path)).includes('<div class="run-state state-stopped">Stopped</div>'));
});
