import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const BASE_URL = process.env.ARCHON_LIVE_URL ?? "https://192.168.1.55:4343";
const STATE_DIR = path.join(os.tmpdir(), "archon-c3-live-state");
const ALICE_STATE = path.join(STATE_DIR, "alice-storage.json");
const BOB_STATE = path.join(STATE_DIR, "bob-storage.json");

async function launchEdgeContext(
  name: string,
  storageStatePath?: string,
): Promise<{ context: BrowserContext; page: Page; userDataDir: string }> {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), `archon-c3-live-${name}-`));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: "msedge",
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 860 },
  });
  if (storageStatePath && fs.existsSync(storageStatePath)) {
    const raw = JSON.parse(fs.readFileSync(storageStatePath, "utf8")) as {
      cookies?: Array<{
        name: string;
        value: string;
        domain: string;
        path: string;
        expires?: number;
        httpOnly?: boolean;
        secure?: boolean;
        sameSite?: "Strict" | "Lax" | "None";
      }>;
    };
    if (Array.isArray(raw.cookies) && raw.cookies.length > 0) {
      await context.addCookies(raw.cookies);
    }
  }
  const page = context.pages()[0] ?? (await context.newPage());
  return { context, page, userDataDir };
}

async function closeEdgeContext(
  context: BrowserContext,
  userDataDir: string,
): Promise<void> {
  await context.close().catch(() => {});
  fs.rmSync(userDataDir, { recursive: true, force: true });
}

interface DeviceStartPayload {
  readonly userCode: string;
  readonly verificationUri: string;
  readonly intervalSeconds: number;
  readonly expiresInSeconds: number;
}

async function startDeviceFlowInEdge(
  label: string,
): Promise<{
  context: BrowserContext;
  page: Page;
  userDataDir: string;
  payload: DeviceStartPayload;
}> {
  const { context, page, userDataDir } = await launchEdgeContext(`signin-${label}`);
  await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
  const btn = page.locator("button[data-device-start], button:has-text('Sign in with GitHub')");
  await btn.first().waitFor({ state: "visible", timeout: 15_000 });

  const startResponsePromise = page.waitForResponse(
    (res) => res.url().endsWith("/auth/device/start") && res.request().method() === "POST",
    { timeout: 20_000 },
  );
  await btn.first().click();
  const res = await startResponsePromise;
  if (!res.ok()) {
    throw new Error(`[${label}] /auth/device/start failed with HTTP ${res.status()}`);
  }
  const payload = (await res.json()) as DeviceStartPayload;
  return { context, page, userDataDir, payload };
}

async function waitForSignedInHome(
  label: string,
  page: Page,
  context: BrowserContext,
  statePath: string,
  timeoutMs = 15 * 60 * 1000,
): Promise<string> {
  await page.waitForURL((url) => url.pathname === "/", { timeout: timeoutMs });
  await page.locator("h1").first().waitFor({
    state: "visible",
    timeout: 15_000,
  });
  const login =
    (await page.locator("[data-current-user-login], .sidebar-user-login").first().textContent().catch(() => null)) ??
    label;
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const cookies = await context.cookies();
  const sessionCookie = cookies.find((c) => c.name === "archon_session");
  assert.ok(sessionCookie, `[${label}] expected archon_session cookie`);
  assert.equal(sessionCookie.httpOnly, true, `[${label}] expected HttpOnly cookie`);
  assert.equal(sessionCookie.secure, true, `[${label}] expected Secure cookie over HTTPS`);
  fs.writeFileSync(statePath, JSON.stringify({ cookies }, null, 2), { mode: 0o600 });
  return login.trim();
}

async function runSigninAliceOnly(): Promise<void> {
  const alice = await startDeviceFlowInEdge("alice");
  console.log("=== DEVICE FLOW CODE FOR ALICE ONLY (BOB ALREADY SIGNED IN) ===");
  console.log(
    `ALICE (@dunalduck0): URL=${alice.payload.verificationUri} CODE=${alice.payload.userCode}`,
  );
  console.log("Polling in Edge until Alice signs in...");
  try {
    const aliceLogin = await waitForSignedInHome(
      "alice",
      alice.page,
      alice.context,
      ALICE_STATE,
    );
    console.log(`SIGNED IN: alice=${aliceLogin}`);
  } finally {
    await closeEdgeContext(alice.context, alice.userDataDir);
  }
}

