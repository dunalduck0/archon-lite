export type AuthMode = "device";

export type CredentialKind = "copilotToken" | "githubToken";

export type DeviceGrantKind = "signin" | "github" | "copilot" | "all";

export interface CredentialStatus {
  readonly hasGithubToken: boolean;
  readonly hasCopilotToken: boolean;
  readonly githubNeedsReauth: boolean;
  readonly copilotNeedsReauth: boolean;
}

export interface CredentialRecord {
  readonly token: string;
  readonly expiresAt: string | null;
  readonly refreshToken: string | null;
  readonly refreshTokenExpiresAt: string | null;
}

export const DEFAULT_ADMISSION_CAP = 2;
export const MAX_ADMISSION_CAP = 10;
export const SESSION_COOKIE_NAME = "archon_session";
export const DEVICE_FLOW_COOKIE_NAME = "archon_device_flow";
export const DEFAULT_DEVICE_TOKEN_TTL_MS = 8 * 60 * 60 * 1000;
export const DEFAULT_CREDENTIAL_REFRESH_WINDOW_MS = 5 * 60 * 1000;

export interface DeviceFlowStartResult {
  readonly flowId: string;
  readonly grant: DeviceGrantKind;
  readonly verificationUri: string;
  readonly userCode: string;
  readonly expiresIn: number;
  readonly interval: number;
}

export type DeviceFlowPollResult =
  | { readonly status: "pending"; readonly interval: number }
  | { readonly status: "slow_down"; readonly interval: number }
  | { readonly status: "expired" }
  | { readonly status: "denied" }
  | {
      readonly status: "authorized";
      readonly cookieValue: string;
      readonly session: AuthenticatedSession;
      readonly grant: DeviceGrantKind;
      readonly githubGranted: boolean;
      readonly copilotGranted: boolean;
    }
  | {
      readonly status: "not_admitted";
      readonly githubId: string;
    };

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
  readonly authMode?: AuthMode;
  readonly databaseUrl?: string;
  readonly backend?: IdentityStorageBackend;
  readonly cookieSecret: string;
  readonly admittedGithubIds: readonly string[];
  readonly ownerGithubId?: string;
  readonly githubClientId?: string;
  readonly initialProfiles?: readonly GitHubProfile[];
  readonly sessionTtlMs?: number;
  readonly credentialTtlMs?: number;
  readonly credentialRefreshWindowMs?: number;
  readonly fetch?: typeof globalThis.fetch;
  readonly verifyCopilotEntitlement?: (
    accessToken: string,
    fetchFn: typeof globalThis.fetch,
  ) => Promise<boolean>;
  readonly isAdmissionSuspended?: () => boolean;
  readonly now?: () => number;
  readonly onUnadmittedAttempt?: (githubId: string) => void;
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
  setCredential(
    githubId: string,
    kind: CredentialKind,
    token: string,
    expiresAt?: string | null,
    refreshToken?: string | null,
    refreshTokenExpiresAt?: string | null,
  ): Promise<void>;
  revokeCredential(githubId: string, kind: CredentialKind): Promise<void>;
  getCredential(githubId: string, kind: CredentialKind): Promise<string | null>;
  getCredentialRecord(githubId: string, kind: CredentialKind): Promise<CredentialRecord | null>;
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
  startDeviceFlow(browserBinding?: string, grant?: DeviceGrantKind): Promise<DeviceFlowStartResult>;
  pollDeviceFlow(flowId: string, browserBinding?: string): Promise<DeviceFlowPollResult>;
  createBrowserSession(profile: GitHubProfile): Promise<{
    cookieValue: string;
    session: AuthenticatedSession;
  }>;
  verifyRequestCookie(cookieHeader: string | undefined): Promise<AuthenticatedSession>;
  isSessionActive(sessionId: string, githubId: string): Promise<boolean>;
  verifyCsrfToken(session: AuthenticatedSession, token: string | undefined): void;
  destroyBrowserSession(sessionId: string): Promise<void>;
  setCredential(
    githubId: string,
    kind: CredentialKind,
    token: string,
    expiresAt?: string | null,
    refreshToken?: string | null,
    refreshTokenExpiresAt?: string | null,
  ): Promise<void>;
  revokeCredential(githubId: string, kind: CredentialKind): Promise<void>;
  getCredential(githubId: string, kind: CredentialKind): Promise<string | null>;
  getCredentialStatus(githubId: string): Promise<CredentialStatus>;
  requireCredential(githubId: string, kind: CredentialKind): Promise<string>;
  onCredentialChange(listener: CredentialChangeListener): () => void;
}
