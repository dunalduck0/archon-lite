import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { review, repository, marker } from "../e2e/arena-c3-template/reviewer.ts";
import { fixtureFiles, writeSeed } from "../e2e/arena-c3-template.ts";

const sha = "a".repeat(40);
const otherSha = "b".repeat(40);
const root = `/repos/${repository}`;
const run = {
  id: 700, workflow_id: 50, name: "c3 CI", path: ".github/workflows/ci.yml",
  event: "pull_request", status: "completed", conclusion: "success",
  head_sha: sha, head_branch: "feature/arbitrary", check_suite_id: 800,
  repository: { full_name: repository }, head_repository: { full_name: repository },
  pull_requests: [{ number: 12 }],
};
const pr = {
  number: 12, state: "open", draft: false,
  head: { sha, ref: run.head_branch, repo: { full_name: repository } },
  base: { ref: "main", repo: { full_name: repository } },
};
const check = {
  id: 900, name: "c3-node-tests", head_sha: sha, status: "completed", conclusion: "success",
  app: { id: 15368, slug: "github-actions" }, check_suite: { id: 800 },
};
const bot = { id: 41898282, login: "github-actions[bot]", type: "Bot" };
type Route = (path: string, count: number) => unknown | Response | undefined;

function harness(route?: Route) {
  const writes: Array<Record<string, unknown>> = [];
  const calls: string[] = [];
  const counts = new Map<string, number>();
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "https://api.github.com");
    const path = url.pathname + url.search;
    calls.push(path);
    const count = (counts.get(path) ?? 0) + 1;
    counts.set(path, count);
    assert.ok(init?.signal);
    if (init?.method === "POST") {
      assert.equal(path, `${root}/pulls/12/reviews`);
      const body: unknown = JSON.parse(String(init.body));
      assert.ok(body && typeof body === "object" && !Array.isArray(body));
      writes.push(body as Record<string, unknown>);
      return Response.json({ id: 123 });
    }
    const override = route?.(path, count);
    if (override instanceof Response) return override;
    if (override !== undefined) return Response.json(override);
    if (path === `${root}/actions/runs/700`) return Response.json(run);
    if (path === `${root}/pulls/12`) return Response.json(pr);
    if (path.startsWith(`${root}/commits/${sha}/check-runs?`)) {
      return Response.json({ total_count: 1, check_runs: [check] });
    }
    if (path.startsWith(`${root}/pulls/12/reviews?`)) return Response.json([]);
    if (path === `${root}/contents/reviews/12.md?ref=${sha}`) {
      return Response.json({ type: "file", encoding: "base64", size: 5, content: Buffer.from("Ready").toString("base64") });
    }
    assert.fail(`Unexpected request: ${path}`);
  };
  return {
    writes, calls,
    go: (event: unknown = { action: "completed", repository: { full_name: repository }, workflow_run: run }) =>
      review({ event, token: "synthetic-only", fetch: fetcher }),
  };
}

test("C3 trusts current Actions c3-node-tests and pins approval; missing/blank notes request changes", async () => {
  for (const note of ["Ready", 'throw new Error("PR text must never execute")', "", " \n\t", undefined]) {
    const h = harness((path) => path.includes("/contents/") ? note === undefined
      ? new Response(null, { status: 404 })
      : { type: "file", encoding: "base64", size: Buffer.byteLength(note), content: Buffer.from(note).toString("base64") }
      : undefined);
    assert.equal(await h.go(), "posted");
    assert.deepEqual(h.writes, [{
      event: note?.trim() ? "APPROVE" : "REQUEST_CHANGES",
      commit_id: sha,
      body: note?.trim() ? `${marker}\nReview note present for this head.`
        : `${marker}\nAdd a nonblank reviews/12.md, then push to rerun c3 CI.`,
    }]);
    assert.ok(h.calls.filter((p) => p === `${root}/pulls/12`).length >= 2, "recheck head before posting");
  }
});

