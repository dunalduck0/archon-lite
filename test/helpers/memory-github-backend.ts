import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
} from "../../src/github/errors.ts";
import { defaultRedactor, type Redactor } from "../../src/redaction/index.ts";
import type {
  GetPullRequestStatusInput,
  GitHubAdapter,
  GitHubBranchRecord,
  GitHubPullRequest,
  GitHubStorageBackend,
  MergePullRequestInput,
  OpenPullRequestInput,
  PullRequestStatus,
  PullRequestStatusObservation,
  PushBranchInput,
  PushBranchResult,
  SetStandinPullRequestStateInput,
} from "../../src/github/types.ts";

function clonePr(pr: GitHubPullRequest): GitHubPullRequest {
  return { ...pr };
}

export function createMemoryGitHubBackend(): GitHubStorageBackend {
  const branches = new Map<string, GitHubBranchRecord>();
  const prsByKey = new Map<string, GitHubPullRequest>();
  const prKeyByIntent = new Map<string, string>();
  const nextPrNumberByRepo = new Map<string, number>();

  const branchKey = (repo: string, branch: string): string => `${repo}::${branch}`;
  const prKey = (repo: string, prNumber: number): string => `${repo}#${prNumber}`;

  return {
    mode: "memory",

    async migrate(): Promise<void> {
      // No schema migration required for in-memory storage.
    },

    async dispose(): Promise<void> {
      // Nothing to release.
    },

    async upsertBranch(record: GitHubBranchRecord): Promise<GitHubBranchRecord> {
      const copy: GitHubBranchRecord = { ...record };
      branches.set(branchKey(record.repo, record.branch), copy);
      return { ...copy };
    },

    async getBranch(repo: string, branch: string): Promise<GitHubBranchRecord | null> {
      const found = branches.get(branchKey(repo, branch));
      return found ? { ...found } : null;
    },

    async createPullRequest(input): Promise<GitHubPullRequest> {
      const existingKey = prKeyByIntent.get(input.intentId);
      if (existingKey !== undefined) {
        const existing = prsByKey.get(existingKey);
        if (existing !== undefined) {
          return clonePr(existing);
        }
      }

      const prNumber = nextPrNumberByRepo.get(input.repo) ?? 1;
      nextPrNumberByRepo.set(input.repo, prNumber + 1);

      const created: GitHubPullRequest = {
        intentId: input.intentId,
        sessionId: input.sessionId,
        runId: input.runId,
        repo: input.repo,
        branch: input.branch,
        baseBranch: input.baseBranch,
        prNumber,
        url: `https://github.com/${input.repo}/pull/${prNumber}`,
        title: input.title,
        body: input.body,
        headSha: input.headSha,
        status: "open",
        createdByGithubId: input.createdByGithubId,
        createdByLogin: input.createdByLogin,
        checksPassed: false,
        reviewsApproved: false,
        unresolvedReviewThreads: 0,
        branchProtectionSatisfied: false,
        createdAt: input.now,
        updatedAt: input.now,
      };

      const key = prKey(input.repo, prNumber);
      prsByKey.set(key, created);
      prKeyByIntent.set(input.intentId, key);
      return clonePr(created);
    },

    async getPullRequest(repo: string, prNumber: number): Promise<GitHubPullRequest | null> {
      const found = prsByKey.get(prKey(repo, prNumber));
      return found ? clonePr(found) : null;
    },

    async findPullRequestByIntent(intentId: string): Promise<GitHubPullRequest | null> {
      const key = prKeyByIntent.get(intentId);
      if (key === undefined) {
        return null;
      }
      const found = prsByKey.get(key);
      return found ? clonePr(found) : null;
    },

    async listSessionPullRequests(sessionId: string): Promise<GitHubPullRequest[]> {
      const matches: GitHubPullRequest[] = [];
      for (const pr of prsByKey.values()) {
        if (pr.sessionId === sessionId) {
          matches.push(clonePr(pr));
        }
      }
      matches.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.prNumber - b.prNumber);
      return matches;
    },

    async updateOpenPullRequestsForBranch(
      repo: string,
      branch: string,
      headSha: string,
      now: string,
    ): Promise<GitHubPullRequest[]> {
      const updated: GitHubPullRequest[] = [];
      for (const [key, pr] of prsByKey.entries()) {
        if (
          pr.repo === repo &&
          pr.branch === branch &&
          pr.status !== "merged" &&
          pr.status !== "closed"
        ) {
          const next: GitHubPullRequest = {
            ...pr,
            headSha,
            status: "open",
            checksPassed: false,
            reviewsApproved: false,
            branchProtectionSatisfied: false,
            updatedAt: now,
          };
          prsByKey.set(key, next);
          updated.push(clonePr(next));
        }
      }
      return updated;
    },

    async updatePullRequestState(repo, prNumber, patch): Promise<GitHubPullRequest | null> {
      const key = prKey(repo, prNumber);
      const existing = prsByKey.get(key);
      if (existing === undefined) {
        return null;
      }
      const nextStatus: PullRequestStatus = patch.status ?? existing.status;
      const next: GitHubPullRequest = {
        ...existing,
        status: nextStatus,
        headSha: patch.headSha ?? existing.headSha,
        checksPassed:
          patch.checksPassed !== undefined
            ? patch.checksPassed
            : nextStatus === "approved" || nextStatus === "merged"
              ? true
              : nextStatus === "ci_failed"
                ? false
                : existing.checksPassed,
        reviewsApproved:
          patch.reviewsApproved !== undefined
            ? patch.reviewsApproved
            : nextStatus === "approved" || nextStatus === "merged"
              ? true
              : nextStatus === "changes_requested"
                ? false
                : existing.reviewsApproved,
        unresolvedReviewThreads:
          patch.unresolvedReviewThreads !== undefined
            ? patch.unresolvedReviewThreads
            : nextStatus === "approved" || nextStatus === "merged"
              ? 0
              : existing.unresolvedReviewThreads,
        branchProtectionSatisfied:
          patch.branchProtectionSatisfied !== undefined
            ? patch.branchProtectionSatisfied
            : nextStatus === "approved" || nextStatus === "merged"
              ? true
              : nextStatus === "ci_failed" || nextStatus === "changes_requested"
                ? false
                : existing.branchProtectionSatisfied,
        ...(patch.feedbackSummary === null
          ? {}
          : patch.feedbackSummary !== undefined
            ? { feedbackSummary: patch.feedbackSummary }
            : existing.feedbackSummary !== undefined
              ? { feedbackSummary: existing.feedbackSummary }
              : {}),
        ...(patch.mergedAt !== undefined
          ? { mergedAt: patch.mergedAt }
          : existing.mergedAt !== undefined
            ? { mergedAt: existing.mergedAt }
            : {}),
        updatedAt: patch.now,
      };
      prsByKey.set(key, next);
      return clonePr(next);
    },

    async mergePullRequestAtomic(input) {
      const key = prKey(input.repo, input.prNumber);
      const existing = prsByKey.get(key);
      if (existing === undefined) {
        return { outcome: "not_found" };
      }
      if (existing.headSha !== input.expectedHeadSha) {
        return {
          outcome: "sha_mismatch",
          expectedHeadSha: input.expectedHeadSha,
          actualHeadSha: existing.headSha,
        };
      }
      if (existing.status === "merged") {
        return { outcome: "merged", pr: clonePr(existing) };
      }
      if (existing.status === "closed") {
        return {
          outcome: "not_mergeable",
          reason: `Pull request #${existing.prNumber} is closed and cannot be merged.`,
          actualHeadSha: existing.headSha,
        };
      }
      if (existing.status === "ci_failed") {
        return {
          outcome: "not_mergeable",
          reason: `Pull request #${existing.prNumber} has failing CI checks.`,
          actualHeadSha: existing.headSha,
        };
      }
      if (existing.status === "changes_requested") {
        return {
          outcome: "not_mergeable",
          reason: `Pull request #${existing.prNumber} has requested changes.`,
          actualHeadSha: existing.headSha,
        };
      }
      if (existing.unresolvedReviewThreads > 0) {
        return {
          outcome: "not_mergeable",
          reason: `Pull request #${existing.prNumber} has ${existing.unresolvedReviewThreads} unresolved review thread(s).`,
          actualHeadSha: existing.headSha,
        };
      }
      if (existing.status !== "approved" || !existing.checksPassed || !existing.branchProtectionSatisfied) {
        return {
          outcome: "not_mergeable",
          reason: `Pull request #${existing.prNumber} has not satisfied required checks, reviews, and branch protection.`,
          actualHeadSha: existing.headSha,
        };
      }

      const merged: GitHubPullRequest = {
        ...existing,
        status: "merged",
        mergedAt: input.now,
        updatedAt: input.now,
      };
      prsByKey.set(key, merged);
      return { outcome: "merged", pr: clonePr(merged) };
    },
  };
}

const REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/;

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

export interface StandinGitHubAdapterOptions {
  readonly backend?: GitHubStorageBackend;
  readonly redactor?: Redactor;
}

export function createStandinGitHubAdapter(
  options: StandinGitHubAdapterOptions = {},
): GitHubAdapter {
  const redactor: Redactor = options.redactor ?? defaultRedactor;
  const backend: GitHubStorageBackend = options.backend ?? createMemoryGitHubBackend();
  let failAfterCommitTarget: { active: boolean; intentId?: string } = { active: false };

  return {
    mode: "standin" as "live",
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

