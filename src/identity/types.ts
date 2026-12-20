export type AuthMode = "standin" | "github";

export type CredentialKind = "copilotToken" | "githubToken";

export const DEFAULT_ADMISSION_CAP = 2;
export const MAX_ADMISSION_CAP = 10;
export const SESSION_COOKIE_NAME = "archon_session";

export interface GitHubProfile {
  readonly githubId: string;
  readonly login: string;
  readonly avatarUrl: string;
}

export interface MemberRecord {
  readonly githubId: string;
  readonly login: string;
  readonly avatarUrl: string;
  readonly role: "owner" | "member";
  readonly admittedAt: string;
  readonly revokedAt: string | null;
}

export interface BrowserSessionRecord {
  readonly id: string;
  readonly githubId: string;
  readonly csrfToken: string;
  readonly createdAt: string;
  readonly expiresAt: string;
}

export interface AuthenticatedSession {
  readonly sessionId: string;
  readonly csrfToken: string;
  readonly member: MemberRecord;
}

export interface CredentialChangeEvent {
  readonly githubId: string;
  readonly kind: CredentialKind;
  readonly action: "set" | "revoked";
}

export type CredentialChangeListener = (event: CredentialChangeEvent) => void;

export interface IdentityConfig {
  readonly authMode: AuthMode;
  readonly databaseUrl?: string;
  readonly cookieSecret: string;
  readonly admittedGithubIds: readonly string[];
  readonly ownerGithubId?: string;
  readonly githubClientId?: string;
  readonly githubClientSecret?: string;
  readonly githubCallbackUrl?: string;
  readonly standinProfiles?: readonly GitHubProfile[];
  readonly sessionTtlMs?: number;
}

export interface IdentitySeedPlan {
  readonly ownerGithubId: string;
  readonly initialCap: number;
  readonly initialMembers: readonly GitHubProfile[];
}

export interface IdentityStorageBackend {
  readonly mode: "postgres" | "memory";
  migrate(seed: IdentitySeedPlan): Promise<void>;
  dispose(): Promise<void>;
  getAdmissionCap(): Promise<number>;
  getOwnerGithubId(): Promise<string | null>;
  isAdmitted(githubId: string): Promise<boolean>;
  getMember(githubId: string): Promise<MemberRecord | null>;
  listMembers(options?: { includeRevoked?: boolean }): Promise<MemberRecord[]>;
  upsertAdmittedProfile(profile: GitHubProfile): Promise<MemberRecord>;
  admitMember(actorGithubId: string, profile: GitHubProfile): Promise<MemberRecord>;
  setAdmissionCap(actorGithubId: string, newCap: number): Promise<number>;
  revokeAdmission(actorGithubId: string, targetGithubId: string): Promise<MemberRecord>;
  createBrowserSession(record: BrowserSessionRecord): Promise<void>;
  getBrowserSession(sessionId: string): Promise<BrowserSessionRecord | null>;
  deleteBrowserSession(sessionId: string): Promise<void>;
  setCredential(githubId: string, kind: CredentialKind, token: string): Promise<void>;
  revokeCredential(githubId: string, kind: CredentialKind): Promise<void>;
  getCredential(githubId: string, kind: CredentialKind): Promise<string | null>;
}

export interface IdentityStore {
  readonly authMode: AuthMode;
  readonly storageMode: "postgres" | "memory";
  migrate(): Promise<void>;
  dispose(): Promise<void>;
  getAdmissionCap(): Promise<number>;
  getOwnerGithubId(): Promise<string | null>;
  isAdmitted(githubId: string): Promise<boolean>;
  getMember(githubId: string): Promise<MemberRecord | null>;
  listMembers(options?: { includeRevoked?: boolean }): Promise<MemberRecord[]>;
  admitMember(actorGithubId: string, profile: GitHubProfile): Promise<MemberRecord>;
  setAdmissionCap(actorGithubId: string, newCap: number): Promise<number>;
  revokeAdmission(actorGithubId: string, targetGithubId: string): Promise<MemberRecord>;
  getStandinProfiles(): readonly GitHubProfile[];
  getGitHubAuthorizeUrl(state: string): string;
  verifyGitHubOAuthCode(code: string): Promise<GitHubProfile>;
  createBrowserSession(profile: GitHubProfile): Promise<{
    cookieValue: string;
    session: AuthenticatedSession;
  }>;
  verifyRequestCookie(cookieHeader: string | undefined): Promise<AuthenticatedSession>;
  isSessionActive(sessionId: string, githubId: string): Promise<boolean>;
  verifyCsrfToken(session: AuthenticatedSession, token: string | undefined): void;
  destroyBrowserSession(sessionId: string): Promise<void>;
  setCredential(githubId: string, kind: CredentialKind, token: string): Promise<void>;
  revokeCredential(githubId: string, kind: CredentialKind): Promise<void>;
  getCredential(githubId: string, kind: CredentialKind): Promise<string | null>;
  requireCredential(githubId: string, kind: CredentialKind): Promise<string>;
  onCredentialChange(listener: CredentialChangeListener): () => void;
}

export const DEFAULT_STANDIN_PROFILES: readonly GitHubProfile[] = [
  { githubId: "1001", login: "alice", avatarUrl: "" },
  { githubId: "1002", login: "bob", avatarUrl: "" },
  { githubId: "1003", login: "charlie", avatarUrl: "" },
  { githubId: "9001", login: "eve-outsider", avatarUrl: "" },
];
