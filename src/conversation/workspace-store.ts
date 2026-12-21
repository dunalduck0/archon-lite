import { createHash, randomBytes } from 'node:crypto';
import pg from 'pg';
import { runProjection, workspaceQueue, type QueueSummary, type RunStatus } from './queue-store.ts';
import { hasSecret, type MemoryAction, type MemoryReconcile, notesMarker, readOAuthMemory,
  reconcileOAuthMemory, workspaceNotes } from './note-store.ts';
import { artifactMarker, workspaceArtifacts } from './artifact-store.ts';
import { readOAuthArtifacts, requireOAuthArtifacts, type ArtifactRead } from './oauth-artifact-store.ts';
import { acquireWriter, readLegacySnapshot, validTranscriptText, type DatabaseSettings, type Writer } from './snapshot-store.ts';

export const admittedActors = ['alice', 'bob'] as const;
export const sessionIdPattern = /^[A-Za-z0-9_-]{24}$/;
export const workspaceUnavailable = () => new Error('Private workspace storage unavailable');
const nextSessionId = () => randomBytes(18).toString('base64url');
const member = `EXISTS (SELECT 1 FROM public.c4_membership WHERE workspace_id = 1 AND actor = $1)`;
const sessionColumns = 's.id, s.title, s.claimant';

export function oauthAccountActor(accountId: number) {
  if (!Number.isSafeInteger(accountId) || accountId <= 0) throw workspaceUnavailable();
  return `github-${accountId}`;
}

export type SessionSummary = { id: string; title: string; claimant: string };
export type TurnFailure = 'model_unavailable' | 'timeout' | 'model_failure' | 'interrupted';
export type Turn = {
  position: number;
  author: string;
  prompt: string;
  reply: string | null;
  status: 'pending' | 'complete' | 'failed' | 'legacy_unanswered';
  failure: TurnFailure | null;
  contextLost: boolean | null;
  legacy: boolean;
};
type QueuedSession = SessionSummary & { queue: QueueSummary };
type StoredTurn = Turn & { run: RunStatus | null; historicalDisposition: 'interrupted_unknown' | null };
export type StoredSession = QueuedSession & { turns: StoredTurn[] };
export type TurnOutcome = { reply: string } | { failure: TurnFailure; contextLost: boolean };
export type UpgradeMarker = { origin: 'init' | 'upgrade'; token: string; cutover_digest: string | null;
  pending_session: string | null; pending_position: number | null };

// PostgreSQL 17 catalog signatures for the released workspace and this
// additive schema, excluding the optional v0.3 singleton (validated separately).
// Use pretty constraint definitions to ignore redundant same-operator
// parentheses that PostgreSQL flattens on dump/restore.
const signatures = {
  1: '10de1941afea885326e68deab27bc5504435b506cd50df864d78b5b2a22e3f49',
  2: 'c4060036dbb6dedd938d4c26e99305ae4bacdbf9914e0b30e0a09333040fffe1',
  3: '51fedf4712fb3634e49907f6348fa1f2be5cafb541adb882eb75fa80f262c1ef',
  4: 'e9f4ec05805ce97902321cf3c42a6fa296620ebbe88b383a0686688816f68fd8',
};

async function workspaceSignature(writer: Writer) {
  const { rows } = await writer.query<{ signature: unknown }>(`WITH managed AS (
    SELECT c.* FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND left(c.relname, 3) = 'c4_'
      AND c.relname NOT IN ('c4_transcript', 'c4_transcript_pkey')
  )
  SELECT jsonb_agg(jsonb_build_array(c.relname, c.relkind, c.relpersistence, c.relrowsecurity, c.relforcerowsecurity,
    c.relispartition, (SELECT pg_get_indexdef(c.oid) FROM pg_index i
      WHERE i.indexrelid = c.oid AND i.indisvalid AND i.indisready),
    (SELECT to_jsonb(s) - 'seqrelid' FROM pg_sequence s WHERE s.seqrelid = c.oid),
    ARRAY(SELECT jsonb_build_array(a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull,
      a.attidentity, a.attgenerated, a.attcollation = t.typcollation, pg_get_expr(d.adbin, d.adrelid))
      FROM pg_attribute a JOIN pg_type t ON t.oid = a.atttypid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum),
    ARRAY(SELECT jsonb_build_array(co.conname, pg_get_constraintdef(co.oid, true), co.convalidated)
      FROM pg_constraint co WHERE co.conrelid = c.oid ORDER BY co.conname COLLATE "C"),
    ARRAY(SELECT tgname FROM pg_trigger WHERE tgrelid = c.oid AND NOT tgisinternal ORDER BY tgname COLLATE "C"),
    ARRAY(SELECT rulename FROM pg_rewrite WHERE ev_class = c.oid ORDER BY rulename COLLATE "C"),
    ARRAY(SELECT x.relname FROM pg_index i JOIN pg_class x ON x.oid = i.indexrelid
      WHERE i.indrelid = c.oid ORDER BY x.relname COLLATE "C"),
    EXISTS (SELECT 1 FROM pg_inherits WHERE inhrelid = c.oid OR inhparent = c.oid)
  ) ORDER BY c.relname COLLATE "C") AS signature FROM managed c`);
  return createHash('sha256').update(JSON.stringify(rows[0].signature)).digest('hex');
}

