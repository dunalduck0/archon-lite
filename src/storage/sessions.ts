import { createHash } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  RecoveryModeBlockedError, ValidationError, parseGenerationLease, parseGithubRepoId, parseGithubUserId, parseReviewInputManifest,
  parseReviewerAttestation, parseSessionId, redactSensitive, type AgentReadScope, type AgentSessionEvent,
  ApprovalRequiredError, PublishConflictError, type AgentSessionSummary, type AuditLogEntryInput,
  type BrokerStorePort, type GenerationLease, type GithubRepoId, type GithubUserId, type ReviewInputManifest,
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
  if (redactedText(value, 512) !== value || !value.trim()) invalid();
  return value;
}

function maskFields(values: readonly string[], continuations?: ReadonlySet<number>): string[] {
  try {
    return redactSensitive.fields(values, continuations);
  } catch (error) {
    if (error instanceof RangeError) invalid();
    throw error;
  }
}

export function redactedText(value: string, bytes: number): string {
  return maskFields([boundedText(value, bytes)])[0] ?? invalid();
}

// Identifiers are persisted verbatim or rejected, never substituted.
export const storedKey = key;

export function date(value: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
      || !Number.isFinite(Date.parse(value))) invalid();
  return value;
}

export function redactedJson(input: unknown): string {
  return encodeBoundaryJson(input, 'mask').json;
}

function identityJson(input: unknown): string {
  return encodeBoundaryJson(input, 'reject').json;
}

