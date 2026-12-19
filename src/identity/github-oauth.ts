import { IdentityError, assertValidGitHubAccountId } from './roster-store.js';

export interface GitHubOAuthToken {
  readonly accessToken: string;
  readonly scope: string;
}

export interface VerifiedGitHubAccount {
  readonly githubAccountId: string;
  readonly login: string;
}

export interface GitHubOAuthClient {
  buildAuthorizeUrl(state: string): string;
  exchangeCodeForToken(code: string): Promise<GitHubOAuthToken>;
  fetchVerifiedAccount(accessToken: string): Promise<VerifiedGitHubAccount>;
}

export interface GitHubOAuthConfig {
  readonly clientId: string;
  readonly clientSecret: string;
  readonly redirectUri: string;
  readonly authorizeBaseUrl?: string;
  readonly tokenUrl?: string;
  readonly userApiUrl?: string;
}

export function createGitHubOAuthClient(config: GitHubOAuthConfig): GitHubOAuthClient {
  const authorizeBaseUrl =
    config.authorizeBaseUrl ?? 'https://github.com/login/oauth/authorize';
  const tokenUrl =
    config.tokenUrl ?? 'https://github.com/login/oauth/access_token';
  const userApiUrl =
    config.userApiUrl ?? 'https://api.github.com/user';

  return {
    buildAuthorizeUrl(state: string): string {
      const url = new URL(authorizeBaseUrl);
      url.searchParams.set('client_id', config.clientId);
      url.searchParams.set('redirect_uri', config.redirectUri);
      url.searchParams.set('state', state);
      url.searchParams.set('scope', 'read:user');
      return url.toString();
    },

    async exchangeCodeForToken(code: string): Promise<GitHubOAuthToken> {
      const response = await fetch(tokenUrl, {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: config.clientId,
          client_secret: config.clientSecret,
          code,
          redirect_uri: config.redirectUri,
        }),
      });

      const rawText = await response.text();
      if (!response.ok) {
        throw new IdentityError(
          'GITHUB_TOKEN_EXCHANGE_FAILED',
          `GitHub token exchange failed (${response.status}): ${rawText}`,
        );
      }

      let parsed: { access_token?: unknown; scope?: unknown; error?: unknown; error_description?: unknown };
      try {
        parsed = JSON.parse(rawText) as typeof parsed;
      } catch {
        throw new IdentityError(
          'GITHUB_TOKEN_EXCHANGE_FAILED',
          'GitHub token exchange returned malformed JSON.',
        );
      }

      if (typeof parsed.error === 'string') {
        throw new IdentityError(
          'GITHUB_TOKEN_EXCHANGE_FAILED',
          `GitHub OAuth error (${parsed.error}): ${String(parsed.error_description ?? '')}`,
        );
      }

      if (typeof parsed.access_token !== 'string' || parsed.access_token.length === 0) {
        throw new IdentityError(
          'GITHUB_TOKEN_EXCHANGE_FAILED',
          'GitHub token exchange omitted access_token.',
        );
      }

      return {
        accessToken: parsed.access_token,
        scope: typeof parsed.scope === 'string' ? parsed.scope : '',
      };
    },

    async fetchVerifiedAccount(accessToken: string): Promise<VerifiedGitHubAccount> {
      const response = await fetch(userApiUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${accessToken}`,
          'User-Agent': 'archon-lite',
        },
      });

      const rawText = await response.text();
      if (!response.ok) {
        throw new IdentityError(
          'GITHUB_USER_FETCH_FAILED',
          `GitHub account verification failed (${response.status}): ${rawText}`,
        );
      }

      let parsed: { id?: unknown; login?: unknown };
      try {
        parsed = JSON.parse(rawText) as typeof parsed;
      } catch {
        throw new IdentityError(
          'GITHUB_USER_FETCH_FAILED',
          'GitHub account verification returned malformed JSON.',
        );
      }

      if (typeof parsed.id !== 'number' || !Number.isSafeInteger(parsed.id) || parsed.id <= 0) {
        throw new IdentityError(
          'GITHUB_USER_FETCH_FAILED',
          'GitHub account verification returned an invalid account ID.',
        );
      }
      if (typeof parsed.login !== 'string' || parsed.login.trim().length === 0) {
        throw new IdentityError(
          'GITHUB_USER_FETCH_FAILED',
          'GitHub account verification returned an invalid login.',
        );
      }

      return {
        githubAccountId: assertValidGitHubAccountId(String(parsed.id)),
        login: parsed.login.trim(),
      };
    },
  };
}
