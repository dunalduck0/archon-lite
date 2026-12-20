// End-to-end: headless Edge (disposable profile) signs in through the in-process fake GitHub
// (C-11) to the real server on 127.0.0.1 over loopback HTTPS with a throwaway certificate
// (Flow 1, C-10, A-19/A-20/A-23). One test also proves Edge keeps a `__Host-` cookie over plain
// HTTP on 127.0.0.1, the one place plain HTTP is allowed. No live SDK run, no network.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { SESSION_COOKIE, SIGNIN_COOKIE } from "../../src/web/web.ts";
import { OWNER, STRANGER } from "../support/sign-in.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions } from "../support/server-fixture.ts";
import { launchEdge } from "./edge.ts";
import type { Edge } from "./edge.ts";

const WAIT_MS = 8000;
const UUID_URL = /\/sessions\/[0-9a-f-]{36}$/;

let edge: Edge;
const fixtures: Fixture[] = [];

before(async () => {
  edge = await launchEdge();
});

after(async () => {
  await Promise.all(fixtures.map((f) => f.close()));
  await edge?.close();
});

/** A server nobody is signed in to yet, over loopback HTTPS unless `tls: false`, with a fresh cookie jar. */
async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  await edge.context.clearCookies();
  const f = await startFixture({ tls: true, signIn: false, ...options });
  fixtures.push(f);
  return f;
}

/** A new tab that records script errors and console errors other than failed loads (the 403 page is expected). */
async function tab(): Promise<Page & { problems: string[] }> {
  const problems: string[] = [];
  const page = Object.assign(await edge.context.newPage(), { problems });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.name}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(`console: ${message.text()}`);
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

const history = (page: Page) => page.locator("ol.history > li .text").allTextContents();

/** From the sign-in page: Sign in with GitHub, then the fake's Authorize (or Cancel) button; the final response. */
async function signIn(page: Page, f: Fixture, button = "Authorize (stand-in)") {
  await Promise.all([page.waitForURL(`${f.github.url}/login/oauth/authorize?**`), page.locator("form.signin button").click()]);
  assert.equal(await page.locator("h1").textContent(), "Authorize Archon-Lite");
  const [response] = await Promise.all([page.waitForNavigation({ url: (url) => url.port === String(f.port) }), page.getByRole("button", { name: button }).click()]);
  return response;
}

async function cookieNames(f: Fixture): Promise<string[]> {
  return (await edge.context.cookies(f.url)).map((c) => c.name).sort();
}

test("Flow 1: the owner signs in through GitHub over loopback HTTPS, keeps the sign-in across a restart, and signs out", async () => {
  const f = await fixture();
  assert.ok(f.url.startsWith("https://127.0.0.1:"), f.url);
  const page = await tab();
  const first = await page.goto(f.url);
  assert.equal(page.url(), `${f.url}/signin`, "pages send a stranger to the sign-in page");
  assert.equal(first?.status(), 200);
  assert.equal(await page.title(), "Sign in · Archon-Lite");
  assert.equal(await page.locator("#new-prompt").count(), 0, "no app before sign-in");

  const home = await signIn(page, f);
  assert.equal(home?.status(), 200);
  assert.equal(page.url(), `${f.url}/`);
  const callback = home?.request().redirectedFrom();
  assert.equal(callback && new URL(callback.url()).pathname, "/auth/github/callback");
  assert.equal((await callback?.response())?.status(), 303);
  assert.equal(await page.locator("details.account .login").textContent(), OWNER.login);
  assert.equal(await page.locator("details.account .avatar.letter").textContent(), "O", "no avatar URL: the first letter");
  const cookies = await edge.context.cookies(f.url);
  assert.deepEqual(
    cookies.map((c) => [c.name, c.httpOnly, c.secure, c.sameSite, c.path]),
    [[SESSION_COOKIE, true, true, "Lax", "/"]],
    "Edge keeps the __Host- session cookie over HTTPS; the sign-in cookie is cleared",
  );
  assert.ok((cookies[0]?.expires ?? 0) > Date.now() / 1000 + 29 * 24 * 3600, "lasts 30 days");

  await page.locator("#new-prompt").fill("hello");
  await Promise.all([page.waitForURL(UUID_URL), page.locator("form.new-session button").click()]);
  const url = page.url();
  await until(async () => (await history(page)).length === 2 && (await page.locator(".partial").count()) === 0, "the first reply");

  await f.restart();
  await page.reload();
  assert.equal(page.url(), url, "still signed in after the restart");
  assert.deepEqual(await history(page), ["hello", "Reply to: hello"]);
  await page.locator("#reply-prompt").fill("again");
  await page.locator("form.reply button").click();
  await until(async () => (await history(page)).at(-1) === "Reply to: again", "the reply after the restart");

  await page.locator("details.account summary").click();
  await Promise.all([page.waitForURL(`${f.url}/signin`), page.getByRole("button", { name: "Sign out" }).click()]);
  assert.deepEqual(await cookieNames(f), [], "the session cookie is cleared");
  await page.goto(url);
  assert.equal(page.url(), `${f.url}/signin`, "signed out: links lead to the sign-in page");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("another GitHub account is not admitted: a 403 page, no session cookie, and the app stays closed", async () => {
  const f = await fixture();
  f.github.approver = STRANGER.id;
  const page = await tab();
  await page.goto(`${f.url}/signin`);
  const refused = await signIn(page, f);
  assert.equal(refused?.status(), 403);
  assert.equal(await page.locator("h1").textContent(), "Not admitted");
  assert.deepEqual(await cookieNames(f), [], "no session cookie, and the sign-in cookie is cleared");
  await page.goto(f.url);
  assert.equal(page.url(), `${f.url}/signin`);
  assert.deepEqual(f.logs, ["sign-in not admitted"]);

  f.github.approver = OWNER.id;
  const cancelled = await signIn(page, f, "Cancel");
  assert.equal(cancelled?.status(), 400);
  assert.equal(await page.locator("p.error").textContent(), "Sign-in did not finish. Try again.");
  assert.deepEqual(await cookieNames(f), []);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("plain HTTP on 127.0.0.1 still signs in: Edge keeps the __Host- session cookie there (A-20)", async () => {
  const f = await fixture({ tls: false });
  assert.ok(f.url.startsWith("http://127.0.0.1:"), f.url);
  const page = await tab();
  await page.goto(`${f.url}/signin`);
  await Promise.all([page.waitForURL(`${f.github.url}/login/oauth/authorize?**`), page.locator("form.signin button").click()]);
  assert.ok((await cookieNames(f)).includes(SIGNIN_COOKIE), "the sign-in cookie is kept over plain HTTP on 127.0.0.1");
  const [home] = await Promise.all([page.waitForNavigation({ url: (url) => url.port === String(f.port) }), page.getByRole("button", { name: "Authorize (stand-in)" }).click()]);
  assert.equal(home?.status(), 200);
  assert.equal(page.url(), `${f.url}/`);
  const cookies = await edge.context.cookies(f.url);
  assert.deepEqual(
    cookies.map((c) => [c.name, c.httpOnly, c.secure, c.sameSite, c.path]),
    [[SESSION_COOKIE, true, true, "Lax", "/"]],
    "Edge keeps the __Host- session cookie over HTTP on 127.0.0.1; the sign-in cookie is cleared",
  );
  assert.equal(await page.locator("details.account .login").textContent(), OWNER.login);
  assert.deepEqual(page.problems, []);
  await page.close();
});
