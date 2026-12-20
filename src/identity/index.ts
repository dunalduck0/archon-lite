import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import {
  AdmissionLimitError,
  CsrfError,
  IdentityConfigError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  MissingCredentialError,
  NotAdmittedError,
  UnauthorizedError,
} from "./errors.ts";
import { createMemoryIdentityBackend } from "./memory-backend.ts";
import { createPostgresIdentityBackend } from "./postgres-backend.ts";
import {
  DEFAULT_ADMISSION_CAP,
  DEFAULT_STANDIN_PROFILES,
  MAX_ADMISSION_CAP,
  SESSION_COOKIE_NAME,
  type AuthMode,
  type AuthenticatedSession,
  type BrowserSessionRecord,
  type CredentialChangeEvent,
  type CredentialChangeListener,
  type CredentialKind,
  type GitHubProfile,
  type IdentityConfig,
  type IdentitySeedPlan,
  type IdentityStore,
  type MemberRecord,
} from "./types.ts";

export {
  AdmissionLimitError,
  CsrfError,
  DEFAULT_ADMISSION_CAP,
  DEFAULT_STANDIN_PROFILES,
  IdentityConfigError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  MAX_ADMISSION_CAP,
  MissingCredentialError,
  NotAdmittedError,
  SESSION_COOKIE_NAME,
  UnauthorizedError,
  type AuthMode,
  type AuthenticatedSession,
  type BrowserSessionRecord,
  type CredentialChangeEvent,
  type CredentialChangeListener,
  type CredentialKind,
  type GitHubProfile,
  type IdentityConfig,
  type IdentityStore,
  type MemberRecord,
};

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function parseIdList(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      out.push(trimmed);
    }
  }
  return out;
}

export function resolveIdentityConfigFromEnv(
  env: Record<string, string | undefined> = process.env,
): IdentityConfig {
  const rawAuthMode = env.ARCHON_AUTH_MODE?.trim().toLowerCase();
  const hasGithubOAuth = Boolean(env.GITHUB_CLIENT_ID?.trim());

  let authMode: AuthMode;
  if (rawAuthMode === undefined || rawAuthMode.length === 0) {
    authMode = hasGithubOAuth ? "github" : "standin";
  } else if (rawAuthMode === "standin" || rawAuthMode === "github") {
    authMode = rawAuthMode;
  } else {
    throw new IdentityConfigError(
      `Invalid ARCHON_AUTH_MODE "${rawAuthMode}". Expected "standin" or "github".`,
    );
  }

  const githubClientId = env.GITHUB_CLIENT_ID?.trim() || undefined;
  const githubClientSecret = env.GITHUB_CLIENT_SECRET?.trim() || undefined;
  const githubCallbackUrl = env.GITHUB_CALLBACK_URL?.trim() || undefined;

  if (authMode === "github") {
    if (!githubClientId || !githubClientSecret || !githubCallbackUrl) {
      throw new IdentityConfigError(
        'ARCHON_AUTH_MODE="github" requires GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET, and GITHUB_CALLBACK_URL.',
      );
    }
  }

  const databaseUrl = env.DATABASE_URL?.trim() || undefined;
  const cookieSecret = env.ARCHON_COOKIE_SECRET?.trim() || randomBytes(32).toString("hex");

  const parsedAdmitted = parseIdList(env.ARCHON_ADMITTED_GITHUB_IDS);
  const explicitOwner = env.ARCHON_OWNER_GITHUB_ID?.trim() || undefined;

  let admittedGithubIds = parsedAdmitted;
  if (admittedGithubIds.length === 0) {
    if (explicitOwner !== undefined) {
      admittedGithubIds = [explicitOwner];
    } else if (authMode === "standin") {
      // Default stand-in owner Alice (1001) with 1 spare slot (cap 2) for convenient local startup.
      admittedGithubIds = ["1001"];
    } else {
      throw new IdentityConfigError(
        "ARCHON_ADMITTED_GITHUB_IDS (or ARCHON_OWNER_GITHUB_ID) must list at least one GitHub ID.",
      );
    }
  }

  return {
    authMode,
    ...(databaseUrl !== undefined ? { databaseUrl } : {}),
    cookieSecret,
    admittedGithubIds,
    ...(explicitOwner !== undefined ? { ownerGithubId: explicitOwner } : {}),
    ...(githubClientId !== undefined ? { githubClientId } : {}),
    ...(githubClientSecret !== undefined ? { githubClientSecret } : {}),
    ...(githubCallbackUrl !== undefined ? { githubCallbackUrl } : {}),
  };
}

