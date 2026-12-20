import { defaultRedactor, type Redactor } from "../redaction/index.ts";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  RedactionError,
} from "./errors.ts";
import {
  buildEphemeralGitEnv,
  buildGitRemoteUrl,
  buildIntentMarker,
  createLiveGitHubAdapter,
  runGitCommand,
} from "./live-backend.ts";
import { createMemoryGitHubBackend } from "./memory-backend.ts";
import { createPostgresGitHubBackend } from "./postgres-backend.ts";
import type {
  FindPullRequestByIntentContext,
  GetPullRequestStatusInput,
  GitHubAdapter,
  GitHubBranchRecord,
  GitHubConfig,
  GitHubMode,
  GitHubObservationClient,
  GitHubPullRequest,
  GitHubStorageBackend,
  GitHubStorageMode,
  GitHubWriteClient,
  MergeMethod,
  MergePullRequestInput,
  OpenPullRequestInput,
  PullRequestCiStatus,
  PullRequestDisplayState,
  PullRequestStatus,
  PullRequestStatusObservation,
  PushBranchInput,
  PushBranchResult,
  SetStandinPullRequestStateInput,
} from "./types.ts";

export {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  RedactionError,
  buildEphemeralGitEnv,
  buildGitRemoteUrl,
  buildIntentMarker,
  createLiveGitHubAdapter,
  runGitCommand,
};
export type {
  FindPullRequestByIntentContext,
  GetPullRequestStatusInput,
  GitHubAdapter,
  GitHubBranchRecord,
  GitHubConfig,
  GitHubMode,
  GitHubObservationClient,
  GitHubPullRequest,
  GitHubStorageBackend,
  GitHubStorageMode,
  GitHubWriteClient,
  MergeMethod,
  MergePullRequestInput,
  OpenPullRequestInput,
  PullRequestCiStatus,
  PullRequestDisplayState,
  PullRequestStatus,
  PullRequestStatusObservation,
  PushBranchInput,
  PushBranchResult,
  SetStandinPullRequestStateInput,
};

const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/;

export function resolveGitHubConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): GitHubConfig {
  const rawMode = env.ARCHON_GITHUB_MODE?.trim().toLowerCase();
  const mode: GitHubMode =
    rawMode === undefined || rawMode === ""
      ? "live"
      : rawMode === "live" || rawMode === "standin"
        ? rawMode
        : (() => {
            throw new GitHubAdapterError(
              `Unsupported ARCHON_GITHUB_MODE "${rawMode}". Expected "live" or "standin".`,
              { statusCode: 400 },
            );
          })();
  const databaseUrl = env.DATABASE_URL?.trim();
  const apiBaseUrl = env.ARCHON_GITHUB_API_URL?.trim();
  const gitBaseUrl = env.ARCHON_GITHUB_GIT_URL?.trim();
  return {
    mode,
    ...(databaseUrl !== undefined && databaseUrl.length > 0 ? { databaseUrl } : {}),
    ...(apiBaseUrl !== undefined && apiBaseUrl.length > 0 ? { apiBaseUrl } : {}),
    ...(gitBaseUrl !== undefined && gitBaseUrl.length > 0 ? { gitBaseUrl } : {}),
  };
}

function assertValidToken(token: string): void {
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new GitHubAuthError("GitHub authorization failed: missing author GitHub token.");
  }
}

function assertValidRepo(repo: string): string {
  const trimmed = repo.trim();
  if (!REPO_PATTERN.test(trimmed)) {
    throw new GitHubAdapterError(
      `Invalid GitHub repository "${trimmed}". Expected "owner/repo".`,
      { statusCode: 400 },
    );
  }
  return trimmed;
}

function assertValidBranch(branch: string): string {
  const trimmed = branch.trim();
  if (!BRANCH_PATTERN.test(trimmed) || trimmed.includes("..") || trimmed.startsWith("/")) {
    throw new GitHubAdapterError(`Invalid Git branch name "${trimmed}".`, { statusCode: 400 });
  }
  return trimmed;
}

function assertValidSha(sha: string, fieldName: string): string {
  const trimmed = sha.trim();
  if (!SHA_PATTERN.test(trimmed)) {
    throw new GitHubAdapterError(
      `Invalid ${fieldName} "${trimmed}". Expected a 7-64 character hexadecimal commit SHA.`,
      { statusCode: 400 },
    );
  }
  return trimmed.toLowerCase();
}

