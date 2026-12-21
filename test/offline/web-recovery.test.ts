// C-02 blocked card over HTTP (M-22): a blocked run shows its reason, last confirmed step and next
// action, escaped, with Stop and (once nothing waits behind it) Resume; Resume in a lost
// conversation blocks context-lost, and Resume then starts a fresh one (A-03, A-31, Flow 9).
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import type { TestContext } from "node:test";
import { test } from "node:test";
import { sessionsFolder } from "../../src/main.ts";
import { BLOCKED_NOTICES, CONTEXT_LOST_MESSAGE, RESUME_MESSAGE } from "../../src/sessions/sessions.ts";
import type { StoredSession } from "../../src/store/store.ts";
import { createFileStore } from "../../src/store/file-store.ts";
import { BLOCKED_BEHIND, BLOCKED_NEXT_ACTIONS, escapeHtml } from "../../src/web/html.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions } from "../support/server-fixture.ts";
import { OWNER_ID, storedRun, storedSession } from "../support/store-records.ts";

const ID = "7b7b7b7b-bbbb-4ccc-8ddd-eeeeeeeeeeee";
const PATH = `/sessions/${ID}`;
const HOSTILE = `<img src=x onerror="alert(1)">`;

async function fixture(t: TestContext, options: FixtureOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  t.after(() => f.close());
  return f;
}

/** Saves `session` into the fixture's folder and restarts the server, which loads it. */
async function seed(f: Fixture, session: StoredSession): Promise<void> {
  const store = createFileStore(sessionsFolder(f.dataDir), { ownerId: OWNER_ID, log: () => {} });
  try {
    await store.save(session);
  } finally {
    await store.close();
  }
  await f.restart();
}

async function page(f: Fixture): Promise<string> {
  const res = await f.request({ path: PATH });
  assert.equal(res.status, 200);
  return res.body;
}

async function until(f: Fixture, condition: (body: string) => boolean, what: string): Promise<string> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const body = await page(f);
    if (condition(body)) return body;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

const card = (reason: keyof typeof BLOCKED_NOTICES, lastStep: string, behind: boolean) =>
  `<div class="blocked-card" role="status"><p class="blocked-reason">${escapeHtml(BLOCKED_NOTICES[reason])}</p>` +
  `<p class="last-step">Last confirmed step: ${escapeHtml(lastStep)}</p>` +
  `<p class="next-action">${escapeHtml(BLOCKED_NEXT_ACTIONS[reason] + (behind ? ` ${BLOCKED_BEHIND}` : ""))}</p></div>`;

const tokenOf = (body: string) => String(/name="form_token" value="([^"]*)"/.exec(body)?.[1]);

async function control(f: Fixture, runId: string, action: "stop" | "resume"): Promise<void> {
  const res = await f.request({ path: `${PATH}/runs/${runId}/${action}`, form: { form_token: tokenOf(await page(f)) } });
  assert.equal(res.status, 303, action);
  assert.equal(res.headers.location, PATH);
}

const hasControl = (body: string, runId: string, action: "stop" | "resume") => body.includes(`action="${PATH}/runs/${runId}/${action}"`);