export async function requirePristineDatabase(writer: Writer) {
  const { rows } = await writer.query<{ pristine: boolean }>(`SELECT
    NOT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname NOT IN ('public', 'information_schema')
      AND left(nspname, 3) <> 'pg_')
    AND NOT EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = 'public'::regnamespace)
    AND NOT EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = 'public'::regnamespace)
    AND NOT EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = 'public'::regnamespace)
    AND NOT EXISTS (SELECT 1 FROM pg_depend WHERE refclassid = 'pg_namespace'::regclass
      AND refobjid = 'public'::regnamespace)
    AND NOT EXISTS (SELECT 1 FROM pg_event_trigger)
    AND NOT EXISTS (SELECT 1 FROM pg_extension WHERE extname <> 'plpgsql') AS pristine`);
  if (!rows[0]?.pristine) throw workspaceUnavailable();
}

export async function workspaceState(writer: Writer, offline = false) {
  const present = (await writer.query<{ present: boolean; legacy: boolean }>(`SELECT
    EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('public.c4_workspace')
      AND relkind = 'r' AND relpersistence = 'p') AS present,
    to_regclass('public.c4_transcript') IS NOT NULL AS legacy`)).rows[0];
  if (!present.present) throw workspaceUnavailable();
  const versions = (await writer.query<{ id: number; version: number }>('SELECT id, version FROM public.c4_workspace LIMIT 2')).rows;
  const version = versions[0]?.version;
  if (versions.length !== 1 || versions[0].id !== 1 ||
      !(version === 4 || (offline && (version === 1 || version === 2 || version === 3)))) {
    throw workspaceUnavailable();
  }
  if (offline) {
    const names = ['c4_workspace', 'c4_membership', 'c4_session', 'c4_turn', 'c4_cutover',
      ...(version >= 2 ? ['c4_queue_upgrade', 'c4_attempt', 'c4_execution'] : []),
      ...(version >= 3 ? ['c4_notes_upgrade', 'c4_note', 'c4_note_revision'] : []),
      ...(version === 4 ? ['c4_artifact_upgrade', 'c4_artifact'] : []),
      ...(present.legacy ? ['c4_transcript'] : [])];
    await writer.query(`LOCK TABLE ${names.map(name => `public.${name}`).join(', ')} IN SHARE ROW EXCLUSIVE MODE`);
  }
  if (await workspaceSignature(writer) !== signatures[version]) throw workspaceUnavailable();
  if ((await writer.query(`SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
    WHERE c.relnamespace = 'public'::regnamespace AND left(c.relname, 3) = 'c4_' AND t.tgenabled <> 'O' LIMIT 1`)).rowCount) {
    throw workspaceUnavailable();
  }
  const cutover = (await writer.query<{ source_digest: string; owner: string; session_id: string }>(
    'SELECT source_digest, owner, session_id FROM public.c4_cutover LIMIT 2')).rows;
  if (cutover.length !== Number(present.legacy)) throw workspaceUnavailable();
  const imported = cutover[0];
  if (imported) {
    const { state, digest } = await readLegacySnapshot(writer);
    const expected = createHash('sha256').update(JSON.stringify([1, digest, state])).digest('hex');
    if (expected !== imported.source_digest) throw workspaceUnavailable();
    const turns = (await writer.query<Pick<Turn, 'position' | 'prompt' | 'reply' | 'status' | 'failure' | 'contextLost'>>(
      `SELECT position, prompt, reply, status, failure, context_lost AS "contextLost" FROM public.c4_turn
       WHERE legacy AND session_id = $1 AND author = $2 ORDER BY position`, [imported.session_id, imported.owner])).rows;
    let position = 0;
    for (const [index, message] of state.messages.entries()) {
      if (message.role !== 'user') continue;
      const turn = turns[position++];
      const next = state.messages[index + 1];
      const reply = next?.role === 'assistant' ? next.text : null;
      const final = index === state.messages.length - 1;
      const failure = final ? state.error : null;
      const pending = final && state.pending;
      if (!turn || turn.position !== position || turn.prompt !== message.text || turn.reply !== reply) throw workspaceUnavailable();
      if (pending && turn.status === 'failed' && turn.failure === 'interrupted' && turn.contextLost === true) continue;
      if (turn.status !== (reply !== null ? 'complete' : pending ? 'pending' : failure ? 'failed' : 'legacy_unanswered') ||
          turn.failure !== (failure?.code ?? null) || turn.contextLost !== (failure?.contextLost ?? null)) {
        throw workspaceUnavailable();
      }
    }
    if (turns.length !== position) throw workspaceUnavailable();
  }
  const { rows: [state] } = await writer.query<{ valid: boolean }>(`SELECT
    (SELECT array_agg(actor ORDER BY actor COLLATE "C") FROM public.c4_membership WHERE workspace_id = 1) = $1::text[]
    AND NOT EXISTS (SELECT FROM public.c4_turn GROUP BY session_id HAVING max(position) <> count(*))
    AND NOT EXISTS (SELECT FROM public.c4_session WHERE btrim(title, $4) = '')
    AND NOT EXISTS (SELECT FROM public.c4_session s LEFT JOIN public.c4_membership m
      ON (m.workspace_id, m.actor) = (s.workspace_id, s.claimant) WHERE m.actor IS NULL)
    AND NOT EXISTS (SELECT FROM public.c4_turn t LEFT JOIN public.c4_session s
      ON (s.workspace_id, s.id) = (t.workspace_id, t.session_id) LEFT JOIN public.c4_membership m
      ON (m.workspace_id, m.actor) = (t.workspace_id, t.author) WHERE s.id IS NULL OR m.actor IS NULL)
    AND NOT EXISTS (SELECT FROM public.c4_cutover c LEFT JOIN public.c4_session s
      ON (s.workspace_id, s.id) = (c.workspace_id, c.session_id) LEFT JOIN public.c4_membership m
      ON (m.workspace_id, m.actor) = (c.workspace_id, c.owner) WHERE s.id IS NULL OR m.actor IS NULL)
    AND NOT EXISTS (SELECT FROM public.c4_turn WHERE btrim(prompt, $4) = '' OR btrim(reply, $4) = ''
      OR (legacy AND (session_id = $2 AND author = $3) IS NOT TRUE)) AS valid`,
  [admittedActors, imported?.session_id ?? null, imported?.owner ?? null, '\t\n\v\f\r \u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff']);
  if (state?.valid !== true) throw workspaceUnavailable();
  if (version === 1) {
    if ((await writer.query(`SELECT 1 FROM public.c4_turn p JOIN public.c4_turn t
      ON p.session_id = t.session_id AND t.position > p.position WHERE p.status = 'pending' LIMIT 1`)).rowCount) {
      throw workspaceUnavailable();
    }
    return { version, cutoverDigest: imported?.source_digest ?? null } as const;
  }
  const markers = (await writer.query<UpgradeMarker>(`SELECT origin, token, cutover_digest, pending_session, pending_position
    FROM public.c4_queue_upgrade LIMIT 2`)).rows;
  const marker = markers[0];
  if (markers.length !== 1 || marker.cutover_digest !== (imported?.source_digest ?? null)) throw workspaceUnavailable();
  const { rows: [queue] } = await writer.query<{ valid: boolean }>(`SELECT
    (SELECT count(*) FROM public.c4_execution) = 1
    AND NOT EXISTS (SELECT FROM public.c4_execution
      WHERE retirement_clean AND (retirement_epoch IS NOT NULL OR attempt_id IS NOT NULL OR blocked))
    AND NOT EXISTS (SELECT FROM public.c4_execution e LEFT JOIN public.c4_attempt a
      ON (e.attempt_id, e.fence) = (a.id, a.fence) WHERE e.attempt_id IS NOT NULL AND a.id IS NULL)
    AND NOT EXISTS (SELECT FROM public.c4_attempt a LEFT JOIN public.c4_execution e
      ON (e.attempt_id, e.fence) = (a.id, a.fence)
      WHERE (a.state IN ('running', 'stopping')) <> (e.attempt_id IS NOT NULL))
    AND NOT EXISTS (SELECT FROM public.c4_attempt a LEFT JOIN public.c4_turn t
      ON (t.session_id, t.position, t.author) = (a.session_id, a.position, a.author)
      WHERE t.session_id IS NULL OR t.legacy OR t.status <> CASE
        WHEN a.state IN ('queued', 'running', 'stopping') THEN 'pending' WHEN a.state = 'complete' THEN 'complete' ELSE 'failed' END
        OR (a.state = 'complete' AND NOT a.send_intent) OR (a.state = 'failed' AND a.send_intent))
    AND NOT EXISTS (SELECT FROM public.c4_attempt child JOIN public.c4_attempt prior ON child.predecessor_id = prior.id
      JOIN public.c4_turn c ON (c.session_id, c.position) = (child.session_id, child.position)
      JOIN public.c4_turn p ON (p.session_id, p.position) = (prior.session_id, prior.position)
      WHERE prior.state NOT IN ('stopped', 'interrupted') OR p.prompt COLLATE "C" <> c.prompt COLLATE "C")
    AND (SELECT count(*) FROM public.c4_attempt WHERE state = 'queued') <= 32
    AND NOT EXISTS (SELECT FROM public.c4_attempt WHERE state = 'queued' GROUP BY session_id HAVING count(*) > 8)
    AND NOT EXISTS (SELECT FROM public.c4_turn t LEFT JOIN public.c4_attempt a
      ON (t.session_id, t.position) = (a.session_id, a.position)
      WHERE t.status = 'pending' AND a.id IS NULL AND ((t.session_id, t.position) = ($1, $2)) IS NOT TRUE)
    AND ($1::text IS NULL OR EXISTS (SELECT FROM public.c4_turn t WHERE (t.session_id, t.position) = ($1, $2)
      AND t.status = 'pending' AND NOT EXISTS (SELECT FROM public.c4_attempt a WHERE (a.session_id, a.position) = ($1, $2))))
    AS valid`, [marker.pending_session, marker.pending_position]);
  if (queue?.valid !== true) throw workspaceUnavailable();
  if (version >= 3) {
    const notes = await notesMarker(writer);
    if (!notes || (notes.origin === 'init' && marker.origin !== 'init')) throw workspaceUnavailable();
    if (version === 3) return { version, marker, notes } as const;
    const artifacts = await artifactMarker(writer);
    if (!artifacts || (artifacts.origin === 'init' && notes.origin !== 'init')) throw workspaceUnavailable();
    return { version: 4, marker, notes, artifacts } as const;
  }
  return { version: 2, marker } as const;
}

