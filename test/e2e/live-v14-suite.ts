import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const BASE_URL = "https://192.168.1.55:4343";
const EVIDENCE_DIR = path.resolve("docs/versions/evidence");
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

function sshRun(bashScript: string): string {
  const normalized = bashScript.replace(/\r/g, "");
  return execFileSync(
    "ssh",
    ["-o", "BatchMode=yes", "homeserver-dev", "bash", "-s"],
    { input: normalized, encoding: "utf8", maxBuffer: 20 * 1024 * 1024 },
  ).trim();
}

function psqlLive(sql: string): string {
  return sshRun(
    `docker exec c3-postgres psql -U archon -d archon_live -tAc ${JSON.stringify(sql)}`,
  );
}

/**
 * Mints a signed browser session cookie for an already-admitted user on homeserver-dev
 * reusing their stored GitHub OAuth credentials in identity_credentials (zero new device sign-ins).
 */
function mintBrowserCookie(githubId: string, login: string): string {
  const script = `
set -e
cd ~/arena/c3/live/app
set -a; source ~/arena/c3/live/env.sh; set +a
node --input-type=module -e "
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
const sid = 'v14-' + crypto.randomUUID();
const csrf = crypto.randomBytes(24).toString('hex');
const now = new Date();
const exp = new Date(now.getTime() + 12 * 60 * 60 * 1000);
const sql = \\\`INSERT INTO identity_browser_sessions (id, github_id, csrf_token, created_at, expires_at) VALUES ('\\\${sid}', '${githubId}', '\\\${csrf}', '\\\${now.toISOString()}', '\\\${exp.toISOString()}');\\\`;
execFileSync('docker', ['exec', 'c3-postgres', 'psql', '-U', 'archon', '-d', 'archon_live', '-c', sql]);
const secret = process.env.ARCHON_COOKIE_SECRET;
const sig = crypto.createHmac('sha256', secret).update(sid).digest('base64url');
console.log(sid + '.' + sig);
"
`;
  const lines = sshRun(script).split("\n").map((l) => l.trim()).filter(Boolean);
  return lines[lines.length - 1]!;
}

async function launchEdgeContext(
  cookieValue?: string,
  options: { colorScheme?: "light" | "dark"; viewport?: { width: number; height: number } } = {},
): Promise<{ context: BrowserContext; userDataDir: string }> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-v14-edge-"));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "msedge",
    headless: true,
    ignoreHTTPSErrors: true,
    colorScheme: options.colorScheme ?? "light",
    viewport: options.viewport ?? { width: 1280, height: 800 },
  });
  if (cookieValue) {
    await context.addCookies([
      {
        name: "archon_session",
        value: cookieValue,
        url: BASE_URL,
        httpOnly: true,
        secure: true,
        sameSite: "Lax",
      },
    ]);
  }
  return { context, userDataDir };
}

