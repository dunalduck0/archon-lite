import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { defaultRedactor, type Redactor } from "../redaction/index.ts";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
} from "./errors.ts";
import type {
  FindPullRequestByIntentContext,
  GetPullRequestStatusInput,
  GitHubAdapter,
  GitHubPullRequest,
  MergePullRequestInput,
  OpenPullRequestInput,
  PullRequestCiStatus,
  PullRequestDisplayState,
  PullRequestStatus,
  PullRequestStatusObservation,
  PushBranchInput,
  PushBranchResult,
} from "./types.ts";

const execFileAsync = promisify(execFile);

const REPO_PATTERN = /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]{1,200}$/;
const SHA_PATTERN = /^[0-9a-fA-F]{7,64}$/;
const DISABLED_HOOKS_PATH = "__archon_disabled_hooks__";
const MAX_PULL_LIST_PAGES = 20;

const FAILING_CHECK_CONCLUSIONS = new Set([
  "failure",
  "timed_out",
  "cancelled",
  "action_required",
  "stale",
  "startup_failure",
]);

export interface LiveGitHubAdapterOptions {
  readonly fetchImpl?: typeof fetch;
  readonly apiBaseUrl?: string;
  readonly gitBaseUrl?: string;
  readonly defaultBaseBranch?: string;
  readonly redactor?: Redactor;
}

interface GitHubApiPullRequest {
  readonly number: number;
  readonly state: string;
  readonly merged?: boolean;
  readonly draft?: boolean;
  readonly title?: string;
  readonly body?: string | null;
  readonly html_url: string;
  readonly mergeable_state?: string | null;
  readonly created_at?: string;
  readonly updated_at?: string;
  readonly merged_at?: string | null;
  readonly user?: { readonly id?: number; readonly login?: string } | null;
  readonly head?: { readonly sha?: string; readonly ref?: string } | null;
  readonly base?: { readonly ref?: string } | null;
}

interface GitHubApiCheckRun {
  readonly id?: number;
  readonly name?: string;
  readonly status?: string;
  readonly conclusion?: string | null;
  readonly head_sha?: string;
  readonly completed_at?: string | null;
  readonly started_at?: string | null;
}

interface GitHubApiCheckRunsResponse {
  readonly total_count?: number;
  readonly check_runs?: readonly GitHubApiCheckRun[];
}

interface GitHubApiCommitStatusItem {
  readonly context?: string;
  readonly state?: string;
  readonly description?: string | null;
}

interface GitHubApiCommitStatusResponse {
  readonly state?: string;
  readonly total_count?: number;
  readonly statuses?: readonly GitHubApiCommitStatusItem[];
}

interface GitHubApiReview {
  readonly id?: number;
  readonly state?: string;
  readonly body?: string | null;
  readonly submitted_at?: string | null;
  readonly user?: { readonly id?: number; readonly login?: string } | null;
}

function assertValidRepo(repo: string): { readonly owner: string; readonly name: string; readonly full: string } {
  const trimmed = repo.trim();
  if (!REPO_PATTERN.test(trimmed)) {
    throw new GitHubAdapterError(
      `Invalid GitHub repository "${trimmed}". Expected "owner/repo".`,
      { statusCode: 400 },
    );
  }
  const slashIdx = trimmed.indexOf("/");
  return {
    owner: trimmed.slice(0, slashIdx),
    name: trimmed.slice(slashIdx + 1),
    full: trimmed,
  };
}

