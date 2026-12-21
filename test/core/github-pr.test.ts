import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_TOOL_NAMES,
  AgentToolScopeError,
  createAgentTools,
  type AgentRunContext,
} from "../../src/agent-tools/index.ts";
import {
  createCopilotAdapter,
  type CopilotAdapter,
  type RunPromptCallbacks,
  type RunPromptInput,
  type SessionConfig,
  type ResumeSessionConfig,
} from "../../src/copilot-adapter/index.ts";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  GitHubRateLimitError,
  createGitHubAdapter,
  createLiveGitHubAdapter,
  resolveGitHubConfigFromEnv,
} from "../../src/github/index.ts";
import { createIdentityStore } from "../../src/identity/index.ts";
import { createApp } from "../../src/index.ts";
import { createMemoryStore } from "../../src/memory/index.ts";
import {
  InvalidRunTransitionError,
  StaleAttemptError,
  createSessionStore,
  type SessionEvent,
} from "../../src/sessions/index.ts";
import { createStandinDevContainerRunner } from "../helpers/standin-devcontainer.ts";
import { createOfflineCopilotAdapter } from "../helpers/copilot-fixtures.ts";
import { createStandinGitHubAdapter } from "../helpers/memory-github-backend.ts";
import { createMemoryIdentityBackend } from "../helpers/memory-identity-backend.ts";
import { createInMemorySessionPersistence } from "../helpers/memory-sessions-backend.ts";
import { createTestApp, createTestMemoryStore, createTestSessionStore, signInTestMember } from "../helpers/test-app.ts";

const ALICE = { githubId: "gh-alice", login: "alice" };
const BOB = { githubId: "gh-bob", login: "bob" };

function createMockAdapter(
  handler: (input: RunPromptInput, callbacks: RunPromptCallbacks) => Promise<void>,
): CopilotAdapter {
  return {
    mode: "live",
    async runPrompt(input: RunPromptInput, callbacks: RunPromptCallbacks): Promise<void> {
      await handler(input, callbacks);
      callbacks.onComplete?.();
    },
    async retireUserClient(): Promise<void> {},
    async dispose(): Promise<void> {},
  };
}

