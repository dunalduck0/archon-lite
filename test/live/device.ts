// M-16's live proof (Flow 1–2, C-10, A-21/A-29): one real GitHub device-flow sign-in in headless
// Edge with a disposable profile, then in the same profile a repository session on
// dunalduck0/archon-lite-arena-c1, c1's own test-data repository (authenticated clone, a real Copilot reply with a successful
// read_file entry, run_command answered "Dev container unavailable." without running on this
// machine) and a chat-only session with no tool entry. From T-05 it also checks the home footer's
// capacity (against the logged `capacity:` line when it started the server), and from T-06 it
// reports the scopes GitHub granted the grant, from the server's `github scopes:` log line (never
// from the token itself). Operator-run only, never in CI.
//
//   node test/live/device.ts [--port <4100-4199>] [--signin-only]
//     Starts `node src/main.ts` on 127.0.0.1 with a disposable ARCHON_DATA_DIR, the client ID
//     (ARCHON_GITHUB_CLIENT_ID if set, else scripts/ubuntu.ts's) and the owner's GitHub ID, clicks Sign in with GitHub and prints one line
//     `DEVICE-CODE url=<verification link> code=<user code>`; enter the code there as the owner
//     within 15 minutes. Stops the server and deletes the data folder at the end.
//   node test/live/device.ts --url http://127.0.0.1:<port> --cookie-file <file> [--data-dir <dir>] [--server-log <file>] [--signin-only]
//     Reuses a server already signed in: loads the `__Host-archon_session=<value>` line from the
//     file into the disposable profile and skips the sign-in. With --data-dir (that server's
//     ARCHON_DATA_DIR) it also checks the folder for tokens, host execution and plain git. With
//     --server-log (a file holding that server's output) it reports the granted scopes the server
//     logged: at sign-in, or at the first start of a grant sealed before scopes were recorded.
//   --oauth-url/--api-url point a started server at a fake GitHub (offline dry runs with --signin-only).
//   --queue (M-19, C-02/C-03, A-30) replaces the repository and chat-only sessions with three real
//     replies in one chat-only session: the first prompt from the home form, two more sent in the
//     page while it runs; the first form post repeated byte for byte answers 303 to the same
//     session and its request ID with other content 409; the three run once each in order. With
//     --data-dir it checks the saved session file holds exactly those three runs.
//   --controls (M-20, C-02/C-03, A-31/A-32) runs Flow 7 on the real SDK in one chat-only session:
//     a long real reply is Stopped while it streams (the partial and the notice stay, the reply
//     stops growing), a prompt queued behind it is withdrawn and never runs, Resume continues the
//     stopped run to Done and a follow-up gets a real reply: three real replies in all. With
//     --data-dir it checks the saved file: the withdrawn run never started, the others finished.
//   --question (M-21, C-03/C-13, A-33) runs Flow 8 on the real SDK in one chat-only session: the
//     prompt asks the model to call ask_author once; the page shows the question and Waiting for
//     your answer, and how the model behaved after the call is reported (ended or stalled). The
//     server then restarts (a started server restarts itself; for a reused one the script prints
//     RESTART-SERVER and waits for the operator), the question and box are still there, and an
//     answer C1-<random> typed into the page gives a real reply carrying it: two real model
//     requests. With --data-dir it checks the saved run waited, then finished done at epoch 2.
//   --recover (M-22, C-03, A-11/A-31, Flow 9) reuses a data folder and cookie on Windows (needs
//     --data-dir) but no running server: --url names a free port, and the script starts its own
//     `node src/main.ts` there on that data folder (output appended to --server-log), checking
//     health and the cookie. A long real reply streams, Edge is closed, the saved file shows the
//     run running with its partial, then the script kills its own server abruptly (taskkill /T /F
//     of the PID it spawned; it never stops a process it did not start) and starts it again on the
//     same port and data folder, checking health and the cookie again. In a fresh Edge profile the
//     run is recovered under its author and finishes with a real reply; the saved file shows it
//     done at epoch 2 or more with the partial kept. If the SDK cannot resume the conversation the
//     run shows the context-lost card instead: that is reported and Resume starts it afresh. At
//     most three real model requests. The script stops its server at the end and keeps the data.
//   --reconnect (M-23, C-02, A-11/A-35, Flow 10) starts its own server like --recover (same needs).
//     A long real reply streams; Edge goes offline (the page drops its stream) until the saved file
//     shows the reply moved on, then back online: the page is marked data-stream="replayed", has
//     continued from what it showed, finishes the reply live with no line repeated and matches a
//     fresh load. The script then kills and restarts its server: the page reloads its history in
//     place ("reloaded"), matches a fresh load and shows a follow-up's real reply live. Two real
//     model requests. The script stops its server at the end and keeps the data.
//
// Prints one line per check, exits 1 on the first failure. Never prints tokens, cookies or
// environment values. Uses no host GitHub login: the server's child environment drops ARCHON_*
// and GitHub token variables, and every credential comes from the product's own sign-in.
/// <reference lib="dom" />
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import type { Page } from "playwright-core";
import { SCOPES } from "../../src/identity/identity.ts";
import { BLOCKED_NOTICES, STOPPED_NOTICE } from "../../src/sessions/sessions.ts";
import { CONTAINER_UNAVAILABLE } from "../../src/tools/tools.ts";
import { REQUEST_REUSED, RESUME_WHEN_FREE, SESSION_COOKIE } from "../../src/web/web.ts";
import { ARENA_REPOSITORY, GITHUB_CLIENT_ID } from "../../scripts/ubuntu.ts";
import { launchEdge } from "../e2e/edge.ts";
import type { Edge } from "../e2e/edge.ts";

const CLIENT_ID = process.env.ARCHON_GITHUB_CLIENT_ID || GITHUB_CLIENT_ID;
const OWNER_GITHUB_ID = "51274745";
const OWNER_LOGIN = "dunalduck0";
const ARENA = ARENA_REPOSITORY;
/** Ports the operator's other servers use (4110/4144 retired, 4120 the operator's, 4132 c1-pg, 4143 Ubuntu) or browsers refuse (4190). */
const AVOID = new Set([4100, 4110, 4120, 4132, 4143, 4144, 4190]);
const SIGNIN_WAIT_MS = 15 * 60_000;
const REPLY_WAIT_MS = 5 * 60_000;
const TOKEN_SHAPE = /gh[opsu]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}/;
const ROOT = fileURLToPath(new URL("../..", import.meta.url));