// Caller owns the writer and the transaction; this must not commit on its own.
export async function createWorkspaceBase(writer: Writer, actors: readonly string[] = admittedActors) {
  await writer.query(`CREATE TABLE public.c4_workspace (
    id integer PRIMARY KEY CHECK (id = 1),
    version integer NOT NULL CHECK (version = 1)
  );
  CREATE TABLE public.c4_membership (
    workspace_id integer NOT NULL REFERENCES public.c4_workspace(id),
    actor text NOT NULL CHECK (actor ~ '^[a-z][a-z0-9_-]{0,62}$'),
    PRIMARY KEY (workspace_id, actor)
  );
  CREATE TABLE public.c4_session (
    id text PRIMARY KEY CHECK (id ~ '^[A-Za-z0-9_-]{24}$'),
    workspace_id integer NOT NULL REFERENCES public.c4_workspace(id),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 120 AND btrim(title) <> ''),
    claimant text NOT NULL,
    UNIQUE (workspace_id, id),
    FOREIGN KEY (workspace_id, claimant) REFERENCES public.c4_membership(workspace_id, actor)
  );
  CREATE TABLE public.c4_turn (
    workspace_id integer NOT NULL,
    session_id text NOT NULL,
    position integer NOT NULL CHECK (position > 0),
    author text NOT NULL,
    prompt text NOT NULL CHECK (btrim(prompt) <> ''),
    reply text CHECK (btrim(reply) <> ''),
    status text NOT NULL,
    failure text,
    context_lost boolean,
    legacy boolean NOT NULL DEFAULT false,
    PRIMARY KEY (session_id, position),
    FOREIGN KEY (workspace_id, session_id) REFERENCES public.c4_session(workspace_id, id),
    FOREIGN KEY (workspace_id, author) REFERENCES public.c4_membership(workspace_id, actor),
    CHECK ((
      (status = 'complete' AND reply IS NOT NULL AND failure IS NULL AND context_lost IS NULL) OR
      (status = 'failed' AND reply IS NULL AND context_lost IS NOT NULL AND
        (failure = 'model_unavailable' OR (context_lost AND failure IN ('timeout', 'model_failure', 'interrupted')))) OR
      ((status = 'pending' OR (status = 'legacy_unanswered' AND legacy)) AND reply IS NULL AND
        failure IS NULL AND context_lost IS NULL)
    ) IS TRUE)
  );
  CREATE UNIQUE INDEX c4_one_pending_turn ON public.c4_turn (workspace_id) WHERE status = 'pending';
  CREATE TABLE public.c4_cutover (
    workspace_id integer PRIMARY KEY CHECK (workspace_id = 1),
    source_digest text NOT NULL CHECK (source_digest ~ '^[0-9a-f]{64}$'),
    owner text NOT NULL,
    session_id text NOT NULL,
    FOREIGN KEY (workspace_id, owner) REFERENCES public.c4_membership(workspace_id, actor),
    FOREIGN KEY (workspace_id, session_id) REFERENCES public.c4_session(workspace_id, id)
  );
  INSERT INTO public.c4_workspace VALUES (1, 1)`);
  await writer.query(`INSERT INTO public.c4_membership SELECT 1, unnest($1::text[])`, [actors]);
}

