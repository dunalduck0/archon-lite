import { RedactionError, defaultRedactor } from "../redaction/index.ts";

export { RedactionError };

function safeDiagnostic(message: string, fallback: string): string {
  try {
    return defaultRedactor.redactForLog(message);
  } catch {
    return fallback;
  }
}

export class GitHubAdapterError extends Error {
  readonly statusCode: number;

  constructor(
    message: string,
    options?: { readonly statusCode?: number; readonly cause?: unknown },
  ) {
    super(
      safeDiagnostic(message, "GitHub adapter operation failed (diagnostic withheld)."),
      options?.cause !== undefined ? { cause: options.cause } : undefined,
    );
    this.name = "GitHubAdapterError";
    this.statusCode = options?.statusCode ?? 500;
  }
}

export class GitHubAuthError extends GitHubAdapterError {
  constructor(message = "GitHub authorization failed.", options?: { readonly cause?: unknown }) {
    super(message, { statusCode: 401, ...options });
    this.name = "GitHubAuthError";
  }
}

export class GitHubRateLimitError extends GitHubAdapterError {
  readonly retryAt: number;

  constructor(retryAt: number) {
    super(`GitHub API requests are paused until ${new Date(retryAt).toISOString()} to respect its rate limit. Wait for automatic retry; signing in again is not required.`, { statusCode: 429 });
    this.name = "GitHubRateLimitError";
    this.retryAt = retryAt;
  }
}

export class GitHubConflictError extends GitHubAdapterError {
  readonly expectedHeadSha?: string;
  readonly actualHeadSha?: string;

  constructor(
    message: string,
    options?: {
      readonly expectedHeadSha?: string;
      readonly actualHeadSha?: string;
      readonly cause?: unknown;
    },
  ) {
    super(message, { statusCode: 409, ...(options?.cause !== undefined ? { cause: options.cause } : {}) });
    this.name = "GitHubConflictError";
    if (options?.expectedHeadSha !== undefined) {
      this.expectedHeadSha = options.expectedHeadSha;
    }
    if (options?.actualHeadSha !== undefined) {
      this.actualHeadSha = options.actualHeadSha;
    }
  }
}

export class GitHubNotFoundError extends GitHubAdapterError {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, { statusCode: 404, ...options });
    this.name = "GitHubNotFoundError";
  }
}
