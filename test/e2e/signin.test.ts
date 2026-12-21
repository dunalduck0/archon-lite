// End-to-end: headless Edge (disposable profile) signs in through the in-process fake GitHub's
// device flow (C-10, C-11) to the real server on 127.0.0.1 over loopback HTTPS with a throwaway
// certificate (Flow 1, C-02, A-19/A-20/A-23/A-29): the device page's code, GitHub's device page
// in a new tab, the page's status check, Refresh without script, an expired and a cancelled code
// ending in Try again, admission and sign-out. One test also proves Edge keeps the `__Host-`
// cookies over plain HTTP on 127.0.0.1, the one place plain HTTP is allowed. No network.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { BrowserContext, Page } from "playwright-core";
import { SIGNIN_DENIED, SIGNIN_EXPIRED } from "../../src/web/html.ts";
import { SESSION_COOKIE, SIGNIN_COOKIE } from "../../src/web/web.ts";
import { OWNER, SCOPES_LINE, STRANGER } from "../support/sign-in.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions } from "../support/server-fixture.ts";
import { launchEdge } from "./edge.ts";
import type { Edge } from "./edge.ts";

const WAIT_MS = 8000;
const UUID_URL = /\/sessions\/[0-9a-f-]{36}$/;
const USER_CODE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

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
async function fixture(options: FixtureOptions = {}, context: BrowserContext = edge.context): Promise<Fixture> {
  await context.clearCookies();
  const f = await startFixture({ tls: true, signIn: false, ...options });
  fixtures.push(f);
  return f;
}