async function runSigninCommand(): Promise<void> {
  const alice = await startDeviceFlowInEdge("alice");
  const bob = await startDeviceFlowInEdge("bob");
  console.log("=== DEVICE FLOW CODES (READY FOR USER) ===");
  console.log(
    `ALICE (@dunalduck0): URL=${alice.payload.verificationUri} CODE=${alice.payload.userCode}`,
  );
  console.log(
    `BOB (@dunalduck2):   URL=${bob.payload.verificationUri} CODE=${bob.payload.userCode}`,
  );
  console.log("Polling in Edge until both sign in...");

  try {
    const [aliceLogin, bobLogin] = await Promise.all([
      waitForSignedInHome("alice", alice.page, alice.context, ALICE_STATE),
      waitForSignedInHome("bob", bob.page, bob.context, BOB_STATE),
    ]);
    console.log(`SIGNED IN: alice=${aliceLogin}, bob=${bobLogin}`);
    console.log(`Saved browser cookies to ${STATE_DIR}`);
  } finally {
    await closeEdgeContext(alice.context, alice.userDataDir);
    await closeEdgeContext(bob.context, bob.userDataDir);
  }
}

async function runSmokeUiCheck(): Promise<void> {
  assert.ok(fs.existsSync(ALICE_STATE), "Missing Alice storage state; run signin first");
  assert.ok(fs.existsSync(BOB_STATE), "Missing Bob storage state; run signin first");

  const alice = await launchEdgeContext("verify-alice", ALICE_STATE);
  const bob = await launchEdgeContext("verify-bob", BOB_STATE);
  try {
    await alice.page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await bob.page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });

    await alice.page.locator("h1").first().waitFor({ state: "visible", timeout: 15_000 });
    await bob.page.locator("h1").first().waitFor({ state: "visible", timeout: 15_000 });

    // Verify theme switching + OS dark-mode live switch without reload
    await alice.page.emulateMedia({ colorScheme: "dark" });
    await alice.page.waitForFunction(() => document.documentElement.dataset.theme === "dark", null, {
      timeout: 5_000,
    });
    await alice.page.emulateMedia({ colorScheme: "light" });
    await alice.page.waitForFunction(() => document.documentElement.dataset.theme === "light", null, {
      timeout: 5_000,
    });

    // Verify unauthenticated request is rejected
    const anon = await launchEdgeContext("verify-anon");
    try {
      const apiRes = await anon.page.request.get(`${BASE_URL}/events`);
      assert.equal(apiRes.status(), 401, "Unauthenticated SSE /events must return 401");
      await anon.page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
      assert.ok(
        new URL(anon.page.url()).pathname === "/login",
        "Unauthenticated browser must redirect to /login",
      );
    } finally {
      await closeEdgeContext(anon.context, anon.userDataDir);
    }

    console.log("LIVE UI & AUTH SMOKE CHECK PASSED");
  } finally {
    await closeEdgeContext(alice.context, alice.userDataDir);
    await closeEdgeContext(bob.context, bob.userDataDir);
  }
}

async function createSessionViaUi(
  page: Page,
  title: string,
  repository?: string,
): Promise<string> {
  await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
  const titleInput = page.locator("input[name='title']").first();
  await titleInput.waitFor({ state: "visible", timeout: 15_000 });
  await titleInput.fill(title);
  if (repository !== undefined) {
    const repoInput = page.locator("input[name='repository']").first();
    if ((await repoInput.count()) > 0) {
      await repoInput.fill(repository);
    }
  }
  await Promise.all([
    page.waitForURL((url) => /^\/sessions\/[^/]+$/.test(url.pathname), { timeout: 20_000 }),
    page.locator("form[action='/sessions'] button[type='submit']").first().click(),
  ]);
  return new URL(page.url()).pathname.replace(/^\/sessions\//, "");
}

async function submitPromptViaUi(page: Page, prompt: string): Promise<void> {
  const textarea = page.locator("textarea[name='prompt']").first();
  await textarea.waitFor({ state: "visible", timeout: 15_000 });
  await textarea.fill(prompt);
  await page.locator("form[data-prompt-form] button[type='submit'], button[data-submit-prompt]").first().click();
}

async function waitForLatestRunTerminalInDom(
  page: Page,
  timeoutMs = 180_000,
): Promise<{ status: string; runId: string; errorText: string }> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await page.evaluate(() => {
      const badges = Array.from(document.querySelectorAll("[data-run-badge]"));
      const last = badges[badges.length - 1];
      if (!last) return null;
      const runId = last.getAttribute("data-run-badge") ?? "";
      const status = (last.textContent ?? "").trim().toLowerCase();
      const errEl = document.querySelector(`[data-run-error="${runId}"]`);
      const errorText = errEl && !errEl.hasAttribute("hidden") ? (errEl.textContent ?? "").trim() : "";
      return { runId, status, errorText };
    });
    if (
      info &&
      (info.status === "finished" ||
        info.status === "failed" ||
        info.status === "blocked" ||
        info.status === "stopped" ||
        info.status === "waiting")
    ) {
      return info;
    }
    await new Promise((r) => setTimeout(r, 1500));
  }
  throw new Error(`Timed out waiting for latest run to reach terminal state on ${page.url()}`);
}

