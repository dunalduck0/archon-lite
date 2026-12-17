import type { PoolClient } from 'pg';
import {
  RecoveryModeBlockedError, ValidationError, parseGenerationLease, parseGithubRepoId, parseGithubUserId, parseReviewInputManifest,
  parseReviewerAttestation, parseSessionId, redactSensitive, type AgentReadScope, type AgentSessionEvent,
  type AgentSessionSummary, type AuditLogEntryInput, type BrokerOperationRecord, type BrokerOperationState,
  type BrokerStorePort, type GenerationLease, type GithubRepoId, type GithubUserId, type PublishOperationRecord,
  type PublishOperationStatus,
  type SessionEventRecord, type SessionId, type SessionRecord, type SessionStorePort,
} from '../shared/index.js';
import { integer, stale, type Lease } from './lease.js';

export function invalid(): never {
  throw new ValidationError('Invalid storage input.');
}

export function limit(n: number, max = 1000): number {
  if (!Number.isSafeInteger(n) || n < 1 || n > max) invalid();
  return n;
}

function boundedText(value: string, bytes: number): string {
  if (typeof value !== 'string' || value.length > bytes || Buffer.byteLength(value) > bytes ||
      value.includes('\0') || /[\uD800-\uDFFF]/u.test(value)) invalid();
  return value;
}

export function key(value: string): string {
  if (!boundedText(value, 512).trim()) invalid();
  return value;
}

export function redactedText(value: string, bytes: number): string {
  boundedText(value, bytes);
  // Bound segmented identifiers before invoking the shared detector.
  for (const [identifier] of value.matchAll(/[A-Za-z0-9_-]+/g)) {
    if (identifier.length > 128 && (identifier.match(/[A-Za-z0-9][_-]/g)?.length ?? 0) > 64) invalid();
  }
  return redactSensitive(value).redacted;
}

// Identifiers are persisted verbatim or rejected, never substituted.
export function storedKey(value: string): string {
  if (redactedText(key(value), 512) !== value) invalid();
  return value;
}

export function date(value: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value))) invalid();
  return value;
}

const credentialFields = new Set([
  'authorization', 'proxyauthorization', 'password', 'pgpassword', 'dbpassword', 'secret', 'clientsecret',
  'apikey', 'xapikey', 'privatekey', 'token', 'accesstoken', 'refreshtoken', 'authtoken', 'capabilitytoken',
  'idtoken', 'csrftoken', 'githubtoken', 'cookie', 'setcookie', 'sessioncookie', 'credential', 'credentials',
]);

function credentialField(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase().split(/[^a-z0-9]+/);
  return credentialFields.has(words.join('')) || credentialFields.has(words.at(-1) ?? '') ||
    credentialFields.has(words.slice(-2).join(''));
}

export function redactedJson(input: unknown): string {
  return encodeBoundaryJson(input, 'mask');
}

function identityJson(input: unknown): string {
  return encodeBoundaryJson(input, 'reject');
}

function encodeBoundaryJson(input: unknown, policy: 'mask' | 'reject'): string {
  let nodes = 0;
  let remaining = 65536;
  const chunks: string[] = [];
  function append(encoded: string, original = encoded) {
    remaining -= Math.max(Buffer.byteLength(encoded), Buffer.byteLength(original));
    if (remaining < 0 || (policy === 'reject' && encoded !== original)) invalid();
    chunks.push(encoded);
  }
  function string(value: string, max: number, fieldName = false) {
    if (value.length > remaining || Buffer.byteLength(value) > remaining) invalid();
    const safe = redactedText(value, max);
    if (fieldName && safe !== value) invalid();
    append(JSON.stringify(safe), JSON.stringify(value));
  }
  function visit(value: unknown, depth: number): void {
    if (++nodes > 4096 || depth > 20) invalid();
    if (typeof value === 'string') return string(value, 65536);
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      return append(JSON.stringify(value));
    }
    if (Array.isArray(value)) {
      append('[');
      for (let i = 0; i < value.length; i++) {
        if (i) append(',');
        visit(value[i], depth + 1);
      }
      return append(']');
    }
    if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) invalid();
    append('{');
    let first = true;
    for (const name in value) {
      if (!Object.hasOwn(value, name)) continue;
      if (!first) append(',');
      first = false;
      string(name, 512, true);
      append(':');
      const sensitive = credentialField(name);
      if (policy === 'reject' && sensitive) invalid();
      visit(sensitive ? '[REDACTED]' : Reflect.get(value, name), depth + 1);
    }
    append('}');
  }
  visit(input, 0);
  return chunks.join('');
}

function repoIds(ids: readonly GithubRepoId[]): GithubRepoId[] {
  if (!Array.isArray(ids) || ids.length > 4096) invalid();
  return Array.from(ids, parseGithubRepoId);
}

