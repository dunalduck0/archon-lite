import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fixtureFiles } from "./arena-c3-template.ts";
import { DEFAULT_C3_REPOSITORY } from "./arena-c3-config.ts";

const repository = DEFAULT_C3_REPOSITORY;
const root = `/repos/${repository}`;
const modes = ["--dry-run", "--preflight", "--apply", "--verify"];
const mode = process.argv[2] ?? "--preflight";
assert.ok(modes.includes(mode) && process.argv.length <= 3,
  `Usage: node test/e2e/setup-c3-test-repository.ts ${modes.join("|")}`);
if (mode === "--dry-run") {
  console.log(JSON.stringify({ repository, network: false, files: Object.entries(fixtureFiles).map(([name, content]) => ({
    path: name, bytes: Buffer.byteLength(content), sha256: createHash("sha256").update(content).digest("hex"),
  })) }, null, 2));
} else {
  await setup();
}

interface Protection {
  enforce_admins?: { enabled: boolean };
  required_status_checks?: { strict: boolean; checks: Array<{ context: string; app_id: number }> };
  required_pull_request_reviews?: { dismiss_stale_reviews: boolean; required_approving_review_count: number };
  required_conversation_resolution?: { enabled: boolean };
  required_linear_history?: { enabled: boolean };
  allow_force_pushes?: { enabled: boolean };
  allow_deletions?: { enabled: boolean };
}