test("C3 missing-note repair produces one request then one approval on the corrected SHA", async () => {
  let repaired = false;
  const corrected = { ...run, id: 701, head_sha: otherSha, check_suite_id: 801 };
  const h = harness((path) => {
    if (path === `${root}/actions/runs/701`) return corrected;
    if (path === `${root}/pulls/12` && repaired) return { ...pr, head: { ...pr.head, sha: otherSha } };
    if (path.includes(`/commits/${otherSha}/check-runs?`)) {
      return { total_count: 1, check_runs: [{ ...check, id: 901, head_sha: otherSha, check_suite: { id: 801 } }] };
    }
    if (path.includes("/reviews?")) return h.writes.map((entry, index) => ({
      id: 1000 + index, user: bot, commit_id: entry.commit_id, body: entry.body,
      state: entry.event === "APPROVE" ? "APPROVED" : "CHANGES_REQUESTED",
    }));
    if (path.includes("/contents/")) {
      return repaired ? { type: "file", encoding: "base64", size: 2, content: "T0s=" }
        : new Response(null, { status: 404 });
    }
    return undefined;
  });
  assert.equal(await h.go(), "posted");
  assert.equal(await h.go(), "duplicate");
  repaired = true;
  const next = { action: "completed", repository: { full_name: repository }, workflow_run: corrected };
  assert.equal(await h.go(next), "posted");
  assert.equal(await h.go(next), "duplicate");
  assert.deepEqual(h.writes.map(({ event, commit_id }) => ({ event, commit_id })), [
    { event: "REQUEST_CHANGES", commit_id: sha }, { event: "APPROVE", commit_id: otherSha },
  ]);
});

test("C3 fails closed for ineligible events, PRs, checks, notes and moved observations", async () => {
  const cases: Route[] = [
    (p) => p.endsWith("/actions/runs/700") ? { ...run, conclusion: "failure" } : undefined,
    (p) => p.endsWith("/actions/runs/700") ? { ...run, head_sha: otherSha } : undefined,
    (p) => p.endsWith("/actions/runs/700") ? { ...run, path: ".github/workflows/foreign.yml" } : undefined,
    (p) => p.endsWith("/actions/runs/700") ? { ...run, pull_requests: [] } : undefined,
    (p) => p.endsWith("/actions/runs/700") ? { ...run, head_repository: { full_name: "fork/fixture" } } : undefined,
    ...[
      { state: "closed" }, { draft: true },
      { head: { ...pr.head, repo: { full_name: "fork/fixture" } } },
      { base: { ...pr.base, ref: "develop" } },
      { base: { ...pr.base, repo: { full_name: "wrong/repository" } } },
    ].map((patch): Route => (p) => p.endsWith("/pulls/12") ? { ...pr, ...patch } : undefined),
    (p, n) => p.endsWith("/pulls/12") && n > 1 ? { ...pr, head: { ...pr.head, sha: otherSha } } : undefined,
    (p, n) => p.includes("/check-runs?") && n > 1
      ? { total_count: 1, check_runs: [{ ...check, conclusion: "failure" }] } : undefined,
    ...[
      [], [{ ...check, status: "in_progress", conclusion: null }],
      [{ ...check, conclusion: "failure" }], [{ ...check, head_sha: otherSha }],
      [{ ...check, app: { id: 99, slug: "github-actions" } }],
      [{ ...check, app: { id: 15368, slug: "foreign" } }],
      [{ ...check, check_suite: { id: 999 } }],
      [{ ...check, name: "ci" }],
      [check, { ...check, id: 901, status: "queued", conclusion: null }],
      [check, { ...check, id: 901, check_suite: { id: 999 } }],
    ].map((checks): Route => (p) => p.includes("/check-runs?")
      ? { total_count: checks.length, check_runs: checks } : undefined),
    (p) => p.includes("/check-runs?") ? { total_count: 2, check_runs: [check] } : undefined,
    (p) => p.includes("/reviews?") ? new Response("no", { status: 403 }) : undefined,
    (p) => p.includes("/check-runs?") ? new Response("rate limit", { status: 429 }) : undefined,
    (p) => p.includes("/reviews?") ? new Response("not JSON") : undefined,
    (p) => p.includes("/contents/") ? { type: "symlink", target: "evil" } : undefined,
    (p) => p.includes("/contents/") ? { type: "file", encoding: "base64", size: 2, content: "??" } : undefined,
    (p) => p.includes("/contents/") ? { type: "file", encoding: "base64", size: 100_000, content: "" } : undefined,
    (p) => p.includes("/contents/") ? { type: "file", encoding: "base64", size: 1, content: "/w==" } : undefined,
    (p) => p.includes("/contents/") ? new Response("failure", { status: 500 }) : undefined,
  ];
  for (const [index, route] of cases.entries()) {
    const h = harness(route);
    assert.equal(await h.go(), "ignored", `case ${index}`);
    assert.deepEqual(h.writes, [], `case ${index}`);
    assert.ok(h.calls.length <= 40);
  }
  for (const event of [null, {}, { action: "requested", workflow_run: run },
    { action: "completed", repository: { full_name: "wrong/repo" }, workflow_run: run },
    { action: "completed", repository: { full_name: repository }, workflow_run: { ...run, event: "push" } }]) {
    const h = harness();
    assert.equal(await h.go(event), "ignored");
    assert.deepEqual(h.writes, []);
  }
});