function scope(input: AgentReadScope) {
  parseGithubUserId(input.actorUserId);
  limit(input.limit, 100);
  return repoIds(input.allowedRepoIds);
}

const sessionFields = `session_id AS "sessionId",title,github_repo_id AS "githubRepoId",
  repo_full_name AS "repoFullName",base_branch AS "baseBranch",created_by_user_id AS "createdByUserId",
  generation AS "currentGeneration",created_at AS "createdAt",updated_at AS "updatedAt"`;
type SessionRow = Pick<SessionRecord, 'sessionId' | 'title' | 'repoFullName' | 'baseBranch'> & {
  githubRepoId: string; createdByUserId: string; currentGeneration: string; createdAt: Date; updatedAt: Date;
};

function session(row: SessionRow): SessionRecord {
  return { ...row, title: boundedText(row.title, 8192), githubRepoId: parseGithubRepoId(Number(row.githubRepoId)),
    createdByUserId: parseGithubUserId(Number(row.createdByUserId)), currentGeneration: integer(row.currentGeneration),
    createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString() };
}

interface EventRow {
  session_id: string; seq: string; event_type: string; actor_user_id: string | null;
  redacted_text: string; source_repo_ids: string[]; created_at: Date; metadata: Record<string, unknown>;
}
const eventFields = `session_id,seq,event_type,actor_user_id,redacted_text,source_repo_ids,created_at,metadata->'data' AS metadata`;
function projectEvent(row: EventRow): AgentSessionEvent {
  return {
    sessionId: parseSessionId(row.session_id), seq: integer(row.seq), eventType: redactedText(row.event_type, 256),
    actorUserId: row.actor_user_id === null ? null : parseGithubUserId(Number(row.actor_user_id)),
    redactedText: redactedText(row.redacted_text, 65536),
    sourceRepoIds: row.source_repo_ids.map(id => parseGithubRepoId(Number(id))), createdAt: row.created_at.toISOString(),
  };
}
function humanEvent(row: EventRow): SessionEventRecord {
  return { ...projectEvent(row), metadata: row.metadata ?? {} };
}

export async function agentEvents(client: PoolClient, id: SessionId, after: number, count: number, repos: GithubRepoId[]) {
  const { rows } = await client.query<EventRow>(`WITH eligible AS (
    SELECT e.generation,array_agg(DISTINCT repo ORDER BY repo) AS sources
    FROM public.session_events e JOIN public.session_turns t USING(session_id,generation)
    JOIN public.sessions s USING(session_id)
    LEFT JOIN LATERAL unnest(e.source_repo_ids) repo ON true
    WHERE e.session_id=$1 AND NOT t.tainted AND t.finalized_at IS NOT NULL
      AND s.github_repo_id=ANY($3::bigint[]) AND EXISTS (SELECT FROM public.system_state WHERE singleton AND NOT recovery_mode)
    GROUP BY e.generation HAVING count(DISTINCT repo) BETWEEN 1 AND 256
      AND bool_and(repo IS NOT NULL AND repo=ANY($3::bigint[]) AND s.github_repo_id=ANY(e.source_repo_ids))
    ) SELECT e.session_id,e.seq,e.actor_user_id,e.created_at,
    CASE WHEN octet_length(e.event_type)<=128 THEN e.event_type ELSE '[oversized]' END AS event_type,
    CASE WHEN octet_length(e.redacted_text)<=8192 THEN e.redacted_text ELSE '[oversized]' END AS redacted_text,
    eligible.sources AS source_repo_ids
    FROM public.session_events e JOIN eligible USING(generation)
    WHERE e.session_id=$1 AND e.seq>$2
    ORDER BY e.seq LIMIT $4`, [parseSessionId(id), integer(after), repos, count]);
  const result: AgentSessionEvent[] = [];
  let bytes = 2;
  for (const row of rows) {
    const entry = projectEvent(row);
    bytes += Buffer.byteLength(JSON.stringify(entry)) + (result.length ? 1 : 0);
    if (bytes > 65536) break;
    result.push(entry);
  }
  return result;
}

export const budgetCeiling = `coalesce((SELECT min(max_causal_autonomy_budget) FROM public.pr_watches policy
  WHERE policy.session_id=s.session_id AND policy.active AND policy.mode='autonomous_repair'),0)`;

export async function lockSession(client: PoolClient, id: SessionId) {
  const { rows } = await client.query<{ generation: string; github_repo_id: string; autonomy_consumed: number }>(
    `SELECT generation,github_repo_id,autonomy_consumed FROM public.sessions WHERE session_id=$1 FOR UPDATE`,
    [parseSessionId(id)]);
  return rows[0] ?? stale();
}

