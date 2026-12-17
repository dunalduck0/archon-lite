import type { ClientBase } from 'pg';
import {
  GenerationStaleError, parseGenerationLease, parseGithubRepoId, parseGithubUserId,
  parseReviewInputManifest, parseReviewerAttestation, PublishConflictError, ValidationError,
  type AuditLogEntryInput, type BrokerOperationRecord, type BrokerStorePort, type GithubRepoId,
  type GithubUserId, type PublishOperationRecord, type SessionEventRecord, type SessionId,
  type SessionRecord, type SessionStorePort,
} from '../shared/index.js';
import { clean, hash, json, limit, one, rows, scopeIds, type Database } from './database.js';

const sessionFields = `session_id,title,github_repo_id,repo_full_name,base_branch,created_by_user_id,
  generation AS current_generation,created_at,updated_at`;
const eventFields = `session_id,seq,event_type,actor_user_id,redacted_text,source_repo_ids,
  payload_jsonb AS metadata,created_at`;

async function audit(c: ClientBase, input: AuditLogEntryInput) {
  await c.query(`INSERT INTO audit_log(actor_user_id,action,session_id,target_type,target_id,details)
    VALUES($1,$2,$3,$4,$5,$6)`, [input.actorUserId, clean(input.action), input.sessionId,
    input.targetType && clean(input.targetType), input.targetId && clean(input.targetId), json(input.details ?? {})]);
}

async function nextGeneration(c: ClientBase, sessionId: SessionId, actor: GithubUserId, epoch: number) {
  const lease = await one(c, `UPDATE sessions SET generation=generation+1,holder_user_id=$2,updated_at=now()
    WHERE session_id=$1 RETURNING session_id,generation,holder_user_id,updated_at AS acquired_at`,
  [sessionId, parseGithubUserId(actor)]);
  await c.query(`UPDATE broker_operations SET state=CASE state WHEN 'prepared' THEN 'revoked' ELSE 'uncertain' END,
    updated_at=now() WHERE session_id=$1 AND state IN ('prepared','dispatched')`, [sessionId]);
  return parseGenerationLease({ ...lease, instanceEpoch: epoch });
}

async function requireGeneration(c: ClientBase, sessionId: SessionId, generation: number, actor?: GithubUserId) {
  const result = await c.query(`SELECT FROM sessions WHERE session_id=$1 AND generation=$2 AND holder_user_id IS NOT NULL
    AND ($3::bigint IS NULL OR holder_user_id=$3) FOR UPDATE`, [sessionId, generation, actor]);
  if (!result.rowCount) throw new GenerationStaleError('Session generation changed');
}

type SessionPorts = Omit<SessionStorePort, 'exitRecoveryMode' | 'getRecoveryModeState'> & BrokerStorePort;

