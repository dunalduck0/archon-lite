// `npm run test:remote` (Flows 4–5, C-07): checks the deployed service from this machine with
// headless Edge in a disposable profile and the real SDK on the host. Reads the access key over
// SSH into memory only and never prints it; prints one sanitized line on failure (exit 1).
// The only script that reaches outside scripts/: it reuses the e2e disposable Edge launcher.
import { launchEdge } from "../test/e2e/edge.ts";
import type { Edge } from "../test/e2e/edge.ts";
import { remote, sanitizeLines } from "./release.ts";
import { createReleaseOps, readImportedSessions } from "./release-ops.ts";
import { codeWord, failureLine, KEY_FORMAT, KEY_PATH, runRemoteCheck } from "./remote-check.ts";
import type { PageState, RemoteBrowser, RemoteCheckOps, ShownMessage } from "./remote-check.ts";
import { Failure, QUICK_TIMEOUT_MS, remoteNode, serviceHealthy, ssh, SSH_HOST } from "./ubuntu.ts";

type Page = Awaited<ReturnType<Edge["context"]["newPage"]>>;

const NAVIGATION_TIMEOUT_MS = 30 * 1000;
/** Enough of the unit's journal to hold the outage's failed saves (Flow 5). */
const JOURNAL_LINES = 300;
const SESSION_URL = /\/sessions\/[0-9a-f-]{36}$/;
/** Playwright and Node debug switches could log the key as it is typed (A-05). */
const DEBUG_SWITCHES = ["DEBUG", "DEBUG_FILE", "PWDEBUG", "PW_TEST_DEBUG", "NODE_DEBUG"];

async function readKey(): Promise<string> {
  const result = await ssh(`cat "$HOME/${KEY_PATH}"`, { timeoutMs: QUICK_TIMEOUT_MS });
  if (result.code === 255) throw new Failure(`could not reach ${SSH_HOST} over SSH to read the access key`);
  const key = result.stdout.trim();
  if (result.code !== 0 || !KEY_FORMAT.test(key)) throw new Failure(`could not read the access key in ~/${KEY_PATH} on ${SSH_HOST}`);
  return key;
}

async function pageState(page: Page, status: number | null): Promise<PageState> {
  return {
    url: page.url(),
    status,
    keyForm: (await page.locator("#key").count()) > 0,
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

async function openBrowser(): Promise<RemoteBrowser> {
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
        async submitKey(key) {
          await page.locator("#key").fill(key);
          const [response] = await Promise.all([page.waitForNavigation(), page.locator("#key").press("Enter")]);
          return pageState(page, response?.status() ?? null);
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
      },
      close: () => edge.close(),
    };
  } catch (error) {
    await edge.close();
    throw error;
  }
}

function realOps(): RemoteCheckOps {
  const print = (line: string) => console.log(line);
  const release = createReleaseOps("remote", print);
  return {
    healthy: () => serviceHealthy(5000),
    readKey,
    imported: async () => readImportedSessions(await remoteNode()),
    openBrowser,
    async instance() {
      const unit = await release.unitState();
      return { active: unit.active, invocation: unit.invocation };
    },
    restart: () => remote(["restart"], release),
    dbStop: () => remote(["db", "stop"], release),
    dbUp: () => remote(["db", "up"], release),
    journal: async () => sanitizeLines(await release.journal(JOURNAL_LINES), JOURNAL_LINES),
    codeWord,
    print,
  };
}

let key = "";
const ops = realOps();
const readAndKeep = ops.readKey;
ops.readKey = async () => (key = await readAndKeep());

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
  if (switches.length > 0) throw new Failure(`unset ${switches.join(", ")}: debug logging could record the access key`);
  const result = await runRemoteCheck(ops, { cancelled });
  console.log(
    `test:remote PASS — key form, sign-in, real reply, restart (instance ${result.before.slice(0, 8)} -> ${result.after.slice(0, 8)}), ` +
      `same history without the key, follow-up recalled the code word, ${result.imported} imported v0.2 sessions listed, ` +
      `c1-pg stop under the running service and catch-up (${result.messages} messages in ${new URL(result.sessionUrl).pathname})`,
  );
} catch (error) {
  console.error(failureLine(error, [key]));
  process.exitCode = interrupted ? 130 : 1;
} finally {
  key = "";
  process.off("SIGINT", onSignal);
  process.off("SIGTERM", onSignal);
}
