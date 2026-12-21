import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright-core";

const BASE = process.env.C3_CAPTURE_BASE_URL ?? "https://192.168.1.55:4343";
const remoteApp = process.env.C3_CAPTURE_REMOTE_APP ?? "/home/copilot-dev/arena/c3/live/app";
const remoteEnv = process.env.C3_CAPTURE_REMOTE_ENV ?? "/home/copilot-dev/arena/c3/live/env.sh";
const database = process.env.C3_CAPTURE_DATABASE ?? "archon_live";
assert.match(BASE, /^https:\/\/192\.168\.1\.55:43\d{2}$/);
assert.match(remoteApp, /^\/home\/copilot-dev\/arena\/c3\/[a-zA-Z0-9/_.-]+$/);
assert.match(remoteEnv, /^\/home\/copilot-dev\/arena\/c3\/[a-zA-Z0-9/_.-]+$/);
assert.match(database, /^(archon_live|c3_[a-z0-9_]+)$/);
const OUT = path.resolve("docs/versions/evidence/e2e");
const stamp = new Date().toISOString();
const slug = Date.now().toString(36);
const repo = "dunalduck0/archon-lite-arena-c3";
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
const observations: Record<string, unknown> = { capturedAt: stamp, baseUrl: BASE, revision };
if (["C3_CAPTURE_FROM_S7", "C3_CAPTURE_FROM_S8", "C3_CAPTURE_PR_MENU", "C3_CAPTURE_LONG_TASK", "C3_CAPTURE_UI"].some((key) => process.env[key] === "1")) {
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
    `Capture started: ${stamp}. Product revision: \`${revision}\`. Server: ${BASE}.`,
    "",
    "Producer: [`test/e2e/live-scenario-screenshots.ts`](../../../../test/e2e/live-scenario-screenshots.ts). Run from the repository root with `node test/e2e/live-scenario-screenshots.ts` while the c3 live server is running. Individual page URLs identify the port actually captured; an isolated port may be used while an independent tester owns :4343.",
    "",
    "**Scope and honesty:** These are fresh screenshots of real pages in headless Microsoft Edge with disposable profiles, not rendered fixtures. GitHub API calls verify the stored grants' account IDs before the product Identity API issues browser sessions. This reuses the grants; it does not exercise a new device-flow sign-in. Historical sessions/PRs are explicitly labeled retrospective and are not a fresh execution of their scenario. No SQL inserts, fake SDK responses, new sign-ins, or other contestants' PR mutations are used.",
    "",
    "Screenshots show the state at capture time. A screenshot of a completed transcript cannot prove an earlier transient state, cancellation fence, isolation property, or HTTP response by itself. See `observations.json` and the linked prior raw evidence for those distinctions.",
  ];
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
  function resolveAddressedFixtureThreads(number: number, filename: string, branch: string) {
    const query = `query($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100){nodes{id,isResolved,path,comments(first:100){nodes{body,diffHunk}}}}}}}`;
    const response = JSON.parse(execFileSync("gh", ["api", "graphql", "-f", `query=${query}`,
      "-f", `owner=${repo.split("/")[0]}`, "-f", `name=${repo.split("/")[1]}`, "-F", `number=${number}`],
      { encoding: "utf8" })) as { data: { repository: { pullRequest: { reviewThreads: { nodes: Array<{ id: string; isResolved: boolean; path: string; comments: { nodes: Array<{ body: string; diffHunk: string }> } }> } } } } };
    const source = JSON.parse(execFileSync("gh", ["api", `repos/${repo}/contents/${filename}?ref=${encodeURIComponent(branch)}`],
      { encoding: "utf8" })) as { content: string };
    assert.match(Buffer.from(source.content, "base64").toString("utf8"), /assert\.equal\(\s*1\s*,\s*1\s*\)/);
    const resolved = [];
    for (const thread of response.data.repository.pullRequest.reviewThreads.nodes) {
      if (thread.isResolved || thread.path !== filename || !thread.comments.nodes.some((comment) =>
        /assert\.equal\(\s*1\s*,\s*2\s*\)/.test(comment.diffHunk) && /assert|fail/i.test(comment.body))) continue;
      const mutation = "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{id,isResolved}}}";
      const outcome = JSON.parse(execFileSync("gh", ["api", "graphql", "-f", `query=${mutation}`, "-f", `id=${thread.id}`],
        { encoding: "utf8" })) as { data: { resolveReviewThread: { thread: { isResolved: boolean } } } };
      assert.equal(outcome.data.resolveReviewThread.thread.isResolved, true);
      resolved.push({ id: thread.id, path: thread.path, comments: thread.comments.nodes, verifiedFixedAssertion: true });
    }
    return resolved;
  }
  async function freshRemaining(ap: Page, bp: Page, publicPage: Page) {
    if (process.env.C3_CAPTURE_FROM_S8 !== "1") {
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

    const containerSession = await newSession(bp, `Bob container survival ${slug}`, "dunalduck2/archon-lite-arena-bob");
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
    const filename = `c3-v21-${slug}.test.mjs`;
    const prRun = await send(ap,
      `Work only on repository ${repo}. Create "${filename}" with import test from 'node:test'; import assert from 'node:assert/strict'; test('c3 ${slug}',()=>assert.equal(1,2)); ` +
      `Push using github_pushBranch branch "${branch}" and open a PR titled "c3 v21 CI and review walkthrough ${slug}". Do not fix it yet. ` +
      `On automatic CI repair, change only that test's assertion to assert.equal(1,1) and push the SAME branch. ` +
      `On requested review changes, implement the reviewer's small requested note using workspace tools and push that SAME branch. ` +
      `If review asks a question only, answer via github_replyToPullRequest without a commit. When approved use github_mergePullRequest to squash merge. Do not merge before approval.`);
    const opened = await until("real PR opened", () => state(prSession).prs.find((pr) => pr.run_id === prRun && pr.pr_number > 0));
    observations.s8 = { sessionId: prSession, runId: prRun, opened };
    await shot(ap, "s8-pr-repair", "01-pr-opened", "The agent opens its own real PR; the session records the PR link");
    await publicPage.goto(opened.url);
    await shot(publicPage, "s8-pr-repair", "02-github-open", "New PR on GitHub before repair");
    const repaired = await until("agent CI repair changed head", () => state(prSession).prs.find((pr) =>
      pr.run_id === prRun && pr.repair_attempts >= 1 && pr.head_sha !== opened.head_sha), 480_000);
    observations.s8 = { sessionId: prSession, runId: prRun, opened, repaired };
    await ap.reload();
    await shot(ap, "s8-pr-repair", "03-ci-repaired", "Agent pushes a new commit after GitHub CI failure");
    review(opened.pr_number, "REQUEST_CHANGES", `Please add a short file c3-review-${slug}.md stating that the repaired assertion was verified. Push it on this PR.`);
    const reviewRepaired = await until("agent review repair changed head", () => state(prSession).prs.find((pr) =>
      pr.run_id === prRun && pr.repair_attempts >= 2 && pr.head_sha !== repaired.head_sha), 480_000);
    observations.s8 = { sessionId: prSession, runId: prRun, opened, repaired, reviewRepaired };
    await ap.reload();
    await shot(ap, "s8-pr-repair", "04-review-repaired", "Agent repairs requested changes on the same PR");
    await publicPage.goto(opened.url + "/commits");
    await shot(publicPage, "s8-pr-repair", "05-github-repair-commits", "GitHub shows initial, CI-repair and review-repair commits");
    await until("repaired CI passes", () => {
      try {
        const checks = JSON.parse(execFileSync("gh", ["pr", "checks", String(opened.pr_number), "-R", repo, "--json", "bucket"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })) as Array<{ bucket: string }>;
        return checks.length && checks.every((check) => check.bucket === "pass") ? checks : undefined;
      } catch { return undefined; }
    }, 300_000);
    await shot(ap, "s8-pr-repair", "06-waiting-for-approval", "Passing repaired head waits for required review without occupying a model slot");
    const addressedThreads = resolveAddressedFixtureThreads(opened.pr_number, filename, branch);
    note("s8-pr-repair", "Addressed fixture review conversations", `The proof driver, acting as the PR owner/reviewer, resolved ${addressedThreads.length} conversations only after matching the old failing assertion and verifying its live replacement. Unknown/unrelated threads are not resolved. This is a reviewer action, not an agent tool.`);
    review(opened.pr_number, "APPROVE", "Approved after live agent CI and requested-change repairs.");
    await publicPage.goto(opened.url);
    await shot(publicPage, "s8-pr-repair", "07-approval", "GitHub approval requested through the repository's real reviewer workflow", "The following merged state confirms acceptance; this screenshot may precede asynchronous workflow completion.");
    await until("real agent merges repaired PR", () => {
      const snapshot = state(prSession);
      return snapshot.prs.find((pr) => pr.run_id === prRun)?.status === "merged" && snapshot.runs.find((run) => run.id === prRun)?.status === "finished" ? snapshot : undefined;
    }, 480_000);
    await ap.reload(); await publicPage.goto(opened.url);
    await shot(publicPage, "s8-pr-repair", "08-github-merged", "The real agent merges the repaired, approved PR");
    await ap.locator("[data-pr-dropdown-trigger]").click();
    await shot(ap, "s8-pr-repair", "09-merged-green", "Session PR menu updates to merged green");
    await shot(ap, "s9-uncertain-merge", "01-reconciled-merge", "The same real run reconciles a deliberately lost successful merge response");
    observations.s8 = { sessionId: prSession, runId: prRun, opened, repaired, reviewRepaired, addressedThreads, final: state(prSession) };
    observations.s9 = JSON.parse(remoteNode(`import fs from "node:fs"; console.log(JSON.stringify(fs.readFileSync(process.env.HOME+"/arena/c3/live/c3-capture-merge.jsonl","utf8").trim().split("\\n").map(line=>JSON.parse(line))));`));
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
  if (process.env.C3_CAPTURE_FROM_S8 === "1") {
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