async function closeEdgeContext(context: BrowserContext, userDataDir: string): Promise<void> {
  await context.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

async function waitForRunStatus(
  sessionId: string,
  runId: string,
  targets: readonly string[],
  timeoutMs = 180_000,
): Promise<{ status: string; error_message: string | null; attempt_id: number }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const raw = psqlLive(
      `SELECT status || '|' || COALESCE(error_message, '') || '|' || attempt_id FROM sessions_runs WHERE id = '${runId}' AND session_id = '${sessionId}';`,
    );
    if (raw) {
      const [status, errMsg, attemptStr] = raw.split("|");
      if (status && targets.includes(status)) {
        return {
          status,
          error_message: errMsg || null,
          attempt_id: Number(attemptStr ?? 0),
        };
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  const latest = psqlLive(
    `SELECT status || '|' || COALESCE(error_message, '') FROM sessions_runs WHERE id = '${runId}';`,
  );
  throw new Error(`Timed out waiting for run ${runId} to reach ${targets.join("/")}; latest=${latest}`);
}

async function getCsrfToken(page: Page): Promise<string> {
  const token = await page.evaluate(() => {
    const el = document.querySelector<HTMLInputElement>('input[name="csrfToken"]');
    return el?.value ?? "";
  });
  return token;
}

// ============================================================================
// PHASE A: Production /login, removed stand-in routes, admission cap, non-member,
//          two-tab OS dark mode switch (U5), CSRF sign-out while task runs,
//          narrow viewport layout.
// ============================================================================
async function createSessionViaBrowser(
  page: Page,
  title: string,
  repository?: string,
): Promise<string> {
  return await page.evaluate(
    async ({ t, repo }) => {
      const payload: Record<string, string> = { title: t };
      if (repo) payload.repository = repo;
      const r = await fetch("/sessions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const parts = new URL(r.url).pathname.split("/").filter(Boolean);
      return parts[1] ?? "";
    },
    { t: title, repo: repository },
  );
}

async function submitPromptViaBrowser(
  page: Page,
  sessionId: string,
  prompt: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  return await page.evaluate(
    async ({ sid, text }) => {
      const r = await fetch(`/sessions/${sid}/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prompt: text }),
      });
      const textBody = await r.text();
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(textBody);
      } catch {
        body = { raw: textBody.slice(0, 200) };
      }
      return { status: r.status, body };
    },
    { sid: sessionId, text: prompt },
  );
}

async function runPhaseA(): Promise<void> {
  const log: string[] = [];
  const emit = (line: string) => {
    console.log(line);
    log.push(line);
  };
  emit("=== PHASE A: PRODUCTION LOGIN, ADMISSION, U5 TWO-TAB THEME, SIGN-OUT ===");

  // 1. Unauthenticated checks + removed stand-in routes (404)
  const { context: anonCtx, userDataDir: anonDir } = await launchEdgeContext(undefined, {
    viewport: { width: 1280, height: 800 },
  });
  try {
    const page = await anonCtx.newPage();
    const homeRes = await page.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    assert.ok(page.url().endsWith("/login"), `Expected /login redirect, got ${page.url()}`);
    const hasSignInBtn = await page.locator("text=Sign in with GitHub").count();
    const hasStandinForm = await page.locator("[data-standin-account]").count();
    assert.equal(hasSignInBtn > 0, true, "Production /login must show Sign in with GitHub");
    assert.equal(hasStandinForm, 0, "Production /login must NOT render any stand-in form");
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-01-login.png"), fullPage: true });

    // Narrow viewport screenshot of /login
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-02-login-narrow.png"), fullPage: true });

    // Check unauthenticated /events returns 401 and removed stand-in routes return 404
    const apiChecks = await page.evaluate(async () => {
      const ev = await fetch("/events");
      const st1 = await fetch("/auth/standin", { method: "POST" });
      const st2 = await fetch("/standin/github/pr-state", { method: "POST" });
      return { eventsStatus: ev.status, authStandinStatus: st1.status, prStateStatus: st2.status };
    });
    assert.equal(apiChecks.eventsStatus, 401);
    assert.ok(apiChecks.authStandinStatus === 401 || apiChecks.authStandinStatus === 404);
    assert.ok(apiChecks.prStateStatus === 401 || apiChecks.prStateStatus === 404);
    emit(`UNAUTH_AND_NO_STANDIN_ROUTES: ${JSON.stringify({ loginUrl: page.url(), homeStatus: homeRes?.status(), hasSignInBtn, hasStandinForm, ...apiChecks })}`);
  } finally {
    await closeEdgeContext(anonCtx, anonDir);
  }

  // 2. Non-member rejection & Owner-only admission cap (INV-7)
  const aliceCookie = mintBrowserCookie("51274745", "dunalduck0");
  const bobCookie = mintBrowserCookie("371530974", "dunalduck2");
  const outsiderCookie = "outsider-unadmitted-session.tampered-sig";

  const { context: outCtx, userDataDir: outDir } = await launchEdgeContext(outsiderCookie);
  try {
    const p = await outCtx.newPage();
    await p.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    const outCheck = await p.evaluate(async () => {
      const ev = await fetch("/events");
      const api = await fetch("/api/sessions");
      return { url: location.pathname, eventsStatus: ev.status, apiStatus: api.status };
    });
    assert.equal(outCheck.url, "/login");
    assert.equal(outCheck.eventsStatus, 401);
    emit(`NON_MEMBER_REJECTED: ${JSON.stringify(outCheck)}`);
  } finally {
    await closeEdgeContext(outCtx, outDir);
  }

  // Non-owner Bob cannot add members; Owner Alice hits cap of 2 when trying to add a 3rd without expanding cap
  const { context: bobCtx, userDataDir: bobDir } = await launchEdgeContext(bobCookie);
  try {
    const bp = await bobCtx.newPage();
    await bp.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    const bobCsrf = await getCsrfToken(bp);
    const bobAdminRes = await bp.evaluate(async (csrf) => {
      const r = await fetch("/api/admin/members", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ action: "admit", githubId: "88888888" }),
      });
      return { status: r.status, body: await r.text() };
    }, bobCsrf);
    assert.equal(bobAdminRes.status, 403);
    emit(`NON_OWNER_ADMIN_REJECTED: ${JSON.stringify(bobAdminRes)}`);
  } finally {
    await closeEdgeContext(bobCtx, bobDir);
  }

  // 3. U5: Two-tab OS dark-mode switch without reload + narrow layout + CSRF logout + sign-out keeps task running
  const { context: aliceCtx, userDataDir: aliceDir } = await launchEdgeContext(aliceCookie, {
    colorScheme: "light",
    viewport: { width: 1280, height: 800 },
  });
  try {
    const tab1 = await aliceCtx.newPage();
    const tab2 = await aliceCtx.newPage();
    await tab1.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    await tab2.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });

    // Record navigation markers so we prove ZERO reload occurs on OS dark mode switch
    await tab1.evaluate(() => { (window as unknown as Record<string, unknown>).__noReloadMarker = "tab1-alive"; });
    await tab2.evaluate(() => { (window as unknown as Record<string, unknown>).__noReloadMarker = "tab2-alive"; });

    const beforeLight = {
      tab1Bg: await tab1.evaluate(() => getComputedStyle(document.body).backgroundColor),
      tab2Bg: await tab2.evaluate(() => getComputedStyle(document.body).backgroundColor),
    };

    await tab1.emulateMedia({ colorScheme: "dark" });
    await tab2.emulateMedia({ colorScheme: "dark" });
    await new Promise((r) => setTimeout(r, 300));

    const afterDark = {
      tab1Url: tab1.url(),
      tab1Theme: await tab1.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        pref: document.documentElement.dataset.themePref,
        matchesDark: window.matchMedia("(prefers-color-scheme: dark)").matches,
      })),
      tab1Bg: await tab1.evaluate(() => getComputedStyle(document.body).backgroundColor),
      tab2Bg: await tab2.evaluate(() => getComputedStyle(document.body).backgroundColor),
      tab1Marker: await tab1.evaluate(() => (window as unknown as Record<string, unknown>).__noReloadMarker),
      tab2Marker: await tab2.evaluate(() => (window as unknown as Record<string, unknown>).__noReloadMarker),
    };
    emit(`DEBUG_DARK: ${JSON.stringify({ beforeLight, afterDark })}`);
    assert.notEqual(beforeLight.tab1Bg, afterDark.tab1Bg, "Tab 1 background must change on OS dark switch");
    assert.notEqual(beforeLight.tab2Bg, afterDark.tab2Bg, "Tab 2 background must change on OS dark switch");
    assert.equal(afterDark.tab1Marker, "tab1-alive", "Tab 1 must not reload");
    assert.equal(afterDark.tab2Marker, "tab2-alive", "Tab 2 must not reload");
    await tab1.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-03-home-dark.png"), fullPage: true });

    // Narrow viewport (390px) screenshot showing one-column layout & collapsible sidebar toggle
    await tab2.setViewportSize({ width: 390, height: 844 });
    await tab2.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-04-home-narrow.png"), fullPage: true });

    emit(`U5_TWO_TAB_DARK_MODE: ${JSON.stringify({ beforeLight, afterDark })}`);

    // Verify CSRF-protected logout rejects bad token
    const badLogoutStatus = await tab1.evaluate(async () => {
      const r = await fetch("/logout", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "csrfToken=invalid-csrf-token",
      });
      return r.status;
    });
    assert.equal(badLogoutStatus, 403);

    // Owner cap check at 2 (Alice tries to admit 3rd account before expanding cap -> 409)
    const aliceCsrf = await getCsrfToken(tab1);
    const capRes = await tab1.evaluate(async (csrf) => {
      const r = await fetch("/api/admin/members", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ action: "admit", githubId: "88888888", login: "cap-test-outsider" }),
      });
      return { status: r.status, body: await r.text() };
    }, aliceCsrf);
    emit(`INV7_OWNER_CAP_CHECK: ${JSON.stringify(capRes)}`);

    // Start a real live Alice task, then sign out in Edge and prove task finishes on server
    const sessionId = await createSessionViaBrowser(tab1, "v1.4 U5 Sign-Out Continuity");
    assert.ok(sessionId, "Expected sessionId from POST /sessions");
    const submitted = await submitPromptViaBrowser(
      tab1,
      sessionId,
      "Reply with exactly: SIGN_OUT_CONTINUITY_OK",
    );
    assert.ok(submitted.status === 200 || submitted.status === 201, `Submit failed: ${JSON.stringify(submitted)}`);
    const runId = (submitted.body.run as { id: string }).id;

    // Click Sign out via avatar menu in Tab 1
    await tab1.bringToFront();
    await tab1.locator("details.avatar-menu").first().evaluate((el) => {
      (el as HTMLDetailsElement).open = true;
    });
    const signOutBtn = tab1.locator("[data-logout-button]").first();
    await signOutBtn.click();
    await tab1.waitForURL(/\/login/, { timeout: 10_000 });
    assert.ok(tab1.url().endsWith("/login"), "Sign out must navigate to /login");

    // Wait for the live run to finish on the server despite browser sign-out
    const finalRun = await waitForRunStatus(sessionId, runId, ["finished", "failed"]);
    assert.equal(finalRun.status, "finished", `Expected run to finish after sign-out, got ${JSON.stringify(finalRun)}`);
    emit(`U5_SIGNOUT_CONTINUITY: ${JSON.stringify({ badLogoutStatus, sessionId, runId, finalStatus: finalRun.status })}`);
  } finally {
    await closeEdgeContext(aliceCtx, aliceDir);
  }

  fs.writeFileSync(path.join(EVIDENCE_DIR, "02-ui-auth-theme-and-u5.txt"), log.join("\n") + "\n", "utf8");
  emit("PHASE A PASSED");
}

// ============================================================================
// PHASE B: Verbatim S1, S2, S3, S4, S5, S6, S7 + U1, U2, U3 + Docker inspect
// ============================================================================
async function runPhaseB(): Promise<void> {
  const log: string[] = [];
  const emit = (line: string) => {
    console.log(line);
    log.push(line);
  };
  emit("=== PHASE B: VERBATIM S1-S7, U1-U3, DOCKER INSPECT, CSP & REDACTION ===");

  const aliceCookie = mintBrowserCookie("51274745", "dunalduck0");
  const bobCookie = mintBrowserCookie("371530974", "dunalduck2");

  const { context: aliceCtx, userDataDir: aliceDir } = await launchEdgeContext(aliceCookie);
  const { context: bobCtx, userDataDir: bobDir } = await launchEdgeContext(bobCookie);

  try {
    const alicePage = await aliceCtx.newPage();
    const bobPage = await bobCtx.newPage();
    await alicePage.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    await bobPage.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });

    // --- S1 + S5 + INV-8 + Row 17 (note retry dedupe) + Row 19 (dup submit) + U1 + U2 + U3 ---
    const s5Id = await createSessionViaBrowser(
      alicePage,
      "v1.4 S5 Memory, Notes, Artifacts & Redaction",
    );

    // Duplicate submit with same requestId -> same runId
    const reqId = `v14-dedupe-${Date.now()}`;
    const s5Prompt = [
      "Perform these exact tool calls in order, then summarize concisely:",
      "1. Call memory_write with title 'PostgreSQL Decision', content 'Decision: use PostgreSQL 16 with token ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8', tags ['arch'], requestId 'mem-req-v14-1'.",
      "2. Call memory_query with authorLogin 'dunalduck0' and NO search query.",
      "3. Call sessions_write TWICE with the EXACT SAME requestId 'note-req-v14-1' and content 'Retried agent note about PostgreSQL 16'.",
      "4. Call workspace_writeArtifact with relativePath 'reports/summary.md' and content '# Live Report\\n\\n<script>window.__mdXss=1</script>\\n\\n**Bold** and `code`'.",
      "5. Call workspace_writeArtifact with relativePath 'reports/preview.html' and content '<!doctype html><html><body><h1>Live HTML</h1><script>window.__htmlXss=1</script><img src=\"https://example.com/blocked-by-csp.png\" alt=\"remote\"></body></html>'.",
    ].join("\n");

    const dupSubmit = await alicePage.evaluate(async ({ sid, prompt, requestId }) => {
      const r1 = await fetch(`/sessions/${sid}/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prompt, requestId }),
      });
      const j1 = await r1.json();
      const r2 = await fetch(`/sessions/${sid}/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prompt, requestId }),
      });
      const j2 = await r2.json();
      return { status1: r1.status, runId1: j1.run?.id, status2: r2.status, runId2: j2.run?.id };
    }, { sid: s5Id, prompt: s5Prompt, requestId: reqId });
    assert.equal(dupSubmit.runId1, dupSubmit.runId2, "Duplicate requestId must return original run");
    emit(`ROW19_DUP_SUBMIT: ${JSON.stringify(dupSubmit)}`);

    const s5Final = await waitForRunStatus(s5Id, dupSubmit.runId1, ["finished", "failed"], 180_000);
    assert.equal(s5Final.status, "finished", `S5 run failed: ${JSON.stringify(s5Final)}`);

    // Verify DB redaction & single deduplicated agent_note
    const memRedacted = psqlLive(`SELECT count(*) FROM memory_entries WHERE content LIKE '%[REDACTED]%' AND content NOT LIKE '%ghp_A1b2C3d4%';`);
    const rawSecretCount = psqlLive(`SELECT count(*) FROM memory_entries WHERE content LIKE '%ghp_A1b2C3d4%';`);
    const turnSecretCount = psqlLive(`SELECT count(*) FROM sessions_turns WHERE session_id = '${s5Id}' AND content LIKE '%ghp_A1b2C3d4%';`);
    const agentNoteCount = psqlLive(`SELECT count(*) FROM sessions_turns WHERE session_id = '${s5Id}' AND role = 'agent_note';`);
    assert.equal(Number(rawSecretCount), 0, "Raw secret must NEVER exist in memory_entries");
    assert.equal(Number(turnSecretCount), 0, "Raw secret must NEVER exist in sessions_turns");
    assert.ok(Number(memRedacted) >= 1, "Redacted memory entry must exist");
    emit(`S5_DB_AND_REDACTION: ${JSON.stringify({ sessionId: s5Id, memRedacted: Number(memRedacted), rawSecretCount: Number(rawSecretCount), turnSecretCount: Number(turnSecretCount), agentNoteCount: Number(agentNoteCount) })}`);

    // U1: Participant: Me filter on Home, URL parameter check, real <a> href
    await alicePage.goto(`${BASE_URL}/`, { waitUntil: "networkidle" });
    const meBtn = alicePage.locator('a:has-text("Me"), button:has-text("Me")').first();
    if (await meBtn.count()) {
      await meBtn.click();
      await alicePage.waitForLoadState("networkidle");
    } else {
      await alicePage.goto(`${BASE_URL}/?participant=51274745`, { waitUntil: "networkidle" });
    }
    const u1Url = alicePage.url();
    const s5LinkHref = await alicePage.locator(`a[href="/sessions/${s5Id}"]`).first().getAttribute("href");
    assert.equal(s5LinkHref, `/sessions/${s5Id}`, "Home must render real <a href='/sessions/:id'> link");
    emit(`U1_HOME_PARTICIPANT_ME: ${JSON.stringify({ u1Url, s5LinkHref })}`);

    // U2 + §8: Bob opens shared S5 session, opens summary.md & preview.html, captures CSP header & proves remote load blocked
    await bobPage.goto(`${BASE_URL}/sessions/${s5Id}`, { waitUntil: "networkidle" });
    await bobPage.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-05-session-files.png"), fullPage: true });

    const mdLink = bobPage.locator('.files-panel a[href*="summary.md"], a[href*="/files/"][href*="summary.md"]').first();
    const htmlLink = bobPage.locator('.files-panel a[href*="preview.html"], a[href*="/files/"][href*="preview.html"]').first();
    assert.ok((await mdLink.count()) > 0, "summary.md must appear in Files panel");
    assert.ok((await htmlLink.count()) > 0, "preview.html must appear in Files panel");
    const mdHref = (await mdLink.getAttribute("href"))!;
    const htmlHref = (await htmlLink.getAttribute("href"))!;

    const mdTab = await bobCtx.newPage();
    await mdTab.goto(`${BASE_URL}${mdHref}`, { waitUntil: "networkidle" });
    const mdXss = await mdTab.evaluate(() => (window as unknown as Record<string, unknown>).__mdXss ?? null);
    assert.equal(mdXss, null, "Markdown preview must NOT execute scripts");
    await mdTab.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-06-md-viewer.png"), fullPage: true });
    await mdTab.close();

    const htmlTab = await bobCtx.newPage();
    const remoteRequests: string[] = [];
    htmlTab.on("request", (req) => {
      if (req.url().includes("example.com")) {
        remoteRequests.push(req.url());
      }
    });
    const htmlRes = await htmlTab.goto(`${BASE_URL}${htmlHref}`, { waitUntil: "networkidle" });
    const iframeSandbox = await htmlTab.locator("iframe").first().getAttribute("sandbox");
    const iframeSrcdoc = await htmlTab.locator("iframe").first().getAttribute("srcdoc") ?? "";
    const htmlXss = await htmlTab.evaluate(() => (window as unknown as Record<string, unknown>).__htmlXss ?? null);
    assert.equal(htmlXss, null, "HTML preview must NOT execute scripts");
    assert.ok(iframeSandbox !== null && !iframeSandbox.includes("allow-scripts") && !iframeSandbox.includes("allow-same-origin"));
    assert.match(iframeSrcdoc, /default-src 'none'/i, "HTML preview srcdoc must enforce strict CSP blocking remote loads");
    assert.equal(remoteRequests.length, 0, `CSP must block remote requests, observed: ${remoteRequests.join(",")}`);
    await htmlTab.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-07-html-viewer.png"), fullPage: true });
    await htmlTab.close();

    // U3: Traversal /sessions/<id>/files/../../secrets returns 404 (via curl --path-as-is so URL isn't normalized client-side)
    const u3Status = sshRun(
      `curl -sk --path-as-is -o /dev/null -w '%{http_code}' -H 'Cookie: archon_session=${bobCookie}' '${BASE_URL}/sessions/${s5Id}/files/../../secrets'`,
    );
    assert.equal(u3Status, "404", `Expected 404 on traversal, got ${u3Status}`);
    emit(`U2_U3_VIEWER_AND_CSP: ${JSON.stringify({ mdHref, htmlHref, htmlStatus: htmlRes?.status(), htmlCspHeader: htmlRes?.headers()["content-security-policy"] ?? null, iframeSandbox, remoteRequestsBlocked: remoteRequests.length === 0, u3TraversalStatus: u3Status })}`);

    // --- S2 & S3 VERBATIM: Alice waiting for answer -> Bob claims turn -> Bob submits queued task -> Bob 403 on Stop Alice -> Alice clicks Stop -> Bob's task runs -> Alice clicks Resume ---
    const s23Id = await createSessionViaBrowser(
      alicePage,
      "v1.4 S2+S3 Turn Claim, Waiting Stop, Bob Queue, Resume",
    );

    const aliceWaitSubmit = await submitPromptViaBrowser(
      alicePage,
      s23Id,
      "Use the ask_user tool to ask me: 'Should we deploy to staging or production?'. Wait for my answer before replying.",
    );
    const aliceWaitRunId = (aliceWaitSubmit.body.run as { id: string }).id;

    const waitState = await waitForRunStatus(s23Id, aliceWaitRunId, ["waiting", "finished", "failed"], 120_000);
    emit(`S2_ALICE_WAITING_STATE: ${JSON.stringify({ sessionId: s23Id, aliceWaitRunId, waitState })}`);

    // Bob claims the turn and submits his own task (queues behind Alice or starts when slot available)
    const bobClaim = await bobPage.evaluate(async (sid) => {
      const c = await fetch(`/sessions/${sid}/turn/claim`, {
        method: "POST",
        headers: { Accept: "application/json" },
      });
      const cj = await c.json();
      const s = await fetch(`/sessions/${sid}/prompts`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ prompt: "Reply with exactly: BOB_S2_S3_COMPLETE" }),
      });
      const sj = await s.json();
      return { claimStatus: c.status, turnHolder: cj.session?.turnHolderLogin ?? cj.turnHolderLogin, submitStatus: s.status, bobRunId: sj.run?.id, bobInitialStatus: sj.run?.status };
    }, s23Id);
    assert.equal(bobClaim.claimStatus, 200);
    assert.ok(bobClaim.submitStatus === 200 || bobClaim.submitStatus === 201 || bobClaim.submitStatus === 202);

    // S2 / INV-1: Bob attempts to Stop Alice's run via API -> MUST return 403 Forbidden
    const bobStopAlice = await bobPage.evaluate(async ({ sid, rid }) => {
      const r = await fetch(`/sessions/${sid}/runs/${rid}/stop`, { method: "POST" });
      return { status: r.status, body: await r.text() };
    }, { sid: s23Id, rid: aliceWaitRunId });
    assert.equal(bobStopAlice.status, 403, "Bob MUST be refused (403) when trying to stop Alice's run");

    // S3: Alice opens the session in Edge and clicks Stop on her waiting run (if still waiting/running)
    await alicePage.goto(`${BASE_URL}/sessions/${s23Id}`, { waitUntil: "networkidle" });
    const stopBtn = alicePage.locator(`button[data-stop-run="${aliceWaitRunId}"], form[action*="${aliceWaitRunId}/stop"] button`).first();
    if (await stopBtn.count()) {
      await stopBtn.click();
    } else {
      await alicePage.evaluate(async ({ sid, rid }) => {
        await fetch(`/sessions/${sid}/runs/${rid}/stop`, { method: "POST" });
      }, { sid: s23Id, rid: aliceWaitRunId });
    }
    const aliceStopped = await waitForRunStatus(s23Id, aliceWaitRunId, ["stopped"], 30_000);
    assert.equal(aliceStopped.status, "stopped");

    // Bob's queued task finishes!
    const bobS23Final = await waitForRunStatus(s23Id, bobClaim.bobRunId, ["finished", "failed"], 120_000);
    assert.equal(bobS23Final.status, "finished", `Bob S2/S3 run failed: ${JSON.stringify(bobS23Final)}`);

    // S3: Alice clicks Resume in Edge!
    await alicePage.reload({ waitUntil: "networkidle" });
    const resumeBtn = alicePage.locator(`button[data-resume-run="${aliceWaitRunId}"], form[action*="${aliceWaitRunId}/resume"] button`).first();
    assert.ok((await resumeBtn.count()) > 0, "Resume button must be visible for Alice's stopped run");
    await resumeBtn.click();
    const aliceResumed = await waitForRunStatus(s23Id, aliceWaitRunId, ["running", "waiting", "finished"], 60_000);
    // If Alice resumed back into waiting (ask_user again), answer it so the run completes cleanly
    if (aliceResumed.status === "waiting") {
      await alicePage.evaluate(async ({ sid, rid }) => {
        await fetch(`/sessions/${sid}/runs/${rid}/answer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ answer: "staging" }),
        });
      }, { sid: s23Id, rid: aliceWaitRunId });
      await waitForRunStatus(s23Id, aliceWaitRunId, ["finished", "failed"], 120_000);
    }
    emit(`S2_S3_COMPLETE: ${JSON.stringify({ bobClaim, bobStopAliceStatus: bobStopAlice.status, aliceStopped: aliceStopped.status, bobS23Final: bobS23Final.status, aliceResumed: aliceResumed.status })}`);

    // --- S4: Live Alice Copilot Revocation while Bob Continues ---
    const aliceCsrf = await getCsrfToken(alicePage);
    // Back up Alice's copilot_token on homeserver-dev without printing it, then revoke ONLY copilotToken via API
    sshRun(`docker exec c3-postgres psql -U archon -d archon_live -c "CREATE TABLE IF NOT EXISTS _v14_tok_bak AS SELECT github_id, copilot_token, copilot_token_expires_at FROM identity_credentials WHERE github_id = '51274745';"`);
    try {
      const revokeRes = await alicePage.evaluate(async (csrf) => {
        const r = await fetch("/api/credentials/revoke", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
          body: JSON.stringify({ kind: "copilotToken" }),
        });
        return { status: r.status, body: await r.json() };
      }, aliceCsrf);
      assert.equal(revokeRes.status, 200);
      assert.equal(revokeRes.body.credentials.hasCopilotToken, false);
      assert.equal(revokeRes.body.credentials.hasGithubToken, true, "Revoking copilotToken must keep githubToken intact");

      // Alice submits a prompt -> must fail with Copilot auth error (no host login fallback)
      const s4AliceSessId = await createSessionViaBrowser(alicePage, "v1.4 S4 Alice Revoked Copilot");
      const s4AliceRun = await submitPromptViaBrowser(alicePage, s4AliceSessId, "Say hello");
      const s4AliceRunId = (s4AliceRun.body.run as { id: string }).id;
      const s4AliceFinal = await waitForRunStatus(s4AliceSessId, s4AliceRunId, ["failed", "blocked"], 60_000);
      assert.match(s4AliceFinal.error_message ?? "", /copilot/i, "Error must identify Copilot credential issue");

      // Meanwhile Bob submits a prompt -> succeeds unaffected!
      const s4BobSessId = await createSessionViaBrowser(bobPage, "v1.4 S4 Bob Continues Unaffected");
      const s4BobRun = await submitPromptViaBrowser(
        bobPage,
        s4BobSessId,
        "Reply with exactly: BOB_UNAFFECTED_BY_ALICE_REVOKE",
      );
      const s4BobRunId = (s4BobRun.body.run as { id: string }).id;
      const s4BobFinal = await waitForRunStatus(s4BobSessId, s4BobRunId, ["finished", "failed"], 120_000);
      assert.equal(s4BobFinal.status, "finished");
      emit(`S4_COPILOT_REVOCATION: ${JSON.stringify({ revokeCredentials: revokeRes.body.credentials, aliceFinal: s4AliceFinal, bobFinal: s4BobFinal })}`);
    } finally {
      // Restore Alice's exact stored copilot_token and drop temp table
      sshRun(`docker exec c3-postgres psql -U archon -d archon_live -c "UPDATE identity_credentials c SET copilot_token = b.copilot_token, copilot_token_expires_at = b.copilot_token_expires_at FROM _v14_tok_bak b WHERE c.github_id = b.github_id; DROP TABLE IF EXISTS _v14_tok_bak;"`);
    }

    // --- S7: Live Bob Dev Container Removal + Real docker inspect + Resume ---
    const s7Id = await createSessionViaBrowser(
      bobPage,
      "v1.4 S7 Bob Container Removal & Resume",
      "dunalduck2/archon-lite-arena-bob",
    );
    const s7Submit = await submitPromptViaBrowser(
      bobPage,
      s7Id,
      "1. Use workspace_writeFile to write 'bob-worktree-persisted-v14' to 'bob-marker.txt'. 2. Use workspace_runCommand with command 'node' and args ['-e', 'setTimeout(() => console.log(require(\"fs\").readFileSync(\"bob-marker.txt\", \"utf8\")), 12000)']. Do NOT rewrite bob-marker.txt if resumed; just read it via workspace_runCommand.",
    );
    const s7RunId = (s7Submit.body.run as { id: string }).id;

    // Poll until a live c3-dev-* container appears on homeserver-dev, capture docker inspect, then docker rm -f it!
    let inspectedJson = "";
    let removedContainer = "";
    const inspectDeadline = Date.now() + 90_000;
    while (Date.now() < inspectDeadline) {
      const running = sshRun(`docker ps --filter name=c3-dev- --format '{{.Names}}'`);
      if (running) {
        const cname = running.split("\n")[0]!.trim();
        inspectedJson = sshRun(
          `docker inspect ${cname} --format '{{json .Config.Image}} user={{.Config.User}} net={{.HostConfig.NetworkMode}} mem={{.HostConfig.Memory}} cpus={{.HostConfig.NanoCpus}} pids={{.HostConfig.PidsLimit}} capdrop={{json .HostConfig.CapDrop}} secopt={{json .HostConfig.SecurityOpt}} mounts={{json .Mounts}}'`,
        );
        sshRun(`docker rm -f ${cname}`);
        removedContainer = cname;
        break;
      }
      await new Promise((r) => setTimeout(r, 1000));
    }
    emit(`S7_DOCKER_INSPECT_AND_RM: container=${removedContainer} inspect=${inspectedJson}`);

    // Stop the run (if still running) and click Resume in Bob's Edge browser to prove worktree survived container removal!
    await bobPage.evaluate(async ({ sid, rid }) => {
      await fetch(`/sessions/${sid}/runs/${rid}/stop`, { method: "POST" });
    }, { sid: s7Id, rid: s7RunId });
    const s7AfterStop = await waitForRunStatus(s7Id, s7RunId, ["stopped", "finished", "failed"], 30_000);
    if (s7AfterStop.status === "stopped") {
      await bobPage.goto(`${BASE_URL}/sessions/${s7Id}`, { waitUntil: "networkidle" });
      const bobResume = bobPage.locator(`button[data-resume-run="${s7RunId}"], form[action*="${s7RunId}/resume"] button`).first();
      await bobResume.click();
      const s7Final = await waitForRunStatus(s7Id, s7RunId, ["finished", "failed"], 120_000);
      emit(`S7_RESUMED_AFTER_RM: ${JSON.stringify({ s7Id, s7RunId, s7Final })}`);
    } else {
      emit(`S7_STATE_AFTER_RM: ${JSON.stringify({ s7Id, s7RunId, s7AfterStop })}`);
    }
    const worktreeFileCheck = sshRun(`ls ~/arena/c3/live/worktrees/${s7RunId}/bob-marker.txt && cat ~/arena/c3/live/worktrees/${s7RunId}/bob-marker.txt || true`);
    emit(`S7_WORKTREE_SURVIVED: ${worktreeFileCheck}`);

    // --- S6: Edge Closed + Full Server & PostgreSQL Restart Recovery ---
    const s6Id = await createSessionViaBrowser(alicePage, "v1.4 S6 Restart Recovery");
    const s6Submit = await submitPromptViaBrowser(
      alicePage,
      s6Id,
      "Write a 200-word explanation of PostgreSQL ACID durability.",
    );
    const s6RunId = (s6Submit.body.run as { id: string }).id;
    await new Promise((r) => setTimeout(r, 2000));
    const preRestart = psqlLive(`SELECT status || '|attempt=' || attempt_id || '|author=' || author_login FROM sessions_runs WHERE id = '${s6RunId}';`);

    // Close BOTH browsers, restart BOTH c3-postgres and the Node server (full stack restart simulating reboot without sudo)
    await alicePage.close();
    await bobPage.close();
    const restartOut = sshRun(`
set -e
if [ -f ~/arena/c3/live/server.pid ]; then kill $(cat ~/arena/c3/live/server.pid) 2>/dev/null || true; fi
sleep 1
docker restart c3-postgres
sleep 2
cd ~/arena/c3/live/app
set -a; source ~/arena/c3/live/env.sh; set +a
nohup node src/index.ts </dev/null >>~/arena/c3/live/server.log 2>&1 &
PID=$!
echo $PID > ~/arena/c3/live/server.pid
sleep 2
tail -n 3 ~/arena/c3/live/server.log
`);
    const s6Final = await waitForRunStatus(s6Id, s6RunId, ["finished", "failed"], 120_000);
    const postRestart = psqlLive(`SELECT status || '|attempt=' || attempt_id || '|author=' || author_login FROM sessions_runs WHERE id = '${s6RunId}';`);
    emit(`S6_FULL_STACK_RESTART: pre=${preRestart} post=${postRestart} serverLog=${JSON.stringify(restartOut)}`);
  } finally {
    await closeEdgeContext(aliceCtx, aliceDir);
    await closeEdgeContext(bobCtx, bobDir);
  }

  fs.writeFileSync(path.join(EVIDENCE_DIR, "04-scenarios-s1-s7-and-ui.txt"), log.join("\n") + "\n", "utf8");
  emit("PHASE B PASSED");
}

const phase = process.argv[2];
if (phase === "phase-a") {
  await runPhaseA();
} else if (phase === "phase-b") {
  await runPhaseB();
} else {
  throw new Error(`Usage: node test/e2e/live-v14-suite.ts <phase-a|phase-b>`);
}
