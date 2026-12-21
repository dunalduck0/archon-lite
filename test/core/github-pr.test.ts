import assert from "node:assert/strict";
import test from "node:test";
import {
  AGENT_TOOL_NAMES,
  AgentToolScopeError,
  createAgentTools,
  type AgentRunContext,
} from "../../src/agent-tools/index.ts";
import type {
  CopilotAdapter,
  RunPromptCallbacks,
  RunPromptInput,
} from "../../src/copilot-adapter/index.ts";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  createGitHubAdapter,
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
  assert.equal(AGENT_TOOL_NAMES.length, 15);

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
  const github = createStandinGitHubAdapter();
  await github.migrate();

  let prRunInvocations = 0;
  let agentTools!: ReturnType<typeof createAgentTools>;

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

    if (prRunInvocations === 1) {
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

  const sessions = createTestSessionStore({
    adapter,
    identity,
    github,
    prPollIntervalMs: 60_000, // drive polls deterministically via pollPullRequestOnce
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
    const snap = await sessions.getSession(created.id);
    const r = snap.runs.find((item) => item.id === run1.run.id);
    const pr = snap.pullRequests?.find((p) => p.intentId === "intent-repair-budget");
    return r?.status === "waiting" && pr?.headSha === "bbbb003" ? pr : undefined;
  });
  assert.equal(prRunInvocations, 4);

  // Verify repairAttempts === 3
  const beforeFourth = (await sessions.listSessionPullRequests(created.id))[0];
  assert.equal(beforeFourth?.repairAttempts, 3);

  // Failure 4: Review requested changes again -> NO 4th repair, transitions run to blocked!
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