// Offline provisioning only; the caller owns the transaction and pristine check.
export async function seedOAuthWorkspace(writer: Writer) {
  const actors = [51274745, 371530974].map(oauthAccountActor);
  await createWorkspaceBase(writer, actors);
  await writer.query(`INSERT INTO public.c4_session (id, workspace_id, title, claimant)
    VALUES ($1, 1, 'Shared Session', $2)`, [nextSessionId(), actors[0]]);
  await writer.query(`CREATE TABLE public.c4_oauth_provision (
    mode text PRIMARY KEY CHECK (mode = 'oauth-only'),
    version integer NOT NULL CHECK (version = 1)
  ); INSERT INTO public.c4_oauth_provision VALUES ('oauth-only', 1)`);
}

export async function requireOAuthWorkspace(connection: Pick<Writer, 'query'>) {
  const { rows } = await connection.query<{ valid: boolean }>(`SELECT
    (SELECT count(*) = 1 AND bool_and(mode = 'oauth-only' AND version = 1) FROM public.c4_oauth_provision)
    AND (SELECT count(*) = 1 AND bool_and(id = 1 AND version = 1) FROM public.c4_workspace)
    AND EXISTS (SELECT FROM pg_class WHERE oid = to_regclass('public.c4_oauth_provision')
      AND relkind = 'r' AND relpersistence = 'p')
    AND to_regclass('public.c4_transcript') IS NULL
    AND to_regclass('public.c4_queue_upgrade') IS NULL
    AND to_regclass('public.c4_notes_upgrade') IS NULL
    AND to_regclass('public.c4_artifact_upgrade') IS NULL AS valid`);
  if (rows[0]?.valid !== true) throw workspaceUnavailable();
}

