// End-to-end: headless Edge (disposable profile) against the real server bound to a LAN
// IPv4 of this machine with C-06 Access active (Flows 2–3, A-01/A-12). No live SDK run.
import assert from "node:assert/strict";
import { readFile, stat } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import type { Page } from "playwright-core";
import { KEY_FILE } from "../../src/access/access.ts";
import { startFixture } from "../support/server-fixture.ts";
import type { Fixture, FixtureOptions } from "../support/server-fixture.ts";
import { launchEdge } from "./edge.ts";
import type { Edge } from "./edge.ts";

const WAIT_MS = 8000;
const UUID_URL = /\/sessions\/[0-9a-f-]{36}$/;

/** The first LAN IPv4 of this machine; 127.0.0.2 (also off loopback for Access) when there is none. */
function lanAddress(): string {
  for (const addresses of Object.values(networkInterfaces())) {
    for (const a of addresses ?? []) {
      if (a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254.")) return a.address;
    }
  }
  return "127.0.0.2";
}

let edge: Edge;
const fixtures: Fixture[] = [];

before(async () => {
  edge = await launchEdge();
});

after(async () => {
  await Promise.all(fixtures.map((f) => f.close()));
  await edge?.close();
});

async function fixture(options: FixtureOptions = {}): Promise<Fixture> {
  const f = await startFixture(options);
  fixtures.push(f);
  return f;
}

/** A new tab that records script errors and console errors other than failed loads (401s are expected here). */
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

async function submitKey(page: Page, key: string) {
  await page.locator("#key").fill(key);
  const [response] = await Promise.all([page.waitForNavigation(), page.locator("#key").press("Enter")]);
  return response;
}

test("on a LAN address Edge must enter the key: a wrong key is refused, the right one redirects home, and the browser stays signed in across a restart", async () => {
  const host = lanAddress();
  const f = await fixture({ host });
  assert.equal(f.url.startsWith(`http://${host}:`), true);
  const key = (await readFile(join(f.dataDir, KEY_FILE), "utf8")).trim();
  const page = await tab();

  const first = await page.goto(f.url);
  assert.equal(first?.status(), 401);
  assert.equal(await page.title(), "Enter access key · Archon-Lite");
  assert.equal(await page.locator("#new-prompt").count(), 0, "no app before the key");

  const wrong = await submitKey(page, "not-the-key");
  assert.equal(wrong?.status(), 401);
  assert.equal(await page.locator("p.error").textContent(), "That key is not right.");

  const right = await submitKey(page, key);
  const post = right?.request().redirectedFrom();
  assert.equal(post?.method(), "POST");
  assert.equal(post && new URL(post.url()).pathname, "/access");
  assert.equal((await post?.response())?.status(), 303);
  assert.equal(right?.status(), 200);
  assert.equal(page.url(), `${f.url}/`);
  const cookies = await edge.context.cookies(f.url);
  assert.deepEqual(
    cookies.map((c) => [c.name, c.httpOnly, c.sameSite]),
    [["archon_access", true, "Strict"]],
  );

  await page.locator("#new-prompt").fill("hello");
  await Promise.all([page.waitForURL(UUID_URL), page.locator("form.new-session button").click()]);
  const url = page.url();
  await until(async () => (await history(page)).length === 2 && (await page.locator(".partial").count()) === 0, "the first reply");

  await f.restart();
  await page.reload();
  assert.equal(page.url(), url);
  assert.equal(await page.locator("#key").count(), 0, "still signed in after the restart");
  assert.deepEqual(await history(page), ["hello", "Reply to: hello"]);
  await page.locator("#reply-prompt").fill("again");
  await page.locator("form.reply button").click();
  await until(async () => (await history(page)).at(-1) === "Reply to: again", "the reply after the restart");
  assert.deepEqual(page.problems, []);
  await page.close();
});

test("on loopback /access just redirects home and no key file is created", async () => {
  const f = await fixture();
  const page = await tab();
  const response = await page.goto(`${f.url}/access`);
  assert.equal(response?.status(), 200);
  assert.equal(page.url(), `${f.url}/`);
  assert.equal(await page.locator("#new-prompt").count(), 1, "the home page, no key form");
  await assert.rejects(stat(join(f.dataDir, KEY_FILE)), { code: "ENOENT" });
  assert.deepEqual(page.problems, []);
  await page.close();
});
