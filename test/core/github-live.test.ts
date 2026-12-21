import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createAgentTools,
  } from "../../src/agent-tools/index.ts";
import { createCopilotAdapter } from "../../src/copilot-adapter/index.ts";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubRateLimitError,
  buildEphemeralGitEnv,
  buildGitRemoteUrl,
  buildIntentMarker,
  createGitHubAdapter,
  createLiveGitHubAdapter,
  resolveGitHubConfigFromEnv,
  runGitCommand,
} from "../../src/github/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";
import { createSessionStore } from "../../src/sessions/index.ts";
import { provisionRunWorktree } from "../../src/sessions/worktree.ts";
import { createStandinDevContainerRunner } from "../helpers/standin-devcontainer.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createTestMemoryStore } from "../helpers/test-app.ts";
import { createTestSessionStore } from "../helpers/test-app.ts";

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

test("GitHub rate limits pause the original credential until Reset and Retry-After, without treating them as auth loss", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
  let requests = 0;
  const github = createLiveGitHubAdapter({
    fetchImpl: async (_input, init) => {
      requests++;
      if (new Headers(init?.headers).get("authorization") === "Bearer bob-token") {
        return jsonResponse({ message: "Bad credentials" }, 401);
      }
      return jsonResponse({ message: "API rate limit exceeded" }, 403, {
        "x-ratelimit-remaining": "0", "x-ratelimit-reset": "1700000060", "retry-after": "2",
      });
    },
  });
  const input = { repo: "owner/repo", prNumber: 1, githubToken: "alice-token", authorLogin: "alice", caller: "poller" as const };
  await assert.rejects(github.getPullRequestStatus(input), (error: unknown) =>
    error instanceof GitHubRateLimitError && error.retryAt === 1_700_000_060_000 && !(error instanceof GitHubAuthError));
  t.mock.timers.tick(59_000);
  await assert.rejects(github.getPullRequestStatus(input), GitHubRateLimitError);
  assert.equal(requests, 1, "paused polling must not issue another HTTP request");
  await assert.rejects(github.getPullRequestStatus({ ...input, githubToken: "bob-token", authorLogin: "bob" }), GitHubAuthError);
  assert.equal(requests, 2, "another author is checked only with that author's credential");
  t.mock.timers.tick(1_001);
  await assert.rejects(github.getPullRequestStatus(input), GitHubRateLimitError);
  assert.equal(requests, 3, "the original credential retries after reset");
});

test("GitHub secondary throttling honors Retry-After even when primary quota remains", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
  let requests = 0;
  const github = createLiveGitHubAdapter({
    fetchImpl: async () => {
      requests++;
      return jsonResponse({ message: "Secondary rate limit" }, 429, { "retry-after": "120", "x-ratelimit-remaining": "4500" });
    },
  });
  const input = { repo: "owner/repo", prNumber: 1, githubToken: "alice-token" };
  await assert.rejects(github.getPullRequestStatus(input), GitHubRateLimitError);
  t.mock.timers.tick(119_999);
  await assert.rejects(github.getPullRequestStatus(input), GitHubRateLimitError);
  assert.equal(requests, 1);
  t.mock.timers.tick(1);
  await assert.rejects(github.getPullRequestStatus(input), GitHubRateLimitError);
  assert.equal(requests, 2);
});

test("GitHub's local rolling author budget includes operations and survives token rotation", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_700_000_000_000 });
  t.mock.method(console, "info", () => {});
  let requests = 0;
  const github = createLiveGitHubAdapter({ fetchImpl: async () => {
    requests++;
    return jsonResponse({ object: { sha: "a".repeat(40) } });
  } });
  const input = { repo: "owner/repo", branch: "feature", githubToken: "alice-token", authorLogin: "alice" };
  assert.ok(github.getBranchHead);
  for (let request = 0; request < 900; request++) await github.getBranchHead(input);
  await assert.rejects(github.getBranchHead({ ...input, githubToken: "rotated-alice-token" }), GitHubRateLimitError);
  assert.equal(requests, 900);
  await github.getBranchHead({ ...input, githubToken: "bob-token", authorLogin: "bob" });
  assert.equal(requests, 901);
  t.mock.timers.tick(3_600_001);
  await github.getBranchHead(input);
  assert.equal(requests, 902);
});

test("ETag 304 responses refund the local budget instead of exhausting it", async (t) => {
  t.mock.method(console, "info", () => {});
  let requests = 0;
  const github = createLiveGitHubAdapter({ fetchImpl: async (_input, init) => {
    requests++;
    return new Headers(init?.headers).has("if-none-match") ? new Response(null, { status: 304 })
      : jsonResponse({ object: { sha: "a".repeat(40) } }, 200, { etag: '"unchanged"' });
  } });
  assert.ok(github.getBranchHead);
  for (let request = 0; request < 905; request++) {
    await github.getBranchHead({ repo: "owner/repo", branch: "feature", githubToken: "alice-token", authorLogin: "alice" });
  }
  assert.equal(requests, 905);
});

test("GitHub observations revalidate ETags per credential and reject an unsolicited 304", async () => {
  let conditionalGets = 0;
  const github = createLiveGitHubAdapter({
    fetchImpl: async (input, init) => {
      const pathname = new URL(String(input)).pathname;
      if (pathname === "/graphql") return reviewObservationResponse("abcdef0", "feature");
      if (new Headers(init?.headers).get("if-none-match") === '"fixture"') {
        conditionalGets++;
        return new Response(null, { status: 304 });
      }
      const body = pathname.endsWith("/check-runs") ? { check_runs: [] }
        : pathname.endsWith("/status") ? { statuses: [] }
        : pathname.endsWith("/reviews") ? []
        : { number: 1, title: "PR", state: "open", html_url: "https://github.com/owner/repo/pull/1",
          head: { sha: "abcdef0", ref: "feature" }, base: { ref: "main" } };
      return jsonResponse(body, 200, { etag: '"fixture"' });
    },
  });
  const input = { repo: "owner/repo", prNumber: 1, githubToken: "alice-token" };
  const first = await github.getPullRequestStatus(input);
  const second = await github.getPullRequestStatus(input);
  assert.deepEqual({ ...second, updatedAt: first.updatedAt }, first);
  assert.equal(conditionalGets, 4);
  await github.getPullRequestStatus({ ...input, githubToken: "bob-token" });
  assert.equal(conditionalGets, 4, "one author's cache must not be sent under another author's credential");
  const invalid = createLiveGitHubAdapter({ fetchImpl: async () => new Response(null, { status: 304 }) });
  await assert.rejects(invalid.getPullRequestStatus(input), /304 without a cached representation/);
});

test("C-08 PR replies reconcile a lost response by paginated intent marker without another comment or commit", async () => {
  let recorded: { id: number; html_url: string; body: string } | undefined;
  let posts = 0;
  let ambiguous = false;
  const methods: string[] = [];
  const github = createLiveGitHubAdapter({
    apiBaseUrl: "https://api.github.test",
    fetchImpl: async (input, init) => {
      const url = input.toString();
      methods.push(init?.method ?? "GET");
      if (init?.method === "POST") {
        posts += 1;
        const body = JSON.parse(String(init.body)) as { body: string };
        assert.match(body.body, /archon-reply:reply-test/);
        assert.ok(!body.body.includes("synthetic-secret-value"));
        recorded = { id: 77, html_url: "https://github.test/owner/repo/pull/1#issuecomment-77", body: body.body };
        throw new TypeError("Simulated response loss after comment creation");
      }
      if (!recorded) return jsonResponse([]);
      if (url.endsWith("page=1")) return jsonResponse(Array.from({ length: 100 }, (_, id) => ({ id, body: "unrelated" })));
      return jsonResponse(ambiguous ? [recorded, { ...recorded, id: 78 }] : [recorded]);
    },
  });
  const input = { repo: "owner/repo", prNumber: 1, body: "Answer without edits. password=synthetic-secret-value", intentId: "reply-test", githubToken: "test-token", authorLogin: "alice" };
  await assert.rejects(() => github.replyToPullRequest!(input), /response loss/);
  const result = await github.replyToPullRequest!(input);
  assert.equal(result.commentId, 77);
  assert.equal(posts, 1);
  assert.ok(methods.every((method) => method === "GET" || method === "POST"));
  ambiguous = true;
  await assert.rejects(() => github.replyToPullRequest!(input), /Multiple comments/);
  assert.equal(posts, 1);
});