const searchLimits = { sessions: 32, turns: 512, fieldBytes: 8192, results: 20, excerpt: 160 };
// Only bounded fields cross the database boundary, even in a non-UTF8 database.
const boundedField = (field: 'id' | 'claimant' | 'title' | 'prompt' | 'reply', bytes: number) =>
  `CASE WHEN octet_length(${field}) <= ${bytes * 4}
    THEN CASE WHEN octet_length(convert_to(${field}, 'UTF8')) <= ${bytes} THEN ${field} END END AS ${field}`;
const searchField = (field: 'title' | 'prompt' | 'reply') => boundedField(field, searchLimits.fieldBytes);
export type SessionHolder = 'all' | 'me';

type MemoryAuthority = {
  actor: string;
  generation: string;
  fresh: () => boolean;
  validUntil: (connection: Pick<Writer, 'query'>) => Promise<number | undefined>;
};

// Deliberately exposes no writer/queue/recovery initialization or workspace writes.
export async function openOAuthWorkspaceReads(settings: DatabaseSettings) {
  async function readOnly<T>(action: (connection: Pick<Writer, 'query'>) => Promise<T>) {
    const client = new pg.Client({
      ...settings, host: '127.0.0.1', ssl: false, application_name: 'c4-oauth-workspace-reader',
      options: '-c search_path=pg_catalog -c client_encoding=UTF8',
      connectionTimeoutMillis: 3_000, query_timeout: 3_000, statement_timeout: 2_500,
    });
    client.on('error', () => {});
    try {
      await client.connect();
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await requireOAuthWorkspace(client);
      const result = await action(client);
      if ((await client.query('COMMIT')).command !== 'COMMIT') throw workspaceUnavailable();
      return result;
    } catch {
      throw workspaceUnavailable();
    } finally {
      await client.end().catch(() => {});
    }
  }
  async function verifyMemory(connection: Pick<Writer, 'query'>, authority: MemoryAuthority) {
    const { actor, generation, fresh } = authority;
    if (!fresh() || !await isWorkspaceMember(connection, actor) || !fresh()) return;
    const expires = await authority.validUntil(connection);
    const current = () => expires !== undefined && Date.now() < expires && fresh();
    if (current()) return { actor, generation, current };
  }
  function readAuthorized<T>(authority: MemoryAuthority, withinDeadline: () => void,
    project: (connection: Pick<Writer, 'query'>, actor: string, current: () => boolean) => Promise<T>) {
    return readOnly(async connection => {
      withinDeadline();
      const verified = await verifyMemory(connection, authority);
      withinDeadline();
      if (!verified?.current()) return;
      const value = await project(connection, verified.actor, verified.current);
      withinDeadline();
      if (verified.current()) return { verified, value };
    });
  }
  await readOnly(async () => {});
  const summaries = `SELECT ${sessionColumns} FROM public.c4_session s WHERE s.workspace_id = 1 AND ${member}`;
  return {
    isMember(actor: string) {
      return readOnly(connection => isWorkspaceMember(connection, actor));
    },
    artifacts(authority: MemoryAuthority, operation: ArtifactRead, disclose: boolean, withinDeadline: () => void) {
      return readAuthorized(authority, withinDeadline, async (connection, _actor, current) => {
        const target = await connection.query(`SELECT 1 FROM public.c4_session WHERE workspace_id = 1 AND id = $1`,
          [operation.sessionId]);
        withinDeadline();
        if (target.rowCount !== 1 || !current()) return undefined;
        await requireOAuthArtifacts(connection);
        withinDeadline();
        if (current()) return disclose ? null : readOAuthArtifacts(connection, operation, withinDeadline);
      });
    },
    memory(authority: MemoryAuthority, operation: MemoryAction | MemoryReconcile | null, withinDeadline: () => void) {
      return readAuthorized(authority, withinDeadline, async (connection, actor) => {
        // A disclosure check verifies authority without reopening note storage.
        if (operation === null) return null;
        return operation.kind === 'reconcile' ? reconcileOAuthMemory(connection, actor, operation)
          : readOAuthMemory(connection, operation, actor, withinDeadline);
      });
    },
    querySessions(authority: MemoryAuthority, holder: SessionHolder | null, withinDeadline: () => void) {
      return readAuthorized(authority, withinDeadline, async (connection, actor) => {
        if (holder === null) return null; // Independent disclosure check; no Session access.
        const { rows } = await connection.query<{
          id: string | null; title: string | null; claimant: string | null; admitted: boolean;
        }>(`SELECT ${boundedField('id', 24)}, ${boundedField('title', 480)}, ${boundedField('claimant', 23)},
          EXISTS (SELECT FROM public.c4_membership m WHERE (m.workspace_id, m.actor) = (s.workspace_id, s.claimant)) AS admitted
          FROM (SELECT id, title, claimant, workspace_id FROM public.c4_session WHERE workspace_id = 1 LIMIT 33) s
          ORDER BY s.id COLLATE "C"`);
        if (rows.length > 32) throw workspaceUnavailable();
        const screened: { claimant: string; title: string; href: string }[] = [];
        for (const { id, title, claimant, admitted } of rows) {
          withinDeadline();
          if (!id || id.length !== 24 || !sessionIdPattern.test(id) || !title ||
              !validTranscriptText(title) || Array.from(title).length > 120 || hasSecret({ title, body: id }) ||
              admitted !== true || !claimant || !/^github-[1-9]\d{0,15}$/.test(claimant) ||
              oauthAccountActor(Number(claimant.slice(7))) !== claimant) throw workspaceUnavailable();
          screened.push({ claimant, title, href: `/sessions/${id}` });
        }
        return { results: screened.filter(row => holder === 'all' || row.claimant === actor)
          .map(({ title, href }) => ({ title, href })) };
      });
    },
    list(actor: string) {
      return readOnly(async connection => {
        if (!await isWorkspaceMember(connection, actor)) return undefined;
        return (await connection.query<SessionSummary>(`${summaries} ORDER BY s.id`, [actor])).rows;
      });
    },
    read(actor: string, id: string) {
      return readOnly(async connection => {
        const row = (await connection.query<SessionSummary>(`${summaries} AND s.id = $2`, [actor, id])).rows[0];
        if (!row) return undefined;
        const turns = (await connection.query<Turn>(`SELECT position, author, prompt, reply, status, failure,
          context_lost AS "contextLost", legacy FROM public.c4_turn WHERE session_id = $1 ORDER BY position`, [id])).rows;
        return { ...row, turns };
      });
    },
    search(actor: string, query: string) {
      return readOnly(async connection => {
        if (!await isWorkspaceMember(connection, actor)) return undefined;
        const { rows: sessions } = await connection.query<{ id: string; title: string | null }>(`SELECT id,
          ${searchField('title')} FROM (SELECT id, title FROM public.c4_session WHERE workspace_id = 1
            LIMIT ${searchLimits.sessions + 1}) AS bounded ORDER BY id COLLATE "C"`);
        if (sessions.length > searchLimits.sessions) return undefined;
        const { rows: turns } = await connection.query<{
          session_id: string; prompt: string | null; reply: string | null;
        }>(`SELECT session_id, ${searchField('prompt')}, ${searchField('reply')} FROM (
            SELECT session_id, position, prompt, reply FROM public.c4_turn
            WHERE workspace_id = 1 AND session_id = ANY($1::text[]) LIMIT ${searchLimits.turns + 1}
          ) AS bounded ORDER BY session_id COLLATE "C", position`, [sessions.map(({ id }) => id)]);
        if (turns.length > searchLimits.turns) return undefined;

        const results: { href: string; excerpt: string }[] = [];
        function match(id: string, field: string | null) {
          if (field === null || results.length === searchLimits.results || hasSecret({ title: '', body: field })) return;
          const index = field.indexOf(query);
          if (index < 0) return;
          const points = Array.from(field);
          const offset = Array.from(field.slice(0, index)).length;
          const start = Math.max(0, Math.min(offset - 40, points.length - searchLimits.excerpt));
          results.push({ href: `/sessions/${id}`, excerpt: points.slice(start, start + searchLimits.excerpt).join('') });
        }
        let next = 0;
        for (const { id, title } of sessions) {
          if (!sessionIdPattern.test(id)) throw workspaceUnavailable();
          match(id, title);
          while (turns[next]?.session_id === id) {
            const { prompt, reply } = turns[next++];
            match(id, prompt);
            match(id, reply);
          }
        }
        if (next !== turns.length) throw workspaceUnavailable();
        return results;
      });
    },
  };
}