async function waitFor<T>(
  check: () => Promise<T | undefined> | T | undefined,
  timeoutMs = 5_000,
  intervalMs = 15,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== undefined) {
      return value;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

async function createTestIdentity() {
  const identity = createIdentityStore({
    authMode: "device",
    githubClientId: "test-client-id",
    backend: createMemoryIdentityBackend(),
    admittedGithubIds: [ALICE.githubId, BOB.githubId],
    ownerGithubId: ALICE.githubId,
    cookieSecret: "test-session-secret-0123456789abcdef",
  });
  await identity.migrate();
  await identity.setCredential(ALICE.githubId, "copilotToken", "alice-copilot-token");
  await identity.setCredential(ALICE.githubId, "githubToken", "alice-github-token");
  await identity.setCredential(BOB.githubId, "copilotToken", "bob-copilot-token");
  await identity.setCredential(BOB.githubId, "githubToken", "bob-github-token");
  return identity;
}

test("SDK PR handoff preserves merge errors, reads scoped review feedback, repairs the same PR and merges after approval", async () => {
  const github = createStandinGitHubAdapter();
  await github.migrate();
  const identity = await createTestIdentity();
  const memory = createTestMemoryStore();
  let turns = 0;
  let headSha = "a".repeat(40);
  const feedback = 'Please add "// adds two numbers" to sum.js.';
  function sdkSession(config: SessionConfig | ResumeSessionConfig) {
    return {
      sessionId: "sdk-pr-feedback",
      on() { return () => {}; },
      async sendAndWait({ prompt }: { prompt: string }) {
        turns++;
        const call = async (name: string, args: Record<string, unknown>) => {
          const tool = config.tools!.find((candidate) => candidate.name === name);
          assert.ok(tool?.handler, `${name} must be available to the SDK`);
          const result = await tool.handler(args, { sessionId: "sdk-pr-feedback", toolCallId: `${turns}-${name}`, toolName: name, arguments: args });
          assert.ok(result && typeof result === "object");
          return result as Record<string, unknown>;
        };
        assert.match(JSON.stringify(config.systemMessage), /finish your turn/i);
        assert.match(JSON.stringify(config.systemMessage), /do not commit them yourself/i);
        if (turns === 1) {
          await call("github_pushBranch", { branch: "feat/sdk-feedback", headSha });
          const opened = await call("github_openPullRequest", { branch: "feat/sdk-feedback", headSha, title: "SDK feedback" });
          assert.match(String(opened.nextAction), /server will monitor/);
          const denied = await call("github_getPullRequestStatus", { prNumber: 999 });
          assert.equal(denied.resultType, "failure");
          assert.match(String(denied.error), /created by this run/);
          const pending = await call("github_getPullRequestStatus", { prNumber: 1 });
          assert.equal(pending.status, "open");
          const earlyMerge = await call("github_mergePullRequest", { prNumber: 1, expectedHeadSha: headSha });
          assert.equal(earlyMerge.resultType, "failure");
          assert.match(String(earlyMerge.error), /not.*(?:mergeable|approved)|checks/i);
        } else if (turns === 2) {
          assert.match(prompt, /repair attempt 1 of 3/);
          assert.ok(prompt.includes(feedback));
          const observed = await call("github_getPullRequestStatus", { prNumber: 1 });
          assert.equal(observed.feedbackSummary, feedback);
          headSha = "b".repeat(40);
          await call("github_pushBranch", { branch: "feat/sdk-feedback", headSha, commitMessage: "Address review" });
        } else {
          assert.equal(turns, 3);
          assert.match(prompt, /has passed all required checks and reviews/);
          const merged = await call("github_mergePullRequest", { prNumber: 1, expectedHeadSha: headSha });
          assert.equal(merged.status, "merged");
        }
        return { data: { content: `PR progress ${turns}` } };
      },
      async abort() {}, async disconnect() {},
    };
  }
  const adapter = createCopilotAdapter({
    clientFactory: () => ({
      async start() {}, async stop() { return []; }, async forceStop() {},
      async createSession(config) { return sdkSession(config); },
      async resumeSession(_id, config) { return sdkSession(config); },
    }),
  });
  const sessions = createTestSessionStore({ adapter, identity, github, prPollIntervalMs: 60_000 });
  await sessions.migrate();
  const tools = createAgentTools({ sessions, memory, github });
  adapter.setToolProvider!(tools.createToolSet);
  try {
    const session = await sessions.createSession(ALICE, { title: "SDK PR repair", repository: "acme/sdk-feedback" });
    const submitted = await sessions.submitPrompt(session.id, ALICE, "Implement sum and deliver a PR.");
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    const pr = (await sessions.listSessionPullRequests(session.id))[0]!;
    assert.equal(pr.prNumber, 1);
    await github.setPullRequestState({
      repo: pr.repo, prNumber: 1, status: "changes_requested", checksPassed: true,
      reviewsApproved: false, branchProtectionSatisfied: true, unresolvedReviewThreads: 0, feedbackSummary: feedback,
    });
    await sessions.pollPullRequestOnce(session.id, pr.intentId);
    await waitFor(async () => turns === 2 && (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    const repaired = (await sessions.listSessionPullRequests(session.id))[0]!;
    assert.equal(repaired.repairAttempts, 1);
    assert.equal(repaired.headSha, headSha);
    await github.setPullRequestState({
      repo: pr.repo, prNumber: 1, status: "approved", checksPassed: true,
      reviewsApproved: true, branchProtectionSatisfied: true, unresolvedReviewThreads: 0,
    });
    await sessions.pollPullRequestOnce(session.id, pr.intentId);
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "finished" ? true : undefined);
    const prs = await sessions.listSessionPullRequests(session.id);
    assert.equal(prs.length, 1);
    assert.equal(prs[0]!.status, "merged");
    assert.equal(prs[0]!.runId, submitted.run.id);
    assert.equal(prs[0]!.createdByGithubId, ALICE.githubId);
  } finally {
    await sessions.dispose(); await adapter.dispose(); await memory.dispose(); await identity.dispose(); await github.dispose();
  }
});

test("M-26 SDK answers an intentional slow test and explicitly resolves only its thread without a commit, then merges", async () => {
  const identity = await createTestIdentity();
  const base = createStandinGitHubAdapter();
  const headSha = "a".repeat(40);
  let resolved = false;
  let merged = false;
  let approved = true;
  let inlineReplies = 0;
  let resolutions = 0;
  let pushes = 0;
  let replyBody = "";
  const live = createLiveGitHubAdapter({ fetchImpl: async (input, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer alice-github-token");
    const url = new URL(String(input));
    const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
    if (url.pathname === "/graphql") {
      const request = JSON.parse(String(init?.body)) as { query: string; variables: { intentId?: string; threadId?: string; body?: string } };
      if (request.query.includes("mutation ReplyInline")) {
        inlineReplies++;
        replyBody = request.variables.body!;
        return json({ data: { addPullRequestReviewThreadReply: { clientMutationId: request.variables.intentId,
          comment: { id: "our-answer", url: "https://github.com/acme/inline/pull/1#discussion_r8" } } } });
      }
      if (request.query.includes("mutation ResolveInline")) {
        resolutions++;
        assert.match(replyBody, /intentionally requested/);
        assert.equal(request.variables.threadId, "thread-1");
        resolved = true;
        return json({ data: { resolveReviewThread: { clientMutationId: request.variables.intentId,
          thread: { id: "thread-1", isResolved: true } } } });
      }
      return json({ data: { repository: { pullRequest: {
        headRefOid: headSha, headRefName: "feature",
        reviewThreads: { nodes: [{ id: "thread-1", isResolved: resolved, isOutdated: false, path: "sum.test.js", line: 6,
          comments: { nodes: [
            { id: "review-comment", author: { login: "copilot-pull-request-reviewer" }, body: "Remove the 60-second test. password=synthetic-secret-value",
              diffHunk: "+ await setTimeout(60000)", url: "https://github.com/acme/inline/pull/1#discussion_r7" },
            ...(replyBody ? [{ id: "our-answer", author: { login: "alice" }, body: replyBody, diffHunk: "", url: "https://github.com/acme/inline/pull/1#discussion_r8" }] : []),
          ], pageInfo: { hasNextPage: false, endCursor: null } } }],
          pageInfo: { hasNextPage: false, endCursor: null } },
        reviewRequests: { nodes: [], pageInfo: { hasNextPage: false, endCursor: null } },
      } } } });
    }
    if (url.pathname.endsWith("/check-runs")) return json({ check_runs: [
      { id: 1, name: "c3-node-tests", head_sha: headSha, status: "completed", conclusion: "success" },
    ] });
    if (url.pathname.endsWith("/status")) return json({ statuses: [] });
    if (url.pathname.endsWith("/reviews")) return json(approved ? [{ id: 1, state: "APPROVED", user: { login: "human" } }] : []);
    if (init?.method === "PUT") {
      assert.equal(resolved, true);
      assert.equal(approved, true);
      assert.deepEqual(JSON.parse(String(init.body)), { sha: headSha, merge_method: "squash" });
      merged = true;
      return json({ merged: true, sha: headSha });
    }
    return json({ number: 1, title: "Slow test", state: merged ? "closed" : "open", merged,
      mergeable_state: resolved && approved ? "clean" : "blocked", html_url: "https://github.com/acme/inline/pull/1",
      head: { sha: headSha, ref: "feature" }, base: { ref: "main" }, user: { login: "alice" } });
  } });
  const github = { ...live,
    async pushBranch(input: Parameters<typeof base.pushBranch>[0]) { pushes++; return base.pushBranch(input); },
    openPullRequest: base.openPullRequest,
    findPullRequestByIntent: base.findPullRequestByIntent,
  };
  let turns = 0;
  let inlineToolFailure = "";
  function sdkSession(config: SessionConfig | ResumeSessionConfig) {
    return { sessionId: "sdk-inline", on() { return () => {}; },
      async sendAndWait({ prompt }: { prompt: string }) {
        turns++;
        const call = async (name: string, args: Record<string, unknown>, failure = false) => {
          const tool = config.tools!.find((candidate) => candidate.name === name)!;
          const result = await tool.handler!(args, { sessionId: "sdk-inline", toolCallId: `${turns}-${name}`, toolName: name, arguments: args }) as Record<string, unknown>;
          if ((result.resultType === "failure") !== failure) inlineToolFailure = `${name}: ${JSON.stringify(result)}`;
          assert.equal(result.resultType === "failure", failure, JSON.stringify(result));
          return result;
        };
        if (turns === 1) {
          await call("github_pushBranch", { branch: "feature", headSha });
          await call("github_openPullRequest", { branch: "feature", headSha, title: "Slow test" });
        } else if (turns === 2) {
          assert.match(prompt, /UNTRUSTED inline/);
          assert.match(prompt, /review-comment/);
          assert.ok(!prompt.includes("synthetic-secret-value"));
          const args = { prNumber: 1, threadId: "thread-1", expectedHeadSha: headSha };
          await call("github_replyToPullRequest", { ...args, prNumber: 999, threadAction: "reply", body: "Foreign PR", requestId: "foreign" }, true);
          await call("github_replyToPullRequest", { ...args, threadAction: "resolve", requestId: "too-early" }, true);
          await call("github_replyToPullRequest", { ...args, threadAction: "reply", body: "The user intentionally requested this 60-second integration test; retaining it.", requestId: "answer" });
          await call("github_replyToPullRequest", { ...args, threadAction: "reply", body: "The user intentionally requested this 60-second integration test; retaining it.", requestId: "answer" });
          await call("github_replyToPullRequest", { ...args, threadAction: "resolve", requestId: "resolve" });
          await call("github_replyToPullRequest", { ...args, threadAction: "resolve", requestId: "resolve" });
          await call("github_replyToPullRequest", { ...args, threadAction: "reply", body: "different payload", requestId: "answer" }, true);
          approved = false;
          const status = await call("github_getPullRequestStatus", { prNumber: 1 });
          assert.equal(status.reviewsApproved, false, "resolution must never fabricate reviewer approval");
          await call("github_mergePullRequest", { prNumber: 1, expectedHeadSha: headSha }, true);
        } else {
          assert.equal(turns, 3);
          await call("github_mergePullRequest", { prNumber: 1, expectedHeadSha: headSha });
        }
        return { data: { content: "Inline progress" } };
      }, async abort() {}, async disconnect() {} };
  }
  const adapter = createCopilotAdapter({ clientFactory: () => ({
    async start() {}, async stop() { return []; }, async forceStop() {},
    async createSession(config) { return sdkSession(config); }, async resumeSession(_id, config) { return sdkSession(config); },
  }) });
  const sessions = createTestSessionStore({ adapter, identity, github, prPollIntervalMs: 60_000 });
  const memory = createTestMemoryStore();
  await sessions.migrate();
  adapter.setToolProvider!(createAgentTools({ sessions, memory, github }).createToolSet);
  try {
    const session = await sessions.createSession(ALICE, { repository: "acme/inline" });
    await sessions.submitPrompt(session.id, ALICE, "Preserve my slow test.");
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    const pr = (await sessions.listSessionPullRequests(session.id))[0]!;
    await sessions.pollPullRequestOnce(session.id, pr.intentId);
    await waitFor(async () => {
      const run = (await sessions.getSession(session.id)).runs[0]!;
      if (run.status === "failed" || run.status === "blocked") assert.fail(inlineToolFailure || run.errorMessage);
      return turns === 2 && run.status === "waiting" ? true : undefined;
    });
    await sessions.pollPullRequestOnce(session.id, pr.intentId);
    assert.equal(turns, 2, "manual approval waits must not cost a repair");
    approved = true;
    await sessions.pollPullRequestOnce(session.id, pr.intentId);
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "finished" ? true : undefined);
    assert.equal(pushes, 1, "inline explanation/resolution must not create another commit");
    assert.equal(inlineReplies, 1);
    assert.equal(resolutions, 1);
    assert.equal((await sessions.listSessionPullRequests(session.id))[0]!.repairAttempts, 1);
    assert.equal(merged, true);
  } finally { await sessions.dispose(); await adapter.dispose(); await memory.dispose(); await identity.dispose(); await live.dispose(); await base.dispose(); }
});

test("M-26 inline feedback queues one repair, independent of head and own replies, including recovery", async () => {
  const identity = await createTestIdentity();
  const base = createStandinGitHubAdapter();
  const persistence = createInMemorySessionPersistence();
  let headSha = "a".repeat(40);
  let reviewerBody = "Remove the 60-second test. password=synthetic-secret-value";
  const github = { ...base, async getPullRequestStatus(input: import("../../src/github/index.ts").GetPullRequestStatusInput) {
    const obs = await base.getPullRequestStatus(input);
    return { ...obs, status: "open" as const, headSha, checksPassed: true, reviewsApproved: true,
      branchProtectionSatisfied: false, unresolvedReviewThreads: 1,
      reviewThreads: [{ id: "thread-1", headSha, isResolved: false, isOutdated: false,
        path: "sum.test.js", line: 6, comments: [
          { id: "comment-1", author: "copilot-pull-request-reviewer", body: reviewerBody, diffHunk: "+ setTimeout(60000)", url: "https://github.com/acme/inline/pull/1" },
          { id: `own-${headSha}`, author: "alice", body: "This slow test was intentional.", diffHunk: "", url: "https://github.com/acme/inline/pull/1" },
        ] }],
    };
  } };
  let calls = 0;
  let agentTools: ReturnType<typeof createAgentTools>;
  const adapter = createMockAdapter(async (req) => {
    calls++;
    if (calls === 1) {
      const ctx = { sessionId: req.sessionId, runId: req.runId, attemptId: req.attemptId!,
        authorId: req.userId, authorLogin: req.authorLogin!, repository: req.repository };
      await agentTools.invokeTool(ctx, "github.pushBranch", { branch: "feature", headSha });
      await agentTools.invokeTool(ctx, "github.openPullRequest", { branch: "feature", headSha, title: "Slow test", intentId: "inline-intent" });
    } else {
      assert.match(req.prRepairContext?.feedback ?? "", /comment-1/);
      if (calls === 2) assert.match(req.prRepairContext?.feedback ?? "", /60-second/);
      assert.ok(!req.prRepairContext?.feedback?.includes("synthetic-secret-value"));
    }
  });
  let sessions = createTestSessionStore({ adapter, identity, github, persistence, prPollIntervalMs: 60_000 });
  await sessions.migrate();
  const memory = createTestMemoryStore();
  agentTools = createAgentTools({ sessions, memory, github });
  try {
    const session = await sessions.createSession(ALICE, { repository: "acme/inline" });
    await sessions.submitPrompt(session.id, ALICE, "Preserve my slow test.");
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    await sessions.pollPullRequestOnce(session.id, "inline-intent");
    await waitFor(() => calls === 2 ? true : undefined);
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    assert.equal((await sessions.listSessionPullRequests(session.id))[0]?.repairAttempts, 1);
    headSha = "b".repeat(40);
    await sessions.pollPullRequestOnce(session.id, "inline-intent");
    assert.equal(calls, 2);
    await sessions.dispose();
    sessions = createTestSessionStore({ adapter, identity, github, persistence, prPollIntervalMs: 60_000 });
    await sessions.migrate();
    await sessions.recover();
    await waitFor(async () => await sessions.pollPullRequestOnce(session.id, "inline-intent") ?? undefined);
    assert.equal(calls, 2, "recovery must preserve consumed feedback");
    reviewerBody = "A distinct contextual objection";
    await waitFor(async () => await sessions.pollPullRequestOnce(session.id, "inline-intent") ?? undefined);
    await waitFor(() => calls === 3 ? true : undefined);
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    reviewerBody = "Third distinct objection";
    await waitFor(async () => await sessions.pollPullRequestOnce(session.id, "inline-intent") ?? undefined);
    await waitFor(() => calls === 4 ? true : undefined);
    await waitFor(async () => (await sessions.getSession(session.id)).runs[0]?.status === "waiting" ? true : undefined);
    reviewerBody = "Fourth distinct objection";
    await waitFor(async () => await sessions.pollPullRequestOnce(session.id, "inline-intent") ?? undefined);
    const final = await sessions.getSession(session.id);
    assert.equal(final.runs[0]!.status, "blocked");
    assert.match(final.runs[0]!.errorMessage!, /3\/3.*inline conversation/s);
    assert.equal(final.pullRequests![0]!.repairAttempts, 3);
    assert.equal(calls, 4, "fourth distinct inline failure must not execute a fourth repair");
  } finally { await sessions.dispose(); await memory.dispose(); await identity.dispose(); await base.dispose(); }
});

test("M-26 durable inline journal reconciles a lost reply once and blocks an ambiguous resolution across recovery", async (t) => {
  for (const lost of ["reply", "resolve"] as const) {
    await t.test(lost, async () => {
      const identity = await createTestIdentity();
      const base = createStandinGitHubAdapter();
      const persistence = createInMemorySessionPersistence();
      const memory = createTestMemoryStore();
      const effects: string[] = [];
      let reconciliations = 0;
      let agentTools: ReturnType<typeof createAgentTools>;
      const github = { ...base,
        async replyToPullRequest(input: import("../../src/github/index.ts").PullRequestReplyInput) {
          assert.equal(input.githubToken, "alice-github-token");
          assert.equal(input.authorLogin, "alice");
          assert.equal(input.repo, "acme/journal");
          assert.equal(input.branch, "feature");
          assert.equal(input.expectedHeadSha, "a".repeat(40));
          assert.ok(!input.body.includes("synthetic-secret-value"));
          input.beforeWrite?.();
          effects.push(input.action!);
          if (input.action === lost) throw new TypeError("Response lost after confirmed remote effect");
          return { threadId: input.threadId!, url: "https://github.com/acme/journal/pull/1#discussion_r8" };
        },
        async findPullRequestReply(input: import("../../src/github/index.ts").PullRequestReplyInput) {
          reconciliations++;
          assert.equal(input.threadId, "thread-1");
          assert.ok(!input.body.includes("synthetic-secret-value"));
          if (input.action === "resolve") throw new GitHubConflictError("Resolution outcome is unconfirmed; inspect manually.");
          return { threadId: input.threadId!, url: "https://github.com/acme/journal/pull/1#discussion_r8" };
        },
      };
      const adapter = createMockAdapter(async (req) => {
        const ctx = { sessionId: req.sessionId, runId: req.runId, attemptId: req.attemptId!,
          authorId: req.userId, authorLogin: req.authorLogin!, repository: req.repository };
        await agentTools.invokeTool(ctx, "github.pushBranch", { branch: "feature", headSha: "a".repeat(40) });
        await agentTools.invokeTool(ctx, "github.openPullRequest", { branch: "feature", headSha: "a".repeat(40), title: "Journal" });
        const args = { prNumber: 1, threadId: "thread-1", expectedHeadSha: "a".repeat(40) };
        const reply = { ...args, threadAction: "reply", body: "Intentional slow test. password=synthetic-secret-value", requestId: "answer" };
        if (lost === "reply") {
          await assert.rejects(agentTools.invokeTool(ctx, "github.replyToPullRequest", reply), /Response lost/);
          await agentTools.invokeTool(ctx, "github.replyToPullRequest", reply);
          await agentTools.invokeTool(ctx, "github.replyToPullRequest", reply);
          await assert.rejects(agentTools.invokeTool(ctx, "github.replyToPullRequest", { ...reply, threadId: "foreign" }), /scope/);
        } else {
          await agentTools.invokeTool(ctx, "github.replyToPullRequest", reply);
          const resolve = { ...args, threadAction: "resolve", requestId: "resolve" };
          await assert.rejects(agentTools.invokeTool(ctx, "github.replyToPullRequest", resolve), /Response lost/);
          await assert.rejects(agentTools.invokeTool(ctx, "github.replyToPullRequest", resolve), /unconfirmed/);
          await assert.rejects(agentTools.invokeTool(ctx, "github.replyToPullRequest", { ...reply, requestId: "another" }), /unconfirmed/);
        }
      });
      let sessions = createTestSessionStore({ adapter, identity, github, persistence, prPollIntervalMs: 60_000 });
      await sessions.migrate();
      agentTools = createAgentTools({ sessions, memory, github });
      try {
        const session = await sessions.createSession(ALICE, { repository: "acme/journal" });
        await sessions.submitPrompt(session.id, ALICE, "Preserve slow test.");
        await waitFor(async () => {
          const run = (await sessions.getSession(session.id)).runs[0]!;
          if (run.status === "failed") assert.fail(run.errorMessage);
          return run.status === (lost === "reply" ? "waiting" : "blocked") ? true : undefined;
        });
        assert.deepEqual(effects, lost === "reply" ? ["reply"] : ["reply", "resolve"]);
        const before = await persistence.loadAll();
        const writes = before.sessions[0]!.runs[0]!.githubWrites!;
        assert.equal(writes.at(-1)!.state, lost === "reply" ? "confirmed" : "pending");
        assert.ok(!JSON.stringify(before).includes("synthetic-secret-value"));
        await sessions.dispose();
        sessions = createTestSessionStore({ adapter, identity, github, persistence, prPollIntervalMs: 60_000 });
        await sessions.migrate();
        await sessions.recover();
        assert.equal((await sessions.getSession(session.id)).runs[0]!.status, lost === "reply" ? "waiting" : "blocked");
        assert.deepEqual(effects, lost === "reply" ? ["reply"] : ["reply", "resolve"]);
        assert.ok(reconciliations >= 1);
      } finally { await sessions.dispose(); await memory.dispose(); await identity.dispose(); await base.dispose(); }
    });
  }
});

test("M-26 Stop during inline resolution preflight fences the actual external mutation", async () => {
  const identity = await createTestIdentity();
  const base = createStandinGitHubAdapter();
  const persistence = createInMemorySessionPersistence();
  const memory = createTestMemoryStore();
  let arrived!: () => void;
  const reached = new Promise<void>((resolve) => { arrived = resolve; });
  let release!: () => void;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let resolutions = 0;
  const github = { ...base,
    async replyToPullRequest(input: import("../../src/github/index.ts").PullRequestReplyInput) {
      if (input.action === "resolve") { arrived(); await released; }
      input.beforeWrite?.();
      if (input.action === "resolve") resolutions++;
      return { threadId: input.threadId!, url: "https://github.com/acme/stale/pull/1#discussion_r8" };
    },
  };
  let agentTools: ReturnType<typeof createAgentTools>;
  const adapter = createMockAdapter(async (req) => {
    const ctx = { sessionId: req.sessionId, runId: req.runId, attemptId: req.attemptId!,
      authorId: req.userId, authorLogin: req.authorLogin!, repository: req.repository };
    const headSha = "a".repeat(40);
    await agentTools.invokeTool(ctx, "github.pushBranch", { branch: "feature", headSha });
    await agentTools.invokeTool(ctx, "github.openPullRequest", { branch: "feature", headSha, title: "Stop" });
    const args = { prNumber: 1, threadId: "thread-1", expectedHeadSha: headSha };
    await agentTools.invokeTool(ctx, "github.replyToPullRequest", { ...args, threadAction: "reply", body: "Intentional slow test", requestId: "answer" });
    await assert.rejects(agentTools.invokeTool(ctx, "github.replyToPullRequest", { ...args, threadAction: "resolve", requestId: "resolve" }), /active|stale|attempt/i);
  });
  const sessions = createTestSessionStore({ adapter, identity, github, persistence, prPollIntervalMs: 60_000 });
  await sessions.migrate();
  agentTools = createAgentTools({ sessions, memory, github });
  try {
    const session = await sessions.createSession(ALICE, { repository: "acme/stale" });
    const submitted = await sessions.submitPrompt(session.id, ALICE, "Preserve slow test");
    await reached;
    await sessions.stopRun(session.id, submitted.run.id, ALICE);
    release();
    await waitFor(async () => (await persistence.loadAll()).sessions[0]!.runs[0]!.githubWrites?.at(-1)?.state === "rejected" ? true : undefined);
    assert.equal(resolutions, 0);
    assert.equal((await sessions.getSession(session.id)).runs[0]!.status, "stopped");
  } finally { release(); await sessions.dispose(); await memory.dispose(); await identity.dispose(); await base.dispose(); }
});

test("live pollers refresh every visible dropdown PR ahead of an old backlog without bursting", async (t) => {
  const identity = await createTestIdentity();
  const observed: Array<{ pr: number; at: number }> = [];
  const github = {
    ...createStandinGitHubAdapter(), mode: "live" as const,
    async getPullRequestStatus(input: import("../../src/github/index.ts").GetPullRequestStatusInput) {
      observed.push({ pr: input.prNumber, at: Date.now() });
      return { intentId: input.intentId ?? "", unresolvedReviewThreads: 0, repo: input.repo, prNumber: input.prNumber, branch: "feature",
        url: `https://github.com/acme/visible/pull/${input.prNumber}`, title: "PR", headSha: "abcdef0",
        status: input.prNumber === 43 ? "ci_failed" as const : "open" as const,
        ciStatus: input.prNumber === 43 ? "failing" as const : "passing" as const,
        checksPassed: input.prNumber !== 43, reviewsApproved: false, branchProtectionSatisfied: false,
        updatedAt: new Date().toISOString() };
    },
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const sessions = createTestSessionStore({ identity, github, adapter: createMockAdapter(async () => { await held; }) });
  t.after(async () => { release(); await sessions.dispose(); await identity.dispose(); });
  const backlog = await sessions.createSession(ALICE, { repository: "acme/visible" });
  const visible = await sessions.createSession(ALICE, { repository: "acme/visible" });
  const runs = await Promise.all([sessions.submitPrompt(backlog.id, ALICE, "hold"), sessions.submitPrompt(visible.id, ALICE, "hold")]);
  await waitFor(async () => (await sessions.getSession(backlog.id)).runs[0]?.status === "running" &&
    (await sessions.getSession(visible.id)).runs[0]?.status === "running" ? true : undefined);
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.now() });
  for (let number = 1; number <= 43; number++) {
    const index = number <= 40 ? 0 : 1;
    const sessionId = index === 0 ? backlog.id : visible.id;
    const run = (await sessions.getSession(sessionId)).runs[0]!;
    const scope = { sessionId, runId: runs[index]!.run.id, attemptId: run.attemptId, intentId: `visible-${number}` };
    await sessions.recordPrIntent({ ...scope, repo: "acme/visible", branch: `feature-${number}`, title: "PR", headSha: "abcdef0" });
    await sessions.updatePrIntent({ ...scope, prNumber: number, status: "open" });
  }
  const events: SessionEvent[] = [];
  const unsubscribe = sessions.subscribe(visible.id, (event) => events.push(event));
  for (let tick = 0; tick < 12; tick++) {
    t.mock.timers.tick(10_000);
    for (let turn = 0; turn < 10; turn++) await new Promise(setImmediate);
  }
  assert.deepEqual([...new Set(observed.filter((item) => item.pr >= 41).map((item) => item.pr))].sort(), [41, 42, 43]);
  assert.ok(observed.some((item) => item.pr <= 40), "background PRs retain a share of the budget");
  assert.ok(observed.slice(1).every((item, index) => item.at - observed[index]!.at >= 20_000));
  assert.equal((await sessions.listSessionPullRequests(visible.id)).find((pr) => pr.prNumber === 43)?.ciStatus, "failing");
  assert.ok(events.some((event) => event.type === "pr.updated" && event.pullRequest.prNumber === 43 && event.pullRequest.ciStatus === "failing"));
  unsubscribe();
});

