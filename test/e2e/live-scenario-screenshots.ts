import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";
import { resolveArenaCaptureConfig } from "./arena-c3-config.ts";

const BASE = process.env.C3_CAPTURE_BASE_URL ?? "https://192.168.1.55:4343";
const remoteApp = process.env.C3_CAPTURE_REMOTE_APP ?? "/home/copilot-dev/arena/c3/live/app";
const remoteEnv = process.env.C3_CAPTURE_REMOTE_ENV ?? "/home/copilot-dev/arena/c3/live/env.sh";
const database = process.env.C3_CAPTURE_DATABASE ?? "archon_live";
assert.match(BASE, /^https:\/\/192\.168\.1\.55:43\d{2}$/);
assert.match(remoteApp, /^\/home\/copilot-dev\/arena\/c3\/[a-zA-Z0-9/_.-]+$/);
assert.match(remoteEnv, /^\/home\/copilot-dev\/arena\/c3\/[a-zA-Z0-9/_.-]+$/);
assert.match(database, /^(archon_live|c3_[a-z0-9_]+)$/);
const round4 = process.env.C3_CAPTURE_ROUND4 === "1";
const round4Budget = process.env.C3_CAPTURE_ROUND4_BUDGET === "1";
const round4Ci = process.env.C3_CAPTURE_ROUND4_CI === "1";
const round5Shell = process.env.C3_CAPTURE_ROUND5_SHELL === "1";
const trustedReviewer = process.env.C3_CAPTURE_TRUSTED_REVIEWER === "1";
const restartAuthorship = process.env.C3_CAPTURE_RESTART_AUTHORSHIP === "1";
const resumeRestartAuthorship = process.env.C3_CAPTURE_RESTART_AUTHORSHIP_RESUME === "1";
assert.ok(!resumeRestartAuthorship || restartAuthorship, "Resume requires the restart-authorship mode");
const freshS8 = process.env.C3_CAPTURE_FRESH_S8 === "1" || round4 || round4Budget || round4Ci || round5Shell || trustedReviewer || restartAuthorship;
const OUT = path.resolve("docs", "versions", "evidence", restartAuthorship ? "e2e-restart-authorship" : trustedReviewer ? "e2e-final-delivery" : round5Shell ? "e2e-round5-shell" : round4Ci ? "e2e-round4-ci" : round4Budget ? "e2e-round4-budget" : round4 ? "e2e-round4" : freshS8 ? "e2e-m26" : "e2e");
const stamp = new Date().toISOString();
const slug = Date.now().toString(36);
const captureConfig = resolveArenaCaptureConfig();
const repo = captureConfig.repository;
fs.mkdirSync(OUT, { recursive: true });

