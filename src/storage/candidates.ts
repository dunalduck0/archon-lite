import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { Client } from 'pg';
import {
  ArchonError, ConfigError, GenerationStaleError, RecoveryModeBlockedError, RepoAccessDeniedError,
  ValidationError, parseGithubRepoId, parseGithubUserId, parseSessionId, redactSensitive,
  type GithubRepoId, type PostgresConfig,
} from '../shared/index.js';
import type { CandidateTurn, MemoryStorePort } from './ports/memory-store-port.js';
import { withDatabase } from './database.js';

export type CandidateTransactions = Pick<MemoryStorePort, 'saveCandidate' | 'updateCandidate' | 'archiveCandidate'>;
type Receipt = Awaited<ReturnType<CandidateTransactions['saveCandidate']>>;
type Action = 'save' | 'update' | 'archive';
type Mutation = CandidateTurn & {
  action: Action;
  memoryId: string;
  revisionId: string;
  repos: GithubRepoId[];
  title?: string;
  content?: string;
  reason?: string;
};

// Storage-private lease convention: pg_advisory_lock(bigint), not the
// two-int namespace. Acquisition and release belong to the lease owner.
export const instanceLockKey = 0x41524348;
const bound = new WeakSet<Client>();
const fields = {
  save: ['githubRepoId', 'title', 'content'],
  update: ['memoryId', 'allowedRepoIds', 'title', 'content', 'reason'],
  archive: ['memoryId', 'allowedRepoIds', 'reason'],
};

function invalid(): never {
  throw new ValidationError('Invalid candidate input.');
}

function denied(): never {
  throw new RepoAccessDeniedError('Candidate unavailable.');
}

function text(value: unknown, maxBytes: number): string {
  if (typeof value !== 'string' || value.length > maxBytes || Buffer.byteLength(value) > maxBytes ||
      !value.trim() || /[\0\uD800-\uDFFF]/u.test(value) ||
      /gh[pousr]_|github_pat_|-----BEGIN [^-]*PRIVATE KEY/i.test(value)) invalid();
  // Bound possible restart points for the shared redactor's segmented key
  // pattern. Reject pathological identifiers rather than scanning fragments
  // that could split a secret across a boundary.
  for (const [identifier] of value.matchAll(/[A-Za-z0-9_-]+/g)) {
    if (identifier.length > 128 && (identifier.match(/[A-Za-z0-9][_-]/g)?.length ?? 0) > 64) invalid();
  }
  if (redactSensitive(value).redactionCount !== 0) invalid();
  return value;
}

// Snapshot trusted turn fields and scope before admission, never after a wait.
function prepare(action: Action, input: unknown): Mutation {
  if (!input || typeof input !== 'object' || Array.isArray(input)) invalid();
  const keys = ['source', 'actorUserId', 'sessionId', 'expectedGeneration', 'instanceEpoch', ...fields[action]];
  if (Object.keys(input).some(key => !keys.includes(key))) invalid();
  const data: Record<string, unknown> = { ...input };
  const { expectedGeneration, instanceEpoch } = data;
  if (data.source !== 'agent_sdk' ||
      typeof expectedGeneration !== 'number' || !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 0 ||
      typeof instanceEpoch !== 'number' || !Number.isSafeInteger(instanceEpoch) || instanceEpoch < 0) invalid();
  const turn: CandidateTurn = {
    source: 'agent_sdk', actorUserId: parseGithubUserId(data.actorUserId),
    sessionId: parseSessionId(data.sessionId), expectedGeneration, instanceEpoch,
  };
  const revisionId = randomUUID();
  if (action === 'save') {
    return { ...turn, action, revisionId, memoryId: randomUUID(), repos: [parseGithubRepoId(data.githubRepoId)],
      title: text(data.title, 512), content: text(data.content, 65536) };
  }
  const { allowedRepoIds, memoryId } = data;
  if (typeof memoryId !== 'string' || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(memoryId) ||
      !Array.isArray(allowedRepoIds) || allowedRepoIds.length > 4096) invalid();
  if (!allowedRepoIds.length) denied();
  const repos = Array.from(allowedRepoIds, parseGithubRepoId);
  return { ...turn, action, revisionId, memoryId: memoryId.toLowerCase(), repos,
    title: data.title === undefined ? undefined : text(data.title, 512),
    content: action === 'archive' ? undefined : text(data.content, 65536),
    reason: action === 'update' && data.reason === undefined ? undefined : text(data.reason, 2048) };
}

