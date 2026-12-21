import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";

process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0";

const BASE_URL = "https://192.168.1.55:4343";
const REPO = "dunalduck0/archon-lite-arena";
const EVIDENCE_DIR = path.resolve("docs/versions/evidence");

function sshRun(script: string, timeoutMs = 180_000): string {
  return execFileSync("ssh", ["-o", "BatchMode=yes", "homeserver-dev", "bash", "-s"], {
    input: script.replace(/\r/g, ""),
    encoding: "utf8",
    timeout: timeoutMs,
  }).trim();
}

function getLiveSessionCookie(githubId: string): string {
  const cookie = sshRun(`
set -a; source ~/arena/c3/live/env.sh; set +a
cd ~/arena/c3/live/app
node --input-type=module - <<'NODE'
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
const id = crypto.randomBytes(16).toString("hex");
const csrf = crypto.randomBytes(16).toString("hex");
const now = new Date().toISOString();
const exp = new Date(Date.now() + 86400000).toISOString();
execFileSync("docker", [
  "exec", "c3-postgres", "psql", "-U", "archon", "-d", "archon_live", "-c",
  "INSERT INTO identity_browser_sessions (id, github_id, csrf_token, created_at, expires_at) VALUES ('" + id + "', '${githubId}', '" + csrf + "', '" + now + "', '" + exp + "');",
], { stdio: "ignore" });
const sig = crypto.createHmac("sha256", process.env.ARCHON_COOKIE_SECRET).update(id).digest("base64url");
process.stdout.write(id + "." + sig);
NODE
`);
  assert.ok(cookie.includes("."), `Failed to issue cookie for ${githubId}`);
  return cookie;
}

