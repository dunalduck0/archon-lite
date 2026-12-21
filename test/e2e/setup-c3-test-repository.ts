import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createIdentityStore, resolveIdentityConfigFromEnv } from "../../src/identity/index.ts";

const repository = "dunalduck0/archon-lite-arena-c3";
const root = `/repos/${repository}`;
const files = {
  "README.md": [
    "# Archon-Lite C3 acceptance fixture",
    "",
    "Managed fixture: c3-fixture-v1. No other contestant uses this repository.",
    "Create each acceptance task under its own edge/<nonce>/ directory.",
    "CI runs Node.js 24 tests without installing dependencies.",
    "A failing CI result or requested changes must prevent merging.",
    "One current approval from a different reviewer is required.",
    "",
    "The review workflow is an operator-controlled test reviewer, not an automatic code reviewer.",
    "It does not check out or execute PR code. Dispatch review.yml with pr, event and body inputs.",
    "REQUEST_CHANGES asks the agent to repair the same PR; APPROVE permits a green PR to merge.",
    "Repeat distinct change requests to test the shared three-repair limit.",
    "",
    "The source project documents recreation and acceptance in docs/test-repository.md.",
    "",
  ].join("\n"),
  ".github/workflows/ci.yml": [
    "name: c3 CI",
    "on:",
    "  pull_request:",
    "  push:",
    "    branches: [main]",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  test:",
    "    name: c3-node-tests",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: '24'",
    "      - run: node --test",
    "",
  ].join("\n"),
  ".github/workflows/review.yml": [
    "name: c3 operator review",
    "on:",
    "  workflow_dispatch:",
    "    inputs:",
    "      pr:",
    "        description: Pull request number",
    "        required: true",
    "        type: string",
    "      event:",
    "        description: Explicit operator review decision",
    "        required: true",
    "        type: choice",
    "        options: [REQUEST_CHANGES, APPROVE, COMMENT]",
    "        default: REQUEST_CHANGES",
    "      body:",
    "        description: Review feedback",
    "        required: true",
    "        type: string",
    "permissions:",
    "  contents: read",
    "  pull-requests: write",
    "jobs:",
    "  review:",
    "    runs-on: ubuntu-latest",
    "    steps:",
    "      - name: Post the operator's review without executing PR code",
    "        env:",
    "          GH_TOKEN: ${{ github.token }}",
    "          PR_NUMBER: ${{ inputs.pr }}",
    "          REVIEW_EVENT: ${{ inputs.event }}",
    "          REVIEW_BODY: ${{ inputs.body }}",
    "        shell: bash",
    "        run: |",
    "          set -euo pipefail",
    '          [[ "$PR_NUMBER" =~ ^[1-9][0-9]*$ ]]',
    '          case "$REVIEW_EVENT" in APPROVE|REQUEST_CHANGES|COMMENT) ;; *) exit 1 ;; esac',
    '          payload=$(jq -n --arg event "$REVIEW_EVENT" --arg body "$REVIEW_BODY" \'{event: $event, body: $body}\')',
    '          curl --fail-with-body --silent --show-error --request POST \\',
    '            -H "Authorization: Bearer $GH_TOKEN" -H "Accept: application/vnd.github+json" \\',
    '            "https://api.github.com/repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER/reviews" \\',
    '            --data "$payload"',
    "",
  ].join("\n"),
};
const identity = process.argv.includes("--stored-grant") ? createIdentityStore(resolveIdentityConfigFromEnv()) : undefined;
await identity?.migrate();
let requests = 0;
try {
  const token = await identity?.requireCredential("51274745", "githubToken");
  async function request(endpoint: string, method = "GET", body?: unknown, allowMissing = false): Promise<Response> {
    requests++;
    assert.ok(requests <= 24, "Fixture setup exceeded its request bound");
    let response: Response;
    if (identity) {
      response = await fetch(`https://api.github.com${endpoint}`, {
        method,
        signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } else {
      const result = spawnSync("gh", ["api", "--include", "--method", method, endpoint,
        ...(body === undefined ? [] : ["--input", "-"])], {
        encoding: "utf8", timeout: 20_000, windowsHide: true,
        ...(body === undefined ? {} : { input: JSON.stringify(body) }),
      });
      assert.equal(result.error, undefined, "GitHub CLI fixture request could not execute");
      const [head, ...chunks] = result.stdout.split(/\r?\n\r?\n/);
      const [statusLine, ...lines] = head!.split(/\r?\n/);
      const match = /^HTTP\/[\d.]+\s+(\d{3})\b/.exec(statusLine!);
      assert.ok(match, "GitHub CLI did not return HTTP headers");
      const headers = new Headers();
      for (const line of lines) {
        const colon = line.indexOf(":");
        assert.ok(colon > 0, "Invalid GitHub CLI HTTP header");
        headers.append(line.slice(0, colon), line.slice(colon + 1).trim());
      }
      const status = Number(match[1]);
      assert.ok(result.status === 0 || status >= 400, "GitHub CLI failed after a successful HTTP response");
      response = new Response(chunks.join("\n\n") || null, { status, headers });
    }
    console.log(JSON.stringify({ actor: "dunalduck0", caller: "operator-fixture-setup", method, endpoint, status: response.status }));
    assert.ok(response.ok || (allowMissing && response.status === 404),
      `Fixture setup failed: HTTP ${response.status}; remaining=${response.headers.get("x-ratelimit-remaining")}; reset=${response.headers.get("x-ratelimit-reset")}; retryAfter=${response.headers.get("retry-after")}`);
    return response;
  }
  const actorResponse = await request("/user");
  const scopes = actorResponse.headers.get("x-oauth-scopes");
  assert.ok(scopes === null || scopes.split(",").some((scope) => scope.trim() === "workflow"),
    "Fixture workflows need workflow scope. Use the same owner's existing GitHub CLI; do not refresh production grants for fixture setup.");
  const actor = await actorResponse.json() as { id: number; login: string };
  assert.equal(actor.id, 51274745);
  assert.equal(actor.login, "dunalduck0");
  const repo = await (await request(root)).json() as { full_name: string; private: boolean; default_branch: string; permissions?: { admin?: boolean } };
  assert.equal(repo.full_name, repository);
  assert.equal(repo.private, false);
  assert.equal(repo.default_branch, "main");
  assert.equal(repo.permissions?.admin, true);
  for (const [file, content] of Object.entries(files)) {
    const endpoint = `${root}/contents/${file}`;
    const existing = await request(endpoint + "?ref=main", "GET", undefined, true);
    if (existing.ok) {
      const saved = await existing.json() as { content: string; encoding: string };
      assert.equal(saved.encoding, "base64");
      assert.equal(Buffer.from(saved.content, "base64").toString("utf8"), content,
        `Refusing to overwrite an existing, different fixture file: ${file}`);
      continue;
    }
    await request(endpoint, "PUT", {
      branch: "main", message: `Seed C3 acceptance fixture: ${file}`,
      content: Buffer.from(content).toString("base64"),
      committer: { name: actor.login, email: `${actor.id}+${actor.login}@users.noreply.github.com` },
    });
  }
  const app = await (await request("/apps/github-actions")).json() as { id: number; slug: string };
  assert.equal(app.slug, "github-actions");
  assert.ok(Number.isSafeInteger(app.id) && app.id > 0);
  await request(root, "PATCH", {
    allow_squash_merge: true, allow_merge_commit: false, allow_rebase_merge: false,
    allow_auto_merge: false, delete_branch_on_merge: true,
  });
  await request(`${root}/actions/permissions/workflow`, "PUT", {
    default_workflow_permissions: "read", can_approve_pull_request_reviews: true,
  });
  await request(`${root}/branches/main/protection`, "PUT", {
    required_status_checks: { strict: true, checks: [{ context: "c3-node-tests", app_id: app.id }] },
    enforce_admins: true,
    required_pull_request_reviews: { dismiss_stale_reviews: true, require_code_owner_reviews: false, required_approving_review_count: 1 },
    restrictions: null, required_linear_history: true, required_conversation_resolution: true,
    allow_force_pushes: false, allow_deletions: false,
  });
  const access = await (await request(`${root}/collaborators/dunalduck2/permission`)).json() as { permission: string };
  assert.ok(["write", "maintain", "admin"].includes(access.permission), "Bob lacks write access");
  const protection = await (await request(`${root}/branches/main/protection`)).json() as {
    enforce_admins: { enabled: boolean };
    required_status_checks: { checks: Array<{ context: string; app_id: number }> };
    required_pull_request_reviews: { required_approving_review_count: number; dismiss_stale_reviews: boolean };
  };
  assert.equal(protection.enforce_admins.enabled, true);
  assert.deepEqual(protection.required_status_checks.checks, [{ context: "c3-node-tests", app_id: app.id }]);
  assert.equal(protection.required_pull_request_reviews.required_approving_review_count, 1);
  assert.equal(protection.required_pull_request_reviews.dismiss_stale_reviews, true);
  const workflow = await (await request(`${root}/actions/permissions/workflow`)).json() as { can_approve_pull_request_reviews: boolean };
  assert.equal(workflow.can_approve_pull_request_reviews, true);
  console.log(JSON.stringify({
    repository, fixture: "c3-fixture-v1", requests, bobWriteAccess: true,
    requiredCheck: "c3-node-tests", trustedCheckAppId: app.id, requiredCurrentApprovals: 1,
    sharedRepositoryWrites: 0, serverRestarts: 0, newSignIns: 0,
    proofLimit: "Fixture configuration only. No PR was opened and no live repair success is claimed.",
  }));
} finally {
  await identity?.dispose();
}
