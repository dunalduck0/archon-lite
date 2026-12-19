import {
  parseGithubRepoId, parseSessionId, ValidationError,
  type GithubRepoId, type GithubUserId, type PostgresConfig, type SessionId,
} from '../shared/index.js';
import { withDatabase } from './database.js';
import { migrate } from './migrations.js';
import { acquireInstance, type LeaseOptions } from './lease.js';
import { agentEvents, brokerStore, sessionStore } from './sessions.js';
import { clockStore } from './clock.js';

export { bootstrapRolesAndSchema } from './maintenance.js';
export { CandidateCommitUnconfirmedError, type CandidateTransactions } from './candidates.js';
export {
  createIdentityStore,
  type CreateIdentityStoreOptions,
  type IdentityAuditRecord,
  type IdentityBrowserSessionInput,
  type IdentityBrowserSessionRecord,
  type IdentityDatabaseConfig,
  type IdentityOAuthStateInput,
  type IdentityRosterMember,
  type IdentityStore,
  type IdentitySuspensionState,
  type InitialAdmissionResult,
  type VerifySessionResult,
} from './identity.js';
export { runMigrations, validateMigrations } from './migrations.js';
export { deriveHostId, recoveryControlIdentity } from './marker.js';
export type { LeaseOptions } from './lease.js';

export async function openStorage(config: PostgresConfig, options: LeaseOptions) {
  const lease = await acquireInstance(config, options);
  const sessions = sessionStore(lease);
  return {
    sessions, broker: brokerStore(lease), candidates: lease.candidates,
    clock: clockStore(lease, sessions.appendAuditLog),
    clockFor: (actor: GithubUserId, authEpoch: number) => clockStore(lease, sessions.appendAuditLog, { actor, authEpoch }),
    lost: lease.lost, close: lease.close,
  };
}

/** Restricted log projection; never project the event metadata or a raw row. */
export async function readSessionLog(config: PostgresConfig, input: {
  readonly sessionId: SessionId;
  readonly allowedRepoIds: readonly GithubRepoId[];
  readonly afterSeq: number;
  readonly limit: number;
}): Promise<readonly { seq: number; eventType: string; redactedText: string }[]> {
  if (!input || typeof input !== 'object') throw new ValidationError('Invalid session log input.');
  const sessionId = parseSessionId(input.sessionId);
  const { afterSeq, limit } = input;
  if (!Number.isSafeInteger(afterSeq) || afterSeq < 0 || !Number.isInteger(limit) ||
      limit < 1 || limit > 100 || !Array.isArray(input.allowedRepoIds) || input.allowedRepoIds.length > 4096) {
    throw new ValidationError('Invalid session log bounds.');
  }
  const repos = Array.from(input.allowedRepoIds, parseGithubRepoId);
  return withDatabase(config, 'daemon', async client => {
    await migrate(client, 'daemon');
    const rows = await agentEvents(client, sessionId, afterSeq, limit, repos);
    return rows.map(({ seq, eventType, redactedText }) => ({ seq, eventType, redactedText }));
  });
}