function assertValidBranch(branch: string): string {
  const trimmed = branch.trim();
  if (
    !BRANCH_PATTERN.test(trimmed) ||
    trimmed.includes("..") ||
    trimmed.startsWith("/") ||
    trimmed.endsWith("/") ||
    trimmed.startsWith("-")
  ) {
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

function assertValidToken(token: string | undefined, authorLogin?: string): string {
  if (typeof token !== "string" || token.trim().length === 0) {
    const who = authorLogin ? ` for "${authorLogin}"` : "";
    throw new GitHubAuthError(
      `GitHub authorization failed${who}: missing author GitHub token. Please sign in with GitHub again.`,
    );
  }
  return token.trim();
}

export function buildGitRemoteUrl(repo: string, gitBaseUrl = "https://github.com"): string {
  const { owner, name } = assertValidRepo(repo);
  const trimmedBase = gitBaseUrl.trim();
  if (trimmedBase.length === 0) {
    throw new GitHubAdapterError("gitBaseUrl must not be empty.", { statusCode: 400 });
  }
  if (/^https?:\/\//i.test(trimmedBase)) {
    const parsed = new URL(trimmedBase);
    if (parsed.username !== "" || parsed.password !== "") {
      throw new GitHubAdapterError(
        "gitBaseUrl must not embed credentials in the URL.",
        { statusCode: 400 },
      );
    }
    const base = trimmedBase.replace(/\/+$/, "");
    return `${base}/${owner}/${name}.git`;
  }
  if (/^file:\/\//i.test(trimmedBase)) {
    const base = trimmedBase.replace(/\/+$/, "");
    return `${base}/${owner}/${name}.git`;
  }
  return path.resolve(trimmedBase, owner, `${name}.git`);
}

export function buildEphemeralGitEnv(
  remoteUrl: string,
  githubToken?: string,
): NodeJS.ProcessEnv {
  const nullDevice = process.platform === "win32" ? "NUL" : "/dev/null";
  const isHttps = /^https:\/\//i.test(remoteUrl);
  const isHttp = /^http:\/\//i.test(remoteUrl);
  const allowedProtocol = isHttps ? "https" : isHttp ? "http" : "file";

  const configEntries: Array<readonly [string, string]> = [
    ["credential.helper", ""],
    ["core.hooksPath", DISABLED_HOOKS_PATH],
    ["core.fsmonitor", "false"],
    ["core.symlinks", "false"],
    ["core.sshCommand", "false"],
    ["http.followRedirects", "false"],
  ];

  if ((isHttps || isHttp) && typeof githubToken === "string" && githubToken.trim().length > 0) {
    const basic = Buffer.from(`x-access-token:${githubToken.trim()}`, "utf8").toString("base64");
    configEntries.push(["http.extraheader", `Authorization: Basic ${basic}`]);
  }

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    ...(process.env.SYSTEMROOT ? { SYSTEMROOT: process.env.SYSTEMROOT } : {}),
    ...(process.env.COMSPEC ? { COMSPEC: process.env.COMSPEC } : {}),
    ...(process.env.HOME ? { HOME: process.env.HOME } : {}),
    ...(process.env.USERPROFILE ? { USERPROFILE: process.env.USERPROFILE } : {}),
    ...(process.env.TMP ? { TMP: process.env.TMP } : {}),
    ...(process.env.TEMP ? { TEMP: process.env.TEMP } : {}),
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: nullDevice,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: "",
    GCM_INTERACTIVE: "never",
    GIT_ALLOW_PROTOCOL: allowedProtocol,
    GIT_CONFIG_COUNT: String(configEntries.length),
  };

  for (let i = 0; i < configEntries.length; i += 1) {
    const [key, value] = configEntries[i]!;
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  }

  return env;
}

export async function runGitCommand(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env: NodeJS.ProcessEnv;
    readonly timeoutMs?: number;
  },
): Promise<{ readonly stdout: string; readonly stderr: string }> {
  const { stdout, stderr } = await execFileAsync("git", [...args], {
    cwd: options.cwd,
    env: options.env,
    windowsHide: true,
    timeout: options.timeoutMs ?? 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    stdout: typeof stdout === "string" ? stdout : String(stdout),
    stderr: typeof stderr === "string" ? stderr : String(stderr),
  };
}

function extractExecErrorText(error: unknown, redactor: Redactor): string {
  const parts: string[] = [];
  if (error instanceof Error && error.message) {
    parts.push(error.message);
  }
  if (typeof error === "object" && error !== null) {
    const rec = error as { stderr?: unknown; stdout?: unknown };
    if (typeof rec.stderr === "string" && rec.stderr.trim().length > 0) {
      parts.push(rec.stderr.trim());
    }
    if (typeof rec.stdout === "string" && rec.stdout.trim().length > 0) {
      parts.push(rec.stdout.trim());
    }
  }
  const combined = parts.join(" | ") || "Git command failed.";
  try {
    return redactor.redactForLog(combined);
  } catch {
    return "Git command failed (diagnostic withheld).";
  }
}

function isGitAuthFailureText(text: string): boolean {
  return /authentication failed|401|403|invalid username or token|could not read username|terminal prompts disabled|permission to .* denied|bad credentials/i.test(
    text,
  );
}

function isGitConflictFailureText(text: string): boolean {
  return /non-fast-forward|fetch first|rejected|failed to push some refs|conflict/i.test(text);
}

export function buildIntentMarker(intentId: string): string {
  return `<!-- archon-intent:${intentId} -->`;
}

function parseIntentIdFromBody(body: string | null | undefined): string {
  if (typeof body !== "string") {
    return "";
  }
  const match = /<!--\s*archon-intent:([^\s>]+)\s*-->/.exec(body);
  return match?.[1] ?? "";
}

function parseNextLinkUrl(linkHeader: string | null): string | null {
  if (!linkHeader) {
    return null;
  }
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = /<([^>]+)>\s*;\s*rel="next"/i.exec(part);
    if (match?.[1]) {
      return match[1];
    }
  }
  return null;
}

