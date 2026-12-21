import type { Redactor } from "../redaction/index.ts";

export type GitHubMode = "live" | "standin";
export type GitHubStorageMode = "memory" | "postgres" | "live";

export type PullRequestStatus =
  | "open"
  | "ci_failed"
  | "changes_requested"
  | "approved"
  | "merged"
  | "closed";

export type PullRequestDisplayState = "draft" | "open" | "merged" | "closed";
export type PullRequestCiStatus = "pending" | "passing" | "failing" | "none";

export interface GitHubBranchRecord {
  readonly repo: string;
  readonly branch: string;
  readonly headSha: string;
  readonly pushedByGithubId: string;
  readonly pushedByLogin: string;
  readonly updatedAt: string;
}

export interface GitHubPullRequest {
  readonly intentId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly repo: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly prNumber: number;
  readonly url: string;
  readonly title: string;
  readonly body: string;
  readonly headSha: string;
  readonly status: PullRequestStatus;
  readonly createdByGithubId: string;
  readonly createdByLogin: string;
  readonly checksPassed: boolean;
  readonly reviewsApproved: boolean;
  /** -1 means not yet observed; only a verified zero permits merging. */
  readonly unresolvedReviewThreads: number;
  readonly branchProtectionSatisfied: boolean;
  readonly feedbackSummary?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly mergedAt?: string;
}

export interface PullRequestStatusObservation {
  readonly intentId: string;
  readonly repo: string;
  readonly branch: string;
  readonly prNumber: number;
  readonly url: string;
  readonly title: string;
  readonly headSha: string;
  readonly status: PullRequestStatus;
  readonly prState?: PullRequestDisplayState;
  readonly ciStatus?: PullRequestCiStatus;
  readonly pendingCheckNames?: readonly string[];
  readonly failedCheckNames?: readonly string[];
  /** User logins and team:<slug> entries for outstanding review requests. */
  readonly requestedReviewers?: readonly string[];
  readonly reviewFeedbackId?: string;
  /** Complete, bounded untrusted inline context; omitted only by legacy/test adapters. */
  readonly reviewThreads?: readonly PullRequestReviewThread[];
  readonly createdByLogin?: string;
  readonly checksPassed: boolean;
  readonly reviewsApproved: boolean;
  readonly unresolvedReviewThreads: number;
  readonly branchProtectionSatisfied: boolean;
  readonly feedbackSummary?: string;
  readonly updatedAt: string;
}

export interface PullRequestReviewThread {
  readonly id: string;
  readonly headSha: string;
  readonly isResolved: boolean;
  readonly isOutdated: boolean;
  readonly path: string;
  readonly line: number | null;
  readonly comments: readonly {
    readonly id: string;
    readonly author: string;
    readonly body: string;
    readonly diffHunk: string;
    readonly url: string;
  }[];
}

export interface PushBranchInput {
  readonly repo: string;
  readonly branch: string;
  readonly headSha?: string;
  readonly worktreePath?: string;
  readonly baseBranch?: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly authorEmail?: string;
  readonly githubToken: string;
  readonly commitMessage?: string;
  /** Persist the actual prepared SHA before the external push is sent. */
  readonly onPrepared?: (headSha: string) => Promise<void>;
}

export interface PushBranchResult {
  readonly repo: string;
  readonly branch: string;
  readonly headSha: string;
  readonly pushedByGithubId: string;
  readonly pushedAt: string;
}

export interface OpenPullRequestInput {
  readonly intentId: string;
  readonly sessionId: string;
  readonly runId: string;
  readonly repo: string;
  readonly branch: string;
  readonly baseBranch?: string;
  readonly title: string;
  readonly body?: string;
  readonly headSha: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly githubToken: string;
}

export type MergeMethod = "merge" | "squash" | "rebase";

export interface MergePullRequestInput {
  readonly repo: string;
  readonly prNumber: number;
  readonly expectedHeadSha: string;
  readonly authorId: string;
  readonly authorLogin: string;
  readonly githubToken: string;
  readonly mergeMethod?: MergeMethod;
}

export interface GetPullRequestStatusInput {
  readonly caller?: "poller" | "observer" | "merge";
  readonly repo: string;
  readonly prNumber: number;
  readonly githubToken?: string;
  readonly intentId?: string;
  readonly authorLogin?: string;
}

export interface FindPullRequestByIntentContext {
  readonly repo: string;
  readonly branch: string;
  readonly githubToken?: string;
  readonly sessionId?: string;
  readonly runId?: string;
  readonly authorId?: string;
  readonly authorLogin?: string;
}

export interface SetStandinPullRequestStateInput {
  readonly repo: string;
  readonly prNumber: number;
  readonly status?: PullRequestStatus;
  readonly headSha?: string;
  readonly checksPassed?: boolean;
  readonly reviewsApproved?: boolean;
  readonly unresolvedReviewThreads?: number;
  readonly branchProtectionSatisfied?: boolean;
  readonly feedbackSummary?: string | null;
}

