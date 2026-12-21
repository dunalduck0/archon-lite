import {
  AdmissionLimitError,
  IdentityOwnerError,
  InvalidAdmissionCapError,
  NotAdmittedError,
} from "../../src/identity/errors.ts";
import {
  DEFAULT_ADMISSION_CAP,
  MAX_ADMISSION_CAP,
  type BrowserSessionRecord,
  type CredentialKind,
  type CredentialRecord,
  type GitHubProfile,
  type IdentitySeedPlan,
  type IdentityStorageBackend,
  type MemberRecord,
} from "../../src/identity/types.ts";

interface MutableMember {
  githubId: string;
  login: string;
  avatarUrl: string;
  role: "owner" | "member";
  admittedAt: string;
  revokedAt: string | null;
}

interface MutableCredentials {
  copilotToken: string | null;
  copilotTokenExpiresAt: string | null;
  copilotRefreshToken: string | null;
  copilotRefreshTokenExpiresAt: string | null;
  githubToken: string | null;
  githubTokenExpiresAt: string | null;
  githubRefreshToken: string | null;
  githubRefreshTokenExpiresAt: string | null;
}

function toMemberRecord(m: MutableMember): MemberRecord {
  return {
    githubId: m.githubId,
    login: m.login,
    avatarUrl: m.avatarUrl,
    role: m.role,
    admittedAt: m.admittedAt,
    revokedAt: m.revokedAt,
  };
}