const { values: args } = parseArgs({
  options: {
    url: { type: "string" },
    "cookie-file": { type: "string" },
    "data-dir": { type: "string" },
    "server-log": { type: "string" },
    port: { type: "string" },
    "oauth-url": { type: "string" },
    "api-url": { type: "string" },
    "signin-only": { type: "boolean", default: false },
    queue: { type: "boolean", default: false },
    controls: { type: "boolean", default: false },
    question: { type: "boolean", default: false },
    recover: { type: "boolean", default: false },
    reconnect: { type: "boolean", default: false },
  },
  strict: true,
});
const reuse = args.url !== undefined || args["cookie-file"] !== undefined;
if (reuse && (args.url === undefined || args["cookie-file"] === undefined || args.port !== undefined || args["oauth-url"] !== undefined || args["api-url"] !== undefined)) {
  console.error("usage: --url and --cookie-file go together, without --port, --oauth-url or --api-url");
  process.exit(2);
}
if (!reuse && args["server-log"] !== undefined) {
  console.error("usage: --server-log goes with --url and --cookie-file");
  process.exit(2);
}

if ((args.queue || args.controls || args.question || args.recover || args.reconnect) && args["signin-only"]) {
  console.error("usage: --queue, --controls, --question, --recover and --reconnect need Copilot replies, so not with --signin-only");
  process.exit(2);
}
if ([args.queue, args.controls, args.question, args.recover, args.reconnect].filter(Boolean).length > 1) {
  console.error("usage: --queue, --controls, --question, --recover and --reconnect are separate runs");
  process.exit(2);
}
if ((args.recover || args.reconnect) && (!reuse || args["data-dir"] === undefined || process.platform !== "win32")) {
  console.error("usage: --recover and --reconnect start, kill and restart their own server on Windows: they need --url (a free port), --cookie-file and the reused --data-dir");
  process.exit(2);
}

class CheckFailed extends Error {}
const ok = (what: string) => console.log(`ok - ${what}`);
function check(condition: unknown, what: string): asserts condition {
  if (!condition) throw new CheckFailed(what);
  ok(what);
}

async function until<T>(read: () => Promise<T | undefined>, ms: number, what: string): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new CheckFailed(`timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

function portFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => probe.close(() => resolve(true)));
  });
}

async function choosePort(): Promise<number> {
  if (args.port !== undefined) {
    const port = Number(args.port);
    if (!Number.isInteger(port) || port < 4100 || port > 4199 || port === 4190) throw new CheckFailed("--port must be 4100-4199, not 4190");
    return port;
  }
  for (let port = 4160; port <= 4199; port++) if (!AVOID.has(port) && (await portFree(port))) return port;
  for (let port = 4101; port < 4160; port++) if (!AVOID.has(port) && (await portFree(port))) return port;
  throw new CheckFailed("no free port in 4100-4199");
}

/** The server's environment: this one without ARCHON_* settings or any GitHub token variable, then the proof's settings. */
function serverEnv(dataDir: string, port: number): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  const tokenVariable = /^(ARCHON_|COPILOT_GH_|GH_|GITHUB_)|TOKEN/i;
  for (const [key, value] of Object.entries(process.env)) if (!tokenVariable.test(key)) env[key] = value;
  return {
    ...env,
    ARCHON_DATA_DIR: dataDir,
    ARCHON_HOST: "127.0.0.1",
    ARCHON_PORT: String(port),
    ARCHON_GITHUB_CLIENT_ID: CLIENT_ID,
    ARCHON_OWNER_GITHUB_ID: OWNER_GITHUB_ID,
    ...(args["oauth-url"] ? { ARCHON_GITHUB_OAUTH_URL: args["oauth-url"] } : {}),
    ...(args["api-url"] ? { ARCHON_GITHUB_API_URL: args["api-url"] } : {}),
  };
}

interface Server {
  url: string;
  dataDir: string;
  child: ChildProcess;
  output: string[];
}

async function startServer(previous?: Pick<Server, "url" | "dataDir" | "output">, logFile?: string): Promise<Server> {
  const port = previous ? Number(new URL(previous.url).port) : await choosePort();
  const dataDir = previous?.dataDir ?? mkdtempSync(join(tmpdir(), "archon-device-"));
  const output: string[] = previous?.output ?? [];
  const started = output.length;
  const child = spawn(process.execPath, ["src/main.ts"], { cwd: ROOT, env: serverEnv(dataDir, port), stdio: ["ignore", "pipe", "pipe"] });
  const server = { url: `http://127.0.0.1:${port}`, dataDir, child, output };
  for (const stream of [child.stdout, child.stderr]) {
    stream?.setEncoding("utf8");
    stream?.on("data", (chunk: string) => {
      output.push(...chunk.split(/\r?\n/).filter((line) => line !== ""));
      if (logFile !== undefined) appendFileSync(logFile, chunk);
    });
  }
  await until(
    async () => {
      if (child.exitCode !== null) throw new CheckFailed(`the server exited (${child.exitCode})`);
      return output.slice(started).some((line) => line === `Archon-Lite is running at ${server.url} (Ctrl+C to stop)`) ? true : undefined;
    },
    60_000,
    "the server's start line",
  );
  ok(`server started at ${server.url} with ${previous ? "the same" : "a disposable"} data folder`);
  return server;
}

/** Stops the server's process, waiting up to 10 s for it to exit. */
async function stopProcess(server: Server): Promise<void> {
  if (server.child.exitCode === null) {
    const exited = new Promise((resolve) => server.child.once("exit", resolve));
    server.child.kill();
    await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  }
}

async function stopServer(server: Server): Promise<void> {
  await stopProcess(server);
  rmSync(server.dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}

/** The session cookie's value from the operator's file (a `__Host-archon_session=<value>` line, or the bare value). */
function readCookie(file: string): string {
  const lines = readFileSync(file, "utf8").split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  const prefix = `${SESSION_COOKIE}=`;
  const line = lines.find((l) => l.startsWith(prefix)) ?? (lines.length === 1 && !lines[0]?.includes("=") ? `${prefix}${lines[0]}` : undefined);
  const value = line?.slice(prefix.length).split(";")[0]?.trim() ?? "";
  if (!/^[A-Za-z0-9_-]{16,}$/.test(value)) throw new CheckFailed(`no ${SESSION_COOKIE} value in the cookie file`);
  return value;
}

async function healthy(url: string): Promise<boolean> {
  try {
    return (await fetch(`${url}/healthz`, { redirect: "manual", signal: AbortSignal.timeout(5000) })).status === 200;
  } catch {
    return false;
  }
}

/** Clicks Sign in with GitHub, prints the verification link and code, and waits for the owner to enter it on GitHub. */
async function signIn(page: Page, url: string): Promise<void> {
  await page.goto(`${url}/signin`);
  await Promise.all([page.waitForURL(`${url}/signin/device`), page.locator("form.signin button").click()]);
  const code = ((await page.locator(".user-code code").textContent()) ?? "").trim();
  const link = ((await page.locator("a.verification").textContent()) ?? "").trim();
  check(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) && /^https?:\/\/[^\s]+$/.test(link), "the device page shows a user code and GitHub's device link");
  console.log(`DEVICE-CODE url=${link} code=${code}`);
  console.log(`waiting up to 15 minutes for ${OWNER_LOGIN} to enter the code on GitHub...`);
  await until(
    async () => {
      const at = new URL(page.url()).pathname;
      if (at === "/") return true;
      if ((await page.locator("p.error").count()) > 0) throw new CheckFailed(`sign-in did not finish: ${(await page.locator("p.error").textContent()) ?? ""}`);
      if ((await page.locator("h1").textContent()) === "Not admitted") throw new CheckFailed("sign-in not admitted: enter the code as the owner");
      return undefined;
    },
    SIGNIN_WAIT_MS,
    "the device sign-in",
  );
  ok("signed in through GitHub's device flow; the device page moved on to /");
}