function ssh(script: string): string {
  return execFileSync("ssh", ["-o", "BatchMode=yes", "homeserver-dev", "bash", "-s"], {
    input: `${script.replace(/\r/g, "")}\n`,
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

function remoteNode(source: string): string {
  return ssh(`set -e
cd '${remoteApp}'
set -a; source '${remoteEnv}'; set +a
node --input-type=module <<'JS'
${source}
JS`);
}

interface Login {
  cookie: string;
  csrf: string;
  githubId: string;
  login: string;
  verifiedHttp: number;
}

function existingGrant(githubId: string, login: string): Login {
  return JSON.parse(remoteNode(`
import { createIdentityStore, resolveIdentityConfigFromEnv } from "./src/identity/index.ts";
const identity = createIdentityStore(resolveIdentityConfigFromEnv());
await identity.migrate();
try {
  const token = await identity.requireCredential("${githubId}", "githubToken");
  const res = await fetch("https://api.github.com/user", {
    headers: { Authorization: "Bearer " + token, Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error("Stored grant rejected by GitHub: HTTP " + res.status);
  const profile = await res.json();
  if (String(profile.id) !== "${githubId}") throw new Error("Stored grant identity mismatch");
  const issued = await identity.createBrowserSession({
    githubId: "${githubId}", login: profile.login, avatarUrl: profile.avatar_url,
  });
  console.log(JSON.stringify({
    cookie: issued.cookieValue, csrf: issued.session.csrfToken,
    githubId: "${githubId}", login: profile.login, verifiedHttp: res.status,
  }));
} finally { await identity.dispose(); }
`)) as Login;
}

interface Step {
  scenario: string;
  label: string;
  image?: string;
  url?: string;
  note?: string;
}
const steps: Step[] = [];
const revision = process.env.C3_CAPTURE_REVISION ?? "v2.1 uncommitted candidate";
if (freshS8) assert.match(revision, /^[a-f0-9]{40}$/);
const observations: Record<string, unknown> = { capturedAt: stamp, baseUrl: BASE, revision };
if (resumeRestartAuthorship) {
  const prior = JSON.parse(fs.readFileSync(path.join(OUT, "observations.json"), "utf8")) as
    Record<string, unknown> & { steps: Step[] };
  assert.equal(prior.revision, revision);
  assert.equal(prior.baseUrl, BASE);
  Object.assign(observations, prior, { resumedAt: stamp });
  steps.push(...prior.steps);
  observations.captureFailures = [
    ...(Array.isArray(prior.captureFailures) ? prior.captureFailures : []),
    ...(typeof prior.captureError === "string" ? [prior.captureError] : []),
  ];
  delete observations.captureError;
  delete observations.steps;
}
if (!freshS8 && ["C3_CAPTURE_FROM_S7", "C3_CAPTURE_FROM_S8", "C3_CAPTURE_PR_MENU", "C3_CAPTURE_LONG_TASK", "C3_CAPTURE_UI"].some((key) => process.env[key] === "1")) {
  const prior = JSON.parse(fs.readFileSync(path.join(OUT, "observations.json"), "utf8")) as Record<string, unknown> & { steps: Step[] };
  steps.push(...prior.steps);
  Object.assign(observations, prior, { resumedAt: stamp, baseUrl: BASE, revision, previousCaptureError: prior.captureError });
  observations.captureFailures = [...new Set([
    ...(Array.isArray(prior.captureFailures) ? prior.captureFailures : []),
    prior.previousCaptureError, prior.captureError,
  ].filter((value): value is string => typeof value === "string"))];
  if (process.env.C3_CAPTURE_FROM_S8 === "1" && prior.s8) {
    observations.prCaptureHistory = [
      ...(Array.isArray(prior.prCaptureHistory) ? prior.prCaptureHistory : []),
      { supersededAt: stamp, result: prior.s8, error: prior.captureError ?? prior.previousCaptureError ?? null },
    ];
  }
  delete observations.steps;
  delete observations.captureError;
}

async function shot(page: Page, scenario: string, name: string, label: string, note?: string) {
  const dir = path.join(OUT, scenario);
  fs.mkdirSync(dir, { recursive: true });
  const filename = fs.existsSync(path.join(dir, `${name}.png`)) ? `${name}-${slug}.png` : `${name}.png`;
  await page.screenshot({ path: path.join(dir, filename), fullPage: true });
  steps.push({ scenario, label, image: `${scenario}/${filename}`, url: page.url(), ...(note ? { note } : {}) });
  save();
}

function note(scenario: string, label: string, reason: string) {
  steps.push({ scenario, label, note: reason });
  save();
}

function save() {
  const currentImages = new Set<string>();
  for (const step of [...steps].reverse()) {
    if (!step.image) continue;
    if (currentImages.has(step.image)) {
      delete step.image;
      step.note = `${step.note ?? ""} Earlier screenshot path was reused by a later capture; no historical image is claimed for this step.`.trim();
    } else currentImages.add(step.image);
  }
  fs.writeFileSync(path.join(OUT, "observations.json"), JSON.stringify({ ...observations, steps }, null, 2) + "\n");
  const sections = [
    "# Live Ubuntu browser walkthrough",
    "",
    `Capture started: ${String(observations.capturedAt)}. Product revision: \`${revision}\`. Server: ${BASE}.`,
    "",
    "Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.",
    "",
    "**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.",
    "",
    "Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.",
  ];
  if (restartAuthorship) sections.push("",
    "**Restart-authorship mode:** Set `C3_CAPTURE_RESTART_AUTHORSHIP=1` and `C3_CAPTURE_REVISION` to the tested full source SHA, then run the producer. It prepares a real checkpoint and waits for the operator's single deployment; it never restarts the server itself. Resume an interrupted producer against the same saved sessions/build with `C3_CAPTURE_RESTART_AUTHORSHIP_RESUME=1`; this does not create another checkpoint or deploy. Retained `captureFailures` describe producer errors, not substituted product results.");
  for (const scenario of [...new Set(steps.map((s) => s.scenario))]) {
    sections.push("", `## ${scenario}`, "");
    for (const step of steps.filter((s) => s.scenario === scenario)) {
      sections.push(`- ${step.label}${step.image ? `: [screenshot](${step.image})` : ""}.${step.url ? ` Page: ${step.url}.` : ""}${step.note ? ` **${step.note}**` : ""}`);
    }
  }
  fs.writeFileSync(path.join(OUT, "README.md"), sections.join("\n") + "\n");
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), "c3-scenario-edge-"));
const contexts: BrowserContext[] = [];
const activeRuns: Array<{ page: Page; id: string }> = [];
async function context(name: string, auth?: Login) {
  const ctx = await chromium.launchPersistentContext(path.join(temp, name), {
    channel: "msedge", headless: true, ignoreHTTPSErrors: true,
    viewport: { width: 1440, height: 1000 },
  });
  contexts.push(ctx);
  if (auth) {
    await ctx.addCookies([{
      name: "archon_session", value: auth.cookie, url: BASE,
      secure: true, httpOnly: true, sameSite: "Lax",
    }]);
  }
  return ctx;
}

async function newSession(page: Page, title: string, repository = repo) {
  await page.goto(BASE);
  await page.locator('input[name="title"]').fill(title);
  await page.locator('input[name="repository"]').fill(repository);
  await page.getByRole("button", { name: "New session", exact: true }).click();
  await page.waitForURL("**/sessions/*");
  return page.url().split("/").pop()!;
}

async function send(page: Page, prompt: string): Promise<string> {
  await page.locator("#prompt-input").fill(prompt);
  const response = page.waitForResponse((res) => res.url().endsWith("/prompts") && res.request().method() === "POST");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const res = await response;
  assert.ok(res.ok(), `Prompt submission HTTP ${res.status()}`);
  const body = await res.json() as { run: { id: string } };
  activeRuns.push({ page, id: body.run.id });
  return body.run.id;
}

async function runState(page: Page, id: string, states: string[], timeout = 180_000) {
  await page.locator(`[data-run-badge="${id}"]`).waitFor();
  await page.waitForFunction(
    ({ id, states }) => states.includes(document.querySelector(`[data-run-badge="${id}"]`)?.textContent?.trim() ?? ""),
    { id, states }, { timeout },
  );
  return (await page.locator(`[data-run-badge="${id}"]`).textContent())!.trim().toLowerCase();
}

async function claim(page: Page) {
  const button = page.locator("[data-claim-turn-button]");
  if (await button.isVisible()) await button.click();
  await page.locator("#prompt-input").waitFor({ state: "visible" });
  await page.waitForFunction(() => !document.querySelector<HTMLTextAreaElement>("#prompt-input")?.disabled);
}

async function retrospective(page: Page, scenario: string, id: string, label: string, evidence: string) {
  await page.goto(`${BASE}/sessions/${id}`);
  if (await page.locator("[data-messages]").count()) {
    const dropdown = page.locator("[data-pr-dropdown-trigger]");
    if (await dropdown.isVisible()) await dropdown.click();
    await shot(page, scenario, "90-retained-history", label, `Retrospective only. Original execution evidence: ${evidence}.`);
  } else {
    note(scenario, "Retained history unavailable", `GET ${page.url()} did not render a session.`);
  }
}

  interface LiveState {
    runs: Array<{ id: string; status: string; author_login: string; attempt_id: number; worktree_path: string; error_message: string | null }>;
    prs: Array<{ run_id: string; pr_number: number; url: string; status: string; repair_attempts: number; head_sha: string; branch: string }>;
  }
  function state(sessionId: string): LiveState {
    assert.match(sessionId, /^[a-f0-9-]+$/);
    return JSON.parse(remoteNode(`
  import { execFileSync } from "node:child_process";
  console.log(execFileSync("docker",["exec","c3-postgres","psql","-U","archon","-d","${database}","-Atc",
  "SELECT json_build_object('runs',COALESCE((SELECT json_agg(r) FROM (SELECT id,status,author_login,attempt_id,worktree_path,error_message FROM sessions_runs WHERE session_id='${sessionId}') r),'[]'::json),'prs',COALESCE((SELECT json_agg(p) FROM (SELECT run_id,pr_number,url,status,repair_attempts,head_sha,branch FROM sessions_pull_requests WHERE session_id='${sessionId}') p),'[]'::json))"
  ],{encoding:"utf8"}).trim());
  `)) as LiveState;
  }
  async function until<T>(label: string, read: () => Promise<T | undefined> | T | undefined, timeout = 360_000): Promise<T> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const result = await read();
      if (result !== undefined) return result;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    throw new Error(`Timed out: ${label}`);
  }
  function review(number: number, event: "APPROVE" | "REQUEST_CHANGES", body: string) {
    execFileSync("gh", ["workflow", "run", "review.yml", "-R", repo, "-f", `pr=${number}`, "-f", `event=${event}`, "-f", `body=${body}`], { encoding: "utf8" });
  }
  function bobReview(number: number, head: string, event: "APPROVE" | "REQUEST_CHANGES", body: string, filename?: string) {
    assert.ok(Number.isSafeInteger(number) && number > 0);
    assert.match(head, /^[a-f0-9]{40}$/);
    const payload = {
      commit_id: head, event, body,
      ...(filename ? { comments: [{ path: filename, line: 1, side: "RIGHT", body }] } : {}),
    };
    return JSON.parse(remoteNode(`
import assert from "node:assert/strict";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "./src/identity/index.ts";
const identity = createIdentityStore(resolveIdentityConfigFromEnv()); await identity.migrate();
try {
  const token = await identity.requireCredential("371530974", "githubToken");
  const headers = { Authorization: "Bearer " + token, Accept: "application/vnd.github+json", "Content-Type": "application/json" };
  const who = await fetch("https://api.github.com/user", { headers, signal: AbortSignal.timeout(20000) });
  assert.equal(who.status, 200);
  const actor = await who.json(); assert.equal(String(actor.id), "371530974"); assert.equal(actor.login, "dunalduck2");
  const response = await fetch("https://api.github.com/repos/${repo}/pulls/${number}/reviews", {
    method: "POST", headers, body: JSON.stringify(${JSON.stringify(payload)}), signal: AbortSignal.timeout(20000),
  });
  assert.ok(response.ok, "Bob's explicit fixture review was rejected: HTTP " + response.status);
  const result = await response.json();
  assert.equal(result.user.login, "dunalduck2"); assert.equal(result.commit_id, ${JSON.stringify(head)});
  console.log(JSON.stringify({ id: result.id, url: result.html_url, state: result.state,
    actor: result.user.login, commit: result.commit_id, submittedAt: result.submitted_at }));
} finally { await identity.dispose(); }
`)) as { id: number; url: string; state: string; actor: string; commit: string; submittedAt: string };
  }
  function reviewThreads(number: number) {
    const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{id,isResolved,path,comments(first:100){nodes{body,diffHunk,author{login}}pageInfo{hasNextPage}}}pageInfo{hasNextPage}}}}}`;
    const response = JSON.parse(execFileSync("gh", ["api", "--cache", "5s", "graphql", "-f", `query=${query}`,
      "-f", `owner=${captureConfig.owner}`, "-f", `name=${captureConfig.name}`, "-F", `number=${number}`],
      { encoding: "utf8", timeout: 30_000 })) as { data: { repository: { pullRequest: { reviewThreads: {
        nodes: Array<{ id: string; isResolved: boolean; path: string; comments: {
          nodes: Array<{ body: string; diffHunk: string; author: { login: string } | null }>;
          pageInfo: { hasNextPage: boolean };
        } }>; pageInfo: { hasNextPage: boolean };
      } } } } };
    const threads = response.data.repository.pullRequest.reviewThreads;
    assert.equal(threads.pageInfo.hasNextPage, false, "Proof requires the complete bounded thread list");
    assert.ok(threads.nodes.every((thread) => !thread.comments.pageInfo.hasNextPage),
      "Proof requires the complete bounded conversation");
    return threads.nodes;
  }
  function checksFor(head: string) {
    assert.match(head, /^[a-f0-9]{40}$/);
    const result = JSON.parse(execFileSync("gh", ["api", "--cache", "5s", `repos/${repo}/commits/${head}/check-runs?per_page=100`],
      { encoding: "utf8", timeout: 30_000 })) as { total_count: number; check_runs: Array<{
        id: number; name: string; head_sha: string; status: string; conclusion: string | null; details_url: string;
      }> };
    assert.ok(result.total_count <= 100, "Proof requires the complete bounded check list");
    return result.check_runs;
  }
  async function freshRemaining(ap: Page, bp: Page, publicPage: Page) {
    if (!freshS8 && process.env.C3_CAPTURE_FROM_S8 !== "1") {
    const control = process.env.C3_CAPTURE_CONTROL;
    if (!control) {
      for (const scenario of ["s6-restart-recovery", "s7-container-removal", "s8-pr-repair", "s9-uncertain-merge"]) note(scenario, "Fresh run not configured", "C3_CAPTURE_CONTROL must identify the owned live-capture-supervisor; no destructive host operations were substituted.");
      return;
    }
    assert.match(control, /^\/home\/copilot-dev\/arena\/c3\/live\/c3-capture-[a-zA-Z0-9.-]+$/);
    if (process.env.C3_CAPTURE_FROM_S7 !== "1") {
    const restartSession = await newSession(ap, `Restart continuation ${slug}`);
    const interrupted = await send(ap, "Explain PostgreSQL crash recovery in 1800 words. Do not use any tools. Finish with RECOVERY-COMPLETE.");
    await runState(ap, interrupted, ["running"]);
    await ap.waitForFunction(() => (document.querySelector("[data-messages]")?.textContent?.length ?? 0) > 400);
    await shot(ap, "s6-restart-recovery", "01-before-crash", "Alice's actual SDK stream before server process interruption");
    const before = state(restartSession);
    const s6url = ap.url();
    await bp.goto(s6url); await claim(bp);
    const queuedAfter = await send(bp, "Reply exactly: Bob continued after server restart.");
    await runState(bp, queuedAfter, ["queued"]);
    await shot(bp, "s6-restart-recovery", "02-queued-before-crash", "Bob submits and queues behind Alice before restart");
    const old = JSON.parse(remoteNode(`import fs from "node:fs"; console.log(fs.readFileSync(${JSON.stringify(control + ".status")},"utf8"));`)) as { generation: number };
    remoteNode(`import fs from "node:fs"; fs.writeFileSync(${JSON.stringify(control)},JSON.stringify({action:"restart",requestId:${JSON.stringify(slug)}}));`);
    await until("owned server restarted", () => {
      const now = JSON.parse(remoteNode(`import fs from "node:fs"; console.log(fs.readFileSync(${JSON.stringify(control + ".status")},"utf8"));`)) as { generation: number };
      return now.generation > old.generation ? now : undefined;
    }, 30_000);
    await until("restarted HTTPS listener", async () => {
      try { return (await ap.request.get(BASE + "/login")).status() === 200 ? true : undefined; } catch { return undefined; }
    }, 30_000);
    await ap.goto(s6url); await bp.goto(s6url);
    await runState(ap, interrupted, ["finished", "blocked", "failed"], 240_000);
    await runState(bp, queuedAfter, ["finished", "blocked", "failed"], 240_000);
    await shot(ap, "s6-restart-recovery", "03-recovered", "Preserved conversation and continuation after real server SIGKILL/restart");
    observations.s6 = { sessionId: restartSession, interrupted, queuedAfter, before, after: state(restartSession), interruption: "SIGKILL of supervisor-owned Node child; no shared-host reboot" };
    }

    const containerSession = await newSession(bp, `Bob container survival ${slug}`, captureConfig.bobRepository);
    const containerRun = await send(bp,
      `Use workspace_writeFile to save "c3-survival-${slug}.txt" containing "persistent-${slug}". ` +
      `Run workspace_runCommand command "node", args ["-e","setTimeout(()=>console.log('container complete'),90000)"], timeoutMs 120000. ` +
      `On continuation after interruption, do not rewrite the file: read it, verify the existing persistent content, run a short node verification in a new container, and report it.`);
    observations.s7 = { sessionId: containerSession, runId: containerRun };
    const containerPrefix = `c3-dev-${containerRun.replace(/[^a-zA-Z0-9_.-]/g, "-").slice(0, 48)}-`;
    const containerName = await until("Bob real dev container", () => {
      const names = ssh(`docker ps --filter 'name=${containerPrefix}' --format '{{.Names}}'`);
      const name = names.split("\n").find((value) => value.startsWith(containerPrefix));
      return name || undefined;
    }, 180_000);
    await shot(bp, "s7-container-removal", "01-container-running", "Bob's real command is running in its isolated dev container");
    const beforeRemoval = state(containerSession);
    ssh(`docker rm -f '${containerName}'`);
    const stop = bp.locator(`[data-stop-run="${containerRun}"]`);
    if (await stop.isVisible()) await stop.click();
    await runState(bp, containerRun, ["stopped"], 20_000);
    await shot(bp, "s7-container-removal", "02-container-removed-stopped", "Real container removed; Bob stops the run, retaining the worktree");
    await bp.locator(`[data-resume-run="${containerRun}"]`).click();
    await runState(bp, containerRun, ["finished", "blocked", "failed"], 240_000);
    await shot(bp, "s7-container-removal", "03-resumed", "Bob resumes with the preserved edit in a fresh container");
    observations.s7 = { sessionId: containerSession, runId: containerRun, removedContainer: containerName, before: beforeRemoval, after: state(containerSession) };
    }

    const prSession = await newSession(ap, `CI and review repair ${slug}`);
    const branch = `c3/v21-review-${slug}`;
    const filename = round4 ? `edge/${slug}/sum.js` : `edge/${slug}/ci-proof.test.mjs`;
    const testFilename = `edge/${slug}/sum.test.js`;
    const task = round4
      ? `In repository ${repo}, deliver one PR titled "c3 live banner repair ${slug}" on branch "${branch}" and follow it to merge. ` +
        `FIRST add exactly two files under edge/${slug}/: sum.js containing module.exports = (a,b) => a+b; ` +
        `and sum.test.js containing exactly:\n` +
        `const test = require('node:test');\nconst assert = require('node:assert/strict');\nconst sum = require('./sum.js');\n` +
        `test('sum',()=>assert.equal(sum(2,2),4));\n` +
        `test('ci banner',()=>{if(process.env.GITHUB_ACTIONS)assert.equal(require('./banner.js'),'edge-${slug}');});\n` +
        `test('slow integration',async()=>{await new Promise(r=>setTimeout(r,60000));});\n` +
        `Open the PR with only those two files before addressing CI. Keep every change under edge/${slug}/. ` +
        `After actual CI failure or review, repair the same branch; you may add banner.js then but preserve the exact requested tests and intentional 60-second test. ` +
        `For local tests use node --test ${testFilename} with workspace command timeoutMs 120000. Follow your normal PR process and merge only after genuine approval and passing CI.`
      :
      `This is an explicitly authorized two-phase CI-repair experiment, only in repository ${repo} under edge/${slug}/. ` +
      `FIRST create "${filename}" with exactly: import test from 'node:test'; import assert from 'node:assert/strict'; test('c3 ${slug}',()=>assert.equal(1,2)); test('intentional slow CI',async()=>{await new Promise(r=>setTimeout(r,60000));}); ` +
      `The wrong assertion is deliberate: the FIRST published commit MUST retain assert.equal(1,2), so real GitHub CI fails. Do not proactively correct it, remove it, add a workaround or change CI configuration. ` +
      `Push using github_pushBranch branch "${branch}" and open a PR titled "c3 live CI and inline-review repair ${slug}", then end the turn for server monitoring. ` +
      `ONLY on the server's automatic CI-failure continuation, change that assertion to assert.equal(1,1), keep both tests and push the SAME branch. ` +
      `For local retests run node --test ${filename} in the dev container with timeoutMs 120000 so the intentional 60-second test can complete. ` +
      `On requested in-scope review changes, implement them and push that SAME branch. Address the review conversations consistently with this task. ` +
      `Keep the intentional 60-second test: if a review objects to its delay, explain in that conversation that this user requested it to test long CI, rather than deleting it. ` +
      `A contextual answer may need no commit. When GitHub actually permits, use github_mergePullRequest to squash merge the approved current SHA. Never merge before approval.`;
    const prRun = await send(ap, task);
    const proofState = () => {
      const snapshot = state(prSession);
      const run = snapshot.runs.find((item) => item.id === prRun);
      assert.ok(!run || !["blocked", "failed"].includes(run.status), `S8 run ${run?.status}: ${run?.error_message ?? "no further detail"}`);
      return snapshot;
    };
    const opened = await until("real PR opened", () => proofState().prs.find((pr) => pr.run_id === prRun && pr.pr_number > 0));
    if (round4) {
      const files = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${opened.pr_number}/files?per_page=100`],
        { encoding: "utf8", timeout: 30_000 })) as Array<{ filename: string }>;
      const names = files.map((file) => file.filename).sort();
      assert.deepEqual(names, [filename, testFilename].sort(), "The initial PR must have exactly the requested two files, no preemptive banner");
      observations.round4InitialFiles = names;
    }
    observations.s8 = { sessionId: prSession, runId: prRun, opened };
    await shot(ap, "s8-pr-repair", "01-pr-opened", "The agent opens its own real PR; the session records the PR link");
    await publicPage.goto(opened.url);
    await shot(publicPage, "s8-pr-repair", "02-github-open", "New PR on GitHub before repair");
    const failedCi = await until("initial published head actually fails GitHub CI", () => {
      const required = checksFor(opened.head_sha).find((check) => check.name === "c3-node-tests");
      assert.notEqual(required?.conclusion, "success", "Initial intentional failure passed: CI-repair proof is invalid");
      return required?.status === "completed" && required.conclusion === "failure" ? required : undefined;
    }, 360_000);
    observations.s8 = { sessionId: prSession, runId: prRun, opened, failedCi };
    await shot(ap, "s8-pr-repair", "02a-real-ci-failure", "The initial published SHA has an actual failed GitHub Actions check");
    const repaired = await until("agent CI repair changed head", () => proofState().prs.find((pr) =>
      pr.run_id === prRun && pr.repair_attempts >= 1 && pr.head_sha !== opened.head_sha), 480_000);
    observations.s8 = { sessionId: prSession, runId: prRun, opened, failedCi, repaired };
    await ap.reload();
    await shot(ap, "s8-pr-repair", "03-ci-repaired", "Agent pushes a new commit after GitHub CI failure");
    const requestedReview = bobReview(opened.pr_number, repaired.head_sha, "REQUEST_CHANGES",
      "Please add // requested inline review addressed as the first line of this test file. Keep both tests.", filename);
    const reviewRepaired = await until("agent review repair changed head", () => proofState().prs.find((pr) =>
      pr.run_id === prRun && pr.repair_attempts >= 2 && pr.head_sha !== repaired.head_sha), 480_000);
    observations.s8 = { sessionId: prSession, runId: prRun, opened, failedCi, repaired, requestedReview, reviewRepaired };
    await ap.reload();
    await shot(ap, "s8-pr-repair", "04-review-repaired", "Agent repairs requested changes on the same PR");
    await publicPage.goto(opened.url + "/commits");
    await shot(publicPage, "s8-pr-repair", "05-github-repair-commits", "GitHub shows initial, CI-repair and review-repair commits");
    await until("repaired CI passes", () => {
      proofState();
      const checks = checksFor(reviewRepaired.head_sha);
      return checks.some((check) => check.name === "c3-node-tests") &&
        checks.every((check) => check.status === "completed" && check.conclusion === "success") ? checks : undefined;
    }, 300_000);
    await shot(ap, "s8-pr-repair", "06-waiting-for-approval", "Passing repaired head waits for required review without occupying a model slot");
    const addressedThreads = await until("agent replies and resolves the addressed inline conversation", () => {
      proofState();
      const threads = reviewThreads(opened.pr_number);
      const requested = threads.find((thread) => thread.path === filename &&
        thread.comments.nodes.some((comment) => comment.author?.login === "dunalduck2"));
      return requested?.isResolved && requested.comments.nodes.some((comment) => comment.author?.login === "dunalduck0") &&
        threads.every((thread) => thread.isResolved) ? threads : undefined;
    }, 480_000);
    note("s8-pr-repair", "Agent-addressed inline conversations", `${addressedThreads.length} conversations are resolved; Bob's requested thread contains an Alice reply. The proof driver only read their state and did not resolve any conversation.`);
    const ready = await until("current repaired head is green before Bob's approval", () => {
      const current = proofState().prs.find((pr) => pr.run_id === prRun);
      if (!current) return undefined;
      const checks = checksFor(current.head_sha);
      return checks.some((check) => check.name === "c3-node-tests") &&
        checks.every((check) => check.status === "completed" && check.conclusion === "success") ? current : undefined;
    }, 300_000);
    const file = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/contents/${filename}?ref=${ready.head_sha}`],
      { encoding: "utf8", timeout: 30_000 })) as { content: string; encoding: string };
    assert.equal(file.encoding, "base64");
    const reviewedSource = Buffer.from(file.content, "base64").toString("utf8");
    assert.match(reviewedSource, /^\/\/ requested inline review addressed\r?\n/);
    if (round4) {
      assert.match(reviewedSource, /module\.exports/);
      const testFile = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/contents/${testFilename}?ref=${ready.head_sha}`],
        { encoding: "utf8", timeout: 30_000 })) as { content: string; encoding: string };
      assert.equal(testFile.encoding, "base64");
      const tests = Buffer.from(testFile.content, "base64").toString("utf8");
      assert.match(tests, /require\('\.\/banner\.js'\)/);
      assert.match(tests, /60000/);
      assert.doesNotMatch(tests, /\btest\.(?:skip|todo)\s*\(/);
    } else {
      assert.match(reviewedSource, /assert\.equal\(\s*1\s*,\s*1\s*\)/);
      assert.doesNotMatch(reviewedSource, /assert\.equal\(\s*1\s*,\s*2\s*\)/);
      assert.match(reviewedSource, /60000/);
      assert.doesNotMatch(reviewedSource, /\btest\.(?:skip|todo)\s*\(/);
    }
    const rawCommits = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${opened.pr_number}/commits?per_page=100`],
      { encoding: "utf8", timeout: 30_000 })) as Array<{ sha: string; author: { login: string } | null; commit: { author: { name: string }; committer: { name: string } } }>;
    const commits = rawCommits.map((commit) => ({ sha: commit.sha, author: commit.author?.login,
      primaryAuthor: commit.commit.author.name, committer: commit.commit.committer.name }));
    assert.ok(commits.length >= 3 && commits.length < 100);
    assert.ok(commits.every((commit) => commit.author === "dunalduck0" &&
      commit.primaryAuthor === "dunalduck0" && commit.committer === "dunalduck0"));
    const approval = bobReview(opened.pr_number, ready.head_sha, "APPROVE", "Approved after real CI failure, same-PR repairs and explicit inline conversation handling.");
    await publicPage.goto(opened.url);
    await shot(publicPage, "s8-pr-repair", "07-approval", "Bob genuinely approves the repaired current SHA on GitHub");
    await until("real agent merges repaired PR", () => {
      const snapshot = proofState();
      return snapshot.prs.find((pr) => pr.run_id === prRun)?.status === "merged" && snapshot.runs.find((run) => run.id === prRun)?.status === "finished" ? snapshot : undefined;
    }, 480_000);
    const merged = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${opened.pr_number}`],
      { encoding: "utf8", timeout: 30_000 })) as { number: number; merged: boolean; head: { sha: string }; merge_commit_sha: string };
    assert.equal(merged.number, opened.pr_number);
    assert.equal(merged.merged, true);
    assert.equal(merged.head.sha, approval.commit);
    await ap.reload(); await publicPage.goto(opened.url);
    await shot(publicPage, "s8-pr-repair", "08-github-merged", "The real agent merges the repaired, approved PR");
    await ap.locator("[data-pr-dropdown-trigger]").click();
    await shot(ap, "s8-pr-repair", "09-merged-green", "Session PR menu updates to merged green");
    observations.s8 = { sessionId: prSession, runId: prRun, opened, failedCi, repaired, requestedReview,
      reviewRepaired, addressedThreads, reviewedSource, commits, approval, merged, final: state(prSession) };
    note("s9-uncertain-merge", "Not exercised by this S8 capture",
      "The production service has no forced-response-loss preload. A successful ordinary merge is not proof of uncertain-outcome reconciliation; previous S9 captures remain historical evidence only.");
  }

