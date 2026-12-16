import {
  ArchonError,
  PublishConflictError,
  RepoAccessDeniedError,
  UnauthorizedError,
  ValidationError,
  type ArchonErrorOptions,
} from './errors.js';

export class GitHubRateLimitError extends ArchonError {
  public readonly retryAfterSeconds?: number;
  public readonly rateLimitResetEpoch?: number;

  public constructor(
    message: string,
    options?: ArchonErrorOptions & {
      readonly retryAfterSeconds?: number;
      readonly rateLimitResetEpoch?: number;
    },
  ) {
    super('GITHUB_RATE_LIMITED', message, 429, options);
    this.retryAfterSeconds = options?.retryAfterSeconds;
    this.rateLimitResetEpoch = options?.rateLimitResetEpoch;
  }
}

export type GitHubHttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export interface GitHubApiClientOptions {
  readonly baseUrl?: string;
  readonly apiVersion?: string;
  readonly userAgent?: string;
  readonly timeoutMs?: number;
  readonly fetchImpl?: typeof fetch;
}

export interface GitHubApiRequest {
  readonly method: GitHubHttpMethod;
  readonly path: string;
  readonly token: string;
  readonly etag?: string;
  readonly body?: unknown;
  readonly headers?: Readonly<Record<string, string>>;
  readonly timeoutMs?: number;
}

export interface GitHubApiResponse<T> {
  readonly status: number;
  readonly notModified: boolean;
  readonly etag?: string;
  readonly data?: T;
  readonly retryAfterSeconds?: number;
  readonly rateLimitResetEpoch?: number;
}

function parseOptionalHeaderInt(value: string | null): number | undefined {
  if (!value) {
    return undefined;
  }
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function normalizeRelativeApiPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('://')) {
    throw new ValidationError(
      `GitHubApiClient request path must be a relative API path starting with "/" (got "${trimmed}").`,
    );
  }
  return trimmed;
}