async function holdsLock(client: Client): Promise<boolean> {
  const result = await client.query<{ held: boolean }>(`
    SELECT current_user='archon_app' AND session_user='archon_app' AND SYSTEM_USER='peer:archon-lite'
      AND current_database()='archon_lite' AND inet_server_addr() IS NULL AND EXISTS (
        SELECT FROM pg_catalog.pg_locks
        WHERE pid=pg_backend_pid() AND locktype='advisory' AND granted AND mode='ExclusiveLock'
          AND database=(SELECT oid FROM pg_catalog.pg_database WHERE datname=current_database())
          AND classid=0 AND objid=$1 AND objsubid=1
      ) AS held`, [instanceLockKey]);
  return result.rows[0]?.held === true;
}

async function fence(client: Client, op: Mutation): Promise<void> {
  if (op.action !== 'save') {
    // Do not pin Stop or recovery behind a candidate waiting for human approval.
    const target = await client.query<{ title: string | null; content: string | null }>(`
      SELECT CASE WHEN octet_length(title)<=512 THEN title END AS title,
             CASE WHEN octet_length(content)<=65536 THEN content END AS content
      FROM public.memories
      WHERE memory_id=$1 AND status='candidate' AND github_repo_id=ANY($2::bigint[]) FOR UPDATE`,
    [op.memoryId, op.repos]);
    const stored = target.rows[0];
    if (!stored) denied();
    if (op.title === undefined) text(stored.title, 512);
    if (op.content === undefined) text(stored.content, 65536);
  }
  const session = await client.query<{ fresh: boolean; authorized: boolean }>(`
    SELECT generation=$2 AS fresh, github_repo_id=ANY($3::bigint[]) AS authorized
    FROM public.sessions WHERE session_id=$1 FOR SHARE`, [op.sessionId, op.expectedGeneration, op.repos]);
  if (session.rows[0]?.fresh !== true) throw new GenerationStaleError('Stale candidate generation.');
  if (session.rows[0].authorized !== true) denied();
  const state = await client.query<{ recovery_mode: boolean; fresh: boolean }>(`
    SELECT recovery_mode, instance_epoch=$1 AS fresh FROM public.system_state WHERE singleton FOR SHARE`,
  [op.instanceEpoch]);
  if (state.rows[0]?.recovery_mode !== false) throw new RecoveryModeBlockedError('Candidate writes paused.');
  if (state.rows[0].fresh !== true) throw new GenerationStaleError('Stale candidate epoch.');
}

// The trigger computes both hashes from the final row before RETURNING sees it.
const insert = `
  INSERT INTO public.memories(memory_id,github_repo_id,session_id,generation,created_by_user_id,
    title,content,source,status,embedding_state)
  VALUES ($1,$2,$3,$4,$5,$6,$7,'agent_sdk','candidate','skipped_unattributed')`;
const change = `
  UPDATE public.memories SET title=coalesce($6,title), content=coalesce($7,content),
    status=$10, revision=revision+1, updated_at=now(),
    approved_by_user_id=NULL, embedding=NULL, embedding_actor_user_id=NULL,
    embedding_state='skipped_unattributed', embedding_profile=NULL, embedding_error=NULL, claimed_at=NULL
  WHERE memory_id=$1 AND status='candidate' AND github_repo_id=ANY($2::bigint[])`;

async function mutate(client: Client, op: Mutation): Promise<Receipt> {
  const status = op.action === 'archive' ? 'archived' : 'candidate';
  const saving = op.action === 'save';
  const history = await client.query<{ version: number }>(`
    WITH changed AS (${saving ? insert : change}
      RETURNING memory_id,github_repo_id,title,content,status,revision)
    INSERT INTO public.memory_revisions(revision_id,memory_id,github_repo_id,title,content,status,
      version,session_id,generation,actor_user_id,source,reason)
    SELECT $8,memory_id,github_repo_id,title,content,status,revision,$3,$4,$5,'agent_sdk',$9
    FROM changed RETURNING version`,
  [op.memoryId, saving ? op.repos[0] : op.repos, op.sessionId, op.expectedGeneration, op.actorUserId,
    op.title, op.content, op.revisionId, op.reason, ...(saving ? [] : [status])]);
  if (history.rowCount !== 1) denied();
  const revision = history.rows[0]?.version;
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1) {
    throw new ConfigError('Invalid candidate revision.');
  }
  const audit = await client.query(`INSERT INTO public.audit_log
    (actor_user_id,action,session_id,generation,target_type,target_id,details)
    VALUES ($1,$2,$3,$4,'memory',$5,jsonb_build_object('source','agent_sdk','revision',$6::int))`,
  [op.actorUserId, `candidate.${op.action}`, op.sessionId, op.expectedGeneration, op.memoryId, revision]);
  if (audit.rowCount !== 1) throw new ConfigError('Missing candidate audit.');
  return { memoryId: op.memoryId, status, revision };
}

export class CandidateCommitUnconfirmedError extends ConfigError {
  constructor(memoryId: string, revisionId: string, readonly reconcile: () => Promise<Receipt>) {
    super('Candidate commit not confirmed; do not retry the write.', { details: { memoryId, revisionId } });
  }
}