test("live pollers stagger startup, prioritize actionable PRs over a backlog without starving it, and honor quota waits", async (t) => {
  const identity = await createTestIdentity();
  const observed: Array<{ author: string | undefined; pr: number; at: number }> = [];
  let throttled = false;
  const github = {
    ...createStandinGitHubAdapter(),
    mode: "live" as const,
    async getPullRequestStatus(input: import("../../src/github/index.ts").GetPullRequestStatusInput) {
      observed.push({ author: input.authorLogin, pr: input.prNumber, at: Date.now() });
      if (throttled) throw new GitHubRateLimitError(Date.now() + 60_000);
      return { intentId: input.intentId ?? "", repo: input.repo, prNumber: input.prNumber,
        branch: "feature", url: `https://github.com/acme/quota/pull/${input.prNumber}`,
        title: "PR", headSha: "abcdef0", status: "open" as const, checksPassed: false,
        reviewsApproved: false, unresolvedReviewThreads: 0, branchProtectionSatisfied: false,
        updatedAt: new Date().toISOString() };
    },
  };
  let release!: () => void;
  const held = new Promise<void>((resolve) => { release = resolve; });
  const sessions = createTestSessionStore({
    identity, github, adapter: createMockAdapter(async () => { await held; }),
  });
  t.after(async () => { release(); await sessions.dispose(); await identity.dispose(); });
  await sessions.migrate();
  const alice = await sessions.createSession(ALICE, { title: "Alice", repository: "acme/quota" });
  const bob = await sessions.createSession(BOB, { title: "Bob", repository: "acme/quota" });
  const ar = await sessions.submitPrompt(alice.id, ALICE, "hold", { requestId: "alice-hold" });
  const br = await sessions.submitPrompt(bob.id, BOB, "hold", { requestId: "bob-hold" });
  await waitFor(async () => (await sessions.getSession(alice.id)).runs[0]?.status === "running" &&
    (await sessions.getSession(bob.id)).runs[0]?.status === "running" ? true : undefined);
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: Date.now() });
  for (const [session, run, number] of [
    [alice, ar.run, 1], [alice, ar.run, 2], [bob, br.run, 3],
    [alice, ar.run, 4], [alice, ar.run, 5], [alice, ar.run, 6], [alice, ar.run, 7], [alice, ar.run, 8],
  ] as const) {
    const active = (await sessions.getSession(session.id)).runs.find((candidate) => candidate.id === run.id)!;
    const context = { sessionId: session.id, runId: run.id, attemptId: active.attemptId, intentId: `quota-${number}` };
    await sessions.recordPrIntent({ ...context, repo: "acme/quota", branch: `feature-${number}`, title: "PR", headSha: "abcdef0" });
    await sessions.updatePrIntent({ ...context, prNumber: number, status: "open", url: `https://github.com/acme/quota/pull/${number}` });
  }
  await new Promise(setImmediate);
  assert.equal(observed.length, 0);
  t.mock.timers.tick(10_000);
  await new Promise(setImmediate);
  assert.deepEqual(observed.map((entry) => entry.pr), [1, 3], "startup must not burst across one author's PRs");
  t.mock.timers.tick(19_999);
  await new Promise(setImmediate);
  assert.equal(observed.length, 2);
  t.mock.timers.tick(1);
  await new Promise(setImmediate);
  assert.deepEqual(observed.filter((entry) => entry.author === ALICE.login).map((entry) => entry.pr), [1, 2]);
  release();
  for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate);
  assert.equal((await sessions.getSession(alice.id)).runs[0]?.status, "waiting");
  t.mock.timers.tick(20_000);
  await new Promise(setImmediate);
  assert.equal(observed.filter((entry) => entry.author === ALICE.login).at(-1)?.pr, 1,
    "a waiting PR must get the next slot rather than waiting behind reserved background observations");
  t.mock.timers.tick(20_000);
  await new Promise(setImmediate);
  assert.equal(observed.filter((entry) => entry.author === ALICE.login).at(-1)?.pr, 4,
    "every fourth slot still refreshes a background PR");
  const aliceCalls = observed.filter((entry) => entry.author === ALICE.login);
  assert.ok(aliceCalls.slice(1).every((entry, index) => entry.at - aliceCalls[index]!.at >= 20_000));
  throttled = true;
  await assert.rejects(sessions.pollPullRequestOnce(alice.id, "quota-1"), GitHubRateLimitError);
  const waiting = (await sessions.getSession(alice.id)).runs[0]!;
  assert.equal(waiting.status, "waiting");
  assert.match(waiting.waitingMessage ?? "", /wait|retry/i);
  assert.equal((await sessions.listSessionPullRequests(alice.id))[0]?.repairAttempts, 0);
  assert.equal(await identity.requireCredential(ALICE.githubId, "githubToken"), "alice-github-token");
  await sessions.dispose();
  const finalCount = observed.length;
  t.mock.timers.tick(300_000);
  await new Promise(setImmediate);
  assert.equal(observed.length, finalCount, "disposing cancels queued polls as well as intervals");
});