function deriveLivePullRequestStatus(params: {
  readonly pr: GitHubApiPullRequest;
  readonly checkRuns: readonly GitHubApiCheckRun[];
  readonly commitStatus: GitHubApiCommitStatusResponse;
  readonly reviews: readonly GitHubApiReview[];
  readonly headSha: string;
  readonly redactor: Redactor;
}): {
  readonly status: PullRequestStatus;
  readonly prState: PullRequestDisplayState;
  readonly ciStatus: PullRequestCiStatus;
  readonly checksPassed: boolean;
  readonly reviewsApproved: boolean;
  readonly branchProtectionSatisfied: boolean;
  readonly feedbackSummary?: string;
} {
  const { pr, checkRuns, commitStatus, reviews, headSha, redactor } = params;
  const merged = pr.merged === true;
  const closed = !merged && pr.state === "closed";
  const draft = pr.draft === true;

  const prState: PullRequestDisplayState = merged
    ? "merged"
    : closed
      ? "closed"
      : draft
        ? "draft"
        : "open";

  // Strictly filter check-runs to the CURRENT head.sha (never reuse older commit checks).
  const latestCheckRunsByName = new Map<string, GitHubApiCheckRun>();
  for (const run of checkRuns) {
    if (
      typeof run.head_sha === "string" &&
      run.head_sha.trim().length > 0 &&
      run.head_sha.trim().toLowerCase() !== headSha.toLowerCase()
    ) {
      continue;
    }
    const name = run.name?.trim() || `check-${run.id ?? latestCheckRunsByName.size}`;
    const existing = latestCheckRunsByName.get(name);
    if (existing === undefined || (run.id ?? 0) >= (existing.id ?? 0)) {
      latestCheckRunsByName.set(name, run);
    }
  }

  const latestCheckRuns = [...latestCheckRunsByName.values()];
  const commitStatuses = Array.isArray(commitStatus.statuses) ? commitStatus.statuses : [];
  const totalChecks = latestCheckRuns.length + commitStatuses.length;

  const failedCheckNames: string[] = [];
  let hasPendingCi = false;

  for (const run of latestCheckRuns) {
    const runStatus = (run.status ?? "").toLowerCase();
    const conclusion = (run.conclusion ?? "").toLowerCase();
    if (runStatus !== "completed") {
      hasPendingCi = true;
    } else if (FAILING_CHECK_CONCLUSIONS.has(conclusion)) {
      failedCheckNames.push(run.name?.trim() || "check");
    }
  }

  for (const st of commitStatuses) {
    const stState = (st.state ?? "").toLowerCase();
    if (stState === "failure" || stState === "error") {
      failedCheckNames.push(st.context?.trim() || "status");
    } else if (stState === "pending") {
      hasPendingCi = true;
    }
  }

  const hasFailedCi = failedCheckNames.length > 0;
  let ciStatus: PullRequestCiStatus;
  let checksPassed: boolean;

  if (totalChecks === 0) {
    ciStatus = "none";
    checksPassed = true;
  } else if (hasFailedCi) {
    ciStatus = "failing";
    checksPassed = false;
  } else if (hasPendingCi) {
    ciStatus = "pending";
    checksPassed = false;
  } else {
    ciStatus = "passing";
    checksPassed = true;
  }

  // Track latest decisive review state per reviewer (COMMENTED does not override APPROVED/CHANGES_REQUESTED).
  const latestReviewByUser = new Map<
    string,
    { readonly state: "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED"; readonly body: string }
  >();
  for (const review of reviews) {
    const state = (review.state ?? "").toUpperCase();
    if (state !== "APPROVED" && state !== "CHANGES_REQUESTED" && state !== "DISMISSED") {
      continue;
    }
    const reviewerKey =
      review.user?.login?.trim().toLowerCase() ||
      (review.user?.id !== undefined ? String(review.user.id) : `review-${review.id ?? 0}`);
    latestReviewByUser.set(reviewerKey, {
      state,
      body: typeof review.body === "string" ? review.body.trim() : "",
    });
  }

  let hasApproval = false;
  let hasChangesRequested = false;
  const changeRequestBodies: string[] = [];

  for (const [reviewer, rev] of latestReviewByUser.entries()) {
    if (rev.state === "APPROVED") {
      hasApproval = true;
    } else if (rev.state === "CHANGES_REQUESTED") {
      hasChangesRequested = true;
      if (rev.body.length > 0) {
        changeRequestBodies.push(`${reviewer}: ${rev.body}`);
      } else {
        changeRequestBodies.push(`${reviewer} requested changes`);
      }
    }
  }

  const mergeableState = (pr.mergeable_state ?? "").toLowerCase();
  const branchProtectionSatisfied =
    !draft && (mergeableState === "clean" || mergeableState === "has_hooks");

  const reviewsApproved = hasChangesRequested
    ? false
    : hasApproval
      ? true
      : mergeableState === "clean" || mergeableState === "has_hooks";

  let status: PullRequestStatus;
  if (merged) {
    status = "merged";
  } else if (closed) {
    status = "closed";
  } else if (hasFailedCi) {
    status = "ci_failed";
  } else if (hasChangesRequested) {
    status = "changes_requested";
  } else if (!draft && checksPassed && reviewsApproved && branchProtectionSatisfied) {
    status = "approved";
  } else {
    status = "open";
  }

  const feedbackParts: string[] = [];
  if (failedCheckNames.length > 0) {
    feedbackParts.push(`CI failed: ${failedCheckNames.join(", ")}`);
  }
  if (changeRequestBodies.length > 0) {
    feedbackParts.push(`Changes requested: ${changeRequestBodies.join("; ")}`);
  }
  let feedbackSummary: string | undefined;
  if (feedbackParts.length > 0) {
    feedbackSummary = redactor.redactForStorage(feedbackParts.join(" | "));
  }

  return {
    status,
    prState,
    ciStatus,
    checksPassed,
    reviewsApproved,
    branchProtectionSatisfied,
    ...(feedbackSummary !== undefined ? { feedbackSummary } : {}),
  };
}