function reviewObservationResponse(
  headSha: string,
  branch: string,
  threads: readonly ({ isResolved: boolean } & Record<string, unknown>)[] = [],
  threadPageInfo: { hasNextPage: boolean; endCursor: string | null } = { hasNextPage: false, endCursor: null },
  reviewers: readonly unknown[] = [],
  reviewerPageInfo: { hasNextPage: boolean; endCursor: string | null } = { hasNextPage: false, endCursor: null },
): Response {
  return jsonResponse({
    data: {
      repository: {
        pullRequest: {
          headRefOid: headSha,
          headRefName: branch,
          reviewThreads: { nodes: threads.map((thread, index) => ({
            id: `thread-${threadPageInfo.endCursor ?? "last"}-${index}`, isOutdated: false,
            path: "sum.js", line: 1,
            comments: { nodes: [{ id: `comment-${index}`, author: { login: "reviewer" },
              body: "Please repair", diffHunk: "@@ fixture @@", url: "https://github.com/owner/repo/pull/1" }],
              pageInfo: { hasNextPage: false, endCursor: null } },
            ...thread,
          })), pageInfo: threadPageInfo },
          reviewRequests: { nodes: reviewers, pageInfo: reviewerPageInfo },
        },
      },
    },
  });
}

test("M-26 observes redacted COMMENTED inline context on the approved but conversation-blocked head", async () => {
  const headSha = "a".repeat(40);
  const thread = {
    id: "PRRT_fixture", isResolved: false, isOutdated: false, path: "edge/sum.test.js", line: 6,
    comments: {
      nodes: [{ id: "PRRC_fixture", databaseId: 7, author: { login: "copilot-pull-request-reviewer" },
        body: "Remove the 60-second placeholder. password=synthetic-secret-value",
        diffHunk: "@@ +6 @@\n+ await new Promise(r => setTimeout(r, 60000));", url: "https://github.com/acme/repo/pull/1#discussion_r7" }],
      pageInfo: { hasNextPage: false, endCursor: null },
    },
  };
  const github = createLiveGitHubAdapter({ fetchImpl: async (input) => {
    const url = new URL(String(input));
    if (url.pathname === "/graphql") return reviewObservationResponse(headSha, "feature", [thread]);
    if (url.pathname.endsWith("/check-runs")) return jsonResponse({ check_runs: [
      { id: 1, name: "c3-node-tests", head_sha: headSha, status: "completed", conclusion: "success" },
    ] });
    if (url.pathname.endsWith("/status")) return jsonResponse({ statuses: [] });
    if (url.pathname.endsWith("/reviews")) return jsonResponse([
      { id: 1, state: "APPROVED", user: { login: "human" } },
      { id: 2, state: "COMMENTED", user: { login: "copilot-pull-request-reviewer" } },
    ]);
    return jsonResponse({ number: 1, title: "Slow test", state: "open", mergeable_state: "blocked",
      html_url: "https://github.com/acme/repo/pull/1", head: { sha: headSha, ref: "feature" } });
  } });
  try {
    const obs = await github.getPullRequestStatus({ repo: "acme/repo", prNumber: 1, githubToken: "alice-token" });
    assert.equal(obs.status, "open", "inline feedback must not fabricate a REQUEST_CHANGES review");
    assert.equal(obs.reviewsApproved, true);
    assert.equal(obs.checksPassed, true);
    assert.equal(obs.ciStatus, "passing");
    assert.equal(obs.unresolvedReviewThreads, 1);
    assert.deepEqual(obs.reviewThreads, [{ ...thread, headSha,
      comments: thread.comments.nodes.map((comment) => ({ id: comment.id, author: comment.author.login,
        body: "Remove the 60-second placeholder. [REDACTED]", diffHunk: comment.diffHunk, url: comment.url })) }]);
  } finally { await github.dispose(); }
});

function inlineApiFixture() {
  const state = {
    headSha: "a".repeat(40), branch: "feature", author: "alice", resolved: false,
    comments: [{ id: "review", author: { login: "copilot-pull-request-reviewer" }, body: "Remove the slow test",
      diffHunk: "+ await setTimeout(60000)", url: "https://github.com/acme/repo/pull/1#discussion_r7" }],
    mutations: [] as string[], loseReply: false, loseResolution: false,
    incomplete: false, movedGraphqlHead: false, beforeObservation: () => {},
  };
  const github = createLiveGitHubAdapter({ fetchImpl: async (input, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer alice-token");
    const url = new URL(String(input));
    if (url.pathname !== "/graphql") return jsonResponse({
      number: 1, title: "Slow test", state: "open", merged: false, mergeable_state: "blocked",
      html_url: "https://github.com/acme/repo/pull/1",
      head: { sha: state.headSha, ref: state.branch }, user: { login: state.author },
    });
    const request = JSON.parse(String(init?.body)) as {
      query: string; variables: { intentId: string; threadId: string; body: string };
    };
    if (request.query.includes("mutation ReplyInline")) {
      state.mutations.push("reply");
      assert.equal(request.variables.threadId, "thread-1");
      assert.ok(!request.variables.body.includes("synthetic-secret-value"));
      state.comments.push({ id: `reply-${state.mutations.length}`, author: { login: "alice" },
        body: request.variables.body, diffHunk: "", url: "https://github.com/acme/repo/pull/1#discussion_r8" });
      if (state.loseReply) throw new TypeError("Reply response lost");
      return jsonResponse({ data: { addPullRequestReviewThreadReply: { clientMutationId: request.variables.intentId,
        comment: { id: "reply-1", url: state.comments.at(-1)!.url } } } });
    }
    if (request.query.includes("mutation ResolveInline")) {
      state.mutations.push("resolve");
      assert.equal(request.variables.threadId, "thread-1");
      state.resolved = true;
      if (state.loseResolution) throw new TypeError("Resolution response lost");
      return jsonResponse({ data: { resolveReviewThread: { clientMutationId: request.variables.intentId,
        thread: { id: "thread-1", isResolved: true } } } });
    }
    state.beforeObservation();
    assert.match(request.query, /\.\.\. on Bot \{ login \}/);
    return reviewObservationResponse(state.movedGraphqlHead ? "b".repeat(40) : state.headSha, state.branch, [{
      id: "thread-1", isResolved: state.resolved, isOutdated: false, path: "sum.test.js", line: 6,
      comments: { nodes: state.comments, pageInfo: { hasNextPage: state.incomplete, endCursor: null } },
    }], undefined, [{ requestedReviewer: { __typename: "Bot", login: "copilot-pull-request-reviewer" } }]);
  } });
  const input = {
    repo: "acme/repo", prNumber: 1, branch: "feature", expectedHeadSha: state.headSha,
    authorLogin: "alice", githubToken: "alice-token", threadId: "thread-1",
    action: "reply" as const, intentId: "answer-test",
    body: "The user intentionally requested this slow test. password=synthetic-secret-value",
  };
  return { github, state, input };
}

test("M-26 inline replies accept a pending Copilot Bot reviewer without weakening thread checks", async () => {
  const { github, state, input } = inlineApiFixture();
  try {
    const reply = await github.replyToPullRequest!(input);
    assert.equal(reply.threadId, input.threadId);
    assert.deepEqual(state.mutations, ["reply"]);
  } finally { await github.dispose(); }
});

test("M-26 inline actions reject foreign threads, changed head/branch/author, incomplete context and stale attempts before mutation", async (t) => {
  for (const scenario of ["thread", "head", "branch", "author", "graphql-head", "incomplete", "attempt", "resolved"] as const) {
    await t.test(scenario, async () => {
      const { github, state, input } = inlineApiFixture();
      try {
        let target = { ...input };
        if (scenario === "thread") target = { ...input, threadId: "foreign-thread" };
        if (scenario === "head") state.headSha = "b".repeat(40);
        if (scenario === "branch") state.branch = "other-branch";
        if (scenario === "author") state.author = "bob";
        if (scenario === "graphql-head") state.movedGraphqlHead = true;
        if (scenario === "incomplete") state.incomplete = true;
        if (scenario === "resolved") state.resolved = true;
        await assert.rejects(github.replyToPullRequest!({ ...target, beforeWrite: () => {
          if (scenario === "attempt") throw new Error("Stale active-attempt fence");
        } }));
        await assert.rejects(github.replyToPullRequest!({ ...target, action: "resolve", body: "", beforeWrite: () => {
          if (scenario === "attempt") throw new Error("Stale active-attempt fence");
        } }));
        assert.deepEqual(state.mutations, []);
      } finally { await github.dispose(); }
    });
  }
});

test("M-26 response-lost inline replies reconcile by exact thread, marker, author and redacted payload, never another effect", async () => {
  const { github, state, input } = inlineApiFixture();
  try {
    state.loseReply = true;
    await assert.rejects(github.replyToPullRequest!(input), /response lost/);
    const reply = await github.findPullRequestReply!(input);
    assert.equal(reply?.threadId, "thread-1");
    assert.deepEqual(state.mutations, ["reply"]);
    await assert.rejects(github.findPullRequestReply!({ ...input, body: "Conflicting content" }), /conflicting/);
    state.comments.at(-1)!.author.login = "bob";
    await assert.rejects(github.findPullRequestReply!(input), /conflicting/);
    state.comments.at(-1)!.author.login = "alice";
    state.comments.push({ ...state.comments.at(-1)!, id: "duplicate" });
    await assert.rejects(github.findPullRequestReply!(input), /Multiple/);
    assert.deepEqual(state.mutations, ["reply"]);
  } finally { await github.dispose(); }
});