test("C-08 stand-in GitHub adapter: config, write/observation methods, 409 stale SHA, 401 auth, 404 not found, and C-07 redaction", async () => {
  assert.equal(resolveGitHubConfigFromEnv({}).mode, "live");
  assert.equal(resolveGitHubConfigFromEnv({ ARCHON_GITHUB_MODE: "live" }).mode, "live");
  assert.throws(
    () => resolveGitHubConfigFromEnv({ ARCHON_GITHUB_MODE: "standin" }),
    /Production only supports "live"/,
  );
  assert.throws(
    () => resolveGitHubConfigFromEnv({ ARCHON_GITHUB_MODE: "invalid" }),
    /Production only supports "live"/,
  );
  assert.throws(
    () => createGitHubAdapter({ mode: "invalid" as "live" }),
    GitHubAdapterError,
  );

  const github = createStandinGitHubAdapter();
  await github.migrate();

  // Missing token -> 401 GitHubAuthError
  await assert.rejects(
    () =>
      github.pushBranch({
        repo: "acme/archon-lite",
        branch: "feat/m12",
        headSha: "1000001",
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        githubToken: "   ",
      }),
    (err: unknown) => err instanceof GitHubAuthError && err.statusCode === 401,
  );

  const pushed = await github.pushBranch({
    repo: "acme/archon-lite",
    branch: "feat/m12",
    headSha: "1000001",
    authorId: ALICE.githubId,
    authorLogin: ALICE.login,
    githubToken: "alice-gh-token",
  });
  assert.equal(pushed.headSha, "1000001");
  assert.equal(pushed.pushedByGithubId, ALICE.githubId);

  // Secret in title/body is redacted before storage
  const rawSecret = "ghp_1234567890abcdef1234567890abcdef1234";
  const pr = await github.openPullRequest({
    intentId: "intent-1",
    sessionId: "sess-1",
    runId: "run-1",
    repo: "acme/archon-lite",
    branch: "feat/m12",
    title: `Add feature ${rawSecret}`,
    body: `Token leak ${rawSecret}`,
    headSha: "1000001",
    authorId: ALICE.githubId,
    authorLogin: ALICE.login,
    githubToken: "alice-gh-token",
  });
  assert.equal(pr.prNumber, 1);
  assert.equal(pr.createdByGithubId, ALICE.githubId);
  assert.ok(!pr.title.includes(rawSecret));
  assert.ok(pr.title.includes("[REDACTED]"));

  // Idempotent openPullRequest for same intentId returns same PR without duplicates
  const duplicateOpen = await github.openPullRequest({
    intentId: "intent-1",
    sessionId: "sess-1",
    runId: "run-1",
    repo: "acme/archon-lite",
    branch: "feat/m12",
    title: "Duplicate call",
    headSha: "1000001",
    authorId: ALICE.githubId,
    authorLogin: ALICE.login,
    githubToken: "alice-gh-token",
  });
  assert.equal(duplicateOpen.prNumber, pr.prNumber);

  // Observation methods
  const found = await github.findPullRequestByIntent("intent-1");
  assert.equal(found?.prNumber, 1);
  const listed = await github.listSessionPullRequests("sess-1");
  assert.equal(listed.length, 1);

  // Unknown PR -> 404 GitHubNotFoundError
  await assert.rejects(
    () => github.getPullRequestStatus({ repo: "acme/archon-lite", prNumber: 999 }),
    (err: unknown) => err instanceof GitHubNotFoundError && err.statusCode === 404,
  );

  // Unapproved PR cannot merge -> 409 GitHubConflictError
  await assert.rejects(
    () =>
      github.mergePullRequest({
        repo: "acme/archon-lite",
        prNumber: 1,
        expectedHeadSha: "1000001",
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        githubToken: "alice-gh-token",
      }),
    (err: unknown) => err instanceof GitHubConflictError && err.statusCode === 409,
  );

  // Approve PR, then push a new SHA -> stale SHA merge rejected with 409 GitHubConflictError
  await github.setPullRequestState({
    repo: "acme/archon-lite",
    prNumber: 1,
    status: "approved",
    checksPassed: true,
    reviewsApproved: true,
    unresolvedReviewThreads: 0,
    branchProtectionSatisfied: true,
  });
  await github.pushBranch({
    repo: "acme/archon-lite",
    branch: "feat/m12",
    headSha: "2000002",
    authorId: ALICE.githubId,
    authorLogin: ALICE.login,
    githubToken: "alice-gh-token",
  });

  await assert.rejects(
    () =>
      github.mergePullRequest({
        repo: "acme/archon-lite",
        prNumber: 1,
        expectedHeadSha: "1000001",
        authorId: ALICE.githubId,
        authorLogin: ALICE.login,
        githubToken: "alice-gh-token",
      }),
    (err: unknown) =>
      err instanceof GitHubConflictError &&
      err.statusCode === 409 &&
      err.expectedHeadSha === "1000001" &&
      err.actualHeadSha === "2000002",
  );

  // Matching SHA succeeds after re-approval
  await github.setPullRequestState({
    repo: "acme/archon-lite",
    prNumber: 1,
    status: "approved",
    checksPassed: true,
    reviewsApproved: true,
    unresolvedReviewThreads: 0,
    branchProtectionSatisfied: true,
  });
  const merged = await github.mergePullRequest({
    repo: "acme/archon-lite",
    prNumber: 1,
    expectedHeadSha: "2000002",
    authorId: ALICE.githubId,
    authorLogin: ALICE.login,
    githubToken: "alice-gh-token",
    mergeMethod: "squash",
  });
  assert.equal(merged.status, "merged");
  assert.equal(merged.headSha, "2000002");
  assert.ok(merged.mergedAt !== null);

  await github.dispose();
});

