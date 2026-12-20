// Headless Microsoft Edge for the end-to-end tests: every launch gets a new, empty,
// disposable user-data directory, verified before launch, and deletes only that
// directory afterwards. The everyday Edge profile is never used.
// Playwright's declarations name DOM types; tsconfig.json's lib has none, so load them here.
/// <reference lib="dom" />
import { mkdtempSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, isAbsolute } from "node:path";
import { chromium } from "playwright-core";
import type { BrowserContext } from "playwright-core";

const PROFILE_PREFIX = "archon-lite-edge-";

export interface Edge {
  context: BrowserContext;
  /** The disposable profile directory (removed by close()). */
  profile: string;
  close(): Promise<void>;
}

export interface EdgeOptions {
  javaScriptEnabled?: boolean;
  /** Accept the servers' throwaway self-signed certificates (loopback HTTPS, A-20). Default true. */
  ignoreHTTPSErrors?: boolean;
}

function inside(child: string, parent: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Throws unless dir is a new, empty test folder directly in the temp directory, outside every real Edge profile. */
export function assertDisposableProfile(dir: string): void {
  const real = realpathSync(dir);
  if (dirname(real) !== realpathSync(tmpdir()) || !basename(real).startsWith(PROFILE_PREFIX)) {
    throw new Error("the Edge profile is not a disposable folder in the temporary directory");
  }
  const everyday = [process.env.LOCALAPPDATA, process.env.HOME]
    .filter((base): base is string => typeof base === "string" && base !== "")
    .flatMap((base) => [resolve(base, "Microsoft", "Edge"), resolve(base, ".config", "microsoft-edge")]);
  if (everyday.some((profile) => inside(real, profile))) throw new Error("refusing to use an everyday Edge profile");
  if (readdirSync(real).length !== 0) throw new Error("the Edge profile directory is not empty");
}

/** Launches headless Edge (channel msedge) with a fresh disposable profile. */
export async function launchEdge(options: EdgeOptions = {}): Promise<Edge> {
  const profile = mkdtempSync(join(tmpdir(), PROFILE_PREFIX));
  const remove = () => rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  let context: BrowserContext;
  try {
    assertDisposableProfile(profile);
    context = await chromium.launchPersistentContext(profile, {
      channel: "msedge",
      headless: true,
      javaScriptEnabled: options.javaScriptEnabled ?? true,
      ignoreHTTPSErrors: options.ignoreHTTPSErrors ?? true,
      viewport: { width: 1100, height: 800 },
    });
  } catch (error) {
    remove();
    throw error;
  }
  context.setDefaultTimeout(10_000);
  let closing: Promise<void> | undefined;
  return {
    context,
    profile,
    close() {
      closing ??= (async () => {
        try {
          await context.close();
        } finally {
          remove();
        }
      })();
      return closing;
    },
  };
}

/**
 * Signs this browser in as the owner of a server started by startFixture through the device flow
 * (C-10, C-11): Sign in with GitHub, the code read off the device page and approved on the fake
 * GitHub, then the device page moves on by itself (app.js) or, with `script: false`, by Refresh.
 */
export async function signInBrowser(
  context: BrowserContext,
  server: { url: string; github: { approve(userCode: string): boolean } },
  options: { script?: boolean } = {},
): Promise<void> {
  const page = await context.newPage();
  try {
    await page.goto(`${server.url}/signin`);
    await Promise.all([page.waitForURL(`${server.url}/signin/device`), page.locator("form.signin button").click()]);
    const userCode = (await page.locator(".user-code code").textContent()) ?? "";
    if (!server.github.approve(userCode)) throw new Error("the fake GitHub did not know the device page's code");
    if (options.script ?? true) {
      await page.waitForURL(`${server.url}/`);
      return;
    }
    const deadline = Date.now() + 10_000;
    while (page.url() !== `${server.url}/`) {
      if (Date.now() > deadline) throw new Error("the device page never moved on after Refresh");
      await new Promise((resolve) => setTimeout(resolve, 50));
      await page.locator("a.refresh").click();
    }
  } finally {
    await page.close();
  }
}
