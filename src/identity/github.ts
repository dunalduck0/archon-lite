export type GitHubEndpoints = { deviceCodeUrl: string; tokenUrl: string; userUrl: string };

export const githubEndpoints: GitHubEndpoints = {
  deviceCodeUrl: 'https://github.com/login/device/code',
  tokenUrl: 'https://github.com/login/oauth/access_token',
  userUrl: 'https://api.github.com/user'
};

export type DeviceAuthorization = {
  deviceCode: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
};

export type TokenPoll =
  | { status: 'pending' }
  | { status: 'slow-down'; interval: number }
  | { status: 'denied' }
  | { status: 'expired' }
  | { status: 'token'; token: string };

export type GitHubAccount = { id: number; login: string };

export class GitHubError extends Error {}

const loginPattern = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const timeoutMs = 10_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function boundedInteger(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : undefined;
}

function opaque(value: unknown): string | undefined {
  return typeof value === 'string' && /^[\x21-\x7e]{1,512}$/.test(value) ? value : undefined;
}

/** GitHub OAuth device flow for sign-in. Requests no scopes, so it never grants Copilot or repository access. */
export class GitHubClient {
  constructor(private readonly clientId: string, private readonly endpoints: GitHubEndpoints = githubEndpoints) {}

  async startDeviceFlow(): Promise<DeviceAuthorization> {
    const body = await this.post(this.endpoints.deviceCodeUrl, { client_id: this.clientId });
    const deviceCode = opaque(body.device_code);
    const userCode = typeof body.user_code === 'string' && /^[A-Z0-9-]{4,16}$/.test(body.user_code) ? body.user_code : undefined;
    const verificationUri = typeof body.verification_uri === 'string' && /^https:\/\/[^\s"'<>]+$/.test(body.verification_uri)
      ? body.verification_uri : undefined;
    const expiresIn = boundedInteger(body.expires_in, 1, 3600);
    const interval = boundedInteger(body.interval, 0, 300);
    if (!deviceCode || !userCode || !verificationUri || expiresIn === undefined || interval === undefined) {
      throw new GitHubError('GitHub device authorization response was invalid');
    }
    return { deviceCode, userCode, verificationUri, expiresIn, interval };
  }

  async pollToken(deviceCode: string): Promise<TokenPoll> {
    const body = await this.post(this.endpoints.tokenUrl, {
      client_id: this.clientId,
      device_code: deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code'
    });
    const token = opaque(body.access_token);
    if (token) return { status: 'token', token };
    switch (body.error) {
      case 'authorization_pending': return { status: 'pending' };
      case 'slow_down': return { status: 'slow-down', interval: boundedInteger(body.interval, 0, 300) ?? 10 };
      case 'access_denied': return { status: 'denied' };
      case 'expired_token': return { status: 'expired' };
      default: {
        const code = typeof body.error === 'string' && /^[a-z_]{1,64}$/.test(body.error) ? body.error : 'unknown';
        throw new GitHubError(`GitHub device token request failed: ${code}`);
      }
    }
  }

  async account(token: string): Promise<GitHubAccount> {
    const response = await this.request(this.endpoints.userUrl, {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'archon-lite',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    });
    const body = await this.json(response);
    const id = boundedInteger(body.id, 1, Number.MAX_SAFE_INTEGER);
    const login = typeof body.login === 'string' && loginPattern.test(body.login) ? body.login : undefined;
    if (id === undefined || !login) throw new GitHubError('GitHub account response was invalid');
    return { id, login };
  }

  private async post(url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
    const response = await this.request(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': 'archon-lite' },
      body: new URLSearchParams(form).toString()
    });
    return this.json(response);
  }

  private async request(url: string, init: RequestInit): Promise<Response> {
    let response: Response;
    try {
      response = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw new GitHubError('GitHub request failed');
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      throw new GitHubError(`GitHub responded with HTTP ${response.status}`);
    }
    return response;
  }

  private async json(response: Response): Promise<Record<string, unknown>> {
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      throw new GitHubError('GitHub response was not JSON');
    }
    if (!isRecord(body)) throw new GitHubError('GitHub response was not an object');
    return body;
  }
}