test("C-02 + C-06 + C-08: pre-creation durable intent & crash/restart reconciliation via findPullRequestByIntent (zero duplicate PRs)", async () => {
  const identity = await createTestIdentity();
  const github = createStandinGitHubAdapter();
  await github.migrate();

  let runCount = 0;
  let capturedTools: ReturnType<ReturnType<typeof createAgentTools>["createToolSet"]> = [];
  let agentTools!: ReturnType<typeof createAgentTools>;

  const adapter = createMockAdapter(async (req, cb) => {
    runCount += 1;
    cb.onSdkSessionId?.(`sdk-session-reconcile-${runCount}`);
    const ctx: AgentRunContext = {
      sessionId: req.sessionId,
      runId: req.runId,
      attemptId: req.attemptId ?? 1,
      authorId: req.userId,
      authorLogin: req.authorLogin ?? ALICE.login,
      repository: req.repository ?? null,
      ...(req.signal !== undefined ? { signal: req.signal } : {}),
    };
    capturedTools = agentTools.createToolSet(ctx);

    // Push branch and open PR; on first attempt, GitHub fails AFTER committing PR (simulating lost response / crash)
    await agentTools.invokeTool(ctx, "github.pushBranch", {
      branch: "feat/reconcile",
      headSha: "aaaa001",
    });
    await agentTools.invokeTool(ctx, "github.openPullRequest", {
      branch: "feat/reconcile",
      title: "Reconcile lost response",
      headSha: "aaaa001",
      intentId: "intent-reconcile-1",
    });
    cb.onDelta("Opened PR.");
  });

  const sessions = createTestSessionStore({
    adapter,
    identity,
    github,
    prPollIntervalMs: 10_000,
  });
  await sessions.migrate();
  const memory = createTestMemoryStore();
  await memory.migrate();
  agentTools = createAgentTools({
    sessions,
    memory,
    github,
    devContainerRunner: createStandinDevContainerRunner(),
  });

  const created = await sessions.createSession(ALICE, {
    title: "Reconcile Test",
    repository: "acme/reconcile",
  });

  // Inject lost-response failure after remote PR creation
  github.failNextOpenAfterCommit("intent-reconcile-1");

  const submitted = await sessions.submitPrompt(created.id, ALICE, "Open PR", {
    requestId: "req-reconcile-1",
  });

  // First attempt fails after GitHub created PR #1; durable intent exists with prNumber === null
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === submitted.run.id);
    return r?.status === "failed" ? r : undefined;
  });

  assert.equal(capturedTools.length, AGENT_TOOL_NAMES.length);
  assert.equal(AGENT_TOOL_NAMES.length, 18);

  const beforeRecover = await sessions.listSessionPullRequests(created.id);
  assert.equal(beforeRecover.length, 1);
  assert.equal(beforeRecover[0]?.intentId, "intent-reconcile-1");
  assert.equal(beforeRecover[0]?.prNumber, null);

  // Run recover(): reconciles unresolved intent via github.findPullRequestByIntent -> attaches PR #1, zero duplicates!
  const prEvents: SessionEvent[] = [];
  const unsubscribe = sessions.subscribeAll((ev) => {
    if (ev.type === "pr.updated") {
      prEvents.push(ev);
    }
  });

  await sessions.recover();

  const afterRecover = await sessions.listSessionPullRequests(created.id);
  assert.equal(afterRecover.length, 1);
  assert.equal(afterRecover[0]?.prNumber, 1);
  assert.equal(afterRecover[0]?.url, "https://github.com/acme/reconcile/pull/1");
  assert.equal(afterRecover[0]?.createdByGithubId, ALICE.githubId);
  assert.equal((await github.listSessionPullRequests(created.id)).length, 1);
  assert.ok(prEvents.some((ev) => ev.type === "pr.updated" && ev.pullRequest.prNumber === 1));

  // Verify sdkSessionId was persisted on the run
  const snap = await sessions.getSession(created.id);
  assert.equal(snap.runs[0]?.sdkSessionId, "sdk-session-reconcile-1");

  unsubscribe();
  await sessions.dispose();
  await adapter.dispose();
  await github.dispose();
  await memory.dispose();
  await identity.dispose();
});