export function sessionStore(db: Database): SessionPorts {
  return {
    createSession: input => db.write(c => one<SessionRecord>(c, `INSERT INTO sessions
      (session_id,title,github_repo_id,repo_full_name,base_branch,created_by_user_id,github_login,display_name,status)
      VALUES(coalesce($1,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${sessionFields}`,
    [input.sessionId, clean(input.title), parseGithubRepoId(input.githubRepoId), clean(input.repoFullName),
      clean(input.baseBranch), parseGithubUserId(input.createdByUserId), input.githubLogin && clean(input.githubLogin),
      input.displayName && clean(input.displayName), clean(input.status ?? 'active')])),
    listSessions: options => db.read(c => rows<SessionRecord>(c, `SELECT ${sessionFields} FROM sessions
      WHERE ($1::bigint IS NULL OR github_repo_id=$1) ORDER BY updated_at DESC,session_id LIMIT $2 OFFSET $3`,
    [options?.githubRepoId, limit(options?.limit ?? 50), options?.offset ?? 0])),
    listInstanceRepoIds: () => db.read(async c => {
      const ids = await rows<{ githubRepoId: GithubRepoId }>(c, `SELECT github_repo_id FROM sessions
        UNION SELECT github_repo_id FROM memories WHERE github_repo_id IS NOT NULL ORDER BY 1`);
      return ids.map(r => r.githubRepoId);
    }),
    appendSessionEvent: input => db.write(async c => {
      const session = await one<{ seq: number; githubRepoId: GithubRepoId }>(c, `UPDATE sessions
        SET last_seq=last_seq+1,updated_at=clock_timestamp() WHERE session_id=$1
        RETURNING last_seq AS seq,github_repo_id`, [input.sessionId]);
      const sources = input.sourceRepoIds.length
        ? [...new Set([session.githubRepoId, ...input.sourceRepoIds.map(parseGithubRepoId)])] : [];
      const tool = input.metadata?.tool ?? input.eventType;
      const candidateWrite = typeof tool === 'string' && /(?:save_memory|update_memory|archive_memory|candidate_memory)/i.test(tool);
      const hidden = input.candidateDerived === true || candidateWrite;
      const text = candidateWrite ? '' : clean(input.text);
      const metadata = candidateWrite ? { tool, status: 'candidate', memory_id: input.metadata?.memory_id } : input.metadata;
      const record = await one<SessionEventRecord>(c, `INSERT INTO session_events
        (session_id,seq,event_type,actor_user_id,redacted_text,source_repo_ids,payload_jsonb,candidate_derived)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING ${eventFields}`,
      [input.sessionId, session.seq, clean(input.eventType), input.actorUserId, text, sources,
        json(metadata ?? {}), hidden]);
      if (!hidden && sources.length && text && input.indexForSearch !== false) {
        const content = Array.from(text).slice(0, 8000).join('');
        await c.query(`INSERT INTO searchable_messages(session_id,seq,source_repo_ids,content,content_hash,
          embedding_actor_user_id,embedding_state,embedding_profile,github_login,display_name)
          SELECT session_id,$2,$3,$4,$5,$6,CASE WHEN $6::bigint IS NULL THEN 'skipped_unattributed' ELSE 'pending' END,
            $7,coalesce($8,CASE WHEN created_by_user_id=$6 THEN github_login END),
            coalesce($9,CASE WHEN created_by_user_id=$6 THEN display_name END) FROM sessions WHERE session_id=$1`,
        [input.sessionId, session.seq, sources, content, hash(content), input.actorUserId, db.profile,
          input.githubLogin && clean(input.githubLogin), input.displayName && clean(input.displayName)]);
      }
      return record;
    }),
    readSessionEvents: (id, after, count, scope) => db.read(c => rows<SessionEventRecord>(c,
      `SELECT ${eventFields} FROM session_events WHERE session_id=$1 AND seq>$2 AND
       ($3::bigint[] IS NULL OR (NOT candidate_derived AND cardinality(source_repo_ids)>0 AND source_repo_ids <@ $3 AND
         EXISTS(SELECT FROM sessions WHERE session_id=$1 AND github_repo_id=ANY($3)))) ORDER BY seq LIMIT $4`,
      [id, after, scopeIds(scope), limit(count)])),
    acquireGenerationLease: (id, actor) => db.write(c => nextGeneration(c, id, actor, db.epoch)),
    bumpGenerationLease: (id, actor, reason) => db.write(async c => {
      const lease = await nextGeneration(c, id, actor, db.epoch);
      await audit(c, { sessionId: id, actorUserId: actor, action: 'generation.bump', details: { reason } });
      return lease;
    }),
    checkGenerationLease: (id, generation) => db.read(async c => !!(await c.query(`SELECT FROM sessions,system_state
      WHERE session_id=$1 AND generation=$2 AND holder_user_id IS NOT NULL AND NOT recovery_mode`, [id, generation])).rowCount),
    appendAuditLog: entry => db.write(c => audit(c, entry)),
    admitAutonomousTurnWithBudget: input => db.write(async c => {
      const { sessionId, actorUserId, maxCausalBudget, deliveryKey, budgetCost = 1 } = input;
      if (!Number.isSafeInteger(budgetCost) || budgetCost < 1 || !Number.isSafeInteger(maxCausalBudget) ||
          maxCausalBudget < 0 || !deliveryKey.trim()) throw new ValidationError('Invalid turn budget or key');
      const { remaining } = await one<{ remaining: number }>(c, `UPDATE sessions SET budget_limit=least(budget_limit,$2)
        WHERE session_id=$1 RETURNING greatest(budget_limit-consumed,0) AS remaining`, [sessionId, maxCausalBudget]);
      const duplicate = !!(await c.query('SELECT FROM turn_admissions WHERE delivery_key=$1', [deliveryKey])).rowCount;
      if (duplicate || remaining < budgetCost) return { admitted: false, duplicate, remainingBudget: remaining };
      await c.query('INSERT INTO turn_admissions VALUES($1,$2,$3)', [deliveryKey, sessionId, actorUserId]);
      await c.query('UPDATE sessions SET consumed=consumed+$2 WHERE session_id=$1', [sessionId, budgetCost]);
      const lease = await nextGeneration(c, sessionId, actorUserId, db.epoch);
      return { admitted: true, duplicate: false, remainingBudget: remaining - budgetCost, lease };
    }),
    saveReviewInputManifest: manifest => db.write(async c => {
      const m = parseReviewInputManifest(manifest);
      await requireGeneration(c, m.sessionId, m.generation, m.actorUserId);
      await c.query('INSERT INTO review_runs(manifest_id,session_id,generation,manifest) VALUES($1,$2,$3,$4)',
        [m.manifestId, m.sessionId, m.generation, json(m)]);
    }),
    saveReviewerAttestation: attestation => db.write(async c => {
      const a = parseReviewerAttestation(attestation);
      const result = await c.query(`UPDATE review_runs SET attestations=attestations||jsonb_build_object($2::text,$3::jsonb)
        WHERE manifest_id=$1 AND NOT attestations ? $2`, [a.manifestId, a.role, json(a)]);
      if (!result.rowCount) throw new PublishConflictError('Missing manifest or duplicate review');
    }),
    journalPublishOperation: op => db.write(async c => {
      if (op.status === 'dispatched') await requireGeneration(c, op.sessionId, op.generation, op.actorUserId);
      return one<PublishOperationRecord>(c, `INSERT INTO publish_operations AS p(op_id,session_id,generation,actor_user_id,
        status,manifest_id,target_branch,base_sha,expected_feature_sha,override_reason)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(op_id) DO UPDATE SET
        status=excluded.status,override_reason=excluded.override_reason,updated_at=now()
        WHERE (p.session_id,p.generation,p.actor_user_id,p.target_branch,p.base_sha,p.manifest_id,p.expected_feature_sha)
          IS NOT DISTINCT FROM (excluded.session_id,excluded.generation,excluded.actor_user_id,excluded.target_branch,
            excluded.base_sha,excluded.manifest_id,excluded.expected_feature_sha) RETURNING *`,
      [op.opId, op.sessionId, op.generation, op.actorUserId, op.status, op.manifestId, clean(op.targetBranch),
        op.baseSha, op.expectedFeatureSha, op.overrideReason && clean(op.overrideReason)]);
    }),
    readPublishOperation: id => db.read(async c =>
      (await rows<PublishOperationRecord>(c, 'SELECT * FROM publish_operations WHERE op_id=$1', [id]))[0] ?? null),
    recordBrokerOperation: input => db.write(async c => {
      await requireGeneration(c, input.sessionId, input.generation, input.actorUserId);
      return one<BrokerOperationRecord>(c, `INSERT INTO broker_operations AS b
        (op_id,session_id,generation,actor_user_id,op_type,idempotency_key,payload) VALUES($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT(idempotency_key) DO UPDATE SET updated_at=b.updated_at
        WHERE (b.session_id,b.generation,b.actor_user_id,b.op_type,b.payload)=
          (excluded.session_id,excluded.generation,excluded.actor_user_id,excluded.op_type,excluded.payload) RETURNING *`,
      [input.opId, input.sessionId, input.generation, input.actorUserId, clean(input.opType), input.idempotencyKey, json(input.payload)]);
    }),
    transitionBrokerOperation: (id, from, to, details) => db.write(c =>
      one<BrokerOperationRecord>(c, `UPDATE broker_operations SET state=$3,result=$4,error_code=$5,updated_at=now()
        WHERE op_id=$1 AND state=ANY($2) AND ((state='prepared' AND $3 IN ('failed','revoked'))
          OR (state IN ('dispatched','uncertain') AND $3 IN ('confirmed','failed','uncertain'))) RETURNING *`,
      [id, from, to, details?.result && json(details.result), details?.errorCode && clean(details.errorCode)])),
    listPendingBrokerOperations: id => db.read(c => rows<BrokerOperationRecord>(c,
      `SELECT * FROM broker_operations WHERE ($1::uuid IS NULL OR session_id=$1)
        AND state IN ('prepared','dispatched','uncertain') ORDER BY created_at`, [id])),
    assertGenerationAndRecordDispatch: (id, sessionId, generation) => db.write(async c => {
      await requireGeneration(c, sessionId, generation);
      return one<BrokerOperationRecord>(c, `UPDATE broker_operations SET state='dispatched',updated_at=now()
        WHERE op_id=$1 AND session_id=$2 AND generation=$3 AND state='prepared' RETURNING *`, [id, sessionId, generation]);
    }),
    serializeStopAgainstDispatch: (sessionId, actorUserId) => db.write(async c => {
      const { generation } = await one<{ generation: number }>(c, `UPDATE sessions SET holder_user_id=NULL,
        generation=generation+1,updated_at=now() WHERE session_id=$1 RETURNING generation`, [sessionId]);
      const changed = await rows<Pick<BrokerOperationRecord, 'opId' | 'state'>>(c, `UPDATE broker_operations SET
        state=CASE state WHEN 'prepared' THEN 'revoked' ELSE 'uncertain' END,updated_at=now()
        WHERE session_id=$1 AND state IN ('prepared','dispatched') RETURNING op_id,state`, [sessionId]);
      await audit(c, { sessionId, actorUserId, action: 'session.stop', details: { generation } });
      return { newGeneration: generation, revokedOpIds: changed.filter(op => op.state === 'revoked').map(op => op.opId),
        uncertainOpIds: changed.filter(op => op.state === 'uncertain').map(op => op.opId) };
    }),
  };
}