function mapApiPrToRecord(
  pr: GitHubApiPullRequest,
  defaults: {
    readonly repo: string;
    readonly branch?: string;
    readonly baseBranch?: string;
    readonly intentId?: string;
    readonly sessionId?: string;
    readonly runId?: string;
    readonly authorId?: string;
    readonly authorLogin?: string;
    readonly status?: PullRequestStatus;
    readonly checksPassed?: boolean;
    readonly reviewsApproved?: boolean;
    readonly branchProtectionSatisfied?: boolean;
    readonly feedbackSummary?: string;
  },
  redactor: Redactor,
): GitHubPullRequest {
  const now = new Date().toISOString();
  const safeTitle = redactor.redactForStorage(pr.title?.trim() || `Pull request #${pr.number}`);
  const safeBody = redactor.redactForStorage(pr.body ?? "");
  const headSha = pr.head?.sha?.trim().toLowerCase() || "";
  const status: PullRequestStatus =
    defaults.status ??
    (pr.merged === true ? "merged" : pr.state === "closed" ? "closed" : "open");

  return {
    intentId: defaults.intentId || parseIntentIdFromBody(pr.body),
    sessionId: defaults.sessionId ?? "",
    runId: defaults.runId ?? "",
    repo: defaults.repo,
    branch: pr.head?.ref?.trim() || defaults.branch || "",
    baseBranch: pr.base?.ref?.trim() || defaults.baseBranch || "main",
    prNumber: pr.number,
    url: pr.html_url,
    title: safeTitle,
    body: safeBody,
    headSha,
    status,
    createdByGithubId:
      defaults.authorId ??
      (pr.user?.id !== undefined ? String(pr.user.id) : ""),
    createdByLogin: defaults.authorLogin ?? pr.user?.login ?? "",
    checksPassed: defaults.checksPassed ?? status === "merged",
    reviewsApproved: defaults.reviewsApproved ?? status === "merged",
    unresolvedReviewThreads: 0,
    branchProtectionSatisfied: defaults.branchProtectionSatisfied ?? status === "merged",
    ...(defaults.feedbackSummary !== undefined
      ? { feedbackSummary: defaults.feedbackSummary }
      : {}),
    createdAt: pr.created_at ?? now,
    updatedAt: pr.updated_at ?? now,
    ...(pr.merged_at ? { mergedAt: pr.merged_at } : {}),
  };
}