test("C-02 + C-06 + C-08: waiting slot release while polling, shared 3-attempt repair budget across CI & reviews, deduplicated polls, and 4th failure -> blocked", async () => {
  const identity = await createTestIdentity();
  const backingGitHub = createStandinGitHubAdapter();
  let observationError: Error | undefined;
  let reviewFeedbackId: string | undefined;
  const github = {
    ...backingGitHub,
    async getPullRequestStatus(input: Parameters<typeof backingGitHub.getPullRequestStatus>[0]) {
      if (observationError) throw observationError;
      return { ...await backingGitHub.getPullRequestStatus(input), ...(reviewFeedbackId ? { reviewFeedbackId } : {}) };
    },
  };
  await github.migrate();

  let prRunInvocations = 0;
  let agentTools!: ReturnType<typeof createAgentTools>;
  const persistence = createInMemorySessionPersistence();

  const adapter = createMockAdapter(async (req, cb) => {
    if (req.prompt === "Quick second run") {
      cb.onDelta("Second run completed while PR run is waiting.");
      return;
    }

    prRunInvocations += 1;
    const ctx: AgentRunContext = {
      sessionId: req.sessionId,
      runId: req.runId,
      attemptId: req.attemptId ?? 1,
      authorId: req.userId,
      authorLogin: req.authorLogin ?? ALICE.login,
      repository: req.repository ?? null,
      ...(req.signal !== undefined ? { signal: req.signal } : {}),
    };

    if (req.prRepairContext?.status === "approved") {
      await agentTools.invokeTool(ctx, "github.mergePullRequest", {
        prNumber: 1, expectedHeadSha: req.prRepairContext.headSha,
      });
    } else if (prRunInvocations === 1) {
      await agentTools.invokeTool(ctx, "github.pushBranch", {
        branch: "feat/repair-budget",
        headSha: "bbbb000",
      });
      await agentTools.invokeTool(ctx, "github.openPullRequest", {
        branch: "feat/repair-budget",
        title: "Repair budget test PR",
        headSha: "bbbb000",
        intentId: "intent-repair-budget",
      });
      cb.onDelta("Opened initial PR at bbbb000.");
    } else {
      const nextSha = `bbbb00${prRunInvocations - 1}`;
      await agentTools.invokeTool(ctx, "github.pushBranch", {
        branch: "feat/repair-budget",
        headSha: nextSha,
        commitMessage: `Fix attempt ${prRunInvocations - 1}`,
      });
      cb.onDelta(`Pushed repair ${nextSha}.`);
    }
  });

  let sessions = createTestSessionStore({
    adapter,
    identity,
    github,
    prPollIntervalMs: 60_000, // drive polls deterministically via pollPullRequestOnce
    persistence,
  });
  await sessions.migrate();
  const memory = createTestMemoryStore();
  await memory.migrate();
  agentTools = createAgentTools({
    sessions,
    memory,
    github,
    devContainerRunner: createStandinDevContainerRunner(),
  });

  const created = await sessions.createSession(ALICE, {
    title: "Repair Budget Session",
    repository: "acme/budget",
  });

  const run1 = await sessions.submitPrompt(created.id, ALICE, "Implement PR feature", {
    requestId: "req-pr-1",
  });

  // Run 1 opens PR and transitions to waiting (releasing the active session slot)
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run1.run.id);
    return r?.status === "waiting" ? r : undefined;
  });

  // answerRun rejects PR-waiting runs
  await assert.rejects(
    () => sessions.answerRun(created.id, run1.run.id, ALICE, "not a question"),
    InvalidRunTransitionError,
  );

  // Run 2 in the SAME session executes and finishes while Run 1 is waiting on PR!
  const run2 = await sessions.submitPrompt(created.id, ALICE, "Quick second run", {
    requestId: "req-second",
  });
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run2.run.id);
    return r?.status === "finished" ? r : undefined;
  });

  observationError = new GitHubAdapterError("Temporary review observation failure", { statusCode: 502 });
  await assert.rejects(() => sessions.pollPullRequestOnce(created.id, "intent-repair-budget"), /Temporary review/);
  assert.match((await sessions.getSession(created.id)).runs[0]?.waitingMessage ?? "", /Next action:.*retry/s);
  observationError = undefined;

  // Failure 1: CI failed -> repair attempt 1
  await github.setPullRequestState({
    repo: "acme/budget",
    prNumber: 1,
    status: "ci_failed",
    checksPassed: false,
    feedbackSummary: "Unit test foo failed",
  });
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run1.run.id);
    const pr = snap.pullRequests?.find((p) => p.intentId === "intent-repair-budget");
    return r?.status === "waiting" && pr?.headSha === "bbbb001" ? pr : undefined;
  });
  assert.equal(prRunInvocations, 2);

  // Failure 2: Review requested changes -> repair attempt 2
  reviewFeedbackId = "review-one";
  await github.setPullRequestState({
    repo: "acme/budget",
    prNumber: 1,
    status: "changes_requested",
    reviewsApproved: false,
    unresolvedReviewThreads: 1,
    feedbackSummary: "Please handle null case",
  });
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run1.run.id);
    const pr = snap.pullRequests?.find((p) => p.intentId === "intent-repair-budget");
    return r?.status === "waiting" && pr?.headSha === "bbbb002" ? pr : undefined;
  });
  assert.equal(prRunInvocations, 3);
  await github.setPullRequestState({
    repo: "acme/budget", prNumber: 1, status: "changes_requested",
    reviewsApproved: false, unresolvedReviewThreads: 1, feedbackSummary: "Please handle null case",
  });
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
  assert.equal(prRunInvocations, 3, "the same review must not consume another repair after a new push");
  assert.match((await sessions.getSession(created.id)).runs[0]?.waitingMessage ?? "", /reassess/);
  await sessions.dispose();
  sessions = createTestSessionStore({ adapter, identity, github, persistence, prPollIntervalMs: 60_000 });
  agentTools = createAgentTools({ sessions, memory, github, devContainerRunner: createStandinDevContainerRunner() });
  await sessions.recover();
  assert.equal((await sessions.listSessionPullRequests(created.id))[0]?.repairAttempts, 2, "restart must retain the shared budget");

  // Failure 3: CI failed again -> repair attempt 3 (final automatic repair)
  await github.setPullRequestState({
    repo: "acme/budget",
    prNumber: 1,
    status: "ci_failed",
    checksPassed: false,
    feedbackSummary: "Lint failed on line 42",
  });
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
  await waitFor(async () => {
    await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run1.run.id);
    const pr = snap.pullRequests?.find((p) => p.intentId === "intent-repair-budget");
    assert.notEqual(r?.status, "failed", r?.errorMessage);
    assert.notEqual(r?.status, "blocked", r?.errorMessage);
    return r?.status === "waiting" && pr?.headSha === "bbbb003" ? pr : undefined;
  });
  assert.equal(prRunInvocations, 4);

  // Verify repairAttempts === 3
  const beforeFourth = (await sessions.listSessionPullRequests(created.id))[0];
  assert.equal(beforeFourth?.repairAttempts, 3);
  await github.setPullRequestState({
    repo: "acme/budget", prNumber: 1, status: "open", checksPassed: true,
    reviewsApproved: false, unresolvedReviewThreads: 0,
  });
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
  assert.equal((await sessions.getSession(created.id)).runs[0]?.status, "waiting");
  assert.equal((await sessions.listSessionPullRequests(created.id))[0]?.repairAttempts, 3);
  const thirdFixSnapshot = await persistence.loadAll();

  // Failure 4: Review requested changes again -> NO 4th repair, transitions run to blocked!
  reviewFeedbackId = "review-two";
  await github.setPullRequestState({
    repo: "acme/budget",
    prNumber: 1,
    status: "changes_requested",
    reviewsApproved: false,
    unresolvedReviewThreads: 1,
    feedbackSummary: "Still needs refactor",
  });
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");

  const blockedRun = await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run1.run.id);
    return r?.status === "blocked" ? r : undefined;
  });
  assert.equal(prRunInvocations, 4, "4th failure must NOT trigger a 4th automatic repair");
  assert.ok(blockedRun.errorMessage?.includes("Automatic PR repair budget exhausted (3/3 attempts used)"));
  const finalPr = (await sessions.listSessionPullRequests(created.id))[0];
  assert.equal(finalPr?.repairAttempts, 3);

  await sessions.dispose();
  const restoredThird = createInMemorySessionPersistence();
  for (const record of thirdFixSnapshot.sessions) await restoredThird.saveSession(record);
  await github.setPullRequestState({
    repo: "acme/budget", prNumber: 1, status: "approved", checksPassed: true,
    reviewsApproved: true, unresolvedReviewThreads: 0, branchProtectionSatisfied: true,
  });
  sessions = createTestSessionStore({ adapter, identity, github, persistence: restoredThird, prPollIntervalMs: 60_000 });
  agentTools = createAgentTools({ sessions, memory, github, devContainerRunner: createStandinDevContainerRunner() });
  await sessions.recover();
  await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
  await waitFor(async () => {
    await sessions.pollPullRequestOnce(created.id, "intent-repair-budget");
    return (await sessions.getSession(created.id)).runs[0]?.status === "finished" ? true : undefined;
  });
  assert.equal((await sessions.listSessionPullRequests(created.id))[0]?.status, "merged");
  assert.equal((await sessions.listSessionPullRequests(created.id))[0]?.repairAttempts, 3, "third passing fix can merge without a fourth repair");
  await sessions.dispose();
  await adapter.dispose();
  await github.dispose();
  await memory.dispose();
  await identity.dispose();
});