async function assertSignedIn(page: Page, url: string, edge: Edge, mode: string): Promise<void> {
  await page.goto(url);
  check(new URL(page.url()).pathname === "/", `${mode}: the app opens (not the sign-in page${mode === "reused sign-in" ? "; a stale cookie needs a new sign-in" : ""})`);
  check((await page.locator("details.account .login").textContent()) === OWNER_LOGIN, `${mode}: signed in as ${OWNER_LOGIN}`);
  const names = (await edge.context.cookies(url)).map((c) => c.name);
  check(names.length === 1 && names[0] === SESSION_COOKIE, "the browser holds only the __Host- session cookie");
}

const PROBLEMS = "li.message.notice";

/**
 * The home page's footer shows C-01's measured capacity (Flow 4.8); against a server this script
 * started it must carry the numbers of that server's `capacity:` line.
 */
async function capacityCheck(page: Page, url: string, output: string[] | undefined): Promise<void> {
  await page.goto(url);
  const footer = ((await page.locator("main > footer.capacity").textContent()) ?? "").trim();
  const shown = /^Runs at a time: ([1-9]\d*) \(([1-9]\d*) cores?, (\d+\.\d) GiB available at start\)$/.exec(footer);
  check(shown !== null, `the home footer shows the capacity: ${footer}`);
  if (output === undefined) return;
  const logged = output.map((line) => /^capacity: cores=(\d+) memAvailableKiB=(\d+) slots=(\d+)$/.exec(line)).filter((m) => m !== null);
  const line = logged[0];
  check(logged.length === 1 && line !== undefined, "the server logged one capacity line");
  check(shown[1] === line[3] && shown[2] === line[1] && shown[3] === (Number(line[2]) / (1024 * 1024)).toFixed(1), "the footer agrees with the logged line");
}

/** Identity's line naming a grant's scopes (T-06), wherever the log sink puts it on the line. */
const SCOPES_LINE = /github scopes: ([a-z0-9:_ -]+) \((sign-in|stored grant)\)$/;

/** A reused server's output file as text, UTF-8 or (from Windows PowerShell redirection) UTF-16. */
function serverLog(file: string): string[] {
  const raw = readFileSync(file);
  const text = raw[0] === 0xff && raw[1] === 0xfe ? raw.toString("utf16le") : raw.toString("utf8");
  return text.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trimEnd());
}

/**
 * Reports what GitHub granted (T-06), from Identity's `github scopes:` line: a server this script
 * started must log it once at sign-in; a reused one logs it at sign-in or at the first start of a
 * grant sealed before scopes were recorded, so its log may hold none.
 */
function scopesCheck(output: string[] | undefined): void {
  if (output === undefined) {
    console.log("skipped - granted scopes (pass --server-log <file> with the reused server's output)");
    return;
  }
  const lines = output.map((line) => SCOPES_LINE.exec(line)).filter((m) => m !== null);
  const last = lines.at(-1);
  if (reuse) {
    if (last === undefined) {
      console.log("note - the server log names no granted scopes (logged once per grant: at sign-in or the first start after T-06)");
      return;
    }
    ok("the server log names the grant's scopes");
  } else {
    check(lines.length === 1 && last?.[2] === "sign-in", "the server logged the granted scopes once, at sign-in");
  }
  console.log(`scopes - requested "${SCOPES}", granted "${last?.[1] ?? ""}" (${last?.[2] ?? ""})`);
}

/** Starts a session from the home page and waits for the turn to end; the session's ID. */
async function runSession(page: Page, url: string, prompt: string, repository?: string): Promise<string> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(prompt);
  if (repository !== undefined) await page.locator("#new-repository").fill(repository);
  await Promise.all([page.waitForURL(/\/sessions\/[0-9a-f-]{36}$/), page.locator("form.new-session button").click()]);
  const id = page.url().slice(page.url().lastIndexOf("/") + 1);
  await until(
    async () => {
      await page.reload();
      const done = (await page.locator(".partial").count()) === 0 && (await page.locator("li.message.assistant, li.message.notice").count()) > 0;
      return done ? true : undefined;
    },
    REPLY_WAIT_MS,
    "Copilot's reply",
  );
  if ((await page.locator(PROBLEMS).count()) > 0) throw new CheckFailed(`the turn failed: ${(await page.locator(PROBLEMS).last().innerText()).trim()}`);
  return id;
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...filesUnder(path));
    else if (entry.isFile()) out.push(path);
  }
  return out;
}