function buildSeedPlan(config: IdentityConfig, standinProfiles: readonly GitHubProfile[]): IdentitySeedPlan {
  const uniqueIds: string[] = [];
  const seen = new Set<string>();
  for (const id of config.admittedGithubIds) {
    const trimmed = id.trim();
    if (trimmed.length > 0 && !seen.has(trimmed)) {
      seen.add(trimmed);
      uniqueIds.push(trimmed);
    }
  }

  const explicitOwner = config.ownerGithubId?.trim();
  const ownerGithubId = explicitOwner && explicitOwner.length > 0 ? explicitOwner : uniqueIds[0];
  if (!ownerGithubId) {
    throw new IdentityConfigError("At least one owner or admitted GitHub ID must be configured.");
  }

  if (!seen.has(ownerGithubId)) {
    uniqueIds.unshift(ownerGithubId);
    seen.add(ownerGithubId);
  }

  if (uniqueIds.length > MAX_ADMISSION_CAP) {
    throw new IdentityConfigError(
      `Initial admitted GitHub IDs (${uniqueIds.length}) exceed hard workspace maximum (${MAX_ADMISSION_CAP}).`,
    );
  }

  const profileById = new Map<string, GitHubProfile>(standinProfiles.map((p) => [p.githubId, p]));
  const initialMembers: GitHubProfile[] = uniqueIds.map((githubId) => {
    const known = profileById.get(githubId);
    return (
      known ?? {
        githubId,
        login: `github-${githubId}`,
        avatarUrl: "",
      }
    );
  });

  const initialCap = Math.max(DEFAULT_ADMISSION_CAP, initialMembers.length);
  return {
    ownerGithubId,
    initialCap,
    initialMembers,
  };
}

function signSessionId(sessionId: string, secret: string): string {
  const mac = createHmac("sha256", secret).update(sessionId).digest("base64url");
  return `${sessionId}.${mac}`;
}

function verifySignedCookieValue(value: string, secret: string): string | null {
  const dotIdx = value.indexOf(".");
  if (dotIdx <= 0 || dotIdx !== value.lastIndexOf(".")) {
    return null;
  }
  const sessionId = value.slice(0, dotIdx);
  const providedMac = value.slice(dotIdx + 1);
  if (sessionId.length === 0 || providedMac.length === 0) {
    return null;
  }
  const expectedMac = createHmac("sha256", secret).update(sessionId).digest("base64url");
  const a = Buffer.from(providedMac, "utf8");
  const b = Buffer.from(expectedMac, "utf8");
  if (a.length !== b.length) {
    return null;
  }
  return timingSafeEqual(a, b) ? sessionId : null;
}

export function parseCookieHeader(cookieHeader: string | undefined): Map<string, string> {
  const result = new Map<string, string>();
  if (!cookieHeader) {
    return result;
  }
  for (const part of cookieHeader.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) {
      continue;
    }
    const name = part.slice(0, eq).trim();
    const val = part.slice(eq + 1).trim();
    if (name.length > 0) {
      result.set(name, val);
    }
  }
  return result;
}