async function checkTurn(client: PoolClient, lease: GenerationLease, epoch: number) {
  const { sessionId, generation, holderUserId, instanceEpoch } = parseGenerationLease(lease);
  if (instanceEpoch !== epoch) stale();
  const session = await lockSession(client, sessionId);
  if (integer(session.generation) !== generation) stale();
  const turn = await client.query(`SELECT FROM public.session_turns WHERE session_id=$1 AND generation=$2
    AND actor_user_id=$3 AND instance_epoch=$4 AND finalized_at IS NULL FOR UPDATE`,
  [sessionId, generation, holderUserId, epoch]);
  if (!turn.rowCount) stale();
  return session;
}

async function nextGeneration(client: PoolClient, id: SessionId, actor: GithubUserId, epoch: number,
  delivery?: string, cost = 0): Promise<GenerationLease> {
  const result = await client.query<{ generation: string; acquired: Date }>(`
    WITH bumped AS (UPDATE public.sessions SET generation=generation+1,updated_at=now(),
      autonomy_consumed=autonomy_consumed+$5 WHERE session_id=$1 RETURNING session_id,generation)
    INSERT INTO public.session_turns(session_id,generation,actor_user_id,instance_epoch,delivery_key)
      SELECT session_id,generation,$2,$3,$4 FROM bumped RETURNING generation,now() AS acquired`,
  [parseSessionId(id), parseGithubUserId(actor), epoch, delivery, cost]);
  const row = result.rows[0] ?? stale();
  return { sessionId: id, generation: integer(row.generation), holderUserId: actor,
    instanceEpoch: epoch, acquiredAt: row.acquired.toISOString() };
}

async function audit(client: PoolClient, entry: AuditLogEntryInput) {
  await client.query(`INSERT INTO public.audit_log(actor_user_id,action,session_id,target_type,target_id,details)
    VALUES ($1,$2,$3,$4,$5,$6)`, [entry.actorUserId === null ? null : parseGithubUserId(entry.actorUserId),
    storedKey(entry.action), entry.sessionId, entry.targetType && storedKey(entry.targetType),
    entry.targetId && storedKey(entry.targetId), redactedJson(entry.details ?? {})]);
}

const publishFrom: Record<PublishOperationStatus, PublishOperationStatus[]> = {
  review_queued: [], review_passed: ['review_queued'], review_blocked: ['review_queued'],
  approved: ['review_passed','review_blocked'], dispatched: ['approved'],
  confirmed: ['dispatched','uncertain'], uncertain: ['dispatched'],
  failed: ['review_queued','review_passed','review_blocked','approved','dispatched','uncertain'],
};
const publishFields = `op_id AS "opId",session_id AS "sessionId",generation::float8 AS generation,
  actor_user_id::float8 AS "actorUserId",status,manifest_id AS "manifestId",target_branch AS "targetBranch",
  base_sha AS "baseSha",expected_feature_sha AS "expectedFeatureSha",override_reason AS "overrideReason",
  created_at AS "createdAt",updated_at AS "updatedAt"`;
type Stored<T> = Omit<T, 'createdAt' | 'updatedAt'> & {createdAt: Date; updatedAt: Date};
function published(row: Stored<PublishOperationRecord>): PublishOperationRecord {
  const { manifestId, expectedFeatureSha, overrideReason, ...op } = row;
  return { ...op, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    ...(manifestId ? { manifestId } : {}), ...(expectedFeatureSha ? { expectedFeatureSha } : {}),
    ...(overrideReason ? { overrideReason } : {}) };
}

