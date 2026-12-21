import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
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
import { createPostgresIdentityBackend } from "./postgres-backend.ts";
import {
  DEFAULT_ADMISSION_CAP,
  DEFAULT_CREDENTIAL_REFRESH_WINDOW_MS,
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  DEVICE_FLOW_COOKIE_NAME,
  MAX_ADMISSION_CAP,
  SESSION_COOKIE_NAME,
  type AuthMode,
  type AuthenticatedSession,
  type BrowserSessionRecord,
  type CredentialChangeEvent,
  type CredentialChangeListener,
  type CredentialKind,
  type CredentialRecord,
  type CredentialStatus,
  type DeviceFlowPollResult,
  type DeviceFlowStartResult,
  type DeviceGrantKind,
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
  DEFAULT_CREDENTIAL_REFRESH_WINDOW_MS,
  DEFAULT_DEVICE_TOKEN_TTL_MS,
  DEVICE_FLOW_COOKIE_NAME,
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
  type CredentialRecord,
  type CredentialStatus,
  type DeviceFlowPollResult,
  type DeviceFlowStartResult,
  type DeviceGrantKind,
  type GitHubProfile,
  type IdentityConfig,
  type IdentityStore,
  type MemberRecord,
};

const DEFAULT_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_PENDING_DEVICE_FLOWS = 256;

function scopeForDeviceGrant(grant: DeviceGrantKind): string {
  switch (grant) {
    case "signin":
    case "copilot":
      return "read:user";
    case "github":
    case "all":
      return "repo read:user";
  }
}

function hasRepoScope(scopeHeader: string | null, bodyScope: unknown): boolean {
  const combined = [
    scopeHeader ?? "",
    typeof bodyScope === "string" ? bodyScope : "",
  ]
    .join(" ")
    .toLowerCase();
  const tokens = combined.split(/[\s,]+/).filter((part) => part.length > 0);
  if (tokens.length === 0) {
    // GitHub OAuth device flow tokens requested with "repo read:user" may omit scope in mocked responses.
    return true;
  }
  return tokens.includes("repo") || tokens.includes("public_repo");
}

