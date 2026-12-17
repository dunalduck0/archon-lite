import {
  parseGithubRepoId, parseSessionId, redactSensitive, ValidationError,
  type GithubRepoId, type GithubUserId, type PostgresConfig, type SessionId,
} from '../shared/index.js';
import { withDatabase } from './database.js';
import { migrate } from './migrations.js';
import { acquireInstance, type LeaseOptions } from './lease.js';
import { brokerStore, sessionStore } from './sessions.js';
import { clockStore } from './clock.js';

export { bootstrapRolesAndSchema } from './maintenance.js';
export { CandidateCommitUnconfirmedError, type CandidateTransactions } from './candidates.js';
export { runMigrations, validateMigrations } from './migrations.js';
export {
  deriveHostId, initializeStateDirectorySentinel, verifyStateDirectorySentinel, recoveryControlIdentity,
} from './marker.js';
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
      limit < 1 || limit > 100 || !Array.isArray(input.allowedRepoIds)) {
    throw new ValidationError('Invalid session log bounds.');
  }
  const repos = Array.from(input.allowedRepoIds, parseGithubRepoId);
  return withDatabase(config, 'daemon', async client => {
    await migrate(client, 'daemon');
    const { rows } = await client.query<{ seq: string; event_type: string; redacted_text: string }>(`
      SELECT e.seq,
        CASE WHEN octet_length(e.event_type)<=128 THEN e.event_type ELSE '[oversized]' END AS event_type,
        CASE WHEN octet_length(e.redacted_text)<=8192 THEN e.redacted_text ELSE '[oversized]' END AS redacted_text
      FROM public.session_events e
      JOIN public.sessions s USING (session_id)
      WHERE e.session_id=$1 AND e.seq>$2 AND s.github_repo_id=ANY($3::bigint[])
        AND cardinality(e.source_repo_ids)>0 AND e.source_repo_ids <@ $3::bigint[]
      ORDER BY e.seq LIMIT $4`, [sessionId, afterSeq, repos, limit]);
    const output = [];
    let bytes = 2;
    for (const row of rows) {
      const seq = Number(row.seq);
      if (!Number.isSafeInteger(seq)) throw new ValidationError('Invalid session log sequence.');
      const entry = { seq, eventType: redactSensitive(row.event_type).redacted,
        redactedText: redactSensitive(row.redacted_text).redacted };
      bytes += Buffer.byteLength(JSON.stringify(entry)) + (output.length ? 1 : 0);
      if (bytes > 65536) break;
      output.push(entry);
    }
    return output;
  });
}