test("M-26 response-lost resolution remains ambiguous and already-resolved retries never mutate or fabricate approval", async () => {
  const { github, state, input } = inlineApiFixture();
  try {
    state.loseResolution = true;
    const resolution = { ...input, action: "resolve" as const, intentId: "resolve-test", body: "" };
    await assert.rejects(github.replyToPullRequest!(resolution), /response lost/);
    assert.equal(state.resolved, true);
    await assert.rejects(github.findPullRequestReply!(resolution), /unconfirmed/);
    await assert.rejects(github.replyToPullRequest!(resolution), /already resolved/);
    assert.deepEqual(state.mutations, ["resolve"]);
  } finally { await github.dispose(); }
});

async function createTempBareRepo(
  baseDir: string,
  owner: string,
  name: string,
): Promise<{ readonly bareDir: string; readonly initialSha: string }> {
  const bareDir = path.join(baseDir, owner, `${name}.git`);
  const seedDir = path.join(baseDir, `_seed_${owner}_${name}`);
  fs.mkdirSync(path.dirname(bareDir), { recursive: true });
  fs.mkdirSync(seedDir, { recursive: true });

  const env = buildEphemeralGitEnv(bareDir);
  await runGitCommand(["init", "--bare", "--initial-branch=main", bareDir], { env });
  await runGitCommand(["init", "--initial-branch=main", seedDir], { env });
  fs.writeFileSync(path.join(seedDir, "README.md"), "# Arena Repo\n", "utf8");
  fs.writeFileSync(path.join(seedDir, "conflict.txt"), "base-line\n", "utf8");
  await runGitCommand(["-C", seedDir, "add", "-A"], { env });
  await runGitCommand(
    [
      "-C",
      seedDir,
      "-c",
      "user.name=seed",
      "-c",
      "user.email=seed@example.com",
      "commit",
      "-m",
      "Initial commit",
    ],
    { env },
  );
  await runGitCommand(["-C", seedDir, "remote", "add", "origin", bareDir], { env });
  await runGitCommand(["-C", seedDir, "push", "origin", "HEAD:refs/heads/main"], { env });
  const rev = await runGitCommand(["-C", seedDir, "rev-parse", "HEAD"], { env });
  fs.rmSync(seedDir, { recursive: true, force: true });
  return { bareDir, initialSha: rev.stdout.trim().toLowerCase() };
}

async function pushCommitToBareMain(
  bareDir: string,
  fileName: string,
  content: string,
  message: string,
): Promise<string> {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "archon-bare-advance-"));
  try {
    const env = buildEphemeralGitEnv(bareDir);
    await runGitCommand(["clone", "--", bareDir, tmp], { env });
    fs.writeFileSync(path.join(tmp, fileName), content, "utf8");
    await runGitCommand(["-C", tmp, "add", "-A"], { env });
    await runGitCommand(
      [
        "-C",
        tmp,
        "-c",
        "user.name=upstream",
        "-c",
        "user.email=upstream@example.com",
        "commit",
        "-m",
        message,
      ],
      { env },
    );
    await runGitCommand(["-C", tmp, "push", "origin", "HEAD:refs/heads/main"], { env });
    const rev = await runGitCommand(["-C", tmp, "rev-parse", "HEAD"], { env });
    return rev.stdout.trim().toLowerCase();
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test("C-08 live config & ephemeral Git env: defaults to live, builds clean remote URLs, and injects ephemeral http.extraheader without leaking tokens", () => {
  assert.equal(resolveGitHubConfigFromEnv({}).mode, "live");
  assert.equal(
    resolveGitHubConfigFromEnv({
      ARCHON_GITHUB_MODE: "live",
      ARCHON_GITHUB_API_URL: "https://api.example.test",
      ARCHON_GITHUB_GIT_URL: "https://git.example.test",
    }).apiBaseUrl,
    "https://api.example.test",
  );

  const remoteUrl = buildGitRemoteUrl("dunalduck0/archon-lite-arena");
  assert.equal(remoteUrl, "https://github.com/dunalduck0/archon-lite-arena.git");
  assert.throws(
    () => buildGitRemoteUrl("dunalduck0/archon-lite-arena", "https://user:pass@github.com"),
    GitHubAdapterError,
  );

  const token = "gho_syntheticLiveToken1234567890abcdef";
  const env = buildEphemeralGitEnv(remoteUrl, token);
  assert.equal(env.GIT_CONFIG_NOSYSTEM, "1");
  assert.equal(env.GIT_TERMINAL_PROMPT, "0");
  assert.equal(env.GIT_ALLOW_PROTOCOL, "https");
  assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.GITHUB_TOKEN, undefined);

  const count = Number(env.GIT_CONFIG_COUNT);
  assert.ok(count >= 7);
  const pairs = new Map<string, string>();
  for (let i = 0; i < count; i += 1) {
    pairs.set(env[`GIT_CONFIG_KEY_${i}`]!, env[`GIT_CONFIG_VALUE_${i}`]!);
  }
  assert.equal(pairs.get("credential.helper"), "");
  assert.equal(pairs.get("http.followRedirects"), "false");
  assert.equal(pairs.get("core.hooksPath"), "__archon_disabled_hooks__");
  const expectedBasic = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  assert.equal(pairs.get("http.extraheader"), `Authorization: Basic ${expectedBasic}`);
});