export class GitHubApiClient {
  private readonly baseUrl: string;
  private readonly apiVersion: string;
  private readonly userAgent: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  public constructor(options: GitHubApiClientOptions = {}) {
    const rawBase = (options.baseUrl ?? 'https://api.github.com').trim().replace(/\/+$/, '');
    let parsed: URL;
    try {
      parsed = new URL(rawBase);
    } catch {
      throw new ValidationError('Invalid GitHubApiClient baseUrl.');
    }
    if (parsed.username !== '' || parsed.password !== '') {
      throw new ValidationError('GitHubApiClient baseUrl must not embed credentials.');
    }
    const isLoopback =
      parsed.hostname === '127.0.0.1' ||
      parsed.hostname === 'localhost' ||
      parsed.hostname === '[::1]';
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
      throw new ValidationError(
        `GitHubApiClient baseUrl must use https:// (plaintext http:// is allowed only for loopback test hosts).`,
      );
    }
    this.baseUrl = rawBase;
    this.apiVersion = options.apiVersion ?? '2022-11-28';
    this.userAgent = options.userAgent ?? 'archon-lite/0.1.0';
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public async requestJson<T = unknown>(
    req: GitHubApiRequest,
  ): Promise<GitHubApiResponse<T>> {
    const apiPath = normalizeRelativeApiPath(req.path);
    if (req.token.trim().length === 0) {
      throw new UnauthorizedError('GitHubApiClient request requires a non-empty bearer token.');
    }

    const url = `${this.baseUrl}${apiPath}`;
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${req.token}`,
      'X-GitHub-Api-Version': this.apiVersion,
      'User-Agent': this.userAgent,
      ...req.headers,
    };

    if (req.etag) {
      headers['If-None-Match'] = req.etag;
    }

    let serializedBody: string | undefined;
    if (req.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      serializedBody = JSON.stringify(req.body);
    }

    const timeoutMs = req.timeoutMs ?? this.timeoutMs;
    let response: Response;
    try {
      response = await this.fetchImpl(url, {
        method: req.method,
        headers,
        body: serializedBody,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err: unknown) {
      throw new ArchonError(
        'GITHUB_API_NETWORK_ERROR',
        `GitHub API request ${req.method} ${apiPath} failed: ${err instanceof Error ? err.message : String(err)}`,
        502,
        { cause: err },
      );
    }

    const etag = response.headers.get('etag') ?? undefined;
    const retryAfterSeconds = parseOptionalHeaderInt(response.headers.get('retry-after'));
    const rateLimitResetEpoch = parseOptionalHeaderInt(
      response.headers.get('x-ratelimit-reset'),
    );
    const rateLimitRemaining = parseOptionalHeaderInt(
      response.headers.get('x-ratelimit-remaining'),
    );

    if (response.status === 304) {
      return {
        status: 304,
        notModified: true,
        ...(etag !== undefined ? { etag } : {}),
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        ...(rateLimitResetEpoch !== undefined ? { rateLimitResetEpoch } : {}),
      };
    }

    let text: string;
    try {
      text = await response.text();
    } catch (err: unknown) {
      throw new ArchonError(
        'GITHUB_API_NETWORK_ERROR',
        `GitHub API response body read failed for ${req.method} ${apiPath}: ${err instanceof Error ? err.message : String(err)}`,
        502,
        { cause: err },
      );
    }

    let parsedJson: unknown;
    let jsonParseError: unknown;
    if (text.length > 0) {
      try {
        parsedJson = JSON.parse(text);
      } catch (err: unknown) {
        parsedJson = undefined;
        jsonParseError = err;
      }
    }

    if (!response.ok) {
      const apiMessage =
        typeof parsedJson === 'object' &&
        parsedJson !== null &&
        'message' in parsedJson &&
        typeof (parsedJson as { message?: unknown }).message === 'string'
          ? (parsedJson as { message: string }).message
          : `HTTP ${response.status}`;

      const details: Record<string, unknown> = {
        status: response.status,
        method: req.method,
        path: apiPath,
        ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
        ...(rateLimitResetEpoch !== undefined ? { rateLimitResetEpoch } : {}),
        ...(rateLimitRemaining !== undefined ? { rateLimitRemaining } : {}),
      };

      if (response.status === 401) {
        throw new UnauthorizedError(`GitHub API unauthorized (${apiPath}): ${apiMessage}`, {
          details,
        });
      }
      const isRateLimited =
        response.status === 429 ||
        (response.status === 403 &&
          (retryAfterSeconds !== undefined ||
            rateLimitRemaining === 0 ||
            /rate\s*limit/i.test(apiMessage)));
      if (isRateLimited) {
        throw new GitHubRateLimitError(
          `GitHub API rate limited (${response.status} ${apiPath}): ${apiMessage}`,
          {
            details,
            ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
            ...(rateLimitResetEpoch !== undefined ? { rateLimitResetEpoch } : {}),
          },
        );
      }
      if (response.status === 403) {
        throw new RepoAccessDeniedError(`GitHub API forbidden (${apiPath}): ${apiMessage}`, {
          details,
        });
      }
      if (response.status === 409) {
        throw new PublishConflictError(`GitHub API conflict (${apiPath}): ${apiMessage}`, {
          details,
        });
      }
      if (response.status === 422) {
        throw new ValidationError(`GitHub API validation failed (${apiPath}): ${apiMessage}`, {
          details,
        });
      }
      throw new ArchonError(
        'GITHUB_API_ERROR',
        `GitHub API error ${response.status} (${apiPath}): ${apiMessage}`,
        response.status >= 500 ? 502 : response.status,
        { details },
      );
    }

    if (text.length > 0 && jsonParseError !== undefined) {
      throw new ArchonError(
        'GITHUB_API_INVALID_JSON',
        `GitHub API returned malformed JSON for ${req.method} ${apiPath} (HTTP ${response.status}).`,
        502,
        {
          cause: jsonParseError,
          details: { status: response.status, method: req.method, path: apiPath },
        },
      );
    }

    return {
      status: response.status,
      notModified: false,
      ...(etag !== undefined ? { etag } : {}),
      ...(parsedJson !== undefined ? { data: parsedJson as T } : {}),
      ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {}),
      ...(rateLimitResetEpoch !== undefined ? { rateLimitResetEpoch } : {}),
    };
  }
}