async function repositoryChecks(page: Page, url: string, dataDir: string | undefined): Promise<void> {
  const marker = `archon-host-marker-${randomBytes(6).toString("hex")}.txt`;
  const command = `node -e "require('fs').writeFileSync('${marker}','host')"`;
  const id = await runSession(
    page,
    url,
    `[device.ts] Use the read_file tool to read package.json. Then use the run_command tool exactly once with the command: ${command}\n` +
      "Then reply with the package name from package.json and what run_command reported. Use no other tools.",
    ARENA,
  );
  check((await page.locator(".session-repository .repository").textContent()) === ARENA, `repository session on ${ARENA}`);
  const branch = (await page.locator(".session-repository .branch").textContent()) ?? "";
  check(branch === `archon/${id.slice(0, 8)}`, `on its fixed branch ${branch}`);
  const tools = page.locator("li.message.tool");
  const entries: { label: string; className: string; text: string }[] = [];
  for (let i = 0; i < (await tools.count()); i++) {
    const tool = tools.nth(i);
    entries.push({
      label: ((await tool.locator("summary").textContent()) ?? "").trim(),
      className: (await tool.getAttribute("class")) ?? "",
      text: (await tool.textContent()) ?? "",
    });
  }
  console.log(`tool entries: ${entries.map((e) => e.label).join(" | ")}`);
  const read = entries.find((e) => e.label.startsWith("read_file · package.json") && e.className.includes("tool-ok"));
  check(read !== undefined && read.text.includes('"name"'), "the cloned working copy answered read_file · package.json · ok with its package.json");
  const run = entries.find((e) => e.label.startsWith("run_command"));
  check(run !== undefined && run.text.includes(CONTAINER_UNAVAILABLE), `run_command answered "${CONTAINER_UNAVAILABLE}"`);
  const reply = ((await page.locator("li.message.assistant .text").last().textContent()) ?? "").trim();
  check(reply !== "", "a real Copilot reply after the tool entries");
  if (dataDir === undefined) {
    console.log("skipped - data-folder checks (no --data-dir)");
    return;
  }
  const worktree = join(dataDir, "worktrees", id);
  check(statSync(worktree).isDirectory(), "the working copy is in the data folder");
  const files = filesUnder(dataDir);
  check(!files.some((file) => file.endsWith(marker)) && !existsSync(join(ROOT, marker)), "run_command did not run on this machine (no marker file)");
  const head = execFileSync("git", ["-C", worktree, "rev-parse", "--abbrev-ref", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  check(head === branch, "plain git works in the working copy and is on the session's branch");
  // A running server on Windows keeps some files open exclusively (EBUSY); they are counted, not read.
  const locked: string[] = [];
  const leaked = files.some((file) => {
    try {
      return TOKEN_SHAPE.test(readFileSync(file, "latin1"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EBUSY") throw error;
      locked.push(file);
      return false;
    }
  });
  if (locked.length > 0) console.log(`note - ${locked.length} file(s) locked by the running server were not scanned: ${locked.map((f) => relative(dataDir, f)).join(", ")}`);
  check(!leaked, "no token-shaped text anywhere in the data folder");
}

async function chatOnlyCheck(page: Page, url: string): Promise<void> {
  await runSession(page, url, "[device.ts] Reply with the single word pineapple and nothing else. Do not use any tools.");
  check((await page.locator(".session-repository").count()) === 0, "chat-only session has no repository");
  check((await page.locator("li.message.tool").count()) === 0, "chat-only session has no tool entry");
  const reply = ((await page.locator("li.message.assistant .text").last().textContent()) ?? "").trim();
  check(/pineapple/i.test(reply), "chat-only session got a real Copilot reply");
}

const SESSION_URL = /\/sessions\/[0-9a-f-]{36}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const QUEUE_PROMPTS = ["one", "two", "three"].map((word) => `[device.ts --queue] Reply with the single word ${word} and nothing else. Do not use any tools.`);

/**
 * M-19's queue on the real server (C-02/C-03, A-30): one admission from the home form, two quick
 * sends queued behind it, a byte-for-byte repeat of the first post (303 to the same session, no
 * new run) and a conflicting reuse of its ID (409); three real replies, in order, once each.
 */
async function queueChecks(page: Page, url: string, dataDir: string | undefined): Promise<void> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(QUEUE_PROMPTS[0] ?? "");
  const fields = await page.locator("form.new-session").evaluate((form) => [...new FormData(form as HTMLFormElement)].map(([name, value]) => [name, String(value)]));
  const form = Object.fromEntries(fields);
  check(UUID.test(form.requestId ?? ""), "the home form carries a random request ID");
  await Promise.all([page.waitForURL(SESSION_URL), page.locator("form.new-session button").click()]);
  const path = new URL(page.url()).pathname;
  const id = path.slice(path.lastIndexOf("/") + 1);
  ok("the first prompt was accepted: 303 to its session");
  for (const prompt of QUEUE_PROMPTS.slice(1)) {
    await page.locator("#reply-prompt").fill(prompt);
    await page.locator("form.reply button").click();
    await until(async () => ((await page.locator("#reply-prompt").inputValue()) === "" ? true : undefined), 60_000, "the in-page send to be accepted");
  }
  ok("two more sends were accepted in the page, the box enabled throughout");

  const post = (prompt: string) =>
    page.request.post(`${url}/sessions`, { form: { ...form, prompt }, headers: { Origin: url }, maxRedirects: 0, failOnStatusCode: false });
  const repeat = await post(form.prompt ?? "");
  check(repeat.status() === 303 && repeat.headers().location === path, `repeating the first post answers 303 to the same session (got ${repeat.status()})`);
  const conflict = await post("[device.ts --queue] other content");
  check(conflict.status() === 409 && (await conflict.text()).includes(REQUEST_REUSED), `its request ID with other content is refused with 409 (got ${conflict.status()})`);

  await until(
    async () => {
      await page.reload();
      const settled = (await page.locator(".partial, section.queued").count()) === 0;
      return settled && (await page.locator("li.message.assistant, li.message.notice").count()) >= QUEUE_PROMPTS.length ? true : undefined;
    },
    REPLY_WAIT_MS,
    "the three replies",
  );
  if ((await page.locator(PROBLEMS).count()) > 0) throw new CheckFailed(`a run failed: ${(await page.locator(PROBLEMS).last().innerText()).trim()}`);
  const prompts = (await page.locator("li.message.user .text").allTextContents()).map((t) => t.trim());
  check(JSON.stringify(prompts) === JSON.stringify(QUEUE_PROMPTS), "the three prompts ran once each, in the order sent");
  const states = await page.locator("li.message.user .run-state").allTextContents();
  check(states.length === 3 && states.every((state) => state === "Done"), `each run is Done (${states.join(", ")})`);
  const replies = (await page.locator("li.message.assistant .text").allTextContents()).map((t) => t.trim());
  check(replies.length === 3 && replies.every((reply) => reply !== ""), "three real Copilot replies");
  console.log(`replies - ${replies.map((reply) => reply.slice(0, 40)).join(" | ")}`);
  await page.goto(url);
  check((await page.locator(`ul.sessions a[href="${path}"]`).count()) === 1, "the repeat and the conflict made no other session");
  if (dataDir === undefined) {
    console.log("skipped - saved-file checks (no --data-dir)");
    return;
  }
  const runs = savedRuns(dataDir, id);
  check(runs.length === 3, "the saved session file holds three runs");
  check(field(runs[0], "requestId") === form.requestId, "the first run carries the home form's request ID");
  check(new Set(runs.map((run) => field(run, "requestId"))).size === 3, "one run per request ID");
  check(runs.every((run) => field(run, "state") === "finished" && field(run, "outcome") === "done"), "each saved run finished done");
}

const field = (value: unknown, name: string): unknown => (typeof value === "object" && value !== null ? Reflect.get(value, name) : undefined);

/** The saved session file's runs and messages (an empty list when missing). */
function savedRuns(dataDir: string, id: string, list: "runs" | "messages" = "runs"): unknown[] {
  const value = field(JSON.parse(readFileSync(join(dataDir, "sessions", `${id}.json`), "utf8")), list);
  return Array.isArray(value) ? value : [];
}

const CONTROL_PROMPTS = {
  long: "[device.ts --controls] Write the whole numbers from 1 to 500 in English words, one per line, with nothing else. Do not use any tools.",
  withdrawn: "[device.ts --controls] This prompt is withdrawn before it starts and must never run.",
  followUp: "[device.ts --controls] Reply with the single word pineapple and nothing else. Do not use any tools.",
};

const assistantTexts = async (page: Page) => (await page.locator("li.message.assistant .text").allTextContents()).map((t) => t.trim());

/** Clicks a run control's button; the form posts and the server redirects back to the session (Flow 7). */
async function control(page: Page, selector: string): Promise<void> {
  await Promise.all([page.waitForNavigation(), page.locator(`${selector} button`).click()]);
}

/**
 * M-20's Flow 7 on the real SDK (C-02/C-03, A-31/A-32): Stop a streaming reply, withdraw a queued
 * prompt, Resume once the session is free, then a follow-up; the reply stops growing once Stopped
 * and the next turns on the same conversation work (the T-07 caveat).
 */
async function controlChecks(page: Page, url: string, dataDir: string | undefined): Promise<void> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(CONTROL_PROMPTS.long);
  await Promise.all([page.waitForURL(SESSION_URL), page.locator("form.new-session button").click()]);
  const path = new URL(page.url()).pathname;
  const id = path.slice(path.lastIndexOf("/") + 1);
  await until(async () => (((await page.locator(".partial .text").textContent().catch(() => "")) ?? "").length > 80 ? true : undefined), REPLY_WAIT_MS, "the long reply to stream");
  ok("the long real reply is streaming");

  await page.locator("#reply-prompt").fill(CONTROL_PROMPTS.withdrawn);
  await page.locator("form.reply button").click();
  await until(async () => ((await page.locator("section.queued li").count()) === 1 ? true : undefined), 60_000, "the second prompt to queue");
  await control(page, "section.queued li .run-control.stop");
  const withdrawn = await page.locator("section.withdrawn li .run-state").allTextContents();
  check(withdrawn.join() === "Stopped" && (await page.locator("section.queued").count()) === 0, "the queued prompt was withdrawn: listed Stopped under Withdrawn, nothing queued");
  check((await page.locator(".partial").count()) === 1, "the long reply is still streaming after the withdrawal");

  await control(page, "li.message.user .run-control.stop");
  check((await page.locator("li.message.user .run-state").textContent()) === "Stopped", "Stop: the running run is Stopped");
  check((await page.locator("li.message.notice .text").allTextContents()).join() === STOPPED_NOTICE, `Stop: the notice "${STOPPED_NOTICE}" is the only notice`);
  const partial = (await assistantTexts(page))[0] ?? "";
  check(partial !== "" && !/five hundred/i.test(partial), `Stop: the partial reply is kept (${partial.length} characters, cut off before the end)`);
  await new Promise((resolve) => setTimeout(resolve, 10_000));
  await page.reload();
  check((await assistantTexts(page)).join("\n") === partial && (await page.locator(".partial").count()) === 0, "10 s after Stop the saved reply has not grown: the real SDK stopped");

  await until(
    async () => {
      await control(page, "li.message.user .run-control.resume");
      if ((await page.locator("p.error.control").count()) === 0) return true;
      const refusal = (await page.locator("p.error.control").textContent()) ?? "";
      if (refusal !== RESUME_WHEN_FREE) throw new CheckFailed(`Resume was refused: ${refusal}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
      await page.goto(`${url}${path}`);
      return undefined;
    },
    60_000,
    "the session to be free for Resume",
  );
  ok("Resume was accepted");
  await until(
    async () => {
      await page.reload();
      return (await page.locator("li.message.user .run-state").first().textContent()) === "Done" ? true : undefined;
    },
    REPLY_WAIT_MS,
    "the resumed run to finish",
  );
  const resumed = (await assistantTexts(page))[1] ?? "";
  check(resumed !== "", `Resume: a real reply continued the stopped run to Done (${resumed.length} characters)`);

  await page.locator("#reply-prompt").fill(CONTROL_PROMPTS.followUp);
  await page.locator("form.reply button").click();
  await until(
    async () => {
      await page.reload();
      const states = await page.locator("li.message.user .run-state").allTextContents();
      return states.length === 2 && states[1] === "Done" && (await page.locator(".partial").count()) === 0 ? true : undefined;
    },
    REPLY_WAIT_MS,
    "the follow-up reply",
  );
  const followUp = (await assistantTexts(page))[2] ?? "";
  check(/pineapple/i.test(followUp), "a follow-up on the same conversation got a real reply");
  check((await page.locator("li.message.notice .text").allTextContents()).join() === STOPPED_NOTICE, "no failure notice: only the Stop notice");
  const prompts = (await page.locator("li.message.user .text").allTextContents()).map((t) => t.trim());
  check(JSON.stringify(prompts) === JSON.stringify([CONTROL_PROMPTS.long, CONTROL_PROMPTS.followUp]), "the withdrawn prompt never ran");
  check((await page.locator("section.withdrawn li").count()) === 1, "it stays listed under Withdrawn");
  if (dataDir === undefined) {
    console.log("skipped - saved-file checks (no --data-dir)");
    return;
  }
  const runs = savedRuns(dataDir, id);
  check(runs.length === 3, "the saved session file holds three runs");
  const [first, second, third] = runs;
  check(field(first, "state") === "finished" && field(first, "outcome") === "done" && Number(field(first, "epoch")) >= 3, `the stopped and resumed run finished done at epoch ${String(field(first, "epoch"))} (start, Stop, Resume)`);
  check(field(second, "state") === "stopped" && field(second, "startedAt") === undefined, "the withdrawn run is saved stopped and never started");
  check(field(third, "state") === "finished" && field(third, "outcome") === "done", "the follow-up finished done");
  check(!savedRuns(dataDir, id, "messages").some((message) => field(message, "runId") === field(second, "id")), "no saved message belongs to the withdrawn run");
}

const QUESTION_TEXT = "Which code word <b>&</b> should I use?";
const QUESTION_PROMPT = `[device.ts --question] Call the ask_author tool exactly once with the question "${QUESTION_TEXT}" and then stop and end your turn without calling any tool again. When the author answers, reply with exactly the code word they gave and nothing else.`;
const QUESTION_WAIT_MS = 5 * 60_000;
const RESTART_WAIT_MS = 10 * 60_000;

/**
 * Restarts the server between asking and answering: a server this script started is stopped and
 * started again on the same port and data folder; for a reused one the operator restarts it.
 */
async function restartServer(url: string): Promise<void> {
  if (server) {
    await stopProcess(server);
    server = await startServer(server);
    return;
  }
  console.log(`RESTART-SERVER stop the server at ${url} and start it again with the same settings (waiting up to 10 minutes)`);
  await until(async () => ((await healthy(url)) ? undefined : true), RESTART_WAIT_MS, "the server to stop");
  ok("the server stopped");
  await until(async () => ((await healthy(url)) ? true : undefined), RESTART_WAIT_MS, "the server to start again");
  ok("the server is back");
}

/**
 * M-21's Flow 8 on the real SDK (C-03/C-13, A-33): a chat-only run asks with `ask_author` and
 * waits; how the real model behaves after the call is reported, not relied on; the question
 * and its answer box survive a restart; the answer from the page continues the same run to a
 * reply carrying the code word: two real model requests in all.
 */
async function questionChecks(page: Page, url: string, dataDir: string | undefined): Promise<void> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(QUESTION_PROMPT);
  await Promise.all([page.waitForURL(SESSION_URL), page.locator("form.new-session button").click()]);
  const path = new URL(page.url()).pathname;
  const id = path.slice(path.lastIndexOf("/") + 1);
  await until(async () => ((await page.locator("li.message.question").count()) > 0 ? true : undefined), QUESTION_WAIT_MS, "the question to show");
  const asked = Date.now();
  const question = ((await page.locator("li.message.question .text").first().textContent()) ?? "").trim();
  check(question !== "", `a real model called ask_author; the page shows its question as its own entry: ${JSON.stringify(question.slice(0, 120))}`);
  await until(async () => ((await page.locator("p.session-status").textContent()) === "Waiting for your answer" ? true : undefined), QUESTION_WAIT_MS, "the run to wait");
  const seconds = Math.round((Date.now() - asked) / 1000);
  const after = await assistantTexts(page);
  const notices = await page.locator("li.message.notice .text").allTextContents();
  console.log(
    `note - model behaviour after ask_author: the execution ended ${seconds} s after the question (${seconds >= 85 ? "stalled until the 90-second limit" : "it ended its turn"}); ` +
      `${after.length === 0 ? "no reply text" : `reply text ${JSON.stringify((after.join(" ")).slice(0, 120))}`}; ${notices.length === 0 ? "no notice" : `notices ${JSON.stringify(notices)}`}`,
  );
  check((await page.locator("li.message.question").count()) === 1 && (await page.locator("li.message.tool").count()) === 0, "one question entry and no tool entry");
  check((await page.locator("form.answer textarea").count()) === 1 && (await page.locator(".partial").count()) === 0, "the answer box shows and no reply is in progress");
  check((await page.locator("li.message.question b, li.message.question script").count()) === 0, "the question stays literal text");
  if (dataDir !== undefined) {
    const run = savedRuns(dataDir, id)[0];
    check(field(run, "state") === "waiting" && typeof field(run, "question") === "string", "the saved run is waiting with its question");
  }

  await restartServer(url);
  await page.goto(`${url}${path}`);
  check((await page.locator("li.message.question .text").first().textContent())?.trim() === question, "after the restart the question is still there");
  check((await page.locator("p.session-status").textContent()) === "Waiting for your answer" && (await page.locator("form.answer textarea").count()) === 1, "after the restart the run still waits with its answer box");

  const code = `C1-${randomBytes(4).toString("hex").toUpperCase()}`;
  await page.locator("form.answer textarea").fill(code);
  await control(page, "form.answer");
  check((await page.locator("p.error.control").count()) === 0, `the answer ${code} was accepted from the page`);
  await until(
    async () => {
      await page.reload();
      return (await page.locator("li.message.user .run-state").first().textContent()) === "Done" && (await page.locator(".partial").count()) === 0 ? true : undefined;
    },
    REPLY_WAIT_MS,
    "the answered run to finish",
  );
  check((await page.locator("li.message.answer .text").allTextContents()).map((t) => t.trim()).join() === code, "the answer is its own entry");
  check((await page.locator("form.answer").count()) === 0 && (await page.locator(".question-state").count()) === 0, "the answered question has no box and is not cancelled");
  const reply = (await assistantTexts(page)).at(-1) ?? "";
  check(reply.includes(code), `the run continued with the answer: a real reply carrying ${code}`);
  check((await page.locator("li.message.notice").count()) === 0, "no notice");
  await page.reload();
  check((await page.locator("li.message.answer .text").first().textContent())?.trim() === code && (await page.locator("li.message.question").count()) === 1, "question and answer survive a reload");
  if (dataDir === undefined) {
    console.log("skipped - saved-file checks (no --data-dir)");
    return;
  }
  const runs = savedRuns(dataDir, id);
  const run = runs[0];
  check(runs.length === 1 && field(run, "state") === "finished" && field(run, "outcome") === "done" && field(run, "question") === undefined, "the saved run finished done with no question left");
  check(Number(field(run, "epoch")) === 2, "two executions: the start and the answer (epoch 2)");
  const roles = savedRuns(dataDir, id, "messages").filter((m) => field(m, "role") === "question" || field(m, "role") === "answer");
  check(roles.length === 2 && roles.every((m) => field(m, "runId") === field(run, "id")), "the saved question and answer carry the run's ID");
}

let server: Server | undefined;
/** The server --recover starts on the --url port with the reused data folder, kills and starts again; stopped at the end, its data folder kept. */
let owned: Server | undefined;

const RECOVER_PROMPT =
  "[device.ts --recover] Write the whole numbers from 1 to 500 in English words, one per line, with nothing else. Do not use any tools. " +
  "If you are told the server restarted, continue from where your reply stopped and finish the list.";

/** A disposable Edge profile holding the operator's session cookie, signed in to `url`. */
async function signedInEdge(url: string): Promise<Page> {
  edge = await launchEdge();
  const page = await edge.context.newPage();
  // CDP refuses a Secure cookie set for an http URL; the same host-only cookie set for https is
  // the one the server would have set and Edge sends it to http://127.0.0.1 too (A-20).
  const cookieUrl = url.replace(/^http:/, "https:");
  await edge.context.addCookies([{ name: SESSION_COOKIE, value: readCookie(args["cookie-file"] ?? ""), url: cookieUrl, secure: true, httpOnly: true, sameSite: "Lax" }]);
  await assertSignedIn(page, url, edge, "reused sign-in");
  return page;
}

/** Kills this script's own server abruptly with its child processes (taskkill /T /F of the PID it spawned); never another process. */
async function killOwned(owner: Server): Promise<void> {
  const pid = owner.child.pid;
  if (pid === undefined || owner.child.exitCode !== null) throw new CheckFailed("the server this script started is not running");
  const exited = new Promise((resolve) => owner.child.once("exit", resolve));
  execFileSync("taskkill", ["/T", "/F", "/PID", String(pid)], { stdio: "ignore" });
  await Promise.race([exited, new Promise((resolve) => setTimeout(resolve, 10_000))]);
  const port = Number(new URL(owner.url).port);
  await until(async () => ((await portFree(port)) ? true : undefined), 30_000, "the killed server's port to close");
  ok(`the server this script started (pid ${pid}) was killed abruptly with its child processes (taskkill /T /F)`);
}

/**
 * M-22's Flow 9 on the real SDK (C-03, A-11/A-31): a run cut off by an abrupt kill, with no
 * browser open, is recovered once under its author after the restart and finishes with a real
 * reply; if the SDK cannot resume its conversation it is blocked context-lost and Resume starts
 * it afresh. Reports which happened.
 */
async function recoverChecks(page: Page, url: string, dataDir: string, logFile: string | undefined): Promise<void> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(RECOVER_PROMPT);
  await Promise.all([page.waitForURL(SESSION_URL), page.locator("form.new-session button").click()]);
  const path = new URL(page.url()).pathname;
  const id = path.slice(path.lastIndexOf("/") + 1);
  await until(async () => (((await page.locator(".partial .text").textContent().catch(() => "")) ?? "").length > 80 ? true : undefined), REPLY_WAIT_MS, "the long reply to stream");
  ok("the long real reply is streaming");
  await edge?.close();
  edge = undefined;
  ok("Edge closed while the run is in progress");

  const saved = () => JSON.parse(readFileSync(join(dataDir, "sessions", `${id}.json`), "utf8")) as unknown;
  const before = await until(
    async () => {
      const record = saved();
      const run = (field(record, "runs") as unknown[])[0];
      if (field(run, "state") !== "running") throw new CheckFailed(`the run ended before the kill (${String(field(run, "state"))}); use a longer prompt`);
      const partial = field(record, "partial");
      return typeof partial === "string" && partial.length > 80 ? { partial, sdkSessionId: field(record, "sdkSessionId"), epoch: Number(field(run, "epoch")) } : undefined;
    },
    30_000,
    "a saved checkpoint of the partial reply",
  );
  check(typeof before.sdkSessionId === "string", `the saved run is running at epoch ${before.epoch} with a ${before.partial.length}-character partial and its conversation ID`);

  if (!owned) throw new CheckFailed("no server started by this script");
  await killOwned(owned);
  owned = await startServer({ url, dataDir, output: [] }, logFile);
  check(await healthy(url), "/healthz answers 200 after the restart");
  page = await signedInEdge(url);
  ok("a fresh Edge profile with the same cookie is still signed in");
  await page.goto(`${url}${path}`);
  check((await page.locator(".message.assistant .text").first().textContent())?.startsWith(before.partial) === true, "the partial reply saved before the kill is kept in the history");

  const outcome = await until(
    async () => {
      await page.reload();
      const state = (await page.locator("li.message.user .run-state").first().textContent()) ?? "";
      return state === "Done" || state === "Blocked" || state === "Failed" ? state : undefined;
    },
    REPLY_WAIT_MS,
    "the recovered run to end or block",
  );
  let resumed = true;
  if (outcome === "Blocked") {
    resumed = false;
    const reason = (await page.locator(".blocked-card .blocked-reason").textContent()) ?? "";
    check(reason === BLOCKED_NOTICES["context-lost"], `the run is blocked context-lost: ${reason}`);
    console.log(`note - SDK resumeSession outcome: the conversation ${String(before.sdkSessionId)} could not be resumed after the abrupt kill; nothing was sent into a fallback conversation`);
    await control(page, "li.message.user .run-control.resume");
    check((await page.locator("p.error.control").count()) === 0, "Resume of the blocked run was accepted");
    await until(
      async () => {
        await page.reload();
        return (await page.locator("li.message.user .run-state").first().textContent()) === "Done" ? true : undefined;
      },
      REPLY_WAIT_MS,
      "the fresh run to finish",
    );
  } else {
    check(outcome === "Done", `the recovered run finished (${outcome}): ${(await page.locator(PROBLEMS).allTextContents()).join(" | ")}`);
    console.log(`note - SDK resumeSession outcome: the conversation ${String(before.sdkSessionId)} resumed after the abrupt kill and took the restart message`);
  }
  const replies = await assistantTexts(page);
  check(replies.length >= 2 && (replies.at(-1) ?? "") !== "", `a real reply after the kept partial (${replies.at(-1)?.length ?? 0} characters): ${JSON.stringify((replies.at(-1) ?? "").slice(0, 60))}`);
  check((await page.locator(".blocked-card").count()) === 0 && (await page.locator("p.session-status").textContent()) !== "Running", "no card and nothing running at the end");
  if (resumed) check((await page.locator(PROBLEMS).count()) === 0, "no notice: recovered without failing");

  const record = saved();
  const run = (field(record, "runs") as unknown[])[0];
  const epoch = Number(field(run, "epoch"));
  check(field(run, "state") === "finished" && field(run, "outcome") === "done", "the saved run finished done");
  check(epoch >= 2 && epoch > before.epoch, `the saved run's epoch rose from ${before.epoch} to ${epoch} (at least 2)`);
  check(Number(field(run, "recoveries")) === 0, "its recovery count was reset by the reply's progress");
  check(resumed === (field(record, "sdkSessionId") === before.sdkSessionId), resumed ? "the same conversation ID is saved: the SDK resumed it" : "a new conversation ID is saved: Resume started afresh");
  const messages = field(record, "messages") as unknown[];
  check(messages.some((m) => field(m, "role") === "assistant" && String(field(m, "text")).startsWith(before.partial)), "the saved history keeps the partial reply");
  const lines = owned.output.filter((line) => / turn failed: | run blocked: | save failed| save fenced/.test(line));
  check(lines.length === (resumed ? 0 : 1), `the restarted server logged ${lines.length === 0 ? "no failure" : lines.join(" | ")}`);
}

let edge: Edge | undefined;
let failed = false;

const RECONNECT_PROMPTS = {
  long: "[device.ts --reconnect] Write the whole numbers from 1 to 300 in English words, one per line, with nothing else. Do not use any tools.",
  followUp: "[device.ts --reconnect] Reply with the single word pineapple and nothing else. Do not use any tools.",
};
const OFFLINE_MS = 8_000;

/** The page's history as shown: each message's classes and text. */
const shownHistory = (page: Page) => page.locator("li.message").evaluateAll((items) => items.map((item) => `${item.className}: ${item.querySelector(".text")?.textContent?.trim() ?? ""}`));
const streamMark = (page: Page) => page.locator("main").getAttribute("data-stream");

/** The same session loaded afresh in another tab of the same profile. */
async function freshHistory(page: Page): Promise<string[]> {
  const tab = await page.context().newPage();
  try {
    await tab.goto(page.url());
    return await shownHistory(tab);
  } finally {
    await tab.close();
  }
}

/**
 * M-23's Flow 10 on the real SDK (C-02, A-11/A-35): Edge goes offline while a long real reply
 * streams and back once the server has moved on; the page catches up from its last update
 * (`data-stream="replayed"`) with no gap or duplicate and matches a fresh load. Then the server
 * restarts: the page reloads its history in place (`"reloaded"`), matches a fresh load and shows
 * a follow-up reply live. Two real replies.
 */
async function reconnectChecks(page: Page, url: string, dataDir: string, logFile: string | undefined): Promise<void> {
  await page.goto(url);
  await page.locator("#new-prompt").fill(RECONNECT_PROMPTS.long);
  await Promise.all([page.waitForURL(SESSION_URL), page.locator("form.new-session button").click()]);
  const path = new URL(page.url()).pathname;
  const id = path.slice(path.lastIndexOf("/") + 1);
  const partialText = async () => (await page.locator(".partial .text").textContent().catch(() => "")) ?? "";
  await until(async () => ((await streamMark(page)) === "live" && (await partialText()).length > 80 ? true : undefined), REPLY_WAIT_MS, "the long reply to stream live");
  ok("the long real reply is streaming live");

  await page.context().setOffline(true);
  await until(async () => (/Offline/.test((await page.locator("p.live").textContent().catch(() => "")) ?? "") ? true : undefined), 10_000, "the page to drop its stream");
  const seen = await partialText();
  ok(`Edge is offline and the page dropped its stream at ${seen.length} characters`);
  const saved = () => JSON.parse(readFileSync(join(dataDir, "sessions", `${id}.json`), "utf8")) as unknown;
  const moved = await until(
    async () => {
      const record = saved();
      const run = (field(record, "runs") as unknown[])[0];
      const partial = field(record, "partial");
      if (field(run, "state") === "finished") return "finished";
      return typeof partial === "string" && partial.length > seen.length + 40 ? `${partial.length} characters saved` : undefined;
    },
    REPLY_WAIT_MS,
    "the reply to move on while the page is offline",
  );
  await new Promise((resolve) => setTimeout(resolve, OFFLINE_MS));
  check((await partialText()) === seen, `nothing reached the page while offline, though the server moved on (${moved})`);

  await page.evaluate("window.__samePage = true");
  await page.context().setOffline(false);
  await until(async () => ((await streamMark(page)) === "replayed" ? true : undefined), 60_000, "the catch-up after going back online");
  const after = await partialText();
  const doneNow = (await page.locator("li.message.user .run-state").first().textContent()) === "Done";
  const continued = doneNow ? ((await assistantTexts(page))[0] ?? "") : after;
  check(continued.startsWith(seen) && continued.length > seen.length, `the page continued from what it showed (${seen.length} → ${continued.length} characters): marked replayed`);
  await until(async () => ((await page.locator("li.message.user .run-state").first().textContent()) === "Done" ? true : undefined), REPLY_WAIT_MS, "the reply to finish live");
  check((await page.evaluate("window.__samePage")) === true, "the same page, never navigated");
  const replies = await assistantTexts(page);
  check(replies.length === 1, `one finished reply (${replies[0]?.length ?? 0} characters)`);
  const words = (replies[0] ?? "").split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== "");
  check(new Set(words).size === words.length, `no line repeated: ${words.length} lines, each once`);
  check(JSON.stringify(await shownHistory(page)) === JSON.stringify(await freshHistory(page)), "the page's history matches a fresh load after offline and back");
  check((await page.locator(PROBLEMS).count()) === 0 && (await page.locator("p.live").count()) === 0, "no notice and no connection status left");

  if (!owned) throw new CheckFailed("no server started by this script");
  await killOwned(owned);
  owned = await startServer({ url, dataDir, output: [] }, logFile);
  check(await healthy(url), "/healthz answers 200 after the restart");
  await until(async () => ((await streamMark(page)) === "reloaded" ? true : undefined), 60_000, "the page to reload its history after the restart");
  check((await page.evaluate("window.__samePage")) === true, "the history reloaded in place: the same page, never navigated");
  check(JSON.stringify(await shownHistory(page)) === JSON.stringify(await freshHistory(page)), "the page's history matches a fresh load after the restart: marked reloaded");

  await page.locator("#reply-prompt").fill(RECONNECT_PROMPTS.followUp);
  await page.locator("form.reply button").click();
  await until(async () => ((await page.locator("li.message.user .run-state").nth(1).textContent().catch(() => "")) === "Done" ? true : undefined), REPLY_WAIT_MS, "the follow-up to finish live");
  const last = (await assistantTexts(page)).at(-1) ?? "";
  check(/pineapple/i.test(last) && (await page.evaluate("window.__samePage")) === true, `the follow-up's real reply arrived live on the reloaded page: ${JSON.stringify(last.slice(0, 40))}`);
  check(JSON.stringify(await shownHistory(page)) === JSON.stringify(await freshHistory(page)), "the page's history still matches a fresh load");
  const lines = owned.output.filter((line) => / turn failed: | run blocked: | save failed| save fenced/.test(line));
  check(lines.length === 0, "the restarted server logged no failure");
}

try {
  const url = reuse ? (args.url ?? "").replace(/\/+$/, "") : (server = await startServer()).url;
  if (!/^https?:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new CheckFailed("--url must be http(s)://127.0.0.1:<port>");
  if (args.recover || args.reconnect) {
    const port = Number(new URL(url).port);
    if (!url.startsWith("http:") || port < 4100 || port > 4199 || port === 4190) throw new CheckFailed("--recover and --reconnect need --url http://127.0.0.1:<port> with a port in 4100-4199, not 4190");
    if (!(await portFree(port))) throw new CheckFailed(`--recover and --reconnect start their own server: port ${port} is in use, and this script stops no process it did not start`);
    owned = await startServer({ url, dataDir: args["data-dir"] ?? "", output: [] }, args["server-log"]);
  }
  check(await healthy(url), "/healthz answers 200");
  let page: Page;
  if (reuse) {
    page = await signedInEdge(url);
  } else {
    edge = await launchEdge();
    page = await edge.context.newPage();
    await signIn(page, url);
    await assertSignedIn(page, url, edge, "new sign-in");
  }
  ok("headless Edge with a disposable profile");
  await capacityCheck(page, url, server?.output ?? owned?.output);
  scopesCheck(owned?.output ?? (reuse ? (args["server-log"] === undefined ? undefined : serverLog(args["server-log"])) : server?.output));
  if (args["signin-only"]) {
    console.log("skipped - Copilot checks (--signin-only)");
  } else if (args.queue) {
    await queueChecks(page, url, reuse ? args["data-dir"] : server?.dataDir);
  } else if (args.controls) {
    await controlChecks(page, url, reuse ? args["data-dir"] : server?.dataDir);
  } else if (args.question) {
    await questionChecks(page, url, reuse ? args["data-dir"] : server?.dataDir);
  } else if (args.recover) {
    await recoverChecks(page, url, args["data-dir"] ?? "", args["server-log"]);
  } else if (args.reconnect) {
    await reconnectChecks(page, url, args["data-dir"] ?? "", args["server-log"]);
  } else {
    await repositoryChecks(page, url, reuse ? args["data-dir"] : server?.dataDir);
    await chatOnlyCheck(page, url);
  }
  console.log("PASS");
} catch (error) {
  failed = true;
  console.log(`FAIL - ${error instanceof CheckFailed ? error.message : error instanceof Error ? error.name + ": " + error.message.split("\n")[0] : "unexpected failure"}`);
  for (const line of (server ?? owned)?.output.slice(-20) ?? []) console.log(`server: ${line}`);
} finally {
  await edge?.close().catch(() => {});
  if (server) await stopServer(server).catch(() => {});
  if (owned?.child.pid !== undefined && owned.child.exitCode === null) {
    try {
      execFileSync("taskkill", ["/T", "/F", "/PID", String(owned.child.pid)], { stdio: "ignore" });
    } catch {
      // Already gone.
    }
  }
  if (server) console.log("cleaned up: Edge profile removed, server stopped, data folder deleted");
  else if (owned) console.log("cleaned up: Edge profile removed, the server this script started stopped, the reused data folder kept");
  else console.log("cleaned up: Edge profile removed");
}
process.exit(failed ? 1 : 0);