export function sessionStore(lease: Lease): SessionStorePort {
  const { transaction, reconcile, instanceEpoch } = lease;
  return {
    getRecoveryModeState: lease.getRecoveryModeState, exitRecoveryMode: lease.exitRecoveryMode,
    createSession: input => transaction(async client => {
      const result = await client.query<SessionRow>(`INSERT INTO public.sessions(session_id,title,github_repo_id,
        repo_full_name,base_branch,created_by_user_id,github_login,display_name)
        VALUES (coalesce($1,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8) RETURNING ${sessionFields}`,
      [input.sessionId && parseSessionId(input.sessionId), redactedText(input.title, 4096), parseGithubRepoId(input.githubRepoId),
        storedKey(input.repoFullName), storedKey(input.baseBranch), parseGithubUserId(input.createdByUserId),
        input.githubLogin && storedKey(input.githubLogin), input.displayName && redactedText(input.displayName, 512)]);
      return session(result.rows[0] ?? invalid());
    }),
    listSessions: (options = {}) => reconcile(async client => {
      const result = await client.query<SessionRow>(`SELECT ${sessionFields} FROM public.sessions
        WHERE ($1::bigint IS NULL OR github_repo_id=$1) ORDER BY updated_at DESC,session_id LIMIT $2 OFFSET $3`,
      [options.githubRepoId === undefined ? null : parseGithubRepoId(options.githubRepoId),
        limit(options.limit ?? 100), integer(options.offset ?? 0)]);
      return result.rows.map(session);
    }),
    listInstanceRepoIds: () => transaction(async client => {
      const result = await client.query<{ id: string }>(`SELECT DISTINCT id FROM (
        SELECT github_repo_id AS id FROM public.sessions
        UNION ALL SELECT unnest(source_repo_ids) FROM public.session_events
        UNION ALL SELECT unnest(source_repo_ids) FROM public.searchable_messages
        UNION ALL SELECT github_repo_id FROM public.searchable_messages
        UNION ALL SELECT github_repo_id FROM public.memories
        UNION ALL SELECT (manifest->>'githubRepoId')::bigint FROM public.review_runs
        UNION ALL SELECT github_repo_id FROM public.pr_watches
        ) inventory WHERE id IS NOT NULL ORDER BY id LIMIT 4097`);
      if (result.rows.length > 4096) invalid();
      return result.rows.map(row => parseGithubRepoId(Number(row.id)));
    }),
    listAgentSessions: input => transaction(async client => {
      const repos = scope(input);
      const { cursor, actor, status, repo, since, until } = input;
      for (const filter of [actor, status, repo]) if (filter !== undefined) key(filter);
      if (since !== undefined) date(since);
      if (until !== undefined) date(until);
      if (since && until && Date.parse(since) > Date.parse(until)) invalid();
      type Summary = { session_id: string; github_repo_id: string; title: string; status: string; updated_at: Date };
      const result = await client.query<Summary>(`SELECT s.session_id,s.github_repo_id,s.updated_at,
        CASE WHEN octet_length(title)<=2048 THEN title ELSE '[oversized]' END AS title,
        CASE WHEN octet_length(status)<=128 THEN status ELSE '[oversized]' END AS status
        FROM public.sessions s WHERE s.github_repo_id=ANY($1::bigint[])
          AND ($2::uuid IS NULL OR s.session_id>$2)
          AND ($3::text IS NULL OR lower(github_login)=lower($3) OR lower(display_name)=lower($3))
          AND ($4::text IS NULL OR lower(repo_full_name)=lower($4) OR lower(split_part(repo_full_name,'/',2))=lower($4))
          AND ($5::text IS NULL OR status=$5)
          AND ($6::timestamptz IS NULL OR updated_at>=$6) AND ($7::timestamptz IS NULL OR updated_at<=$7)
          AND NOT EXISTS (SELECT FROM public.session_events e WHERE e.session_id=s.session_id
            AND (cardinality(e.source_repo_ids)=0 OR NOT e.source_repo_ids <@ $1::bigint[]))
        ORDER BY s.session_id LIMIT $8`,
      [repos, cursor === undefined ? null : parseSessionId(cursor), actor, repo, status, since, until, input.limit + 1]);
      const sessions: AgentSessionSummary[] = [];
      let bytes = 100;
      for (const row of result.rows) {
        const entry = { sessionId: parseSessionId(row.session_id), githubRepoId: parseGithubRepoId(Number(row.github_repo_id)),
          redactedTitle: redactedText(row.title, 2048), status: redactedText(row.status, 128), updatedAt: row.updated_at.toISOString() };
        bytes += Buffer.byteLength(JSON.stringify(entry)) + 1;
        if (bytes > 65536 || sessions.length === input.limit) return { sessions, nextCursor: sessions.at(-1)?.sessionId };
        sessions.push(entry);
      }
      return { sessions };
    }),
    getAgentSessionEvents: input => transaction(client =>
      agentEvents(client, input.sessionId, input.afterSeq, input.limit, scope(input))),
    readSessionEvents: (id, after, count, access) => reconcile(async (client, recovering) => {
      if (access.mode === 'repo_filtered') {
        if (recovering) throw new RecoveryModeBlockedError('Agent replay paused.');
        const entries = await agentEvents(client, id, after, limit(count, 100), repoIds(access.allowedRepoIds));
        return entries.map(entry => ({ ...entry, metadata: {} }));
      }
      if (access.mode !== 'all_human_shared') invalid();
      const result = await client.query<EventRow>(`SELECT ${eventFields} FROM public.session_events
        WHERE session_id=$1 AND seq>$2 ORDER BY seq LIMIT $3`, [parseSessionId(id), integer(after), limit(count)]);
      return result.rows.map(humanEvent);
    }),
    appendSessionEvent: input => transaction(async client => {
      const id = parseSessionId(input.sessionId);
      const turn = input.lease && parseGenerationLease(input.lease);
      const actor = input.actorUserId === null ? null : parseGithubUserId(input.actorUserId);
      const type = storedKey(input.eventType);
      if (type.length > 128 || (turn && (id !== turn.sessionId || (actor !== null && actor !== turn.holderUserId)))) stale();
      const repos = Array.from(input.sourceRepoIds, parseGithubRepoId);
      if (repos.length > 256) invalid();
      const meta = input.metadata ?? {};
      const tool = meta.tool;
      const candidate = typeof tool === 'string' && ['save_memory','update_memory','archive_memory'].includes(tool);
      const tainted = candidate || input.candidateDerived === true || meta.candidateDerived === true;
      const data = candidate ? { tool, memory_id: typeof meta.memory_id === 'string' ? storedKey(meta.memory_id) : null,
        status: 'candidate' } : meta;
      const body = candidate ? JSON.stringify(data) : redactedText(input.text, 32768);
      const metadata = redactedJson({ data, index: input.indexForSearch === true && !tainted });
      if (turn) {
        const current = await checkTurn(client, turn, instanceEpoch);
        if (!repos.includes(parseGithubRepoId(Number(current.github_repo_id)))) invalid();
        if (tainted) await client.query(`UPDATE public.session_turns SET tainted=true
          WHERE session_id=$1 AND generation=$2`, [id, turn.generation]);
      } else if (tainted || type !== 'user' || actor === null) stale();
      const result = await client.query<EventRow>(`WITH numbered AS (
        UPDATE public.sessions SET next_seq=next_seq+1,updated_at=now() WHERE session_id=$1 RETURNING next_seq-1 n)
        INSERT INTO public.session_events(session_id,seq,generation,event_type,actor_user_id,
          redacted_text,source_repo_ids,metadata)
          SELECT $1,n,$2,$3,$4,$5,ARRAY(
            SELECT DISTINCT repo FROM unnest($6::bigint[] || coalesce((
              SELECT source_repo_ids FROM public.session_events WHERE session_id=$1 AND generation=$2 AND $2>0
              ORDER BY seq DESC LIMIT 1), '{}'::bigint[])) repo ORDER BY repo
          ),$7 FROM numbered RETURNING ${eventFields}`,
      [id, turn?.generation ?? 0, type, actor, body, repos, metadata]);
      const entry = humanEvent(result.rows[0] ?? stale());
      if (entry.sourceRepoIds.length > 256) invalid();
      return entry;
    }),
    acquireGenerationLease: (id, actor) => transaction(client => nextGeneration(client, id, actor, instanceEpoch)),
    checkGenerationLease: (id, generation) => transaction(async client => {
      const result = await client.query(`SELECT FROM public.session_turns JOIN public.sessions USING(session_id,generation)
        WHERE session_id=$1 AND generation=$2 AND instance_epoch=$3 AND finalized_at IS NULL`,
      [parseSessionId(id), integer(generation), instanceEpoch]);
      return result.rowCount === 1;
    }),
    bumpGenerationLease: (id, actor, reason) => transaction(async client => {
      const next = await nextGeneration(client, id, actor, instanceEpoch);
      await audit(client, { actorUserId: actor, action: 'generation.bump', sessionId: id, details: { reason: reason ?? '' } });
      return next;
    }),
    taintTurn: lease => transaction(async client => {
      const turn = parseGenerationLease(lease);
      await checkTurn(client, turn, instanceEpoch);
      await client.query('UPDATE public.session_turns SET tainted=true WHERE session_id=$1 AND generation=$2',
        [turn.sessionId, turn.generation]);
    }),
    finalizeCleanTurn: async input => {
      const turn = parseGenerationLease(input);
      return lease.dispatch(async client => {
        await checkTurn(client, turn, instanceEpoch);
        const args = [turn.sessionId, turn.generation];
        const clean = await client.query(`UPDATE public.session_turns SET finalized_at=clock_timestamp()
          WHERE session_id=$1 AND generation=$2 AND NOT tainted AND NOT EXISTS
            (SELECT FROM public.memory_revisions WHERE session_id=$1 AND generation=$2 AND source='agent_sdk')`, args);
        if (!clean.rowCount) stale();
        await client.query(`WITH sources AS (
          SELECT array_agg(DISTINCT repo ORDER BY repo) repos FROM public.session_events e,
            unnest(e.source_repo_ids) repo WHERE session_id=$1 AND generation=$2)
          INSERT INTO public.searchable_messages(session_id,seq,generation,github_repo_id,source_repo_ids,
            actor_user_id,content,content_hash,embedding_actor_user_id,embedding_state,created_at)
          SELECT e.session_id,e.seq,e.generation,s.github_repo_id,sources.repos,e.actor_user_id,e.redacted_text,
            encode(sha256(convert_to(e.redacted_text,'UTF8')),'hex'),e.actor_user_id,
            CASE WHEN e.actor_user_id IS NULL THEN 'skipped_unattributed' ELSE 'pending' END,e.created_at
          FROM public.session_events e JOIN public.sessions s USING(session_id) CROSS JOIN sources
          WHERE e.session_id=$1 AND e.generation=$2 AND e.metadata->'index'='true'::jsonb
            AND cardinality(sources.repos) BETWEEN 1 AND 256`, args);
      });
    },
    saveReviewInputManifest: input => transaction(async client => {
      const m = parseReviewInputManifest(input);
      const result = await client.query(`INSERT INTO public.review_runs(manifest_id,session_id,generation,manifest)
        SELECT $1,session_id,generation,$2 FROM public.sessions WHERE session_id=$3 AND generation=$4
          AND github_repo_id=$5 FOR SHARE`, [m.manifestId, identityJson(m), m.sessionId, m.generation, m.githubRepoId]);
      if (!result.rowCount) stale();
    }),
    saveReviewerAttestation: input => transaction(async client => {
      const a = parseReviewerAttestation(input);
      const result = await client.query(`UPDATE public.review_runs r SET attestations=attestations || jsonb_build_array($2::jsonb)
        WHERE manifest_id=$1 AND NOT EXISTS (SELECT FROM jsonb_array_elements(attestations) e WHERE e->>'role'=$3)
          AND manifest->'reviewerPromptVersions'->>($4::text)=$5
          AND manifest->'requestedModels'->>($4::text)=$6`,
      [a.manifestId, redactedJson(a), a.role, a.role === 'code-reviewer' ? 'codeReviewer' : 'securityReviewer',
        a.promptVersion, a.modelId]);
      if (!result.rowCount) invalid();
    }),
    journalPublishOperation: (input, approverUserId) => {
      const op = { ...input };
      return reconcile(async (client, recovering) => {
        if (!Object.hasOwn(publishFrom, op.status) || (op.status === 'review_queued' && op.manifestId)) invalid();
        if (op.status !== 'approved' && approverUserId !== undefined) invalid();
        const decisionActor = op.status === 'approved' ? parseGithubUserId(approverUserId) : op.actorUserId;
        const current = await lockSession(client, op.sessionId);
        const settlement = recovering || integer(current.generation) !== op.generation ||
          !(await client.query(`SELECT FROM public.session_turns WHERE session_id=$1 AND generation=$2
            AND actor_user_id=$3 AND instance_epoch=$4`, [op.sessionId, op.generation, op.actorUserId, instanceEpoch])).rowCount;
        if (settlement && !['confirmed','uncertain','failed'].includes(op.status)) stale();
        const args = [storedKey(op.opId), op.sessionId, integer(op.generation), parseGithubUserId(op.actorUserId),
          op.status, op.manifestId, storedKey(op.targetBranch), storedKey(op.baseSha), op.expectedFeatureSha && storedKey(op.expectedFeatureSha),
          op.overrideReason && redactedText(op.overrideReason, 2048)];
        if (op.overrideReason !== undefined && (op.status !== 'approved' || !op.overrideReason.trim())) invalid();
        const from = publishFrom[op.status].filter(s => !settlement || op.status === 'failed' ||
          s === 'dispatched' || s === 'uncertain');
        const result = op.status === 'review_queued'
          ? await client.query<Stored<PublishOperationRecord>>(`INSERT INTO public.publish_operations
              (op_id,session_id,generation,actor_user_id,status,manifest_id,target_branch,base_sha,expected_feature_sha,override_reason)
              SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 FROM public.session_turns WHERE session_id=$2 AND generation=$3
                AND actor_user_id=$4 AND instance_epoch=$11 AND finalized_at IS NULL RETURNING ${publishFields}`,
          [...args, instanceEpoch])
          : await client.query<Stored<PublishOperationRecord>>(`UPDATE public.publish_operations p SET status=$5,
              manifest_id=coalesce(manifest_id,$6),expected_feature_sha=coalesce(expected_feature_sha,$9),
              override_reason=coalesce(override_reason,$10),updated_at=now()
            WHERE op_id=$1 AND session_id=$2 AND generation=$3 AND actor_user_id=$4 AND target_branch=$7 AND base_sha=$8
              AND status=ANY($11::text[]) AND (manifest_id IS NULL OR $6::uuid IS NULL OR manifest_id=$6)
              AND (expected_feature_sha IS NULL OR $9::text IS NULL OR expected_feature_sha=$9)
              AND (status<>'review_blocked' OR $5='failed' OR nullif(btrim($10::text),'') IS NOT NULL)
              AND (($5 IN ('failed','confirmed','uncertain') AND ($6 IS NULL OR $6=p.manifest_id))
                OR EXISTS(SELECT FROM public.review_runs r WHERE r.manifest_id=coalesce(p.manifest_id,$6)
                  AND r.session_id=$2 AND r.generation=$3 AND r.manifest->>'actorUserId'=$4::bigint::text
                  AND r.manifest->>'baseSha'=$8 AND r.manifest->>'targetRef'=
                    CASE WHEN $7 LIKE 'refs/heads/%' THEN $7 ELSE 'refs/heads/'||$7 END
                  AND (r.manifest->>'expiresAt')::timestamptz>clock_timestamp()
                  AND ($5='review_blocked' OR p.status='review_blocked' OR p.override_reason IS NOT NULL OR
                    (SELECT count(DISTINCT a->>'role')=2 FROM jsonb_array_elements(r.attestations) a
                      WHERE a->>'role' IN ('code-reviewer','security-reviewer')
                        AND a->>'modelId'=r.manifest->'requestedModels'->>
                          (CASE a->>'role' WHEN 'code-reviewer' THEN 'codeReviewer' ELSE 'securityReviewer' END)
                        AND a->>'promptVersion'=r.manifest->'reviewerPromptVersions'->>
                          (CASE a->>'role' WHEN 'code-reviewer' THEN 'codeReviewer' ELSE 'securityReviewer' END)
                        AND a->>'verdict' IN ('APPROVE','APPROVE_WITH_NOTES')
                        AND NOT EXISTS(SELECT FROM jsonb_array_elements(a->'findings') f
                          WHERE f->>'severity' IN ('high','critical'))))))
            RETURNING ${publishFields}`, [...args, from]);
        const row = result.rows[0] ?? stale();
        if (settlement || op.status === 'approved') await audit(client, {
          sessionId: op.sessionId, actorUserId: decisionActor, action: `publish.${op.status}`, targetId: op.opId,
          details: { turnActorUserId: op.actorUserId, manifestId: row.manifestId ?? null, overrideReason: row.overrideReason ?? null },
        });
        return published(row);
      }, op.status === 'dispatched');
    },
    readPublishOperation: id => reconcile(async client => {
      const result = await client.query<Stored<PublishOperationRecord>>(`SELECT ${publishFields}
        FROM public.publish_operations WHERE op_id=$1`, [key(id)]);
      return result.rows[0] ? published(result.rows[0]) : null;
    }),
    appendAuditLog: entry => transaction(client => audit(client, entry)),
    admitAutonomousTurnWithBudget: input => lease.dispatch(async client => {
      const { sessionId: id, deliveryKey, actorUserId: actor, budgetCost = 1, maxCausalBudget, attempt } = input;
      const current = await lockSession(client, id);
      const delivery = await client.query<{ budget: number; duplicate: boolean; eligible: boolean }>(`SELECT
        ${budgetCeiling} AS budget, EXISTS(SELECT FROM public.session_turns WHERE delivery_key=$1) AS duplicate,
        d.status='pending' AND d.attempts=$4 AND d.next_retry_at>clock_timestamp()
        AND NOT EXISTS(SELECT FROM public.session_turns t WHERE t.session_id=s.session_id
          AND t.generation=s.generation AND t.instance_epoch=$5 AND t.finalized_at IS NULL)
        AND EXISTS(SELECT FROM public.pr_watches w WHERE w.session_id=d.session_id AND w.actor_user_id=d.actor_user_id
          AND w.active AND w.mode='autonomous_repair' AND ((d.kind='autonomous_repair' AND w.watch_id=d.watch_id)
            OR (d.kind='wake_timer' AND (d.watch_id IS NULL OR w.watch_id=d.watch_id)))) AS eligible
        FROM public.pending_session_deliveries d JOIN public.sessions s USING(session_id)
        WHERE d.delivery_key=$1 AND d.session_id=$2 AND d.actor_user_id=$3 FOR UPDATE OF d`,
      [key(deliveryKey), id, parseGithubUserId(actor), limit(attempt, 2147483647), instanceEpoch]);
      const row = delivery.rows[0] ?? invalid();
      const remaining = Math.max(0, Math.min(integer(maxCausalBudget), row.budget) - current.autonomy_consumed);
      if (row.duplicate || !row.eligible || limit(budgetCost, 2147483647) > remaining) {
        return { admitted: false, duplicate: row.duplicate, remainingBudget: remaining };
      }
      const lease = await nextGeneration(client, id, actor, instanceEpoch, deliveryKey, budgetCost);
      return { admitted: true, duplicate: false, lease, remainingBudget: remaining - budgetCost };
    }),
  } satisfies SessionStorePort;
}