export interface GitHubWriteClient {
  pushBranch(input: PushBranchInput): Promise<PushBranchResult>;
  openPullRequest(input: OpenPullRequestInput): Promise<GitHubPullRequest>;
  mergePullRequest(input: MergePullRequestInput): Promise<GitHubPullRequest>;
  replyToPullRequest?(input: PullRequestReplyInput): Promise<PullRequestReply>;
}

export interface PullRequestReplyInput {
  readonly repo: string;
  readonly prNumber: number;
  readonly intentId: string;
  readonly body: string;
  readonly githubToken?: string;
  readonly authorLogin?: string;
  /** Omit for a top-level answer. Each inline action performs exactly one mutation. */
  readonly action?: "reply" | "resolve";
  readonly threadId?: string;
  readonly expectedHeadSha?: string;
  readonly branch?: string;
  /** Recheck the attempt immediately before the single external mutation. */
  readonly beforeWrite?: () => void;
}

export interface PullRequestReply {
  readonly commentId?: number;
  readonly url: string;
  readonly threadId?: string;
  readonly resolved?: true;
}

export interface GitHubObservationClient {
  readonly mode?: GitHubMode;
  findPullRequestReply?(input: PullRequestReplyInput): Promise<PullRequestReply | null>;
  getBranchHead?(input: {
    readonly repo: string;
    readonly branch: string;
    readonly githubToken?: string;
    readonly authorLogin?: string;
  }): Promise<string | null>;
  getPullRequestStatus(input: GetPullRequestStatusInput): Promise<PullRequestStatusObservation>;
  findPullRequestByIntent(
    intentId: string,
    context?: FindPullRequestByIntentContext,
  ): Promise<GitHubPullRequest | null>;
  listSessionPullRequests(sessionId: string): Promise<GitHubPullRequest[]>;
}

export interface GitHubStorageBackend {
  readonly mode: GitHubStorageMode;
  migrate(): Promise<void>;
  dispose(): Promise<void>;
  upsertBranch(record: GitHubBranchRecord): Promise<GitHubBranchRecord>;
  getBranch(repo: string, branch: string): Promise<GitHubBranchRecord | null>;
  createPullRequest(input: {
    readonly intentId: string;
    readonly sessionId: string;
    readonly runId: string;
    readonly repo: string;
    readonly branch: string;
    readonly baseBranch: string;
    readonly title: string;
    readonly body: string;
    readonly headSha: string;
    readonly createdByGithubId: string;
    readonly createdByLogin: string;
    readonly now: string;
  }): Promise<GitHubPullRequest>;
  getPullRequest(repo: string, prNumber: number): Promise<GitHubPullRequest | null>;
  findPullRequestByIntent(intentId: string): Promise<GitHubPullRequest | null>;
  listSessionPullRequests(sessionId: string): Promise<GitHubPullRequest[]>;
  updateOpenPullRequestsForBranch(
    repo: string,
    branch: string,
    headSha: string,
    now: string,
  ): Promise<GitHubPullRequest[]>;
  updatePullRequestState(
    repo: string,
    prNumber: number,
    patch: {
      readonly status?: PullRequestStatus;
      readonly headSha?: string;
      readonly checksPassed?: boolean;
      readonly reviewsApproved?: boolean;
      readonly unresolvedReviewThreads?: number;
      readonly branchProtectionSatisfied?: boolean;
      readonly feedbackSummary?: string | null;
      readonly mergedAt?: string;
      readonly now: string;
    },
  ): Promise<GitHubPullRequest | null>;
  mergePullRequestAtomic(input: {
    readonly repo: string;
    readonly prNumber: number;
    readonly expectedHeadSha: string;
    readonly now: string;
  }): Promise<
    | { readonly outcome: "merged"; readonly pr: GitHubPullRequest }
    | { readonly outcome: "not_found" }
    | {
        readonly outcome: "sha_mismatch";
        readonly expectedHeadSha: string;
        readonly actualHeadSha: string;
      }
    | { readonly outcome: "not_mergeable"; readonly reason: string; readonly actualHeadSha: string }
  >;
}

export interface GitHubConfig {
  readonly mode?: GitHubMode;
  readonly databaseUrl?: string;
  readonly redactor?: Redactor;
  readonly backend?: GitHubStorageBackend;
  readonly fetchImpl?: typeof fetch;
  readonly apiBaseUrl?: string;
  readonly gitBaseUrl?: string;
  readonly defaultBaseBranch?: string;
}

export interface GitHubAdapter extends GitHubWriteClient, GitHubObservationClient {
  readonly mode: GitHubMode;
  readonly storageMode: GitHubStorageMode;
  migrate(): Promise<void>;
  dispose(): Promise<void>;
  setPullRequestState(input: SetStandinPullRequestStateInput): Promise<GitHubPullRequest>;
  failNextOpenAfterCommit(intentId?: string): void;
  clearOpenFailureInjection(): void;
}