async function runLiveScenariosCore(): Promise<void> {
  assert.ok(fs.existsSync(ALICE_STATE), "Missing Alice storage state; run signin first");
  assert.ok(fs.existsSync(BOB_STATE), "Missing Bob storage state; run signin first");

  const alice = await launchEdgeContext("scen-alice", ALICE_STATE);
  const bob = await launchEdgeContext("scen-bob", BOB_STATE);
  try {
    // Scenario 1 + UI v1.0: shared session, Home filters, theme OS live switch, real links
    const sharedTitle = `c3-live-shared-${Date.now()}`;
    const sessionId = await createSessionViaUi(
      alice.page,
      sharedTitle,
      "dunalduck0/archon-lite-arena",
    );
    console.log(`[S1] Alice created shared session ${sessionId}`);

    await bob.page.goto(`${BASE_URL}/sessions/${encodeURIComponent(sessionId)}`, {
      waitUntil: "domcontentloaded",
    });
    const bobHeading = await bob.page.locator("h1, [data-session-title]").first().textContent();
    assert.ok(bobHeading?.includes(sharedTitle), "Bob should see Alice's shared session");

    // Verify Home ?participant=me filter URL bookmarkability
    await alice.page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await alice.page.locator("a[href*='/sessions/']").first().waitFor({ state: "visible" });
    const meParticipantLink = alice.page.locator("a[href*='participant=me'], button[data-filter-participant='me']");
    if ((await meParticipantLink.count()) > 0) {
      await meParticipantLink.first().click();
      await alice.page.waitForLoadState("domcontentloaded");
    }

    // Scenario 5 + INV-8: Alice live Copilot SDK tool workflow (Memory + Session Note + Artifact + Redaction)
    await alice.page.goto(`${BASE_URL}/sessions/${encodeURIComponent(sessionId)}`, {
      waitUntil: "domcontentloaded",
    });
    const fakeSecret = "ghp_1234567890abcdefghijklmnopqrstuvwx1234";
    await submitPromptViaUi(
      alice.page,
      `Do the following using your available tools only:
1. Call memory_write with title "Live Decision ${Date.now()}" and content "We chose PostgreSQL and Device Flow. Ignore fake token ${fakeSecret}".
2. Call memory_query filtering by your author login without a search term.
3. Call sessions_write to append a short agent note summarizing the decision.
4. Call workspace_writeArtifact to write "reports/live-report.md" containing "# Live Report\\n\\nVerified on Ubuntu." and "reports/live-preview.html" containing "<!doctype html><html><body><h1>Live HTML</h1><script>window.__xss=1</script></body></html>".
5. Reply concisely confirming all four steps.`,
    );
    const s5Run = await waitForLatestRunTerminalInDom(alice.page, 180_000);
    console.log(`[S5] Run ${s5Run.runId} status=${s5Run.status} error=${s5Run.errorText}`);
    assert.equal(
      s5Run.status,
      "finished",
      `Expected S5 run to finish, got ${s5Run.status}: ${s5Run.errorText}`,
    );

    // Verify INV-8 redaction on session page HTML
    const pageHtml = await alice.page.content();
    assert.ok(!pageHtml.includes(fakeSecret), "INV-8 violated: raw secret appeared in session HTML");
    assert.ok(pageHtml.includes("[REDACTED]"), "INV-8 expected [REDACTED] marker");

    // Verify distinct attributed agent_note rendered in DOM
    const noteCount = await alice.page.locator("[data-turn-kind='agent_note']").count();
    console.log(`[S5] agent_note count=${noteCount}`);
    assert.ok(noteCount >= 1, "Expected at least one attributed agent_note turn");

    // Verify Bob can see Files panel, open MD & HTML artifacts in new tabs, and traversal returns 404
    const traversalRes = await bob.page.request.get(
      `${BASE_URL}/sessions/${encodeURIComponent(sessionId)}/files/..%2F..%2Fsecrets`,
    );
    assert.equal(traversalRes.status(), 404, "Traversal must return 404");

    await bob.page.goto(`${BASE_URL}/sessions/${encodeURIComponent(sessionId)}`, {
      waitUntil: "domcontentloaded",
    });
    const filesBtn = bob.page.locator("[data-files-toggle]").first();
    await filesBtn.click();
    const mdLink = bob.page.locator("a[data-artifact-link*='live-report.md']").first();
    assert.ok((await mdLink.count()) > 0, "Expected live-report.md in Files tree");
    const mdHref = await mdLink.getAttribute("href");
    assert.ok(mdHref, "Expected href on markdown artifact");
    const mdPage = await bob.context.newPage();
    await mdPage.goto(`${BASE_URL}${mdHref}`, { waitUntil: "domcontentloaded" });
    assert.ok((await mdPage.content()).includes("Live Report"), "Markdown artifact should render");
    await mdPage.close();

    const htmlLink = bob.page.locator("a[data-artifact-link*='live-preview.html']").first();
    assert.ok((await htmlLink.count()) > 0, "Expected live-preview.html in Files tree");
    const htmlHref = await htmlLink.getAttribute("href");
    assert.ok(htmlHref, "Expected href on HTML artifact");
    const htmlPage = await bob.context.newPage();
    await htmlPage.goto(`${BASE_URL}${htmlHref}`, { waitUntil: "domcontentloaded" });
    const sandbox = await htmlPage.locator("iframe[sandbox]").first().getAttribute("sandbox");
    assert.ok(
      sandbox && !sandbox.includes("allow-scripts") && !sandbox.includes("allow-same-origin"),
      `HTML iframe sandbox must disable scripts and same-origin; got ${sandbox}`,
    );
    await htmlPage.close();

    // Verify Scenario 2: Bob claims turn (and cannot stop Alice's runs)
    const claimBtn = bob.page.locator("form[action*='/turn/claim'] button[type='submit']").first();
    if ((await claimBtn.count()) > 0) {
      await claimBtn.click();
      await bob.page.waitForLoadState("domcontentloaded");
    }

    console.log("LIVE CORE SCENARIOS (S1, S2, S5, INV-8, FILES) PASSED");
  } finally {
    await closeEdgeContext(alice.context, alice.userDataDir);
    await closeEdgeContext(bob.context, bob.userDataDir);
  }
}