export function createIdentityStore(config: IdentityConfig): IdentityStore {
  const standinProfiles = config.standinProfiles ?? DEFAULT_STANDIN_PROFILES;
  const seedPlan = buildSeedPlan(config, standinProfiles);
  const sessionTtlMs = config.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const backend =
    config.databaseUrl !== undefined && config.databaseUrl.trim().length > 0
      ? createPostgresIdentityBackend(config.databaseUrl)
      : createMemoryIdentityBackend();

  const credentialListeners = new Set<CredentialChangeListener>();

  function emitCredentialChange(event: CredentialChangeEvent): void {
    for (const listener of credentialListeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  return {
    authMode: config.authMode,
    storageMode: backend.mode,

    async migrate(): Promise<void> {
      await backend.migrate(seedPlan);
    },

    async dispose(): Promise<void> {
      credentialListeners.clear();
      await backend.dispose();
    },

    getAdmissionCap(): Promise<number> {
      return backend.getAdmissionCap();
    },

    getOwnerGithubId(): Promise<string | null> {
      return backend.getOwnerGithubId();
    },

    isAdmitted(githubId: string): Promise<boolean> {
      return backend.isAdmitted(githubId);
    },

    getMember(githubId: string): Promise<MemberRecord | null> {
      return backend.getMember(githubId);
    },

    listMembers(options?: { includeRevoked?: boolean }): Promise<MemberRecord[]> {
      return backend.listMembers(options);
    },

    admitMember(actorGithubId: string, profile: GitHubProfile): Promise<MemberRecord> {
      return backend.admitMember(actorGithubId, profile);
    },

    setAdmissionCap(actorGithubId: string, newCap: number): Promise<number> {
      return backend.setAdmissionCap(actorGithubId, newCap);
    },

    revokeAdmission(actorGithubId: string, targetGithubId: string): Promise<MemberRecord> {
      return backend.revokeAdmission(actorGithubId, targetGithubId);
    },

    getStandinProfiles(): readonly GitHubProfile[] {
      return standinProfiles;
    },

    getGitHubAuthorizeUrl(state: string): string {
      if (config.authMode !== "github" || !config.githubClientId || !config.githubCallbackUrl) {
        return "/login";
      }
      const params = new URLSearchParams({
        client_id: config.githubClientId,
        redirect_uri: config.githubCallbackUrl,
        scope: "read:user",
        state,
      });
      return `https://github.com/login/oauth/authorize?${params.toString()}`;
    },

    async verifyGitHubOAuthCode(code: string): Promise<GitHubProfile> {
      const trimmed = code.trim();
      if (trimmed.length === 0) {
        throw new UnauthorizedError("Missing authorization code.");
      }

      if (config.authMode === "standin") {
        // Match by githubId or login from stand-in profiles, or parse "id:login" for deterministic tests.
        const matched = standinProfiles.find(
          (p) => p.githubId === trimmed || p.login.toLowerCase() === trimmed.toLowerCase(),
        );
        if (matched !== undefined) {
          return matched;
        }
        const colonIdx = trimmed.indexOf(":");
        if (colonIdx > 0) {
          const githubId = trimmed.slice(0, colonIdx).trim();
          const login = trimmed.slice(colonIdx + 1).trim();
          if (githubId.length > 0 && login.length > 0) {
            return { githubId, login, avatarUrl: "" };
          }
        }
        throw new UnauthorizedError("Unknown stand-in GitHub identity.");
      }

      // Live GitHub OAuth code exchange
      if (!config.githubClientId || !config.githubClientSecret || !config.githubCallbackUrl) {
        throw new IdentityConfigError("GitHub OAuth credentials are not configured.");
      }

      const tokenRes = await fetch("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          client_id: config.githubClientId,
          client_secret: config.githubClientSecret,
          code: trimmed,
          redirect_uri: config.githubCallbackUrl,
        }),
      });

      if (!tokenRes.ok) {
        throw new UnauthorizedError("GitHub OAuth token exchange failed.");
      }
      const tokenBody = (await tokenRes.json()) as { access_token?: string };
      if (!tokenBody.access_token) {
        throw new UnauthorizedError("GitHub OAuth did not return an access token.");
      }

      const userRes = await fetch("https://api.github.com/user", {
        headers: {
          Authorization: `Bearer ${tokenBody.access_token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "archon-lite",
        },
      });
      if (!userRes.ok) {
        throw new UnauthorizedError("Failed to fetch verified GitHub profile.");
      }
      const userBody = (await userRes.json()) as {
        id?: number | string;
        login?: string;
        avatar_url?: string;
      };
      if (userBody.id === undefined || !userBody.login) {
        throw new UnauthorizedError("Incomplete GitHub user profile.");
      }

      return {
        githubId: String(userBody.id),
        login: userBody.login,
        avatarUrl: typeof userBody.avatar_url === "string" ? userBody.avatar_url : "",
      };
    },

    async createBrowserSession(profile: GitHubProfile): Promise<{
      cookieValue: string;
      session: AuthenticatedSession;
    }> {
      // Never auto-admit on sign-in! Must already be admitted.
      const member = await backend.upsertAdmittedProfile(profile);

      const sessionId = randomBytes(24).toString("base64url");
      const csrfToken = randomBytes(24).toString("base64url");
      const now = Date.now();
      const record: BrowserSessionRecord = {
        id: sessionId,
        githubId: member.githubId,
        csrfToken,
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + sessionTtlMs).toISOString(),
      };
      await backend.createBrowserSession(record);

      return {
        cookieValue: signSessionId(sessionId, config.cookieSecret),
        session: {
          sessionId,
          csrfToken,
          member,
        },
      };
    },

    async verifyRequestCookie(cookieHeader: string | undefined): Promise<AuthenticatedSession> {
      const cookies = parseCookieHeader(cookieHeader);
      const rawCookie = cookies.get(SESSION_COOKIE_NAME);
      if (!rawCookie) {
        throw new UnauthorizedError("Authentication required.");
      }
      const sessionId = verifySignedCookieValue(rawCookie, config.cookieSecret);
      if (sessionId === null) {
        throw new UnauthorizedError("Invalid session cookie.");
      }
      const record = await backend.getBrowserSession(sessionId);
      if (record === null) {
        throw new UnauthorizedError("Session expired or signed out.");
      }
      const member = await backend.getMember(record.githubId);
      if (member === null || member.revokedAt !== null) {
        throw new NotAdmittedError("not admitted", record.githubId);
      }
      return {
        sessionId: record.id,
        csrfToken: record.csrfToken,
        member,
      };
    },

    async isSessionActive(sessionId: string, githubId: string): Promise<boolean> {
      const record = await backend.getBrowserSession(sessionId);
      if (record === null || record.githubId !== githubId) {
        return false;
      }
      return backend.isAdmitted(githubId);
    },

    verifyCsrfToken(session: AuthenticatedSession, token: string | undefined): void {
      if (!token) {
        throw new CsrfError();
      }
      const a = Buffer.from(token, "utf8");
      const b = Buffer.from(session.csrfToken, "utf8");
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw new CsrfError();
      }
    },

    async destroyBrowserSession(sessionId: string): Promise<void> {
      await backend.deleteBrowserSession(sessionId);
    },

    async setCredential(githubId: string, kind: CredentialKind, token: string): Promise<void> {
      await backend.setCredential(githubId, kind, token);
      emitCredentialChange({ githubId, kind, action: "set" });
    },

    async revokeCredential(githubId: string, kind: CredentialKind): Promise<void> {
      await backend.revokeCredential(githubId, kind);
      emitCredentialChange({ githubId, kind, action: "revoked" });
    },

    getCredential(githubId: string, kind: CredentialKind): Promise<string | null> {
      return backend.getCredential(githubId, kind);
    },

    async requireCredential(githubId: string, kind: CredentialKind): Promise<string> {
      const token = await backend.getCredential(githubId, kind);
      if (token === null || token.trim().length === 0) {
        throw new MissingCredentialError(githubId, kind);
      }
      return token;
    },

    onCredentialChange(listener: CredentialChangeListener): () => void {
      credentialListeners.add(listener);
      return () => {
        credentialListeners.delete(listener);
      };
    },
  };
}
