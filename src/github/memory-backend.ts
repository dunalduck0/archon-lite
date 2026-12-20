import type {
  GitHubBranchRecord,
  GitHubPullRequest,
  GitHubStorageBackend,
  PullRequestStatus,
} from "./types.ts";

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