test("live pushes attribute container-created commits to the original author without changing files or published ancestors", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "archon-author-proof-"));
  try {
    const remotes = path.join(root, "remotes");
    const { bareDir } = await createTempBareRepo(remotes, "acme", "author-proof");
    const env = buildEphemeralGitEnv(bareDir);
    const worktreePath = path.join(root, "worktree");
    await runGitCommand(["clone", "--", bareDir, worktreePath], { env });
    const base = (await runGitCommand(["-C", bareDir, "rev-parse", "main"], { env })).stdout.trim();
    const guestCommit = async (file: string) => {
      fs.writeFileSync(path.join(worktreePath, file), `${file}\n`);
      await runGitCommand(["-C", worktreePath, "add", file], { env });
      await runGitCommand([
        "-C", worktreePath, "-c", "user.name=Copilot", "-c", "user.email=copilot@example.test",
        "commit", "-m", `Container edit ${file}`,
      ], { env });
    };
    await guestCommit("one.txt");
    await guestCommit("two.txt");
    const tree = (await runGitCommand(["-C", worktreePath, "rev-parse", "HEAD^{tree}"], { env })).stdout.trim();
    const github = createLiveGitHubAdapter({ gitBaseUrl: remotes });
    const input = {
      repo: "acme/author-proof", branch: "feat/authorship", worktreePath,
      authorId: "1001", authorLogin: "alice", githubToken: "test-token",
    };
    const first = await github.pushBranch(input);
    assert.equal((await runGitCommand(["-C", worktreePath, "rev-parse", "HEAD^{tree}"], { env })).stdout.trim(), tree);
    const expected = "alice|1001+alice@users.noreply.github.com|alice|1001+alice@users.noreply.github.com";
    const authors = (await runGitCommand([
      "-C", bareDir, "log", "--format=%an|%ae|%cn|%ce", `${base}..refs/heads/feat/authorship`,
    ], { env })).stdout.trim().split("\n");
    assert.deepEqual(authors, [expected, expected]);
    await guestCommit("three.txt");
    await github.pushBranch(input);
    assert.equal((await runGitCommand(["-C", bareDir, "rev-parse", "refs/heads/feat/authorship^"], { env })).stdout.trim(), first.headSha);
    // Another PR merges while this PR is being repaired. Its published ancestry
    // must survive both the base update and the next author-normalized repair.
    const secondHead = (await runGitCommand(["-C", bareDir, "rev-parse", "refs/heads/feat/authorship"], { env })).stdout.trim();
    await pushCommitToBareMain(bareDir, "other-pr.txt", "Merged independently\n", "Another PR merged");
    const movedBase = (await runGitCommand(["-C", bareDir, "rev-parse", "main"], { env })).stdout.trim();
    await runGitCommand(["-C", worktreePath, "update-ref", "-d", "refs/remotes/origin/feat/authorship"], { env });
    await guestCommit("four.txt");
    const third = await github.pushBranch(input);
    await runGitCommand(["-C", bareDir, "merge-base", "--is-ancestor", secondHead, third.headSha], { env });
    await runGitCommand(["-C", bareDir, "merge-base", "--is-ancestor", movedBase, third.headSha], { env });
    await guestCommit("five.txt");
    const fourth = await github.pushBranch(input);
    await runGitCommand(["-C", bareDir, "merge-base", "--is-ancestor", third.headSha, fourth.headSha], { env });
    assert.equal(fs.readFileSync(path.join(worktreePath, "one.txt"), "utf8"), "one.txt\n");
    assert.equal((await runGitCommand(["-C", worktreePath, "status", "--porcelain"], { env })).stdout.trim(), "");
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test("C-02 worktree + C-08 live pushBranch: clones bare remote with zero token in .git/config, commits as author, rebases cleanly on moved main, and rejects rebase conflicts", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-live-git-"));
  const bareRoot = path.join(rootDir, "remotes");
  const worktreesDir = path.join(rootDir, "worktrees");

  try {
    const { bareDir } = await createTempBareRepo(bareRoot, "dunalduck0", "archon-lite-arena");
    const secretToken = "gho_ephemeralSecretToken9876543210abcd";

    // 1. Provision remote worktree for run-1
    const worktreePath = await provisionRunWorktree({
      worktreesDir,
      runId: "run-live-1",
      repository: "dunalduck0/archon-lite-arena",
      githubToken: secretToken,
      gitBaseUrl: bareRoot,
      authorLogin: "alice",
    });

    // Verify .git/config has zero token leakage and hardened settings
    const gitConfig = fs.readFileSync(path.join(worktreePath, ".git", "config"), "utf8");
    assert.equal(gitConfig.includes(secretToken), false);
    assert.equal(gitConfig.includes("extraheader"), false);
    assert.match(gitConfig, /hooksPath\s*=\s*__archon_disabled_hooks__/);
    assert.match(gitConfig, /followRedirects\s*=\s*false/);

    // 2. Edit a file in the worktree, while upstream main moves independently on another file
    fs.writeFileSync(path.join(worktreePath, "feature.txt"), "alice feature work\n", "utf8");
    const movedMainSha = await pushCommitToBareMain(
      bareDir,
      "upstream.txt",
      "upstream main moved\n",
      "Advance main",
    );

    const liveGithub = createLiveGitHubAdapter({ gitBaseUrl: bareRoot });

    // 3. pushBranch commits as alice, rebases onto moved origin/main, pushes HEAD:refs/heads/<branch>
    let preparedSha: string | undefined;
    const pushed = await liveGithub.pushBranch({
      repo: "dunalduck0/archon-lite-arena",
      branch: "feat/live-rebase",
      worktreePath,
      authorId: "1001",
      authorLogin: "alice",
      githubToken: secretToken,
      commitMessage: "Add feature with token ghp_1234567890abcdefghijklmnop1234567890",
      onPrepared: async (sha) => {
        preparedSha = sha;
        const env = buildEphemeralGitEnv(bareDir);
        const local = await runGitCommand(["-C", worktreePath, "rev-parse", "HEAD"], { env });
        assert.equal(sha, local.stdout.trim());
        await assert.rejects(() => runGitCommand(
          ["-C", bareDir, "rev-parse", "--verify", "refs/heads/feat/live-rebase"], { env },
        ));
      },
    });

    assert.equal(pushed.repo, "dunalduck0/archon-lite-arena");
    assert.equal(pushed.branch, "feat/live-rebase");
    assert.equal(pushed.pushedByGithubId, "1001");
    assert.match(pushed.headSha, /^[0-9a-f]{40}$/);
    assert.equal(preparedSha, pushed.headSha);

    // Verify bare remote ref matches pushed headSha, parent is movedMainSha, author is alice, message is redacted
    const env = buildEphemeralGitEnv(bareDir);
    const remoteRef = await runGitCommand(["-C", bareDir, "rev-parse", "refs/heads/feat/live-rebase"], {
      env,
    });
    assert.equal(remoteRef.stdout.trim().toLowerCase(), pushed.headSha);

    const parentRef = await runGitCommand(
      ["-C", bareDir, "rev-parse", "refs/heads/feat/live-rebase^"],
      { env },
    );
    assert.equal(parentRef.stdout.trim().toLowerCase(), movedMainSha);

    const commitMeta = await runGitCommand(
      ["-C", bareDir, "log", "-1", "--format=%an|%ae|%s", "refs/heads/feat/live-rebase"],
      { env },
    );
    assert.equal(
      commitMeta.stdout.trim(),
      "alice|1001+alice@users.noreply.github.com|Add feature with token [REDACTED]",
    );

    // A failed intent persistence callback prevents sending the external push.
    await assert.rejects(() => liveGithub.pushBranch({
      repo: "dunalduck0/archon-lite-arena", branch: "feat/not-persisted",
      worktreePath, authorId: "1001", authorLogin: "alice", githubToken: secretToken,
      onPrepared: async () => { throw new Error("intent persistence failed"); },
    }), /intent persistence failed/);
    await assert.rejects(() => runGitCommand(
      ["-C", bareDir, "rev-parse", "--verify", "refs/heads/feat/not-persisted"], { env },
    ));

    // Verify worktree reuse preserves edits without resetting
    fs.writeFileSync(path.join(worktreePath, "persisted.txt"), "keep-me\n", "utf8");
    const reusedPath = await provisionRunWorktree({
      worktreesDir,
      runId: "run-live-1",
      existingWorktreePath: worktreePath,
    });
    assert.equal(reusedPath, worktreePath);
    assert.equal(fs.readFileSync(path.join(reusedPath, "persisted.txt"), "utf8"), "keep-me\n");

    // 4. Conflicting move on main aborts rebase and throws GitHubConflictError without pushing
    const conflictWt = await provisionRunWorktree({
      worktreesDir,
      runId: "run-live-conflict",
      repository: "dunalduck0/archon-lite-arena",
      githubToken: secretToken,
      gitBaseUrl: bareRoot,
      authorLogin: "bob",
    });
    fs.writeFileSync(path.join(conflictWt, "conflict.txt"), "bob conflicting line\n", "utf8");
    await pushCommitToBareMain(bareDir, "conflict.txt", "main conflicting line\n", "Conflict on main");

    await assert.rejects(
      () =>
        liveGithub.pushBranch({
          repo: "dunalduck0/archon-lite-arena",
          branch: "feat/conflict-branch",
          worktreePath: conflictWt,
          authorId: "1002",
          authorLogin: "bob",
          githubToken: secretToken,
          commitMessage: "Bob conflict change",
        }),
      GitHubConflictError,
    );

    // Confirm branch was NOT pushed to bare remote
    await assert.rejects(() =>
      runGitCommand(["-C", bareDir, "rev-parse", "--verify", "refs/heads/feat/conflict-branch"], {
        env,
      }),
    );
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});

test("C-08 live REST: openPullRequest, paginated findPullRequestByIntent reconciliation & ambiguity blocking, and 401/403 GitHubAuthError", async () => {
  const requests: Array<{ method: string; url: string; auth: string | null; body: unknown }> = [];
  const token = "gho_authorTokenForRest1234567890abcdef";
  const intentId = "intent-abc-123";

  let scenario:
    | "open_ok"
    | "find_paginated"
    | "find_single_open"
    | "find_ambiguous_marker"
    | "find_ambiguous_open"
    | "auth_401"
    | "auth_403" = "open_ok";

  const mockFetch: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    requests.push({
      method,
      url,
      auth: headers.get("authorization"),
      body: bodyText ? JSON.parse(bodyText) : undefined,
    });

    if (scenario === "auth_401") {
      return jsonResponse({ message: `Bad credentials for ${token}` }, 401);
    }
    if (scenario === "auth_403") {
      return jsonResponse({ message: "Resource not accessible by integration" }, 403);
    }

    if (scenario === "open_ok" && method === "POST" && url.endsWith("/repos/dunalduck0/archon-lite-arena/pulls")) {
      const payload = JSON.parse(bodyText!) as { title: string; body: string; head: string; base: string };
      return jsonResponse(
        {
          number: 42,
          state: "open",
          merged: false,
          draft: false,
          title: payload.title,
          body: payload.body,
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/42",
          head: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ref: payload.head },
          base: { ref: payload.base },
          user: { id: 1001, login: "alice" },
          created_at: "2026-12-20T10:00:00Z",
          updated_at: "2026-12-20T10:00:00Z",
        },
        201,
      );
    }

    if (scenario === "find_paginated" && method === "GET") {
      if (new URL(url).searchParams.get("page") === "1") {
        return jsonResponse(
          [
            {
              number: 10,
              state: "closed",
              merged: false,
              title: "Older closed PR",
              body: "<!-- archon-intent:other-intent -->",
              html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/10",
              head: { sha: "0000000000000000000000000000000000000001", ref: "feat/x" },
            },
          ],
          200,
          {
            link: '<https://api.github.test/repos/dunalduck0/archon-lite-arena/pulls?state=all&head=dunalduck0%3Afeat%2Fx&per_page=100&page=2>; rel="next"',
          },
        );
      }
      return jsonResponse([
        {
          number: 42,
          state: "open",
          merged: false,
          title: "Recovered PR",
          body: `Body\n\n${buildIntentMarker(intentId)}`,
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/42",
          head: { sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa", ref: "feat/x" },
        },
      ]);
    }

    if (scenario === "find_single_open" && method === "GET") {
      return jsonResponse([
        {
          number: 77,
          state: "open",
          merged: false,
          title: "Unmarked Single Open PR",
          body: "No marker here",
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/77",
          head: { sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb", ref: "feat/y" },
        },
      ]);
    }

    if (scenario === "find_ambiguous_marker" && method === "GET") {
      return jsonResponse([
        {
          number: 80,
          state: "open",
          body: buildIntentMarker(intentId),
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/80",
          head: { sha: "1111111111111111111111111111111111111111", ref: "feat/z" },
        },
        {
          number: 81,
          state: "open",
          body: buildIntentMarker(intentId),
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/81",
          head: { sha: "2222222222222222222222222222222222222222", ref: "feat/z" },
        },
      ]);
    }

    if (scenario === "find_ambiguous_open" && method === "GET") {
      return jsonResponse([
        {
          number: 90,
          state: "open",
          body: "no marker 1",
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/90",
          head: { sha: "1111111111111111111111111111111111111111", ref: "feat/z" },
        },
        {
          number: 91,
          state: "open",
          body: "no marker 2",
          html_url: "https://github.com/dunalduck0/archon-lite-arena/pull/91",
          head: { sha: "2222222222222222222222222222222222222222", ref: "feat/z" },
        },
      ]);
    }

    throw new Error(`Unexpected fetch: ${method} ${url}`);
  };

  const github = createGitHubAdapter({
    mode: "live",
    apiBaseUrl: "https://api.github.test",
    fetchImpl: mockFetch,
  });

  // 1. openPullRequest embeds intent marker, uses Bearer auth, and redacts title/body
  const opened = await github.openPullRequest({
    intentId,
    sessionId: "sess-1",
    runId: "run-1",
    repo: "dunalduck0/archon-lite-arena",
    branch: "feat/x",
    title: "Fix bug ghp_1234567890abcdefghijklmnop1234567890",
    body: "Details with secret Bearer supersecretjwtvalue12345",
    headSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    authorId: "1001",
    authorLogin: "alice",
    githubToken: token,
  });
  assert.equal(opened.prNumber, 42);
  assert.equal(opened.unresolvedReviewThreads, -1, "creation is not a review-thread observation");
  assert.equal(opened.title, "Fix bug [REDACTED]");
  assert.equal(opened.body.includes(buildIntentMarker(intentId)), true);
  assert.equal(opened.body.includes("supersecretjwtvalue12345"), false);
  assert.equal(requests[0]?.auth, `Bearer ${token}`);

  // 2. findPullRequestByIntent follows Link rel="next" and finds marker match on page 2
  scenario = "find_paginated";
  const recovered = await github.findPullRequestByIntent(intentId, {
    repo: "dunalduck0/archon-lite-arena",
    branch: "feat/x",
    githubToken: token,
  });
  assert.equal(recovered?.prNumber, 42);

  // 3. Single open PR match without marker
  scenario = "find_single_open";
  const singleOpen = await github.findPullRequestByIntent("intent-unmarked", {
    repo: "dunalduck0/archon-lite-arena",
    branch: "feat/y",
    githubToken: token,
  });
  assert.equal(singleOpen?.prNumber, 77);

  // 4. Ambiguous marker matches -> GitHubConflictError (blocks rather than duplicating)
  scenario = "find_ambiguous_marker";
  await assert.rejects(
    () =>
      github.findPullRequestByIntent(intentId, {
        repo: "dunalduck0/archon-lite-arena",
        branch: "feat/z",
        githubToken: token,
      }),
    GitHubConflictError,
  );

  // 5. Ambiguous open PRs without marker -> GitHubConflictError
  scenario = "find_ambiguous_open";
  await assert.rejects(
    () =>
      github.findPullRequestByIntent("intent-none", {
        repo: "dunalduck0/archon-lite-arena",
        branch: "feat/z",
        githubToken: token,
      }),
    GitHubConflictError,
  );

  // 6. 401 and 403 -> redacted GitHubAuthError telling author to sign in again
  for (const s of ["auth_401", "auth_403"] as const) {
    scenario = s;
    await assert.rejects(
      () =>
        github.openPullRequest({
          intentId: "intent-auth",
          sessionId: "sess-1",
          runId: "run-1",
          repo: "dunalduck0/archon-lite-arena",
          branch: "feat/auth",
          title: "Auth test",
          headSha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          authorId: "1001",
          authorLogin: "alice",
          githubToken: token,
        }),
      (err: unknown) => {
        assert.ok(err instanceof GitHubAuthError);
        assert.match(err.message, /sign in with GitHub again/i);
        assert.equal(err.message.includes(token), false);
        return true;
      },
    );
  }
});

test("C-08 live getPullRequestStatus: strictly checks current head.sha (never reusing old green CI) and supports both CI+reviews and no-CI/no-review repos", async () => {
  const token = "gho_statusToken1234567890abcdefghijkl";
  const oldSha = "1111111111111111111111111111111111111111";
  const newSha = "2222222222222222222222222222222222222222";

  interface MockPrState {
    repo: string;
    prNumber: number;
    state: "open" | "closed";
    merged: boolean;
    draft: boolean;
    headSha: string;
    mergeableState: string;
    checkRunsBySha: Record<string, Array<{ id: number; name: string; status: string; conclusion: string | null; head_sha?: string }>>;
    commitStatusBySha: Record<string, { state: string; total_count: number; statuses: Array<{ context: string; state: string }> }>;
    reviews: Array<{ id: number; state: string; body: string; user: { id: number; login: string } }>;
  }

  let current: MockPrState = {
    repo: "dunalduck0/archon-lite-arena",
    prNumber: 5,
    state: "open",
    merged: false,
    draft: false,
    headSha: newSha,
    mergeableState: "blocked",
    checkRunsBySha: {
      [oldSha]: [{ id: 1, name: "ci", status: "completed", conclusion: "success", head_sha: oldSha }],
      [newSha]: [
        // Stale SHA check-run leaked in payload must be ignored
        { id: 1, name: "ci-old", status: "completed", conclusion: "success", head_sha: oldSha },
        { id: 2, name: "ci", status: "in_progress", conclusion: null, head_sha: newSha },
      ],
    },
    commitStatusBySha: {
      [newSha]: { state: "pending", total_count: 0, statuses: [] },
    },
    reviews: [],
  };

  const fetchedPaths: string[] = [];
  const mockFetch: typeof fetch = async (input) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    fetchedPaths.push(url.pathname);
    if (url.pathname === "/graphql") {
      return reviewObservationResponse(current.headSha, "feat/status");
    }

    if (url.pathname === `/repos/${current.repo}/pulls/${current.prNumber}`) {
      return jsonResponse({
        number: current.prNumber,
        state: current.state,
        merged: current.merged,
        draft: current.draft,
        title: "Test PR",
        body: "<!-- archon-intent:intent-status -->",
        html_url: `https://github.com/${current.repo}/pull/${current.prNumber}`,
        mergeable_state: current.mergeableState,
        head: { sha: current.headSha, ref: "feat/status" },
        base: { ref: "main" },
        user: { id: 1001, login: "alice" },
        updated_at: "2026-12-20T10:10:00Z",
      });
    }
    const checkMatch = /^\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]+)\/check-runs$/.exec(url.pathname);
    if (checkMatch) {
      const sha = checkMatch[2]!;
      return jsonResponse({ check_runs: current.checkRunsBySha[sha] ?? [] });
    }
    const statusMatch = /^\/repos\/([^/]+\/[^/]+)\/commits\/([0-9a-f]+)\/status$/.exec(url.pathname);
    if (statusMatch) {
      const sha = statusMatch[2]!;
      return jsonResponse(
        current.commitStatusBySha[sha] ?? { state: "pending", total_count: 0, statuses: [] },
      );
    }
    if (url.pathname === `/repos/${current.repo}/pulls/${current.prNumber}/reviews`) {
      return jsonResponse(current.reviews);
    }
    throw new Error(`Unexpected path: ${url.pathname}`);
  };

  const github = createLiveGitHubAdapter({
    apiBaseUrl: "https://api.github.test",
    fetchImpl: mockFetch,
  });

  // 1. Profile A: new headSha has in_progress CI -> must NOT reuse oldSha green CI
  let obs = await github.getPullRequestStatus({
    repo: current.repo,
    prNumber: 5,
    githubToken: token,
  });
  assert.equal(obs.headSha, newSha);
  assert.equal(obs.status, "open");
  assert.equal(obs.ciStatus, "pending");
  assert.equal(obs.checksPassed, false);
  assert.deepEqual(obs.pendingCheckNames, ["ci"]);
  assert.deepEqual(obs.failedCheckNames, []);
  assert.equal(fetchedPaths.some((p) => p.includes(oldSha)), false);

  // 2. Profile A: CI fails on newSha -> ci_failed
  current.checkRunsBySha[newSha] = [
    { id: 3, name: "unit-tests", status: "completed", conclusion: "failure", head_sha: newSha },
  ];
  current.commitStatusBySha[newSha] = { state: "failure", total_count: 3, statuses: [
    { context: "external-build", state: "failure" },
    { context: "external-deploy", state: "pending" },
    { context: "ghp_1234567890abcdefghijklmnop1234567890", state: "pending" },
  ] };
  obs = await github.getPullRequestStatus({ repo: current.repo, prNumber: 5, githubToken: token });
  assert.equal(obs.status, "ci_failed");
  assert.equal(obs.ciStatus, "failing");
  assert.deepEqual(obs.failedCheckNames, ["unit-tests", "external-build"]);
  assert.deepEqual(obs.pendingCheckNames, ["external-deploy", "[REDACTED]"]);
  assert.match(obs.feedbackSummary ?? "", /unit-tests/);

  // 3. Profile A: CI passes, reviewer requests changes (with secret in body), followed by COMMENTED review -> still changes_requested & redacted
  current.checkRunsBySha[newSha] = [
    { id: 4, name: "unit-tests", status: "completed", conclusion: "success", head_sha: newSha },
  ];
  current.commitStatusBySha[newSha] = { state: "success", total_count: 0, statuses: [] };
  current.reviews = [
    {
      id: 1,
      state: "CHANGES_REQUESTED",
      body: "Please remove ghp_1234567890abcdefghijklmnop1234567890 from config",
      user: { id: 2001, login: "reviewer1" },
    },
    {
      id: 2,
      state: "COMMENTED",
      body: "Just a follow-up comment",
      user: { id: 2001, login: "reviewer1" },
    },
  ];
  obs = await github.getPullRequestStatus({ repo: current.repo, prNumber: 5, githubToken: token });
  assert.equal(obs.status, "changes_requested");
  assert.equal(obs.ciStatus, "passing");
  assert.equal(obs.reviewsApproved, false);
  assert.equal(obs.feedbackSummary?.includes("ghp_1234567890"), false);
  assert.match(obs.feedbackSummary ?? "", /\[REDACTED\]/);
  assert.equal(obs.reviewFeedbackId, "1");
  assert.ok(obs.requestedReviewers?.includes("reviewer1"));
  current.reviews[0]!.id = 3;
  assert.equal((await github.getPullRequestStatus({ repo: current.repo, prNumber: 5, githubToken: token })).reviewFeedbackId, "3", "a new review with identical text is a new actionable request");

  // 4. Profile A: CI passes, no reviews yet, mergeable_state=blocked -> open (awaiting required review)
  current.reviews = [];
  current.mergeableState = "blocked";
  obs = await github.getPullRequestStatus({ repo: current.repo, prNumber: 5, githubToken: token });
  assert.equal(obs.status, "open");
  assert.equal(obs.checksPassed, true);
  assert.equal(obs.reviewsApproved, false);
  assert.equal(obs.branchProtectionSatisfied, false);

  // 5. Profile A: Reviewer approves + mergeable_state=clean -> approved
  current.reviews = [
    { id: 3, state: "APPROVED", body: "LGTM", user: { id: 2001, login: "reviewer1" } },
  ];
  current.mergeableState = "clean";
  obs = await github.getPullRequestStatus({ repo: current.repo, prNumber: 5, githubToken: token });
  assert.equal(obs.status, "approved");
  assert.equal(obs.ciStatus, "passing");
  assert.equal(obs.checksPassed, true);
  assert.equal(obs.reviewsApproved, true);
  assert.equal(obs.branchProtectionSatisfied, true);

  // 6. Profile B (no CI, no required reviews): dunalduck2/archon-lite-arena-bob
  current = {
    repo: "dunalduck2/archon-lite-arena-bob",
    prNumber: 9,
    state: "open",
    merged: false,
    draft: false,
    headSha: newSha,
    mergeableState: "clean",
    checkRunsBySha: { [newSha]: [] },
    commitStatusBySha: { [newSha]: { state: "pending", total_count: 0, statuses: [] } },
    reviews: [],
  };
  obs = await github.getPullRequestStatus({ repo: current.repo, prNumber: 9, githubToken: token });
  assert.equal(obs.status, "approved");
  assert.equal(obs.prState, "open");
  assert.equal(obs.ciStatus, "none");
  assert.equal(obs.checksPassed, true);
  assert.equal(obs.reviewsApproved, true);
  assert.equal(obs.branchProtectionSatisfied, true);

  // Profile B draft PR must NOT be approved
  current.draft = true;
  current.mergeableState = "draft";
  obs = await github.getPullRequestStatus({ repo: current.repo, prNumber: 9, githubToken: token });
  assert.equal(obs.status, "open");
  assert.equal(obs.prState, "draft");
  assert.equal(obs.branchProtectionSatisfied, false);
});

