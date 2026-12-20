// `npm run remote -- status|stop|logs [lines]|restart|db up|db status|db stop|db test|signin [--force]`
// (C-07): controls the c1-archon service and the private c1-pg database on homeserver-dev. `signin`
// reuses the saved sign-in while the server accepts it (the shared OAuth app keeps few tokens per
// user); otherwise, or with --force, it signs the owner in once through GitHub's device flow in
// headless Edge with a fresh disposable profile, saving only the session cookie in
// data/remote-session (operator-only, never printed). Exits non-zero with one clear line. Reaches
// outside scripts/ only for the e2e Edge launcher.
import { launchEdge } from "../test/e2e/edge.ts";
import { remote } from "./release.ts";
import { createReleaseOps, readCertificate } from "./release-ops.ts";
import { failureLine, loadRemoteSession, runSignIn, saveRemoteSession } from "./remote-check.ts";
import type { SignInBrowser, SignInOps } from "./remote-check.ts";
import { Failure, SERVICE_URL, serviceHealthy, serviceProbe, SESSION_COOKIE } from "./ubuntu.ts";

const NAVIGATION_TIMEOUT_MS = 30 * 1000;
/** Playwright and Node debug switches could log the cookie or the device code (A-05). */
const DEBUG_SWITCHES = ["DEBUG", "DEBUG_FILE", "PWDEBUG", "PW_TEST_DEBUG", "NODE_DEBUG"];

/** The device page in a fresh disposable Edge profile; app.js moves it on once GitHub has the code. */
async function openSignInBrowser(): Promise<SignInBrowser> {
  const edge = await launchEdge();
  try {
    const page = await edge.context.newPage();
    page.setDefaultTimeout(NAVIGATION_TIMEOUT_MS);
    return {
      async startDeviceFlow() {
        await page.goto(`${SERVICE_URL}/signin`);
        await Promise.all([page.waitForURL(`${SERVICE_URL}/signin/device`), page.locator("form.signin button").click()]);
        const userCode = ((await page.locator(".user-code code").first().textContent()) ?? "").trim();
        const verificationUri = (await page.locator("a.verification").first().getAttribute("href")) ?? "";
        return { verificationUri, userCode };
      },
      async waitForApp(timeoutMs) {
        const app = page.locator("#new-prompt");
        const refused = page.locator("form.signin button, h1:text-is('Not admitted')");
        try {
          await app.or(refused).first().waitFor({ state: "visible", timeout: timeoutMs });
        } catch {
          return "timeout";
        }
        return (await app.count()) > 0 && new URL(page.url()).pathname === "/" ? "app" : "refused";
      },
      async login() {
        return ((await page.locator("details.account .login").first().textContent()) ?? "").trim();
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

async function signIn(force: boolean): Promise<void> {
  const switches = DEBUG_SWITCHES.filter((name) => (process.env[name] ?? "") !== "");
  if (switches.length > 0) throw new Failure(`unset ${switches.join(", ")}: debug logging could record the session cookie`);
  const ca = await readCertificate();
  const ops: SignInOps = {
    healthy: () => serviceHealthy(ca, 5000),
    savedSession: () => loadRemoteSession(),
    openBrowser: openSignInBrowser,
    probe: (input) => serviceProbe(ca, input),
    save: (value) => saveRemoteSession(value),
    print: (line) => console.log(line),
    secret: (value) => void (value !== "" && secrets.push(value)),
  };
  await runSignIn(ops, { force });
}

const secrets: string[] = [];
const args = process.argv.slice(2);
try {
  if (args[0] === "signin") {
    const rest = args.slice(1);
    if (rest.length > 1 || rest.some((arg) => arg !== "--force")) throw new Failure("usage: npm run remote -- signin [--force]");
    await signIn(rest.includes("--force"));
  } else {
    await remote(args, createReleaseOps("remote", (line) => console.log(line)));
  }
} catch (error) {
  if (error instanceof Failure) for (const line of error.details) console.error(`  ${line}`);
  console.error(failureLine(error, secrets, "remote"));
  process.exitCode = 1;
} finally {
  secrets.length = 0;
}