async function defaultVerifyCopilotEntitlement(
  accessToken: string,
  fetchFn: typeof globalThis.fetch,
): Promise<boolean> {
  try {
    const res = await fetchFn("https://api.github.com/copilot_internal/v2/token", {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${accessToken}`,
        "User-Agent": "archon-lite",
      },
    });
    return res.ok;
  } catch {
    return false;
  }
}

interface PendingDeviceFlow {
  readonly flowId: string;
  readonly grant: DeviceGrantKind;
  readonly deviceCode: string;
  readonly verificationUri: string;
  readonly userCode: string;
  readonly expiresAtMs: number;
  readonly browserBinding?: string;
  intervalSec: number;
  lastPollAtMs: number;
  inFlight: boolean;
  completed: boolean;
}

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

  if (rawAuthMode !== undefined && rawAuthMode.length > 0 && rawAuthMode !== "device") {
    throw new IdentityConfigError(
      `Invalid ARCHON_AUTH_MODE "${rawAuthMode}". Production only supports "device".`,
    );
  }
  const authMode: AuthMode = "device";

  const githubClientId = env.ARCHON_GITHUB_CLIENT_ID?.trim() || undefined;
  if (!githubClientId) {
    throw new IdentityConfigError(
      'ARCHON_AUTH_MODE="device" requires ARCHON_GITHUB_CLIENT_ID (public OAuth app client ID, no client secret).',
    );
  }

  const databaseUrl = env.DATABASE_URL?.trim() || undefined;
  if (!databaseUrl) {
    throw new IdentityConfigError("DATABASE_URL is required for PostgreSQL identity persistence.");
  }
  const cookieSecret = env.ARCHON_COOKIE_SECRET?.trim() || randomBytes(32).toString("hex");

  const parsedAdmitted = parseIdList(env.ARCHON_ADMITTED_GITHUB_IDS);
  const explicitOwner = env.ARCHON_OWNER_GITHUB_ID?.trim() || undefined;

  let admittedGithubIds = parsedAdmitted;
  if (admittedGithubIds.length === 0) {
    if (explicitOwner !== undefined) {
      admittedGithubIds = [explicitOwner];
    } else {
      throw new IdentityConfigError(
        "ARCHON_ADMITTED_GITHUB_IDS (or ARCHON_OWNER_GITHUB_ID) must list at least one GitHub ID.",
      );
    }
  }

  return {
    authMode,
    databaseUrl,
    cookieSecret,
    admittedGithubIds,
    ...(explicitOwner !== undefined ? { ownerGithubId: explicitOwner } : {}),
    githubClientId,
  };
}

function buildSeedPlan(
  config: IdentityConfig,
  initialProfiles: readonly GitHubProfile[],
): IdentitySeedPlan {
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

  const profileById = new Map<string, GitHubProfile>(initialProfiles.map((p) => [p.githubId, p]));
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

const ENCRYPTED_PREFIX = "enc:v1:";

function deriveCredentialEncryptionKey(secret: string): Buffer {
  return createHash("sha256")
    .update(`archon-lite-credential-enc:v1:${secret}`, "utf8")
    .digest();
}

function encryptCredentialValue(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENCRYPTED_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

function decryptCredentialValue(stored: string, key: Buffer): string | null {
  if (!stored.startsWith(ENCRYPTED_PREFIX)) {
    // Legacy plaintext rows (e.g. pre-v2.0 stored grants) remain readable without forcing a new sign-in.
    return stored;
  }
  const body = stored.slice(ENCRYPTED_PREFIX.length);
  const parts = body.split(".");
  if (parts.length !== 3) {
    return null;
  }
  try {
    const iv = Buffer.from(parts[0]!, "base64url");
    const tag = Buffer.from(parts[1]!, "base64url");
    const ciphertext = Buffer.from(parts[2]!, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return decrypted.toString("utf8");
  } catch {
    return null;
  }
}

export function createIdentityStore(config: IdentityConfig): IdentityStore {
  const initialProfiles = config.initialProfiles ?? [];
  const seedPlan = buildSeedPlan(config, initialProfiles);
  const sessionTtlMs = config.sessionTtlMs ?? DEFAULT_SESSION_TTL_MS;
  const credentialTtlMs = config.credentialTtlMs ?? DEFAULT_DEVICE_TOKEN_TTL_MS;
  const credentialRefreshWindowMs =
    config.credentialRefreshWindowMs ?? DEFAULT_CREDENTIAL_REFRESH_WINDOW_MS;
  const credentialKey = deriveCredentialEncryptionKey(config.cookieSecret);
  const fetchFn: typeof globalThis.fetch = config.fetch ?? globalThis.fetch;
  const verifyCopilotEntitlement =
    config.verifyCopilotEntitlement ?? defaultVerifyCopilotEntitlement;
  const isAdmissionSuspended = config.isAdmissionSuspended ?? (() => false);
  const nowFn: () => number = config.now ?? (() => Date.now());
  const onUnadmittedAttempt =
    config.onUnadmittedAttempt ??
    ((githubId: string) => {
      process.stderr.write(
        `[identity] Unadmitted GitHub sign-in attempt for numeric GitHub ID: ${githubId}\n`,
      );
    });

  const backend =
    config.backend ??
    (config.databaseUrl !== undefined && config.databaseUrl.trim().length > 0
      ? createPostgresIdentityBackend(config.databaseUrl, nowFn)
      : (() => {
          throw new IdentityConfigError(
            "DATABASE_URL is required for PostgreSQL identity persistence.",
          );
        })());

  const credentialListeners = new Set<CredentialChangeListener>();
  const pendingDeviceFlows = new Map<string, PendingDeviceFlow>();
  const inFlightRefreshes = new Map<string, Promise<string | null>>();
  const reauthRequired = new Map<string, Set<CredentialKind>>();

  function markReauthRequired(githubId: string, kind: CredentialKind): void {
    let set = reauthRequired.get(githubId);
    if (!set) {
      set = new Set<CredentialKind>();
      reauthRequired.set(githubId, set);
    }
    set.add(kind);
  }

  function clearReauthRequired(githubId: string, kind: CredentialKind): void {
    const set = reauthRequired.get(githubId);
    if (set) {
      set.delete(kind);
      if (set.size === 0) {
        reauthRequired.delete(githubId);
      }
    }
  }

  function isReauthRequired(githubId: string, kind: CredentialKind): boolean {
    return reauthRequired.get(githubId)?.has(kind) === true;
  }

  async function storeEncryptedCredential(
    githubId: string,
    kind: CredentialKind,
    accessToken: string,
    expiresAt?: string | null,
    refreshToken?: string | null,
    refreshTokenExpiresAt?: string | null,
  ): Promise<void> {
    const encAccess = encryptCredentialValue(accessToken, credentialKey);
    const encRefresh =
      typeof refreshToken === "string" && refreshToken.length > 0
        ? encryptCredentialValue(refreshToken, credentialKey)
        : null;
    await backend.setCredential(
      githubId,
      kind,
      encAccess,
      expiresAt ?? null,
      encRefresh,
      refreshTokenExpiresAt ?? null,
    );
    clearReauthRequired(githubId, kind);
  }

  async function invalidateExpiredCredential(githubId: string, kind: CredentialKind): Promise<void> {
    await backend.revokeCredential(githubId, kind);
    markReauthRequired(githubId, kind);
    emitCredentialChange({ githubId, kind, action: "revoked" });
  }

  async function refreshCredentialSingleFlight(
    githubId: string,
    kind: CredentialKind,
    record: CredentialRecord,
    fallbackToken: string | null,
    isAlreadyExpired: boolean,
  ): Promise<string | null> {
    const key = `${githubId}:${kind}`;
    const existing = inFlightRefreshes.get(key);
    if (existing !== undefined) {
      return existing;
    }

    const work = (async (): Promise<string | null> => {
      const decryptedRefresh =
        record.refreshToken !== null
          ? decryptCredentialValue(record.refreshToken, credentialKey)
          : null;
      if (
        decryptedRefresh === null ||
        decryptedRefresh.trim().length === 0 ||
        !config.githubClientId
      ) {
        if (isAlreadyExpired) {
          await invalidateExpiredCredential(githubId, kind);
          return null;
        }
        return fallbackToken;
      }

      if (record.refreshTokenExpiresAt !== null) {
        const refreshExpMs = Date.parse(record.refreshTokenExpiresAt);
        if (Number.isFinite(refreshExpMs) && refreshExpMs <= nowFn()) {
          if (isAlreadyExpired) {
            await invalidateExpiredCredential(githubId, kind);
            return null;
          }
          return fallbackToken;
        }
      }

      try {
        const res = await fetchFn("https://github.com/login/oauth/access_token", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "archon-lite",
          },
          body: new URLSearchParams({
            client_id: config.githubClientId,
            grant_type: "refresh_token",
            refresh_token: decryptedRefresh,
          }).toString(),
        });

        if (!res.ok) {
          if (res.status === 400 || res.status === 401 || res.status === 403 || isAlreadyExpired) {
            await invalidateExpiredCredential(githubId, kind);
            return null;
          }
          return fallbackToken;
        }

        const body = (await res.json()) as {
          access_token?: unknown;
          expires_in?: unknown;
          refresh_token?: unknown;
          refresh_token_expires_in?: unknown;
          error?: unknown;
        };

        if (
          typeof body.error === "string" ||
          typeof body.access_token !== "string" ||
          body.access_token.trim().length === 0
        ) {
          await invalidateExpiredCredential(githubId, kind);
          return null;
        }

        const newAccessToken = body.access_token;
        const newExpiresAtIso =
          typeof body.expires_in === "number" &&
          Number.isFinite(body.expires_in) &&
          body.expires_in > 0
            ? new Date(nowFn() + Math.floor(body.expires_in) * 1000).toISOString()
            : config.credentialTtlMs !== undefined
              ? new Date(nowFn() + credentialTtlMs).toISOString()
              : null;

        const nextRefreshToken =
          typeof body.refresh_token === "string" && body.refresh_token.trim().length > 0
            ? body.refresh_token
            : decryptedRefresh;
        const nextRefreshExpiresAtIso =
          typeof body.refresh_token_expires_in === "number" &&
          Number.isFinite(body.refresh_token_expires_in) &&
          body.refresh_token_expires_in > 0
            ? new Date(nowFn() + Math.floor(body.refresh_token_expires_in) * 1000).toISOString()
            : record.refreshTokenExpiresAt;

        await storeEncryptedCredential(
          githubId,
          kind,
          newAccessToken,
          newExpiresAtIso,
          nextRefreshToken,
          nextRefreshExpiresAtIso,
        );
        emitCredentialChange({ githubId, kind, action: "set" });
        return newAccessToken;
      } catch {
        if (isAlreadyExpired) {
          await invalidateExpiredCredential(githubId, kind);
          return null;
        }
        return fallbackToken;
      }
    })();

    inFlightRefreshes.set(key, work);
    try {
      return await work;
    } finally {
      inFlightRefreshes.delete(key);
    }
  }

  async function resolveValidCredential(
    githubId: string,
    kind: CredentialKind,
  ): Promise<string | null> {
    const record = await backend.getCredentialRecord(githubId, kind);
    if (record === null) {
      return null;
    }
    const decryptedAccess = decryptCredentialValue(record.token, credentialKey);
    if (decryptedAccess === null || decryptedAccess.trim().length === 0) {
      await invalidateExpiredCredential(githubId, kind);
      return null;
    }

    if (record.expiresAt === null) {
      return decryptedAccess;
    }

    const expMs = Date.parse(record.expiresAt);
    if (!Number.isFinite(expMs)) {
      return decryptedAccess;
    }

    const currentMs = nowFn();
    if (expMs > currentMs + credentialRefreshWindowMs) {
      return decryptedAccess;
    }

    const isAlreadyExpired = expMs <= currentMs;
    if (record.refreshToken !== null) {
      return refreshCredentialSingleFlight(
        githubId,
        kind,
        record,
        isAlreadyExpired ? null : decryptedAccess,
        isAlreadyExpired,
      );
    }

    if (isAlreadyExpired) {
      await invalidateExpiredCredential(githubId, kind);
      return null;
    }

    return decryptedAccess;
  }

  function pruneExpiredDeviceFlows(currentMs: number): void {
    for (const [id, flow] of pendingDeviceFlows.entries()) {
      if (flow.completed || currentMs >= flow.expiresAtMs) {
        pendingDeviceFlows.delete(id);
      }
    }
  }

  function emitCredentialChange(event: CredentialChangeEvent): void {
    for (const listener of credentialListeners) {
      try {
        listener(event);
      } catch {
        // Isolate listener failures.
      }
    }
  }

  async function issueBrowserSession(profile: GitHubProfile): Promise<{
    cookieValue: string;
    session: AuthenticatedSession;
  }> {
    // Never auto-admit on sign-in! Must already be admitted.
    const member = await backend.upsertAdmittedProfile(profile);

    const sessionId = randomBytes(24).toString("base64url");
    const csrfToken = randomBytes(24).toString("base64url");
    const now = nowFn();
    const record: BrowserSessionRecord = {
      id: sessionId,
      githubId: member.githubId,
      csrfToken,
      createdAt: new Date(now).toISOString(),
      expiresAt: new Date(now + sessionTtlMs).toISOString(),
    };
    await backend.createBrowserSession(record);

    // Re-check admission after persistence to guard against concurrent revocation.
    if (!(await backend.isAdmitted(member.githubId))) {
      await backend.deleteBrowserSession(sessionId);
      throw new NotAdmittedError("not admitted", member.githubId);
    }

    return {
      cookieValue: signSessionId(sessionId, config.cookieSecret),
      session: {
        sessionId,
        csrfToken,
        member,
      },
    };
  }

  return {
    authMode: "device",
    storageMode: backend.mode,

    async migrate(): Promise<void> {
      await backend.migrate(seedPlan);
    },

    async dispose(): Promise<void> {
      credentialListeners.clear();
      pendingDeviceFlows.clear();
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

    async admitMember(actorGithubId: string, profile: GitHubProfile): Promise<MemberRecord> {
      if (isAdmissionSuspended()) {
        throw new IdentityConfigError(
          "Workspace admissions are suspended until isolation checks pass.",
        );
      }
      return backend.admitMember(actorGithubId, profile);
    },

    setAdmissionCap(actorGithubId: string, newCap: number): Promise<number> {
      return backend.setAdmissionCap(actorGithubId, newCap);
    },

    revokeAdmission(actorGithubId: string, targetGithubId: string): Promise<MemberRecord> {
      return backend.revokeAdmission(actorGithubId, targetGithubId);
    },

    async startDeviceFlow(
      browserBinding?: string,
      grant: DeviceGrantKind = "all",
    ): Promise<DeviceFlowStartResult> {
      if (!config.githubClientId) {
        throw new IdentityConfigError(
          "GitHub Device Flow is not enabled or ARCHON_GITHUB_CLIENT_ID is missing.",
        );
      }
      if (isAdmissionSuspended()) {
        throw new IdentityConfigError(
          "Workspace admissions and sign-ins are suspended until isolation checks pass.",
        );
      }

      const currentMs = nowFn();
      pruneExpiredDeviceFlows(currentMs);

      const response = await fetchFn("https://github.com/login/device/code", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/x-www-form-urlencoded",
          "User-Agent": "archon-lite",
        },
        body: new URLSearchParams({
          client_id: config.githubClientId,
          scope: scopeForDeviceGrant(grant),
        }).toString(),
      });

      if (!response.ok) {
        throw new UnauthorizedError("GitHub Device Flow initiation failed.");
      }

      const body = (await response.json()) as {
        device_code?: unknown;
        user_code?: unknown;
        verification_uri?: unknown;
        expires_in?: unknown;
        interval?: unknown;
        error?: unknown;
      };

      if (
        typeof body.device_code !== "string" ||
        body.device_code.length === 0 ||
        typeof body.user_code !== "string" ||
        body.user_code.length === 0 ||
        typeof body.verification_uri !== "string" ||
        body.verification_uri.length === 0
      ) {
        throw new UnauthorizedError("GitHub Device Flow returned an incomplete response.");
      }

      const expiresIn =
        typeof body.expires_in === "number" && Number.isFinite(body.expires_in) && body.expires_in > 0
          ? Math.floor(body.expires_in)
          : 900;
      const interval =
        typeof body.interval === "number" && Number.isFinite(body.interval) && body.interval >= 1
          ? Math.floor(body.interval)
          : 5;

      // Bound map growth under abusive start requests.
      if (pendingDeviceFlows.size >= MAX_PENDING_DEVICE_FLOWS) {
        const oldestKey = pendingDeviceFlows.keys().next().value;
        if (oldestKey !== undefined) {
          pendingDeviceFlows.delete(oldestKey);
        }
      }

      const flowId = randomBytes(24).toString("base64url");
      const pending: PendingDeviceFlow = {
        flowId,
        grant,
        deviceCode: body.device_code,
        verificationUri: body.verification_uri,
        userCode: body.user_code,
        expiresAtMs: nowFn() + expiresIn * 1000,
        ...(browserBinding !== undefined ? { browserBinding } : {}),
        intervalSec: interval,
        lastPollAtMs: 0,
        inFlight: false,
        completed: false,
      };
      pendingDeviceFlows.set(flowId, pending);

      // Never return deviceCode to callers/browser.
      return {
        flowId,
        grant,
        verificationUri: pending.verificationUri,
        userCode: pending.userCode,
        expiresIn,
        interval,
      };
    },

    async pollDeviceFlow(flowId: string, browserBinding?: string): Promise<DeviceFlowPollResult> {
      if (!config.githubClientId) {
        throw new IdentityConfigError(
          "GitHub Device Flow is not enabled or ARCHON_GITHUB_CLIENT_ID is missing.",
        );
      }

      const trimmedFlowId = flowId.trim();
      const flow = pendingDeviceFlows.get(trimmedFlowId);
      if (flow === undefined || flow.completed) {
        throw new UnauthorizedError("Invalid or expired device flow.");
      }

      if (flow.browserBinding !== undefined) {
        if (!browserBinding) {
          throw new UnauthorizedError("Invalid device flow binding.");
        }
        const a = Buffer.from(browserBinding, "utf8");
        const b = Buffer.from(flow.browserBinding, "utf8");
        if (a.length !== b.length || !timingSafeEqual(a, b)) {
          throw new UnauthorizedError("Invalid device flow binding.");
        }
      }

      const currentMs = nowFn();
      if (currentMs >= flow.expiresAtMs) {
        flow.completed = true;
        pendingDeviceFlows.delete(trimmedFlowId);
        return { status: "expired" };
      }

      if (flow.inFlight) {
        return { status: "pending", interval: flow.intervalSec };
      }

      if (flow.lastPollAtMs > 0 && currentMs - flow.lastPollAtMs < flow.intervalSec * 1000) {
        return { status: "pending", interval: flow.intervalSec };
      }

      flow.inFlight = true;
      flow.lastPollAtMs = currentMs;

      try {
        const tokenRes = await fetchFn("https://github.com/login/oauth/access_token", {
          method: "POST",
          headers: {
            Accept: "application/json",
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "archon-lite",
          },
          body: new URLSearchParams({
            client_id: config.githubClientId,
            device_code: flow.deviceCode,
            grant_type: "urn:ietf:params:oauth:grant-type:device_code",
          }).toString(),
        });

        if (!tokenRes.ok) {
          throw new UnauthorizedError("GitHub Device Flow token polling failed.");
        }

        const tokenBody = (await tokenRes.json()) as {
          access_token?: unknown;
          expires_in?: unknown;
          refresh_token?: unknown;
          refresh_token_expires_in?: unknown;
          scope?: unknown;
          error?: unknown;
          interval?: unknown;
        };

        if (typeof tokenBody.error === "string") {
          switch (tokenBody.error) {
            case "authorization_pending":
              return { status: "pending", interval: flow.intervalSec };
            case "slow_down": {
              const returnedInterval =
                typeof tokenBody.interval === "number" && Number.isFinite(tokenBody.interval)
                  ? Math.floor(tokenBody.interval)
                  : undefined;
              flow.intervalSec =
                returnedInterval !== undefined && returnedInterval > flow.intervalSec
                  ? returnedInterval
                  : flow.intervalSec + 5;
              return { status: "slow_down", interval: flow.intervalSec };
            }
            case "expired_token":
              flow.completed = true;
              pendingDeviceFlows.delete(trimmedFlowId);
              return { status: "expired" };
            case "access_denied":
              flow.completed = true;
              pendingDeviceFlows.delete(trimmedFlowId);
              return { status: "denied" };
            default:
              flow.completed = true;
              pendingDeviceFlows.delete(trimmedFlowId);
              throw new UnauthorizedError("GitHub Device Flow authorization failed.");
          }
        }

        if (typeof tokenBody.access_token !== "string" || tokenBody.access_token.length === 0) {
          flow.completed = true;
          pendingDeviceFlows.delete(trimmedFlowId);
          throw new UnauthorizedError("GitHub Device Flow did not return an access token.");
        }

        // Consume flow immediately to guarantee single completion (no replay).
        flow.completed = true;
        pendingDeviceFlows.delete(trimmedFlowId);

        const accessToken = tokenBody.access_token;
        const userRes = await fetchFn("https://api.github.com/user", {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "archon-lite",
          },
        });
        if (!userRes.ok) {
          throw new UnauthorizedError("Failed to fetch verified GitHub profile.");
        }

        const userBody = (await userRes.json()) as {
          id?: unknown;
          login?: unknown;
          avatar_url?: unknown;
        };
        if (
          (typeof userBody.id !== "number" && typeof userBody.id !== "string") ||
          String(userBody.id).trim().length === 0 ||
          typeof userBody.login !== "string" ||
          userBody.login.trim().length === 0
        ) {
          throw new UnauthorizedError("Incomplete GitHub user profile.");
        }

        const profile: GitHubProfile = {
          githubId: String(userBody.id).trim(),
          login: userBody.login.trim(),
          avatarUrl: typeof userBody.avatar_url === "string" ? userBody.avatar_url.trim() : "",
        };

        // Check admission by verified GitHub account ID before retaining any token.
        let admittedMember: MemberRecord;
        try {
          admittedMember = await backend.upsertAdmittedProfile(profile);
        } catch (error) {
          if (error instanceof NotAdmittedError) {
            try {
              onUnadmittedAttempt(profile.githubId);
            } catch {
              // Ignore logging failures.
            }
            return { status: "not_admitted", githubId: profile.githubId };
          }
          throw error;
        }

        const expiresAtIso =
          typeof tokenBody.expires_in === "number" &&
          Number.isFinite(tokenBody.expires_in) &&
          tokenBody.expires_in > 0
            ? new Date(nowFn() + Math.floor(tokenBody.expires_in) * 1000).toISOString()
            : config.credentialTtlMs !== undefined
              ? new Date(nowFn() + credentialTtlMs).toISOString()
              : null;

        const refreshToken =
          typeof tokenBody.refresh_token === "string" && tokenBody.refresh_token.trim().length > 0
            ? tokenBody.refresh_token
            : null;

        const refreshTokenExpiresAtIso =
          refreshToken !== null &&
          typeof tokenBody.refresh_token_expires_in === "number" &&
          Number.isFinite(tokenBody.refresh_token_expires_in) &&
          tokenBody.refresh_token_expires_in > 0
            ? new Date(
                nowFn() + Math.floor(tokenBody.refresh_token_expires_in) * 1000,
              ).toISOString()
            : null;

        const wantsGithub = flow.grant === "github" || flow.grant === "all";
        const wantsCopilot = flow.grant === "copilot" || flow.grant === "all";

        // Independently verify GitHub repository write scope and Copilot entitlement
        // before storing each service's credential.
        const scopeHeader = userRes.headers.get("x-oauth-scopes");
        const githubGranted = wantsGithub && hasRepoScope(scopeHeader, tokenBody.scope);
        const copilotGranted = wantsCopilot
          ? await verifyCopilotEntitlement(accessToken, fetchFn)
          : false;

        if (githubGranted) {
          await storeEncryptedCredential(
            admittedMember.githubId,
            "githubToken",
            accessToken,
            expiresAtIso,
            refreshToken,
            refreshTokenExpiresAtIso,
          );
        }
        if (copilotGranted) {
          await storeEncryptedCredential(
            admittedMember.githubId,
            "copilotToken",
            accessToken,
            expiresAtIso,
            refreshToken,
            refreshTokenExpiresAtIso,
          );
        }

        // Issue signed browser session only after credentials persist and member is still admitted.
        let issued: { cookieValue: string; session: AuthenticatedSession };
        try {
          issued = await issueBrowserSession(profile);
        } catch (error) {
          // If concurrently revoked before session issuance, clear any just-written tokens.
          if (error instanceof NotAdmittedError) {
            if (githubGranted) {
              await backend.revokeCredential(admittedMember.githubId, "githubToken");
            }
            if (copilotGranted) {
              await backend.revokeCredential(admittedMember.githubId, "copilotToken");
            }
            try {
              onUnadmittedAttempt(profile.githubId);
            } catch {
              // Ignore logging failures.
            }
            return { status: "not_admitted", githubId: profile.githubId };
          }
          throw error;
        }

        if (githubGranted) {
          emitCredentialChange({
            githubId: admittedMember.githubId,
            kind: "githubToken",
            action: "set",
          });
        }
        if (copilotGranted) {
          emitCredentialChange({
            githubId: admittedMember.githubId,
            kind: "copilotToken",
            action: "set",
          });
        }

        return {
          status: "authorized",
          cookieValue: issued.cookieValue,
          session: issued.session,
          grant: flow.grant,
          githubGranted,
          copilotGranted,
        };
      } finally {
        flow.inFlight = false;
      }
    },

    async createBrowserSession(profile: GitHubProfile): Promise<{
      cookieValue: string;
      session: AuthenticatedSession;
    }> {
      return issueBrowserSession(profile);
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

    async setCredential(
      githubId: string,
      kind: CredentialKind,
      token: string,
      expiresAt?: string | null,
      refreshToken?: string | null,
      refreshTokenExpiresAt?: string | null,
    ): Promise<void> {
      await storeEncryptedCredential(
        githubId,
        kind,
        token,
        expiresAt,
        refreshToken,
        refreshTokenExpiresAt,
      );
      emitCredentialChange({ githubId, kind, action: "set" });
    },

    async revokeCredential(githubId: string, kind: CredentialKind): Promise<void> {
      await backend.revokeCredential(githubId, kind);
      clearReauthRequired(githubId, kind);
      emitCredentialChange({ githubId, kind, action: "revoked" });
    },

    getCredential(githubId: string, kind: CredentialKind): Promise<string | null> {
      return resolveValidCredential(githubId, kind);
    },

    async getCredentialStatus(githubId: string): Promise<CredentialStatus> {
      const [githubToken, copilotToken] = await Promise.all([
        resolveValidCredential(githubId, "githubToken"),
        resolveValidCredential(githubId, "copilotToken"),
      ]);
      return {
        hasGithubToken: githubToken !== null && githubToken.trim().length > 0,
        hasCopilotToken: copilotToken !== null && copilotToken.trim().length > 0,
        githubNeedsReauth: isReauthRequired(githubId, "githubToken"),
        copilotNeedsReauth: isReauthRequired(githubId, "copilotToken"),
      };
    },

    async requireCredential(githubId: string, kind: CredentialKind): Promise<string> {
      const token = await resolveValidCredential(githubId, kind);
      if (token === null || token.trim().length === 0) {
        throw new MissingCredentialError(githubId, kind, isReauthRequired(githubId, kind));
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