async function isWorkspaceMember(connection: Pick<Writer, 'query'>, actor: string) {
  return (await connection.query<{ admitted: boolean }>(`SELECT ${member} AS admitted`, [actor])).rows[0]?.admitted === true;
}

// Caller owns the writer and transaction.
export async function installQueueSchema(writer: Writer, origin: UpgradeMarker['origin'], token: string, cutoverDigest: string | null) {
  await writer.query(`ALTER TABLE public.c4_workspace DROP CONSTRAINT c4_workspace_version_check;
    UPDATE public.c4_workspace SET version = 2 WHERE id = 1;
    ALTER TABLE public.c4_workspace ADD CONSTRAINT c4_workspace_version_check CHECK (version = 2);
    DROP INDEX public.c4_one_pending_turn;
    ALTER TABLE public.c4_turn ADD UNIQUE (session_id, position, author);
    CREATE TABLE public.c4_queue_upgrade (
      workspace_id integer PRIMARY KEY REFERENCES public.c4_workspace(id) CHECK (workspace_id = 1),
      origin text NOT NULL CHECK (origin IN ('init', 'upgrade')),
      token uuid NOT NULL,
      cutover_digest text CHECK (cutover_digest ~ '^[0-9a-f]{64}$'),
      pending_session text,
      pending_position integer,
      FOREIGN KEY (pending_session, pending_position) REFERENCES public.c4_turn(session_id, position) MATCH FULL,
      CHECK (origin = 'upgrade' OR (cutover_digest IS NULL AND pending_session IS NULL))
    );
    CREATE TABLE public.c4_attempt (
      id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
      session_id text NOT NULL,
      position integer NOT NULL,
      author text NOT NULL,
      request_id uuid,
      predecessor_id bigint UNIQUE,
      state text NOT NULL CHECK (state IN ('queued', 'running', 'stopping', 'stopped', 'interrupted', 'complete', 'failed')),
      send_intent boolean NOT NULL DEFAULT false,
      fence uuid UNIQUE,
      FOREIGN KEY (session_id, position, author) REFERENCES public.c4_turn(session_id, position, author),
      UNIQUE (session_id, position),
      UNIQUE (session_id, author, request_id),
      UNIQUE (id, session_id, author),
      UNIQUE (id, fence),
      FOREIGN KEY (predecessor_id, session_id, author) REFERENCES public.c4_attempt(id, session_id, author),
      CHECK ((request_id IS NULL) <> (predecessor_id IS NULL)),
      CHECK (predecessor_id < id),
      CHECK (state <> 'queued' OR (fence IS NULL AND NOT send_intent)),
      CHECK (state NOT IN ('running', 'stopping') OR fence IS NOT NULL),
      CHECK (NOT send_intent OR fence IS NOT NULL)
    );
    CREATE INDEX c4_fifo ON public.c4_attempt (id) WHERE state = 'queued';
    CREATE TABLE public.c4_execution (
      workspace_id integer PRIMARY KEY REFERENCES public.c4_workspace(id) CHECK (workspace_id = 1),
      attempt_id bigint,
      fence uuid,
      blocked boolean NOT NULL DEFAULT false,
      retirement_epoch uuid,
      retirement_clean boolean NOT NULL DEFAULT false,
      CHECK (NOT retirement_clean OR (retirement_epoch IS NULL AND attempt_id IS NULL AND NOT blocked)),
      FOREIGN KEY (attempt_id, fence) REFERENCES public.c4_attempt(id, fence) MATCH FULL
    );
    INSERT INTO public.c4_execution (workspace_id) VALUES (1)`);
  await writer.query(`INSERT INTO public.c4_queue_upgrade (workspace_id, origin, token, cutover_digest, pending_session, pending_position)
    SELECT 1, $1, $2, $3, pending.session_id, pending.position
    FROM (VALUES (1)) AS seed(id) LEFT JOIN public.c4_turn pending ON pending.status = 'pending'`,
  [origin, token, cutoverDigest]);
}