/** A new tab that records script errors, console errors other than failed loads (403/400 pages are expected) and status checks. */
async function tab(context: BrowserContext = edge.context): Promise<Page & { problems: string[]; statusChecks: string[] }> {
  const problems: string[] = [];
  const statusChecks: string[] = [];
  const page = Object.assign(await context.newPage(), { problems, statusChecks });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.name}`));
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) problems.push(`console: ${message.text()}`);
  });
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/signin/device/status") statusChecks.push(request.method());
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

async function cookieNames(f: Fixture, context: BrowserContext = edge.context): Promise<string[]> {
  return (await context.cookies(f.url)).map((c) => c.name).sort();
}

/** Clicks the sign-in page's button (Sign in with GitHub or Try again): a POST to /auth/github, then the device page's code. */
async function startSignIn(page: Page, f: Fixture, button: string): Promise<string> {
  assert.equal(await page.locator("form.signin").getAttribute("method"), "post");
  assert.equal(await page.locator("form.signin").getAttribute("action"), "/auth/github");
  assert.equal(await page.locator("form.signin button").textContent(), button);
  const [posted] = await Promise.all([
    page.waitForRequest((r) => r.method() === "POST" && new URL(r.url()).pathname === "/auth/github"),
    page.waitForURL(`${f.url}/signin/device`),
    page.locator("form.signin button").click(),
  ]);
  assert.equal((await posted.response())?.status(), 303);
  const code = (await page.locator(".user-code code").textContent()) ?? "";
  assert.match(code, USER_CODE);
  return code;
}

/** Follows the device page's link to GitHub's device page in a new tab, enters the code and presses `button`. */
async function onGitHub(page: Page, f: Fixture, code: string, button: "Authorize (fake)" | "Cancel"): Promise<void> {
  const link = page.locator("a.verification");
  assert.equal(await link.getAttribute("href"), `${f.github.url}/login/device`);
  assert.equal(await link.getAttribute("target"), "_blank");
  assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
  const [github] = await Promise.all([page.context().waitForEvent("page"), link.click()]);
  await github.waitForLoadState();
  assert.equal(await github.locator("h1").textContent(), "Device activation");
  await github.locator("#user_code").fill(code);
  await Promise.all([github.waitForLoadState(), github.getByRole("button", { name: button }).click()]);
  await until(async () => (await github.locator("h1").textContent()) === "Done", "GitHub's answer");
  await github.close();
}

test("Flow 1: the owner signs in with a device code over loopback HTTPS; the page checks the status and moves on; restart and sign-out", async () => {
  const f = await fixture();
  assert.ok(f.url.startsWith("https://127.0.0.1:"), f.url);
  const page = await tab();
  const first = await page.goto(f.url);
  assert.equal(page.url(), `${f.url}/signin`, "pages send a stranger to the sign-in page");
  assert.equal(first?.status(), 200);
  assert.equal(await page.title(), "Sign in · Archon-Lite");
  assert.equal(await page.locator("#new-prompt").count(), 0, "no app before sign-in");

  const code = await startSignIn(page, f, "Sign in with GitHub");
  assert.deepEqual(await cookieNames(f), [SIGNIN_COOKIE], "only the sign-in cookie while the code waits");
  const [signin] = await edge.context.cookies(f.url);
  assert.deepEqual([signin?.httpOnly, signin?.secure, signin?.sameSite, signin?.path], [true, true, "Lax", "/"]);
  const lifetime = (signin?.expires ?? 0) - Date.now() / 1000;
  assert.ok(lifetime > 800 && lifetime <= 900, `the sign-in cookie lasts as long as the code (${lifetime}s)`);
  assert.equal(await page.locator("a.refresh").getAttribute("href"), "/signin/device");
  await until(async () => page.statusChecks.length >= 1, "the page's first status check");
  assert.equal(page.url(), `${f.url}/signin/device`, "still waiting while GitHub has no answer");

  await Promise.all([page.waitForURL(`${f.url}/`), onGitHub(page, f, code, "Authorize (fake)")]);
  assert.ok(page.statusChecks.every((method) => method === "GET"));
  assert.equal(await page.locator("details.account .login").textContent(), OWNER.login);
  assert.equal(await page.locator("details.account .avatar.letter").textContent(), "O", "no avatar URL: the first letter");
  const cookies = await edge.context.cookies(f.url);
  assert.deepEqual(
    cookies.map((c) => [c.name, c.httpOnly, c.secure, c.sameSite, c.path]),
    [[SESSION_COOKIE, true, true, "Lax", "/"]],
    "Edge keeps the __Host- session cookie over HTTPS; the sign-in cookie is cleared",
  );
  assert.ok((cookies[0]?.expires ?? 0) > Date.now() / 1000 + 29 * 24 * 3600, "lasts 30 days");
  const tokens = f.github.requests.filter((r) => r.path === "/login/oauth/access_token");
  assert.ok(tokens.length >= 2, "the server polled GitHub until the code was approved");
  assert.ok(f.github.requests.every((r) => r.method !== "POST" || r.path.startsWith("/login/")), "no GitHub writes");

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
  assert.deepEqual(f.logs, [SCOPES_LINE], "the sign-in named the granted scopes once, and the restart asked GitHub nothing (T-06)");

  await page.locator("details.account summary").click();
  await Promise.all([page.waitForURL(`${f.url}/signin`), page.getByRole("button", { name: "Sign out" }).click()]);
  assert.deepEqual(await cookieNames(f), [], "the session cookie is cleared");
  await page.goto(url);
  assert.equal(page.url(), `${f.url}/signin`, "signed out: links lead to the sign-in page");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("an expired code and a code cancelled on GitHub end on the sign-in page with a reason and Try again, which starts over", async () => {
  const f = await fixture();
  const page = await tab();
  await page.goto(`${f.url}/signin`);
  f.github.script.push("expired_token");
  await startSignIn(page, f, "Sign in with GitHub");
  await until(async () => (await page.locator("p.error").count()) === 1, "the expired code's page");
  assert.equal(page.url(), `${f.url}/signin/device`);
  assert.equal(await page.locator("p.error").textContent(), SIGNIN_EXPIRED);
  assert.deepEqual(await cookieNames(f), [], "the sign-in cookie is cleared");

  const second = await startSignIn(page, f, "Try again");
  await onGitHub(page, f, second, "Cancel");
  await until(async () => (await page.locator("p.error").count()) === 1, "the cancelled code's page");
  assert.equal(await page.locator("p.error").textContent(), SIGNIN_DENIED);
  assert.deepEqual(await cookieNames(f), []);

  const third = await startSignIn(page, f, "Try again");
  assert.notEqual(third, second, "a new code each time");
  await Promise.all([page.waitForURL(`${f.url}/`), onGitHub(page, f, third, "Authorize (fake)")]);
  assert.equal(await page.locator("details.account .login").textContent(), OWNER.login);
  assert.deepEqual(await cookieNames(f), [SESSION_COOKIE]);
  assert.equal(f.github.deviceCodes.length, 3);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("another GitHub account is not admitted: a 403 page, no session cookie, and the app stays closed (A-23)", async () => {
  const f = await fixture();
  const page = await tab();
  await page.goto(`${f.url}/signin`);
  const code = await startSignIn(page, f, "Sign in with GitHub");
  assert.ok(f.github.approve(code, { as: STRANGER.id }));
  await until(async () => (await page.locator("h1").textContent()) === "Not admitted", "the not-admitted page");
  assert.deepEqual(await cookieNames(f), [], "no session cookie, and the sign-in cookie is cleared");
  await page.goto(f.url);
  assert.equal(page.url(), `${f.url}/signin`);
  assert.deepEqual(f.logs, ["sign-in not admitted"]);
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("without script the device page waits and Refresh moves it on once GitHub has the code", async () => {
  const noScript = await launchEdge({ javaScriptEnabled: false });
  try {
    const f = await fixture({}, noScript.context);
    const page = await tab(noScript.context);
    await page.goto(`${f.url}/signin`);
    const code = await startSignIn(page, f, "Sign in with GitHub");
    assert.equal(await page.locator("script:not([src])").count(), 0);
    await page.locator("a.refresh").click();
    assert.equal(page.url(), `${f.url}/signin/device`, "Refresh shows the same code while GitHub waits");
    assert.equal(await page.locator(".user-code code").textContent(), code);
    assert.deepEqual(page.statusChecks, [], "no script, no status checks");

    assert.ok(f.github.approve(code));
    await until(async () => {
      if (page.url() === `${f.url}/`) return true;
      await page.locator("a.refresh").click();
      return page.url() === `${f.url}/`;
    }, "Refresh signing in");
    assert.equal(await page.locator("details.account .login").textContent(), OWNER.login);
    assert.deepEqual(await cookieNames(f, noScript.context), [SESSION_COOKIE]);
    await page.close();
  } finally {
    await noScript.close();
  }
});

test("plain HTTP on 127.0.0.1 still signs in: Edge keeps both __Host- cookies there (A-20)", async () => {
  const f = await fixture({ tls: false });
  assert.ok(f.url.startsWith("http://127.0.0.1:"), f.url);
  const page = await tab();
  await page.goto(`${f.url}/signin`);
  const code = await startSignIn(page, f, "Sign in with GitHub");
  assert.deepEqual(await cookieNames(f), [SIGNIN_COOKIE], "the sign-in cookie is kept over plain HTTP on 127.0.0.1");
  await Promise.all([page.waitForURL(`${f.url}/`), onGitHub(page, f, code, "Authorize (fake)")]);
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
