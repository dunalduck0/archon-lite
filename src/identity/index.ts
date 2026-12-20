export {
  decryptUserToken,
  encryptUserToken,
  hashOpaqueToken,
  parseEncryptionKey,
} from './credential-crypto.js';
export {
  createGitHubOAuthClient,
  type GitHubOAuthClient,
  type GitHubOAuthConfig,
  type GitHubOAuthToken,
  type VerifiedGitHubAccount,
} from './github-oauth.js';
export { runRosterCli, type RosterCliResult } from './roster-cli.js';
export {
  DEFAULT_ROSTER_CAP,
  IdentityError,
  IdentityStore,
  MAX_ROSTER_CAP,
  MemberAlreadyAdmittedError,
  RosterCapPolicyError,
  RosterCapReachedError,
  assertValidGitHubAccountId,
  type IdentityStoreOptions,
  type RosterMember,
  type RosterStatus,
  type SessionResolution,
  type StoredUserCredential,
} from './roster-store.js';
export { IDENTITY_SCHEMA_SQL, ensureIdentitySchema } from './schema.js';