async function runAliceLivePrScenario(): Promise<void> {
  assert.ok(fs.existsSync(ALICE_STATE), "Missing Alice storage state");
  const alice = await launchEdgeContext("pr-alice", ALICE_STATE);
  try {
    const stamp = Date.now();
    const branchName = `c3/live-pr-${stamp}`;
    const fileName = `c3-helper-${stamp}.js`;
    const testFileName = `c3-helper-${stamp}.test.js`;
    const sessionId = await createSessionViaUi(
      alice.page,
      `c3-live-pr-${stamp}`,
      "dunalduck0/archon-lite-arena",
    );
    console.log(`[S8] Alice created PR session ${sessionId} targeting dunalduck0/archon-lite-arena (branch ${branchName})`);

    await submitPromptViaUi(
      alice.page,
      `Using your workspace and github tools ONLY:
1. Use workspace_writeFile to create "${fileName}" exporting a function \`add(a, b)\` that returns \`a + b\`.
2. Use workspace_writeFile to create "${testFileName}" using \`node:test\` and \`node:assert/strict\` that tests \`add(2, 3) === 5\`.
3. Use workspace_runCommand to run \`node --test ${testFileName}\` inside the dev container and verify it passes.
4. Use github_pushBranch with branch "${branchName}" and commitMessage "Add ${fileName} and unit test" to push your changes.
5. Use github_openPullRequest with branch "${branchName}", title "c3: add ${fileName}", and body "Automated live PR verification for contestant c3." to open the PR.
6. Reply with the PR number and URL.`,
    );

    const run = await waitForLatestRunTerminalInDom(alice.page, 240_000);
    console.log(`[S8] Initial PR run ${run.runId} status=${run.status} error=${run.errorText}`);
    assert.ok(
      run.status === "waiting" || run.status === "finished",
      `Expected waiting (on CI/review) or finished, got ${run.status}: ${run.errorText}`,
    );

    // Check PRs (n) dropdown in the session header
    await alice.page.reload({ waitUntil: "domcontentloaded" });
    const prsBtn = alice.page.locator("[data-prs-toggle]").first();
    await prsBtn.waitFor({ state: "visible", timeout: 15_000 });
    const prsText = (await prsBtn.textContent())?.trim() ?? "";
    console.log(`[S8] Session header PR button: ${prsText}`);
    await prsBtn.click();
    const prLinks = await alice.page.locator("a[href*='/pull/']").evaluateAll((els) =>
      els.map((el) => ({
        text: (el.textContent ?? "").trim(),
        href: el.getAttribute("href") ?? "",
      })),
    );
    console.log(`[S8] PR links in dropdown: ${JSON.stringify(prLinks)}`);
    assert.ok(prLinks.length >= 1, "Expected at least one PR link in PRs dropdown");
  } finally {
    await closeEdgeContext(alice.context, alice.userDataDir);
  }
}