export function createGitHubAdapter(config: GitHubConfig = {}): GitHubAdapter {
  const mode: GitHubMode = config.mode ?? "live";
  if (mode === "live") {
    return createLiveGitHubAdapter({
      ...(config.fetchImpl !== undefined ? { fetchImpl: config.fetchImpl } : {}),
      ...(config.apiBaseUrl !== undefined ? { apiBaseUrl: config.apiBaseUrl } : {}),
      ...(config.gitBaseUrl !== undefined ? { gitBaseUrl: config.gitBaseUrl } : {}),
      ...(config.defaultBaseBranch !== undefined
        ? { defaultBaseBranch: config.defaultBaseBranch }
        : {}),
      ...(config.redactor !== undefined ? { redactor: config.redactor } : {}),
    });
  }
  if (mode !== "standin") {
    throw new GitHubAdapterError(
      `Unsupported GitHub adapter mode "${String(mode)}". Expected "live" or "standin".`,
      { statusCode: 400 },
    );
  }
  const redactor: Redactor = config.redactor ?? defaultRedactor;
  const backend: GitHubStorageBackend =
    config.backend ??
    (config.databaseUrl !== undefined && config.databaseUrl.trim().length > 0
      ? createPostgresGitHubBackend(config.databaseUrl.trim())
      : createMemoryGitHubBackend());

  let failAfterCommitTarget: { active: boolean; intentId?: string } = { active: false };

  return {
    mode,
    storageMode: backend.mode,

    async migrate(): Promise<void> {
      await backend.migrate();
    },

    async dispose(): Promise<void> {
      await backend.dispose();
    },

    failNextOpenAfterCommit(intentId?: string): void {
      failAfterCommitTarget = {
        active: true,
        ...(intentId !== undefined ? { intentId } : {}),
      };
    },

    clearOpenFailureInjection(): void {
      failAfterCommitTarget = { active: false };
    },

    async pushBranch(input: PushBranchInput): Promise<PushBranchResult> {
      assertValidToken(input.githubToken);
      if (input.authorId.trim().length === 0) {
        throw new GitHubAuthError("GitHub authorization failed: missing author identity.");
      }
      const repo = assertValidRepo(input.repo);
      const branch = assertValidBranch(input.branch);
      const headSha = assertValidSha(input.headSha ?? "", "headSha");
      const now = new Date().toISOString();

      await backend.upsertBranch({
        repo,
        branch,
        headSha,
        pushedByGithubId: input.authorId.trim(),
        pushedByLogin: input.authorLogin.trim() || input.authorId.trim(),
        updatedAt: now,
      });

      await backend.updateOpenPullRequestsForBranch(repo, branch, headSha, now);

      return {
        repo,
        branch,
        headSha,
        pushedByGithubId: input.authorId.trim(),
        pushedAt: now,
      };
    },

    async openPullRequest(input: OpenPullRequestInput): Promise<GitHubPullRequest> {
      assertValidToken(input.githubToken);
      if (input.authorId.trim().length === 0) {
        throw new GitHubAuthError("GitHub authorization failed: missing author identity.");
      }
      const intentId = input.intentId.trim();
      if (intentId.length === 0) {
        throw new GitHubAdapterError("openPullRequest requires a non-empty intentId.", {
          statusCode: 400,
        });
      }
      const repo = assertValidRepo(input.repo);
      const branch = assertValidBranch(input.branch);
      const baseBranch = assertValidBranch(input.baseBranch ?? "main");
      const headSha = assertValidSha(input.headSha, "headSha");

      const rawTitle = input.title.trim();
      if (rawTitle.length === 0) {
        throw new GitHubAdapterError("Pull request title must not be empty.", { statusCode: 400 });
      }
      const safeTitle = redactor.redactForStorage(rawTitle);
      const safeBody = redactor.redactForStorage(input.body ?? "");
      const now = new Date().toISOString();

      const created = await backend.createPullRequest({
        intentId,
        sessionId: input.sessionId.trim(),
        runId: input.runId.trim(),
        repo,
        branch,
        baseBranch,
        title: safeTitle,
        body: safeBody,
        headSha,
        createdByGithubId: input.authorId.trim(),
        createdByLogin: input.authorLogin.trim() || input.authorId.trim(),
        now,
      });

      if (
        failAfterCommitTarget.active &&
        (failAfterCommitTarget.intentId === undefined ||
          failAfterCommitTarget.intentId === intentId)
      ) {
        failAfterCommitTarget = { active: false };
        throw new GitHubAdapterError(
          `Simulated network interruption after committing pull request #${created.prNumber} for intent "${intentId}".`,
          { statusCode: 503 },
        );
      }

      return created;
    },

    async mergePullRequest(input: MergePullRequestInput): Promise<GitHubPullRequest> {
      assertValidToken(input.githubToken);
      if (input.authorId.trim().length === 0) {
        throw new GitHubAuthError("GitHub authorization failed: missing author identity.");
      }
      const repo = assertValidRepo(input.repo);
      if (!Number.isInteger(input.prNumber) || input.prNumber <= 0) {
        throw new GitHubAdapterError("prNumber must be a positive integer.", { statusCode: 400 });
      }
      const expectedHeadSha = assertValidSha(input.expectedHeadSha, "expectedHeadSha");
      const now = new Date().toISOString();

      const result = await backend.mergePullRequestAtomic({
        repo,
        prNumber: input.prNumber,
        expectedHeadSha,
        now,
      });

      switch (result.outcome) {
        case "merged":
          return result.pr;
        case "not_found":
          throw new GitHubNotFoundError(
            `Pull request #${input.prNumber} in "${repo}" was not found.`,
          );
        case "sha_mismatch":
          throw new GitHubConflictError(
            `Head SHA mismatch when merging pull request #${input.prNumber}: expected ${result.expectedHeadSha}, found ${result.actualHeadSha}.`,
            {
              expectedHeadSha: result.expectedHeadSha,
              actualHeadSha: result.actualHeadSha,
            },
          );
        case "not_mergeable":
          throw new GitHubConflictError(result.reason, {
            expectedHeadSha,
            actualHeadSha: result.actualHeadSha,
          });
      }
    },

    async getPullRequestStatus(
      input: GetPullRequestStatusInput,
    ): Promise<PullRequestStatusObservation> {
      const repo = assertValidRepo(input.repo);
      if (!Number.isInteger(input.prNumber) || input.prNumber <= 0) {
        throw new GitHubAdapterError("prNumber must be a positive integer.", { statusCode: 400 });
      }
      const found = await backend.getPullRequest(repo, input.prNumber);
      if (found === null) {
        throw new GitHubNotFoundError(
          `Pull request #${input.prNumber} in "${repo}" was not found.`,
        );
      }
      const prState =
        found.status === "merged"
          ? "merged"
          : found.status === "closed"
            ? "closed"
            : "open";
      const ciStatus =
        found.status === "ci_failed"
          ? "failing"
          : found.checksPassed || found.status === "approved" || found.status === "merged"
            ? "passing"
            : found.status === "closed"
              ? "none"
              : "pending";
      return {
        intentId: found.intentId,
        repo: found.repo,
        branch: found.branch,
        prNumber: found.prNumber,
        url: found.url,
        title: found.title,
        headSha: found.headSha,
        status: found.status,
        prState,
        ciStatus,
        createdByLogin: found.createdByLogin,
        checksPassed: found.checksPassed,
        reviewsApproved: found.reviewsApproved,
        unresolvedReviewThreads: found.unresolvedReviewThreads,
        branchProtectionSatisfied: found.branchProtectionSatisfied,
        ...(found.feedbackSummary !== undefined ? { feedbackSummary: found.feedbackSummary } : {}),
        updatedAt: found.updatedAt,
      };
    },

    async findPullRequestByIntent(intentId: string): Promise<GitHubPullRequest | null> {
      const trimmed = intentId.trim();
      if (trimmed.length === 0) {
        return null;
      }
      return backend.findPullRequestByIntent(trimmed);
    },

    async listSessionPullRequests(sessionId: string): Promise<GitHubPullRequest[]> {
      const trimmed = sessionId.trim();
      if (trimmed.length === 0) {
        return [];
      }
      return backend.listSessionPullRequests(trimmed);
    },

    async setPullRequestState(
      input: SetStandinPullRequestStateInput,
    ): Promise<GitHubPullRequest> {
      const repo = assertValidRepo(input.repo);
      if (!Number.isInteger(input.prNumber) || input.prNumber <= 0) {
        throw new GitHubAdapterError("prNumber must be a positive integer.", { statusCode: 400 });
      }
      const headSha =
        input.headSha !== undefined ? assertValidSha(input.headSha, "headSha") : undefined;
      const safeFeedback =
        input.feedbackSummary === null
          ? null
          : input.feedbackSummary !== undefined
            ? redactor.redactForStorage(input.feedbackSummary)
            : undefined;
      const now = new Date().toISOString();

      const updated = await backend.updatePullRequestState(repo, input.prNumber, {
        ...(input.status !== undefined ? { status: input.status } : {}),
        ...(headSha !== undefined ? { headSha } : {}),
        ...(input.checksPassed !== undefined ? { checksPassed: input.checksPassed } : {}),
        ...(input.reviewsApproved !== undefined ? { reviewsApproved: input.reviewsApproved } : {}),
        ...(input.unresolvedReviewThreads !== undefined
          ? { unresolvedReviewThreads: input.unresolvedReviewThreads }
          : {}),
        ...(input.branchProtectionSatisfied !== undefined
          ? { branchProtectionSatisfied: input.branchProtectionSatisfied }
          : {}),
        ...(safeFeedback !== undefined ? { feedbackSummary: safeFeedback } : {}),
        now,
      });

      if (updated === null) {
        throw new GitHubNotFoundError(
          `Pull request #${input.prNumber} in "${repo}" was not found.`,
        );
      }
      return updated;
    },
  };
}