const brokerFields = `op_id AS "opId",session_id AS "sessionId",generation::float8 AS generation,
  actor_user_id::float8 AS "actorUserId",op_type AS "opType",state,idempotency_key AS "idempotencyKey",
  payload,result,error_code AS "errorCode",created_at AS "createdAt",updated_at AS "updatedAt"`;
function brokerRecord(row: Stored<BrokerOperationRecord>): BrokerOperationRecord {
  const { result, errorCode, ...op } = row;
  return { ...op, createdAt: row.createdAt.toISOString(), updatedAt: row.updatedAt.toISOString(),
    ...(result ? { result } : {}), ...(errorCode ? { errorCode } : {}) };
}

const allowedFrom: Record<BrokerOperationState, BrokerOperationState[]> = {
  prepared: [], dispatched: [], confirmed: ['dispatched','uncertain'], failed: ['prepared','dispatched','uncertain'],
  revoked: ['prepared'], uncertain: ['dispatched'],
};

export function brokerStore(lease: Lease): BrokerStorePort {
  const { transaction, reconcile, instanceEpoch } = lease;
  async function fence(client: PoolClient, id: SessionId, generation: number) {
    const session = await lockSession(client, id);
    if (integer(session.generation) !== generation) stale();
    const turn = await client.query<{ actor_user_id: string }>(`SELECT actor_user_id FROM public.session_turns
      WHERE session_id=$1 AND generation=$2 AND instance_epoch=$3 AND finalized_at IS NULL`,
    [id, generation, instanceEpoch]);
    return parseGithubUserId(Number((turn.rows[0] ?? stale()).actor_user_id));
  }
  return {
    appendAuditLog: entry => transaction(client => audit(client, entry)),
    recordBrokerOperation: input => transaction(async client => {
      const { opId, sessionId, generation, actorUserId, opType, idempotencyKey, payload } = input;
      if (await fence(client, sessionId, generation) !== actorUserId) stale();
      const result = await client.query<Stored<BrokerOperationRecord>>(`INSERT INTO public.broker_operations
        (op_id,session_id,generation,actor_user_id,op_type,state,idempotency_key,payload)
        VALUES ($1,$2,$3,$4,$5,'prepared',$6,$7) RETURNING ${brokerFields}`,
      [storedKey(opId), sessionId, generation, actorUserId, storedKey(opType), storedKey(idempotencyKey), identityJson(payload)]);
      return brokerRecord(result.rows[0] ?? invalid());
    }),
    transitionBrokerOperation: (id, from, to, details) => reconcile(async client => {
      if (!Object.hasOwn(allowedFrom, to)) invalid();
      const states = allowedFrom[to].filter(state => from.includes(state));
      if (!states.length) invalid();
      const result = await client.query<Stored<BrokerOperationRecord>>(`UPDATE public.broker_operations SET
        state=$3,result=$4,error_code=$5,updated_at=now() WHERE op_id=$1 AND state=ANY($2::text[])
        RETURNING ${brokerFields}`, [key(id), states, to, details?.result && redactedJson(details.result),
        details?.errorCode && storedKey(details.errorCode)]);
      const op = brokerRecord(result.rows[0] ?? stale());
      await audit(client, { sessionId: op.sessionId, actorUserId: op.actorUserId, action: `broker.${to}`, targetId: id });
      return op;
    }),
    listPendingBrokerOperations: id => reconcile(async client => {
      const result = await client.query<Stored<BrokerOperationRecord>>(`SELECT ${brokerFields}
        FROM public.broker_operations WHERE ($1::uuid IS NULL OR session_id=$1)
          AND state IN ('prepared','dispatched','uncertain') ORDER BY created_at,op_id`,
      [id === undefined ? null : parseSessionId(id)]);
      return result.rows.map(brokerRecord);
    }),
    assertGenerationAndRecordDispatch: (op, id, generation) => lease.dispatch(async client => {
      const actor = await fence(client, id, generation);
      const result = await client.query<Stored<BrokerOperationRecord>>(`UPDATE public.broker_operations
        SET state='dispatched',updated_at=now() WHERE op_id=$1 AND session_id=$2 AND generation=$3
          AND actor_user_id=$4 AND state='prepared' RETURNING ${brokerFields}`, [key(op), id, generation, actor]);
      return brokerRecord(result.rows[0] ?? stale());
    }),
    serializeStopAgainstDispatch: (id, actor) => transaction(async client => {
      const bumped = await client.query<{ generation: string }>(`UPDATE public.sessions SET generation=generation+1,
        updated_at=now() WHERE session_id=$1 RETURNING generation`, [parseSessionId(id)]);
      const newGeneration = integer((bumped.rows[0] ?? stale()).generation);
      await client.query(`WITH stopped AS (UPDATE public.publish_operations SET
        status=CASE WHEN status='dispatched' THEN 'uncertain' ELSE 'failed' END,updated_at=now()
        WHERE session_id=$1 AND status IN ('review_queued','review_passed','review_blocked','approved','dispatched')
        RETURNING session_id,op_id,status,generation)
        INSERT INTO public.audit_log(session_id,generation,actor_user_id,action,target_id)
          SELECT session_id,generation,$2,'publish.'||status,op_id FROM stopped`, [id, actor]);
      const result = await client.query<{ op_id: string; state: BrokerOperationState }>(`UPDATE public.broker_operations
        SET state=CASE WHEN state='prepared' THEN 'revoked' ELSE 'uncertain' END,updated_at=now()
        WHERE session_id=$1 AND state IN ('prepared','dispatched') RETURNING op_id,state`, [id]);
      await audit(client, { sessionId: id, actorUserId: actor, action: 'session.stop', details: { newGeneration } });
      return { newGeneration, revokedOpIds: result.rows.filter(r => r.state === 'revoked').map(r => r.op_id),
        uncertainOpIds: result.rows.filter(r => r.state === 'uncertain').map(r => r.op_id) };
    }),
  } satisfies BrokerStorePort;
}