test("C-08 live getBranchHead validates refs, maps only 404 to null, and withholds API/transport details", async () => {
  const sha = "a".repeat(40);
  const secret = "unstructured-private-token";
  let mode = "ok";
  const github = createLiveGitHubAdapter({
    apiBaseUrl: "https://api.github.test",
    fetchImpl: async (input, init) => {
      assert.equal(String(input), "https://api.github.test/repos/owner/repo/git/ref/heads/feat%2Frecovery");
      assert.equal(init?.method, "GET");
      if (mode === "network") throw new Error(secret);
      if (mode === "missing") return jsonResponse({ message: secret }, 404);
      if (mode === "auth") return jsonResponse({ message: secret }, 403);
      if (mode === "http") return jsonResponse({ message: secret }, 500);
      if (mode === "malformed") return jsonResponse({ object: { sha: secret } });
      return jsonResponse({ object: { type: "commit", sha: sha.toUpperCase() } });
    },
  });
  const input = { repo: "owner/repo", branch: "feat/recovery", githubToken: secret };
  assert.ok(github.getBranchHead, "live branch-head reconciliation must be available");
  assert.equal(await github.getBranchHead(input), sha);
  mode = "missing";
  assert.equal(await github.getBranchHead(input), null);
  for (const failure of ["network", "auth", "http", "malformed"]) {
    mode = failure;
    await assert.rejects(() => github.getBranchHead!(input), (err: unknown) => {
      assert.ok(err instanceof GitHubAdapterError);
      assert.equal(String(err).includes(secret), false);
      assert.equal(err.cause, undefined);
      if (mode === "auth") assert.ok(err instanceof GitHubAuthError);
      return true;
    });
  }
});

