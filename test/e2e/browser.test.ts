// End-to-end: the real server (C-01) over loopback HTTPS with a throwaway certificate (A-20) and
// the C-04 stand-in, driven by headless Edge in a disposable profile (Flows 1–4,
// A-03–A-05/A-08/A-11). No Copilot login or live SDK run.
import assert from "node:assert/strict";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { BLOCKED_NOTICES, CONTEXT_LOST_MESSAGE, NOTICES, RESUME_MESSAGE, RESUME_NOTICE, answerMessage, branchFor, recoveryMessage, titleOf } from "../../src/sessions/sessions.ts";
import { BLOCKED_NEXT_ACTIONS, INVALID_REPOSITORY } from "../../src/web/html.ts";
import { createFakeRunner } from "../support/fake-runner.ts";
import { bareRepo, fileUrl } from "../support/git-fixture.ts";
import { FAKE_TOKEN } from "../support/hostile.ts";
import { testDataDir } from "../support/isolation.ts";
import type { TestDataDir } from "../support/isolation.ts";
import { createGate } from "../support/scripted-agent.ts";
import type { Gate } from "../support/scripted-agent.ts";
import { missingSessionError } from "../support/scripted-sdk.ts";
import { runsEnded } from "../support/runs.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions } from "../support/server-fixture.ts";
import { launchEdge, signInBrowser } from "./edge.ts";
import type { Edge } from "./edge.ts";

const WAIT_MS = 8000;
const UUID_URL = /\/sessions\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const HOSTILE_PROMPT = '<img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>  <b>bold</b>\n    indented  line';
const HOSTILE_TITLE = titleOf(HOSTILE_PROMPT);
const HOSTILE_DELTAS = ["<i>it</i> ", "<script>window.__pwned=3</script>", "\n\t  spaced  out"];
const INJECTED = "main img, main script, main b, main i, nav img, nav script, nav b, iframe, object, embed";

let edge: Edge;
const fixtures: Fixture[] = [];
const gates: Gate[] = [];
const remotes: TestDataDir[] = [];

before(async () => {
  edge = await launchEdge();
});

after(async () => {
  for (const gate of gates) gate.release();
  await Promise.all(fixtures.map((f) => f.close()));
  await edge?.close();
  await Promise.all(remotes.map((dir) => dir.remove()));
});

/** A server the shared browser is signed in to (each new fixture replaces the cookie for 127.0.0.1). */
async function fixture(options: FixtureOptions): Promise<Fixture> {
  const f = await startFixture({ tls: true, ...options });
  fixtures.push(f);
  await signInBrowser(edge.context, f);
  return f;
}

function gate(): Gate {
  const g = createGate();
  gates.push(g);
  return g;
}

/** A new tab that records script errors, CSP violations and failed responses (other than the favicon). */
async function tab(context = edge.context): Promise<Page & { problems: string[] }> {
  const problems: string[] = [];
  const page = Object.assign(await context.newPage(), { problems });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.name}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(`console: ${message.text()}`);
  });
  page.on("response", (response) => {
    const path = new URL(response.url()).pathname;
    if (response.status() >= 400 && path !== "/favicon.ico") problems.push(`response: ${response.status()} ${path}`);
  });
  return page;
}

async function until(check: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

const texts = (page: Page, selector: string) => page.locator(selector).allTextContents();

async function messages(page: Page): Promise<string[]> {
  const items = page.locator("ol.history > li");
  const out: string[] = [];
  for (let i = 0; i < (await items.count()); i++) {
    const item = items.nth(i);
    const kind = ((await item.getAttribute("class")) ?? "").replace("message ", "");
    out.push(`${kind}: ${(await item.locator(".text").textContent()) ?? ""}`);
  }
  return out;
}

/** True once the page shows `count` messages and no reply in progress. */
async function replied(page: Page, count: number): Promise<boolean> {
  return (await page.locator(".partial").count()) === 0 && (await messages(page)).length === count;
}

async function sidebarTop(page: Page): Promise<string> {
  const first = page.locator("ul.sessions > li").first();
  return `${await first.locator(".title").textContent()} | ${await first.locator(".state").textContent()}`;
}

async function startSession(page: Page, url: string, prompt: string): Promise<string> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(prompt);
  await Promise.all([page.waitForURL(UUID_URL), page.locator("form.new-session button").click()]);
  return page.url();
}

async function sendInPage(page: Page, prompt: string): Promise<void> {
  await page.locator("#reply-prompt").fill(prompt);
  await page.locator("form.reply button").click();
}

const disabled = (page: Page) => page.locator("#reply-prompt").isDisabled();

/** The session's run state line, and the queued runs as "first line | state". */
const status = async (page: Page) => (await page.locator("p.session-status").textContent()) ?? "";
async function queued(page: Page): Promise<string[]> {
  const items = page.locator("section.queued li");
  const out: string[] = [];
  for (let i = 0; i < (await items.count()); i++) {
    const item = items.nth(i);
    out.push(`${await item.evaluate((node) => node.firstChild?.textContent ?? "")} | ${await item.locator(".run-state").textContent()}`);
  }
  return out;
}

/** True once the server's page for `url` shows no run queued or replying. */
async function serverSettled(f: Fixture, url: string): Promise<boolean> {
  return runsEnded((await f.request({ path: new URL(url).pathname })).body);
}