test("a blocked card names the reason, the last confirmed step (escaped) and the next action; Resume waits for the queue; Resume in a lost conversation blocks context-lost; Resume then starts fresh (C-02, C-03, A-03)", async (t) => {
  const f = await fixture(t);
  const blocked = storedRun(1, { state: "blocked", blockedReason: "no-progress", outcome: undefined, endedAt: undefined, epoch: 4, recoveries: 3 });
  const queued = storedRun(2, { state: "queued", outcome: undefined, startedAt: undefined, endedAt: undefined, epoch: 0 });
  await seed(
    f,
    storedSession({
      id: ID,
      state: "failed",
      partial: null,
      messages: [
        { role: "user", text: blocked.prompt, runId: blocked.id },
        { role: "tool", text: "ok", toolName: "run_command", summary: HOSTILE, status: "ok", runId: blocked.id },
        { role: "tool", text: "", toolName: "read_file", summary: "src/a.js", status: "interrupted", runId: blocked.id },
        { role: "notice", text: BLOCKED_NOTICES["no-progress"], kind: "no-progress", runId: blocked.id },
      ],
      runs: [blocked, queued],
      eventSeq: 5,
    }),
  );
  const behind = await page(f);
  assert.ok(behind.includes(card("no-progress", `run_command · ${HOSTILE} · ok`, true)), "the card, escaped, naming the last finished step");
  assert.ok(!behind.includes(HOSTILE), "nothing unescaped");
  assert.ok(hasControl(behind, blocked.id, "stop") && !hasControl(behind, blocked.id, "resume"), "only Stop while a run waits behind it");
  assert.match((await f.request({ path: "/" })).body, /state-blocked">Blocked</, "listed as blocked");

  await control(f, queued.id, "stop");
  const free = await page(f);
  assert.ok(free.includes(card("no-progress", `run_command · ${HOSTILE} · ok`, false)), "with the queue empty the card offers Resume");
  assert.ok(hasControl(free, blocked.id, "resume") && hasControl(free, blocked.id, "stop"), "both exits");

  // The run's saved conversation is not in the Copilot home: Resume cannot continue it.
  await control(f, blocked.id, "resume");
  const lost = await until(f, (b) => b.includes(card("context-lost", `run_command · ${HOSTILE} · ok`, false)), "the context-lost card");
  assert.ok(hasControl(lost, blocked.id, "resume"));
  assert.deepEqual(f.sdk.resumes, ["00000000-0000-4000-8000-000000000001"], "the saved conversation was tried");
  assert.equal(f.agent.sent.length, 0, "nothing was sent into a fallback conversation");

  await control(f, blocked.id, "resume");
  const done = await until(f, (b) => b.includes('state-done">Done<'), "the fresh run to finish");
  assert.ok(!done.includes('class="blocked-card"'), "no card once it ran");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), [`${CONTEXT_LOST_MESSAGE}\n\n${blocked.prompt}`], "a fresh conversation with the warning, then the prompt");
  assert.notEqual(f.agent.sent[0]?.prompt, RESUME_MESSAGE);
  assert.equal(f.sdk.resumes.length, 1, "the fresh conversation was not a resume");
});

test("Stop ends a blocked run: the card goes, the run shows Stopped and its partial history stays (C-02, Flow 9)", async (t) => {
  const f = await fixture(t);
  const blocked = storedRun(1, { state: "blocked", blockedReason: "context-lost", outcome: undefined, endedAt: undefined, epoch: 2, recoveries: 1 });
  await seed(
    f,
    storedSession({
      id: ID,
      state: "failed",
      partial: null,
      messages: [
        { role: "user", text: blocked.prompt, runId: blocked.id },
        { role: "assistant", text: "half a reply", runId: blocked.id },
        { role: "notice", text: BLOCKED_NOTICES["context-lost"], kind: "context-lost", runId: blocked.id },
      ],
      runs: [blocked],
      eventSeq: 3,
    }),
  );
  assert.ok((await page(f)).includes(card("context-lost", "none", false)), "no finished step yet");
  await control(f, blocked.id, "stop");
  const stopped = await page(f);
  assert.ok(!stopped.includes('class="blocked-card"'));
  assert.match(stopped, /state-stopped">Stopped</);
  assert.match(stopped, /<div class="text">half a reply<\/div>/);
  assert.equal(f.agent.sent.length, 0, "Stop sends nothing");
});

test("the client script shows the same card texts as the server page (C-02)", async () => {
  const source = await readFile(new URL("../../src/web/static/app.js", import.meta.url), "utf8");
  for (const text of [...Object.values(BLOCKED_NEXT_ACTIONS), BLOCKED_BEHIND, "Last confirmed step: ", "blocked-card", "blocked-reason", "last-step", "next-action"]) {
    assert.ok(source.includes(JSON.stringify(text).slice(1, -1)), `app.js has ${text}`);
  }
});