export async function openWorkspaceStore(settings: DatabaseSettings) {
  const writer = await acquireWriter(settings).catch(() => { throw workspaceUnavailable(); });
  const transaction = async <T>(action: () => Promise<T>, guard?: { allowed: () => boolean; denied: T }) => {
    try {
      if (guard && !guard.allowed()) return guard.denied;
      await writer.query('BEGIN');
      if (guard && !guard.allowed()) {
        await writer.query('ROLLBACK');
        return guard.denied;
      }
      const result = await action();
      if (guard && !guard.allowed()) {
        await writer.query('ROLLBACK');
        return guard.denied;
      }
      if ((await writer.query('COMMIT')).command !== 'COMMIT') throw workspaceUnavailable();
      return result;
    } catch {
      writer.lose();
      await writer.close();
      throw workspaceUnavailable();
    }
  };
  const cleanStart = await transaction(async () => {
    await workspaceState(writer);
    return (await writer.query<{ fresh: boolean }>(
      'SELECT NOT EXISTS (SELECT FROM public.c4_attempt) AS fresh')).rows[0]?.fresh === true;
  });

  // Run each transaction and idle ownership probe on the same, serialized
  // connection; losing it or an acknowledgement permanently blocks the store.
  let tail: Promise<unknown> = Promise.resolve();
  let stopping = false;
  let dispatcherClaimed = false;
  function enqueue<T>(action: () => Promise<T>) {
    const run = tail.then(() => {
      if (stopping) throw workspaceUnavailable();
      return action();
    });
    tail = run.catch(() => {});
    return run;
  }
  let probing = false;
  const heartbeat = setInterval(() => {
    if (probing) return;
    probing = true;
    void enqueue(async () => { await writer.query('SELECT 1'); }).catch(() => writer.lose())
      .finally(() => { probing = false; });
  }, 1_000).unref();
  writer.onLoss(() => clearInterval(heartbeat));
  const isMember = (actor: string) => isWorkspaceMember(writer, actor);
  const run = <T>(action: () => Promise<T>, guard?: { allowed: () => boolean; denied: T }) =>
    enqueue(() => transaction(action, guard));
  const session = async (actor: string, id: string) => (await writer.query<SessionSummary>(`SELECT id, title, claimant
    FROM public.c4_session WHERE workspace_id = 1 AND id = $2 AND ${member}`, [actor, id])).rows[0];
  const queue = workspaceQueue(writer, run, session);
  const summaries = `SELECT ${sessionColumns}, e.blocked, e.fence,
    (SELECT count(*)::int FROM public.c4_attempt a WHERE a.session_id = s.id AND a.state = 'queued') AS waiting,
    CASE WHEN active.session_id = s.id THEN active.state END AS active
    FROM public.c4_session s JOIN public.c4_execution e USING (workspace_id)
    LEFT JOIN public.c4_attempt active ON active.id = e.attempt_id WHERE s.workspace_id = 1`;
  type SummaryRow = SessionSummary & QueueSummary & { fence: string | null };
  const summary = ({ id, title, claimant, waiting, active, blocked, fence }: SummaryRow): QueuedSession =>
    ({ id, title, claimant, queue: { waiting, active, blocked: blocked || queue.inheritedFence(fence) } });
  return {
    onLoss: writer.onLoss,
    claimDispatcher(confirmation?: string) {
      if (dispatcherClaimed || stopping) throw workspaceUnavailable();
      dispatcherClaimed = true;
      return queue.startDispatcher(cleanStart, confirmation);
    },
    queue,
    notes: workspaceNotes(writer, run),
    artifacts: workspaceArtifacts(writer, run, sessionIdPattern),
    isMember(actor: string, allowed: () => boolean) {
      return run(() => isMember(actor), { allowed, denied: false });
    },
    list(actor: string) {
      return run(async () => {
        if (!await isMember(actor)) {
          return undefined;
        }
        return (await writer.query<SummaryRow>(`${summaries} ORDER BY s.id`)).rows.map(summary);
      });
    },
    read(actor: string, id: string) {
      return run(async () => {
        const row = (await writer.query<SummaryRow>(`${summaries} AND s.id = $2 AND ${member}`, [actor, id])).rows[0];
        if (!row) return undefined;
        const turns = (await writer.query<StoredTurn>(`SELECT t.position, t.author, t.prompt, t.reply,
          CASE WHEN m.workspace_id IS NOT NULL THEN 'failed' ELSE t.status END AS status,
          CASE WHEN m.workspace_id IS NOT NULL THEN 'interrupted' ELSE t.failure END AS failure,
          CASE WHEN m.workspace_id IS NOT NULL THEN true ELSE t.context_lost END AS "contextLost", t.legacy,
          CASE WHEN m.workspace_id IS NOT NULL THEN 'interrupted_unknown' END AS "historicalDisposition",
          row_to_json(run) AS run
          FROM public.c4_turn t LEFT JOIN public.c4_queue_upgrade m
            ON (m.pending_session, m.pending_position) = (t.session_id, t.position)
          LEFT JOIN LATERAL (SELECT ${runProjection} FROM public.c4_attempt a
            WHERE (a.session_id, a.position) = (t.session_id, t.position)) run ON true
          WHERE t.session_id = $1 ORDER BY t.position`, [id])).rows;
        return { ...summary(row), turns } satisfies StoredSession;
      });
    },
    create(actor: string, title = 'Untitled') {
      if (!validSessionTitle(title)) return Promise.resolve(undefined);
      return run(async () => (await writer.query<SessionSummary>(`INSERT INTO public.c4_session (id, workspace_id, title, claimant)
        SELECT $2, 1, $3, $1 WHERE ${member} RETURNING id, title, claimant`, [actor, nextSessionId(), title])).rows[0]);
    },
    rename(actor: string, id: string, title: string) {
      if (!validSessionTitle(title)) return Promise.resolve(undefined);
      return run(async () => (await writer.query<SessionSummary>(`UPDATE public.c4_session SET title = $3
        WHERE workspace_id = 1 AND id = $2 AND ${member} RETURNING id, title, claimant`, [actor, id, title])).rows[0]);
    },
    claim(actor: string, id: string) {
      return run(async () => (await writer.query<SessionSummary>(`UPDATE public.c4_session SET claimant = $1
        WHERE workspace_id = 1 AND id = $2 AND ${member} RETURNING id, title, claimant`, [actor, id])).rows[0]);
    },
    admit(actor: string, id: string, _prompt?: string, _check?: () => unknown) {
      return run(async () => {
        const found = await session(actor, id);
        if (!found) return 'forbidden' as const;
        if (found.claimant !== actor) return 'wrong_claimant' as const;
        return 'model_unavailable' as const;
      });
    },
    async close() {
      stopping = true;
      clearInterval(heartbeat);
      await tail;
      await writer.close();
    },
  };
}

export function validSessionTitle(value: string) {
  return validTranscriptText(value) && Array.from(value).length <= 120;
}
