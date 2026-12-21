import { execFile } from "node:child_process";
import path from "node:path";
import { promisify } from "node:util";
import { defaultRedactor, type Redactor } from "../redaction/index.ts";
import {
  GitHubAdapterError,
  GitHubAuthError,
  GitHubConflictError,
  GitHubNotFoundError,
  GitHubRateLimitError,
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
  readonly requested_teams?: readonly { readonly slug?: string }[];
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deriveLivePullRequestStatus(params: {
  readonly pr: GitHubApiPullRequest;
  readonly checkRuns: readonly GitHubApiCheckRun[];
  readonly commitStatus: GitHubApiCommitStatusResponse;
  readonly reviews: readonly GitHubApiReview[];
  readonly unresolvedReviewThreads: number;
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
  readonly pendingCheckNames: readonly string[];
  readonly failedCheckNames: readonly string[];
  readonly reviewFeedbackId?: string;
  readonly changeRequestReviewers: readonly string[];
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
  const pendingCheckNames: string[] = [];
  let hasPendingCi = false;

  for (const run of latestCheckRuns) {
    const runStatus = (run.status ?? "").toLowerCase();
    const conclusion = (run.conclusion ?? "").toLowerCase();
    if (runStatus !== "completed") {
      hasPendingCi = true;
      pendingCheckNames.push(run.name?.trim() || "check");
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
      pendingCheckNames.push(st.context?.trim() || "status");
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
    { readonly state: "APPROVED" | "CHANGES_REQUESTED" | "DISMISSED"; readonly body: string; readonly id?: number }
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
      ...(typeof review.id === "number" ? { id: review.id } : {}),
    });
  }

  let hasApproval = false;
  let hasChangesRequested = false;
  const changeRequestBodies: string[] = [];
  const changeRequestReviewers: string[] = [];
  const changeRequestIds: number[] = [];

  for (const [reviewer, rev] of latestReviewByUser.entries()) {
    if (rev.state === "APPROVED") {
      hasApproval = true;
    } else if (rev.state === "CHANGES_REQUESTED") {
      hasChangesRequested = true;
      changeRequestReviewers.push(redactor.redactForStorage(reviewer));
      if (rev.id !== undefined) changeRequestIds.push(rev.id);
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
  } else if (!draft && checksPassed && reviewsApproved && branchProtectionSatisfied &&
    params.unresolvedReviewThreads === 0) {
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
  if (params.unresolvedReviewThreads > 0) {
    feedbackParts.push(`Unresolved review threads: ${params.unresolvedReviewThreads}`);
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
    pendingCheckNames: [...new Set(pendingCheckNames.map((name) => redactor.redactForStorage(name)))],
    failedCheckNames: [...new Set(failedCheckNames.map((name) => redactor.redactForStorage(name)))],
    changeRequestReviewers,
    ...(changeRequestIds.length > 0 && changeRequestIds.length === changeRequestReviewers.length
      ? { reviewFeedbackId: changeRequestIds.sort((a, b) => a - b).join(",") } : {}),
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
    readonly unresolvedReviewThreads?: number;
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
    unresolvedReviewThreads: defaults.unresolvedReviewThreads ?? -1,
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
  const pausedUntil = new Map<string, number>();
  const pollingPausedUntil = new Map<string, number>();
  const requestBudgets = new Map<string, Array<{ at: number; cost: number }>>();
  const responseCache = new Map<string, { status: number; data: unknown; headers: Headers; etag: string }>();

  async function apiRequest<T>(params: {
    readonly method: string;
    readonly urlOrPath: string;
    readonly token: string;
    readonly authorLogin?: string;
    readonly body?: unknown;
    readonly caller?: GetPullRequestStatusInput["caller"];
  }): Promise<{ readonly status: number; readonly data: T; readonly headers: Headers }> {
    const url = /^https?:\/\//i.test(params.urlOrPath)
      ? params.urlOrPath
      : `${apiBaseUrl}${params.urlOrPath}`;
    const now = Date.now();
    const retryAt = Math.max(pausedUntil.get(params.token) ?? 0,
      params.caller === "poller" ? pollingPausedUntil.get(params.token) ?? 0 : 0);
    if (retryAt > now) throw new GitHubRateLimitError(retryAt);
    const cacheKey = `${params.token}\0${url}`;
    const cached = params.method === "GET" ? responseCache.get(cacheKey) : undefined;

    const headers: Record<string, string> = {
      Authorization: `Bearer ${params.token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "archon-lite",
      ...(cached ? { "If-None-Match": cached.etag } : {}),
    };
    let encodedBody: string | undefined;
    if (params.body !== undefined) {
      headers["Content-Type"] = "application/json";
      encodedBody = JSON.stringify(params.body);
    }
    const actor = params.authorLogin?.toLowerCase() ?? params.token;
    const charges = (requestBudgets.get(actor) ?? []).filter((charge) => charge.at > now - 3_600_000 && charge.cost > 0);
    const reservedCost = params.method === "POST" && new URL(url).pathname.endsWith("/graphql") ? 10 : 1;
    if (charges.reduce((total, charge) => total + charge.cost, 0) + reservedCost > 900) {
      throw new GitHubRateLimitError(charges[0]!.at + 3_600_000);
    }
    const charge = { at: now, cost: reservedCost };
    charges.push(charge);
    requestBudgets.set(actor, charges);

    let res: Response;
    try {
      res = await fetchImpl(url, {
        method: params.method,
        headers,
        ...(encodedBody !== undefined ? { body: encodedBody } : {}),
      });
    } catch (error) {
      console.info(redactor.redactForLog(JSON.stringify({ event: "github.api", timestamp: new Date().toISOString(),
        author: params.authorLogin ?? null, caller: params.caller ?? "operation",
        method: params.method, endpoint: new URL(url).pathname, status: null, networkError: true })));
      throw error;
    }
    const rawText = await res.text();
    let parsed: unknown = undefined;
    if (rawText.trim().length > 0) {
      try {
        parsed = JSON.parse(rawText) as unknown;
      } catch {
        parsed = undefined;
      }
    }

    const graphData = isRecord(parsed) && isRecord(parsed.data) ? parsed.data : undefined;
    const graphRate = graphData !== undefined && isRecord(graphData.rateLimit) ? graphData.rateLimit : undefined;
    charge.cost = res.status === 304 ? 0
      : graphRate !== undefined && typeof graphRate.cost === "number" && Number.isFinite(graphRate.cost) && graphRate.cost >= 0
        ? graphRate.cost : reservedCost;
    console.info(redactor.redactForLog(JSON.stringify({ event: "github.api", timestamp: new Date().toISOString(),
      author: params.authorLogin ?? null, caller: params.caller ?? "operation",
      method: params.method, endpoint: new URL(url).pathname, status: res.status,
      remaining: res.headers.get("x-ratelimit-remaining"), reset: res.headers.get("x-ratelimit-reset"),
      used: res.headers.get("x-ratelimit-used"), limit: res.headers.get("x-ratelimit-limit"),
      resource: res.headers.get("x-ratelimit-resource"), retryAfter: res.headers.get("retry-after"),
      localBudgetCost: charge.cost })));
    const apiMessage =
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { message?: unknown }).message === "string"
        ? (parsed as { message: string }).message
        : rawText.slice(0, 200);
    const remaining = res.headers.get("x-ratelimit-remaining");
    const reset = Number(res.headers.get("x-ratelimit-reset")) * 1000;
    const retryHeader = res.headers.get("retry-after");
    const retrySeconds = retryHeader !== null && /^\d+(?:\.\d+)?$/.test(retryHeader) ? Number(retryHeader) : undefined;
    const retryDate = retryHeader !== null ? Date.parse(retryHeader) : NaN;
    const deadlineHints = [
      retrySeconds !== undefined && Number.isFinite(retrySeconds) ? Date.now() + retrySeconds * 1000 : 0,
      Number.isFinite(retryDate) ? retryDate : 0,
      remaining === "0" && Number.isFinite(reset) ? reset : 0,
    ].filter((deadline) => deadline > Date.now());
    const pauseDeadline = Math.max(Date.now() + 1000,
      ...(deadlineHints.length ? deadlineHints : [Date.now() + 60_000]));
    const graphErrors = typeof parsed === "object" && parsed !== null && "errors" in parsed && Array.isArray(parsed.errors) ? parsed.errors : [];
    const throttled = res.status === 429 ||
      (res.status === 403 && (remaining === "0" || retryHeader !== null || /rate limit|abuse detection/i.test(apiMessage))) ||
      graphErrors.some((error: unknown) => typeof error === "object" && error !== null && "type" in error && error.type === "RATE_LIMITED");
    if (remaining === "0" || throttled) pausedUntil.set(params.token, pauseDeadline);
    if (remaining !== null && /^\d+$/.test(remaining) && Number(remaining) <= 100 && Number.isFinite(reset) && reset > Date.now()) {
      pollingPausedUntil.set(params.token, reset);
    }
    if (throttled) throw new GitHubRateLimitError(pauseDeadline);
    if (res.status === 304) {
      if (!cached) throw new GitHubAdapterError("GitHub returned 304 without a cached representation.", { statusCode: 502 });
      const validatedHeaders = new Headers(cached.headers);
      res.headers.forEach((value, key) => validatedHeaders.set(key, value));
      return { status: cached.status, data: cached.data as T, headers: validatedHeaders };
    }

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
    const etag = res.headers.get("etag");
    if (params.method === "GET" && etag) {
      responseCache.delete(cacheKey);
      responseCache.set(cacheKey, { status: res.status, data: parsed, headers: new Headers(res.headers), etag });
      if (responseCache.size > 512) responseCache.delete(responseCache.keys().next().value!);
    }

    return {
      status: res.status,
      data: parsed as T,
      headers: res.headers,
    };
  }

  async function fetchReviewObservation(params: {
    readonly caller?: GetPullRequestStatusInput["caller"];
    readonly authorLogin?: string;
    readonly owner: string;
    readonly name: string;
    readonly prNumber: number;
    readonly token: string;
    readonly headSha: string;
    readonly branch: string;
    readonly requestedTeams?: readonly { readonly slug?: string }[];
  }): Promise<{
    readonly unresolvedReviewThreads: number;
    readonly requestedReviewers: readonly string[];
    readonly reviewThreads: readonly import("./types.ts").PullRequestReviewThread[];
    readonly resolvedThreadIds: readonly string[];
  }> {
    const invalidObservation = () => new GitHubAdapterError(
      "GitHub review observation failed or was incomplete (limit: 400 threads, 20 comments per thread). Retry before merging; inspect oversized conversations manually.",
      { statusCode: 502 },
    );
    let unresolvedReviewThreads = 0;
    const reviewThreads: import("./types.ts").PullRequestReviewThread[] = [];
    const resolvedThreadIds: string[] = [];
    const seenThreadIds = new Set<string>();
    const requestedReviewers = new Set<string>();
    let threadsAfter: string | null = null;
    let reviewersAfter: string | null = null;
    let threadsDone = false;
    let reviewersDone = false;
    const seenThreadCursors = new Set<string>();
    const seenReviewerCursors = new Set<string>();
    // Both connections are bounded independently; a truncated result is never a successful observation.
    const nextCursor = (pageInfo: unknown, seen: Set<string>): string | null => {
      if (!isRecord(pageInfo) || typeof pageInfo.hasNextPage !== "boolean") {
        throw invalidObservation();
      }
      if (!pageInfo.hasNextPage) return null;
      if (typeof pageInfo.endCursor !== "string" || pageInfo.endCursor.length === 0 ||
        seen.has(pageInfo.endCursor)) {
        throw invalidObservation();
      }
      seen.add(pageInfo.endCursor);
      return pageInfo.endCursor;
    };
    try {
      for (let page = 0; page < MAX_PULL_LIST_PAGES; page += 1) {
        const res = await apiRequest<unknown>({
          method: "POST",
          caller: params.caller ?? "observer",
          ...(params.authorLogin !== undefined ? { authorLogin: params.authorLogin } : {}),
          urlOrPath: apiBaseUrl.endsWith("/api/v3")
            ? `${apiBaseUrl.slice(0, -3)}/graphql`
            : "/graphql",
          token: params.token,
          body: {
            query: `query PullRequestReviewObservation(
              $owner: String!, $name: String!, $number: Int!,
              $threadsAfter: String, $reviewersAfter: String
            ) {
              rateLimit { cost }
              repository(owner: $owner, name: $name) {
                pullRequest(number: $number) {
                  headRefOid headRefName
                  reviewThreads(first: 20, after: $threadsAfter) {
                    nodes {
                      id isResolved isOutdated path line
                      comments(first: 20) {
                        nodes { id body author { login } diffHunk url }
                        pageInfo { hasNextPage endCursor }
                      }
                    }
                    pageInfo { hasNextPage endCursor }
                  }
                  reviewRequests(first: 100, after: $reviewersAfter) {
                    nodes {
                      requestedReviewer { __typename ... on User { login } ... on Bot { login } }
                    }
                    pageInfo { hasNextPage endCursor }
                  }
                }
              }
            }`,
            variables: {
              owner: params.owner, name: params.name, number: params.prNumber,
              threadsAfter, reviewersAfter,
            },
          },
        });
        const body = res.data;
        if (!isRecord(body) || (body.errors !== undefined &&
          (!Array.isArray(body.errors) || body.errors.length > 0)) ||
          !isRecord(body.data) || !isRecord(body.data.repository) ||
          !isRecord(body.data.repository.pullRequest)) {
          throw invalidObservation();
        }
        const pr = body.data.repository.pullRequest;
        // Never combine results from a different branch or head with the REST checks.
        if (typeof pr.headRefOid !== "string" ||
          pr.headRefOid.toLowerCase() !== params.headSha || pr.headRefName !== params.branch) {
          throw invalidObservation();
        }
        if (!threadsDone) {
          const connection = pr.reviewThreads;
          if (!isRecord(connection) || !Array.isArray(connection.nodes) || connection.nodes.length > 20) throw invalidObservation();
          for (const thread of connection.nodes) {
            if (!isRecord(thread) || typeof thread.isResolved !== "boolean") throw invalidObservation();
            if (typeof thread.id !== "string" || !thread.id || seenThreadIds.has(thread.id)) throw invalidObservation();
            seenThreadIds.add(thread.id);
            if (thread.isResolved) {
              resolvedThreadIds.push(thread.id);
              continue;
            }
            unresolvedReviewThreads += 1;
            if (typeof thread.isOutdated !== "boolean" || typeof thread.path !== "string" ||
              !(thread.line === null || (typeof thread.line === "number" && Number.isSafeInteger(thread.line) && thread.line > 0)) ||
              !isRecord(thread.comments) || !Array.isArray(thread.comments.nodes) || !thread.comments.nodes.length ||
              !isRecord(thread.comments.pageInfo) || thread.comments.pageInfo.hasNextPage !== false ||
              thread.comments.nodes.length > 20) throw invalidObservation();
            const comments = thread.comments.nodes.map((comment) => {
              if (!isRecord(comment) || typeof comment.id !== "string" || !comment.id ||
                !isRecord(comment.author) || typeof comment.author.login !== "string" || !comment.author.login ||
                typeof comment.body !== "string" || typeof comment.diffHunk !== "string" || typeof comment.url !== "string") {
                throw invalidObservation();
              }
              return {
                id: redactor.redactForStorage(comment.id),
                author: redactor.redactForStorage(comment.author.login),
                body: redactor.redactForStorage(comment.body),
                diffHunk: redactor.redactForStorage(comment.diffHunk),
                url: redactor.redactForStorage(comment.url),
              };
            });
            reviewThreads.push({
              id: redactor.redactForStorage(thread.id), headSha: params.headSha, isResolved: false,
              isOutdated: thread.isOutdated, path: redactor.redactForStorage(thread.path), line: thread.line,
              comments,
            });
          }
          threadsAfter = nextCursor(connection.pageInfo, seenThreadCursors);
          threadsDone = threadsAfter === null;
        }
        if (!reviewersDone) {
          const connection = pr.reviewRequests;
          if (!isRecord(connection) || !Array.isArray(connection.nodes)) throw invalidObservation();
          for (const node of connection.nodes) {
            if (!isRecord(node) || !isRecord(node.requestedReviewer)) throw invalidObservation();
            const reviewer = node.requestedReviewer;
            let name: string;
            if ((reviewer.__typename === "User" || reviewer.__typename === "Bot") &&
              typeof reviewer.login === "string" && reviewer.login.trim()) {
              name = reviewer.login.trim();
            } else if (reviewer.__typename === "Team") {
              // Team.slug in GraphQL requires read:org; the PR REST response needs only repo.
              if (!params.requestedTeams?.length) throw invalidObservation();
              for (const team of params.requestedTeams) {
                if (!isRecord(team) || typeof team.slug !== "string" || !team.slug.trim()) throw invalidObservation();
                requestedReviewers.add(redactor.redactForStorage(`team:${team.slug.trim()}`));
              }
              continue;
            } else {
              throw invalidObservation();
            }
            requestedReviewers.add(redactor.redactForStorage(name));
          }
          reviewersAfter = nextCursor(connection.pageInfo, seenReviewerCursors);
          reviewersDone = reviewersAfter === null;
        }
        if (threadsDone && reviewersDone) {
          return { unresolvedReviewThreads, requestedReviewers: [...requestedReviewers], reviewThreads, resolvedThreadIds };
        }
      }
      throw invalidObservation();
    } catch (error) {
      // Do not expose GraphQL errors, response bodies, or fetch exceptions (including their causes).
      if (error instanceof GitHubRateLimitError) throw error;
      if (error instanceof GitHubAuthError) {
        throw new GitHubAuthError("GitHub authorization failed. Please sign in with GitHub again.");
      }
      throw invalidObservation();
    }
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
      caller: input.caller ?? "observer",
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

    const [checkRunsRes, statusRes, reviewsRes, reviewObservation] = await Promise.all([
      apiRequest<GitHubApiCheckRunsResponse>({
        method: "GET",
        urlOrPath: `/repos/${repo.full}/commits/${headSha}/check-runs?per_page=100`,
        token,
        caller: input.caller ?? "observer",
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
      }),
      apiRequest<GitHubApiCommitStatusResponse>({
        method: "GET",
        urlOrPath: `/repos/${repo.full}/commits/${headSha}/status`,
        token,
        caller: input.caller ?? "observer",
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
      }),
      apiRequest<readonly GitHubApiReview[]>({
        method: "GET",
        urlOrPath: `/repos/${repo.full}/pulls/${input.prNumber}/reviews?per_page=100`,
        token,
        caller: input.caller ?? "observer",
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
      }),
      fetchReviewObservation({
        owner: repo.owner, name: repo.name, prNumber: input.prNumber,
        caller: input.caller ?? "observer",
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
        token, headSha, branch: pr.head?.ref?.trim() ?? "",
        ...(pr.requested_teams !== undefined ? { requestedTeams: pr.requested_teams } : {}),
      }),
    ]);

    const derived = deriveLivePullRequestStatus({
      pr,
      checkRuns: Array.isArray(checkRunsRes.data?.check_runs) ? checkRunsRes.data.check_runs : [],
      commitStatus: statusRes.data ?? {},
      reviews: Array.isArray(reviewsRes.data) ? reviewsRes.data : [],
      unresolvedReviewThreads: reviewObservation.unresolvedReviewThreads,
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
      pendingCheckNames: derived.pendingCheckNames,
      failedCheckNames: derived.failedCheckNames,
      requestedReviewers: [...new Set([...reviewObservation.requestedReviewers, ...derived.changeRequestReviewers])],
      ...(derived.reviewFeedbackId !== undefined ? { reviewFeedbackId: derived.reviewFeedbackId } : {}),
      ...(pr.user?.login ? { createdByLogin: pr.user.login } : {}),
      checksPassed: derived.checksPassed,
      reviewsApproved: derived.reviewsApproved,
      unresolvedReviewThreads: reviewObservation.unresolvedReviewThreads,
      reviewThreads: reviewObservation.reviewThreads,
      branchProtectionSatisfied: derived.branchProtectionSatisfied,
      ...(derived.feedbackSummary !== undefined
        ? { feedbackSummary: derived.feedbackSummary }
        : {}),
      updatedAt: pr.updated_at ?? new Date().toISOString(),
    };

    return { obs, pr };
  }

  async function observeInlineTarget(input: import("./types.ts").PullRequestReplyInput) {
    const repo = assertValidRepo(input.repo);
    const token = assertValidToken(input.githubToken, input.authorLogin);
    if (!input.threadId || !/^[A-Za-z0-9_-]+$/.test(input.threadId) ||
      !input.expectedHeadSha || !SHA_PATTERN.test(input.expectedHeadSha) || !input.branch ||
      !input.authorLogin || !Number.isSafeInteger(input.prNumber) || input.prNumber < 1 ||
      !/^[a-zA-Z0-9-]+$/.test(input.intentId)) {
      throw new GitHubConflictError("Inline action requires a PR, thread, branch, expected head and original author.");
    }
    const response = await apiRequest<GitHubApiPullRequest>({
      method: "GET", token, authorLogin: input.authorLogin,
      urlOrPath: `/repos/${repo.full}/pulls/${input.prNumber}`,
    });
    const pr = response.data;
    if (pr.number !== input.prNumber || pr.state !== "open" || pr.merged ||
      pr.head?.sha?.toLowerCase() !== input.expectedHeadSha.toLowerCase() ||
      pr.head?.ref !== input.branch || pr.user?.login?.toLowerCase() !== input.authorLogin.toLowerCase()) {
      throw new GitHubConflictError("Inline action target changed or is not the original author's open PR. Refresh before continuing.");
    }
    const observation = await fetchReviewObservation({
      owner: repo.owner, name: repo.name, prNumber: input.prNumber, token,
      authorLogin: input.authorLogin, headSha: input.expectedHeadSha.toLowerCase(), branch: input.branch,
      ...(pr.requested_teams !== undefined ? { requestedTeams: pr.requested_teams } : {}),
    });
    const thread = observation.reviewThreads.find((candidate) => candidate.id === input.threadId);
    const resolved = observation.resolvedThreadIds.includes(input.threadId);
    if (!thread && !resolved) throw new GitHubConflictError("Thread does not belong to the scoped PR.");
    return { repo, token, thread, resolved };
  }

  async function findInlineReply(input: import("./types.ts").PullRequestReplyInput) {
    const target = await observeInlineTarget(input);
    // GitHub has no durable resolution request marker. A lost response cannot
    // distinguish this action from a concurrent human resolution/reopen.
    // Never replay it or claim attribution; recovery must block for inspection.
    if (input.action === "resolve") {
      throw new GitHubConflictError("Inline resolution outcome is unconfirmed. Inspect the conversation and journal before any further write; automatic replay is unsafe.");
    }
    if (!target.thread) throw new GitHubConflictError("Thread is already resolved; an unconfirmed reply cannot be safely reconciled.");
    const marker = `<!-- archon-reply:${input.intentId} -->`;
    const matches = target.thread.comments.filter((comment) => comment.body.includes(marker));
    if (matches.length > 1) throw new GitHubConflictError("Multiple inline comments match this intent; reconcile manually.");
    const comment = matches[0];
    if (!comment) return null;
    const expectedBody = `${redactor.redactForStorage(input.body.trim())}\n\n${marker}`;
    if (comment.author.toLowerCase() !== input.authorLogin!.toLowerCase() || comment.body !== expectedBody) {
      throw new GitHubConflictError("Inline reply marker has conflicting author or content; reconcile manually.");
    }
    return { threadId: input.threadId!, url: comment.url };
  }

  async function writeInlineReply(input: import("./types.ts").PullRequestReplyInput) {
    const { token, thread, resolved } = await observeInlineTarget(input);
    if (resolved || !thread) throw new GitHubConflictError("Conversation is already resolved; no inline mutation was sent.");
    if (input.action !== "resolve") {
      const marker = `<!-- archon-reply:${input.intentId} -->`;
      if (thread.comments.some((comment) => comment.body.includes(marker))) {
        throw new GitHubConflictError("Reply marker already exists; reconcile this intent before another write.");
      }
    }
    const body = redactor.redactForStorage(input.body.trim());
    if (input.action !== "resolve" && !body) throw new GitHubConflictError("An inline answer must not be empty.");
    input.beforeWrite?.();
    const response = await apiRequest<unknown>({
      method: "POST", token, ...(input.authorLogin ? { authorLogin: input.authorLogin } : {}),
      urlOrPath: apiBaseUrl.endsWith("/api/v3") ? `${apiBaseUrl.slice(0, -3)}/graphql` : "/graphql",
      body: input.action === "resolve" ? {
        query: `mutation ResolveInline($threadId: ID!, $intentId: String!) {
          resolveReviewThread(input: {threadId: $threadId, clientMutationId: $intentId}) {
            clientMutationId thread { id isResolved }
          }
        }`,
        variables: { threadId: input.threadId, intentId: input.intentId },
      } : {
        query: `mutation ReplyInline($threadId: ID!, $intentId: String!, $body: String!) {
          addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $threadId, clientMutationId: $intentId, body: $body}) {
            clientMutationId comment { id url }
          }
        }`,
        variables: { threadId: input.threadId, intentId: input.intentId, body: `${body}\n\n<!-- archon-reply:${input.intentId} -->` },
      },
    });
    const data = response.data;
    if (!isRecord(data) || (data.errors !== undefined && (!Array.isArray(data.errors) || data.errors.length)) ||
      !isRecord(data.data)) throw new GitHubConflictError("Inline mutation outcome is unconfirmed; reconcile before further writes.");
    if (input.action === "resolve") {
      const result = data.data.resolveReviewThread;
      if (!isRecord(result) || result.clientMutationId !== input.intentId || !isRecord(result.thread) ||
        result.thread.id !== input.threadId || result.thread.isResolved !== true) {
        throw new GitHubConflictError("Resolution outcome is unconfirmed; inspect the conversation before further writes.");
      }
      return { threadId: input.threadId!, resolved: true as const, url: thread.comments[0]!.url };
    }
    const result = data.data.addPullRequestReviewThreadReply;
    if (!isRecord(result) || result.clientMutationId !== input.intentId || !isRecord(result.comment) ||
      typeof result.comment.id !== "string" || typeof result.comment.url !== "string") {
      throw new GitHubConflictError("Inline reply outcome is unconfirmed; reconcile before further writes.");
    }
    return { threadId: input.threadId!, url: redactor.redactForStorage(result.comment.url) };
  }

  async function findPullRequestReply(input: import("./types.ts").PullRequestReplyInput) {
    if (input.threadId !== undefined || input.action !== undefined) return findInlineReply(input);
    const repo = assertValidRepo(input.repo);
    const token = assertValidToken(input.githubToken, input.authorLogin);
    if (!Number.isSafeInteger(input.prNumber) || input.prNumber < 1 || !/^[a-zA-Z0-9-]+$/.test(input.intentId)) {
      throw new GitHubAdapterError("Invalid pull request reply intent.", { statusCode: 400 });
    }
    const marker = `<!-- archon-reply:${input.intentId} -->`;
    const matches: import("./types.ts").PullRequestReply[] = [];
    for (let page = 1; ; page += 1) {
      if (page > MAX_PULL_LIST_PAGES) throw new GitHubConflictError("PR comment pagination exceeded the observation bound; reconcile manually.");
      const response = await apiRequest<unknown>({
        method: "GET", token,
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
        urlOrPath: `/repos/${repo.full}/issues/${input.prNumber}/comments?per_page=100&page=${page}`,
      });
      if (!Array.isArray(response.data)) throw new GitHubAdapterError("Invalid PR comment observation.", { statusCode: 502 });
      for (const comment of response.data) {
        if (isRecord(comment) && typeof comment.body === "string" && comment.body.includes(marker)) {
          if (typeof comment.id !== "number" || !Number.isSafeInteger(comment.id) || typeof comment.html_url !== "string") {
            throw new GitHubAdapterError("Invalid reconciled PR comment.", { statusCode: 502 });
          }
          matches.push({ commentId: comment.id, url: comment.html_url });
        }
      }
      if (response.data.length < 100) break;
    }
    if (matches.length > 1) throw new GitHubConflictError("Multiple comments match this reply intent; reconcile manually.");
    return matches[0] ?? null;
  }

  return {
    mode: "live",
    findPullRequestReply,
    async replyToPullRequest(input) {
      if (input.threadId !== undefined || input.action !== undefined) return writeInlineReply(input);
      const existing = await findPullRequestReply(input);
      if (existing) return existing;
      const repo = assertValidRepo(input.repo);
      const token = assertValidToken(input.githubToken, input.authorLogin);
      const body = redactor.redactForStorage(input.body.trim());
      if (!body) throw new GitHubAdapterError("Reply body must not be empty.", { statusCode: 400 });
      input.beforeWrite?.();
      const response = await apiRequest<unknown>({
        method: "POST", token,
        ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
        urlOrPath: `/repos/${repo.full}/issues/${input.prNumber}/comments`,
        body: { body: `${body}\n\n<!-- archon-reply:${input.intentId} -->` },
      });
      if (!isRecord(response.data) || typeof response.data.id !== "number" || typeof response.data.html_url !== "string") {
        throw new GitHubAdapterError("PR reply response is invalid; reconcile the intent before retrying.", { statusCode: 502 });
      }
      return { commentId: response.data.id, url: response.data.html_url };
    },
    storageMode: "live",

    async migrate(): Promise<void> {
      // Live GitHub adapter has no local database tables to migrate.
    },

    async dispose(): Promise<void> {
      pausedUntil.clear();
      pollingPausedUntil.clear();
      requestBudgets.clear();
      responseCache.clear();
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
      const env = {
        ...buildEphemeralGitEnv(remoteUrl, token),
        GIT_AUTHOR_NAME: authorLogin,
        GIT_AUTHOR_EMAIL: authorEmail,
        GIT_COMMITTER_NAME: authorLogin,
        GIT_COMMITTER_EMAIL: authorEmail,
      };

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

      // Fetch the published run branch before deciding what can be rewritten.
      // A moved base must not turn a repair into a force-push of published commits.
      const branchRef = `refs/remotes/origin/${branch}`;
      let publishedBranchExists = false;
      try {
        await runGitCommand(["-C", worktreePath, "fetch", "origin", "--",
          `refs/heads/${branch}:${branchRef}`], { env });
        publishedBranchExists = true;
      } catch (error) {
        const detail = extractExecErrorText(error, redactor);
        if (isGitAuthFailureText(detail)) throw new GitHubAuthError(
          `GitHub fetch authorization failed for "${authorLogin}". Please sign in with GitHub again.`);
        if (!/couldn't find remote ref|no such ref/i.test(detail)) {
          throw new GitHubAdapterError(`Failed to fetch published branch "${branch}": ${detail}`, { statusCode: 502 });
        }
      }
      if (publishedBranchExists) {
        try {
          await runGitCommand(["-C", worktreePath, "merge-base", "--is-ancestor", branchRef, "HEAD"], { env });
        } catch {
          throw new GitHubConflictError(`Local changes diverge from published branch "${branch}". Reconcile its history before pushing; no remote history was replaced.`);
        }
      }

      // Rebase only before publication; merge a moved base into published history.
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
                publishedBranchExists ? "merge" : "rebase",
                ...(publishedBranchExists ? ["--no-edit"] : []),
                `refs/remotes/origin/${baseBranch}`,
              ],
              { env },
            );
          } catch (error) {
            try {
              await runGitCommand(["-C", worktreePath, publishedBranchExists ? "merge" : "rebase", "--abort"], { env });
            } catch {
              // Best-effort abort.
            }
            const errText = extractExecErrorText(error, redactor);
            throw new GitHubConflictError(
              `Failed to cleanly ${publishedBranchExists ? "merge" : "rebase"} moved origin/${baseBranch} into branch "${branch}": ${errText}`,
            );
          }
        }
      }

      // The SDK can pre-commit in its container. Normalize only unpublished run
      // commits, preserving their trees and all existing remote ancestors.
      const unpublished = await runGitCommand([
        "-C", worktreePath, "rev-list", "--reverse", "--topo-order", "--max-count=101",
        "HEAD", "--not", "--remotes=origin",
      ], { env });
      const commits = unpublished.stdout.trim().split(/\s+/).filter(Boolean);
      if (commits.length > 100) {
        throw new GitHubConflictError("More than 100 unpublished commits require manual review before this run can push.");
      }
      const rewritten = new Map<string, string>();
      for (const sha of commits) {
        const metadata = await runGitCommand([
          "-C", worktreePath, "show", "-s", "--format=%T%n%P%n%an%n%ae%n%cn%n%ce%n%B", sha,
        ], { env });
        const [tree, parentLine, author, email, committer, committerEmail, ...messageLines] = metadata.stdout.split("\n");
        const parents = (parentLine?.trim().split(/\s+/).filter(Boolean) ?? []);
        const newParents = parents.map((parent) => rewritten.get(parent) ?? parent);
        const message = messageLines.join("\n").trimEnd();
        const safeMessage = redactor.redactForStorage(message);
        if (author === authorLogin && email === authorEmail &&
            committer === authorLogin && committerEmail === authorEmail &&
            parents.every((parent, index) => parent === newParents[index]) && message === safeMessage) {
          continue;
        }
        const result = await runGitCommand([
          "-C", worktreePath, "commit-tree", tree!,
          ...newParents.flatMap((parent) => ["-p", parent]), "-m", safeMessage,
        ], { env });
        rewritten.set(sha, result.stdout.trim());
      }
      const originalHead = await runGitCommand(["-C", worktreePath, "rev-parse", "HEAD"], { env });
      const rewrittenHead = rewritten.get(originalHead.stdout.trim());
      if (rewrittenHead) {
        await runGitCommand(["-C", worktreePath, "update-ref", "HEAD", rewrittenHead, originalHead.stdout.trim()], { env });
      }
      const revParse = await runGitCommand(["-C", worktreePath, "rev-parse", "HEAD"], { env });
      const headSha = assertValidSha(revParse.stdout.trim(), "headSha");
      await input.onPrepared?.(headSha);

      // Push the prepared commit using ephemeral author credentials.
      try {
        await runGitCommand(
          ["-C", worktreePath, "push", "origin", `${headSha}:refs/heads/${branch}`],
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

    async getBranchHead(input): Promise<string | null> {
      const repo = assertValidRepo(input.repo);
      const branch = assertValidBranch(input.branch);
      const token = assertValidToken(input.githubToken, input.authorLogin);
      try {
        const res = await apiRequest<unknown>({
          method: "GET",
          ...(input.authorLogin !== undefined ? { authorLogin: input.authorLogin } : {}),
          urlOrPath: `/repos/${repo.full}/git/ref/heads/${encodeURIComponent(branch)}`,
          token,
        });
        if (!isRecord(res.data) || !isRecord(res.data.object) ||
          typeof res.data.object.sha !== "string" || !SHA_PATTERN.test(res.data.object.sha)) {
          throw new GitHubAdapterError("Invalid branch head observation.", { statusCode: 502 });
        }
        return res.data.object.sha.toLowerCase();
      } catch (error) {
        if (error instanceof GitHubNotFoundError) return null;
        if (error instanceof GitHubRateLimitError) throw error;
        if (error instanceof GitHubAuthError) {
          throw new GitHubAuthError("GitHub authorization failed. Please sign in with GitHub again.");
        }
        throw new GitHubAdapterError("GitHub branch head observation failed. Retry before pushing.", {
          statusCode: 502,
        });
      }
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
        caller: "merge",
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
            unresolvedReviewThreads: obs.unresolvedReviewThreads,
          },
          redactor,
        );
      }

      if (obs.status !== "approved" || obs.unresolvedReviewThreads !== 0) {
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
          caller: "merge",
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
            caller: "merge",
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
                unresolvedReviewThreads: obs.unresolvedReviewThreads,
              },
              redactor,
            );
          }
        } catch (inspectError) {
          if (inspectError instanceof GitHubAuthError) {
            throw new GitHubAdapterError(
              "Uncertain merge outcome: GitHub rejected the reconciliation read. Next action: restore this author's GitHub access and inspect the PR before retrying.",
              { statusCode: 503, cause: inspectError },
            );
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
          unresolvedReviewThreads: obs.unresolvedReviewThreads,
        },
        redactor,
      );
    },

    async listSessionPullRequests(): Promise<GitHubPullRequest[]> {
      return [];
    },
  };
}