export function createLiveGitHubAdapter(
  options: LiveGitHubAdapterOptions = {},
): GitHubAdapter {
  const fetchImpl: typeof fetch = options.fetchImpl ?? globalThis.fetch;
  const apiBaseUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/+$/, "");
  const gitBaseUrl = options.gitBaseUrl ?? "https://github.com";
  const defaultBaseBranch = options.defaultBaseBranch ?? "main";
  const redactor: Redactor = options.redactor ?? defaultRedactor;

  async function apiRequest<T>(params: {
    readonly method: string;
    readonly urlOrPath: string;
    readonly token: string;
    readonly authorLogin?: string;
    readonly body?: unknown;
  }): Promise<{ readonly status: number; readonly data: T; readonly headers: Headers }> {
    const url = /^https?:\/\//i.test(params.urlOrPath)
      ? params.urlOrPath
      : `${apiBaseUrl}${params.urlOrPath}`;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${params.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "archon-lite",
    };
    let encodedBody: string | undefined;
    if (params.body !== undefined) {
      headers["Content-Type"] = "application/json";
      encodedBody = JSON.stringify(params.body);
    }

    const res = await fetchImpl(url, {
      method: params.method,
      headers,
      ...(encodedBody !== undefined ? { body: encodedBody } : {}),
    });

    const rawText = await res.text();
    let parsed: unknown = undefined;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText) as unknown;
      } catch {
        parsed = undefined;
      }
    }

    const apiMessage =
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : rawText.slice(0, 200);

    if (res.status === 401 || res.status === 403) {
      const who = params.authorLogin ? ` for "${params.authorLogin}"` : "";
      throw new GitHubAuthError(
        `GitHub authorization failed (${res.status})${who}. Please sign in with GitHub again to refresh your token.`,
      );
    }

    if (res.status === 404) {
      throw new GitHubNotFoundError(
        `GitHub resource not found (${res.status}): ${apiMessage || params.urlOrPath}`,
      );
    }

    if (res.status === 409 || res.status === 405) {
      throw new GitHubConflictError(
        `GitHub conflict (${res.status}): ${apiMessage || "Operation cannot be completed in the current state."}`,
      );
    }

    if (!res.ok) {
      throw new GitHubAdapterError(
        `GitHub API request failed (${res.status}): ${apiMessage || res.statusText}`,
        { statusCode: res.status },
      );
    }

    return {
      status: res.status,
      data: parsed as T,
      headers: res.headers,
    };
  }

  async function fetchPullRequestObservation(
    input: GetPullRequestStatusInput,
  ): Promise<{ readonly obs: PullRequestStatusObservation; readonly pr: GitHubApiPullRequest }> {
    const repo = assertValidRepo(input.repo);
    if (!Number.isInteger(input.prNumber) || input.prNumber <= 0) {
      throw new GitHubAdapterError("prNumber must be a positive integer.", { statusCode: 400 });
    }
    const token = assertValidToken(input.githubToken, input.authorLogin);

    const prRes = await apiRequest<GitHubApiPullRequest>({
      method: "GET",
      urlOrPath: `/repos/${repo.full}/pulls/${input.prNumber}`,
      token,
      ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
    });
    const pr = prRes.data;
    const headSha = pr.head?.sha?.trim().toLowerCase() ?? "";
    if (!SHA_PATTERN.test(headSha)) {
      throw new GitHubAdapterError(
        `GitHub pull request #${input.prNumber} did not return a valid head.sha.`,
        { statusCode: 502 },
      );
    }

    const [checkRunsRes, statusRes, reviewsRes] = await Promise.all([
      apiRequest<GitHubApiCheckRunsResponse>({
        method: "GET",
        urlOrPath: `/repos/${repo.full}/commits/${headSha}/check-runs?per_page=100`,
        token,
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
      }),
      apiRequest<GitHubApiCommitStatusResponse>({
        method: "GET",
        urlOrPath: `/repos/${repo.full}/commits/${headSha}/status`,
        token,
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
      }),
      apiRequest<readonly GitHubApiReview[]>({
        method: "GET",
        urlOrPath: `/repos/${repo.full}/pulls/${input.prNumber}/reviews?per_page=100`,
        token,
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
      }),
    ]);

    const derived = deriveLivePullRequestStatus({
      pr,
      checkRuns: Array.isArray(checkRunsRes.data?.check_runs) ? checkRunsRes.data.check_runs : [],
      commitStatus: statusRes.data ?? {},
      reviews: Array.isArray(reviewsRes.data) ? reviewsRes.data : [],
      headSha,
      redactor,
    });

    const safeTitle = redactor.redactForStorage(
      pr.title?.trim() || `Pull request #${input.prNumber}`,
    );

    const obs: PullRequestStatusObservation = {
      intentId: input.intentId || parseIntentIdFromBody(pr.body),
      repo: repo.full,
      branch: pr.head?.ref?.trim() ?? "",
      prNumber: pr.number,
      url: pr.html_url,
      title: safeTitle,
      headSha,
      status: derived.status,
      prState: derived.prState,
      ciStatus: derived.ciStatus,
      ...(pr.user?.login ? { createdByLogin: pr.user.login } : {}),
      checksPassed: derived.checksPassed,
      reviewsApproved: derived.reviewsApproved,
      unresolvedReviewThreads: 0,
      branchProtectionSatisfied: derived.branchProtectionSatisfied,
      ...(derived.feedbackSummary !== undefined
        ? { feedbackSummary: derived.feedbackSummary }
        : {}),
      updatedAt: pr.updated_at ?? new Date().toISOString(),
    };

    return { obs, pr };
  }

  return {
    mode: "live",
    storageMode: "live",

    async migrate(): Promise<void> {
      // Live GitHub adapter has no local database tables to migrate.
    },

    async dispose(): Promise<void> {
      // No persistent resources to close.
    },

    failNextOpenAfterCommit(): void {
      throw new GitHubAdapterError(
        "failNextOpenAfterCommit is only supported in standin mode.",
        { statusCode: 400 },
      );
    },

    clearOpenFailureInjection(): void {
      // No-op in live mode.
    },

    async setPullRequestState(): Promise<GitHubPullRequest> {
      throw new GitHubAdapterError(
        "setPullRequestState is only supported in standin mode.",
        { statusCode: 400 },
      );
    },

    async pushBranch(input: PushBranchInput): Promise<PushBranchResult> {
      const authorLogin = input.authorLogin.trim() || input.authorId.trim();
      const token = assertValidToken(input.githubToken, authorLogin);
      if (input.authorId.trim().length === 0) {
        throw new GitHubAuthError("GitHub authorization failed: missing author identity.");
      }
      const repo = assertValidRepo(input.repo);
      const branch = assertValidBranch(input.branch);
      const baseBranch = assertValidBranch(input.baseBranch ?? defaultBaseBranch);
      const worktreePath = input.worktreePath?.trim();
      if (!worktreePath) {
        throw new GitHubAdapterError(
          "Live pushBranch requires a valid worktreePath.",
          { statusCode: 400 },
        );
      }

      const authorEmail =
        input.authorEmail?.trim() ||
        `${input.authorId.trim()}+${authorLogin}@users.noreply.github.com`;
      const remoteUrl = buildGitRemoteUrl(repo.full, gitBaseUrl);
      const env = buildEphemeralGitEnv(remoteUrl, token);

      // Ensure origin points to the clean remote URL (zero tokens in .git/config).
      try {
        const currentRemote = await runGitCommand(["-C", worktreePath, "remote", "get-url", "origin"], {
          env,
        });
        if (currentRemote.stdout.trim() !== remoteUrl) {
          await runGitCommand(["-C", worktreePath, "remote", "set-url", "origin", remoteUrl], {
            env,
          });
        }
      } catch {
        await runGitCommand(["-C", worktreePath, "remote", "add", "origin", remoteUrl], {
          env,
        });
      }

      // Stage and commit any worktree changes as the run's original author.
      const statusResult = await runGitCommand(["-C", worktreePath, "status", "--porcelain"], {
        env,
      });
      if (statusResult.stdout.trim().length > 0) {
        await runGitCommand(["-C", worktreePath, "add", "-A"], { env });
        const commitMsg = redactor.redactForStorage(
          input.commitMessage?.trim() || `Archon-Lite changes for ${branch}`,
        );
        await runGitCommand(
          [
            "-C",
            worktreePath,
            "-c",
            `user.name=${authorLogin}`,
            "-c",
            `user.email=${authorEmail}`,
            "commit",
            "-m",
            commitMsg,
          ],
          { env },
        );
      }

      // Fetch origin/<baseBranch> and cleanly rebase if baseBranch moved.
      let baseRefExists = false;
      try {
        await runGitCommand(
          [
            "-C",
            worktreePath,
            "fetch",
            "origin",
            "--",
            `refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`,
          ],
          { env },
        );
        baseRefExists = true;
      } catch (error) {
        const errText = extractExecErrorText(error, redactor);
        if (isGitAuthFailureText(errText)) {
          throw new GitHubAuthError(
            `GitHub fetch authorization failed for "${authorLogin}". Please sign in with GitHub again.`,
          );
        }
        // If remote baseBranch doesn't exist yet (e.g. brand-new empty repo), proceed without rebase.
        if (!/couldn't find remote ref|no such ref/i.test(errText)) {
          throw new GitHubAdapterError(`Failed to fetch origin/${baseBranch}: ${errText}`, {
            statusCode: 502,
          });
        }
      }

      if (baseRefExists) {
        let isAncestor = false;
        try {
          await runGitCommand(
            [
              "-C",
              worktreePath,
              "merge-base",
              "--is-ancestor",
              `refs/remotes/origin/${baseBranch}`,
              "HEAD",
            ],
            { env },
          );
          isAncestor = true;
        } catch {
          isAncestor = false;
        }

        if (!isAncestor) {
          try {
            await runGitCommand(
              [
                "-C",
                worktreePath,
                "-c",
                `user.name=${authorLogin}`,
                "-c",
                `user.email=${authorEmail}`,
                "rebase",
                `refs/remotes/origin/${baseBranch}`,
              ],
              { env },
            );
          } catch (error) {
            try {
              await runGitCommand(["-C", worktreePath, "rebase", "--abort"], { env });
            } catch {
              // Best-effort abort.
            }
            const errText = extractExecErrorText(error, redactor);
            throw new GitHubConflictError(
              `Failed to cleanly rebase branch "${branch}" onto moved origin/${baseBranch}: ${errText}`,
            );
          }
        }
      }

      // Push HEAD:refs/heads/<branch> using ephemeral author credentials.
      try {
        await runGitCommand(
          ["-C", worktreePath, "push", "origin", `HEAD:refs/heads/${branch}`],
          { env },
        );
      } catch (error) {
        const errText = extractExecErrorText(error, redactor);
        if (isGitAuthFailureText(errText)) {
          throw new GitHubAuthError(
            `GitHub push authorization failed for "${authorLogin}". Please sign in with GitHub again.`,
          );
        }
        if (isGitConflictFailureText(errText)) {
          throw new GitHubConflictError(
            `GitHub push rejected for branch "${branch}" in "${repo.full}": ${errText}`,
          );
        }
        throw new GitHubAdapterError(
          `GitHub push failed for branch "${branch}" in "${repo.full}": ${errText}`,
          { statusCode: 502 },
        );
      }

      const revParse = await runGitCommand(["-C", worktreePath, "rev-parse", "HEAD"], { env });
      const headSha = assertValidSha(revParse.stdout.trim(), "headSha");

      return {
        repo: repo.full,
        branch,
        headSha,
        pushedByGithubId: input.authorId.trim(),
        pushedAt: new Date().toISOString(),
      };
    },

    async openPullRequest(input: OpenPullRequestInput): Promise<GitHubPullRequest> {
      const authorLogin = input.authorLogin.trim() || input.authorId.trim();
      const token = assertValidToken(input.githubToken, authorLogin);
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
      const baseBranch = assertValidBranch(input.baseBranch ?? defaultBaseBranch);
      const rawTitle = input.title.trim();
      if (rawTitle.length === 0) {
        throw new GitHubAdapterError("Pull request title must not be empty.", { statusCode: 400 });
      }
      const safeTitle = redactor.redactForStorage(rawTitle);
      const safeBody = redactor.redactForStorage(input.body ?? "");
      const marker = buildIntentMarker(intentId);
      const bodyWithMarker = safeBody.includes(marker)
        ? safeBody
        : safeBody.length > 0
          ? `${safeBody}\n\n${marker}`
          : marker;

      const res = await apiRequest<GitHubApiPullRequest>({
        method: "POST",
        urlOrPath: `/repos/${repo.full}/pulls`,
        token,
        authorLogin,
        body: {
          title: safeTitle,
          head: branch,
          base: baseBranch,
          body: bodyWithMarker,
        },
      });

      return mapApiPrToRecord(
        res.data,
        {
          repo: repo.full,
          branch,
          baseBranch,
          intentId,
          sessionId: input.sessionId.trim(),
          runId: input.runId.trim(),
          authorId: input.authorId.trim(),
          authorLogin,
        },
        redactor,
      );
    },

    async findPullRequestByIntent(
      intentId: string,
      context?: FindPullRequestByIntentContext,
    ): Promise<GitHubPullRequest | null> {
      const trimmedIntent = intentId.trim();
      if (trimmedIntent.length === 0) {
        return null;
      }
      if (context === undefined) {
        throw new GitHubAdapterError(
          "Live findPullRequestByIntent requires repo, branch, and author githubToken context.",
          { statusCode: 400 },
        );
      }
      const repo = assertValidRepo(context.repo);
      const branch = assertValidBranch(context.branch);
      const token = assertValidToken(context.githubToken, context.authorLogin);

      const allPrs: GitHubApiPullRequest[] = [];
      let nextUrl: string | null =
        `/repos/${repo.full}/pulls?state=all&head=${encodeURIComponent(`${repo.owner}:${branch}`)}&per_page=100&page=1`;

      for (let pageCount = 0; pageCount < MAX_PULL_LIST_PAGES && nextUrl !== null; pageCount += 1) {
        const res = await apiRequest<readonly GitHubApiPullRequest[]>({
          method: "GET",
          urlOrPath: nextUrl,
          token,
          ...(context.authorLogin !== undefined ? { authorLogin: context.authorLogin } : {}),
        });
        const items = Array.isArray(res.data) ? res.data : [];
        allPrs.push(...items);
        nextUrl = parseNextLinkUrl(res.headers.get("link"));
      }

      const marker = buildIntentMarker(trimmedIntent);
      const markerMatches = allPrs.filter(
        (pr) => typeof pr.body === "string" && pr.body.includes(marker),
      );
      if (markerMatches.length === 1) {
        return mapApiPrToRecord(
          markerMatches[0]!,
          {
            repo: repo.full,
            branch,
            intentId: trimmedIntent,
            ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
            ...(context.runId !== undefined ? { runId: context.runId } : {}),
            ...(context.authorId !== undefined ? { authorId: context.authorId } : {}),
            ...(context.authorLogin !== undefined ? { authorLogin: context.authorLogin } : {}),
          },
          redactor,
        );
      }
      if (markerMatches.length > 1) {
        throw new GitHubConflictError(
          `Ambiguous PR reconciliation: found ${markerMatches.length} pull requests matching intent "${trimmedIntent}" in "${repo.full}". Refusing to create a duplicate PR.`,
        );
      }

      const openMatches = allPrs.filter((pr) => pr.state === "open");
      if (openMatches.length === 1) {
        return mapApiPrToRecord(
          openMatches[0]!,
          {
            repo: repo.full,
            branch,
            intentId: trimmedIntent,
            ...(context.sessionId !== undefined ? { sessionId: context.sessionId } : {}),
            ...(context.runId !== undefined ? { runId: context.runId } : {}),
            ...(context.authorId !== undefined ? { authorId: context.authorId } : {}),
            ...(context.authorLogin !== undefined ? { authorLogin: context.authorLogin } : {}),
          },
          redactor,
        );
      }
      if (openMatches.length > 1) {
        throw new GitHubConflictError(
          `Ambiguous PR reconciliation: found ${openMatches.length} open pull requests for branch "${branch}" in "${repo.full}" without an intent marker. Refusing to create a duplicate PR.`,
        );
      }

      return null;
    },

    async getPullRequestStatus(
      input: GetPullRequestStatusInput,
    ): Promise<PullRequestStatusObservation> {
      const { obs } = await fetchPullRequestObservation(input);
      return obs;
    },

    async mergePullRequest(input: MergePullRequestInput): Promise<GitHubPullRequest> {
      const authorLogin = input.authorLogin.trim() || input.authorId.trim();
      const token = assertValidToken(input.githubToken, authorLogin);
      if (input.authorId.trim().length === 0) {
        throw new GitHubAuthError("GitHub authorization failed: missing author identity.");
      }
      const repo = assertValidRepo(input.repo);
      if (!Number.isInteger(input.prNumber) || input.prNumber <= 0) {
        throw new GitHubAdapterError("prNumber must be a positive integer.", { statusCode: 400 });
      }
      const expectedHeadSha = assertValidSha(input.expectedHeadSha, "expectedHeadSha");
      const mergeMethod = input.mergeMethod ?? "squash";

      // 1. Recheck live headSha and required checks/reviews before attempting merge.
      const { obs, pr } = await fetchPullRequestObservation({
        repo: repo.full,
        prNumber: input.prNumber,
        githubToken: token,
        authorLogin,
      });

      if (obs.headSha.toLowerCase() !== expectedHeadSha) {
        throw new GitHubConflictError(
          `Head SHA mismatch when merging pull request #${input.prNumber}: expected ${expectedHeadSha}, found ${obs.headSha}.`,
          { expectedHeadSha, actualHeadSha: obs.headSha },
        );
      }

      if (obs.status === "merged") {
        return mapApiPrToRecord(
          pr,
          {
            repo: repo.full,
            authorId: input.authorId.trim(),
            authorLogin,
            status: "merged",
            checksPassed: true,
            reviewsApproved: true,
            branchProtectionSatisfied: true,
          },
          redactor,
        );
      }

      if (obs.status !== "approved") {
        throw new GitHubConflictError(
          `Pull request #${input.prNumber} is not mergeable (status: ${obs.status}, checksPassed: ${obs.checksPassed}, reviewsApproved: ${obs.reviewsApproved}, branchProtectionSatisfied: ${obs.branchProtectionSatisfied}).`,
          { expectedHeadSha, actualHeadSha: obs.headSha },
        );
      }

      // 2. Attempt squash merge strictly pinned to expectedHeadSha.
      let mergeOutcomeUncertain = false;
      let mergeError: unknown;
      try {
        await apiRequest<{ readonly sha?: string; readonly merged?: boolean }>({
          method: "PUT",
          urlOrPath: `/repos/${repo.full}/pulls/${input.prNumber}/merge`,
          token,
          authorLogin,
          body: {
            sha: expectedHeadSha,
            merge_method: mergeMethod,
          },
        });
      } catch (error) {
        if (
          error instanceof GitHubAuthError ||
          error instanceof GitHubNotFoundError
        ) {
          throw error;
        }
        if (error instanceof GitHubConflictError) {
          throw new GitHubConflictError(error.message, {
            expectedHeadSha,
            actualHeadSha: obs.headSha,
            cause: error,
          });
        }
        // Network error, timeout, or 5xx: inspect remote PR merged state before retrying.
        mergeOutcomeUncertain = true;
        mergeError = error;
      }

      if (mergeOutcomeUncertain) {
        try {
          const checkRes = await apiRequest<GitHubApiPullRequest>({
            method: "GET",
            urlOrPath: `/repos/${repo.full}/pulls/${input.prNumber}`,
            token,
            authorLogin,
          });
          if (checkRes.data.merged === true) {
            return mapApiPrToRecord(
              checkRes.data,
              {
                repo: repo.full,
                authorId: input.authorId.trim(),
                authorLogin,
                status: "merged",
                checksPassed: true,
                reviewsApproved: true,
                branchProtectionSatisfied: true,
              },
              redactor,
            );
          }
        } catch (inspectError) {
          if (inspectError instanceof GitHubAuthError) {
            throw inspectError;
          }
        }
        throw new GitHubAdapterError(
          `Uncertain merge outcome for pull request #${input.prNumber} in "${repo.full}": remote PR is not confirmed merged.`,
          { statusCode: 503, cause: mergeError },
        );
      }

      const now = new Date().toISOString();
      return mapApiPrToRecord(
        {
          ...pr,
          state: "closed",
          merged: true,
          merged_at: now,
          updated_at: now,
        },
        {
          repo: repo.full,
          authorId: input.authorId.trim(),
          authorLogin,
          status: "merged",
          checksPassed: true,
          reviewsApproved: true,
          branchProtectionSatisfied: true,
        },
        redactor,
      );
    },

    async listSessionPullRequests(): Promise<GitHubPullRequest[]> {
      return [];
    },
  };
}