// Only a read may use another connection. Retain the immutable witness but
// not the candidate text if a caller needs to check again after recovery.
type Witness = Pick<Mutation, 'revisionId' | 'actorUserId' | 'sessionId' | 'expectedGeneration'>;
async function reconcile(config: PostgresConfig, op: Witness, receipt: Receipt): Promise<Receipt> {
  const uncertain = new CandidateCommitUnconfirmedError(receipt.memoryId, op.revisionId,
    () => reconcile(config, op, receipt));
  const confirmed = await withDatabase(config, 'daemon', async reader => {
    // The old backend can still be committing after the socket closes.
    // Each READ COMMITTED statement gets a fresh snapshot.
    const deadline = performance.now() + 1000;
    for (;;) {
      const result = await reader.query(`SELECT FROM public.memory_revisions
        WHERE revision_id=$1 AND memory_id=$2 AND version=$3 AND status=$4 AND actor_user_id=$5
          AND session_id=$6 AND generation=$7 AND source='agent_sdk'`,
      [op.revisionId, receipt.memoryId, receipt.revision, receipt.status, op.actorUserId, op.sessionId, op.expectedGeneration]);
      if (result.rowCount === 1) return true;
      if (performance.now() >= deadline) return false;
      await delay(50);
    }
  }).catch(() => { throw uncertain; });
  if (!confirmed) throw uncertain;
  return receipt;
}

function safeError(error: unknown): ArchonError {
  if (error instanceof ArchonError) return error;
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' &&
    /^(55P03|57014|23514)$/.test(error.code) ? ` (${error.code})` : '';
  return new ConfigError(`Candidate transaction failed${code}.`);
}

/** Bind once inside storage to the dedicated, already authenticated session.
 * The holder is exclusively reserved for these writes while bound. */
export function bindCandidateTransactions(client: Client, config: PostgresConfig): CandidateTransactions {
  if (bound.has(client)) throw new ConfigError('Candidate holder already bound.');
  bound.add(client);
  const peer = { ...config };
  let lost = false;
  let running = false;
  const queue: {
    op: Mutation;
    resolve: (receipt: Receipt) => void;
    reject: (error: ArchonError) => void;
    expires: number;
  }[] = [];
  function stop(): ConfigError {
    lost = true;
    const error = new ConfigError('Candidate advisory lock lost.');
    for (const job of queue.splice(0)) job.reject(error);
    return error;
  }
  client.on('error', stop);
  client.once('end', stop);

  async function execute(op: Mutation): Promise<Receipt> {
    if (lost || client.getTransactionStatus() !== 'I') throw stop();
    const timer = setTimeout(() => {
      stop();
      client.connection.stream.destroy();
    }, 6000);
    let committing: Receipt | undefined;
    try {
      await client.query(`BEGIN; SET LOCAL search_path=pg_catalog; SET LOCAL work_mem='4MB';
        SET LOCAL statement_timeout='5s'; SET LOCAL lock_timeout='1s'`);
      if (!await holdsLock(client)) throw stop();
      await fence(client, op);
      const receipt = await mutate(client, op);
      if (!await holdsLock(client) || lost) throw stop();
      committing = receipt;
      const result = await client.query('COMMIT');
      if (result.command !== 'COMMIT') throw stop();
      return receipt;
    } catch (error) {
      if (committing) {
        stop();
        client.connection.stream.destroy();
        const { revisionId, actorUserId, sessionId, expectedGeneration } = op;
        return reconcile(peer, { revisionId, actorUserId, sessionId, expectedGeneration }, committing);
      }
      if (client.getTransactionStatus() !== 'I') {
        try {
          await client.query('ROLLBACK');
        } catch {
          client.connection.stream.destroy();
          throw stop();
        }
      }
      throw safeError(error);
    } finally {
      clearTimeout(timer);
    }
  }

  async function drain(): Promise<void> {
    if (running) return;
    running = true;
    while (queue.length) {
      const job = queue.shift();
      if (!job) break;
      try {
        if (performance.now() >= job.expires) throw new ConfigError('Candidate admission expired.');
        job.resolve(await execute(job.op));
      } catch (error) {
        job.reject(safeError(error));
      }
    }
    running = false;
  }

  function submit(action: Action, input: unknown): Promise<Receipt> {
    return new Promise((resolve, reject) => {
      if (lost) throw stop();
      if (queue.length >= 16) throw new ConfigError('Candidate queue full.');
      queue.push({ op: prepare(action, input), expires: performance.now() + 6000, resolve, reject });
      void drain();
    });
  }
  return {
    saveCandidate: input => submit('save', input),
    updateCandidate: input => submit('update', input),
    archiveCandidate: input => submit('archive', input),
  };
}