async function assertNoInjection(page: Page): Promise<void> {
  assert.equal(await page.locator(INJECTED).count(), 0, "no injected elements");
  assert.equal(await page.evaluate("window.__pwned"), undefined, "no injected script ran");
  assert.equal(await page.locator("script:not([src])").count(), 0, "no inline script");
  assert.deepEqual(await page.locator("script").evaluateAll((nodes) => nodes.map((n) => n.getAttribute("src"))), ["/static/app.js"]);
}

test("the foot of the home page shows the capacity measured at start, with the logged line's numbers (C-01, C-02, Flow 4.8)", async () => {
  const f = await fixture({});
  const page = await tab();
  await page.goto(f.url);
  assert.equal(f.capacity.length, 1, f.capacity.join("\n"));
  const [, cores, kib, slots] = /^capacity: cores=(\d+) memAvailableKiB=(\d+) slots=(\d+)$/.exec(f.capacity[0] ?? "") ?? [];
  const footer = page.locator("main > footer.capacity");
  assert.ok(await footer.isVisible(), "the footer is shown");
  const plural = cores === "1" ? "core" : "cores";
  assert.equal(await footer.innerText(), `Runs at a time: ${slots} (${cores} ${plural}, ${(Number(kib) / (1024 * 1024)).toFixed(1)} GiB available at start)`);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("markup in prompt, title and reply stays literal text with whitespace kept, live and on load (A-03)", async () => {
  const hold = gate();
  const f = await fixture({ reply: () => ({ deltas: HOSTILE_DELTAS, delayMs: 30, hold: hold.promise, final: HOSTILE_DELTAS.join("") }) });
  const page = await tab();
  const url = await startSession(page, f.url, HOSTILE_PROMPT);
  await until(async () => ((await page.locator(".partial .text").textContent()) ?? "") === HOSTILE_DELTAS.join(""), "the live partial");
  assert.equal(await page.locator(".message.user .text").textContent(), HOSTILE_PROMPT);
  assert.equal(await page.locator(".message.user .text").innerText(), HOSTILE_PROMPT, "whitespace is shown, not collapsed");
  assert.equal(await page.locator(".partial .text").innerText(), HOSTILE_DELTAS.join(""));
  assert.equal(await page.locator("h1.session-title").textContent(), HOSTILE_TITLE);
  assert.equal(await page.title(), `${HOSTILE_TITLE} · Archon-Lite`);
  assert.deepEqual(await texts(page, "ul.sessions .title"), [HOSTILE_TITLE]);
  await assertNoInjection(page);

  hold.release();
  await until(async () => (await page.locator(".partial").count()) === 0, "the final reply");
  assert.deepEqual(await messages(page), [`user: ${HOSTILE_PROMPT}`, `assistant: ${HOSTILE_DELTAS.join("")}`]);
  await assertNoInjection(page);

  await page.reload();
  assert.deepEqual(await messages(page), [`user: ${HOSTILE_PROMPT}`, `assistant: ${HOSTILE_DELTAS.join("")}`], "initial render");
  assert.equal(await page.locator(".message.assistant .text").innerText(), HOSTILE_DELTAS.join(""));
  await assertNoInjection(page);
  assert.equal(page.url(), url);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("a live reply streams in with the box enabled, run states show on the page and in other tabs, and other tabs see newest activity (Flows 1–2, A-04)", async () => {
  const hold = gate();
  const f = await fixture({
    reply: (prompt) =>
      prompt === "slow" ? { deltas: ["First part. "], hold: hold.promise, final: "First part. Second part." } : { deltas: [`Reply to: ${prompt}`] },
  });
  const one = await tab();
  const two = await tab();
  await two.goto(f.url);
  await startSession(one, f.url, "slow");
  await until(async () => (await one.locator(".partial .text").textContent()) === "First part. ", "a partial reply before completion");
  assert.equal(await disabled(one), false, "the send box stays enabled while replying: a send queues (C-03)");
  assert.equal(await one.locator("form.reply button").isDisabled(), false);
  assert.equal(await status(one), "Running");
  assert.equal(await one.locator(".message.user .run-state").textContent(), "Running", "the prompt shows its run's state");
  await until(async () => (await sidebarTop(two)) === "slow | Running", "the new session in the other tab");
  assert.equal(await two.locator(".empty").count(), 0);

  hold.release();
  await until(() => replied(one, 2), "the final reply");
  assert.deepEqual(await messages(one), ["user: slow", "assistant: First part. Second part."], "one final reply");
  await until(async () => (await status(one)) === "Done", "the run done on the page");
  assert.equal(await one.locator(".message.user .run-state").textContent(), "Done");
  await until(async () => (await sidebarTop(two)) === "slow | Done", "the done state in the other tab");

  await startSession(two, f.url, "fast");
  await until(async () => (await sidebarTop(one)) === "fast | Done", "newest activity first in the first tab");
  await one.evaluate("window.__samePage = true");
  await sendInPage(one, "follow  up");
  await until(() => replied(one, 4), "the in-page follow-up reply");
  assert.deepEqual((await messages(one)).slice(2), ["user: follow  up", "assistant: Reply to: follow  up"]);
  assert.equal(await one.evaluate("window.__samePage"), true, "sent without leaving the page");
  assert.equal(await one.locator("#reply-prompt").inputValue(), "", "the box is cleared");
  await until(async () => (await sidebarTop(two)) === "slow | Done", "the follow-up moves the session to the top elsewhere");
  assert.equal(new Set(f.agent.sent.filter((s) => s.prompt !== "fast").map((s) => s.conversation)).size, 1);
  assert.deepEqual([...one.problems, ...two.problems], []);
  await one.close();
  await two.close();
});

test("sends while a session replies queue in order with their first lines, from any tab, while another session progresses (Flow 2, C-03, A-04)", async () => {
  const hold = gate();
  const f = await fixture({
    reply: (prompt) => (prompt === "slow" ? { deltas: ["working"], hold: hold.promise } : { deltas: [`Reply to: ${prompt}`] }),
  });
  const one = await tab();
  const url = await startSession(one, f.url, "start");
  await until(() => replied(one, 2), "the first reply");

  // The second tab gets no live updates; its send is queued all the same.
  const two = await tab();
  await two.route("**/events*", () => {});
  await two.goto(url);
  await sendInPage(one, "slow");
  await until(async () => (await one.locator(".partial .text").textContent()) === "working", "the slow turn");
  await sendInPage(one, "queued first\nsecond line");
  await until(async () => (await queued(one)).length === 1, "the first queued run");
  assert.equal(await one.locator("#reply-prompt").inputValue(), "", "the box is cleared once queued");
  assert.equal(await disabled(one), false, "the box stays enabled");
  await sendInPage(two, "queued second");
  await until(async () => (await two.locator("#reply-prompt").inputValue()) === "", "the second tab's send accepted");
  assert.equal(await two.locator("form.reply .error").count(), 0, "no refusal");
  await until(async () => (await queued(one)).length === 2, "the second queued run, live in the first tab");
  assert.deepEqual(await queued(one), ["queued first | Queued", "queued second | Queued"], "oldest first, by first line");
  assert.equal(await one.locator("section.queued h2").textContent(), "Queued (2)");
  assert.equal(await status(one), "Running");

  const three = await tab();
  await startSession(three, f.url, "elsewhere");
  await until(() => replied(three, 2), "another session replying meanwhile");
  assert.deepEqual(await messages(three), ["user: elsewhere", "assistant: Reply to: elsewhere"]);
  assert.equal(await queued(one).then((q) => q.length), 2, "the slow session's queue waits for its run");
  hold.release();
  await until(() => replied(one, 8), "the queued runs, in order");
  assert.deepEqual(await messages(one), [
    "user: start",
    "assistant: Reply to: start",
    "user: slow",
    "assistant: working",
    "user: queued first\nsecond line",
    "assistant: Reply to: queued first\nsecond line",
    "user: queued second",
    "assistant: Reply to: queued second",
  ]);
  assert.equal(await one.locator("section.queued").count(), 0, "the queue is empty");
  assert.deepEqual(
    f.agent.sent.map((s) => s.prompt).filter((p) => p !== "elsewhere"),
    ["start", "slow", "queued first\nsecond line", "queued second"],
    "each run once, in order",
  );
  await two.unrouteAll({ behavior: "ignoreErrors" });
  assert.deepEqual([...one.problems, ...two.problems, ...three.problems], []);
  await Promise.all([one.close(), two.close(), three.close()]);
});

test("a send whose answer was lost is sent again with the same request ID and runs once (C-02, A-30)", async () => {
  const f = await fixture({ reply: (prompt) => ({ deltas: [`Reply to: ${prompt}`] }) });
  const page = await tab();
  const url = await startSession(page, f.url, "start");
  await until(() => replied(page, 2), "the first reply");
  const requestId = await page.locator("form.reply input[name='requestId']").inputValue();
  assert.match(requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/, "a random UUID");

  // The server accepts the send, but the answer never reaches the page.
  let delivered = 0;
  await page.route("**/messages", async (route) => {
    await route.fetch({ maxRedirects: 0 });
    delivered++;
    await route.abort();
  });
  await sendInPage(page, "once");
  await until(async () => (await page.locator("form.reply .error").count()) === 1, "the send failure");
  assert.equal(delivered, 1, "the server got the send");
  assert.equal(await page.locator("#reply-prompt").inputValue(), "once", "the draft is kept");
  assert.equal(await page.locator("form.reply input[name='requestId']").inputValue(), requestId, "the same request ID");
  await until(() => serverSettled(f, url), "the accepted run to finish");
  await page.unroute("**/messages");
  page.problems.splice(0);

  await sendInPage(page, "once");
  await until(async () => (await page.locator("#reply-prompt").inputValue()) === "", "the repeat accepted");
  assert.equal(await page.locator("form.reply .error").count(), 0, "the error is gone");
  assert.notEqual(await page.locator("form.reply input[name='requestId']").inputValue(), requestId, "a new ID for the next send");
  await until(() => replied(page, 4), "one reply");
  assert.deepEqual((await messages(page)).slice(2), ["user: once", "assistant: Reply to: once"], "one run for both sends");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["start", "once"]);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("a mid-reply failure keeps the partial and notice, and sending again works (Flow 3, A-05)", async () => {
  const hold = gate();
  const f = await fixture({
    reply: (prompt) => (prompt === "boom" ? { deltas: ["half done"], hold: hold.promise, error: "network" } : { deltas: [`Reply to: ${prompt}`] }),
  });
  const page = await tab();
  await startSession(page, f.url, "boom");
  await until(async () => (await page.locator(".partial .text").textContent()) === "half done", "the partial reply");
  hold.release();
  await until(async () => (await page.locator(".message.notice").count()) === 1, "the notice");
  assert.deepEqual(await messages(page), ["user: boom", "assistant: half done", `notice: ${NOTICES.network}`]);
  assert.equal(await page.locator(".message.notice").getAttribute("role"), "alert");
  await until(async () => (await sidebarTop(page)) === "boom | Failed", "the failed state");
  assert.equal(await status(page), "Failed");
  assert.equal(await disabled(page), false, "sending is allowed after a failure");
  assert.ok(!(await page.content()).includes(FAKE_TOKEN), "no raw error on the page");

  await sendInPage(page, "retry");
  await until(() => replied(page, 5), "the retried reply");
  assert.equal((await messages(page))[4], "assistant: Reply to: retry");
  await until(async () => (await sidebarTop(page)) === "boom | Done", "done again");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("a dropped connection reconnects to current content without duplicates; reopening mid-turn shows the result (Flow 4)", async () => {
  const first = gate();
  const second = gate();
  const f = await fixture({
    reply: (prompt) =>
      prompt === "one"
        ? { deltas: ["partial "], hold: first.promise, final: "partial and final" }
        : { deltas: ["still "], hold: second.promise, final: "still going, then done" },
  });
  const page = await tab();
  const url = await startSession(page, f.url, "one");
  await until(async () => (await page.locator(".partial .text").textContent()) === "partial ", "the partial reply");

  // Drop the live connection from the server side and hold off reconnection while the turn ends.
  await page.route("**/events*", (route) => route.abort());
  assert.equal(f.dropEventStreams(), 1, "one stream per tab");
  await until(async () => (await page.locator("p.live").count()) === 1, "the dropped connection");
  first.release();
  await until(() => serverSettled(f, url), "the turn to end");
  assert.equal(await page.locator(".partial .text").textContent(), "partial ", "nothing arrived while disconnected");
  await page.unroute("**/events*");
  await until(async () => (await page.locator("p.live").count()) === 0, "the reconnection");
  await until(async () => (await page.locator(".partial").count()) === 0, "the fresh snapshot");
  assert.deepEqual(await messages(page), ["user: one", "assistant: partial and final"], "no duplicates");
  assert.equal(await disabled(page), false);

  const url2 = await startSession(page, f.url, "two");
  await until(async () => (await page.locator(".partial .text").textContent()) === "still ", "the second partial");
  await page.close();
  const reopened = await tab();
  await reopened.goto(url2);
  await until(async () => (await reopened.locator(".partial .text").textContent()) === "still ", "the turn still running after reopening");
  second.release();
  await until(() => replied(reopened, 2), "the result");
  assert.deepEqual(await messages(reopened), ["user: two", "assistant: still going, then done"]);
  assert.deepEqual((await texts(reopened, "ul.sessions .title")), ["two", "one"]);
  assert.deepEqual(reopened.problems, []);
  await reopened.close();
});

/** The page's history as a fresh load of `url` shows it, in a new tab. */
async function freshHistory(url: string): Promise<string[]> {
  const fresh = await tab();
  await fresh.goto(url);
  const shown = await messages(fresh);
  assert.deepEqual(fresh.problems, []);
  await fresh.close();
  return shown;
}

const streamMark = (page: Page) => page.locator("main").getAttribute("data-stream");

test("a page offline through a finish and the next start catches up when back online: what it missed once, in order, then the reply so far, the same page (C-02, Flow 10, A-35)", async () => {
  const first = gate();
  const second = gate();
  const f = await fixture({
    reply: (prompt) =>
      prompt === "one"
        ? { deltas: ["one ", "<b>so far</b>"], hold: first.promise, final: "one <b>done</b>" }
        : { deltas: ["two ", "so far"], hold: second.promise, final: "two done" },
  });
  const page = await tab();
  const url = await startSession(page, f.url, "one");
  await until(async () => (await page.locator(".partial .text").textContent()) === "one <b>so far</b>", "the live partial");
  await until(async () => (await streamMark(page)) === "live", "the stream caught up");
  await page.evaluate("window.__samePage = true");

  // Offline emulation leaves an open stream be; the page itself drops it, so nothing arrives until it is back.
  await page.context().setOffline(true);
  await until(async () => /Offline/.test((await page.locator("p.live").textContent()) ?? ""), "the dropped connection");
  first.release();
  await until(async () => /Done/.test((await f.request({ path: new URL(url).pathname })).body), "the finish, unseen");
  assert.equal((await f.request({ path: `${new URL(url).pathname}/messages`, form: { prompt: "two" } })).status, 303);
  await until(async () => /two so far/.test((await f.request({ path: new URL(url).pathname })).body), "the next reply, unseen");
  assert.deepEqual(await messages(page), ["user: one", "assistant partial: one <b>so far</b>"], "nothing arrived while offline");

  await page.context().setOffline(false);
  await until(async () => (await streamMark(page)) === "replayed", "the catch-up after the drop");
  assert.deepEqual(await messages(page), ["user: one", "assistant: one <b>done</b>", "user: two", "assistant partial: two so far"], "no gap, no duplicate");
  assert.equal(await page.locator("p.live").count(), 0);
  second.release();
  await until(() => replied(page, 4), "the live finish after the catch-up");
  assert.deepEqual(await messages(page), await freshHistory(url), "the same history as a fresh load");
  assert.equal(await page.evaluate("window.__samePage"), true, "caught up in place");
  await assertNoInjection(page);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("after a restart an open page is told to reload: it fetches its history again in place, including what it missed, and goes on live (C-02, Flow 10)", async () => {
  const f = await fixture({ reply: (prompt) => ({ deltas: [`${prompt} `, "reply"], final: `${prompt} reply` }) });
  const page = await tab();
  const url = await startSession(page, f.url, "before");
  await until(() => replied(page, 2), "the first reply");
  await until(async () => (await streamMark(page)) === "live", "the stream caught up");
  await page.evaluate("window.__samePage = true");
  // Hold the page off until the restarted server has an update the page never saw.
  await page.route("**/events*", (route) => route.abort());
  await f.restart();
  await until(async () => (await page.locator("p.live").count()) === 1, "the dropped connection");
  assert.equal((await f.request({ path: `${new URL(url).pathname}/messages`, form: { prompt: "missed" } })).status, 303);
  await until(() => serverSettled(f, url), "the missed run to finish");
  const fetched: string[] = [];
  page.on("request", (request) => {
    if (request.resourceType() === "fetch") fetched.push(new URL(request.url()).pathname);
  });
  await page.unroute("**/events*");
  await until(async () => (await streamMark(page)) === "reloaded", "the reload");
  assert.deepEqual(fetched, [new URL(url).pathname], "the history fetched once, in place");
  assert.deepEqual(await messages(page), ["user: before", "assistant: before reply", "user: missed", "assistant: missed reply"]);
  assert.deepEqual(await messages(page), await freshHistory(url));
  assert.equal(await page.locator("p.live").count(), 0);
  assert.equal(await page.evaluate("window.__samePage"), true, "the same page, not a navigation");
  await sendInPage(page, "after");
  await until(() => replied(page, 6), "live again after the reload");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("an open page reconnects across a restart while the cut-off run is recovered in its conversation: its saved partial kept, a send queued behind it; a fresh conversation shows the resume notice live (Flows 3, 9, A-11)", async () => {
  const hold = gate();
  const recovering = gate();
  let lost = false;
  const f = await fixture({
    reply: (prompt) =>
      prompt === "cut"
        ? { deltas: HOSTILE_DELTAS, hold: hold.promise, final: "never shown" }
        : prompt === recoveryMessage(null)
          ? { deltas: ["recovered"], hold: recovering.promise, final: "recovered reply" }
          : { deltas: ["fresh ", "reply"], delayMs: 400 },
    resumeSession: () => {
      if (lost) throw missingSessionError();
    },
  });
  const page = await tab();
  const other = await startSession(page, f.url, "earlier");
  await until(() => replied(page, 2), "the earlier reply");
  const url = await startSession(page, f.url, "cut");
  await until(async () => ((await page.locator(".partial .text").textContent()) ?? "") === HOSTILE_DELTAS.join(""), "the live partial");
  await page.evaluate("window.__samePage = true");
  await f.restart();
  hold.release();
  await until(async () => (await page.locator("p.live").count()) === 1, "the dropped connection");
  await until(async () => (await page.locator("p.live").count()) === 0, "the live connection again");
  // The saved partial joined the history; the recovery streams its own reply after it (C-03).
  await until(async () => ((await page.locator(".partial .text").textContent()) ?? "") === "recovered", "the recovery's live reply");
  assert.deepEqual(await messages(page), ["user: cut", `assistant: ${HOSTILE_DELTAS.join("")}`, "assistant partial: recovered"], "no duplicates and no restart notice");
  assert.equal(await page.locator(".message.assistant .text").first().innerText(), HOSTILE_DELTAS.join(""));
  assert.equal(await status(page), "Running");
  await assertNoInjection(page);
  assert.equal(await page.evaluate("window.__samePage"), true, "the same page, reconnected");
  assert.equal(await disabled(page), false, "a recovering session accepts messages");
  await sendInPage(page, "after");
  await until(async () => (await queued(page)).length === 1, "the send queued behind the recovering run");
  assert.deepEqual(await queued(page), ["after | Queued"]);
  assert.ok(!f.agent.sent.some((s) => s.prompt === "after"), "nothing ran yet");
  recovering.release();
  await until(() => replied(page, 5), "the recovered run and the queued one");
  assert.deepEqual(await messages(page), ["user: cut", `assistant: ${HOSTILE_DELTAS.join("")}`, "assistant: recovered reply", "user: after", "assistant: fresh reply"]);
  assert.equal(await page.locator(".message.user .run-state").first().textContent(), "Done");

  lost = true;
  await page.goto(other);
  await sendInPage(page, "retry");
  await until(
    async () => (await page.locator(".partial").count()) === 1 && (await page.locator(".message.notice").count()) === 1,
    "the resume notice while the fresh reply streams",
  );
  await until(() => replied(page, 5), "the fresh reply");
  const history = ["user: earlier", "assistant: fresh reply", "user: retry", `notice: ${RESUME_NOTICE}`, "assistant: fresh reply"];
  assert.deepEqual(await messages(page), history);
  await page.reload();
  assert.deepEqual(await messages(page), history, "the same history on load");
  assert.equal(page.url(), other);
  await page.goto(url);
  assert.equal(await page.locator("section.queued").count(), 0, "nothing left queued");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("a run whose conversation is lost in a restart shows the blocked card live; Resume starts it fresh with the warning and finishes Done (Flow 9, C-02, A-03)", async () => {
  const hold = gate();
  let lost = false;
  const f = await fixture({
    reply: (prompt) =>
      prompt === "long task" ? { deltas: ["half "], hold: hold.promise, final: "never shown" } : { deltas: [`Fresh: ${prompt.split("\n")[0]}`] },
    resumeSession: () => {
      if (lost) throw missingSessionError();
    },
  });
  const page = await tab();
  const url = await startSession(page, f.url, "long task");
  await until(async () => ((await page.locator(".partial .text").textContent()) ?? "") === "half ", "the live partial");
  lost = true;
  await f.restart();
  hold.release();
  await until(async () => (await page.locator(".blocked-card").count()) === 1, "the blocked card, live");
  assert.equal(await page.locator(".blocked-card .blocked-reason").textContent(), BLOCKED_NOTICES["context-lost"]);
  assert.equal(await page.locator(".blocked-card .last-step").textContent(), "Last confirmed step: none");
  assert.equal(await page.locator(".blocked-card .next-action").textContent(), BLOCKED_NEXT_ACTIONS["context-lost"]);
  assert.equal(await page.locator(".message.user .run-state").textContent(), "Blocked");
  assert.deepEqual(await messages(page), ["user: long task", "assistant: half ", `notice: ${BLOCKED_NOTICES["context-lost"]}`]);
  assert.equal(await page.locator(".message.user .run-control.resume").count(), 1, "Resume");
  assert.equal(await page.locator(".message.user .run-control.stop").count(), 1, "and Stop");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["long task"], "nothing sent into the fallback conversation");
  await page.reload();
  assert.equal(await page.locator(".blocked-card .next-action").textContent(), BLOCKED_NEXT_ACTIONS["context-lost"], "the same card on load");

  await Promise.all([page.waitForURL(url), page.locator(".message.user .run-control.resume button").click()]);
  await until(async () => (await page.locator(".message.user .run-state").textContent()) === "Done", "the fresh run to finish");
  await until(() => replied(page, 4), "the fresh reply");
  assert.equal(await page.locator(".blocked-card").count(), 0, "no card once it ran");
  assert.equal((await messages(page)).at(-1), `assistant: Fresh: ${CONTEXT_LOST_MESSAGE}`);
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["long task", `${CONTEXT_LOST_MESSAGE}\n\nlong task`]);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("a repository session: validation copy, repository and branch, literal expandable tool outputs kept across reconnect and restart; chat and sign-out still work (Flow 2, A-03, A-11)", async () => {
  const remote = await testDataDir();
  remotes.push(remote);
  bareRepo(remote.dir, "c1-fixture", "demo", { "README.md": "# demo <b>bold</b>\n" });
  const hostileOutput = '<img src=x onerror="window.__pwned=4"><script>window.__pwned=5</script>\n  done';
  const command = gate();
  const runner = createFakeRunner([
    async () => {
      await command.promise;
      return { exitCode: 0, output: hostileOutput, truncated: false };
    },
  ]);
  const f = await fixture({
    runner,
    gitOwnerUrls: { "c1-fixture": fileUrl(join(remote.dir, "c1-fixture")) },
    reply: (prompt) =>
      prompt === "build"
        ? {
            toolCalls: [
              { name: "read_file", args: { path: "README.md" } },
              { name: "run_command", args: { command: "npm test <b>" } },
            ],
            deltas: ["Built <i>ok</i>."],
          }
        : { deltas: [`Reply to: ${prompt}`] },
  });
  const page = await tab();
  await page.goto(f.url);
  await page.locator("#new-prompt").fill("build");
  await page.locator("#new-repository").fill("not a repository");
  await page.locator("form.new-session button").click();
  await until(async () => ((await page.locator("p.error").textContent()) ?? "") === INVALID_REPOSITORY, "the validation copy");
  assert.equal(await page.locator("ul.sessions > li").count(), 0, "nothing was created");
  assert.deepEqual(page.problems.splice(0), ["response: 400 /sessions"], "the refusal is a 400 page");

  await page.goto(f.url);
  await page.locator("#new-prompt").fill("build");
  await page.locator("#new-repository").fill("c1-fixture/demo");
  await Promise.all([page.waitForURL(UUID_URL), page.locator("form.new-session button").click()]);
  const url = page.url();
  const id = url.slice(url.lastIndexOf("/") + 1);
  assert.equal(await page.locator(".session-repository .repository").textContent(), "c1-fixture/demo");
  assert.equal(await page.locator(".session-repository .branch").textContent(), branchFor(id));

  const readme = "tool tool-ok: # demo <b>bold</b>\n";
  await until(async () => (await page.locator(".message.tool-running").count()) === 1, "the running command, live");
  assert.deepEqual(await messages(page), ["user: build", readme, "tool tool-running: ", "assistant partial: "], "the running entry before the reply in progress");
  assert.equal(await page.locator(".message.tool-running summary").textContent(), "run_command · npm test <b> · running");

  // Drop the live connection while the command finishes; the reconnect shows each entry once.
  await page.route("**/events*", (route) => route.abort());
  assert.equal(f.dropEventStreams(), 1, "one stream for the tab");
  await until(async () => (await page.locator("p.live").count()) === 1, "the dropped connection");
  command.release();
  await until(() => serverSettled(f, url), "the turn to end");
  await page.unroute("**/events*");
  await until(() => replied(page, 4), "the fresh snapshot");
  const history = ["user: build", readme, `tool tool-ok: Exit code 0\n${hostileOutput}`, "assistant: Built <i>ok</i>."];
  assert.deepEqual(await messages(page), history, "no duplicates");
  assert.equal(await page.locator("details[open]").count(), 0, "entries start closed");
  await page.locator(".message.tool summary").nth(1).click();
  assert.equal(await page.locator(".message.tool details").nth(1).locator("pre").innerText(), `Exit code 0\n${hostileOutput}`, "literal output, whitespace kept");
  await assertNoInjection(page);

  await sendInPage(page, "chat");
  await until(() => replied(page, 6), "a plain reply in the same session");
  assert.deepEqual((await messages(page)).slice(4), ["user: chat", "assistant: Reply to: chat"]);
  assert.equal(await page.locator(".message.tool details").nth(1).getAttribute("open"), "", "an opened entry stays open while the page updates");

  await f.restart();
  await page.reload();
  assert.deepEqual(await messages(page), [...history, "user: chat", "assistant: Reply to: chat"], "the same history after a restart");
  assert.equal(await page.locator(".session-repository .branch").textContent(), branchFor(id));
  await assertNoInjection(page);

  const chat = await startSession(page, f.url, "plain chat");
  await until(() => replied(page, 2), "the chat-only reply");
  assert.deepEqual(await messages(page), ["user: plain chat", "assistant: Reply to: plain chat"]);
  assert.equal(await page.locator(".session-repository").count(), 0, "a chat-only session has no repository header");
  assert.equal(runner.requests.length, 1, "only the one command ran");
  await page.locator("details.account summary").click();
  await Promise.all([page.waitForURL(`${f.url}/signin`), page.getByRole("button", { name: "Sign out" }).click()]);
  await page.goto(chat);
  assert.equal(page.url(), `${f.url}/signin`, "signed out");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("Stop during a scripted command kills it and keeps the call as interrupted; a withdrawn prompt never runs; the next queued run waits for the kill; Resume once free finishes Done (Flow 7, A-32)", async () => {
  const remote = await testDataDir();
  remotes.push(remote);
  bareRepo(remote.dir, "c1-fixture", "demo", { "README.md": "# demo\n" });
  const killed = gate();
  const runner = createFakeRunner([
    (_request, signal) =>
      new Promise((resolve) => {
        signal?.addEventListener("abort", () => void killed.promise.then(() => resolve("cancelled")), { once: true });
      }),
  ]);
  const f = await fixture({
    runner,
    gitOwnerUrls: { "c1-fixture": fileUrl(join(remote.dir, "c1-fixture")) },
    reply: (prompt) =>
      prompt === "build"
        ? { toolCalls: [{ name: "run_command", args: { command: "sleep 60" } }], deltas: ["Built."] }
        : prompt === RESUME_MESSAGE
          ? { deltas: ["Resumed and done."] }
          : { deltas: [`Reply to: ${prompt}`] },
  });
  const page = await tab();
  await page.goto(f.url);
  await page.locator("#new-prompt").fill("build");
  await page.locator("#new-repository").fill("c1-fixture/demo");
  await Promise.all([page.waitForURL(UUID_URL), page.locator("form.new-session button").click()]);
  const url = page.url();
  await until(async () => (await page.locator(".message.tool-running").count()) === 1, "the running command");
  assert.equal(await page.locator(".message.user .run-control.stop button").textContent(), "Stop");

  await sendInPage(page, "later");
  await until(async () => (await queued(page)).length === 1, "the first queued prompt");
  await sendInPage(page, "withdrawn");
  await until(async () => (await queued(page)).join() === "later | Queued,withdrawn | Queued", "both queued prompts");
  await Promise.all([page.waitForURL(url), page.locator("section.queued li").nth(1).locator(".run-control.stop button").click()]);
  await until(async () => (await page.locator("section.withdrawn li .run-state").allTextContents()).join() === "Stopped", "the withdrawn prompt");
  assert.deepEqual(await queued(page), ["later | Queued"]);
  assert.equal(runner.signals[0]?.aborted, false, "the command still runs");

  await Promise.all([page.waitForURL(url), page.locator(".message.user .run-control.stop button").click()]);
  await until(async () => runner.signals[0]?.aborted === true, "the fake runner to see the kill");
  assert.deepEqual(await messages(page), ["user: build", "tool tool-interrupted: ", "notice: Stopped by the author."]);
  assert.equal(await page.locator(".message.user .run-state").textContent(), "Stopped");
  assert.equal(await page.locator(".message.tool summary").textContent(), "run_command · sleep 60 · interrupted");
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.deepEqual(await queued(page), ["later | Queued"], "the next run waits while the command is being killed");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["build"]);

  killed.release();
  await until(() => replied(page, 5), "the next queued run's reply");
  assert.deepEqual((await messages(page)).slice(3), ["user: later", "assistant: Reply to: later"]);
  assert.equal(await page.locator("section.queued").count(), 0);

  await until(async () => (await page.locator("li.message.user .run-control.resume").count()) === 1, "Resume once the session is free");
  await Promise.all([page.waitForURL(url), page.locator("li.message.user .run-control.resume button").click()]);
  await until(async () => (await page.locator("li.message.user .run-state").first().textContent()) === "Done", "the resumed run to finish");
  await until(() => replied(page, 6), "the resumed reply");
  assert.equal((await messages(page)).at(-1), "assistant: Resumed and done.");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["build", "later", RESUME_MESSAGE], "the withdrawn prompt never ran; Resume sent the continuation once");
  assert.equal(runner.requests.length, 1, "the command was not run again");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("Flow 8 in the browser: the question shows live as literal text with an answer box; a typed answer survives a restart and continues the run; Stop shows a question Cancelled (A-03, A-11, A-33)", async () => {
  const hostileQuestion = '<img src=x onerror="window.__pwned=6">Which <b>name</b>?\n  keep spaces';
  const f = await fixture({
    reply: (prompt) =>
      prompt === "ask" || prompt === "ask again"
        ? { toolCalls: [{ name: "ask_author", args: { question: hostileQuestion } }], deltas: ["Asked."] }
        : prompt.startsWith(answerMessage(""))
          ? { deltas: [`Got: ${prompt.slice(answerMessage("").length)}`] }
          : { deltas: [`Reply to: ${prompt}`] },
  });
  const page = await tab();
  const url = await startSession(page, f.url, "ask");
  await until(async () => (await page.locator("form.answer").count()) === 1, "the answer box, live");
  assert.equal(await status(page), "Waiting for your answer");
  assert.deepEqual(await messages(page), ["user: ask", `question: ${hostileQuestion}`, "assistant: Asked."]);
  assert.equal(await page.locator(".message.question .text").innerText(), hostileQuestion, "literal, whitespace kept");
  assert.equal(await page.locator(".message.user .run-state").textContent(), "Waiting for your answer");
  assert.equal(await page.locator(".message.question .question-state").count(), 0);
  assert.equal(await page.getByLabel("Your answer").getAttribute("maxlength"), "20000");
  await assertNoInjection(page);
  assert.equal(await disabled(page), false, "the reply box stays usable while the run waits");

  // A typed answer stays while the page reconnects across a restart and redraws the history.
  const typed = "<i>Ada</i> &\n  Lovelace";
  await page.getByLabel("Your answer").fill(typed);
  await page.evaluate("window.__samePage = true");
  await f.restart();
  await until(async () => (await page.locator("p.live").count()) === 1, "the dropped connection");
  await until(async () => (await page.locator("p.live").count()) === 0, "the live connection again");
  assert.equal(await page.evaluate("window.__samePage"), true);
  assert.equal(await status(page), "Waiting for your answer", "still waiting after the restart");
  assert.equal(await page.getByLabel("Your answer").inputValue(), typed, "the typed answer is kept");

  await Promise.all([page.waitForURL(url), page.getByRole("button", { name: "Answer" }).click()]);
  await until(() => replied(page, 5), "the reply after the answer");
  assert.deepEqual(await messages(page), ["user: ask", `question: ${hostileQuestion}`, "assistant: Asked.", `answer: ${typed}`, `assistant: Got: ${typed}`]);
  assert.equal(await page.locator("form.answer").count(), 0, "an answered question has no box");
  assert.equal(await page.locator(".question-state").count(), 0, "and is not cancelled");
  assert.equal(await page.locator(".message.user .run-state").textContent(), "Done");
  assert.equal(await page.locator(".message.answer .text").innerText(), typed);
  await assertNoInjection(page);

  // Stop while waiting: the question shows Cancelled, live, with no box.
  await sendInPage(page, "ask again");
  await until(async () => (await page.locator("form.answer").count()) === 1, "the second question");
  await Promise.all([page.waitForURL(url), page.locator(".message.user .run-control.stop button").click()]);
  await until(async () => (await page.locator(".question-state").count()) === 1, "the cancelled question");
  assert.equal(await page.locator(".message.question").nth(1).locator(".question-state").textContent(), "Cancelled");
  assert.equal(await page.locator("form.answer").count(), 0);
  assert.equal(await page.locator(".message.user .run-state").nth(1).textContent(), "Stopped");
  assert.deepEqual(f.agent.sent.map((s) => s.prompt), ["ask", answerMessage(typed), "ask again"]);
  await page.reload();
  assert.equal(await page.locator(".message.question").nth(1).locator(".question-state").textContent(), "Cancelled", "the same on load");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("with script off the forms still work, text stays literal and the theme follows the OS (A-03)", async () => {
  const f = await fixture({ reply: () => ({ deltas: HOSTILE_DELTAS }) });
  const noScript = await launchEdge({ javaScriptEnabled: false });
  try {
    await signInBrowser(noScript.context, f, { script: false });
    const page = await tab(noScript.context);
    await page.emulateMedia({ colorScheme: "dark" });
    const url = await startSession(page, f.url, HOSTILE_PROMPT);
    await until(async () => {
      await page.reload();
      return (await page.locator(".partial").count()) === 0;
    }, "the reply after refresh");
    assert.deepEqual(await messages(page), [`user: ${HOSTILE_PROMPT}`, `assistant: ${HOSTILE_DELTAS.join("")}`]);
    assert.equal(await page.locator(".message.user .text").innerText(), HOSTILE_PROMPT);
    assert.equal(await page.locator("h1.session-title").textContent(), HOSTILE_TITLE);
    assert.equal(await page.locator(INJECTED).count(), 0);
    assert.equal(await page.locator("script:not([src])").count(), 0);
    const background = () => page.locator("body").evaluate((body) => body.ownerDocument.defaultView?.getComputedStyle(body).backgroundColor);
    assert.equal(await background(), "rgb(13, 17, 23)", "dark theme");
    await page.emulateMedia({ colorScheme: "light" });
    assert.equal(await background(), "rgb(255, 255, 255)", "light theme");

    await page.locator("#reply-prompt").fill("plain follow-up");
    await Promise.all([page.waitForURL(url), page.locator("form.reply button").click()]);
    await until(async () => {
      await page.reload();
      return replied(page, 4);
    }, "the follow-up reply after refresh");
    assert.deepEqual((await messages(page)).slice(2), ["user: plain follow-up", `assistant: ${HOSTILE_DELTAS.join("")}`]);
    assert.deepEqual(page.problems, []);
    await page.close();
  } finally {
    await noScript.close();
  }
});