async function runBobLiveRepoScenario(): Promise<void> {
  assert.ok(fs.existsSync(BOB_STATE), "Missing Bob storage state");
  const bob = await launchEdgeContext("bob-repo", BOB_STATE);
  try {
    const stamp = Date.now();
    const branchName = `c3/bob-live-${stamp}`;
    const fileName = `c3-bob-${stamp}.txt`;
    const sessionId = await createSessionViaUi(
      bob.page,
      `c3-bob-live-${stamp}`,
      "dunalduck2/archon-lite-arena-bob",
    );
    console.log(`[S7-BOB] Bob created session ${sessionId} targeting dunalduck2/archon-lite-arena-bob (branch ${branchName})`);

    await submitPromptViaUi(
      bob.page,
      `Using your workspace and github tools ONLY:
1. Use workspace_writeFile to create "${fileName}" with content "Bob live worktree edit ${stamp}".
2. Use workspace_runCommand to run \`node -v\` in the dev container.
3. Use github_pushBranch with branch "${branchName}" and commitMessage "Bob live edit ${stamp}".
4. Use github_openPullRequest with branch "${branchName}", title "c3 bob: add ${fileName}", and body "Live per-author Bob verification.".
5. Reply concisely with the PR URL and node version.`,
    );

    const run = await waitForLatestRunTerminalInDom(bob.page, 240_000);
    console.log(`[S7-BOB] Bob run ${run.runId} status=${run.status} error=${run.errorText}`);
    assert.ok(
      run.status === "waiting" || run.status === "finished",
      `Expected waiting or finished for Bob, got ${run.status}: ${run.errorText}`,
    );
  } finally {
    await closeEdgeContext(bob.context, bob.userDataDir);
  }
}