async function setup() {
  let requests = 0;
  function request(endpoint: string, method = "GET", body?: unknown, allowMissing = false): Response {
    assert.ok(++requests <= 80, "Fixture setup exceeded its request bound");
    const result = spawnSync("gh", ["api", "--include", "--method", method, endpoint,
      ...(body === undefined ? [] : ["--input", "-"])], {
      encoding: "utf8", timeout: 20_000, windowsHide: true,
      ...(body === undefined ? {} : { input: JSON.stringify(body) }),
    });
    assert.equal(result.error, undefined, "GitHub CLI fixture request could not execute");
    const separator = /\r?\n\r?\n/.exec(result.stdout);
    assert.ok(separator, "GitHub CLI did not return HTTP headers");
    const head = result.stdout.slice(0, separator.index);
    const content = result.stdout.slice(separator.index + separator[0].length);
    const [statusLine, ...lines] = head.split(/\r?\n/);
    const match = /^HTTP\/[\d.]+\s+(\d{3})\b/.exec(statusLine!);
    assert.ok(match, "GitHub CLI did not return an HTTP status");
    const status = Number(match[1]);
    const headers = new Headers();
    for (const line of lines) {
      const colon = line.indexOf(":");
      assert.ok(colon > 0, "Invalid GitHub CLI HTTP header");
      headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
    }
    console.log(JSON.stringify({ actor: "dunalduck0", caller: "operator-fixture-setup", method, endpoint, status }));
    assert.ok(status >= 200 && status < 300 || allowMissing && status === 404,
      `Fixture setup HTTP ${status}; remaining=${headers.get("x-ratelimit-remaining")}; reset=${headers.get("x-ratelimit-reset")}; retryAfter=${headers.get("retry-after")}`);
    assert.ok(result.status === 0 || status >= 400, "GitHub CLI failed after a successful response");
    return new Response(status === 204 ? null : content, { status, headers });
  }
  async function json<T>(endpoint: string, method = "GET", body?: unknown): Promise<T> {
    return await request(endpoint, method, body).json() as T;
  }
  const actorResponse = request("/user");
  const actor = await actorResponse.json() as { id: number; login: string };
  assert.equal(actor.id, 51274745);
  assert.equal(actor.login, "dunalduck0");
  const scopes = actorResponse.headers.get("x-oauth-scopes");
  assert.ok(scopes?.split(",").some((scope) => scope.trim() === "workflow"),
    "Fixture workflows require the owner's existing CLI workflow scope; production grants are not substituted.");
  const repo = await json<{
    full_name: string; private: boolean; default_branch: string; permissions?: { admin?: boolean };
    allow_squash_merge: boolean; allow_merge_commit: boolean; allow_rebase_merge: boolean;
  }>(root);
  assert.equal(repo.full_name, repository);
  assert.equal(repo.private, false);
  assert.equal(repo.default_branch, "main");
  assert.equal(repo.permissions?.admin, true);
  const app = await json<{ id: number; slug: string }>("/apps/github-actions");
  assert.equal(app.slug, "github-actions");
  assert.ok(Number.isSafeInteger(app.id) && app.id > 0);
  const access = await json<{ permission: string }>(`${root}/collaborators/dunalduck2/permission`);
  assert.ok(["write", "maintain", "admin"].includes(access.permission), "Bob lacks write access");
  const permissions = await json<{ can_approve_pull_request_reviews: boolean; default_workflow_permissions: string }>(
    `${root}/actions/permissions/workflow`);
  const headResponse = request(`${root}/git/ref/heads/main`, "GET", undefined, true);
  let head = headResponse.ok ? await headResponse.json() as { object: { sha: string } } : undefined;
  const bootstrap = head === undefined;
  if (bootstrap && mode === "--apply") {
    // Git Database APIs cannot create trees in a repository with no first commit.
    await json(`${root}/contents/README.md`, "PUT", {
      branch: "main", message: "Bootstrap C3 acceptance fixture",
      content: Buffer.from(fixtureFiles["README.md"]!).toString("base64"),
    });
    head = await json<{ object: { sha: string } }>(`${root}/git/ref/heads/main`);
  }
  const protectionResponse = head ? request(`${root}/branches/main/protection`, "GET", undefined, true) : undefined;
  const protection = protectionResponse?.ok ? await protectionResponse.json() as Protection : undefined;
  function verifyProtection(saved: Protection) {
    assert.equal(saved.enforce_admins?.enabled, true);
    assert.equal(saved.required_status_checks?.strict, true);
    assert.ok(saved.required_status_checks.checks.some((check) =>
      check.context === "c3-node-tests" && check.app_id === app.id), "Required check must be bound to the GitHub Actions app");
    assert.ok((saved.required_pull_request_reviews?.required_approving_review_count ?? 0) >= 1);
    assert.equal(saved.required_pull_request_reviews?.dismiss_stale_reviews, true);
    assert.equal(saved.required_conversation_resolution?.enabled, true);
    assert.equal(saved.required_linear_history?.enabled, true);
    assert.equal(saved.allow_force_pushes?.enabled, false);
    assert.equal(saved.allow_deletions?.enabled, false);
  }
  if (protection) verifyProtection(protection);
  const missing: Array<{ path: string; mode: "100644"; type: "blob"; content: string }> = [];
  for (const [file, content] of Object.entries(fixtureFiles)) {
    const savedResponse = head ? request(`${root}/contents/${file}?ref=${head.object.sha}`, "GET", undefined, true) : undefined;
    if (!savedResponse?.ok) {
      missing.push({ path: file, mode: "100644", type: "blob", content });
      continue;
    }
    const saved = await savedResponse.json() as { content: string; encoding: string };
    assert.equal(saved.encoding, "base64");
    assert.equal(Buffer.from(saved.content, "base64").toString("utf8"), content,
      `Refusing to overwrite an existing different managed file: ${file}`);
  }
  if (mode === "--verify") {
    assert.equal(missing.length, 0, "Managed fixture files missing; finish the protected setup PR first");
    assert.ok(protection, "Main protection is missing");
    assert.equal(permissions.can_approve_pull_request_reviews, true);
    assert.equal(permissions.default_workflow_permissions, "read");
    assert.equal(repo.allow_squash_merge, true);
    assert.equal(repo.allow_merge_commit, false);
    assert.equal(repo.allow_rebase_merge, false);
  }
  let setupPullRequest: string | undefined;
  if (mode === "--apply") {
    if (!permissions.can_approve_pull_request_reviews || permissions.default_workflow_permissions !== "read") {
      request(`${root}/actions/permissions/workflow`, "PUT", {
        default_workflow_permissions: "read", can_approve_pull_request_reviews: true,
      });
    }
    if (!repo.allow_squash_merge || repo.allow_merge_commit || repo.allow_rebase_merge) {
      await json(root, "PATCH", {
        allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false,
        allow_auto_merge: false, delete_branch_on_merge: true,
      });
    }
    if (missing.length > 0) {
      const parent = head ? await json<{ tree: { sha: string } }>(`${root}/git/commits/${head.object.sha}`) : undefined;
      const tree = await json<{ sha: string }>(`${root}/git/trees`, "POST", {
        ...(parent ? { base_tree: parent.tree.sha } : {}), tree: missing,
      });
      const branch = `c3/fixture-${tree.sha.slice(0, 12)}`;
      const existingBranch = !bootstrap ? request(`${root}/git/ref/heads/${branch}`, "GET", undefined, true) : undefined;
      let commitSha: string;
      if (existingBranch?.ok) {
        const existing = await existingBranch.json() as { object: { sha: string } };
        const commit = await json<{ tree: { sha: string } }>(`${root}/git/commits/${existing.object.sha}`);
        assert.equal(commit.tree.sha, tree.sha, "Existing setup branch differs; refusing to overwrite it");
        commitSha = existing.object.sha;
      } else {
        const commit = await json<{ sha: string }>(`${root}/git/commits`, "POST", {
          message: "Add C3 trusted acceptance reviewer fixture",
          tree: tree.sha, parents: head ? [head.object.sha] : [],
          author: { name: actor.login, email: `${actor.id}+${actor.login}@users.noreply.github.com` },
        });
        commitSha = commit.sha;
        if (bootstrap) {
          await json(`${root}/git/refs/heads/main`, "PATCH", { sha: commitSha, force: false });
        } else {
          await json(`${root}/git/refs`, "POST", { ref: `refs/heads/${branch}`, sha: commitSha });
        }
      }
      if (!bootstrap) {
        const prs = await json<Array<{ html_url: string }>>(`${root}/pulls?head=dunalduck0:${branch}&state=open&per_page=2`);
        assert.ok(prs.length <= 1, "Ambiguous setup PR");
        setupPullRequest = prs[0]?.html_url ?? (await json<{ html_url: string }>(`${root}/pulls`, "POST", {
          base: "main", head: branch, title: "Install trusted C3 acceptance reviewer",
          body: "Operator fixture setup only. Adds missing managed files without replacing accepted task data or weakening main protection. Require current CI and an independent reviewer before squash merge.",
        })).html_url;
      }
    }
    if (!protection) {
      await json(`${root}/branches/main/protection`, "PUT", {
        required_status_checks: { strict: true, checks: [{ context: "c3-node-tests", app_id: app.id }] },
        enforce_admins: true,
        required_pull_request_reviews: { dismiss_stale_reviews: true, require_code_owner_reviews: false, required_approving_review_count: 1 },
        restrictions: null, required_linear_history: true, required_conversation_resolution: true,
        allow_force_pushes: false, allow_deletions: false,
      });
    }
  }
  console.log(JSON.stringify({
    repository, mode, requests, missingManagedFiles: missing.map((file) => file.path),
    bobWriteAccess: true, trustedCheckAppId: app.id, existingProtectionVerified: Boolean(protection),
    actionsCanApprove: permissions.can_approve_pull_request_reviews,
    setupPullRequest, liveServiceChanged: false, sharedRepositoryWrites: 0,
    nextAction: setupPullRequest ? "Review and merge the protected operator setup PR, then run --verify." : undefined,
  }, null, 2));
}