export function createMemoryIdentityBackend(now: () => number = () => Date.now()): IdentityStorageBackend {
  let ownerGithubId: string | null = null;
  let admissionCap = DEFAULT_ADMISSION_CAP;
  let initialized = false;
  const members = new Map<string, MutableMember>();
  const sessions = new Map<string, BrowserSessionRecord>();
  const credentials = new Map<string, MutableCredentials>();

  // Promise-chain mutex ensures serialized, race-safe cap/roster operations even under concurrent calls.
  let lockChain: Promise<void> = Promise.resolve();
  function withLock<T>(fn: () => Promise<T> | T): Promise<T> {
    const next = lockChain.then(fn, fn);
    lockChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  }

  function countActiveMembers(): number {
    let count = 0;
    for (const m of members.values()) {
      if (m.revokedAt === null) {
        count += 1;
      }
    }
    return count;
  }

  return {
    mode: "memory",

    async migrate(seed: IdentitySeedPlan): Promise<void> {
      return withLock(() => {
        if (!initialized) {
          ownerGithubId = seed.ownerGithubId;
          admissionCap = seed.initialCap;
          initialized = true;
        }
        const now = new Date().toISOString();
        for (const profile of seed.initialMembers) {
          if (!members.has(profile.githubId)) {
            members.set(profile.githubId, {
              githubId: profile.githubId,
              login: profile.login,
              avatarUrl: profile.avatarUrl,
              role: profile.githubId === ownerGithubId ? "owner" : "member",
              admittedAt: now,
              revokedAt: null,
            });
          }
        }
      });
    },

    async dispose(): Promise<void> {
      // No external resources to close.
    },

    async getAdmissionCap(): Promise<number> {
      return admissionCap;
    },

    async getOwnerGithubId(): Promise<string | null> {
      return ownerGithubId;
    },

    async isAdmitted(githubId: string): Promise<boolean> {
      const m = members.get(githubId);
      return m !== undefined && m.revokedAt === null;
    },

    async getMember(githubId: string): Promise<MemberRecord | null> {
      const m = members.get(githubId);
      return m !== undefined ? toMemberRecord(m) : null;
    },

    async listMembers(options?: { includeRevoked?: boolean }): Promise<MemberRecord[]> {
      const includeRevoked = options?.includeRevoked ?? false;
      const list: MemberRecord[] = [];
      for (const m of members.values()) {
        if (includeRevoked || m.revokedAt === null) {
          list.push(toMemberRecord(m));
        }
      }
      return list.sort((a, b) => a.admittedAt.localeCompare(b.admittedAt) || a.githubId.localeCompare(b.githubId));
    },

    async upsertAdmittedProfile(profile: GitHubProfile): Promise<MemberRecord> {
      return withLock(() => {
        const existing = members.get(profile.githubId);
        if (existing === undefined || existing.revokedAt !== null) {
          throw new NotAdmittedError("not admitted", profile.githubId);
        }
        existing.login = profile.login;
        existing.avatarUrl = profile.avatarUrl;
        return toMemberRecord(existing);
      });
    },

    async admitMember(actorGithubId: string, profile: GitHubProfile): Promise<MemberRecord> {
      return withLock(async () => {
        if (ownerGithubId === null || actorGithubId !== ownerGithubId) {
          throw new IdentityOwnerError("Only the workspace owner may admit members.");
        }
        const existing = members.get(profile.githubId);
        if (existing !== undefined && existing.revokedAt === null) {
          existing.login = profile.login;
          existing.avatarUrl = profile.avatarUrl;
          return toMemberRecord(existing);
        }

        const activeCount = countActiveMembers();
        if (activeCount >= admissionCap) {
          throw new AdmissionLimitError(admissionCap, activeCount);
        }

        const now = new Date().toISOString();
        const updated: MutableMember = {
          githubId: profile.githubId,
          login: profile.login,
          avatarUrl: profile.avatarUrl,
          role: profile.githubId === ownerGithubId ? "owner" : "member",
          admittedAt: now,
          revokedAt: null,
        };
        members.set(profile.githubId, updated);
        return toMemberRecord(updated);
      });
    },

    async setAdmissionCap(actorGithubId: string, newCap: number): Promise<number> {
      return withLock(() => {
        if (ownerGithubId === null || actorGithubId !== ownerGithubId) {
          throw new IdentityOwnerError("Only the workspace owner may change the admission cap.");
        }
        if (!Number.isInteger(newCap) || newCap < DEFAULT_ADMISSION_CAP || newCap > MAX_ADMISSION_CAP) {
          throw new InvalidAdmissionCapError(
            `Admission cap must be an integer between ${DEFAULT_ADMISSION_CAP} and ${MAX_ADMISSION_CAP}.`,
          );
        }
        const activeCount = countActiveMembers();
        if (newCap < activeCount) {
          throw new InvalidAdmissionCapError(
            `Admission cap (${newCap}) cannot be smaller than active admitted members (${activeCount}).`,
          );
        }
        admissionCap = newCap;
        return admissionCap;
      });
    },

    async revokeAdmission(actorGithubId: string, targetGithubId: string): Promise<MemberRecord> {
      return withLock(() => {
        if (ownerGithubId === null || actorGithubId !== ownerGithubId) {
          throw new IdentityOwnerError("Only the workspace owner may revoke admissions.");
        }
        if (targetGithubId === ownerGithubId) {
          throw new IdentityOwnerError("The workspace owner cannot revoke their own admission.");
        }
        const target = members.get(targetGithubId);
        if (target === undefined) {
          throw new NotAdmittedError("not admitted", targetGithubId);
        }
        if (target.revokedAt === null) {
          target.revokedAt = new Date().toISOString();
        }
        return toMemberRecord(target);
      });
    },

    async createBrowserSession(record: BrowserSessionRecord): Promise<void> {
      sessions.set(record.id, { ...record });
    },

    async getBrowserSession(sessionId: string): Promise<BrowserSessionRecord | null> {
      const record = sessions.get(sessionId);
      if (record === undefined) {
        return null;
      }
      if (Date.parse(record.expiresAt) <= now()) {
        sessions.delete(sessionId);
        return null;
      }
      return { ...record };
    },

    async deleteBrowserSession(sessionId: string): Promise<void> {
      sessions.delete(sessionId);
    },

    async setCredential(
      githubId: string,
      kind: CredentialKind,
      token: string,
      expiresAt?: string | null,
      refreshToken?: string | null,
      refreshTokenExpiresAt?: string | null,
    ): Promise<void> {
      const entry = credentials.get(githubId) ?? {
        copilotToken: null,
        copilotTokenExpiresAt: null,
        copilotRefreshToken: null,
        copilotRefreshTokenExpiresAt: null,
        githubToken: null,
        githubTokenExpiresAt: null,
        githubRefreshToken: null,
        githubRefreshTokenExpiresAt: null,
      };
      entry[kind] = token;
      if (kind === "copilotToken") {
        entry.copilotTokenExpiresAt = expiresAt ?? null;
        entry.copilotRefreshToken = refreshToken ?? null;
        entry.copilotRefreshTokenExpiresAt = refreshTokenExpiresAt ?? null;
      } else {
        entry.githubTokenExpiresAt = expiresAt ?? null;
        entry.githubRefreshToken = refreshToken ?? null;
        entry.githubRefreshTokenExpiresAt = refreshTokenExpiresAt ?? null;
      }
      credentials.set(githubId, entry);
    },

    async revokeCredential(githubId: string, kind: CredentialKind): Promise<void> {
      const entry = credentials.get(githubId);
      if (entry === undefined) {
        return;
      }
      entry[kind] = null;
      if (kind === "copilotToken") {
        entry.copilotTokenExpiresAt = null;
        entry.copilotRefreshToken = null;
        entry.copilotRefreshTokenExpiresAt = null;
      } else {
        entry.githubTokenExpiresAt = null;
        entry.githubRefreshToken = null;
        entry.githubRefreshTokenExpiresAt = null;
      }
    },

    async getCredentialRecord(
      githubId: string,
      kind: CredentialKind,
    ): Promise<CredentialRecord | null> {
      const entry = credentials.get(githubId);
      if (entry === undefined) {
        return null;
      }
      const token = entry[kind];
      if (token === null) {
        return null;
      }
      return {
        token,
        expiresAt:
          kind === "copilotToken" ? entry.copilotTokenExpiresAt : entry.githubTokenExpiresAt,
        refreshToken:
          kind === "copilotToken" ? entry.copilotRefreshToken : entry.githubRefreshToken,
        refreshTokenExpiresAt:
          kind === "copilotToken"
            ? entry.copilotRefreshTokenExpiresAt
            : entry.githubRefreshTokenExpiresAt,
      };
    },

    async getCredential(githubId: string, kind: CredentialKind): Promise<string | null> {
      const entry = credentials.get(githubId);
      if (entry === undefined) {
        return null;
      }
      const token = entry[kind];
      if (token === null) {
        return null;
      }
      const expiresAt =
        kind === "copilotToken" ? entry.copilotTokenExpiresAt : entry.githubTokenExpiresAt;
      if (expiresAt !== null && Date.parse(expiresAt) <= now()) {
        entry[kind] = null;
        if (kind === "copilotToken") {
          entry.copilotTokenExpiresAt = null;
        } else {
          entry.githubTokenExpiresAt = null;
        }
        return null;
      }
      return token;
    },
  };
}