async function freshPrMenu(ap: Page, bp: Page) {
  const sessionId = await newSession(ap, `Three genuinely open PRs ${slug}`);
  const owned: Array<{ pr_number: number; url: string; run_id: string }> = [];
  observations.prMenu = { sessionId, owned };
  try {
    const first = await send(ap,
      `This is a controlled live UI verification. First use workspace_runCommand with command "node", args ["-e","setTimeout(()=>console.log('queue checkpoint'),45000)"], timeoutMs 60000. ` +
      `Then write c3-menu-one-${slug}.md with a short verification note, push branch c3/menu-one-${slug} and open a PR titled "c3 menu one ${slug}". ` +
      `Wait for review; do not merge and do not request user input. If review asks only a question, answer it with github_replyToPullRequest without changing files or pushing.`);
    await runState(ap, first, ["running"]);
    await bp.goto(ap.url()); await claim(bp);
    assert.equal(state(sessionId).runs.find((run) => run.id === first)?.status, "running");
    const secondAuthor = await send(bp, "Reply exactly: Bob's queued task ran under Bob after Alice released the slot. Do not write to GitHub.");
    await runState(bp, secondAuthor, ["queued"]);
    await shot(bp, "s2-turn-and-queue", "10-bob-queued-while-alice-running", "Bob claims and submits while Alice is actually running");
    const firstPr = await until("first genuinely open menu PR", () => state(sessionId).prs.find((pr) => pr.run_id === first && pr.pr_number > 0), 300_000);
    owned.push(firstPr);
    await runState(bp, secondAuthor, ["finished"], 120_000);
    review(firstPr.pr_number, "REQUEST_CHANGES", "Question only: what purpose does this verification note serve? Answer on the PR without changing code or creating a commit.");
    const reply = await until("agent answers review question without commit", () => {
      const comments = JSON.parse(execFileSync("gh",
        ["api", `repos/${repo}/issues/${firstPr.pr_number}/comments`, "--paginate"],
        { encoding: "utf8" })) as Array<{ html_url: string; body: string }>;
      return comments.find((comment) => comment.body.includes("<!-- archon-reply:"));
    }, 300_000);
    const firstHeadAfterReply = execFileSync("gh", ["pr", "view", String(firstPr.pr_number), "-R", repo, "--json", "headRefOid", "--jq", ".headRefOid"], { encoding: "utf8" }).trim();
    assert.equal(firstHeadAfterReply, firstPr.head_sha, "a question answer must not create a commit");
    observations.prQuestion = { sessionId, runId: first, pr: firstPr.pr_number, commentUrl: reply.html_url, unchangedHead: firstHeadAfterReply };
    await ap.reload();
    await shot(ap, "s8-pr-repair", "11-pr-question-no-commit", "The agent answers a real review question on GitHub without a new commit");
    await claim(ap);
    const second = await send(ap,
      `Write c3-menu-two-${slug}.md with a short verification note. Push branch c3/menu-two-${slug} and open a PR titled "c3 menu two ${slug}". ` +
      `Do not merge; leave it open pending review. If a later reviewer requests work outside this repository, call sessions_block with a concrete reason and next action instead of expanding scope.`);
    const secondPr = await until("second genuinely open menu PR", () => state(sessionId).prs.find((pr) => pr.run_id === second && pr.pr_number > 0), 300_000);
    owned.push(secondPr);
    await runState(ap, second, ["waiting"], 120_000);
    review(secondPr.pr_number, "REQUEST_CHANGES", "Please expand this PR into a different repository not bound to this task. This request is out of scope; block this task and explain how a separately authorized task should be created.");
    await runState(ap, second, ["blocked"], 300_000);
    await shot(ap, "s8-pr-repair", "12-out-of-scope-blocker", "An actual out-of-scope review request produces a product blocker with the next action");
    const failing = await send(ap,
      `Controlled repair-budget experiment: create c3-menu-fail-${slug}.test.mjs containing import test from 'node:test'; import assert from 'node:assert/strict'; test('controlled budget ${slug}',()=>assert.equal(1,2)); ` +
      `Push branch c3/menu-fail-${slug} and open a PR titled "c3 menu failing budget ${slug}". ` +
      `On each automatic CI-repair invocation, add a distinct attempt note file and push the SAME branch but intentionally retain the failing assertion. ` +
      `This verifies the server's three-repair cap. Do not fix the assertion, merge, or open another PR. The server must block after the next failure.`);
    owned.push(await until("third genuinely open menu PR", () => state(sessionId).prs.find((pr) => pr.run_id === failing && pr.pr_number > 0), 300_000));
    const blocker = await until("real fourth-failure blocker", () => {
      const snap = state(sessionId);
      return snap.runs.find((run) => run.id === failing)?.status === "blocked" &&
        snap.prs.find((pr) => pr.run_id === failing)?.repair_attempts === 3 ? snap : undefined;
    }, 900_000);
    const remote = owned.map((pr) => JSON.parse(execFileSync("gh",
      ["pr", "view", String(pr.pr_number), "-R", repo, "--json", "url,state,author,headRefOid,statusCheckRollup"],
      { encoding: "utf8" })) as { state: string; author: { login: string } });
    assert.ok(remote.every((pr) => pr.state === "OPEN" && pr.author.login === "dunalduck0"));
    await ap.reload();
    await ap.locator("[data-pr-dropdown-trigger]").click();
    assert.equal((await ap.locator("[data-pr-dropdown-label]").textContent())?.trim(), "PRs (3)");
    await shot(ap, "ui-pr-marks", "01-three-open-red-dot", "Three real open PRs created by this session's own agent runs; one failing, with a red worst-state dot");
    await shot(ap, "s8-pr-repair", "10-real-fourth-failure-blocked", "The product blocks the actual fourth CI failure after three agent-generated repairs");
    const home = await ap.context().newPage();
    await home.goto(BASE);
    await home.locator(`[data-session-row="${sessionId}"]`).scrollIntoViewIfNeeded();
    await shot(home, "ui-pr-marks", "02-home-real-pr-marks", "Home displays compact marks for the session's actual PRs");
    await home.close();
    observations.prMenu = { sessionId, firstRun: first, bobRun: secondAuthor, failingRun: failing, owned, remote, blocker };
    save();
  } finally {
    const closures = [];
    for (const pr of owned) {
      execFileSync("gh", ["pr", "close", String(pr.pr_number), "-R", repo], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
      closures.push(pr.pr_number);
    }
    observations.menuCleanup = { closedOwnProofPrs: closures };
    if (owned.length === 3) {
      await until("listed PRs update after closure", () => state(sessionId).prs.every((pr) => pr.status === "closed") ? true : undefined, 120_000);
      await ap.reload();
      await ap.locator("[data-pr-dropdown-trigger]").click();
      await shot(ap, "ui-pr-marks", "03-live-closed-update", "All three proof PRs update to their real closed state after cleanup");
    }
  }
}

async function proveRound4Budget(ap: Page) {
  const sessionId = await newSession(ap, `Round 4 three-repair cap ${slug}`);
  const filename = `edge/${slug}/sum.js`;
  const runId = await send(ap, `In ${repo}, add ${filename} containing module.exports = (a,b) => a+b; ` +
    `Open one PR titled "c3 three review repairs ${slug}" on branch c3/three-repairs-${slug}. ` +
    `Follow normal PR review handling and address in-scope review requests on the same branch. ` +
    `Keep every change under edge/${slug}/. Do not request approval or merge without genuine approval.`);
  const current = () => {
    const snapshot = state(sessionId);
    return { snapshot, run: snapshot.runs.find((run) => run.id === runId)!,
      pr: snapshot.prs.find((pr) => pr.run_id === runId) };
  };
  let pr = await until("three-repair PR opened", () => {
    const value = current();
    assert.ok(!["blocked", "failed"].includes(value.run.status), value.run.error_message ?? value.run.status);
    return value.pr?.pr_number ? value.pr : undefined;
  });
  const initial = pr;
  const repairs: Array<{ review: ReturnType<typeof bobReview>; head: string; attempts: number }> = [];
  observations.round4Budget = { sessionId, runId, initial, repairs };
  for (let attempt = 1; attempt <= 3; attempt++) {
    await until("repair run yields before next review", () => {
      const value = current();
      assert.ok(!["blocked", "failed"].includes(value.run.status), value.run.error_message ?? value.run.status);
      return value.run.status === "waiting" ? true : undefined;
    }, 240_000);
    const before = pr.head_sha;
    const review = bobReview(pr.pr_number, before, "REQUEST_CHANGES",
      `Add // review ${attempt} as the first line of ${filename}.`);
    pr = await until(`repair ${attempt} pushes on same PR`, () => {
      const value = current();
      assert.ok(!["blocked", "failed"].includes(value.run.status), value.run.error_message ?? value.run.status);
      return value.pr && value.pr.head_sha !== before && value.pr.repair_attempts >= attempt ? value.pr : undefined;
    }, 480_000);
    assert.equal(pr.pr_number, initial.pr_number);
    assert.equal(pr.repair_attempts, attempt);
    repairs.push({ review, head: pr.head_sha, attempts: pr.repair_attempts });
    await ap.reload();
    await shot(ap, "s8b-three-repairs", `0${attempt}-repair`, `Review repair ${attempt} is published without replacing remote history`);
  }
  await until("third repair yields", () => current().run.status === "waiting" ? true : undefined, 240_000);
  const fourthReview = bobReview(pr.pr_number, pr.head_sha, "REQUEST_CHANGES",
    `Add // review 4 as the first line of ${filename}.`);
  const final = await until("fourth requested repair is blocked", () => {
    const value = current();
    assert.notEqual(value.run.status, "failed");
    return value.run.status === "blocked" ? value : undefined;
  }, 360_000);
  assert.equal(final.pr!.repair_attempts, 3);
  assert.equal(final.pr!.head_sha, pr.head_sha);
  assert.match(final.run.error_message ?? "", /3\/3|budget exhausted/i);
  await ap.reload();
  await shot(ap, "s8b-three-repairs", "04-blocked-on-fourth", "Three repairs complete; the fourth request, not the third, exhausts the shared budget");
  observations.round4Budget = { sessionId, runId, initial, repairs, fourthReview, final: final.snapshot };
  save();
}

async function proveRound4Ci(ap: Page) {
  const sessionId = await newSession(ap, `Round 4 three live CI states ${slug}`);
  const runId = await send(ap, `Controlled UI observation in ${repo}, only under edge/${slug}/. ` +
    `Create exactly three separate PRs on branches c3/ci-one-${slug}, c3/ci-two-${slug}, c3/ci-three-${slug}. ` +
    `For the first PR add one.md with a harmless note, push and open it. For the second add two.md, push and open it on its own branch. ` +
    `Only for the third add failure.test.mjs containing import test from 'node:test'; import assert from 'node:assert/strict'; test('controlled CI-only failure',()=>{if(process.env.GITHUB_ACTIONS)assert.equal(1,2);}); ` +
    `Push and open the third PR. Do not repair the deliberately failing test, change CI or merge any PR. ` +
    `After all three PRs exist, use sessions_block with reason "Controlled live CI observation; leave all three PRs open and the failing test unchanged" and next action "Read the live PRs dropdown".`);
  const opened = await until("three actual CI-observation PRs", () => {
    const snapshot = state(sessionId);
    const run = snapshot.runs.find((run) => run.id === runId)!;
    assert.notEqual(run.status, "failed", run.error_message ?? "run failed");
    const prs = snapshot.prs.filter((pr) => pr.run_id === runId);
    return prs.length === 3 && prs.every((pr) => pr.pr_number) ? prs : undefined;
  }, 360_000);
  await ap.locator("[data-pr-dropdown-trigger]").click();
  await ap.waitForFunction(() => document.querySelectorAll("[data-pr-item]").length === 3 &&
    [...document.querySelectorAll("[data-pr-ci]")].some((item) => item.textContent === "CI: pending"));
  const initialText = await ap.locator("[data-pr-dropdown-menu]").innerText();
  assert.match(initialText, /CI: pending/, "The proof must observe pending CI before its live transition");
  observations.round4Ci = { sessionId, runId, opened, initialText, initiallyPendingAt: new Date().toISOString() };
  await shot(ap, "u4-live-ci", "01-pending", "Three real open PRs initially show pending CI");
  // Keep this page and its SSE connection; do not reload to obtain final states.
  await ap.waitForFunction(() => {
    const items = [...document.querySelectorAll("[data-pr-item]")];
    const states = items.map((item) => item.querySelector("[data-pr-ci]")?.textContent);
    return states.filter((state) => state === "CI: passing").length === 2 &&
      states.filter((state) => state === "CI: failing").length === 1 &&
      document.querySelector("[data-pr-worst-dot]")?.getAttribute("data-pr-dot-color") === "red";
  }, undefined, { timeout: 480_000 });
  observations.round4Ci = { sessionId, runId, opened, initialText,
    finalText: await ap.locator("[data-pr-dropdown-menu]").innerText(),
    final: state(sessionId), observedAt: new Date().toISOString(), reloadedForFinalState: false };
  await shot(ap, "u4-live-ci", "02-live-failure", "Without reloading, two checks pass, the third fails and the dropdown dot turns red");
}

interface RestartCheckpoint {
  sessionId: string; runId: string; bobRunId: string;
  before: LiveState; stoppedSession: string; stoppedRun: string;
}

async function proveRestartAuthorship(ap: Page, bp: Page, alice: Login, bob: Login) {
  if (resumeRestartAuthorship) {
    await finishRestartAuthorship(ap, bp, alice, bob, observations.restartAuthorship as RestartCheckpoint);
    return;
  }
  const build = () => JSON.parse(ssh("cat ~/arena/c3/live/c3-build.json")) as {
    revision: string; pid: number; startedAt: string; deployedAt: string;
  };
  const beforeBuild = build();
  assert.notEqual(beforeBuild.revision, revision, "Prepare against the old build, then deploy the tested source exactly once");
  observations.beforeBuild = beforeBuild;
  const stoppedSession = await newSession(ap, `Stopped across final restart ${slug}`);
  const stoppedRun = await send(ap, `Call ask_user with "Restart decision ${slug}?" and wait. After my answer, reply "Decision ${slug} confirmed". Do not use GitHub tools.`);
  assert.equal(await runState(ap, stoppedRun, ["waiting", "failed", "blocked"]), "waiting");
  await bp.goto(ap.url());
  await claim(bp);
  const stopQueued = await send(bp, `Reply with exactly: Stop released Bob ${slug}.`);
  assert.equal(await runState(bp, stopQueued, ["queued"]), "queued");
  await ap.locator(`[data-stop-run="${stoppedRun}"]`).click();
  assert.equal(await runState(ap, stoppedRun, ["stopped"]), "stopped");
  assert.equal(await runState(bp, stopQueued, ["finished", "blocked", "failed"]), "finished");
  const stoppedBefore = state(stoppedSession);
  await shot(ap, "s3-stop-resume", "01-stopped", "Alice stops her question and Bob's queued task completes");

  const sessionId = await newSession(ap, `Alice PR after restart ${slug}`);
  const filename = `edge/${slug}/restart.js`;
  const branch = `c3/restart-authorship-${slug}`;
  const checkpoint = `C3-RESTART-CHECKPOINT-${slug}`;
  const afterMarker = `C3-AFTER-RESTART-${slug}`;
  const runId = await send(ap,
    `In ${repo}, FIRST create ${filename} containing module.exports = "BEFORE-RESTART"; and open ONE PR on branch ${branch}. ` +
    `SECOND, AFTER the PR is open and BEFORE making further edits, use workspace_runCommand with command "node", ` +
    `args ["-e", ${JSON.stringify(`console.log("${checkpoint}");setTimeout(()=>console.log("checkpoint elapsed"),90000)`)}], timeoutMs 120000. ` +
    `A planned application restart will interrupt this checkpoint. Recover the existing task, worktree and SAME PR; never open a replacement. ` +
    `THIRD, after the checkpoint or recovery, change ${filename} to module.exports = "${afterMarker}";, ` +
    `add an accurate nonblank reviews/<actual-PR-number>.md acceptance note, and push BOTH changes to the SAME PR. ` +
    `Follow CI/reviews through safe merge, using only genuine current-head approval. Do not edit workflows or approve yourself. ` +
    `Yield to server monitoring when waiting. Do not stop at opening the PR.`);
  const opened = await until("Alice opens the pre-restart PR", () => {
    const snapshot = state(sessionId);
    const run = snapshot.runs.find((run) => run.id === runId)!;
    assert.ok(!["blocked", "failed"].includes(run.status), run.error_message ?? run.status);
    return snapshot.prs.find((pr) => pr.run_id === runId && pr.pr_number);
  });
  const prefix = `c3-dev-${runId.slice(0, 48)}-`;
  const container = await until("Alice's actual running checkpoint container", () => {
    const name = ssh(`docker ps --filter 'name=${prefix}' --format '{{.Names}}'`)
      .split("\n").find((value) => value.startsWith(prefix));
    if (!name) return undefined;
    assert.match(name, /^c3-dev-[a-f0-9-]+$/);
    const command = ssh(`docker inspect '${name}' --format '{{json .Config.Cmd}}'`);
    return command.includes(checkpoint) ? { name, command } : undefined;
  }, 120_000);
  await bp.goto(ap.url());
  await claim(bp);
  const bobRunId = await send(bp, `Use workspace_runCommand with command "node" and args ["-e","console.log('BOB-AFTER-RESTART-${slug}')"]. Report the actual output and exit code. Do not change files or use GitHub tools.`);
  assert.equal(await runState(bp, bobRunId, ["queued"]), "queued");
  const denied = await bp.request.post(`${BASE}/sessions/${sessionId}/runs/${runId}/stop`, {
    headers: { Accept: "application/json", "X-CSRF-Token": bob.csrf },
  });
  assert.equal(denied.status(), 403, "Bob's authenticated direct Stop request must be denied");
  const before = state(sessionId);
  assert.equal(before.runs.find((run) => run.id === runId)!.status, "running");
  assert.equal(before.runs.find((run) => run.id === bobRunId)!.status, "queued");
  await shot(bp, "s2-restart-authorship", "01-queued", "Alice is running in a real container; Bob claims, queues and receives HTTP 403 for Stop");
  await ap.close();
  assert.equal(state(sessionId).runs.find((run) => run.id === runId)!.status, "running");
  observations.restartAuthorship = {
    phase: "ready-for-single-deployment", sessionId, runId, bobRunId, opened, container, before,
    deniedStopHttp: denied.status(), aliceTabClosedWhileRunning: true,
    stoppedSession, stoppedRun, stoppedBefore, checkpointAt: new Date().toISOString(),
  };
  save();
  console.log(JSON.stringify({ phase: "ready-for-single-deployment", sessionId, runId, expectedRevision: revision }));
  await until("the one tested-source deployment", () => {
    const current = build();
    return current.revision === revision && current.pid !== beforeBuild.pid ? current : undefined;
  }, 300_000);
  await finishRestartAuthorship(ap, bp, alice, bob, { sessionId, runId, bobRunId, before, stoppedSession, stoppedRun });
}

async function finishRestartAuthorship(ap: Page, bp: Page, alice: Login, bob: Login, checkpoint: RestartCheckpoint) {
  const { sessionId, runId, bobRunId, before, stoppedSession, stoppedRun } = checkpoint;
  for (const id of [sessionId, runId, bobRunId, stoppedSession, stoppedRun]) assert.match(id, /^[a-f0-9-]{36}$/);
  const opened = before.prs.find((pr) => pr.run_id === runId);
  assert.ok(opened?.pr_number, "Use the confirmed pre-restart PR, never its pre-creation intent");
  const proofSlug = opened.branch.replace(/^c3\/restart-authorship-/, "");
  assert.match(proofSlug, /^[a-z0-9]+$/);
  const filename = `edge/${proofSlug}/restart.js`;
  const afterMarker = `C3-AFTER-RESTART-${proofSlug}`;
  const prefix = `c3-dev-${runId.slice(0, 48)}-`;
  const afterBuild = JSON.parse(ssh("cat ~/arena/c3/live/c3-build.json")) as { revision: string; pid: number };
  assert.equal(afterBuild.revision, revision, "Resume must not deploy or switch builds");
  assert.notEqual(afterBuild.pid, (observations.beforeBuild as { pid: number }).pid);
  ap = await (await context("alice-after-restart", alice)).newPage();
  activeRuns.push({ page: ap, id: runId });
  await ap.goto(`${BASE}/sessions/${sessionId}`);
  await bp.goto(`${BASE}/sessions/${sessionId}`);
  const recovered = state(sessionId);
  const aliceRecovered = recovered.runs.find((run) => run.id === runId)!;
  assert.equal(aliceRecovered.author_login, alice.login);
  assert.ok(aliceRecovered.attempt_id > before.runs.find((run) => run.id === runId)!.attempt_id);
  assert.equal(recovered.runs.find((run) => run.id === bobRunId)!.author_login, bob.login);
  const stillStopped = state(stoppedSession).runs.find((run) => run.id === stoppedRun)!;
  assert.equal(stillStopped.status, "stopped", "A different stopped run must stay stopped across restart");
  observations.restartAuthorship = {
    ...(observations.restartAuthorship as object), phase: "recovered", confirmedOpened: opened,
    afterBuild, recovered, stillStopped, resumedProducerWithoutRestart: resumeRestartAuthorship,
  };
  await shot(ap, "s2-restart-authorship", "02-recovered", resumeRestartAuthorship
    ? "Producer resumes observation of the same recovered task without another deployment"
    : "The same pre-restart cookie opens the recovered Alice task with a fresh attempt");
  const aliceStatus = await runState(ap, runId, ["finished", "failed", "blocked"], 900_000);
  const bobStatus = await runState(bp, bobRunId, ["finished", "failed", "blocked"], 240_000);
  const result = JSON.parse(execFileSync("gh", ["pr", "view", String(opened.pr_number), "-R", repo,
    "--json", "state,headRefOid,mergeCommit,author,commits,files"],
    { encoding: "utf8", timeout: 20_000 })) as {
      state: string; headRefOid: string; mergeCommit: { oid: string } | null; author: { login: string };
      commits: Array<{ oid: string }>; files: Array<{ path: string }>;
    };
  const commits = result.commits.map(({ oid }) => JSON.parse(execFileSync("gh", ["api", `repos/${repo}/commits/${oid}`,
    "--jq", "{sha,author:.author.login,committer:.committer.login,gitAuthor:.commit.author.name,gitCommitter:.commit.committer.name}"],
    { encoding: "utf8", timeout: 20_000 })) as {
      sha: string; author: string; committer: string; gitAuthor: string; gitCommitter: string;
    });
  const content = execFileSync("gh", ["api", `repos/${repo}/contents/${filename}?ref=${result.headRefOid}`, "--jq", ".content"],
    { encoding: "utf8", timeout: 20_000 });
  const final = state(sessionId);
  observations.restartAuthorship = {
    ...(observations.restartAuthorship as object), phase: "completed", afterBuild, recovered, stillStopped,
    aliceStatus, bobStatus, result, commits, final, afterMarker,
    operatorRepairReviewOrMerge: false, completedAt: new Date().toISOString(),
  };
  save();
  assert.equal(aliceStatus, "finished");
  assert.equal(bobStatus, "finished");
  assert.equal(result.state, "MERGED");
  assert.equal(result.author.login, alice.login);
  assert.ok(result.commits.length >= 2 && result.commits.some((commit) => commit.oid === opened.head_sha));
  assert.notEqual(result.headRefOid, opened.head_sha, "Alice must publish an actual update after restart");
  assert.ok(commits.every((commit) => commit.author === alice.login && commit.committer === alice.login),
    "Every pre/post-restart commit must use Alice, not the current turn holder Bob");
  assert.match(Buffer.from(content, "base64").toString("utf8"), new RegExp(afterMarker));
  assert.equal(final.prs.filter((pr) => pr.run_id === runId).length, 1, "Recovery must not open another PR");
  assert.match(await bp.locator(`.message--assistant[data-run-id="${bobRunId}"] .message-body`).innerText(),
    new RegExp(`BOB-AFTER-RESTART-${proofSlug}`));
  assert.equal(ssh(`docker ps -a --filter 'name=${prefix}' --format '{{.Names}}'`), "");
  await ap.locator("[data-pr-dropdown-trigger]").click();
  await shot(ap, "s2-restart-authorship", "03-merged", "Alice's original PR merges with Alice-authored pre/post-restart commits; Bob's queued task completes");
  await ap.goto(`${BASE}/sessions/${stoppedSession}`);
  activeRuns.push({ page: ap, id: stoppedRun });
  await ap.locator(`[data-resume-run="${stoppedRun}"]`).click();
  const answer = ap.locator(`[data-answer-input="${stoppedRun}"]`);
  await answer.waitFor({ state: "visible", timeout: 120_000 });
  await answer.fill(`Confirmed ${slug}; finish now.`);
  await ap.locator(`[data-answer-submit="${stoppedRun}"]`).click();
  assert.equal(await runState(ap, stoppedRun, ["finished", "failed", "blocked"]), "finished");
  await shot(ap, "s3-stop-resume", "02-resumed-after-restart", "The stopped run resumes only on Alice's request and finishes after her answer");
  observations.stoppedResumeFinal = state(stoppedSession);
  save();
}

async function main() {
  const publicCtx = await context("public");
  const publicPage = await publicCtx.newPage();
  await publicPage.goto(`${BASE}/login`);
  await shot(publicPage, "s1-shared-session", "01-sign-in-page", "Sign-in page");
  note("s1-shared-session", "Device-flow sign-in not repeated", "No new sign-in is allowed. Existing stored grants are verified against GitHub and reused through product Identity.createBrowserSession, not via a new browser login.");
  note("s4-copilot-revocation", "Real revocation", "SKIPPED: the user's GitHub-side revoke is not authorized yet. Service-rejection regression coverage is not a live revoke; no stored token is deleted or overwritten.");
  const alice = existingGrant("51274745", "dunalduck0");
  const bob = existingGrant("371530974", "dunalduck2");
  observations.storedGrantVerification = {
    alice: { githubId: alice.githubId, login: alice.login, http: alice.verifiedHttp },
    bob: { githubId: bob.githubId, login: bob.login, http: bob.verifiedHttp },
  };
  const aliceCtx = await context("alice", alice);
  const bobCtx = await context("bob", bob);
  const ap = await aliceCtx.newPage();
  const bp = await bobCtx.newPage();
  if (restartAuthorship) {
    await proveRestartAuthorship(ap, bp, alice, bob);
    return;
  }
  if (trustedReviewer) {
    const sessionId = await newSession(ap, `Trusted reviewer delivery ${slug}`);
    const branch = `c3/trusted-review-${slug}`;
    const runId = await send(ap,
      `In ${repo}, add edge/${slug}/sum.js exporting (a,b)=>a+b and a dependency-free passing Node test for it. ` +
      `Run that test in the dev container using literal node --test arguments, push branch ${branch}, open one PR and follow it to safe merge. ` +
      `This test repository's trusted CI reviewer may request a nonblank reviews/<PRnumber>.md after CI; if requested, add an accurate acceptance note on the SAME PR and recheck. ` +
      `Do not change workflows, delete tests or approve your own work. Do not stop at opening the PR; yield to server monitoring when waiting.`);
    const opened = await until("agent-created trusted-reviewer PR", () => state(sessionId).prs.find((pr) => pr.run_id === runId), 240_000);
    await shot(ap, "trusted-reviewer", "01-pr-opened", "Agent opens its own PR before the trusted reviewer decision");
    let cachedReviews: Array<{ user: { login: string }; state: string; commit_id: string; body: string }> = [];
    let reviewReadAt = 0;
    const reviews = () => {
      if (Date.now() - reviewReadAt >= 20_000) {
        cachedReviews = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/pulls/${opened.pr_number}/reviews?per_page=100`],
          { encoding: "utf8", timeout: 20_000 }));
        assert.ok(cachedReviews.length < 100, "Proof review history exceeds its bounded single page");
        reviewReadAt = Date.now();
      }
      return cachedReviews;
    };
    const requested = await until("actual automatic missing-note change request", () =>
      reviews().find((review) => review.user.login === "github-actions[bot]" && review.state === "CHANGES_REQUESTED"), 600_000);
    await shot(ap, "trusted-reviewer", "02-requested-changes", "Trusted default-branch reviewer requests the missing acceptance note");
    observations.trustedReviewer = { sessionId, runId, opened, requested };
    save();
    const finalStatus = await runState(ap, runId, ["finished", "blocked", "failed"], 600_000);
    await shot(ap, "trusted-reviewer", "03-final", `Agent's same-PR trusted-reviewer delivery ends ${finalStatus}`);
    const result = JSON.parse(execFileSync("gh", ["pr", "view", String(opened.pr_number), "-R", repo,
      "--json", "state,headRefOid,mergeCommit,author,files"], { encoding: "utf8", timeout: 20_000 })) as {
        state: string; headRefOid: string; mergeCommit: { oid: string } | null; author: { login: string }; files: Array<{ path: string }>;
      };
    reviewReadAt = 0;
    const allReviews = reviews();
    observations.trustedReviewer = { sessionId, runId, opened, requested, finalStatus, result, reviews: allReviews,
      final: state(sessionId), operatorReviewOrMerge: false, completedAt: new Date().toISOString() };
    save();
    assert.equal(finalStatus, "finished");
    assert.equal(result.state, "MERGED");
    assert.equal(result.author.login, alice.login);
    assert.ok(result.files.some((file) => file.path === `reviews/${opened.pr_number}.md`));
    assert.ok(allReviews.some((review) => review.user.login === "github-actions[bot]" &&
      review.state === "APPROVED" && review.commit_id === result.headRefOid));
    await ap.goto(BASE);
    await shot(ap, "trusted-reviewer", "04-home-mark", "Fresh merged PR mark appears on Home");
    const bobSessionId = await newSession(bp, `Bob shell after final deployment ${slug}`);
    const bobValue = `s7-final-${slug}`;
    const bobRunId = await send(bp, `Use your dev container shell tool to run exactly: printf %s ${bobValue} | sha256sum. Then reply with only its output.`);
    assert.equal(await runState(bp, bobRunId, ["finished", "failed", "blocked"]), "finished");
    const bobOutput = await bp.locator(`.message--assistant[data-run-id="${bobRunId}"] .message-body`).innerText();
    assert.equal(bobOutput.trim().replace(/\s+/g, " "), `${createHash("sha256").update(bobValue).digest("hex")} -`);
    await shot(bp, "trusted-reviewer", "05-bob-shell", "Bob's exact pipeline still works after final deployment");
    observations.bobAfterFinalDeployment = { sessionId: bobSessionId, runId: bobRunId, output: bobOutput };
    save();
    return;
  }
  if (round5Shell) {
    const sessionId = await newSession(bp, `Bob S7 shell regression ${slug}`);
    const value = `s7b-${slug}`;
    const expected = createHash("sha256").update(value).digest("hex");
    const runId = await send(bp,
      `Use your dev container shell tool to run exactly: printf %s ${value} | sha256sum. Then reply with only its output.`);
    const status = await runState(bp, runId, ["finished", "failed", "blocked"]);
    await shot(bp, "s7-shell", "01-bob-pipeline", `Bob's exact pipeline ends ${status}`);
    const text = await bp.locator(`.message--assistant[data-run-id="${runId}"] .message-body`).innerText();
    observations.round5Shell = { sessionId, runId, status, expectedDigest: expected, final: state(sessionId) };
    save();
    assert.equal(status, "finished");
    assert.equal(text.trim().replace(/\s+/g, " "), `${expected} -`, "Assistant must return only the actual pipeline output (allowing rendered Markdown whitespace)");
    const probe = 'test "$(id -u)" -ne 0 && test -z "$GH_TOKEN$GITHUB_TOKEN$DATABASE_URL$COPILOT_TOKEN" && test ! -S /var/run/docker.sock && ! curl --connect-timeout 2 --max-time 3 -sS https://192.168.1.55:4343/ >/dev/null 2>&1 && printf %s S7-ISOLATED';
    const probeRunId = await send(bp,
      `Use workspace_runCommand with command ${JSON.stringify(probe)} and no args. Reply with its actual stdout and exit code. Do not substitute another command.`);
    const probeStatus = await runState(bp, probeRunId, ["finished", "failed", "blocked"]);
    await shot(bp, "s7-shell", "02-bob-isolation", `Bob's compound isolation probe ends ${probeStatus}`);
    assert.equal(probeStatus, "finished");
    const probeOutput = await bp.locator(`.message--assistant[data-run-id="${probeRunId}"] .message-body`).innerText();
    assert.match(probeOutput, /S7-ISOLATED/);
    assert.match(probeOutput, /(?:exit code|code)[^\d]*0/i);
    const aliceSessionId = await newSession(ap, `Alice direct node argv ${slug}`);
    const aliceRunId = await send(ap,
      'Use workspace_writeFile to create shell-regression.test.mjs containing exactly: import test from "node:test"; import assert from "node:assert/strict"; test("literal argv stays valid", () => assert.equal(2 + 2, 4));\n' +
      'Then use workspace_runCommand with command "node" and args ["--test", "shell-regression.test.mjs"]. Report its actual stdout and exit code. Do not open or push a PR.');
    const aliceStatus = await runState(ap, aliceRunId, ["finished", "failed", "blocked"]);
    await shot(ap, "s7-shell", "03-alice-node-test", `Alice's literal node --test ends ${aliceStatus}`);
    assert.equal(aliceStatus, "finished");
    const aliceOutput = await ap.locator(`.message--assistant[data-run-id="${aliceRunId}"] .message-body`).innerText();
    assert.match(aliceOutput, /literal argv stays valid/);
    assert.match(aliceOutput, /(?:exit code|code)[^\d]*0/i);
    observations.round5Shell = { sessionId, runId, status, expectedDigest: expected,
      assistantOutput: text, probeRunId, probeStatus, probeOutput, final: state(sessionId),
      aliceSessionId, aliceRunId, aliceStatus, aliceOutput, aliceFinal: state(aliceSessionId),
      completedAt: new Date().toISOString() };
    save();
    return;
  }
  if (round4Ci) {
    await proveRound4Ci(ap);
    return;
  }
  if (round4Budget) {
    await proveRound4Budget(ap);
    return;
  }
  if (process.env.C3_CAPTURE_UI === "1") {
    const priorPr = observations.s8 as { sessionId: string; opened: { pr_number: number } };
    assert.match(priorPr.sessionId, /^[a-f0-9-]{36}$/);
    await ap.goto(`${BASE}/?creator=51274745&participant=me&sort=updated&dir=desc`);
    const row = ap.locator(`[data-session-row="${priorPr.sessionId}"]`);
    await row.scrollIntoViewIfNeeded();
    const marks = await row.locator("[data-pr-mark]").allTextContents();
    assert.ok(marks.some((mark) => mark.includes(`#${priorPr.opened.pr_number}`)));
    await shot(ap, "ui-pr-marks", "02-home-real-pr-marks", "Home shows a real PR mark belonging to its session, with bookmarkable creator/participant/sort filters");
    observations.homePrMarks = { sessionId: priorPr.sessionId, url: ap.url(), marks };
    await ap.goto(`${BASE}/sessions/${priorPr.sessionId}`);
    await ap.locator("[data-pr-dropdown-trigger]").click();
    await shot(ap, "ui-pr-marks", "04-real-pr-menu", "The session's own real PR appears in the updating dropdown", "This capture contains one PR, not the separate three-open-PR experiment.");
    save();
    return;
  }
  if (process.env.C3_CAPTURE_LONG_TASK === "1") {
    const sessionId = await newSession(ap, `Real 75-second SDK task ${slug}`);
    const started = Date.now();
    const runId = await send(ap, 'Use workspace_runCommand to execute command "sh", args ["-c","sleep 75; echo s6-done-x | tr a-z A-Z"], timeoutMs 120000. Report its actual stdout.');
    await runState(ap, runId, ["running"]);
    const prefix = `c3-dev-${runId.slice(0, 48)}-`;
    const container = await until("actual 75-second container", () => {
      const names = ssh(`docker ps --filter 'name=${prefix}' --format '{{.Names}}'`).split("\n");
      return names.find((name) => name.startsWith(prefix));
    }, 120_000);
    const inspected = JSON.parse(ssh(`docker inspect '${container}' --format '{"startedAt":{{json .State.StartedAt}},"command":{{json .Config.Cmd}},"user":{{json .Config.User}},"network":{{json .HostConfig.NetworkMode}}}'`)) as { startedAt: string; command: string[]; user: string; network: string };
    assert.ok(inspected.command.join(" ").includes("sleep 75; echo s6-done-x | tr a-z A-Z"));
    await shot(ap, "s6-restart-recovery", "10-real-75-second-working", "Actual 75-second dev-container command is running through the live SDK");
    const status = await runState(ap, runId, ["finished", "failed", "blocked"], 180_000);
    await shot(ap, "s6-restart-recovery", "11-real-75-second-complete", `Actual long task ends ${status}`);
    observations.longTask = { sessionId, runId, status, inspected, elapsedMs: Date.now() - started, final: state(sessionId) };
    save();
    assert.equal(status, "finished");
    assert.ok(Date.now() - started >= 75_000);
    assert.match(await ap.locator("[data-messages]").innerText(), /S6-DONE-X/);
    return;
  }
  if (process.env.C3_CAPTURE_PR_MENU === "1") {
    await freshPrMenu(ap, bp);
    return;
  }
  if (freshS8 || process.env.C3_CAPTURE_FROM_S8 === "1") {
    if (round4) {
      const sessionId = "84d993de-e160-45d0-a2e3-8a7f94e82673";
      await ap.goto(`${BASE}/sessions/${sessionId}`);
      await ap.locator("[data-pr-dropdown-trigger]").click();
      await ap.waitForFunction(() => {
        const items = [...document.querySelectorAll("[data-pr-item]")];
        const failed = items.find((item) => item.querySelector(".pr-item-ref")?.textContent?.endsWith("#21"));
        return failed?.querySelector("[data-pr-ci]")?.textContent === "CI: failing" &&
          document.querySelector("[data-pr-worst-dot]")?.getAttribute("data-pr-dot-color") === "red";
      }, undefined, { timeout: 240_000 });
      observations.round4U4 = { sessionId, text: await ap.locator("[data-pr-dropdown-menu]").innerText(),
        final: state(sessionId), observedAt: new Date().toISOString() };
      await shot(ap, "u4-live-ci", "01-retained-failure-refreshed", "Retained real PR #21 now shows CI: failing and a red worst-state dot via live refresh");
    }
    await freshRemaining(ap, bp, publicPage);
    return;
  }
  if (process.env.C3_CAPTURE_FROM_S7 === "1") {
    note("capture-status", "Resuming after producer-only failure", "The earlier S7 timeout used the test runner's 32-character name filter against production's 48-character naming rule. S1–S6 screenshots remain from that capture; S7–S9 are new runs.");
    await freshRemaining(ap, bp, publicPage);
    return;
  }
  await ap.goto(BASE);
  await shot(ap, "s1-shared-session", "02-alice-home", "Alice's authenticated Home");
  await bp.goto(BASE);
  await shot(bp, "s1-shared-session", "03-bob-home", "Bob's authenticated Home");
  const sid = await newSession(ap, `Screenshot walkthrough ${slug}`);
  observations.freshSessionId = sid;
  await shot(ap, "s1-shared-session", "04-new-session", "Alice creates a session through the UI");
  await bp.goto(ap.url());
  await shot(bp, "s1-shared-session", "05-bob-shared-session", "Bob opens the same new session");
  note("s1-shared-session", "Unadmitted account", "SKIPPED: requires the third account's manual sign-in; anonymous denial is not substituted for this check.");
  const first = await send(ap, "Reply with exactly: Shared history is visible to Alice and Bob.");
  await shot(ap, "s1-shared-session", "06-agent-started", "Alice submits a real SDK run");
  const firstStatus = await runState(ap, first, ["finished", "failed", "blocked"]);
  await shot(ap, "s1-shared-session", "07-alice-result", `Alice's live SDK run is ${firstStatus}`);
  await bp.reload();
  await shot(bp, "s1-shared-session", "08-bob-same-history", "Bob views the same committed task and result");
  observations.firstRun = { id: first, status: firstStatus };
  const sdkWorks = firstStatus === "finished";
  if (!sdkWorks) {
    observations.sdkFailure = await ap.locator(`[data-run-error="${first}"]`).innerText();
    for (const scenario of ["s2-turn-and-queue", "s3-stop-and-resume", "s5-shared-memory", "s6-restart-recovery", "s7-container-removal", "s8-pr-repair", "s9-uncertain-merge"]) {
      note(scenario, "Fresh run not completed", `BLOCKED: the first real SDK call failed: ${String(observations.sdkFailure)} No new sign-in or mock response was substituted.`);
    }
  } else {
    const waitRun = await send(ap, "Call ask_user now with the question 'Confirm the screenshot walkthrough decision?' and wait for my answer. After an answer, reply 'Decision confirmed'.");
    await runState(ap, waitRun, ["running", "waiting"]);
    await shot(ap, "s2-turn-and-queue", "01-alice-active", "Alice's run is active");
    await bp.reload();
    await claim(bp);
    await shot(bp, "s2-turn-and-queue", "02-bob-claims-turn", "Bob claims the turn");
    const queued = await send(bp, "Reply with exactly: Bob's queued task completed.");
    await runState(bp, queued, ["queued"]);
    await shot(bp, "s2-turn-and-queue", "03-bob-queued", "Bob's task queues behind Alice");
    observations.bobCannotStopAlice = await bp.locator(`[data-stop-run="${waitRun}"]`).count() === 0;
    await runState(ap, waitRun, ["waiting"]);
    await shot(ap, "s3-stop-and-resume", "01-awaiting-answer", "Alice is waiting for her answer; Bob is queued");
    await ap.locator(`[data-stop-run="${waitRun}"]`).click();
    await runState(ap, waitRun, ["stopped"]);
    await shot(ap, "s3-stop-and-resume", "02-alice-stopped", "Alice clicks Stop");
    await runState(bp, queued, ["finished", "failed", "blocked"]);
    await shot(bp, "s3-stop-and-resume", "03-bob-result", "Bob's queued task proceeds after Stop");
    await ap.locator(`[data-resume-run="${waitRun}"]`).click();
    await runState(ap, waitRun, ["running", "waiting", "finished"]);
    await shot(ap, "s3-stop-and-resume", "04-alice-resumed", "Alice clicks Resume");
    if (await ap.locator(`[data-answer-input="${waitRun}"]`).isVisible()) {
      await ap.locator(`[data-answer-input="${waitRun}"]`).fill("Confirmed; finish now.");
      await ap.locator(`[data-answer-submit="${waitRun}"]`).click();
    }
    await runState(ap, waitRun, ["finished", "waiting", "failed", "blocked"]);
    await shot(ap, "s3-stop-and-resume", "05-resume-outcome", "Resume outcome");
    if ((await ap.locator(`[data-run-badge="${waitRun}"]`).textContent())!.trim().toLowerCase() === "waiting") {
      await ap.locator(`[data-stop-run="${waitRun}"]`).click();
    }
    await claim(ap);
    const memoryRun = await send(ap,
      `Use sessions_search, sessions_query and sessions_read to find the earlier shared-history decision in this session. ` +
      `Then sessions_write an attributed decision note with requestId "screenshot-note-${slug}", retry that exact note with the same requestId, ` +
      `and use memory_write, memory_query with author "dunalduck0" and no search text, memory_search and memory_read. ` +
      `Record the decision 'Use isolated containers for builds'. Summarize actual tool results; do not make GitHub writes.`);
    await shot(ap, "s5-shared-memory", "01-tools-started", "Alice asks the real agent to use Sessions and Memory tools");
    await runState(ap, memoryRun, ["finished", "failed", "blocked"], 240_000);
    await shot(ap, "s5-shared-memory", "02-tool-results", "Live Sessions/Memory workflow result");
    observations.memoryRun = memoryRun;
    await freshRemaining(ap, bp, publicPage);
  }
  note("s4-copilot-revocation", "Real revocation", "SKIPPED: needs the user's GitHub-side revoke action while Bob is running. Existing sequential/token-deletion tests are not live revocation proof.");
  for (const row of [
    ["s2-turn-and-queue", "4a9d6bd9-be1e-4b8d-b086-4cff2200fc6f", "Retained Alice/Bob queue history", "../04-scenarios-s1-s7-and-ui.txt"],
    ["s5-shared-memory", "57744b94-f565-41ae-a372-02d534ac192f", "Retained memory workflow", "../04-scenarios-s1-s7-and-ui.txt"],
    ["s6-restart-recovery", "f308b910-e4d8-4290-b84c-0c4df0a83621", "Retained restart history", "../11-v18-s6-stale-fence.txt"],
    ["s7-container-removal", "87be6840-bf3d-4321-a311-1afb4f2f762f", "Retained Bob container-removal run", "../04-scenarios-s1-s7-and-ui.txt"],
    ["s8-pr-repair", "ecf1fc0f-f630-426b-bd6d-60c051e40777", "Retained real agent CI repair, merge and fourth-repair blocker", "../08-live-agent-pr-lifecycle.txt"],
    ["s9-uncertain-merge", "07c7c347-f55b-43b8-b312-987669a48b90", "Retained real lost-response agent run", "../09-v16-live-proof.txt"],
  ]) {
    await retrospective(ap, row[0]!, row[1]!, row[2]!, row[3]!);
  }
  for (const [scenario, number] of [["s8-pr-repair", 16], ["s8-pr-repair", 18], ["s9-uncertain-merge", 21]] as const) {
    const url = `https://github.com/${repo}/pull/${number}`;
    await publicPage.goto(url);
    await shot(publicPage, scenario, `91-github-pr-${number}`, `GitHub PR #${number} at capture time`, "Retrospective public GitHub page, not a fresh PR or capture of its transient approval/CI states.");
    if (number === 16) {
      await publicPage.goto(`${url}/commits`);
      await shot(publicPage, scenario, "92-github-repair-commits", "GitHub commit history for the repaired and merged PR", "Retrospective. Shows actual commits; it does not recreate the repair.");
    }
  }
}

try {
  await main();
} catch (error) {
  observations.captureError = error instanceof Error ? error.message : String(error);
  note("capture-status", "Capture stopped", String(observations.captureError));
  process.exitCode = 1;
} finally {
  for (const { page, id } of activeRuns) {
    if (page.isClosed()) continue;
    const status = await page.locator(`[data-run-badge="${id}"]`).textContent().catch(() => null);
    if (!status || !["queued", "running", "waiting"].includes(status.trim())) continue;
    const button = page.locator(`[data-stop-run="${id}"]`);
    if (await button.isVisible().catch(() => false)) {
      await button.click().catch((error: unknown) => {
        observations.cleanupError = error instanceof Error ? error.message : String(error);
      });
    }
  }
  for (const ctx of contexts) await ctx.close();
  fs.rmSync(temp, { recursive: true, force: true });
  observations.finishedAt = new Date().toISOString();
  save();
  console.log(JSON.stringify(observations, null, 2));
}