function encodeBoundaryJson(input: unknown, policy: 'mask' | 'reject', text = '') {
  let nodes = 0;
  let remaining = 65536;
  const chunks: string[] = [];
  const values = [text];
  const continuations = new Set<number>();
  const positions: { position: number; sensitive: boolean }[] = [];
  function append(encoded: string) {
    remaining -= Buffer.byteLength(encoded);
    if (remaining < 0) invalid();
    chunks.push(encoded);
  }
  function visit(value: unknown, depth: number, sensitive = false): void {
    if (++nodes > 4096 || depth > 20) invalid();
    if (typeof value === 'string') {
      positions.push({ position: chunks.length, sensitive });
      values.push(boundedText(value, remaining));
      return append(JSON.stringify(value));
    }
    if (sensitive) return append('"[REDACTED]"');
    if (value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) {
      return append(JSON.stringify(value));
    }
    if (Array.isArray(value)) {
      append('[');
      let previousString = false;
      for (let i = 0; i < value.length; i++) {
        if (i) append(',');
        const item: unknown = value[i];
        if (previousString && typeof item === 'string') continuations.add(values.length);
        previousString = typeof item === 'string';
        visit(item, depth + 1);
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
      if (redactedText(name, 512) !== name) invalid();
      append(JSON.stringify(name));
      append(':');
      const credential = redactSensitive.credentialField(name);
      if (policy === 'reject' && credential) invalid();
      visit(Reflect.get(value, name), depth + 1, credential);
    }
    append('}');
  }
  visit(input, 0);
  // Keep field order and shape, but scan before emitting any part of a split
  // credential. Charge expansions without refunding the input byte budget.
  const [body, ...safe] = maskFields(values, continuations);
  positions.forEach(({ position, sensitive }, i) => {
    const encoded = JSON.stringify(sensitive ? '[REDACTED]' : safe[i] ?? invalid());
    const original = chunks[position] ?? invalid();
    if (policy === 'reject' && encoded !== original) invalid();
    remaining -= Math.max(0, Buffer.byteLength(encoded) - Buffer.byteLength(original));
    if (remaining < 0) invalid();
    chunks[position] = encoded;
  });
  return { json: chunks.join(''), body: body ?? invalid() };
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

async function checkTurn(client: PoolClient, lease: GenerationLease, epoch: number, publication = false) {
  const { sessionId, generation, holderUserId, instanceEpoch } = parseGenerationLease(lease);
  if (instanceEpoch !== epoch) stale();
  const session = await lockSession(client, sessionId);
  if (integer(session.generation) !== generation) stale();
  const turn = await client.query(`SELECT FROM public.session_turns WHERE session_id=$1 AND generation=$2
    AND actor_user_id=$3 AND instance_epoch=$4 AND ($5::boolean OR finalized_at IS NULL) FOR UPDATE`,
  [sessionId, generation, holderUserId, epoch, publication]);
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

function featureSha(value: string | null) {
  if (value === null) return null;
  if (typeof value !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(value)) invalid();
  return value.toLowerCase();
}

async function reviewed(client: PoolClient, turn: GenerationLease, epoch: number, manifest: ReviewInputManifest) {
  const session = await checkTurn(client, turn, epoch, true);
  if (manifest.sessionId !== turn.sessionId || manifest.generation !== turn.generation ||
      manifest.actorUserId !== turn.holderUserId || manifest.githubRepoId !== integer(session.github_repo_id) ||
      !manifest.sourceRef.startsWith('refs/heads/') || !manifest.targetRef.startsWith('refs/heads/') ||
      manifest.sourceRef === manifest.targetRef) invalid();
  const frozen = identityJson(manifest);
  const result = await client.query<{ attestations: unknown[] }>(`SELECT attestations FROM public.review_runs
    WHERE manifest_id=$1 AND session_id=$2 AND generation=$3 AND manifest=$4::jsonb
      AND (manifest->>'expiresAt')::timestamptz>clock_timestamp() FOR SHARE`,
  [manifest.manifestId, turn.sessionId, turn.generation, frozen]);
  const reviews = result.rows[0]?.attestations;
  if (!Array.isArray(reviews) || reviews.length !== 2) throw new ApprovalRequiredError('Two reviews required.');
  const roles = new Set<string>();
  let blocked = false;
  for (const entry of reviews) {
    const a = parseReviewerAttestation(entry);
    const role = a.role === 'code-reviewer' ? 'codeReviewer' : 'securityReviewer';
    if (roles.has(role) || a.manifestId !== manifest.manifestId || a.modelId !== manifest.requestedModels[role] ||
        a.promptVersion !== manifest.reviewerPromptVersions[role]) invalid();
    roles.add(role);
    if (a.verdict === 'BLOCK' || a.verdict === 'REQUEST_CHANGES' ||
        a.findings.some(f => f.severity === 'critical' || f.severity === 'high')) blocked = true;
  }
  return { blocked, digest: createHash('sha256').update(frozen).digest('hex') };
}

// These are ordinary immutable Session facts, not a queue or a remote outcome.
// Only this path can set the storage-owned evidence marker outside caller data.
async function appendEvidence(client: PoolClient, turn: GenerationLease, actor: GithubUserId,
  eventType: 'tool_call' | 'publish_approval', data: Record<string, unknown>) {
  const metadata = identityJson({ evidence: eventType === 'tool_call' ? 'broker' : 'human', data });
  const result = await client.query<EventRow>(`WITH numbered AS (
    UPDATE public.sessions SET next_seq=next_seq+1,updated_at=now()
    WHERE session_id=$1 AND generation=$2 RETURNING next_seq-1 n,github_repo_id)
    INSERT INTO public.session_events(session_id,seq,generation,event_type,actor_user_id,
      redacted_text,source_repo_ids,metadata)
    SELECT $1,n,$2,$3,$4,$5,coalesce((
      SELECT source_repo_ids FROM public.session_events WHERE session_id=$1 AND generation=$2
      ORDER BY seq DESC LIMIT 1),ARRAY[github_repo_id]),$6 FROM numbered
    ON CONFLICT DO NOTHING RETURNING ${eventFields}`,
  [turn.sessionId, turn.generation, eventType, actor,
    eventType === 'tool_call' ? `Tool call authorized; check GitHub for the outcome: ${JSON.stringify(data)}`
      : 'Publication approved.', metadata]);
  if (!result.rows[0]) throw new PublishConflictError('Duplicate approval or tool call. Reconcile with GitHub.');
  return humanEvent(result.rows[0]);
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
      // Discovery has no turn content. Keep the provenance and recovery fences,
      // but require clean finalization only for projections that include output.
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
      if (type === 'publish_approval' || type === 'tool_call') invalid();
      if (type.length > 128 || (turn && (id !== turn.sessionId || (actor !== null && actor !== turn.holderUserId)))) stale();
      const repos = Array.from(input.sourceRepoIds, parseGithubRepoId);
      if (repos.length > 256) invalid();
      const meta = input.metadata ?? {};
      const tool = meta.tool;
      const candidate = typeof tool === 'string' && ['save_memory','update_memory','archive_memory'].includes(tool);
      const tainted = candidate || input.candidateDerived === true || meta.candidateDerived === true;
      const data = candidate ? { tool, memory_id: typeof meta.memory_id === 'string' ? storedKey(meta.memory_id) : null,
        status: 'candidate' } : meta;
      const text = candidate ? JSON.stringify(data) : boundedText(input.text, 32768);
      const { body, json: metadata } = encodeBoundaryJson(
        { data, index: input.indexForSearch === true && !tainted }, candidate ? 'reject' : 'mask', text);
      if ((type === 'user' && (candidate || body !== input.text)) || (candidate && body !== text)) invalid();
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
    async approvePublication(input, approval) {
      const turn = parseGenerationLease(input);
      const manifest = parseReviewInputManifest(approval.manifest);
      const actor = parseGithubUserId(approval.approverUserId);
      const expectedFeatureSha = featureSha(approval.expectedFeatureSha);
      const reason = approval.overrideReason === undefined ? null : redactedText(approval.overrideReason, 2048).trim();
      if (reason === '') invalid();
      return lease.dispatch(async client => {
        const { digest, blocked } = await reviewed(client, turn, instanceEpoch, manifest);
        if (blocked && !reason) throw new ApprovalRequiredError('Human override reason required.');
        const decision = { manifestId: manifest.manifestId, digest, expectedFeatureSha, instanceEpoch, override: !!reason,
          sourceRef: manifest.sourceRef, targetRef: manifest.targetRef, baseSha: manifest.baseSha, headSha: manifest.headSha };
        await appendEvidence(client, turn, actor, 'publish_approval', decision);
        await audit(client, {
          sessionId: turn.sessionId, actorUserId: actor, action: 'publish.approved', targetId: manifest.manifestId,
          details: { ...decision, turnActorUserId: turn.holderUserId, overrideReason: reason },
        });
      });
    },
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

export function brokerStore(lease: Lease): BrokerStorePort {
  const { transaction, instanceEpoch } = lease;
  return {
    appendAuditLog: entry => transaction(client => audit(client, entry)),
    async assertGenerationAndRecordDispatch(input, call) {
      const turn = parseGenerationLease(input);
      const toolCallId = storedKey(call.toolCallId);
      const tool = call.tool;
      if (tool === 'comment') {
        if (Object.keys(call).some(k => !['tool','toolCallId','issueNumber'].includes(k))) invalid();
        const issueNumber = limit(call.issueNumber, 2147483647);
        return lease.dispatch(async client => {
          await checkTurn(client, turn, instanceEpoch);
          return appendEvidence(client, turn, turn.holderUserId, 'tool_call', { tool, toolCallId, issueNumber });
        });
      }
      if (tool !== 'publish' || Object.keys(call).some(k =>
        !['tool','toolCallId','manifest','observedBaseSha','observedFeatureSha'].includes(k))) invalid();
      const manifest = parseReviewInputManifest(call.manifest);
      const observedBase = featureSha(call.observedBaseSha);
      const observedFeature = featureSha(call.observedFeatureSha);
      return lease.dispatch(async client => {
        const { digest, blocked } = await reviewed(client, turn, instanceEpoch, manifest);
        const approval = await client.query<{ expected: unknown }>(`SELECT metadata->'data'->'expectedFeatureSha' AS expected
          FROM public.session_events WHERE session_id=$1 AND generation=$2 AND event_type='publish_approval'
            AND metadata->>'evidence'='human' AND metadata->'data'->>'manifestId'=$3
            AND metadata->'data'->>'digest'=$4 AND metadata->'data'->>'instanceEpoch'=$5
            AND metadata->'data' ? 'expectedFeatureSha' AND actor_user_id IS NOT NULL
            AND (NOT $6::boolean OR metadata->'data'->'override'='true'::jsonb)`,
        [turn.sessionId, turn.generation, manifest.manifestId, digest, String(instanceEpoch), blocked]);
        if (!approval.rows[0]) throw new ApprovalRequiredError('Missing publication approval.');
        if (manifest.baseSha !== observedBase || approval.rows[0].expected !== observedFeature) {
          throw new PublishConflictError('Remote ref changed after approval.');
        }
        return appendEvidence(client, turn, turn.holderUserId, 'tool_call', {
          tool, toolCallId, manifestId: manifest.manifestId, githubHost: manifest.githubHost,
          sourceRef: manifest.sourceRef, targetRef: manifest.targetRef, headSha: manifest.headSha,
          baseSha: manifest.baseSha, expectedFeatureSha: observedFeature,
        });
      });
    },
    serializeStopAgainstDispatch: (id, actor) => transaction(async client => {
      const bumped = await client.query<{ generation: string }>(`UPDATE public.sessions SET generation=generation+1,
        updated_at=now() WHERE session_id=$1 RETURNING generation`, [parseSessionId(id)]);
      const newGeneration = integer((bumped.rows[0] ?? stale()).generation);
      await audit(client, { sessionId: id, actorUserId: actor, action: 'session.stop', details: { newGeneration } });
      return { newGeneration };
    }),
  } satisfies BrokerStorePort;
}