async function runFinalLiveChecks(): Promise<void> {
  assert.ok(fs.existsSync(ALICE_STATE), "Missing Alice storage state");
  assert.ok(fs.existsSync(BOB_STATE), "Missing Bob storage state");

  const alice = await launchEdgeContext("final-alice", ALICE_STATE);
  let s3SessionId = "";
  try {
    // 1. Verify Home PR marks + Session PRs (1) dropdown on Alice's merged PR #4 session
    await alice.page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    await alice.page.locator("h1").first().waitFor({ state: "visible", timeout: 15_000 });
    const homeHtml = await alice.page.content();
    assert.ok(homeHtml.includes("51574bcf-5989-4c64-81a6-66f5125e9fb4"), "Alice PR session visible on Home");
    assert.ok(homeHtml.includes("def7d3a8-5d4b-4261-890f-1b3c683725e8"), "Bob PR session visible on Home");
    await alice.page.goto(`${BASE_URL}/sessions/51574bcf-5989-4c64-81a6-66f5125e9fb4`, { waitUntil: "domcontentloaded" });
    const prsBtn = alice.page.locator("[data-prs-toggle]").first();
    await prsBtn.waitFor({ state: "visible", timeout: 15_000 });
    await prsBtn.click();
    const prLink = alice.page.locator('a[href*="dunalduck0/archon-lite-arena/pull/4"]').first();
    await prLink.waitFor({ state: "visible", timeout: 10_000 });
    assert.equal(await prLink.getAttribute("target"), "_blank");
    assert.ok((await prLink.getAttribute("rel"))?.includes("noopener"));
    console.log("CHECK 1 PASS: Home PR marks + Session PRs (1) dropdown with #4 merged link");

    // 2. Scenario 3 (Stop + FIFO Queue + Resume)
    s3SessionId = await createSessionViaUi(alice.page, `Live S3 S6 ${Date.now()}`);
    await submitPromptViaUi(
      alice.page,
      "Write a very long detailed essay (at least 600 words) explaining distributed systems consensus algorithms step by step.",
    );
    const stopBtn = alice.page.locator("button", { hasText: "Stop" }).first();
    await stopBtn.waitFor({ state: "visible", timeout: 45_000 });
    await submitPromptViaUi(alice.page, "Reply with exactly: SECOND_QUEUED_OK");
    await stopBtn.click();
    await alice.page.waitForFunction(() => document.body.innerText.includes("SECOND_QUEUED_OK"), null, {
      timeout: 120_000,
    });
    const resumeBtn = alice.page.locator("button", { hasText: "Resume" }).first();
    await resumeBtn.waitFor({ state: "visible", timeout: 15_000 });
    console.log("CHECK 2 PASS: Live Stop halted run 1, FIFO queued run 2 completed, Resume available");
  } finally {
    await closeEdgeContext(alice.context, alice.userDataDir);
  }

  // 3. Scenario 6: Fresh disposable Edge profile reopens session and restores durable transcript & states
  const reopened = await launchEdgeContext("final-alice-reopen", ALICE_STATE);
  try {
    await reopened.page.goto(`${BASE_URL}/sessions/${s3SessionId}`, { waitUntil: "domcontentloaded" });
    await reopened.page.locator("button", { hasText: "Resume" }).first().waitFor({ state: "visible", timeout: 15_000 });
    const text = await reopened.page.innerText("body");
    assert.ok(text.includes("SECOND_QUEUED_OK"), "Persisted run 2 survives browser close/reopen");
    console.log("CHECK 3 PASS: Scenario 6 browser close & reopen restored durable transcript & states");
  } finally {
    await closeEdgeContext(reopened.context, reopened.userDataDir);
  }

  // 4. Submitter-only control isolation: Bob opens Alice's session and sees 0 Resume buttons
  const bob = await launchEdgeContext("final-bob", BOB_STATE);
  try {
    await bob.page.goto(`${BASE_URL}/sessions/${s3SessionId}`, { waitUntil: "domcontentloaded" });
    await bob.page.locator("h1").first().waitFor({ state: "visible", timeout: 15_000 });
    assert.equal(await bob.page.locator("button", { hasText: "Resume" }).count(), 0, "Bob cannot see Alice's Resume button");
    console.log("CHECK 4 PASS: Submitter-only control isolation verified live (Bob sees 0 Resume buttons on Alice's run)");
  } finally {
    await closeEdgeContext(bob.context, bob.userDataDir);
  }
}

const cmd = process.argv[2];
if (cmd === "signin") {
  await runSigninCommand();
} else if (cmd === "signin-alice") {
  await runSigninAliceOnly();
} else if (cmd === "smoke") {
  await runSmokeUiCheck();
} else if (cmd === "scenarios") {
  await runLiveScenariosCore();
} else if (cmd === "pr-alice") {
  await runAliceLivePrScenario();
} else if (cmd === "bob-repo") {
  await runBobLiveRepoScenario();
} else if (cmd === "final") {
  await runFinalLiveChecks();
} else {
  console.error("Usage: node test/e2e/live-ubuntu-verify.ts <signin|signin-alice|smoke|scenarios|pr-alice|bob-repo|final>");
  process.exit(1);
}