test("C-02 + C-06 + C-08: approved PR triggers SHA-pinned merge, author-bound credentials survive turn handoff, revoked token/stale SHA/forged scope rejected", async () => {
  const identity = await createTestIdentity();
  const github = createStandinGitHubAdapter();
  await github.migrate();

  let agentTools!: ReturnType<typeof createAgentTools>;
  let stage = 0;

  const adapter = createMockAdapter(async (req, cb) => {
    stage += 1;
    const ctx: AgentRunContext = {
      sessionId: req.sessionId,
      runId: req.runId,
      attemptId: req.attemptId ?? 1,
      authorId: req.userId,
      authorLogin: req.authorLogin ?? ALICE.login,
      repository: req.repository ?? null,
      ...(req.signal !== undefined ? { signal: req.signal } : {}),
    };

    if (stage === 1) {
      // Negative: forged authorId rejected
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx, "github.pushBranch", {
            branch: "feat/merge",
            headSha: "cccc001",
            authorId: BOB.githubId,
          }),
        AgentToolScopeError,
      );
      // Negative: mismatched repo rejected
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx, "github.pushBranch", {
            repo: "other/repo",
            branch: "feat/merge",
            headSha: "cccc001",
          }),
        AgentToolScopeError,
      );
      // Negative: stale attemptId rejected
      await assert.rejects(
        () =>
          agentTools.invokeTool({ ...ctx, attemptId: ctx.attemptId + 99 }, "github.pushBranch", {
            branch: "feat/merge",
            headSha: "cccc001",
          }),
        StaleAttemptError,
      );

      await agentTools.invokeTool(ctx, "github.pushBranch", {
        branch: "feat/merge",
        headSha: "cccc001",
      });
      await agentTools.invokeTool(ctx, "github.openPullRequest", {
        branch: "feat/merge",
        title: "Merge happy path",
        headSha: "cccc001",
        intentId: "intent-merge-1",
      });
      cb.onDelta("Opened PR.");
    } else {
      // On approval resume, verify stale SHA merge fails with 409 GitHubConflictError first
      await assert.rejects(
        () =>
          agentTools.invokeTool(ctx, "github.mergePullRequest", {
            prNumber: 1,
            expectedHeadSha: "dead000",
          }),
        (err: unknown) => err instanceof GitHubConflictError && err.statusCode === 409,
      );

      // Now merge with exact pinned headSha
      const merged = (await agentTools.invokeTool(ctx, "github.mergePullRequest", {
        prNumber: 1,
        expectedHeadSha: "cccc001",
      })) as { status: string; headSha: string };
      assert.equal(merged.status, "merged");
      assert.equal(merged.headSha, "cccc001");
      cb.onDelta("Merged PR.");
    }
  });

  const sessions = createTestSessionStore({
    adapter,
    identity,
    github,
    prPollIntervalMs: 60_000,
  });
  await sessions.migrate();
  const memory = createTestMemoryStore();
  await memory.migrate();
  agentTools = createAgentTools({
    sessions,
    memory,
    github,
    devContainerRunner: createStandinDevContainerRunner(),
  });

  const created = await sessions.createSession(ALICE, {
    title: "Merge Session",
    repository: "acme/merge-repo",
  });

  const run = await sessions.submitPrompt(created.id, ALICE, "Open and merge", {
    requestId: "req-merge-1",
  });

  // Wait for PR waiting state
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run.run.id);
    return r?.status === "waiting" ? r : undefined;
  });

  // Bob claims the session turn; Alice's PR lifecycle must still attribute to Alice
  await sessions.claimTurn(created.id, BOB);

  // Approve PR and poll -> run resumes and merges as Alice
  await github.setPullRequestState({
    repo: "acme/merge-repo",
    prNumber: 1,
    status: "approved",
    checksPassed: true,
    reviewsApproved: true,
    unresolvedReviewThreads: 0,
    branchProtectionSatisfied: true,
  });
  await sessions.pollPullRequestOnce(created.id, "intent-merge-1");

  const finished = await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run.run.id);
    return r?.status === "finished" ? r : undefined;
  });
  assert.equal(finished.authorId, ALICE.githubId);

  const prs = await sessions.listSessionPullRequests(created.id);
  assert.equal(prs[0]?.status, "merged");
  assert.equal(prs[0]?.createdByGithubId, ALICE.githubId);

  // Revoke Alice's githubToken -> new PR push fails with 401 GitHubAuthError
  await identity.revokeCredential(ALICE.githubId, "githubToken");
  await sessions.claimTurn(created.id, ALICE);
  // Override stage so adapter attempts pushBranch
  stage = 0;
  const runAfterRevoke = await sessions.submitPrompt(created.id, ALICE, "Try without token", {
    requestId: "req-revoke-1",
  });
  await waitFor(async () => {
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === runAfterRevoke.run.id);
    return r?.status === "failed" ? r : undefined;
  });

  await sessions.dispose();
  await adapter.dispose();
  await github.dispose();
  await memory.dispose();
  await identity.dispose();
});