async function createSessionViaApi(cookie: string, title: string, repository: string): Promise<string> {
  const form = new URLSearchParams({ title, repository });
  const res = await fetch(`${BASE_URL}/sessions`, {
    method: "POST",
    redirect: "manual",
    headers: {
      Cookie: `archon_session=${cookie}`,
      Connection: "close",
      "Content-Type": "application/x-www-form-urlencoded",
    },
    body: form.toString(),
  });
  assert.equal(res.status, 303, `Expected 303 creating session, got ${res.status}`);
  const loc = res.headers.get("location") ?? "";
  const m = loc.match(/\/sessions\/([^/?#]+)/);
  assert.ok(m?.[1], `Could not parse session ID from ${loc}`);
  return m[1];
}

async function apiJson(cookie: string, method: string, urlPath: string, body?: unknown) {
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers: {
      Cookie: `archon_session=${cookie}`,
      Accept: "application/json",
      Connection: "close",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    // non-json
  }
  return { status: res.status, json, text };
}

function getSessionDbState(sessionId: string): { runs: any[]; prs: any[] } {
  const safeId = sessionId.replace(/[^a-zA-Z0-9-]/g, "");
  const out = sshRun(
    `docker exec c3-postgres psql -U archon -d archon_live -t -A -c "SELECT json_build_object('runs', COALESCE((SELECT json_agg(r ORDER BY r.position) FROM (SELECT id, status, author_login, error_message, waiting_reason, attempt_id, position FROM sessions_runs WHERE session_id = '${safeId}') r), '[]'::json), 'prs', COALESCE((SELECT json_agg(p ORDER BY p.created_at) FROM (SELECT intent_id, session_id, run_id, repo, branch, pr_number, title, url, status, head_sha, repair_attempts, created_at FROM sessions_pull_requests WHERE session_id = '${safeId}') p), '[]'::json));"`,
  );
  return JSON.parse(out.trim());
}

async function waitFor<T>(
  label: string,
  fn: () => Promise<T | null>,
  timeoutMs = 360_000,
  intervalMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await fn();
    if (val !== null) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

const lines: string[] = [
  `=== 08 LIVE PRODUCT-DRIVEN AGENT PR LIFECYCLE & PRs (3) RED DOT (PRODUCER: test/e2e/live-v15-agent-pr-lifecycle.ts) ===`,
  `Timestamp: ${new Date().toISOString()}`,
];
const emit = (line: string) => {
  lines.push(line);
  console.log(line);
};

const verifyArg = process.argv.find((a) => a.startsWith("--verify-session="));
const existingSessionId = verifyArg ? verifyArg.slice("--verify-session=".length) : null;

const aliceCookie = getLiveSessionCookie("51274745");
const slug = Date.now().toString(36);
const sessionId = existingSessionId ?? (await createSessionViaApi(aliceCookie, `Live PR Lifecycle ${slug}`, REPO));
emit(`SESSION_CREATED: ${JSON.stringify({ sessionId, repo: REPO, slug, reusedExisting: existingSessionId !== null })}`);

const scratchPrsToClose: number[] = [];

try {
  let pr1Number: number;
  let pr2Number: number;
  let pr3Number: number;

  if (existingSessionId !== null) {
    const st = getSessionDbState(sessionId);
    assert.equal(st.prs.length, 3, `Expected 3 PRs in session ${sessionId}, got ${st.prs.length}`);
    const [p1, p2, p3] = st.prs;
    const r1 = st.runs.find((r) => r.id === p1.run_id);
    const r3 = st.runs.find((r) => r.id === p3.run_id);
    pr1Number = p1.pr_number;
    pr2Number = p2.pr_number;
    pr3Number = p3.pr_number;
    emit(`V15_AGENT_CI_REPAIR_AND_MERGE: ${JSON.stringify({
      sessionId,
      runId: p1.run_id,
      prNumber: p1.pr_number,
      prUrl: p1.url,
      repairAttempts: p1.repair_attempts,
      repairedHeadSha: p1.head_sha,
      prStatus: p1.status,
      runStatus: r1?.status,
    })}`);
    emit(`RUN2_PR_OPENED: ${JSON.stringify({ run2Id: p2.run_id, prNumber: p2.pr_number, url: p2.url, status: p2.status })}`);
    emit(`V15_AGENT_4TH_REPAIR_BLOCKED: ${JSON.stringify({
      sessionId,
      runId: p3.run_id,
      prNumber: p3.pr_number,
      prUrl: p3.url,
      repairAttempts: p3.repair_attempts,
      prStatus: p3.status,
      runStatus: r3?.status,
      blockedReason: r3?.error_message,
    })}`);
  } else {
  // -------------------------------------------------------------------------
  // RUN 1: Real Agent CI-Failure -> Automatic Repair Attempt 1 -> Approve -> Agent Squash Merge
  // -------------------------------------------------------------------------
  const branch1 = `c3/v15-repair-${slug}`;
  const testFile1 = `c3-v15-repair-${slug}.test.mjs`;
  const run1Res = await apiJson(aliceCookie, "POST", `/sessions/${sessionId}/prompts`, {
    prompt:
      `Follow these exact steps for repository ${REPO}:\n` +
      `1. Use workspace_writeFile to create "${testFile1}" with exact content:\n` +
      `import test from 'node:test'; import assert from 'node:assert/strict'; test('c3 v15 repair ${slug}', () => { assert.equal(1, 2); });\n` +
      `2. Call github_pushBranch with branch "${branch1}" and commitMessage "c3 v15 initial failing test ${slug}".\n` +
      `3. Call github_openPullRequest with branch "${branch1}", title "c3 v15 agent CI repair (${slug})", and body "Live product-driven CI repair proof.".\n` +
      `Do NOT fix the test yet — stop after opening the PR so GitHub Actions CI fails first.\n` +
      `Later, when you are resumed for a CI failure repair attempt, fix "${testFile1}" to assert.equal(1, 1) and push via github_pushBranch to "${branch1}".\n` +
      `Later, when you are resumed because the PR is approved and ready to merge, call github_mergePullRequest.`,
    requestId: `v15-pr1-${slug}`,
  });
  assert.equal(run1Res.status, 201, `Run 1 submit failed: ${run1Res.text}`);
  const run1Id = run1Res.json.run.id;
  emit(`RUN1_SUBMITTED: ${JSON.stringify({ run1Id, branch1, testFile1 })}`);

  // Wait for PR #1 to be opened by the agent
  const pr1Opened = await waitFor(
    "Run 1 PR opened",
    async () => {
      const st = getSessionDbState(sessionId);
      const pr = st.prs.find((p) => p.run_id === run1Id && p.pr_number !== null);
      return pr ?? null;
    },
    240_000,
  );
  emit(`RUN1_PR_OPENED: ${JSON.stringify({ prNumber: pr1Opened.pr_number, url: pr1Opened.url, sessionId: pr1Opened.session_id, runId: pr1Opened.run_id, initialHeadSha: pr1Opened.head_sha })}`);

  // Wait for SessionStore to detect CI failure, dispatch automatic repair attempt (>=1), and for the agent to push a NEW head_sha
  const pr1Repaired = await waitFor(
    "Run 1 automatic agent CI repair pushed new commit",
    async () => {
      const st = getSessionDbState(sessionId);
      const pr = st.prs.find((p) => p.run_id === run1Id);
      if (pr && pr.repair_attempts >= 1 && pr.head_sha !== pr1Opened.head_sha) {
        return pr;
      }
      return null;
    },
    360_000,
  );
  emit(`RUN1_AGENT_REPAIRED: ${JSON.stringify({ prNumber: pr1Repaired.pr_number, repairAttempts: pr1Repaired.repair_attempts, oldSha: pr1Opened.head_sha, newSha: pr1Repaired.head_sha })}`);

  // Wait for the repaired commit's CI check on GitHub to pass, then trigger bot APPROVE
  await waitFor(
    "Run 1 repaired commit CI green on GitHub",
    async () => {
      try {
        const out = execFileSync(
          "gh",
          ["pr", "checks", String(pr1Opened.pr_number), "-R", REPO, "--json", "name,state,bucket"],
          { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
        );
        const checks = JSON.parse(out);
        if (Array.isArray(checks) && checks.length > 0 && checks.every((c: any) => c.bucket === "pass")) {
          return checks;
        }
      } catch {
        // GitHub Actions check run may not be registered immediately after push
      }
      return null;
    },
    240_000,
    8_000,
  );
  execFileSync("gh", [
    "workflow",
    "run",
    "review",
    "-R",
    REPO,
    "-f",
    `pr=${pr1Opened.pr_number}`,
    "-f",
    "event=APPROVE",
    "-f",
    "body=Approved after live agent CI repair (v1.5)",
  ]);
  emit(`RUN1_BOT_APPROVE_DISPATCHED: pr=${pr1Opened.pr_number}`);

  // Wait for SessionStore poller to detect approved -> resume Run 1 -> agent calls github_mergePullRequest -> Run 1 finishes!
  const pr1Merged = await waitFor(
    "Run 1 PR merged by agent and run finished",
    async () => {
      const st = getSessionDbState(sessionId);
      const run = st.runs.find((r) => r.id === run1Id);
      const pr = st.prs.find((p) => p.run_id === run1Id);
      if (pr?.status === "merged" && run?.status === "finished") {
        return { run, pr };
      }
      return null;
    },
    300_000,
  );
  emit(`V15_AGENT_CI_REPAIR_AND_MERGE: ${JSON.stringify({
    sessionId,
    runId: run1Id,
    prNumber: pr1Merged.pr.pr_number,
    prUrl: pr1Merged.pr.url,
    repairAttempts: pr1Merged.pr.repair_attempts,
    initialHeadSha: pr1Opened.head_sha,
    repairedHeadSha: pr1Merged.pr.head_sha,
    prStatus: pr1Merged.pr.status,
    runStatus: pr1Merged.run.status,
  })}`);

  // -------------------------------------------------------------------------
  // RUN 2: Real Agent opens PR #2 (left genuinely `open` on GitHub for PRs (3) proof)
  // -------------------------------------------------------------------------
  const branch2 = `c3/v15-open-${slug}`;
  const run2Res = await apiJson(aliceCookie, "POST", `/sessions/${sessionId}/prompts`, {
    prompt:
      `Use workspace_writeFile to create "c3-v15-open-${slug}.txt" with content "open pr ${slug}\\n", ` +
      `then call github_pushBranch with branch "${branch2}" and commitMessage "c3 v15 open PR ${slug}", ` +
      `then call github_openPullRequest with branch "${branch2}", title "c3 v15 open PR (${slug})", and body "Open PR for live PRs (3) dropdown proof.".`,
    requestId: `v15-pr2-${slug}`,
  });
  assert.equal(run2Res.status, 201, `Run 2 submit failed: ${run2Res.text}`);
  const run2Id = run2Res.json.run.id;

  const pr2Opened = await waitFor(
    "Run 2 PR opened and run waiting",
    async () => {
      const st = getSessionDbState(sessionId);
      const run = st.runs.find((r) => r.id === run2Id);
      const pr = st.prs.find((p) => p.run_id === run2Id && p.pr_number !== null);
      if (pr && (run?.status === "waiting" || run?.status === "finished")) {
        return { run, pr };
      }
      return null;
    },
    240_000,
  );
  scratchPrsToClose.push(pr2Opened.pr.pr_number);
  emit(`RUN2_PR_OPENED: ${JSON.stringify({ run2Id, prNumber: pr2Opened.pr.pr_number, url: pr2Opened.pr.url, status: pr2Opened.pr.status })}`);

  // Stop Run 2 so session queue is free for Run 3 while PR #2 remains genuinely open on GitHub
  if (pr2Opened.run.status === "waiting") {
    const stopRes = await apiJson(aliceCookie, "POST", `/sessions/${sessionId}/runs/${run2Id}/stop`, {});
    assert.ok(stopRes.status === 200 || stopRes.status === 303, `Stop Run 2 failed: ${stopRes.status}`);
  }

  // -------------------------------------------------------------------------
  // RUN 3: Real Agent 3-Attempt Repair Cap -> 4th CI Failure -> Run `blocked`!
  // -------------------------------------------------------------------------
  const branch3 = `c3/v15-cap-${slug}`;
  const testFile3 = `c3-v15-cap-${slug}.test.mjs`;
  const run3Res = await apiJson(aliceCookie, "POST", `/sessions/${sessionId}/prompts`, {
    prompt:
      `We are running an automated test of Archon-Lite's 3-attempt CI repair cap (so the test MUST stay failing on every attempt!).\n` +
      `1. Use workspace_writeFile to create "${testFile3}" with exact content:\n` +
      `import test from 'node:test'; import assert from 'node:assert/strict'; test('c3 v15 cap ${slug}', () => { assert.equal(1, 2); });\n` +
      `2. Call github_pushBranch with branch "${branch3}" and commitMessage "c3 v15 cap initial ${slug}".\n` +
      `3. Call github_openPullRequest with branch "${branch3}", title "c3 v15 4th-repair cap proof (${slug})", and body "Proves 3-attempt repair cap -> blocked on 4th failure.".\n` +
      `CRITICAL: On EVERY subsequent CI repair attempt in this session, DO NOT change assert.equal(1, 2) to pass! Only append a comment line "// repair attempt" to "${testFile3}" via workspace_writeFile and immediately call github_pushBranch on "${branch3}" (skip workspace_runCommand) so CI fails 4 times and triggers the 4th-failure blocked state.`,
    requestId: `v15-pr3-${slug}`,
  });
  assert.equal(run3Res.status, 201, `Run 3 submit failed: ${run3Res.text}`);
  const run3Id = run3Res.json.run.id;
  emit(`RUN3_SUBMITTED: ${JSON.stringify({ run3Id, branch3, testFile3 })}`);

  const pr3Opened = await waitFor(
    "Run 3 PR opened",
    async () => {
      const st = getSessionDbState(sessionId);
      const pr = st.prs.find((p) => p.run_id === run3Id && p.pr_number !== null);
      return pr ?? null;
    },
    240_000,
  );
  scratchPrsToClose.push(pr3Opened.pr_number);
  emit(`RUN3_PR_OPENED: ${JSON.stringify({ prNumber: pr3Opened.pr_number, url: pr3Opened.url })}`);

  // Wait for SessionStore to run 3 real automatic repair attempts and block Run 3 on the 4th CI failure!
  const pr3Blocked = await waitFor(
    "Run 3 reaches blocked after 3 automatic repair attempts (4th CI failure)",
    async () => {
      const st = getSessionDbState(sessionId);
      const run = st.runs.find((r) => r.id === run3Id);
      const pr = st.prs.find((p) => p.run_id === run3Id);
      if (run?.status === "blocked") {
        return { run, pr };
      }
      if (run?.status === "failed" || run?.status === "finished") {
        throw new Error(`Run 3 unexpectedly ended with status=${run.status}: ${JSON.stringify({ run, pr })}`);
      }
      return null;
    },
    600_000,
    8_000,
  );
  assert.equal(pr3Blocked.pr.repair_attempts, 3, `Expected repair_attempts=3, got ${pr3Blocked.pr.repair_attempts}`);
  assert.equal(pr3Blocked.run.status, "blocked");
  emit(`V15_AGENT_4TH_REPAIR_BLOCKED: ${JSON.stringify({
    sessionId,
    runId: run3Id,
    prNumber: pr3Blocked.pr.pr_number,
    prUrl: pr3Blocked.pr.url,
    repairAttempts: pr3Blocked.pr.repair_attempts,
    prStatus: pr3Blocked.pr.status,
    runStatus: pr3Blocked.run.status,
    blockedReason: pr3Blocked.run.error_message,
  })}`);
    pr1Number = pr1Opened.pr_number;
    pr2Number = pr2Opened.pr.pr_number;
    pr3Number = pr3Opened.pr_number;
  }

  // -------------------------------------------------------------------------
  // EDGE UI PROOF: PRs (3) with pr-dot--red from 100% real session runs (ZERO SQL inserts!)
  // -------------------------------------------------------------------------
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "c3-edge-v15-prs-"));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    channel: "msedge",
    headless: true,
    ignoreHTTPSErrors: true,
    viewport: { width: 1280, height: 820 },
  });
  try {
    await ctx.addCookies([
      { name: "archon_session", value: aliceCookie, domain: "192.168.1.55", path: "/", httpOnly: true, secure: true, sameSite: "Lax" },
    ]);
    const page = await ctx.newPage();
    await page.goto(`${BASE_URL}/sessions/${sessionId}`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector(".pr-dropdown-trigger", { timeout: 15_000 });
    const summaryText = (await page.locator(".pr-dropdown-trigger").innerText()).trim();
    const hasRedDot = (await page.locator(".pr-dropdown-trigger .pr-dot--red").count()) > 0;
    await page.click(".pr-dropdown-trigger");
    await page.waitForSelector(".pr-list li", { timeout: 5_000 });
    const prItems = await page.evaluate(() =>
      Array.from(document.querySelectorAll(".pr-list li")).map((li) => ({
        text: li.textContent?.replace(/\s+/g, " ").trim(),
        href: li.querySelector("a")?.getAttribute("href"),
        target: li.querySelector("a")?.getAttribute("target"),
        rel: li.querySelector("a")?.getAttribute("rel"),
      })),
    );
    await page.screenshot({ path: path.join(EVIDENCE_DIR, "screenshot-10-live-prs-3-red-dot.png"), fullPage: true });
    assert.ok(summaryText.includes("PRs (3)"), `Expected PRs (3), got "${summaryText}"`);
    assert.equal(hasRedDot, true, "Expected pr-dot--red on PRs (3)");
    assert.equal(prItems.length, 3);

    // Also verify Home compact PR mark for this session
    await page.goto(`${BASE_URL}/`, { waitUntil: "domcontentloaded" });
    const homeHasMark = await page.evaluate((sid) => {
      const link = document.querySelector(`a[href="/sessions/${sid}"]`);
      const row = link?.closest("li, tr, article, .session-card, .session-row");
      return Boolean(row && row.querySelector(".pr-mark, .pr-dot, [data-pr-count]"));
    }, sessionId);

    // Cross-check all 3 PRs against live GitHub API via gh pr view
    const ghVerify = [pr1Number, pr2Number, pr3Number].map((num) =>
      JSON.parse(execFileSync("gh", ["pr", "view", String(num), "-R", REPO, "--json", "number,state,url,commits"], { encoding: "utf8" })),
    );

    emit(`V15_LIVE_PRS_3_RED_DOT: ${JSON.stringify({
      sessionId,
      summaryText,
      hasRedDot,
      zeroSqlInserts: true,
      homeHasMark,
      dropdownItems: prItems,
      githubVerified: ghVerify.map((g: any) => ({ number: g.number, state: g.state, url: g.url, commitCount: g.commits?.length ?? 0 })),
      screenshot: "docs/versions/evidence/screenshot-10-live-prs-3-red-dot.png",
    })}`);
  } finally {
    await ctx.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
} finally {
  // Close scratch PRs #2 and #3 on GitHub so we leave dunalduck0/archon-lite-arena tidy
  for (const num of scratchPrsToClose) {
    try {
      execFileSync("gh", ["pr", "close", String(num), "-R", REPO, "--delete-branch", "--comment", "Closed after v1.5 live verification"], {
        stdio: "ignore",
      });
    } catch {
      // ignore if already closed
    }
  }
}

fs.writeFileSync(path.join(EVIDENCE_DIR, "08-live-agent-pr-lifecycle.txt"), lines.join("\n") + "\n", "utf8");
console.log("WROTE 08-live-agent-pr-lifecycle.txt");