test("C-08 live review observation paginates threads and reviewers and blocks unprotected unresolved conversations", async () => {
  const headSha = "a".repeat(40);
  const token = "gho_observationToken1234567890abcdef";
  let unresolved = true;
  const variables: Array<Record<string, unknown>> = [];
  let writes = 0;
  const github = createLiveGitHubAdapter({
    apiBaseUrl: "https://api.github.test",
    fetchImpl: async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/graphql") {
        assert.equal(init?.method, "POST");
        assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${token}`);
        const body = JSON.parse(String(init.body));
        assert.match(body.query, /reviewThreads/);
        assert.match(body.query, /reviewRequests/);
        assert.doesNotMatch(body.query, /\bslug\b/, "repo/read:user grants cannot query GraphQL Team.slug");
        assert.equal(body.variables.owner, "owner");
        assert.equal(body.variables.name, "repo");
        assert.equal(body.variables.number, 1);
        variables.push(body.variables);
        if (body.variables.reviewersAfter === null) {
          return reviewObservationResponse(
            headSha, "feat/reviews", [{ isResolved: true }],
            { hasNextPage: true, endCursor: "threads-1" },
            [{ requestedReviewer: { __typename: "User", login: "reviewer-one" } }],
            { hasNextPage: true, endCursor: "reviewers-1" },
          );
        }
        if (body.variables.reviewersAfter === "reviewers-1") {
          assert.equal(body.variables.threadsAfter, "threads-1");
          return reviewObservationResponse(
            headSha, "feat/reviews", [{ isResolved: !unresolved }],
            { hasNextPage: false, endCursor: "threads-2" },
            [{ requestedReviewer: { __typename: "Team" } }],
            { hasNextPage: true, endCursor: "reviewers-2" },
          );
        }
        assert.equal(body.variables.reviewersAfter, "reviewers-2");
        return reviewObservationResponse(
          // A finished connection may be returned again; it must not be recounted.
          headSha, "feat/reviews", [{ isResolved: false }],
          { hasNextPage: false, endCursor: "threads-1" },
          [
            { requestedReviewer: { __typename: "User", login: "reviewer-one" } },
            { requestedReviewer: { __typename: "User", login: "ghp_1234567890abcdefghijklmnop1234567890" } },
          ],
        );
      }
      if (init?.method === "PUT") {
        writes += 1;
        return jsonResponse({ merged: true });
      }
      if (url.pathname.endsWith("/check-runs")) {
        return jsonResponse({ check_runs: [] });
      }
      if (url.pathname.endsWith("/status")) {
        return jsonResponse({ statuses: [] });
      }
      if (url.pathname.endsWith("/reviews")) {
        return jsonResponse([]);
      }
      return jsonResponse({
        number: 1, state: "open", mergeable_state: "clean",
        html_url: "https://github.com/owner/repo/pull/1",
        head: { sha: headSha, ref: "feat/reviews" },
        requested_teams: [{ slug: "maintainers" }],
      });
    },
  });
  const input = { repo: "owner/repo", prNumber: 1, githubToken: token };
  let obs = await github.getPullRequestStatus(input);
  assert.equal(obs.unresolvedReviewThreads, 1);
  assert.equal(obs.branchProtectionSatisfied, true);
  assert.equal(obs.status, "open");
  assert.equal(variables.length, 3);
  assert.deepEqual(obs.requestedReviewers, ["reviewer-one", "team:maintainers", "[REDACTED]"]);
  await assert.rejects(() => github.mergePullRequest({
    ...input, expectedHeadSha: headSha, authorId: "1", authorLogin: "author",
  }), GitHubConflictError);
  assert.equal(writes, 0);
  unresolved = false;
  obs = await github.getPullRequestStatus(input);
  assert.equal(obs.unresolvedReviewThreads, 0);
  assert.equal(obs.status, "approved");
});

test("C-08 live review observation fails closed without exposing HTTP, GraphQL or transport errors", async () => {
  const headSha = "a".repeat(40);
  const secret = "unstructured-private-token";
  let page = 0;
  const failures: Record<string, () => Response> = {
    http: () => jsonResponse({ message: secret }, 500),
    auth: () => jsonResponse({ message: secret }, 403),
    graphql: () => jsonResponse({ errors: [{ message: secret }] }),
    partial: () => jsonResponse({
      data: { repository: { pullRequest: { headRefOid: headSha } } },
      errors: [{ message: secret }],
    }),
    missing: () => jsonResponse({ data: { repository: { pullRequest: null } } }),
    malformed: () => reviewObservationResponse(headSha, "feat/reviews", [
      // Invalid external data must never be treated as resolved.
      JSON.parse('{"isResolved":"false"}'),
    ]),
    cursor: () => reviewObservationResponse(headSha, "feat/reviews", [], {
      hasNextPage: true, endCursor: null,
    }),
    cycle: () => reviewObservationResponse(headSha, "feat/reviews", [], {
      hasNextPage: true, endCursor: "same-cursor",
    }),
    limit: () => reviewObservationResponse(headSha, "feat/reviews", [], {
      hasNextPage: true, endCursor: `cursor-${page++}`,
    }),
    movedHead: () => reviewObservationResponse("b".repeat(40), "feat/reviews"),
    movedBranch: () => reviewObservationResponse(headSha, "feat/other"),
    malformedReviewers: () => reviewObservationResponse(headSha, "feat/reviews", [], undefined, [null]),
    laterPage: () => page++ % 2 === 0
      ? reviewObservationResponse(headSha, "feat/reviews", [], { hasNextPage: true, endCursor: "next" })
      : jsonResponse({ errors: [{ message: secret }] }),
    transport: () => { throw new Error(secret); },
  };
  for (const [scenario, response] of Object.entries(failures)) {
    page = 0;
    let writes = 0;
    const github = createLiveGitHubAdapter({
      apiBaseUrl: "https://api.github.test",
      fetchImpl: async (input, init) => {
        const pathname = new URL(String(input)).pathname;
        if (pathname === "/graphql") return response();
        if (init?.method === "PUT") writes += 1;
        if (pathname.endsWith("/check-runs")) return jsonResponse({ check_runs: [] });
        if (pathname.endsWith("/status")) return jsonResponse({ statuses: [] });
        if (pathname.endsWith("/reviews")) return jsonResponse([]);
        return jsonResponse({
          number: 1, state: "open", mergeable_state: "clean",
          html_url: "https://github.com/owner/repo/pull/1",
          head: { sha: headSha, ref: "feat/reviews" },
        });
      },
    });
    const input = { repo: "owner/repo", prNumber: 1, githubToken: secret };
    const safeFailure = (err: unknown) => {
      assert.ok(err instanceof GitHubAdapterError, scenario);
      assert.equal(String(err).includes(secret), false, scenario);
      assert.equal(err.cause, undefined, scenario);
      if (scenario === "auth") assert.ok(err instanceof GitHubAuthError);
      return true;
    };
    await assert.rejects(() => github.getPullRequestStatus(input), safeFailure, scenario);
    await assert.rejects(() => github.mergePullRequest({
      ...input, expectedHeadSha: headSha, authorId: "1", authorLogin: "author",
    }), safeFailure, scenario);
    assert.equal(writes, 0, scenario);
  }
});

test("C-08 live mergePullRequest: enforces expectedHeadSha & squash merge, maps 409/405 to GitHubConflictError, and reconciles uncertain network errors via remote merged state", async () => {
  const token = "gho_mergeToken1234567890abcdefghijklm";
  const headSha = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const staleSha = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

  let putMode: "ok" | "conflict_409" | "conflict_405" | "network_merged" | "network_unmerged" = "ok";
  let remoteMerged = false;
  let lastPutBody: unknown;

  const mockFetch: typeof fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const method = init?.method ?? "GET";

    if (url.pathname === "/graphql") {
      return reviewObservationResponse(headSha, "feat/merge");
    }

    if (method === "GET" && url.pathname === "/repos/dunalduck2/archon-lite-arena-bob/pulls/12") {
      return jsonResponse({
        number: 12,
        state: remoteMerged ? "closed" : "open",
        merged: remoteMerged,
        draft: false,
        title: "Mergeable PR",
        body: "<!-- archon-intent:intent-merge -->",
        html_url: "https://github.com/dunalduck2/archon-lite-arena-bob/pull/12",
        mergeable_state: "clean",
        head: { sha: headSha, ref: "feat/merge" },
        base: { ref: "main" },
        user: { id: 1002, login: "bob" },
        merged_at: remoteMerged ? "2026-12-20T10:15:00Z" : null,
      });
    }
    if (method === "GET" && url.pathname.endsWith("/check-runs")) {
      return jsonResponse({ check_runs: [] });
    }
    if (method === "GET" && url.pathname.endsWith("/status")) {
      return jsonResponse({ state: "pending", total_count: 0, statuses: [] });
    }
    if (method === "GET" && url.pathname.endsWith("/reviews")) {
      return jsonResponse([]);
    }
    if (method === "PUT" && url.pathname === "/repos/dunalduck2/archon-lite-arena-bob/pulls/12/merge") {
      lastPutBody = JSON.parse(String(init?.body ?? "{}"));
      if (putMode === "ok") {
        remoteMerged = true;
        return jsonResponse({ sha: "cccccccccccccccccccccccccccccccccccccccc", merged: true });
      }
      if (putMode === "conflict_409") {
        return jsonResponse({ message: "Head branch was modified" }, 409);
      }
      if (putMode === "conflict_405") {
        return jsonResponse({ message: "Pull Request is not mergeable" }, 405);
      }
      if (putMode === "network_merged") {
        remoteMerged = true;
        throw new Error("socket hang up");
      }
      if (putMode === "network_unmerged") {
        remoteMerged = false;
        throw new Error("ETIMEDOUT");
      }
    }
    throw new Error(`Unexpected request: ${method} ${url.pathname}`);
  };

  const github = createLiveGitHubAdapter({
    apiBaseUrl: "https://api.github.test",
    fetchImpl: mockFetch,
  });

  // 1. Pre-check rejects stale expectedHeadSha with GitHubConflictError before PUT
  await assert.rejects(
    () =>
      github.mergePullRequest({
        repo: "dunalduck2/archon-lite-arena-bob",
        prNumber: 12,
        expectedHeadSha: staleSha,
        authorId: "1002",
        authorLogin: "bob",
        githubToken: token,
      }),
    (err: unknown) => {
      assert.ok(err instanceof GitHubConflictError);
      assert.equal(err.expectedHeadSha, staleSha);
      assert.equal(err.actualHeadSha, headSha);
      return true;
    },
  );

  // 2. 409 from PUT -> GitHubConflictError
  putMode = "conflict_409";
  await assert.rejects(
    () =>
      github.mergePullRequest({
        repo: "dunalduck2/archon-lite-arena-bob",
        prNumber: 12,
        expectedHeadSha: headSha,
        authorId: "1002",
        authorLogin: "bob",
        githubToken: token,
      }),
    GitHubConflictError,
  );

  // 3. 405 from PUT -> GitHubConflictError
  putMode = "conflict_405";
  await assert.rejects(
    () =>
      github.mergePullRequest({
        repo: "dunalduck2/archon-lite-arena-bob",
        prNumber: 12,
        expectedHeadSha: headSha,
        authorId: "1002",
        authorLogin: "bob",
        githubToken: token,
      }),
    GitHubConflictError,
  );

  // 4. Network error when remote actually merged -> recovers cleanly as merged without retrying PUT
  putMode = "network_merged";
  const recoveredMerge = await github.mergePullRequest({
    repo: "dunalduck2/archon-lite-arena-bob",
    prNumber: 12,
    expectedHeadSha: headSha,
    authorId: "1002",
    authorLogin: "bob",
    githubToken: token,
  });
  assert.equal(recoveredMerge.status, "merged");
  assert.deepEqual(lastPutBody, { sha: headSha, merge_method: "squash" });

  // 5. Network error when remote is NOT merged -> throws GitHubAdapterError (503)
  remoteMerged = false;
  putMode = "network_unmerged";
  await assert.rejects(
    () =>
      github.mergePullRequest({
        repo: "dunalduck2/archon-lite-arena-bob",
        prNumber: 12,
        expectedHeadSha: headSha,
        authorId: "1002",
        authorLogin: "bob",
        githubToken: token,
      }),
    (err: unknown) => {
      assert.ok(err instanceof GitHubAdapterError);
      assert.equal(err.statusCode, 503);
      return true;
    },
  );

  // 6. Clean squash merge succeeds
  remoteMerged = false;
  putMode = "ok";
  const merged = await github.mergePullRequest({
    repo: "dunalduck2/archon-lite-arena-bob",
    prNumber: 12,
    expectedHeadSha: headSha,
    authorId: "1002",
    authorLogin: "bob",
    githubToken: token,
  });
  assert.equal(merged.status, "merged");
  assert.deepEqual(lastPutBody, { sha: headSha, merge_method: "squash" });
});

test("C-02 + C-06 + C-08 live end-to-end (offline bare remote + mock REST): remote worktree clone, real pushBranch SHA, open PR, poll approved, and squash merge", async () => {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "archon-live-e2e-"));
  const bareRoot = path.join(rootDir, "remotes");
  const worktreesDir = path.join(rootDir, "worktrees");

  try {
    const { bareDir } = await createTempBareRepo(bareRoot, "dunalduck2", "archon-lite-arena-bob");
    const bobToken = "gho_bobLiveToken1234567890abcdefghijkl";
    const state: {
      openedPr: {
        number: number;
        title: string;
        body: string;
        headSha: string;
        branch: string;
        merged: boolean;
      } | null;
    } = { openedPr: null };

    const mockFetch: typeof fetch = async (input, init) => {
      const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
      const method = init?.method ?? "GET";

      if (url.pathname === "/graphql") {
        assert.ok(state.openedPr);
        return reviewObservationResponse(state.openedPr.headSha, state.openedPr.branch);
      }

      if (method === "POST" && url.pathname === "/repos/dunalduck2/archon-lite-arena-bob/pulls") {
        const body = JSON.parse(String(init?.body ?? "{}")) as { title: string; body: string; head: string };
        const env = buildEphemeralGitEnv(bareDir);
        const rev = await runGitCommand(["-C", bareDir, "rev-parse", `refs/heads/${body.head}`], {
          env,
        });
        state.openedPr = {
          number: 3,
          title: body.title,
          body: body.body,
          headSha: rev.stdout.trim().toLowerCase(),
          branch: body.head,
          merged: false,
        };
        return jsonResponse(
          {
            number: state.openedPr.number,
            state: "open",
            merged: false,
            draft: false,
            title: state.openedPr.title,
            body: state.openedPr.body,
            html_url: "https://github.com/dunalduck2/archon-lite-arena-bob/pull/3",
            mergeable_state: "clean",
            head: { sha: state.openedPr.headSha, ref: state.openedPr.branch },
            base: { ref: "main" },
            user: { id: 1002, login: "bob" },
          },
          201,
        );
      }

      if (method === "GET" && url.pathname === "/repos/dunalduck2/archon-lite-arena-bob/pulls/3") {
        assert.ok(state.openedPr);
        return jsonResponse({
          number: 3,
          state: state.openedPr.merged ? "closed" : "open",
          merged: state.openedPr.merged,
          draft: false,
          title: state.openedPr.title,
          body: state.openedPr.body,
          html_url: "https://github.com/dunalduck2/archon-lite-arena-bob/pull/3",
          mergeable_state: "clean",
          head: { sha: state.openedPr.headSha, ref: state.openedPr.branch },
          base: { ref: "main" },
          user: { id: 1002, login: "bob" },
        });
      }
      if (method === "GET" && url.pathname.endsWith("/check-runs")) {
        return jsonResponse({ check_runs: [] });
      }
      if (method === "GET" && url.pathname.endsWith("/status")) {
        return jsonResponse({ state: "pending", total_count: 0, statuses: [] });
      }
      if (method === "GET" && url.pathname.endsWith("/reviews")) {
        return jsonResponse([]);
      }
      if (method === "PUT" && url.pathname === "/repos/dunalduck2/archon-lite-arena-bob/pulls/3/merge") {
        assert.ok(state.openedPr);
        const body = JSON.parse(String(init?.body ?? "{}")) as { sha: string; merge_method: string };
        assert.equal(body.sha, state.openedPr.headSha);
        assert.equal(body.merge_method, "squash");
        state.openedPr.merged = true;
        return jsonResponse({ sha: "dddddddddddddddddddddddddddddddddddddddd", merged: true });
      }

      throw new Error(`Unexpected fetch: ${method} ${url.pathname}`);
    };

    const identity = createIdentityStore({
      authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
      admittedGithubIds: ["1002"],
      ownerGithubId: "1002",
      cookieSecret: "test-cookie-secret",
    });
    await identity.migrate();
    await identity.setCredential("1002", "copilotToken", "bob-copilot-token");
    await identity.setCredential("1002", "githubToken", bobToken);

    const github = createGitHubAdapter({
      mode: "live",
      apiBaseUrl: "https://api.github.test",
      gitBaseUrl: bareRoot,
      fetchImpl: mockFetch,
    });
    const adapter = createOfflineCopilotAdapter();
    const memory = createTestMemoryStore();
    const sessions = createTestSessionStore({
      adapter,
      identity,
      github,
      worktreesDir,
      gitBaseUrl: bareRoot,
      prPollIntervalMs: 50,
    });
    const agentTools = createAgentTools({
      sessions,
      memory,
      github,
      devContainerRunner: createStandinDevContainerRunner(),
    });
    adapter.setToolProvider?.(agentTools.createToolSet);

    try {
      const bob = { githubId: "1002", login: "bob" };
      const session = await sessions.createSession(bob, {
        title: "Live Bob PR",
        repository: "dunalduck2/archon-lite-arena-bob",
      });
      await sessions.submitPrompt(
        session.id,
        bob,
        '[fixture:pr-workflow] repo="dunalduck2/archon-lite-arena-bob" branch="feat/bob-live" title="Bob Live PR"',
      );

      // Wait for PR to be opened, polled as approved (no-CI/no-review repo), and squash-merged to finished!
      const deadline = Date.now() + 8_000;
      while (Date.now() < deadline) {
        const snap = await sessions.getSession(session.id);
        if (snap.runs[0]?.status === "finished" && snap.pullRequests?.[0]?.status === "merged") {
          break;
        }
        await new Promise((r) => setTimeout(r, 50));
      }

      const finalSnap = await sessions.getSession(session.id);
      assert.equal(finalSnap.runs[0]?.status, "finished");
      assert.equal(finalSnap.pullRequests?.[0]?.status, "merged");
      assert.equal(finalSnap.pullRequests?.[0]?.prNumber, 3);
      assert.equal(finalSnap.pullRequests?.[0]?.headSha, state.openedPr?.headSha);
      assert.equal(state.openedPr?.merged, true);
    } finally {
      await sessions.dispose();
      await adapter.dispose();
      await github.dispose();
      await memory.dispose();
      await identity.dispose();
    }
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
});
