// `npm run test:remote` (Flows 4–5, C-07): checks the deployed v0.4 service from this machine with
// headless Edge in a disposable profile, the OAuth stand-in and the real SDK on the host. Requests
// outside Edge trust only the deployed certificate, read over SSH. Keeps the session cookie and the
// form token in memory only and never prints them; prints one sanitized line on failure (exit 1).
// The only script that reaches outside scripts/: it reuses the e2e disposable Edge launcher.
import { request } from "node:https";
import { launchEdge } from "../test/e2e/edge.ts";
import type { Edge } from "../test/e2e/edge.ts";
import { remote, sanitizeLines } from "./release.ts";
import { createReleaseOps, readAuthors, readCertificate, readPreDeploySession } from "./release-ops.ts";
import { codeWord, failureLine, runRemoteCheck } from "./remote-check.ts";
import type { PageState, Probe, ProbeResult, RemoteBrowser, RemoteCheckOps, ShownMessage } from "./remote-check.ts";
import { Failure, LEGACY_PORT, portClosed, SERVICE_HOST, SERVICE_PORT, SERVICE_URL, serviceHealthy, UNIT } from "./ubuntu.ts";

type Page = Awaited<ReturnType<Edge["context"]["newPage"]>>;

const NAVIGATION_TIMEOUT_MS = 30 * 1000;
/** Enough of the unit's journal to hold the outage's failed saves (Flow 5). */
const JOURNAL_LINES = 300;
const SESSION_URL = /\/sessions\/[0-9a-f-]{36}$/;
const SESSION_COOKIE = "__Host-archon_session";
/** Playwright and Node debug switches could log the cookie or a form token (A-05). */
const DEBUG_SWITCHES = ["DEBUG", "DEBUG_FILE", "PWDEBUG", "PW_TEST_DEBUG", "NODE_DEBUG"];

async function pageState(page: Page, status: number | null): Promise<PageState> {
  return {
    url: page.url(),
    status,
    signin: (await page.locator("form.signin button").count()) > 0,
    app: (await page.locator("#new-prompt").count()) > 0,
  };
}

/** The shown history: role from each message's class, the partial row and a disabled reply box mean running. */
async function history(page: Page): Promise<{ messages: ShownMessage[]; running: boolean }> {
  const rows = await page.locator("ol.history > li.message").evaluateAll((items) =>
    items.map((item) => ({
      role: item.classList.contains("notice") ? "notice" : item.classList.contains("user") ? "user" : "assistant",
      partial: item.classList.contains("partial"),
      text: item.querySelector(".text")?.textContent ?? "",
    })),
  );
  const disabled = (await page.locator("#reply-prompt").count()) > 0 && (await page.locator("#reply-prompt").isDisabled());
  const messages: ShownMessage[] = rows
    .filter((row) => !row.partial)
    .map((row) => ({ role: row.role === "notice" ? "notice" : row.role === "user" ? "user" : "assistant", text: row.text }));
  return { messages, running: disabled || rows.some((row) => row.partial) };
}

async function openBrowser(print: (line: string) => void): Promise<RemoteBrowser> {
  const edge = await launchEdge();
  try {
    const page = await edge.context.newPage();
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
    return {
      page: {
        async open(url) {
          const response = await page.goto(url);
          return pageState(page, response?.status() ?? null);
        },
        async signIn() {
          const authorize = page.getByRole("button", { name: "Authorize (stand-in)" });
          // Chromium may warn before a form on an HTTPS page leads to the plain-HTTP stand-in.
          const proceed = page.locator("#proceed-button");
          await page.locator("form.signin button").click();
          await authorize.or(proceed).first().waitFor({ state: "visible" });
          if (await proceed.isVisible()) {
            print("test:remote: Edge warned that the sign-in form leads to the plain-HTTP stand-in; sent anyway");
            await proceed.click();
            await authorize.waitFor({ state: "visible" });
          }
          if (!/\/login\/oauth\/authorize\?/.test(page.url())) throw new Failure("the sign-in button did not lead to the stand-in's authorize page");
          await Promise.all([page.waitForURL(`${SERVICE_URL}/`), authorize.click()]);
          return pageState(page, null);
        },
        async login() {
          return ((await page.locator("details.account .login").first().textContent()) ?? "").trim();
        },
        async formToken() {
          return (await page.locator("form.signout input[name=form_token]").first().getAttribute("value")) ?? "";
        },
        async sessionIds() {
          const hrefs = await page.locator("ul.sessions a").evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
          return hrefs.flatMap((href) => /^\/sessions\/([0-9a-f-]{36})$/.exec(href)?.[1] ?? []);
        },
        async startSession(prompt) {
          await page.locator("#new-prompt").fill(prompt);
          await Promise.all([page.waitForURL(SESSION_URL), page.locator("form.new-session button").click()]);
          return page.url();
        },
        async reply(prompt) {
          await page.locator("#reply-prompt").fill(prompt);
          await page.locator("form.reply button").click();
        },
        async reload() {
          const response = await page.reload();
          return pageState(page, response?.status() ?? null);
        },
        history: () => history(page),
        async signOut() {
          await page.locator("details.account summary").first().click();
          await Promise.all([page.waitForURL(`${SERVICE_URL}/signin`), page.locator("form.signout button").first().click()]);
          return pageState(page, null);
        },
      },
      async sessionCookie() {
        const cookies = await edge.context.cookies(SERVICE_URL);
        return cookies.find((cookie) => cookie.name === SESSION_COOKIE)?.value ?? "";
      },
      close: () => edge.close(),
    };
  } catch (error) {
    await edge.close();
    throw error;
  }
}