test("C3 paginates completely, deduplicates only actual reviewer identity and head, and bounds broken pagination", async () => {
  for (const [author, commit, body, duplicate] of [
    [bot, sha, `${marker}\nReview note present for this head.`, true],
    [bot, otherSha, `${marker}\nReview note present for this head.`, false],
    [{ ...bot, id: 44 }, sha, `${marker}\nReview note present for this head.`, false],
    [{ ...bot, type: "User" }, sha, `${marker}\nReview note present for this head.`, false],
    [bot, sha, `spoofed prefix ${marker}`, false],
  ] as const) {
    const h = harness((p) => p.includes("/reviews?") ? [{
      id: 1000, user: author, commit_id: commit, state: "APPROVED", body,
    }] : undefined);
    assert.equal(await h.go(), duplicate ? "duplicate" : "posted");
    assert.equal(h.writes.length, duplicate ? 0 : 1);
  }
  const h = harness((p) => {
    if (p.includes("/reviews?") && new URL(p, "https://api.github.com").searchParams.get("page") === "1") {
      return new Response(JSON.stringify(Array.from({ length: 100 }, (_, id) => ({
        id: id + 1, user: { ...bot, id: 44 }, commit_id: sha, state: "COMMENTED", body: "",
      }))), { headers: { link: `<https://api.github.com${root}/pulls/12/reviews?per_page=100&page=2>; rel="next"` } });
    }
    if (p.includes("/reviews?") && new URL(p, "https://api.github.com").searchParams.get("page") === "2") {
      return [{ id: 1001, user: bot, commit_id: sha, state: "APPROVED", body: `${marker}\nReview note present for this head.` }];
    }
    return undefined;
  });
  assert.equal(await h.go(), "duplicate");
  assert.ok(h.calls.some((p) => new URL(p, "https://api.github.com").searchParams.get("page") === "2"));
  const broken = harness((p) => p.includes("/reviews?") ? new Response("[]", {
    headers: { link: '<https://evil.invalid/steal>; rel="next"' },
  }) : undefined);
  assert.equal(await broken.go(), "ignored");
  assert.deepEqual(broken.writes, []);
  const endless = harness((p) => p.includes("/reviews?") ? Array.from({ length: 100 }, (_, id) => ({
    id: Number(new URL(p, "https://api.github.com").searchParams.get("page")) * 100 + id,
    user: bot, commit_id: otherSha, state: "COMMENTED", body: "",
  })) : undefined);
  assert.equal(await endless.go(), "ignored");
  assert.deepEqual(endless.writes, []);
  assert.equal(endless.calls.filter((p) => p.includes("/reviews?")).length, 5);
  const lost = harness((p) => {
    if (p.includes("/reviews?")) throw new Error("synthetic transport failure");
    return undefined;
  });
  assert.equal(await lost.go(), "ignored");
  assert.deepEqual(lost.writes, []);
});

