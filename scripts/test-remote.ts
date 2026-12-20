// `npm run test:remote [-- --sign-out]` (Flows 4–5, C-07): checks the deployed v0.5 service from
// this machine with headless Edge in fresh disposable profiles that hold only the sign-in saved by
// `npm run remote -- signin` (never a new device flow), the real SDK, the arena repository and dev
// containers on the host. Requests outside Edge trust only the deployed certificate, read over SSH.
// Keeps the session cookie and the form token in memory only and never prints them; prints one
// sanitized line on failure (exit 1). Reaches outside scripts/ only for the e2e Edge launcher.
import { launchEdge } from "../test/e2e/edge.ts";
import type { Edge } from "../test/e2e/edge.ts";
import { remote, sanitizeLines } from "./release.ts";
import {
  createReleaseOps,
  listDevContainers,
  readAuthors,
  readCertificate,
  readPreDeploySession,
  readRepository,
  readTokenCounts,
  removeVerifyContainer,
  runVerification,
} from "./release-ops.ts";
import { codeWord, failureLine, forgetRemoteSession, loadRemoteSession, RETIRED_PORTS, runRemoteCheck } from "./remote-check.ts";
import type { PageState, RemoteBrowser, RemoteCheckOps, ShownMessage } from "./remote-check.ts";
import { Failure, portClosed, SERVICE_HOST, SERVICE_URL, serviceHealthy, serviceProbe, SESSION_COOKIE, UNIT } from "./ubuntu.ts";

type Page = Awaited<ReturnType<Edge["context"]["newPage"]>>;

const NAVIGATION_TIMEOUT_MS = 30 * 1000;
/** A repository session's first page waits for the clone (C-12). */
const CLONE_TIMEOUT_MS = 3 * 60 * 1000;
/** Enough of the unit's journal to hold the outage's failed saves (Flow 5). */
const JOURNAL_LINES = 300;
const SESSION_URL = /\/sessions\/[0-9a-f-]{36}$/;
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

/**
 * The shown history: role from each message's class; a tool entry's name and status from its
 * summary and class, its text the literal output. The partial row, a running tool entry and a
 * disabled reply box mean running.
 */
async function history(page: Page): Promise<{ messages: ShownMessage[]; running: boolean }> {
  const rows = await page.locator("ol.history > li.message").evaluateAll((items) =>
    items.map((item) => ({
      role: item.classList.contains("tool") ? "tool" : item.classList.contains("notice") ? "notice" : item.classList.contains("user") ? "user" : "assistant",
      partial: item.classList.contains("partial"),
      status: [...item.classList].find((name) => name.startsWith("tool-"))?.slice("tool-".length) ?? "",
      summary: item.querySelector("details > summary")?.textContent ?? "",
      text: item.querySelector(".text")?.textContent ?? "",
    })),
  );
  const disabled = (await page.locator("#reply-prompt").count()) > 0 && (await page.locator("#reply-prompt").isDisabled());
  const toolRunning = (row: (typeof rows)[number]) => row.role === "tool" && row.status === "running";
  const messages: ShownMessage[] = rows
    .filter((row) => !row.partial && !toolRunning(row))
    .map((row): ShownMessage => {
      if (row.role === "tool") return { role: "tool", text: row.text, tool: row.summary.split(" · ")[0] ?? "", status: row.status };
      return { role: row.role === "notice" ? "notice" : row.role === "user" ? "user" : "assistant", text: row.text };
    });
  return { messages, running: disabled || rows.some((row) => row.partial || toolRunning(row)) };
}

/** Headless Edge in a fresh disposable profile that holds only the saved session cookie. */
async function openBrowser(cookie: string): Promise<RemoteBrowser> {
  const edge = await launchEdge();
  try {
    await edge.context.addCookies([{ name: SESSION_COOKIE, value: cookie, url: SERVICE_URL, secure: true, httpOnly: true, sameSite: "Lax" }]);
    const page = await edge.context.newPage();
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
    return {
      page: {
        async open(url) {
          const response = await page.goto(url);
          return pageState(page, response?.status() ?? null);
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
        async startSession(prompt, repository) {
          await page.locator("#new-prompt").fill(prompt);
          if (repository !== undefined) await page.locator("#new-repository").fill(repository);
          await Promise.all([page.waitForURL(SESSION_URL, { timeout: CLONE_TIMEOUT_MS }), page.locator("form.new-session button").click()]);
          return page.url();
        },
        async repository() {
          const header = page.locator("p.session-repository");
          if ((await header.count()) === 0) return null;
          const text = async (selector: string) => ((await header.locator(selector).first().textContent()) ?? "").trim();
          return { repository: await text(".repository"), branch: await text(".branch") };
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
        return cookies.find((c) => c.name === SESSION_COOKIE)?.value ?? "";
      },
      close: () => edge.close(),
    };
  } catch (error) {
    await edge.close();
    throw error;
  }
}

const secrets: string[] = [];

async function realOps(): Promise<RemoteCheckOps> {
  const print = (line: string) => console.log(line);
  const release = createReleaseOps("remote", print);
  const ca = await readCertificate();
  return {
    healthy: () => serviceHealthy(ca, 5000),
    async retiredOpen() {
      const open: number[] = [];
      for (const port of RETIRED_PORTS) if (!(await portClosed(port, 3000))) open.push(port);
      return open;
    },
    savedSession: () => loadRemoteSession(),
    forgetSession: () => forgetRemoteSession(),
    preDeploySession: readPreDeploySession,
    authors: readAuthors,
    probe: (input) => serviceProbe(ca, input),
    openBrowser,
    repository: readRepository,
    verify: runVerification,
    removeVerifyContainer,
    devContainers: listDevContainers,
    tokenScan: readTokenCounts,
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
  const args = process.argv.slice(2);
  if (args.some((arg) => arg !== "--sign-out")) throw new Failure("usage: npm run test:remote [-- --sign-out]");
  const result = await runRemoteCheck(await realOps(), { cancelled, signOut: args.includes("--sign-out") });
  console.log(
    `test:remote PASS — pinned HTTPS, ${RETIRED_PORTS.map((port) => `${SERVICE_HOST}:${port}`).join(" and ")} closed, signed-out redirect, saved sign-in as ${result.login} in fresh Edge profiles, ` +
      `${result.sessions} sessions authored by the owner, pre-deploy session ${result.preDeploy.slice(0, 8)} resumed, tool-free chat, real reply, ` +
      `repository session ${result.repositorySession.slice(0, 8)} with ${result.commits} local commit(s) and ${result.verified} tests passing in its verification container, no container left, no token-shaped text, ` +
      `restart (instance ${result.before.slice(0, 8)} -> ${result.after.slice(0, 8)}) with the same cookie and history, follow-up recalled the code word, resumed repository work, ` +
      `c1-pg stop under the running service and catch-up (${result.messages} messages in ${new URL(result.sessionUrl).pathname}), forged sign-outs refused, ` +
      (result.signedOut ? "sign-out works and the saved sign-in is deleted" : "real sign-out not run"),
  );
} catch (error) {
  console.error(failureLine(error, secrets));
  process.exitCode = interrupted ? 130 : 1;
} finally {
  secrets.length = 0;
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