/** One request outside Edge that trusts only the deployed certificate and follows no redirect. */
function probe(ca: string, input: Probe): Promise<ProbeResult> {
  const body = input.form === undefined ? undefined : new URLSearchParams(input.form).toString();
  const headers: Record<string, string> = {};
  if (input.cookie !== undefined) headers.Cookie = `${SESSION_COOKIE}=${input.cookie}`;
  if (input.origin !== undefined) headers.Origin = input.origin;
  if (body !== undefined) {
    headers["Content-Type"] = "application/x-www-form-urlencoded";
    headers["Content-Length"] = String(Buffer.byteLength(body));
  }
  return new Promise((done, fail) => {
    const req = request(
      { host: SERVICE_HOST, port: SERVICE_PORT, path: input.path, method: input.method, headers, ca, agent: false, timeout: 10_000 },
      (res) => {
        res.resume();
        res.on("end", () => done({ status: res.statusCode ?? 0, location: String(res.headers.location ?? "") }));
        res.on("error", () => fail(new Failure(`the ${input.method} ${input.path} request failed`)));
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => fail(new Failure(`the ${input.method} ${input.path} request failed with the deployed certificate`)));
    req.end(body);
  });
}

const secrets: string[] = [];

async function realOps(): Promise<RemoteCheckOps> {
  const print = (line: string) => console.log(line);
  const release = createReleaseOps("remote", print);
  const ca = await readCertificate();
  return {
    healthy: () => serviceHealthy(ca, 5000),
    legacyClosed: () => portClosed(LEGACY_PORT, 3000),
    preDeploySession: readPreDeploySession,
    authors: readAuthors,
    probe: (input) => probe(ca, input),
    openBrowser: () => openBrowser(print),
    async instance() {
      const unit = await release.unitState(UNIT);
      return { active: unit.active, invocation: unit.invocation };
    },
    restart: () => remote(["restart"], release),
    dbStop: () => remote(["db", "stop"], release),
    dbUp: () => remote(["db", "up"], release),
    journal: async () => sanitizeLines(await release.journal(JOURNAL_LINES, UNIT), JOURNAL_LINES),
    codeWord,
    print,
    secret: (value) => void (value !== "" && secrets.push(value)),
  };
}

let interrupt: (error: Failure) => void = () => {};
const cancelled = new Promise<never>((_, reject) => (interrupt = reject));
cancelled.catch(() => {});
let interrupted = false;
const onSignal = () => {
  if (interrupted) process.exit(130);
  interrupted = true;
  console.error("test:remote: interrupted; closing Edge and leaving the service healthy (press Ctrl+C again to quit at once)");
  interrupt(new Failure("interrupted"));
};
process.on("SIGINT", onSignal);
process.on("SIGTERM", onSignal);

try {
  const switches = DEBUG_SWITCHES.filter((name) => (process.env[name] ?? "") !== "");
  if (switches.length > 0) throw new Failure(`unset ${switches.join(", ")}: debug logging could record the session cookie`);
  const result = await runRemoteCheck(await realOps(), { cancelled });
  console.log(
    `test:remote PASS — pinned HTTPS, ${SERVICE_HOST}:${LEGACY_PORT} closed, signed-out redirect, sign-in through the stand-in as ${result.login}, ` +
      `${result.sessions} sessions authored by the owner, pre-deploy session ${result.preDeploy.slice(0, 8)} resumed, real reply, ` +
      `restart (instance ${result.before.slice(0, 8)} -> ${result.after.slice(0, 8)}) with the same cookie and history, follow-up recalled the code word, ` +
      `c1-pg stop under the running service and catch-up (${result.messages} messages in ${new URL(result.sessionUrl).pathname}), forged sign-outs refused, sign-out works`,
  );
} catch (error) {
  console.error(failureLine(error, secrets));
  process.exitCode = interrupted ? 130 : 1;
} finally {
  secrets.length = 0;
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