test("C3 observes every check page and selects the latest run rather than the first success", async () => {
  const irrelevant = Array.from({ length: 99 }, (_, id) => ({ ...check, id: 1000 + id, name: "unrelated" }));
  for (const conclusion of ["success", "failure"]) {
    const h = harness((p) => {
      if (!p.includes("/check-runs?")) return undefined;
      return new URL(p, "https://api.github.com").searchParams.get("page") === "1"
        ? { total_count: 101, check_runs: [check, ...irrelevant] }
        : { total_count: 101, check_runs: [{ ...check, id: 2000, conclusion }] };
    });
    assert.equal(await h.go(), conclusion === "success" ? "posted" : "ignored");
    assert.equal(h.writes.length, conclusion === "success" ? 1 : 0);
    assert.ok(h.calls.some((p) => p.includes("/check-runs?") && p.endsWith("page=2")));
  }
});

test("C3 seed is reproducible and dependency-free; dry-run is read-only and refuses overwrites", async () => {
  const roots = await Promise.all([mkdtemp(join(tmpdir(), "c3-a-")), mkdtemp(join(tmpdir(), "c3-b-"))]);
  // A fresh Node test runner must not inherit the enclosing runner's child marker.
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  try {
    const files = fixtureFiles;
    for (const content of Object.values(files)) assert.ok(!content.includes("\r"), "cross-platform seed has LF only");
    assert.ok(files[".github/workflows/review.yml"]?.includes("workflow_dispatch:"));
    assert.ok(files[".github/workflows/ci.yml"]?.includes("name: c3-node-tests"));
    const workflow = files[".github/workflows/automatic-review.yml"]!;
    assert.match(workflow, /workflow_run:/);
    assert.match(workflow, /workflows: \["c3 CI"\]/);
    assert.match(workflow, /cancel-in-progress: false/);
    assert.match(workflow, /ref: \$\{\{ github\.workflow_sha \}\}/);
    assert.doesNotMatch(workflow, /ref:.*head_sha|pull_request_target|npm (?:install|ci)/);
    assert.deepEqual(await writeSeed(roots[0]!, { dryRun: true }), Object.keys(files).sort());
    await assert.rejects(readFile(join(roots[0]!, "README.md")));
    for (const root of roots) {
      await writeSeed(root);
      for (const [path, content] of Object.entries(files)) assert.equal(await readFile(join(root, path), "utf8"), content);
      const result = spawnSync(process.execPath, ["--test"], { cwd: root, env, encoding: "utf8", timeout: 20_000 });
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.match(result.stdout, /dependency-free C3 fixture/, result.stdout + result.stderr);
    }
    await writeFile(join(roots[0]!, "fixture.mjs"), 'export const greeting = () => "broken";\n');
    const result = spawnSync(process.execPath, ["--test"], { cwd: roots[0]!, env, encoding: "utf8", timeout: 20_000 });
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout + result.stderr, /AssertionError/);
    await assert.rejects(writeSeed(roots[0]!), /different fixture file/);
    await rm(join(roots[1]!, ".github"), { recursive: true });
    await symlink(roots[0]!, join(roots[1]!, ".github"), "junction");
    await assert.rejects(writeSeed(roots[1]!), /Unsafe fixture path/);
  } finally {
    await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })));
  }
});