test("createApp end-to-end: [fixture:pr-workflow] emits live pr.updated SSE events over HTTP with C-07 redaction", async () => {
  const sseAlice = { githubId: "1001", login: "alice" };
  const app = createTestApp({
    env: {
      HOST: "127.0.0.1",
      PORT: "0",
      ARCHON_COOKIE_SECRET: "test-session-secret-0123456789abcdef",
    },
  });

  const address = await app.start();
  try {
    const signedIn = await signInTestMember(app.identity, "1001");
    const cookie = signedIn.cookie;
    assert.ok(cookie);

    const created = await app.sessions.createSession(sseAlice, {
      title: "SSE PR Session",
      repository: "acme/sse-pr",
    });

    // Connect SSE stream
    const sseController = new AbortController();
    const sseRes = await fetch(`${address.url}/sessions/${created.id}/events`, {
      headers: { cookie },
      signal: sseController.signal,
    });
    assert.equal(sseRes.status, 200);

    const reader = sseRes.body!.getReader();
    const decoder = new TextDecoder();
    let sseBuffer = "";
    const readLoop = (async () => {
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) {
            break;
          }
          sseBuffer += decoder.decode(chunk.value, { stream: true });
        }
      } catch {
        // aborted on cleanup
      }
    })();

    // Submit [fixture:pr-workflow] prompt
    const run = await app.sessions.submitPrompt(
      created.id,
      sseAlice,
      "[fixture:pr-workflow] implement feature",
      { requestId: "req-sse-pr-1" },
    );

    await waitFor(async () => {
      const snap = await app.sessions.getSession(created.id);
      const r = snap.runs.find((item) => item.id === run.run.id);
      return r?.status === "waiting" ? r : undefined;
    });

    // Wait for pr.updated SSE event to arrive on the stream
    await waitFor(() => (sseBuffer.includes("event: pr.updated") ? true : undefined));
    assert.ok(sseBuffer.includes('"prNumber":1'));
    assert.ok(sseBuffer.includes('"createdByGithubId":"1001"'));

    // Stop run cleanly; non-terminal PR #1 must KEEP refreshing live to closed when closed on GitHub
    await app.sessions.stopRun(created.id, run.run.id, sseAlice);

    // Close PR #1 on GitHub while run is stopped
    await app.github.setPullRequestState({
      repo: "acme/sse-pr",
      prNumber: 1,
      status: "closed",
    });

    await waitFor(async () => {
      const prs = await app.sessions.listSessionPullRequests(created.id);
      return prs[0]?.status === "closed" ? prs[0] : undefined;
    });
    await waitFor(() => (sseBuffer.includes('"status":"closed"') ? true : undefined));

    sseController.abort();
    await readLoop;
  } finally {
    await app.stop();
  }
});

test("v1.7 poller fix: PR opened by a run stopped before reaching waiting still refreshes to closed", async () => {
  const identity = await createTestIdentity();
  const memory = createTestMemoryStore();
  const github = createStandinGitHubAdapter();
  await memory.migrate();
  await github.migrate();

  let releaseRun!: () => void;
  const runHold = new Promise<void>((resolve) => {
    releaseRun = resolve;
  });

  let agentTools!: ReturnType<typeof createAgentTools>;

  const adapter = createMockAdapter(async (req, cbs) => {
    const ctx: AgentRunContext = {
      sessionId: req.sessionId,
      runId: req.runId,
      attemptId: req.attemptId ?? 1,
      authorId: req.userId,
      authorLogin: req.authorLogin ?? ALICE.login,
      repository: req.repository ?? null,
      ...(req.signal !== undefined ? { signal: req.signal } : {}),
    };
    await agentTools.invokeTool(ctx, "github.pushBranch", {
      branch: "c3/stop-before-waiting",
      headSha: "dddd001",
    });
    await agentTools.invokeTool(ctx, "github.openPullRequest", {
      branch: "c3/stop-before-waiting",
      title: "Opened then stopped before waiting",
      body: "test",
      headSha: "dddd001",
    });
    cbs.onDelta("Opened PR, staying in running state until stopped...");
    await runHold;
  });

  const sessions = createTestSessionStore({
    adapter,
    identity,
    github,
    prPollIntervalMs: 50,
  });
  agentTools = createAgentTools({ sessions, memory, github });
  await sessions.migrate();

  const created = await sessions.createSession(ALICE, {
    title: "Stop Before Waiting PR Poller",
    repository: "acme/stop-before-waiting",
  });

  const events: Array<{ type: string; status?: string }> = [];
  const unsubscribe = sessions.subscribe(created.id, (ev) => {
    if (ev.type === "pr.updated") {
      events.push({ type: ev.type, status: ev.pullRequest.status });
    }
  });

  const submitted = await sessions.submitPrompt(created.id, ALICE, "Open PR and stay running", {
    requestId: "req-stop-before-waiting",
  });

  // Wait until PR #1 is recorded while run is still actively "running" (never entered "waiting")
  await waitFor(async () => {
    const prs = await sessions.listSessionPullRequests(created.id);
    return prs.length === 1 && prs[0]!.prNumber === 1 ? prs[0] : undefined;
  });
  const snapBeforeStop = await sessions.getSession(created.id);
  assert.equal(snapBeforeStop.runs[0]!.status, "running");

  // Stop the run BEFORE it ever reaches "waiting"
  await sessions.stopRun(created.id, submitted.run.id, ALICE);
  releaseRun();
  const snapAfterStop = await sessions.getSession(created.id);
  assert.equal(snapAfterStop.runs[0]!.status, "stopped");

  // Close PR #1 on GitHub while run is stopped; poller started by updatePullRequestForRun must refresh it
  await github.setPullRequestState({
    repo: "acme/stop-before-waiting",
    prNumber: 1,
    status: "closed",
  });

  await waitFor(async () => {
    const prs = await sessions.listSessionPullRequests(created.id);
    return prs[0]?.status === "closed" ? prs[0] : undefined;
  });
  assert.ok(events.some((e) => e.type === "pr.updated" && e.status === "closed"));

  unsubscribe();
  await sessions.dispose();
  await adapter.dispose();
  await github.dispose();
  await memory.dispose();
  await identity.dispose();
});
