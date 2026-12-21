import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  GitHubRateLimitError,
  RedactionError,
} from "./errors.ts";
import {
  buildEphemeralGitEnv,
  buildGitRemoteUrl,
  buildIntentMarker,
  createLiveGitHubAdapter,
  runGitCommand,
} from "./live-backend.ts";
import type {
  PullRequestReply,
  PullRequestReplyInput,
  PullRequestReviewThread,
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
  GitHubRateLimitError,
  RedactionError,
  buildEphemeralGitEnv,
  buildGitRemoteUrl,
  buildIntentMarker,
  createLiveGitHubAdapter,
  runGitCommand,
};
export type {
  PullRequestReply,
  PullRequestReplyInput,
  PullRequestReviewThread,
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

export function resolveGitHubConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): GitHubConfig {
  const rawMode = env.ARCHON_GITHUB_MODE?.trim().toLowerCase();
  if (rawMode !== undefined && rawMode !== "" && rawMode !== "live") {
    throw new GitHubAdapterError(
      `Unsupported ARCHON_GITHUB_MODE "${rawMode}". Production only supports "live".`,
      { statusCode: 400 },
    );
  }
  const apiBaseUrl = env.ARCHON_GITHUB_API_URL?.trim();
  const gitBaseUrl = env.ARCHON_GITHUB_GIT_URL?.trim();
  return {
    mode: "live",
    ...(apiBaseUrl !== undefined && apiBaseUrl.length > 0 ? { apiBaseUrl } : {}),
    ...(gitBaseUrl !== undefined && gitBaseUrl.length > 0 ? { gitBaseUrl } : {}),
  };
}

export function createGitHubAdapter(config: GitHubConfig = {}): GitHubAdapter {
  const mode: GitHubMode = config.mode ?? "live";
  if (mode !== "live") {
    throw new GitHubAdapterError(
      `Unsupported GitHub adapter mode "${String(mode)}". Production only supports "live".`,
      { statusCode: 400 },
    );
  }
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
